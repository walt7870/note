// 少数派：文章正文。
NoteClipper.register({
  id: 'sspai',
  name: '少数派',
  app: 'sspai',
  hosts: ['sspai.com'],
  permissions: [],
  capabilities: { clip: true, extract: 'article', images: true, sync: false },
  clip: {
    extract(doc) {
      const { dom } = NoteClipper;
      return {
        kind: 'article',
        title: dom.text(doc, ['.article-header .title', 'h1.title', 'h1']) || dom.meta(doc, 'og:title'),
        author: dom.text(doc, ['.article-author .nickname', '.nickname']),
        site: '少数派',
        published_at: NoteClipper.toIso(dom.meta(doc, 'article:published_time')),
        contentRoot: dom.el(doc, ['.article-body .content', '.article-body', 'article .content']),
      };
    },
  },
});
