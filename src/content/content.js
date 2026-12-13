/* =============================================================================
 * X Video Downloader · content.js  (ISOLATED world)
 * -----------------------------------------------------------------------------
 * 负责：
 *   1. 扫描时间线里的推文节点，给「带视频的推文」的操作栏追加下载按钮
 *   2. 点击 → 向 MAIN world 索取 media variants → 交给 background 下载
 *   3. 用户主页的「批量下载」浮动入口 + 面板（抓全部 / 勾选 / 批量下载）
 *   4. 所有扩展 UI 放在 Shadow DOM 里，样式走 adoptedStyleSheets，隔离 X 的 CSS 与 CSP
 * ========================================================================== */
(() => {
  'use strict';
  if (window.__XVD_CONTENT__) return;
  window.__XVD_CONTENT__ = true;

  /** ========================== 默认设置 ========================== */
  const DEFAULT_SETTINGS = {
    dirTemplate: 'X/{screen_name}',
    singleDirTemplate: 'X',
    nameTemplate: '{date}_{id}',
    quality: 'best',
    saveMode: 'downloads',   // downloads = Chrome 下载目录子路径 | folder = 指定文件夹直写
    concurrency: 3,
    askWhereToSave: false,
    saveMetadata: false,
    showFab: true,
    autoScrollMax: 80,
    hlsFallback: true,
  };

  let SETTINGS = { ...DEFAULT_SETTINGS };

  async function loadSettings() {
    try {
      const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
      SETTINGS = { ...DEFAULT_SETTINGS, ...s };
    } catch (_) { /* noop */ }
    return SETTINGS;
  }
  loadSettings();
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      for (const k in changes) SETTINGS[k] = changes[k].newValue;
      updateFabVisibility();
    });
  } catch (_) { /* noop */ }

  /** ========================== 工具 ========================== */
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function fmtDuration(ms) {
    if (!ms) return '';
    const s = Math.round(ms / 1000);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ':' + String(r).padStart(2, '0');
  }

  function fmtDate(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }

  function heightOf(url) {
    const m = /\/(\d{2,4})x(\d{2,4})\//.exec(url || '');
    return m ? parseInt(m[2], 10) : 0;
  }

  function vHeight(v) {
    if (!v) return 0;
    if (v.short) return v.short;
    if (v.width && v.height) return Math.min(v.width, v.height);
    const m = /\/(\d{2,4})x(\d{2,4})\//.exec(v.url || '');
    return m ? Math.min(parseInt(m[1], 10), parseInt(m[2], 10)) : 0;
  }

  function pickVariant(variants, pref) {
    const list = (variants || []).filter((v) => v && !v.isHls).sort((a, b) => b.bitrate - a.bitrate);
    if (!list.length) return null;
    if (!pref || pref === 'best') return list[0];
    if (pref === 'worst') return list[list.length - 1];
    const target = parseInt(pref, 10);
    if (!target) return list[0];
    let best = list[0];
    let bestDiff = Infinity;
    for (const v of list) {
      const h = vHeight(v);
      if (!h) continue;
      const d = Math.abs(h - target);
      if (d < bestDiff) { bestDiff = d; best = v; }
    }
    return best;
  }

  function describeVariant(v) {
    const h = vHeight(v);
    const label = h ? h + 'p' : (v.bitrate ? Math.round(v.bitrate / 1000) + ' kbps' : '视频');
    return label;
  }

  /** ========================== 与 MAIN world 通信 ========================== */
  let seq = 0;
  const pendingCalls = new Map();
  const videoCache = new Map();   // tweetId -> 精简 tweet

  function callMain(action, payload, timeout = 30000) {
    return new Promise((resolve, reject) => {
      const id = ++seq;
      const timer = setTimeout(() => {
        pendingCalls.delete(id);
        reject(new Error('页面脚本响应超时（' + action + '）'));
      }, timeout);
      pendingCalls.set(id, { resolve, reject, timer });
      window.postMessage({ __xvd_req__: id, action, payload }, '*');
    });
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || typeof d !== 'object') return;

    if (d.__xvd_res__ != null) {
      const p = pendingCalls.get(d.__xvd_res__);
      if (!p) return;
      clearTimeout(p.timer);
      pendingCalls.delete(d.__xvd_res__);
      if (d.ok) p.resolve(d.data);
      else p.reject(new Error(d.error || '未知错误'));
      return;
    }

    if (d.__xvd_push__) {
      if (d.type === 'tweets' && Array.isArray(d.tweets)) {
        for (const t of d.tweets) videoCache.set(t.id, t);
        if (panelState.open) scheduleRenderList();
      }
    }
  });

  /** ========================== 主题探测 ========================== */
  function detectTheme() {
    try {
      const cs = getComputedStyle(document.documentElement).colorScheme;
      if (cs) return cs.indexOf('dark') >= 0 ? 'dark' : 'light';
    } catch (_) { /* noop */ }
    try {
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
      if (m) {
        const lum = 0.299 * parseInt(m[1], 10) + 0.587 * parseInt(m[2], 10) + 0.114 * parseInt(m[3], 10);
        return lum < 128 ? 'dark' : 'light';
      }
    } catch (_) { /* noop */ }
    return 'light';
  }

  function applyTheme() {
    const t = detectTheme();
    if (document.documentElement.dataset.xvdTheme !== t) document.documentElement.dataset.xvdTheme = t;
    if (ui.host && ui.host.dataset.xvdTheme !== t) ui.host.dataset.xvdTheme = t;
  }

  /** ========================== Toast ========================== */
  const ui = {};

  function ensureUI() {
    if (ui.host && document.documentElement.contains(ui.host)) return ui;
    const host = document.createElement('div');
    host.id = 'xvd-root';
    host.dataset.xvdTheme = detectTheme();
    host.style.cssText = 'position:fixed;inset:0;width:0;height:0;z-index:2147483001;pointer-events:none;';
    const shadow = host.attachShadow({ mode: 'open' });

    const sheet = new CSSStyleSheet();
    sheet.replaceSync(SHADOW_CSS);
    shadow.adoptedStyleSheets = [sheet];

    const wrap = document.createElement('div');
    wrap.className = 'xvd-layer';
    shadow.appendChild(wrap);

    (document.body || document.documentElement).appendChild(host);
    ui.host = host;
    ui.shadow = shadow;
    ui.layer = wrap;
    return ui;
  }

  let toastTimer = 0;
  function toast(msg, kind) {
    ensureUI();
    if (!ui.toast) {
      const t = document.createElement('div');
      t.className = 'xvd-toast';
      ui.layer.appendChild(t);
      ui.toast = t;
    }
    ui.toast.textContent = msg;
    ui.toast.dataset.kind = kind || 'info';
    ui.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast && ui.toast.classList.remove('show'), 2600);
  }

  /** ========================== 下载核心 ========================== */
  function mediaOf(tweet) {
    if (!tweet || !Array.isArray(tweet.media)) return null;
    return tweet.media.find((m) => m.type === 'video' || m.type === 'animated_gif') || null;
  }

  /** 从推文卡片里的 <video> poster 反解 mediaId（amplify_video_thumb/<mediaId>/…） */
  function mediaIdOf(root) {
    let v = root ? root.querySelector('video') : null;
    if (!v) v = document.querySelector('video');   // 引用推文的视频可能在外层容器里
    if (!v) return '';
    const poster = v.getAttribute('poster') || '';
    const m = /(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\/(\d+)\//.exec(poster);
    return m ? m[1] : '';
  }

  async function sendDownload(payload) {
    const res = await chrome.runtime.sendMessage({ type: 'XVD/DOWNLOAD', payload });
    if (!res || !res.ok) throw new Error((res && res.error) || '下载失败');
    return res;
  }

  /**
   * 下载一条推文里的第 mediaIndex 个媒体
   * @param {string} tweetId
   * @param {object} [opts] { quality, mediaIndex, silent }
   */
  async function downloadTweet(tweetId, opts) {
    const options = opts || {};
    const quality = options.quality || SETTINGS.quality || 'best';
    // single = 操作栏手动点击 / 面板里的单个下载（进公共目录）
    // batch  = 批量面板「开始下载」（按账号分目录）
    const mode = options.mode === 'batch' ? 'batch' : 'single';

    let tweet = videoCache.get(tweetId);
    // 缓存里没有，或缓存里没有可用媒体（残缺记录，例如 hook 没赶上的首屏请求）
    // 都主动拉一次完整的 TweetDetail
    if (!tweet || !mediaOf(tweet)) {
      const r = await callMain('ensureTweet', { id: tweetId });
      if (!r || !r.found) {
        const why = r ? ((r.reason || 'unknown') + (r.error ? (' ' + r.error) : '')) : 'no-reply';
        throw new Error('没拿到这条推文的数据（' + why + '）。刷新页面后再试一次');
      }
      const fresh = r.tweet;
      // 只在新数据确实带媒体时才覆盖缓存，避免把好的记录冲掉
      if (fresh && mediaOf(fresh)) {
        tweet = fresh;
        videoCache.set(tweetId, fresh);
      } else if (!tweet) {
        tweet = fresh;
        videoCache.set(tweetId, fresh);
      }
    }

    const m = mediaOf(tweet);
    if (!m) {
      // 兜底：接口没给媒体（多见于外链卡片视频 + 敏感内容被裁剪），
      // 但页面能播，说明播放时请求过 video.twimg.com 的分片 —— 用 mediaId 反查
      const mid = mediaIdOf(options.root);
      if (mid) {
        let r = null;
        try { r = await callMain('resolveByMediaId', { mediaId: mid }, 8000); } catch (_) { /* noop */ }
        if (r && r.found) {
          const useMp4 = r.mp4 && r.mp4.length;
          const url = useMp4 ? r.mp4[0] : r.hls[0];
          await sendDownload({
            kind: useMp4 ? 'mp4' : 'hls',
            url,
            targetHeight: quality === 'best' ? 0 : (parseInt(quality, 10) || 0),
            qualityLabel: useMp4 ? '页面缓存' : 'm3u8',
            mode,
            meta: {
              id: tweet.id,
              screenName: (tweet.author && tweet.author.screenName) || 'x',
              author: (tweet.author && tweet.author.name) || '',
              createdAt: tweet.createdAt || '',
              text: (tweet.text || '').slice(0, 200),
              type: 'video',
            },
          });
          return { ok: true, mode: 'playback-fallback' };
        }
      }
      throw new Error('X 接口没返回这条推文的可下载媒体（多为外链卡片视频）。先在页面上播放几秒再点，可能抓到直链');
    }

    const variant = pickVariant(m.variants, quality);
    if (variant) {
      await sendDownload({
        kind: 'mp4',
        url: variant.url,
        qualityLabel: describeVariant(variant),
        mode,
        meta: {
          id: tweet.id,
          screenName: (tweet.author && tweet.author.screenName) || 'x',
          author: (tweet.author && tweet.author.name) || '',
          createdAt: tweet.createdAt || '',
          text: (tweet.text || '').slice(0, 200),
          type: m.type === 'animated_gif' ? 'gif' : 'video',
        },
      });
      return { ok: true, mode: 'mp4' };
    }

    // 只有 HLS
    const hls = (m.variants || []).find((v) => v.isHls);
    if (!hls) throw new Error('该视频没有可用的直链');
    if (!SETTINGS.hlsFallback) throw new Error('该视频只有 m3u8 流，已在设置中关闭 HLS 合并');

    await sendDownload({
      kind: 'hls',
      url: hls.url,
      targetHeight: quality === 'best' ? 0 : (parseInt(quality, 10) || 0),
      meta: {
        id: tweet.id,
        screenName: (tweet.author && tweet.author.screenName) || 'x',
        author: (tweet.author && tweet.author.name) || '',
        createdAt: tweet.createdAt || '',
        text: (tweet.text || '').slice(0, 200),
        type: m.type === 'animated_gif' ? 'gif' : 'video',
      },
    });
    return { ok: true, mode: 'hls' };
  }

  /** ========================== 动作栏按钮（2026 新版 X） ==========================
   * 实测结构（2026-12-11 x.com 真机）：
   *   <div role="group" class="-mx-2 flex h-5 ... justify-between">
   *     <div class="min-w-0 flex-1" data-engagement-action="reply">   <button aria-label="N 条回复。回复">
   *     <div class="min-w-0 flex-1" data-engagement-action="retweet">
   *     <div class="min-w-0 flex-1" data-engagement-action="like">
   *     <div class="min-w-0 flex-1">                                   <a aria-label="N 次观看">
   *     <div class="flex shrink-0 items-center">
   *       <div><span data-engagement-action="bookmark"><button aria-label="书签">
   *       <button data-engagement-action="share" aria-label="分享">   ← 克隆它
   * 新版已不再使用 data-testid，因此以 data-engagement-action 作为语言无关锚点。
   */

  /* 推文根节点有两种形态（2026-12 实测）：
   *   时间线／列表页： <div role="article"> … <article> … </div>
   *   详情页主推文：   <article class="flex flex-col gap-1"> （没有 role，也没有外层 role=article）
   * 因此用双选择器：优先取最近的 [role="article"]，没有就取最近的 <article>。
   */
  const TWEET_ROOT_ROLE = '[role="article"]';
  const TWEET_ROOT_TAG = 'article';
  const ICON_PATH = 'M12 4v10m0 0 4.6-4.6M12 14l-4.6-4.6M5 19.5h14';

  function closestTweetRoot(el) {
    if (!el || !el.closest) return null;
    return el.closest(TWEET_ROOT_ROLE) || el.closest(TWEET_ROOT_TAG);
  }

  function collectTweetRoots() {
    const set = new Set();
    for (const el of document.querySelectorAll(TWEET_ROOT_ROLE)) set.add(el);
    for (const el of document.querySelectorAll(TWEET_ROOT_TAG)) {
      // 被 role=article 包住的 article 属于同一条推文，交给外层处理，避免重复注入
      if (!el.closest(TWEET_ROOT_ROLE)) set.add(el);
    }
    return set;
  }

  function hasOwnVideo(root) {
    const vids = root.querySelectorAll('video');
    for (const v of vids) if (closestTweetRoot(v) === root) return true;
    return false;
  }

  /** 某个 tweetId 是否已经有按钮了（不看在哪个 root 里，用于跨层去重） */
  function hasButtonFor(tweetId) {
    if (!tweetId) return false;
    return !!document.querySelector('[data-xvd][data-xvd-src="' + tweetId + '"]');
  }

  /**
   * 找本层可注入的视频来源：
   *   1. 自己就有 video → 用自己
   *   2. 自己没有，但内嵌了一条「有 video、却找不到操作栏」的引用推文 → 用那条
   * 返回 { id, videoRoot } 或 null
   */
  function findVideoSource(root, ownRow) {
    if (hasOwnVideo(root)) {
      const id = tweetIdOf(root);
      if (id) return { id, videoRoot: root };
    }
    // 扫嵌套的推文根（引用推文/转推引用）
    const candidates = root.querySelectorAll(TWEET_ROOT_TAG);
    for (const sub of candidates) {
      if (sub === root) continue;
      if (closestTweetRoot(sub) !== sub) continue;   // 只看真正的子根
      if (!hasOwnVideo(sub)) continue;
      const subRow = findActionRow(sub);
      if (subRow) continue;                          // 子层自己能注入，交给它
      const subId = tweetIdOf(sub) || tweetIdOf(root);
      if (subId) return { id: subId, videoRoot: sub };
    }
    return null;
  }

  /** 从某个 root 往上找最近一个带操作栏的推文根（引用推文借外层操作栏用） */
  function findAncestorActionRow(root) {
    let el = root.parentElement;
    let depth = 0;
    while (el && depth < 12) {
      const candidate = closestTweetRoot(el);
      if (candidate && candidate !== root) {
        const row = findActionRow(candidate);
        if (row) return row;
      }
      el = el.parentElement;
      depth++;
    }
    return null;
  }

  function findActionRow(root) {
    const groups = root.querySelectorAll('[role="group"]');
    let best = null;
    let bestScore = -1;
    for (const g of groups) {
      const n = g.querySelectorAll('button, a').length;
      if (n < 4) continue;
      const rect = g.getBoundingClientRect();
      if (rect.height > 60) continue;                      // 视频控制条不是操作栏
      if (closestTweetRoot(g) !== root) continue;          // 排除嵌套推文
      let score = n;
      if (getComputedStyle(g).justifyContent === 'space-between') score += 20;
      if (g.querySelector('[data-engagement-action]')) score += 20;
      if (score > bestScore) { bestScore = score; best = g; }
    }
    return best;
  }

  function findShareButton(row) {
    return row.querySelector('[data-engagement-action="share"]') ||
           row.querySelector('[aria-label="Share"]') ||
           row.querySelector('[aria-label="分享"]');
  }

  /**
   * 取推文自身的 id。
   * 关键：引用推文里的链接会抢先，所以优先用「时间链接」（<time> 或 [id$="-time"]），
   * 那一条永远指向本推文自己。
   */
  function tweetIdOf(root) {
    const pick = (anchor) => {
      if (!anchor || closestTweetRoot(anchor) !== root) return '';
      const m = /\/status\/(\d{6,})/.exec(anchor.getAttribute('href') || '');
      return m ? m[1] : '';
    };

    // 1) [id$="-time"] 容器（X 的 aria-labelledby 里带 -time 的那个节点）
    const timeById = root.querySelector('[id$="-time"]');
    if (timeById) {
      const a = timeById.closest('a') || timeById.querySelector('a');
      const id = pick(a);
      if (id) return id;
    }

    // 2) <time datetime> 的祖先 <a>
    const timeEl = root.querySelector('time[datetime]');
    if (timeEl) {
      const id = pick(timeEl.closest('a'));
      if (id) return id;
    }

    // 3) 兜底：任意指向 /status/ 的链接，但跳过嵌套推文区域里的
    for (const a of root.querySelectorAll('a')) {
      if (closestTweetRoot(a) !== root) continue;
      const m = /\/status\/(\d{6,})/.exec(a.getAttribute('href') || '');
      if (m) return m[1];
    }
    return '';
  }

  function buildIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('width', '1em');
    svg.setAttribute('height', '1em');
    svg.setAttribute('display', 'flex');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', ICON_PATH);
    svg.appendChild(p);
    return svg;
  }

  function makeDownloadButton(shareBtn, id) {
    const btn = shareBtn.cloneNode(true);
    // 清掉克隆来的交互属性，避免触发 X 自己的分享菜单
    ['id', 'aria-haspopup', 'aria-expanded', 'aria-pressed', 'data-slot',
     'data-base-ui-tooltip-trigger', 'tabindex', 'aria-controls'].forEach((k) => btn.removeAttribute(k));
    btn.setAttribute('aria-label', '下载视频');
    btn.setAttribute('title', '下载视频（Shift 点击或右键选画质）');
    btn.setAttribute('data-xvd', '1');
    // 记录这条按钮归属哪条推文，用于跨层去重（外层操作栏可能代表内层引用推文）
    btn.setAttribute('data-xvd-src', id);
    btn.setAttribute('data-engagement-action', 'xvd-download');
    btn.dataset.tweetId = id;
    btn.dataset.state = 'idle';

    const oldSvg = btn.querySelector('svg');
    if (oldSvg) oldSvg.replaceWith(buildIcon());
    // 分享按钮本来没有计数，兜底去掉
    const counter = btn.querySelector('.x-animated-count-visual');
    if (counter && counter.parentElement && counter.parentElement.parentElement) {
      counter.parentElement.parentElement.remove();
    }

    btn.addEventListener('click', onDownloadClick);
    btn.addEventListener('contextmenu', onDownloadContextMenu);
    return btn;
  }

  function injectButton(root) {
    const row = findActionRow(root);
    const src = findVideoSource(root, row);
    if (!src) return;
    if (hasButtonFor(src.id)) return;      // 跨层去重：这条推文的按钮已经存在

    // 引用推文自己没有操作栏 → 借用外层推文的操作栏
    const targetRow = row || findAncestorActionRow(root);
    if (!targetRow) return;

    const share = findShareButton(targetRow);
    const anchor = share || targetRow.lastElementChild || targetRow;
    const btn = makeDownloadButton(anchor, src.id);
    if (anchor === share && share.parentElement) share.parentElement.appendChild(btn);
    else targetRow.appendChild(btn);
  }

  async function onDownloadClick(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const btn = ev.currentTarget;
    if (btn.dataset.state === 'busy') return;

    if (ev.shiftKey) {
      openQualityMenu(btn);
      return;
    }

    await runButtonDownload(btn, SETTINGS.quality);
  }

  function onDownloadContextMenu(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    openQualityMenu(ev.currentTarget);
  }

  async function runButtonDownload(btn, quality) {
    const id = btn.dataset.tweetId;
    // 把按钮所在的推文根传下去，供「卡片视频兜底」定位 <video> 的 poster
    const root = closestTweetRoot(btn) || btn.closest('article');
    btn.dataset.state = 'busy';
    try {
      await downloadTweet(id, { quality, root });
      btn.dataset.state = 'done';
      toast('已加入下载队列', 'ok');
      setTimeout(() => { if (btn.dataset.state === 'done') btn.dataset.state = 'idle'; }, 2400);
    } catch (e) {
      btn.dataset.state = 'error';
      toast(String(e.message || e), 'err');
      setTimeout(() => { if (btn.dataset.state === 'error') btn.dataset.state = 'idle'; }, 3200);
    }
  }

  /** ---------------- 画质菜单 ---------------- */
  let menuEl = null;

  async function openQualityMenu(btn) {
    closeQualityMenu();
    const id = btn.dataset.tweetId;
    let tweet = videoCache.get(id);
    if (!tweet) {
      try {
        const r = await callMain('ensureTweet', { id });
        if (r && r.found) { tweet = r.tweet; videoCache.set(id, tweet); }
      } catch (_) { /* noop */ }
    }
    const m = mediaOf(tweet);
    if (!m) { toast('没拿到视频信息', 'err'); return; }

    ensureUI();
    const mp4 = (m.variants || []).filter((v) => !v.isHls).sort((a, b) => b.bitrate - a.bitrate);
    const items = [];
    for (const v of mp4) {
      items.push({ label: describeVariant(v) + (v.bitrate ? ' · ' + Math.round(v.bitrate / 1000) + 'k' : ''), quality: String(heightOf(v.url) || 'best'), url: v.url });
    }
    const hls = (m.variants || []).find((v) => v.isHls);
    if (hls) items.push({ label: 'm3u8 流（自动合并）', quality: 'best', hls: true });
    if (!items.length) { toast('没有可用画质', 'err'); return; }

    const menu = document.createElement('div');
    menu.className = 'xvd-menu';
    menu.innerHTML = items.map((it, i) =>
      '<button type="button" class="xvd-menu-item" data-i="' + i + '">' + escapeHtml(it.label) + '</button>'
    ).join('') + '<div class="xvd-menu-sep"></div><button type="button" class="xvd-menu-item" data-copy="1">复制直链</button>';

    ui.layer.appendChild(menu);
    const r = btn.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(window.innerWidth - 220, r.left - 40)) + 'px';
    menu.style.top = Math.max(8, r.top - menu.offsetHeight - 8) + 'px';
    menuEl = menu;

    menu.addEventListener('click', async (e) => {
      const t = e.target.closest('.xvd-menu-item');
      if (!t) return;
      if (t.dataset.copy) {
        const best = mp4[0];
        if (best) {
          try { await navigator.clipboard.writeText(best.url); toast('直链已复制', 'ok'); }
          catch (_) { toast('复制失败（剪贴板受限）', 'err'); }
        }
        closeQualityMenu();
        return;
      }
      const idx = parseInt(t.dataset.i, 10);
      const it = items[idx];
      closeQualityMenu();
      const q = it.hls ? 'best' : (it.quality === 'best' ? 'best' : it.quality);
      await runButtonDownload(btn, q);
    });

    setTimeout(() => {
      document.addEventListener('mousedown', outsideHandler, true);
    }, 0);
  }

  function outsideHandler(e) {
    if (!menuEl) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (path.includes(menuEl)) return;
    closeQualityMenu();
  }

  function closeQualityMenu() {
    if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
    menuEl = null;
    document.removeEventListener('mousedown', outsideHandler, true);
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /** ---------------- 扫描循环 ---------------- */
  let scanTimer = 0;
  function scheduleScan(delay) {
    if (scanTimer) return;
    scanTimer = setTimeout(() => {
      scanTimer = 0;
      scanTweets();
    }, delay || 180);
  }

  function scanTweets() {
    if (!document.body) return;
    const roots = collectTweetRoots();
    for (const r of roots) {
      try { injectButton(r); } catch (_) { /* noop */ }
    }
  }

  function startObserver() {
    const mo = new MutationObserver(() => scheduleScan(200));
    mo.observe(document.documentElement, { childList: true, subtree: true });
    scanTweets();
  }

  /** ========================== 用户主页：批量下载 ========================== */
  const RESERVED = new Set([
    'home', 'explore', 'notifications', 'messages', 'i', 'settings', 'search', 'compose',
    'bookmarks', 'jobs', 'communities', 'premium', 'account', 'tos', 'privacy', 'lists',
    'following', 'followers', 'login', 'logout', 'signup', 'suspended', 'download',
  ]);

  function currentScreenName() {
    const m = /^\/([A-Za-z0-9_]{1,15})(?:\/(?:media|with_replies|likes|highlights|articles|lists))?\/?$/.exec(location.pathname);
    if (!m) return null;
    const name = m[1];
    if (RESERVED.has(name.toLowerCase())) return null;
    return name;
  }

  function isMediaTab() {
    return /\/media\/?$/.test(location.pathname);
  }

  /** ---------- 浮动入口 ---------- */
  let fabEl = null;
  function ensureFab() {
    if (fabEl && document.documentElement.contains(fabEl)) return fabEl;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'xvd-fab';
    btn.hidden = true;
    btn.innerHTML =
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 3h2v9.586l2.293-2.293 1.414 1.414L12 16.414l-4.707-4.707 1.414-1.414L11 12.586V3z"/><path d="M4 15h2v4h12v-4h2v6H4v-6z"/></svg><span>批量下载</span>';
    btn.addEventListener('click', () => openPanel(currentScreenName()));
    (document.body || document.documentElement).appendChild(btn);
    fabEl = btn;
    return btn;
  }

  function updateFabVisibility() {
    const name = currentScreenName();
    const btn = ensureFab();
    const show = !!name && SETTINGS.showFab !== false;
    btn.hidden = !show;
    btn.title = show ? ('抓取 @' + name + ' 的全部视频') : '';
  }

  /** ---------- 面板 ---------- */
  const panelState = {
    open: false,
    screenName: '',
    items: [],           // 全量数据
    selected: new Set(),
    rendering: 0,
    busy: false,
    apiFailedFor: '',    // 本次页面里接口抓取失败过的用户名，避免重复尝试
  };

  let renderTimer = 0;
  function scheduleRenderList() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = 0; renderList(); }, 200);
  }

  function openPanel(screenName) {
    const name = screenName || currentScreenName();
    if (!name) { toast('请在用户主页使用批量下载', 'err'); return; }
    ensureUI();
    panelState.open = true;
    panelState.screenName = name;
    panelState.items = [];
    panelState.selected = new Set();
    renderPanel();
    // 先把页面已经缓存的该用户视频拉出来
    callMain('listKnown', { screenName: name }).then((list) => {
      if (!panelState.open) return;
      mergeItems(list || []);
      // 缓存为空且没失败过 → 自动尝试接口抓取
      if (!panelState.items.length && panelState.apiFailedFor !== name) {
        setTimeout(() => {
          if (panelState.open && !panelState.busy && !panelState.items.length) fetchViaApi();
        }, 400);
      }
    }).catch(() => {});
  }

  function mergeItems(list) {
    const byId = new Map(panelState.items.map((x) => [x.id, x]));
    for (const it of list) {
      if (!it || !it.hasVideo) continue;
      const old = byId.get(it.id);
      if (!old) { byId.set(it.id, it); panelState.selected.add(it.id); }
      else if ((it.media || []).length && !(old.media || []).length) byId.set(it.id, it);
    }
    panelState.items = Array.from(byId.values()).sort(
      (a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)
    );
    scheduleRenderList();
  }

  function closePanel() {
    panelState.open = false;
    if (ui.host && ui.host.parentNode) ui.host.parentNode.removeChild(ui.host);
    ui.host = null; ui.shadow = null; ui.layer = null; ui.toast = null; ui.panelEl = null;
    if (fabEl) fabEl.hidden = !currentScreenName() || SETTINGS.showFab === false;
  }

  function renderPanel() {
    ensureUI();
    ui.layer.innerHTML = '';
    ui.toast = null;

    const box = document.createElement('div');
    box.className = 'xvd-panel';
    box.innerHTML = [
      '<div class="xvd-panel-head">',
      '  <div class="xvd-title">批量下载 <span class="xvd-user">@' + escapeHtml(panelState.screenName) + '</span></div>',
      '  <button type="button" class="xvd-icon-btn" data-act="close" title="关闭">✕</button>',
      '</div>',
      '<div class="xvd-panel-tools">',
      '  <button type="button" class="xvd-btn-primary" data-act="fetch-api">抓取全部视频</button>',
      '  <button type="button" class="xvd-btn-ghost" data-act="fetch-scroll">滚动采集</button>',
      '  <button type="button" class="xvd-btn-ghost" data-act="settings">设置</button>',
      '</div>',
      '<div class="xvd-panel-bar">',
      '  <label class="xvd-check"><input type="checkbox" data-act="selectall" checked> 全选</label>',
      '  <span class="xvd-count" data-el="count">0 条</span>',
      '  <select class="xvd-select" data-el="quality">',
      '    <option value="best">最高画质</option>',
      '    <option value="1080">1080p</option>',
      '    <option value="720">720p</option>',
      '    <option value="480">480p</option>',
      '    <option value="360">360p</option>',
      '    <option value="worst">最低画质</option>',
      '  </select>',
      '  <button type="button" class="xvd-btn-primary" data-act="download">开始下载</button>',
      '</div>',
      '<div class="xvd-status" data-el="status">点「抓取全部视频」从 X 的接口分页拉取；接口不通时用「滚动采集」。</div>',
      '<div class="xvd-list" data-el="list"></div>',
    ].join('');

    ui.layer.appendChild(box);
    ui.panelEl = box;

    const q = box.querySelector('[data-el="quality"]');
    q.value = String(SETTINGS.quality || 'best');
    q.addEventListener('change', () => {
      SETTINGS.quality = q.value;
      chrome.storage.sync.set({ quality: q.value }).catch(() => {});
    });

    box.addEventListener('click', onPanelClick);
    box.addEventListener('change', onPanelChange);

    renderList();
  }

  function onPanelChange(e) {
    const t = e.target;
    if (!t) return;
    if (t.dataset && t.dataset.act === 'selectall') {
      if (t.checked) panelState.selected = new Set(panelState.items.map((x) => x.id));
      else panelState.selected = new Set();
      renderList(true);
      return;
    }
    if (t.type === 'checkbox') {
      const item = t.closest('.xvd-item');
      if (item) {
        const id = item.dataset.id;
        if (t.checked) panelState.selected.add(id);
        else panelState.selected.delete(id);
        updateCount();
      }
    }
  }

  async function onPanelClick(e) {
    const t = e.target.closest('[data-act]');
    if (!t) {
      const item = e.target.closest('.xvd-item');
      if (item) {
        const id = item.dataset.id;
        const box = item.querySelector('input[type="checkbox"]');
        if (e.target.closest('[data-item-act="download"]')) {
          e.stopPropagation();
          singleDownload(id);
          return;
        }
        if (e.target.closest('[data-item-act="copy"]')) {
          e.stopPropagation();
          copyTweetLink(id);
          return;
        }
        if (box && e.target !== box) {
          box.checked = !box.checked;
          if (box.checked) panelState.selected.add(id); else panelState.selected.delete(id);
          updateCount();
        }
      }
      return;
    }

    const act = t.dataset.act;
    if (act === 'close') closePanel();
    else if (act === 'settings') chrome.runtime.sendMessage({ type: 'XVD/OPEN_OPTIONS' }).catch(() => {});
    else if (act === 'fetch-api') fetchViaApi();
    else if (act === 'fetch-scroll') fetchViaScroll();
    else if (act === 'download') batchDownload();
  }

  function setStatus(text, kind) {
    if (!ui.panelEl) return;
    const el = ui.panelEl.querySelector('[data-el="status"]');
    if (!el) return;
    el.textContent = text;
    el.dataset.kind = kind || 'info';
  }

  function updateCount() {
    if (!ui.panelEl) return;
    const el = ui.panelEl.querySelector('[data-el="count"]');
    if (el) el.textContent = panelState.items.length + ' 条 · 已选 ' + panelState.selected.size;
    const all = ui.panelEl.querySelector('[data-act="selectall"]');
    if (all) all.checked = panelState.items.length > 0 && panelState.selected.size === panelState.items.length;
  }

  function renderList(keepScroll) {
    if (!ui.panelEl) return;
    const listEl = ui.panelEl.querySelector('[data-el="list"]');
    if (!listEl) return;
    const st = keepScroll ? listEl.scrollTop : 0;

    if (!panelState.items.length) {
      listEl.innerHTML = '<div class="xvd-empty">还没有抓到视频。<br>点上面的「抓取全部视频」。</div>';
      updateCount();
      return;
    }

    const MAX_RENDER = 800;
    const items = panelState.items.slice(0, MAX_RENDER);
    const html = items.map((it) => {
      const thumb = (it.media && it.media[0] && it.media[0].thumb) || (it.author && it.author.avatar) || '';
      const dur = fmtDuration((it.media && it.media[0] && it.media[0].durationMs) || it.durationMs || 0);
      const checked = panelState.selected.has(it.id) ? ' checked' : '';
      const text = (it.text || '').replace(/\s+/g, ' ').slice(0, 90);
      return '' +
        '<div class="xvd-item" data-id="' + it.id + '">' +
        '  <input type="checkbox" ' + checked + ' aria-label="选择">' +
        '  <div class="xvd-thumb">' +
        (thumb ? '<img src="' + escapeHtml(thumb) + '" loading="lazy" alt="">' : '<div class="xvd-thumb-ph"></div>') +
        (dur ? '<span class="xvd-dur">' + dur + '</span>' : '') +
        '  </div>' +
        '  <div class="xvd-meta">' +
        '    <div class="xvd-text">' + escapeHtml(text || '(无正文)') + '</div>' +
        '    <div class="xvd-sub">' + fmtDate(it.createdAt) + '</div>' +
        '  </div>' +
        '  <div class="xvd-item-acts">' +
        '    <button type="button" data-item-act="download" title="下载">⤓</button>' +
        '    <button type="button" data-item-act="copy" title="复制链接">⧉</button>' +
        '  </div>' +
        '</div>';
    }).join('');

    listEl.innerHTML = html + (panelState.items.length > MAX_RENDER
      ? '<div class="xvd-empty">仅显示前 ' + MAX_RENDER + ' 条，其余可用「开始下载」一起下载。</div>' : '');
    listEl.scrollTop = st;
    updateCount();
  }

  /** ---------- 抓取：API ---------- */
  const MEDIA_TAB_LABELS = ['视频', '媒体', 'Video', 'Media', 'メディア', '미디어', 'Média', 'Medien', 'Медиа', 'Multimedia', 'Mídia'];

  function findMediaTabButton() {
    const btns = document.querySelectorAll('button, [role="tab"]');
    for (const b of btns) {
      const t = (b.innerText || '').trim();
      if (MEDIA_TAB_LABELS.indexOf(t) >= 0) return b;
    }
    return null;
  }

  /**
   * 确保 MAIN world 已经抓到 UserVideoTimeline 的 queryId + variables 模板。
   * 没抓到就切一次「媒体」标签，让页面自己发一次请求。
   */
  async function ensureVideoTimeline() {
    const st = await callMain('prime', {}).catch(() => null);
    if (st && st.ok) return true;

    const btn = findMediaTabButton();
    if (!btn) return false;
    setStatus('正在切换到「媒体」标签，让 X 先加载一次…', 'busy');
    btn.click();
    await sleep(3500);

    const st2 = await callMain('prime', {}).catch(() => null);
    return !!(st2 && st2.ok);
  }

  async function fetchViaApi() {
    if (panelState.busy) return;
    panelState.busy = true;
    setStatus('正在通过 X 接口分页抓取…', 'busy');
    try {
      // 尽力拿一次 variables 模板；拿不到也继续（injected 侧有内置 queryId 兜底）
      await ensureVideoTimeline();
      const r = await callMain('collectUserMedia', {
        screenName: panelState.screenName,
        options: { maxPages: 60 },
      }, 240000);
      if (!r || !r.items) throw new Error('接口没有返回数据');
      mergeItems(r.items);
      if (r.error) {
        setStatus('抓到 ' + panelState.items.length + ' 条（中途中断：' + r.error + '）。可再用「滚动采集」补齐。', 'warn');
      } else {
        setStatus('完成：共 ' + panelState.items.length + ' 条视频（' + r.pages + ' 页）。', 'ok');
      }
    } catch (e) {
      panelState.apiFailedFor = panelState.screenName;
      setStatus('接口抓取失败：' + (e.message || e) + ' —— 请改用「滚动采集」。', 'err');
    } finally {
      panelState.busy = false;
    }
  }

  /** ---------- 抓取：滚动采集 ---------- */
  async function fetchViaScroll() {
    if (panelState.busy) return;
    panelState.busy = true;
    const name = panelState.screenName;
    try {
      const mediaPath = '/' + name + '/media';
      if (!isMediaTab() || !location.pathname.startsWith(mediaPath)) {
        const link = document.querySelector('a[href="' + mediaPath + '"]');
        if (link) {
          setStatus('切换到「媒体」标签…', 'busy');
          link.click();
          await sleep(2000);
        } else {
          setStatus('没有找到「媒体」标签，就在当前页滚动采集。', 'warn');
        }
      }

      const maxRounds = Math.max(5, Math.min(400, SETTINGS.autoScrollMax || 80));
      let lastH = 0;
      let stable = 0;
      let rounds = 0;

      while (rounds < maxRounds && stable < 5) {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
        await sleep(950);
        const h = document.documentElement.scrollHeight;
        if (h === lastH) stable += 1; else { stable = 0; lastH = h; }
        rounds += 1;

        if (rounds % 3 === 0) {
          const known = await callMain('listKnown', { screenName: name }).catch(() => []);
          if (Array.isArray(known)) mergeItems(known);
          setStatus('滚动采集中… 第 ' + rounds + ' 轮，已收集 ' + panelState.items.length + ' 条', 'busy');
        }
      }

      const known = await callMain('listKnown', { screenName: name }).catch(() => []);
      if (Array.isArray(known)) mergeItems(known);
      setStatus('滚动采集完成：共 ' + panelState.items.length + ' 条视频。', 'ok');
    } catch (e) {
      setStatus('滚动采集出错：' + (e.message || e), 'err');
    } finally {
      panelState.busy = false;
    }
  }

  /** ---------- 下载 ---------- */
  async function singleDownload(id) {
    const it = panelState.items.find((x) => x.id === id);
    if (!it) return;
    setStatus('正在解析直链…', 'busy');
    try {
      await downloadTweet(id, { quality: SETTINGS.quality });
      setStatus('已加入下载队列。', 'ok');
    } catch (e) {
      setStatus('失败：' + (e.message || e), 'err');
    }
  }

  async function copyTweetLink(id) {
    const it = panelState.items.find((x) => x.id === id);
    const url = (it && it.url) || ('https://x.com/i/status/' + id);
    try { await navigator.clipboard.writeText(url); toast('链接已复制', 'ok'); }
    catch (_) { toast('复制失败', 'err'); }
  }

  async function batchDownload() {
    if (panelState.busy) return;
    const chosen = panelState.items.filter((x) => panelState.selected.has(x.id));
    if (!chosen.length) { setStatus('先勾选要下载的视频。', 'warn'); return; }

    panelState.busy = true;
    const total = chosen.length;
    let ok = 0, fail = 0, done = 0;
    const concurrency = Math.max(1, Math.min(8, parseInt(SETTINGS.concurrency, 10) || 3));
    setStatus('开始下载 0/' + total + ' …', 'busy');

    let cursor = 0;
    const worker = async () => {
      while (cursor < chosen.length) {
        const idx = cursor++;
        const it = chosen[idx];
        try {
          await downloadTweet(it.id, { quality: SETTINGS.quality, mode: 'batch' });
          ok++;
        } catch (e) {
          fail++;
          console.warn('[XVD] download failed', it.id, e);
        }
        done++;
        if (done % 2 === 0 || done === total) {
          setStatus('进度 ' + done + '/' + total + ' · 成功 ' + ok + ' · 失败 ' + fail, 'busy');
        }
        await sleep(280);
      }
    };

    const workers = [];
    for (let i = 0; i < concurrency; i++) workers.push(worker());
    await Promise.all(workers);

    setStatus('完成：成功 ' + ok + ' 条，失败 ' + fail + ' 条。', fail ? 'warn' : 'ok');
    toast('批量下载结束：' + ok + '/' + total, fail ? 'warn' : 'ok');
    panelState.busy = false;
  }

  /** ========================== Shadow DOM 样式 ========================== */
  const SHADOW_CSS = `
:host { all: initial; }
.xvd-layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483001;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif; }
.xvd-layer > * { pointer-events: auto; }

.xvd-toast { position: fixed; left: 50%; bottom: 32px; transform: translate(-50%, 16px);
  max-width: 78vw; padding: 10px 16px; border-radius: 12px; font-size: 13px; line-height: 1.4;
  color: #fff; background: rgba(15, 20, 25, .92); box-shadow: 0 8px 28px rgba(0,0,0,.32);
  opacity: 0; transition: opacity .18s ease, transform .18s ease; pointer-events: none; }
.xvd-toast.show { opacity: 1; transform: translate(-50%, 0); }
.xvd-toast[data-kind="ok"] { background: rgba(0, 122, 87, .95); }
.xvd-toast[data-kind="err"] { background: rgba(180, 24, 36, .95); }
.xvd-toast[data-kind="warn"] { background: rgba(160, 96, 0, .95); }

.xvd-menu { position: fixed; min-width: 208px; padding: 6px; border-radius: 14px;
  background: #fff; border: 1px solid rgba(0,0,0,.1); box-shadow: 0 12px 36px rgba(0,0,0,.22); }
:host([data-xvd-theme="dark"]) .xvd-menu { background: #16181c; border-color: rgba(255,255,255,.12); }
.xvd-menu-item { display: block; width: 100%; text-align: left; padding: 9px 12px; border: 0; border-radius: 9px;
  background: transparent; color: #0f1419; font-size: 13px; cursor: pointer; }
.xvd-menu-item:hover { background: rgba(29,155,240,.12); color: #1d9bf0; }
:host([data-xvd-theme="dark"]) .xvd-menu-item { color: #e7e9ea; }
.xvd-menu-sep { height: 1px; margin: 5px 8px; background: rgba(128,128,128,.24); }

/* ---------- 面板 ---------- */
.xvd-panel { position: fixed; right: 22px; bottom: 136px; width: 400px; max-width: calc(100vw - 44px);
  max-height: min(72vh, 720px); display: flex; flex-direction: column; overflow: hidden;
  border-radius: 18px; background: #fff; color: #0f1419;
  border: 1px solid rgba(0,0,0,.08); box-shadow: 0 16px 48px rgba(0,0,0,.26); }
:host([data-xvd-theme="dark"]) .xvd-panel { background: #16181c; color: #e7e9ea; border-color: rgba(255,255,255,.12); }
.xvd-panel-head { display: flex; align-items: center; justify-content: space-between;
  padding: 14px 14px 10px; }
.xvd-title { font-size: 15px; font-weight: 700; }
.xvd-user { color: #1d9bf0; font-weight: 600; }
.xvd-icon-btn { border: 0; background: transparent; color: inherit; opacity: .6;
  font-size: 15px; cursor: pointer; padding: 4px 8px; border-radius: 8px; }
.xvd-icon-btn:hover { opacity: 1; background: rgba(128,128,128,.16); }

.xvd-panel-tools { display: flex; gap: 8px; padding: 0 14px 10px; flex-wrap: wrap; }
.xvd-panel-bar { display: flex; align-items: center; gap: 10px; padding: 8px 14px;
  border-top: 1px solid rgba(128,128,128,.2); border-bottom: 1px solid rgba(128,128,128,.2); flex-wrap: wrap; }
.xvd-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; opacity: .85; cursor: pointer; }
.xvd-count { font-size: 12px; opacity: .7; margin-right: auto; }
.xvd-select { border: 1px solid rgba(128,128,128,.4); border-radius: 8px; padding: 5px 6px;
  font-size: 12px; background: transparent; color: inherit; }

.xvd-btn-primary { border: 0; border-radius: 9999px; padding: 8px 16px; background: #1d9bf0;
  color: #fff; font-size: 13px; font-weight: 600; cursor: pointer; }
.xvd-btn-primary:hover { background: #1a8cd8; }
.xvd-btn-primary:disabled { opacity: .5; cursor: default; }
.xvd-btn-ghost { border: 1px solid rgba(128,128,128,.4); border-radius: 9999px; padding: 8px 14px;
  background: transparent; color: inherit; font-size: 13px; font-weight: 600; cursor: pointer; }
.xvd-btn-ghost:hover { background: rgba(128,128,128,.14); }

.xvd-status { padding: 8px 14px; font-size: 12px; line-height: 1.5; opacity: .8;
  border-bottom: 1px solid rgba(128,128,128,.16); min-height: 32px; }
.xvd-status[data-kind="ok"] { color: #00ba7c; opacity: 1; }
.xvd-status[data-kind="err"] { color: #f4212e; opacity: 1; }
.xvd-status[data-kind="warn"] { color: #d97706; opacity: 1; }

.xvd-list { overflow-y: auto; overscroll-behavior: contain; flex: 1 1 auto; }
.xvd-list::-webkit-scrollbar { width: 8px; }
.xvd-list::-webkit-scrollbar-thumb { background: rgba(128,128,128,.35); border-radius: 8px; }

.xvd-item { display: flex; align-items: center; gap: 10px; padding: 8px 12px;
  border-bottom: 1px solid rgba(128,128,128,.12); cursor: pointer; content-visibility: auto;
  contain-intrinsic-size: 74px; }
.xvd-item:hover { background: rgba(128,128,128,.08); }
.xvd-item input[type="checkbox"] { width: 15px; height: 15px; flex: 0 0 auto; cursor: pointer; accent-color: #1d9bf0; }
.xvd-thumb { position: relative; width: 76px; height: 48px; flex: 0 0 auto; border-radius: 8px;
  overflow: hidden; background: rgba(128,128,128,.2); }
.xvd-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; }
.xvd-dur { position: absolute; right: 4px; bottom: 3px; padding: 1px 4px; border-radius: 4px;
  background: rgba(0,0,0,.72); color: #fff; font-size: 10px; line-height: 1.4; }
.xvd-meta { flex: 1 1 auto; min-width: 0; }
.xvd-text { font-size: 12px; line-height: 1.45; overflow: hidden; display: -webkit-box;
  -webkit-line-clamp: 2; -webkit-box-orient: vertical; word-break: break-word; }
.xvd-sub { font-size: 11px; opacity: .6; margin-top: 3px; }
.xvd-item-acts { display: flex; gap: 2px; flex: 0 0 auto; }
.xvd-item-acts button { border: 0; background: transparent; color: #1d9bf0; font-size: 15px;
  cursor: pointer; padding: 4px 6px; border-radius: 6px; line-height: 1; }
.xvd-item-acts button:hover { background: rgba(29,155,240,.14); }

.xvd-empty { padding: 28px 16px; text-align: center; font-size: 12px; opacity: .6; line-height: 1.7; }
`;

  /** ========================== 启动 ========================== */
  function hookUrlChange() {
    let last = location.href;
    setInterval(() => {
      applyTheme();
      if (location.href === last) return;
      last = location.href;
      updateFabVisibility();
      scheduleScan(400);
      if (panelState.open && !currentScreenName()) closePanel();
    }, 900);
  }

  function boot() {
    if (!document.body) { setTimeout(boot, 60); return; }
    applyTheme();
    startObserver();
    updateFabVisibility();
    hookUrlChange();
    ensureUI();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
