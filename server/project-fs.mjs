import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { dataDir, db, events, get, list, put, root } from './store.mjs';
import { tiptapDocToMarkdown, upgradeLegacyMarkdownDoc } from './markdown.mjs';

export const projectsFsRoot = path.join(dataDir, 'projects');
export const legacyDocumentsBlobDir = path.join(dataDir, 'documents');
export const legacyAnalysesRunDir = path.join(dataDir, 'analyses');
export const STATISTICAL_ANALYSES_DIR = 'Statistical_Analyses';
const LEGACY_ANALYSES_DIR = 'analyses';
const LEGACY_DOCUMENTS_DIR = 'documents';
export const NATIVE_MANUSCRIPT_EXT = '.csmd';
const LEGACY_NATIVE_MANUSCRIPT_EXT = '.csm.json';

export const TEXT_PREVIEW_FORMATS = new Set([
  'html', 'htm', 'txt', 'md', 'markdown', 'json', 'csv', 'tsv',
  'r', 'rmd', 'qmd', 'py', 'sql', 'yml', 'yaml', 'xml', 'bib', 'ris',
  'tex', 'log', 'sh', 'ps1', 'ini', 'toml', 'cfg', 'conf', 'js', 'ts', 'css'
]);
export const IMAGE_PREVIEW_FORMATS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']);
export const RICH_PREVIEW_FORMATS = new Set(['docx', 'pptx', 'pdf']);

const ANALYSIS_RUN_ARTIFACTS = [
  'cohort.csv',
  'analysis.R',
  'summary.csv',
  'figure.svg',
  'figure.png',
  'figure-layout.json',
  'pvalue.txt',
  'pmeta.json',
  'derived.csv'
];

const MIME_BY_FORMAT = {
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  markdown: 'text/plain; charset=utf-8',
  json: 'application/json; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  tsv: 'text/tab-separated-values; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  doc: 'application/msword',
  ppt: 'application/vnd.ms-powerpoint',
  xls: 'application/vnd.ms-excel',
  zip: 'application/zip'
};

const WINDOWS_RESERVED_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i;
const IGNORED_DISK_NAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);
const IGNORED_SCANNED_DIR_NAMES = new Set(['.git', '.svn', '.hg', 'node_modules', '.rproj.user', '__pycache__']);

db.exec(`
CREATE TABLE IF NOT EXISTS asset_fs_paths (
  kind TEXT NOT NULL,
  id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  rel_path TEXT NOT NULL,
  abs_path TEXT,
  disk_name TEXT NOT NULL,
  synced_version INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(kind, id)
);
CREATE INDEX IF NOT EXISTS asset_fs_paths_by_project ON asset_fs_paths(project_id, kind);
CREATE INDEX IF NOT EXISTS asset_fs_paths_by_rel ON asset_fs_paths(rel_path);
`);
const fsTableCols = db.prepare('PRAGMA table_info(asset_fs_paths)').all();
if (!fsTableCols.some(c => c.name === 'abs_path')) {
  db.exec('ALTER TABLE asset_fs_paths ADD COLUMN abs_path TEXT;');
}

const stmtGetPath = db.prepare('SELECT * FROM asset_fs_paths WHERE kind=? AND id=?');
const stmtUpsertPath = db.prepare(`
  INSERT INTO asset_fs_paths(kind, id, project_id, rel_path, abs_path, disk_name, synced_version)
  VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(kind, id) DO UPDATE SET
    project_id=excluded.project_id,
    rel_path=excluded.rel_path,
    abs_path=excluded.abs_path,
    disk_name=excluded.disk_name,
    synced_version=excluded.synced_version
`);
const stmtDeletePath = db.prepare('DELETE FROM asset_fs_paths WHERE kind=? AND id=?');
const stmtListByProject = db.prepare('SELECT * FROM asset_fs_paths WHERE project_id=?');
const stmtListByKind = db.prepare('SELECT * FROM asset_fs_paths WHERE kind=?');

const syncingProjects = new Set();
let globalSyncing = false;

export function normalizeFileFormat(rawTitleOrExt = '') {
  const s = String(rawTitleOrExt || '').trim();
  if (!s) return 'bin';
  const ext = s.includes('.')
    ? path.extname(s).replace(/^\./, '').toLowerCase()
    : s.replace(/^\./, '').toLowerCase();
  if (!ext) return 'bin';
  if (ext === 'htm') return 'html';
  return ext.slice(0, 24);
}

export function isEditableTextFormat(format = '') {
  return TEXT_PREVIEW_FORMATS.has(String(format || '').toLowerCase());
}

export function isImagePreviewFormat(format = '') {
  return IMAGE_PREVIEW_FORMATS.has(String(format || '').toLowerCase());
}

export function isPreviewableFileFormat(format = '') {
  const fmt = String(format || '').toLowerCase();
  return RICH_PREVIEW_FORMATS.has(fmt) || IMAGE_PREVIEW_FORMATS.has(fmt) || TEXT_PREVIEW_FORMATS.has(fmt);
}

export function mimeForFileFormat(format = '') {
  const fmt = String(format || '').toLowerCase();
  if (Object.hasOwn(MIME_BY_FORMAT, fmt)) return MIME_BY_FORMAT[fmt];
  if (TEXT_PREVIEW_FORMATS.has(fmt)) return 'text/plain; charset=utf-8';
  return 'application/octet-stream';
}

function ownerProjectOf(record) {
  return record?.projectId ?? 'followup';
}

function toPosixSlash(p) {
  return String(p || '').split(path.sep).join('/');
}

function sameFsPath(a, b) {
  if (!a || !b) return false;
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

function isInsideDir(childAbs, parentAbs) {
  const c = path.resolve(childAbs);
  const p = path.resolve(parentAbs);
  if (process.platform === 'win32') {
    const cl = c.toLowerCase();
    const pl = p.toLowerCase();
    return cl === pl || cl.startsWith(pl.endsWith('\\') ? pl : pl + '\\');
  }
  return c === p || c.startsWith(p.endsWith('/') ? p : p + '/');
}

export function toPosixRel(absPath, customProject = false) {
  const resolved = path.resolve(absPath);
  if (!customProject && isInsideDir(resolved, dataDir)) {
    return toPosixSlash(path.relative(dataDir, resolved));
  }
  return toPosixSlash(resolved);
}

export function fromPosixRel(relOrAbsPath) {
  const raw = String(relOrAbsPath || '').trim();
  if (!raw) throw Object.assign(new Error('空路径。'), { status: 400 });
  if (/^[A-Za-z]:[\\/]/.test(raw) || (process.platform !== 'win32' && raw.startsWith('/'))) {
    return path.resolve(raw);
  }
  const resolvedData = path.resolve(dataDir);
  const abs = path.resolve(resolvedData, ...raw.split('/').filter(Boolean));
  if (!isInsideDir(abs, resolvedData)) {
    throw Object.assign(new Error('非法的文件存储路径。'), { status: 400 });
  }
  return abs;
}

function rowAbsPath(row) {
  if (!row) return null;
  if (row.abs_path) return path.resolve(row.abs_path);
  if (row.rel_path) return fromPosixRel(row.rel_path);
  return null;
}

export function sanitizeSegment(raw, maxLen = 52, fallback = 'untitled') {
  let clean = String(raw ?? '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!clean) clean = fallback;
  if (WINDOWS_RESERVED_NAME.test(clean)) clean = `_${clean}`;
  if (clean.length > maxLen) {
    clean = clean.slice(0, maxLen).trim().replace(/[. ]+$/g, '') || fallback;
  }
  return clean;
}

export function getDefaultProjectsParentDir() {
  const saved = get('settings', 'project_storage')?.defaultParentDir;
  if (saved && typeof saved === 'string' && path.isAbsolute(saved)) {
    return path.resolve(saved);
  }
  if (process.env.CLINSABER_PROJECTS_DIR && path.isAbsolute(process.env.CLINSABER_PROJECTS_DIR)) {
    return path.resolve(process.env.CLINSABER_PROJECTS_DIR);
  }
  if (path.basename(dataDir) !== '.data') return path.join(path.dirname(dataDir), path.basename(dataDir) + '-projects');
  const oldRoot = path.dirname(dataDir);
  if (existsSync(path.join(oldRoot, 'projects'))) return path.join(oldRoot, 'projects');
  return path.join(os.homedir(), 'Documents', 'ClinSaber', 'Projects');
}

export function saveDefaultProjectsParentDir(parentDir) {
  if (!parentDir || typeof parentDir !== 'string' || !path.isAbsolute(parentDir)) return;
  const normalized = path.resolve(parentDir);
  if (isInsideDir(normalized, dataDir)) return;
  const prev = get('settings', 'project_storage') || {};
  if (prev.defaultParentDir !== normalized) {
    put('settings', 'project_storage', { ...prev, defaultParentDir: normalized });
  }
}

export function validateAndResolveProjectDir(rawDir, {
  projectName = '',
  appendProjectName = false,
  autoDisambiguate = false,
  excludeProjectId = null
} = {}) {
  const raw = String(rawDir || '').trim();
  if (!raw) throw new Error('请选择或输入有效的项目文件夹路径。');
  if (raw.includes('\0')) throw new Error('项目文件夹路径包含非法字符。');
  // Block Windows UNC/SMB network paths to prevent NTLM/SMB credential egress
  if (raw.startsWith('\\\\') || (process.platform === 'win32' && raw.startsWith('//'))) {
    throw new Error('为保障患者数据本地不出域，项目目录仅支持本机磁盘路径，不支持网络共享（UNC）路径。');
  }
  if (!path.isAbsolute(raw)) {
    throw new Error('请输入完整的本机绝对路径（例如 D:\\科研项目\\项目名）。');
  }

  let resolved = path.resolve(raw);
  const safeProjSeg = sanitizeSegment(projectName || 'project', 48, 'project');

  // If pointed directly at ClinSaber's own engine source root, place inside <root>/projects/<name>
  if (sameFsPath(resolved, root)) {
    resolved = path.join(resolved, 'projects', safeProjSeg);
  } else if (appendProjectName && projectName) {
    if (path.basename(resolved).toLowerCase() !== safeProjSeg.toLowerCase()) {
      resolved = path.join(resolved, safeProjSeg);
    }
  }

  const parsed = path.parse(resolved);
  if (sameFsPath(resolved, parsed.root)) {
    throw new Error('不能直接将磁盘根目录设为单个项目目录，请选择或新建子文件夹。');
  }
  const homeDir = os.homedir();
  if (homeDir && sameFsPath(resolved, homeDir)) {
    throw new Error('不能直接将系统用户主目录设为单个项目目录，请选择具体项目子文件夹。');
  }

  const forbiddenDirs = [
    dataDir,
    ...['server', 'src', 'node_modules', '.runtime', '.git', 'dist', 'tests', 'packs', 'tool-packs'].map(d => path.join(root, d)),
    ...(process.platform === 'win32'
      ? [
          process.env.SystemRoot || 'C:\\Windows',
          process.env.ProgramFiles || 'C:\\Program Files',
          process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
          'C:\\Users'
        ]
      : ['/etc', '/usr', '/bin', '/sbin', '/var', '/System'])
  ];
  for (const bad of forbiddenDirs) {
    if (!bad) continue;
    if (sameFsPath(resolved, bad) || (bad !== 'C:\\Users' && isInsideDir(resolved, bad) && !sameFsPath(bad, dataDir))) {
      throw new Error('不能将系统目录或工作站程序内部源码目录设为项目文件夹。');
    }
  }

  const otherActiveProjects = list('project').filter(p => !p.deletedAt && p.id !== excludeProjectId);
  const occupiedBy = target => otherActiveProjects.find(p => p.projectDir && sameFsPath(p.projectDir, target));

  const conflict = occupiedBy(resolved);
  if (conflict) {
    if (!autoDisambiguate) {
      throw new Error(`该文件夹已被项目「${conflict.name}」使用，请选择独立文件夹或勾选建立同名子文件夹。`);
    }
    const subCandidate = path.join(resolved, safeProjSeg);
    if (!occupiedBy(subCandidate)) {
      resolved = subCandidate;
    } else {
      resolved = path.join(resolved, `${safeProjSeg} (${randomUUID().slice(0, 6)})`);
    }
  }

  return resolved;
}

export async function pickNativeFolderDialog({ initialDir = '' } = {}) {
  const startDir = initialDir && path.isAbsolute(initialDir) && existsSync(initialDir)
    ? path.resolve(initialDir)
    : getDefaultProjectsParentDir();

  if (process.platform === 'win32') {
    const psScript = [
      '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$owner = New-Object System.Windows.Forms.Form',
      '$owner.TopMost = $true',
      '$owner.ShowInTaskbar = $false',
      '$owner.Width = 0; $owner.Height = 0',
      '$owner.StartPosition = [System.Windows.Forms.FormStartPosition]::Manual',
      '$owner.Location = New-Object System.Drawing.Point(-2000, -2000)',
      '$owner.Show(); $owner.Activate()',
      '$dlg = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$dlg.Description = "选择 ClinSaber 研究项目存放文件夹（支持新建文件夹）"',
      '$dlg.ShowNewFolderButton = $true',
      'if ($env:CS_PICKER_INIT -and (Test-Path -LiteralPath $env:CS_PICKER_INIT)) { $dlg.SelectedPath = $env:CS_PICKER_INIT }',
      '$res = $dlg.ShowDialog($owner)',
      '$owner.Close(); $owner.Dispose()',
      'if ($res -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($dlg.SelectedPath) }'
    ].join('; ');

    return new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-Sta', '-ExecutionPolicy', 'Bypass', '-Command', psScript], {
        windowsHide: true,
        env: { ...process.env, CS_PICKER_INIT: existsSync(startDir) ? startDir : '' }
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', d => { stdout += d.toString('utf8'); });
      child.stderr.on('data', d => { stderr += d.toString('utf8'); });
      child.once('error', err => reject(new Error(`无法启动系统文件夹选择器：${err.message}`)));
      child.once('close', code => {
        const picked = stdout.trim();
        if (code !== 0 && !picked) {
          return reject(new Error(`系统文件夹选择器返回异常：${stderr.trim().slice(0, 180) || code}`));
        }
        if (!picked) return resolve({ cancelled: true, path: null, defaultParentDir: getDefaultProjectsParentDir() });
        const normalized = path.resolve(picked);
        return resolve({ cancelled: false, path: normalized, defaultParentDir: normalized });
      });
    });
  }

  if (process.platform === 'darwin') {
    return new Promise(resolve => {
      const child = spawn('/usr/bin/osascript', ['-e', 'POSIX path of (choose folder with prompt "Select ClinSaber Project Folder")']);
      let out = '';
      child.stdout.on('data', d => { out += d.toString('utf8'); });
      child.once('close', code => {
        const picked = out.trim();
        if (code !== 0 || !picked) return resolve({ cancelled: true, path: null, defaultParentDir: getDefaultProjectsParentDir() });
        return resolve({ cancelled: false, path: path.resolve(picked), defaultParentDir: path.resolve(picked) });
      });
      child.once('error', () => resolve({ cancelled: true, path: null, defaultParentDir: getDefaultProjectsParentDir() }));
    });
  }

  return new Promise(resolve => {
    const child = spawn('zenity', ['--file-selection', '--directory', '--title=Select ClinSaber Project Folder']);
    let out = '';
    child.stdout.on('data', d => { out += d.toString('utf8'); });
    child.once('close', code => {
      const picked = out.trim();
      if (code !== 0 || !picked) return resolve({ cancelled: true, path: null, defaultParentDir: getDefaultProjectsParentDir() });
      return resolve({ cancelled: false, path: path.resolve(picked), defaultParentDir: path.resolve(picked) });
    });
    child.once('error', () => resolve({ cancelled: true, path: null, defaultParentDir: getDefaultProjectsParentDir() }));
  });
}

function isNativeManuscriptFilename(filename = '') {
  const lower = String(filename || '').toLowerCase();
  return lower.endsWith(NATIVE_MANUSCRIPT_EXT) || lower.endsWith(LEGACY_NATIVE_MANUSCRIPT_EXT);
}

function stripNativeManuscriptExt(filename = '') {
  const s = String(filename || '');
  if (s.toLowerCase().endsWith(LEGACY_NATIVE_MANUSCRIPT_EXT)) return s.slice(0, -LEGACY_NATIVE_MANUSCRIPT_EXT.length);
  if (s.toLowerCase().endsWith(NATIVE_MANUSCRIPT_EXT)) return s.slice(0, -NATIVE_MANUSCRIPT_EXT.length);
  return s;
}

function splitFileStemAndExt(rawTitle, format, { preserveExactDiskName = false } = {}) {
  const trimmed = String(rawTitle ?? '').trim() || 'untitled';
  if (isNativeManuscriptFilename(trimmed)) {
    const stem = stripNativeManuscriptExt(trimmed);
    return { stem: sanitizeSegment(stem, 56, 'manuscript'), ext: NATIVE_MANUSCRIPT_EXT };
  }
  const rawExt = path.extname(trimmed);
  const cleanFmt = String(format || '').toLowerCase();
  if (rawExt && rawExt.length <= 25) {
    const stemPart = trimmed.slice(0, -rawExt.length);
    const safeExt = '.' + sanitizeSegment(rawExt.slice(1), 20, 'bin');
    return { stem: sanitizeSegment(stemPart, 60, 'file'), ext: safeExt };
  }
  if (preserveExactDiskName || !cleanFmt || cleanFmt === 'bin') {
    return { stem: sanitizeSegment(trimmed, 64, 'file'), ext: '' };
  }
  return {
    stem: sanitizeSegment(trimmed, 60, 'file'),
    ext: '.' + sanitizeSegment(cleanFmt, 20, 'bin')
  };
}

function allocateUniqueDiskName({ desiredStem, ext = '', id, usedLower, prevDiskName = '', parentAbsLen = 0 }) {
  const dynamicMax = parentAbsLen > 185 ? 24 : parentAbsLen > 155 ? 38 : 60;
  const stem = sanitizeSegment(desiredStem, dynamicMax, 'item');
  const candidate = `${stem}${ext}`;
  if (prevDiskName && prevDiskName.toLowerCase() === candidate.toLowerCase() && !usedLower.has(prevDiskName.toLowerCase())) {
    usedLower.add(prevDiskName.toLowerCase());
    return prevDiskName;
  }
  if (!usedLower.has(candidate.toLowerCase())) {
    usedLower.add(candidate.toLowerCase());
    return candidate;
  }
  const shortTag = sanitizeSegment(String(id || randomUUID()).slice(0, 6), 10, 'dup');
  const suffixed = `${sanitizeSegment(stem, Math.max(12, dynamicMax - 9), 'item')} (${shortTag})${ext}`;
  if (!usedLower.has(suffixed.toLowerCase())) {
    usedLower.add(suffixed.toLowerCase());
    return suffixed;
  }
  const fullTag = sanitizeSegment(String(id || randomUUID()).slice(0, 12), 14, 'dup');
  const fallback = `${sanitizeSegment(stem, Math.max(10, dynamicMax - 15), 'item')} (${fullTag})${ext}`;
  usedLower.add(fallback.toLowerCase());
  return fallback;
}

export function hardlinkOrCopyFile(srcPath, dstPath) {
  if (!existsSync(srcPath)) return false;
  const resolvedSrc = path.resolve(srcPath);
  const resolvedDst = path.resolve(dstPath);
  if (sameFsPath(resolvedSrc, resolvedDst)) return true;
  mkdirSync(path.dirname(resolvedDst), { recursive: true });
  try {
    if (existsSync(resolvedDst)) {
      const sStat = statSync(resolvedSrc);
      const dStat = statSync(resolvedDst);
      if (sStat.ino && sStat.ino === dStat.ino && sStat.dev === dStat.dev) return true;
      unlinkSync(resolvedDst);
    }
    linkSync(resolvedSrc, resolvedDst);
    return true;
  } catch {
    try {
      copyFileSync(resolvedSrc, resolvedDst);
      return true;
    } catch {
      return false;
    }
  }
}

function safeMovePathOnDisk(oldAbs, newAbs) {
  if (!oldAbs || !existsSync(oldAbs)) return false;
  const src = path.resolve(oldAbs);
  const dst = path.resolve(newAbs);
  if (src === dst) return true;
  mkdirSync(path.dirname(dst), { recursive: true });
  if (src.toLowerCase() === dst.toLowerCase()) {
    const hop = `${dst}.__rename_${randomUUID().slice(0, 6)}`;
    try {
      renameSync(src, hop);
      renameSync(hop, dst);
      return true;
    } catch {
      return false;
    }
  }
  if (existsSync(dst)) return false;
  try {
    renameSync(src, dst);
    return true;
  } catch {
    try {
      cpSync(src, dst, { recursive: true });
      rmSync(src, { recursive: true, force: true });
      return true;
    } catch {
      return false;
    }
  }
}

export function serializeNativeDocumentCsmd(doc) {
  const normalizedContent = upgradeLegacyMarkdownDoc(doc.content);
  const markdown = tiptapDocToMarkdown(normalizedContent);
  const bilingual = doc.bilingual || null;
  const secondaryMarkdown = bilingual?.enabled
    ? (typeof bilingual.secondaryMarkdown === 'string' ? bilingual.secondaryMarkdown : (bilingual.sourceMarkdown || ''))
    : undefined;
  return JSON.stringify({
    schema: 'clinsaber-manuscript/v1',
    format: 'csmd',
    id: doc.id,
    projectId: ownerProjectOf(doc),
    folderId: doc.folderId || null,
    title: doc.title,
    version: doc.version || 1,
    updated: doc.updated || new Date().toISOString(),
    citationStyle: doc.citationStyle || 'vancouver',
    markdown,
    ...(secondaryMarkdown !== undefined ? { secondaryMarkdown } : {}),
    content: doc.content || { type: 'doc', content: [{ type: 'paragraph' }] },
    bilingual,
    analysisIds: doc.analysisIds || [],
    analysisLinks: doc.analysisLinks || {},
    citationIds: doc.citationIds || [],
    ...(doc.sourceFileId ? { sourceFileId: doc.sourceFileId, sourceFileTitle: doc.sourceFileTitle } : {})
  }, null, 2) + '\n';
}

function shouldIgnoreScannedEntry(name) {
  const n = String(name || '').trim();
  if (!n) return true;
  const lower = n.toLowerCase();
  if (IGNORED_DISK_NAMES.has(lower)) return true;
  if (n.startsWith('~$') || n.startsWith('.~')) return true;
  if (lower.endsWith('.bi-cache.json') || lower.endsWith('.clinsaber.tmp')) return true;
  if (n.includes('__rename_')) return true;
  return false;
}

function mergeMoveDirContents(srcDir, dstDir) {
  if (!existsSync(srcDir)) return;
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    const srcChild = path.join(srcDir, entry.name);
    const dstChild = path.join(dstDir, entry.name);
    if (!existsSync(dstChild)) {
      safeMovePathOnDisk(srcChild, dstChild);
    } else if (entry.isDirectory() && statSync(dstChild).isDirectory()) {
      mergeMoveDirContents(srcChild, dstChild);
      try {
        if (existsSync(srcChild) && readdirSync(srcChild).length === 0) rmdirSync(srcChild);
      } catch { /* ignore */ }
    }
  }
  try {
    if (existsSync(srcDir) && readdirSync(srcDir).length === 0) rmdirSync(srcDir);
  } catch { /* ignore */ }
}

function migrateLegacyProjectDirLayout(projectId, projAbs, customProject = false) {
  if (!existsSync(projAbs)) return;
  const rows = stmtListByProject.all(projectId);

  // 1. Upgrade legacy <projectDir>/analyses -> <projectDir>/Statistical_Analyses
  const legacyAnaAbs = path.join(projAbs, LEGACY_ANALYSES_DIR);
  const nextAnaAbs = path.join(projAbs, STATISTICAL_ANALYSES_DIR);
  const hasLegacyAnaRows = rows.some(r =>
    (r.kind === 'analysis' || r.kind === 'folder:analysis')
    && rowAbsPath(r)
    && isInsideDir(rowAbsPath(r), legacyAnaAbs)
  );
  if (existsSync(legacyAnaAbs) && (hasLegacyAnaRows || isInsideDir(projAbs, projectsFsRoot) || !existsSync(nextAnaAbs))) {
    if (!existsSync(nextAnaAbs)) {
      safeMovePathOnDisk(legacyAnaAbs, nextAnaAbs);
    } else {
      mergeMoveDirContents(legacyAnaAbs, nextAnaAbs);
    }
  }
  if (hasLegacyAnaRows) {
    for (const r of rows) {
      if (r.kind !== 'analysis' && r.kind !== 'folder:analysis') continue;
      const oldAbs = rowAbsPath(r);
      if (oldAbs && isInsideDir(oldAbs, legacyAnaAbs)) {
        const subRel = path.relative(legacyAnaAbs, oldAbs);
        const migratedAbs = subRel ? path.join(nextAnaAbs, subRel) : nextAnaAbs;
        stmtUpsertPath.run(r.kind, r.id, projectId, toPosixRel(migratedAbs, customProject), migratedAbs, r.disk_name, r.synced_version);
      }
    }
  }

  // 2. Flatten legacy <projectDir>/documents/* -> <projectDir>/* (unless user explicitly created a root folder named "documents")
  const legacyDocsAbs = path.join(projAbs, LEGACY_DOCUMENTS_DIR);
  const hasUserRootDocumentsFolder = list('asset_folder').some(f =>
    ownerProjectOf(f) === projectId
    && f.area === 'document'
    && !f.isRoot
    && !f.deletedAt
    && !f.parentId
    && String(f.name || '').trim().toLowerCase() === LEGACY_DOCUMENTS_DIR
  );
  if (hasUserRootDocumentsFolder) return;

  const hasLegacyDocRows = rows.some(r =>
    (r.kind === 'document' || r.kind === 'document_file' || r.kind === 'folder:document')
    && rowAbsPath(r)
    && isInsideDir(rowAbsPath(r), legacyDocsAbs)
  );
  if (existsSync(legacyDocsAbs) && (hasLegacyDocRows || isInsideDir(projAbs, projectsFsRoot))) {
    mergeMoveDirContents(legacyDocsAbs, projAbs);
  }
  if (hasLegacyDocRows) {
    for (const r of rows) {
      if (r.kind !== 'document' && r.kind !== 'document_file' && r.kind !== 'folder:document') continue;
      const oldAbs = rowAbsPath(r);
      if (oldAbs && isInsideDir(oldAbs, legacyDocsAbs) && !sameFsPath(oldAbs, legacyDocsAbs)) {
        const subRel = path.relative(legacyDocsAbs, oldAbs);
        const migratedAbs = path.join(projAbs, subRel);
        stmtUpsertPath.run(r.kind, r.id, projectId, toPosixRel(migratedAbs, customProject), migratedAbs, r.disk_name, r.synced_version);
      }
    }
  }
}

function ensureAllProjectRootDirs() {
  mkdirSync(projectsFsRoot, { recursive: true });
  const allProjects = list('project')
    .filter(p => !p.deletedAt)
    .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || String(a.id).localeCompare(String(b.id)));
  const existingRows = new Map(stmtListByKind.all('project').map(r => [r.id, r]));
  const activeIds = new Set(allProjects.map(p => p.id));

  for (const [pid] of existingRows) {
    if (!activeIds.has(pid)) stmtDeletePath.run('project', pid);
  }

  const usedInternalLower = new Set();
  const result = new Map();

  for (const proj of allProjects) {
    const prev = existingRows.get(proj.id);
    const prevAbs = rowAbsPath(prev);
    const hasCustomDir = Boolean(proj.projectDir && typeof proj.projectDir === 'string' && path.isAbsolute(proj.projectDir));

    let nextAbs;
    let diskName;
    if (hasCustomDir) {
      nextAbs = path.resolve(proj.projectDir);
      diskName = path.basename(nextAbs) || sanitizeSegment(proj.name, 48, proj.id);
    } else {
      diskName = allocateUniqueDiskName({
        desiredStem: sanitizeSegment(proj.name, 48, proj.id),
        ext: '',
        id: proj.id,
        usedLower: usedInternalLower,
        prevDiskName: (!prevAbs || isInsideDir(prevAbs, projectsFsRoot)) ? (prev?.disk_name || '') : ''
      });
      nextAbs = path.join(projectsFsRoot, diskName);
    }

    const nextRel = toPosixRel(nextAbs, hasCustomDir);

    // If an internal project was renamed (not a custom user-pinned directory), rename its directory on disk
    if (!hasCustomDir && prevAbs && !sameFsPath(prevAbs, nextAbs) && isInsideDir(prevAbs, projectsFsRoot)) {
      safeMovePathOnDisk(prevAbs, nextAbs);
    }

    mkdirSync(nextAbs, { recursive: true });
    migrateLegacyProjectDirLayout(proj.id, nextAbs, hasCustomDir);
    mkdirSync(path.join(nextAbs, STATISTICAL_ANALYSES_DIR), { recursive: true });

    if (!prev || prev.rel_path !== nextRel || prev.abs_path !== nextAbs || prev.disk_name !== diskName || prev.synced_version !== (proj.version || 1)) {
      stmtUpsertPath.run('project', proj.id, proj.id, nextRel, nextAbs, diskName, proj.version || 1);
    }
    result.set(proj.id, { relPath: nextRel, absPath: nextAbs, diskName, custom: hasCustomDir });
  }
  return result;
}

function assertInsideProjectRoot(targetAbs, projectAbs) {
  const resolved = path.resolve(targetAbs);
  if (!isInsideDir(resolved, projectAbs)) {
    throw Object.assign(new Error('路径超出当前项目文件夹边界。'), { status: 400 });
  }
  return resolved;
}

function syncAreaFolders(projectId, projEntry, area, subRootName = '', { scanDisk = false } = {}) {
  const areaRootAbs = subRootName
    ? assertInsideProjectRoot(path.join(projEntry.absPath, subRootName), projEntry.absPath)
    : path.resolve(projEntry.absPath);
  const areaRootRel = toPosixRel(areaRootAbs, projEntry.custom);
  mkdirSync(areaRootAbs, { recursive: true });

  const allProjectRows = stmtListByProject.all(projectId).filter(r => r.kind === `folder:${area}`);
  const prevById = new Map(allProjectRows.map(r => [r.id, r]));

  const activeFolders = list('asset_folder')
    .filter(f => ownerProjectOf(f) === projectId && f.area === area && !f.isRoot && !f.deletedAt)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const activeIdSet = new Set(activeFolders.map(f => f.id));

  for (const [fid, prev] of prevById) {
    if (!activeIdSet.has(fid)) {
      try {
        const oldAbs = rowAbsPath(prev);
        if (
          oldAbs
          && !sameFsPath(oldAbs, projEntry.absPath)
          && !sameFsPath(oldAbs, areaRootAbs)
          && isInsideDir(oldAbs, projEntry.absPath)
          && existsSync(oldAbs)
          && readdirSync(oldAbs).length === 0
        ) {
          rmdirSync(oldAbs);
        }
      } catch { /* keep non-empty user directories intact */ }
      stmtDeletePath.run(`folder:${area}`, fid);
    }
  }

  const folderPathMap = new Map();
  const usedByParent = new Map();
  const getUsed = key => {
    const k = process.platform === 'win32' ? key.toLowerCase() : key;
    if (!usedByParent.has(k)) usedByParent.set(k, new Set());
    return usedByParent.get(k);
  };

  // Reserve Statistical_Analyses at the project root so document folders/files never collide with it
  if (sameFsPath(areaRootAbs, projEntry.absPath)) {
    getUsed(areaRootAbs).add(STATISTICAL_ANALYSES_DIR.toLowerCase());
  }

  const removedDiskFolderIds = new Set();
  const softDeleteMissingDiskFolder = f => {
    put('asset_folder', f.id, { ...f, deletedAt: new Date().toISOString() }, {
      actor: 'system',
      summary: `同步移除本地已移动或删除子目录：${f.name}`,
      projectId
    });
    stmtDeletePath.run(`folder:${area}`, f.id);
    activeIdSet.delete(f.id);
    removedDiskFolderIds.add(f.id);
  };

  const pending = [...activeFolders];
  let progressed = true;
  while (pending.length && progressed) {
    progressed = false;
    for (let i = 0; i < pending.length; i++) {
      const f = pending[i];
      if (f.parentId && removedDiskFolderIds.has(f.parentId)) {
        const orphanPrevAbs = rowAbsPath(prevById.get(f.id));
        if (f.diskDiscovered || !orphanPrevAbs || !existsSync(orphanPrevAbs)) {
          softDeleteMissingDiskFolder(f);
          pending.splice(i, 1);
          i--;
          progressed = true;
          continue;
        }
      }

      const parentId = f.parentId && activeIdSet.has(f.parentId) ? f.parentId : null;
      if (parentId && !folderPathMap.has(parentId)) continue;

      const parentAbs = parentId ? folderPathMap.get(parentId).absPath : areaRootAbs;
      const prev = prevById.get(f.id);
      const prevAbs = rowAbsPath(prev);
      const used = getUsed(parentAbs);
      const diskName = allocateUniqueDiskName({
        desiredStem: sanitizeSegment(f.name, 44, 'folder'),
        ext: '',
        id: f.id,
        usedLower: used,
        prevDiskName: prev?.disk_name || '',
        parentAbsLen: parentAbs.length
      });
      const nextAbs = assertInsideProjectRoot(path.join(parentAbs, diskName), projEntry.absPath);
      const nextRel = toPosixRel(nextAbs, projEntry.custom);

      if (f.diskDiscovered) {
        if (prevAbs && !sameFsPath(prevAbs, nextAbs) && isInsideDir(prevAbs, projEntry.absPath) && existsSync(prevAbs)) {
          safeMovePathOnDisk(prevAbs, nextAbs);
        }
        if (!existsSync(nextAbs)) {
          used.delete(diskName.toLowerCase());
          softDeleteMissingDiskFolder(f);
          pending.splice(i, 1);
          i--;
          progressed = true;
          continue;
        }
      } else {
        if (scanDisk && prev && prevAbs && sameFsPath(prevAbs, nextAbs) && !existsSync(nextAbs)) {
          used.delete(diskName.toLowerCase());
          softDeleteMissingDiskFolder(f);
          pending.splice(i, 1);
          i--;
          progressed = true;
          continue;
        }
        if (prevAbs && !sameFsPath(prevAbs, nextAbs) && isInsideDir(prevAbs, projEntry.absPath)) {
          safeMovePathOnDisk(prevAbs, nextAbs);
        }
        mkdirSync(nextAbs, { recursive: true });
      }

      if (!prev || prev.rel_path !== nextRel || prev.abs_path !== nextAbs || prev.disk_name !== diskName || prev.synced_version !== (f.version || 1)) {
        stmtUpsertPath.run(`folder:${area}`, f.id, projectId, nextRel, nextAbs, diskName, f.version || 1);
      }
      folderPathMap.set(f.id, { relPath: nextRel, absPath: nextAbs, diskName });
      pending.splice(i, 1);
      i--;
      progressed = true;
    }
  }

  for (const f of pending) {
    const prev = prevById.get(f.id);
    const prevAbs = rowAbsPath(prev);
    if (f.diskDiscovered || (scanDisk && (!prevAbs || !existsSync(prevAbs)))) {
      softDeleteMissingDiskFolder(f);
      continue;
    }
    const used = getUsed(areaRootAbs);
    const diskName = allocateUniqueDiskName({
      desiredStem: sanitizeSegment(f.name, 44, 'folder'),
      ext: '',
      id: f.id,
      usedLower: used,
      prevDiskName: prev?.disk_name || '',
      parentAbsLen: areaRootAbs.length
    });
    const nextAbs = assertInsideProjectRoot(path.join(areaRootAbs, diskName), projEntry.absPath);
    const nextRel = toPosixRel(nextAbs, projEntry.custom);
    mkdirSync(nextAbs, { recursive: true });
    stmtUpsertPath.run(`folder:${area}`, f.id, projectId, nextRel, nextAbs, diskName, f.version || 1);
    folderPathMap.set(f.id, { relPath: nextRel, absPath: nextAbs, diskName });
  }

  return { areaRootRel, areaRootAbs, folderPathMap, usedByParent, projEntry };
}

function mirrorAnalysisArtifactsToExplicitDir(analysis, explicitDirAbs) {
  mkdirSync(explicitDirAbs, { recursive: true });
  const runKey = analysis.runId || analysis.id;
  const legacyDir = path.join(legacyAnalysesRunDir, runKey);
  if (existsSync(legacyDir)) {
    const present = new Set();
    for (const entry of readdirSync(legacyDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      present.add(entry.name);
      hardlinkOrCopyFile(path.join(legacyDir, entry.name), path.join(explicitDirAbs, entry.name));
    }
    for (const artifact of ANALYSIS_RUN_ARTIFACTS) {
      if (!present.has(artifact) && existsSync(path.join(explicitDirAbs, artifact))) {
        try { unlinkSync(path.join(explicitDirAbs, artifact)); } catch { /* ignore */ }
      }
    }
  } else if (analysis.code && !existsSync(path.join(explicitDirAbs, 'analysis.R'))) {
    writeFileSync(path.join(explicitDirAbs, 'analysis.R'), String(analysis.code), 'utf8');
  }

  const metaPayload = {
    schema: 'clinsaber-analysis/v1',
    id: analysis.id,
    projectId: ownerProjectOf(analysis),
    folderId: analysis.folderId || null,
    name: analysis.name,
    type: analysis.type,
    status: analysis.status,
    tableId: analysis.tableId,
    tableName: analysis.tableName || '',
    sourceVersion: analysis.sourceVersion ?? null,
    n: analysis.n ?? 0,
    pValue: analysis.pValue ?? null,
    runId: runKey,
    updated: analysis.updated || analysis.finished || analysis.started || new Date().toISOString()
  };
  writeFileSync(path.join(explicitDirAbs, 'analysis.meta.json'), JSON.stringify(metaPayload, null, 2) + '\n', 'utf8');
}

function syncProjectAnalyses(projectId, folderCtx) {
  const { areaRootAbs, folderPathMap, usedByParent, projEntry } = folderCtx;
  const prevRows = new Map(stmtListByProject.all(projectId).filter(r => r.kind === 'analysis').map(r => [r.id, r]));
  const activeAnalyses = list('analysis')
    .filter(a => ownerProjectOf(a) === projectId && !a.deletedAt)
    .sort((a, b) => String(a.started || a.updated || a.id).localeCompare(String(b.started || b.updated || b.id)));
  const activeIds = new Set(activeAnalyses.map(a => a.id));

  for (const [aid, prev] of prevRows) {
    if (!activeIds.has(aid)) {
      try {
        const oldAbs = rowAbsPath(prev);
        if (oldAbs && isInsideDir(oldAbs, projEntry.absPath) && existsSync(oldAbs)) {
          rmSync(oldAbs, { recursive: true, force: true });
        }
      } catch { /* ignore */ }
      stmtDeletePath.run('analysis', aid);
    }
  }

  const getUsed = key => {
    const k = process.platform === 'win32' ? key.toLowerCase() : key;
    if (!usedByParent.has(k)) usedByParent.set(k, new Set());
    return usedByParent.get(k);
  };

  for (const a of activeAnalyses) {
    const parentInfo = a.folderId && folderPathMap.has(a.folderId) ? folderPathMap.get(a.folderId) : null;
    const parentAbs = parentInfo ? parentInfo.absPath : areaRootAbs;
    const prev = prevRows.get(a.id);
    const prevAbs = rowAbsPath(prev);
    const used = getUsed(parentAbs);
    const diskName = allocateUniqueDiskName({
      desiredStem: sanitizeSegment(a.name || a.type || 'analysis', 54, 'analysis'),
      ext: '',
      id: a.id,
      usedLower: used,
      prevDiskName: prev?.disk_name || '',
      parentAbsLen: parentAbs.length
    });
    const nextAbs = assertInsideProjectRoot(path.join(parentAbs, diskName), projEntry.absPath);
    const nextRel = toPosixRel(nextAbs, projEntry.custom);

    if (prevAbs && !sameFsPath(prevAbs, nextAbs) && existsSync(prevAbs)) {
      safeMovePathOnDisk(prevAbs, nextAbs);
    }

    const syncToken = (a.version || 1) * 1000 + (a.status === 'complete' ? 1 : 0);
    if (!existsSync(nextAbs) || !existsSync(path.join(nextAbs, 'analysis.meta.json')) || prev?.synced_version !== syncToken || prev?.abs_path !== nextAbs) {
      mirrorAnalysisArtifactsToExplicitDir(a, nextAbs);
    }
    if (!prev || prev.rel_path !== nextRel || prev.abs_path !== nextAbs || prev.disk_name !== diskName || prev.synced_version !== syncToken) {
      stmtUpsertPath.run('analysis', a.id, projectId, nextRel, nextAbs, diskName, syncToken);
    }
  }
}

function syncProjectDocumentsAndFiles(projectId, folderCtx, { scanDisk = true } = {}) {
  const { areaRootAbs, folderPathMap, usedByParent, projEntry } = folderCtx;
  const allRows = stmtListByProject.all(projectId);
  const prevDocs = new Map(allRows.filter(r => r.kind === 'document').map(r => [r.id, r]));
  const prevFiles = new Map(allRows.filter(r => r.kind === 'document_file').map(r => [r.id, r]));

  const activeDocs = list('document')
    .filter(d => ownerProjectOf(d) === projectId && !d.deletedAt)
    .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const activeDocIds = new Set(activeDocs.map(d => d.id));

  for (const [did, prev] of prevDocs) {
    if (!activeDocIds.has(did)) {
      try {
        const oldAbs = rowAbsPath(prev);
        if (oldAbs && existsSync(oldAbs)) unlinkSync(oldAbs);
      } catch { /* ignore */ }
      stmtDeletePath.run('document', did);
    }
  }

  const activeFiles = list('document_file')
    .filter(f => ownerProjectOf(f) === projectId && !f.deletedAt)
    .sort((a, b) => String(a.createdAt || a.id).localeCompare(String(b.createdAt || b.id)));
  const activeFileIds = new Set(activeFiles.map(f => f.id));

  for (const [fid, prev] of prevFiles) {
    if (!activeFileIds.has(fid)) {
      try {
        const oldAbs = rowAbsPath(prev);
        if (oldAbs && existsSync(oldAbs)) {
          const legacyBackup = path.join(legacyDocumentsBlobDir, fid);
          if (!existsSync(legacyBackup)) hardlinkOrCopyFile(oldAbs, legacyBackup);
          unlinkSync(oldAbs);
        }
      } catch { /* ignore */ }
      stmtDeletePath.run('document_file', fid);
    }
  }

  const getUsed = key => {
    const k = process.platform === 'win32' ? key.toLowerCase() : key;
    if (!usedByParent.has(k)) usedByParent.set(k, new Set());
    return usedByParent.get(k);
  };

  const claimedAbsKey = new Map(); // normalizedAbsKey -> { kind, id, record }
  const normKey = abs => (process.platform === 'win32' ? path.resolve(abs).toLowerCase() : path.resolve(abs));
  const deferredMissingDocs = new Map(); // docId -> { doc, nextAbs, nextRel, diskName, used }

  // 1. Reconcile Native Research Manuscripts (<title>.csmd, automatically upgrading any legacy .csm.json!)
  for (const d of activeDocs) {
    const parentInfo = d.folderId && folderPathMap.has(d.folderId) ? folderPathMap.get(d.folderId) : null;
    const parentAbs = parentInfo ? parentInfo.absPath : areaRootAbs;
    const prev = prevDocs.get(d.id);
    const prevAbs = rowAbsPath(prev);
    const used = getUsed(parentAbs);
    const prevDisk = prev?.disk_name?.toLowerCase().endsWith(NATIVE_MANUSCRIPT_EXT) ? prev.disk_name : '';
    const diskName = allocateUniqueDiskName({
      desiredStem: sanitizeSegment(d.title || '研究文稿', 56, 'manuscript'),
      ext: NATIVE_MANUSCRIPT_EXT,
      id: d.id,
      usedLower: used,
      prevDiskName: prevDisk,
      parentAbsLen: parentAbs.length
    });
    const nextAbs = assertInsideProjectRoot(path.join(parentAbs, diskName), projEntry.absPath);
    const nextRel = toPosixRel(nextAbs, projEntry.custom);

    if (prevAbs && !sameFsPath(prevAbs, nextAbs) && existsSync(prevAbs)) {
      if (!safeMovePathOnDisk(prevAbs, nextAbs)) {
        try { unlinkSync(prevAbs); } catch { /* ignore */ }
      }
    }

    // If a previously synced .csmd disappeared from its old path during a disk scan, defer materializing until walk() checks if the user moved it into a subfolder
    if (scanDisk && prev && prevAbs && sameFsPath(prevAbs, nextAbs) && !existsSync(nextAbs)) {
      deferredMissingDocs.set(d.id, { doc: d, nextAbs, nextRel, diskName, used });
      continue;
    }

    if (!existsSync(nextAbs) || prev?.synced_version !== (d.version || 1) || prev?.abs_path !== nextAbs || prev?.disk_name !== diskName) {
      mkdirSync(path.dirname(nextAbs), { recursive: true });
      writeFileSync(nextAbs, serializeNativeDocumentCsmd(d), 'utf8');
    }
    if (!prev || prev.rel_path !== nextRel || prev.abs_path !== nextAbs || prev.disk_name !== diskName || prev.synced_version !== (d.version || 1)) {
      stmtUpsertPath.run('document', d.id, projectId, nextRel, nextAbs, diskName, d.version || 1);
    }
    claimedAbsKey.set(normKey(nextAbs), { kind: 'document', id: d.id, record: d });
  }

  // 2. Reconcile Project Files (document_file)
  for (const f of activeFiles) {
    const parentInfo = f.folderId && folderPathMap.has(f.folderId) ? folderPathMap.get(f.folderId) : null;
    const parentAbs = parentInfo ? parentInfo.absPath : areaRootAbs;
    const prev = prevFiles.get(f.id);
    const prevAbs = rowAbsPath(prev);
    const used = getUsed(parentAbs);
    const { stem, ext } = splitFileStemAndExt(f.title, f.format, { preserveExactDiskName: Boolean(f.diskDiscovered) });
    const diskName = allocateUniqueDiskName({
      desiredStem: stem,
      ext,
      id: f.id,
      usedLower: used,
      prevDiskName: prev?.disk_name || '',
      parentAbsLen: parentAbs.length
    });
    const nextAbs = assertInsideProjectRoot(path.join(parentAbs, diskName), projEntry.absPath);
    const nextRel = toPosixRel(nextAbs, projEntry.custom);
    const legacyBlob = path.join(legacyDocumentsBlobDir, f.id);

    if (prevAbs && !sameFsPath(prevAbs, nextAbs) && existsSync(prevAbs)) {
      safeMovePathOnDisk(prevAbs, nextAbs);
    }

    if (!existsSync(nextAbs)) {
      // Respect external file moves/deletions in Explorer: do not resurrect duplicate files back at the old path during scanDisk
      if (f.diskDiscovered || (scanDisk && prev && prevAbs && sameFsPath(prevAbs, nextAbs))) {
        used.delete(diskName.toLowerCase());
        if (f.diskDiscovered && existsSync(legacyBlob)) {
          try { unlinkSync(legacyBlob); } catch { /* ignore */ }
        }
        put('document_file', f.id, { ...f, deletedAt: new Date().toISOString() }, {
          actor: 'system',
          summary: `同步移除本地目录已移动或删除文件：${f.title}`,
          projectId
        });
        stmtDeletePath.run('document_file', f.id);
        continue;
      }
      if (existsSync(legacyBlob)) {
        hardlinkOrCopyFile(legacyBlob, nextAbs);
      }
    } else if (existsSync(legacyBlob)) {
      try {
        const expSt = statSync(nextAbs);
        const legSt = statSync(legacyBlob);
        if (expSt.ino !== legSt.ino || expSt.dev !== legSt.dev) {
          if (legSt.mtimeMs > expSt.mtimeMs + 5) {
            hardlinkOrCopyFile(legacyBlob, nextAbs);
          } else {
            hardlinkOrCopyFile(nextAbs, legacyBlob);
          }
        }
      } catch { /* ignore */ }
    } else if (!f.diskDiscovered) {
      hardlinkOrCopyFile(nextAbs, legacyBlob);
    }

    if (existsSync(nextAbs)) {
      if (!prev || prev.rel_path !== nextRel || prev.abs_path !== nextAbs || prev.disk_name !== diskName || prev.synced_version !== (f.version || 1)) {
        stmtUpsertPath.run('document_file', f.id, projectId, nextRel, nextAbs, diskName, f.version || 1);
      }
      claimedAbsKey.set(normKey(nextAbs), { kind: 'document_file', id: f.id, record: f });
    }
  }

  if (!scanDisk || !existsSync(areaRootAbs)) return;

  // 3. Scan physical directory tree directly under <projectDir> (excluding Statistical_Analyses/) to discover ALL folders & files
  const folderByAbsKey = new Map();
  for (const [fid, info] of folderPathMap.entries()) {
    folderByAbsKey.set(normKey(info.absPath), fid);
  }

  let scannedCount = 0;
  const MAX_SCANNED_ITEMS = 2500;
  const analysesRootAbs = path.join(projEntry.absPath, STATISTICAL_ANALYSES_DIR);

  const walk = (dirAbs, currentFolderId, depth) => {
    if (depth > 12 || scannedCount >= MAX_SCANNED_ITEMS) return;
    let entries;
    try {
      entries = readdirSync(dirAbs, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (scannedCount >= MAX_SCANNED_ITEMS) break;
      if (shouldIgnoreScannedEntry(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const childAbs = path.join(dirAbs, entry.name);
      if (sameFsPath(childAbs, analysesRootAbs)) continue;
      let lstat;
      try {
        lstat = lstatSync(childAbs);
      } catch {
        continue;
      }
      if (lstat.isSymbolicLink()) continue;
      const childKey = normKey(childAbs);
      const childRel = toPosixRel(childAbs, projEntry.custom);

      if (lstat.isDirectory()) {
        if (IGNORED_SCANNED_DIR_NAMES.has(entry.name.toLowerCase())) continue;
        scannedCount += 1;
        let subFolderId = folderByAbsKey.get(childKey);
        if (!subFolderId) {
          const createdFolder = put('asset_folder', randomUUID(), {
            projectId,
            area: 'document',
            name: entry.name.slice(0, 120),
            parentId: currentFolderId,
            diskDiscovered: true
          }, {
            actor: 'system',
            summary: `自动发现项目子目录：${entry.name}`,
            projectId
          });
          subFolderId = createdFolder.id;
          stmtUpsertPath.run('folder:document', subFolderId, projectId, childRel, childAbs, entry.name, createdFolder.version || 1);
          folderPathMap.set(subFolderId, { relPath: childRel, absPath: childAbs, diskName: entry.name });
          folderByAbsKey.set(childKey, subFolderId);
        }
        walk(childAbs, subFolderId, depth + 1);
        continue;
      }

      if (!lstat.isFile()) continue;
      scannedCount += 1;

      const claimed = claimedAbsKey.get(childKey);
      if (claimed) {
        if (claimed.kind === 'document_file' && lstat.size !== claimed.record.size) {
          const updated = put('document_file', claimed.id, {
            ...claimed.record,
            size: lstat.size
          }, {
            actor: 'system',
            summary: `同步本地文件大小变更：${claimed.record.title}`,
            projectId
          });
          stmtUpsertPath.run('document_file', claimed.id, projectId, childRel, childAbs, path.basename(childAbs), updated.version || 1);
        }
        continue;
      }

      // Untracked file discovered directly in the project folder!
      if (isNativeManuscriptFilename(entry.name)) {
        try {
          const parsed = JSON.parse(readFileSync(childAbs, 'utf8'));
          if (parsed?.schema === 'clinsaber-manuscript/v1' && parsed?.content?.type === 'doc') {
            const parsedId = parsed.id ? String(parsed.id) : '';
            if (parsedId && deferredMissingDocs.has(parsedId)) {
              const movedEntry = deferredMissingDocs.get(parsedId);
              deferredMissingDocs.delete(parsedId);
              movedEntry.used.delete(movedEntry.diskName.toLowerCase());
              const movedDoc = (movedEntry.doc.folderId || null) !== (currentFolderId || null)
                ? put('document', movedEntry.doc.id, { ...movedEntry.doc, folderId: currentFolderId }, {
                    actor: 'system',
                    summary: `同步本地文稿位置移动：${movedEntry.doc.title}`,
                    projectId
                  })
                : movedEntry.doc;
              stmtUpsertPath.run('document', movedDoc.id, projectId, childRel, childAbs, entry.name, movedDoc.version || 1);
              claimedAbsKey.set(childKey, { kind: 'document', id: movedDoc.id, record: movedDoc });
              continue;
            }
            // If an existing native doc with same id belongs to this project, just clean up old .csm.json leftover
            const existingSameDoc = parsedId ? get('document', parsedId) : null;
            if (existingSameDoc && !existingSameDoc.deletedAt && ownerProjectOf(existingSameDoc) === projectId && entry.name.toLowerCase().endsWith(LEGACY_NATIVE_MANUSCRIPT_EXT)) {
              try { unlinkSync(childAbs); } catch { /* ignore */ }
              continue;
            }
            const candidateId = parsedId && !existingSameDoc ? parsedId : randomUUID();
            const fallbackTitle = stripNativeManuscriptExt(entry.name) || '导入研究文稿';
            let targetAbs = childAbs;
            let targetDiskName = entry.name;
            if (entry.name.toLowerCase().endsWith(LEGACY_NATIVE_MANUSCRIPT_EXT)) {
              targetDiskName = `${fallbackTitle}${NATIVE_MANUSCRIPT_EXT}`;
              const upgradedAbs = path.join(dirAbs, targetDiskName);
              if (safeMovePathOnDisk(childAbs, upgradedAbs)) {
                targetAbs = upgradedAbs;
              }
            }
            const targetRel = toPosixRel(targetAbs, projEntry.custom);
            const importedDoc = put('document', candidateId, {
              projectId,
              folderId: currentFolderId,
              title: String(parsed.title || fallbackTitle).trim().slice(0, 120) || fallbackTitle,
              content: parsed.content,
              ...(parsed.citationStyle ? { citationStyle: parsed.citationStyle } : {}),
              ...(parsed.bilingual ? { bilingual: parsed.bilingual } : {}),
              analysisIds: Array.isArray(parsed.analysisIds) ? parsed.analysisIds : [],
              analysisLinks: parsed.analysisLinks && typeof parsed.analysisLinks === 'object' ? parsed.analysisLinks : {},
              citationIds: Array.isArray(parsed.citationIds) ? parsed.citationIds : []
            }, {
              actor: 'system',
              summary: `从项目文件夹载入原生研究文稿：${parsed.title || fallbackTitle}`,
              projectId
            });
            stmtUpsertPath.run('document', importedDoc.id, projectId, targetRel, targetAbs, targetDiskName, importedDoc.version || 1);
            claimedAbsKey.set(normKey(targetAbs), { kind: 'document', id: importedDoc.id, record: importedDoc });
            continue;
          }
        } catch {
          // Malformed JSON falls through so it is still displayed as a file in the folder
        }
      }

      const fmt = normalizeFileFormat(entry.name);
      const newFileId = randomUUID();
      const createdFile = put('document_file', newFileId, {
        projectId,
        folderId: currentFolderId,
        title: entry.name.slice(0, 220),
        format: fmt,
        size: lstat.size,
        diskDiscovered: true,
        createdAt: (lstat.birthtime || lstat.mtime).toISOString()
      }, {
        actor: 'system',
        summary: `索引项目目录文件：${entry.name}`,
        projectId
      });
      stmtUpsertPath.run('document_file', newFileId, projectId, childRel, childAbs, entry.name, createdFile.version || 1);
      claimedAbsKey.set(childKey, { kind: 'document_file', id: newFileId, record: createdFile });
    }
  };

  walk(areaRootAbs, null, 0);

  // Restore any native manuscripts that were genuinely missing on disk (not relocated into a subfolder)
  for (const item of deferredMissingDocs.values()) {
    mkdirSync(path.dirname(item.nextAbs), { recursive: true });
    writeFileSync(item.nextAbs, serializeNativeDocumentCsmd(item.doc), 'utf8');
    stmtUpsertPath.run('document', item.doc.id, projectId, item.nextRel, item.nextAbs, item.diskName, item.doc.version || 1);
  }
}

export function syncProjectExplicitFilesystem(projectId, { scanDisk = true } = {}) {
  if (!projectId || syncingProjects.has(projectId)) return;
  const proj = get('project', projectId);
  if (!proj || proj.deletedAt) return;
  syncingProjects.add(projectId);
  try {
    const projectMap = ensureAllProjectRootDirs();
    const projEntry = projectMap.get(projectId);
    if (!projEntry) return;
    const analysisFolderCtx = syncAreaFolders(projectId, projEntry, 'analysis', STATISTICAL_ANALYSES_DIR, { scanDisk });
    const documentFolderCtx = syncAreaFolders(projectId, projEntry, 'document', '', { scanDisk });
    syncProjectAnalyses(projectId, analysisFolderCtx);
    syncProjectDocumentsAndFiles(projectId, documentFolderCtx, { scanDisk });
  } finally {
    syncingProjects.delete(projectId);
  }
}

export function syncAllProjectsExplicitFilesystem({ scanDisk = true } = {}) {
  if (globalSyncing) return;
  globalSyncing = true;
  try {
    const projectMap = ensureAllProjectRootDirs();
    for (const [projectId, projEntry] of projectMap.entries()) {
      if (syncingProjects.has(projectId)) continue;
      syncingProjects.add(projectId);
      try {
        const analysisFolderCtx = syncAreaFolders(projectId, projEntry, 'analysis', STATISTICAL_ANALYSES_DIR, { scanDisk });
        const documentFolderCtx = syncAreaFolders(projectId, projEntry, 'document', '', { scanDisk });
        syncProjectAnalyses(projectId, analysisFolderCtx);
        syncProjectDocumentsAndFiles(projectId, documentFolderCtx, { scanDisk });
      } finally {
        syncingProjects.delete(projectId);
      }
    }
  } finally {
    globalSyncing = false;
  }
}

export function relocateProjectExplicitDir(projectId, rawDir, { appendProjectName = false, actor = 'human' } = {}) {
  const proj = get('project', projectId);
  if (!proj || proj.deletedAt) throw Object.assign(new Error('项目不存在或已归档。'), { status: 404 });

  syncProjectExplicitFilesystem(projectId, { scanDisk: false });
  const prevRow = stmtGetPath.get('project', projectId);
  const oldProjAbs = rowAbsPath(prevRow);

  const nextProjAbs = validateAndResolveProjectDir(rawDir, {
    projectName: proj.name,
    appendProjectName,
    autoDisambiguate: false,
    excludeProjectId: projectId
  });

  if (oldProjAbs && !sameFsPath(oldProjAbs, nextProjAbs) && isInsideDir(nextProjAbs, oldProjAbs)) {
    throw new Error('目标路径不能位于当前项目目录的内部子目录中。');
  }

  mkdirSync(nextProjAbs, { recursive: true });
  mkdirSync(path.join(nextProjAbs, STATISTICAL_ANALYSES_DIR), { recursive: true });

  // Migrate existing Statistical_Analyses/ and project root files cleanly without overwriting pre-existing user files in target
  if (oldProjAbs && existsSync(oldProjAbs) && !sameFsPath(oldProjAbs, nextProjAbs)) {
    for (const anaSub of [STATISTICAL_ANALYSES_DIR, LEGACY_ANALYSES_DIR]) {
      const srcAna = path.join(oldProjAbs, anaSub);
      if (existsSync(srcAna)) {
        cpSync(srcAna, path.join(nextProjAbs, STATISTICAL_ANALYSES_DIR), { recursive: true, force: false, errorOnExist: false });
      }
    }
    for (const entry of readdirSync(oldProjAbs)) {
      const lower = entry.toLowerCase();
      if (lower === STATISTICAL_ANALYSES_DIR.toLowerCase() || lower === LEGACY_ANALYSES_DIR) continue;
      const srcItem = path.join(oldProjAbs, entry);
      if (sameFsPath(srcItem, nextProjAbs)) continue;
      cpSync(srcItem, path.join(nextProjAbs, entry), { recursive: true, force: false, errorOnExist: false });
    }
  }

  // Clear cached per-asset paths for this project so sync rebuilds all abs_path/rel_path cleanly under nextProjAbs
  syncingProjects.add(projectId);
  try {
    db.prepare('DELETE FROM asset_fs_paths WHERE project_id=?').run(projectId);
    put('project', projectId, { ...proj, projectDir: nextProjAbs }, {
      actor,
      summary: `设置项目文件夹位置：${nextProjAbs}`,
      projectId
    });
    if (oldProjAbs && !sameFsPath(oldProjAbs, nextProjAbs) && isInsideDir(oldProjAbs, projectsFsRoot)) {
      try { rmSync(oldProjAbs, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  } finally {
    syncingProjects.delete(projectId);
  }

  saveDefaultProjectsParentDir(path.dirname(nextProjAbs));
  syncProjectExplicitFilesystem(projectId, { scanDisk: true });
  return get('project', projectId);
}

export function getRecordedRelPath(kind, id) {
  return stmtGetPath.get(kind, id)?.rel_path || null;
}

export function getRecordedAbsPath(kind, id) {
  return rowAbsPath(stmtGetPath.get(kind, id));
}

export function projectAreaRelPath(projectId, area, folderId = null) {
  if (area !== 'analysis' && area !== 'document') return null;
  let projRow = stmtGetPath.get('project', projectId);
  if (!projRow) {
    syncProjectExplicitFilesystem(projectId, { scanDisk: false });
    projRow = stmtGetPath.get('project', projectId);
  }
  if (!projRow) return null;
  if (folderId) {
    let folderRel = getRecordedRelPath(`folder:${area}`, folderId);
    if (!folderRel) {
      syncProjectExplicitFilesystem(projectId, { scanDisk: false });
      folderRel = getRecordedRelPath(`folder:${area}`, folderId);
    }
    if (folderRel) return folderRel;
  }
  return area === 'analysis' ? `${projRow.rel_path}/${STATISTICAL_ANALYSES_DIR}` : projRow.rel_path;
}

export function projectAreaAbsPath(projectId, area, folderId = null) {
  if (area !== 'analysis' && area !== 'document') return null;
  let projAbs = getRecordedAbsPath('project', projectId);
  if (!projAbs) {
    syncProjectExplicitFilesystem(projectId, { scanDisk: false });
    projAbs = getRecordedAbsPath('project', projectId);
  }
  if (!projAbs) return null;
  if (folderId) {
    let folderAbs = getRecordedAbsPath(`folder:${area}`, folderId);
    if (!folderAbs) {
      syncProjectExplicitFilesystem(projectId, { scanDisk: false });
      folderAbs = getRecordedAbsPath(`folder:${area}`, folderId);
    }
    if (folderAbs) return folderAbs;
  }
  return area === 'analysis' ? path.join(projAbs, STATISTICAL_ANALYSES_DIR) : projAbs;
}

export function decorateProjectAssetPaths(projectId, { project, folders = [], analyses = [], documents = [], files = [] }, { redactHostPaths = false } = {}) {
  const rows = stmtListByProject.all(projectId);
  const relMap = new Map(rows.map(r => [`${r.kind}:${r.id}`, r.rel_path]));
  const absMap = new Map(rows.map(r => [`${r.kind}:${r.id}`, rowAbsPath(r)]));
  const projRel = relMap.get(`project:${projectId}`) || null;
  const projAbs = absMap.get(`project:${projectId}`) || project?.projectDir || null;

  const presentPath = (rel, abs) => {
    if (!redactHostPaths) return rel;
    if (projAbs && abs && isInsideDir(abs, projAbs)) {
      const sub = toPosixSlash(path.relative(projAbs, abs));
      return sub || '.';
    }
    return rel ? path.posix.basename(rel) : null;
  };

  return {
    project: project ? {
      ...project,
      projectDir: redactHostPaths ? undefined : projAbs,
      relPath: redactHostPaths ? '.' : projRel,
      analysesRelPath: redactHostPaths ? STATISTICAL_ANALYSES_DIR : (projRel ? `${projRel}/${STATISTICAL_ANALYSES_DIR}` : null),
      documentsRelPath: redactHostPaths ? '.' : projRel
    } : project,
    folders: folders.map(f => ({
      ...f,
      relPath: (f.area === 'analysis' || f.area === 'document')
        ? presentPath(relMap.get(`folder:${f.area}:${f.id}`) || null, absMap.get(`folder:${f.area}:${f.id}`) || null)
        : null
    })),
    analyses: analyses.map(a => ({
      ...a,
      relPath: presentPath(relMap.get(`analysis:${a.id}`) || null, absMap.get(`analysis:${a.id}`) || null)
    })),
    documents: documents.map(d => ({
      ...d,
      relPath: presentPath(relMap.get(`document:${d.id}`) || null, absMap.get(`document:${d.id}`) || null),
      nativeFormat: 'csmd'
    })),
    files: files.map(f => ({
      ...f,
      relPath: presentPath(relMap.get(`document_file:${f.id}`) || null, absMap.get(`document_file:${f.id}`) || null),
      previewable: isPreviewableFileFormat(f.format)
    }))
  };
}

export function writeProjectFileBlob(projectId, fileRecord, buffer) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  mkdirSync(legacyDocumentsBlobDir, { recursive: true });
  const legacyPath = path.join(legacyDocumentsBlobDir, fileRecord.id);
  writeFileSync(legacyPath, buf);
  syncProjectExplicitFilesystem(projectId, { scanDisk: false });
  const explicitAbs = getRecordedAbsPath('document_file', fileRecord.id);
  const relPath = getRecordedRelPath('document_file', fileRecord.id);
  if (explicitAbs) {
    mkdirSync(path.dirname(explicitAbs), { recursive: true });
    writeFileSync(explicitAbs, buf);
    hardlinkOrCopyFile(explicitAbs, legacyPath);
    return { absPath: explicitAbs, relPath };
  }
  return { absPath: legacyPath, relPath: null };
}

export function resolveProjectFileDiskPath(fileOrId, projectId = null) {
  const file = typeof fileOrId === 'string' ? get('document_file', fileOrId) : fileOrId;
  const fid = typeof fileOrId === 'string' ? fileOrId : file?.id;
  if (!fid) return null;
  const ownerProj = projectId || (file ? ownerProjectOf(file) : null);
  let explicitAbs = getRecordedAbsPath('document_file', fid);
  if (!explicitAbs && ownerProj && file && !file.deletedAt) {
    syncProjectExplicitFilesystem(ownerProj, { scanDisk: false });
    explicitAbs = getRecordedAbsPath('document_file', fid);
  }
  const legacyAbs = path.join(legacyDocumentsBlobDir, fid);
  const hasExplicit = Boolean(explicitAbs && existsSync(explicitAbs));
  const hasLegacy = existsSync(legacyAbs);

  if (hasExplicit && hasLegacy) {
    try {
      const eSt = statSync(explicitAbs);
      const lSt = statSync(legacyAbs);
      if ((eSt.ino !== lSt.ino || eSt.dev !== lSt.dev) && lSt.mtimeMs > eSt.mtimeMs + 5) {
        hardlinkOrCopyFile(legacyAbs, explicitAbs);
        return explicitAbs;
      }
    } catch { /* ignore */ }
    return explicitAbs;
  }
  if (hasExplicit) return explicitAbs;
  if (hasLegacy) {
    if (explicitAbs) {
      hardlinkOrCopyFile(legacyAbs, explicitAbs);
      if (existsSync(explicitAbs)) return explicitAbs;
    }
    return legacyAbs;
  }
  return explicitAbs || legacyAbs;
}

export function resolveNativeDocumentDiskPath(docOrId, projectId = null) {
  const doc = typeof docOrId === 'string' ? get('document', docOrId) : docOrId;
  if (!doc || doc.deletedAt) return null;
  const ownerProj = projectId || ownerProjectOf(doc);
  let abs = getRecordedAbsPath('document', doc.id);
  if (!abs) {
    syncProjectExplicitFilesystem(ownerProj, { scanDisk: false });
    abs = getRecordedAbsPath('document', doc.id);
  }
  if (!abs) return null;
  if (!existsSync(abs)) {
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, serializeNativeDocumentCsmd(doc), 'utf8');
  }
  return abs;
}

export function resolveAnalysisDiskDir(analysisOrId, projectId = null) {
  const analysis = typeof analysisOrId === 'string' ? get('analysis', analysisOrId) : analysisOrId;
  const aid = typeof analysisOrId === 'string' ? analysisOrId : analysis?.id;
  const runKey = analysis?.runId || aid;
  const legacyDir = runKey ? path.join(legacyAnalysesRunDir, runKey) : null;
  if (!analysis || analysis.deletedAt) return legacyDir;

  const ownerProj = projectId || ownerProjectOf(analysis);
  let explicitAbs = getRecordedAbsPath('analysis', analysis.id);
  if (!explicitAbs && ownerProj) {
    syncProjectExplicitFilesystem(ownerProj, { scanDisk: false });
    explicitAbs = getRecordedAbsPath('analysis', analysis.id);
  }
  if (explicitAbs && existsSync(explicitAbs)) return explicitAbs;
  return legacyDir;
}

export function resolveAnalysisArtifactPath(analysisOrId, filename, projectId = null) {
  const analysis = typeof analysisOrId === 'string' ? get('analysis', analysisOrId) : analysisOrId;
  const explicitDir = resolveAnalysisDiskDir(analysis, projectId);
  if (explicitDir) {
    const candidate = path.join(explicitDir, filename);
    if (existsSync(candidate)) return candidate;
  }
  const runKey = analysis?.runId || (typeof analysisOrId === 'string' ? analysisOrId : analysis?.id);
  return path.join(legacyAnalysesRunDir, String(runKey || ''), filename);
}

function allowedRevealRoots() {
  const roots = [dataDir];
  for (const p of list('project')) {
    if (p.deletedAt) continue;
    if (p.projectDir && path.isAbsolute(p.projectDir)) roots.push(p.projectDir);
    const rec = getRecordedAbsPath('project', p.id);
    if (rec) roots.push(rec);
  }
  return roots;
}

export async function revealTargetInExplorer(targetAbsPath, { selectFile = false } = {}) {
  const notFoundErr = () => Object.assign(new Error('没有找到该本地路径。'), { status: 404 });
  let resolved;
  try {
    const candidate = realpathSync(targetAbsPath);
    const allowed = allowedRevealRoots().some(r => {
      try {
        const realRoot = existsSync(r) ? realpathSync(r) : path.resolve(r);
        return isInsideDir(candidate, realRoot);
      } catch {
        return false;
      }
    });
    if (!allowed) throw notFoundErr();
    const st = statSync(candidate);
    if (selectFile && !st.isFile()) throw notFoundErr();
    if (!selectFile && !st.isDirectory() && !st.isFile()) throw notFoundErr();
    resolved = candidate;
  } catch {
    throw notFoundErr();
  }

  const isFile = statSync(resolved).isFile();
  const windows = process.platform === 'win32';
  let command = 'xdg-open';
  let args = [isFile ? path.dirname(resolved) : resolved];

  if (windows) {
    command = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe');
    args = isFile ? ['/select,"' + resolved + '"'] : ['"' + resolved + '"'];
  } else if (process.platform === 'darwin') {
    command = '/usr/bin/open';
    args = isFile ? ['-R', resolved] : [resolved];
  }

  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsVerbatimArguments: windows });
    child.once('error', () => reject(Object.assign(new Error('无法打开本地文件夹。'), { status: 500 })));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

const BLOCKED_OS_LAUNCH_EXTENSIONS = new Set([
  'exe', 'msi', 'msp', 'bat', 'cmd', 'com', 'scr', 'pif',
  'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'ps1', 'psm1',
  'hta', 'cpl', 'msc', 'jar', 'reg', 'lnk', 'url', 'scf',
  'inf', 'dll', 'sys', 'sh', 'command', 'app', 'apk', 'dmg', 'pkg'
]);

export async function openTargetWithDefaultApp(targetAbsPath) {
  const notFoundErr = () => Object.assign(new Error('没有找到该本地文件。'), { status: 404 });
  let resolved;
  try {
    const candidate = realpathSync(targetAbsPath);
    const allowed = allowedRevealRoots().some(r => {
      try {
        const realRoot = existsSync(r) ? realpathSync(r) : path.resolve(r);
        return isInsideDir(candidate, realRoot);
      } catch {
        return false;
      }
    });
    if (!allowed) throw notFoundErr();
    const st = statSync(candidate);
    if (!st.isFile()) throw notFoundErr();
    resolved = candidate;
  } catch {
    throw notFoundErr();
  }

  const ext = path.extname(resolved).replace(/^\./, '').toLowerCase();
  if (BLOCKED_OS_LAUNCH_EXTENSIONS.has(ext)) {
    throw Object.assign(
      new Error('出于本机安全保护，可执行程序与脚本文件不支持直接启动，请使用「在资源管理器中打开」查看。'),
      { status: 403 }
    );
  }

  if (process.platform === 'win32') {
    await new Promise((resolve, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-ExecutionPolicy', 'Bypass', '-Command', 'Start-Process -LiteralPath $env:CS_OPEN_TARGET'],
        {
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe'],
          env: { ...process.env, CS_OPEN_TARGET: resolved }
        }
      );
      let stderr = '';
      child.stderr.on('data', d => { stderr += d.toString('utf8'); });
      child.once('error', () => reject(Object.assign(new Error('无法调用系统默认程序打开该文件。'), { status: 500 })));
      child.once('close', code => {
        if (code !== 0) {
          return reject(Object.assign(new Error(stderr.trim().slice(0, 160) || '本机尚未为该文件格式关联默认打开程序，请使用「在资源管理器中打开」。'), { status: 400 }));
        }
        resolve();
      });
    });
    return;
  }

  const command = process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
  await new Promise((resolve, reject) => {
    const child = spawn(command, [resolved], { detached: true, stdio: 'ignore' });
    child.once('error', () => reject(Object.assign(new Error('无法调用系统默认程序打开该文件。'), { status: 500 })));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

// Automatically keep explicit project folders and .csmd files in sync whenever assets mutate
events.on('change', evt => {
  if (!evt || globalSyncing) return;
  const { kind, id } = evt;
  if (!['project', 'asset_folder', 'document', 'document_file', 'analysis'].includes(kind)) return;
  try {
    if (kind === 'project' && id) {
      const p = get('project', id);
      if (p && !p.deletedAt) syncProjectExplicitFilesystem(id, { scanDisk: false });
      return;
    }
    if (id) {
      const rec = get(kind, id);
      const pid = rec ? ownerProjectOf(rec) : stmtGetPath.get(kind, id)?.project_id;
      if (pid && !syncingProjects.has(pid)) {
        syncProjectExplicitFilesystem(pid, { scanDisk: false });
      }
    }
  } catch (err) {
    console.warn('[project-fs] Background filesystem sync skipped:', err?.message || err);
  }
});
