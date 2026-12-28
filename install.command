#!/bin/zsh
set -u

ROOT="${0:A:h}"
BRIDGE="$ROOT/bridge"
UI="$ROOT/ui"
SUPPORT="$HOME/Library/Application Support/OneDownloadMac"
RUNTIME="$SUPPORT/runtime"
EXT_DEST="$HOME/Applications/OneDownload for Mac Extension"
APP_SRC="$ROOT/app/OneDownload for Mac.app"
APP_DEST="$HOME/Applications/OneDownload for Mac.app"
PLIST="$HOME/Library/LaunchAgents/com.lone.onedownload.mac.plist"
LOG="$HOME/Library/Logs/OneDownloadMac.log"
URL="http://127.0.0.1:17890"
UID_NUM="$(id -u)"

/bin/zsh "$ROOT/scripts/prepare-media.zsh" || exit 1
[[ -d "$APP_SRC" ]] || { echo "缺少 Mac 应用，请重新解压完整安装包。"; exit 1; }

/bin/mkdir -p "$HOME/Library/LaunchAgents" "$HOME/Library/Logs" "$SUPPORT"

# A LaunchAgent cannot read executables/resources from the TCC-protected Desktop.
# Copy the runtime to the user's Application Support folder and launch it from there.
/bin/mkdir -p "$RUNTIME"
/usr/bin/ditto "$BRIDGE" "$RUNTIME/bridge" || { /bin/echo "复制 bridge 运行时失败。"; exit 1; }
/usr/bin/ditto "$UI" "$RUNTIME/ui" || { /bin/echo "复制控制台界面失败。"; exit 1; }
/bin/mkdir -p "$HOME/Applications"
/bin/rm -rf "$EXT_DEST"
/usr/bin/ditto "$ROOT/extension" "$EXT_DEST" || { /bin/echo "复制浏览器扩展失败。"; exit 1; }
/bin/rm -rf "$APP_DEST"
/usr/bin/ditto "$APP_SRC" "$APP_DEST" || { /bin/echo "复制应用入口失败。"; exit 1; }

/bin/cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.lone.onedownload.mac</string>
  <key>ProgramArguments</key>
  <array>
    <string>${RUNTIME}/bridge/bin/node</string>
    <string>${RUNTIME}/bridge/bridge.js</string>
  </array>
  <key>WorkingDirectory</key>
  <string>${RUNTIME}/bridge</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ThrottleInterval</key>
  <integer>5</integer>
  <key>StandardOutPath</key>
  <string>${LOG}</string>
  <key>StandardErrorPath</key>
  <string>${LOG}</string>
</dict>
</plist>
PLIST

/bin/launchctl bootout "gui/${UID_NUM}/com.lone.onedownload.mac" >/dev/null 2>&1 || true
/bin/sleep 1
/usr/bin/pkill -f "$BRIDGE/bridge.js" >/dev/null 2>&1 || true
/usr/bin/pkill -f "$RUNTIME/bridge/bridge.js" >/dev/null 2>&1 || true
/usr/bin/pkill -f "$APP_DEST/Contents/MacOS" >/dev/null 2>&1 || true
/bin/launchctl enable "gui/${UID_NUM}/com.lone.onedownload.mac" >/dev/null 2>&1 || true
BOOTSTRAPPED=0
for attempt in {1..5}; do
  if /bin/launchctl bootstrap "gui/${UID_NUM}" "$PLIST" 2>/dev/null; then
    BOOTSTRAPPED=1
    break
  fi
  /bin/sleep 1
done
/bin/launchctl kickstart -k "gui/${UID_NUM}/com.lone.onedownload.mac" >/dev/null 2>&1 || true

for i in {1..80}; do
  if /usr/bin/curl -fsS --max-time 1 "$URL/ping" 2>/dev/null | /usr/bin/grep -q 'OneDownload for Mac'; then
    if [ -d "$APP_DEST" ]; then
      /usr/bin/env -u ELECTRON_RUN_AS_NODE /usr/bin/open "$APP_DEST"
    else
      /usr/bin/open "$URL"
    fi
    /bin/echo ""
    /bin/echo "OneDownload for Mac 本地桥已启动。"
    /bin/echo "完整控制台：$URL"
    /bin/echo "Chrome 扩展目录：$EXT_DEST"
    /bin/echo "应用入口：$APP_DEST"
    /bin/echo ""
    /bin/echo "浏览器扩展需要手动加载：Chrome → chrome://extensions → 开发者模式 → 加载已解压的扩展程序 → 选择上面的扩展目录。"
    exit 0
  fi
  /bin/sleep 0.5
done

/bin/echo "本地桥没有启动成功。"
/bin/echo "LaunchAgent bootstrap: $BOOTSTRAPPED"
/bin/echo "请查看日志：$LOG"
/bin/echo "也可以直接双击 start-bridge.command 手动启动。"
exit 1
