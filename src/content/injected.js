/* =============================================================================
 * X Video Downloader · injected.js  (MAIN world, run_at: document_start)
 * -----------------------------------------------------------------------------
 * 适配 2026 年新版 X（Tailwind 版前端 / api.x.com GraphQL / relay variables）
 *
 * 实测确认（2026-12-11 在 x.com 真机抓包）：
 *   · GraphQL 端点： https://api.x.com/graphql/<queryId>/<operationName>
 *   · 媒体时间线：   UserVideoTimeline  variables { screenName, count, cursor, __relay_internal__pv__* }
 *   · 原创时间线：   UserOriginalsTimeline
 *   · 推文对象：     { id:"VHdlZXQ6...", details:{full_text, created_at_ms}, counts:{...},
 *                     legacy:{lang, possibly_sensitive}, media_entities2:[ {video_info:{variants}} ] }
 *   · 媒体对象：     { __typename:"ApiMediaEntity", id_str, media_url_https, original_info,
 *                     expanded_url, type, video_info:{duration_millis, variants:[{content_type,bitrate,url}]} }
 *   · mp4 直链结构： https://video.twimg.com/amplify_video/<id>/vid/avc1/<W>x<H>/<hash>.mp4?tag=..
 *
 * 职责：hook fetch 旁路捕获；解析推文与视频直链；按 cursor 主动分页；
 *       与 ISOLATED world 的 content.js 通过 postMessage 通信。
 * ========================================================================== */
(() => {
  'use strict';
  if (window.__XVD_INJECTED__) return;
  window.__XVD_INJECTED__ = true;

  /** ============================ 常量 ============================ */
  // 同时匹配 api.x.com/graphql/ 与 x.com/i/api/graphql/
  const GQL_RE = /graphql\/([A-Za-z0-9_-]{10,})\/([A-Za-z0-9_]+)/;
  const GQL_BASE_RE = /^(https?:\/\/[^/]+\/(?:i\/api\/)?graphql\/)/;

  const FALLBACK_BEARER =
    'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';

  /** ============================ 状态 ============================ */
  const TWEETS = new Map();      // tweetId -> record
  const OP_META = new Map();     // operationName -> { queryId, base, variables, headers, txId, ts }
  // mediaId -> { hls:Set, mp4:Set }：用于「接口不给媒体、但页面能播」的卡片视频兜底
  const MEDIA_URLS = new Map();
  const SEEN = new Set();
  let bearer = '';

  let pushBuffer = [];
  let pushTimer = 0;

  /** ============================ 工具 ============================ */
  function getCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  function headersToObject(h) {
    const o = {};
    if (!h) return o;
    try {
      if (typeof Headers !== 'undefined' && h instanceof Headers) {
        h.forEach((v, k) => { o[k] = v; });
        return o;
      }
      if (Array.isArray(h)) {
        for (const pair of h) if (pair && pair.length === 2) o[String(pair[0])] = String(pair[1]);
        return o;
      }
      if (typeof h.forEach === 'function') { h.forEach((v, k) => { o[k] = v; }); return o; }
      for (const k in h) o[k] = h[k];
    } catch (_) { /* noop */ }
    return o;
  }

  function b64TweetId(s) {
    try {
      const dec = atob(s);
      const m = /(\d{6,})\s*$/.exec(dec);
      return m ? m[1] : '';
    } catch (_) { return ''; }
  }

  /** ============================ 解析媒体 ============================ */
  function normalizeVariant(v) {
    if (!v || !v.url) return null;
    const ct = String(v.content_type || v.contentType || '');
    const isHls = /mpegurl/i.test(ct) || /\.m3u8(\?|#|$)/i.test(v.url);
    const mm = /\/(\d{2,4})x(\d{2,4})\//.exec(v.url) || [];
    const w = parseInt(mm[1], 10) || 0;
    const h = parseInt(mm[2], 10) || 0;
    return {
      url: v.url,
      bitrate: Number(v.bitrate || 0) || 0,
      contentType: isHls ? 'application/x-mpegURL' : (ct || 'video/mp4'),
      isHls,
      width: w,
      height: h,
      // 竖屏视频 1080x1350 习惯上仍叫 1080p → 取短边
      short: w && h ? Math.min(w, h) : 0,
    };
  }

  function normalizeMedia(m) {
    if (!m) return null;
    const info = m.video_info || m.videoInfo || null;
    let variants = [];
    if (info && Array.isArray(info.variants)) {
      const seen = new Set();
      variants = info.variants.map(normalizeVariant).filter((v) => v && (seen.has(v.url) ? false : (seen.add(v.url), true)));
      variants.sort((a, b) => (a.isHls === b.isHls ? b.bitrate - a.bitrate : a.isHls ? 1 : -1));
    }
    let w = 0, h = 0;
    if (m.original_info) { w = m.original_info.width || 0; h = m.original_info.height || 0; }
    return {
      key: m.media_key || m.id_str || '',
      id: m.id_str || '',
      type: m.type || 'photo',
      thumb: m.media_url_https || m.media_url || '',
      expandedUrl: m.expanded_url || '',
      altText: m.ext_alt_text || '',
      durationMs: Number((info && (info.duration_millis || info.durationMs)) || 0) || 0,
      width: w, height: h,
      variants,
    };
  }

  function pickMediaArray(t) {
    if (Array.isArray(t.media_entities2) && t.media_entities2.length) return t.media_entities2;
    if (Array.isArray(t.media_entities) && t.media_entities.length) return t.media_entities;
    if (Array.isArray(t.extended_entities) && t.extended_entities.length) return t.extended_entities;
    if (Array.isArray(t.media) && t.media.length) return t.media;
    const legacy = t.legacy;
    if (legacy) {
      if (legacy.extended_entities && Array.isArray(legacy.extended_entities.media)) return legacy.extended_entities.media;
      if (legacy.entities && Array.isArray(legacy.entities.media)) return legacy.entities.media;
    }
    return [];
  }

  function looksLikeUser(o) {
    if (!o || typeof o !== 'object') return false;
    if (o.__typename === 'User' && o.rest_id) return true;
    return !!(o.rest_id && o.core && o.core.screen_name);
  }

  function findUser(t) {
    const direct = [
      t.core && t.core.user_results && t.core.user_results.result,
      t.user_results && t.user_results.result,
      t.author && t.author.result,
      t.author && t.author,
      t.user && t.user.result,
      t.user && t.user,
    ];
    for (const c of direct) if (looksLikeUser(c)) return c;

    // 兜底：浅层递归
    const queue = [t];
    let guard = 0;
    while (queue.length && guard++ < 400) {
      const cur = queue.shift();
      if (!cur || typeof cur !== 'object') continue;
      for (const k in cur) {
        if (k === 'media_entities2' || k === 'legacy' || k === 'details') continue;
        const v = cur[k];
        if (v && typeof v === 'object') {
          if (looksLikeUser(v)) return v;
          if (Array.isArray(v)) { for (const x of v) if (x && typeof x === 'object') queue.push(x); }
          else queue.push(v);
        }
      }
    }
    return null;
  }

  function looksLikeTweet(t) {
    if (!t || typeof t !== 'object') return false;
    const tn = t.__typename;
    if (tn && /Tweet/.test(tn)) return true;
    if (t.details && (t.details.full_text || t.details.created_at_ms)) return true;
    if (t.media_entities2 && t.media_entities2.length) return true;
    if (t.legacy && (t.legacy.full_text || t.legacy.created_at) && (t.rest_id || t.id)) return true;
    return false;
  }

  function parseTweet(t) {
    if (!looksLikeTweet(t)) return null;
    const details = t.details || {};
    const legacy = t.legacy || {};

    let id = t.rest_id || legacy.id_str || t.id_str || '';
    if (!id && t.edit_control && Array.isArray(t.edit_control.edit_tweet_ids) && t.edit_control.edit_tweet_ids.length) {
      id = t.edit_control.edit_tweet_ids[0];
    }
    if (!id && typeof t.id === 'string') id = b64TweetId(t.id);

    const media = pickMediaArray(t).map(normalizeMedia).filter(Boolean);

    if (!id && media.length) {
      const mm = /\/status\/(\d{6,})/.exec(media[0].expandedUrl || '');
      if (mm) id = mm[1];
    }
    if (!id) return null;

    const noteRes = t.note_tweet && t.note_tweet.note_tweet_results && t.note_tweet.note_tweet_results.result;
    const text = details.full_text || legacy.full_text || (noteRes && noteRes.text) || '';

    let createdAt = '';
    const ms = details.created_at_ms || t.created_at_ms;
    if (ms) {
      const d = new Date(Number(ms));
      if (!isNaN(d.getTime())) createdAt = d.toISOString();
    }
    if (!createdAt && legacy.created_at) createdAt = legacy.created_at;

    const user = findUser(t);
    const counts = t.counts || {};

    const rec = {
      id: String(id),
      createdAt,
      text,
      lang: legacy.lang || '',
      counts: {
        reply: counts.reply_count || legacy.reply_count || 0,
        retweet: counts.retweet_count || legacy.retweet_count || 0,
        like: counts.favorite_count || legacy.favorite_count || 0,
      },
      author: {
        id: user ? (user.rest_id || '') : '',
        screenName: user ? ((user.core && user.core.screen_name) || (user.legacy && user.legacy.screen_name) || '') : '',
        name: user ? ((user.core && user.core.name) || (user.legacy && user.legacy.name) || '') : '',
        avatar: user ? ((user.avatar && user.avatar.image_url) || (user.legacy && user.legacy.profile_image_url_https) || '') : '',
      },
      media,
      hasVideo: media.some((m) => m.type === 'video' || m.type === 'animated_gif'),
      ts: Date.now(),
    };
    rec.url = 'https://x.com/' + (rec.author.screenName || 'i') + '/status/' + rec.id;
    return rec;
  }

  /** ============================ 遍历 ============================ */
  function harvest(obj, tweets, cursors, budget) {
    if (!obj || typeof obj !== 'object' || budget.n > budget.max) return;
    budget.n++;

    if (Array.isArray(obj)) {
      for (const v of obj) harvest(v, tweets, cursors, budget);
      return;
    }
    if (obj.cursorType === 'Bottom' && typeof obj.value === 'string') {
      cursors.push(obj.value);
      return;
    }

    // 只在"像推文"时才尝试解析，避免无谓开销
    if (obj.legacy || obj.details || obj.media_entities2 || (obj.__typename && /Tweet/.test(obj.__typename))) {
      const rec = parseTweet(obj);
      if (rec) { tweets.push(rec); return; }
    }

    for (const k in obj) {
      if (k === '__typename') continue;
      harvest(obj[k], tweets, cursors, budget);
    }
  }

  function stripForPush(rec) {
    const videoMedia = rec.media.filter((m) => m.type === 'video' || m.type === 'animated_gif');
    return {
      id: rec.id,
      createdAt: rec.createdAt,
      text: rec.text.slice(0, 400),
      author: rec.author,
      url: rec.url,
      hasVideo: rec.hasVideo,
      durationMs: (videoMedia[0] && videoMedia[0].durationMs) || 0,
      thumb: (videoMedia[0] && videoMedia[0].thumb) || '',
      media: videoMedia.map((m) => ({
        type: m.type,
        thumb: m.thumb,
        durationMs: m.durationMs,
        width: m.width,
        height: m.height,
        expandedUrl: m.expandedUrl,
        variants: m.variants.map((v) => ({ url: v.url, bitrate: v.bitrate, isHls: v.isHls, width: v.width, height: v.height, short: v.short })),
      })),
    };
  }

  function remember(rec) {
    if (!rec) return false;
    const prev = TWEETS.get(rec.id);
    if (prev) {
      // 已有更完整的数据就不再覆盖
      if (prev.media.length >= rec.media.length && prev.text.length >= rec.text.length) return false;
    }
    TWEETS.set(rec.id, rec);
    if (rec.hasVideo && !SEEN.has(rec.id)) {
      SEEN.add(rec.id);
      pushBuffer.push(stripForPush(rec));
      schedulePush();
      return true;
    }
    return false;
  }

  function schedulePush() {
    if (pushTimer) return;
    pushTimer = setTimeout(() => {
      pushTimer = 0;
      if (!pushBuffer.length) return;
      const batch = pushBuffer;
      pushBuffer = [];
      window.postMessage({ __xvd_push__: 1, type: 'tweets', tweets: batch }, '*');
    }, 300);
  }

  /** ============================ 捕获 ============================ */
  function captureRequestMeta(url, init, input) {
    const m = GQL_RE.exec(url);
    if (!m) return;
    const queryId = m[1];
    const opName = m[2];
    const meta = OP_META.get(opName) || {};

    meta.queryId = queryId;
    meta.ts = Date.now();

    const baseM = GQL_BASE_RE.exec(url);
    if (baseM) meta.base = baseM[1];

    try {
      const u = new URL(url, location.origin);
      const vars = u.searchParams.get('variables');
      if (vars) meta.variables = JSON.parse(vars);
      const feats = u.searchParams.get('features');
      if (feats) meta.features = JSON.parse(feats);
    } catch (_) { /* noop */ }

    let h = null;
    if (init && init.headers) h = init.headers;
    else if (typeof Request !== 'undefined' && input instanceof Request) h = input.headers;
    const obj = headersToObject(h);
    if (Object.keys(obj).length) {
      const lower = {};
      for (const k in obj) lower[k.toLowerCase()] = obj[k];
      meta.headers = lower;
      if (lower.authorization && /^bearer\s+/i.test(lower.authorization)) {
        bearer = lower.authorization.replace(/^bearer\s+/i, '');
      }
    }
    OP_META.set(opName, meta);
  }

  function ingestResponse(url, json) {
    const m = GQL_RE.exec(url);
    const opName = m ? m[2] : 'unknown';
    const tweets = [];
    const cursors = [];
    harvest(json, tweets, cursors, { n: 0, max: 80000 });
    for (const t of tweets) remember(t);
    if (cursors.length && m) {
      const meta = OP_META.get(opName) || {};
      meta.lastCursor = cursors[cursors.length - 1];
      OP_META.set(opName, meta);
    }
  }

  const nativeFetch = window.fetch;
  window.fetch = function xvdFetch(input, init) {
    let url = '';
    try {
      url = typeof input === 'string' ? input : (input && input.url) || '';
    } catch (_) { url = ''; }

    // 视频 CDN：只记地址，不 clone 响应（分片可能很大）
    if (url && url.indexOf('video.twimg.com') !== -1) {
      try {
        const mm = /amplify_video\/(\d+)\//.exec(url) || /ext_tw_video\/(\d+)\//.exec(url);
        if (mm) {
          const rec = MEDIA_URLS.get(mm[1]) || { hls: new Set(), mp4: new Set() };
          if (/\.m3u8(\?|$)/i.test(url)) rec.hls.add(url);
          else if (/\.mp4(\?|$)/i.test(url)) rec.mp4.add(url);
          MEDIA_URLS.set(mm[1], rec);
        }
      } catch (_) { /* noop */ }
    }

    if (url && url.indexOf('/graphql/') !== -1) {
      try { captureRequestMeta(url, init, input); } catch (_) { /* noop */ }
      const p = nativeFetch.apply(this, arguments);
      p.then((resp) => {
        try {
          const ct = (resp.headers && resp.headers.get('content-type')) || '';
          if (ct.indexOf('json') === -1) return;
          resp.clone().json().then((j) => {
            try { ingestResponse(url, j); } catch (_) { /* noop */ }
          }).catch(() => {});
        } catch (_) { /* noop */ }
      }).catch(() => {});
      return p;
    }
    return nativeFetch.apply(this, arguments);
  };

  const rawFetch = nativeFetch.bind(window);

  /** ============================ 主动请求 ============================ */
  function buildHeaders(opName) {
    const meta = OP_META.get(opName) || {};
    const saved = meta.headers || {};
    const out = {
      authorization: 'Bearer ' + (bearer || FALLBACK_BEARER),
      'x-csrf-token': getCookie('ct0'),
      'x-twitter-active-user': 'yes',
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-client-language': 'en',
      accept: '*/*',
    };
    const skip = new Set([
      'authorization', 'x-csrf-token', 'x-twitter-active-user',
      'x-twitter-auth-type', 'x-twitter-client-language', 'content-type',
      'content-length', 'accept-encoding', 'host', 'connection', 'cookie', 'accept',
    ]);
    for (const k in saved) {
      if (skip.has(k)) continue;
      out[k] = saved[k];
    }
    return out;
  }

  function buildGqlUrl(opName, queryId, variables) {
    const meta = OP_META.get(opName) || {};
    const base = meta.base || 'https://x.com/i/api/graphql/';
    const params = new URLSearchParams();
    params.set('variables', JSON.stringify(variables));
    return base + queryId + '/' + opName + '?' + params.toString();
  }

  async function gql(opName, queryId, variables) {
    if (!queryId) throw new Error('缺少 ' + opName + ' 的 queryId');
    const url = buildGqlUrl(opName, queryId, variables);
    const headers = buildHeaders(opName);

    let res = await rawFetch(url, { method: 'GET', credentials: 'include', headers });
    if (res.status === 400 || res.status === 403) {
      const h2 = { ...headers };
      delete h2['x-client-transaction-id'];
      res = await rawFetch(url, { method: 'GET', credentials: 'include', headers: h2 });
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(opName + ' HTTP ' + res.status + ' ' + body.slice(0, 160));
    }
    const json = await res.json();
    if (json && json.errors && json.errors.length && !json.data) {
      throw new Error(opName + ' 错误: ' + (json.errors[0].message || 'unknown'));
    }
    return json;
  }

  function findUserIdByScreenName(scr) {
    const want = String(scr || '').toLowerCase();
    if (!want) return '';
    for (const rec of TWEETS.values()) {
      if (rec.author && rec.author.screenName && rec.author.screenName.toLowerCase() === want && rec.author.id) {
        return rec.author.id;
      }
    }
    return '';
  }

  /** ============================ 批量抓取 ============================ */
  const VIDEO_TL = 'UserVideoTimeline';
  const ORIG_TL = 'UserOriginalsTimeline';

  // 兜底 queryId（2026-12-11 实测值）。X 会随部署轮换，正常情况下用捕获到的。
  const BUILTIN_QID = {
    UserVideoTimeline: 'ivqAy_vtBFDq0Oqj8C5cKw',
    UserOriginalsTimeline: 'dr_wS8jR_kzpxEpoULBfPw',
    TweetDetail: 'xd_EMdYvB9hfZsZ6Idri0w',
  };

  function pickTimelineOp() {
    if (OP_META.has(VIDEO_TL)) return VIDEO_TL;
    if (OP_META.has(ORIG_TL)) return ORIG_TL;
    return VIDEO_TL;   // 走内置兜底
  }

  async function collectUserMedia(screenName, opts) {
    const options = opts || {};
    const maxPages = Math.max(1, Math.min(200, options.maxPages || 40));
    const results = new Map();

    const opName = pickTimelineOp();
    const meta = OP_META.get(opName) || {};
    const queryId = meta.queryId || BUILTIN_QID[opName];
    if (!queryId) throw new Error('缺少 ' + opName + ' 的 queryId（请刷新页面后重试）');

    // 复用页面真实的 variables 模板（含 __relay_internal__pv__* 开关）；没有就用最小集
    const template = meta.variables
      ? JSON.parse(JSON.stringify(meta.variables))
      : { count: 20, cursor: null };
    template.screenName = screenName;
    template.cursor = options.cursor || null;
    if (typeof template.count !== 'number') template.count = 20;

    let pages = 0;
    let lastCursor = '';
    let failure = null;
    let cursor = template.cursor;

    while (pages < maxPages) {
      const variables = JSON.parse(JSON.stringify(template));
      variables.cursor = cursor || null;

      let json;
      try {
        json = await gql(opName, meta.queryId, variables);
      } catch (e) {
        failure = e;
        break;
      }

      const tweets = [];
      const cursors = [];
      harvest(json, tweets, cursors, { n: 0, max: 80000 });
      for (const t of tweets) {
        remember(t);
        if (t.hasVideo) results.set(t.id, stripForPush(t));
      }

      pages++;
      const next = cursors.length ? cursors[cursors.length - 1] : '';
      if (!next || next === lastCursor) break;
      lastCursor = next;
      cursor = next;
      if (options.onProgress) { try { options.onProgress({ pages, found: results.size }); } catch (_) {} }
      await new Promise((r) => setTimeout(r, 300));
    }

    const list = Array.from(results.values()).sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
    );

    return {
      ok: true,
      op: opName,
      pages,
      count: list.length,
      items: list,
      error: failure ? String(failure.message || failure) : null,
    };
  }

  /** ============================ 消息桥 ============================ */
  const HANDLERS = {
    status() {
      const ops = {};
      for (const [k, v] of OP_META) ops[k] = { qid: v.queryId, base: v.base || null };
      return {
        tweets: TWEETS.size,
        videos: SEEN.size,
        ops,
        hasBearer: !!bearer,
        hasCt0: !!getCookie('ct0'),
        href: location.href,
      };
    },

    getTweet(payload) {
      const rec = TWEETS.get(String(payload && payload.id));
      return rec ? { found: true, tweet: stripForPush(rec), full: rec } : { found: false };
    },

    /** 缓存里没有时，按 tweetId 主动拉一次 TweetDetail */
    async ensureTweet(payload) {
      const id = String(payload && payload.id);
      if (!id) return { found: false, reason: 'empty-id' };

      const cached = TWEETS.get(id);
      if (cached) return { found: true, tweet: stripForPush(cached), fromCache: true };

      const meta = OP_META.get('TweetDetail') || {};
      const queryId = meta.queryId || BUILTIN_QID.TweetDetail;
      if (!queryId) {
        return { found: false, reason: 'no-tweetdetail-query', ops: Object.keys(Object.fromEntries(OP_META)) };
      }

      const variables = meta.variables
        ? JSON.parse(JSON.stringify(meta.variables))
        : {
            // 2026 新版 X 的变量名是 focalTweetId（实测：用 tweetId 会 422 GRAPHQL_VALIDATION_FAILED）
            focalTweetId: id,
            with_rux_injections: false,
            includePromotedContent: true,
            withCommunity: true,
            withQuickPromoteEligibilityTweetFields: true,
            withBirdwatchNotes: true,
            withVoice: true,
          };
      variables.focalTweetId = id;
      // 老版本 schema 用 tweetId；只有当模板里本来就带这个键时才同步，避免给新版塞未知变量
      if (Object.prototype.hasOwnProperty.call(variables, 'tweetId')) variables.tweetId = id;

      let json;
      try {
        json = await gql('TweetDetail', queryId, variables);
      } catch (e) {
        return { found: false, reason: 'request-failed', error: String((e && e.message) || e), queryId };
      }

      const tweets = [];
      harvest(json, tweets, [], { n: 0, max: 80000 });
      for (const t of tweets) remember(t);

      const rec = TWEETS.get(id);
      if (!rec) return { found: false, reason: 'not-parsed', harvested: tweets.length, queryId };
      return { found: true, tweet: stripForPush(rec), harvested: tweets.length };
    },

    resolveMedia(payload) {
      const rec = TWEETS.get(String(payload && payload.id));
      if (!rec) return { found: false };
      return { found: true, media: rec.media, author: rec.author, createdAt: rec.createdAt, text: rec.text };
    },

    /** 接口没给媒体时，用页面上播放过的 mediaId 反查直链 */
    resolveByMediaId(payload) {
      const mid = String((payload && payload.mediaId) || '');
      const rec = MEDIA_URLS.get(mid);
      if (!rec) return { found: false, mediaId: mid, known: MEDIA_URLS.size };
      const mp4 = Array.from(rec.mp4);
      const hls = Array.from(rec.hls);
      return { found: mp4.length > 0 || hls.length > 0, mediaId: mid, mp4, hls };
    },

    /** 供调试：列出已捕获的媒体 id */
    listMediaIds() {
      const out = [];
      for (const [k, v] of MEDIA_URLS) out.push({ mediaId: k, mp4: v.mp4.size, hls: v.hls.size });
      return out;
    },

    listKnown(payload) {
      const scr = String((payload && payload.screenName) || '').toLowerCase();
      const out = [];
      for (const rec of TWEETS.values()) {
        if (!rec.hasVideo) continue;
        if (scr && rec.author.screenName.toLowerCase() !== scr) continue;
        out.push(stripForPush(rec));
      }
      out.sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
      return out;
    },

    collectUserMedia(payload) {
      return collectUserMedia(payload && payload.screenName, payload && payload.options);
    },

    /** 页面自己发一次 UserVideoTimeline，用于给 collect 建立 variables 模板 */
    async prime(opName) {
      const want = opName || VIDEO_TL;
      if (OP_META.has(want)) {
        const m = OP_META.get(want);
        return { ok: true, cached: true, qid: m.queryId, hasVars: !!m.variables };
      }
      return { ok: false, reason: 'not-captured' };
    },
  };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || typeof d !== 'object') return;
    const rid = d.__xvd_req__;
    if (rid === undefined || rid === null) return;

    const fn = HANDLERS[d.action];
    const reply = (obj) => {
      try { window.postMessage(Object.assign({ __xvd_res__: rid }, obj), '*'); } catch (_) { /* noop */ }
    };

    if (!fn) { reply({ ok: false, error: 'unknown action: ' + d.action }); return; }

    Promise.resolve()
      .then(() => fn(d.payload || {}))
      .then((data) => reply({ ok: true, data }))
      .catch((err) => reply({ ok: false, error: String((err && err.message) || err) }));
  });

  window.postMessage({ __xvd_push__: 1, type: 'ready' }, '*');

  // 供调试与外部核验（只读快照，不含任何凭据）
  try {
    window.__XVD_DEBUG__ = {
      builtin: Object.assign({}, BUILTIN_QID),
      videoTl: VIDEO_TL,
      ops: Object.keys(Object.fromEntries(OP_META)),
    };
  } catch (_) { /* noop */ }
})();
