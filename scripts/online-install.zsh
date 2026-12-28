#!/bin/zsh
set -eu
cd "${0:A:h}"
[[ $(/usr/bin/uname -m) == arm64 ]] || { echo '请在 Apple 芯片 Mac 上运行。'; exit 1; }
echo "将从 nodejs.org 和 github.com/electron 下载并校验 Node.js 24.22.3 与 Electron 45.7.0（约 175 MB）。"
echo "继续请按回车，取消请按 Ctrl+C。"
read -r
work=$(/usr/bin/mktemp -d "$PWD/.setup.XXXXXXXX")
trap '/bin/rm -rf "$work"' EXIT
download() {
    local file="$1" url="$2" digest="$3"
    if [[ ! -f "$file" || "$(/usr/bin/shasum -a 256 "$file" | cut -d ' ' -f1)" != "$digest" ]]; then
        /usr/bin/curl -fL --proto '=https' --retry 2 --connect-timeout 30 --max-time 1200 -o "$work/$file" "$url"
        echo "$digest  $work/$file" | /usr/bin/shasum -a 256 -c -
        /bin/mv "$work/$file" "$file"
    fi
}
download node.tar.gz 'https://nodejs.org/dist/v24.22.3/node-v24.22.3-darwin-arm64.tar.gz' ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd
download electron.zip 'https://github.com/electron/electron/releases/download/v45.7.0/electron-v45.7.0-darwin-arm64.zip' 6ccded869a1211225ae94258a0988429fe02aedbdafd979e09fb91c9445a01b3
/usr/bin/tar -xf payload.tar.xz -C "$work"
target="$work/runtime"
/usr/bin/tar -xOzf node.tar.gz node-v24.22.3-darwin-arm64/bin/node > "$target/bridge/bin/node"
/bin/chmod 755 "$target/bridge/bin/node"
/usr/bin/unzip -q electron.zip 'Electron.app/Contents/Frameworks/Electron Framework.framework/*' -d "$work"
app="$target/app/OneDownload for Mac.app"
/bin/mv "$work/Electron.app/Contents/Frameworks/Electron Framework.framework" "$app/Contents/Frameworks/"
/usr/bin/codesign --force --deep --sign - "$app"
/usr/bin/codesign --verify --deep --strict "$app"
"$target/bridge/bin/node" --version
if [[ -e runtime ]]; then
    echo "已有 runtime 文件夹，请从新解压的安装包运行，或直接使用 runtime/install.command。"
    exit 1
fi
/bin/mv "$target" ./runtime
if [[ "${1:-}" != "--prepare-only" ]]; then
    ./runtime/install.command
fi
