/**
 * Explicit clinical evidence verifier (rule-pack engine).
 *
 * HOW THE PACKS ARE ACTUALLY CONSUMED — read this before editing `packs/*.json`:
 *
 *   1. `triggerFields`  — DATA-DRIVEN. Used by `selectActiveRulePacks()` to auto-pick which
 *                         pack(s) run for a table schema. `fallbackFields` is a weaker second
 *                         pass used only when no pack matched on `triggerFields` (it keeps a
 *                         pack from being applied blindly to an unrelated specialty).
 *   2. `thresholds`     — DATA-DRIVEN. Every numeric cutoff used by the hard-coded runners
 *                         (methylation confidence, RANO window, RECIST PR/PD ratios, TMB
 *                         cutoffs, POLE hypermutation levels) is read from here.
 *   3. `declarativeClauses` — DATA-DRIVEN. Fully executed by `evaluateDeclarativeClauses()`:
 *                         `requiredFields` (all of them), `when` conditions (AND-combined;
 *                         operators eq/neq/gte/lte/lt/gt/contains/present/absent/truthy/falsy,
 *                         plus nested anyOf / allOf / not groups). This is how a specialty pack
 *                         can add executable rules with JSON only.
 *   4. `rules[]`        — DESCRIPTIVE METADATA ONLY. These arrays document provenance
 *                         (paperId/claimId/evidenceTier/condition text) for the UI and reports;
 *                         they are NOT read or evaluated anywhere in this file. Editing a
 *                         `rules[]` entry changes no verdict. The executable logic for the
 *                         neuro-oncology and solid-tumor packs lives in
 *                         `runNeuroOncologyPack()` / `runSolidTumorPack()` below, because their
 *                         conditions involve numeric branches, cross-field clinical gates and
 *                         state ladders that a flat {field,op,value} clause cannot express.
 *                         Practical consequence: a brand-new pack is only auto-executable if
 *                         it ships `declarativeClauses` (or a runner is added here); a pack
 *                         with only `rules[]` will select but produce no checks.
 *
 * VERDICT LADDER (hard-coded, unchanged): CONFLICT_REQUIRES_REVIEW > QC_BORDERLINE >
 * INCOMPLETE_EVIDENCE (unknown / not tested) > VERIFIED_CONSISTENT. "Not tested" ranks below
 * "borderline" on purpose: an unmeasured item is a gap in evidence, not a borderline result.
 *
 * EVIDENCE TIER ('in_use' vs 'exploratory') is surfaced per check (`citation.evidenceTier`,
 * `[exploratory]` prefix in the detail text, `evidenceTier` on the row) and summarised per row
 * in `tierSummary`, but it deliberately does NOT change the verdict ladder above.
 *
 * Flag-like columns are read through `parseBoolish()`: unrecognised strings ('否', 'FALSE',
 * '阴性', 'no', '0' …) must never be swallowed as truthy. Unknown -> null (not tested).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { get, list, root } from './store.mjs';
import { matchRule, projectDataset } from './projects.mjs';

const packsDir = path.join(root, 'packs');

const fallbackTitles = {
  'who-cns': 'The 2021 WHO Classification of Tumors of the Central Nervous System: a summary',
  'cimpact-now-3': 'cIMPACT-NOW update 3: molecular features of glioblastoma, IDH-wildtype',
  'cimpact-now-5': 'cIMPACT-NOW update 5: grading criteria for IDH-mutant astrocytomas',
  'capper-nature-2018': 'DNA methylation-based classification of central nervous system tumours',
  'rano': 'Updated response assessment criteria for high-grade gliomas (RANO)',
  'cgga-gpb-2021': 'Chinese Glioma Genome Atlas (CGGA) functional genomic resource',
  'methylation-borderline-exploratory': 'Borderline methylation classifier scores (0.50–0.89) in diffuse gliomas',
  'asco-cap-her2': 'ASCO/CAP Human Epidermal Growth Factor Receptor 2 (HER2) Testing in Breast Cancer Guideline',
  'asco-cap-erpr': 'ASCO/CAP Estrogen and Progesterone Receptor Testing in Breast Cancer Guideline',
  'recist-1-1': 'New response evaluation criteria in solid tumours: Revised RECIST guideline (version 1.1)',
  'fda-tmb-io': 'FDA Tissue-Agnostic Biomarker Approval: MSI-H/dMMR and TMB-High (>=10 mut/Mb) Solid Tumors',
  'aha-acc-hf-2022': '2022 AHA/ACC/HFSA Guideline for the Management of Heart Failure',
  'cpic-cyp2c19-2022': 'CPIC Guideline for CYP2C19 Genotype and Clopidogrel Therapy: 2022 Update',
  'sepsis-3-jama': 'The Third International Consensus Definitions for Sepsis and Septic Shock (Sepsis-3)',
  'ards-berlin-2012': 'Acute Respiratory Distress Syndrome: The Berlin Definition (JAMA 2012)',
  'idsa-amr-2024': 'IDSA 2024 Guidance on the Treatment of Antimicrobial Resistant Gram-Negative Infections'
};

// ============================================================================
// Value parsing helpers (pure, exported for small logic tests)
// ============================================================================

const TRUE_TOKENS = new Set([
  'true', 't', 'yes', 'y', '1', '1.0', '是', '有', '阳性', '阳', '存在', '检出', '检测到',
  'mutant', 'mutated', 'mut', '突变', '突变型', 'mutant型', 'amplified', 'amplification',
  'amplified(扩增)', '扩增', '高表达', 'positive', 'pos', '+', '＋', 'methylated', '甲基化'
]);
const FALSE_TOKENS = new Set([
  'false', 'f', 'no', 'n', '0', '0.0', '否', '无', '阴性', '阴', '未见', '未检出', '检测不到',
  '野生型', '野生', 'wildtype', 'wild-type', 'wt', 'wild', 'negative', 'neg', '-', '－', '−',
  'not detected', 'notdetected', 'absent', 'unmethylated', '未甲基化', 'non-mutated', 'nonmutated',
  'non-mutant', 'nonmutant', '未突变', 'not amplified', 'non-amplified'
]);
const MISSING_TOKENS = new Set([
  'na', 'n/a', 'nan', 'none', 'null', 'nil', 'unknown', 'unk', 'pending', 'not tested', 'nt',
  '未测', '未检测', '未查', '未填', '未注明', '未报告', '待测', '待补', '待补录', '待随访', '需补充',
  '缺失', '不详', '未知', '无法判读', '不适用', '—', '--', '---', '?', '？'
]);

/** Full-width -> half-width, trim, lower-case, collapse inner whitespace. */
function normalizeToken(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/　/g, ' ')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/** True when a cell carries no usable value (blank or an explicit "not tested" placeholder). */
export function isMissingValue(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === 'number') return !Number.isFinite(value);
  const token = normalizeToken(value);
  return !token || MISSING_TOKENS.has(token);
}

/**
 * Robust tri-state flag reader. Returns true / false / null.
 * `null` means "not recognisable" and must be treated as NOT TESTED — never as true.
 * Accepts 是/否/有/无/阳性/阴性/yes/no/true/false/1/0/mutant/wildtype/检出/未见 etc.,
 * real booleans and 1/0 numerics. Placeholder tokens (NA/未测/—) -> null.
 */
export function parseBoolish(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    if (value === 1) return true;
    if (value === 0) return false;
    return null;
  }
  const token = normalizeToken(value);
  if (!token) return null;
  if (TRUE_TOKENS.has(token)) return true;
  if (FALSE_TOKENS.has(token)) return false;
  const inner = token.match(/\((.*)\)$/);
  if (inner && inner[1] && inner[1] !== token) return parseBoolish(inner[1]);
  return null;
}

/**
 * Numeric coercion for comparator fields. Blank / placeholder / non-numeric text -> NaN
 * (so `Number('') === 0` can never be mistaken for a measured zero).
 * '38%' -> 38, '≥10' -> 10, '<0.5' -> 0.5, '5.8 mmol/L' -> 5.8, '2026-01-01' -> NaN.
 */
export function toNum(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (value === null || value === undefined) return NaN;
  const text = String(value).replace(/[！-～]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/[，,]/g, '')
    .trim();
  if (!text || isMissingValue(text)) return NaN;
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(text)) return NaN; // ISO date, not a scalar metric
  const m = text.match(/^[≥>≤<~约]?\s*([+-]?\d+(?:\.\d+)?)(?![.\d])/);
  return m ? Number(m[1]) : NaN;
}

/** WHO grade as an integer 1-4 (accepts 'WHO 4级', 'CNS IV', '四级', 'grade 4'), NaN when unknown. */
export function gradeLevel(row = {}) {
  const raw = row.who_grade ?? row.grade ?? row.cns_grade ?? '';
  if (isMissingValue(raw)) return NaN;
  const s = normalizeToken(raw);
  const roman = { 'ⅰ': 1, 'ⅱ': 2, 'ⅲ': 3, 'ⅳ': 4, 'i': 1, 'ii': 2, 'iii': 3, 'iv': 4 };
  const cn = { 一: 1, 二: 2, 三: 3, 四: 4 };
  let m = s.match(/(?:who|cns|grade|级别|分级)?\s*([1-4])\s*(?:级|grade)?/);
  if (m) return Number(m[1]);
  m = s.match(/(?:who|cns|grade|级别|分级)?\s*(ⅰ|ⅱ|ⅲ|ⅳ|i{1,3}|iv)\b/);
  if (m) return roman[m[1]] ?? NaN;
  m = s.match(/([一二三四])\s*级/);
  if (m) return cn[m[1]] ?? NaN;
  return NaN;
}

/**
 * TMB (mut/Mb) extraction. The structured TMB column wins; the free-text DNA column is only
 * consulted for a number sitting directly on the mut/Mb unit. A bare number in narrative text
 * (e.g. 'POLE p.P286R' -> 286) is never taken as TMB.
 */
export function parseTmbValue(tmbRaw, dnaRaw = '') {
  const tmbText = String(tmbRaw ?? '').trim();
  if (tmbText) {
    const labelled = tmbText.match(/\d+(?:\.\d+)?/);
    if (labelled && /^[≥>≤<~约]?\s*\d+(?:\.\d+)?\s*(?:个?\s*(?:突变|muts?)\s*\/\s*mb|[%％]?)?$/i.test(tmbText)) {
      return Number(labelled[0]);
    }
  }
  const text = `${tmbText} ${String(dnaRaw ?? '')}`;
  const unit = text.match(/(?<![\d.])(\d+(?:\.\d+)?)\s*(?:个\s*)?(?:突变\s*\/\s*mb|muts?\s*\/\s*mb|mutations?\s*\/\s*mb|muts?\s*per\s*mb|突变\s*\/\s*兆碱基)/i);
  if (unit) return Number(unit[1]);
  const labelled = text.match(/\btmb\b\s*[:=：]?\s*(\d+(?:\.\d+)?)/i);
  if (labelled) return Number(labelled[1]);
  return null;
}

// ============================================================================
// Pack loading (cached by file mtime + size; packs are re-parsed only when edited)
// ============================================================================

const packCache = new Map(); // file -> { mtimeMs, size, pack }
const rulePackMemo = { at: 0, packs: [] };
const RULE_PACK_MEMO_MS = 750;

function loadRulePacks({ fresh = false } = {}) {
  if (!fresh && rulePackMemo.packs.length && Date.now() - rulePackMemo.at < RULE_PACK_MEMO_MS) {
    return rulePackMemo.packs;
  }
  let files = [];
  try {
    files = readdirSync(packsDir).filter(f => f.endsWith('.json')).sort();
  } catch {
    files = [];
  }
  const packs = [];
  for (const file of files) {
    const full = path.join(packsDir, file);
    try {
      const stat = statSync(full);
      const cached = packCache.get(file);
      if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
        packs.push(cached.pack);
        continue;
      }
      const parsed = JSON.parse(readFileSync(full, 'utf8'));
      const pack = { ...parsed, file };
      packCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, pack });
      packs.push(pack);
    } catch (err) {
      console.warn(`[verifier] 跳过无法解析的规则包 ${file}: ${err?.message || err}`);
    }
  }
  for (const file of [...packCache.keys()]) if (!files.includes(file)) packCache.delete(file);
  rulePackMemo.at = Date.now();
  rulePackMemo.packs = packs;
  return packs;
}

export function listRulePacks() {
  // Callers may freely decorate the objects; return shallow copies so the cache stays intact.
  return loadRulePacks().map(p => ({ ...p }));
}

export function getRulePack(packId) {
  return listRulePacks().find(p => p.id === packId) || null;
}

// ============================================================================
// Citation + declarative clause engine
// ============================================================================

const EXPLORATORY_TIERS = new Set(['exploratory', 'provisional', 'hypothesis', 'in_review']);

function resolveTier(declaredTier, claimTier, paperTier) {
  const statuses = [claimTier, paperTier].map(s => String(s ?? '').trim().toLowerCase());
  const claimStatus = statuses[0];
  // A claim explicitly flagged 'in_use' wins over a provisional paper-level tier.
  if (claimStatus === 'in_use') return 'in_use';
  if (EXPLORATORY_TIERS.has(claimStatus)) return 'exploratory';
  if (EXPLORATORY_TIERS.has(String(declaredTier ?? '').toLowerCase())) return 'exploratory';
  if (EXPLORATORY_TIERS.has(statuses[1])) return 'exploratory';
  return 'in_use';
}

/**
 * @param {string} id          literature id
 * @param {string} claimId     claim id inside that literature record
 * @param {string} declaredTier tier declared by the rule itself ('in_use' | 'exploratory')
 */
function paperRef(id, claimId, declaredTier = 'in_use') {
  const p = get('literature', id);
  const claim = p?.claims?.find(c => c.id === claimId);
  return {
    paperId: p ? p.id : id,
    paperTitle: p?.title || fallbackTitles[id] || id,
    year: p?.year || '',
    evidenceTier: resolveTier(declaredTier, claim?.status, p?.evidenceTier),
    claimId: claim?.id || claimId,
    claimStatement: claim?.statement || ''
  };
}

const BOOLISH_EQ_VOCAB = new Set(['yes', 'no', 'true', 'false', '是', '否', 'y', 'n']);

/** Extended condition matcher: everything matchRule supports, plus presence/absence,
 *  in/notIn, and nested anyOf / allOf / not groups used by the declarative clauses. */
function matchClauseCondition(row, cond) {
  if (!cond || typeof cond !== 'object') return true;
  if (Array.isArray(cond.allOf)) return cond.allOf.every(c => matchClauseCondition(row, c));
  if (Array.isArray(cond.anyOf)) return cond.anyOf.some(c => matchClauseCondition(row, c));
  if (Array.isArray(cond.not)) return !cond.not.every(c => matchClauseCondition(row, c));
  if (!cond.field) return true;
  const raw = row?.[cond.field];
  switch (cond.op) {
    case 'present':
      return !isMissingValue(raw);
    case 'absent':
      return isMissingValue(raw);
    case 'eq': {
      if (isMissingValue(raw)) return false;
      const expected = String(cond.value ?? '').trim();
      const actual = String(raw ?? '').trim();
      if (actual.toLowerCase() === expected.toLowerCase()) return true;
      if (BOOLISH_EQ_VOCAB.has(expected.toLowerCase())) {
        const a = parseBoolish(raw);
        const b = parseBoolish(cond.value);
        return a !== null && b !== null && a === b;
      }
      return false;
    }
    case 'neq': {
      if (isMissingValue(raw)) return false;
      const expected = String(cond.value ?? '').trim();
      const actual = String(raw ?? '').trim();
      if (actual.toLowerCase() === expected.toLowerCase()) return false;
      if (BOOLISH_EQ_VOCAB.has(expected.toLowerCase())) {
        const a = parseBoolish(raw);
        const b = parseBoolish(cond.value);
        if (a !== null && b !== null) return a !== b;
      }
      return true;
    }
    case 'in':
      return Array.isArray(cond.value) && cond.value.some(v => matchClauseCondition(row, { field: cond.field, op: 'eq', value: v }));
    case 'notIn':
      return Array.isArray(cond.value) && cond.value.every(v => matchClauseCondition(row, { field: cond.field, op: 'neq', value: v }));
    case 'lt': return !isMissingValue(raw) && Number.isFinite(toNum(raw)) && toNum(raw) < Number(cond.value);
    case 'gt': return !isMissingValue(raw) && Number.isFinite(toNum(raw)) && toNum(raw) > Number(cond.value);
    case 'contains':
      return !isMissingValue(raw) && String(raw).toLowerCase().includes(String(cond.value ?? '').toLowerCase());
    case 'truthy': {
      if (isMissingValue(raw)) return false;
      if (typeof raw === 'number') return Number.isFinite(raw) && raw !== 0;
      const b = parseBoolish(raw);
      if (b !== null) return b === true;
      const num = Number(String(raw).trim());
      return Number.isFinite(num) && num !== 0;
    }
    case 'falsy': return isMissingValue(raw) || parseBoolish(raw) === false;
    default:
      return matchRule(row, cond);
  }
}

const DETAIL_PLACEHOLDER = /^$|^(nan|null|undefined)$/i;

function renderDetail(template, row) {
  return String(template || '').replace(/\{([a-zA-Z0-9_一-龥]+)\}/g, (_, k) => {
    const v = row[k];
    return isMissingValue(v) ? '未填' : String(v);
  });
}

function evaluateDeclarativeClauses(row, fieldSet, pack, checks, push) {
  if (!Array.isArray(pack?.declarativeClauses)) return;
  const emit = typeof push === 'function'
    ? push
    : c => checks.push({ ...c, packId: pack.id, ...(c.citation ? {} : { citation: paperRef(pack.id, c.clauseId || pack.id) }) });
  for (const clause of pack.declarativeClauses) {
    if (Array.isArray(clause.requiredFields) && clause.requiredFields.length && !clause.requiredFields.every(f => fieldSet.has(f))) continue;
    const conditions = Array.isArray(clause.when) ? clause.when : [];
    if (!conditions.length) continue;
    if (!conditions.every(cond => matchClauseCondition(row, cond))) continue;
    emit({
      clauseId: clause.id || null,
      domain: clause.domain || pack.name,
      state: clause.state || 'CONFLICTING_EVIDENCE',
      detail: renderDetail(clause.detail, row),
      citation: paperRef(clause.paperId || pack.id, clause.claimId || clause.id, clause.evidenceTier || 'in_use')
    });
  }
}

// ============================================================================
// Neuro-oncology runner (WHO CNS5 / cIMPACT-NOW / RANO / hypermutation)
// ============================================================================

const CODEL_POSITIVE = /共缺失|协同缺失|\bcodel\b|\bcodeleted\b|\bco-?deleted\b/i;
const CODEL_NEGATIVE = /非共缺失|无共缺失|未见共缺失|未共缺失|不伴(?:1p\/?19q)?共缺失|未检出共缺失|非缺失|完整|保留|\bnon-?codel(?:ed)?\b|\bnot?\s+co-?deleted\b|\bintact\b|\bretained\b|\bdisomic\b/i;
const OLIGODENDROGLIOMA_LABEL = /少突|oligodendroglioma/i;

/** Normalise IDH status labels -> 'mutant' | 'wildtype' | null. */
export function normalizeIdh(value) {
  if (isMissingValue(value)) return null;
  const s = normalizeToken(value).replace(/[\s\-_]/g, '');
  if (!s) return null;
  if (/非突变|未突变|不伴突变|无突变|野生型|野生|wild-?type|\bwt\b|non-?mutant|not\s+mutated/.test(s)) return 'wildtype';
  if (/idh[12]?(p\.?)?r132|idh[12]?.{0,6}(突变|mutant|mutated)|突变型|mutant|阳性|positive/.test(s)) return 'mutant';
  const b = parseBoolish(value);
  if (b === true) return 'mutant';
  if (b === false) return 'wildtype';
  return null;
}

/** Normalise 1p/19q status -> 'codel' | 'non-codel' | null. */
export function normalizeCodel(value) {
  if (isMissingValue(value)) return null;
  const s = normalizeToken(value);
  if (CODEL_NEGATIVE.test(s)) return 'non-codel';
  if (CODEL_POSITIVE.test(s)) return 'codel';
  const b = parseBoolish(value);
  if (b === true) return 'codel';
  if (b === false) return 'non-codel';
  return null;
}

/** Normalise CDKN2A/B -> 'homdel' | 'intact' | null (heterozygous loss is neither). */
export function normalizeCdkn2a(value) {
  if (isMissingValue(value)) return null;
  const s = normalizeToken(value);
  if (/intact|正常|完整|无缺失|未见缺失|保留|retained|hetero|hemi|杂合|单等位|no deletion|not deleted/.test(s)) return 'intact';
  if (/homdel|hom-?del|homozygous|biallelic|双等位|纯合|deep\s+del|deep\s+deletion|deleted|缺失/.test(s)) return 'homdel';
  const b = parseBoolish(value);
  if (b === true) return 'homdel';
  if (b === false) return 'intact';
  return null;
}

function normalizeMgmt(value) {
  if (isMissingValue(value)) return null;
  const s = normalizeToken(value);
  if (/未甲基化|非甲基化|unmethylated|negative|阴性|不存在/.test(s)) return 'unmethylated';
  if (/甲基化|methylated|阳性|存在|high/.test(s)) return 'methylated';
  const b = parseBoolish(value);
  if (b === true) return 'methylated';
  if (b === false) return 'unmethylated';
  return null;
}

const RT_MONTH_FIELDS = ['months_since_rt', 'rt_end_months', 'months_after_rt', 'months_post_rt', 'months_since_radiotherapy', 'rt_months'];

/**
 * Single entry point for runner-emitted checks: normalises citation, records the evidence tier
 * and prefixes exploratory details with '[exploratory]' so the tier survives exports/DOCX.
 */
function makeCheckPusher(checks, pack, fallbackPaperId = '') {
  return check => {
    const citation = check.citation || paperRef(fallbackPaperId || pack?.id || '', check.claimId || '');
    const tier = citation.evidenceTier;
    const detail = String(check.detail ?? '');
    checks.push({
      domain: check.domain,
      state: check.state,
      detail: tier === 'exploratory' && !detail.startsWith('[exploratory]') ? `[exploratory] ${detail}` : detail,
      evidenceTier: tier,
      packId: check.packId || pack?.id || null,
      clauseId: check.clauseId || null,
      citation
    });
  };
}

function runNeuroOncologyPack(row, fieldSet, pack, checks) {
  const thresholds = pack?.thresholds || {};
  const methCutoff = Number(thresholds.methylationHighConfidence ?? 0.9);
  const ranoWindow = Number(thresholds.ranoPseudoprogressionWindowMonths ?? 3.5);
  const poleMinTmb = Number(thresholds.poleHypermutationTmb ?? 50);
  const poleTypicalTmb = Number(thresholds.poleTypicalHypermutationTmb ?? 100);
  const push = makeCheckPusher(checks, pack, 'who-cns');

  // 1. Adult diffuse glioma WHO CNS5 & cIMPACT-NOW Update 3 / 5 verification
  if (fieldSet.has('idh_status')) {
    const idh = normalizeIdh(row.idh_status);
    const codel = normalizeCodel(row.codel_1p19q);
    const cdkn = normalizeCdkn2a(row.cdkn2a_del);
    const grade = gradeLevel(row);
    const gradeRaw = String(row.who_grade ?? row.grade ?? '').trim();
    const gradeText = Number.isFinite(grade)
      ? (/级|grade|who|cns/i.test(gradeRaw) ? gradeRaw : `WHO ${grade} 级`)
      : (gradeRaw || '未注');
    const tert = parseBoolish(row.tert_promoter);
    const diag = String(row.who_cns5_diagnosis ?? '').trim();
    const hasDiagColumn = fieldSet.has('who_cns5_diagnosis');

    if (!idh) {
      const raw = String(row.idh_status ?? '').trim();
      checks.push({
        domain: '分子分型核心项',
        state: 'UNKNOWN_NOT_TESTED',
        detail: raw
          ? `IDH1/2 状态「${raw}」无法判读为突变型或野生型，无法完成 WHO CNS5 成人弥漫性胶质瘤一级分型。`
          : 'IDH1/2 突变状态缺失，无法完成 WHO CNS5 成人弥漫性胶质瘤一级分型。',
        evidenceTier: 'in_use',
        packId: pack?.id || 'neuro-oncology-cns5',
        citation: paperRef('who-cns', 'c-who-1')
      });
    } else if (idh === 'mutant') {
      if (!codel) {
        checks.push({
          domain: '1p/19q 共缺失状态完备性',
          state: 'UNKNOWN_NOT_TESTED',
          detail: isMissingValue(row.codel_1p19q)
            ? 'IDH 突变型肿瘤缺少 1p/19q 共缺失状态，无法区分少突胶质细胞瘤与星形细胞瘤，也无法进入 CDKN2A/B 升级判据。'
            : `1p/19q 状态「${String(row.codel_1p19q ?? '').trim()}」无法判读为共缺失或非共缺失，无法完成整合分型。`,
          citation: paperRef('who-cns', 'c-who-1')
        });
      } else if (codel === 'codel') {
        if (!hasDiagColumn) {
          checks.push({
            domain: '整合诊断谱系',
            state: 'SUPPORTED',
            detail: 'IDH 突变伴 1p/19q 共缺失，分子特征符合少突胶质细胞瘤（IDH突变伴1p/19q共缺失）定义判据；当前未提供诊断标注列，未做诊断一致性比对。',
            citation: paperRef('who-cns', 'c-who-1')
          });
        } else if (!diag) {
          checks.push({
            domain: '整合诊断谱系',
            state: 'UNKNOWN_NOT_TESTED',
            detail: 'IDH 突变伴 1p/19q 共缺失，分子特征符合少突胶质细胞瘤判据，但诊断标注（who_cns5_diagnosis）为空，无法比对整合诊断结论。',
            citation: paperRef('who-cns', 'c-who-1')
          });
        } else {
          const matches = OLIGODENDROGLIOMA_LABEL.test(diag);
          checks.push({
            domain: '整合诊断谱系',
            state: matches ? 'SUPPORTED' : 'CONFLICTING_EVIDENCE',
            detail: matches
              ? 'IDH 突变伴 1p/19q 共缺失，符合少突胶质细胞瘤（IDH突变伴1p/19q共缺失）定义判据。'
              : `IDH 突变伴 1p/19q 共缺失，但当前诊断标注为「${diag}」，存在整合分型冲突。`,
            citation: paperRef('who-cns', 'c-who-1')
          });
        }
      } else if (!cdkn) {
        checks.push({
          domain: 'cIMPACT-NOW 分子分级',
          state: 'UNKNOWN_NOT_TESTED',
          detail: 'IDH 突变型星形细胞瘤未提供可判读的 CDKN2A/B 纯合缺失状态，存在低估 WHO 4 级风险。',
          citation: paperRef('cimpact-now-5', 'c-ci5-1')
        });
      } else if (cdkn === 'homdel') {
        if (!Number.isFinite(grade)) {
          checks.push({
            domain: 'CDKN2A/B 分子升级判据',
            state: 'UNKNOWN_NOT_TESTED',
            detail: '检出 CDKN2A/B 纯合缺失，但 WHO 分级缺失或无法判读，无法核验 cIMPACT-NOW Update 5 / WHO CNS5 必要升级判据。',
            citation: paperRef('cimpact-now-5', 'c-ci5-1')
          });
        } else {
          const isG4 = grade >= 4;
          checks.push({
            domain: 'CDKN2A/B 分子升级判据',
            state: isG4 ? 'SUPPORTED' : 'CONFLICTING_EVIDENCE',
            detail: isG4
              ? '检出 CDKN2A/B 纯合缺失，已按 cIMPACT-NOW Update 5 / WHO CNS5 准确判定为 CNS WHO 4 级。'
              : `检出 CDKN2A/B 纯合缺失，但当前分级仍标为「${gradeText || '未定'}」，违反 WHO CNS5 必要升级判据（应定为 4 级）！`,
            citation: paperRef('cimpact-now-5', 'c-ci5-1')
          });
        }
      } else {
        checks.push({
          domain: 'CDKN2A/B 分子分级核验',
          state: 'SUPPORTED',
          detail: `IDH 突变、1p/19q 非共缺失且 CDKN2A/B 完整（Intact），当前分级「${gradeText}」与分子背景一致。`,
          citation: paperRef('cimpact-now-5', 'c-ci5-1')
        });
      }
    } else {
      // IDH-wildtype
      if (tert === true && Number.isFinite(grade) && grade < 4) {
        checks.push({
          domain: '分子 GBM 判据 (cIMPACT-NOW 3)',
          state: 'CONFLICTING_EVIDENCE',
          detail: `成人 IDH 野生型伴 TERT 启动子突变，但当前分级为「${gradeText}」，按分子 GBM 标准应升级为 WHO 4 级。`,
          citation: paperRef('cimpact-now-3', 'c-ci3-1')
        });
      } else if (!Number.isFinite(grade)) {
        checks.push({
          domain: 'IDH 野生型胶质母细胞瘤核验',
          state: 'INDETERMINATE_QC',
          detail: '成人 IDH 野生型弥漫性胶质瘤未记录可判读的 WHO 分级，需先核对分级与分子 GBM 判据（TERT 启动子、EGFR 扩增、+7/-10）再裁定。',
          citation: paperRef('cimpact-now-3', 'c-ci3-1')
        });
      } else if (grade >= 4) {
        checks.push({
          domain: 'IDH 野生型胶质母细胞瘤核验',
          state: 'SUPPORTED',
          detail: `成人 IDH 野生型弥漫性胶质瘤判定为 WHO 4 级（TERTp=${tert === null ? '未注' : tert ? '突变' : '野生型'}），符合 WHO CNS5 标准。`,
          citation: paperRef('cimpact-now-3', 'c-ci3-1')
        });
      } else {
        checks.push({
          domain: 'IDH 野生型胶质母细胞瘤核验',
          state: 'INDETERMINATE_QC',
          detail: 'IDH 野生型低级别形态需进一步排查 EGFR 扩增、+7/-10 及甲基化谱系以排除分子 GBM 或儿童型胶质瘤。',
          citation: paperRef('cimpact-now-3', 'c-ci3-1')
        });
      }
    }

    if (fieldSet.has('mgmt_methylation')) {
      const mgmt = normalizeMgmt(row.mgmt_methylation);
      checks.push({
        domain: 'TMZ 烷化剂敏感性预测标志物',
        state: mgmt ? 'SUPPORTED' : 'UNKNOWN_NOT_TESTED',
        detail: mgmt === 'methylated'
          ? `MGMT 启动子甲基化状态已明确（${row.mgmt_methylation}），支持术后替莫唑胺化疗获益分层。`
          : mgmt === 'unmethylated'
            ? `MGMT 启动子未甲基化（${row.mgmt_methylation}），提示替莫唑胺获益有限，需结合其他分子标志物分层。`
            : `缺失可判读的 MGMT 启动子甲基化检测结果（当前值：${isMissingValue(row.mgmt_methylation) ? '空' : String(row.mgmt_methylation)}）。`,
        citation: paperRef('cgga-gpb-2021', 'c-cgga-1')
      });
    }
  }

  // 2. DNA Methylation Classifier & Borderline QC verification
  if (fieldSet.has('calibrated_score') || fieldSet.has('methylation_class')) {
    const score = toNum(row.calibrated_score);
    const mclass = String(row.methylation_class ?? '');
    const conc = String(row.concordance ?? '');
    const egfr = parseBoolish(row.egfr_amp);
    const c710 = parseBoolish(row.chr7_gain_chr10_loss);
    const cnvKnown = egfr !== null || c710 !== null;
    const hasMolGbm = egfr === true || c710 === true;

    if (!Number.isFinite(score)) {
      checks.push({
        domain: 'DNA 甲基化分类器质控',
        state: 'UNKNOWN_NOT_TESTED',
        detail: '缺少甲基化分类器校准分值（Calibrated Score）。',
        citation: paperRef('capper-nature-2018', 'c-cap-1')
      });
    } else if (score >= methCutoff) {
      checks.push({
        domain: `甲基化分类置信度 (≥${methCutoff.toFixed(2)})`,
        state: 'SUPPORTED',
        detail: `校准分值 ${score.toFixed(2)} ≥ ${methCutoff.toFixed(2)}（匹配簇：${mclass}），达到临床转化高特异度阈值。`,
        citation: paperRef('capper-nature-2018', 'c-cap-1')
      });
    } else {
      checks.push({
        domain: `甲基化灰区分值质控 (0.50–${(methCutoff - 0.01).toFixed(2)})`,
        state: 'INDETERMINATE_QC',
        detail: `校准分值 ${score.toFixed(2)} < ${methCutoff.toFixed(2)} 处于探索性灰区（匹配簇：${mclass}），需警惕低肿瘤纯度并联合 CNV 正交复核，不宜单凭甲基化直接改判。`,
        citation: paperRef('methylation-borderline-exploratory', 'c-exp-1', 'exploratory')
      });
    }

    if (/reclassified/i.test(conc.trim())) {
      checks.push({
        domain: '组织形态 vs 分子甲基化冲突裁定',
        state: Number.isFinite(score) && score >= methCutoff ? 'CONFLICTING_EVIDENCE' : 'INDETERMINATE_QC',
        detail: Number.isFinite(score) && score >= methCutoff
          ? `原组织学诊断「${row.hist_diagnosis}」与高置信甲基化簇「${mclass}」冲突，建议依据 WHO CNS5 整合原则按分子特征重分类并启动病理复片。`
          : `原组织学「${row.hist_diagnosis}」与甲基化簇「${mclass}」不一致且分值处于灰区（${row.calibrated_score ?? '未填'}），需补充测序核验。`,
        citation: paperRef('who-cns', 'c-who-2')
      });
    }

    if (mclass.includes('GBM') || hasMolGbm) {
      if (hasMolGbm) {
        checks.push({
          domain: 'CNV 正交印证 (EGFR / +7/-10)',
          state: 'SUPPORTED',
          detail: `CNV 轨检出 ${[egfr === true && 'EGFR扩增', c710 === true && '+7/-10改变'].filter(Boolean).join(' + ')}，正交支持胶质母细胞瘤分子谱系。`,
          citation: paperRef('cimpact-now-3', 'c-ci3-1')
        });
      } else if (cnvKnown) {
        checks.push({
          domain: 'CNV 正交印证 (EGFR / +7/-10)',
          state: 'INDETERMINATE_QC',
          detail: '甲基化提示 GBM 簇但未见典型 EGFR 扩增或 +7/-10，建议核查 TERT 启动子及组织学坏死/微血管增生。',
          citation: paperRef('cimpact-now-3', 'c-ci3-1')
        });
      } else {
        checks.push({
          domain: 'CNV 正交印证 (EGFR / +7/-10)',
          state: 'UNKNOWN_NOT_TESTED',
          detail: '甲基化提示 GBM 簇，但 EGFR 扩增与 +7/-10 均无检测记录，无法完成 CNV 正交印证。',
          citation: paperRef('cimpact-now-3', 'c-ci3-1')
        });
      }
    }
  }

  // 3. Post-op Follow-up & RANO Trajectory verification
  if (fieldSet.has('followup_status') || (fieldSet.has('months') && !fieldSet.has('idh_status'))) {
    const fStatus = String(row.followup_status ?? '');
    const months = toNum(row.months);
    const hasEvent = parseBoolish(row.event);
    const lastVisit = row.last_visit;

    if (!lastVisit || fStatus === '待随访' || fStatus === '需补充') {
      checks.push({
        domain: '术后临床随访完整性',
        state: 'UNKNOWN_NOT_TESTED',
        detail: `当前状态为「${fStatus || '未更新'}」${!lastVisit ? '，且缺失最近随访日期' : `（上次随访 ${lastVisit}）`}，影响生存终点删失准确性。`,
        citation: paperRef('rano', 'c-rano-1')
      });
    } else {
      checks.push({
        domain: '术后随访记录核验',
        state: 'SUPPORTED',
        detail: `已完成随访登记（最近随访 ${lastVisit}，随访时长 ${Number.isFinite(months) ? months : '未注'} 个月）。`,
        citation: paperRef('rano', 'c-rano-1')
      });
    }

    if (fieldSet.has('months') && !fieldSet.has('idh_status')) {
      checks.push({
        domain: 'WHO CNS5 分子字段完备度',
        state: 'UNKNOWN_NOT_TESTED',
        detail: '当前随访表仅记录病理分级（' + (row.grade || '未知') + '），尚未关联 IDH1/2、1p/19q 与 CDKN2A/B 分子标志物列。',
        citation: paperRef('who-cns', 'c-who-1')
      });
    }
  }

  // 3b. RANO pseudoprogression window. Prefer time since radiotherapy; fall back to the
  // follow-up duration only when no such column exists, and say so in the detail text.
  if (fieldSet.has('followup_status') || fieldSet.has('months')) {
    const event = parseBoolish(row.event);
    if (event === true) {
      const rtField = RT_MONTH_FIELDS.find(f => fieldSet.has(f));
      const rtMonths = rtField ? toNum(row[rtField]) : NaN;
      const followMonths = toNum(row.months);
      const windowValue = Number.isFinite(rtMonths) ? rtMonths : followMonths;
      const proxy = !Number.isFinite(rtMonths);
      if (Number.isFinite(windowValue) && windowValue > 0 && windowValue <= ranoWindow) {
        checks.push({
          domain: 'RANO 早期进展假阳性核查',
          state: 'INDETERMINATE_QC',
          detail: proxy
            ? `术后仅 ${windowValue} 个月（≤${ranoWindow} 个月窗口）即记录终点事件；该判定以随访月数作为放疗后天数的替代（uses follow-up months as proxy，若随访起点非放疗结束则时间窗不成立），按 RANO 标准需核查是否排除放化疗后假性进展（Pseudoprogression）。`
            : `距放疗结束仅 ${windowValue} 个月（≤${ranoWindow} 个月窗口）即记录终点事件，按 RANO 标准需核查是否排除放化疗后假性进展（Pseudoprogression）。`,
          citation: paperRef('rano', 'c-rano-1')
        });
      }
    }
  }

  // 4. Hypermutated / dMMR / MSI-H / POLE & Methylation Cohort Verification
  const dnaRaw = String(row['致病性变异（DNA）'] ?? row.dna_variants ?? '');
  const ihcRaw = String(row['免疫组化结果'] ?? row.ihc_result ?? '');
  const methReport = String(row['甲基化谱报告'] ?? row['甲基化是否完整'] ?? '');
  const tmbRaw = row['TMB大小'] ?? row['TMB_标准化数值'] ?? '';
  const hasMethColumn = fieldSet.has('甲基化谱报告') || fieldSet.has('甲基化是否完整');
  const hasDmmrQueueColumn = fieldSet.has('能否入组IDH突变DMMR队列') || fieldSet.has('能否入组POLE队列');
  if (dnaRaw || hasDmmrQueueColumn || hasMethColumn) {
    if (!dnaRaw && hasDmmrQueueColumn) {
      checks.push({
        domain: 'dMMR / POLE 队列分子证据完备性',
        state: 'UNKNOWN_NOT_TESTED',
        detail: '已记录 dMMR / POLE 队列入组结论，但缺失致病性变异（DNA）文本列，无法进行 IHC-NGS 正交与 POLE 热点突变核验。',
        citation: paperRef('who-cns', 'c-who-2')
      });
    }
    const tmbNum = parseTmbValue(tmbRaw, dnaRaw);
    const hasPoleHotspot = /POLE\s*p\.(?:P286|V411|S459|A456|F367|L424|S297|M444)/i.test(dnaRaw);
    const hasIdhMut = /IDH[12]\s*p\./i.test(dnaRaw) || /IDH-?1\s*\(\+\)/i.test(ihcRaw);
    const hasIdhNegIhc = /IDH-?1\s*\(-\)/i.test(ihcRaw);
    const hasMmrDef = /\b(MSH2|MSH6|MLH1|PMS2)\b/i.test(dnaRaw) || /(MSH2|MSH6|MLH1|PMS2)\s*\(-\)/i.test(ihcRaw);

    if (hasIdhMut && hasIdhNegIhc && !/IDH2/i.test(dnaRaw) && !/R132[CGLS]/i.test(dnaRaw)) {
      checks.push({
        domain: 'IHC 与 NGS IDH 状态正交核查',
        state: 'CONFLICTING_EVIDENCE',
        detail: 'NGS 检出 IDH1 R132H 变异但免疫组化记录为 IDH-1(-)，建议复核石蜡切片克隆号或非经典位点。',
        citation: paperRef('who-cns', 'c-who-2')
      });
    } else if (hasIdhMut && hasMmrDef) {
      checks.push({
        domain: 'IDH突变伴 dMMR 超突变亚群判据',
        state: 'SUPPORTED',
        detail: '同时具备 IDH 致病突变与错配修复通路（MMR）缺陷证据，符合 PMMRDIA / IDH-dMMR 队列分子特征。',
        citation: paperRef('who-cns', 'c-who-1')
      });
    }

    if (hasPoleHotspot) {
      checks.push({
        domain: 'POLE 外切酶结构域超突变核验',
        state: tmbNum === null ? 'UNKNOWN_NOT_TESTED' : tmbNum >= poleMinTmb ? 'SUPPORTED' : 'INDETERMINATE_QC',
        detail: tmbNum !== null
          ? `检出 POLE 外切酶热点突变，伴随 TMB = ${tmbNum} mut/Mb${tmbNum >= poleTypicalTmb ? `（典型超突变 ≥${poleTypicalTmb}）` : '（偏低，需核查肿瘤细胞纯度）'}。`
          : '检出 POLE 热点突变，但未提取到 TMB (mut/Mb) 数值，超突变结论待补录 TMB 后确认。',
        citation: paperRef('who-cns', 'c-who-2')
      });
    } else if (tmbNum === null && (dnaRaw || fieldSet.has('TMB大小') || fieldSet.has('TMB_标准化数值'))) {
      checks.push({
        domain: 'TMB 定量指标完备性',
        state: 'UNKNOWN_NOT_TESTED',
        detail: '当前记录未提取到明确的定量 TMB (mut/Mb) 数值，影响超突变阈值分层统计。',
        citation: paperRef('who-cns', 'c-who-2')
      });
    }
  }

  // 5. Methylation completeness (independent of the DNA/NGS text column)
  if (hasMethColumn) {
    const isComplete = !isMissingValue(methReport) && !methReport.includes('不完整');
    checks.push({
      domain: 'DNA 甲基化图谱完备性',
      state: isComplete ? 'SUPPORTED' : 'UNKNOWN_NOT_TESTED',
      detail: isComplete ? `已具备甲基化分型信息（${methReport.slice(0, 36)}）。` : `甲基化图谱缺失或不完整（${methReport || 'NA'}），建议补跑芯片或调取原始 IDAT。`,
      citation: paperRef('who-cns', 'c-who-2')
    });
  }

  evaluateDeclarativeClauses(row, fieldSet, pack, checks, push);
}

// ============================================================================
// Solid-tumor runner (ASCO/CAP receptors, RECIST 1.1, pan-tumor IO biomarkers)
// ============================================================================

const NADIR_FIELDS = [
  'nadir_sld_mm', 'nadir_sum_mm', 'sld_nadir_mm', 'minimum_sld_mm', 'min_sld_mm',
  'smallest_sld_mm', 'smallest_sum_mm', 'lowest_sld_mm', 'nadir', 'nadir_sld'
];

function normalizeRecistLabel(value) {
  const s = normalizeToken(value);
  if (!s) return null;
  if (/^(cr|c\.r\.)$/.test(s) || /完全缓解|complete\s+response/i.test(s)) return 'CR';
  if (/^(pr|p\.r\.)$/.test(s) || /部分缓解|partial\s+response/i.test(s)) return 'PR';
  if (/^(sd|s\.d\.)$/.test(s) || /稳定|stable\s+disease/i.test(s)) return 'SD';
  if (/^(pd|p\.d\.)$/.test(s) || /进展|progressive\s+disease|progression/i.test(s)) return 'PD';
  return null; // includes NE / 无法评估 -> not testable
}

function runSolidTumorPack(row, fieldSet, pack, checks) {
  const thresholds = pack?.thresholds || {};
  const prRatio = Number(thresholds.recistPrDecreaseRatio ?? -0.3);
  const pdRatio = Number(thresholds.recistPdIncreaseRatio ?? 0.2);
  const pdMinMm = Number(thresholds.recistPdMinAbsMm ?? 5);
  const tmbHigh = Number(thresholds.tmbHighCutoff ?? 10);
  const tmbBorderline = Number(thresholds.tmbBorderlineLow ?? 8);
  const push = makeCheckPusher(checks, pack, 'recist-1-1');

  // 1. ASCO/CAP Breast & Solid-Tumor ER / PR / HER2 Concordance
  if (fieldSet.has('er_status') || fieldSet.has('her2_status') || fieldSet.has('her2_ihc')) {
    const er = String(row.er_status ?? '').trim();
    const pr = String(row.pr_status ?? '').trim();
    const her2 = String(row.her2_status ?? '').trim();
    const ihc = String(row.her2_ihc ?? '').trim();
    const ish = String(row.her2_ish ?? '').trim();
    const subtype = String(row.pam50_subtype ?? row.clinical_subtype ?? '').trim();
    const endocrine = String(row.hormone_therapy ?? '').trim();

    if (ihc === '2+' && (!ish || /^(na|pending|未测|缺失|-)$/i.test(ish))) {
      checks.push({
        domain: 'ASCO/CAP HER2 判读完备性',
        state: 'INDETERMINATE_QC',
        detail: 'HER2 免疫组化为 2+（灰区临界），但缺失 FISH/ISH 原位杂交复核结果，不宜直接定性 HER2 状态。',
        citation: paperRef('asco-cap-her2', 'c-her2-1')
      });
    } else if ((ihc === '3+' || /positive|pos|amplified|^\+$|阳性/i.test(ish)) && /^(negative|neg|-|阴性)$/i.test(her2)) {
      checks.push({
        domain: 'ASCO/CAP HER2 整合状态冲突',
        state: 'CONFLICTING_EVIDENCE',
        detail: `检测提示 HER2 扩增/过表达（IHC=${ihc || '未注'}, ISH=${ish || '未注'}），但 her2_status 标为「${her2}」，存在受体分级冲突！`,
        citation: paperRef('asco-cap-her2', 'c-her2-1')
      });
    } else if (!er && !her2 && !ihc) {
      checks.push({
        domain: '核心分子受体完备性',
        state: 'UNKNOWN_NOT_TESTED',
        detail: 'ER 与 HER2 状态均缺失，无法完成乳腺/实体瘤分子分型与靶向治疗核验。',
        citation: paperRef('asco-cap-erpr', 'c-erpr-1')
      });
    } else {
      checks.push({
        domain: 'ASCO/CAP 受体检测核验',
        state: 'SUPPORTED',
        detail: `受体状态结构完整（ER=${er || '未注'}, PR=${pr || '未注'}, HER2=${her2 || ihc || '未注'}）。`,
        citation: paperRef('asco-cap-her2', 'c-her2-1')
      });
    }

    const erBool = isMissingValue(er) ? null : parseBoolish(er);
    const erNeg = erBool === false || /^(0|0%|<1%|<1％)$/.test(er.trim());
    const prBool = isMissingValue(pr) ? null : parseBoolish(pr);
    const prNegExplicit = prBool === false || /^(0|0%|<1%|<1％)$/.test(pr.trim());
    const prUnknown = prBool === null && !prNegExplicit;
    if (erNeg && prNegExplicit && (/^(yes|true|1|是|有)$/.test(endocrine.toLowerCase()) || parseBoolish(endocrine) === true || /luminal/i.test(subtype))) {
      checks.push({
        domain: '激素受体与内分泌治疗一致性',
        state: 'CONFLICTING_EVIDENCE',
        detail: `ER/PR 双阴性患者却记录为「${subtype || '未注'}」或接受内分泌治疗（hormone_therapy=${endocrine || '未注'}），违反 ASCO/CAP 适应证规范！`,
        citation: paperRef('asco-cap-erpr', 'c-erpr-1')
      });
    } else if (erNeg && prUnknown && (parseBoolish(endocrine) === true || /luminal/i.test(subtype))) {
      checks.push({
        domain: '激素受体与内分泌治疗一致性',
        state: 'INDETERMINATE_QC',
        detail: `ER 阴性但 PR 状态未记录（PR=${pr || '空'}），同时记录内分泌治疗（hormone_therapy=${endocrine || '未注'}）；无法确认是否符合 ASCO/CAP 双阴性除外条件，需补齐 PR 后复核。`,
        citation: paperRef('asco-cap-erpr', 'c-erpr-1')
      });
    }
  }

  // 2. RECIST v1.1 Target Lesion Quantitative Response Audit
  if (fieldSet.has('baseline_sld_mm') && fieldSet.has('followup_sld_mm')) {
    const base = toNum(row.baseline_sld_mm);
    const fol = toNum(row.followup_sld_mm);
    const recordedRaw = String(row.recist_response ?? '').trim();
    const recorded = normalizeRecistLabel(recordedRaw);
    const newLesionFlag = parseBoolish(row.new_lesion);
    const newLesion = newLesionFlag === true;
    const nadirField = NADIR_FIELDS.find(f => fieldSet.has(f));
    const nadirRaw = nadirField ? toNum(row[nadirField]) : NaN;
    const hasNadir = Number.isFinite(nadirRaw) && nadirRaw >= 0;
    const pdReference = hasNadir ? Math.min(nadirRaw, base) : base;
    const pdRatioVsRef = pdReference === 0 ? (fol > 0 ? Infinity : 0) : (fol / pdReference - 1);
    const pdDeltaVsRef = fol - pdReference;

    if (!Number.isFinite(base) || !Number.isFinite(fol) || base <= 0) {
      checks.push({
        domain: 'RECIST 1.1 靶病灶测量完备性',
        state: 'UNKNOWN_NOT_TESTED',
        detail: '缺失基线或随访靶病灶单径总和（SLD, mm），无法完成客观缓解复核。',
        citation: paperRef('recist-1-1', 'c-recist-1')
      });
    } else {
      const absDelta = fol - base;
      const ratio = fol / base - 1;
      const expected = newLesion
        ? 'PD'
        : fol === 0
          ? 'CR'
          : (pdRatioVsRef >= pdRatio && pdDeltaVsRef >= pdMinMm)
            ? 'PD'
            : ratio <= prRatio
              ? 'PR'
              : 'SD';
      const fmtPct = v => (Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : (v === Infinity ? '自 CR (0 mm) 复现' : '无法计算'));
      const baselineNote = hasNadir
        ? `参照最小 SLD（nadir=${Math.min(nadirRaw, base)} mm）判定进展，进展合计需同时满足相对 ≥${(pdRatio * 100).toFixed(0)}% 且绝对增加 ≥${pdMinMm} mm。`
        : `按 RECIST 1.1，进展应对照治疗期间最小 SLD（nadir）；当前无 nadir/smallest-sum 列，本判定仅以基线作参照（基线参照，未使用 nadir），若曾缩小后再增大，可能低估 PD。`;
      const newLesionNote = newLesionFlag === null ? '（基线无 new_lesion 记录，按无新发病灶计算）' : '';

      if (!recorded) {
        checks.push({
          domain: 'RECIST 1.1 靶病灶客观缓解核验',
          state: 'UNKNOWN_NOT_TESTED',
          detail: recordedRaw
            ? `记录值「${recordedRaw}」无法判读为 CR/PR/SD/PD/NE，未做一致性判定。依据基线 ${base} mm → 随访 ${fol} mm，按 RECIST 1.1 测算为 ${expected}。${baselineNote}`
            : `未记录 recist_response，无法做一致性判定。依据基线 ${base} mm → 随访 ${fol} mm（${fmtPct(ratio)}），按 RECIST 1.1 测算为 ${expected}${newLesionNote}。${baselineNote}`,
          citation: paperRef('recist-1-1', 'c-recist-1')
        });
      } else if (recorded !== expected) {
        const smallLesionTrap = recorded === 'PD' && !newLesion && pdRatioVsRef >= pdRatio && pdDeltaVsRef < pdMinMm;
        checks.push({
          domain: 'RECIST 1.1 靶病灶客观缓解核验',
          state: 'CONFLICTING_EVIDENCE',
          detail: (smallLesionTrap
            ? `靶病灶 ${hasNadir ? `从最小 SLD ${Math.min(nadirRaw, base)} mm` : `从基线 ${base} mm`} 增至 ${fol} mm（相对 +${fmtPct(pdRatioVsRef)}，但绝对增加仅 +${pdDeltaVsRef.toFixed(1)} mm < ${pdMinMm} mm），按 RECIST 1.1 应判 SD 而非「${recorded}」！`
            : `靶病灶基线 ${base} mm → 随访 ${fol} mm（变化 ${fmtPct(ratio)}，差值 ${absDelta >= 0 ? '+' : ''}${absDelta.toFixed(1)} mm${newLesion ? '，伴新发病灶' : ''}），按 RECIST 1.1 应为 ${expected}，但当前记录为「${recorded}」！`) + ` ${baselineNote}`,
          citation: paperRef('recist-1-1', 'c-recist-1')
        });
      } else {
        checks.push({
          domain: 'RECIST 1.1 靶病灶客观缓解核验',
          state: 'SUPPORTED',
          detail: `靶病灶 SLD ${base} → ${fol} mm（${fmtPct(ratio)}），与 RECIST 1.1 客观疗效分级「${recorded}」一致。${baselineNote}`,
          citation: paperRef('recist-1-1', 'c-recist-1')
        });
      }
    }
  }

  // 3. Pan-Tumor Immunotherapy Biomarker Gate (MSI-H / TMB)
  if (fieldSet.has('msi_status') || fieldSet.has('tmb_mut_mb') || fieldSet.has('pdl1_cps')) {
    const msi = String(row.msi_status ?? '').trim();
    const tmb = toNum(row.tmb_mut_mb);
    if (Number.isFinite(tmb) && tmb >= tmbBorderline && tmb < tmbHigh && !/msi-h|dmmr/i.test(msi)) {
      checks.push({
        domain: '泛癌种免疫标志物 (MSI-H / TMB) 质控',
        state: 'INDETERMINATE_QC',
        detail: `TMB = ${tmb} mut/Mb 处于临界灰区（${tmbBorderline}–${(tmbHigh - 0.1).toFixed(1)} mut/Mb），建议复核测序 Panel 覆盖度与肿瘤纯度。`,
        citation: paperRef('fda-tmb-io', 'c-io-1', 'exploratory')
      });
    } else if (/msi-h|dmmr/i.test(msi) || (Number.isFinite(tmb) && tmb >= tmbHigh)) {
      checks.push({
        domain: '泛癌种免疫治疗获益标志物',
        state: 'SUPPORTED',
        detail: `满足泛实体瘤免疫检查点抑制剂标志物判据（${[/msi-h|dmmr/i.test(msi) && `MSI=${msi}`, Number.isFinite(tmb) && `TMB=${tmb} mut/Mb`].filter(Boolean).join('，')}）。`,
        citation: paperRef('fda-tmb-io', 'c-io-1', 'exploratory')
      });
    }
  }

  evaluateDeclarativeClauses(row, fieldSet, pack, checks, push);
}

// ============================================================================
// Pack selection & row/table verification
// ============================================================================

/**
 * Fallback-only schema signals. A pack without a `triggerFields` hit is applied only when one
 * of these CNS-specific columns exists, so the neuro-oncology runner can never be applied to an
 * unrelated table just because it happens to have a `months` column.
 */
const NEURO_FALLBACK_FIELDS = [
  'idh_status', 'codel_1p19q', 'cdkn2a_del', 'mgmt_methylation', 'tert_promoter', 'egfr_amp',
  'chr7_gain_chr10_loss', 'calibrated_score', 'methylation_class', 'concordance', 'hist_diagnosis',
  'who_cns5_diagnosis', 'who_grade', 'dna_variants', '致病性变异（DNA）', '甲基化谱报告'
];

function packFallbackFields(pack) {
  if (Array.isArray(pack?.fallbackFields) && pack.fallbackFields.length) return pack.fallbackFields;
  return pack?.id === 'neuro-oncology-cns5' ? NEURO_FALLBACK_FIELDS : [];
}

export function selectActiveRulePacks(fields = [], packId = 'auto') {
  const packs = loadRulePacks();
  if (packId && packId !== 'auto') {
    const found = packs.find(p => p.id === packId);
    if (!found) throw new Error(`未找到指定的临床核验规则包：${packId}`);
    return [{ ...found }];
  }
  const fieldSet = new Set(fields.map(f => f.name));
  const matched = packs.filter(p => (p.triggerFields || []).some(tf => fieldSet.has(tf)));
  if (matched.length) return matched;
  // Weak second pass: only packs that declare (or ship) specialty-specific fallback columns.
  const fallback = packs.filter(p => packFallbackFields(p).some(tf => fieldSet.has(tf)));
  return fallback;
}

function coverageCheck() {
  return {
    domain: '规则包适用范围',
    state: 'UNKNOWN_NOT_TESTED',
    detail: '当前表结构未匹配任何临床证据规则包（无触发字段命中），未执行任何条件级核验；请选择适用规则包或补齐规则包所需的分子/影像/随访字段。',
    evidenceTier: 'in_use',
    packId: null,
    clauseId: null,
    citation: {
      paperId: '',
      paperTitle: '未匹配规则包 · No Applicable Rule Pack',
      year: '',
      evidenceTier: 'in_use',
      claimId: '',
      claimStatement: ''
    }
  };
}

function summarizeChecks(checks) {
  const tierSummary = { in_use: 0, exploratory: 0 };
  let checksRun = 0;
  for (const c of checks) {
    if (c.state !== 'UNKNOWN_NOT_TESTED') checksRun += 1;
    if (c.evidenceTier === 'exploratory') tierSummary.exploratory += 1;
    else tierSummary.in_use += 1;
  }
  return { tierSummary, checksRun, checksNotTested: checks.length - checksRun, checksTotal: checks.length };
}

export function verifyPatientRow(row, fields = [], options = {}) {
  const fieldSet = new Set(fields.map(f => f.name));
  const rowLabel = String(row.case_id ?? row.sample_id ?? row.patient_id ?? `#${row.id}`);
  const activePacks = Array.isArray(options.packs) ? options.packs : selectActiveRulePacks(fields, options.packId || 'auto');
  const checks = [];

  for (const pack of activePacks) {
    const startIdx = checks.length;
    if (pack.id === 'neuro-oncology-cns5') {
      runNeuroOncologyPack(row, fieldSet, pack, checks);
    } else if (pack.id === 'oncology-recist-biomarker') {
      runSolidTumorPack(row, fieldSet, pack, checks);
    } else {
      evaluateDeclarativeClauses(row, fieldSet, pack, checks);
    }
    for (let i = startIdx; i < checks.length; i++) {
      if (checks[i].packId === undefined || checks[i].packId === null) checks[i].packId = pack.id;
    }
  }

  const noApplicablePack = activePacks.length === 0;
  if (!checks.length) checks.push(coverageCheck());

  // Normalise every emitted check: record the evidence tier and surface 'exploratory' in the
  // detail text so the tier is visible after export (DOCX/Markdown), not only in the UI badge.
  for (const c of checks) {
    const tier = c.evidenceTier || c.citation?.evidenceTier || 'in_use';
    c.evidenceTier = tier === 'exploratory' ? 'exploratory' : 'in_use';
    if (c.evidenceTier === 'exploratory' && !String(c.detail ?? '').startsWith('[exploratory]')) {
      c.detail = `[exploratory] ${c.detail ?? ''}`.trim();
    }
    if (c.packId === undefined) c.packId = null;
    if (c.clauseId === undefined) c.clauseId = null;
  }

  const states = new Set(checks.map(c => c.state));
  const overall = states.has('CONFLICTING_EVIDENCE')
    ? 'CONFLICT_REQUIRES_REVIEW'
    : states.has('INDETERMINATE_QC')
      ? 'QC_BORDERLINE'
      : states.has('UNKNOWN_NOT_TESTED')
        ? 'INCOMPLETE_EVIDENCE'
        : 'VERIFIED_CONSISTENT';
  const { tierSummary, checksRun, checksNotTested, checksTotal } = summarizeChecks(checks);

  return {
    rowId: row.id,
    caseLabel: rowLabel,
    activePacks: activePacks.map(p => p.id),
    overall,
    evidenceTier: tierSummary.exploratory === 0 ? 'in_use' : tierSummary.in_use === 0 ? 'exploratory' : 'mixed',
    tierSummary,
    checksRun,
    checksNotTested,
    checksTotal,
    noApplicablePack,
    checks
  };
}

export async function verifyProjectTable(projectId, { tableId, rowId, limit = 200, packId = 'auto' } = {}) {
  const dataset = await projectDataset(projectId, tableId);
  const activePacks = selectActiveRulePacks(dataset.fields, packId);
  const targetRows = rowId != null
    ? dataset.rows.filter(r => r.id === Number(rowId))
    : dataset.rows.slice(0, limit);
  if (rowId != null && !targetRows.length) throw new Error('所选病例不在当前项目队列中。');

  const results = targetRows.map(r => verifyPatientRow(r, dataset.fields, { packId, packs: activePacks }));
  const tierSummary = { in_use: 0, exploratory: 0 };
  const tierVerdicts = { in_use: 0, exploratory: 0, mixed: 0 };
  for (const r of results) {
    tierSummary.in_use += r.tierSummary?.in_use || 0;
    tierSummary.exploratory += r.tierSummary?.exploratory || 0;
    if (r.evidenceTier in tierVerdicts) tierVerdicts[r.evidenceTier] += 1;
  }
  const summary = {
    totalChecked: results.length,
    consistent: results.filter(r => r.overall === 'VERIFIED_CONSISTENT').length,
    conflicts: results.filter(r => r.overall === 'CONFLICT_REQUIRES_REVIEW').length,
    borderlineQc: results.filter(r => r.overall === 'QC_BORDERLINE').length,
    incomplete: results.filter(r => r.overall === 'INCOMPLETE_EVIDENCE').length,
    noApplicablePack: results.filter(r => r.noApplicablePack).length,
    tierSummary,
    tierVerdicts
  };

  return {
    tableId: dataset.table.id,
    tableName: dataset.table.name,
    activePacks: activePacks.map(p => ({ id: p.id, name: p.name, nameEn: p.nameEn, specialty: p.specialty, version: p.version })),
    availablePacks: listRulePacks().map(p => ({ id: p.id, name: p.name, nameEn: p.nameEn, specialty: p.specialty, version: p.version })),
    noApplicablePack: activePacks.length === 0,
    ...(activePacks.length === 0
      ? { notice: '当前表结构未匹配任何临床证据规则包，未执行条件级核验。' }
      : {}),
    literatureCount: list('literature').filter(p => !p.deletedAt).length,
    summary,
    cases: rowId != null ? results : results.filter(r => r.overall !== 'VERIFIED_CONSISTENT').slice(0, 40).concat(results.filter(r => r.overall === 'VERIFIED_CONSISTENT').slice(0, 10))
  };
}
