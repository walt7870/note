import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api/client';
import type { TreeNode } from '../api/types';
import { refreshSpaces, useData } from '../lib/data';
import { PromptDialog } from './Dialog';
import { Plus } from 'lucide-react';
import { t } from '../i18n';

export interface Location {
  space_id: string | null;
  parent_id: string | null;
}

function flattenFolders(nodes: TreeNode[], depth = 0, exclude?: string): { id: string; title: string; depth: number }[] {
  return nodes.flatMap((n) =>
    n.kind === 'folder' && n.id !== exclude
      ? [{ id: n.id, title: n.title, depth }, ...flattenFolders(n.children, depth + 1, exclude)]
      : [],
  );
}

interface Props {
  value: Location;
  onChange: (v: Location) => void;
  /** 移动目录时排除自身，避免成环。 */
  excludeId?: string;
  allowNone?: boolean;
  noneLabel?: string;
}

/** 选择知识库与目录：两个下拉框，手机和桌面都好操作。 */
export function LocationPicker({ value, onChange, excludeId, allowNone, noneLabel = t('space.picker.none') }: Props) {
  const { spaces } = useData();
  const [creating, setCreating] = useState<'space' | 'folder' | null>(null);
  const [busy, setBusy] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const create = async (name: string) => {
    if (busy || !creating) return;
    setBusy(true);
    setCreateError(null);
    try {
      if (creating === 'space') {
        const space = await api.createSpace({ name });
        await refreshSpaces();
        onChange({ space_id: space.id, parent_id: null });
      } else if (value.space_id) {
        const { data } = await api.createNote({ kind: 'folder', ...value, title: name, status: 'filed' });
        setRevision((v) => v + 1);
        onChange({ ...value, parent_id: data.id });
      }
      setCreating(null);
    } catch (e) {
      setCreateError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const folderLabel = value.parent_id ? t('space.newSubfolder') : t('space.newFolder');
  const [folders, setFolders] = useState<{ id: string; title: string; depth: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!value.space_id) {
      setError(null);
      setFolders([]);
      return;
    }
    let alive = true;
    setFolders(null);
    setError(null);
    api
      .tree(value.space_id)
      .then((t) => alive && setFolders(flattenFolders(t, 0, excludeId)))
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [value.space_id, excludeId, revision]);
  return (
    <div className="location-picker">
      <label className="field">
        <span className="field-label">{t('space.picker.space')}</span>
        <select
          className="input"
          value={value.space_id ?? ''}
          onChange={(e) => onChange({ space_id: e.target.value || null, parent_id: null })}
        >
          {allowNone && <option value="">{noneLabel}</option>}
          {!allowNone && !value.space_id && <option value="">{t('space.picker.choose')}</option>}
          {(spaces ?? []).map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </select>
      </label>
      {value.space_id && (
        <label className="field">
          <span className="field-label">{t('space.picker.folder')}</span>
          <select
            className="input"
            value={value.parent_id ?? ''}
            disabled={folders === null}
            onChange={(e) => onChange({ ...value, parent_id: e.target.value || null })}
          >
            <option value="">{folders === null ? t('space.picker.loadingFolders') : t('space.picker.root')}</option>
            {(folders ?? []).map((f) => (
              <option key={f.id} value={f.id}>
                {'\u3000'.repeat(f.depth) + f.title}
              </option>
            ))}
          </select>
        </label>
      )}
      {error && <p className="field-error">{t('space.picker.loadFailed', { error })}</p>}
      <div className="location-actions">
        <button type="button" className="text-link" onClick={() => setCreating('space')}>
          <Plus size={15} aria-hidden />{t('space.new')}
        </button>
        {value.space_id && folders && (
          <button type="button" className="text-link" onClick={() => setCreating('folder')}>
            <Plus size={15} aria-hidden />{folderLabel}
          </button>
        )}
        {error && <button type="button" className="text-link" onClick={() => setRevision((v) => v + 1)}>{t('common.retry')}</button>}
      </div>
      <PromptDialog
        open={!!creating}
        title={creating === 'space' ? t('space.new') : folderLabel}
        label={creating === 'space' ? t('space.nameLabel') : t('space.folderName')}
        confirmLabel={t('space.create.confirm')}
        busy={busy}
        error={createError}
        onClose={() => {
          if (busy || !creating) return;
          setCreating(null);
          setCreateError(null);
        }}
        onSubmit={create}
      />
    </div>
  );
}
