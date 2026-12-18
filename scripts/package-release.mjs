import { existsSync, mkdirSync, readdirSync, readFileSync, lstatSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const EXCLUDED_TOP = new Set([
  '.agents',
  '.data',
  '.git',
  '.impeccable',
  '.runtime',
  'dist',
  'node_modules',
  'openwork',
  'openwork-core',
  '私人test'
]);

const SECRET_REGEX = /\bsk-[A-Za-z0-9_-]{16,}\b/;
// Enforce strict institution-neutrality across every packaged file
const FORBIDDEN_INSTITUTION_REGEX = new RegExp('\\u534e\\u5c71|\\u590d\\u65e6|hua' + 'shan|fu' + 'dan', 'i');

function collectFiles(rel) {
  const name = path.basename(rel);
  if (name === '.local-eval-keys.json' || /^\.env(?:\.|$)/i.test(name) || name.endsWith('.log')) return [];
  const full = path.join(root, rel);
  if (!existsSync(full)) return [];
  const st = lstatSync(full);
  if (st.isSymbolicLink()) return [];
  if (st.isFile()) {
    const norm = rel.replaceAll('\\', '/');
    if (norm === 'docs/00_TIMESTAMP_MANIFEST.md') return [];
    return [norm];
  }
  const out = [];
  for (const name of readdirSync(full).sort()) {
    out.push(...collectFiles(path.posix.join(rel.replaceAll('\\', '/'), name)));
  }
  return out;
}

const skillDirs = existsSync(path.join(root, '.agents/skills'))
  ? readdirSync(path.join(root, '.agents/skills'))
      .filter(n => n !== 'impeccable')
      .map(n => `.agents/skills/${n}`)
  : [];

const includeTop = readdirSync(root).filter(n => !EXCLUDED_TOP.has(n));
const sourceFiles = [...skillDirs, ...includeTop].flatMap(collectFiles).sort();

function auditFileBuffer(rel, buf) {
  if (/\.(jpg|jpeg|png|pdf|zip|woff|woff2|ico)$/i.test(rel)) return;
  const text = buf.toString('utf8');
  if (SECRET_REGEX.test(text)) {
    throw new Error(`[SECURITY BLOCK] Potential API key detected in ${rel}`);
  }
  const match = text.match(FORBIDDEN_INSTITUTION_REGEX);
  if (match) {
    throw new Error(`[COMPLIANCE BLOCK] Institution-specific term "${match[0]}" detected in ${rel}`);
  }
}

const ledgerRows = sourceFiles.map(rel => {
  const buf = readFileSync(path.join(root, rel));
  auditFileBuffer(rel, buf);
  const sha = createHash('sha256').update(buf).digest('hex');
  return `| ${rel} | ${buf.length} | ${sha} |`;
});

const stampIso = new Date().toISOString();
const manifestContent = [
  '# ClinSaber v1.0.0 原创架构与源代码可信时间戳存证清单 (Prior-Art & Source Manifest)',
  '',
  '- **软件名称 (Software Title)**: ClinSaber — 临床医生的 AI 原生科研工作站 (Clinician-centered Stateful Agent for Bilingual, Evidence-verified Research)',
  '- **版本号 (Version)**: v1.0.0',
  '- **开源许可协议 (License)**: Apache License 2.0',
  `- **存证生成时间 (Generated UTC)**: ${stampIso}`,
  `- **源码包文件总数 (Total Source Files)**: ${sourceFiles.length}`,
  '- **合规与隐私声明**: 本存证包为独立研发的纯净源代码与原创系统架构，严格排除本地运行数据库 (`.data/`)、API 密钥及任何受保护临床测试数据，且不包含任何特定机构绑定信息。',
  '',
  '## 一、 核心原创技术架构声明',
  '',
  '1. **表格即一等公民可视化数据库与响应式衍生视图 (Table-as-Visual-Database & Reactive Derivative Views)**：人类研究者 GUI 与智能体 MCP 同权读写同一乐观锁状态机，下游统计图表与双语文稿随上游队列变更自动标脏重算。',
  '2. **认知锚点与三档自适应自主度 (Cognitive Anchor Nodes & Adaptive Autonomy)**：贯通引导自动 (`Guided`)、写前核验协同 (`Co-Pilot` Checkpoints & `Why-Not` Rationale Loop) 与纯手动台 (`Manual`)。',
  '3. **零提示词临床科研护栏 (Zero-Prompt Clinical Guardrails)**：自动核查标本行与独立患者实验单元防止伪重复，主动沉淀 `raw -> intermediate -> derived` 三阶数据表并提交内置资产级 Git 版本（单元格级/行级 Diff 与回滚）。',
  '4. **双边界患者隐私门控与后验防幻觉拦截 (Dual-Boundary PHI Privacy Gate & Post-Execution Receipt Guard)**：对外部大模型执行 `Schema-Only` 脱敏隔离（逐行明细不出 `127.0.0.1`），对站内邮件投递自动拦截未脱敏原始私有表，并拦截虚假工具回执。',
  '5. **跨病种声明式显式证据图谱与神经符号核验器 (Declarative Multi-Specialty Evidence Graph)**：通过声明式规则包 `packs/*.json` 支持神经肿瘤与实体瘤分子/疗效标准核验，区分指南在用标准 (`in_use`) 与前沿探索 (`exploratory`)。',
  '6. **集成化临床科研开发环境 (Integrated Clinical Research IDE)**：集成原生 `A<->B` 双语同构文稿台、基于 `PptxGenJS + pptx-preview` 的多版式 1:1 真实画布演示文稿系统、内置便携 R 统计编程台 (RStudio Bench)、双栏源码编译器、病灶测量计算器及 AI 沙箱自进化锻造炉 (Forge)。',
  '',
  '## 二、 逐文件 SHA-256 校验账本 (File Checksum Ledger)',
  '',
  '| 相对路径 (Path) | 字节大小 (Bytes) | SHA-256 哈希指纹 |',
  '| :--- | ---: | :--- |',
  ...ledgerRows,
  ''
].join('\n');

const manifestPath = 'docs/00_TIMESTAMP_MANIFEST.md';
const manifestBuffer = Buffer.from(manifestContent, 'utf8');
auditFileBuffer(manifestPath, manifestBuffer);

const releasesDir = path.join(root, '.data/releases');
mkdirSync(releasesDir, { recursive: true });
const compactStamp = stampIso.replace(/[-:.]/g, '');

// 1. Pure Source & Prior-Art Timestamp Archive
const srcZip = new JSZip();
const allSourceForZip = [...sourceFiles, manifestPath].sort();
for (const rel of allSourceForZip) {
  const buf = rel === manifestPath ? manifestBuffer : readFileSync(path.join(root, rel));
  auditFileBuffer(rel, buf);
  srcZip.file(rel, buf);
}
const srcZipBuf = await srcZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
const srcZipName = `ClinSaber_v1.0.0_Source_Timestamp_${compactStamp}.zip`;
const srcZipPath = path.join(releasesDir, srcZipName);
writeFileSync(srcZipPath, srcZipBuf, { flag: 'wx' });
const srcZipSha256 = createHash('sha256').update(srcZipBuf).digest('hex');

// 2. Compiled Production Distributable Bundle (includes dist/)
const distFiles = existsSync(path.join(root, 'dist')) ? collectFiles('dist') : [];
const appZip = new JSZip();
const allAppForZip = [...allSourceForZip, ...distFiles].sort();
for (const rel of allAppForZip) {
  const buf = rel === manifestPath ? manifestBuffer : readFileSync(path.join(root, rel));
  auditFileBuffer(rel, buf);
  appZip.file(rel, buf);
}
const appZipBuf = await appZip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } });
const appZipName = `ClinSaber_v1.0.0_App_Dist_${compactStamp}.zip`;
const appZipPath = path.join(releasesDir, appZipName);
writeFileSync(appZipPath, appZipBuf, { flag: 'wx' });
const appZipSha256 = createHash('sha256').update(appZipBuf).digest('hex');

const shaSumsText = [
  `${srcZipSha256}  ${srcZipName}`,
  `${appZipSha256}  ${appZipName}`,
  ''
].join('\n');
writeFileSync(path.join(releasesDir, 'SHA256SUMS.txt'), shaSumsText, 'utf8');

const meta = {
  version: '1.0.0',
  generatedAt: stampIso,
  institutionNeutralVerified: true,
  secretsExcludedVerified: true,
  sourceArchive: {
    fileName: srcZipName,
    zipPath: srcZipPath,
    bytes: srcZipBuf.length,
    fileCount: allSourceForZip.length,
    sha256: srcZipSha256
  },
  appDistArchive: {
    fileName: appZipName,
    zipPath: appZipPath,
    bytes: appZipBuf.length,
    fileCount: allAppForZip.length,
    sha256: appZipSha256
  }
};
writeFileSync(path.join(releasesDir, 'latest_timestamp_package.json'), JSON.stringify(meta, null, 2), 'utf8');
console.log(JSON.stringify(meta, null, 2));
