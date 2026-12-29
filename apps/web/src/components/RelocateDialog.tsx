import { useRef, useState } from 'react';
import { api, errorMessage } from '../api/client';
import type { FileItem, FilesUsage } from '../api/types';
import { fmtBytes, t } from '../i18n';
import { randomId } from '../lib/transfer';
import { Dialog } from './Dialog';
import { locationName } from './StorageLocation';

export function RelocateDialog({ file, destinations, close, onDone }: {
  file: FileItem;
  destinations: NonNullable<FilesUsage['destinations']>;
  close: () => void;
  onDone: (item: FileItem, copy: boolean) => void;
}) {
  const options = destinations.filter(d => d.id !== file.node);
  const [node, setNode] = useState(options[0].id);
  const [copy, setCopy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(new Map<string, string>());

  async function submit() {
    if (busy) return;
    setBusy(true);
    setError('');
    // 响应丢失或刷新后复用请求号，避免再次复制。
    const key = ['note.relocate', file.id, file.node, node, copy].join('.');
    let id = pending.current.get(key);
    if (!id) {
      try { id = localStorage.getItem(key) ?? undefined; } catch { /* session only */ }
      id ??= randomId();
      pending.current.set(key, id);
      try { localStorage.setItem(key, id); } catch { /* session only */ }
    }
    try {
      const item = await api.relocate(file.id, { node, copy, request_id: id });
      try { localStorage.removeItem(key); } catch { /* session only */ }
      onDone(item, copy);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return <Dialog open title={t('storage.relocate')} required={busy} onClose={close}
    footer={<>
      <button className="btn" disabled={busy} onClick={close}>{t('common.cancel')}</button>
      <button className="btn btn-primary" disabled={busy} onClick={submit}>
        {busy ? t('storage.checking') : error ? t('common.retry') : t(copy ? 'storage.copy' : 'storage.move')}
      </button>
    </>}>
    <div className="work-form">
      <strong style={{ overflowWrap: 'anywhere' }}>{file.name}</strong>
      <span className="hint">{locationName(file.node!, file.node_name)} · {fmtBytes(file.size ?? 0)}</span>
      <label>{t('storage.target')}
        <select className="input" disabled={busy} value={node} onChange={e => { setNode(e.target.value); setError(''); }}>
          {options.map(d => <option key={d.id} value={d.id}>{locationName(d.id, d.name)}</option>)}
        </select>
      </label>
      <label className="row-inline"><input type="checkbox" disabled={busy} checked={copy}
        onChange={e => { setCopy(e.target.checked); setError(''); }} />{t('storage.keep')}</label>
      <p className="hint">{t(copy ? 'storage.copyHint' : 'storage.moveHint')}</p>
      {error && <p role="alert" className="field-error">{error}</p>}
    </div>
  </Dialog>;
}
