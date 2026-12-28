import { useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { Laptop, Send, Smartphone } from 'lucide-react';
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

export function TransferDialog({ onClose }: { onClose: () => void }) {
  const key = 'note.transfer.' + getBaseUrl() + '.' + getUser()?.id;
  const [settings, setSettings] = useState(() => readSettings(key));
  const [peers, setPeers] = useState<Peer[] | null>(null);
  const [progress, setProgress] = useState<Progress>();
  const [result, setResult] = useState<Result>();
  const [saving, setSaving] = useState(false);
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
    const transfer = new Transfer(settings, setPeers, setProgress, setResult);
    session.current = transfer;
    void transfer.start();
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
  return (
    <Dialog open title={t('transfer.title')} required={saving} onClose={onClose}>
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
            {file ? (
              <>
                <strong>{file.name} · {fmtBytes(file.size)}</strong>
                {received && <>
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
                <button className="btn btn-primary" disabled={saving} onClick={async () => {
                  setSaving(true);
                  try {
                    await save(file);
                    setResult({ text: t('common.saved') });
                  } catch {
                    setResult({ text: t('transfer.saveFailed'), download: file, error: true });
                  } finally { setSaving(false); }
                }}>{saving ? t('transfer.saving') : t('common.save')}</button>
              </>
            ) : (
              <>
                <div className="muted">{t('transfer.this')} {settings.label}</div>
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
    </Dialog>
  );
}
