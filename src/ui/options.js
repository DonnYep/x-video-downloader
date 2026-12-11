/* =============================================================================
 * XVD · options.js
 * ========================================================================== */
'use strict';

const DEFAULT_SETTINGS = {
  dirTemplate: 'X/{screen_name}',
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

const DB_NAME = 'xvd';
const DB_STORE = 'kv';
const DIR_KEY = 'dirHandle';

let settings = { ...DEFAULT_SETTINGS };
let cachedHandle = null;
let saveTimer = 0;

/* ------------------------------ IndexedDB ------------------------------ */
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

async function kvDel(key) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DB_STORE, 'readwrite');
    tx.objectStore(DB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* ------------------------------ 小工具 ------------------------------ */
let toastTimer = 0;
function toast(msg, kind) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.dataset.kind = kind || '';
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
}

const $ = (id) => document.getElementById(id);

/* ------------------------------ 表单绑定 ------------------------------ */
function fillForm() {
  for (const r of document.querySelectorAll('input[name="saveMode"]')) {
    r.checked = r.value === settings.saveMode;
  }
  $('dirTemplate').value = settings.dirTemplate;
  $('singleDirTemplate').value = settings.singleDirTemplate;
  $('nameTemplate').value = settings.nameTemplate;
  $('quality').value = settings.quality;
  $('concurrency').value = settings.concurrency;
  $('autoScrollMax').value = settings.autoScrollMax;
  $('askWhereToSave').checked = !!settings.askWhereToSave;
  $('saveMetadata').checked = !!settings.saveMetadata;
  $('showFab').checked = settings.showFab !== false;
  $('hlsFallback').checked = settings.hlsFallback !== false;
}

function collectForm() {
  const mode = (document.querySelector('input[name="saveMode"]:checked') || {}).value || 'downloads';
  return {
    dirTemplate: $('dirTemplate').value.trim() || DEFAULT_SETTINGS.dirTemplate,
    singleDirTemplate: $('singleDirTemplate').value.trim(),
    nameTemplate: $('nameTemplate').value.trim() || DEFAULT_SETTINGS.nameTemplate,
    quality: $('quality').value,
    saveMode: mode,
    concurrency: Math.max(1, Math.min(8, parseInt($('concurrency').value, 10) || 3)),
    autoScrollMax: Math.max(5, Math.min(400, parseInt($('autoScrollMax').value, 10) || 80)),
    askWhereToSave: $('askWhereToSave').checked,
    saveMetadata: $('saveMetadata').checked,
    showFab: $('showFab').checked,
    hlsFallback: $('hlsFallback').checked,
  };
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    settings = collectForm();
    try {
      await chrome.storage.sync.set(settings);
      updatePreview();
      updateDirBox();
    } catch (e) {
      toast('保存失败：' + e.message, 'err');
    }
  }, 260);
}

async function updatePreview() {
  try {
    const r = await chrome.runtime.sendMessage({ type: 'XVD/PREVIEW', settings: collectForm() });
    const box = $('preview');
    if (!r || !r.ok) { box.textContent = '—'; return; }
    const mode = collectForm().saveMode;
    const root = mode === 'folder'
      ? (cachedHandle ? cachedHandle.name : '（未选择文件夹）')
      : '下载目录';
    const single = (r.singleExt !== undefined ? r.singleExt : r.withExt);
    const batch = (r.batchExt !== undefined ? r.batchExt : r.withExt);
    box.textContent = '单条  ' + root + ' / ' + single + '\n批量  ' + root + ' / ' + batch;
  } catch (_) {
    $('preview').textContent = '—';
  }
}

/* ------------------------------ 文件夹授权 ------------------------------ */
async function refreshHandle() {
  try {
    const h = await kvGet(DIR_KEY);
    cachedHandle = h || null;
  } catch (_) {
    cachedHandle = null;
  }
  updateDirBox();
}

async function updateDirBox() {
  const el = $('dirStatus');
  const mode = collectForm().saveMode;

  if (mode !== 'folder') {
    el.className = 'dir-status';
    el.textContent = '当前模式：Chrome 下载目录（此区域仅「指定文件夹」模式使用）';
    return;
  }

  if (!cachedHandle) {
    el.className = 'dir-status warn';
    el.textContent = '尚未选择文件夹 —— 下载会回退到 Chrome 默认下载目录。';
    return;
  }

  let perm = 'prompt';
  try {
    perm = await cachedHandle.queryPermission({ mode: 'readwrite' });
  } catch (_) { perm = 'prompt'; }

  if (perm === 'granted') {
    el.className = 'dir-status ok';
    el.textContent = '✓ 已授权：' + cachedHandle.name + '（下载将直接写入该文件夹）';
  } else {
    el.className = 'dir-status warn';
    el.textContent = '⚠ 文件夹已选：' + cachedHandle.name + '，但授权已失效，请点「重新授权」。';
  }
}

async function pickFolder() {
  if (!window.showDirectoryPicker) {
    toast('当前浏览器不支持文件夹访问 API（需 Chrome 86+）', 'err');
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite', id: 'xvd-save-dir' });
    if (!handle) return;
    await kvSet(DIR_KEY, handle);
    cachedHandle = handle;
    // 顺手切到 folder 模式
    const radio = document.querySelector('input[name="saveMode"][value="folder"]');
    if (radio) radio.checked = true;
    scheduleSave();
    await updateDirBox();
    toast('已选择：' + handle.name, 'ok');
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    toast('选择失败：' + (e.message || e), 'err');
  }
}

async function reauthFolder() {
  if (!cachedHandle) { toast('请先选择文件夹', 'err'); return; }
  try {
    const perm = await cachedHandle.requestPermission({ mode: 'readwrite' });
    await updateDirBox();
    toast(perm === 'granted' ? '授权成功' : '授权被拒绝', perm === 'granted' ? 'ok' : 'err');
  } catch (e) {
    toast('授权失败：' + (e.message || e), 'err');
  }
}

async function clearFolder() {
  await kvDel(DIR_KEY);
  cachedHandle = null;
  await updateDirBox();
  toast('已清除文件夹选择', 'ok');
}

/* ------------------------------ 按钮 ------------------------------ */
function wireButtons() {
  $('pickDir').addEventListener('click', pickFolder);
  $('reauthDir').addEventListener('click', reauthFolder);
  $('clearDir').addEventListener('click', clearFolder);

  $('openDownloadFolder').addEventListener('click', () => {
    try { chrome.downloads.showDefaultFolder(); }
    catch (e) { toast('打开失败：' + e.message, 'err'); }
  });

  $('openChromeDownloads').addEventListener('click', async () => {
    try { await chrome.tabs.create({ url: 'chrome://downloads/' }); }
    catch (_) { toast('请手动在地址栏输入 chrome://downloads', 'err'); }
  });

  $('openChromeSettings').addEventListener('click', async () => {
    try { await chrome.tabs.create({ url: 'chrome://settings/downloads' }); }
    catch (_) { toast('请手动在地址栏输入 chrome://settings/downloads', 'err'); }
  });

  $('clearRecent').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'XVD/CLEAR_RECENT' }).catch(() => {});
    toast('下载记录已清空', 'ok');
  });

  $('resetAll').addEventListener('click', async () => {
    if (!confirm('把所有设置恢复为默认值？（不影响已选择的文件夹）')) return;
    await chrome.storage.sync.clear();
    settings = { ...DEFAULT_SETTINGS };
    fillForm();
    await chrome.storage.sync.set(settings);
    await updatePreview();
    await updateDirBox();
    toast('已恢复默认', 'ok');
  });

  // 表单变更
  const form = document.querySelector('main');
  form.addEventListener('input', scheduleSave);
  form.addEventListener('change', scheduleSave);
}

/* ------------------------------ 启动 ------------------------------ */
async function boot() {
  try {
    const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    settings = { ...DEFAULT_SETTINGS, ...s };
  } catch (_) { /* noop */ }

  fillForm();
  wireButtons();
  await refreshHandle();
  await updatePreview();

  $('ver').textContent = 'v' + chrome.runtime.getManifest().version;

  const hint = [];
  hint.push('浏览器：' + (navigator.userAgent.match(/Chrome\/(\d+)/) || ['', '?'])[1] + '.x');
  if (!window.showDirectoryPicker) hint.push('⚠ 该浏览器不支持文件夹访问 API，只能用「下载目录 + 子文件夹」模式。');
  $('envHint').textContent = hint.join(' · ');
}

document.addEventListener('DOMContentLoaded', boot, { once: true });
