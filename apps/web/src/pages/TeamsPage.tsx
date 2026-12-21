import { useCallback, useEffect, useState } from 'react';
import { ChevronRight, FileText, KeyRound, LogIn, LogOut, Pencil, Plus, RefreshCw, Trash2, UserMinus, Users } from 'lucide-react';
import { api, ApiError, errorMessage } from '../api/client';
import type { Team, TeamDetail } from '../api/types';
import { useUser } from '../lib/settings';
import { ConfirmDialog, PromptDialog } from '../components/Dialog';
import { Menu } from '../components/Menu';
import { BackButton } from '../components/NoteView';
import { EmptyState, ListState, PaneHeader } from '../components/Split';
import { useToast } from '../components/Toast';
import { fullTime } from '../lib/format';
import { href, navigate, type Route } from '../lib/router';
import { t } from '../i18n';
import { CopyButton } from './settings/parts';

const roleLabel = (r: Team['role']) => (r === 'owner' ? t('team.role.owner') : t('team.role.member'));

/** 团队：#/teams 列表，#/teams/<id> 成员与邀请码。 */
export function TeamsPage({ route }: { route: Route }) {
  const id = route.parts[1];
  return <div className="single-page">{id ? <TeamDetailView key={id} id={id} /> : <TeamList />}</div>;
}

function TeamList() {
  const toast = useToast();
  const [items, setItems] = useState<Team[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<'create' | 'join' | null>(null);
  const [busy, setBusy] = useState(false);
  const [dErr, setDErr] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api
      .listTeams()
      .then((r) => setItems(r.items))
      .catch((e) => setError(errorMessage(e)));
  }, []);
  useEffect(load, [load]);

  const submit = async (v: string) => {
    if (!v.trim()) return;
    setBusy(true);
    setDErr(null);
    try {
      const team = dialog === 'create' ? await api.createTeam(v.trim()) : await api.joinTeam(v.trim());
      toast({ text: dialog === 'create' ? t('team.created', { name: team.name }) : t('team.joined', { name: team.name }) });
      setDialog(null);
      navigate(`/teams/${team.id}`);
    } catch (e) {
      setDErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const actions = (
    <>
      <button className="btn" onClick={() => setDialog('join')}>
        <LogIn size={15} aria-hidden />
        {t('team.join')}
      </button>
      <button className="btn btn-primary" onClick={() => setDialog('create')}>
        <Plus size={15} aria-hidden />
        {t('team.new')}
      </button>
    </>
  );

  return (
    <div className="page-wrap">
      <PaneHeader title={t('team.title')} sub={t('team.sub')}>
        {items && items.length > 0 && actions}
      </PaneHeader>
      {!items || items.length === 0 ? (
        <ListState
          error={error}
          onRetry={load}
          loading={!items && !error}
          empty={
            <EmptyState icon={<Users size={22} />} title={t('team.empty.title')} desc={t('team.empty.desc')}>
              <div className="row-inline">{actions}</div>
            </EmptyState>
          }
        />
      ) : (
        <ul className="card-list">
          {items.map((tm) => (
            <li key={tm.id} className="card-item">
              <a className="card-link" href={href(`/teams/${tm.id}`)}>
                <span className="avatar" aria-hidden>
                  {tm.name.slice(0, 1).toUpperCase()}
                </span>
                <span className="card-main">
                  <span className="card-title">{tm.name}</span>
                  <span className="card-sub">{t('team.card.sub', { role: roleLabel(tm.role), count: tm.member_count })}</span>
                </span>
                <ChevronRight size={16} className="card-chev team-chev" aria-hidden />
              </a>
            </li>
          ))}
        </ul>
      )}
      <PromptDialog
        open={dialog === 'create'}
        title={t('team.new')}
        label={t('team.create.label')}
        placeholder={t('team.create.placeholder')}
        confirmLabel={t('team.create.confirm')}
        busy={busy}
        error={dErr}
        onSubmit={(v) => void submit(v)}
        onClose={() => {
          setDialog(null);
          setDErr(null);
        }}
      />
      <PromptDialog
        open={dialog === 'join'}
        title={t('team.join.title')}
        label={t('team.join.label')}
        placeholder={t('team.join.placeholder')}
        confirmLabel={t('team.join.confirm')}
        busy={busy}
        error={dErr}
        onSubmit={(v) => void submit(v)}
        onClose={() => {
          setDialog(null);
          setDErr(null);
        }}
      />
    </div>
  );
}

type Confirm = { kind: 'reset' } | { kind: 'delete' } | { kind: 'leave' } | { kind: 'remove'; uid: string; name: string };

function TeamDetailView({ id }: { id: string }) {
  const toast = useToast();
  const user = useUser();
  const [team, setTeam] = useState<TeamDetail | null>(null);
  const [error, setError] = useState<{ msg: string; gone: boolean } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dErr, setDErr] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    api
      .getTeam(id)
      .then(setTeam)
      .catch((e) => setError({ msg: errorMessage(e), gone: e instanceof ApiError && e.status === 404 }));
  }, [id]);
  useEffect(load, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setDErr(null);
    try {
      await fn();
      setConfirm(null);
      setRenaming(false);
    } catch (e) {
      setDErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const back = <BackButton onBack={() => navigate('/teams')} label={t('team.back')} />;
  if (error || !team)
    return (
      <div className="page-wrap">
        <div className="team-back">{back}</div>
        <ListState loading={!error} error={error ? (error.gone ? t('team.notFound') : error.msg) : null} onRetry={error?.gone ? undefined : load} />
      </div>
    );

  const owner = team.role === 'owner';
  const doConfirm = () => {
    if (!confirm) return;
    if (confirm.kind === 'reset')
      void run(async () => {
        setTeam(await api.resetTeamCode(team.id));
        toast({ text: t('team.invite.resetDone') });
      });
    else if (confirm.kind === 'delete')
      void run(async () => {
        await api.deleteTeam(team.id);
        toast({ text: t('team.deleted') });
        navigate('/teams', true);
      });
    else if (confirm.kind === 'leave')
      void run(async () => {
        await api.removeTeamMember(team.id, user!.id);
        toast({ text: t('team.left') });
        navigate('/teams', true);
      });
    else {
      const { uid, name } = confirm;
      void run(async () => {
        await api.removeTeamMember(team.id, uid);
        setTeam((o) => o && { ...o, members: o.members.filter((m) => m.id !== uid), member_count: o.member_count - 1 });
        toast({ text: t('team.member.removed', { name }) });
      });
    }
  };

  const confirmText: Record<Confirm['kind'], { title: string; message: string; label: string; danger: boolean }> = {
    reset: { title: t('team.invite.resetTitle'), message: t('team.invite.resetMessage'), label: t('team.invite.reset'), danger: false },
    delete: { title: t('team.deleteTitle', { name: team.name }), message: t('team.deleteMessage'), label: t('team.delete'), danger: true },
    leave: { title: t('team.leaveTitle', { name: team.name }), message: t('team.leaveMessage'), label: t('team.leave'), danger: true },
    remove: {
      title: t('team.member.removeTitle', { name: confirm?.kind === 'remove' ? confirm.name : '' }),
      message: t('team.member.removeMessage', { name: confirm?.kind === 'remove' ? confirm.name : '' }),
      label: t('team.member.remove'),
      danger: true,
    },
  };
  const c = confirm ? confirmText[confirm.kind] : null;

  return (
    <div className="page-wrap">
      <div className="team-back">{back}</div>
      <PaneHeader title={team.name} sub={`${roleLabel(team.role)} · ${t('team.members.count', { count: team.member_count })}`}>
        <a className="btn" href={href(`/reqs?team=${team.id}`)}>
          <FileText size={15} aria-hidden />
          {t('team.viewReqs')}
        </a>
        <Menu
          label={t('req.action.more')}
          items={
            owner
              ? [
                  { label: t('team.rename'), icon: <Pencil size={16} />, run: () => setRenaming(true) },
                  { label: t('team.delete'), icon: <Trash2 size={16} />, danger: true, run: () => setConfirm({ kind: 'delete' }) },
                ]
              : [{ label: t('team.leave'), icon: <LogOut size={16} />, danger: true, run: () => setConfirm({ kind: 'leave' }) }]
          }
        />
      </PaneHeader>

      {owner && team.invite_code && (
        <section className="team-invite" aria-labelledby="team-invite-h">
          <h2 className="section-title" id="team-invite-h">
            {t('team.invite.title')}
          </h2>
          <p className="muted">{t('team.invite.desc')}</p>
          <div className="team-code-row">
            <KeyRound size={16} aria-hidden className="muted" />
            <code className="team-code">{team.invite_code}</code>
            <CopyButton text={team.invite_code} className="btn btn-small" label={t('team.invite.copy')} />
            <button className="btn btn-small" onClick={() => setConfirm({ kind: 'reset' })}>
              <RefreshCw size={14} aria-hidden />
              {t('team.invite.reset')}
            </button>
          </div>
        </section>
      )}

      <h2 className="section-title">{t('team.members')}</h2>
      <ul className="card-list">
        {team.members.map((m) => {
          const me = m.id === user?.id;
          return (
            <li key={m.id} className="card-item team-member">
              <span className="avatar" aria-hidden>
                {m.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="card-main">
                <span className="card-title">
                  {m.name}
                  {me && <span className="muted"> {t('team.member.you')}</span>}
                </span>
                <span className="card-sub" title={fullTime(m.joined_at)}>
                  {m.email}
                </span>
              </span>
              {!m.active && <span className="chip">{t('team.member.disabled')}</span>}
              <span className={`chip ${m.role === 'owner' ? 'chip-accent' : ''}`}>{roleLabel(m.role)}</span>
              {owner && !me && (
                <button className="icon-btn icon-btn-sm" aria-label={`${t('team.member.remove')} ${m.name}`} title={t('team.member.remove')} onClick={() => setConfirm({ kind: 'remove', uid: m.id, name: m.name })}>
                  <UserMinus size={16} />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      <PromptDialog
        open={renaming}
        title={t('team.renameTitle')}
        label={t('team.create.label')}
        initial={team.name}
        confirmLabel={t('common.save')}
        busy={busy}
        error={dErr}
        onSubmit={(v) => v.trim() && void run(async () => setTeam(await api.renameTeam(team.id, v.trim())))}
        onClose={() => {
          setRenaming(false);
          setDErr(null);
        }}
      />
      <ConfirmDialog
        open={!!confirm}
        title={c?.title ?? ''}
        message={c?.message ?? ''}
        error={dErr}
        confirmLabel={c?.label ?? ''}
        danger={c?.danger}
        busy={busy}
        onConfirm={doConfirm}
        onClose={() => {
          setConfirm(null);
          setDErr(null);
        }}
      />
    </div>
  );
}
