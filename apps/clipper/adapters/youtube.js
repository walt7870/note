// YouTube：视频页单页收藏（标题、频道、封面、发布时间），链接规范为 watch?v=<id>。
NoteClipper.register({
  id: 'youtube',
  name: 'YouTube',
  app: 'youtube',
  hosts: ['youtube.com', 'youtu.be'],
  permissions: [],
  capabilities: { clip: true, extract: 'video', images: false, sync: false },
  clip: {
    extract(doc, loc) {
      const { dom } = NoteClipper;
      let id = new URLSearchParams(loc.search).get('v');
      if (!id && loc.hostname === 'youtu.be') id = loc.pathname.slice(1);
      const shorts = loc.pathname.match(/^\/shorts\/([\w-]{6,})/);
      if (!id && shorts) id = shorts[1];
      return {
        kind: 'video',
        url: id ? `https://www.youtube.com/watch?v=${id}` : undefined,
        title: dom.text(doc, ['h1.ytd-watch-metadata', '#title h1']) || dom.meta(doc, 'og:title', 'title'),
        author: dom.text(doc, ['#owner #channel-name a', 'ytd-channel-name a']) || dom.attr(doc, ['link[itemprop="name"]'], 'content'),
        site: 'YouTube',
        published_at: NoteClipper.toIso(dom.meta(doc, 'datePublished', 'uploadDate')),
        image: id ? `https://i.ytimg.com/vi/${id}/hqdefault.jpg` : dom.meta(doc, 'og:image'),
        description: dom.meta(doc, 'og:description', 'description'),
      };
    },
  },
});
