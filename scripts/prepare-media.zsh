#!/bin/zsh
# Run before changing the installed service. Keep the two tools together.
set -eu
bin="${0:A:h:h}/bridge/bin"
if [[ ! -x "$bin/node" || ! -x "$bin/python/bin/python3" || ! -f "$bin/yt-dlp.pyz" ]]; then
  echo "缺少运行时。请下载 Releases 中的 OneDownload-macOS 安装包，勿使用 Source code 压缩包。" >&2
  exit 1
fi
[[ -x "$bin/ffmpeg" && -x "$bin/ffprobe" ]] && exit 0
for location in /opt/homebrew/bin /usr/local/bin; do
  if [[ -x "$location/ffmpeg" && -x "$location/ffprobe" ]]; then
    echo "使用系统组件 $location/ffmpeg 和 ffprobe"
    for tool in ffmpeg ffprobe; do
      [[ -x "$bin/$tool" ]] || /bin/ln -s "$location/$tool" "$bin/$tool"
    done
    exit 0
  fi
done
echo "音视频处理需要 FFmpeg 和 FFprobe。可自行安装这两个工具后重试。"
echo "是否从 github.com/eugeneware/ffmpeg-static 的 b6.1.1 下载并校验这两个组件（约 91 MB）？ [y/N]"
read -r choice
[[ "$choice" == [yY] ]] || { echo "已取消，未更改已安装的服务。"; exit 1; }
temp=$(/usr/bin/mktemp -d "$bin/.media.XXXXXXXX")
trap '/bin/rm -rf "$temp"' EXIT
for tool in ffmpeg ffprobe; do
  /usr/bin/curl --proto '=https' --retry 2 --connect-timeout 20 --max-time 600 -fL \
    "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/$tool-darwin-arm64" -o "$temp/$tool"
done
(
  cd "$temp"
  /usr/bin/shasum -a 256 -c <<'CHECKS'
a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584  ffmpeg
bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64  ffprobe
CHECKS
)
for tool in ffmpeg ffprobe; do
  /bin/chmod 755 "$temp/$tool"
  /bin/mv -f "$temp/$tool" "$bin/$tool"
done
