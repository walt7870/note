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

  function biliCheck(j, what) {
    if (!j || typeof j !== 'object') throw new Error(`${what}：返回内容不是 JSON，B 站接口可能有变化`);
    if (j.code === -101) throw new Error('B 站未登录：请先在 bilibili.com 登录');
    if (j.code === -352 || j.code === -412) throw new Error(`B 站风控拦截了请求（${j.code}），请稍后再试，不要频繁同步`);
    if (j.code !== 0) throw new Error(`${what}失败：${j.message || j.code}`);
    return j.data;
  }

  function mapMedia(m) {
    const { httpsUrl, truncate, toIso } = NoteClipper;
    if (m.attr && m.attr !== 0) return { skip: '已失效' };
    let id;
    let url;
    if (m.type === 2) {
      id = m.bvid || m.bv_id;
      if (!id) return { skip: '缺少 BV 号' };
      url = `https://www.bilibili.com/video/${id}`;
    } else if (m.type === 12) {
      id = `au${m.id}`;
      url = `https://www.bilibili.com/audio/${id}`;
    } else {
      return { skip: '合集等其他类型暂不支持' };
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
    name: 'B 站',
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
          site: '哔哩哔哩',
          image: NoteClipper.httpsUrl(dom.meta(doc, 'og:image', 'image')),
          description: dom.text(doc, ['.desc-info-text', '.basic-desc-info']) || dom.meta(doc, 'description'),
          duration: dur,
        };
      },
    },
    sync: {
      space: 'B站收藏',
      startUrl: 'https://www.bilibili.com/',
      tabMatch: 'https://*.bilibili.com/*',
      navigates: false,
      buttonOn(loc) {
        return loc.hostname === 'space.bilibili.com' && /favlist/.test(loc.pathname + loc.search);
      },
      async collect(ctx) {
        const nav = biliCheck(await ctx.fetchJson(`${API}/x/web-interface/nav`), '读取登录信息');
        if (!nav || !nav.isLogin || !nav.mid) throw new Error('B 站未登录：请先在 bilibili.com 登录');
        const folders = biliCheck(
          await ctx.fetchJson(`${API}/x/v3/fav/folder/created/list-all?up_mid=${nav.mid}&type=0&web_location=333.1387`),
          '读取收藏夹列表',
        );
        const list = (folders && folders.list) || [];
        if (!Array.isArray(list)) throw new Error('收藏夹列表的返回结构和预期不同（没有 data.list），B 站接口可能有变化');
        const items = new Map();
        const albums = {};
        let skipped = 0;
        let complete = true;
        for (const f of list) {
          if (ctx.stopped() || items.size >= ctx.job.limit) {
            complete = false;
            break;
          }
          const name = String(f.title || '').trim() || `收藏夹 ${f.id}`;
          albums[name] = [];
          for (let pn = 1; ; pn++) {
            await ctx.jitter();
            const d = biliCheck(
              await ctx.fetchJson(`${API}/x/v3/fav/resource/list?media_id=${f.id}&pn=${pn}&ps=20&order=mtime&platform=web`),
              `读取收藏夹「${name}」`,
            );
            const medias = (d && d.medias) || [];
            if (!Array.isArray(medias)) throw new Error('收藏夹内容的返回结构和预期不同（没有 data.medias）');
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
            ctx.progress(`收藏夹「${name}」：共读到 ${items.size} 条`, items.size);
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
        if (skipped) ctx.warn(`跳过 ${skipped} 条已失效或暂不支持的收藏（合集、已删除视频等）`);
        // 增量同步只读了每个收藏夹的前几页：专辑信息不完整，不改动已有条目的目录
        return { items: Array.from(items.values()), albums, done: true, albumsComplete: complete };
      },
    },
  });
})();
