<p align="center"><img src="electron/assets/icon.png" alt="" width="76"></p>
<h1 align="center">OneDownload for Mac</h1>
<p align="center">从菜单栏粘贴链接，或直接在作品页选择视频和音频格式。</p>
<p align="center"><a href="https://github.com/L-One-Tools/OneDownload-macOS/releases/latest"><strong>下载 Mac 版</strong></a> · <a href="extension/README.md">Chrome 扩展</a> · <a href="https://github.com/L-One-Tools/OneDownload-macOS/issues">反馈问题</a></p>

## 安装

适用于 **Apple 芯片 Mac（arm64）**。当前安装包为 v0.3.0，含菜单栏应用、下载服务和可选的 Chrome 扩展。应用使用本地签名，未经 Apple 公证，macOS 可能会阻止首次启动。

1. 在 [Releases](https://github.com/L-One-Tools/OneDownload-macOS/releases/latest) 下载文件名以 `-arm64.zip` 结尾的安装包。GitHub 自动生成的 Source code 压缩包缺少运行时。
2. 解压到可写目录，双击 `install.command`。联网版（`online-arm64.zip`）会先从 Node.js 和 Electron 官方发布地址获取约 175 MB 的组件，校验并组装应用。组件装好后可使用解压目录内的 `runtime/` 重新安装或临时启动。默认使用本机 Homebrew 目录下的 FFmpeg 和 FFprobe。若未找到，输入 `y` 可从 [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1) 下载约 91 MB 的组件，校验通过后继续安装。也可以先自行安装这两个工具。
3. 点击菜单栏箭头，粘贴单条作品链接，选择清晰度或音频格式即可开始下载。默认保存到“下载”文件夹，可在[本机控制台](http://127.0.0.1:17890/)更改。
4. 可选。在 Chrome 的 `chrome://extensions` 开启开发者模式，选择“加载已解压的扩展程序”，打开 `~/Applications/OneDownload for Mac Extension`。刷新作品页后使用橙色箭头。

要验证下载文件，请将同一版本的 `SHA256SUMS.txt` 放在 ZIP 旁边，在该目录运行 `shasum -a 256 -c SHA256SUMS.txt`。

## 站点与格式

| 站点 | 使用方式 |
| --- | --- |
| YouTube | 粘贴单条视频链接，选择 MP4 或纯音频。视频最多列出四档，音频最多三种。 |
| 新片场 | 粘贴作品链接，平台未开放下载时可返回原页查看。 |
| 小宇宙 | 粘贴公开免费单集链接，保存原音频或转为 MP3。 |
| 抖音、小红书、Instagram | 先尝试链接解析。若没有结果，在浏览器中播放目标作品，再使用扩展。可用格式取决于当前播放器。 |

请只保存有权下载的内容。页面临时地址可能过期，登录限制、付费内容、加密媒体和部分分段视频可能无法处理。遇到无声片段时请留意音轨提示。暂不支持批量导入、播放列表或字幕下载。

## 本机服务与卸载

- 安装程序将应用和扩展复制到 `~/Applications`，通过用户级 LaunchAgent 在登录后启动下载服务。菜单栏应用可单独退出或重开。仅临时使用控制台时，可在解压目录运行 `start-bridge.command`。
- 服务只监听 `127.0.0.1:17890`。扩展将所选作品的地址、标题和可用媒体信息交给本机处理。解析和下载时会访问相应站点与媒体服务器。
- 配置、缓存和下载日志位于 `~/Library/Application Support/OneDownloadMac`，服务日志位于 `~/Library/Logs`。反馈问题前请移除个人路径和含临时参数的链接。
- 升级前请等待当前下载结束，退出面板，运行新安装包的 `install.command`，然后在 Chrome 重新加载扩展。卸载时运行 `uninstall.command` 并在 Chrome 移除扩展。已下载的文件、配置和日志会保留。

## 开发

`bridge/` 处理本地 API、格式选择和媒体校验，`ui/` 包含悬浮面板与控制台页面，`electron/` 提供菜单栏外壳，`extension/` 为 Manifest V3 扩展。

联网版先运行 `zsh install.command --prepare-only`，进入生成的 `runtime/`。可从同版本的安装包复制 `bridge/bin/`、`licenses/` 和 `app/` 到源码目录作为开发运行时。运行以下命令检查依赖和离线样例，然后启动开发服务。开发时请先停止已安装的服务，避免端口冲突。

```sh
zsh scripts/prepare-media.zsh
bridge/bin/node scripts/check-platforms.js
bridge/bin/python/bin/python3 -B scripts/test-xpc.py
bridge/bin/node bridge/bridge.js
```

开发菜单栏外壳时，在 `electron/` 中运行 `npm ci` 和 `npm start`。可用 `npm run package` 构建 arm64 外壳，将构建目录内的应用放到 `app/OneDownload for Mac.app`。在项目根目录运行 `python3 scripts/package-mac.py` 生成 ZIP 与校验清单。再运行 `python3 scripts/package-online.py` 生成联网安装包。打包使用同版本运行时与许可文件，排除本机归档、缓存和独立的 FFmpeg 工具。

[MIT 许可](LICENSE) · [第三方组件说明](THIRD_PARTY_NOTICES.md)
