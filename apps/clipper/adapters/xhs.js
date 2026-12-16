// 小红书（www.xiaohongshu.com）
// - 单页收藏：笔记详情（/explore/<id>）的标题、作者、封面、图片。
// - 收藏同步：小红书网页接口要求 x-s / x-t 签名，扩展不自己调接口，只截获页面自己发出的请求
//   （/api/sns/web/v2/note/collect/page、/api/sns/web/v1/board/user、/api/sns/web/v1/board/note），
//   用节制的滚动触发分页；截获不到时退回读取页面结构（section.note-item）。
//   依据：ReaJason/xhs core.py、cv-cat/Spider_XHS、jackwener/OpenCLI collection-helpers.js、
//   hc-tec/everything-as-an-interface（真实收藏卡片 HTML）。
(function () {
  const t = (key, params) => NoteClipperI18n.t(key, params);
  const BASE = 'https://www.xiaohongshu.com';
  const RE_COLLECT = /\/api\/sns\/web\/v2\/note\/collect\/page/;
  const RE_BOARDS = /\/api\/sns\/web\/v1\/board\/user/;
  const RE_BOARD_NOTES = /\/api\/sns\/web\/v1\/board\/note/;
  const ID = /^[0-9a-zA-Z]{24}$/;

  function noteUrl(id, token) {
    return `${BASE}/explore/${id}` + (token ? `?xsec_token=${encodeURIComponent(token)}&xsec_source=pc_collect` : '');
  }

  /** 接口里的一条笔记 → 同步条目。字段名兼容下划线与驼峰两种写法。 */
  function mapNote(n) {
    const { pick, httpsUrl, truncate } = NoteClipper;
    const id = pick(n, 'note_id', 'noteId', 'id');
    if (!id || !ID.test(String(id))) return null;
    const card = n.note_card || n.noteCard || n;
    const user = card.user || n.user || {};
    const cover =
      pick(card, 'cover.url_default', 'cover.urlDefault', 'cover.url', 'cover.url_pre', 'cover.urlPre', 'cover.info_list.0.url', 'cover.infoList.0.url') || undefined;
    return {
      item_id: String(id),
      title: truncate(pick(card, 'display_title', 'displayTitle', 'title') || '', 500),
      url: noteUrl(id, pick(n, 'xsec_token', 'xsecToken') || pick(card, 'xsec_token', 'xsecToken')),
      cover_url: httpsUrl(cover) || undefined,
      author: pick(user, 'nickname', 'nick_name', 'nickName') || undefined,
      author_id: pick(user, 'user_id', 'userId') || undefined,
    };
  }

  /** collect/page 与 board/note 的响应：{data:{notes, cursor, has_more}}。结构不符返回 null。 */
  function parseNotePage(body) {
    const d = body && (body.data || body);
    const arr = d && (d.notes || d.items);
    if (!Array.isArray(arr)) return null;
    return { notes: arr, hasMore: d.has_more ?? d.hasMore ?? true };
  }

  function domNotes(doc) {
    const out = [];
    for (const sec of doc.querySelectorAll('section.note-item')) {
      if (sec.classList.contains('query-note-item')) continue;
      let id, token;
      for (const a of sec.querySelectorAll('a[href]')) {
        const h = a.getAttribute('href');
        const m = h.match(/\/explore\/([0-9a-zA-Z]{24})/) || h.match(/\/user\/profile\/[0-9a-zA-Z]+\/([0-9a-zA-Z]{24})/);
        if (m) {
          id = id || m[1];
          const t = h.match(/[?&]xsec_token=([^&]+)/);
          if (t) token = decodeURIComponent(t[1]);
        }
      }
      if (!id) continue;
      const img = sec.querySelector('img');
      out.push({
        item_id: id,
        title: NoteClipper.dom.text(sec, ['.footer .title span', '.footer .title', '.title']) || '',
        url: noteUrl(id, token),
        cover_url: NoteClipper.httpsUrl(img && img.getAttribute('src')) || undefined,
        author: NoteClipper.dom.text(sec, ['.author .name', '.author-wrapper .name', '.name']),
      });
    }
    return out;
  }

  /** 当前登录账号的 user_id：页面状态 → 侧栏「我」的链接。 */
  async function findSelf(ctx, doc) {
    const info = await ctx.global('__INITIAL_STATE__.user.userInfo');
    const id = NoteClipper.pick(info || {}, 'user_id', 'userId', '_value.user_id', '_value.userId', 'value.user_id');
    if (id) return String(id);
    for (const a of doc.querySelectorAll('a[href*="/user/profile/"]')) {
      const t = (a.textContent || '').trim();
      if (t === '我' || a.closest('.side-bar, .user, li.user, nav')) { // i18n-ok：匹配页面上的文字
        const m = a.getAttribute('href').match(/\/user\/profile\/([0-9a-zA-Z]+)/);
        if (m) return m[1];
      }
    }
    return null;
  }

  /** 滚动收集：读取截获的分页响应，直到没有更多、到达上限、遇到已同步条目（增量）或被停止。 */
  async function scrollCollect(ctx, re, label) {
    const seen = new Map();
    let lastSeq = 0;
    let idle = 0;
    let hasMore = true;
    let sawApi = false;
    let shapeWarned = false;
    let hitKnown = false;
    for (;;) {
      for (const c of ctx.captured(re)) {
        if (c.seq <= lastSeq) continue;
        lastSeq = c.seq;
        const page = parseNotePage(c.data);
        if (!page) {
          if (!shapeWarned) {
            ctx.warn(t('sync.xhs.badShape', { label }));
            shapeWarned = true;
          }
          continue;
        }
        sawApi = true;
        hasMore = page.hasMore !== false;
        for (const n of page.notes) {
          const it = mapNote(n);
          if (!it) continue;
          if (ctx.job.incremental && ctx.job.knownIds.has(it.item_id)) hitKnown = true;
          if (!seen.has(it.item_id)) seen.set(it.item_id, it);
        }
        idle = 0;
      }
      ctx.progress(t('sync.progress.read', { label, count: seen.size }), seen.size);
      if (!hasMore || hitKnown || seen.size >= ctx.job.limit || ctx.stopped()) break;
      if (++idle > 4) break;
      ctx.scrollToBottom();
      await ctx.jitter();
    }
    if (!sawApi) {
      const fromDom = domNotes(document);
      if (fromDom.length) {
        ctx.warn(t('sync.xhs.fromDom', { label, count: fromDom.length }));
        for (const it of fromDom) if (!seen.has(it.item_id)) seen.set(it.item_id, it);
      }
    }
    return { items: Array.from(seen.values()).slice(0, ctx.job.limit), complete: !hasMore, hitKnown, sawApi };
  }

  NoteClipper.register({
    id: 'xhs',
    name: '小红书', // i18n-ok：显示名以语言包 site.<id> 为准，这里是缺键时的回退
    app: 'xhs',
    hosts: ['xiaohongshu.com', 'xhslink.com'],
    permissions: ['https://www.xiaohongshu.com/*'],
    capabilities: { clip: true, extract: 'post', images: true, sync: true },
    clip: {
      extract(doc, loc) {
        const { dom } = NoteClipper;
        const m = loc.pathname.match(/\/(?:explore|discovery\/item)\/([0-9a-zA-Z]{24})/) ||
          loc.search.match(/[?&]noteId=([0-9a-zA-Z]{24})/);
        const root = dom.el(doc, ['#noteContainer', '.note-container', '#detail-desc']);
        const images = Array.from(doc.querySelectorAll('.swiper-slide:not(.swiper-slide-duplicate) img, .note-slider-img, .media-container img'))
          .map((i) => i.getAttribute('src'))
          .filter(Boolean);
        return {
          kind: 'post',
          url: m ? `${BASE}/explore/${m[1]}${loc.search.includes('xsec_token') ? loc.search : ''}` : undefined,
          title: dom.text(doc, ['#detail-title', '.note-content .title']) || dom.meta(doc, 'og:title'),
          author: dom.text(doc, ['.author-wrapper .username', '.author-container .name', '.author .name']),
          site: '小红书', // i18n-ok：来源 meta 的站点名，存到服务端
          image: dom.meta(doc, 'og:image') || images[0],
          description: dom.text(doc, ['#detail-desc', '.note-content .desc']),
          contentRoot: dom.el(doc, ['#detail-desc', '.note-content .desc']) || root,
          images,
        };
      },
    },
    sync: {
      space: '小红书收藏', // i18n-ok：服务端知识库的实际名称（collection.rs SITES）
      startUrl: `${BASE}/explore`,
      tabMatch: 'https://www.xiaohongshu.com/*',
      navigates: true,
      hook: true, // 需要 content/hook.js 截获页面请求（路径规则写在 hook.js 的 PATTERNS 里）
      buttonOn(loc) {
        return /^\/user\/profile\/[0-9a-zA-Z]+/.test(loc.pathname);
      },
      async collect(ctx) {
        const st = ctx.state;
        st.phase = st.phase || 'favs';
        if (!st.self) st.self = await findSelf(ctx, document);
        if (!st.self) throw new Error(t('sync.xhs.noSelf'));
        const profile = `${BASE}/user/profile/${st.self}`;

        if (st.phase === 'favs') {
          const here = location.pathname.startsWith(`/user/profile/${st.self}`) && /tab=fav/.test(location.search) && !/subTab=board/.test(location.search);
          if (!here) {
            st.navs = (st.navs || 0) + 1;
            if (st.navs > 2) throw new Error(t('sync.xhs.cannotOpen'));
            return ctx.navigate(`${profile}?tab=fav&subTab=note`);
          }
          ctx.clickText('.reds-tab-item, .tab-content-item, [role="tab"]', '收藏'); // i18n-ok：匹配页面上的按钮文字
          const r = await scrollCollect(ctx, RE_COLLECT, t('sync.label.favorites'));
          if (!r.items.length && !r.sawApi) {
            throw new Error(t('sync.xhs.noList'));
          }
          if (!ctx.job.readAlbums || ctx.stopped()) return { items: r.items, done: true };
          st.phase = 'boards';
          return ctx.navigate(`${profile}?tab=fav&subTab=board`, { items: r.items });
        }

        if (st.phase === 'boards') {
          ctx.clickText('.reds-tab-item, .tab-content-item, [role="tab"]', '专辑'); // i18n-ok：匹配页面上的按钮文字
          ctx.progress(t('sync.xhs.readingBoards'), 0);
          let boards = [];
          for (let i = 0; i < 6 && !boards.length; i++) {
            for (const c of ctx.captured(RE_BOARDS)) {
              const d = c.data && (c.data.data || c.data);
              if (d && Array.isArray(d.boards)) {
                boards = d.boards.map((b) => ({ id: String(b.id || b.board_id || ''), name: String(b.name || b.title || '').trim(), total: b.total }));
              } else if (d) {
                ctx.warn(t('sync.xhs.boardsShape'));
              }
            }
            if (!boards.length) await ctx.jitter();
          }
          if (!boards.length) {
            for (const a of document.querySelectorAll('a[href*="/board/"]')) {
              const m = a.getAttribute('href').match(/\/board\/([0-9a-zA-Z]+)/);
              const name = NoteClipper.dom.text(a, ['.title', '.name']) || (a.textContent || '').trim();
              if (m && name && !boards.some((b) => b.id === m[1])) boards.push({ id: m[1], name: NoteClipper.truncate(name, 100) });
            }
          }
          boards = boards.filter((b) => b.id && b.name);
          if (!boards.length) return { done: true, albums: {}, albumsComplete: true };
          st.boards = boards;
          st.bi = 0;
          st.phase = 'board';
          return ctx.navigate(`${BASE}/board/${boards[0].id}?source=web_user_page`);
        }

        // phase === 'board'：逐个专辑读取
        const b = st.boards[st.bi];
        const r = await scrollCollect(ctx, RE_BOARD_NOTES, t('sync.label.album', { name: b.name }));
        const albums = { [b.name]: r.items.map((i) => i.item_id) };
        st.bi += 1;
        // 专辑没读完整（被停止、到达上限）时不把专辑信息当作完整结果，避免把条目放错目录
        if (!r.complete && r.items.length >= ctx.job.limit) st.albumsPartial = true;
        if (ctx.stopped()) return { items: r.items, albums, done: true, albumsComplete: false };
        if (st.bi >= st.boards.length) return { items: r.items, albums, done: true, albumsComplete: !st.albumsPartial };
        return ctx.navigate(`${BASE}/board/${st.boards[st.bi].id}?source=web_user_page`, { items: r.items, albums });
      },
    },
  });
})();
