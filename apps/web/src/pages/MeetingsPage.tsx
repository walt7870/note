import { useEffect, useState } from 'react';
import { ArrowUpRight, CalendarDays, ChevronRight, LayoutGrid, Mic } from 'lucide-react';
import { api, errorMessage, request } from '../api/client';
import { PaneHeader } from '../components/Split';
import { t } from '../i18n';
import { bumpNotes, useData } from '../lib/data';
import { renderMarkdownSafe } from '../lib/markdown';
import { navigate } from '../lib/router';
import { randomId } from '../lib/transfer';

const base = 'https://www.niuwancheng.cn/memo-ai/';
interface Grant { id: string; code: string; verifier: string; deadline: number }
interface Item { id: string; title: string; created_at: number }
interface List { items: Item[]; total: number }
interface Detail extends Item {
  revision: number;
  notes?: string;
  summary?: string;
  actions?: { text: string; status: string; owner?: string; due_at?: string }[];
}

function documentText(item: Detail) {
  const tasks = item.actions?.filter(a => a.status !== 'deleted' && a.text).map(a =>
    '- [' + (a.status === 'done' ? 'x' : ' ') + '] ' + [a.text, a.owner, a.due_at].filter(Boolean).join(' · '));
  return [item.summary, item.notes && '## ' + t('meeting.notes') + '\n\n' + item.notes,
    tasks?.length && '## ' + t('meeting.actions') + '\n\n' + tasks.join('\n')].filter(Boolean).join('\n\n');
}

const hex = (bytes: Uint8Array) => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

export function MeetingsPage() {
  const { spaces } = useData();
  const [grant, setGrant] = useState<Grant>();
  const [token, setToken] = useState('');
  const [list, setList] = useState<List>();
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<Detail>();
  const [space, setSpace] = useState('');
  const [manual, setManual] = useState(false);
  const [manualId] = useState(randomId);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function call<T>(action: string, args: object, signal?: AbortSignal) {
    const { data } = await request<T & { denied?: boolean }>('/me/meetings', {
      method: 'POST', body: { action, ...args }, signal,
    });
    if (data.denied) {
      setGrant(undefined);
      setToken('');
      setList(undefined);
      throw new Error(t('meeting.expired'));
    }
    return data;
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); }
    catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function start() {
    const verifier = hex(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const response = await call<{ id: string; code: string; expires: number }>('start', { challenge: hex(new Uint8Array(digest)) });
    setGrant({ ...response, verifier, deadline: Date.now() + response.expires * 1000 });
  }

  async function search(number: number, access = token, signal?: AbortSignal) {
    const result = await call<List>('list', { token: access, query: query.trim(), page: number }, signal);
    if (!signal?.aborted) {
      setPage(number);
      setList(result);
    }
  }

  useEffect(() => {
    if (!grant) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer: number;
    async function poll(current: Grant) {
      const { id, verifier, deadline } = current;
      try {
        if (Date.now() >= deadline) throw new Error(t('meeting.expired'));
        const result = await call<{ token?: string; pending?: boolean }>('exchange', { id, verifier }, signal);
        if (signal.aborted) return;
        if (result.pending) {
          timer = window.setTimeout(() => void poll(current), 4000);
          return;
        }
        if (!result.token) throw new Error(t('meeting.expired'));
        setToken(result.token);
        setGrant(undefined);
      } catch (e) {
        if (!signal.aborted) {
          setGrant(undefined);
          setError(errorMessage(e));
        }
      }
    }
    timer = window.setTimeout(() => void poll(grant), 4000);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [grant]);

  useEffect(() => {
    if (!token) return;
    const controller = new AbortController();
    void run(() => search(1, token, controller.signal));
    return () => controller.abort();
  }, [token]);

  const link = detail ? base + '?meeting=' + encodeURIComponent(detail.id) + '#record' : '';
  const body = detail ? documentText(detail) : text.trim();
  async function save() {
    const { data } = await api.createNote({
      kind: space ? 'doc' : 'memo', status: space ? 'filed' : 'inbox', space_id: space || null,
      title: detail?.title || title.trim() || t('meeting.title'),
      body_md: link ? body + '\n\n[' + t('meeting.source') + '](' + link + ')' : body,
      tags: ['Memo AI'], source: { app: 'agent', device: 'Memo AI', url: link || undefined },
      client_id: 'meeting-' + (detail ? detail.id + '-' + detail.revision : manualId),
    });
    bumpNotes();
    navigate('/recent/' + data.id);
  }

  return <div className="single-page">
    <div className="page-wrap hub">
      <PaneHeader title={t('meeting.title')}><a href="#/apps" className="btn hub-nav"><LayoutGrid size={16} aria-hidden />{t('home.apps')}</a></PaneHeader>
      {!detail && !manual && !grant && <a className="meeting-recorder hub-row" href={base + '#dashboard'} target="_blank" rel="noopener noreferrer">
        <span className="hub-symbol"><Mic size={20} /></span>
        <span>{t('meeting.record')}</span>
        <ArrowUpRight size={16} />
      </a>}
      <section className="work-form">
        {detail || manual ? <>
          {detail ? <>
            <h2>{detail.title}</h2>
            <a className="text-link" href={link} target="_blank" rel="noopener noreferrer">{t('meeting.source')} <ArrowUpRight size={15} /></a>
            <div className="meeting-body" dangerouslySetInnerHTML={{ __html: renderMarkdownSafe(body || t('meeting.noBody')) }} />
          </> : <>
            <input className="input" placeholder={t('meeting.name')} value={title} onChange={e => setTitle(e.target.value)} />
            <textarea className="input" rows={10} placeholder={t('meeting.paste')} value={text} onChange={e => setText(e.target.value)} />
          </>}
          <label>{t('work.destination')}
            <select className="input" disabled={busy} value={space} onChange={e => setSpace(e.target.value)}>
              <option value="">{t('nav.inbox')}</option>
              {spaces?.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
          <button className="btn btn-primary" disabled={busy || !body} onClick={() => void run(save)}>{t('work.save')}</button>
          <button className="btn" disabled={busy} onClick={() => { setDetail(undefined); setManual(false); setError(''); }}>{t('common.back')}</button>
        </> : token ? <>
          <form className="meeting-row" onSubmit={e => { e.preventDefault(); void run(() => search(1)); }}>
            <input type="search" className="input" maxLength={120} placeholder={t('meeting.name')} value={query} onChange={e => setQuery(e.target.value)} />
            <button className="btn" disabled={busy}>{t('common.search')}</button>
          </form>
          {list?.items.map(item => <button className="hub-row hub-note" key={item.id} disabled={busy}
            onClick={() => void run(async () => setDetail(await call<Detail>('read', { token, id: item.id })))}>
            <CalendarDays size={18} /><span>{item.title || t('list.untitled')}<small>{new Date(item.created_at * 1000).toLocaleDateString()}</small></span><ChevronRight size={16} />
          </button>)}
          {list && !list.items.length && <p>{t('meeting.empty')}</p>}
          {list && list.total > 20 && <div className="meeting-row">
            <button className="btn" disabled={busy || page === 1} onClick={() => void run(() => search(page - 1))}>{t('meeting.prev')}</button>
            {page} / {Math.ceil(list.total / 20)}
            <button className="btn" disabled={busy || page * 20 >= list.total} onClick={() => void run(() => search(page + 1))}>{t('meeting.next')}</button>
          </div>}
        </> : grant ? <>
          <p>{t('meeting.confirm')}</p>
          <strong className="meeting-code">{grant.code}</strong>
          <a className="btn btn-primary" href={base + 'mcp/authorize/' + grant.id} target="_blank" rel="noopener noreferrer">{t('meeting.open')} <ArrowUpRight size={16} /></a>
          <button className="btn" onClick={() => setGrant(undefined)}>{t('common.cancel')}</button>
        </> : <>
          <p>{t('meeting.info')}</p>
          <button className="btn btn-primary" disabled={busy} onClick={() => void run(start)}>{t('meeting.connect')}</button>
          <button className="btn" disabled={busy} onClick={() => { setError(''); setManual(true); }}>{t('meeting.paste')}</button>
        </>}
        {busy && <span className="spinner" />}
        {error && <p className="field-error" role="alert">{error}</p>}
      </section>
    </div>
  </div>;
}
