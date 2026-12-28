import { useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, ChevronRight, Cloud, Laptop, RefreshCw } from 'lucide-react';
import { errorMessage, request } from '../api/client';
import { ConfirmDialog } from '../components/Dialog';
import { PaneHeader } from '../components/Split';
import { WorkDialog, type Handoff } from '../components/WorkDialog';
import { relTime, t } from '../i18n';
import { useData } from '../lib/data';

interface Job {
  id: string;
  name: string | null;
  target: 'work' | 'dsh' | 'cloud';
  source: string;
  space: string | null;
  note: boolean;
  created: number;
  expires: number;
  result: string | null;
  device?: string | null;
  chat?: string | null;
  revoked: boolean;
  status: 'saved' | 'removed' | 'claimed' | 'pending' | 'expired' | 'revoked' | 'changed' | 'missing' | 'generated';
}

function active(job: Job) {
  return ['pending', 'claimed', 'generated'].includes(job.status);
}

export function Tasks({ compact = false }: { compact?: boolean }) {
  const [jobs, setJobs] = useState<Job[]>();
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Job>();
  const [dialog, setDialog] = useState<{ job: Job; handoff?: Handoff; manualJob?: string }>();
  const [filter, setFilter] = useState<'all' | 'active' | 'saved'>('all');
  const { spaces } = useData();
  const refresh = () => setVersion(v => v + 1);

  useEffect(() => {
    const controller = new AbortController();
    let loading = false;
    async function load() {
      if (document.hidden || loading) return;
      loading = true;
      try {
        const { data } = await request<{ items: Job[] }>('/work/jobs', { signal: controller.signal });
        if (!controller.signal.aborted) {
          setJobs(data.items);
          setLoadError('');
        }
      } catch (e) {
        if (!controller.signal.aborted) setLoadError(errorMessage(e));
      } finally { loading = false; }
    }
    void load();
    const timer = window.setInterval(load, compact ? 30000 : 10000);
    document.addEventListener('visibilitychange', load);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', load);
    };
  }, [version, compact]);

  async function action(job: Job, operation: 'resume' | 'revoke') {
    setBusy(true);
    setError('');
    try {
      const { data } = await request<Handoff>('/work/jobs/' + job.id + '/' + operation, { method: 'POST' });
      if (operation === 'resume') setDialog({ job, handoff: data });
    } catch (e) { setError(errorMessage(e)); }
    finally { setConfirm(undefined); setBusy(false); refresh(); }
  }

  const all = jobs || [];
  const visible = compact
    ? [...all.filter(active), ...all.filter(j => j.result)].slice(0, 3)
    : all.filter(job => filter === 'all' || (filter === 'active' ? active(job) : !!job.result));
  if (compact && !visible.length) return null;

  return <section className="job-list">
    {compact ? <div className="hub-heading">
      <h2>{t('jobs.continue')}</h2><a href="#/jobs">{t('jobs.title')} <ChevronRight size={15} /></a>
    </div> : <>
      <PaneHeader title={t('jobs.title')}>
        <button className="icon-btn" aria-label={t('recent.refresh')} onClick={() => { setError(''); refresh(); }}><RefreshCw size={18} /></button>
      </PaneHeader>
      <div className="segmented">
        {(['all','active','saved'] as const).map(key => <button key={key} aria-pressed={key === filter}
          className={key === filter ? 'is-on' : ''} onClick={() => setFilter(key)}>{t(`jobs.${key}`)}</button>)}
      </div>
    </>}
    {(error || loadError) && <p role="alert" className="field-error">{error || loadError}</p>}
    {!jobs && !error && !loadError && <span className="spinner" />}
    {jobs && !visible.length && <p className="hub-empty">{t(filter === 'all' ? 'jobs.empty' : 'jobs.none')}</p>}
    {visible.map(job => {
      const title = job.name === null ? t('jobs.missing') : job.name || t('note.untitled');
      const source = job.note ? '#/recent/' + job.source : '#/files?file=' + encodeURIComponent(job.source);
      const chat = job.target !== 'dsh' && job.device && job.chat
        ? 'https://work.niuwancheng.cn/amphion-work/#/d/' + encodeURIComponent(job.device) + '/s/' + encodeURIComponent(job.chat)
        : null;
      const target = t(job.target === 'cloud' ? 'jobs.cloud' : job.target === 'dsh' ? 'jobs.paired' : 'jobs.local');
      const location = job.space ? spaces?.find(s => s.id === job.space)?.name : t('nav.inbox');
      return <article className="job-item" key={job.id}>
        <a className="hub-row hub-note" href={job.result ? '#/recent/' + job.result : compact ? '#/jobs' : source}>
          {job.result ? <CheckCircle2 /> : job.target === 'cloud' ? <Cloud /> : <Laptop />}
          <span><strong>{title}</strong>
            <small>{target} · {relTime(new Date(job.created * 1000).toISOString())}</small>
          </span>
          <span className={active(job) ? 'chip chip-accent' : 'chip'}>{t(`jobs.${job.status}`)}</span>
        </a>
        {!compact && <>
          <p className="hint">{location && t('jobs.destination', { name: location })}
            {active(job) && ' · ' + t('jobs.until', { time: new Date(job.expires * 1000).toLocaleTimeString() })}</p>
          <div className="job-actions">
            {job.result && <a className="btn btn-primary" href={'#/recent/' + job.result}>{t('jobs.view')}</a>}
            {job.status === 'pending' && <button className="btn btn-primary" disabled={busy} onClick={() => void action(job,'resume')}>{t('jobs.resume')}</button>}
            {(chat || job.status === 'claimed') && <a className="btn" target="_blank" rel="noopener noreferrer"
              href={chat ?? (job.target === 'dsh' ? 'https://www.niuwancheng.cn/dsh/' : 'https://work.niuwancheng.cn/amphion-work/#/work')}>
              {t(chat ? 'jobs.chat' : 'jobs.workspace')} <ArrowUpRight size={15} /></a>}
            {!job.result && job.status !== 'removed' && !job.revoked && job.name !== null && <button className="btn" onClick={() => setDialog({job, manualJob:job.id})}>{t('work.manual')}</button>}
            {job.name !== null && !active(job) && <button className="btn" onClick={() => setDialog({job})}>{t('jobs.new')}</button>}
            {job.name !== null && <a className="text-link" href={source}>{t(job.note ? 'work.sourceNote' : 'work.sourceFile')}</a>}
            {!job.revoked && job.expires > Date.now()/1000 && <button className="text-link" onClick={() => setConfirm(job)}>{t('jobs.revoke')}</button>}
          </div>
        </>}
      </article>;
    })}
    <ConfirmDialog open={!!confirm} title={t('jobs.revoke')} message={t('jobs.revokeHint')} confirmLabel={t('jobs.revoke')}
      busy={busy} onConfirm={() => { if (confirm) void action(confirm,'revoke'); }} onClose={() => setConfirm(undefined)} />
    {dialog && <WorkDialog note={dialog.job.note} file={{ id: dialog.job.source, name: dialog.job.name || t('note.untitled') }}
      initial={{ target:dialog.job.target, space:dialog.job.space, handoff:dialog.handoff, manualJob:dialog.manualJob }}
      close={() => { setDialog(undefined); refresh(); }} />}
  </section>;
}

export function JobsPage() {
  return <div className="single-page"><div className="page-wrap hub"><Tasks /></div></div>;
}
