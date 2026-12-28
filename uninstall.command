#!/bin/zsh
set -u

PLIST="$HOME/Library/LaunchAgents/com.lone.onedownload.mac.plist"
DATA="$HOME/Library/Application Support/OneDownloadMac"
RUNTIME="$DATA/runtime"
EXT_DEST="$HOME/Applications/OneDownload for Mac Extension"
APP_DEST="$HOME/Applications/OneDownload for Mac.app"
UID_NUM="$(id -u)"

/bin/launchctl bootout "gui/${UID_NUM}/com.lone.onedownload.mac" >/dev/null 2>&1 || true
/bin/rm -f "$PLIST"
/usr/bin/pkill -f "$APP_DEST/Contents/MacOS" >/dev/null 2>&1 || true

if [ -f "$DATA/bridge.pid" ]; then
  PID="$(/bin/cat "$DATA/bridge.pid" 2>/dev/null || true)"
  if [ -n "${PID:-}" ]; then
    /bin/kill "$PID" >/dev/null 2>&1 || true
  fi
  /bin/rm -f "$DATA/bridge.pid"
fi
/usr/bin/pkill -f "$RUNTIME/bridge/bridge.js" >/dev/null 2>&1 || true
/bin/rm -rf "$RUNTIME"
/bin/rm -rf "$EXT_DEST" "$APP_DEST"

/bin/echo "已移除 OneDownload for Mac 的登录启动项、当前桥接进程、运行时副本、应用入口和扩展副本。"
/bin/echo "已下载的视频、配置和日志没有删除。"
/bin/echo "Chrome 中已经加载的扩展请在 chrome://extensions 里手动移除。"
