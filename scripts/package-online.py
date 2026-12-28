"""Make the network installer from a tested package-mac.py zip."""
import hashlib
from pathlib import Path
import os
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
out = root / 'dist/online'
out.mkdir(exist_ok=True, parents=True)
version = '0.3.0'
name = f'OneDownload-macOS-{version}-arm64'
online = f'OneDownload-macOS-{version}-online-arm64'
with tempfile.TemporaryDirectory() as tmp:
    folder = Path(tmp) / online
    folder.mkdir()
    subprocess.run(['/usr/bin/unzip', '-q', root / 'dist' / (name + '.zip')], cwd=tmp, check=True)
    runtime = Path(tmp) / 'runtime'
    (Path(tmp) / name).rename(runtime)
    (runtime / 'bridge/bin/node').unlink()
    shutil.rmtree(runtime / 'app/OneDownload for Mac.app/Contents/Frameworks/Electron Framework.framework')
    subprocess.run(['/usr/bin/tar', '-cJf', folder / 'payload.tar.xz', 'runtime'],
                   cwd=tmp, env=dict(os.environ, COPYFILE_DISABLE='1'), check=True)
    install = folder / 'install.command'
    shutil.copy(root / 'scripts/online-install.zsh', install)
    install.chmod(0o755)
    shutil.copy(root / 'README.md', folder / 'README.md')
    for file in ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'uninstall.command']:
        shutil.copy(runtime / file, folder / file)
    dest = out / (online + '.zip')
    subprocess.run(['/usr/bin/zip', '-0qrX', 'result.zip', online], cwd=tmp, check=True)
    (Path(tmp) / 'result.zip').replace(dest)
    digest = hashlib.sha256(dest.read_bytes()).hexdigest()
    (out / 'SHA256SUMS.txt').write_text(f'{digest}  {dest.name}\n')
    print(digest, dest.name)
