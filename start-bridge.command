#!/bin/zsh
set -u

ROOT="${0:A:h}"
BRIDGE="$ROOT/bridge"
URL="http://127.0.0.1:17890"
DATA="$HOME/Library/Application Support/OneDownloadMac"
RUNTIME="$DATA/runtime"
LOG="$HOME/Library/Logs/OneDownloadMac-bridge.log"
APP="$HOME/Applications/OneDownload for Mac.app"

open_panel() {
  if [ -d "$APP" ]; then
    /usr/bin/env -u ELECTRON_RUN_AS_NODE /usr/bin/open "$APP"
  else
    /usr/bin/open "$URL"
  fi
}

if /usr/bin/curl -fsS --max-time 1 "$URL/ping" 2>/dev/null | /usr/bin/grep -q 'OneDownload for Mac'; then
  open_panel
  exit 0
fi

/bin/mkdir -p "$DATA" "$HOME/Library/Logs"
if [ -x "$RUNTIME/bridge/bin/node" ] && [ -f "$RUNTIME/bridge/bridge.js" ]; then
  /usr/bin/nohup "$RUNTIME/bridge/bin/node" "$RUNTIME/bridge/bridge.js" >> "$LOG" 2>&1 &
else
  /bin/zsh "$ROOT/scripts/prepare-media.zsh" || exit 1
  /usr/bin/nohup "$BRIDGE/bin/node" "$BRIDGE/bridge.js" >> "$LOG" 2>&1 &
fi
/bin/echo $! > "$DATA/bridge.pid"

for i in {1..30}; do
  if /usr/bin/curl -fsS --max-time 1 "$URL/ping" 2>/dev/null | /usr/bin/grep -q 'OneDownload for Mac'; then
    open_panel
    exit 0
  fi
  /bin/sleep 0.5
done

/usr/bin/osascript -e 'display alert "OneDownload for Mac" message "本地桥没有启动成功。请查看日志：~/Library/Logs/OneDownloadMac-bridge.log" as critical'
exit 1
