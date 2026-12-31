import { useEffect, useState } from 'react';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { api, errorMessage, request } from '../../api/client';
import type { AdminUser, BackupReport, StorageOverview } from '../../api/types';
import { locationName, useStorageLocation } from '../../components/StorageLocation';
import { ListState } from '../../components/Split';
import { fmtBytes, fmtDateTime, t } from '../../i18n';
import { displayName, isAdmin } from '../../lib/settings';
import { onUploadDone } from '../../lib/files';
import { StorageBar, StorageMeter } from './AccountSection';
import { QuotaDialog } from './AdminSection';

// Use the account-linked app directory. Flow checks its own media permissions on entry.
function FlowLibrary({ manage = false }: { manage?: boolean }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void request<{state: string; apps: {id: string; url: string}[]}>('/me/apps', { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted || data.state !== 'ready') return;
        const entry = data.apps.find(app => app.id === 'flow');
        const base = new URL(entry?.url ?? 'https://flow.niuwancheng.cn/');
        if (base.protocol !== 'https:') return;
        base.hash = manage ? 'media?view=manage' : 'media';
        setUrl(base.href);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [manage]);
  if (!url) return null;
  return <a className="text-link" href={url} target="_blank" rel="noopener noreferrer">
    {t(manage ? 'storage.flowAdmin' : 'storage.flow')}
  </a>;
}

function useStorage<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [version, setVersion] = useState(0);
  const refresh = () => setVersion(value => value + 1);
  useEffect(() => onUploadDone(refresh), []);
  useEffect(() => {
    let active = true;
    setError(undefined);
    setData(undefined);
    load().then(value => {
      if (active) setData(value);
    }).catch(e => {
      if (active) setError(errorMessage(e));
    });
    return () => { active = false; };
  }, [version, load]);
  return { data, error, refresh };
}

export function PersonalStorage() {
  const { data, error, refresh } = useStorage(api.filesUsage);
  const location = useStorageLocation(data);
  const nodes = useStorage(api.storageNodes);
  if (!data) return <ListState loading={!error} error={error} onRetry={refresh} />;
  return <section className="storage-view">
    <div className="hub-heading">
      <h2>{t('profile.fileStorage')}</h2>
      <a href="#/files">{t('files.all')}<ChevronRight size={16} /></a>
    </div>
    <StorageBar kind="files" s={data} />
    {location.picker}
    <div className="hub-heading">
      <h2>{t('storage.nodes')}</h2>
      <button className="icon-btn" onClick={() => { refresh(); nodes.refresh(); }} aria-label={t('recent.refresh')}><RefreshCw size={16} /></button>
    </div>
    {!nodes.data ? <ListState loading={!nodes.error} error={nodes.error} onRetry={nodes.refresh} /> :
      <div className="storage-rows">
        {nodes.data.items.map(node => (
          <div key={node.id} className="storage-row">
            <span>{locationName(node.id, data.destinations?.find(d => d.id === node.id)?.name)}
              <small>{t('storage.capacity', { used: fmtBytes(node.used_bytes),
                free: node.free_bytes === null ? t('storage.unspecified') : fmtBytes(node.free_bytes) })}</small>
              {node.status !== 'online' && <small>{t(`storage.hint.${node.status}`)}</small>}
            </span>
            <span className={node.status === 'online' ? 'chip chip-accent' : 'chip'}>{t(`storage.state.${node.status}`)}</span>
          </div>
        ))}
      </div>}
    <p className="hint">{t('storage.available', {
      free: fmtBytes(Math.max(0, data.quota_bytes - data.used_bytes)), max: fmtBytes(data.max_file_bytes),
    })}</p>
    <div className="storage-rows">
      {data.categories?.map(({ category, count, bytes }) => (
        <a key={category} className="storage-row" href={category === 'attachments' ? '#/reqs' : '#/files?view=' + category}>
          <span>{t(`storage.${category}`)} <small>{t('settings.storage.files', { count })}</small></span>
          <span className="num">{fmtBytes(bytes)}</span><ChevronRight size={16} />
        </a>
      ))}
      <a className="storage-row" href="#/files?view=largest">{t('storage.largest')}<ChevronRight size={16} /></a>
    </div>
    {isAdmin() && <PersonalBackup />}
    <h2>{t('settings.account.imageStorage')}</h2>
    <StorageMeter />
    <FlowLibrary />
    {isAdmin() && <a className="text-link" href="#/settings/storage-admin">{t('storage.admin')}</a>}
  </section>;
}

function BackupStatus({ kind, report }: { kind: 'snapshot' | 'drill'; report?: BackupReport | null }) {
  const stale = report && kind === 'snapshot' && Date.now() / 1000 - report.at > 36 * 3600;
  const state = !report ? 'unknown' : !report.passed ? 'failed' : stale ? 'overdue' : 'passed';
  return <div className="storage-row">
    <span>{t(`backup.${kind}`)}
      {report && <small>{fmtDateTime(new Date(report.at * 1000))}</small>}
      {kind === 'drill' && report?.passed && report.samples != null && report.locations != null &&
        <small>{t('backup.coverage', { count: report.samples, locations: report.locations })}</small>}
    </span>
    <span className={state === 'failed' || state === 'overdue' ? 'text-danger' : ''}>{t(`backup.${state}`)}</span>
  </div>;
}

function BackupSummary({ overview }: { overview: StorageOverview }) {
  return <>
    <h2>{t('backup.title')}</h2>
    <div className="storage-rows">
      <BackupStatus kind="snapshot" report={overview.snapshot} />
      <BackupStatus kind="drill" report={overview.drill} />
    </div>
    <p className="hint">{t('backup.scope')}</p>
  </>;
}

function PersonalBackup() {
  const { data, error, refresh } = useStorage(api.storageOverview);
  if (!data) return <ListState loading={!error} error={error} onRetry={refresh} />;
  return <BackupSummary overview={data} />;
}

const loadAdmin = () => Promise.all([api.storageOverview(), api.listUsers()]);

export function AdminStorage() {
  const { data, error, refresh } = useStorage(loadAdmin);
  const [selected, setSelected] = useState<AdminUser | null>(null);
  if (!data) return <ListState loading={!error} error={error} onRetry={refresh} />;
  const [overview, users] = data;
  return <section className="storage-view">
    <div className="hub-heading">
      <h2>{t('storage.admin')}</h2>
      <button className="icon-btn" onClick={refresh} aria-label={t('recent.refresh')}><RefreshCw size={16} /></button>
    </div>
    <div className="storage-rows">
      <div className="storage-row"><span>{t('storage.default')}</span>{t(`storage.${overview.default_backend}`)}</div>
      {overview.stores.map(store => (
        <div key={store.backend || 'unknown'} className="storage-row">
          <span>{store.name ?? (store.backend === 'local' || store.backend === 's3' ? t(`storage.${store.backend}`) : store.backend || t('storage.unknown'))} <small>{t('settings.storage.files', { count: store.count })}</small></span>
          <span className="num">{fmtBytes(store.bytes)}</span>
        </div>
      ))}
      {overview.free_bytes !== null && <div className="storage-row">
        <span>{t('storage.disk')}</span>
        <span className={overview.free_bytes <= overview.min_free_bytes ? 'text-danger' : 'num'}>{fmtBytes(overview.free_bytes)}</span>
      </div>}
      <div className="storage-row"><span>{t('storage.reserve')}</span>{fmtBytes(overview.min_free_bytes)}</div>
      <div className="storage-row"><span>{t('storage.max')}</span>{fmtBytes(overview.max_file_bytes)}</div>
    </div>
    <BackupSummary overview={overview} />
    <h2>{t('settings.users.fileQuota')}</h2>
    <p className="hint">{t('storage.defaultQuota', { total: fmtBytes(overview.default_quota) })}</p>
    <div className="storage-rows">
      {users.map(user => user.files_storage && (
        <button type="button" key={user.id} className="storage-row" onClick={() => setSelected(user)}>
          <span>{displayName(user)} <small>{user.email}</small></span>
          <span className="num">{fmtBytes(user.files_storage.used_bytes)} / {fmtBytes(user.files_storage.quota_bytes)}</span>
          <ChevronRight size={16} />
        </button>
      ))}
    </div>
    <FlowLibrary manage />
    <QuotaDialog kind="files" user={selected} onClose={() => setSelected(null)} onSaved={() => {
      setSelected(null);
      refresh();
    }} />
  </section>;
}
