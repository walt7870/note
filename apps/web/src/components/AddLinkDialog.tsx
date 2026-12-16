import { useEffect, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { errorMessage } from '../api/client';
import type { Note } from '../api/types';
import { t } from '../i18n';
import { rich } from '../i18n/rich';
import { uuid } from '../lib/format';
import { findLink, LinkSaveError, saveLink } from '../lib/links';
import { Dialog } from './Dialog';

interface Props {
  open: boolean;
  /** 存到哪里，例如「技术素材」或「技术素材 / 论文」。 */
  where: string;
  loc: { space_id: string; parent_id: string | null };
  onClose: () => void;
  onSaved: (note: Note) => void;
}

/** 知识库、目录里的「添加链接」：粘贴链接或分享文本，存为链接收藏并直接放进当前位置，之后自动补全标题和封面。 */
export function AddLinkDialog({ open, where, loc, onClose, onSaved }: Props) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 一次打开对应一个 client_id 和已创建的笔记：重试不会重复创建，只补没做完的步骤
  const [clientId, setClientId] = useState(uuid);
  const [created, setCreated] = useState<Note | null>(null);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!open) return;
    setText('');
    setError(null);
    setCreated(null);
    setClientId(uuid());
    requestAnimationFrame(() => ref.current?.focus());
  }, [open]);

  const link = findLink(text);
  const submit = async () => {
    if (busy) return;
    if (!link && !created) {
      setError(text.trim() ? t('link.err.noLink') : t('link.err.empty'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const note = await saveLink({ text, client_id: clientId, loc }, created);
      onSaved(note);
    } catch (e) {
      if (e instanceof LinkSaveError) {
        setCreated(e.created);
        setError(
          e.stage === 'move'
            ? t('link.err.move', { where, error: errorMessage(e.reason) })
            : t('link.err.save', { error: errorMessage(e.reason) }),
        );
      } else setError(t('link.err.saveShort', { error: errorMessage(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={t('link.title')}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {created ? t('common.close') : t('common.cancel')}
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy || (!created && !text.trim())} aria-busy={busy}>
            {busy ? t('common.saving') : error && created ? t('common.retry') : t('common.save')}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">{t('link.field')}</span>
        <textarea
          ref={ref}
          className="input textarea"
          rows={3}
          value={text}
          readOnly={!!created}
          placeholder={t('link.placeholder')}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit();
          }}
        />
        <span className="field-hint">{link ? t('link.hint', { where }) : t('link.hintPaste', { where })}</span>
      </label>
      {link && !error && (
        <p className="hint add-link-found">
          {rich('link.found', { link: <span className="mono-break">{link}</span> })}
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          <AlertCircle size={15} aria-hidden />
          {error}
        </p>
      )}
    </Dialog>
  );
}
