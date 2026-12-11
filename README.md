# 信湖 · X 视频下载器

> **作者：信湖** ｜ v1.2.1 ｜ MIT License

一个从零手写的 Chrome MV3 扩展：在 **x.com / twitter.com** 的每条视频推文操作栏里注入下载按钮，支持一键抓取某个用户的全部视频批量下载，保存路径可自定义。

![操作栏最右侧的下载按钮](docs/screenshot-in-action.png)

> 操作栏最右边那个 **⤓** 就是下载按钮，紧挨分享图标。它是克隆 X 自己的「分享」按钮后替换图标得到的，所以尺寸、配色、hover 圆形高亮都是原生的。

### 你可能这样搜到它

**X 视频下载** / **推特视频下载** / 推特视频保存 / X 视频解析 / 推文视频下载 / 推特批量下载 / X 批量下载 / 推特视频搬运 / 无水印下载 —— 英文侧叫 **X video downloader**、**Twitter video downloader**、**tweet video saver**、**twitter video downloader chrome extension**、**batch video downloader**、**m3u8 / HLS downloader**、**Chrome MV3 extension**。

不管你怎么搜，找到的都是这一个：一个把下载按钮塞进推文操作栏、并且能按用户批量抓取的 Chrome 扩展。

适配 **2026 年新版 X**（Tailwind 版前端 / `api.x.com` GraphQL / relay variables）。本项目不是套壳，选择器与接口都是在本机真机抓包后按实际结构写的。

---

## 一、它做了什么

| 能力 | 说明 |
| --- | --- |
| 自动识别视频 | 扫描时间线里每个 `[role="article"]`，只要它自己的媒体区里有 `<video>` 就注入按钮 |
| 动作栏下载按钮 | 克隆 X 自己的「分享」按钮，替换图标后插到它右边 —— 尺寸、配色、hover 圆形高亮与原生完全一致 |
| 画质选择 | 默认按设置里的画质下载；`Shift+点击` 或 `右键` 弹出画质菜单（1080p / 720p / 480p … + m3u8） |
| 批量下载 | 用户主页右下角「批量下载」浮动入口 → 面板里列出该用户全部视频，勾选后并发下载 |
| 自定义保存路径 | 两种模式，见第四节 |
| HLS 兜底 | 只有 m3u8 的视频，自动解析分片、并行下载、拼接成本地文件 |

---

## 二、安装

1. 打开 `chrome://extensions/`
2. 右上角打开「开发者模式」
3. 点「加载已解压的扩展程序」→ 选择本目录 `x-video-downloader`
4. 首次安装会自动打开设置页

> 需要 Chrome 116+（用到了 `chrome.offscreen` 与 `world: "MAIN"` 的 content script）。
> 安装后刷新已打开的 x.com 页面。

---

## 三、使用

### 单条下载
在时间线或详情页，带视频的推文下方操作栏最右侧会多一个 **⤓ 下载** 按钮。

- **单击** → 按设置里的画质直接下载
- **Shift + 单击 / 右键** → 画质菜单（各分辨率 + 复制直链）

### 批量下载某个用户
1. 打开该用户主页（如 `x.com/elonmusk`）
2. 点右下角蓝色「批量下载」
3. 面板会自动尝试从 X 接口分页抓取；也可手动点「抓取全部视频」
4. 勾选要下载的条目 → 选画质 → 「开始下载」

面板里的两个抓取按钮：

- **抓取全部视频**：调 `UserVideoTimeline` GraphQL 按 cursor 分页，快、全（带翻页进度）
- **滚动采集**：接口不通时的兜底 —— 自动切到「视频」标签并程序化滚动，边滚边从页面响应里收集

---

## 四、保存路径（两种模式）

Chrome 扩展**无法**直接往任意绝对路径写文件，所以这里给了两条真实可用的路：

### 模式 A：下载目录 + 子目录（默认，最稳）

文件落到 `Chrome 默认下载目录 / <子目录模板> / <文件名模板>.mp4`，由 Chrome 下载器托管（可在 `chrome://downloads` 里看进度、暂停、重下）。

**两套目录模板，各管各的**（v1.2.0 起）：

| 场景 | 模板设置项 | 默认值 | 产物示例 |
| --- | --- | --- | --- |
| 推文动作栏点一下（单条） | `singleDirTemplate` | `X` | `下载目录/X/2026-12-11_2131066953557275037.mp4` |
| 批量面板「开始下载」 | `dirTemplate` | `X/{screen_name}` | `下载目录/X/chenhunxian26/2026-12-11_2131066953557275037.mp4` |

也就是说：**手动点的那一下不按账号分目录**，所有单条都落在同一个公共目录里；只有批量抓某个用户时才建账号子目录。面板里的单个 ⤓ 按钮也算「单条」。

单条模板**留空**则直接落在下载根目录（不建 `X/`）。

- 想换盘：改 Chrome 的默认下载目录（`chrome://settings/downloads`），扩展会跟着走
- 模板占位符：

| 占位符 | 含义 | 示例 |
| --- | --- | --- |
| `{screen_name}` | 作者 @ 名 | `elonmusk` |
| `{author}` | 作者显示名 | `Elon Musk` |
| `{id}` | 推文 ID | `2131301200020848782` |
| `{date}` | 推文日期 | `2026-12-11` |
| `{datetime}` | 精确到秒 | `2026-12-11_18-20-30` |
| `{year}` `{month}` `{day}` | 拆分 | `2026` `12` `11` |
| `{type}` | `video` / `gif` | `video` |
| `{text}` | 文案摘要（40 字） | `Billy a Neuralink participant` |
| `{index}` | 批次序号 | `01` |

默认：批量 `X/{screen_name}`，单条 `X`，文件名 `{date}_{id}`。

非法字符（`\ / : * ? " < > |`）、Windows 保留名（`CON`/`PRN`/`AUX`…）、`..` 路径穿越都会被清洗；整条路径限制在 240 字符内。

### 模式 B：指定一个文件夹（任意盘符）

设置页 → 「指定一个文件夹」→ 「选择文件夹」。之后下载**绕过 Chrome 下载器**，由扩展直接用 File System Access 把字节流写进你选的目录（`res.body.pipeTo()`，大文件不吃内存）。

- 浏览器重启后授权可能失效 → 回设置页点一次「重新授权」
- 授权失效时**自动回退**到模式 A，并在下载记录里标记 `fallbackError`，不会丢文件
- 目录句柄存在浏览器 IndexedDB 里，不上传任何地方

---

## 五、它到底怎么拿到视频直链的（实现要点）

新版 X 的前端已经**完全移除 `data-testid`**，也换了 API 域名。以下都是 2026-12-11 在本机真机抓包确认的：

```
端点:      https://api.x.com/graphql/<queryId>/<operationName>
媒体时间线: UserVideoTimeline        queryId ivqAy_vtBFDq0Oqj8C5cKw
原创时间线: UserOriginalsTimeline    queryId dr_wS8jR_kzpxEpoULBfPw
variables: { screenName, count, cursor, __relay_internal__pv__* }   ← 用 screenName，不是 userId
```

推文对象（新版结构，和旧版差别很大）：

```jsonc
{
  "id": "VHdlZXQ6MjEzMDQzODQxODU0NzA2ODk2Ng==",   // base64("Tweet:2130438418547068966")
  "details": { "full_text": "...", "created_at_ms": 1796771075000 },
  "counts": { "reply_count": 559, "retweet_count": 2008, "favorite_count": 13726 },
  "legacy": { "lang": "en", "possibly_sensitive": false },   // 只剩这些
  "media_entities2": [                                        // 媒体在这里，不是 legacy.extended_entities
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

**推文根节点有两种形态**（这是 v1.1.1 修掉的坑，之前详情页永远没有按钮）：

| 场景 | 结构 |
| --- | --- |
| 时间线 / 列表页 | `<div role="article"> … <article> … </div>` |
| 推文详情页的主推文 | 裸 `<article class="flex flex-col gap-1">`，**没有** `role="article"`，也没有外层包裹 |

因此扩展用双选择器定位推文根：

```js
el.closest('[role="article"]') || el.closest('article')   // 优先 role，再退到标签
```

并把「被 `role="article"` 包住的 `<article>`」归给外层处理，避免同一条推文被注入两次。

实现分三层：

1. **`src/content/injected.js`（MAIN world，document_start）**
   在页面上下文 hook `window.fetch`，旁路 clone 每一个 `/graphql/` 响应，递归解析出推文与 `video_info.variants`，缓存进 `Map`。
   同时学习每次请求的 **queryId / base / variables 模板 / 请求头**（含 `x-client-transaction-id`、`x-csrf-token`），用于后续主动分页。
2. **`src/content/content.js`（ISOLATED world）**
   按上面的双选择器扫推文根，用 `data-engagement-action`（语言无关）定位操作栏，克隆分享按钮注入；面板、画质菜单、Toast 全部走 Shadow DOM + `adoptedStyleSheets`，不污染 X 的样式也不受其 CSP 影响。
3. **`src/background.js` + `src/offscreen`**
   路径模板渲染 / 下载队列 / 记录；m3u8 解析合并（支持 `EXT-X-MAP` 的 fMP4 与 AES-128 加密分片）与 File System Access 直写都在 offscreen 文档里做（service worker 没有 DOM）。

**画质判定**：竖屏视频（如 `1080x1350`）按**短边**算，所以显示成 `1080p` 而不是 `1350p`。

---

## 六、已知限制

- **只能拿到当前登录账号可见的内容**。受保护账号、已删除推文、地区限制视频拿不到。
- **接口 `queryId` 会随 X 部署轮换**。扩展优先用运行时捕获到的真实 queryId，内置值只是兜底；两者都失效时用「滚动采集」。
- **批量抓取靠 GraphQL 分页**，X 有风控。默认每页间隔 300ms、批量并发建议 2–4；一次抓几千条可能被暂时限流。
- **m3u8 合并产出的 `.ts`** 在部分播放器里不能直接拖放播放（TS 容器），用 PotPlayer / VLC / ffmpeg 转一下即可；带 `EXT-X-MAP` 的会直接拼成有效 `.mp4`。
- **Chrome 下载器本身**对同一站点短时间内的大量下载可能弹确认，属正常现象。
- 扩展不代理、不破解 DRM、不绕付费墙 —— 只下载你能在浏览器里正常播放的那一路视频。

---

## 七、排错

| 现象 | 处理 |
| --- | --- |
| 按钮不出现 | ① 刷新页面；② 确认该推文真的有 `<video>`（纯图片/外链卡片不算）；③ 打开 DevTools 看 console 是否有 XVD 报错；④ X 若再次改版，按 `data-engagement-action` 是否还在调整 `content.js` 的 `findActionRow` |
| 点击后提示「没拿到这条推文的数据」 | 页面的 GraphQL 响应还没被捕获。往下滚一点让 X 加载更多，或刷新页面再试 |
| 「抓取全部视频」报 `HTTP 400/403` | queryId 过期。先把页面切到「视频」标签一次（触发真实请求让扩展重新学习），再点抓取；仍不行就用「滚动采集」 |
| 「滚动采集」滚不动 | 确认已切到「视频」标签；把设置里的「滚动采集最大轮数」调大 |
| 指定文件夹模式报「授权已失效」 | 设置页点一次「重新授权」 |
| 下载下来是 `.ts` | 见上一节，用 VLC/PotPlayer 播放或 ffmpeg 转 mp4 |

---

## 八、目录结构

```
x-video-downloader/
├── manifest.json                 MV3 清单（双 world content script）
├── icons/                        16/32/48/128/256 图标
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

---

## 九、隐私

- 全部处理在本机完成，**没有任何外发请求**（除了你自己访问 x.com 时页面本来就发的那些）
- 不收集、不上传、不存储账号凭据；`x-csrf-token` 只在内存里用于复用页面已有的登录态
- 设置存在 `chrome.storage.sync`，下载记录存在 `chrome.storage.local`，文件夹句柄存在浏览器 IndexedDB

---

## 十、本机验证记录

2026-12-11 在真实 x.com 会话上做过以下验证（Chromium 真机，非模拟）：

- ✅ `fetch` hook 成功捕获 `api.x.com/graphql/*`，拿到 `authorization` / `x-csrf-token` / `x-client-transaction-id`
- ✅ 主动分页 `UserVideoTimeline` 返回 **20 条视频**，解析出 ID / 作者 / 日期 / 文案 / 多档 mp4
- ✅ 抓到真实直链：`https://video.twimg.com/amplify_video/…/vid/avc1/1080x1350/….mp4?tag=29`
- ✅ 按钮注入到操作栏、36×36、次级灰、与分享按钮同款 hover
- ✅ 路径模板 / 非法字符清洗 / 路径穿越防护 / HLS 解析共 30 项单元断言全通过
- ✅ 详情页主推文（裸 `<article>`，无 `role="article"`）也能注入
- ✅ 单条下载落到公共目录 `X/`，批量下载落到 `X/{账号}/`
- ✅ `TweetDetail` 变量名 `focalTweetId` A/B 验证（`tweetId` 会 422）

---

## 十一、许可

[MIT](LICENSE) © 2026 信湖 (Xinhu)

你可以自由使用、修改、分发、商用，保留版权声明即可。

本项目仅供个人备份自己有权观看的内容使用；不代理、不破解 DRM、不绕过付费墙。

---

## 关键词 / Keywords

<details>
<summary>展开：同义词与搜索词（方便从任何叫法找过来）</summary>

**中文**：X 视频下载器 · 推特视频下载 · 推特视频保存 · X 视频解析 · 推文视频下载 · 推特批量下载 · X 批量下载 · 推特视频搬运 · 无水印视频下载 · 推特 GIF 保存 · Chrome 视频下载插件 · 浏览器扩展 · MV3 扩展 · m3u8 合并下载 · 视频保存到本地

**English**：x video downloader · twitter video downloader · tweet video downloader · twitter video saver · x video saver · download twitter video · download x video · save twitter video · chrome extension · chrome extension mv3 · manifest v3 · browser extension · video downloader extension · batch video downloader · bulk twitter download · m3u8 downloader · hls downloader · twitter api · graphql · video scraping

**技术栈**：Chrome Extension MV3 · JavaScript · Shadow DOM · adoptedStyleSheets · File System Access API · chrome.downloads · chrome.offscreen · GraphQL · HLS / fMP4 · AES-128

</details>
