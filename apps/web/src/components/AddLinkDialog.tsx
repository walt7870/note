import { useEffect, useRef, useState } from 'react';
import { AlertCircle } from 'lucide-react';
import { errorMessage } from '../api/client';
import type { Note } from '../api/types';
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
      setError(text.trim() ? '没有找到 http(s) 开头的链接，请检查后再试' : '请粘贴链接');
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
            ? `链接已存进收件箱，但没能放进「${where}」：${errorMessage(e.reason)}。可以重试，或稍后在收件箱里归档。`
            : `保存失败：${errorMessage(e.reason)}。内容仍在输入框里，可以重试。`,
        );
      } else setError(`保存失败：${errorMessage(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="添加链接"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {created ? '关闭' : '取消'}
          </button>
          <button className="btn btn-primary" onClick={() => void submit()} disabled={busy || (!created && !text.trim())} aria-busy={busy}>
            {busy ? '正在保存…' : error && created ? '重试' : '保存'}
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">链接或分享文本</span>
        <textarea
          ref={ref}
          className="input textarea"
          rows={3}
          value={text}
          readOnly={!!created}
          placeholder="例如：https://www.zhihu.com/question/… 或 App 里复制的分享文本"
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit();
          }}
        />
        <span className="field-hint">
          存到「{where}」。保存后自动获取标题、摘要和封面{link ? '' : '；可以直接粘贴 App 里的分享文本，会取出其中的链接'}。
        </span>
      </label>
      {link && !error && (
        <p className="hint add-link-found">
          将保存：<span className="mono-break">{link}</span>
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
