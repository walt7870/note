import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import CodeBlock from '@tiptap/extension-code-block';
import type { Extensions, JSONContent } from '@tiptap/core';

/** 代码块内容里有 ``` 时，外层围栏自动加长，避免往返时代码块被截断。 */
const SafeCodeBlock = CodeBlock.extend({
  renderMarkdown: (node: JSONContent, h: { renderChildren: (c: JSONContent[]) => string }) => {
    const language = (node.attrs?.language as string | undefined) || '';
    const body = node.content ? h.renderChildren(node.content) : '';
    const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((s) => s.length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return [`${fence}${language}`, body, fence].join('\n');
  },
});

/** 编辑器与 Markdown 往返共用的扩展集合。 */
export function editorExtensions(): Extensions {
  return [
    StarterKit.configure({
      codeBlock: false,
      link: { openOnClick: false, autolink: true, HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: '_blank' } },
    }),
    SafeCodeBlock,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    Image.configure({ HTMLAttributes: { referrerpolicy: 'no-referrer', loading: 'lazy' } }),
    Markdown.configure({ markedOptions: { gfm: true } }),
  ];
}
