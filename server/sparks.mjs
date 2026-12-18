import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Papa from 'papaparse';
import { events, get, list, put, root } from './store.mjs';
import { isSensitiveDatasetField, matchRule, selectCohort, sensitiveNamePattern, sourceDataset } from './projects.mjs';
import { sanitizedEnv } from './r-audit.mjs';
import {
  detectPatientUnitField,
  normalizePatientUnitKey,
  extractEmbeddedNumber,
  extractMolecularFeaturesFromText,
  extractMultimodalClinicalFeatures,
  isMissingValue
} from './pipeline.mjs';

const WATCHABLE_TYPES = new Set(['hypothesis_test', 'contingency', 'survival', 'cox_forest']);

function rscriptBin() {
  const win64 = path.join(root, '.runtime', 'R', 'bin', 'x64', 'Rscript.exe');
  const winBase = path.join(root, '.runtime', 'R', 'bin', 'Rscript.exe');
  if (process.env.RSCRIPT_PATH) return process.env.RSCRIPT_PATH;
  if (existsSync(win64)) return win64;
  if (existsSync(winBase)) return winBase;
  return 'Rscript';
}

export function resolveRootSourceId(sourceId) {
  if (!sourceId) return '';
  let currentId = String(sourceId);
  const visited = new Set();
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const src = get('source', currentId);
    if (!src) break;
    const nextParent = src.parentId || src.lineageMeta?.parentSourceId || '';
    if (!nextParent || visited.has(nextParent)) break;
    currentId = String(nextParent);
  }
  return currentId;
}

export function listResearchSparks(projectId) {
  return list('research_spark')
    .filter(s => s.projectId === projectId && !s.deletedAt)
    .sort((a, b) => {
      const rank = s => (s.status === 'awakened_resonated' && !s.dismissedBanner ? 0 : s.status === 'awakened_resonated' ? 1 : s.status === 'dormant_accumulating' ? 2 : 3);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      return String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || ''));
    });
}

export function dismissResearchSparkBanner(projectId, sparkId, actor = 'human') {
  const existing = get('research_spark', sparkId);
  if (!existing || existing.projectId !== projectId || existing.deletedAt) {
    throw new Error('找不到该灵感探索线索。');
  }
  const updated = put('research_spark', sparkId, {
    ...existing,
    dismissedBanner: true,
    updatedAt: new Date().toISOString()
  }, { actor, summary: `已查阅灵感唤醒提示：${existing.title}`, projectId });
  events.emit('change', { kind: 'research_spark', id: sparkId });
  return updated;
}

export function captureWhyNotSpark({ projectId, checkpointId, toolName, title, summary, reason }, actor = 'human') {
  const cleanReason = String(reason || '').trim().slice(0, 360);
  if (!projectId || !cleanReason) return null;
  const id = randomUUID();
  const now = new Date().toISOString();
  const spark = put('research_spark', id, {
    projectId,
    origin: 'why_not_override',
    status: 'anchored_rationale',
    title: String(title || toolName || '临床核验纠偏直觉').slice(0, 120),
    hypothesis: cleanReason,
    contextSummary: String(summary || '').slice(0, 240),
    checkpointId: checkpointId || null,
    createdAt: now,
    updatedAt: now
  }, { actor, summary: `捕获医生 Why-Not 临床直觉：${String(title || '').slice(0, 40)}`, projectId });
  events.emit('change', { kind: 'research_spark', id });
  return spark;
}

function formatP(p) {
  if (p === null || p === undefined || !Number.isFinite(Number(p))) return '—';
  const num = Number(p);
  if (num < 0.0001) return num.toExponential(2);
  return num.toFixed(4);
}

function sparkSignatureKey({ projectId, rootSourceId, type, fieldX, fieldY, groupField, timeField, eventField, filter }) {
  return JSON.stringify([
    projectId || '',
    rootSourceId || '',
    type || '',
    fieldX || '',
    fieldY || '',
    groupField || '',
    timeField || '',
    eventField || '',
    filter || {}
  ]);
}

function hasSensitiveFieldName(analysisRecord) {
  const candidateNames = [
    analysisRecord.fieldX,
    analysisRecord.fieldY,
    analysisRecord.groupField,
    analysisRecord.timeField,
    analysisRecord.eventField,
    ...((analysisRecord.filter?.rules || []).map(r => r?.field))
  ].filter(Boolean).map(String);
  return candidateNames.some(name => sensitiveNamePattern.test(name));
}

function defaultRetestMethodForType(type) {
  if (type === 'hypothesis_test') return 'Welch t-test (2 groups) / Welch one-way ANOVA (>2 groups; main analysis uses Kruskal-Wallis) + Mann-Whitney/Kruskal-Wallis';
  if (type === 'contingency') return 'Fisher exact test (2x2, min expected < 5) / Pearson Chi-square';
  if (type === 'survival') return 'Log-rank test (survdiff)';
  if (type === 'cox_forest') return 'Log-rank test (survdiff; main analysis fits multivariable Cox PH)';
  return type || 'exploratory';
}

function buildAwakeningNotices({ title, baselineN, nextN, primaryP, secondaryP = null, retestCount = 1 }) {
  const secZh = secondaryP !== null && secondaryP !== undefined ? `, 非参数 P = ${formatP(secondaryP)}` : '';
  const secEn = secondaryP !== null && secondaryP !== undefined ? `, non-parametric P = ${formatP(secondaryP)}` : '';
  return {
    awakeningNotice: `您此前关注的探索线索「${title}」，随着新入库病例积累，独立患者样本已由 ${baselineN} 例增至 ${nextN} 例，出现初步信号（探索性，未对重复观测做校正；累计检验 ${retestCount} 次，P = ${formatP(primaryP)}${secZh}），请按预设统计方案独立复核。`,
    awakeningNoticeEn: `Your earlier exploratory spark "${title}" shows a preliminary exploratory signal (unadjusted for repeated observations across ${retestCount} checks) as accumulated independent patients grew from ${baselineN} to ${nextN} (P = ${formatP(primaryP)}${secEn}). Verify with a prespecified analysis.`
  };
}

export function registerOrUpdateSparkFromAnalysis(analysisRecord, actor = 'ai', opts = {}) {
  if (!analysisRecord || !WATCHABLE_TYPES.has(analysisRecord.type)) return null;
  // Never store sensitive field names (PHI identifiers, free-text notes, dates/visits)
  if (hasSensitiveFieldName(analysisRecord)) return null;

  const n = Number(analysisRecord.n || 0);
  const pVal = analysisRecord.pValue !== null && analysisRecord.pValue !== undefined && Number.isFinite(Number(analysisRecord.pValue))
    ? Number(analysisRecord.pValue)
    : null;
  const minPatients = Math.max(8, Number(opts.minPatients || 16));
  const alpha = Number(opts.alpha || 0.05);
  const isUnderpoweredHunch = n > 0 && n < minPatients && (pVal === null || pVal >= alpha);

  const rootSourceId = resolveRootSourceId(analysisRecord.sourceId);
  if (!rootSourceId) return null;
  const rootSrc = get('source', rootSourceId);
  const analysisSrc = analysisRecord.sourceId ? get('source', analysisRecord.sourceId) : null;
  const transformUnit = analysisSrc?.lineageMeta?.transform?.startsWith('patient_unit_dedup_by_')
    ? analysisSrc.lineageMeta.transform.slice('patient_unit_dedup_by_'.length)
    : '';
  const inheritedUnitField = analysisSrc?.lineageMeta?.rollupMeta?.unitField || transformUnit || '';
  const sig = sparkSignatureKey({
    projectId: analysisRecord.projectId,
    rootSourceId,
    type: analysisRecord.type,
    fieldX: analysisRecord.fieldX,
    fieldY: analysisRecord.fieldY,
    groupField: analysisRecord.groupField,
    timeField: analysisRecord.timeField,
    eventField: analysisRecord.eventField,
    filter: analysisRecord.filter
  });

  const existing = list('research_spark').find(s => !s.deletedAt && s.signature === sig);
  // Check existing sparks BEFORE returning early so normal reruns can awaken dormant sparks!
  if (!existing && !isUnderpoweredHunch && !opts.watchSpark) return null;

  const now = new Date().toISOString();
  const metricLabel = [analysisRecord.fieldX, analysisRecord.fieldY, analysisRecord.timeField].filter(Boolean)[0] || analysisRecord.type;
  const grpLabel = analysisRecord.groupField || analysisRecord.fieldY || 'group';
  const defaultTitle = `${metricLabel} × ${grpLabel}`;
  const title = String(opts.title || analysisRecord.sparkTitle || analysisRecord.name || defaultTitle).slice(0, 120);
  const hypothesis = String(
    opts.hypothesis ||
    `早期探索样本量较小时（独立患者 N = ${n}, P = ${formatP(pVal)}）尚未跨过显著性门槛；挂载于主数据源持续等待后续新病例入库复核。`
  ).slice(0, 360);

  if (existing) {
    // If existing spark was dormant and a manual re-run already crossed threshold, awaken it
    const nextRetestCount = Number(existing.retestCount || 1) + 1;
    const nowPowered = n >= (existing.minPatients || minPatients) && pVal !== null && pVal < (existing.alpha || alpha) && n > existing.baselineN;
    const nextStatus = nowPowered ? 'awakened_resonated' : existing.status;
    const retestMethod = existing.retestMethod || defaultRetestMethodForType(analysisRecord.type);
    const notices = buildAwakeningNotices({
      title: existing.title,
      baselineN: existing.baselineN,
      nextN: n,
      primaryP: pVal,
      retestCount: nextRetestCount
    });
    const updated = put('research_spark', existing.id, {
      ...existing,
      currentN: n,
      currentP: pVal,
      retestCount: nextRetestCount,
      retestMethod,
      sourceAnalysisId: analysisRecord.id,
      status: nextStatus,
      ...(nowPowered && existing.status !== 'awakened_resonated' ? {
        awakenedAt: now,
        dismissedBanner: false,
        ...notices
      } : {}),
      updatedAt: now
    }, { actor, summary: `更新探索线索状态：${existing.title} (N=${n}，第 ${nextRetestCount} 次检验)`, projectId: analysisRecord.projectId });
    events.emit('change', { kind: 'research_spark', id: existing.id });
    return updated;
  }

  const id = randomUUID();
  const created = put('research_spark', id, {
    projectId: analysisRecord.projectId,
    origin: opts.origin || 'exploratory_query',
    status: 'dormant_accumulating',
    signature: sig,
    title,
    hypothesis,
    rootSourceId,
    rawTableNumberId: rootSrc?.tableId ?? null,
    sourceId: analysisRecord.sourceId,
    tableId: analysisRecord.tableId,
    unitField: inheritedUnitField,
    sourceAnalysisId: analysisRecord.id,
    analysisType: analysisRecord.type,
    fieldX: analysisRecord.fieldX || '',
    fieldY: analysisRecord.fieldY || '',
    groupField: analysisRecord.groupField || '',
    timeField: analysisRecord.timeField || '',
    eventField: analysisRecord.eventField || '',
    filter: analysisRecord.filter || {},
    filterSummary: analysisRecord.filterSummary || '默认队列',
    minPatients,
    alpha,
    baselineN: n,
    baselineP: pVal,
    currentN: n,
    currentP: pVal,
    secondaryP: null,
    retestCount: 1,
    retestMethod: defaultRetestMethodForType(analysisRecord.type),
    dismissedBanner: false,
    awakenedAt: null,
    awakeningNotice: '',
    awakeningNoticeEn: '',
    createdAt: now,
    updatedAt: now
  }, {
    actor,
    summary: `静默捕获待积累探索火花：${title}（基线独立患者 N=${n}, P=${formatP(pVal)}，目标 N≥${minPatients}）`,
    projectId: analysisRecord.projectId
  });
  events.emit('change', { kind: 'research_spark', id });
  return created;
}

function resolveDerivedRowValue(row, targetField, textFields) {
  if (!targetField) return null;
  if (Object.hasOwn(row, targetField) && !isMissingValue(row[targetField])) {
    return row[targetField];
  }
  const lower = targetField.toLowerCase();
  for (const tf of textFields) {
    const txt = row[tf];
    if (isMissingValue(txt)) continue;
    if (/tmb/i.test(lower)) {
      const mol = extractMolecularFeaturesFromText(txt, {});
      if (mol.tmb !== null) return mol.tmb;
    }
    if (/vaf/i.test(lower)) {
      const mol = extractMolecularFeaturesFromText(txt, { explicitVaf: true });
      if (mol.maxVafPct !== null) return mol.maxVafPct;
    }
    const mm = extractMultimodalClinicalFeatures(txt);
    if (/lvef|射血分数/i.test(lower) && mm.lvefPct !== null) return mm.lvefPct;
    if (/egfr|滤过率/i.test(lower) && mm.egfr !== null) return mm.egfr;
    if (/sofa/i.test(lower) && mm.sofaScore !== null) return mm.sofaScore;
    if (/lactate|乳酸/i.test(lower) && mm.lactateMmol !== null) return mm.lactateMmol;
    if (/sld|径线/i.test(lower) && mm.lesionSldMm !== null) return mm.lesionSldMm;
    if (/pao2|氧合/i.test(lower) && mm.pao2Fio2 !== null) return mm.pao2Fio2;
  }
  const baseName = targetField.replace(/_(?:数值|标准化数值|clean)$/i, '');
  if (baseName !== targetField && Object.hasOwn(row, baseName)) {
    const emb = extractEmbeddedNumber(row[baseName], /tmb/i.test(baseName) ? 'tmb' : 'generic');
    if (emb !== null) return emb;
  }
  return null;
}

function deduplicateAndFilterSparkCohort(dataset, spark) {
  const fields = dataset.fields || [];
  const textFields = fields.filter(f => ['text', 'long_text'].includes(f.type)).map(f => f.name);
  const unitField = (spark?.unitField && fields.some(f => f.name === spark.unitField))
    ? spark.unitField
    : detectPatientUnitField(fields);

  // Deduplicate strictly to 1 baseline record per independent patient unit!
  const seenUnits = new Set();
  const dedupRows = [];
  for (const rawRow of dataset.rows || []) {
    if (unitField) {
      if (isMissingValue(rawRow[unitField])) continue;
      const key = normalizePatientUnitKey(rawRow[unitField]);
      if (!key || seenUnits.has(key)) continue;
      seenUnits.add(key);
    }
    const enriched = { ...rawRow };
    for (const col of [spark.fieldX, spark.fieldY, spark.groupField, spark.timeField, spark.eventField]) {
      if (col && (enriched[col] === undefined || isMissingValue(enriched[col]))) {
        const val = resolveDerivedRowValue(rawRow, col, textFields);
        if (val !== null) enriched[col] = val;
      }
    }
    dedupRows.push(enriched);
  }

  // Apply stored cohort filter rules
  let pool = dedupRows;
  const f = spark.filter || {};
  if (f.includedOnly && pool.some(r => 'included' in r)) pool = selectCohort(pool, { includedOnly: true });
  if (f.minAge && Number(f.minAge) > 0 && pool.some(r => 'age' in r)) pool = selectCohort(pool, { minAge: f.minAge });
  if (f.group && f.group !== 'all' && pool.some(r => 'group' in r)) pool = pool.filter(r => String(r.group) === String(f.group));
  for (const rule of f.rules || []) {
    pool = pool.filter(r => matchRule(r, rule));
  }
  return { rows: pool, unitField };
}

function evaluateSparkInIsolatedR(rows, spark) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'clinsaber-spark-r-'));
  try {
    // Strip all unreferenced columns before writing temp CSV so zero identifiers enter the temp folder
    const neededCols = [...new Set([spark.fieldX, spark.fieldY, spark.groupField, spark.timeField, spark.eventField].filter(Boolean))];
    const minimalRows = rows.map(r => Object.fromEntries(neededCols.map(c => [c, r[c] ?? ''])));
    writeFileSync(path.join(tmp, 'sub.csv'), Papa.unparse(minimalRows), 'utf8');

    const rCode = `
options(scipen = 99)
d <- read.csv("sub.csv", stringsAsFactors = FALSE, check.names = FALSE)
tp <- ${JSON.stringify(spark.analysisType)}
fx <- ${JSON.stringify(spark.fieldX || '')}
fy <- ${JSON.stringify(spark.fieldY || '')}
gf <- ${JSON.stringify(spark.groupField || '')}
tf <- ${JSON.stringify(spark.timeField || '')}
ef <- ${JSON.stringify(spark.eventField || '')}
p1 <- NA_real_
p2 <- NA_real_
retest_method <- ""

if (tp == "hypothesis_test" && nzchar(fx) && nzchar(gf) && (fx %in% names(d)) && (gf %in% names(d))) {
  y <- suppressWarnings(as.numeric(d[[fx]]))
  g <- trimws(as.character(d[[gf]]))
  keep <- is.finite(y) & nzchar(g) & !(tolower(g) %in% c("na", "null"))
  y <- y[keep]; g <- factor(g[keep])
  if (nlevels(g) == 2 && min(table(g)) >= 2) {
    p1 <- tryCatch(t.test(y ~ g, var.equal = FALSE)$p.value, error = function(e) NA_real_)
    p2 <- tryCatch(suppressWarnings(wilcox.test(y ~ g, exact = FALSE)$p.value), error = function(e) NA_real_)
    retest_method <- "Welch t-test (primary) / Mann-Whitney U (secondary)"
  } else if (nlevels(g) > 2 && min(table(g)) >= 2) {
    p1 <- tryCatch(oneway.test(y ~ g, var.equal = FALSE)$p.value, error = function(e) NA_real_)
    p2 <- tryCatch(kruskal.test(y ~ g)$p.value, error = function(e) NA_real_)
    retest_method <- "Welch one-way ANOVA (primary; main analysis uses Kruskal-Wallis) / Kruskal-Wallis (secondary)"
  }
} else if (tp == "contingency" && nzchar(fx) && nzchar(fy) && (fx %in% names(d)) && (fy %in% names(d))) {
  x <- trimws(as.character(d[[fx]]))
  y <- trimws(as.character(d[[fy]]))
  keep <- nzchar(x) & nzchar(y)
  tbl <- table(x[keep], y[keep])
  if (nrow(tbl) >= 2 && ncol(tbl) >= 2) {
    chi <- tryCatch(suppressWarnings(chisq.test(tbl, correct = FALSE)), error = function(e) NULL)
    min_exp <- if (!is.null(chi)) min(chi$expected) else 0
    if (min_exp < 5 && nrow(tbl) == 2 && ncol(tbl) == 2) {
      p1 <- tryCatch(fisher.test(tbl)$p.value, error = function(e) NA_real_)
      retest_method <- "Fisher exact test (2x2)"
    } else if (!is.null(chi)) {
      p1 <- chi$p.value
      retest_method <- "Pearson Chi-square"
    }
  }
} else if ((tp == "survival" || tp == "cox_forest") && nzchar(tf) && nzchar(ef) && nzchar(gf)) {
  suppressPackageStartupMessages(library(survival))
  tm <- suppressWarnings(as.numeric(d[[tf]]))
  ev_raw <- tolower(trimws(as.character(d[[ef]])))
  ev <- ifelse(ev_raw %in% c("1", "true", "yes", "dead", "是", "死亡"), 1, 0)
  g <- factor(trimws(as.character(d[[gf]])))
  keep <- is.finite(tm) & !is.na(ev) & nzchar(as.character(g))
  if (sum(keep) >= 6 && nlevels(factor(g[keep])) >= 2) {
    lr <- tryCatch(survdiff(Surv(tm[keep], ev[keep]) ~ factor(g[keep])), error = function(e) NULL)
    if (!is.null(lr)) {
      p1 <- 1 - pchisq(lr$chisq, df = length(lr$n) - 1)
      retest_method <- if (tp == "cox_forest") "Log-rank test (survdiff; main analysis fits multivariable Cox PH)" else "Log-rank test (survdiff)"
    }
  }
}

fmt <- function(v) if (is.finite(v)) sprintf("%.8g", v) else "null"
esc <- function(s) gsub('"', '\\\\"', s, fixed = TRUE)
cat(sprintf('{"p1": %s, "p2": %s, "retestMethod": "%s"}\\n', fmt(p1), fmt(p2), esc(retest_method)))
`;
    writeFileSync(path.join(tmp, 'eval.R'), rCode, 'utf8');
    const env = sanitizedEnv({ LANGUAGE: 'en' });
    if (process.platform === 'win32') {
      for (const key of Object.keys(env)) if (key === 'LANG' || key.startsWith('LC_')) delete env[key];
      env.LC_ALL = 'English_United States.utf8';
    }
    const out = execFileSync(rscriptBin(), ['--vanilla', 'eval.R'], {
      cwd: tmp,
      encoding: 'utf8',
      timeout: 20000,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim();
    const parsed = JSON.parse(out.split(/\r?\n/).at(-1));
    return { primaryP: parsed.p1, secondaryP: parsed.p2, retestMethod: parsed.retestMethod || '' };
  } catch (err) {
    console.warn('[sparks] evaluateSparkInIsolatedR failed:', { sparkId: spark?.id, analysisType: spark?.analysisType }, err?.message || err);
    return { primaryP: null, secondaryP: null, retestMethod: '' };
  } finally {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

export async function reevaluateDormantSparks({ sourceId = null, tableNumberId = null, projectId = null } = {}, actor = 'system') {
  const resolvedFilterRoot = sourceId ? resolveRootSourceId(sourceId) : null;
  const dormant = list('research_spark').filter(s => {
    if (s.deletedAt || s.status !== 'dormant_accumulating') return false;
    if (projectId && s.projectId !== projectId) return false;
    if (resolvedFilterRoot && s.rootSourceId !== resolvedFilterRoot && s.sourceId !== sourceId) return false;
    if (tableNumberId !== null && tableNumberId !== undefined && s.rawTableNumberId !== null && Number(s.rawTableNumberId) !== Number(tableNumberId)) {
      return false;
    }
    return Boolean(s.rootSourceId);
  });

  if (!dormant.length) return [];
  const awakened = [];
  const datasetCache = new Map();

  for (const spark of dormant) {
    try {
      let ds = datasetCache.get(spark.rootSourceId);
      if (!ds) {
        ds = await sourceDataset(spark.rootSourceId);
        datasetCache.set(spark.rootSourceId, ds);
      }
      // Guard sensitive columns under schema_only
      if (ds.privacyMode === 'schema_only') {
        const watchedCols = new Set([spark.fieldX, spark.fieldY, spark.groupField, spark.timeField, spark.eventField].filter(Boolean));
        if ((ds.fields || []).some(f => watchedCols.has(f.name) && isSensitiveDatasetField(f))) continue;
      }

      const { rows: cleanPatientRows } = deduplicateAndFilterSparkCohort(ds, spark);
      const nextN = cleanPatientRows.length;
      // Fast-path: if independent patient count has not grown, skip R completely
      if (nextN <= Number(spark.currentN || 0)) continue;

      const { primaryP, secondaryP, retestMethod } = evaluateSparkInIsolatedR(cleanPatientRows, spark);
      const nextRetestCount = Number(spark.retestCount || 1) + 1;
      const resolvedRetestMethod = retestMethod || spark.retestMethod || defaultRetestMethodForType(spark.analysisType);
      const now = new Date().toISOString();
      const crossedPowerAndSignal =
        nextN >= Number(spark.minPatients || 16) &&
        primaryP !== null &&
        Number.isFinite(primaryP) &&
        primaryP < Number(spark.alpha || 0.05);

      if (crossedPowerAndSignal) {
        const notices = buildAwakeningNotices({
          title: spark.title,
          baselineN: spark.baselineN,
          nextN,
          primaryP,
          secondaryP,
          retestCount: nextRetestCount
        });
        const updated = put('research_spark', spark.id, {
          ...spark,
          status: 'awakened_resonated',
          currentN: nextN,
          currentP: primaryP,
          secondaryP,
          retestCount: nextRetestCount,
          retestMethod: resolvedRetestMethod,
          awakenedAt: now,
          dismissedBanner: false,
          ...notices,
          updatedAt: now
        }, {
          actor,
          summary: `探索线索初步信号提示：「${spark.title}」（独立患者 N: ${spark.baselineN} → ${nextN}，第 ${nextRetestCount} 次检验，P = ${formatP(primaryP)}，探索性未校正）`,
          projectId: spark.projectId
        });
        awakened.push(updated);
        events.emit('change', { kind: 'research_spark', id: spark.id });
      } else {
        put('research_spark', spark.id, {
          ...spark,
          currentN: nextN,
          currentP: primaryP ?? spark.currentP,
          secondaryP: secondaryP ?? spark.secondaryP,
          retestCount: nextRetestCount,
          retestMethod: resolvedRetestMethod,
          updatedAt: now
        }, {
          actor,
          summary: `探索线索数据持续积累：「${spark.title}」（独立患者 N: ${spark.baselineN} → ${nextN}，第 ${nextRetestCount} 次检验，P = ${formatP(primaryP)}）`,
          projectId: spark.projectId
        });
        events.emit('change', { kind: 'research_spark', id: spark.id });
      }
    } catch (err) {
      // Never disrupt primary data write operations if background spark evaluation fails
      console.warn('[sparks] reevaluateDormantSparks failed for spark:', { sparkId: spark?.id, projectId: spark?.projectId }, err?.message || err);
    }
  }
  return awakened;
}
