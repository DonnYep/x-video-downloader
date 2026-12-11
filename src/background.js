/* =============================================================================
 * X Video Downloader · background.js  (MV3 service worker)
 * -----------------------------------------------------------------------------
 * 职责：
 *   1. 接收 content / popup 的下载请求，按模板生成相对路径并调用 downloads API
 *   2. saveMode = "folder" 时改由 offscreen 文档直接写入用户选定的文件夹
 *   3. m3u8 交给 offscreen 解析合并后再下载
 *   4. 维护一个轻量任务队列与最近记录，供 popup 展示
 * ========================================================================== */
'use strict';

/** ====== 默认设置（必须与 content.js / options.js 保持一致） ====== */
const DEFAULT_SETTINGS = {
  // 批量下载：按账号分子目录
  dirTemplate: 'X/{screen_name}',
  // 单条手动点击：直接落在公共目录，不再按账号分
  singleDirTemplate: 'X',
  nameTemplate: '{date}_{id}',
  quality: 'best',
  saveMode: 'downloads',
  concurrency: 3,
  askWhereToSave: false,
  saveMetadata: false,
  showFab: true,
  autoScrollMax: 80,
  hlsFallback: true,
};

const RECENT_KEY = 'xvd_recent';
const RECENT_MAX = 200;

/* ------------------------------------------------------------------ */
/* 路径模板                                                            */
/* ------------------------------------------------------------------ */

function pad2(n) { return String(n).padStart(2, '0'); }

function dateParts(iso) {
  let d = iso ? new Date(iso) : new Date();
  if (isNaN(d.getTime())) d = new Date();
  return {
    y: d.getFullYear(),
    m: pad2(d.getMonth() + 1),
    d: pad2(d.getDate()),
    H: pad2(d.getHours()),
    M: pad2(d.getMinutes()),
    S: pad2(d.getSeconds()),
  };
}

function sanitizeSegment(s, maxLen) {
  let out = String(s == null ? '' : s)
    // chrome.downloads 禁止的字符 + 控制字符
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();
  // Windows 保留名
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(out)) out = '_' + out;
  const limit = maxLen || 120;
  if (out.length > limit) out = out.slice(0, limit).trim();
  return out || '_';
}

function cleanRelativePath(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .split('/')
    .map((seg) => seg.trim())
    .filter((seg) => seg && seg !== '.' && seg !== '..')
    .map((seg) => sanitizeSegment(seg, 100))
    .join('/');
}

function renderTemplate(tpl, ctx, fallback) {
  let s = String(tpl == null ? fallback : tpl);
  s = s.replace(/\{(\w+)\}/g, (full, key) => {
    if (Object.prototype.hasOwnProperty.call(ctx, key)) return ctx[key] == null ? '' : String(ctx[key]);
    return '';
  });
  return s;
}

function buildCtx(meta, ext) {
  const dt = dateParts(meta.createdAt);
  const textSlug = String(meta.text || '')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[#@]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);

  return {
    screen_name: meta.screenName || 'x',
    author: meta.author || '',
    id: meta.id || '',
    date: dt.y + '-' + dt.m + '-' + dt.d,
    datetime: dt.y + '-' + dt.m + '-' + dt.d + '_' + dt.H + '-' + dt.M + '-' + dt.S,
    time: dt.H + '-' + dt.M + '-' + dt.S,
    year: dt.y,
    month: dt.m,
    day: dt.d,
    type: meta.type || 'video',
    text: textSlug || 'untitled',
    index: meta.index == null ? '' : String(meta.index),
    ext: ext || '',
  };
}

/**
 * 生成 chrome.downloads 用的相对文件名
 * @param {object} meta  {id, screenName, author, createdAt, text, type, index}
 * @param {string|null} ext  null = 不追加扩展名（由 offscreen 决定）
 * @param {object} settings
 * @param {'single'|'batch'} mode  single=公共目录（手动点击） batch=按账号分目录
 */
function buildFilename(meta, ext, settings, mode) {
  const ctx = buildCtx(meta, ext);
  const isBatch = mode === 'batch';

  // 目录模板分两套：批量按账号，单条进公共目录
  const dirTpl = isBatch ? settings.dirTemplate : settings.singleDirTemplate;
  const dirFallback = isBatch ? DEFAULT_SETTINGS.dirTemplate : DEFAULT_SETTINGS.singleDirTemplate;

  let dir = cleanRelativePath(renderTemplate(dirTpl, ctx, dirFallback));
  let name = cleanRelativePath(renderTemplate(settings.nameTemplate, ctx, DEFAULT_SETTINGS.nameTemplate));

  // nameTemplate 里可能带了斜杠 → 前半段并入目录
  const parts = name.split('/');
  const base = parts.pop() || ('x_' + ctx.id);
  if (parts.length) dir = cleanRelativePath([dir, ...parts].join('/'));

  let baseName = base;
  if (ext) {
    const lower = baseName.toLowerCase();
    if (!lower.endsWith('.' + ext)) baseName += '.' + ext;
  }
  const full = [dir, baseName].filter(Boolean).join('/');
  // 兜底总长度
  return full.length > 240 ? full.slice(-240).replace(/^[^/]*\//, '') : full;
}

/* ------------------------------------------------------------------ */
/* 设置                                                                */
/* ------------------------------------------------------------------ */

async function getSettings() {
  try {
    const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    return { ...DEFAULT_SETTINGS, ...s };
  } catch (_) {
    return { ...DEFAULT_SETTINGS };
  }
}

/* ------------------------------------------------------------------ */
/* 记录                                                                */
/* ------------------------------------------------------------------ */

async function pushRecent(entry) {
  try {
    const cur = (await chrome.storage.local.get(RECENT_KEY))[RECENT_KEY] || [];
    cur.unshift(entry);
    await chrome.storage.local.set({ [RECENT_KEY]: cur.slice(0, RECENT_MAX) });
  } catch (_) { /* noop */ }
}

/* ------------------------------------------------------------------ */
/* offscreen                                                           */
/* ------------------------------------------------------------------ */

let offscreenReady = null;

async function ensureOffscreen() {
  if (offscreenReady) return offscreenReady;
  offscreenReady = (async () => {
    const has = await chrome.offscreen.hasDocument();
    if (!has) {
      await chrome.offscreen.createDocument({
        url: 'src/offscreen/offscreen.html',
        reasons: ['BLOBS'],
        justification: '合并 HLS 分片为可播放文件，并在「指定文件夹」模式下把文件写入本地目录',
      });
    }
  })();
  try {
    await offscreenReady;
  } catch (e) {
    offscreenReady = null;
    throw e;
  }
  return undefined;
}

async function runOffscreen(task) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ type: 'XVD/OFFSCREEN', task });
  if (!res) throw new Error('offscreen 无响应');
  if (!res.ok) throw new Error(res.error || 'offscreen 处理失败');
  return res;
}

/* ------------------------------------------------------------------ */
/* 下载执行                                                            */
/* ------------------------------------------------------------------ */

async function downloadViaApi(url, filename, saveAs) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download(
      {
        url,
        filename,
        saveAs: !!saveAs,
        conflictAction: 'uniquify',
      },
      (downloadId) => {
        const err = chrome.runtime.lastError;
        if (err) { reject(new Error(err.message)); return; }
        if (!downloadId) { reject(new Error('未能创建下载任务')); return; }
        resolve(downloadId);
      }
    );
  });
}

async function downloadViaDownloadsApi(payload, meta, settings, kind, mode) {
  if (kind === 'hls') {
    const baseName = buildFilename(meta, null, settings, mode);
    const res = await runOffscreen({
      action: 'mergeHls',
      url: payload.url,
      baseName,
      targetHeight: payload.targetHeight || 0,
      saveAs: !!settings.askWhereToSave,
    });
    return { mode: 'downloads', path: res.path, ext: res.ext, downloadId: res.downloadId, quality: 'm3u8' };
  }
  const filename = buildFilename(meta, 'mp4', settings, mode);
  const downloadId = await downloadViaApi(payload.url, filename, settings.askWhereToSave);
  return { mode: 'downloads', path: filename, ext: 'mp4', downloadId, quality: payload.qualityLabel || '' };
}

async function handleDownload(payload) {
  if (!payload || !payload.url) throw new Error('缺少下载地址');
  const settings = await getSettings();
  const meta = payload.meta || {};
  const kind = payload.kind || 'mp4';
  // single = 手动点击单条（进公共目录）；batch = 批量面板（按账号分目录）
  const mode = payload.mode === 'batch' ? 'batch' : 'single';
  const startedAt = Date.now();
  let fallbackError = null;

  if (settings.saveMode === 'folder') {
    // 直写用户指定文件夹（失败自动回退到 Chrome 下载目录）
    try {
      const baseName = buildFilename(meta, null, settings, mode);
      const res = await runOffscreen({
        action: 'saveToFolder',
        url: payload.url,
        kind,
        baseName,
        targetHeight: payload.targetHeight || 0,
        meta,
      });
      await pushRecent({
        id: meta.id || '',
        screenName: meta.screenName || '',
        kind,
        mode: 'folder',
        path: res.path || baseName,
        ext: res.ext || 'mp4',
        quality: payload.qualityLabel || '',
        state: 'complete',
        ts: startedAt,
      });
      return { ok: true, mode: 'folder', path: res.path, downloadId: null };
    } catch (e) {
      fallbackError = String((e && e.message) || e);
      console.warn('[XVD] 指定文件夹模式失败，回退到下载目录：', fallbackError);
    }
  }

  const r = await downloadViaDownloadsApi(payload, meta, settings, kind, mode);
  await pushRecent({
    id: meta.id || '',
    screenName: meta.screenName || '',
    kind,
    mode: r.mode,
    path: r.path,
    ext: r.ext,
    quality: r.quality,
    downloadId: r.downloadId,
    fallbackError,
    ts: startedAt,
  });
  return { ok: true, mode: r.mode, path: r.path, ext: r.ext, downloadId: r.downloadId, fallbackError };
}

/* ------------------------------------------------------------------ */
/* 消息处理                                                            */
/* ------------------------------------------------------------------ */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'XVD/DOWNLOAD') {
    handleDownload(msg.payload)
      .then((r) => sendResponse(r))
      .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
    return true;
  }

  if (msg.type === 'XVD/OPEN_OPTIONS') {
    chrome.runtime.openOptionsPage()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'XVD/GET_RECENT') {
    chrome.storage.local.get(RECENT_KEY)
      .then((o) => sendResponse({ ok: true, items: o[RECENT_KEY] || [] }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'XVD/CLEAR_RECENT') {
    chrome.storage.local.set({ [RECENT_KEY]: [] })
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }

  if (msg.type === 'XVD/PING') {
    sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
    return false;
  }

  if (msg.type === 'XVD/PREVIEW') {
    try {
      const settings = { ...DEFAULT_SETTINGS, ...(msg.settings || {}) };
      const sample = {
        id: '1840000000000000000',
        screenName: 'elonmusk',
        author: 'Elon Musk',
        createdAt: new Date().toISOString(),
        text: '这条推文里有一段视频 Some video caption',
        type: 'video',
        index: '01',
      };
      const withExt = buildFilename(sample, 'mp4', settings, 'single');
      const noExt = buildFilename(sample, null, settings, 'batch');
      sendResponse({ ok: true, withExt, noExt, singleExt: withExt, batchExt: buildFilename(sample, 'mp4', settings, 'batch') });
    } catch (e) {
      sendResponse({ ok: false, error: String(e) });
    }
    return false;
  }

  return false;
});

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage().catch(() => {});
  }
});

// 下载完成/失败时补一条状态，方便 popup 关联
chrome.downloads.onChanged.addListener((delta) => {
  if (!delta || !delta.state) return;
  const state = delta.state.current;
  if (state !== 'complete' && state !== 'interrupted') return;
  chrome.storage.local.get(RECENT_KEY).then((o) => {
    const list = o[RECENT_KEY] || [];
    let changed = false;
    for (const it of list) {
      if (it.downloadId === delta.id && it.state !== state) { it.state = state; changed = true; break; }
    }
    if (changed) chrome.storage.local.set({ [RECENT_KEY]: list }).catch(() => {});
  }).catch(() => {});
});
