// 哔哩哔哩
// - 单页收藏：视频页标题、UP 主、封面、简介、时长。
// - 收藏同步：收藏夹接口按文档只需登录 Cookie，不需要 WBI 签名，所以在 B 站页面里（与页面同源、带登录态）逐页读取：
//   GET api.bilibili.com/x/web-interface/nav → data.mid
//   GET /x/v3/fav/folder/created/list-all?up_mid= → data.list[]{id, title, media_count}
//   GET /x/v3/fav/resource/list?media_id=&pn=&ps=20&platform=web → data.medias[], data.has_more
//   依据：SocialSisterYi/bilibili-API-collect（镜像 BACNext/bilibili-API-collect-backup）docs/fav/info.md、docs/fav/list.md。
//   返回 -352（风控校验失败）或 -412（请求被拦截）时立即停止并提示。
(function () {
  const API = 'https://api.bilibili.com';
  const t = (key, params) => NoteClipperI18n.t(key, params);

  function biliCheck(j, step) {
    if (!j || typeof j !== 'object') throw new Error(t('sync.bili.notJson', { step }));
    if (j.code === -101) throw new Error(t('sync.bili.notLoggedIn'));
    if (j.code === -352 || j.code === -412) throw new Error(t('sync.bili.riskControl', { code: String(j.code) }));
    if (j.code !== 0) throw new Error(t('sync.bili.stepFailed', { step, message: j.message || String(j.code) }));
    return j.data;
  }

  function mapMedia(m) {
    const { httpsUrl, truncate, toIso } = NoteClipper;
    if (m.attr && m.attr !== 0) return { skip: 'invalid' };
    let id;
    let url;
    if (m.type === 2) {
      id = m.bvid || m.bv_id;
      if (!id) return { skip: 'no_bvid' };
      url = `https://www.bilibili.com/video/${id}`;
    } else if (m.type === 12) {
      id = `au${m.id}`;
      url = `https://www.bilibili.com/audio/${id}`;
    } else {
      return { skip: 'unsupported' }; // 合集等其他类型暂不支持
    }
    return {
      item: {
        item_id: id,
        title: truncate(m.title || '', 500),
        url,
        cover_url: httpsUrl(m.cover) || undefined,
        author: (m.upper && m.upper.name) || undefined,
        author_id: m.upper && m.upper.mid ? String(m.upper.mid) : undefined,
        duration: typeof m.duration === 'number' ? m.duration : undefined,
        description: m.intro ? truncate(m.intro, 2000) : undefined,
        collected_at: toIso(m.fav_time),
      },
    };
  }

  NoteClipper.register({
    id: 'bilibili',
    name: 'B 站', // i18n-ok：显示名以语言包 site.<id> 为准，这里是缺键时的回退
    app: 'bilibili',
    hosts: ['bilibili.com', 'b23.tv'],
    permissions: ['https://*.bilibili.com/*'],
    capabilities: { clip: true, extract: 'video', images: false, sync: true },
    clip: {
      extract(doc, loc) {
        const { dom, canonicalUrl } = NoteClipper;
        const dur = dom.meta(doc, 'duration');
        return {
          kind: 'video',
          url: /\/video\//.test(loc.pathname) ? canonicalUrl(loc.href) : undefined,
          title: dom.text(doc, ['h1.video-title', '.video-info-title h1', 'h1']) || dom.meta(doc, 'og:title'),
          author: dom.text(doc, ['.up-name', '.up-info .username', '.up-detail-top a']) || dom.meta(doc, 'author'),
          site: '哔哩哔哩', // i18n-ok：来源 meta 的站点名，存到服务端
          image: NoteClipper.httpsUrl(dom.meta(doc, 'og:image', 'image')),
          description: dom.text(doc, ['.desc-info-text', '.basic-desc-info']) || dom.meta(doc, 'description'),
          duration: dur,
        };
      },
    },
    sync: {
      space: 'B站收藏', // i18n-ok：服务端知识库的实际名称（collection.rs SITES）
      startUrl: 'https://www.bilibili.com/',
      tabMatch: 'https://*.bilibili.com/*',
      navigates: false,
      buttonOn(loc) {
        return loc.hostname === 'space.bilibili.com' && /favlist/.test(loc.pathname + loc.search);
      },
      async collect(ctx) {
        const nav = biliCheck(await ctx.fetchJson(`${API}/x/web-interface/nav`), t('sync.bili.step.nav'));
        if (!nav || !nav.isLogin || !nav.mid) throw new Error(t('sync.bili.notLoggedIn'));
        const folders = biliCheck(
          await ctx.fetchJson(`${API}/x/v3/fav/folder/created/list-all?up_mid=${nav.mid}&type=0&web_location=333.1387`),
          t('sync.bili.step.folders'),
        );
        const list = (folders && folders.list) || [];
        if (!Array.isArray(list)) throw new Error(t('sync.bili.noList'));
        const items = new Map();
        const albums = {};
        let skipped = 0;
        let complete = true;
        for (const f of list) {
          if (ctx.stopped() || items.size >= ctx.job.limit) {
            complete = false;
            break;
          }
          const name = String(f.title || '').trim() || `收藏夹 ${f.id}`; // i18n-ok：目录名，存到服务端，不随界面语言变
          albums[name] = [];
          for (let pn = 1; ; pn++) {
            await ctx.jitter();
            const d = biliCheck(
              await ctx.fetchJson(`${API}/x/v3/fav/resource/list?media_id=${f.id}&pn=${pn}&ps=20&order=mtime&platform=web`),
              t('sync.bili.step.folder', { name }),
            );
            const medias = (d && d.medias) || [];
            if (!Array.isArray(medias)) throw new Error(t('sync.bili.noMedias'));
            let hitKnown = false;
            for (const m of medias) {
              const r = mapMedia(m);
              if (r.skip) {
                skipped++;
                continue;
              }
              if (ctx.job.incremental && ctx.job.knownIds.has(r.item.item_id)) hitKnown = true;
              albums[name].push(r.item.item_id);
              if (!items.has(r.item.item_id)) items.set(r.item.item_id, r.item);
            }
            ctx.progress(t('sync.progress.total', { label: t('sync.label.folder', { name }), count: items.size }), items.size);
            if (!d.has_more || hitKnown) {
              if (hitKnown) complete = false;
              break;
            }
            if (ctx.stopped() || items.size >= ctx.job.limit) {
              complete = false;
              break;
            }
          }
        }
        if (skipped) ctx.warn(t('sync.bili.skipped', { count: skipped }));
        // 增量同步只读了每个收藏夹的前几页：专辑信息不完整，不改动已有条目的目录
        return { items: Array.from(items.values()), albums, done: true, albumsComplete: complete };
      },
    },
  });
})();
