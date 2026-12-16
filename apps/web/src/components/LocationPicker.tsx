import { useEffect, useState } from 'react';
import { api, errorMessage } from '../api/client';
import type { TreeNode } from '../api/types';
import { useData } from '../lib/data';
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
  const [folders, setFolders] = useState<{ id: string; title: string; depth: number }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!value.space_id) {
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
  }, [value.space_id, excludeId]);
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
      {spaces && spaces.length === 0 && <p className="field-hint">{t('space.picker.noSpaces')}</p>}
    </div>
  );
}
