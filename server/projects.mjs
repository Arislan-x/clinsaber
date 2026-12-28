import { randomUUID, randomBytes, createHash, createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { dataDir, get, list, put, remove, sessions } from './store.mjs';
import { dataVersionFor, readData } from './baserow.mjs';
import { isPrivateIp } from './browser.mjs';
import {
  getDefaultProjectsParentDir,
  getRecordedAbsPath,
  getRecordedRelPath,
  saveDefaultProjectsParentDir,
  syncProjectExplicitFilesystem,
  validateAndResolveProjectDir
} from './project-fs.mjs';

export const defaultProject = 'followup';
export const defaultSource = 'demo-cases';
export const defaultTable = 'demo-cohort';
export const emptyFilter = { group: 'all', minAge: 0, includedOnly: false, rules: [] };
export const areas = ['data', 'literature', 'analysis', 'document', 'browser', 'tools'];
export const edgeTypes = {
  supports: '支持 / 印证',
  refutes: '反驳 / 冲突',
  supersedes: '迭代 / 更新标准',
  conditional_on: '适用条件限定',
  related: '相关背景'
};

const nameOf = value => String(value ?? '').trim().slice(0, 120);
const missing = message => Object.assign(new Error(message), { status: 404 });
export const owner = record => record?.projectId ?? defaultProject;
export function projectOf(id = defaultProject) { const p = get('project', id); if (!p || p.deletedAt) throw missing('项目不存在或已归档。'); return p; }
export function owned(kind, id, projectId) { const value = get(kind, id); if (!value || value.deletedAt || owner(value) !== projectId) throw missing('当前项目没有该资产。'); return value; }
export function projectAssets(kind, id) {
  const items = list(kind).filter(item => owner(item) === id && !item.deletedAt);
  if (kind !== 'tool_asset') return items;
  return items.filter(tool => !['slides', 'pubmed'].some(retired => tool.id === `${id}:tool:${retired}` || tool.toolKey === retired));
}
export const projectRootId = (id, area) => id + ':' + area;

const builtinTools = [
  ['r', 'RStudio 统计编程台', '内置 R 4.6.2 交互式脚本编辑器、队列变量探查、控制台输出、实时矢量绘图与结果落库。', 'available'],
  ['compiler', '源码与标记语言编译器', '内置 Markdown / HTML / TXT 源码编译器，支持行号编辑、实时排版/沙盒双栏编译预览与文稿库联动。', 'available'],
  ['verifier', '显式证据核验器', '对照 WHO CNS5 / cIMPACT-NOW / 甲基化质控准则，逐例核验病例证据状态与诊断冲突。', 'available'],
  ['dicom', 'DICOM 医学影像 PACS 阅片与定量台', '原生解析本机 .dcm (DICOM Part 10) CT/MRI 序列，支持四角放射科 HUD、拖拽调窗、物理毫米单径/正交双径卡尺、同一病灶的双径乘积或靶病灶径线总和计算与影像组学落库。', 'available'],
  ['wsi', '数字病理 WSI 虚拟显微镜与形态学台', '本机 127.0.0.1 免解包读取 .tar / .svs / .tif / .ndpi 全切片金字塔，支持全景缩略导航、苏木素/DAB 光密度反卷积热图、局部 ROI 四级数字 H-Score 定量并按 schema_only 脱敏同步院内病理队列。', 'available'],
  ['igv', 'IGV 多轨基因组浏览器与变异处理台', '站内交互式浏览 .vcf / .seg / .bed / .maf 染色体定位条带、测序读段堆叠轨、外显子结构与拷贝数轨迹，支持本机 IGV 60151 联动及临床分子分型表一键沉淀。', 'available']
];

const legacyBuiltinPattern = /^(?:DICOM|双径乘积计算器|肿瘤影像疗效计算台|病灶测量计算器|数字病理\s*WSI.*|DICOM\s*医学影像阅片与定量台|IGV\s*基因组轨迹浏览与变异处理台|R\s*统计分析|igv|IGV)$/;

export function ensureProjectRoots(project) {
  for (const area of areas) {
    const id = projectRootId(project.id, area);
    const root = get('asset_folder', id);
    if (root?.name !== project.name || root?.deletedAt) {
      put('asset_folder', id, { projectId: project.id, area, name: project.name, parentId: null, isRoot: true, deletedAt: null }, { actor: 'system', summary: '登记项目目录', projectId: project.id });
    }
  }
  for (const [key, name, description, status] of builtinTools) {
    const id = project.id + ':tool:' + key;
    const existing = get('tool_asset', id);
    const savedName = !existing?.name || legacyBuiltinPattern.test(existing.name) ? name : existing.name;
    if (!existing || existing.deletedAt || !existing.builtin || existing.toolKey !== key || existing.status === 'planned'
      || existing.name !== savedName || existing.description !== description) {
      put('tool_asset', id, {
        projectId: project.id,
        name: savedName,
        description,
        status,
        toolKey: key,
        builtin: true,
        folderId: existing?.folderId ?? null,
        url: existing?.url || '',
        deletedAt: null
      }, { actor: 'system', summary: '登记内置专科工具', projectId: project.id });
    }
  }
}

export function createProject(input = {}) {
  const name = nameOf(input.name); if (!name) throw new Error('请输入项目名称。');
  const explicitDir = input.projectDir ?? input.project_dir ?? '';
  const autoWsDir = !explicitDir && input.workspaceRoot ? String(input.workspaceRoot).trim() : '';
  const rawDir = String(explicitDir || autoWsDir || '').trim();
  let resolvedProjectDir = undefined;
  if (rawDir) {
    const appendProjectName = Boolean(input.appendProjectName);
    const isAutoWorkspace = Boolean(!explicitDir && autoWsDir);
    if (isAutoWorkspace) {
      try {
        resolvedProjectDir = validateAndResolveProjectDir(rawDir, {
          projectName: name,
          appendProjectName: false,
          autoDisambiguate: true
        });
      } catch {
        // If an external desktop agent spawned in $HOME or an OS system folder without an explicit workspace, fall back to default research dir
        try {
          resolvedProjectDir = validateAndResolveProjectDir(getDefaultProjectsParentDir(), {
            projectName: name,
            appendProjectName: true,
            autoDisambiguate: true
          });
        } catch {
          resolvedProjectDir = undefined;
        }
      }
    } else {
      resolvedProjectDir = validateAndResolveProjectDir(rawDir, {
        projectName: name,
        appendProjectName,
        autoDisambiguate: false
      });
      saveDefaultProjectsParentDir(appendProjectName ? path.resolve(rawDir) : path.dirname(resolvedProjectDir));
    }
  }
  const created = createProjectRecord(randomUUID(), {
    name,
    description: nameOf(input.description),
    ...(resolvedProjectDir ? { projectDir: resolvedProjectDir } : {})
  });
  syncProjectExplicitFilesystem(created.id, { scanDisk: true });
  return {
    ...created,
    projectDir: resolvedProjectDir || getRecordedAbsPath('project', created.id) || null,
    relPath: getRecordedRelPath('project', created.id) || null
  };
}
export function createProjectRecord(id, input) {
  const p = put('project', id, { filter: emptyFilter, documentId: null, browserUrl: '', ...input }, { summary: '创建项目', projectId: id });
  ensureProjectRoots(p); return p;
}
export function renameProject(id, name) {
  const project = projectOf(id); name = nameOf(name); if (!name) throw new Error('请输入项目名称。');
  const saved = put('project', id, { ...project, name }, { summary: '重命名项目', projectId: id });
  ensureProjectRoots(saved); return saved;
}
export function setProjectDeleted(id, deleted) {
  const project = get('project', id); if (!project) throw missing('项目不存在。');
  return put('project', id, { ...project, deletedAt: deleted ? new Date().toISOString() : null }, { summary: deleted ? '归档项目' : '恢复项目', projectId: id });
}

export function sourceLineage(id) {
  const chain = [], seen = new Set();
  while (id) { if (seen.has(id)) throw new Error('数据目录不能循环。'); seen.add(id); const source = sourceOf(id); chain.push(source); id = source.parentId; }
  return chain;
}
export function fullSourceLineage(id) {
  const chain = [], seen = new Set();
  const queue = id ? [id] : [];
  while (queue.length) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    const source = get('source', cur);
    if (!source || source.deletedAt) continue;
    chain.push(source);
    const nextParents = [
      ...(source.parentId ? [source.parentId] : []),
      ...(source.lineageMeta?.parentSourceId ? [source.lineageMeta.parentSourceId] : []),
      ...(Array.isArray(source.lineageMeta?.parentSourceIds) ? source.lineageMeta.parentSourceIds : [])
    ];
    for (const pid of nextParents) {
      if (pid && !seen.has(pid)) queue.push(pid);
    }
  }
  return chain;
}

export function datasetProjectionKey(table) {
  return table ? JSON.stringify([table.rowIds ?? null, table.filter, table.columns ?? null]) : null;
}

export function sourceNeedsRefresh(id) {
  return fullSourceLineage(id).some(source => {
    const meta = source.lineageMeta;
    if (meta && (meta.transform === 'clean_standardize_specimen' || meta.transform?.startsWith('patient_unit_dedup_by_')) && (meta.transformVersion ?? 1) < 2) return true;
    if (!meta?.originRevision) return false;
    try {
      const root = sourceLineage(meta.parentSourceId).at(-1);
      if (dataVersionFor(root.tableId) !== meta.originRevision.dataVersion) return true;
      if (meta.originKind !== 'table') return false;
      const origin = get('project_table', meta.originId);
      if (!origin || origin.sourceId !== meta.parentSourceId) return true;
      return datasetProjectionKey(resolveTable(owner(origin), origin.id)) !== meta.originRevision.projection;
    } catch {
      return true;
    }
  });
}
export function sourceVisibility(id) { return sourceLineage(id).at(-1).visibility === 'public' ? 'public' : 'private'; }
export function sourceProtection(id) {
  const root = sourceLineage(id).at(-1);
  const visibility = root.visibility === 'public' ? 'public' : 'private';
  const readOnly = Boolean(root.readOnly ?? (visibility === 'public'));
  const privacyMode = visibility === 'private' ? (root.privacyMode === 'full' ? 'full' : 'schema_only') : 'full';
  return { visibility, readOnly, privacyMode, rootId: root.id };
}
export function assertWritableSource(sourceId) {
  if (!sourceId) return;
  const prot = sourceProtection(sourceId);
  if (prot.readOnly) {
    throw new Error('该公共/基准数据库处于只读保护状态，避免误改共享源数据。如需编辑，请先在原始数据库菜单中解除只读，或使用私有研究库。');
  }
}
export function isSharedRootSource(source) {
  if (!source || source.deletedAt) return false;
  if (source.parentId) return false;
  if (source.projectScoped) return false;
  const stage = ['raw', 'intermediate', 'derived'].includes(source.stage) ? source.stage : 'raw';
  if (stage !== 'raw') return false;
  const transform = source.lineageMeta?.transform || '';
  if (transform === 'project_spreadsheet_upload') return false;
  const hasParentLineage = Boolean(
    source.lineageMeta?.parentSourceId ||
    (Array.isArray(source.lineageMeta?.parentSourceIds) && source.lineageMeta.parentSourceIds.length > 0)
  );
  if (hasParentLineage && transform !== 'shared_database_publish') return false;
  return true;
}
export function sources() {
  return list('source').filter(x => !x.deletedAt).map(x => {
    const prot = sourceProtection(x.id);
    const stage = ['raw', 'intermediate', 'derived'].includes(x.stage) ? x.stage : (x.parentId ? 'intermediate' : 'raw');
    return {
      ...x,
      stage,
      projectScoped: Boolean(x.projectScoped),
      ownerProjectId: x.ownerProjectId || null,
      lineageMeta: x.lineageMeta || null,
      visibility: prot.visibility,
      readOnly: prot.readOnly,
      privacyMode: prot.privacyMode
    };
  });
}
export function sharedSources() {
  return sources().filter(isSharedRootSource);
}
export function sourceOf(id) { const s = get('source', id); if (!s || s.deletedAt) throw missing('原始数据集不存在。'); return s; }
export const tables = id => projectAssets('project_table', id);
export function resolveTable(projectId, id) {
  const project = projectOf(projectId);
  const table = id ? owned('project_table', id, projectId) : tables(projectId).find(t => t.id === defaultTable) || tables(projectId)[0];
  if (!table) throw missing('请先将原始数据加入当前项目。');
  return table.id === defaultTable ? { ...table, filter: project.filter } : table;
}

const allowedOps = new Set(['eq', 'neq', 'gte', 'lte', 'contains', 'truthy', 'falsy']);
export function normalizeFilter(input = {}, fallback = emptyFilter) {
  const rules = Array.isArray(input.rules)
    ? input.rules
        .filter(r => r && typeof r.field === 'string' && r.field.trim() && allowedOps.has(r.op))
        .slice(0, 20)
        .map(r => ({ field: r.field.trim(), op: r.op, value: r.value ?? '' }))
    : (fallback?.rules || []);
  return {
    group: String(input.group ?? fallback?.group ?? 'all'),
    minAge: Math.min(120, Math.max(0, Number(input.minAge ?? fallback?.minAge ?? 0) || 0)),
    includedOnly: input.includedOnly !== undefined ? Boolean(input.includedOnly) : Boolean(fallback?.includedOnly),
    rules
  };
}

export function matchRule(row, rule) {
  if (!rule?.field) return true;
  const raw = row?.[rule.field];
  switch (rule.op) {
    case 'eq': return String(raw ?? '') === String(rule.value ?? '');
    case 'neq': return String(raw ?? '') !== String(rule.value ?? '');
    case 'gte': return raw !== null && raw !== undefined && raw !== '' && Number(raw) >= Number(rule.value);
    case 'lte': return raw !== null && raw !== undefined && raw !== '' && Number(raw) <= Number(rule.value);
    case 'contains': return String(raw ?? '').toLowerCase().includes(String(rule.value ?? '').toLowerCase());
    case 'truthy': return Boolean(raw) && String(raw).toLowerCase() !== 'false' && String(raw) !== '0';
    case 'falsy': return !raw || String(raw).toLowerCase() === 'false' || String(raw) === '0';
    default: return true;
  }
}

export function selectCohort(rows, filter = {}) {
  return rows.filter(r => {
    if (filter.includedOnly && ('included' in r) && !/^(true|1|yes|included|是)$/i.test(String(r.included).trim())) return false;
    if (filter.minAge && ('age' in r) && !(Number(r.age) >= Number(filter.minAge))) return false;
    if (filter.group && filter.group !== 'all' && ('group' in r) && String(r.group) !== String(filter.group)) return false;
    for (const rule of filter.rules || []) {
      if (!matchRule(r, rule)) return false;
    }
    return true;
  });
}

const opLabels = { eq: '=', neq: '≠', gte: '≥', lte: '≤', contains: '包含', truthy: '为真', falsy: '为假/空' };
export function describeFilter(filter = {}, fields = []) {
  const labelOf = name => fields.find(f => f.name === name)?.label || name;
  const parts = [];
  if (filter.includedOnly) parts.push('仅纳入研究');
  if (filter.minAge && Number(filter.minAge) > 0) parts.push(`年龄 ≥ ${filter.minAge}`);
  if (filter.group && filter.group !== 'all') parts.push(`分组 = ${filter.group}`);
  for (const rule of filter.rules || []) {
    if (rule.op === 'truthy' || rule.op === 'falsy') parts.push(`${labelOf(rule.field)} ${opLabels[rule.op]}`);
    else parts.push(`${labelOf(rule.field)} ${opLabels[rule.op] || '='} ${rule.value}`);
  }
  return parts.length ? parts.join(' · ') : '全部记录（未设排除条件）';
}

function narrow(rows, ids) { if (!ids) return rows; const selected = new Set(ids); return rows.filter(r => selected.has(r.id)); }
const rowFingerprint = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');

export async function sourceDataset(id) {
  const chain = sourceLineage(id); const root = chain.at(-1); const raw = await readData(root.tableId);
  const current = chain[0];
  const prot = sourceProtection(id);
  const rows = chain.reduce((items, source) => narrow(items, source.rowIds), raw.rows);
  const stage = ['raw', 'intermediate', 'derived'].includes(current?.stage) ? current.stage : (current?.parentId ? 'intermediate' : 'raw');
  return { ...raw, rows, count: rows.length, sourceId: id, tableId: root.tableId ?? null, stage, lineageMeta: current?.lineageMeta || null, upstreamStale: sourceNeedsRefresh(id), visibility: prot.visibility, readOnly: prot.readOnly, privacyMode: prot.privacyMode };
}

export function normalizeColumns(columns, sourceFields = []) {
  if (!Array.isArray(columns) || !columns.length) return null;
  const seen = new Set();
  const valid = [];
  for (const raw of columns) {
    const key = String(raw ?? '').trim();
    if (!key) continue;
    const matched = sourceFields.length
      ? sourceFields.find(f => f.name === key || f.label === key)
      : { name: key };
    if (matched && !seen.has(matched.name)) {
      seen.add(matched.name);
      valid.push(matched.name);
    }
  }
  return valid.length ? valid : null;
}

export async function projectDataset(projectId, tableId) {
  const table = resolveTable(projectId, tableId);
  const source = await sourceDataset(table.sourceId);
  const allFields = source.fields;
  const colOrder = normalizeColumns(table.columns, allFields);
  const fields = colOrder
    ? colOrder.map(name => allFields.find(f => f.name === name)).filter(Boolean)
    : allFields;
  const rows = selectCohort(narrow(source.rows, table.rowIds), table.filter);
  return {
    ...source,
    fields,
    allFields,
    rows,
    count: rows.length,
    totalSourceCount: narrow(source.rows, table.rowIds).length,
    table: { ...table, columns: colOrder },
    projectionKey: datasetProjectionKey(table),
    filterSummary: describeFilter(table.filter, allFields),
    fingerprint: rowFingerprint(rows)
  };
}

export const sensitiveNamePattern = /(^|_)(id|patient|name|notes?|remark|phone|tel|addr|visit|mrn|accession)(_|$)|病历|病程|病案|病理号|标本号|姓名|备注|编号|地址|电话|患者独立单元|关联原始行/i;
export const isSensitiveDatasetField = field => sensitiveNamePattern.test(field.name) || sensitiveNamePattern.test(field.label || '')
  || ['long_text', 'date'].includes(field.type);

const MIN_CELL_COUNT = 5;
const MIN_EXTREME_N = 20;

let cachedInstallSalt = null;
function getInstallationPseudonymSalt() {
  if (cachedInstallSalt) return cachedInstallSalt;
  const saltPath = path.join(dataDir, 'pseudonym.salt');
  try {
    if (existsSync(saltPath)) {
      const existing = readFileSync(saltPath, 'utf8').trim();
      if (existing.length >= 32) {
        cachedInstallSalt = existing;
        return cachedInstallSalt;
      }
    }
    mkdirSync(path.dirname(saltPath), { recursive: true });
    const generated = randomBytes(32).toString('hex');
    writeFileSync(saltPath, generated + '\n', { encoding: 'utf8', mode: 0o600 });
    cachedInstallSalt = generated;
    return cachedInstallSalt;
  } catch (err) {
    console.warn('[privacy] Unable to persist pseudonym.salt, falling back to process-local random salt:', err?.message || err);
    cachedInstallSalt = randomBytes(32).toString('hex');
    return cachedInstallSalt;
  }
}

export function pseudonymizeKey(raw, domainSalt = 'clinsaber-v1') {
  const s = String(raw ?? '').trim();
  if (!s) return 'PT-UNKNOWN';
  if (/^PT-[0-9A-F]{8,16}$/i.test(s)) return s.toUpperCase();
  const key = getInstallationPseudonymSalt();
  return 'PT-' + createHmac('sha256', key).update(`${domainSalt}::${s.toUpperCase()}`).digest('hex').slice(0, 10).toUpperCase();
}

function linearQuantile(sorted, p) {
  if (!sorted.length) return null;
  if (sorted.length === 1) return Number(sorted[0].toFixed(2));
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  const val = lo === hi ? sorted[lo] : sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
  return Number(val.toFixed(2));
}

const CJK_SHORT_NAME_TOKEN = /^[\u3400-\u9fff]{2,3}$/;
const COMMON_CJK_CLINICAL_WORDS = new Set([
  '患者', '病人', '姓名', '性别', '年龄', '正常', '异常', '阴性', '阳性', '未知', '不详', '未见',
  '术后', '术前', '随访', '复发', '转移', '存活', '死亡', '对照', '实验', '纳入', '排除', '无殊', '已故'
]);

function isShortOrPlainNumber(token) {
  if (CJK_SHORT_NAME_TOKEN.test(token) && !COMMON_CJK_CLINICAL_WORDS.has(token)) return false;
  if (token.length < 4) return true;
  if (/^[+-]?\d+(?:\.\d+)?%?$/.test(token) && token.replace(/[^0-9]/g, '').length < 6) return true;
  // Comma/pipe-separated small row-ID lists (e.g. "13,14" from 关联原始行ID) are not PHI tokens, whereas ISO dates YYYY-MM-DD remain protected
  if (!/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(token) && /^\d+(?:\s*[,;|]\s*\d+)+$/.test(token)) return true;
  return false;
}

export const SPECIMEN_OR_ID_COL = /(specimen|sample|case|subject|mrn|uhid|chart|accession|病理|标本|芯片|病案|病历|住院|门诊|登记)/i;
const INTERNAL_NON_PHI_COLS = new Set(['关联原始行ID', '患者标本序号', '该患者总标本数', '标本记录数', '多标本患者', '字段完整率_pct', '缺失字段数']);

function buildSensitiveTokenList(protectedDatasets) {
  const listDs = Array.isArray(protectedDatasets) ? protectedDatasets : (protectedDatasets ? [protectedDatasets] : []);
  const tokenSet = new Set();
  for (const ds of listDs) {
    if (!ds || !Array.isArray(ds.rows) || !ds.rows.length) continue;
    const fields = Array.isArray(ds.fields) && ds.fields.length
      ? ds.fields
      : Object.keys(ds.rows[0] || {}).map(name => ({ name, label: name, type: 'text' }));
    const sensCols = fields.filter(f => !INTERNAL_NON_PHI_COLS.has(f.name) && (isSensitiveDatasetField(f) || SPECIMEN_OR_ID_COL.test(f.name) || SPECIMEN_OR_ID_COL.test(f.label || '')));
    for (const row of ds.rows) {
      for (const f of sensCols) {
        const raw = row?.[f.name];
        if (raw === null || raw === undefined || raw === '') continue;
        const full = String(raw).trim();
        if (!full) continue;
        if (!isShortOrPlainNumber(full)) tokenSet.add(full);
        // Split multi-clause notes on punctuation so sub-clauses and Chinese name fields are also caught
        for (const seg of full.split(/[;\r\n,，；。|、:：]+/)) {
          const clean = seg.trim();
          if (clean && !/^(?:TMB|VAF|LVEF|eGFR|SOFA|SLD|Ki-?67)\s*[=<>≤≥\s]/i.test(clean) && !isShortOrPlainNumber(clean)) {
            tokenSet.add(clean);
          }
        }
        // Extract identifier-like tokens inside free text (alphanumeric IDs / emails, excluding clinical metric=value tokens like TMB=14.5)
        for (const tok of full.split(/\s+/)) {
          const clean = tok.replace(/^[("'【（《\[]+|[)"'】）》\].,;:!?]+$/g, '');
          if (clean.length >= 5 && !/[=%<>]/.test(clean) && (/@/.test(clean) || (/[A-Za-z]/.test(clean) && /\d/.test(clean) && /[-_]/.test(clean)) || /^\d{6,}$/.test(clean)) && !isShortOrPlainNumber(clean)) {
            tokenSet.add(clean);
          }
        }
      }
    }
  }
  return [...tokenSet].sort((a, b) => b.length - a.length);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compileSensitiveMatcher(tokens) {
  if (!tokens.length) return null;
  // Cap matcher size defensively for huge tables while preferring longer, more identifying tokens
  const capped = tokens.slice(0, 4000);
  return new RegExp(capped.map(escapeRegExp).join('|'), 'gi');
}

export function screenTextForSensitiveValues(text, protectedDatasets) {
  if (typeof text !== 'string' || !text) return { text, redacted: 0 };
  const tokens = buildSensitiveTokenList(protectedDatasets);
  const matcher = compileSensitiveMatcher(tokens);
  if (!matcher) return { text, redacted: 0 };
  let redacted = 0;
  const next = text.replace(matcher, () => {
    redacted += 1;
    return '[已屏蔽]';
  });
  return { text: next, redacted };
}

export function screenObjectForSensitiveValues(input, protectedDatasets) {
  const tokens = buildSensitiveTokenList(protectedDatasets);
  const matcher = compileSensitiveMatcher(tokens);
  if (!matcher) return { value: input, redacted: 0 };
  let redacted = 0;
  const walk = node => {
    if (typeof node === 'string') {
      return node.replace(matcher, () => {
        redacted += 1;
        return '[已屏蔽]';
      });
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(node)) out[k] = walk(v);
      return out;
    }
    return node;
  };
  return { value: walk(input), redacted };
}

export function screenRowsForSensitiveValues(rows = [], protectedDatasets = [], { maxRows = 0, maxCellChars = 0 } = {}) {
  if (!Array.isArray(rows) || !rows.length) return { rows: [], redacted: 0, truncated: false };
  let truncated = maxRows > 0 && rows.length > maxRows;
  const slice = truncated ? rows.slice(0, maxRows) : rows;
  const tokens = buildSensitiveTokenList(protectedDatasets);
  const matcher = compileSensitiveMatcher(tokens);
  let redacted = 0;
  const screened = slice.map(row => {
    if (!row || typeof row !== 'object') return row;
    const out = {};
    for (const [key, val] of Object.entries(row)) {
      if (sensitiveNamePattern.test(key)) {
        out[key] = '[已屏蔽]';
        redacted += 1;
        continue;
      }
      if (val === null || val === undefined || val === '') {
        out[key] = val;
        continue;
      }
      const str = String(val);
      if (matcher && (str.length >= 4 || /[\u3400-\u9fff]{2,}/.test(str))) {
        matcher.lastIndex = 0;
        if (matcher.test(str)) {
          out[key] = '[已屏蔽]';
          redacted += 1;
          continue;
        }
      }
      if (maxCellChars > 0 && typeof val === 'string' && val.length > maxCellChars) {
        out[key] = val.slice(0, maxCellChars) + '…[已截断]';
        truncated = true;
        continue;
      }
      out[key] = val;
    }
    return out;
  });
  return { rows: screened, redacted, truncated };
}

export function safeSummaryRows(rows = []) {
  return rows.filter(row => !Object.keys(row).some(key => sensitiveNamePattern.test(key))
    && ![row.Variable, row.variable, row.Term, row.Feature, row.Covariate]
      .some(label => typeof label === 'string' && sensitiveNamePattern.test(label.split(/[:：]| \(/, 1)[0])));
}
export function shareableSummaryRows(rows, sourceId) {
  const source = sourceId && get('source', sourceId);
  return source && !source.deletedAt && sourceProtection(source.id).privacyMode === 'full'
    ? rows
    : safeSummaryRows(rows);
}

export function summarizeDatasetPrivacy(dataset) {
  const rows = dataset.rows || [];
  const fieldSummaries = (dataset.fields || []).map(f => {
    const vals = rows.map(r => r[f.name]).filter(v => v !== null && v !== undefined && v !== '');
    const missingCount = rows.length - vals.length;
    if (isSensitiveDatasetField(f)) {
      return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, suppressed: true, redacted: '患者标识/自由文本明细已在本地脱敏，未外发至大模型' };
    }
    if (f.type === 'number') {
      const nums = vals.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      if (nums.length < MIN_CELL_COUNT) {
        return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, suppressed: true };
      }
      const mean = Number((nums.reduce((s, x) => s + x, 0) / nums.length).toFixed(2));
      const median = linearQuantile(nums, 0.5);
      if (nums.length < MIN_EXTREME_N) {
        return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, mean, median, suppressed: true };
      }
      return {
        name: f.name,
        label: f.label,
        type: f.type,
        nonNull: vals.length,
        missingCount,
        min: linearQuantile(nums, 0.05),
        max: linearQuantile(nums, 0.95),
        trimmed: true,
        suppressed: true,
        mean,
        median
      };
    }
    if (f.type === 'boolean') {
      const trueCount = vals.filter(Boolean).length;
      const falseCount = vals.length - trueCount;
      if ((trueCount > 0 && trueCount < MIN_CELL_COUNT) || (falseCount > 0 && falseCount < MIN_CELL_COUNT) || vals.length < MIN_CELL_COUNT) {
        return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, suppressed: true };
      }
      return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, trueCount, falseCount };
    }
    const freq = new Map();
    for (const v of vals) { const k = String(v).slice(0, 40); freq.set(k, (freq.get(k) || 0) + 1); }
    const categorical = /^(sex|group|grade|idh_status|codel_1p19q|cdkn2a_del|who_grade|methylation_class|followup_status|status|event|included)$|(?:_status|_group|_grade)$/i.test(f.name);
    if (categorical && freq.size <= 16) {
      const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]);
      const kept = sorted.filter(([, count]) => count >= MIN_CELL_COUNT);
      const small = sorted.filter(([, count]) => count < MIN_CELL_COUNT);
      if (small.length === 0) {
        return {
          name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount,
          distinctCount: freq.size,
          levels: kept.map(([value, count]) => ({ value, count }))
        };
      }
      if (kept.length <= 1) {
        return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, distinctCount: freq.size, suppressed: true };
      }
      let otherCount = small.reduce((sum, [, count]) => sum + count, 0);
      const keptCopy = [...kept];
      // Secondary suppression: merge smallest >=5 cell(s) so nonNull - sum(kept) cannot reveal a <5 cell count
      while (keptCopy.length > 0 && otherCount < MIN_CELL_COUNT) {
        const [, mergedCount] = keptCopy.pop();
        otherCount += mergedCount;
      }
      if (keptCopy.length === 0) {
        return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, distinctCount: freq.size, suppressed: true };
      }
      const levels = [
        ...keptCopy.map(([value, count]) => ({ value, count })),
        { value: '其他(<5)', count: otherCount >= MIN_CELL_COUNT ? otherCount : '<5', suppressed: true }
      ];
      return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, distinctCount: freq.size, suppressed: true, levels };
    }
    return { name: f.name, label: f.label, type: f.type, nonNull: vals.length, missingCount, distinctCount: freq.size, suppressed: true };
  });
  const filter = dataset.table?.filter;
  const hasActiveFilter = Boolean(filter && ((filter.group && filter.group !== 'all') || (Number(filter.minAge) > 0) || filter.includedOnly || (Array.isArray(filter.rules) && filter.rules.length > 0)));
  const suppressSmallFilteredCount = hasActiveFilter && dataset.count > 0 && dataset.count < MIN_CELL_COUNT;
  return {
    privacyProtected: true,
    privacyMode: 'schema_only',
    privacyNotice: '当前数据源为【院内/私有数据库 · 患者明细不出域模式】。原始逐行病例保留在本机 127.0.0.1 与本地 R 引擎中；以下仅返回字段结构与经小格抑制/分位裁剪的脱敏分布摘要。请直接调用 cohort_update、analysis_run 或 analysis_r 在本地完成统计计算。',
    count: suppressSmallFilteredCount ? '<5' : dataset.count,
    ...(suppressSmallFilteredCount ? { countSuppressed: true } : {}),
    totalSourceCount: dataset.totalSourceCount ?? dataset.count,
    version: dataset.version,
    sourceId: dataset.sourceId,
    visibility: dataset.visibility,
    readOnly: dataset.readOnly,
    table: dataset.table,
    filterSummary: dataset.filterSummary,
    fields: dataset.fields,
    fieldSummaries,
    rows: []
  };
}

function idsOf(ids) {
  if (ids == null) return null;
  if (!Array.isArray(ids) || ids.length > 100000 || ids.some(x => !Number.isSafeInteger(x) || x <= 0)) throw new Error('无效的记录选择。');
  return [...new Set(ids)];
}
export async function createSubset({ name, parentId, rowIds }) {
  const parent = await sourceDataset(parentId); const ids = idsOf(rowIds);
  if (!ids?.length || narrow(parent.rows, ids).length !== ids.length) throw new Error('请在数据集中选择有效记录。');
  return saveSource({ name, parentId, rowIds: ids });
}
export function saveSource({ name, parentId = null, rowIds = null, tableId = null, visibility = 'private', readOnly, privacyMode, sourceUrl = '', stage = 'raw', lineageMeta = null, projectScoped = false, ownerProjectId = null, id }) {
  name = nameOf(name); if (!name) throw new Error('请输入数据集名称。');
  const vis = visibility === 'public' ? 'public' : 'private';
  const cleanStage = ['raw', 'intermediate', 'derived'].includes(stage) ? stage : 'raw';
  const scoped = Boolean(projectScoped || parentId || cleanStage !== 'raw');
  return put('source', id || randomUUID(), {
    name,
    parentId,
    rowIds,
    tableId,
    stage: cleanStage,
    projectScoped: scoped,
    ownerProjectId: ownerProjectId || null,
    lineageMeta: lineageMeta || null,
    visibility: vis,
    readOnly: parentId ? undefined : Boolean(readOnly ?? (vis === 'public')),
    privacyMode: parentId ? undefined : (vis === 'private' ? (privacyMode === 'full' ? 'full' : 'schema_only') : 'full'),
    sourceUrl
  }, { summary: cleanStage === 'intermediate' ? `沉淀项目中间表：${name}` : cleanStage === 'derived' ? `沉淀项目统计派生表：${name}` : '登记共享数据库' });
}
export async function linkTable(projectId, { name, sourceId, collectionId = null, rowIds = null, filter = emptyFilter, columns = null, stage, lineageMeta, actor = 'human' }) {
  projectOf(projectId); const source = sourceOf(sourceId); const ids = idsOf(rowIds);
  collectionId = folderSlot(projectId, 'data', collectionId);
  const dataset = (ids?.length || columns?.length) ? await sourceDataset(sourceId) : null;
  if (ids?.length && narrow(dataset.rows, ids).length !== ids.length) {
    throw new Error('部分记录不在来源中。');
  }
  const normalizedCols = columns?.length ? normalizeColumns(columns, dataset.fields) : null;
  const resolvedStage = ['raw', 'intermediate', 'derived'].includes(stage || source.stage) ? (stage || source.stage) : 'raw';
  return put('project_table', randomUUID(), {
    name: nameOf(name) || source.name,
    projectId,
    sourceId,
    collectionId,
    rowIds: ids,
    columns: normalizedCols,
    stage: resolvedStage,
    lineageMeta: lineageMeta || source.lineageMeta || null,
    filter: normalizeFilter(filter)
  }, { actor, summary: '建立项目表引用', projectId });
}
export function checkFolder(projectId, area, id) { if (!id) return null; const folder = owned('asset_folder', id, projectId); if (folder.area !== area || folder.deletedAt) throw missing('目录不存在。'); return folder; }
export function folderSlot(projectId, area, id) { const f = checkFolder(projectId, area, id); return f && !f.isRoot ? f.id : null; }
export function createFolder(projectId, { area, name, parentId = null }) {
  projectOf(projectId); if (!areas.includes(area)) throw new Error('无效目录类型。');
  name = nameOf(name); if (!name) throw new Error('请输入目录名称。'); parentId = folderSlot(projectId, area, parentId);
  return put('asset_folder', randomUUID(), { projectId, area, name, parentId }, { summary: '创建目录', projectId });
}
export function paperLinks(id) { return projectAssets('paper_link', id); }
export function projectPapers(id) { const linked = new Set(paperLinks(id).map(x => x.paperId)); return list('literature').filter(p => !p.deletedAt && linked.has(p.id)); }
export function linkPaper(projectId, { paperId, folderId = null }) {
  projectOf(projectId); if (!get('literature', paperId) || get('literature', paperId).deletedAt) throw missing('文献不存在。'); folderId = folderSlot(projectId, 'literature', folderId);
  const existing = paperLinks(projectId).find(l => l.paperId === paperId && l.folderId === folderId);
  return existing || put('paper_link', randomUUID(), { paperId, projectId, folderId }, { summary: '加入项目文献库', projectId });
}
export function relatePapers(fromId, toId, { type = 'supports', note = '', status = 'in_use', actor = 'human' } = {}) {
  if (fromId === toId || !get('literature', fromId) || !get('literature', toId) || get('literature', fromId).deletedAt || get('literature', toId).deletedAt) {
    throw missing('请选择另一篇有效文献。');
  }
  const relType = Object.hasOwn(edgeTypes, type) ? type : 'related';
  const edgeStatus = status === 'exploratory' ? 'exploratory' : 'in_use';
  const id = fromId + ':' + toId;
  const reverse = get('paper_edge', toId + ':' + fromId);
  if (relType === 'related' && reverse && reverse.type === 'related') return reverse;
  return put('paper_edge', id, { fromId, toId, type: relType, note: String(note || '').slice(0, 300), status: edgeStatus }, { actor, summary: `建立证据关联（${edgeTypes[relType]}）` });
}
export function removePaperEdge(edgeId, actor = 'human') {
  if (!get('paper_edge', edgeId)) throw missing('关联边不存在。');
  remove('paper_edge', edgeId, actor);
  return { ok: true };
}
const IN_STATION_RENDER_PATH = /^\/api\/workspace\/[A-Za-z0-9_-]+\/files\/[A-Za-z0-9_-]+\/render(?:\?[^#\s]*)?$/;

export function createBookmark(projectId, { name, url, folderId = null }) {
  projectOf(projectId); folderId = folderSlot(projectId, 'browser', folderId);
  const raw = String(url ?? '').trim();
  if (!raw) throw new Error('请输入有效的 HTTP 或 HTTPS 网页链接。');
  if (IN_STATION_RENDER_PATH.test(raw)) {
    return put('bookmark', randomUUID(), { projectId, folderId, name: nameOf(name) || '站内渲染视图', url: raw }, { summary: '收藏站内视图', projectId });
  }
  const link = new URL(raw);
  if (!['http:', 'https:'].includes(link.protocol) || link.username || link.password) {
    throw new Error('请输入有效的 HTTP 或 HTTPS 网页链接（不得包含内嵌凭据）。');
  }
  const bareHost = link.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopbackStationRender =
    ['127.0.0.1', 'localhost', '::1'].includes(bareHost) &&
    IN_STATION_RENDER_PATH.test(link.pathname);
  if (!isLoopbackStationRender) {
    if (bareHost === 'localhost' || bareHost.endsWith('.localhost') || bareHost.endsWith('.local') || bareHost.endsWith('.internal')) {
      throw new Error('不允许收藏本机或内网私有地址。');
    }
    if (net.isIP(bareHost) && isPrivateIp(bareHost)) {
      throw new Error('不允许收藏私有或回环 IP 地址。');
    }
  }
  return put('bookmark', randomUUID(), { projectId, folderId, name: nameOf(name) || link.hostname, url: link.href }, { summary: '收藏网页', projectId });
}
export function projectSummary() {
  return list('project')
    .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id))
    .map(p => ({
      ...p,
      projectDir: p.projectDir || getRecordedAbsPath('project', p.id) || null,
      relPath: getRecordedRelPath('project', p.id) || null,
      sessions: p.deletedAt ? [] : sessions(p.id)
    }));
}

if (!get('system', 'project-assets-v1')) {
  if (!get('source', defaultSource)) put('source', defaultSource, { name: '模拟随访病例', parentId: null, rowIds: null, tableId: null, visibility: 'private', readOnly: false, privacyMode: 'schema_only' });
  if (!get('project_table', defaultTable)) put('project_table', defaultTable, { name: '随访研究队列', projectId: defaultProject, sourceId: defaultSource, collectionId: null, rowIds: null, filter: get('project', defaultProject).filter }, { projectId: defaultProject });
  for (const paper of list('literature')) linkPaper(defaultProject, { paperId: paper.id });
  put('system', 'project-assets-v1', { done: true });
}
for (const p of list('project')) ensureProjectRoots(p);
