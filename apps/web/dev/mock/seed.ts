import type { App, Note, Space } from '../../src/api/types.ts';

export type MockNote = Note & { client_id?: string };
export interface MockDb {
  notes: MockNote[];
  spaces: Space[];
  files: Map<string, { mime: string; data: Buffer }>;
}

export const RICH_MD = `# 推理服务的 KV Cache 笔记

这一段有**加粗**、*斜体*、\`行内代码\`和[一个链接](https://example.com/kv?a=1&b=2)。

## 列表

- 第一项
- 第二项
  - 嵌套一
  - 嵌套二
- 第三项

1. 步骤一
2. 步骤二

## 任务

- [ ] 读论文
- [x] 整理图示

> 引用：缓存命中率决定了长上下文的成本。

\`\`\`python
def f(x):
    return f"\`{x}\`"
\`\`\`

| 方案 | 显存 | 备注 |
| --- | --- | --- |
| PagedAttention | 低 | **推荐** |
| 朴素 | 高 | \`baseline\` |

![示意图](https://example.com/kv.png)
`;

function n(p: Partial<MockNote> & { id: string; title: string }, minutesAgo: number): MockNote {
  const t = new Date(Date.now() - minutesAgo * 60_000).toISOString();
  const app = (p.source_app ?? null) as App | null;
  return {
    kind: 'clip',
    excerpt: '',
    status: 'inbox',
    visibility: 'private',
    tags: [],
    space_id: null,
    parent_id: null,
    sort_order: 0,
    source_app: app,
    source_url: null,
    created_at: t,
    updated_at: t,
    version: 1,
    body_md: '',
    source: app && app !== 'manual'
      ? { app, url: p.source_url ?? null, original_url: p.source_url ?? null, raw_payload: p.body_md ?? '', enrich_status: 'done', meta: { title: p.title, description: '来源页面的摘要文字。', site: p.source_url ? new URL(p.source_url).hostname : undefined } }
      : null,
    attachments: [],
    usages: [],
    ...p,
  };
}

export function seed(): MockDb {
  const t = new Date().toISOString();
  const spaces: Space[] = [
    { id: 'SPACE_TECH', name: '技术素材', description: '模型、推理与工程', icon: null, sort_order: 0, note_count: 0, created_at: t, updated_at: t },
    { id: 'SPACE_BLOG', name: '博客选题', description: '', icon: null, sort_order: 1, note_count: 0, created_at: t, updated_at: t },
    { id: 'SPACE_LONG', name: '声学与语音课程资料整理（含历年讲义、作业与实验记录的长名字知识库）', description: '', icon: null, sort_order: 2, note_count: 0, created_at: t, updated_at: t },
  ];
  const notes: MockNote[] = [
    n({ id: 'N_XHS1', title: '大模型推理优化的 7 个技巧，看完显存省一半', source_app: 'xhs', source_url: 'http://xhslink.com/a/AbCdEf', body_md: '大模型推理优化的 7 个技巧 http://xhslink.com/a/AbCdEf 复制本条信息，打开小红书查看', tags: ['topic:llm'] }, 5),
    n({ id: 'N_BILI', title: '【硬核】从零实现 PagedAttention：KV Cache 分页管理全过程讲解', source_app: 'bilibili', source_url: 'https://b23.tv/xyz123', body_md: '【硬核】从零实现 PagedAttention https://b23.tv/xyz123' }, 30),
    n({ id: 'N_WX', title: '一篇关于 SQLite FTS5 中文分词的公众号文章', source_app: 'wechat', source_url: 'https://mp.weixin.qq.com/s/very-long-path-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', body_md: 'https://mp.weixin.qq.com/s/very-long-path-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }, 90),
    n({ id: 'N_ZH', title: '如何评价 Capacitor 9 的安卓分享接收能力？', source_app: 'zhihu', source_url: 'https://www.zhihu.com/question/1', body_md: '如何评价 Capacitor 9 https://www.zhihu.com/question/1' }, 200),
    n({ id: 'N_FAIL', title: 'https://example.com/fail/一个补全失败的网页', source_app: 'web', source_url: 'https://example.com/fail/page', body_md: 'https://example.com/fail/page' }, 300),
    n({ id: 'N_XSS', title: '<img src=x onerror=alert(1)>恶意标题测试', kind: 'memo', source_app: 'manual', body_md: '正文里也有 <img src=x onerror=alert(2)> 和 <script>alert(3)</script> KV 缓存', tags: ['测试'] }, 400),
    n({ id: 'N_MEMO1', title: '周末把收件箱清空，顺便给小红书收藏补链接', kind: 'memo', source_app: 'manual', body_md: '周末把收件箱清空，顺便给小红书收藏补链接', tags: ['待办'] }, 15),
    n({ id: 'N_LONG', title: '超长标题测试：这是一个非常非常长的中文标题，用来检查列表、阅读区标题和面包屑在窄屏下是否会把操作按钮挤出屏幕之外的情况', kind: 'memo', source_app: 'manual', body_md: 'Averyveryverylongunbrokenstringwithoutanyspacesatall_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' }, 600),
    // 知识库：技术素材
    n({ id: 'F_INFER', title: '推理', kind: 'folder', status: 'filed', space_id: 'SPACE_TECH', sort_order: 0 }, 1000),
    n({ id: 'D_KV', title: '推理服务的 KV Cache 笔记', kind: 'doc', status: 'filed', space_id: 'SPACE_TECH', parent_id: 'F_INFER', sort_order: 0, body_md: RICH_MD, tags: ['topic:kv-cache', 'series:acoustics-speech-course'], usages: [{ project: 'creation', ref: 'series:llm-inference', by: 'claude-code', at: t }, { project: 'blog', ref: 'src/content/posts/kv-cache.md', by: 'codex', at: t }] }, 50),
    n({ id: 'D_SPEC', title: '投机解码速记', kind: 'doc', status: 'filed', space_id: 'SPACE_TECH', parent_id: 'F_INFER', sort_order: 1, body_md: '# 投机解码\n\n小模型先猜，大模型并行验证。' }, 1100),
    n({ id: 'F_DATA', title: '数据', kind: 'folder', status: 'filed', space_id: 'SPACE_TECH', sort_order: 1 }, 1200),
    n({ id: 'D_FTS', title: 'FTS5 中文检索方案', kind: 'doc', status: 'filed', space_id: 'SPACE_TECH', parent_id: 'F_DATA', sort_order: 0, body_md: '用 Intl.Segmenter 预分词后写入 FTS5。', tags: ['topic:search'] }, 1300),
    n({ id: 'D_ROOT', title: '收藏来的小红书：推理优化合集', kind: 'clip', status: 'filed', space_id: 'SPACE_TECH', sort_order: 2, source_app: 'xhs', source_url: 'http://xhslink.com/a/Zz', body_md: '推理优化合集 http://xhslink.com/a/Zz' }, 1400),
    // 旧的小红书清单导入条目（import_xhs）：没有链接，来源只有清单原文那一行，未补全
    n({
      id: 'D_XHS_LEGACY', title: '长上下文推理的显存账怎么算', kind: 'clip', status: 'filed', space_id: 'SPACE_TECH', sort_order: 3, source_app: 'xhs', tags: ['xhs:推理'],
      body_md: '来自小红书收藏清单，原链接待补。\n\n- 专辑：推理\n- 清单编号：131',
      source: { app: 'xhs', url: null, original_url: null, raw_payload: '- 长上下文推理的显存账怎么算 <!--131-->', enrich_status: 'none', meta: null, device: null },
    }, 1450),
    n({ id: 'D_BLOG', title: '写一篇：个人笔记系统的设计取舍', kind: 'doc', status: 'filed', space_id: 'SPACE_BLOG', body_md: '## 提纲\n\n- 为什么不用 git 做主存储\n- 离线队列', visibility: 'blog-candidate', tags: ['blog:ai'] }, 70),
    n({ id: 'N_ARCH', title: '已经看过的一条旧收藏', status: 'archived', source_app: 'web', source_url: 'https://example.com/old', body_md: 'https://example.com/old' }, 5000),
  ];
  return { notes, spaces, files: new Map() };
}
