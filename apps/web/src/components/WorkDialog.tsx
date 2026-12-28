import { useState } from 'react';
import { ArrowUpRight, Copy } from 'lucide-react';
import { api, buildUrl, errorMessage, request, resolveAssetUrl } from '../api/client';
import type { FileItem } from '../api/types';
import { t } from '../i18n';
import { bumpNotes, useData } from '../lib/data';
import { navigate } from '../lib/router';
import { randomId } from '../lib/transfer';
import { Dialog } from './Dialog';

interface Handoff { job: string; download: string; receipt: string; expires: number }

export function WorkDialog({ file, close }: { file: FileItem; close: () => void }) {
  const { spaces } = useData();
  const [space, setSpace] = useState('');
  const [task, setTask] = useState(t('work.default'));
  const [handoff, setHandoff] = useState<Handoff>();
  const [manualId] = useState(randomId);
  const [output, setOutput] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function prepare() {
    setBusy(true);
    setError('');
    try {
      const response = await request<Handoff>('/files/' + encodeURIComponent(file.id) + '/work', {
        method: 'POST', body: { space_id: space || null },
      });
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
        title: 'Work · ' + file.name, body_md: output.trim(), tags: ['Work'],
        client_id: 'work-' + (handoff?.job || manualId), source: { app: 'agent', device: 'Work' },
      });
      bumpNotes();
      close();
      navigate('/recent/' + data.id);
    } catch (e) { setError(errorMessage(e)); }
    finally { setBusy(false); }
  }

  const prompt = handoff ? [
    task.trim(), t('work.download'), resolveAssetUrl(handoff.download),
    t('work.sendBack'), 'POST ' + buildUrl('/work/result'),
    'Authorization: Bearer ' + handoff.receipt, 'Content-Type: text/plain; charset=utf-8',
  ].join('\n') : '';

  return (
    <Dialog open title={t('work.title')} onClose={close} required={busy}>
      <div className="work-form">
        <strong>{file.name}</strong>
        <label>{t('work.destination')}
          <select className="input" disabled={busy || !!handoff} value={space} onChange={e => setSpace(e.target.value)}>
            <option value="">{t('nav.inbox')}</option>
            {spaces?.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
        {!handoff ? <>
          <label>{t('work.task')}
            <textarea className="input" rows={3} value={task} onChange={e => setTask(e.target.value)} />
          </label>
          <p className="hint">{t('work.expiry')}</p>
          <button className="btn btn-primary" onClick={prepare} disabled={busy || !task.trim()}>{t('work.generate')}</button>
        </> : <>
          <p>{t('work.hint', { time: new Date(handoff.expires * 1000).toLocaleTimeString() })}</p>
          <button className="btn btn-primary" onClick={async () => {
            try {
              await navigator.clipboard.writeText(prompt);
              setCopied(true);
              setError('');
            } catch { setError(t('work.copyFail')); }
          }}><Copy size={16} />{t(copied ? 'work.copied' : 'work.copy')}</button>
          <a className="btn" href="https://work.niuwancheng.cn/#/work" target="_blank" rel="noopener noreferrer">
            {t('work.open')} <ArrowUpRight size={16} />
          </a>
          <details>
            <summary>{t('work.preview')}</summary>
            <textarea className="input" readOnly rows={6} value={prompt} onFocus={e => e.target.select()} />
          </details>
        </>}
        <details>
          <summary>{t('work.manual')}</summary>
          <textarea className="input" rows={5} value={output} placeholder={t('work.placeholder')} onChange={e => setOutput(e.target.value)} />
          <button className="btn" disabled={busy || !output.trim()} onClick={save}>{t('work.save')}</button>
        </details>
        {error && <p className="field-error" role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
