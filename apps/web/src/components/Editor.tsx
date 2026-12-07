import { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState, type Editor as TEditor } from '@tiptap/react';
import {
  Bold, Code, Heading1, Heading2, Heading3, ImagePlus, Italic, Link2, List, ListOrdered, ListTodo, Quote, SquareCode,
  Strikethrough, Table2, Unlink,
} from 'lucide-react';
import { editorExtensions } from './editorExtensions';
import { PromptDialog } from './Dialog';

interface Props {
  initialMarkdown: string;
  editable: boolean;
  /** 只在用户编辑时触发；装载内容不触发，避免打开文档就保存。 */
  onUserChange: () => void;
  onReady: (ed: TEditor | null) => void;
  onUploadImage?: (file: File) => Promise<string>;
  onUploadError?: (msg: string) => void;
}

export function Editor({ initialMarkdown, editable, onUserChange, onReady, onUploadImage, onUploadError }: Props) {
  const changeRef = useRef(onUserChange);
  changeRef.current = onUserChange;
  const uploadRef = useRef(onUploadImage);
  uploadRef.current = onUploadImage;
  const [linkOpen, setLinkOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const insertImages = async (ed: TEditor, files: File[]) => {
    const up = uploadRef.current;
    if (!up) return;
    setUploading(true);
    try {
      for (const f of files) {
        const url = await up(f);
        ed.chain().focus().setImage({ src: url, alt: f.name }).run();
      }
    } catch (e) {
      onUploadError?.((e as Error).message || '图片上传失败');
    } finally {
      setUploading(false);
    }
  };

  const editor = useEditor({
    extensions: editorExtensions(),
    content: initialMarkdown,
    contentType: 'markdown',
    editable,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: 'prose editor-surface', 'aria-label': '正文', spellcheck: 'false' },
      handlePaste: (_view, event) => {
        const files = [...(event.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
        if (!files.length || !uploadRef.current || !editorRef.current) return false;
        void insertImages(editorRef.current, files);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = [...((event as DragEvent).dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
        if (!files.length || !uploadRef.current || !editorRef.current) return false;
        void insertImages(editorRef.current, files);
        return true;
      },
    },
    onUpdate: () => changeRef.current(),
  });
  const editorRef = useRef<TEditor | null>(null);
  editorRef.current = editor;

  useEffect(() => {
    onReady(editor);
    return () => onReady(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor]);

  useEffect(() => {
    editor?.setEditable(editable, false);
  }, [editor, editable]);

  const active = useEditorState({
    editor,
    selector: ({ editor: e }) =>
      e
        ? {
            h1: e.isActive('heading', { level: 1 }),
            h2: e.isActive('heading', { level: 2 }),
            h3: e.isActive('heading', { level: 3 }),
            bold: e.isActive('bold'),
            italic: e.isActive('italic'),
            strike: e.isActive('strike'),
            code: e.isActive('code'),
            bullet: e.isActive('bulletList'),
            ordered: e.isActive('orderedList'),
            task: e.isActive('taskList'),
            quote: e.isActive('blockquote'),
            codeBlock: e.isActive('codeBlock'),
            link: e.isActive('link'),
            table: e.isActive('table'),
          }
        : null,
  });

  if (!editor) return null;
  const c = () => editor.chain().focus();
  const tools: { key: string; label: string; icon: React.ReactNode; on?: boolean; run: () => void }[] = [
    { key: 'h1', label: '一级标题', icon: <Heading1 size={18} />, on: active?.h1, run: () => c().toggleHeading({ level: 1 }).run() },
    { key: 'h2', label: '二级标题', icon: <Heading2 size={18} />, on: active?.h2, run: () => c().toggleHeading({ level: 2 }).run() },
    { key: 'h3', label: '三级标题', icon: <Heading3 size={18} />, on: active?.h3, run: () => c().toggleHeading({ level: 3 }).run() },
    { key: 'b', label: '加粗', icon: <Bold size={18} />, on: active?.bold, run: () => c().toggleBold().run() },
    { key: 'i', label: '斜体', icon: <Italic size={18} />, on: active?.italic, run: () => c().toggleItalic().run() },
    { key: 's', label: '删除线', icon: <Strikethrough size={18} />, on: active?.strike, run: () => c().toggleStrike().run() },
    { key: 'code', label: '行内代码', icon: <Code size={18} />, on: active?.code, run: () => c().toggleCode().run() },
    { key: 'ul', label: '无序列表', icon: <List size={18} />, on: active?.bullet, run: () => c().toggleBulletList().run() },
    { key: 'ol', label: '有序列表', icon: <ListOrdered size={18} />, on: active?.ordered, run: () => c().toggleOrderedList().run() },
    { key: 'task', label: '任务列表', icon: <ListTodo size={18} />, on: active?.task, run: () => c().toggleTaskList().run() },
    { key: 'quote', label: '引用', icon: <Quote size={18} />, on: active?.quote, run: () => c().toggleBlockquote().run() },
    { key: 'cb', label: '代码块', icon: <SquareCode size={18} />, on: active?.codeBlock, run: () => c().toggleCodeBlock().run() },
    {
      key: 'link',
      label: active?.link ? '移除链接' : '插入链接',
      icon: active?.link ? <Unlink size={18} /> : <Link2 size={18} />,
      on: active?.link,
      run: () => (active?.link ? c().extendMarkRange('link').unsetLink().run() : setLinkOpen(true)),
    },
    {
      key: 'table',
      label: '插入表格',
      icon: <Table2 size={18} />,
      on: active?.table,
      run: () => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
    },
  ];
  if (onUploadImage) {
    tools.push({ key: 'img', label: uploading ? '图片上传中' : '插入图片', icon: <ImagePlus size={18} />, run: () => fileRef.current?.click() });
  }

  return (
    <div className="editor">
      {editable && (
        <div className="editor-toolbar" role="toolbar" aria-label="格式">
          {tools.map((t) => (
            <button
              key={t.key}
              type="button"
              className={`icon-btn tool-btn ${t.on ? 'is-on' : ''}`}
              aria-label={t.label}
              aria-pressed={t.on ?? undefined}
              title={t.label}
              disabled={t.key === 'img' && uploading}
              onMouseDown={(e) => e.preventDefault()}
              onClick={t.run}
            >
              {t.icon}
            </button>
          ))}
          {active?.table && (
            <span className="toolbar-group">
              <button type="button" className="btn btn-small" onClick={() => c().addRowAfter().run()}>加行</button>
              <button type="button" className="btn btn-small" onClick={() => c().addColumnAfter().run()}>加列</button>
              <button type="button" className="btn btn-small" onClick={() => c().deleteRow().run()}>删行</button>
              <button type="button" className="btn btn-small" onClick={() => c().deleteColumn().run()}>删列</button>
              <button type="button" className="btn btn-small" onClick={() => c().deleteTable().run()}>删表格</button>
            </span>
          )}
          {uploading && <span className="toolbar-note">图片上传中…</span>}
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            multiple
            hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = '';
              if (files.length) void insertImages(editor, files);
            }}
          />
        </div>
      )}
      <EditorContent editor={editor} />
      <PromptDialog
        open={linkOpen}
        title="插入链接"
        label="链接地址"
        placeholder="https://"
        initial=""
        confirmLabel="确定"
        onClose={() => setLinkOpen(false)}
        onSubmit={(v) => {
          setLinkOpen(false);
          const url = /^(https?:|mailto:)/i.test(v) ? v : 'https://' + v;
          if (editor.state.selection.empty) {
            c().insertContent({ type: 'text', text: v, marks: [{ type: 'link', attrs: { href: url } }] }).run();
          } else {
            c().extendMarkRange('link').setLink({ href: url }).run();
          }
        }}
      />
    </div>
  );
}
