import { useStorageLocation } from './StorageLocation';
import { useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Laptop, Send, Smartphone } from 'lucide-react';
import { FolderBrowser, useFolderListing } from './FolderBrowser';
import { uploadFile } from '../lib/files';
import { errorMessage } from '../api/client';
import { PaneHeader } from './Split';
import { Dialog } from './Dialog';
import { fmtBytes, t } from '../i18n';
import { getBaseUrl, getUser } from '../lib/settings';
import { base64, randomId, Transfer, type Peer, type Progress, type Result, type Settings } from '../lib/transfer';

const documents = registerPlugin<{
  create(options: { name: string }): Promise<void>;
  write(options: { data: string }): Promise<void>;
  finish(options: { success: boolean }): Promise<void>;
}>('TransferDocument');

async function save(file: File) {
  if (Capacitor.getPlatform() === 'android') {
    await documents.create({ name: file.name });
    const chunk = 384 * 1024;
    try {
      for (let pos = 0; pos < file.size; pos += chunk) {
        await documents.write({ data: await base64(file.slice(pos, pos + chunk)) });
      }
      await documents.finish({ success: true });
    } catch (e) {
      await documents.finish({ success: false }).catch(() => {});
      throw e;
    }
  } else {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
}

function readSettings(key: string): Settings {
  const phone = /Android|iPhone|iPad/.test(navigator.userAgent);
  const label = (phone ? t('transfer.phone') : t('transfer.computer')) + ' · ' + randomId().slice(0, 4);
  try {
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    if (saved.label && Number.isInteger(saved.limit) && saved.limit >= 1 && saved.limit <= 1024) return saved;
  } catch { /* ignore invalid settings */ }
  return { label, limit: 128, strict: false };
}

interface RecordItem {
  peer: string;
  sent: boolean;
  bytes: number;
  when: number;
  direct: boolean;
}

function readHistory(key: string): RecordItem[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(rows) ? rows.slice(0, 20) : [];
  } catch { return []; }
}

function SaveReceived({ file, onSaved, saving, setSaving }: {
  file: File;
  onSaved: (name: string, folder: string | null) => void;
  saving: boolean;
  setSaving: (value: boolean) => void;
}) {
  const [choose, setChoose] = useState(false);
  const [folder, setFolder] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(0);
  const listing = useFolderListing(folder, choose);
  const location = useStorageLocation(listing.list?.usage);
  async function store() {
    if (saving || !listing.ready || !location.ready) return;
    setSaving(true);
    setSent(0);
    setError('');
    try {
      const item = await uploadFile(file, file.name, folder, setSent, undefined, undefined, location.node);
      onSaved(item.name, folder);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  if (!choose) return <button className="btn" disabled={saving} onClick={() => setChoose(true)}>{t('storage.save')}</button>;
  return <section className="store-received">
    <strong>{t('storage.destination')}</strong>
    <fieldset disabled={saving}>
      <FolderBrowser at={folder} onAt={setFolder} listing={listing} />
      {location.picker}
    </fieldset>
    {error && <p className="field-error" role="alert">{error}</p>}
    {saving && <progress value={sent} max={file.size || 1} aria-label={t('transfer.saving')} />}
    <div className="file-paging">
      <button className="btn" disabled={saving} onClick={() => setChoose(false)}>{t('common.cancel')}</button>
      <button className="btn btn-primary" disabled={saving || !listing.ready || !location.ready} onClick={() => void store()}>
        {t(saving ? 'transfer.saving' : 'storage.confirm')}
      </button>
    </div>
  </section>;
}

export function DevicesPage() {
  return <div className="single-page">
    <div className="page-wrap hub device-center">
      <PaneHeader title={t('devices.title')}><a className="btn" href="#/apps">{t('home.apps')}</a></PaneHeader>
      <TransferDialog page />
    </div>
  </div>;
}

export function TransferDialog({ onClose, onStored, page = false }: { onClose?: () => void; onStored?: () => void; page?: boolean }) {
  const key = 'note.transfer.' + getBaseUrl() + '.' + getUser()?.id;
  const historyKey = key + '.history';
  const [history, setHistory] = useState(() => readHistory(historyKey));
  const [settings, setSettings] = useState(() => readSettings(key));
  const [peers, setPeers] = useState<Peer[] | null>(null);
  const [progress, setProgress] = useState<Progress>();
  const [result, setResult] = useState<Result>();
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string>();
  const [resume, setResume] = useState(0);
  const [textMode, setTextMode] = useState(false);
  const [message, setMessage] = useState('');
  const [received, setReceived] = useState('');
  const [limit, setLimit] = useState(String(settings.limit));
  const selected = useRef<Peer | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const session = useRef<Transfer | null>(null);
  const file = result?.download;
  useEffect(() => {
    let active = true;
    setReceived('');
    if (file?.name === 'Note-Text.txt' && file.size <= 512 * 1024) {
      void file.text().then(text => { if (active) setReceived(text); }).catch(() => {});
    }
    return () => { active = false; };
  }, [file]);
  useEffect(() => {
    localStorage.setItem(key, JSON.stringify(settings));
    if (file) return;
    setPeers(null);
    let latest: Progress | undefined;
    const transfer = new Transfer(settings, setPeers, next => {
      if (next) latest = next;
      setProgress(next);
    }, outcome => {
      setSavedAt(undefined);
      setResult(outcome);
      if (latest && !outcome.error && ['relay','direct'].includes(latest.phase)) {
        const entry = {
          peer: latest.peer.settings.label, sent: latest.sending, bytes: latest.size,
          when: Date.now(), direct: latest.phase === 'direct',
        };
        const rows = [entry, ...readHistory(historyKey)].slice(0, 20);
        setHistory(rows);
        try { localStorage.setItem(historyKey, JSON.stringify(rows)); } catch { /* Transfer already completed. */ }
      }
      latest = undefined;
    });
    session.current = transfer;
    // Only register a window that survived the mount/cleanup cycle.
    queueMicrotask(() => void transfer.start());
    const leave = () => transfer.close();
    const restore = (e: PageTransitionEvent) => { if (e.persisted) setResume(n => n + 1); };
    window.addEventListener('pageshow', restore);
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('pagehide', leave);
      transfer.close();
    };
  }, [settings, key, file, resume]);

  const valid = Number.isInteger(+limit) && +limit >= 1 && +limit <= 1024;
  const percent = progress && progress.size ? Math.floor(100 * progress.bytes / progress.size) : 0;
  const content = (
      <div className="transfer">
        {progress ? (
          <>
            <strong>{progress.sending ? t('transfer.to') : t('transfer.from')} {progress.peer.settings.label}</strong>
            <div>{progress.name} · {fmtBytes(progress.size)}</div>
            {progress.phase !== 'waiting' || progress.sending ? (
              <div role="status">
                {t(`transfer.${progress.phase}`)}
                {['direct', 'relay'].includes(progress.phase) && (
                  <><span> · {percent}%</span><progress max="100" value={percent} /></>
                )}
              </div>
            ) : <button className="btn btn-primary" onClick={() => session.current?.accept()}>{t('transfer.accept')}</button>}
            <button className="btn" onClick={() => session.current?.cancel()}>{t('common.cancel')}</button>
          </>
        ) : (
          <>
            {result && <div role="status" className={result.error ? 'field-error' : ''}>{result.text}</div>}
            {savedAt && <a className="text-link" href={savedAt} onClick={onClose}>{t('storage.locate')}</a>}
            {file ? (
              <>
                <strong>{file.name} · {fmtBytes(file.size)}</strong>
                {received && !saving && <>
                  <textarea readOnly className="input" value={received} onFocus={e => e.target.select()} />
                  <button className="btn" onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(received);
                      setResult({ text: t('transfer.copied'), download: file });
                    } catch { setResult({ text: t('transfer.copyFail'), download: file, error: true }); }
                  }}>{t('common.copy')}</button>
                  {/^https?:\/\/[^\s]+$/i.test(received.trim()) &&
                    <a className="btn" href={received.trim()} target="_blank" rel="noopener noreferrer">{t('transfer.open')}</a>}
                  <button className="btn" onClick={() => setResult(undefined)}>{t('common.back')}</button>
                </>}
                <SaveReceived file={file} saving={saving} setSaving={setSaving} onSaved={(name, folder) => {
                  setResult({ text: t('storage.saved', { name }) });
                  onStored?.();
                  setSavedAt(folder ? '#/files/' + folder : '#/files');
                }} />
                <button className="btn btn-primary" disabled={saving} onClick={async () => {
                  setSaving(true);
                  try {
                    await save(file);
                    setResult({ text: t('common.saved') });
                  } catch {
                    setResult({ text: t('transfer.saveFailed'), download: file, error: true });
                  } finally { setSaving(false); }
                }}>{saving ? t('transfer.saving') : t('storage.localSave')}</button>
              </>
            ) : (
              <>
                <div className="device-caption">
                  <strong>{t('transfer.this')} · {settings.label}</strong>
                  {page ? <span className="chip chip-accent">{t('devices.online', { count: peers?.length ?? 0 })}</span>
                    : <a href="#/devices" onClick={onClose} className="text-link">{t('devices.title')}</a>}
                </div>
                <label><input type="checkbox" checked={textMode} onChange={e => setTextMode(e.target.checked)} /> {t('transfer.text')}</label>
                {textMode && <textarea className="input" maxLength={128000} placeholder={t('transfer.paste')}
                  value={message} onChange={e => setMessage(e.target.value)} />}
                {!peers?.length && <div role="status">{peers ? t('transfer.empty') : t('transfer.search')}</div>}
                {peers?.map(peer => (
                  <button key={peer.id} className="btn transfer-peer" disabled={!valid || (textMode && !message.trim())}
                    onClick={() => {
                      if (textMode) {
                        setResult(undefined);
                        session.current?.send(peer, new File([message], 'Note-Text.txt', { type: 'text/plain' }));
                      } else {
                        selected.current = peer;
                        input.current?.click();
                      }
                    }}>
                    {peer.settings.label.includes(t('transfer.phone')) ? <Smartphone size={18} /> : <Laptop size={18} />}
                    <span>{peer.settings.label} · {Math.min(settings.limit, peer.settings.limit)} MB</span>
                    <Send size={15} /> {t(textMode ? 'transfer.sendText' : 'transfer.pick')}
                  </button>
                ))}
                <input type="file" ref={input} hidden onChange={event => {
                  const picked = event.target.files?.[0];
                  event.target.value = '';
                  if (picked && selected.current) {
                    setResult(undefined);
                    session.current?.send(selected.current, picked);
                  }
                }} />
                <div className="transfer-settings">
                  <label>{t('transfer.device')}
                    <input className="input" type="text" defaultValue={settings.label} maxLength={32}
                      onBlur={event => {
                        const label = event.currentTarget.value.trim() || settings.label;
                        event.currentTarget.value = label;
                        if (label !== settings.label) setSettings(prev => ({ ...prev, label }));
                      }} />
                  </label>
                  <label>{t('transfer.limit')}
                    <input className="input" type="number" min="1" max="1024" value={limit}
                      onChange={event => setLimit(event.target.value)}
                      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
                      onBlur={() => { if (valid && +limit !== settings.limit) setSettings(prev => ({ ...prev, limit: +limit })); }} />
                    MB
                  </label>
                  {!valid && <p className="field-error">{t('transfer.range')}</p>}
                  <label>
                    <input type="checkbox" checked={settings.strict}
                      onChange={event => setSettings({ ...settings, strict: event.target.checked })} />
                    {t('transfer.strict')}
                  </label>
                  <p className="hint">{settings.strict ? t('transfer.strictHint') : t('transfer.autoHint')}</p>
                </div>
              </>
            )}
          </>
        )}
      </div>
  );
  if (!page) return <Dialog open title={t('transfer.title')} required={saving} onClose={() => onClose?.()}>{content}</Dialog>;
  return <>
    <section className="device-panel">{content}</section>
    <section>
      <div className="hub-heading">
        <h2>{t('devices.history')}</h2>
        {!!history.length && <button className="text-link" onClick={() => {
          localStorage.removeItem(historyKey);
          setHistory([]);
        }}>{t('devices.clear')}</button>}
      </div>
      {!history.length && <p className="hint">{t('devices.empty')}</p>}
      {history.map(row => <div key={row.when} className="hub-row hub-note">
        <Send size={18} />
        <span><strong>{t(row.sent ? 'transfer.to' : 'transfer.from')} {row.peer}</strong>
          <small>{fmtBytes(row.bytes)} · {t(row.direct ? 'devices.direct' : 'devices.relay')}</small>
        </span>
        <time>{new Date(row.when).toLocaleDateString()}</time>
      </div>)}
    </section>
  </>;
}
