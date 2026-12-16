// 掘金：文章页正文。
NoteClipper.register({
  id: 'juejin',
  name: '掘金', // i18n-ok：显示名以语言包 site.<id> 为准，这里是缺键时的回退
  app: 'juejin',
  hosts: ['juejin.cn'],
  permissions: [],
  capabilities: { clip: true, extract: 'article', images: true, sync: false },
  clip: {
    extract(doc) {
      const { dom } = NoteClipper;
      return {
        kind: 'article',
        title: dom.text(doc, ['h1.article-title']) || dom.meta(doc, 'og:title'),
        author: dom.text(doc, ['.author-info-block .author-name', '.author-name .name', '.username']),
        site: '掘金', // i18n-ok：来源 meta 的站点名，存到服务端
        published_at: NoteClipper.toIso(dom.attr(doc, ['time'], 'datetime') || dom.meta(doc, 'datePublished')),
        contentRoot: dom.el(doc, ['.article-viewer.markdown-body', '.markdown-body']),
      };
    },
  },
});
