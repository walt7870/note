// CSDN：博客文章正文。
NoteClipper.register({
  id: 'csdn',
  name: 'CSDN',
  app: 'csdn',
  hosts: ['csdn.net'],
  permissions: [],
  capabilities: { clip: true, extract: 'article', images: true, sync: false },
  clip: {
    extract(doc) {
      const { dom } = NoteClipper;
      return {
        kind: 'article',
        title: dom.text(doc, ['h1#articleContentId', 'h1.title-article']) || dom.meta(doc, 'og:title'),
        author: dom.text(doc, ['.follow-nickName', '.profile-intro-name-boxTop a', '#uid']),
        site: 'CSDN',
        published_at: NoteClipper.toIso((dom.text(doc, ['.time']) || '').replace(/^[^\d]*/, '')),
        contentRoot: dom.el(doc, ['#content_views', '.article_content']),
      };
    },
  },
});
