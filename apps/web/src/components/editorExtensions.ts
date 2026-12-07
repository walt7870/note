import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import Image from '@tiptap/extension-image';
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight';
import { ReactNodeViewRenderer } from '@tiptap/react';
import type { Extensions, JSONContent } from '@tiptap/core';
import { createLowlight } from 'lowlight';
import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import css from 'highlight.js/lib/languages/css';
import diff from 'highlight.js/lib/languages/diff';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import markdown from 'highlight.js/lib/languages/markdown';
import python from 'highlight.js/lib/languages/python';
import rust from 'highlight.js/lib/languages/rust';
import shell from 'highlight.js/lib/languages/shell';
import sql from 'highlight.js/lib/languages/sql';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';
import { CodeBlockView } from './CodeBlockView';
export { CODE_LANGUAGES } from './codeLanguages';


export const lowlight = createLowlight({
  bash, c, cpp, css, diff, go, java, javascript, json, markdown, python, rust, shell, sql, typescript, xml, yaml,
});

/** 代码块内容里有 ``` 时，外层围栏自动加长，避免往返时代码块被截断。标题栏与复制按钮是节点视图，不进正文。 */
const SafeCodeBlock = CodeBlockLowlight.extend({
  renderMarkdown: (node: JSONContent, h: { renderChildren: (c: JSONContent[]) => string }) => {
    const language = (node.attrs?.language as string | undefined) || '';
    const body = node.content ? h.renderChildren(node.content) : '';
    const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((s) => s.length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return [`${fence}${language}`, body, fence].join('\n');
  },
  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockView);
  },
}).configure({ lowlight, defaultLanguage: null });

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
