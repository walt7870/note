// 微博：单页收藏（详情页正文与图片）。微博网页的类名带哈希，按「类名包含」匹配，读不到时退回 Readability。
NoteClipper.register({
  id: 'weibo',
  name: '微博', // i18n-ok：显示名以语言包 site.<id> 为准，这里是缺键时的回退
  app: 'weibo',
  hosts: ['weibo.com', 'weibo.cn'],
  permissions: [],
  capabilities: { clip: true, extract: 'post', images: true, sync: false },
  clip: {
    extract(doc) {
      const { dom, truncate } = NoteClipper;
      const text = dom.el(doc, ['[class*="detail_wbtext"]', '.weibo-text', '[node-type="feed_list_content"]']);
      const t = text && (text.innerText || '').trim();
      const images = Array.from(doc.querySelectorAll('[class*="picture"] img, .weibo-media img, .media-pic img'))
        .map((i) => i.getAttribute('src'))
        .filter(Boolean);
      return {
        kind: 'post',
        title: t ? truncate(t.split('\n')[0], 60) : undefined,
        author: dom.text(doc, ['[class*="head_name"]', '.m-text-cut', '.W_f14']),
        site: '微博', // i18n-ok：来源 meta 的站点名，存到服务端
        published_at: NoteClipper.toIso(dom.attr(doc, ['[class*="head-info_time"]', 'a[class*="time"]'], 'title')),
        image: images[0],
        description: t ? truncate(t, 300) : undefined,
        contentRoot: text,
        images,
      };
    },
  },
});
