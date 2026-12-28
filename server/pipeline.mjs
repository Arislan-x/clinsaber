import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { dataDir, get, list, put } from './store.mjs';
import { createDataTable, replaceTableSnapshot } from './baserow.mjs';
import {
  projectOf, projectAssets, projectPapers, paperLinks, sources, sourceOf,
  sourceDataset, projectDataset, saveSource, linkTable, tables, createFolder,
  sourceProtection, assertWritableSource
} from './projects.mjs';
import { analyses, decorate } from './analysis.mjs';
import { resolveAnalysisDiskDir } from './project-fs.mjs';
import { listSkills } from './skills.mjs';
import { commitAssetVersion } from './vcs.mjs';

const MISSING_TOKENS = new Set(['', 'na', 'n/a', 'null', 'none', 'unknown', 'nan', '-', '--', '—', '未测', '未做', '未检', '未注明', '缺失', '不详', '待查', '待补充', '无']);

export function isMissingValue(val) {
  if (val === null || val === undefined) return true;
  const s = String(val).trim().toLowerCase();
  return MISSING_TOKENS.has(s);
}

function sanitizeFieldNames(rawFields, rows = []) {
  const candidate = Array.isArray(rawFields) && rawFields.length
    ? rawFields
    : Object.keys(rows[0] || {}).filter(k => k !== 'id' && k !== 'order');
  const used = new Set();
  const mapping = [];
  for (let i = 0; i < candidate.length; i++) {
    const orig = String(candidate[i] ?? '').trim();
    let clean = orig.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 110) || `col_${i + 1}`;
    if (['id', 'order'].includes(clean.toLowerCase())) clean = `src_${clean}`;
    let base = clean;
    let suffix = 2;
    while (used.has(clean.toLowerCase())) {
      clean = `${base.slice(0, 100)}_${suffix++}`;
    }
    used.add(clean.toLowerCase());
    mapping.push({ orig, clean });
  }
  const normalizedRows = rows.map(r => {
    const obj = {};
    for (const { orig, clean } of mapping) {
      let val = r?.[orig] ?? r?.[clean] ?? null;
      if (typeof val === 'number' && !Number.isFinite(val)) val = null;
      obj[clean] = val;
    }
    return obj;
  });
  return { fields: mapping.map(m => m.clean), rows: normalizedRows };
}

function ensureProjectFolder(projectId, area, folderName) {
  if (!projectId || !folderName) return null;
  const existing = projectAssets('asset_folder', projectId).find(f => f.area === area && !f.isRoot && f.name === folderName);
  if (existing) return existing.id;
  return createFolder(projectId, { area, name: folderName, parentId: null }).id;
}

/**
 * Proactively precipitates a Raw / Intermediate / Derived dataset into the Data Library (`source` + `project_table`),
 * maintaining full cross-library lineage metadata and built-in Git version commits.
 * Idempotently updates in-place (with a new Git commit) if a dataset with the same name + stage + parentSourceId already exists.
 */
export async function precipitateDataset({
  projectId,
  name,
  stage = 'intermediate',
  fields,
  rows,
  parentSourceId = null,
  parentSourceIds = null,
  originArea = 'data',
  originKind = 'table',
  originId = '',
  originName = '',
  originRunId,
  originRevision,
  transform = '',
  transformVersion,
  rollupMeta,
  visibility = 'private',
  privacyMode = 'full',
  readOnly = false,
  projectScoped,
  linkToProject = true,
  projectTableName,
  collectionName,
  actor = 'ai',
  gitMessage,
  refreshSourceId,
  expectedDataVersion
}) {
  const cleanTitle = String(name || '').trim().slice(0, 120);
  if (!cleanTitle) throw new Error('沉淀数据表名称不能为空。');
  if (!Array.isArray(rows) || !rows.length) throw new Error(`待沉淀的数据集「${cleanTitle}」记录为空。`);

  const cleanStage = ['raw', 'intermediate', 'derived'].includes(stage) ? stage : 'intermediate';
  const normalized = sanitizeFieldNames(fields, rows);
  if (!normalized.fields.length) throw new Error('待沉淀的数据集缺少有效字段列。');

  const uniqueParentIds = [...new Set(
    [...(parentSourceId ? [parentSourceId] : []), ...(Array.isArray(parentSourceIds) ? parentSourceIds : [])]
      .map(x => String(x || '').trim())
      .filter(Boolean)
  )];
  const primaryParentId = uniqueParentIds[0] || null;

  const inheritedProtections = uniqueParentIds.map(pid => {
    try { return sourceProtection(pid); } catch { return null; }
  }).filter(Boolean);
  const inheritSchemaOnly = inheritedProtections.some(p => p.privacyMode === 'schema_only');
  const isAnalysisSummary = cleanStage === 'derived' && originArea === 'analysis' && transform === 'materialize_summary';
  const effectivePrivacyMode = (privacyMode === 'schema_only' || (inheritSchemaOnly && !isAnalysisSummary))
    ? 'schema_only'
    : 'full';
  const effectiveVisibility = (effectivePrivacyMode === 'schema_only' || inheritSchemaOnly)
    ? 'private'
    : (visibility === 'public' ? 'public' : 'private');

  const lineageMeta = {
    parentSourceId: primaryParentId,
    ...(uniqueParentIds.length > 1 && { parentSourceIds: uniqueParentIds }),
    originArea,
    originKind,
    originId: String(originId || ''),
    originName: String(originName || ''),
    ...(originRunId && { originRunId }),
    ...(originRevision && { originRevision }),
    transform: String(transform || ''),
    ...(transformVersion && { transformVersion }),
    ...(rollupMeta && { rollupMeta }),
    precipitatedAt: new Date().toISOString()
  };

  const resolvedProjectScoped = projectScoped !== undefined ? Boolean(projectScoped) : cleanStage !== 'raw';

  // Reuse existing source with identical name + stage + parent/project scope so repeated runs evolve Git history cleanly instead of leaving orphan duplicates!
  const existingSource = cleanStage !== 'raw' ? sources().find(s => {
    if (s.stage !== cleanStage) return false;
    if (refreshSourceId && s.id === refreshSourceId && originArea === 'analysis') {
      const previous = s.lineageMeta;
      return previous?.originArea === originArea && previous?.originId === originId && previous?.transform === transform;
    }
    if ((s.lineageMeta?.parentSourceId || null) !== lineageMeta.parentSourceId) return false;
    if (originArea === 'analysis') {
      const previous = s.lineageMeta;
      if (previous?.originArea !== originArea || previous?.originId !== originId || previous?.transform !== transform) return false;
    }
    if (originRevision && (s.lineageMeta?.originKind !== originKind || s.lineageMeta?.originId !== originId)) return false;
    return refreshSourceId ? s.id === refreshSourceId : s.name === cleanTitle;
  }) : (refreshSourceId || (projectId && lineageMeta.transform && !['spreadsheet_import', 'shared_database_publish', 'project_spreadsheet_upload'].includes(lineageMeta.transform)))
    ? sources().find(s => {
        if (s.stage !== 'raw') return false;
        if (refreshSourceId) return s.id === refreshSourceId;
        return (s.ownerProjectId || null) === (projectId || null)
          && Boolean(s.projectScoped) === resolvedProjectScoped
          && s.name === cleanTitle
          && (s.lineageMeta?.originKind || '') === originKind
          && (s.lineageMeta?.transform || '') === lineageMeta.transform;
      })
    : null;
  if (refreshSourceId && !existingSource?.tableId) {
    throw Object.assign(new Error('找不到原先的统计结果表。'), { status: 404 });
  }

  let source, dataVersion;
  if (existingSource && existingSource.tableId != null) {
    assertWritableSource(existingSource.id);
    const snapshot = await replaceTableSnapshot(existingSource.tableId, normalized.fields, normalized.rows, {
      actor,
      summary: `更新${cleanStage === 'derived' ? '统计派生' : '中间'}数据表「${cleanTitle}」（${normalized.rows.length} 行 · ${normalized.fields.length} 列）`,
      projectId,
      expectedVersion: expectedDataVersion
    });
    dataVersion = snapshot.version;
    source = put('source', existingSource.id, {
      ...existingSource,
      visibility: effectiveVisibility,
      privacyMode: effectivePrivacyMode,
      stage: cleanStage,
      lineageMeta
    }, { actor, summary: `刷新沉淀数据表：${cleanTitle}`, projectId });
  } else {
    const tableId = await createDataTable(cleanTitle, normalized.fields, normalized.rows);
    source = saveSource({
      name: cleanTitle,
      tableId,
      visibility: effectiveVisibility,
      readOnly,
      privacyMode: effectivePrivacyMode,
      stage: cleanStage,
      projectScoped: resolvedProjectScoped,
      ownerProjectId: projectId || null,
      lineageMeta
    });
    dataVersion = (await sourceDataset(source.id)).version;
  }

  const commitMsg = gitMessage || `${cleanStage === 'raw' ? '沉淀原始数据表' : cleanStage === 'derived' ? '沉淀统计派生结果表' : '沉淀清洗/中间数据表'}「${cleanTitle}」（${normalized.rows.length} 行 · ${normalized.fields.length} 列）`;
  await commitAssetVersion('source', source.id, { projectId, actor, message: commitMsg });

  let projectTable = null;
  if (linkToProject && projectId) {
    projectOf(projectId);
    const targetName = String(projectTableName || cleanTitle).trim().slice(0, 120);
    const defaultFolder = collectionName !== undefined
      ? collectionName
      : (cleanStage === 'raw' ? null : cleanStage === 'derived' ? '统计派生表' : '清洗与中间表');
    const collectionId = defaultFolder ? ensureProjectFolder(projectId, 'data', defaultFolder) : null;

    const existingTable = tables(projectId).find(t => t.sourceId === source.id);
    if (existingTable) {
      projectTable = put('project_table', existingTable.id, {
        ...existingTable,
        name: targetName,
        sourceId: source.id,
        collectionId: existingTable.collectionId ?? collectionId,
        stage: cleanStage,
        lineageMeta
      }, { actor, expectedVersion: existingTable.version, summary: `同步项目沉淀表：${targetName}`, projectId });
    } else {
      projectTable = await linkTable(projectId, {
        name: targetName,
        sourceId: source.id,
        collectionId,
        stage: cleanStage,
        lineageMeta,
        actor
      });
    }
    await commitAssetVersion('table', projectTable.id, { projectId, actor, message: commitMsg });
  }

  return {
    source,
    projectTable,
    stage: cleanStage,
    rowCount: normalized.rows.length,
    fieldCount: normalized.fields.length,
    fields: normalized.fields,
    lineageMeta,
    dataVersion
  };
}

const PATIENT_ID_CANDIDATES = [
  '患者独立单元ID', 'patient_unit_id', 'patient_id', 'patient_identifier', 'patient_key', 'patient_code', 'patient_no',
  'subject_id', 'subjid', 'usubjid', 'participant_id', 'person_id', 'individual_id', 'donor_id',
  'mrn', 'medical_record_number', 'medical_record_no', 'medical_record_id', 'uhid',
  'chart_id', 'chart_no', 'chart_number', 'ehr_id', 'emr_id', 'hospital_id', 'hospital_no',
  'inpatient_id', 'inpatient_no', 'outpatient_id', 'outpatient_no', 'pt_id', 'ptid', 'pat_id',
  '患者ID', '受试者ID', '病人ID', '患者编号', '受试者编号', '病人编号', '患者号',
  '住院号', '病案号', '病历号', '病例号', '门诊号', '登记号', '医保号', '健康卡号', 'case_id'
];
const unitHeading = value => String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
const specimenHeading = /^(specimen|sample|biopsy|lesion|slide|block|aliquot)(id|identifier|number|no|code)$|^(标本|样本|活检|病灶|切片|蜡块)(id|编号|号|代码)$|^病理号$/;
const patientPatternHeading = /^(?:mrn|uhid|usubjid|subjid|ptid|patid)$|^(?:patient|subject|participant|person|individual|donor|chart|medicalrecord|ehr|emr|inpatient|outpatient)(?:id|identifier|no|num|number|code|key)$|^(?:患者|病人|受试者|病案|病历|住院|门诊)(?:id|编号|号|标识)$/;
const genericIdentifierHeading = /(?:^|[\s_-])(?:id|uid|pid|cid|key|code|no|num|number)(?:$|[\s_-])|(?:_id|id_|_no|_key|_code)$|(?:编号|标识|卡号)$/;

export function normalizePatientUnitKey(raw) {
  const trimmed = String(raw ?? '')
    .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .trim();
  if (!trimmed) return '';
  const upper = trimmed.toUpperCase().replace(/\s+/g, '');
  const alphaNum = upper.match(/^([A-Z]{1,12})[-_]+(\d+)$/);
  if (alphaNum) return `${alphaNum[1]}${alphaNum[2]}`;
  return upper;
}

export function detectPatientUnitField(fields = []) {
  for (const cand of PATIENT_ID_CANDIDATES) {
    const heading = unitHeading(cand);
    const hit = fields.find(f => unitHeading(f.name || f) === heading || unitHeading(f.label) === heading);
    if (hit) return hit.name || hit;
  }
  const fallbackHit = fields.find(f => {
    const hName = unitHeading(f.name || f);
    const hLabel = unitHeading(f.label);
    if (specimenHeading.test(hName) || specimenHeading.test(hLabel)) return false;
    return patientPatternHeading.test(hName) || patientPatternHeading.test(hLabel);
  });
  return fallbackHit ? (fallbackHit.name || fallbackHit) : '';
}

export function auditPatientUnits(dataset, field = detectPatientUnitField(dataset.allFields || dataset.fields)) {
  const ids = field
    ? dataset.rows.map(row => row[field]).filter(value => !isMissingValue(value)).map(normalizePatientUnitKey).filter(Boolean)
    : [];
  const identifiedUnits = new Set(ids).size;
  return {
    field,
    observedRows: dataset.rows.length,
    identifiedUnits,
    unidentifiedRows: dataset.rows.length - ids.length,
    hasRepeatedUnits: identifiedUnits < ids.length
  };
}

export function assertKnownPatientUnits(dataset, audit) {
  if (audit.field && audit.unidentifiedRows > 0) {
    throw new Error(`有 ${audit.unidentifiedRows} 行缺少患者标识。请补齐标识，或明确排除这些行后再进行推断分析。`);
  }
  const allFields = dataset.allFields || dataset.fields || [];
  if (!audit.field && allFields.some(field => specimenHeading.test(unitHeading(field.name)) || specimenHeading.test(unitHeading(field.label)))) {
    throw new Error('当前表包含标本或病灶标识。请先在「清洗去重」中指定患者标识列。');
  }
  if (!audit.field && Array.isArray(dataset.rows) && dataset.rows.length > 1) {
    for (const field of allFields) {
      const name = String(field?.name || field || '');
      const label = String(field?.label || '');
      if (!name || ['id', 'order', '关联原始行ID'].includes(name)) continue;
      if (field?.type === 'boolean') continue;
      if (!genericIdentifierHeading.test(name) && !genericIdentifierHeading.test(label)) continue;
      const vals = dataset.rows.map(r => r?.[name]).filter(v => !isMissingValue(v)).map(normalizePatientUnitKey).filter(Boolean);
      if (vals.length < 2) continue;
      const distinct = new Set(vals).size;
      if (distinct >= 2 && distinct < vals.length) {
        throw new Error(`检测到未归类的潜在标识列「${name}」存在重复记录（${vals.length} 行仅对应 ${distinct} 个独立值），可能含同一患者重复测量。请先调用清洗去重（指定 patient_key_field="${name}"）核查独立实验单元后再进行推断检验。`);
      }
    }
  }
}

/**
 * Extracts numeric measurements embedded in clinical free-text columns:
 * e.g. "262.7个突变/Mb", "22.06 muts/Mb", "TMB=45.2", "校准分 0.94", "54岁", "85%", "≥10"
 */
export function extractEmbeddedNumber(raw, mode = 'generic') {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (isMissingValue(raw)) return null;
  const s = String(raw).trim();
  if (mode === 'tmb') {
    const tmbMatch = s.match(/(?:tmb\s*[:=：]?\s*)?(\d+(?:\.\d+)?)\s*(?:个?突变\s*\/\s*mb|muts?\s*\/\s*mb)/i)
      || s.match(/^[\s≥>≤<~约]*(\d+(?:\.\d+)?)\s*(?:muts?\/mb|个?突变\/mb)?$/i);
    return tmbMatch ? Number(tmbMatch[1]) : null;
  }
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(s)) return null; // ISO date, not a scalar metric
  if (/^[A-Za-z]+\d/.test(s) && /[-_]/.test(s)) return null; // Specimen ID like WN24-02110-2
  const cleaned = s.replace(/[,，]/g, '');
  const direct = cleaned.match(/^[\s≥>≤<~约]*([+-]?\d+(?:\.\d+)?)\s*(?:%|岁|月|个月|周|天|年|mm|cm|mg|ml|分|muts?\/mb|个?突变\/mb)?$/i);
  if (direct) return Number(direct[1]);
  return null;
}

export function extractMolecularFeaturesFromText(text, { explicitVaf = false } = {}) {
  const s = String(text ?? '');
  const tmbMatch = s.match(/(\d+(?:\.\d+)?)\s*(?:个?突变\s*\/\s*mb|muts?\s*\/\s*mb)/i)
    || s.match(/\bTMB\s*[:=：]\s*(\d+(?:\.\d+)?)/i);
  const vafPattern = explicitVaf
    ? /(?:\bVAF\b|突变丰度)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*[%％]/gi
    : /(\d+(?:\.\d+)?)\s*[%％]/g;
  const vafs = [...s.matchAll(vafPattern)].map(m => Number(m[1])).filter(v => v >= 0 && v <= 100);
  return {
    tmb: tmbMatch ? Number(tmbMatch[1]) : null,
    maxVafPct: vafs.length ? Math.max(...vafs) : null,
    hasIdhMut: /IDH[12]\s*(?:p\.|突变|R132|R172|mutant)/i.test(s),
    hasPoleExo: /POLE\s*(?:p\.(?:P286|V411|S459|A456|F367|L424|S297|M444)|核酸外切酶|超突变)/i.test(s),
    hasMmrMut: /\b(MSH2|MSH6|MLH1|PMS2)\b/i.test(s),
    hasTp53Mut: /\bTP53\b/i.test(s),
    hasAtrxMut: /\bATRX\b/i.test(s)
  };
}

export function extractMultimodalClinicalFeatures(text) {
  const s = String(text ?? '');
  const lvefMatch = s.match(/(?:\bLVEF\b|左室射血分数|射血分数)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*[%％]?/i);
  const egfrMatch = s.match(/(?:\beGFR\b|肾小球滤过率)\s*[:=：]?\s*(\d+(?:\.\d+)?)/i);
  const sofaMatch = s.match(/\bSOFA\s*(?:评分|score)?\s*[:=：]?\s*(\d+)/i);
  const lacMatch = s.match(/(?:\blactate\b|血?乳酸)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*(?:mmol\s*\/\s*l)?/i);
  const sldMatch = s.match(/(?:靶病灶总径|病灶总径|\bSLD\b|sum of diameters)\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*mm/i);
  const pfMatch = s.match(/(?:PaO2\s*\/\s*FiO2|氧合指数)\s*[:=：]?\s*(\d+(?:\.\d+)?)/i);
  const cypMatch = s.match(/CYP2C19\s*(\*[0-9]+\/\*[0-9]+)/i);
  const amrMatch = s.match(/\b(blaKPC|blaNDM|blaOXA-48|mecA|vanA)\b/i);
  const ki67Match = s.match(/(?:\bKi-?67\b)\s*(?:指数|index)?\s*[:=：+]?\s*(?:约\s*)?(\d+(?:\.\d+)?)\s*[%％]/i);
  const wsiGpxMatch = s.match(/(?:\bWSI\b|全切片)\s*(?:尺寸|像素|gigapixels?)?\s*[:=：]?\s*(\d+(?:\.\d+)?)\s*(?:GPx|gigapixels?)/i);
  const hemOdMatch = s.match(/(?:hematoxylin[_\s-]*OD|苏木素光密度)\s*[:=：]?\s*(\d+(?:\.\d+)?)/i);

  const inRange = (m, lo, hi) => {
    if (!m) return null;
    const v = Number(m[1]);
    return Number.isFinite(v) && v >= lo && v <= hi ? v : null;
  };
  return {
    lvefPct: inRange(lvefMatch, 5, 90),
    egfr: inRange(egfrMatch, 2, 200),
    sofaScore: inRange(sofaMatch, 0, 24),
    lactateMmol: inRange(lacMatch, 0.1, 30),
    lesionSldMm: inRange(sldMatch, 1, 500),
    pao2Fio2: inRange(pfMatch, 30, 650),
    cyp2c19Genotype: cypMatch ? cypMatch[1] : null,
    resistanceGene: amrMatch ? amrMatch[1] : null,
    ki67Pct: inRange(ki67Match, 0, 100),
    wsiGigapixels: inRange(wsiGpxMatch, 0.01, 50),
    wsiHematoxylinOd: inRange(hemOdMatch, 0.001, 3.5)
  };
}

function normalizeBinaryLabel(val) {
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (isMissingValue(val)) return null;
  const s = String(val).trim();
  if (/^(是|可入组|符合|阳性|完整|高|true|yes|1|included|mutant|homdel|codel|methylated)/i.test(s) && !/^(否|不可|不能|不完整|不符)/i.test(s)) return 1;
  if (/^(否|不可入组|不能入组|不符合|阴性|不完整|无|false|no|0|excluded|wildtype|intact|unmethylated)/i.test(s)) return 0;
  return null;
}

/**
 * Audits experimental units (specimen rows vs independent patients), cleans dirty clinical numeric/molecular columns,
 * and proactively precipitates standardized specimen-level AND patient-level intermediate tables into the Data Library.
 */
export async function cleanAndAuditDataset(projectId, {
  sourceId,
  tableId,
  patientKeyField,
  persistIntermediate = true,
  alwaysRollupPatient = false,
  actor = 'ai'
} = {}) {
  const dataset = sourceId
    ? await sourceDataset(sourceId)
    : await projectDataset(projectId, tableId);

  const rawSource = sourceOf(dataset.sourceId);
  const baseName = (dataset.table?.name || rawSource.name || '队列').replace(/\s*·\s*(清洗标准化中间表|独立患者级聚合表).*$/, '');
  const fields = dataset.fields;
  const rows = dataset.rows;
  if (dataset.upstreamStale) throw new Error('这张中间表的上游数据已更新。请从上游表重新清洗。');
  if (!rows.length) throw new Error('当前数据表没有可审计和清洗的记录。');
  const originRevision = {
    dataVersion: dataset.version,
    projection: dataset.projectionKey ?? null
  };

  const unitFields = dataset.allFields || fields;
  const selectedUnit = patientKeyField && (unitFields.find(f => f.name === patientKeyField) || unitFields.find(f => f.label === patientKeyField));
  if (patientKeyField && !selectedUnit) throw new Error('指定的患者标识列不存在。');
  const unitField = selectedUnit?.name || detectPatientUnitField(unitFields);
  const { identifiedUnits, unidentifiedRows } = auditPatientUnits(dataset, unitField);

  // 1. Experimental unit / pseudo-replication hierarchy audit (with normalized patient key matching)
  const unitGroups = new Map();
  const rawSpellingsByNorm = new Map();
  for (const r of rows) {
    if (!unitField || isMissingValue(r[unitField])) continue;
    const rawTrimmed = String(r[unitField]).trim();
    const normKey = normalizePatientUnitKey(rawTrimmed);
    if (!normKey) continue;
    if (!unitGroups.has(normKey)) unitGroups.set(normKey, []);
    unitGroups.get(normKey).push(r);
    if (!rawSpellingsByNorm.has(normKey)) rawSpellingsByNorm.set(normKey, new Set());
    rawSpellingsByNorm.get(normKey).add(rawTrimmed);
  }
  const canonicalDisplayUnit = normKey => {
    const spellings = [...(rawSpellingsByNorm.get(normKey) || [])];
    if (spellings.length === 1) return spellings[0];
    return normKey;
  };

  const repeatedUnits = [...unitGroups.entries()]
    .filter(([, listRows]) => listRows.length > 1)
    .map(([normKey, listRows]) => ({
      unitId: canonicalDisplayUnit(normKey),
      specimenCount: listRows.length,
      rowIds: listRows.map(x => x.id)
    }));

  const hasRepeatedUnits = repeatedUnits.length > 0;

  // 2. Column missingness & dirty-number / molecular extraction scan
  const textNumColumns = [];
  const dnaTextPattern = /(致病性变异|基因检测|ngs|mutation|variant|dna)/i;
  const molecularTextFields = fields.filter(f => ['text', 'long_text'].includes(f.type))
    .sort((a, b) => Number(dnaTextPattern.test(b.name)) - Number(dnaTextPattern.test(a.name)));
  const molecularFieldCounts = new Map();
  const dnaExtracts = rows.map(row => {
    let tmb = null, maxVafPct = null;
    for (const { name } of molecularTextFields) {
      const extracted = extractMolecularFeaturesFromText(row[name], { explicitVaf: !dnaTextPattern.test(name) });
      if (extracted.tmb === null && extracted.maxVafPct === null) continue;
      const counts = molecularFieldCounts.get(name) || { tmb: 0, vaf: 0 };
      if (extracted.tmb !== null) counts.tmb++;
      if (extracted.maxVafPct !== null) counts.vaf++;
      molecularFieldCounts.set(name, counts);
      tmb ??= extracted.tmb;
      if (extracted.maxVafPct !== null) maxVafPct = Math.max(maxVafPct ?? 0, extracted.maxVafPct);
    }
    return { tmb, maxVafPct };
  });
  const tmbExplicitField = fields.find(f => /tmb/i.test(f.name))?.name || null;

  const nonMetricFieldPattern = /(?:^id$|_id$|^id_|^patient_?id$|^case_?id$|^sample_?id$|^specimen_?id$|^subject_?id$|^mrn$|病理号|芯片号|唯一芯片号|住院号|病案号|病例号|登记号|标本号|样本号|患者号|手机号|电话号|身份证号|编号|姓名|日期|时间|^date$|_date$|^date_|timestamp)/i;
  const fieldQuality = fields.map(f => {
    const nonMissing = rows.filter(r => !isMissingValue(r[f.name]));
    const missingCount = rows.length - nonMissing.length;
    const missingPct = Number(((missingCount * 100) / rows.length).toFixed(1));
    let parsedNumericCount = 0;
    if (f.type !== 'number' && nonMissing.length > 0 && f.name !== unitField && !nonMetricFieldPattern.test(f.name)) {
      const mode = /tmb/i.test(f.name) ? 'tmb' : 'generic';
      parsedNumericCount = nonMissing.filter(r => extractEmbeddedNumber(r[f.name], mode) !== null).length;
      if (parsedNumericCount >= Math.max(2, Math.ceil(nonMissing.length * 0.4))) {
        textNumColumns.push({ field: f.name, derivedField: `${f.name}_数值`, mode, parsedCount: parsedNumericCount });
      }
    }
    return {
      field: f.name,
      label: f.label || f.name,
      type: f.type,
      nonMissingCount: nonMissing.length,
      missingCount,
      missingPct,
      extractableNumericCount: Math.max(parsedNumericCount, molecularFieldCounts.get(f.name)?.tmb ?? 0, molecularFieldCounts.get(f.name)?.vaf ?? 0)
    };
  });

  const hasDnaTmb = dnaExtracts.filter(x => x.tmb !== null).length >= 2;
  const hasDnaVaf = dnaExtracts.filter(x => x.maxVafPct !== null).length >= 2;

  // Multimodal clinical narrative extraction (Imaging LVEF/SLD/P-F, EHR Notes eGFR/SOFA/Lactate, Genomics CYP2C19/AMR)
  const narrativeFields = fields.filter(f => ['text', 'long_text'].includes(f.type));
  const multimodalExtracts = rows.map(row => {
    const merged = {
      lvefPct: null, egfr: null, sofaScore: null, lactateMmol: null,
      lesionSldMm: null, pao2Fio2: null, cyp2c19Genotype: null, resistanceGene: null,
      ki67Pct: null, wsiGigapixels: null, wsiHematoxylinOd: null
    };
    for (const { name } of narrativeFields) {
      const ext = extractMultimodalClinicalFeatures(row[name]);
      for (const k of Object.keys(merged)) merged[k] ??= ext[k];
    }
    return merged;
  });
  const multimodalSpecs = [
    { key: 'lvefPct', col: 'LVEF_提取_pct', numeric: true, guard: /lvef/i },
    { key: 'egfr', col: 'eGFR_提取_ml_min', numeric: true, guard: /egfr/i },
    { key: 'sofaScore', col: 'SOFA_提取评分', numeric: true, guard: /sofa/i },
    { key: 'lactateMmol', col: 'Lactate_提取_mmol', numeric: true, guard: /lactate|乳酸/i },
    { key: 'lesionSldMm', col: '病灶SLD_提取_mm', numeric: true, guard: /sld_mm/i },
    { key: 'pao2Fio2', col: '氧合指数_提取_mmHg', numeric: true, guard: /pao2_fio2/i },
    { key: 'cyp2c19Genotype', col: 'CYP2C19_提取基因型', numeric: false, guard: /cyp2c19/i },
    { key: 'resistanceGene', col: '耐药基因_提取', numeric: false, guard: /mngs_resistance|resistance_gene/i },
    { key: 'ki67Pct', col: 'Ki67_提取_pct', numeric: true, guard: /ki-?67/i },
    { key: 'wsiGigapixels', col: 'WSI_千兆像素_GPx', numeric: true, guard: /wsi_gigapixels/i },
    { key: 'wsiHematoxylinOd', col: 'WSI_苏木素光密度_OD', numeric: true, guard: /hematoxylin_od/i }
  ].filter(sp => !fields.some(f => sp.guard.test(f.name)) && multimodalExtracts.filter(x => x[sp.key] !== null).length >= 2);

  // Binary eligibility / molecular status columns for clean 0/1 coding
  const binaryCandidateFields = fields.filter(f => {
    if (f.type === 'boolean') return false;
    const nonEmpty = rows.map(r => r[f.name]).filter(v => !isMissingValue(v));
    if (nonEmpty.length < 3) return false;
    const coded = nonEmpty.map(normalizeBinaryLabel).filter(v => v !== null);
    return coded.length >= Math.ceil(nonEmpty.length * 0.7) && new Set(coded).size >= 1 && /(能否入组|是否|阳性|突变|缺失|甲基化是否完整|included|event|status)/i.test(f.name);
  });

  // 3. Build standardized specimen-level intermediate rows (1-to-1 with raw rows)
  const extraSpecimenFields = [];
  if (unitField) extraSpecimenFields.push('患者独立单元ID', '患者标本序号', '该患者总标本数');
  for (const col of textNumColumns) extraSpecimenFields.push(col.derivedField);
  if ((tmbExplicitField || hasDnaTmb) && !extraSpecimenFields.includes('TMB_标准化数值')) {
    extraSpecimenFields.push('TMB_标准化数值', 'TMB_超突变分级');
  }
  if (hasDnaVaf) extraSpecimenFields.push('最高突变丰度VAF_pct');
  for (const sp of multimodalSpecs) extraSpecimenFields.push(sp.col);
  for (const bf of binaryCandidateFields.slice(0, 4)) {
    extraSpecimenFields.push(`${bf.name}_二值`);
  }
  extraSpecimenFields.push('字段完整率_pct', '缺失字段数');

  const unitSeqCounter = new Map();
  const cleanedSpecimenRows = rows.map((r, idx) => {
    const next = {};
    for (const f of fields) next[f.name] = isMissingValue(r[f.name]) ? null : r[f.name];

    const rawUnit = unitField ? r[unitField] : null;
    const normUnit = isMissingValue(rawUnit) ? '' : normalizePatientUnitKey(rawUnit);
    const unitKey = normUnit ? canonicalDisplayUnit(normUnit) : null;
    if (unitField) {
      next['患者独立单元ID'] = unitKey;
      next['患者标本序号'] = null;
      next['该患者总标本数'] = null;
      if (normUnit) {
        const seq = (unitSeqCounter.get(normUnit) || 0) + 1;
        unitSeqCounter.set(normUnit, seq);
        next['患者标本序号'] = seq;
        next['该患者总标本数'] = unitGroups.get(normUnit).length;
      }
    }

    for (const col of textNumColumns) {
      next[col.derivedField] = extractEmbeddedNumber(r[col.field], col.mode);
    }

    if (extraSpecimenFields.includes('TMB_标准化数值')) {
      const fromExplicit = tmbExplicitField ? extractEmbeddedNumber(r[tmbExplicitField], 'tmb') : null;
      const fromDna = dnaExtracts[idx]?.tmb ?? null;
      const tmbVal = fromExplicit ?? fromDna;
      next['TMB_标准化数值'] = tmbVal;
      next['TMB_超突变分级'] = tmbVal === null
        ? '缺失待补测'
        : tmbVal >= 100
          ? 'Ultra-hypermutated (≥100)'
          : tmbVal >= 10
            ? 'TMB-High (10–99.9)'
            : 'TMB-Low (<10)';
    }

    if (hasDnaVaf) {
      next['最高突变丰度VAF_pct'] = dnaExtracts[idx]?.maxVafPct ?? null;
    }
    for (const sp of multimodalSpecs) {
      next[sp.col] = multimodalExtracts[idx]?.[sp.key] ?? null;
    }

    for (const bf of binaryCandidateFields.slice(0, 4)) {
      next[`${bf.name}_二值`] = normalizeBinaryLabel(r[bf.name]);
    }

    const nonMissingCount = fields.filter(f => !isMissingValue(r[f.name])).length;
    next['字段完整率_pct'] = Number(((nonMissingCount * 100) / Math.max(1, fields.length)).toFixed(1));
    next['缺失字段数'] = fields.length - nonMissingCount;
    return next;
  });

  const specimenFieldList = [
    ...fields.map(f => f.name),
    ...extraSpecimenFields.filter(name => !fields.some(f => f.name === name))
  ];

  // 4. Build deduplicated patient-level intermediate rows (1 row per independent patient unit!)
  const numericFieldsForRollup = [
    ...fields.filter(f => f.type === 'number').map(f => f.name),
    ...textNumColumns.map(c => c.derivedField),
    ...(extraSpecimenFields.includes('TMB_标准化数值') ? ['TMB_标准化数值'] : []),
    ...(hasDnaVaf ? ['最高突变丰度VAF_pct'] : []),
    ...multimodalSpecs.filter(sp => sp.numeric).map(sp => sp.col),
    '字段完整率_pct'
  ].filter((v, i, a) => a.indexOf(v) === i);

  const canRollUp = Boolean(unitField) && unidentifiedRows === 0 && (hasRepeatedUnits || alwaysRollupPatient);
  const cleanedByUnit = new Map();
  if (canRollUp) cleanedSpecimenRows.forEach((row, idx) => {
    const key = row['患者独立单元ID'];
    if (!cleanedByUnit.has(key)) cleanedByUnit.set(key, []);
    cleanedByUnit.get(key).push({ row, rawId: rows[idx].id });
  });

  const numericValues = (entries, field) => entries.map(e => e.row[field])
    .filter(value => !isMissingValue(value)).map(Number).filter(Number.isFinite);
  const rollupRulesByColumn = {};
  const textConflictPatients = new Set();
  const textConflictsByColumn = {};
  const booleanConflictPatients = new Set();
  const booleanConflictsByColumn = {};

  if (canRollUp) {
    rollupRulesByColumn[unitField] = 'unit_key';
    rollupRulesByColumn['标本记录数'] = 'count_rows';
    rollupRulesByColumn['多标本患者'] = 'boolean_count_gt_1';
    rollupRulesByColumn['关联原始行ID'] = 'join_comma';
    for (const f of fields) {
      if (f.name === unitField || f.name === '患者独立单元ID') continue;
      if (f.type === 'number') rollupRulesByColumn[f.name] = 'first_non_missing';
      else if (f.type === 'boolean') rollupRulesByColumn[f.name] = 'consensus_exact_else_null';
      else rollupRulesByColumn[f.name] = 'distinct_join_pipe';
    }
    if (detectPatientUnitField(Object.keys(rollupRulesByColumn)) !== unitField) {
      rollupRulesByColumn['患者独立单元ID'] = 'unit_key';
    }
    for (const nf of numericFieldsForRollup) {
      if (nf === unitField) continue;
      if (nf in rollupRulesByColumn) {
        if (nf !== '年龄' && nf !== 'age') rollupRulesByColumn[`${nf}_峰值`] = 'max';
      } else {
        rollupRulesByColumn[nf] = 'max';
      }
    }
    for (const sp of multimodalSpecs.filter(x => !x.numeric)) {
      rollupRulesByColumn[sp.col] = 'distinct_join_pipe';
    }
    if (extraSpecimenFields.includes('TMB_超突变分级')) {
      rollupRulesByColumn['TMB_超突变分级'] = 'derived_from_max_tmb';
    }
    for (const bf of binaryCandidateFields.slice(0, 4)) {
      rollupRulesByColumn[`${bf.name}_二值`] = 'any_positive';
    }
  }

  const patientRollupRows = [...cleanedByUnit.entries()].map(([unitId, entries]) => {
    const out = {
      [unitField]: unitId,
      标本记录数: entries.length,
      多标本患者: entries.length > 1,
      关联原始行ID: entries.map(e => e.rawId).join(',')
    };
    for (const f of fields) {
      if (f.name === unitField || f.name === '患者独立单元ID') continue;
      if (f.type === 'number') {
        const nums = numericValues(entries, f.name);
        out[f.name] = nums.length ? nums[0] : null;
      } else if (f.type === 'boolean') {
        const values = new Set(entries.map(e => e.row[f.name]).filter(v => typeof v === 'boolean'));
        if (values.size > 1) {
          booleanConflictPatients.add(unitId);
          booleanConflictsByColumn[f.name] = (booleanConflictsByColumn[f.name] || 0) + 1;
        }
        out[f.name] = values.size === 1 ? values.values().next().value : null;
      } else {
        const distinctVals = Array.from(new Set(entries.map(e => e.row[f.name]).filter(v => !isMissingValue(v)).map(String)));
        if (distinctVals.length > 1) {
          textConflictPatients.add(unitId);
          textConflictsByColumn[f.name] = (textConflictsByColumn[f.name] || 0) + 1;
        }
        out[f.name] = distinctVals.length === 0 ? null : distinctVals.length === 1 ? distinctVals[0] : distinctVals.join(' | ');
      }
    }
    if (detectPatientUnitField(Object.keys(out)) !== unitField) out['患者独立单元ID'] = unitId;
    for (const nf of numericFieldsForRollup) {
      if (nf === unitField) continue;
      const nums = numericValues(entries, nf);
      if (nf in out) {
        if (nf !== '年龄' && nf !== 'age') {
          out[`${nf}_峰值`] = nums.length ? Math.max(...nums) : null;
        }
      } else {
        out[nf] = nums.length ? Math.max(...nums) : null;
      }
    }
    for (const sp of multimodalSpecs.filter(x => !x.numeric)) {
      const vals = Array.from(new Set(entries.map(e => e.row[sp.col]).filter(v => !isMissingValue(v)).map(String)));
      if (vals.length > 1) {
        textConflictPatients.add(unitId);
        textConflictsByColumn[sp.col] = (textConflictsByColumn[sp.col] || 0) + 1;
      }
      out[sp.col] = vals.length === 0 ? null : vals.length === 1 ? vals[0] : vals.join(' | ');
    }
    if (extraSpecimenFields.includes('TMB_超突变分级')) {
      const maxTmb = out['TMB_标准化数值'];
      out['TMB_超突变分级'] = maxTmb === null || maxTmb === undefined
        ? '缺失待补测'
        : maxTmb >= 100
          ? 'Ultra-hypermutated (≥100)'
          : maxTmb >= 10
            ? 'TMB-High (10–99.9)'
            : 'TMB-Low (<10)';
    }
    for (const bf of binaryCandidateFields.slice(0, 4)) {
      const vals = entries.map(e => e.row[`${bf.name}_二值`]).filter(v => v !== null && v !== undefined);
      out[`${bf.name}_二值`] = vals.length ? (vals.some(v => v === 1) ? 1 : 0) : null;
    }
    return out;
  });

  const patientRollupAudit = canRollUp ? {
    unitField,
    rulesByColumn: rollupRulesByColumn,
    textConflictPatientCount: textConflictPatients.size,
    textConflictsByColumn,
    booleanConflictPatientCount: booleanConflictPatients.size,
    booleanConflictsByColumn
  } : null;

  const precipitated = [];
  if (persistIntermediate && projectId) {
    const rawProt = sourceProtection(dataset.sourceId);
    const specRes = await precipitateDataset({
      projectId,
      name: `${baseName} · 清洗标准化中间表`,
      stage: 'intermediate',
      fields: specimenFieldList,
      rows: cleanedSpecimenRows,
      parentSourceId: dataset.sourceId,
      originArea: 'data',
      originKind: dataset.table ? 'table' : 'source',
      originId: dataset.table?.id || dataset.sourceId,
      originName: dataset.table?.name || rawSource.name,
      originRevision,
      transform: 'clean_standardize_specimen',
      transformVersion: 2,
      visibility: rawProt.visibility || 'private',
      privacyMode: rawProt.privacyMode || 'full',
      actor,
      gitMessage: `主动沉淀标本级清洗中间表（${cleanedSpecimenRows.length} 条记录，提取数值/完整率指标）`
    });
    precipitated.push({ role: 'specimen_cleaned', ...specRes });

    if (canRollUp) {
      const rollupFields = Object.keys(patientRollupRows[0] || {});
      const patRes = await precipitateDataset({
        projectId,
        name: `${baseName} · 独立患者级聚合表`,
        stage: 'intermediate',
        fields: rollupFields,
        rows: patientRollupRows,
        parentSourceId: dataset.sourceId,
        originArea: 'data',
        originKind: dataset.table ? 'table' : 'source',
        originId: dataset.table?.id || dataset.sourceId,
        originName: dataset.table?.name || rawSource.name,
        originRevision,
        transform: `patient_unit_dedup_by_${unitField}`,
        transformVersion: 2,
        rollupMeta: patientRollupAudit,
        visibility: rawProt.visibility || 'private',
        privacyMode: rawProt.privacyMode || 'full',
        actor,
        gitMessage: `主动沉淀独立患者级聚合中间表（由 ${rows.length} 份标本归并为 ${patientRollupRows.length} 例独立患者，消除伪重复）`
      });
      precipitated.push({ role: 'patient_deduplicated', ...patRes });
    }
  }

  return {
    sourceId: dataset.sourceId,
    tableName: dataset.table?.name || rawSource.name,
    experimentalUnit: {
      unitField,
      totalRows: rows.length,
      uniqueUnits: identifiedUnits,
      unidentifiedRows,
      hasRepeatedUnits,
      repeatedUnitCount: repeatedUnits.length,
      repeatedUnits,
      pseudoReplicationWarning: !unitField
        ? '未识别患者标识列，无法确认独立患者数。'
        : unidentifiedRows > 0
          ? `${unidentifiedRows} 行缺少患者标识，已识别 ${identifiedUnits} 个患者单元。补齐标识或明确排除缺失行后再聚合。`
          : hasRepeatedUnits
            ? `识别到 ${repeatedUnits.length} 位患者有重复记录（${rows.length} 行，${identifiedUnits} 位患者）。请使用患者级聚合表或重复测量混合模型。`
            : `识别到 ${identifiedUnits} 个具有唯一标识的患者单元。`
    },
    fieldQuality,
    ...(patientRollupAudit ? { patientRollupAudit } : {}),
    extractedNumericColumns: [
      ...textNumColumns,
      ...[...molecularFieldCounts.entries()].flatMap(([field, counts]) => [
        ...(hasDnaTmb && counts.tmb ? [{ field, derivedField: 'TMB_标准化数值', mode: 'tmb', parsedCount: counts.tmb }] : []),
        ...(hasDnaVaf && counts.vaf ? [{ field, derivedField: '最高突变丰度VAF_pct', mode: 'vaf', parsedCount: counts.vaf }] : [])
      ])
    ],
    precipitatedTables: precipitated.map(p => ({
      role: p.role,
      sourceId: p.source.id,
      projectTableId: p.projectTable?.id || null,
      name: p.source.name,
      stage: p.stage,
      rowCount: p.rowCount,
      fieldCount: p.fieldCount
    }))
  };
}

/**
 * Promotes an R / SciStat analysis output (`summary.csv`, `derived.csv`, or `cohort.csv`) into a persistent Data Library table.
 */
const materializing = new Set();
export const isMaterializingAnalysis = id => materializing.has(id);

export async function materializeAnalysisTable(projectId, analysisId, {
  which = 'summary',
  tableName,
  actor = 'human',
  refreshLink
} = {}) {
  projectOf(projectId);
  const a = get('analysis', analysisId);
  if (!a || a.deletedAt || (a.projectId && a.projectId !== projectId)) {
    throw new Error('找不到指定的统计分析记录。');
  }
  if (a.status !== 'complete' || materializing.has(analysisId) || (!refreshLink && decorate(a).syncing)) {
    throw Object.assign(new Error('统计分析或结果表正在更新，请稍后重试。'), { status: 409 });
  }
  materializing.add(analysisId);
  try {
    return await writeAnalysisTable(projectId, a, { which, tableName, actor, refreshLink });
  } finally {
    materializing.delete(analysisId);
  }
}

async function writeAnalysisTable(projectId, a, { which, tableName, actor, refreshLink }) {
  const runDir = resolveAnalysisDiskDir(a, projectId);
  const fileName = which === 'derived' ? 'derived.csv' : which === 'cohort' ? 'cohort.csv' : 'summary.csv';
  const csvPath = path.join(runDir, fileName);

  let parsedRows = [];
  let parsedFields = [];
  if (existsSync(csvPath)) {
    const parsed = Papa.parse(readFileSync(csvPath, 'utf8'), { header: true, skipEmptyLines: true, dynamicTyping: true });
    parsedRows = parsed.data || [];
    parsedFields = parsed.meta?.fields || [];
  } else if (which === 'summary' && Array.isArray(a.rows) && a.rows.length) {
    parsedRows = a.rows;
    parsedFields = Object.keys(a.rows[0] || {});
  }

  if (!parsedRows.length) {
    throw new Error(`该分析尚未生成可沉淀的 ${fileName} 数据表。`);
  }

  const stage = which === 'summary' ? 'derived' : 'intermediate';
  const suffix = which === 'derived' ? '模型派生明细表' : which === 'cohort' ? '分析输入快照表' : '统计结果汇总表';
  const sourceTable = a.tableId ? get('project_table', a.tableId) : null;
  const parentSourceId = a.sourceId || sourceTable?.sourceId || null;
  const previousLinks = a.precipitatedTables || [];
  const previousLink = refreshLink || previousLinks.find(link => link.which === which && (!tableName || link.name === tableName));
  const previousSource = previousLink && get('source', previousLink.sourceId);
  const activeSource = previousSource && !previousSource.deletedAt && previousSource.lineageMeta?.originId === a.id;
  const resolvedName = String(tableName || (activeSource && previousSource.name) || `${a.name} · ${suffix}`).trim().slice(0, 120);
  const runId = a.runId || a.id;

  const res = await precipitateDataset({
    projectId,
    name: resolvedName,
    stage,
    fields: parsedFields,
    rows: parsedRows,
    parentSourceId,
    originArea: 'analysis',
    originKind: 'analysis',
    originId: a.id,
    originName: a.name,
    originRunId: runId,
    transform: `materialize_${which}`,
    privacyMode: parentSourceId && which !== 'summary' ? sourceProtection(parentSourceId).privacyMode : 'full',
    refreshSourceId: refreshLink?.sourceId || (activeSource ? previousSource.id : undefined),
    expectedDataVersion: refreshLink?.dataVersion,
    actor,
    gitMessage: `由统计分析「${a.name}」沉淀${suffix}（N=${parsedRows.length}）`
  });

  // Bidirectionally link analysis -> precipitated table!
  const latestA = get('analysis', a.id);
  if (latestA && !latestA.deletedAt && (latestA.runId || latestA.id) === runId) {
    const prevLinks = Array.isArray(latestA.precipitatedTables) ? latestA.precipitatedTables : [];
    const entry = {
      which,
      sourceId: res.source.id,
      tableId: res.projectTable?.id || null,
      name: res.source.name,
      rowCount: res.rowCount,
      runId,
      dataVersion: res.dataVersion,
      at: new Date().toISOString()
    };
    const merged = [...prevLinks.filter(x => x.sourceId !== entry.sourceId && x.sourceId !== previousLink?.sourceId), entry];
    put('analysis', a.id, { ...latestA, precipitatedTables: merged }, { actor, summary: `将统计表沉淀入数据库：${res.source.name}`, projectId });
  }

  return res;
}

export async function refreshAnalysisTables(projectId, analysis) {
  for (const link of analysis.precipitatedTables || []) {
    if (link.which === 'cohort') continue;
    let issue;
    if (link.dataVersion === undefined) {
      issue = 'untracked';
    } else {
      try {
        await materializeAnalysisTable(projectId, analysis.id, { which: link.which, actor: 'system', refreshLink: link });
        continue;
      } catch (e) {
        issue = e.status === 409 ? 'edited' : 'unavailable';
      }
    }
    const current = get('analysis', analysis.id);
    if (!current || current.deletedAt || current.runId !== analysis.runId) return;
    const precipitatedTables = current.precipitatedTables.map(item => item.sourceId === link.sourceId ? { ...item, syncIssue: issue } : item);
    put('analysis', analysis.id, { ...current, precipitatedTables }, { actor: 'system', summary: `统计结果表待更新：${link.name}`, projectId });
  }
}

/**
 * Computes the live Six-Library Connectivity Topology (`data`, `literature`, `analysis`, `document`, `browser`, `tools`)
 * and cross-library data/evidence lineage edges for a project.
 */
export function computeSixLibraryGraph(projectId) {
  const project = projectOf(projectId);
  const projTables = tables(projectId);
  const allSources = sources();
  const linkedSourceIds = new Set(projTables.map(t => t.sourceId));
  for (const s of allSources) {
    const pIds = [
      ...(s.lineageMeta?.parentSourceId ? [s.lineageMeta.parentSourceId] : []),
      ...(Array.isArray(s.lineageMeta?.parentSourceIds) ? s.lineageMeta.parentSourceIds : [])
    ];
    if (pIds.some(pid => linkedSourceIds.has(pid))) {
      linkedSourceIds.add(s.id);
    }
  }
  const projSources = allSources.filter(s => linkedSourceIds.has(s.id));
  const papers = projectPapers(projectId);
  const links = paperLinks(projectId);
  const paperIds = new Set(papers.map(p => p.id));
  const edges = list('paper_edge').filter(e => paperIds.has(e.fromId) || paperIds.has(e.toId));
  const projAnalyses = analyses(projectId);
  const docs = projectAssets('document', projectId);
  const files = projectAssets('document_file', projectId);
  const bookmarks = projectAssets('bookmark', projectId);
  const toolAssets = projectAssets('tool_asset', projectId);
  const skills = listSkills(projectId);
  const customPlugins = [...list('clinsaber_plugin'), ...list('medagi_plugin')]
    .filter((p, idx, arr) => !p.deletedAt && (!p.projectId || p.projectId === projectId) && arr.findIndex(x => x.id === p.id) === idx);

  const crossLinks = [];
  const addLink = (from, to, relation, count = 1, examples = []) => {
    if (count <= 0) return;
    crossLinks.push({ from, to, relation, count, examples: examples.slice(0, 4) });
  };

  // 1. data -> analysis
  addLink('data', 'analysis', '队列快照输入 R / SciStat 统计', projAnalyses.length, projAnalyses.map(a => `${a.tableName || '项目表'} → ${a.name}`));

  // 2. analysis -> data (precipitated intermediate/derived tables)
  const fromAnalysisSources = projSources.filter(s => s.lineageMeta?.originArea === 'analysis');
  addLink('analysis', 'data', '统计结果/预测值反向沉淀入库', fromAnalysisSources.length, fromAnalysisSources.map(s => `${s.lineageMeta.originName || '统计'} → ${s.name}`));

  // 3. analysis -> document
  const docAnalysisCount = docs.reduce((sum, d) => sum + (d.analysisIds?.length || 0), 0);
  addLink('analysis', 'document', '统计图表与快照血缘写入文稿', docAnalysisCount, docs.filter(d => d.analysisIds?.length).map(d => d.title));

  // 4. literature -> document
  const docCitationCount = docs.reduce((sum, d) => sum + (d.citationIds?.length || 0), 0);
  addLink('literature', 'document', '显式文献引证与参考文献同步', docCitationCount || papers.filter(p => p.status === 'included').length, papers.slice(0, 3).map(p => p.title));

  // 5. literature + tools -> data (verifier / plugin precipitated tables)
  const fromToolsOrLit = projSources.filter(s => ['tools', 'literature'].includes(s.lineageMeta?.originArea));
  addLink('tools', 'data', '专科工具/证据核验插件沉淀中间表', fromToolsOrLit.length, fromToolsOrLit.map(s => s.name));
  const totalClaims = papers.reduce((sum, p) => sum + (p.claims?.length || 0), 0);
  addLink('literature', 'tools', '显式医学主张驱动病例核验器', totalClaims, papers.filter(p => p.claims?.length).map(p => `${p.title.slice(0, 28)}… (${p.claims.length})`));

  // 6. browser -> literature / data / document
  const fromBrowserSources = projSources.filter(s => s.lineageMeta?.originArea === 'browser');
  addLink('browser', 'data', '在线临床试验/网页表格抓取入库', fromBrowserSources.length, fromBrowserSources.map(s => s.name));
  const clippedDocs = docs.filter(d => String(d.title || '').startsWith('摘录 ·') || String(d.title || '').includes('临床试验'));
  addLink('browser', 'document', '学术网页/指南摘录生成文稿', clippedDocs.length, clippedDocs.map(d => d.title));
  addLink('browser', 'literature', 'DOI / PubMed / NCT 检索归档文献', bookmarks.length + papers.filter(p => p.verified).length, bookmarks.map(b => b.name));

  // 7. document -> data (extracted tables)
  const fromDocSources = projSources.filter(s => s.lineageMeta?.originArea === 'document');
  addLink('document', 'data', '文稿/附件结构化表格反向提取入库', fromDocSources.length, fromDocSources.map(s => s.name));

  const rawCount = projSources.filter(s => s.stage === 'raw').length;
  const intermediateCount = projSources.filter(s => s.stage === 'intermediate').length;
  const derivedCount = projSources.filter(s => s.stage === 'derived').length;

  const gaps = [];
  if (projTables.length > 0 && intermediateCount === 0) {
    gaps.push('尚未从原始表沉淀「清洗标准化中间表 / 独立患者聚合表」，建议执行清洗与单元审计。');
  }
  if (projTables.length > 0 && projAnalyses.length === 0) {
    gaps.push('当前队列尚未建立 R / SciStat 统计快照，建议运行全自动统计与沉淀 Skill。');
  }
  if (papers.length === 0) {
    gaps.push('当前项目文献库为空，可通过浏览器/PubMed 或证据闭环 Skill 关联核心指南文献。');
  }
  if (docs.length === 0) {
    gaps.push('当前项目尚无研究文稿，可将统计结果与核验报告汇总沉淀至文稿库。');
  }

  return {
    projectId: project.id,
    projectName: project.name,
    nodes: [
      {
        area: 'data',
        label: '数据库',
        total: projTables.length + projSources.length,
        metrics: `原始库 ${rawCount} · 中间库 ${intermediateCount} · 派生库 ${derivedCount} · 项目表 ${projTables.length}`
      },
      {
        area: 'literature',
        label: '文献库',
        total: papers.length,
        metrics: `关联文献 ${papers.length} · 证据主张 ${totalClaims} · 关系边 ${edges.length}`
      },
      {
        area: 'analysis',
        label: '统计分析',
        total: projAnalyses.length,
        metrics: `统计快照 ${projAnalyses.length} · 自动同步 ${projAnalyses.filter(a => a.autoSync).length}`
      },
      {
        area: 'document',
        label: '文稿库',
        total: docs.length + files.length,
        metrics: `研究文稿 ${docs.length} · 原始附件 ${files.length}`
      },
      {
        area: 'browser',
        label: '浏览器',
        total: bookmarks.length,
        metrics: `在线库收藏 ${bookmarks.length} · 支持 DOI/PMID/NCT 抓取`
      },
      {
        area: 'tools',
        label: '工具与插件库',
        total: toolAssets.length + skills.length + customPlugins.length,
        metrics: `专科工具 ${toolAssets.length} · 跨库插件 ${4 + customPlugins.length} · 科研 Skill ${skills.length}`
      }
    ],
    crossLinks,
    connectedBridgeCount: crossLinks.length,
    gaps
  };
}
