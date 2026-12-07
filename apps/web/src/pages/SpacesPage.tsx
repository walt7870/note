import { BookOpen, LogOut, Pencil, Plus, Trash2 } from 'lucide-react';
import { Menu } from '../components/Menu';
import { ListState, PaneHeader } from '../components/Split';
import { refreshSpaces, useData } from '../lib/data';
import { href } from '../lib/router';
import { getBaseUrl } from '../lib/settings';
import { useSpaceActions } from './spaceActions';

/** 知识库总览：手机和平板竖屏的「知识库」入口，也放标签和账户设置。 */
export function SpacesPage({ onLogout }: { onLogout: () => void }) {
  const { spaces, tags, error } = useData();
  const actions = useSpaceActions();
  return (
    <div className="single-page">
      <div className="page-wrap">
        <PaneHeader title="知识库">
          <button className="btn btn-small btn-primary" onClick={actions.create}>
            <Plus size={16} aria-hidden />
            新建知识库
          </button>
        </PaneHeader>
        {!spaces || spaces.length === 0 ? (
          <ListState
            error={error}
            onRetry={() => void refreshSpaces()}
            loading={!spaces && !error}
            empty={
              <>
                <p className="state-title">还没有知识库</p>
                <p className="muted">按主题建几个知识库，再把收件箱里的内容归进去。</p>
                <button className="btn btn-small btn-primary" onClick={actions.create}>
                  新建知识库
                </button>
              </>
            }
          />
        ) : (
          <ul className="space-list">
            {spaces.map((s) => (
              <li key={s.id} className="space-item">
                <a className="space-link" href={href(`/space/${s.id}`)}>
                  <BookOpen size={18} aria-hidden />
                  <span className="space-name">{s.name}</span>
                  <span className="muted">{s.note_count} 篇</span>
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

        <h2 className="section-title">标签</h2>
        {tags && tags.length > 0 ? (
          <div className="tag-cloud">
            {tags.map((t) => (
              <a key={t.name} className="tag tag-link" href={href(`/tag/${encodeURIComponent(t.name)}`)}>
                <span className="tag-text">{t.name}</span>
                <span className="muted">{t.count}</span>
              </a>
            ))}
          </div>
        ) : (
          <p className="muted">还没有标签。在笔记上添加标签后会出现在这里。</p>
        )}

        <h2 className="section-title">账户</h2>
        <div className="account-box">
          <div className="account-server">
            <span className="field-label">服务器</span>
            <span className="mono-break">{getBaseUrl()}</span>
          </div>
          <button className="btn" onClick={onLogout}>
            <LogOut size={16} aria-hidden />
            退出登录
          </button>
        </div>
        {actions.dialogs}
      </div>
    </div>
  );
}
