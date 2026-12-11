/* =============================================================================
 * XVD · offscreen.js
 * -----------------------------------------------------------------------------
 * 两件事：
 *   1. mergeHls   —— 拉 playlist → 选清晰度 → 并发下载分片 → 拼接 → blob 下载
 *   2. saveToFolder —— 用 File System Access 句柄把文件直接写进用户选的文件夹
 * ========================================================================== */
'use strict';

/* ---------------------------------------------------------------- */
/* IndexedDB kv（与 options 页共用同名库）                            */
/* ---------------------------------------------------------------- */
const DB_NAME = 'xvd';
const DB_STORE = 'kv';
const DIR_KEY = 'dirHandle';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function kvGet(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readonly');
    const req = tx.objectStore(DB_STORE).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function kvSet(key, value) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ---------------------------------------------------------------- */
/* 小工具                                                            */
/* ---------------------------------------------------------------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchText(url) {
  const res = await fetch(url, { credentials: 'include' });
  if (!res.ok) throw new Error('请求 playlist 失败: HTTP ' + res.status);
  return res.text();
}

function parseAttrs(line) {
  const out = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g;
  let m;
  const body = line.replace(/^#EXT-X-[A-Z0-9-]+:/i, '');
  while ((m = re.exec(body))) {
    out[m[1]] = m[3] !== undefined ? m[3] : m[2];
  }
  return out;
}

/** 从 master playlist 里挑一个变体 */
function pickVariant(playlistText, baseUrl) {
  const lines = playlistText.split(/\r?\n/);
  if (!/#EXT-X-STREAM-INF/i.test(playlistText)) return null;
  const variants = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!/^#EXT-X-STREAM-INF/i.test(line)) continue;
    const attrs = parseAttrs(line);
    let uri = '';
    for (let j = i + 1; j < lines.length; j++) {
      const cand = lines[j].trim();
      if (!cand) continue;
      if (cand.startsWith('#')) continue;
      uri = cand;
      break;
    }
    if (!uri) continue;
    let height = 0;
    if (attrs.RESOLUTION) {
      const mm = /(\d+)x(\d+)/.exec(attrs.RESOLUTION);
      if (mm) height = parseInt(mm[2], 10);
    }
    variants.push({
      url: new URL(uri, baseUrl).href,
      bandwidth: parseInt(attrs.BANDWIDTH || '0', 10) || 0,
      height,
    });
  }
  if (!variants.length) return null;
  return variants;
}

function chooseVariant(variants, targetHeight) {
  if (!targetHeight) {
    return variants.slice().sort((a, b) => b.bandwidth - a.bandwidth)[0];
  }
  let best = variants[0];
  let bestScore = Infinity;
  for (const v of variants) {
    const h = v.height || 0;
    if (!h) continue;
    const score = Math.abs(h - targetHeight);
    if (score < bestScore) { bestScore = score; best = v; }
  }
  return best;
}

/** 解析 media playlist */
function parseMediaPlaylist(text, baseUrl) {
  const lines = text.split(/\r?\n/);
  const segments = [];
  let initUri = '';
  let keyInfo = null;
  let seq = 0;
  let encrypted = false;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;

    if (/^#EXT-X-MAP:/i.test(line)) {
      const attrs = parseAttrs(line);
      if (attrs.URI) initUri = new URL(attrs.URI, baseUrl).href;
      continue;
    }
    if (/^#EXT-X-KEY:/i.test(line)) {
      const attrs = parseAttrs(line);
      if (attrs.METHOD && attrs.METHOD.toUpperCase() !== 'NONE') {
        encrypted = true;
        keyInfo = { method: attrs.METHOD.toUpperCase(), uri: attrs.URI, iv: attrs.IV || '' };
      } else {
        encrypted = false;
        keyInfo = null;
      }
      continue;
    }
    if (/^#EXT-X-MEDIA-SEQUENCE:/i.test(line)) {
      const v = parseInt(line.split(':')[1], 10);
      if (!isNaN(v)) seq = v;
      continue;
    }
    if (line.startsWith('#')) continue;
    segments.push(new URL(line, baseUrl).href);
  }

  return { segments, initUri, encrypted, keyInfo, startSeq: seq };
}

function hexToBytes(hex) {
  const clean = String(hex || '').replace(/^0x/i, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
  return out;
}

function seqToIv(seq) {
  const iv = new Uint8Array(16);
  let n = seq;
  for (let i = 15; i >= 0 && n > 0; i--) {
    iv[i] = n & 0xff;
    n = Math.floor(n / 256);
  }
  return iv;
}

async function decryptAes128(buf, keyBytes, ivBytes) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'AES-CBC' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivBytes }, key, buf);
  return new Uint8Array(plain);
}

/** 并发抓取分片，保持顺序 */
async function fetchSegments(urls, concurrency, onProgress, ctx) {
  const out = new Array(urls.length);
  let cursor = 0;
  let done = 0;

  const workers = [];
  for (let w = 0; w < concurrency; w++) {
    workers.push((async () => {
      while (true) {
        const i = cursor++;
        if (i >= urls.length) return;
        const res = await fetch(urls[i], { credentials: 'include' });
        if (!res.ok) throw new Error('分片 ' + (i + 1) + '/' + urls.length + ' 下载失败 HTTP ' + res.status);
        let bytes = new Uint8Array(await res.arrayBuffer());
        if (ctx && ctx.keyBytes) {
          const iv = ctx.ivBytes ? ctx.ivBytes : seqToIv(ctx.startSeq + i);
          bytes = await decryptAes128(bytes, ctx.keyBytes, iv);
        }
        out[i] = bytes;
        done++;
        if (onProgress && (done % 5 === 0 || done === urls.length)) {
          onProgress(done, urls.length);
        }
      }
    })());
  }
  await Promise.all(workers);
  return out;
}

/** 完整解析 + 合并，返回 { blob, ext } */
async function buildHlsBlob(playlistUrl, targetHeight) {
  const masterText = await fetchText(playlistUrl);

  let mediaUrl = playlistUrl;
  let mediaText = masterText;

  const variants = pickVariant(masterText, playlistUrl);
  if (variants && variants.length) {
    const chosen = chooseVariant(variants, targetHeight);
    mediaUrl = chosen.url;
    mediaText = await fetchText(mediaUrl);
  }

  const info = parseMediaPlaylist(mediaText, mediaUrl);
  if (!info.segments.length) throw new Error('playlist 里没有分片，可能不是媒体列表');

  let decryptCtx = null;
  if (info.encrypted) {
    if (info.keyInfo.method !== 'AES-128' || !info.keyInfo.uri) {
      throw new Error('不支持的 HLS 加密方式: ' + info.keyInfo.method);
    }
    const keyUrl = new URL(info.keyInfo.uri, mediaUrl).href;
    const keyRes = await fetch(keyUrl, { credentials: 'include' });
    if (!keyRes.ok) throw new Error('拉取解密密钥失败 HTTP ' + keyRes.status);
    const keyBytes = new Uint8Array(await keyRes.arrayBuffer());
    decryptCtx = {
      keyBytes,
      ivBytes: info.keyInfo.iv ? hexToBytes(info.keyInfo.iv) : null,
      startSeq: info.startSeq,
    };
  }

  const parts = [];
  if (info.initUri) {
    const initRes = await fetch(info.initUri, { credentials: 'include' });
    if (!initRes.ok) throw new Error('拉取 init 分片失败 HTTP ' + initRes.status);
    parts.push(new Uint8Array(await initRes.arrayBuffer()));
  }

  const segBytes = await fetchSegments(info.segments, 6, null, decryptCtx);
  for (const b of segBytes) parts.push(b);

  const isFmp4 = !!info.initUri;
  const blob = new Blob(parts, { type: isFmp4 ? 'video/mp4' : 'video/mp2t' });
  return { blob, ext: isFmp4 ? 'mp4' : 'ts', segmentCount: info.segments.length };
}

/* ---------------------------------------------------------------- */
/* 文件夹句柄                                                         */
/* ---------------------------------------------------------------- */
async function getWritableDir() {
  let handle;
  try {
    handle = await kvGet(DIR_KEY);
  } catch (_) {
    return { ok: false, reason: 'nohandle' };
  }
  if (!handle) return { ok: false, reason: 'nohandle' };

  let perm = 'prompt';
  try {
    perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm !== 'granted') {
      // offscreen 文档没有用户手势，只能尝试一次（多数浏览器会直接返回 prompt）
      perm = await handle.requestPermission({ mode: 'readwrite' });
    }
  } catch (_) {
    perm = 'prompt';
  }
  if (perm !== 'granted') return { ok: false, reason: 'needpermission' };
  return { ok: true, handle };
}

async function getDirForPath(rootHandle, dirPath) {
  let dir = rootHandle;
  const segs = String(dirPath || '').split('/').map((s) => s.trim()).filter(Boolean);
  for (const seg of segs) {
    dir = await dir.getDirectoryHandle(seg, { create: true });
  }
  return dir;
}

/* ---------------------------------------------------------------- */
/* 任务实现                                                           */
/* ---------------------------------------------------------------- */
async function taskMergeHls(task) {
  const { blob, ext } = await buildHlsBlob(task.url, task.targetHeight || 0);
  const filename = task.baseName + '.' + ext;
  const blobUrl = URL.createObjectURL(blob);

  const downloadId = await new Promise((resolve, reject) => {
    chrome.downloads.download(
      { url: blobUrl, filename, saveAs: !!task.saveAs, conflictAction: 'uniquify' },
      (id) => {
        const err = chrome.runtime.lastError;
        if (err) { reject(new Error(err.message)); return; }
        resolve(id);
      }
    );
  });

  // blob URL 要撑到下载真正开始，60s 后回收
  setTimeout(() => { try { URL.revokeObjectURL(blobUrl); } catch (_) { /* noop */ } }, 60000);
  return { ok: true, ext, path: filename, downloadId };
}

async function taskSaveToFolder(task) {
  const dirRes = await getWritableDir();
  if (!dirRes.ok) {
    return { ok: false, error: dirRes.reason === 'needpermission'
      ? '文件夹授权已失效：请打开扩展设置页，点一次「重新授权文件夹」'
      : '尚未选择保存文件夹：请打开扩展设置页选择', needPermission: true };
  }

  const slash = task.baseName.lastIndexOf('/');
  const dirPath = slash >= 0 ? task.baseName.slice(0, slash) : '';
  const fileName = slash >= 0 ? task.baseName.slice(slash + 1) : task.baseName;

  const dir = await getDirForPath(dirRes.handle, dirPath);

  if (task.kind === 'hls') {
    const { blob, ext } = await buildHlsBlob(task.url, task.targetHeight || 0);
    const finalName = fileName + '.' + ext;
    const fh = await dir.getFileHandle(finalName, { create: true });
    const w = await fh.createWritable();
    await w.write(blob);
    await w.close();
    return { ok: true, ext, path: (dirPath ? dirPath + '/' : '') + finalName };
  }

  // mp4 直链：流式写入，避免整块占内存
  const res = await fetch(task.url, { credentials: 'include' });
  if (!res.ok) throw new Error('下载视频失败 HTTP ' + res.status);

  const finalName = /\.mp4$/i.test(fileName) ? fileName : fileName + '.mp4';
  const fh = await dir.getFileHandle(finalName, { create: true });
  const w = await fh.createWritable();
  if (res.body && typeof res.body.pipeTo === 'function') {
    await res.body.pipeTo(w);
  } else {
    await w.write(await res.blob());
    await w.close();
  }
  return { ok: true, ext: 'mp4', path: (dirPath ? dirPath + '/' : '') + finalName };
}

/* ---------------------------------------------------------------- */
/* 消息入口                                                           */
/* ---------------------------------------------------------------- */
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'XVD/OFFSCREEN') return false;
  const task = msg.task || {};

  const run = task.action === 'mergeHls' ? taskMergeHls
            : task.action === 'saveToFolder' ? taskSaveToFolder
            : null;

  if (!run) {
    sendResponse({ ok: false, error: '未知 offscreen 任务: ' + task.action });
    return false;
  }

  run(task)
    .then((r) => sendResponse(r))
    .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));

  return true;
});

// 供 options 页查询句柄可用性（避免 options 和 offscreen 各写一套判断）
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'XVD/DIR_STATUS') return false;
  (async () => {
    const r = await getWritableDir();
    sendResponse({ ok: true, granted: r.ok, reason: r.reason || null });
  })().catch((e) => sendResponse({ ok: false, error: String(e) }));
  return true;
});
