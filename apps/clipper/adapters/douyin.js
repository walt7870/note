// 抖音（www.douyin.com）
// - 单页收藏：视频页（/video/<id>，或推荐流里的 ?modal_id=<id>）的标题、作者、封面；分享短链 v.douyin.com 由浏览器跳转后即为视频页，
//   右键收藏短链时由服务端补全展开。
// - 收藏同步：抖音网页接口带 a_bogus 等签名，扩展不自己调接口，只截获页面自己的请求，并滚动加载：
//   POST /aweme/v1/web/aweme/listcollection/ → aweme_list[], cursor, has_more（全部收藏）
//   GET  /aweme/v1/web/collects/list/        → collects_list[]{collects_id, collects_name, total_number}（收藏夹）
//   GET  /aweme/v1/web/collects/video/list/  → aweme_list[]（收藏夹内容，需要点开收藏夹，尽力而为）
//   依据：JoeanAmier/TikTokDownloader src/interface/collection.py、collects.py；Johnserf-Seed/f2 filter.py；RSSHub saved-posts.ts。
(function () {
  const t = (key, params) => NoteClipperI18n.t(key, params);
  const RE_ALL = /\/aweme\/v1\/web\/aweme\/listcollection/;
  const RE_FOLDERS = /\/aweme\/v1\/web\/collects\/list/;
  const RE_FOLDER_ITEMS = /\/aweme\/v1\/web\/collects\/video\/list/;

  function mapAweme(a) {
    const { httpsUrl, truncate, pick } = NoteClipper;
    const id = a && (a.aweme_id || a.awemeId);
    if (!id || !/^\d+$/.test(String(id))) return null;
    const isNote = a.aweme_type === 68 || a.awemeType === 68;
    const cover = pick(a, 'video.cover.url_list.0', 'video.origin_cover.url_list.0', 'images.0.url_list.0');
    const dur = pick(a, 'video.duration', 'duration');
    return {
      item_id: String(id),
      title: truncate(a.desc || a.preview_title || '', 500),
      url: `https://www.douyin.com/${isNote ? 'note' : 'video'}/${id}`,
      cover_url: httpsUrl(cover) || undefined,
      author: pick(a, 'author.nickname') || undefined,
      author_id: pick(a, 'author.sec_uid', 'author.uid') || undefined,
      duration: typeof dur === 'number' ? Math.round(dur > 10000 ? dur / 1000 : dur) : undefined,
      collected_at: NoteClipper.toIso(a.collect_time || a.collected_time),
    };
  }

  async function scrollAweme(ctx, re, label, limit) {
    const seen = new Map();
    let lastSeq = 0;
    let idle = 0;
    let hasMore = true;
    let sawApi = false;
    let hitKnown = false;
    for (;;) {
      for (const c of ctx.captured(re)) {
        if (c.seq <= lastSeq) continue;
        lastSeq = c.seq;
        const list = c.data && c.data.aweme_list;
        if (!Array.isArray(list)) {
          if (c.data && c.data.status_code && c.data.status_code !== 0) ctx.warn(t('sync.dy.apiError', { label, code: String(c.data.status_code) }));
          else ctx.warn(t('sync.dy.badShape', { label }));
          continue;
        }
        sawApi = true;
        hasMore = !!c.data.has_more;
        for (const a of list) {
          const it = mapAweme(a);
          if (!it) continue;
          if (ctx.job.incremental && ctx.job.knownIds.has(it.item_id)) hitKnown = true;
          if (!seen.has(it.item_id)) seen.set(it.item_id, it);
        }
        idle = 0;
      }
      ctx.progress(t('sync.progress.read', { label, count: seen.size }), seen.size);
      if (!hasMore || hitKnown || seen.size >= limit || ctx.stopped()) break;
      if (++idle > 4) break;
      ctx.scrollToBottom();
      await ctx.jitter();
    }
    return { items: Array.from(seen.values()), sawApi, complete: !hasMore };
  }

  NoteClipper.register({
    id: 'douyin',
    name: '抖音', // i18n-ok：显示名以语言包 site.<id> 为准，这里是缺键时的回退
    app: 'douyin',
    hosts: ['douyin.com', 'iesdouyin.com'],
    permissions: ['https://www.douyin.com/*'],
    capabilities: { clip: true, extract: 'video', images: false, sync: true },
    clip: {
      extract(doc, loc) {
        const { dom, canonicalUrl } = NoteClipper;
        const url = canonicalUrl(loc.href);
        const isItem = /douyin\.com\/(video|note)\/\d+$/.test(url);
        let title = dom.text(doc, ['[data-e2e="video-desc"]', '[data-e2e="detail-video-info"] h1', 'h1']) || dom.meta(doc, 'og:title') || doc.title;
        title = title && title.replace(/\s*-\s*抖音\s*$/, ''); // i18n-ok：去掉页面标题后缀
        return {
          kind: 'video',
          url: isItem ? url : undefined,
          title,
          author: dom.text(doc, ['[data-e2e="video-author-name"]', '[data-e2e="user-info"] a span', '.account-name']),
          site: '抖音', // i18n-ok：来源 meta 的站点名，存到服务端
          image: NoteClipper.httpsUrl(dom.meta(doc, 'og:image') || dom.attr(doc, ['xg-poster img', '.xgplayer-poster img'], 'src')),
          description: dom.meta(doc, 'description'),
        };
      },
    },
    sync: {
      space: '抖音收藏', // i18n-ok：服务端知识库的实际名称（collection.rs SITES）
      startUrl: 'https://www.douyin.com/user/self?showTab=favorite_collection',
      tabMatch: 'https://www.douyin.com/*',
      navigates: true,
      hook: true, // 需要 content/hook.js 截获页面请求（路径规则写在 hook.js 的 PATTERNS 里）
      buttonOn(loc) {
        return loc.pathname.startsWith('/user/self');
      },
      async collect(ctx) {
        const st = ctx.state;
        if (!location.pathname.startsWith('/user/self') || !/favorite_collection/.test(location.search)) {
          st.navs = (st.navs || 0) + 1;
          if (st.navs > 2) throw new Error(t('sync.dy.cannotOpen'));
          return ctx.navigate('https://www.douyin.com/user/self?showTab=favorite_collection');
        }
        const all = await scrollAweme(ctx, RE_ALL, t('sync.label.favorites'), ctx.job.limit);
        if (!all.sawApi) throw new Error(t('sync.dy.noList'));
        if (!ctx.job.readAlbums || ctx.stopped()) return { items: all.items, done: true };

        // 收藏夹：切到「收藏夹」子标签，读取列表，再逐个点开（依赖页面结构，读不到时只给出提示）
        window.scrollTo(0, 0);
        ctx.clickText('[role="tab"], .tab-item, span, div', '收藏夹', true); // i18n-ok：匹配页面上的按钮文字
        await ctx.jitter();
        let folders = [];
        for (let i = 0; i < 5 && !folders.length; i++) {
          for (const c of ctx.captured(RE_FOLDERS)) {
            const l = c.data && c.data.collects_list;
            if (Array.isArray(l)) folders = l.map((f) => ({ id: String(f.collects_id_str || f.collects_id), name: String(f.collects_name || '').trim() }));
          }
          if (!folders.length) await ctx.jitter();
        }
        const albums = {};
        let complete = folders.length > 0;
        if (!folders.length) ctx.warn(t('sync.dy.noFolders'));
        for (const f of folders) {
          if (ctx.stopped()) {
            complete = false;
            break;
          }
          const before = ctx.seq();
          if (!ctx.clickText('div, span, a', f.name, true)) {
            ctx.warn(t('sync.dy.folderMissing', { name: f.name }));
            complete = false;
            continue;
          }
          await ctx.jitter();
          const r = await scrollAweme(ctx, RE_FOLDER_ITEMS, t('sync.label.folder', { name: f.name }), ctx.job.limit);
          if (ctx.seq() === before || !r.sawApi) {
            ctx.warn(t('sync.dy.folderEmpty', { name: f.name }));
            complete = false;
          }
          albums[f.name] = r.items.map((i) => i.item_id);
          for (const it of r.items) if (!all.items.some((x) => x.item_id === it.item_id)) all.items.push(it);
          // 回到收藏夹列表（不用 history.back，避免离开收藏页）
          ctx.clickText('[role="tab"], .tab-item, span, div', '收藏夹', true); // i18n-ok：匹配页面上的按钮文字
          await ctx.jitter();
        }
        return { items: all.items, albums, done: true, albumsComplete: complete };
      },
    },
  });
})();
