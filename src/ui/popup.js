/* =============================================================================
 * XVD · popup.js
 * ========================================================================== */
'use strict';

const $ = (id) => document.getElementById(id);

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

const QUALITY_LABEL = {
  best: '最高画质',
  worst: '最低画质',
  1080: '1080p',
  720: '720p',
  480: '480p',
  360: '360p',
};

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtTime(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '';
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}

async function loadSettings() {
  try {
    const s = await chrome.storage.sync.get(DEFAULT_SETTINGS);
    const cfg = { ...DEFAULT_SETTINGS, ...s };
    $('mode').textContent = cfg.saveMode === 'folder' ? '指定文件夹' : '下载目录 + 子目录';
    $('tpl').textContent = '单 ' + (cfg.singleDirTemplate || '（根目录）') + ' · 批 ' + cfg.dirTemplate + ' / ' + cfg.nameTemplate;
    $('quality').textContent = QUALITY_LABEL[cfg.quality] || cfg.quality;
  } catch (_) { /* noop */ }
}

async function loadRecent() {
  let items = [];
  try {
    const r = await chrome.runtime.sendMessage({ type: 'XVD/GET_RECENT' });
    if (r && r.ok) items = r.items || [];
  } catch (_) { /* noop */ }

  const list = $('list');
  if (!items.length) {
    list.innerHTML = '<div class="empty">暂无记录</div>';
    return;
  }

  list.innerHTML = items.slice(0, 30).map((it) => {
    const badgeClass = it.state === 'interrupted' ? 'err' : (it.mode === 'folder' ? 'folder' : '');
    const badgeText = it.state === 'interrupted' ? '失败' : (it.mode === 'folder' ? '直写' : '下载');
    const title = (it.screenName ? '@' + it.screenName + ' · ' : '') + (it.path || '');
    return '<div class="item">' +
      '<div class="t1"><span class="badge ' + badgeClass + '">' + badgeText + '</span>' + esc(title) + '</div>' +
      '<div class="t2">' + esc(it.ext || '') + (it.quality ? ' · ' + esc(it.quality) : '') + ' · ' + esc(fmtTime(it.ts)) + '</div>' +
      '</div>';
  }).join('');
}

async function boot() {
  $('ver').textContent = 'v' + chrome.runtime.getManifest().version;
  await loadSettings();
  await loadRecent();

  $('openOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  $('openFolder').addEventListener('click', () => {
    try { chrome.downloads.showDefaultFolder(); } catch (_) { /* noop */ }
    window.close();
  });

  $('clear').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'XVD/CLEAR_RECENT' }).catch(() => {});
    await loadRecent();
  });

  // 当前标签是否在 X 上
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = (tabs && tabs[0] && tabs[0].url) || '';
    if (/^https:\/\/(x|twitter)\.com\//.test(url)) {
      $('tip').textContent = '当前页面已识别。视频推文的动作栏里会出现下载按钮；用户主页右下角有「批量下载」。';
    } else {
      $('tip').textContent = '打开 x.com 后，视频推文的动作栏里会出现下载按钮。';
    }
  } catch (_) { /* noop */ }
}

document.addEventListener('DOMContentLoaded', boot, { once: true });
