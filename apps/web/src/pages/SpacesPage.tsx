import { ArrowUpCircle, BookOpen, ChevronRight, ClipboardList, FolderOpen, Pencil, Plus, Settings, Smartphone, Trash2 } from 'lucide-react';
import { Menu } from '../components/Menu';
import { t } from '../i18n';
import { EmptyState, ListState, PaneHeader } from '../components/Split';
import { refreshSpaces, useData } from '../lib/data';
import { href, navigate } from '../lib/router';
import { displayName, initialOf, useUser } from '../lib/settings';
import { inShell } from '../lib/update';
import { useSpaceActions } from './spaceActions';

/** 知识库总览：手机和平板竖屏的「知识库」入口，也放标签和设置入口。 */
export function SpacesPage() {
  const { spaces, tags, error } = useData();
  const actions = useSpaceActions();
  const user = useUser();
  return (
    <div className="single-page">
      <div className="page-wrap">
        <PaneHeader title={t('space.list.title')} sub={spaces ? t('space.list.count', { count: spaces.length }) : undefined}>
          <Menu
            className="show-compact avatar-menu"
            label={user ? t('space.accountOf', { name: displayName(user) }) : t('space.account')}
            trigger={
              <span className="avatar" aria-hidden>
                {initialOf(user)}
              </span>
            }
            items={[
              { label: t('space.account'), icon: <Settings size={16} />, run: () => navigate('/settings/account') },
              inShell()
                ? { label: t('space.checkUpdates'), icon: <ArrowUpCircle size={16} />, run: () => navigate('/settings/clients') }
                : { label: t('space.getApps'), icon: <Smartphone size={16} />, run: () => navigate('/settings/clients') },
            ]}
          />
          <button className="btn btn-primary" onClick={actions.create}>
            <Plus size={15} aria-hidden />
            {t('space.new')}
          </button>
        </PaneHeader>
        <div className="knowledge-links">
          <a className="text-link" href={href('/search?scope=knowledge')}>{t('knowledge.docs')}</a>
          <a className="text-link" href={href('/search?scope=pending')}>{t('knowledge.pending')}</a>
          <a className="text-link" href={href('/search?scope=materials')}>{t('knowledge.raw')}</a>
        </div>
        {!spaces || spaces.length === 0 ? (
          <ListState
            error={error}
            onRetry={() => void refreshSpaces()}
            loading={!spaces && !error}
            empty={
              <EmptyState icon={<BookOpen size={26} />} title={t('space.empty.title')} desc={t('space.empty.desc')}>
                <button className="btn btn-primary" onClick={actions.create}>
                  <Plus size={15} aria-hidden />
                  {t('space.new')}
                </button>
              </EmptyState>
            }
          />
        ) : (
          <ul className="card-list">
            {spaces.map((s) => (
              <li key={s.id} className="card-item">
                <a className="card-link" href={href(`/space/${s.id}`)}>
                  <span className="tile">
                    <BookOpen size={18} aria-hidden />
                  </span>
                  <span className="card-main">
                    <span className="card-title">{s.name}</span>
                    <span className="card-sub">
                      {s.document_count == null ? t('space.noteCount', { count: s.note_count }) : t('space.documentCount', { count: s.document_count })}{s.description && ' · ' + s.description}
                    </span>
                  </span>
                  <ChevronRight size={16} aria-hidden className="card-chev" />
                </a>
                <Menu
                  label={t('space.actionsOf', { name: s.name })}
                  items={[
                    { label: t('space.renameShort'), icon: <Pencil size={16} />, run: () => actions.rename(s) },
                    { label: t('space.delete'), icon: <Trash2 size={16} />, danger: true, run: () => actions.remove(s) },
                  ]}
                />
              </li>
            ))}
          </ul>
        )}

        <ul className="card-list show-compact-block">
          <li className="card-item">
            <a className="card-link" href={href('/files')}>
              <span className="tile">
                <FolderOpen size={18} aria-hidden />
              </span>
              <span className="card-main">
                <span className="card-title">{t('space.filesCard.title')}</span>
                <span className="card-sub">{t('space.filesCard.desc')}</span>
              </span>
              <ChevronRight size={16} aria-hidden className="card-chev" />
            </a>
          </li>
          <li className="card-item">
            <a className="card-link" href={href('/reqs')}>
              <span className="tile">
                <ClipboardList size={18} aria-hidden />
              </span>
              <span className="card-main">
                <span className="card-title">{t('space.reqsCard.title')}</span>
                <span className="card-sub">{t('space.reqsCard.desc')}</span>
              </span>
              <ChevronRight size={16} aria-hidden className="card-chev" />
            </a>
          </li>
        </ul>
        <h2 className="section-title">{t('space.tags')}</h2>
        {tags && tags.length > 0 ? (
          <div className="tag-cloud">
            {tags.map((tag) => (
              <a key={tag.name} className="chip chip-link" href={href(`/tag/${encodeURIComponent(tag.name)}`)}>
                <span className="chip-text">#{tag.name}</span>
                <span className="n num">{tag.count}</span>
              </a>
            ))}
          </div>
        ) : (
          <p className="muted">{t('space.noTags')}</p>
        )}
        {actions.dialogs}
      </div>
    </div>
  );
}
