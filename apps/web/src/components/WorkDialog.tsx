import { useEffect, useState } from 'react';
import { ArrowUpRight, Copy } from 'lucide-react';
import { api, buildUrl, errorMessage, request, resolveAssetUrl } from '../api/client';
import type { FileItem } from '../api/types';
import { t } from '../i18n';
import { bumpNotes, useData } from '../lib/data';
import { navigate } from '../lib/router';
import { randomId } from '../lib/transfer';
import { Dialog } from './Dialog';

export interface Handoff {
  task: string;
  job: string;
  download: string | null;
  content: string | null;
  code: string;
  receipt?: string;
  expires: number;
}
interface Props {
  file: Pick<FileItem, 'id' | 'name'>;
  note?: boolean;
  initial?: { target: string; space: string | null; handoff?: Handoff; manualJob?: string };
  close: () => void;
}

export function WorkDialog({ file, note = false, close, initial }: Props) {
  const { spaces } = useData();
  const [target, setTarget] = useState(initial?.target ?? 'work');
  const [cloud, setCloud] = useState<boolean | null>();
  useEffect(() => {
    if (initial?.manualJob) return;
    const controller = new AbortController();
    request<{ cloud: boolean | null }>('/work/capabilities', { signal: controller.signal })
      .then(({ data }) => setCloud(data.cloud))
      .catch(() => { if (!controller.signal.aborted) setCloud(null); });
    return () => controller.abort();
  }, [initial?.manualJob]);
  const agent = target === 'dsh' ? 'DSH' : 'New Work';
  const personal = ['https://www.niuwancheng.cn/note/api/v1', 'https://note.niuwancheng.cn/note/api/v1'].includes(buildUrl(''));
  const desk = target !== 'dsh' ? 'https://work.niuwancheng.cn/amphion-work/' : 'https://www.niuwancheng.cn/dsh/';
  const [space, setSpace] = useState(initial?.space ?? '');
  const [task, setTask] = useState(initial?.handoff?.task ?? t('work.default'));
  const [handoff, setHandoff] = useState<Handoff | undefined>(initial?.handoff);
  const [manualId] = useState(randomId);
  const [output, setOutput] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!handoff) return;
    const controller = new AbortController();
    let checking = false;
    const check = async () => {
      if (checking || document.hidden) return;
      checking = true;
      try {
        const { data } = await request<{ note: string | null; expires?: number | null }>('/work/state/' + handoff.job, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (data.note) {
          bumpNotes();
          close();
          navigate('/recent/' + data.note);
        } else if (data.expires === null || Date.now() >= (data.expires ?? handoff.expires) * 1000) {
          window.clearInterval(timer);
          setError(t('work.expired'));
        }
      } catch { /* Retry on the next tick after reconnecting. */ }
      finally { checking = false; }
    };
    const timer = window.setInterval(check, 5000);
    document.addEventListener('visibilitychange', check);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [handoff, close]);

  async function prepare() {
    setCopied(false);
    setBusy(true);
    setError('');
    try {
      const common = { space_id: space || null, task: task.trim(), target };
      const response = target === 'dsh'
        ? await request<Handoff>('/files/' + encodeURIComponent(file.id) + '/work', { method: 'POST', body: { ...common, note } })
        : await request<Handoff>('/work/jobs', { method: 'POST', body: { ...common, sources: [{ kind: note ? 'note' : 'file', id: file.id }] } });
      setHandoff(response.data);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  async function save() {
    setBusy(true);
    setError('');
    try {
      const { data } = await api.createNote({
        kind: space ? 'doc' : 'memo', status: space ? 'filed' : 'inbox', space_id: space || null,
        title: agent + ' · ' + file.name, body_md: output.trim(), tags: [agent],
        client_id: 'work-' + (handoff?.job || initial?.manualJob || manualId), source: { app: 'agent', device: agent, raw_payload: JSON.stringify({ kind: note ? 'note' : 'file', id: file.id }) },
      });
      bumpNotes();
      close();
      navigate('/recent/' + data.id);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  const prompt = handoff?.receipt ? [
    handoff.task || task.trim(), handoff.download ? t('work.download') : t('work.content'),
    handoff.download ? resolveAssetUrl(handoff.download) : handoff.content,
    t('work.sendBack'), 'POST ' + buildUrl('/work/result'),
    'Authorization: Bearer ' + handoff.receipt, 'Content-Type: text/plain; charset=utf-8',
  ].join('\n') : '';

  return (
    <Dialog open title={t('work.title')} onClose={close} required={busy}>
      <div className="work-form">
        <strong>{file.name}</strong>
        {!initial?.manualJob && <><label>{t('work.agent')}
          <select className="input" disabled={busy || !!handoff} value={target === 'cloud' ? 'cloud' : 'work'} onChange={e => setTarget(e.target.value)}>
            <option value="work">{t('jobs.local')}</option>
            <option value="cloud" disabled={!cloud}>
              {t(cloud === false ? 'jobs.cloudOff' : cloud === null ? 'jobs.cloudUnknown' : 'jobs.cloud')}
            </option>
          </select>
        </label>
        {target === 'cloud' ? <p className="hint">{t(cloud === false ? 'jobs.cloudOff' : cloud === null ? 'jobs.cloudUnknown' : 'jobs.cloudHint')}</p> :
          <label className="row-inline"><input type="checkbox" disabled={busy || !!handoff} checked={target === 'dsh'}
            onChange={e => setTarget(e.target.checked ? 'dsh' : 'work')} />{t('jobs.paired')}</label>}</>}
        <label>{t('work.destination')}
          <select className="input" disabled={busy || !!handoff || !!initial?.manualJob} value={space} onChange={e => setSpace(e.target.value)}>
            <option value="">{t('nav.inbox')}</option>
            {spaces?.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        {initial?.manualJob ? null : !handoff ? <>
          <label>{t('work.task')}
            <textarea className="input" rows={3} maxLength={4000} value={task} onChange={e => setTask(e.target.value)} />
          </label>
          <p className="hint">{t(note ? 'work.noteExpiry' : 'work.expiry')}</p>
          {target !== 'dsh' && <p className="hint">{t('work.tracking')}</p>}
          <button className="btn btn-primary" onClick={prepare} disabled={busy || !task.trim() || (target === 'cloud' && !cloud)}>{t('work.generate')}</button>
        </> : <>
          <p>{t(target === 'cloud' ? 'work.cloudHint' : 'work.hint', { time: new Date(handoff.expires * 1000).toLocaleTimeString() })}</p>
          <a className="btn btn-primary" href={personal && handoff.code ? desk + 'from-note#' + (target === 'cloud' ? 'cloud.' : '') + handoff.code : desk}
            target="_blank" rel="noopener noreferrer">
            {t('work.open', { agent })} <ArrowUpRight size={16} />
          </a>
          {prompt && <button className="btn" onClick={async () => {
            try {
              await navigator.clipboard.writeText(prompt);
              setCopied(true);
              setError('');
            } catch { setError(t('work.copyFail')); }
          }}><Copy size={16} />{t(copied ? 'work.copied' : 'work.copy')}</button>}
          <button className="btn" disabled={busy} onClick={async () => {
            setBusy(true);
            try {
              await request('/work/jobs/' + handoff.job + '/revoke', { method: 'POST' });
              setError('');
              setHandoff(undefined);
            } catch (e) { setError(errorMessage(e)); }
            finally { setBusy(false); }
          }}>{t('work.revise')}</button>
          {prompt && <details>
            <summary>{t('work.preview')}</summary>
            <textarea className="input" readOnly rows={6} value={prompt} onFocus={e => e.target.select()} />
          </details>}
        </>}
        <details open={initial?.manualJob ? true : undefined}>
          <summary>{t('work.manual')}</summary>
          <textarea className="input" rows={5} value={output} placeholder={t('work.placeholder')} onChange={e => setOutput(e.target.value)} />
          <button className="btn" disabled={busy || !output.trim()} onClick={save}>{t('work.save')}</button>
        </details>
        {error && <p className="field-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
