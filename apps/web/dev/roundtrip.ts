// 开发专用：Markdown 往返检查，打开 /dev/roundtrip.html 查看结果。
import { Editor } from '@tiptap/core';
import { editorExtensions } from '../src/components/editorExtensions';
import { RICH_MD } from './mock/seed';

const extra = `

1. 外层
   1. 内层有序
2. 外层二

- [ ] 任务
  - [x] 子任务

行内 HTML：<kbd>Ctrl</kbd> 与 <img src=x onerror="alert(1)">

\`\`\`
包含 \`\`\` 三个反引号的代码？不，这里只有 \` 单个
\`\`\`

带 **加粗 [链接](https://a.com/x_y)** 的段落。
`;
const fence = '````md\n```js\nconsole.log(1)\n```\n````\n';
const fixtures = [RICH_MD, RICH_MD + extra, fence];
const out: Record<string, unknown> = {};
fixtures.forEach((md, i) => {
  const ed = new Editor({ extensions: editorExtensions(), content: md, contentType: 'markdown' });
  const once = ed.getMarkdown();
  const ed2 = new Editor({ extensions: editorExtensions(), content: once, contentType: 'markdown' });
  const twice = ed2.getMarkdown();
  out['fixture' + i] = { input: md, once, stable: once === twice, twice: once === twice ? '(same)' : twice };
});
(window as unknown as { __rt: unknown }).__rt = out;
document.getElementById('out')!.textContent = JSON.stringify(out, null, 2);
