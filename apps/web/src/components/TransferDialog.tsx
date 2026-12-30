import { useStorageLocation } from './StorageLocation';
import { useEffect, useRef, useState } from 'react';
import { Capacitor, registerPlugin } from '@capacitor/core';
import { QrCode } from './QrCode';
import { FileUp, Laptop, LayoutGrid, Link2, QrCode as QrIcon, ScanLine, Send, Smartphone, X } from 'lucide-react';
import { TransferScanner } from './TransferScanner';
import { navigate, useRoute } from '../lib/router';
import { FolderBrowser, useFolderListing } from './FolderBrowser';
import { uploadFile } from '../lib/files';
import { errorMessage } from '../api/client';
import { PaneHeader } from './Split';
import { Dialog } from './Dialog';
import { fmtBytes, t } from '../i18n';
import { getBaseUrl, getUser } from '../lib/settings';
import { base64, randomId, Transfer, type Discovery, type Peer, type Progress, type Result, type Settings } from '../lib/transfer';

const documents = registerPlugin<{
  create(options: { name: string }): Promise<void>;
  write(options: { data: string }): Promise<void>;
  finish(options: { success: boolean }): Promise<void>;
}>('TransferDocument');

async function save(file: File, progress: (bytes: number) => void) {
  if (Capacitor.getPlatform() === 'android') {
    await documents.create({ name: file.name });
    const chunk = 384 * 1024;
    try {
      for (let pos = 0; pos < file.size; pos += chunk) {
        await documents.write({ data: await base64(file.slice(pos, pos + chunk)) });
        progress(Math.min(file.size, pos + chunk));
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
    if (saved.label && Number.isInteger(saved.limit) && saved.limit >= 1 && saved.limit <= 1024) return { ...saved, device: saved.device || randomId() };
  } catch { /* ignore invalid settings */ }
  return { label, limit: 128, strict: false, device: randomId() };
}

interface RecordItem {
  device?: string;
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

export function SaveReceived({ file, onSaved, saving, setSaving, open = false }: {
  open?: boolean;
  file: File;
  onSaved: (name: string, folder: string | null) => void;
  saving: boolean;
  setSaving: (value: boolean) => void;
}) {
  const [choose, setChoose] = useState(open);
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
    {saving && <div role="status">
      {sent >= file.size ? t('transfer.persist') : t('transfer.saving') + ' ' + fmtBytes(sent) + ' / ' + fmtBytes(file.size)}
      <progress value={sent < file.size ? sent : undefined} max={file.size || 1} aria-label={t('transfer.saving')} />
    </div>}
    <div className="file-paging">
      <button className="btn" disabled={saving} onClick={() => setChoose(false)}>{t('common.cancel')}</button>
      <button className="btn btn-primary" disabled={saving || !listing.ready || !location.ready} onClick={() => void store()}>
        {t(saving ? 'transfer.saving' : 'storage.confirm')}
      </button>
    </div>
  </section>;
}

function TransferProgress({ progress, strict, accept, cancel }: {
  progress: Progress; strict: boolean; accept: () => void; cancel: () => void;
}) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(interval);
  }, []);
  const { peer, sending, phase, size, bytes, updated, started, confirming } = progress;
  const incoming = !sending && phase === 'waiting';
  const active = phase === 'direct' || phase === 'relay';
  const idle = Math.max(0, Math.floor((now - updated) / 1000));
  const speed = bytes / Math.max(0.5, (Math.max(now, updated) - started) / 1000);
  const percent = size ? Math.min(99, Math.floor(100 * bytes / size)) : 0;
  const finalizing = active && (confirming || !sending) && bytes === size;
  return <section className="transfer-progress">
    <strong>{t(sending ? 'transfer.to' : 'transfer.from')} {peer.settings.label}</strong>
    <div>{progress.name} · {fmtBytes(size)}</div>
    {incoming ? <div className="transfer-actions">
      <button className="btn" onClick={cancel}>{t('transfer.reject')}</button>
      <button className="btn btn-primary" onClick={accept}>{t('transfer.accept')}</button>
    </div> : <>
      <div className="transfer-metrics" role="status">
        <strong>{finalizing ? t(sending ? 'transfer.pending' : 'transfer.finalize') : t(`transfer.${phase}`)}</strong>
        {active && !finalizing ? <b>{percent}%</b> : <span>{t('transfer.elapsed', { sec: idle })}</span>}
      </div>
      <progress max={100} value={active && !finalizing ? percent : undefined} aria-label={t('transfer.title')} />
      {active && <div className="transfer-metrics num">
        <span>{fmtBytes(bytes)} / {fmtBytes(size)}</span>
        {!finalizing && speed > 0 && idle < 5 && <span>{fmtBytes(Math.round(speed))}/s · {t('transfer.eta', { sec: Math.ceil((size - bytes) / speed) })}</span>}
      </div>}
      {phase === 'connecting' && <p className="hint">{t(strict || peer.settings.strict ? 'transfer.strict' : 'transfer.auto')}</p>}
      {(active || phase === 'connecting') && idle >= 5 && <p className="hint">{t('transfer.stalled', { sec: idle })}</p>}
      <button className="btn" onClick={cancel}>{t('common.cancel')}</button>
    </>}
  </section>;
}

export function DevicesPage() {
  return <div className="single-page">
    <div className="page-wrap hub device-center">
      <PaneHeader title={t('devices.title')}><a className="btn hub-nav" href="#/apps"><LayoutGrid size={16} aria-hidden />{t('home.apps')}</a></PaneHeader>
      <TransferDialog page />
    </div>
  </div>;
}

export function TransferDialog({ onClose, onStored, page = false }: { onClose?: () => void; onStored?: () => void; page?: boolean }) {
  const key = 'note.transfer.' + getBaseUrl() + '.' + getUser()?.id;
  const historyKey = key + '.history';
  const [history, setHistory] = useState(() => readHistory(historyKey));
  const [settings, setSettings] = useState(() => readSettings(key));
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const peers = discovery?.peers;
  const paired = discovery?.paired;
  const route = useRoute();
  const linkCode = page ? route.query.get('pair') : null;
  const [scanning, setScanning] = useState(false);
  const [showCode, setShowCode] = useState(false);
  const [pairError, setPairError] = useState('');
  const [pairing, setPairing] = useState(false);
  const pairUrl = new URL('../../#/devices?pair=', getBaseUrl() + '/').href;
  const [progress, setProgress] = useState<Progress>();
  const [result, setResult] = useState<Result>();
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string>();
  const [resume, setResume] = useState(0);
  const [textMode, setTextMode] = useState(false);
  const [message, setMessage] = useState('');
  const [received, setReceived] = useState('');
  const [limit, setLimit] = useState(String(settings.limit));
  const [last, setLast] = useState<{ device: string; file: File; text: boolean }>();
  const [picked, setPicked] = useState<File>();
  const [localBytes, setLocalBytes] = useState<number>();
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
    setDiscovery(null);
    setPairing(false);
    selected.current = null;
    let latest: Progress | undefined;
    const transfer = new Transfer(settings, state => {
      setDiscovery(state);
      if (state?.paired || !state) {
        setPairing(false);
        setScanning(false);
        setShowCode(false);
        setPairError('');
      }
    }, next => {
      if (next) {
        latest = next;
        setScanning(false);
      }
      setProgress(next);
    }, outcome => {
      setSavedAt(undefined);
      setResult(outcome);
      if (latest?.sending && !outcome.error) {
        if (latest.peer.settings.device && outcome.sent) {
          setLast({ device: latest.peer.settings.device, file: outcome.sent, text: !!latest.textMode });
        }
        if (latest.textMode) setMessage('');
        else setPicked(undefined);
      }
      if (latest && !outcome.error && ['relay','direct'].includes(latest.phase)) {
        const entry = {
          device: latest.peer.settings.device, peer: latest.peer.settings.label, sent: latest.sending, bytes: latest.size,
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
    let frozenAt = 0;
    const freeze = () => { frozenAt = Date.now(); };
    const reconnect = (event: Event) => {
      if (event.type !== 'resume' && document.hidden) return;
      if (transfer.stale || (frozenAt && Date.now() - frozenAt > 15000)) setResume(n => n + 1);
      frozenAt = 0;
    };
    document.addEventListener('freeze', freeze);
    document.addEventListener('visibilitychange', reconnect);
    document.addEventListener('resume', reconnect);
    window.addEventListener('pageshow', restore);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('freeze', freeze);
      document.removeEventListener('visibilitychange', reconnect);
      document.removeEventListener('resume', reconnect);
      window.removeEventListener('pageshow', restore);
      window.removeEventListener('pagehide', leave);
      transfer.close();
    };
  }, [key, resume]);
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(settings)); } catch { /* Session only. */ }
    const transfer = session.current;
    // 旧服务不支持原地更新时，沿用重新注册窗口的方式。
    void transfer?.configure(settings).catch(() => {
      if (session.current === transfer) setResume(n => n + 1);
    });
  }, [settings, key]);
  useEffect(() => {
    if (!file) session.current?.ready();
  }, [file]);

  function pair(code: string) {
    const transfer = session.current;
    selected.current = null;
    setScanning(false);
    if (!transfer || !/^[0-9a-f]{32}$/.test(code)) {
      setPairError(t('transfer.noCode'));
      return;
    }
    setPairing(true);
    setPairError('');
    void transfer.pair(code).catch(() => {
      if (session.current !== transfer) return;
      setPairing(false);
      setPairError(t('transfer.pairFailed'));
    });
  }
  useEffect(() => {
    if (linkCode === null || !discovery || progress || file) return;
    navigate('/devices', true);
    if (!paired && discovery.pairCode) pair(linkCode);
  }, [linkCode, discovery, progress, file, paired]);

  const valid = Number.isInteger(+limit) && +limit >= 1 && +limit <= 1024;
  const selectFile = (file: File) => {
    setPicked(file);
    setTextMode(false);
    setResult(undefined);
    const target = selected.current;
    selected.current = null;
    if (target && peers?.some(peer => peer.id === target.id && !peer.busy)) session.current?.send(target, file);
  };
  const frequency = (peer: Peer) => history.filter(row => row.device
    ? row.device === peer.settings.device : row.peer === peer.settings.label).length;
  const ordered = [...(peers ?? [])].sort((a, b) =>
    Number(!!a.busy) - Number(!!b.busy) || frequency(b) - frequency(a) || a.settings.label.localeCompare(b.settings.label));
  const matches = last && ordered.filter(peer => peer.settings.device === last.device);
  const repeat = matches?.length === 1 ? matches[0] : undefined;
  const content = (
      <div className="transfer">
        {progress ? (
          <TransferProgress progress={progress} strict={settings.strict} accept={() => session.current?.accept()} cancel={() => session.current?.cancel()} />
        ) : scanning ? (
          <TransferScanner onClose={() => setScanning(false)}
            onScan={text => pair(text.startsWith(pairUrl) ? text.slice(pairUrl.length) : '')} />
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
                </>}
                <SaveReceived file={file} saving={saving} setSaving={setSaving} onSaved={(name, folder) => {
                  setResult({ text: t('storage.saved', { name }) });
                  onStored?.();
                  setSavedAt(folder ? '#/files/' + folder : '#/files');
                }} />
                <button className="btn btn-primary" disabled={saving} onClick={async () => {
                  setSaving(true);
                  try {
                    setLocalBytes(0);
                    await save(file, setLocalBytes);
                    setResult({ text: t(Capacitor.getPlatform() === 'android' ? 'common.saved' : 'transfer.localStarted') });
                  } catch (e) {
                    const reason = e instanceof Error ? e.message : '';
                    const full = /no_space|ENOSPC|quota/i.test(reason);
                    setResult({ text: t(full ? 'transfer.noSpace' : 'transfer.saveFailed'), download: file, error: true });
                  } finally { setSaving(false); setLocalBytes(undefined); }
                }}>{localBytes !== undefined ? t('transfer.saving') : t('storage.localSave')}</button>
                {localBytes !== undefined && <div role="status">
                  {fmtBytes(localBytes)} / {fmtBytes(file.size)}
                  <progress value={localBytes} max={file.size || 1} />
                </div>}
                {!saving && <button className="btn" onClick={() => setResult(undefined)}>{t('transfer.finish')}</button>}
              </>
            ) : (
              <>
                <div className="device-caption">
                  <strong>{t('transfer.this')} · {settings.label}</strong>
                  {page ? !paired && <span className="chip chip-accent">{peers ? t('devices.online', { count: peers.length }) : t('transfer.discover')}</span>
                    : <a href="#/devices" onClick={onClose} className="text-link">{t('devices.title')}</a>}
                </div>
                {pairError && <div className="field-error" role="alert">{pairError}</div>}
                {paired ? <div className="transfer-paired" role="status">
                  <Link2 size={18} />
                  <strong>{peers?.length ? t('transfer.paired', { peer: peers[0].settings.label }) : t('transfer.unreachable')}</strong>
                  <button className="text-link" onClick={() => void session.current?.unpair(paired)
                    .catch(() => setPairError(t('transfer.failed')))}>{t('transfer.unpair')}</button>
                </div> : pairing ? <div role="status">{t('transfer.pairing')}</div> :
                  discovery?.pairCode && <div className="transfer-pair-actions">
                    <button className="btn btn-primary" onClick={() => { setPairError(''); setScanning(true); }}>
                      <ScanLine size={18} />{t('transfer.scan')}
                    </button>
                    <button className="btn" aria-expanded={showCode} onClick={() => setShowCode(!showCode)}>
                      <QrIcon size={17} />{t('transfer.myCode')}
                    </button>
                  </div>}
                {discovery?.pairCode && !paired && !pairing && <div className="transfer-discover" data-open={showCode}>
                  <QrCode size={164} text={pairUrl + discovery.pairCode} label={t('transfer.myCode')} />
                  <div><strong>{t('transfer.scanTitle')}</strong><p className="hint">{t('transfer.qrHint')}</p>
                    <button className="text-link" onClick={() => { setPairError(''); setScanning(true); }}>
                      <ScanLine size={16} />{t('transfer.scan')}
                    </button>
                  </div>
                </div>}
                <div className="transfer-tabs">
                  <button className="chip-tab" aria-pressed={!textMode} onClick={() => setTextMode(false)}>{t('transfer.file')}</button>
                  <button className="chip-tab" aria-pressed={textMode} onClick={() => setTextMode(true)}>{t('transfer.textTab')}</button>
                </div>
                {textMode ? <textarea className="input" maxLength={128000} placeholder={t('transfer.paste')}
                  value={message} onChange={e => setMessage(e.target.value)} /> :
                  <div className="transfer-pick" onDragOver={e => e.preventDefault()} onDrop={e => {
                    e.preventDefault();
                    selected.current = null;
                    if (e.dataTransfer.files[0]) selectFile(e.dataTransfer.files[0]);
                  }}>
                    <button type="button" onClick={() => { selected.current = null; input.current?.click(); }}>
                      <FileUp size={22} />
                      <span>{picked ? <><strong>{picked.name}</strong><small>{fmtBytes(picked.size)} · {t('transfer.change')}</small></> : t('transfer.pickFirst')}</span>
                    </button>
                    {picked && <button className="icon-btn" aria-label={t('common.cancel')} onClick={() => setPicked(undefined)}><X size={16} /></button>}
                  </div>}
                <input type="file" ref={input} hidden onChange={event => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) selectFile(file);
                }} />
                {!peers ? <div role="status" className="hint">{t('transfer.connectingHint')}</div> :
                  pairing || !peers.length ? !paired && !pairing && <p className="hint" role="status">{t('transfer.discover')}…</p> : <div className="transfer-devices">
                  {!paired && <strong>{t(textMode || picked ? 'transfer.choose' : 'transfer.ready')}</strong>}
                  {last && repeat && !repeat.busy && !picked && !message && valid && (
                    <button className="btn transfer-peer" onClick={() => {
                      setResult(undefined);
                      session.current?.send(repeat, last.file, last.text);
                    }}>
                      <Send size={16} />
                      <span>{t('transfer.again', { peer: repeat.settings.label })}
                        <small>{last.text ? t('transfer.textTab') : last.file.name} · {fmtBytes(last.file.size)}</small>
                      </span>
                    </button>
                  )}
                  {ordered.map(peer => (
                    <button key={peer.id} className="btn transfer-peer" disabled={peer.busy || !valid || (textMode && !message.trim())}
                      onClick={() => {
                        setResult(undefined);
                        if (textMode) {
                          session.current?.send(peer, new File([message], 'Note-Text.txt', { type: 'text/plain' }), true);
                        } else if (picked) {
                          session.current?.send(peer, picked);
                        } else {
                          selected.current = peer;
                          input.current?.click();
                        }
                      }}>
                      {peer.settings.label.includes(t('transfer.phone')) ? <Smartphone size={20} /> : <Laptop size={20} />}
                      <span>{peer.settings.label}<small>{t('transfer.limit')} {Math.min(settings.limit, peer.settings.limit)} MB</small></span>
                      {!peer.busy && <Send size={15} />}
                      {t(peer.busy ? 'transfer.busy' : textMode || picked ? 'transfer.sendText' : 'transfer.pick')}
                    </button>
                  ))}
                  </div>}
                <details className="transfer-options">
                  <summary>{t('transfer.options')}</summary>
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
                </details>
              </>
            )}
          </>
        )}
      </div>
  );
  if (!page) return <Dialog open title={t('transfer.title')} required={saving || !!progress} onClose={() => onClose?.()}>{content}</Dialog>;
  return <>
    <section className="device-panel">{content}</section>
    <section>
      <div className="hub-heading">
        <h2>{t('devices.history')}</h2>
        {!!history.length && <button className="text-link" onClick={() => {
          localStorage.removeItem(historyKey);
          setHistory([]);
          setLast(undefined);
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
