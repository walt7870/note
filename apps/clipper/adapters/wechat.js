// 微信公众号文章（mp.weixin.qq.com）：单页收藏带正文。网页端没有「我的收藏」，不做同步。
// 选择器依据：jackwener/wechat-article-to-markdown、RSSHub lib/utils/wechat-mp.ts。
NoteClipper.register({
  id: 'wechat',
  name: '微信公众号', // i18n-ok：显示名以语言包 site.<id> 为准，这里是缺键时的回退
  app: 'wechat',
  hosts: ['mp.weixin.qq.com'],
  permissions: [],
  capabilities: { clip: true, extract: 'article', images: true, sync: false },
  clip: {
    extract(doc) {
      const { dom, toIso } = NoteClipper;
      const root = doc.querySelector('#js_content');
      if (root) {
        // 懒加载图片：真实地址在 data-src
        for (const img of root.querySelectorAll('img[data-src]')) img.setAttribute('src', img.getAttribute('data-src'));
        root.style.visibility = 'visible';
      }
      // 发布时间：页面里的 #publish_time 是渲染后的文字；脚本变量 ct / create_time 是秒级时间戳
      let published;
      for (const s of doc.querySelectorAll('script:not([src])')) {
        const m = s.textContent.match(/\b(?:var\s+ct|create_time)\s*[=:]\s*(?:JsDecode\()?["']?(\d{10})["']?/);
        if (m) {
          published = toIso(Number(m[1]));
          break;
        }
      }
      if (!published) {
        const t = dom.text(doc, '#publish_time');
        if (t && /\d{4}/.test(t)) published = toIso(t.replace(/年|月/g, '-').replace(/日/, ' ').trim()); // i18n-ok：解析页面上的日期
      }
      return {
        kind: 'article',
        title: dom.text(doc, ['#activity-name', '.rich_media_title']) || dom.meta(doc, 'og:title'),
        author: dom.text(doc, ['#js_name', '.wx_follow_nickname']) || dom.meta(doc, 'author'),
        site: '微信公众号', // i18n-ok：来源 meta 的站点名，存到服务端
        published_at: published,
        image: dom.meta(doc, 'og:image', 'twitter:image'),
        description: dom.meta(doc, 'og:description', 'description'),
        contentRoot: root,
      };
    },
  },
});
