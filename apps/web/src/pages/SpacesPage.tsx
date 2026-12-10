import { ArrowUpCircle, BookOpen, ChevronRight, FolderOpen, Pencil, Plus, Settings, Smartphone, Trash2 } from 'lucide-react';
import { Menu } from '../components/Menu';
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
        <PaneHeader title="知识库" sub={spaces ? `${spaces.length} 个知识库` : undefined}>
          <Menu
            className="show-compact avatar-menu"
            label={user ? `账号与设置：${displayName(user)}` : '账号与设置'}
            trigger={
              <span className="avatar" aria-hidden>
                {initialOf(user)}
              </span>
            }
            items={[
              { label: '账号与设置', icon: <Settings size={16} />, run: () => navigate('/settings/account') },
              inShell()
                ? { label: '检查更新', icon: <ArrowUpCircle size={16} />, run: () => navigate('/settings/clients') }
                : { label: '下载客户端', icon: <Smartphone size={16} />, run: () => navigate('/settings/clients') },
            ]}
          />
          <button className="btn btn-primary" onClick={actions.create}>
            <Plus size={15} aria-hidden />
            新建知识库
          </button>
        </PaneHeader>
        {!spaces || spaces.length === 0 ? (
          <ListState
            error={error}
            onRetry={() => void refreshSpaces()}
            loading={!spaces && !error}
            empty={
              <EmptyState icon={<BookOpen size={26} />} title="还没有知识库" desc="按主题建几个知识库，再把收件箱里的内容归进去。">
                <button className="btn btn-primary" onClick={actions.create}>
                  <Plus size={15} aria-hidden />
                  新建知识库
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
                      {s.note_count} 篇{s.description ? `，${s.description}` : ''}
                    </span>
                  </span>
                  <ChevronRight size={16} aria-hidden className="card-chev" />
                </a>
                <Menu
                  label={`「${s.name}」的操作`}
                  items={[
                    { label: '改名', icon: <Pencil size={16} />, run: () => actions.rename(s) },
                    { label: '删除知识库', icon: <Trash2 size={16} />, danger: true, run: () => actions.remove(s) },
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
                <span className="card-title">文件</span>
                <span className="card-sub">上传、转存和下载任意文件</span>
              </span>
              <ChevronRight size={16} aria-hidden className="card-chev" />
            </a>
          </li>
        </ul>
        <h2 className="section-title">标签</h2>
        {tags && tags.length > 0 ? (
          <div className="tag-cloud">
            {tags.map((t) => (
              <a key={t.name} className="chip chip-link" href={href(`/tag/${encodeURIComponent(t.name)}`)}>
                <span className="chip-text">#{t.name}</span>
                <span className="n num">{t.count}</span>
              </a>
            ))}
          </div>
        ) : (
          <p className="muted">还没有标签。在笔记上添加标签后会出现在这里。</p>
        )}
        {actions.dialogs}
      </div>
    </div>
  );
}
