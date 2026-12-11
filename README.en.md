<div align="center">

<img src="icons/icon128.png" width="88" height="88" alt="Xinhu · X Video Downloader" />

# Xinhu · X Video Downloader

**Injects a download button into the X (Twitter) tweet action bar · batch-grab a user's entire video library**

[![Version][badge-version]][releases]
[![License][badge-license]](LICENSE)
[![Chrome][badge-chrome]][releases]
[![Manifest V3][badge-manifest]](manifest.json)
[![Stars][badge-stars]][repo]

[简体中文](README.md) ｜ **English**

</div>

---

![Download button at the far right of the action bar](docs/screenshot-in-action.png)

> That **⤓** at the far right of the action bar is the download button, right next to the share icon. It is a clone of X's own "Share" button with the icon swapped out — same size, same color, same circular hover highlight. It doesn't look bolted on.

## Table of Contents

- [Features](#features)
- [Install](#install)
- [Usage](#usage)
- [Save Paths](#save-paths)
- [How It Works](#how-it-works)
- [Known Limitations](#known-limitations)
- [Troubleshooting](#troubleshooting)
- [Project Structure](#project-structure)
- [Privacy](#privacy)
- [License](#license)

## Features

| Capability | Detail |
| :--- | :--- |
| 🔍 **Auto-detect** | Scans `[role="article"]`; injects a button only when the tweet's own media area contains a `<video>` |
| ⤓ **Native styling** | Clones X's share button and swaps the icon — size, color and hover match the official one exactly |
| 🎚 **Quality picker** | Downloads at your configured quality by default; `Shift+click` or right-click opens 1080p / 720p / 480p |
| 📦 **Batch by user** | "Batch download" at the bottom-right of a profile page; paginates the API for the full set, then downloads concurrently |
| 📁 **Configurable paths** | Two independent templates: single downloads go to a shared folder, batch downloads are split per account |
| 🧩 **HLS fallback** | Videos that only offer m3u8 get their segments parsed, fetched in parallel and stitched locally |

## Install

**Requires Chrome 116+** (uses `chrome.offscreen` and a MAIN-world content script).

1. Download `x-video-downloader-v1.2.1.zip` from the [latest release][releases] and unzip it
2. Open `chrome://extensions/` and enable **Developer mode** (top right)
3. Click **Load unpacked** and select the unzipped folder
4. Reload any open x.com tab

> The options page opens automatically on first install.

## Usage

### Single video

Tweets with video get a **⤓** at the far right of the action bar:

| Action | Result |
| :--- | :--- |
| Click | Downloads at the quality configured in settings |
| `Shift` + click / right-click | Opens the quality menu (each resolution + copy direct link) |

### Batch download a user

1. Open the profile (e.g. `x.com/elonmusk`)
2. Click the blue **Batch download** button at the bottom right
3. The panel tries to paginate the API automatically; you can also click "Fetch all videos" manually
4. Select items → pick a quality → **Start download**

The two fetch buttons do different things:

| Button | Approach | When to use |
| :--- | :--- | :--- |
| **Fetch all videos** | Calls `UserVideoTimeline` GraphQL, paginating by cursor | Default; fast and complete |
| **Scroll harvest** | Switches to the "Videos" tab and scrolls programmatically, collecting as it goes | Fallback when the API path fails |

## Save Paths

A Chrome extension **cannot** write to arbitrary absolute paths, so there are two approaches that actually work.

### Mode A: Downloads folder + subfolder (default)

Files land in `Chrome download folder / <dir template> / <name template>.mp4`, managed by Chrome's downloader (visible, pausable and resumable in `chrome://downloads`).

**Two independent directory templates:**

| Scenario | Setting | Default | Example output |
| :--- | :--- | :--- | :--- |
| Clicking the button in a tweet (single) | `singleDirTemplate` | `X` | `Downloads/X/2026-12-11_2131066953557275037.mp4` |
| "Start download" in the batch panel | `dirTemplate` | `X/{screen_name}` | `Downloads/X/chenhunxian26/2026-12-11_2131066953557275037.mp4` |

In other words: **a manual click is not split per account** — every single download lands in one shared folder. Only batch grabbing a user creates an account subfolder. The single ⤓ inside the panel also counts as "single".

Leave the single template **empty** to write directly into the download root (no `X/`).

<details>
<summary><b>Template placeholders</b></summary>

| Placeholder | Meaning | Example |
| :--- | :--- | :--- |
| `{screen_name}` | Author @handle | `elonmusk` |
| `{author}` | Author display name | `Elon Musk` |
| `{id}` | Tweet ID | `2131301200020848782` |
| `{date}` | Tweet date | `2026-12-11` |
| `{datetime}` | To the second | `2026-12-11_18-20-30` |
| `{year}` `{month}` `{day}` | Split parts | `2026` `12` `11` |
| `{type}` | `video` / `gif` | `video` |
| `{text}` | Caption excerpt (40 chars) | `Billy a Neuralink participant` |
| `{index}` | Batch index | `01` |

Illegal characters (`\ / : * ? " < > |`), Windows reserved names (`CON`/`PRN`/`AUX`…) and `..` traversal are all sanitized; the whole path is capped at 240 characters.

</details>

### Mode B: Pick a folder (any drive)

Options page → "Pick a folder" → "Select folder". Downloads then **bypass Chrome's downloader** and are written straight into that directory via File System Access (`res.body.pipeTo()`, so large files don't sit in memory).

- Permission may expire after a browser restart → click "Re-authorize" once in the options page
- When permission is lost it **falls back automatically** to Mode A and records `fallbackError`, so you never lose a file
- The directory handle lives in the browser's IndexedDB and is never uploaded anywhere

## How It Works

The current X frontend has **removed every `data-testid`** and moved its API domain. The structure below was confirmed by capturing real traffic:

```text
Endpoint        https://api.x.com/graphql/<queryId>/<operationName>
Media timeline  UserVideoTimeline      vars { screenName, count, cursor, __relay_internal__pv__* }
Originals       UserOriginalsTimeline  same shape
```

The tweet object (new shape — quite different from the old one):

```jsonc
{
  "id": "VHdlZXQ6MjEzMDQzODQxODU0NzA2ODk2Ng==",   // base64("Tweet:2130438418547068966")
  "details": { "full_text": "...", "created_at_ms": 1796771075000 },
  "counts": { "reply_count": 559, "retweet_count": 2008, "favorite_count": 13726 },
  "legacy": { "lang": "en", "possibly_sensitive": false },   // that's all that's left
  "media_entities2": [                                        // media lives here, not legacy.extended_entities
    { "type": "video", "media_url_https": "...", "video_info": {
        "duration_millis": 339589,
        "variants": [
          { "content_type": "application/x-mpegURL", "url": ".../pl/xxx.m3u8?tag=29" },
          { "bitrate": 10368000, "content_type": "video/mp4",
            "url": "https://video.twimg.com/amplify_video/<id>/vid/avc1/1920x1080/xxx.mp4?tag=29" }
        ] } }
  ]
}
```

**The tweet root has two shapes** (this was the v1.1.1 bug: detail pages never got a button):

| Context | Structure |
| :--- | :--- |
| Timeline / list | `<div role="article"> … <article> … </div>` |
| Main tweet on a detail page | bare `<article class="flex flex-col gap-1">`, **without** `role="article"` |

Hence the dual selector:

```js
el.closest('[role="article"]') || el.closest('article')   // prefer role, fall back to tag
```

An `<article>` that is wrapped by a `role="article"` is attributed to the outer element, so the same tweet is never injected twice.

There are three layers:

1. **`src/content/injected.js`** (MAIN world, `document_start`)
   Hooks `window.fetch` in page context, clones every `/graphql/` response on the side, recursively extracts tweets and `video_info.variants`, and caches them in a `Map`. It also learns the **queryId / base / variables template / request headers** of each request (including `x-client-transaction-id` and `x-csrf-token`) for later active pagination.
2. **`src/content/content.js`** (ISOLATED world)
   Scans tweet roots with the dual selector, locates the action bar via `data-engagement-action` (language-independent), and injects a cloned share button. The panel, quality menu and toasts all live in Shadow DOM with `adoptedStyleSheets`, so they neither pollute X's styles nor get blocked by its CSP.
3. **`src/background.js` + `src/offscreen`**
   Path template rendering, the download queue and history. m3u8 parsing/merging (including fMP4 via `EXT-X-MAP` and AES-128 segments) and File System Access writes happen in an offscreen document, since a service worker has no DOM.

**Quality detection**: portrait videos (e.g. `1080x1350`) are measured by their **shorter side**, so they show as `1080p`, not `1350p`.

## Known Limitations

- **Only what your logged-in account can see.** Protected accounts, deleted tweets and geo-restricted videos are out of reach.
- **`queryId`s rotate with X deployments.** The extension prefers the real queryId captured at runtime; built-in values are only a fallback. When both fail, use "Scroll harvest".
- **Batch grabbing relies on GraphQL pagination** and X has rate limiting. Pages are spaced 300ms apart by default; a concurrency of 2–4 is recommended. Grabbing thousands at once may get you temporarily throttled.
- **`.ts` output from m3u8 merging** cannot always be dragged into a player (it's a TS container). Play it with PotPlayer / VLC, or convert with ffmpeg; segments with `EXT-X-MAP` are stitched into a valid `.mp4` directly.
- **Chrome's downloader** may prompt when many files are downloaded from one site in a short window. That is normal.

## Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| No button appears | ① Reload the page; ② confirm the tweet really has a `<video>` (plain images or link cards don't count); ③ check the DevTools console for XVD errors; ④ if X changed again, check whether `data-engagement-action` still exists and adjust `findActionRow` in `content.js` |
| "Couldn't get this tweet's data" | The parentheses carry the reason (`no-tweetdetail-query` / `request-failed` / `not-parsed`). Scroll a bit so X loads more, or reload; `request-failed` usually means an expired queryId |
| "Fetch all videos" returns `HTTP 400/403` | Switch to the "Videos" tab once so the extension can relearn the real request, then retry; otherwise use "Scroll harvest" |
| "Scroll harvest" doesn't scroll | Make sure you're on the "Videos" tab; raise "max scroll rounds" in settings |
| "Folder permission expired" | Click "Re-authorize" once in the options page |
| The file downloads as `.ts` | Play it with VLC/PotPlayer, or `ffmpeg -i in.ts -c copy out.mp4` |

## Project Structure

```text
x-video-downloader/
├── manifest.json                 MV3 manifest (dual-world content scripts)
├── icons/                        16/32/48/128/256 icons
├── docs/                         screenshots
└── src/
    ├── background.js             SW: path templates, download queue, HLS/direct-write dispatch, history
    ├── content/
    │   ├── injected.js           MAIN world: fetch hook, tweet/direct-link parsing, active pagination
    │   ├── content.js            ISOLATED: button injection, quality menu, batch panel
    │   └── content.css           button state colors + floating entry
    ├── offscreen/
    │   ├── offscreen.html
    │   └── offscreen.js          m3u8 merging, File System Access writes
    └── ui/
        ├── options.html/css/js   options page
        └── popup.html/css/js     toolbar popup
```

## Privacy

- Everything runs locally; there are **no outbound requests** beyond the ones x.com itself makes while you browse
- No credentials are collected, uploaded or stored; `x-csrf-token` is only held in memory to reuse the existing page session
- Settings live in `chrome.storage.sync`, download history in `chrome.storage.local`, and the folder handle in the browser's IndexedDB

## License

[MIT](LICENSE) © 2026 Xinhu

Free to use, modify, distribute and sell, as long as the copyright notice is retained.

This project is for backing up content you are entitled to view. It does not proxy, crack DRM, or bypass paywalls.

---

<details>
<summary><b>Keywords</b></summary>

**English**: x video downloader · twitter video downloader · tweet video downloader · twitter video saver · x video saver · download twitter video · download x video · save twitter video · chrome extension · chrome extension mv3 · manifest v3 · browser extension · video downloader extension · batch video downloader · bulk twitter download · m3u8 downloader · hls downloader · twitter api · graphql · video scraping

**中文**：X 视频下载器 · 推特视频下载 · 推特视频保存 · X 视频解析 · 推文视频下载 · 推特批量下载 · X 批量下载 · 推特视频搬运 · 无水印视频下载 · Chrome 视频下载插件 · MV3 扩展 · m3u8 合并下载

**Stack**: Chrome Extension MV3 · JavaScript · Shadow DOM · adoptedStyleSheets · File System Access API · chrome.downloads · chrome.offscreen · GraphQL · HLS / fMP4 · AES-128

</details>

<!-- Badges -->
[repo]: https://github.com/DonnYep/x-video-downloader
[releases]: https://github.com/DonnYep/x-video-downloader/releases
[badge-version]: https://img.shields.io/badge/version-1.2.1-blue?style=flat-square
[badge-license]: https://img.shields.io/github/license/DonnYep/x-video-downloader?style=flat-square&color=green
[badge-chrome]: https://img.shields.io/badge/Chrome-116%2B-yellow?style=flat-square&logo=googlechrome&logoColor=white
[badge-manifest]: https://img.shields.io/badge/Manifest-V3-orange?style=flat-square
[badge-stars]: https://img.shields.io/github/stars/DonnYep/x-video-downloader?style=flat-square&logo=github
