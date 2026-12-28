# OneDownload for Mac — Chrome 扩展

这是 OneDownload 原浏览器扩展的 macOS 适配版。扩展本身不调用 Windows 程序，而是连接本机的 **OneDownload for Mac 本地桥**；本地桥使用 macOS 版 yt-dlp / FFmpeg 完成解析和下载。

## 安装前

1. 下载并解压 [Mac 版安装包](https://github.com/L-One-Tools/OneDownload-macOS/releases/latest)，运行 `install.command`。
2. 确认浏览器可以打开 `http://127.0.0.1:17890/`。
3. 回到这一页继续加载扩展。

`install.command` 会把本扩展复制到：

```text
~/Applications/OneDownload for Mac Extension
```

开发时也可加载仓库中的 `extension/`。日常使用建议选择上面的安装目录。

## 加载扩展

1. 在 Chrome 地址栏打开 `chrome://extensions`。
2. 打开右上角“开发者模式”。
3. 点击“加载已解压的扩展程序”。
4. 选择 `~/Applications/OneDownload for Mac Extension`（或本仓库的 `extension/` 文件夹）。
5. 在扩展菜单中固定 **OneDownload for Mac**。

## 使用

- **YouTube / 新片场 / 小宇宙**：点击扩展的橙色 `⬇` 按钮，选择格式并下载。本地桥统一把视频收敛为最多 4 个 MP4（含音频），纯音频最多 3 个常用格式；点击格式即开始下载。解析的重试与 30 秒延长由本地桥统一处理，扩展只等待最终解析结果。
- **抖音 / 小红书 / Instagram**：浏览器扩展会读取当前页面 `<video>` 正在使用的视频源，交给本地桥直接下载。先在页面里打开视频、等画面加载完成，再点击橙色按钮。清晰度由页面当前播放版本决定，不会枚举所有清晰度。
- **打开控制台**：点击工具栏里的 OneDownload 图标。如果本地桥正在运行，会打开 `http://127.0.0.1:17890/`；本地桥未启动时会显示启动说明页。
- **保存位置**：在控制台里修改，或点击扩展面板里的文件夹图标。下载完成后可以用“打开文件夹”在 Finder 中定位文件。

## 权限与隐私

- 权限：`activeTab`、`storage`、`http://127.0.0.1:17890/*`。
- 0.11.0 在抖音、小红书、YouTube、Instagram、新片场作品和小宇宙单集页面显示按钮。点击后才发起解析。
- 扩展不会把 Cookie 发给本地桥，也不会上传到远程服务器。
- 抖音/小红书/Instagram页面会把当前页面视频源地址和页面标题发送到本机 `127.0.0.1:17890`；本地桥只在本机处理。
- 请不要下载无权保存的内容。

## 限制

- 需要本地桥保持运行。
- 抖音/小红书/Instagram依赖页面当前的 `<video>` 源；页面使用 `blob:` / MSE 或尚未加载视频时，页面直取会失败。需要会员、登录、验证码或风控限制的内容可能无法获取。
- 不能批量导入 CSV/TSV，不能选择浏览器 Cookie 源，也不能下载图文笔记的整组图片。
- 本地桥的通用解析能力由 yt-dlp 决定；支持站点会随 yt-dlp 更新而变化。

## 来源

本扩展基于 OneDownload 原仓库的 `extension/` 目录（版本 0.10.2，MIT）。macOS 版新增了页面视频源采集、工具栏图标打开本地控制台和未连接说明页。
