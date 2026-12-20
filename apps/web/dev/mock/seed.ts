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
    recent_at: t,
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

// 官网截图用的展示数据：内容真实可读，不含测试用的恶意标题和超长文本。
// 开发时用 NOTE_MOCK_SEED=showcase npm run dev 启用（见 plugin.ts）。
const SHOWCASE_DOC = `# 长上下文推理的显存账

长上下文的成本主要在 **KV Cache**：每多一个 token，每一层都要多存一份 K 和 V。

## 怎么估算

显存 ≈ 2 × 层数 × 隐藏维度 × 上下文长度 × 每个数的字节数。以 7B 模型、32K 上下文、FP16 为例，单条请求的 KV Cache 就要 16 GB 左右。

## 几种省法

| 方案 | 思路 | 代价 |
| --- | --- | --- |
| PagedAttention | 按页分配，减少碎片 | 实现复杂 |
| GQA | 多个查询头共用 K、V | 需要重新训练 |
| 量化 KV | 用 INT8 或 FP8 存 | 少量精度损失 |

> 收藏来源：小红书「推理优化」专辑、B 站讲解视频，以及一篇公众号长文。

- [x] 读完 vLLM 论文
- [ ] 整理成博客提纲
`;

export function showcaseSeed(): MockDb {
  const t = new Date().toISOString();
  const spaces: Space[] = [
    { id: 'SPACE_TECH', name: '技术笔记', description: '模型、推理与工程', icon: null, sort_order: 0, note_count: 0, created_at: t, updated_at: t },
    { id: 'SPACE_READ', name: '读书与摘录', description: '', icon: null, sort_order: 1, note_count: 0, created_at: t, updated_at: t },
    { id: 'SPACE_XHS', name: '小红书收藏', description: '浏览器扩展同步', icon: null, sort_order: 2, note_count: 0, created_at: t, updated_at: t },
    { id: 'SPACE_BILI', name: 'B站收藏', description: '浏览器扩展同步', icon: null, sort_order: 3, note_count: 0, created_at: t, updated_at: t },
  ];
  const notes: MockNote[] = [
    n({
      id: 'S1', title: '大模型推理优化的 7 个技巧，看完显存省一半', source_app: 'xhs', source_url: 'https://www.xiaohongshu.com/explore/1', tags: ['推理'],
      body_md: '1. 用 PagedAttention 管理 KV Cache\n2. 开启连续批处理\n3. KV Cache 量化到 FP8\n4. 投机解码加速生成\n5. 前缀缓存复用系统提示词\n6. 张量并行拆分大模型\n7. 合理设置最大上下文长度',
      source: { app: 'xhs', url: 'https://www.xiaohongshu.com/explore/1', original_url: 'https://www.xiaohongshu.com/explore/1', raw_payload: '', enrich_status: 'done', meta: { title: '大模型推理优化的 7 个技巧，看完显存省一半', description: '整理了这半年做推理服务踩过的坑，从显存到吞吐，一条一条讲清楚。', site: '小红书', author: 'AI 工程笔记' } },
    }, 4),
    n({ id: 'S2', title: '从零实现 PagedAttention：KV Cache 分页管理全过程', source_app: 'bilibili', source_url: 'https://www.bilibili.com/video/BV1', tags: ['推理'] }, 26),
    n({ id: 'S3', title: 'SQLite FTS5 做中文全文检索：分词、排序与高亮', source_app: 'wechat', source_url: 'https://mp.weixin.qq.com/s/abc' }, 58),
    n({ id: 'S4', title: '周末把收件箱清空，把推理相关的收藏归到技术笔记', kind: 'memo', source_app: 'manual', tags: ['待办'] }, 75),
    n({ id: 'S5', title: '如何评价 Rust 在后端服务里的落地成本？', source_app: 'zhihu', source_url: 'https://www.zhihu.com/question/1' }, 130),
    n({ id: 'S6', title: '一分钟看懂投机解码：小模型先猜，大模型验证', source_app: 'douyin', source_url: 'https://www.douyin.com/video/1' }, 190),
    n({ id: 'S7', title: '个人知识管理：收藏不等于学会', source_app: 'web', source_url: 'https://example.com/pkm' }, 260),
    n({ id: 'S8', title: '想法：给每个知识库加一个「本周新增」视图', kind: 'memo', source_app: 'manual' }, 330),
    n({ id: 'S9', title: '下周读完《置身事内》第三章，摘录放进读书与摘录', kind: 'memo', source_app: 'manual', tags: ['读书'] }, 600),
    n({ id: 'S10', title: '周会提到的向量数据库对比，记得找原文链接', kind: 'memo', source_app: 'manual' }, 1500),
    n({ id: 'S11', title: '博客选题：为什么我把收藏都搬到了自己的笔记里', kind: 'memo', source_app: 'manual', tags: ['博客'] }, 2900),
    n({ id: 'F1', title: '推理', kind: 'folder', status: 'filed', space_id: 'SPACE_TECH', sort_order: 0 }, 1000),
    n({ id: 'D1', title: '长上下文推理的显存账', kind: 'doc', status: 'filed', space_id: 'SPACE_TECH', parent_id: 'F1', sort_order: 0, body_md: SHOWCASE_DOC, tags: ['推理', 'KV Cache'] }, 40),
    n({ id: 'D2', title: '投机解码速记', kind: 'doc', status: 'filed', space_id: 'SPACE_TECH', parent_id: 'F1', sort_order: 1, body_md: '# 投机解码\n\n小模型先猜，大模型并行验证。' }, 1100),
    n({ id: 'F2', title: '检索', kind: 'folder', status: 'filed', space_id: 'SPACE_TECH', sort_order: 1 }, 1200),
    n({ id: 'D3', title: 'FTS5 中文检索方案', kind: 'doc', status: 'filed', space_id: 'SPACE_TECH', parent_id: 'F2', sort_order: 0, body_md: '# FTS5 中文检索方案\n\nSQLite 自带的 FTS5 按空格切词，中文需要先切好再写入索引。\n\n## 写入\n\n- 标题、正文、来源摘要分别切词，用空格连起来写进 FTS5\n- 中日韩连续字符切成单字加重叠二元组，英文转小写、数字保持原样\n\n## 查询\n\n1. 查询词用同一套规则切分\n2. 按 bm25 排序，标题命中加权\n3. 在原文中定位命中位置，生成带高亮的摘要\n\n> 索引和查询必须用同一个切词函数，否则会出现搜得到、高亮不上的情况。' }, 1300),
    n({ id: 'D4', title: '收藏来的小红书：推理优化合集', kind: 'clip', status: 'filed', space_id: 'SPACE_TECH', sort_order: 2, source_app: 'xhs', source_url: 'https://www.xiaohongshu.com/explore/2' }, 1400),
    n({ id: 'D5', title: '《置身事内》摘录：地方财政那一章', kind: 'doc', status: 'filed', space_id: 'SPACE_READ', body_md: '# 摘录\n\n土地财政的来龙去脉。' }, 2000),
  ];
  return { notes, spaces, files: new Map() };
}
