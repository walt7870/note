// 知乎
// - 单页收藏：回答、专栏文章带正文。
// - 收藏同步：收藏夹接口不需要 x-zse-96 签名（RSSHub 只给回答、动态等接口签名，收藏夹接口不签；
//   zly2006/zhihu-plus-plus 的扩展同样直接带 Cookie 调用），在知乎页面里同源读取：
//   GET /api/v4/me → url_token
//   GET /api/v4/people/<url_token>/collections?offset=&limit=20 → data[]{id, title}, paging.is_end
//   GET /api/v4/collections/<id>/items?offset=&limit=20 → data[]{created, content{type, id, url, title, question.title, author.name, excerpt}}
//   接口失败时，在收藏夹详情页（/collection/<id>）退回读取页面结构。
(function () {
  const t = (key, params) => NoteClipperI18n.t(key, params);
  const API = 'https://www.zhihu.com/api/v4';

  function mapContent(c, created) {
    const { truncate, toIso } = NoteClipper;
    if (!c || !c.id) return null;
    const id = String(c.id);
    let item_id;
    let url;
    let title;
    switch (c.type) {
      case 'answer': {
        const qid = c.question && c.question.id;
        item_id = `answer_${id}`;
        url = qid ? `https://www.zhihu.com/question/${qid}/answer/${id}` : `https://www.zhihu.com/answer/${id}`;
        title = c.question && c.question.title;
        break;
      }
      case 'article':
        item_id = `article_${id}`;
        url = `https://zhuanlan.zhihu.com/p/${id}`;
        title = c.title;
        break;
      case 'zvideo':
        item_id = `zvideo_${id}`;
        url = `https://www.zhihu.com/zvideo/${id}`;
        title = c.title;
        break;
      case 'pin':
        item_id = `pin_${id}`;
        url = `https://www.zhihu.com/pin/${id}`;
        title = c.excerpt_title || c.excerpt || '想法'; // i18n-ok：存到服务端的条目标题，不随界面语言变
        break;
      default:
        return null;
    }
    return {
      item_id,
      title: truncate(title || '', 500),
      url,
      author: (c.author && c.author.name) || undefined,
      author_id: (c.author && (c.author.url_token || c.author.id)) || undefined,
      description: c.excerpt ? truncate(String(c.excerpt).replace(/<[^>]+>/g, ''), 2000) : undefined,
      cover_url: NoteClipper.httpsUrl(c.thumbnail || c.image_url) || undefined,
      collected_at: toIso(created),
    };
  }

  function domItems(doc) {
    const out = [];
    for (const a of doc.querySelectorAll('.CollectionDetailPageItem .ContentItem-title a[href], .CollectionDetailPageItem h2 a[href]')) {
      const href = new URL(a.getAttribute('href'), location.href);
      const m = href.pathname.match(/\/question\/(\d+)\/answer\/(\d+)/) || href.pathname.match(/\/p\/(\d+)/);
      if (!m) continue;
      const isAnswer = m.length === 3;
      out.push({
        item_id: isAnswer ? `answer_${m[2]}` : `article_${m[1]}`,
        title: (a.textContent || '').trim(),
        url: isAnswer ? `https://www.zhihu.com/question/${m[1]}/answer/${m[2]}` : `https://zhuanlan.zhihu.com/p/${m[1]}`,
      });
    }
    return out;
  }

  async function paged(ctx, url, onPage) {
    for (let offset = 0; ; offset += 20) {
      const j = await ctx.fetchJson(`${url}${url.includes('?') ? '&' : '?'}offset=${offset}&limit=20`);
      if (!j || !Array.isArray(j.data)) throw new Error(t('sync.zhihu.badShape'));
      const stop = onPage(j.data);
      if (stop || !j.paging || j.paging.is_end || !j.data.length) return;
      if (ctx.stopped()) return;
      await ctx.jitter();
    }
  }

  NoteClipper.register({
    id: 'zhihu',
    name: '知乎', // i18n-ok：显示名以语言包 site.<id> 为准，这里是缺键时的回退
    app: 'zhihu',
    hosts: ['zhihu.com'],
    permissions: ['https://www.zhihu.com/*', 'https://zhuanlan.zhihu.com/*'],
    capabilities: { clip: true, extract: 'article', images: false, sync: true },
    clip: {
      extract(doc, loc) {
        const { dom } = NoteClipper;
        const answer = loc.pathname.match(/\/question\/(\d+)\/answer\/(\d+)/);
        const article = loc.hostname === 'zhuanlan.zhihu.com' && loc.pathname.match(/\/p\/(\d+)/);
        if (answer) {
          const item = dom.el(doc, ['.AnswerCard', '.Card.AnswerCard', '.ContentItem.AnswerItem']) || doc;
          return {
            kind: 'article',
            url: `https://www.zhihu.com/question/${answer[1]}/answer/${answer[2]}`,
            title: dom.text(doc, ['h1.QuestionHeader-title']) || dom.meta(doc, 'og:title'),
            author: dom.text(item, ['.AuthorInfo-name', '.AuthorInfo meta[itemprop=name]']) || dom.attr(item, ['.AuthorInfo meta[itemprop="name"]'], 'content'),
            site: '知乎', // i18n-ok：来源 meta 的站点名，存到服务端
            published_at: NoteClipper.toIso(dom.attr(item, ['meta[itemprop="dateCreated"]'], 'content')),
            contentRoot: dom.el(item, ['.RichContent-inner .RichText', '.RichText']),
          };
        }
        if (article) {
          return {
            kind: 'article',
            url: `https://zhuanlan.zhihu.com/p/${article[1]}`,
            title: dom.text(doc, ['h1.Post-Title']) || dom.meta(doc, 'og:title'),
            author: dom.text(doc, ['.AuthorInfo-name', '.Post-Author .UserLink-link']),
            site: '知乎专栏', // i18n-ok：来源 meta 的站点名，存到服务端
            published_at: NoteClipper.toIso(dom.meta(doc, 'article:published_time')),
            image: dom.meta(doc, 'og:image'),
            contentRoot: dom.el(doc, ['.Post-RichText', '.RichText']),
          };
        }
        return { site: '知乎' }; // i18n-ok：来源 meta 的站点名，存到服务端
      },
    },
    sync: {
      space: '知乎收藏', // i18n-ok：服务端知识库的实际名称（collection.rs SITES）
      startUrl: 'https://www.zhihu.com/',
      tabMatch: 'https://www.zhihu.com/*',
      navigates: false,
      buttonOn(loc) {
        return /\/collection\/\d+|\/people\/[^/]+\/collections/.test(loc.pathname);
      },
      async collect(ctx) {
        const items = new Map();
        const albums = {};
        let complete = true;
        try {
          const me = await ctx.fetchJson(`${API}/me`);
          if (!me || !me.url_token) throw new Error(t('sync.zhihu.notLoggedIn'));
          const folders = [];
          await paged(ctx, `${API}/people/${encodeURIComponent(me.url_token)}/collections`, (data) => {
            for (const f of data) if (f && f.id) folders.push({ id: f.id, name: String(f.title || '').trim() || `收藏夹 ${f.id}` }); // i18n-ok：目录名
          });
          for (const f of folders) {
            if (ctx.stopped() || items.size >= ctx.job.limit) {
              complete = false;
              break;
            }
            albums[f.name] = [];
            await paged(ctx, `${API}/collections/${f.id}/items`, (data) => {
              let hitKnown = false;
              for (const row of data) {
                const it = mapContent(row.content || row, row.created);
                if (!it) continue;
                if (ctx.job.incremental && ctx.job.knownIds.has(it.item_id)) hitKnown = true;
                albums[f.name].push(it.item_id);
                if (!items.has(it.item_id)) items.set(it.item_id, it);
              }
              ctx.progress(t('sync.progress.total', { label: t('sync.label.folder', { name: f.name }), count: items.size }), items.size);
              if (hitKnown) complete = false;
              return hitKnown || items.size >= ctx.job.limit;
            });
          }
        } catch (e) {
          const fromDom = /\/collection\/\d+/.test(location.pathname) ? domItems(document) : [];
          if (!fromDom.length) throw e;
          ctx.warn(t('sync.zhihu.fromDom', { error: e.message, count: fromDom.length }));
          const name = NoteClipper.dom.text(document, ['.CollectionDetailPageHeader-title']) || '当前收藏夹'; // i18n-ok：目录名
          albums[name] = fromDom.map((i) => i.item_id);
          for (const it of fromDom) items.set(it.item_id, it);
          complete = false;
        }
        return { items: Array.from(items.values()), albums, done: true, albumsComplete: complete };
      },
    },
  });
})();
