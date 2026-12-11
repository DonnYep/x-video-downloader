<div align="center">

<img src="icons/icon128.png" width="88" height="88" alt="信湖 · X 视频下载器" />

# 信湖 · X 视频下载器

**在 X (Twitter) 的推文操作栏注入下载按钮 · 支持按用户批量抓取视频**

[![Version][badge-version]][releases]
[![License][badge-license]](LICENSE)
[![Chrome][badge-chrome]][releases]
[![Manifest V3][badge-manifest]](manifest.json)
[![Stars][badge-stars]][repo]

**简体中文** ｜ [English](README.en.md)

</div>

---

![操作栏最右侧的下载按钮](docs/screenshot-in-action.png)

> 操作栏最右边那个 **⤓** 就是下载按钮，紧挨分享图标。它是克隆 X 自己的「分享」按钮后替换图标得到的 —— 尺寸、配色、hover 圆形高亮全都是原生的，看不出是外挂上去的。

## 目录

- [特性](#特性)
- [安装](#安装)
- [使用](#使用)
- [保存路径](#保存路径)
- [工作原理](#工作原理)
- [已知限制](#已知限制)
- [排错](#排错)
- [项目结构](#项目结构)
- [隐私](#隐私)
- [许可](#许可)

## 特性

| 能力 | 说明 |
| :--- | :--- |
| 🔍 **自动识别** | 扫 `[role="article"]`，只要推文自己的媒体区里有 `<video>` 就注入按钮 |
| ⤓ **原生样式** | 克隆 X 的分享按钮再换图标，尺寸 / 配色 / hover 与官方零偏差 |
| 🎚 **画质可选** | 默认按设置下载；`Shift+点击` 或右键弹出 1080p / 720p / 480p 各档 |
| 📦 **按用户批量** | 用户主页右下角「批量下载」，接口分页抓全量，勾选后并发下载 |
| 📁 **路径可配** | 两套独立模板：单条走公共目录，批量按账号分子目录 |
| 🧩 **HLS 兜底** | 只有 m3u8 的视频，自动解析分片、并行下载、拼成本地文件 |

## 安装

**需要 Chrome 116+**（用到 `chrome.offscreen` 与 MAIN world content script）。

1. 下载 [最新 Release][releases] 里的 `x-video-downloader-v1.2.1.zip` 并解压
2. 打开 `chrome://extensions/`，右上角开启 **开发者模式**
3. 点 **加载已解压的扩展程序**，选择解压出来的目录
4. 刷新已打开的 x.com 页面

> 首次安装会自动打开设置页。

## 使用

### 单条下载

带视频的推文，操作栏最右侧会多一个 **⤓**：

| 操作 | 效果 |
| :--- | :--- |
| 单击 | 按设置里的画质直接下载 |
| `Shift` + 单击 / 右键 | 弹出画质菜单（各分辨率 + 复制直链） |

### 按用户批量下载

1. 打开该用户主页（如 `x.com/elonmusk`）
2. 点右下角蓝色 **批量下载**
3. 面板会自动尝试从接口分页抓取，也可手动点「抓取全部视频」
4. 勾选条目 → 选画质 → **开始下载**

面板里两个抓取按钮的分工：

| 按钮 | 做法 | 适用 |
| :--- | :--- | :--- |
| **抓取全部视频** | 调 `UserVideoTimeline` GraphQL 按 cursor 分页 | 默认，快且全 |
| **滚动采集** | 自动切到「视频」标签并程序化滚动，边滚边收 | 接口不通时的兜底 |

## 保存路径

Chrome 扩展**无法**直接写任意绝对路径，所以给了两条真实可用的路。

### 模式 A：下载目录 + 子目录（默认）

文件落到 `Chrome 默认下载目录 / <子目录模板> / <文件名模板>.mp4`，由 Chrome 下载器托管（`chrome://downloads` 里可看进度、暂停、重下）。

**两套目录模板，各管各的：**

| 场景 | 设置项 | 默认值 | 产物示例 |
| :--- | :--- | :--- | :--- |
| 推文动作栏点一下（单条） | `singleDirTemplate` | `X` | `下载目录/X/2026-12-11_2131066953557275037.mp4` |
| 批量面板「开始下载」 | `dirTemplate` | `X/{screen_name}` | `下载目录/X/chenhunxian26/2026-12-11_2131066953557275037.mp4` |

也就是说：**手动点的那一下不按账号分目录**，所有单条都落在同一个公共目录；只有批量抓某个用户时才建账号子目录。面板里的单个 ⤓ 也算「单条」。

单条模板**留空**则直接落在下载根目录（不建 `X/`）。

<details>
<summary><b>模板占位符</b></summary>

| 占位符 | 含义 | 示例 |
| :--- | :--- | :--- |
| `{screen_name}` | 作者 @ 名 | `elonmusk` |
| `{author}` | 作者显示名 | `Elon Musk` |
| `{id}` | 推文 ID | `2131301200020848782` |
| `{date}` | 推文日期 | `2026-12-11` |
| `{datetime}` | 精确到秒 | `2026-12-11_18-20-30` |
| `{year}` `{month}` `{day}` | 拆分 | `2026` `12` `11` |
| `{type}` | `video` / `gif` | `video` |
| `{text}` | 文案摘要（40 字） | `Billy a Neuralink participant` |
| `{index}` | 批次序号 | `01` |

非法字符（`\ / : * ? " < > |`）、Windows 保留名（`CON`/`PRN`/`AUX`…）、`..` 路径穿越都会被清洗；整条路径限制 240 字符内。

</details>

### 模式 B：指定一个文件夹（任意盘符）

设置页 → 「指定一个文件夹」→ 「选择文件夹」。之后下载**绕过 Chrome 下载器**，由扩展用 File System Access 把字节流写进你选的目录（`res.body.pipeTo()`，大文件不吃内存）。

- 浏览器重启后授权可能失效 → 回设置页点一次「重新授权」
- 授权失效时**自动回退**到模式 A，并在下载记录里标记 `fallbackError`，不会丢文件
- 目录句柄存在浏览器 IndexedDB，不上传任何地方

## 工作原理

新版 X 的前端已经**完全移除 `data-testid`**，也换了 API 域名。以下是真机抓包确认的结构：

```text
端点       https://api.x.com/graphql/<queryId>/<operationName>
媒体时间线  UserVideoTimeline      变量 { screenName, count, cursor, __relay_internal__pv__* }
原创时间线  UserOriginalsTimeline  同上
```

推文对象（新版结构，和旧版差别很大）：

```jsonc
{
  "id": "VHdlZXQ6MjEzMDQzODQxODU0NzA2ODk2Ng==",   // base64("Tweet:2130438418547068966")
  "details": { "full_text": "...", "created_at_ms": 1796771075000 },
  "counts": { "reply_count": 559, "retweet_count": 2008, "favorite_count": 13726 },
  "legacy": { "lang": "en", "possibly_sensitive": false },   // 只剩这些
  "media_entities2": [                                        // 媒体在这，不是 legacy.extended_entities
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

**推文根节点有两种形态**（这是 v1.1.1 修掉的坑：详情页之前永远没有按钮）：

| 场景 | 结构 |
| :--- | :--- |
| 时间线 / 列表页 | `<div role="article"> … <article> … </div>` |
| 推文详情页的主推文 | 裸 `<article class="flex flex-col gap-1">`，**没有** `role="article"` |

所以用双选择器：

```js
el.closest('[role="article"]') || el.closest('article')   // 优先 role，再退到标签
```

并把「被 `role="article"` 包住的 `<article>`」归给外层处理，避免同一条推文注入两次。

实现分三层：

1. **`src/content/injected.js`**（MAIN world，`document_start`）
   在页面上下文 hook `window.fetch`，旁路 clone 每个 `/graphql/` 响应，递归解析出推文与 `video_info.variants`，缓存进 `Map`。同时学习每次请求的 **queryId / base / variables 模板 / 请求头**（含 `x-client-transaction-id`、`x-csrf-token`），用于后续主动分页。
2. **`src/content/content.js`**（ISOLATED world）
   按双选择器扫推文根，用 `data-engagement-action`（语言无关）定位操作栏，克隆分享按钮注入；面板、画质菜单、Toast 全部走 Shadow DOM + `adoptedStyleSheets`，不污染 X 的样式也不受其 CSP 影响。
3. **`src/background.js` + `src/offscreen`**
   路径模板渲染 / 下载队列 / 记录；m3u8 解析合并（支持 `EXT-X-MAP` 的 fMP4 与 AES-128 加密分片）与 File System Access 直写都在 offscreen 文档里做（service worker 没有 DOM）。

**画质判定**：竖屏视频（如 `1080x1350`）按**短边**算，所以显示成 `1080p` 而不是 `1350p`。

## 已知限制

- **只能拿到当前登录账号可见的内容**。受保护账号、已删除推文、地区限制视频拿不到。
- **接口 `queryId` 会随 X 部署轮换**。扩展优先用运行时捕获到的真实 queryId，内置值只兜底；两者都失效时用「滚动采集」。
- **批量抓取靠 GraphQL 分页**，X 有风控。默认每页间隔 300ms，批量并发建议 2–4；一次抓几千条可能被暂时限流。
- **m3u8 合并产出的 `.ts`** 在部分播放器里不能直接拖放播放（TS 容器），用 PotPlayer / VLC / ffmpeg 转一下即可；带 `EXT-X-MAP` 的会直接拼成有效 `.mp4`。
- **Chrome 下载器本身**对同一站点短时间内的大量下载可能弹确认，属正常现象。

## 排错

| 现象 | 处理 |
| :--- | :--- |
| 按钮不出现 | ① 刷新页面；② 确认该推文真的有 `<video>`（纯图片/外链卡片不算）；③ 打开 DevTools 看 console 是否有 XVD 报错；④ X 若再次改版，按 `data-engagement-action` 是否还在调整 `content.js` 的 `findActionRow` |
| 提示「没拿到这条推文的数据」 | 括号里会带具体原因（`no-tweetdetail-query` / `request-failed` / `not-parsed`）。滚一下让 X 加载更多，或刷新页面；`request-failed` 通常是 queryId 过期 |
| 「抓取全部视频」报 `HTTP 400/403` | 先把页面切到「视频」标签一次（触发真实请求让扩展重新学习），再点抓取；仍不行就用「滚动采集」 |
| 「滚动采集」滚不动 | 确认已切到「视频」标签；把设置里的「滚动采集最大轮数」调大 |
| 指定文件夹模式报「授权已失效」 | 设置页点一次「重新授权」 |
| 下载下来是 `.ts` | 用 VLC/PotPlayer 播放，或 `ffmpeg -i in.ts -c copy out.mp4` |

## 项目结构

```text
x-video-downloader/
├── manifest.json                 MV3 清单（双 world content script）
├── icons/                        16/32/48/128/256 图标
├── docs/                         截图
└── src/
    ├── background.js             SW：路径模板、下载队列、HLS/直写分发、记录
    ├── content/
    │   ├── injected.js           MAIN world：hook fetch、解析推文/直链、主动分页
    │   ├── content.js            ISOLATED：按钮注入、画质菜单、批量面板
    │   └── content.css           按钮状态色 + 浮动入口
    ├── offscreen/
    │   ├── offscreen.html
    │   └── offscreen.js          m3u8 合并、File System Access 直写
    └── ui/
        ├── options.html/css/js   设置页
        └── popup.html/css/js     工具栏弹窗
```

## 隐私

- 全部处理在本机完成，**没有任何外发请求**（除了你自己访问 x.com 时页面本来就发的那些）
- 不收集、不上传、不存储账号凭据；`x-csrf-token` 只在内存里用于复用页面已有的登录态
- 设置存在 `chrome.storage.sync`，下载记录存在 `chrome.storage.local`，文件夹句柄存在浏览器 IndexedDB

## 许可

[MIT](LICENSE) © 2026 信湖 (Xinhu)

可自由使用、修改、分发、商用，保留版权声明即可。

本项目仅供个人备份自己有权观看的内容使用；不代理、不破解 DRM、不绕过付费墙。

---

<details>
<summary><b>关键词 / Keywords</b></summary>

**中文**：X 视频下载器 · 推特视频下载 · 推特视频保存 · X 视频解析 · 推文视频下载 · 推特批量下载 · X 批量下载 · 推特视频搬运 · 无水印视频下载 · 推特 GIF 保存 · Chrome 视频下载插件 · 浏览器扩展 · MV3 扩展 · m3u8 合并下载 · 视频保存到本地

**English**：x video downloader · twitter video downloader · tweet video downloader · twitter video saver · x video saver · download twitter video · download x video · save twitter video · chrome extension · chrome extension mv3 · manifest v3 · browser extension · video downloader extension · batch video downloader · bulk twitter download · m3u8 downloader · hls downloader · twitter api · graphql · video scraping

**技术栈**：Chrome Extension MV3 · JavaScript · Shadow DOM · adoptedStyleSheets · File System Access API · chrome.downloads · chrome.offscreen · GraphQL · HLS / fMP4 · AES-128

</details>

<!-- 徽章 -->
[repo]: https://github.com/DonnYep/x-video-downloader
[releases]: https://github.com/DonnYep/x-video-downloader/releases
[badge-version]: https://img.shields.io/badge/version-1.2.1-blue?style=flat-square
[badge-license]: https://img.shields.io/github/license/DonnYep/x-video-downloader?style=flat-square&color=green
[badge-chrome]: https://img.shields.io/badge/Chrome-116%2B-yellow?style=flat-square&logo=googlechrome&logoColor=white
[badge-manifest]: https://img.shields.io/badge/Manifest-V3-orange?style=flat-square
[badge-stars]: https://img.shields.io/github/stars/DonnYep/x-video-downloader?style=flat-square&logo=github
