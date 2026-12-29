import { packager } from '@electron/packager';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { copyRuntimeDependencies, runtimeRootDeps } from './runtime-dependencies.mjs';

const root = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
const { platform } = process;
const appleNode = platform === 'darwin' && process.env.APPLE_ARM_NODE;
const arch = appleNode ? 'arm64' : process.arch;
const windows = platform === 'win32';
if (!['darwin', 'win32', 'linux'].includes(platform) || !['arm64', 'x64'].includes(arch)) {
  throw new Error('Build on a native x64 or arm64 Windows, macOS or Linux host.');
}
if (!existsSync(path.join(root, 'dist/index.html'))) throw new Error('Run pnpm build first.');
if (readFileSync(path.join(root, 'dist/index.html'), 'utf8').includes('clinsaber-ui-token')) {
  throw new Error('Refusing to package a session-specific index.html. Run pnpm build first.');
}
const out = path.join(root, 'release', 'ClinSaber-v' + pkg.version);
const stage = mkdtempSync(path.join(tmpdir(), 'clinsaber-package-'));
try {
  // Never point the packager at the research workspace, even with ignore rules.
  const copy = (source, target = source) => cpSync(path.resolve(root, source), path.join(stage, target), {
    recursive: true,
    filter: file => !/^(?:\.data|\.env(?:\..*)?|\.git|__pycache__|.*\.log|\.Rhistory|\.RData)$/i.test(path.basename(file))
  });
  for (const name of ['desktop', 'dist', 'server', 'packs', 'tool-packs', 'LICENSE', 'THIRD_PARTY.md', 'scripts/clinsaber-cli.mjs']) copy(name);
  const { name, productName, version, type, main, license, engines } = pkg;
  writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
    name, productName, version, type, main, license, engines, author: pkg.author, private: true,
    dependencies: Object.fromEntries(runtimeRootDeps.map(k => [k, pkg.dependencies[k]]))
  }, null, 2));
  // The backend and MCP CLI use plain Node (including node:sqlite), not Electron.
  const node = windows ? '.runtime/node/node.exe' : '.runtime/node/bin/node';
  mkdirSync(path.dirname(path.join(stage, node)), { recursive: true });
  copy(appleNode || process.execPath, node);
  if (windows && arch === 'x64' && existsSync(path.join(root, '.runtime/R/bin/Rscript.exe'))) {
    copy('.runtime/R');
  } else {
    console.log('No native portable R included. Install R on the target host or set RSCRIPT_PATH.');
  }
  copyRuntimeDependencies(root, stage);
  const paths = await packager({
    dir: stage, out, platform, arch, name: productName,
    appBundleId: 'org.clinsaber.workstation',
    appVersion: version, electronVersion: pkg.devDependencies.electron,
    icon: windows ? path.join(root, 'public/brand/clinsaber.ico')
      : platform === 'darwin' ? path.join(root, 'public/brand/clinsaber.icns') : undefined,
    asar: false, prune: false, overwrite: true,
    ...(platform === 'darwin' ? {
      extendInfo: { CFBundleDocumentTypes: [{
        CFBundleTypeName: 'ClinSaber Manuscript', CFBundleTypeExtensions: ['csmd'],
        CFBundleTypeRole: 'Viewer', LSHandlerRank: 'Owner'
      }] },
      osxSign: process.env.CSC_NAME ? { identity: process.env.CSC_NAME } : {
        identity: '-', identityValidation: false, preEmbedProvisioningProfile: false,
        optionsForFile: () => ({ hardenedRuntime: false, timestamp: 'none' })
      }
    } : {})
  });
  console.log(paths.join('\n'));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
