import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pkg from '../package.json' with { type: 'json' };

const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
const dir = mkdtempSync(path.join(tmpdir(), 'clinsaber-deb-'));
function write(rel, text) {
  const dest = path.join(dir, rel);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, text + '\n');
}
try {
  cpSync(`release/ClinSaber-v${pkg.version}/ClinSaber-linux-${process.arch}`, path.join(dir, 'opt/clinsaber'), { recursive: true });
  write('DEBIAN/control', `Package: clinsaber
Version: ${pkg.version}
Architecture: ${arch}
Maintainer: PandaMed Team <pandamed@126.com>
Depends: libgtk-3-0 | libgtk-3-0t64, libnss3, libasound2 | libasound2t64, libgbm1, r-base-core
Description: ClinSaber local research workstation`);
  write('usr/share/applications/clinsaber.desktop', `[Desktop Entry]
Type=Application
Name=ClinSaber
Exec=/opt/clinsaber/ClinSaber %f
Icon=/opt/clinsaber/resources/app/dist/brand/clinsaber-icon.png
Categories=Science;
Terminal=false
MimeType=application/x-clinsaber-manuscript;`);
  write('usr/share/mime/packages/clinsaber.xml', `<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-clinsaber-manuscript">
    <comment>ClinSaber manuscript</comment>
    <glob pattern="*.csmd"/>
  </mime-type>
</mime-info>`);
  execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '-z3', '--build', dir,
    `release/ClinSaber-v${pkg.version}-Linux-${arch}.deb`], { stdio: 'inherit' });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
