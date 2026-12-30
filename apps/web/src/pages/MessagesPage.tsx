import { useEffect, useRef, useState } from 'react';
import { Bell, BookmarkPlus, ChevronLeft, FileText, Link2Off, MessageCircle, Paperclip, Plus, RefreshCw, Reply, Send, Users, X } from 'lucide-react';
import { SaveReceived } from '../components/TransferDialog';
import { api, ApiError, errorMessage } from '../api/client';
import { EmptyState, ListState, PaneHeader, Split } from '../components/Split';
import { t, relTime } from '../i18n';
import { bumpNotes } from '../lib/data';
import { openFileUrl } from '../lib/files';
import { im, syncChats, uploadAttachment, type Attachment, type History, type Message, type Chat, type Notice, type Snapshot, type Connection } from '../lib/messages';
import { navigate } from '../lib/router';
import { getBaseUrl, getToken } from '../lib/settings';
import { inShell } from '../lib/update';
import './messages.css';

const nameOf = (chat: Chat) => chat.title || chat.with?.name || t('im.self');
const base = '/messages';
const attachmentLimit = 30_000_000;
const back = () => navigate(base);
const label = (err: unknown) => err instanceof ApiError ? errorMessage(err) : t('im.failed');

export function MessagesPage({ target, onUnread }: { target?: string; onUnread: (count?: number) => void }) {
  const [connection, setConnection] = useState<Connection>();
  const [snapshot, setSnapshot] = useState<Snapshot>({ chats: [] });
  const current = useRef<Snapshot>({ chats: [] });
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [waiting, setWaiting] = useState(false);
  const refresh = () => setVersion(v => v + 1);

  useEffect(() => {
    // 其他标签页切换账号后，销毁旧会话的正文、草稿和待转存附件。
    const token = getToken();
    const origin = getBaseUrl();
    function checkSession() {
      if (token !== getToken() || origin !== getBaseUrl()) location.reload();
    }
    window.addEventListener('storage', checkSession);
    return () => window.removeEventListener('storage', checkSession);
  }, []);

  useEffect(() => {
    const ctl = new AbortController();
    let timer = 0;
    async function poll() {
      try {
        if (document.hidden) return;
        const status = await im<Connection>('status', {}, ctl.signal);
        if (ctl.signal.aborted) return;
        setConnection(status);
        if (status.state === 'connected') {
          setWaiting(false);
          const next = await syncChats(current.current, ctl.signal);
          if (ctl.signal.aborted) return;
          current.current = next;
          setSnapshot(next);
          onUnread(next.chats.reduce((total, c) => total + c.unread, 0));
        } else {
          current.current = { chats: [] };
          setSnapshot(current.current);
          onUnread(status.state === 'disabled' ? undefined : 0);
        }
        setError('');
      } catch (err) {
        if (ctl.signal.aborted) return;
        if (err instanceof ApiError && err.status === 403) {
          current.current = { chats: [] };
          setSnapshot(current.current);
          onUnread(0);
          setConnection({ state: 'disconnected' });
        }
        setError(label(err));
      } finally {
        if (!ctl.signal.aborted) timer = window.setTimeout(poll, waiting ? 2500 : 8000);
      }
    }
    void poll();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      ctl.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [version, waiting]);

  async function connect() {
    setBusy(true);
    try {
      if (connection?.state === 'connected') {
        if (!window.confirm(t('im.disconnect'))) return;
        await im('disconnect');
        setConnection({ state: 'disconnected' });
        current.current = { chats: [] };
        setSnapshot(current.current);
        onUnread(0);
        back();
      } else {
        const { url } = await im<{ url: string }>('connect');
        if (new URL(url).protocol !== 'https:') throw new Error();
        if (inShell()) {
          openFileUrl(url, true);
          setWaiting(true);
        } else location.assign(url);
      }
      setError('');
    } catch (err) { setError(label(err)); }
    finally { setBusy(false); }
  }

  if (connection?.state !== 'connected') return <section className="im-connect">
    <PaneHeader title={t('im.title')} />
    {error && <ListState error={error} onRetry={refresh} />}
    <ListState loading={!connection && !error} empty={connection &&
      <EmptyState icon={<MessageCircle />} title={t(connection?.state === 'disabled' ? 'im.disabled' : 'im.connect')}
        desc={t(connection?.state === 'disabled' ? 'im.setup' : waiting ? 'im.waiting' : 'im.permission')}>
        {connection?.state === 'disconnected' && <button className="btn btn-primary" disabled={busy} onClick={connect}>{t('im.authorize')}</button>}
      </EmptyState>} />
  </section>;

  const chats = snapshot.chats.filter(c => [nameOf(c), c.last?.title].join(' ').toLowerCase().includes(filter.trim().toLowerCase()));
  const peer = target === 'self' ? connection.account : target?.startsWith('user-') ? target.slice(5) : undefined;
  const selected = snapshot.chats.find(c => peer ? c.with?.id === peer : String(c.chat) === target);
  const create = <button className="btn btn-primary" onClick={() => navigate(base + '/new')}><Plus size={16} />{t('im.new')}</button>;
  const row = (id: string, title: string, chat?: Chat) => (
    <a key={id} className="im-row" aria-current={target === id ? 'page' : undefined} href={'#/messages/' + id}>
      <span className="im-avatar">{id === 'alerts' ? <Bell size={18} /> : chat?.kind === 'group' ? <Users size={18} /> : Array.from(title)[0]}</span>
      <span className="im-preview"><strong>{title}</strong><small>{chat?.last?.title || (id === 'alerts' ? t('im.system') : t('im.first'))}</small></span>
      <span className="im-count">{chat?.last && <time>{relTime(chat.last.at)}</time>}{!!chat?.unread && <b>{chat.unread}</b>}</span>
    </a>
  );

  return <Split hasDetail={!!target} list={<>
    <PaneHeader title={t('im.title')}>
      <button className="icon-btn" aria-label={t('common.retry')} onClick={refresh}><RefreshCw size={16} /></button>
      <button className="icon-btn" disabled={busy} aria-label={t('im.disconnect')} title={t('im.disconnect')} onClick={connect}><Link2Off size={16} /></button>
      {connection.writable && create}
    </PaneHeader>
    <div className="pane-tools"><input type="search" className="input" placeholder={t('im.search')} aria-label={t('im.search')} value={filter} onChange={e => setFilter(e.target.value)} /></div>
    {!connection.writable && <p className="pane-foot">{t('im.readonly')}</p>}
    {error && <ListState error={error} onRetry={refresh} />}
    <div className="list-scroll">
      {!filter && row('alerts', t('im.alerts'))}
      {!filter && !snapshot.chats.some(c => c.with?.id === connection.account) && connection.writable && row('self', t('im.self'))}
      {chats.map(chat => row(String(chat.chat), chat.with?.id === connection.account ? t('im.self') : nameOf(chat), chat))}
      {!chats.length && <EmptyState compact title={t(filter ? 'im.noResults' : 'im.empty')} />}
    </div>
  </>} empty={<EmptyState icon={<MessageCircle />} title={t('im.select')} />}
    detail={target === 'alerts' ? <Notifications /> : target === 'new' && connection.writable ? <NewChat onChange={refresh} /> :
      <Thread key={target} target={target || ''} chat={selected} connection={connection} onChange={refresh} />} />;
}

function Header({ title }: { title: string }) {
  return <header className="im-head"><button className="icon-btn" aria-label={t('im.back')} onClick={back}><ChevronLeft /></button>
    <h2>{title}</h2></header>;
}

function NewChat({ onChange }: { onChange: () => void }) {
  const [group, setGroup] = useState(false);
  const [members, setMembers] = useState('');
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function start() {
    setBusy(true);
    try {
      if (group) {
        const data = await im<Chat>('group', { title: title.trim(), members: members.normalize('NFKC').split(',').map(m => m.trim()).filter(Boolean) });
        if (!data.chat) throw new Error();
        navigate(base + '/' + data.chat);
        onChange();
      } else {
        const data = await im<History>('history', { with: members.trim(), limit: 1 });
        if (!data.with?.active) throw new Error();
        navigate(base + '/' + (data.chat || 'user-' + encodeURIComponent(data.with.id)));
      }
    } catch (e) { setError(label(e)); }
    finally { setBusy(false); }
  }
  return <div className="im-thread"><Header title={t('im.new')} />
    <form className="im-new" onSubmit={e => { e.preventDefault(); void start(); }}>
      <div className="chips">{[false,true].map(value => <button key={String(value)} type="button" className={'fchip' + (group === value ? ' is-on' : '')}
        onClick={() => setGroup(value)}>{t(value ? 'im.group' : 'im.direct')}</button>)}</div>
      {group && <label>{t('im.groupName')}<input required maxLength={60} className="input" value={title} onChange={e => setTitle(e.target.value)} /></label>}
      <label>{t(group ? 'im.members' : 'im.member')}<input className="input" required value={members} onChange={e => setMembers(e.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <button className="btn btn-primary" disabled={busy || !members.trim()}>{t(group ? 'im.create' : 'im.open')}</button>
    </form></div>;
}

function Notifications() {
  const [items, setItems] = useState<Notice[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    try {
      const data = await im<{ items: Notice[] }>('notifications', { limit: 100 });
      setItems(data.items.filter(item => item.type !== 'message'));
      setError('');
    } catch (err) { setError(label(err)); }
  }
  useEffect(() => { void load(); }, []);
  async function open(id: number) {
    setBusy(true);
    try {
      const notice = await im<Notice>('notification', { id });
      setItems(list => list?.map(item => item.id === id ? { ...item, text: notice.text, read: true } : item));
      setError('');
    } catch (err) { setError(label(err)); }
    finally { setBusy(false); }
  }
  return <div className="im-thread"><Header title={t('im.alerts')} /><div className="list-scroll">
    <ListState error={error} loading={!items} onRetry={load} empty={!items?.length && <EmptyState title={t('im.emptyAlerts')} />} />
    {items?.map(item => <button className="im-notice" key={item.id} disabled={busy} onClick={() => open(item.id)}>
      <small>{relTime(item.createdAt)} · {t(item.read ? 'im.read' : 'im.unread')}</small><strong>{item.title}</strong>{item.text}</button>)}
  </div></div>;
}

function Thread({ target, chat, connection, onChange }: {
  target: string; chat?: Chat; connection: Connection; onChange: () => void;
}) {
  const [history, setHistory] = useState<History>();
  const [draft, setDraft] = useState('');
  const [reply, setReply] = useState<Message>();
  const [files, setFiles] = useState<File[]>([]);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [storing, setStoring] = useState<{ id: string; file: File }>();
  const [stored, setStored] = useState<Record<string, string>>({});
  const [progress, setProgress] = useState('');
  const [saved, setSaved] = useState<number[]>([]);
  const [version, setVersion] = useState(0);
  const scroll = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController>(new AbortController());
  const stick = useRef(true);
  const self = target === 'self' || history?.with?.id === connection.account;
  const latest = history?.items[0]?.id;
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const ctl = new AbortController();
    const query = target === 'self' ? { with: connection.account } :
      target.startsWith('user-') ? { with: target.slice(5) } : { chat: Number(target) };
    void im<History>('history', query, ctl.signal).then(page => {
      if (ctl.signal.aborted) return;
      setHistory(prev => {
        if (!prev || prev.chat !== page.chat || !page.more) return page;
        const first = page.items.at(-1)?.id ?? 0;
        if (!prev.items.some(m => m.id >= first)) return page;
        return { ...page, items: [...page.items, ...prev.items.filter(m => m.id < first)], more: prev.more };
      });
      setLoadError('');
    }).catch(e => {
      if (ctl.signal.aborted) return;
      if (e instanceof ApiError && [403, 409].includes(e.status)) setHistory(undefined);
      setLoadError(label(e));
    });
    return () => ctl.abort();
  }, [target, chat?.last?.id, chat?.unread, chat?.peerReadUpto, version, connection.account]);

  useEffect(() => {
    if (stick.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight;
  }, [latest]);

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(active.current.signal); }
    catch (e) { setError(label(e)); }
    finally { setBusy(false); setProgress(''); }
  }

  function send() {
    if (!history || !connection.writable || (!draft.trim() && !files.length)) return;
    void run(async signal => {
      const attachments: string[] = [];
      for (const file of files) {
        setProgress(file.name);
        const sent = await uploadAttachment(file, pct => setProgress(file.name + ' · ' + pct + '%'), signal);
        attachments.push(sent.id);
      }
      setProgress('');
      if (history.kind !== 'group' && !history.with?.id) throw new Error();
      const destination = history.kind === 'group' ? { chat: history.chat } : { to: [history.with!.id] };
      await im('send', { ...destination, text: draft.trim() || files.map(f => f.name).join(', '), reply_to: reply?.id, attachments }, signal);
      setDraft('');
      setFiles([]);
      setReply(undefined);
      stick.current = true;
      setVersion(v => v + 1);
      onChange();
    });
  }

  function save(m: Message) {
    void run(async () => {
      await api.createNote({ kind: 'memo', body_md: m.text, status: 'inbox', client_id: 'im-' + connection.account + '-' + m.id });
      setSaved(ids => [...ids, m.id]);
      bumpNotes();
    });
  }

  function attachment(file: Attachment, store: boolean) {
    void run(async signal => {
      const data = await im<{ url: string }>('download', { id: file.id }, signal);
      if (new URL(data.url).protocol !== 'https:') throw new Error();
      if (!store) return openFileUrl(data.url, true);
      const result = await fetch(data.url, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal });
      if (!result.ok || file.size > attachmentLimit) throw new Error();
      const blob = await result.blob();
      if (file.size !== blob.size) throw new Error();
      setStoring({ id: file.id, file: new File([blob], file.name, { type: blob.type }) });
    });
  }

  function older(page: History) {
    void run(async signal => {
      const data = await im<History>('history', { chat: page.chat, before: page.items.at(-1)?.id }, signal);
      const height = scroll.current?.scrollHeight ?? 0;
      setHistory(prev => prev && { ...prev, items: [...prev.items, ...data.items.filter(m => !prev.items.some(item => item.id === m.id))], more: data.more });
      requestAnimationFrame(() => {
        if (scroll.current) scroll.current.scrollTop += scroll.current.scrollHeight - height;
      });
    });
  }

  return <div className="im-thread">
    <Header title={self ? t('im.self') : history ? nameOf(history) : chat ? nameOf(chat) : t('im.title')} />
    <div className="list-scroll im-log" ref={scroll} onScroll={e => {
      const el = e.currentTarget;
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
    }}>
      <ListState loading={!history} error={loadError} onRetry={() => setVersion(v => v + 1)} />
      {history?.more && <button disabled={busy} className="btn load-more" onClick={() => older(history)}>{t('im.older')}</button>}
      {history?.items.length === 0 && <EmptyState compact title={t('im.first')} />}
      {history?.items.slice().reverse().map(m => <article key={m.id} className={'im-message' + (m.mine ? ' mine' : '')}>
        <small>{m.fromName} · {relTime(m.at)} {m.mine && !self && m.read && t('im.read')}</small>
        <div className="im-bubble">
          {m.replyTo && <blockquote>{history.items.find(x => x.id === m.replyTo)?.text || t('im.quote')}</blockquote>}
          {m.text}
          {m.attachments?.map(file => <div key={file.id} className="im-attachment">
            <button className="im-file" disabled={busy} onClick={() => attachment(file, false)}><FileText size={15} />{file.name}</button>
            {stored[file.id] ? <a className="text-link" href={stored[file.id]}>{t('im.viewFile')}</a> :
              storing?.id === file.id ? <SaveReceived open file={storing.file} saving={busy} setSaving={setBusy}
                onSaved={(_, folder) => {
                  setStored(old => ({ ...old, [file.id]: folder ? '#/files/' + folder : '#/files' }));
                  setStoring(undefined);
                }} /> :
              <button className="btn btn-small" disabled={busy} onClick={() => attachment(file, true)}>{t('storage.save')}</button>}
          </div>)}
        </div>
        <div className="im-tools">
          {connection.writable && <button onClick={() => setReply(m)}><Reply size={14} />{t('im.reply')}</button>}
          <button disabled={busy || saved.includes(m.id)} onClick={() => save(m)}><BookmarkPlus size={14} />{t(saved.includes(m.id) ? 'im.saved' : 'im.save')}</button>
        </div>
      </article>)}
    </div>
    {error && <p className="im-error" role="alert">{error}</p>}
    {history && <div className="im-compose">
      {!!chat?.unread && latest && <button disabled={busy} className="btn btn-small" onClick={() => run(async signal => {
        await im('read', { chat: history.chat, upto: latest }, signal);
        onChange();
      })}>{t('im.mark')}</button>}
      {connection.writable ? <>
        {reply && <button className="im-file" onClick={() => setReply(undefined)}><X size={15} />{reply.text.slice(0,80)}</button>}
        {files.map((file, i) => <button className="im-file" disabled={busy} key={i} onClick={() => setFiles(files.filter(f => f !== file))}><X size={15} />{file.name}</button>)}
        {progress && <small role="status">{progress}</small>}
        <div className="im-entry">
          <input type="file" hidden multiple ref={picker} onChange={e => {
            const next = [...files, ...Array.from(e.target.files ?? [])];
            e.target.value = '';
            if (next.length > 4 || next.some(f => !f.size || f.size > attachmentLimit)) setError(t('im.size'));
            else { setFiles(next); setError(''); }
          }} />
          <button className="icon-btn" disabled={busy} aria-label={t('im.attach')} onClick={() => picker.current?.click()}><Paperclip size={19} /></button>
          <textarea className="input" rows={2} maxLength={8000} disabled={busy} value={draft} onChange={e => setDraft(e.target.value)}
            placeholder={t('im.write')} aria-label={t('im.write')} onKeyDown={e => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey)) send();
            }} />
          <button className="btn btn-primary" onClick={send} disabled={busy || (!draft.trim() && !files.length)}><Send size={16} />{t('im.send')}</button>
        </div>
      </> : <p className="muted">{t('im.readonly')}</p>}
    </div>}
  </div>;
}
