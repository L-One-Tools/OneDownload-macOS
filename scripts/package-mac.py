"""Build the arm64 zip using a matching local Mac runtime."""
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

root = Path(__file__).resolve().parents[1]
os.chdir(root)
version = re.search(r"const VERSION = '([0-9.]+)'", Path("bridge/bridge.js").read_text())[1]
name = f"OneDownload-macOS-{version}-arm64"
dist = root / "dist"
dist.mkdir(exist_ok=True)
ignore = shutil.ignore_patterns(".DS_Store", "__pycache__", "*.pyc", "node_modules", "*.log", ".env*")
app = Path("app/OneDownload for Mac.app")
subprocess.run(["codesign", "--verify", "--deep", "--strict", app], check=True)
for file in ["main.js", "preload.js", "package.json"]:
    if (Path("electron") / file).read_bytes() != (app / "Contents/Resources/app" / file).read_bytes():
        raise SystemExit("Rebuild the application before packaging: " + file)

with tempfile.TemporaryDirectory() as temp:
    stage = Path(temp) / name
    stage.mkdir()
    def copy(src):
        src = Path(src)
        dst = stage / src
        dst.parent.mkdir(parents=True, exist_ok=True)
        if src.is_dir():
            shutil.copytree(src, dst, symlinks=True, ignore=ignore, copy_function=shutil.copy)
        else:
            shutil.copy(src, dst)

    for item in [app, "LICENSE", "README.md", "THIRD_PARTY_NOTICES.md", "licenses",
                 "install.command", "start-bridge.command", "uninstall.command",
                 "scripts/prepare-media.zsh", "OneDownload 控制台.webloc", "ui", "extension",
                 "electron/assets/icon.png", "bridge/bin/python", "bridge/bin/node", "bridge/bin/yt-dlp.pyz",
                 "bridge/python-requirements.txt", "bridge/bridge.js", "bridge/platforms.js",
                 "bridge/media.js", "bridge/podcast.py", "bridge/douyin.py", "bridge/xpc.py"]:
        copy(item)
    # Browser uploads may lose the executable bit on command files.
    for script in stage.glob("*.command"):
        script.chmod(0o755)
    for lic in ["Chromium-LICENSES.html", "node-LICENSE-official.txt"]:
        if not (stage / "licenses" / lic).is_file():
            raise SystemExit("Copy licenses/ from the matching release. Missing " + lic)
    for extra in (stage / "licenses").glob("ffmpeg-static-*"):
        extra.unlink()
    for p in stage.rglob("*"):
        if p.is_symlink():
            if os.path.isabs(os.readlink(p)) or not p.resolve(strict=True).is_relative_to(stage.resolve()):
                raise ValueError(p)
        elif p.is_file():
            data = p.read_bytes()
            if any(key in data for key in (str(Path.home()).encode(), b"ghp_", b"github_pat_")):
                raise ValueError("Check local identifiers in " + str(p))
    out = Path(temp) / (name + ".zip")
    subprocess.run(["/usr/bin/zip", "-qryX", str(out), name], cwd=temp, check=True)
    with zipfile.ZipFile(out) as z:
        assert z.testzip() is None
        assert not any("/archive/" in path or path.endswith(("/ffmpeg", "/ffprobe", ".pyc")) for path in z.namelist())
    dest = dist / out.name
    shutil.move(str(out), dest)
    checksum = hashlib.sha256(dest.read_bytes()).hexdigest()
    (dist / "SHA256SUMS.txt").write_text(f"{checksum}  {dest.name}\n")
    print(dest, checksum)
