import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import pkg from '../package.json' with { type: 'json' };

const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
const dir = mkdtempSync(path.join(tmpdir(), 'clinsaber-deb-'));
function write(rel, text) {
  const dest = path.join(dir, rel);
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, text.replace(/\r\n/g, '\n') + '\n');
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
  mkdirSync(path.join(dir, 'usr/bin'), { recursive: true });
  symlinkSync('/opt/clinsaber/ClinSaber', path.join(dir, 'usr/bin/clinsaber'));
  write('etc/apparmor.d/clinsaber', `abi <abi/4.0>,
include <tunables/global>
profile clinsaber /opt/clinsaber/ClinSaber flags=(unconfined) {
  userns,
  include if exists <local/clinsaber>
}`);
  write('DEBIAN/postinst', `#!/bin/sh
set -e
if [ -f /opt/clinsaber/chrome-sandbox ]; then
  chmod 4755 /opt/clinsaber/chrome-sandbox || true
fi
if command -v apparmor_parser >/dev/null 2>&1 && [ -d /sys/kernel/security/apparmor ]; then
  apparmor_parser -r -T -W /etc/apparmor.d/clinsaber >/dev/null 2>&1 || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications >/dev/null 2>&1 || true
fi
if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database /usr/share/mime >/dev/null 2>&1 || true
fi`);
  chmodSync(path.join(dir, 'DEBIAN/postinst'), 0o755);
  write('DEBIAN/postrm', `#!/bin/sh
set -e
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database -q /usr/share/applications >/dev/null 2>&1 || true
fi
if command -v update-mime-database >/dev/null 2>&1; then
  update-mime-database /usr/share/mime >/dev/null 2>&1 || true
fi`);
  chmodSync(path.join(dir, 'DEBIAN/postrm'), 0o755);
  execFileSync('dpkg-deb', ['--root-owner-group', '-Zxz', '-z3', '--build', dir,
    `release/ClinSaber-v${pkg.version}-Linux-${arch}.deb`], { stdio: 'inherit' });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
