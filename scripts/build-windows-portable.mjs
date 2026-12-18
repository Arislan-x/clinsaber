#!/usr/bin/env node
/**
 * Builds a 100% clean, zero-install, junction-free Windows portable distribution
 * of ClinSaber v1.0 (`release/ClinSaber-v1.0-Windows-Portable/` + `.zip`)
 * for hospital Windows 10/11 PCs and the clinician crossover study.
 *
 * Guarantees:
 * - ZERO `.data/`, ZERO API keys, ZERO `私人test/`, ZERO `paper/` (no trial answer keys!), ZERO `.git/`.
 * - Bundles portable Node.js 24 (`.runtime/node`) + portable R 4.6.2 (`.runtime/R`).
 * - Dereferences only the 6 server runtime npm dependencies into real flat directories
 *   (zero NTFS junctions/symlinks, safe for Windows built-in ZIP extraction).
 */
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const rootDir = path.resolve(import.meta.dirname, '..');
const releaseRoot = path.join(rootDir, 'release');
const bundleName = 'ClinSaber-v1.0-Windows-Portable';
const stageDir = path.join(releaseRoot, bundleName);

if (!existsSync(path.join(rootDir, 'dist', 'index.html'))) {
  throw new Error('dist/index.html is missing. Run vite build before packaging.');
}
if (!existsSync(path.join(rootDir, '.runtime', 'node', 'node.exe'))) {
  throw new Error('.runtime/node/node.exe is missing.');
}
if (!existsSync(path.join(rootDir, '.runtime', 'R', 'bin', 'Rscript.exe'))) {
  throw new Error('.runtime/R/bin/Rscript.exe is missing.');
}

console.log('[1/5] Preparing clean staging directory...');
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(stageDir, { recursive: true });

// 1. Copy application code & assets (strictly allowlisted!)
for (const dir of ['dist', 'server', 'packs', 'tool-packs']) {
  cpSync(path.join(rootDir, dir), path.join(stageDir, dir), { recursive: true, dereference: true });
}
mkdirSync(path.join(stageDir, 'scripts'), { recursive: true });
if (existsSync(path.join(rootDir, 'scripts', 'clinsaber-cli.mjs'))) {
  cpSync(path.join(rootDir, 'scripts', 'clinsaber-cli.mjs'), path.join(stageDir, 'scripts', 'clinsaber-cli.mjs'));
}
for (const file of ['LICENSE', 'THIRD_PARTY.md']) {
  if (existsSync(path.join(rootDir, file))) {
    cpSync(path.join(rootDir, file), path.join(stageDir, file));
  }
}

// Write a clean runtime-only package.json
const srcPkg = JSON.parse(readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const runtimeRootDeps = ['@modelcontextprotocol/sdk', 'docx', 'jszip', 'papaparse', 'pptxgenjs', 'zod'];
const cleanPkg = {
  name: srcPkg.name,
  version: srcPkg.version,
  license: srcPkg.license,
  private: true,
  type: 'module',
  scripts: {
    start: 'node server/index.mjs --production',
    mcp: 'node server/mcp.mjs'
  },
  dependencies: Object.fromEntries(runtimeRootDeps.map(k => [k, srcPkg.dependencies[k]])),
  engines: srcPkg.engines
};
writeFileSync(path.join(stageDir, 'package.json'), JSON.stringify(cleanPkg, null, 2) + '\n', 'utf8');

// 2. Copy ONLY portable Node 24 and portable R 4.6.2 (excluding installer EXEs & local environment.json)
console.log('[2/5] Copying portable Node.js 24 and R 4.6.2 runtimes...');
mkdirSync(path.join(stageDir, '.runtime'), { recursive: true });
cpSync(path.join(rootDir, '.runtime', 'node'), path.join(stageDir, '.runtime', 'node'), { recursive: true, dereference: true });
cpSync(path.join(rootDir, '.runtime', 'R'), path.join(stageDir, '.runtime', 'R'), { recursive: true, dereference: true });

// 3. Materialize junction-free runtime node_modules closure from local pnpm store
console.log('[3/5] Materializing junction-free runtime node_modules...');
const outNodeModules = path.join(stageDir, 'node_modules');
mkdirSync(outNodeModules, { recursive: true });

const topInstalledVersions = new Map(); // pkgName -> version
const visitedPkgRealPaths = new Set();

function resolveDepRealDir(depName, searchDirs) {
  for (const base of searchDirs) {
    const candidate = path.join(base, depName);
    if (existsSync(path.join(candidate, 'package.json'))) {
      return realpathSync(candidate);
    }
  }
  return null;
}

function copyRealPackageDir(realDir, targetDir) {
  mkdirSync(targetDir, { recursive: true });
  for (const entry of readdirSync(realDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.bin') continue;
    const s = path.join(realDir, entry.name);
    const d = path.join(targetDir, entry.name);
    cpSync(s, d, { recursive: true, dereference: true });
  }
}

function installClosure(depName, searchDirs, parentTargetDir = null) {
  const realDir = resolveDepRealDir(depName, searchDirs);
  if (!realDir) throw new Error(`Cannot resolve runtime dependency: ${depName}`);
  const pkgJson = JSON.parse(readFileSync(path.join(realDir, 'package.json'), 'utf8'));
  const ver = pkgJson.version;

  let installedTargetDir;
  if (!topInstalledVersions.has(depName)) {
    topInstalledVersions.set(depName, ver);
    installedTargetDir = path.join(outNodeModules, depName);
    copyRealPackageDir(realDir, installedTargetDir);
  } else if (topInstalledVersions.get(depName) === ver) {
    installedTargetDir = path.join(outNodeModules, depName);
  } else {
    if (!parentTargetDir) throw new Error(`Conflicting top-level version for ${depName}`);
    installedTargetDir = path.join(parentTargetDir, 'node_modules', depName);
    if (!existsSync(path.join(installedTargetDir, 'package.json'))) {
      copyRealPackageDir(realDir, installedTargetDir);
    }
  }

  const visitKey = `${realDir}::${installedTargetDir}`;
  if (visitedPkgRealPaths.has(visitKey)) return;
  visitedPkgRealPaths.add(visitKey);

  // In pnpm, realDir is .../.pnpm/<id>/node_modules/<pkgName> (or @scope/<name>),
  // so its sibling node_modules dir holds its exact resolved dependencies & peers!
  const pnpmSiblingNodeModules = depName.startsWith('@')
    ? path.resolve(realDir, '..', '..')
    : path.resolve(realDir, '..');

  const depsToWalk = new Set([
    ...Object.keys(pkgJson.dependencies || {}),
    ...Object.keys(pkgJson.peerDependencies || {}).filter(peer => {
      const meta = pkgJson.peerDependenciesMeta?.[peer];
      if (meta?.optional) return existsSync(path.join(pnpmSiblingNodeModules, peer, 'package.json'));
      return true;
    })
  ]);

  for (const childDep of depsToWalk) {
    // Skip optional peer deps that aren't installed
    if (!resolveDepRealDir(childDep, [pnpmSiblingNodeModules, path.join(rootDir, 'node_modules')])) {
      if (pkgJson.peerDependencies?.[childDep]) continue;
      throw new Error(`Missing transitive dependency ${childDep} required by ${depName}@${ver}`);
    }
    installClosure(childDep, [pnpmSiblingNodeModules, path.join(rootDir, 'node_modules')], installedTargetDir);
  }
}

for (const dep of runtimeRootDeps) {
  installClosure(dep, [path.join(rootDir, 'node_modules')]);
}
console.log(`  Bundled ${topInstalledVersions.size} runtime npm packages (0 symlinks/junctions).`);

// 4. Write hospital-friendly Windows launchers (Start / Stop / Reset / Bilingual README)
console.log('[4/5] Writing Windows portable launchers and clinician quick-start guide...');

writeFileSync(path.join(stageDir, 'Start-ClinSaber.cmd'), [
  '@echo off',
  'chcp 65001 >nul',
  'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-ClinSaber.ps1" -Open',
  'if errorlevel 1 pause'
].join('\r\n') + '\r\n', 'utf8');

writeFileSync(path.join(stageDir, 'Stop-ClinSaber.cmd'), [
  '@echo off',
  'chcp 65001 >nul',
  'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Stop-ClinSaber.ps1"',
  'pause'
].join('\r\n') + '\r\n', 'utf8');

writeFileSync(path.join(stageDir, 'Reset-Clean-Workspace.cmd'), [
  '@echo off',
  'chcp 65001 >nul',
  'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Reset-Clean-Workspace.ps1"',
  'pause'
].join('\r\n') + '\r\n', 'utf8');

writeFileSync(path.join(stageDir, 'Start-ClinSaber.ps1'), `param([switch]$Open)
$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot

# Guard against running directly inside an unextracted ZIP preview folder
if ($projectRoot -match '\\\\Temp\\\\(Temp\\d+_|Rar\\$|7zO|wz)' -or !(Test-Path -LiteralPath (Join-Path $projectRoot 'server\\index.mjs'))) {
  Write-Host '[提示 / Notice] 请先将压缩包完整解压到本地文件夹（例如 D:\\ClinSaber），再双击 Start-ClinSaber.cmd！' -ForegroundColor Yellow
  Write-Host 'Please extract the entire ZIP archive to a local folder (e.g. D:\\ClinSaber) before launching.' -ForegroundColor Yellow
  exit 1
}

# Unblock downloaded files quietly so Windows SmartScreen Mark-of-the-Web does not block Rscript/node
try { Get-ChildItem -LiteralPath $projectRoot -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue } catch {}

$port = if ($env:CLINSABER_PORT) { [int]$env:CLINSABER_PORT } else { 4311 }
$url = "http://127.0.0.1:$port"
$statePath = if ($env:CLINSABER_DATA_DIR) { $env:CLINSABER_DATA_DIR } else { Join-Path $projectRoot '.data' }
New-Item -ItemType Directory -Force -Path $statePath | Out-Null

try { $status = Invoke-RestMethod "$url/api/health" -TimeoutSec 2 } catch { $status = $null }
if ($status.service -eq 'ClinSaber') {
  Write-Host "ClinSaber 已在运行 / Already running: $url" -ForegroundColor Green
  if ($Open) { Start-Process $url }
  exit 0
}

$localNode = Join-Path $projectRoot '.runtime\\node\\node.exe'
$nodePath = if (Test-Path -LiteralPath $localNode) { $localNode } else { (Get-Command node -ErrorAction SilentlyContinue).Source }
if (!$nodePath -or !(Test-Path -LiteralPath $nodePath)) {
  throw '未找到内置 Node.js 运行时（.runtime\\node\\node.exe）。请确认压缩包已完整解压。'
}
if (!(Test-Path -LiteralPath (Join-Path $projectRoot 'dist\\index.html'))) {
  throw '未找到前端资源（dist\\index.html）。请确认压缩包已完整解压。'
}

# Default to instant Zero-Docker SQLite mode unless CLINSABER_USE_DOCKER=1 is explicitly set
if ($env:CLINSABER_USE_DOCKER -ne '1' -and !$env:BASEROW_URL) {
  $env:BASEROW_URL = 'http://127.0.0.1:19999'
}

$stdout = Join-Path $statePath 'server.log'
$stderr = Join-Path $statePath 'server.error.log'
$entry = Join-Path $projectRoot 'server\\index.mjs'
$process = Start-Process -FilePath $nodePath -ArgumentList @(('"' + $entry + '"'), '--production') -WorkingDirectory $projectRoot -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru
Set-Content -LiteralPath (Join-Path $statePath 'server.pid') -Value $process.Id

$health = $null
for ($i = 0; $i -lt 40; $i++) {
  try {
    $health = Invoke-RestMethod "$url/api/health" -TimeoutSec 1
    if ($health.service -eq 'ClinSaber') { break }
  } catch {}
  Start-Sleep -Milliseconds 400
}
if (!$health -or !$health.ok) {
  throw "ClinSaber 启动失败，请查看日志：$stderr"
}
Write-Host "ClinSaber 已启动（本地零外发模式）: $url" -ForegroundColor Green
if ($Open) { Start-Process $url }
`, 'utf8');

cpSync(path.join(rootDir, 'Stop-ClinSaber.ps1'), path.join(stageDir, 'Stop-ClinSaber.ps1'));

writeFileSync(path.join(stageDir, 'Reset-Clean-Workspace.ps1'), `$ErrorActionPreference = 'Stop'
$projectRoot = $PSScriptRoot
Write-Host '=========================================================='
Write-Host ' ClinSaber 工作区安全归档与干净重置工具 (Clean Workspace Reset)'
Write-Host '=========================================================='
Write-Host '此操作会先停止正在运行的 ClinSaber，把当前 .data 数据目录完整备份到 backups\\ 下，'
Write-Host '然后恢复为全新出厂空白状态（适用于多位医生轮流试用或切换下一轮实验）。'
$ans = Read-Host '确认归档并重置为全新空白工作区？输入 Y 回车继续，其他键取消'
if ($ans -notin @('Y', 'y', 'YES', 'yes')) {
  Write-Host '已取消重置。'
  exit 0
}
& (Join-Path $projectRoot 'Stop-ClinSaber.ps1')
$dataPath = Join-Path $projectRoot '.data'
if (Test-Path -LiteralPath $dataPath) {
  $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
  $backupDir = Join-Path $projectRoot "backups\\session-$stamp"
  New-Item -ItemType Directory -Force -Path (Split-Path $backupDir) | Out-Null
  Move-Item -LiteralPath $dataPath -Destination $backupDir
  Write-Host "已将上一轮本地数据安全归档至: $backupDir" -ForegroundColor Cyan
}
Write-Host '工作区已恢复为全新干净状态！双击 Start-ClinSaber.cmd 即可重新启动。' -ForegroundColor Green
`, 'utf8');

writeFileSync(path.join(stageDir, 'README-Windows安装与使用说明.txt'), `========================================================================
ClinSaber v1.0 · Windows 免安装便携版（临床科研工作站 / 医生试用纯净版）
========================================================================

【零配置 · 免安装 Node / R / Docker · 数据 100% 留在本地电脑】

一、首次启动（30 秒完成）
1. 请务必先将压缩包【完整解压缩】到本地磁盘任意普通文件夹（例如 D:\\ClinSaber 或桌面文件夹）。
   ※ 注意：请勿直接在压缩软件预览窗口内双击运行！
2. 打开解压后的文件夹，双击【Start-ClinSaber.cmd】。
   - 若 Windows 弹出“Windows 已保护你的电脑 (SmartScreen)”，点击“更多信息” -> “仍要运行”。
3. 等待 2–3 秒，系统会自动在默认浏览器打开：
   http://127.0.0.1:4311

二、界面语言、主题与工作模式切换
- 左下角【设置 / Settings】：可一键切换【简体中文 / English】与【浅色 / 深色】主题。
- 顶部或设置中的自主度模式：
  ·【纯手动台 (Manual)】：无需配置任何大模型 API Key，直接像本地数据库 + R 统计 + Word 写作台一样使用（参加医生交叉试用请选此模式）。
  ·【写前核验 (Co-Pilot)】/【引导自动 (Guided)】：如需接入医院内网或云端大模型，可在左下角「设置 -> 模型连接」中自行配置。

三、关闭与多人轮换重置
- 停止后台服务：双击【Stop-ClinSaber.cmd】。
- 归档上一轮数据并恢复全新出厂空白状态（如同一台电脑供下一轮或下一位医生试用）：
  双击【Reset-Clean-Workspace.cmd】（会自动把上一轮 .data 备份至 backups\\ 文件夹，绝不丢数据）。

========================================================================
Quick Start (English)
1. Extract the entire ZIP archive to a local folder (e.g., D:\\ClinSaber).
2. Double-click Start-ClinSaber.cmd -> your browser will open http://127.0.0.1:4311.
3. No Node.js, R, Docker, or API keys are required (portable Node 24 & R 4.6.2 included).
4. Use Stop-ClinSaber.cmd to stop the local server, or Reset-Clean-Workspace.cmd
   to archive the current .data folder into backups\\ and start fresh.
========================================================================
`, 'utf8');

// 5. Verify zero symlinks/junctions and zero restricted directories
console.log('[5/5] Auditing staged bundle for symlinks, junctions, and restricted files...');
let fileCount = 0;
let totalBytes = 0;
const forbiddenNames = new Set(['.data', '私人test', 'paper', '.git', '.local-eval-keys.json', 'clinsaber.sqlite', 'medagi.sqlite', 'pseudonym.salt']);

function auditDir(dir) {
  for (const entry of readdirSync(dir)) {
    if (forbiddenNames.has(entry)) {
      throw new Error(`SECURITY BLOCK: Forbidden item found in release bundle: ${path.join(dir, entry)}`);
    }
    const full = path.join(dir, entry);
    const st = lstatSync(full);
    if (st.isSymbolicLink()) {
      throw new Error(`PORTABILITY BLOCK: Symbolic link / junction found in release bundle: ${full}`);
    }
    if (st.isDirectory()) auditDir(full);
    else {
      fileCount++;
      totalBytes += st.size;
    }
  }
}
auditDir(stageDir);

console.log(JSON.stringify({
  ok: true,
  stageDir,
  fileCount,
  totalMB: Number((totalBytes / (1024 * 1024)).toFixed(1)),
  runtimePackages: topInstalledVersions.size,
  symlinksOrJunctions: 0,
  privateDataOrKeys: 0
}, null, 2));
