import { useEffect, useState } from 'react';
import { ArrowUpRight, CheckCircle2, ChevronRight, Cloud, Laptop, RefreshCw } from 'lucide-react';
import { errorMessage, request } from '../api/client';
import { ConfirmDialog } from '../components/Dialog';
import { PaneHeader } from '../components/Split';
import { WorkDialog, type Handoff } from '../components/WorkDialog';
import { fmtDateTime, relTime, t } from '../i18n';
import { useData } from '../lib/data';

interface Turn {
  turn: number;
  state: 'sent' | 'running' | 'approval' | 'question' | 'completed' | 'failed' | 'stopped' | 'lost';
  result: string | null;
  resultNoteId: string | null;
  updated: number;
}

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
  sources: { id: string; kind: 'note' | 'file'; name: string | null }[];
  turns: Turn[];
  artifacts?: string[];
  canStop?: boolean;
  disconnected?: boolean;
  stopRequested?: boolean;
  status: 'saved' | 'removed' | 'claimed' | 'pending' | 'expired' | 'revoked' | 'changed' | 'missing' | 'generated';
}

function active(job: Job) {
  if (job.disconnected) return true;
  if (job.turns.length) return !!job.canStop;
  return ['pending', 'claimed', 'generated'].includes(job.status);
}

export function Tasks({ compact = false }: { compact?: boolean }) {
  const [jobs, setJobs] = useState<Job[]>();
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<Job>();
  const [stopping, setStopping] = useState<Job>();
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
          setJobs(data.items.map(job => ({ ...job, sources: job.sources ?? [{ id: job.source, name: job.name, kind: job.note ? 'note' : 'file' }], turns: job.turns ?? [] })));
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

  async function action(job: Job, operation: 'resume' | 'revoke' | 'stop') {
    setBusy(true);
    setError('');
    try {
      const path = '/work/jobs/' + job.id + '/';
      if (operation === 'stop') {
        await request(path + 'stop', { method: 'POST', body: { turn: job.turns.at(-1)?.turn } });
        return;
      }
      const { data } = await request<Handoff>(path + operation, { method: 'POST' });
      if (operation === 'resume') setDialog({ job, handoff: data });
    } catch (e) { setError(errorMessage(e)); }
    finally { setStopping(undefined); setConfirm(undefined); setBusy(false); refresh(); }
  }

  const all = jobs || [];
  const visible = compact
    ? [...all.filter(active), ...all.filter(j => j.result && !active(j))].slice(0, 3)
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
      const current = job.turns.at(-1);
      const state = job.disconnected ? 'disconnected'
        : job.status === 'claimed' && current ? current.state : job.status;
      const title = job.name === null ? t('jobs.missing') : job.name || t('note.untitled');
      const source = job.note ? '#/recent/' + job.source : '#/files?file=' + encodeURIComponent(job.source);
      const chat = job.target !== 'dsh' && job.device && job.chat
        ? 'https://work.niuwancheng.cn/amphion-work/#/d/' + encodeURIComponent(job.device) + '/s/' + encodeURIComponent(job.chat)
        : null;
      const target = t(job.target === 'cloud' ? 'jobs.cloud' : job.target === 'dsh' ? 'jobs.paired' : 'jobs.local');
      const location = job.space ? spaces?.find(s => s.id === job.space)?.name : t('nav.inbox');
      return <article className="job-item" key={job.id}>
        <a className="hub-row hub-note" href={job.result ? '#/recent/' + job.result : compact ? '#/jobs' : source}>
          {job.result && !active(job) ? <CheckCircle2 /> : job.target === 'cloud' ? <Cloud /> : <Laptop />}
          <span><strong>{title}</strong>
            <small>{target}{current && ' · ' + t('jobs.turn', { n: current.turn })} <time>· {relTime(new Date(job.created * 1000).toISOString())}</time></small>
          </span>
          <span className={active(job) ? 'chip chip-accent' : 'chip'}>{t(`jobs.${state}`)}</span>
        </a>
        {!compact && <>
          <p className="hint">{location && t('jobs.destination', { name: location })}
            {active(job) && ' · ' + t('jobs.until', { time: fmtDateTime(new Date(job.expires * 1000)) })}</p>
          {job.disconnected && <p className="hint">{t('jobs.disconnectedHint')}</p>}
          {job.sources.length > 1 && <details className="job-detail">
            <summary>{t('jobs.materials', { n: job.sources.length })}</summary>
            {job.sources.map(s => s.name === null ? <p key={s.kind + s.id}>{t('jobs.missing')}</p>
              : <a className="text-link" key={s.kind + s.id} href={s.kind === 'note' ? '#/recent/' + s.id : '#/files?file=' + encodeURIComponent(s.id)}>{s.name || t('note.untitled')}</a>)}
          </details>}
          {job.turns.length > 1 && <details className="job-detail">
            <summary>{t('jobs.history', { n: job.turns.length })}</summary>
            {job.turns.map(turn => <section key={turn.turn}>
              <strong>{t('jobs.turn', { n: turn.turn })} · {t(`jobs.${turn.state}`)}</strong>
              <small>{fmtDateTime(new Date(turn.updated * 1000))}</small>
              {turn.result && <p>{turn.result}</p>}
            </section>)}
          </details>}
          <div className="job-actions">
            {job.artifacts?.map((url, index, urls) => (
              <a className="btn" href={url} key={url} target="_blank" rel="noopener noreferrer">
                {t('jobs.artifact')}{urls.length > 1 && ' ' + (index + 1)} <ArrowUpRight size={15} />
              </a>
            ))}
            {job.canStop && <button className="btn" disabled={busy || job.stopRequested}
              onClick={() => setStopping(job)}>{t(job.stopRequested ? 'jobs.stopPending' : 'jobs.stop')}</button>}
            {job.result && <a className="btn btn-primary" href={'#/recent/' + job.result}>{t(job.turns.length > 1 ? 'jobs.firstResult' : 'jobs.view')}</a>}
            {job.status === 'pending' && <button className="btn btn-primary" disabled={busy} onClick={() => void action(job,'resume')}>{t('jobs.resume')}</button>}
            {(chat || job.status === 'claimed') && <a className="btn" target="_blank" rel="noopener noreferrer"
              href={chat ?? (job.target === 'dsh' ? 'https://www.niuwancheng.cn/dsh/' : 'https://work.niuwancheng.cn/amphion-work/#/work')}>
              {t(chat ? 'jobs.chat' : 'jobs.workspace')} <ArrowUpRight size={15} /></a>}
            {job.sources.length === 1 && !job.result && job.status !== 'removed' && !job.revoked && job.name !== null && <button className="btn" onClick={() => setDialog({job, manualJob:job.id})}>{t('work.manual')}</button>}
            {job.sources.length === 1 && job.name !== null && !active(job) && <button className="btn" onClick={() => setDialog({job})}>{t('jobs.new')}</button>}
            {job.sources.length === 1 && job.name !== null && <a className="text-link" href={source}>{t(job.note ? 'work.sourceNote' : 'work.sourceFile')}</a>}
            {!job.revoked && job.expires > Date.now()/1000 && <button className="text-link" onClick={() => setConfirm(job)}>{t('jobs.revoke')}</button>}
          </div>
        </>}
      </article>;
    })}
    <ConfirmDialog open={!!stopping} title={t('jobs.stop')} message={t('jobs.stopHint')} confirmLabel={t('jobs.stop')}
      busy={busy} onConfirm={() => { if (stopping) void action(stopping,'stop'); }} onClose={() => setStopping(undefined)} />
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
