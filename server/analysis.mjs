import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Papa from 'papaparse';
import { root, dataDir, put, get, list, version, events } from './store.mjs';
import { defaultProject, defaultTable, projectDataset, sourceDataset, sourceProtection, sourceNeedsRefresh, matchRule, owned, owner, folderSlot, selectCohort, describeFilter, isSensitiveDatasetField, shareableSummaryRows, screenTextForSensitiveValues } from './projects.mjs';
import { assertKnownPatientUnits, auditPatientUnits, isMaterializingAnalysis, refreshAnalysisTables } from './pipeline.mjs';
import { generalFigureStyle, groupFigureStyle, normalizeFigureOptions, withPlotDevices, withoutPlotDevices } from './figure-style.mjs';
import { reevaluateDormantSparks, registerOrUpdateSparkFromAnalysis } from './sparks.mjs';
import { assertRSourceSafe, sanitizedEnv } from './r-audit.mjs';
import { syncProjectExplicitFilesystem } from './project-fs.mjs';

export { selectCohort };
export const presets = {
  baseline: '队列基线特征表 (Table 1)',
  table1_sci: 'SCI 全分层三线基线表 (Welch/Kruskal/Fisher精确P值)',
  consort_flow: 'CONSORT / STROBE 队列入排流程图',
  hypothesis_test: '严谨组间推断检验 (Welch/Mann-Whitney + 效应量g & 95%CI)',
  contingency: '列联表卡方/Fisher精确检验 (含 OR & 95%CI)',
  logistic_forest: '单/多因素 Logistic 回归森林图 (OR & 95%CI)',
  roc_auc: 'ROC 诊断效能曲线 (AUC 95%CI 与最佳截断值)',
  correlation_matrix: '多变量相关性热图 (Spearman/Pearson + FDR校正)',
  mixed_repeated: '多样本/纵向混合效应模型 (LMM 随机截距 & ICC)',
  survival: 'Kaplan–Meier 生存分析',
  cox_forest: '多因素 Cox 回归森林图 (HR & 95%CI)',
  descriptive: '连续变量描述性统计',
  histogram: '分布直方图',
  boxplot: '分组/单变量箱线图',
  scatter: '相关性散点图',
  bar: '分类频数条形图',
  line: '趋势折线图',
  density: '核密度分布图',
  ecdf: '经验累积分布 (ECDF)',
  custom: '自定义 R 脚本分析'
};

const latest = new Map(), running = new Set();
const independentUnitPresets = new Set([
  'baseline', 'table1_sci', 'hypothesis_test', 'contingency', 'logistic_forest',
  'roc_auc', 'correlation_matrix', 'survival', 'cox_forest'
]);
const analysisAttemptKey = dataset => JSON.stringify([dataset.fingerprint, dataset.version, dataset.table.filter]);
export function rPath() { const local = path.join(root, '.runtime', 'R', 'bin', 'Rscript.exe'); return process.env.RSCRIPT_PATH || (existsSync(local) ? local : 'Rscript'); }
const activeR = new Set();
export function cancelAnalyses() {
  for (const child of activeR) child.kill();
}
export function executeR(script, directory) {
  const file = path.join(directory, 'analysis.R'); writeFileSync(file, withPlotDevices(script), 'utf8');
  return new Promise((resolve, reject) => {
    const environment = sanitizedEnv({ LANGUAGE: 'en' });
    if (process.platform === 'win32') {
      for (const key of Object.keys(environment)) if (key === 'LANG' || key.startsWith('LC_')) delete environment[key];
      environment.LC_ALL = 'English_United States.utf8';
    }
    const child = spawn(rPath(), ['--vanilla', file], { cwd: directory, windowsHide: true, env: environment });
    activeR.add(child);
    child.once('close', () => activeR.delete(child));
    let output = ''; let settled = false;
    const timer = setTimeout(() => { child.kill(); finish(new Error('分析超过 120 秒，已停止。')); }, 120000);
    function finish(error) { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(output); }
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { if (output.length < 200000) output += chunk.toString(); });
    child.on('error', e => finish(new Error(`无法启动 R：${e.message}`)));
    child.on('close', code => finish(code === 0 ? null : new Error(`R 分析失败：${output.slice(-1800)}`)));
  });
}

function buildScript(type, fields, opts) {
  if (type === 'custom') {
    const customCode = String(opts.code || '');
    assertRSourceSafe(customCode, '自定义 R 分析脚本');
    return cohortRead + customCode;
  }
  if (type === 'consort_flow') return consortFlowScript(opts.consortSteps || [], opts.figureOptions);
  if (type === 'table1_sci') return sciTable1Script(fields, opts.groupField, opts.figureOptions);
  if (type === 'hypothesis_test') return hypothesisTestScript(fields, opts);
  if (type === 'logistic_forest') return logisticForestScript(fields, opts);
  if (type === 'roc_auc') return rocAucScript(fields, opts);
  if (type === 'correlation_matrix') return correlationMatrixScript(fields, opts);
  if (type === 'mixed_repeated') return mixedRepeatedScript(fields, opts);
  if (type === 'cox_forest') return coxForestScript(fields, opts);
  if (type === 'baseline' || type === 'survival') return clinicalScript(type, fields, opts);
  if (type === 'contingency') return contingencyScript(fields, opts.fieldX, opts.fieldY, opts.figureOptions);
  return presetScript(type, fields, opts.fieldX, opts.fieldY, opts.figureOptions);
}

async function computeConsortSteps(dataset) {
  const rawSource = await sourceDataset(dataset.table.sourceId);
  const steps = [{ step: 1, stage: '原始数据源总记录', remaining: rawSource.rows.length, excluded: 0, reason: '初始入库样本' }];
  let pool = [...rawSource.rows];
  if (Array.isArray(dataset.table.rowIds)) {
    const allowed = new Set(dataset.table.rowIds);
    const next = pool.filter(r => allowed.has(r.id));
    steps.push({ step: steps.length + 1, stage: '项目选定子表范围', remaining: next.length, excluded: pool.length - next.length, reason: '非本子表勾选范围' });
    pool = next;
  }
  const f = dataset.table.filter || {};
  if (f.includedOnly && pool.some(r => 'included' in r)) {
    const next = selectCohort(pool, { includedOnly: true });
    steps.push({ step: steps.length + 1, stage: '纳入研究标记核查', remaining: next.length, excluded: pool.length - next.length, reason: '未纳入标记 (included=FALSE)' });
    pool = next;
  }
  if (f.minAge && Number(f.minAge) > 0 && pool.some(r => 'age' in r)) {
    const next = selectCohort(pool, { minAge: f.minAge });
    steps.push({ step: steps.length + 1, stage: `年龄标准 (≥${f.minAge}岁)`, remaining: next.length, excluded: pool.length - next.length, reason: `年龄 < ${f.minAge} 岁` });
    pool = next;
  }
  if (f.group && f.group !== 'all' && pool.some(r => 'group' in r)) {
    const next = pool.filter(r => String(r.group) === String(f.group));
    steps.push({ step: steps.length + 1, stage: `限定分组 (${f.group})`, remaining: next.length, excluded: pool.length - next.length, reason: `非目标分组` });
    pool = next;
  }
  const labelOf = name => dataset.fields.find(col => col.name === name)?.label || name;
  for (const rule of f.rules || []) {
    const next = pool.filter(r => matchRule(r, rule));
    const desc = `${labelOf(rule.field)} ${rule.op} ${rule.value ?? ''}`.trim();
    steps.push({ step: steps.length + 1, stage: `指标筛选 (${desc})`, remaining: next.length, excluded: pool.length - next.length, reason: `不满足 ${desc}` });
    pool = next;
  }
  if (steps.length === 1) {
    steps.push({ step: 2, stage: '最终纳入统计分析队列', remaining: pool.length, excluded: 0, reason: '全部记录纳入分析' });
  } else {
    steps.push({ step: steps.length + 1, stage: '最终纳入统计分析队列', remaining: pool.length, excluded: 0, reason: '进入正式统计与建模' });
  }
  return steps;
}

function tableDataVersion(tableId) {
  if (!tableId || tableId === defaultTable) return version('data');
  const tbl = get('project_table', tableId);
  if (!tbl) return version('data');
  let src = get('source', tbl.sourceId);
  while (src?.parentId) src = get('source', src.parentId);
  return src?.tableId ? version('data:' + src.tableId) : version('data');
}

export async function runAnalysis({ type = 'baseline', projectId = defaultProject, tableId, folderId = null, name, fieldX, fieldY, groupField, timeField, eventField, code, figureOptions, autoSync, watchSpark, sparkTitle, sparkHypothesis, minPatients, id }, actor = 'human', snapshot) {
  if (!Object.hasOwn(presets, type)) throw new Error('未知的分析类型。');
  const dataset = snapshot || await projectDataset(projectId, tableId);
  const effectiveFilter = dataset.table.filter;
  latest.set(dataset.table.id, { fingerprint: dataset.fingerprint, dataVersion: dataset.version, filterJson: JSON.stringify(effectiveFilter) });
  const filterSummary = dataset.filterSummary || describeFilter(effectiveFilter, dataset.fields);
  const rows = dataset.rows;
  if (dataset.upstreamStale) throw new Error('分析来源的中间表已过期。请从上游表重新清洗，再运行统计。');
  if (!rows.length) throw new Error('当前队列没有病例，请调整筛选条件。');
  const experimentalUnit = auditPatientUnits(dataset);
  if (dataset.privacyMode === 'schema_only' && type !== 'custom') {
    const requested = new Set([fieldX, fieldY, groupField, timeField, eventField].filter(Boolean));
    if (dataset.fields.some(field => (requested.has(field.name) || requested.has(field.label)) && isSensitiveDatasetField(field))) {
      throw new Error('统计预设不能对受保护的标识、日期或自由文本列计算分组或公布数值。请使用经清洗的统计字段。');
    }
  }
  if (independentUnitPresets.has(type) || type === 'mixed_repeated') assertKnownPatientUnits(dataset, experimentalUnit);
  if (experimentalUnit.hasRepeatedUnits && independentUnitPresets.has(type)) {
    throw new Error(`当前表共有 ${experimentalUnit.observedRows} 行，识别到 ${experimentalUnit.identifiedUnits} 个独立患者单元且存在重复标本。请使用数据库的「清洗去重」生成患者级表，或选择重复测量混合模型。`);
  }
  if (type === 'mixed_repeated' && !experimentalUnit.field) {
    throw new Error('混合效应模型需要患者标识列。请先在数据库中按实际患者标识完成清洗。');
  }
  if (id) owned('analysis', id, projectId);
  folderId = folderSlot(projectId, 'analysis', folderId);
  id ??= randomUUID();
  const consortSteps = type === 'consort_flow' ? await computeConsortSteps(dataset) : undefined;
  if (running.has(id) || isMaterializingAnalysis(id)) throw new Error('此分析或关联结果表正在更新。');
  const normalizedFigureOptions = figureOptions && typeof figureOptions === 'object'
    ? (Object.keys(normalizeFigureOptions(figureOptions)).length ? normalizeFigureOptions(figureOptions) : undefined)
    : undefined;
  const script = withPlotDevices(buildScript(type, dataset.fields, { fieldX, fieldY, groupField, timeField, eventField, code, figureOptions: normalizedFigureOptions, consortSteps, unitField: experimentalUnit.field }));
  const runId = randomUUID(); const directory = path.join(dataDir, 'analyses', runId); mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, 'cohort.csv'), Papa.unparse(rows), 'utf8');
  const previous = get('analysis', id);
  const resolvedAutoSync = autoSync !== undefined ? Boolean(autoSync) : (previous?.autoSync ?? (type !== 'custom' && !!tableId));
  let record = {
    name: String(name || previous?.name || presets[type]).slice(0, 120),
    projectId,
    tableId: dataset.table.id,
    tableName: dataset.table.name,
    sourceId: dataset.sourceId,
    folderId,
    type,
    sourceVersion: dataset.version,
    sourceFingerprint: dataset.fingerprint,
    filter: effectiveFilter,
    filterSummary,
    n: rows.length,
    experimentalUnit,
    code: script,
    userCode: type === 'custom' ? (code ?? previous?.userCode ?? '') : code,
    fieldX,
    fieldY,
    groupField,
    timeField,
    eventField,
    figureOptions: normalizedFigureOptions,
    autoSync: resolvedAutoSync,
    precipitatedTables: previous?.precipitatedTables,
    runId,
    started: new Date().toISOString()
  };
  running.add(id);
  if (!previous) put('analysis', id, { ...record, status: 'running', rows: [], output: '', pValue: null }, { actor, summary: '开始统计分析', projectId });
  else events.emit('change', { kind: 'analysis', id });
  try {
    const output = await executeR(script, directory);
    const resultFile = path.join(directory, 'summary.csv');
    const results = existsSync(resultFile) ? Papa.parse(readFileSync(resultFile, 'utf8'), { header: true, skipEmptyLines: true, dynamicTyping: true }).data : [];
    const pFile = path.join(directory, 'pvalue.txt');
    const pValue = existsSync(pFile) ? Number(readFileSync(pFile, 'utf8').trim()) : null;
    const pMetaFile = path.join(directory, 'pmeta.json');
    let pValueMeta = null;
    if (existsSync(pMetaFile)) {
      try { pValueMeta = JSON.parse(readFileSync(pMetaFile, 'utf8')); }
      catch (err) { console.warn('[analysis] Failed to parse pmeta.json:', { analysisId: id, runId }, err?.message || err); }
    }
    const hasDerivedCsv = existsSync(path.join(directory, 'derived.csv'));
    record = put('analysis', id, { ...record, status: 'complete', rows: results, output, pValue: Number.isFinite(pValue) ? pValue : null, pValueMeta, chart: existsSync(path.join(directory, 'figure.svg')), hasDerivedCsv, syncError: undefined, finished: new Date().toISOString() }, { actor, summary: '完成' + record.name, projectId });
    syncProjectExplicitFilesystem(projectId, { scanDisk: false });
    await refreshAnalysisTables(projectId, record);
    try {
      registerOrUpdateSparkFromAnalysis(record, actor, {
        watchSpark: Boolean(watchSpark),
        title: sparkTitle,
        hypothesis: sparkHypothesis,
        minPatients
      });
    } catch (err) {
      console.warn('[sparks] Failed to register/update spark after analysis:', { analysisId: id, projectId }, err?.message || err);
    }
    return { ...decorate(get('analysis', id)), syncing: false };
  } catch (e) {
    let safeMessage = String(e?.message || '统计分析失败。');
    const prot = dataset?.sourceId ? (() => { try { return sourceProtection(dataset.sourceId); } catch { return null; } })() : null;
    if (prot?.privacyMode === 'schema_only') {
      const rootDs = await sourceDataset(prot.rootId).catch(() => dataset);
      const screened = screenTextForSensitiveValues(safeMessage, [rootDs, dataset]);
      const customConsolePrint = type === 'custom' && /\b(stop|warning|message|cat|print|dput|writeLines)\s*\(/.test(String(code || ''));
      safeMessage = (type === 'custom' && (screened.redacted > 0 || customConsolePrint) && safeMessage.startsWith('R 分析失败：'))
        ? 'R 分析失败：[schema_only 隐私保护模式已屏蔽自定义脚本异常输出，请核查列名与 R 统计语法]'
        : screened.text;
    }
    put('analysis', id, previous ? { ...previous, syncError: safeMessage, attemptedSnapshot: analysisAttemptKey(dataset) } : { ...record, status: 'failed', output: safeMessage, rows: [], pValue: null }, { actor, summary: '统计分析未完成', projectId });
    if (safeMessage !== e?.message) {
      throw Object.assign(new Error(safeMessage), { status: e?.status, violations: e?.violations });
    }
    throw e;
  } finally { running.delete(id); events.emit('change', { kind: 'analysis', id }); }
}

export function decorate(a) {
  const tableId = a.tableId ?? defaultTable;
  const currentEntry = latest.get(tableId);
  const currentFilter = tableId === defaultTable ? get('project', defaultProject)?.filter : get('project_table', tableId)?.filter;
  const currentFilterJson = JSON.stringify(currentFilter);
  const currentDataVer = tableDataVersion(tableId);
  const entryFresh = currentEntry && currentEntry.dataVersion === currentDataVer && currentEntry.filterJson === currentFilterJson;
  const stale = sourceNeedsRefresh(a.sourceId || get('project_table', tableId)?.sourceId)
    || JSON.stringify(a.filter) !== currentFilterJson
    || (a.type === 'consort_flow' && a.sourceVersion !== currentDataVer)
    || (a.sourceFingerprint && entryFresh
      ? a.sourceFingerprint !== currentEntry.fingerprint
      : a.sourceVersion !== currentDataVer);
  return { ...a, tableId, stale: !!stale, syncing: running.has(a.id) };
}

export function analyses(projectId = defaultProject) { return list('analysis').filter(a => owner(a) === projectId && !a.deletedAt).map(decorate); }

export function analysisSummaryForExport(analysis) {
  const originalRows = analysis.rows || [];
  const sourceId = analysis.sourceId || get('project_table', analysis.tableId || defaultTable)?.sourceId;
  const rows = shareableSummaryRows(originalRows, sourceId);
  // A figure from the same run may display the removed labels.
  return { rows, includeFigure: rows.length === originalRows.length };
}

export async function rerunAnalysis(projectId, id, overrides = {}, actor = 'human', snapshot) {
  const a = owned('analysis', id, projectId);
  const nextType = overrides.type ?? a.type;
  let nextCode = typeof overrides.code === 'string' ? withoutPlotDevices(overrides.code) : undefined;
  if (nextCode !== undefined && nextCode.startsWith(cohortRead)) {
    nextCode = nextCode.slice(cohortRead.length);
  }
  const pickOpt = key => Object.hasOwn(overrides, key)
    ? (overrides[key] === null || overrides[key] === '' ? undefined : overrides[key])
    : a[key];
  const nextTableId = (typeof overrides.tableId === 'string' && overrides.tableId.trim())
    ? overrides.tableId.trim()
    : (a.tableId ?? defaultTable);
  return runAnalysis({
    ...a,
    autoSync: overrides.autoSync ?? a.autoSync ?? false,
    ...overrides,
    name: (typeof overrides.name === 'string' && overrides.name.trim()) ? overrides.name.trim() : a.name,
    type: nextType,
    fieldX: pickOpt('fieldX'),
    fieldY: pickOpt('fieldY'),
    groupField: pickOpt('groupField'),
    timeField: pickOpt('timeField'),
    eventField: pickOpt('eventField'),
    figureOptions: Object.hasOwn(overrides, 'figureOptions') ? (overrides.figureOptions || undefined) : a.figureOptions,
    code: nextCode ?? (nextType === 'custom' ? (a.userCode ?? withoutPlotDevices(a.code || '')) : undefined),
    projectId,
    tableId: nextTableId,
    id
  }, actor, snapshot);
}

let syncing = false;
export function analysisBusy() { return syncing || running.size > 0 || activeR.size > 0; }
export async function synchronizeAnalyses() {
  if (syncing) return;
  syncing = true;
  try {
    const groups = new Map();
    for (const a of list('analysis')) {
      const projectId = owner(a); if (a.deletedAt || get('project', projectId)?.deletedAt || a.status !== 'complete') continue;
      const tableId = a.tableId ?? defaultTable;
      if (!groups.has(tableId)) groups.set(tableId, { projectId, items: [] });
      groups.get(tableId).items.push(a);
    }
    for (const [tableId, { projectId, items }] of groups) try {
      const snapshot = await projectDataset(projectId, tableId);
      const previous = latest.get(tableId);
      latest.set(tableId, { fingerprint: snapshot.fingerprint, dataVersion: snapshot.version, filterJson: JSON.stringify(snapshot.table.filter) });
      if (previous?.fingerprint !== snapshot.fingerprint) events.emit('change', { kind: 'analysis' });
      if (snapshot.upstreamStale) continue;
      const attempt = analysisAttemptKey(snapshot);
      for (const a of items) {
        const changed = a.sourceFingerprint !== snapshot.fingerprint || JSON.stringify(a.filter) !== JSON.stringify(snapshot.table.filter)
          || (a.type === 'consort_flow' && a.sourceVersion !== snapshot.version);
        if (!a.autoSync || !changed || a.attemptedSnapshot === attempt || running.has(a.id) || get('analysis', a.id)?.version !== a.version) continue;
        if (!snapshot.rows.length) { put('analysis', a.id, { ...a, syncError: '来源表没有可分析的记录。', attemptedSnapshot: attempt }, { actor: 'system', summary: '分析待更新', projectId }); continue; }
        await rerunAnalysis(projectId, a.id, {}, 'system', snapshot).catch(e => {
          if (get('analysis', a.id)?.version !== a.version) return;
          put('analysis', a.id, { ...a, syncError: e.message, attemptedSnapshot: attempt }, { actor: 'system', summary: '分析待更新', projectId });
        });
      }
    } catch { }
    await reevaluateDormantSparks().catch(err => {
      console.warn('[sparks] Background spark re-evaluation failed:', err?.message || err);
    });
  } finally { syncing = false; }
}

const cohortRead = 'd <- read.csv("cohort.csv", stringsAsFactors=FALSE, fileEncoding="UTF-8", encoding="UTF-8", check.names=FALSE)\n';
const rMcSeedHelper = `mc_fisher_seed <- function(tbl_obj, base_seed = 20261209) {
  sig <- paste(c(dim(tbl_obj), rownames(tbl_obj), colnames(tbl_obj), as.integer(tbl_obj)), collapse = "|")
  bytes <- as.integer(charToRaw(enc2utf8(sig)))
  h <- base_seed %% 2147483647
  for (b in bytes) h <- (h * 31 + b) %% 2147483647
  as.integer(max(1, floor(h)))
}
`;

function pickField(fields, preferred, predicate = () => true) {
  for (const name of preferred) {
    const f = fields.find(x => x.name === name && predicate(x));
    if (f) return f.name;
  }
  return fields.find(predicate)?.name || '';
}

function matchRequestedField(fields, requested) {
  if (!requested) return '';
  const exact = fields.find(f => f.name === requested || f.label === requested);
  if (exact) return exact.name;
  const core = String(requested).replace(/^(能否入组|是否|有无)/, '').trim().toLowerCase();
  if (core.length >= 2) {
    const fuzzy = fields.find(f => f.name.toLowerCase().includes(core));
    if (fuzzy) return fuzzy.name;
  }
  return '';
}

function clinicalScript(type, fields, opts = {}) {
  const names = new Set(fields.map(f => f.name));
  const isClassicDemo = ['group', 'age', 'months', 'event', 'sex'].every(k => names.has(k)) && !opts.groupField && !opts.timeField && !opts.eventField;
  if (isClassicDemo) return builtInScript(type, opts.figureOptions);

  const nonIdFields = fields.filter(f => !/^(patient_id|case_id|sample_id|notes)$/i.test(f.name));
  const groupCol = (opts.groupField && names.has(opts.groupField) ? opts.groupField : '') ||
    pickField(nonIdFields, ['group', 'idh_status', 'who_cns5_diagnosis', 'who_grade', 'methylation_class', 'concordance', 'mgmt_methylation', 'sex'], f => f.type !== 'number') ||
    nonIdFields[0]?.name || fields[0]?.name;

  if (type === 'survival') {
    const timeCol = (opts.timeField && names.has(opts.timeField) ? opts.timeField : '') ||
      pickField(nonIdFields, ['os_months', 'months', 'pfs_months', 'followup_months', 'time'], f => f.type === 'number');
    const eventCol = (opts.eventField && names.has(opts.eventField) ? opts.eventField : '') ||
      pickField(nonIdFields, ['os_event', 'event', 'dead', 'status'], f => f.type === 'boolean' || f.type === 'number' || f.type === 'text');
    if (!timeCol || !eventCol) throw new Error('生存分析需要随访时间列（如 os_months/months）与终点事件列（如 os_event/event）。');
    return dynamicSurvivalScript(groupCol, timeCol, eventCol, opts.figureOptions);
  }

  const numCol = (opts.fieldX && names.has(opts.fieldX) ? opts.fieldX : '') ||
    pickField(nonIdFields, ['age', 'os_months', 'months', 'calibrated_score'], f => f.type === 'number' && f.name !== groupCol);
  return dynamicBaselineScript(groupCol, numCol, opts.figureOptions);
}

function dynamicBaselineScript(groupCol, numCol, figureOptions) {
  const style = generalFigureStyle(figureOptions, {
    defaultPalette: 'clinsaber',
    title: '',
    xLabel: groupCol || 'Group',
    yLabel: numCol || 'Count (N)',
    fillAlpha: 0.22,
    width: 8.0,
    height: 4.8
  });
  return `options(scipen=99)
${cohortRead}
g_col <- ${JSON.stringify(groupCol)}
num_col <- ${JSON.stringify(numCol || '')}
grp <- as.character(d[[g_col]])
grp[is.na(grp) | grp == ""] <- "Unspecified"
groups <- split(d, grp)
palette_cols <- ${rCharVec(style.colors)}
summary <- do.call(rbind, lapply(names(groups), function(g) {
  x <- groups[[g]]
  out <- data.frame(group=g, N=nrow(x), proportion=paste0(round(nrow(x)*100/nrow(d),1),"%"), stringsAsFactors=FALSE)
  if (nzchar(num_col) && num_col %in% names(x)) {
    v <- suppressWarnings(as.numeric(x[[num_col]]))
    v <- v[is.finite(v)]
    out[[paste0(num_col, "_mean")]] <- if(length(v)) round(mean(v), 2) else NA
    out[[paste0(num_col, "_sd")]] <- if(length(v) > 1) round(sd(v), 2) else 0
    out[[paste0(num_col, "_median")]] <- if(length(v)) round(median(v), 2) else NA
  }
  out
}))
write.csv(summary, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
kw_p <- NA_real_
if (nzchar(num_col) && num_col %in% names(d) && length(groups) > 1) {
  v_all <- suppressWarnings(as.numeric(d[[num_col]]))
  valid <- is.finite(v_all)
  if (length(unique(grp[valid])) > 1) {
    kw_p <- tryCatch(kruskal.test(v_all[valid] ~ as.factor(grp[valid]))$p.value, error=function(e) NA_real_)
    if (is.finite(kw_p)) writeLines(as.character(kw_p), "pvalue.txt")
  }
}
plot_title <- ${JSON.stringify(style.title)}
axis_x <- ${JSON.stringify(style.xLabel)}
axis_y <- ${JSON.stringify(style.yLabel)}
cols <- rep(palette_cols, length.out=length(groups))
draw <- function() {
  par(mar=c(${style.showXAxis ? 5.6 : 1.4}, ${style.showYAxis ? 4.6 : 1.2}, ${style.title || style.showStats ? 2.6 : 1.0}, 1.2), bty=${JSON.stringify(style.frameStyle)}, las=1)
  leg_txt <- if (${style.showCounts ? 'TRUE' : 'FALSE'}) paste0("G", seq_along(groups), ": ", names(groups), " (n=", sapply(groups, nrow), ")") else paste0("G", seq_along(groups), ": ", names(groups))
  if (nzchar(num_col) && num_col %in% names(d)) {
    vals <- lapply(groups, function(x) suppressWarnings(as.numeric(x[[num_col]])))
    boxplot(vals, names=paste0("G", seq_along(groups)), col=adjustcolor(cols, alpha.f=${style.fillAlpha}), border=cols, lwd=${Number((1.8 * style.lineWidth).toFixed(2))}, ylab=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) axis_y else "", xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", xaxt=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) "s" else "n", yaxt=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) "s" else "n", frame.plot=${style.frameStyle !== 'n' ? 'TRUE' : 'FALSE'}, outline=FALSE, cex.axis=${Number((0.92 * style.fontScale).toFixed(2))}, cex.lab=${Number((1.0 * style.fontScale).toFixed(2))})
    if (${style.showGrid ? 'TRUE' : 'FALSE'}) abline(h=axTicks(2), col="#E4EAF0", lwd=0.7)
    if (${style.showLegend ? 'TRUE' : 'FALSE'}) legend("topright", legend=leg_txt, col=cols, lwd=2, cex=${Number((0.82 * style.fontScale).toFixed(2))}, bty="n")
  } else {
    cnt <- sapply(groups, nrow)
    barplot(cnt, names.arg=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) paste0("G", seq_along(groups)) else rep("", length(cnt)), col=adjustcolor(cols, alpha.f=${Math.max(0.2, style.fillAlpha)}), border=cols, ylab=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) axis_y else "", xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", yaxt=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) "s" else "n", cex.axis=${Number((0.92 * style.fontScale).toFixed(2))}, cex.lab=${Number((1.0 * style.fontScale).toFixed(2))})
    if (${style.showLegend ? 'TRUE' : 'FALSE'}) legend("topright", legend=leg_txt, fill=adjustcolor(cols, alpha.f=${Math.max(0.2, style.fillAlpha)}), border=cols, cex=${Number((0.82 * style.fontScale).toFixed(2))}, bty="n")
  }
  if (nzchar(plot_title)) mtext(plot_title, side=3, line=1.1, adj=0, font=2, cex=${Number((1.12 * style.fontScale).toFixed(2))}, col="#1C2C3C")
  else if (${style.showStats ? 'TRUE' : 'FALSE'} && is.finite(kw_p)) mtext(sprintf("Kruskal-Wallis P = %.3g", kw_p), side=3, line=0.6, adj=0, cex=${Number((0.86 * style.fontScale).toFixed(2))}, col="#445667")
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="baseline", width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, ylab=axis_y, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=names(groups), counts=sapply(groups, nrow), colors=cols); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
cat("Completed dynamic baseline analysis for", nrow(d), "records.\\n")
`;
}

function dynamicSurvivalScript(groupCol, timeCol, eventCol, figureOptions) {
  const style = generalFigureStyle(figureOptions, {
    defaultPalette: 'clinsaber',
    title: '',
    xLabel: `${timeCol} (months)`,
    yLabel: 'Survival probability',
    width: 8.0,
    height: 4.8
  });
  return `options(scipen=99)
library(survival)
${cohortRead}
g_col <- ${JSON.stringify(groupCol || '')}
t_col <- ${JSON.stringify(timeCol)}
e_col <- ${JSON.stringify(eventCol)}
n_total_input <- nrow(d)
time_v <- suppressWarnings(as.numeric(d[[t_col]]))
raw_e <- tolower(trimws(as.character(d[[e_col]])))
event_pos <- raw_e %in% c("true", "1", "yes", "dead", "deceased", "event", "relapse", "progression", "progressed", "是", "死亡", "复发", "进展", "发生")
event_neg <- raw_e %in% c("false", "0", "no", "alive", "censored", "living", "none", "否", "存活", "生存", "删失", "未发生", "无")
valid_time <- is.finite(time_v) & time_v > 0
valid_event <- event_pos | event_neg
n_excluded_time <- sum(!valid_time)
n_excluded_event <- sum(valid_time & !valid_event)
n_excluded_total <- sum(!(valid_time & valid_event))
keep <- valid_time & valid_event
d <- d[keep, , drop=FALSE]
time_v <- time_v[keep]
event_v <- event_pos[keep]
if (!nrow(d)) stop(sprintf("有效随访时间（>0）且事件标签可识别的记录为空（排除时间无效 %d 行、事件标签无法识别 %d 行）。", n_excluded_time, n_excluded_event))
grp <- if (nzchar(g_col) && g_col %in% names(d)) as.character(d[[g_col]]) else rep("All", nrow(d))
grp[is.na(grp) | grp == ""] <- "Unspecified"
groups <- split(seq_len(nrow(d)), grp)
summary <- do.call(rbind, lapply(names(groups), function(g) {
  idx <- groups[[g]]
  sf <- survfit(Surv(time_v[idx], event_v[idx]) ~ 1)
  med <- unname(summary(sf)$table["median"])
  data.frame(
    group=g,
    N=length(idx),
    events=sum(event_v[idx]),
    median_survival=if (is.na(med)) "未达到 / NA" else as.character(round(med, 2)),
    time_median=round(median(time_v[idx]), 2),
    excluded_total=n_excluded_total,
    excluded_invalid_time=n_excluded_time,
    excluded_invalid_event=n_excluded_event,
    stringsAsFactors=FALSE
  )
}))
write.csv(summary, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
fit <- survfit(Surv(time_v, event_v) ~ grp)
lr_p <- NA_real_
if (length(unique(grp)) > 1 && sum(event_v) > 0) {
  test <- survdiff(Surv(time_v, event_v) ~ grp)
  lr_p <- pchisq(test$chisq, length(test$n)-1, lower.tail=FALSE)
  writeLines(as.character(lr_p), "pvalue.txt")
  writeLines('{"kind":"logrank","nTests":1,"metric":"log-rank P"}', "pmeta.json")
}
palette_cols <- ${rCharVec(style.colors)}
cols <- rep(palette_cols, length.out=length(groups))
plot_title <- ${JSON.stringify(style.title)}
axis_x <- ${JSON.stringify(style.xLabel)}
axis_y <- ${JSON.stringify(style.yLabel)}
y_lo <- ${style.yMin !== undefined ? style.yMin : 0}
y_hi <- ${style.yMax !== undefined ? style.yMax : 1.03}
draw <- function() {
  par(mar=c(${style.showXAxis ? 4.6 : 1.3}, ${style.showYAxis ? 4.6 : 1.2}, ${style.title || style.showStats ? 2.8 : 1.0}, 1.1), bty=${JSON.stringify(style.frameStyle)}, las=1)
  plot(fit, col=cols, lwd=${Number((2.5 * style.lineWidth).toFixed(2))}, ylim=c(y_lo, y_hi), xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", ylab=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) axis_y else "", axes=FALSE, mark.time=${style.showPoints ? 'TRUE' : 'FALSE'}, conf.int=FALSE, cex.lab=${Number((1.0 * style.fontScale).toFixed(2))})
  if (${style.showGrid ? 'TRUE' : 'FALSE'}) abline(h=seq(0, 1, by=0.25), col="#E4EAF0", lwd=0.7, lty=3)
  if (${style.showXAxis ? 'TRUE' : 'FALSE'}) axis(1, cex.axis=${Number((0.92 * style.fontScale).toFixed(2))})
  if (${style.showYAxis ? 'TRUE' : 'FALSE'}) axis(2, cex.axis=${Number((0.92 * style.fontScale).toFixed(2))})
  if (${style.frameStyle === 'o' ? 'TRUE' : 'FALSE'}) box(bty="o", col="#44505C") else if (${style.frameStyle === 'l' && (style.showXAxis || style.showYAxis) ? 'TRUE' : 'FALSE'}) box(bty="l", col="#44505C")
  leg_labels <- if (${style.showCounts ? 'TRUE' : 'FALSE'}) paste0("G", seq_along(groups), ": ", names(groups), " (n=", sapply(groups, length), ")") else paste0("G", seq_along(groups), ": ", names(groups))
  if (${style.showLegend ? 'TRUE' : 'FALSE'}) legend("bottomleft", legend=leg_labels, col=cols, lwd=${Number((2.5 * style.lineWidth).toFixed(2))}, cex=${Number((0.84 * style.fontScale).toFixed(2))}, bty="n")
  if (nzchar(plot_title)) mtext(plot_title, side=3, line=1.35, adj=0, font=2, cex=${Number((1.15 * style.fontScale).toFixed(2))}, col="#1C2C3C")
  if (${style.showStats ? 'TRUE' : 'FALSE'} && is.finite(lr_p)) mtext(sprintf("Log-rank P = %.3g", lr_p), side=3, line=0.35, adj=0, cex=${Number((0.85 * style.fontScale).toFixed(2))}, col="#445667")
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="survival", width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, ylab=axis_y, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=names(groups), counts=sapply(groups, length), colors=cols); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
cat(sprintf("Completed Kaplan-Meier survival analysis for %d records (input=%d, excluded=%d: invalid_time=%d, invalid_event=%d).\\n", nrow(d), n_total_input, n_excluded_total, n_excluded_time, n_excluded_event))
`;
}

function contingencyScript(fields, x, y, figureOptions) {
  const catFields = fields.filter(f => f.type !== 'number' && !/^(patient_id|case_id|sample_id|notes|姓名|患者姓名|患者独立单元ID|ID号|病理号|唯一芯片号|芯片号|报告时间|关联原始行ID)$/i.test(f.name));
  x = matchRequestedField(fields, x) || catFields[0]?.name || fields[0]?.name;
  y = matchRequestedField(fields, y) || catFields.find(f => f.name !== x)?.name || fields.find(f => f.name !== x)?.name || x;
  const style = generalFigureStyle(figureOptions, {
    defaultPalette: 'clinsaber',
    title: '',
    xLabel: y || '',
    yLabel: 'Count (n)',
    fillAlpha: 0.88,
    width: 8.2,
    height: 4.8
  });
  return `options(scipen=99)
${cohortRead}
${rMcSeedHelper}
xl <- ${JSON.stringify(x)}
yl <- ${JSON.stringify(y)}
vx <- trimws(as.character(d[[xl]])); vx[is.na(vx)|vx==""|tolower(vx) %in% c("na","null","未测","未注明")] <- "Missing"
vy <- trimws(as.character(d[[yl]])); vy[is.na(vy)|vy==""|tolower(vy) %in% c("na","null","未测","未注明")] <- "Missing"
keep <- vx != "Missing" & vy != "Missing"
if (sum(keep) >= 3) { vx_clean <- vx[keep]; vy_clean <- vy[keep] } else { vx_clean <- vx; vy_clean <- vy }
tbl <- table(vx_clean, vy_clean)
df <- as.data.frame(tbl, stringsAsFactors=FALSE)
names(df) <- c(xl, yl, "count")
row_tot <- rowSums(tbl)
df$row_pct <- paste0(round(df$count * 100 / pmax(1, row_tot[df[[xl]]]), 1), "%")

test_method <- "Descriptive"
pv <- NA
or_txt <- "-"
cramers_v <- NA
if (nrow(tbl) >= 2 && ncol(tbl) >= 2) {
  chi <- tryCatch(suppressWarnings(chisq.test(tbl, correct=FALSE)), error=function(e) NULL)
  min_exp <- if (!is.null(chi)) min(chi$expected) else 0
  if (nrow(tbl) == 2 && ncol(tbl) == 2) {
    ft <- tryCatch(fisher.test(tbl), error=function(e) NULL)
    if (!is.null(ft)) {
      pv <- ft$p.value
      test_method <- "Fisher exact test (2x2)"
      if (!is.null(ft$estimate) && is.finite(ft$estimate)) {
        or_txt <- sprintf("%.2f (%.2f-%.2f)", ft$estimate, ft$conf.int[1], ft$conf.int[2])
      } else {
        a <- tbl[1,1]+0.5; b <- tbl[1,2]+0.5; c0 <- tbl[2,1]+0.5; d0 <- tbl[2,2]+0.5
        or_h <- (a*d0)/(b*c0); se_h <- sqrt(1/a+1/b+1/c0+1/d0)
        or_txt <- sprintf("%.2f (%.2f-%.2f, Haldane)", or_h, exp(log(or_h)-1.96*se_h), exp(log(or_h)+1.96*se_h))
      }
    }
  } else if (min_exp < 5) {
    mc_b <- 5000L
    mc_seed <- mc_fisher_seed(tbl)
    set.seed(mc_seed)
    ft <- tryCatch(fisher.test(tbl, simulate.p.value=TRUE, B=mc_b), error=function(e) NULL)
    if (!is.null(ft)) { pv <- ft$p.value; test_method <- sprintf("Fisher exact test (MC, B=%d, seed=%d)", mc_b, mc_seed) }
  }
  if (!is.finite(pv) && !is.null(chi)) { pv <- chi$p.value; test_method <- "Pearson Chi-square" }
  if (!is.null(chi) && is.finite(chi$statistic)) {
    k_min <- min(nrow(tbl) - 1, ncol(tbl) - 1)
    if (k_min > 0 && sum(tbl) > 0) cramers_v <- round(sqrt(as.numeric(chi$statistic) / (sum(tbl) * k_min)), 3)
  }
}
df$test_method <- test_method
df$OR_95CI <- or_txt
df$Cramers_V <- ifelse(is.finite(cramers_v), cramers_v, "")
df$P_value <- ifelse(is.finite(pv), formatC(pv, format="g", digits=3), "-")
write.csv(df, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
if (is.finite(pv)) {
  writeLines(as.character(pv), "pvalue.txt")
  writeLines('{"kind":"single_test","nTests":1,"metric":"P"}', "pmeta.json")
}

palette_cols <- ${rCharVec(style.colors)}
cols <- rep(palette_cols, length.out=nrow(tbl))
plot_title <- ${JSON.stringify(style.title)}
axis_x <- ${JSON.stringify(style.xLabel)}
axis_y <- ${JSON.stringify(style.yLabel)}
draw <- function() {
  par(mar=c(${style.showXAxis ? 5.2 : 1.3}, ${style.showYAxis ? 4.5 : 1.2}, 2.8, 1.1), bty=${JSON.stringify(style.frameStyle)})
  sub_t <- if (${style.showStats ? 'TRUE' : 'FALSE'}) paste0(test_method, if(is.finite(pv)) paste0(" P=", formatC(pv, format="g", digits=3)) else "", if(or_txt != "-") paste0(" | OR=", or_txt) else "") else ""
  head_t <- if (nzchar(plot_title)) plot_title else sub_t
  barplot(tbl, beside=TRUE, col=adjustcolor(cols, alpha.f=${Math.max(0.2, style.fillAlpha)}), border=cols, ylab=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) axis_y else "", xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", names.arg=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) colnames(tbl) else rep("", ncol(tbl)), yaxt=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) "s" else "n", main=head_t, cex.main=${Number((0.92 * style.fontScale).toFixed(2))}, cex.axis=${Number((0.9 * style.fontScale).toFixed(2))}, cex.names=${Number((0.9 * style.fontScale).toFixed(2))}, las=1)
  if (nzchar(plot_title) && nzchar(sub_t)) mtext(sub_t, side=3, line=0.25, cex=${Number((0.8 * style.fontScale).toFixed(2))}, col="#445667")
  if (${style.showGrid ? 'TRUE' : 'FALSE'}) abline(h=axTicks(2), col="#E4EAF0", lwd=0.7)
  leg_lbl <- if (${style.showCounts ? 'TRUE' : 'FALSE'}) paste0(rownames(tbl), " (n=", rowSums(tbl), ")") else rownames(tbl)
  if (${style.showLegend ? 'TRUE' : 'FALSE'}) legend("topright", legend=leg_lbl, fill=adjustcolor(cols, alpha.f=${Math.max(0.2, style.fillAlpha)}), border=cols, cex=${Number((0.8 * style.fontScale).toFixed(2))}, bty="n")
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="contingency", width_in=${style.width}, height_in=${style.height}, title=if(nzchar(plot_title)) plot_title else test_method, xlab=axis_x, ylab=axis_y, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=rownames(tbl), counts=as.integer(rowSums(tbl)), colors=cols); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
`;
}

function presetScript(type, fields, x, y, figureOptions) {
  const names = fields.map(f => f.name);
  x = x || fields.find(f => f.type === 'number')?.name || names[0];
  y = y || fields.filter(f => f.type === 'number').find(f => f.name !== x)?.name;
  if (!names.includes(x) || (type === 'scatter' && !names.includes(y))) throw new Error('请选择此预设所需的字段。');
  const defaultX = type === 'line' ? 'Row' : x;
  const defaultY = type === 'scatter' ? (y || '') : type === 'bar' ? 'Count' : type === 'line' ? x : '';
  const style = generalFigureStyle(figureOptions, {
    defaultPalette: 'clinsaber',
    title: '',
    xLabel: defaultX,
    yLabel: defaultY,
    fillAlpha: 0.25,
    width: 8.0,
    height: 4.8
  });
  const cMain = JSON.stringify(style.primaryColor);
  const cFill = `adjustcolor(${cMain}, alpha.f=${style.fillAlpha})`;
  const showX = style.showXAxis ? 'TRUE' : 'FALSE';
  const showY = style.showYAxis ? 'TRUE' : 'FALSE';
  const showG = style.showGrid ? 'TRUE' : 'FALSE';
  const cexPt = Number((1.0 * style.pointSize).toFixed(2));
  const lwdVal = Number((2.0 * style.lineWidth).toFixed(2));
  const fScale = Number(style.fontScale.toFixed(2));
  const drawBody = {
    descriptive: `boxplot(v, horizontal=TRUE, col=${cFill}, border=${cMain}, lwd=${lwdVal}, xlab=if(${showX}) axis_x else "", ylab=if(${showY}) axis_y else "", xaxt=if(${showX}) "s" else "n", yaxt=if(${showY}) "s" else "n", frame.plot=${style.frameStyle !== 'n' ? 'TRUE' : 'FALSE'}, main=plot_title, cex.main=${fScale})`,
    histogram: `hist(v, col=${cFill}, border=${cMain}, xlab=if(${showX}) axis_x else "", ylab=if(${showY}) (if(nzchar(axis_y)) axis_y else "Frequency") else "", axes=FALSE, main=plot_title, cex.main=${fScale}); if(${showX}) axis(1); if(${showY}) axis(2)`,
    boxplot: `boxplot(v, horizontal=TRUE, col=${cFill}, border=${cMain}, lwd=${lwdVal}, xlab=if(${showX}) axis_x else "", ylab=if(${showY}) axis_y else "", xaxt=if(${showX}) "s" else "n", yaxt=if(${showY}) "s" else "n", frame.plot=${style.frameStyle !== 'n' ? 'TRUE' : 'FALSE'}, main=plot_title, cex.main=${fScale})`,
    scatter: `plot(v0, w, pch=19, cex=${cexPt}, col=adjustcolor(${cMain}, alpha.f=${style.pointAlpha}), xlab=if(${showX}) axis_x else "", ylab=if(${showY}) axis_y else "", xaxt=if(${showX}) "s" else "n", yaxt=if(${showY}) "s" else "n", bty=${JSON.stringify(style.frameStyle)}, main=plot_title, cex.main=${fScale}); if(${showG}) grid(col="#E4EAF0", lty=3)`,
    bar: `barplot(freq, col=${cFill}, border=${cMain}, las=2, cex.names=${Number((0.75 * style.fontScale).toFixed(2))}, names.arg=if(${showX}) names(freq) else rep("", length(freq)), yaxt=if(${showY}) "s" else "n", ylab=if(${showY}) axis_y else "", xlab=if(${showX} && nzchar(axis_x) && axis_x != xl) axis_x else "", main=plot_title, cex.main=${fScale})`,
    line: `plot(v0, type=${style.showPoints ? '"o"' : '"l"'}, pch=19, cex=${cexPt}, lwd=${lwdVal}, col=${cMain}, xlab=if(${showX}) axis_x else "", ylab=if(${showY}) axis_y else "", xaxt=if(${showX}) "s" else "n", yaxt=if(${showY}) "s" else "n", bty=${JSON.stringify(style.frameStyle)}, main=plot_title, cex.main=${fScale}); if(${showG}) grid(col="#E4EAF0", lty=3)`,
    density: `plot(density(v), col=${cMain}, lwd=${lwdVal}, main=plot_title, xlab=if(${showX}) axis_x else "", ylab=if(${showY}) (if(nzchar(axis_y)) axis_y else "Density") else "", xaxt=if(${showX}) "s" else "n", yaxt=if(${showY}) "s" else "n", bty=${JSON.stringify(style.frameStyle)}, cex.main=${fScale}); polygon(density(v), col=${cFill}, border=NA)`,
    ecdf: `plot(ecdf(v), col=${cMain}, lwd=${lwdVal}, main=plot_title, xlab=if(${showX}) axis_x else "", ylab=if(${showY}) (if(nzchar(axis_y)) axis_y else "Fn(x)") else "", xaxt=if(${showX}) "s" else "n", yaxt=if(${showY}) "s" else "n", bty=${JSON.stringify(style.frameStyle)}, cex.main=${fScale})`
  }[type];
  return cohortRead +
    'xl <- ' + JSON.stringify(x) + '\nyl <- ' + JSON.stringify(y || '') +
    '\nplot_title <- ' + JSON.stringify(style.title) + '\naxis_x <- ' + JSON.stringify(style.xLabel) + '\naxis_y <- ' + JSON.stringify(style.yLabel) +
    '\nv0 <- suppressWarnings(as.numeric(d[[xl]])); v <- v0[is.finite(v0)]; w <- suppressWarnings(as.numeric(d[[yl]]))\n' +
    (type === 'bar'
      ? 'freq <- head(sort(table(d[[xl]]), decreasing=TRUE),25); if(!length(freq)) stop("No values"); summary <- data.frame(value=names(freq), count=as.integer(freq))\n'
      : 'if(!length(v)) stop("No numeric values"); summary <- data.frame(N=length(v), mean=round(mean(v),3), SD=round(sd(v),3), median=round(median(v),3), min=round(min(v),3), max=round(max(v),3))\n') +
    'write.csv(summary,"summary.csv",row.names=FALSE,fileEncoding="UTF-8")\n' +
    `draw <- function(){par(mar=c(${style.showXAxis ? 5 : 1.3},${style.showYAxis ? 4.5 : 1.2},${style.title ? 2.4 : 1.0},1.1)); ${drawBody}}\n` +
    `clinsaber_svg("figure.svg",width=${style.width},height=${style.height}); draw(); clinsaber_write_layout(kind=${JSON.stringify(type)}, width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, ylab=axis_y, show_x=${showX}, show_y=${showY}, groups=c(xl), colors=c(${cMain})); dev.off()\n` +
    `clinsaber_png("figure.png",width=${Math.round(style.width * 150)},height=${Math.round(style.height * 150)},res=150); draw(); dev.off()\n`;
}

function builtInScript(type, figureOptions) {
  const style = generalFigureStyle(figureOptions, {
    defaultPalette: 'clinsaber',
    title: '',
    xLabel: type === 'survival' ? 'Follow-up (months)' : 'Study group',
    yLabel: type === 'survival' ? 'Survival probability' : 'Follow-up (months)',
    fillAlpha: 0.25,
    width: 8.0,
    height: 4.8
  });
  const showX = style.showXAxis ? 'TRUE' : 'FALSE';
  const showY = style.showYAxis ? 'TRUE' : 'FALSE';
  return `options(scipen=99)
d <- read.csv("cohort.csv", stringsAsFactors=FALSE, fileEncoding="UTF-8", encoding="UTF-8")
d$age <- as.numeric(d$age)
d$months <- as.numeric(d$months)
d$event <- tolower(as.character(d$event)) %in% c("true", "1")
groups <- split(d, d$group)
palette_cols <- ${rCharVec(style.colors)}
cols <- rep(palette_cols, length.out=length(groups))
plot_title <- ${JSON.stringify(style.title)}
axis_x <- ${JSON.stringify(style.xLabel)}
axis_y <- ${JSON.stringify(style.yLabel)}
summary <- do.call(rbind, lapply(names(groups), function(g) { x <- groups[[g]]; data.frame(group=g, N=nrow(x), age_mean=round(mean(x$age,na.rm=TRUE),2), age_sd=round(sd(x$age,na.rm=TRUE),2), followup_median=round(median(x$months,na.rm=TRUE),2), events=sum(x$event,na.rm=TRUE), female=sum(x$sex=="女",na.rm=TRUE)) }))
write.csv(summary, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
${type === 'survival' ? `library(survival)
if(any(!is.finite(d$months)) || any(d$months<=0)) stop("Follow-up months must be positive and complete")
fit <- survfit(Surv(months,event) ~ group, data=d)
if(length(unique(d$group))>1 && sum(d$event)>0) { test<-survdiff(Surv(months,event)~group,data=d); writeLines(as.character(pchisq(test$chisq,length(test$n)-1,lower.tail=FALSE)),"pvalue.txt") }
draw <- function() { par(mar=c(${style.showXAxis ? 4.5 : 1.3},${style.showYAxis ? 4.5 : 1.2},${style.title ? 2.4 : 1.0},1), bty=${JSON.stringify(style.frameStyle)}); plot(fit,col=cols,lwd=${Number((2.5 * style.lineWidth).toFixed(2))},xlab=if(${showX}) axis_x else "",ylab=if(${showY}) axis_y else "",axes=FALSE,mark.time=${style.showPoints ? 'TRUE' : 'FALSE'},conf.int=FALSE,main=plot_title); if(${showX}) axis(1); if(${showY}) axis(2); if(${style.showLegend ? 'TRUE' : 'FALSE'}) legend("bottomleft",legend=paste("Group",seq_along(groups),"(n=",sapply(groups,nrow),")"),col=cols,lwd=2.5,bty="n") }` : `draw <- function() { par(mar=c(${style.showXAxis ? 4.5 : 1.3},${style.showYAxis ? 4.5 : 1.2},${style.title ? 2.4 : 1.0},1), bty=${JSON.stringify(style.frameStyle)}); boxplot(months~group,data=d,names=paste("Group",seq_along(groups)),col=adjustcolor(cols, alpha.f=${style.fillAlpha}),border=cols,lwd=${Number((1.8 * style.lineWidth).toFixed(2))},ylab=if(${showY}) axis_y else "",xlab=if(${showX}) axis_x else "",xaxt=if(${showX}) "s" else "n",yaxt=if(${showY}) "s" else "n",frame.plot=${style.frameStyle !== 'n' ? 'TRUE' : 'FALSE'},main=plot_title,outline=FALSE) }`}
clinsaber_svg("figure.svg",width=${style.width},height=${style.height}); draw(); clinsaber_write_layout(kind=${JSON.stringify(type)}, width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, ylab=axis_y, show_x=${showX}, show_y=${showY}, groups=names(groups), counts=sapply(groups, nrow), colors=cols); dev.off()
clinsaber_png("figure.png",width=${Math.round(style.width * 150)},height=${Math.round(style.height * 150)},res=150); draw(); dev.off()
cat("Completed analysis for",nrow(d),"simulated records.\\n")
`;
}

function rCharVec(items) {
  return items.length ? 'c(' + items.map(x => JSON.stringify(String(x ?? ''))).join(', ') + ')' : 'character(0)';
}
function rNumVec(items) {
  return items.length ? 'c(' + items.map(x => Number(x) || 0).join(', ') + ')' : 'numeric(0)';
}

function consortFlowScript(steps, figureOptions) {
  const safeSteps = steps.length ? steps : [{ step: 1, stage: '纳入队列', remaining: 0, excluded: 0, reason: '' }];
  const style = generalFigureStyle(figureOptions, {
    defaultPalette: 'clinsaber',
    title: 'CONSORT / STROBE Cohort Flow',
    fillAlpha: 0.18,
    width: 8.2,
    height: 5.2
  });
  const cMain = JSON.stringify(style.primaryColor);
  const cExcl = JSON.stringify(style.accentColor);
  const fScale = Number(style.fontScale.toFixed(2));
  return `options(scipen=99)
${cohortRead}
summary <- data.frame(
  step = ${rNumVec(safeSteps.map(x => x.step))},
  stage = ${rCharVec(safeSteps.map(x => x.stage))},
  remaining_N = ${rNumVec(safeSteps.map(x => x.remaining))},
  excluded_N = ${rNumVec(safeSteps.map(x => x.excluded))},
  criteria = ${rCharVec(safeSteps.map(x => x.reason))},
  stringsAsFactors = FALSE
)
write.csv(summary, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
plot_title <- ${JSON.stringify(style.title)}
c_main <- ${cMain}
c_excl <- ${cExcl}
draw <- function() {
  k <- nrow(summary)
  par(mar=c(1,1,${style.title ? 2.2 : 0.8},1))
  plot(0, 0, type="n", xlim=c(0, 100), ylim=c(0, 100), axes=FALSE, xlab="", ylab="", main=plot_title, cex.main=${fScale})
  ys <- seq(88, 12, length.out=k)
  bh <- min(8.5, 58 / max(k, 2))
  for (i in seq_len(k)) {
    y <- ys[i]
    is_final <- i == k
    rect(10, y - bh/2, 54, y + bh/2, col=adjustcolor(c_main, alpha.f=if(is_final) ${Math.min(0.45, style.fillAlpha + 0.12)} else ${Math.max(0.05, style.fillAlpha * 0.45)}), border=c_main, lwd=if(is_final) ${Number((2 * style.lineWidth).toFixed(2))} else ${Number((1.4 * style.lineWidth).toFixed(2))})
    label_txt <- paste0("Step ", summary$step[i], ": N = ", summary$remaining_N[i])
    text(32, y + bh*0.14, label_txt, font=2, cex=${Number((0.88 * style.fontScale).toFixed(2))}, col="#1e293b")
    text(32, y - bh*0.20, substr(summary$stage[i], 1, 24), cex=${Number((0.76 * style.fontScale).toFixed(2))}, col="#475569")
    if (i < k) {
      arrows(32, y - bh/2, 32, ys[i+1] + bh/2, length=0.08, lwd=${Number((1.5 * style.lineWidth).toFixed(2))}, col=c_main)
    }
    if (summary$excluded_N[i] > 0 && i > 1) {
      mid_y <- (ys[i-1] + y) / 2
      segments(32, mid_y, 60, mid_y, lwd=${Number((1.3 * style.lineWidth).toFixed(2))}, lty=2, col=c_excl)
      arrows(56, mid_y, 60, mid_y, length=0.07, lwd=${Number((1.3 * style.lineWidth).toFixed(2))}, col=c_excl)
      rect(60, mid_y - bh*0.46, 96, mid_y + bh*0.46, col=adjustcolor(c_excl, alpha.f=0.09), border=c_excl, lwd=${Number((1.2 * style.lineWidth).toFixed(2))})
      text(78, mid_y + bh*0.13, paste0("Excluded: n = ", summary$excluded_N[i]), font=2, cex=${Number((0.78 * style.fontScale).toFixed(2))}, col=c_excl)
      text(78, mid_y - bh*0.18, substr(summary$criteria[i], 1, 22), cex=${Number((0.70 * style.fontScale).toFixed(2))}, col="#475569")
    }
  }
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="consort_flow", width_in=${style.width}, height_in=${style.height}, title=plot_title, show_x=FALSE, show_y=FALSE, groups=c("Included Flow", "Excluded Branch"), colors=c(c_main, c_excl)); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
`;
}

function sciTable1Script(fields, groupField, figureOptions) {
  const nonId = fields.filter(f => !isSensitiveDatasetField(f));
  const grpCol = matchRequestedField(nonId, groupField) ||
    pickField(nonId, ['group', 'idh_status', 'IDH突变DMMR队列入组判断', '能否入组IDH突变DMMR队列', 'POLE队列入组判断', '能否入组POLE队列', 'who_cns5_diagnosis', 'who_grade', 'WHO CNS级别', 'methylation_class', 'concordance'], f => f.type !== 'number') ||
    nonId[0]?.name;
  if (!grpCol) throw new Error('基线统计需要可用的匿名分组字段。');
  const style = generalFigureStyle(figureOptions, {
    defaultPalette: 'clinsaber',
    title: 'SCI Table 1 Covariate Balance & Exact Tests',
    xLabel: '-log10(P-value) across groups',
    yLabel: '',
    fillAlpha: 0.25,
    width: 8.4,
    height: 5.0
  });
  const covs = nonId.filter(f => f.name !== grpCol).slice(0, 10).map(f => ({
    name: f.name,
    label: f.label || f.name,
    type: f.type === 'number' || /tmb|数值|score|age|months|年龄|完整率/i.test(f.name) ? 'number' : f.type
  }));

  return `options(scipen=99)
${cohortRead}
${rMcSeedHelper}
extract_num <- function(x) {
  if (is.numeric(x)) return(as.numeric(x))
  s <- gsub(",", "", trimws(as.character(x)))
  s[is.na(s) | tolower(s) %in% c("", "na", "null", "未测", "未注明", "-")] <- NA_character_
  has_m <- !is.na(s) & grepl("-?[0-9]+(\\\\.[0-9]+)?", s)
  out <- rep(NA_real_, length(s))
  if (any(has_m)) out[has_m] <- suppressWarnings(as.numeric(regmatches(s[has_m], regexpr("-?[0-9]+(\\\\.[0-9]+)?", s[has_m]))))
  out
}
g_col <- ${JSON.stringify(grpCol)}
covs <- data.frame(
  name = ${rCharVec(covs.map(c => c.name))},
  label = ${rCharVec(covs.map(c => c.label))},
  type = ${rCharVec(covs.map(c => c.type))},
  stringsAsFactors = FALSE
)
grp <- trimws(as.character(d[[g_col]]))
grp[is.na(grp) | grp == "" | tolower(grp) %in% c("na","null")] <- "Unspecified"
g_levels <- unique(grp)
rows_list <- list()

n_row <- data.frame(Variable="Sample Size (N)", Overall=as.character(nrow(d)), stringsAsFactors=FALSE)
for (gl in g_levels) n_row[[paste0("Group_", gl)]] <- as.character(sum(grp == gl))
n_row$Missing_n <- "0"
n_row$Test_Method <- "-"
n_row$P_value <- ""
rows_list[[1]] <- n_row

p_plot_vals <- numeric(0)
p_plot_names <- character(0)
raw_p_vals <- numeric(0)

for (idx in seq_len(nrow(covs))) {
  cn <- covs$name[idx]
  cl <- covs$label[idx]
  ct <- covs$type[idx]
  if (!(cn %in% names(d))) next
  v_try <- if (ct == "number") extract_num(d[[cn]]) else rep(NA_real_, nrow(d))
  if (ct == "number" && sum(is.finite(v_try)) >= 2) {
    v <- v_try
    miss_n <- sum(!is.finite(v))
    fmt <- function(x) {
      x <- x[is.finite(x)]
      if (!length(x)) return("NA")
      q <- quantile(x, probs=c(0.25, 0.75), na.rm=TRUE)
      sprintf("%.2f±%.2f | %.2f [%.2f, %.2f]", mean(x), ifelse(length(x)>1, sd(x), 0), median(x), q[1], q[2])
    }
    pv <- NA; method_lbl <- "-"
    valid_g <- grp[is.finite(v)]
    if (length(unique(valid_g)) == 2) {
      wt <- tryCatch(t.test(v[is.finite(v)] ~ as.factor(valid_g), var.equal=FALSE)$p.value, error=function(e) NA)
      kw <- tryCatch(wilcox.test(v[is.finite(v)] ~ as.factor(valid_g), exact=FALSE)$p.value, error=function(e) NA)
      pv <- if (is.finite(kw)) kw else wt
      method_lbl <- "Mann-Whitney / Welch"
    } else if (length(unique(valid_g)) > 2) {
      kw <- tryCatch(kruskal.test(v[is.finite(v)] ~ as.factor(valid_g))$p.value, error=function(e) NA)
      pv <- kw; method_lbl <- "Kruskal-Wallis"
    }
    r <- data.frame(Variable=paste0(cl, " (Mean±SD | Med[IQR])"), Overall=fmt(v), stringsAsFactors=FALSE)
    for (gl in g_levels) r[[paste0("Group_", gl)]] <- fmt(v[grp == gl])
    r$Missing_n <- as.character(miss_n)
    r$Test_Method <- method_lbl
    r$P_value <- if(is.finite(pv)) formatC(pv, format="g", digits=3) else "-"
    rows_list[[length(rows_list)+1]] <- r
    if (is.finite(pv)) { raw_p_vals <- c(raw_p_vals, pv); p_plot_vals <- c(p_plot_vals, -log10(max(pv, 1e-16))); p_plot_names <- c(p_plot_names, cl) }
  } else {
    vc_raw <- trimws(as.character(d[[cn]]))
    is_miss <- is.na(vc_raw) | vc_raw == "" | tolower(vc_raw) %in% c("na","null","未测","未注明","-")
    miss_n <- sum(is_miss)
    vc <- vc_raw; vc[is_miss] <- "Missing"
    non_miss <- vc[!is_miss]
    lvls <- names(sort(table(if(length(non_miss)) non_miss else vc), decreasing=TRUE))
    if (length(lvls) > 12) next
    lvls <- head(lvls, 5)
    tbl_valid <- if (sum(!is_miss) >= 3) table(vc[!is_miss], grp[!is_miss]) else table(vc, grp)
    pv <- NA; method_lbl <- "-"
    if (nrow(tbl_valid) >= 2 && ncol(tbl_valid) >= 2) {
      chi <- tryCatch(suppressWarnings(chisq.test(tbl_valid, correct=FALSE)), error=function(e) NULL)
      min_exp <- if (!is.null(chi)) min(chi$expected) else 0
      if (min_exp < 5) {
        if (nrow(tbl_valid) == 2 && ncol(tbl_valid) == 2) {
          ft <- tryCatch(fisher.test(tbl_valid), error=function(e) NULL)
          if (!is.null(ft)) { pv <- ft$p.value; method_lbl <- "Fisher exact test (2x2)" }
        } else {
          mc_b <- 4000L
          mc_seed <- mc_fisher_seed(tbl_valid)
          set.seed(mc_seed)
          ft <- tryCatch(fisher.test(tbl_valid, simulate.p.value=TRUE, B=mc_b), error=function(e) NULL)
          if (!is.null(ft)) { pv <- ft$p.value; method_lbl <- sprintf("Fisher exact test (MC, B=%d, seed=%d)", mc_b, mc_seed) }
        }
      }
      if (!is.finite(pv) && !is.null(chi)) { pv <- chi$p.value; method_lbl <- "Chi-square" }
    }
    for (li in seq_along(lvls)) {
      lv <- lvls[li]
      fmt_c <- function(sub_v, denom) { if(!denom) "0 (0%)" else sprintf("%d (%.1f%%)", sum(sub_v == lv), sum(sub_v == lv)*100/denom) }
      denom_all <- max(1, sum(!is_miss))
      r <- data.frame(Variable=paste0(cl, ": ", substr(lv, 1, 28)), Overall=fmt_c(vc[!is_miss], denom_all), stringsAsFactors=FALSE)
      for (gl in g_levels) {
        sub_mask <- grp == gl & !is_miss
        r[[paste0("Group_", gl)]] <- fmt_c(vc[sub_mask], sum(sub_mask))
      }
      r$Missing_n <- if (li == 1) as.character(miss_n) else ""
      r$Test_Method <- if (li == 1) method_lbl else ""
      r$P_value <- if (li == 1 && is.finite(pv)) formatC(pv, format="g", digits=3) else ""
      rows_list[[length(rows_list)+1]] <- r
    }
    if (is.finite(pv)) { raw_p_vals <- c(raw_p_vals, pv); p_plot_vals <- c(p_plot_vals, -log10(max(pv, 1e-16))); p_plot_names <- c(p_plot_names, cl) }
  }
}

summary_df <- do.call(rbind, rows_list)
write.csv(summary_df, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
if (length(raw_p_vals) > 0) {
  writeLines(as.character(min(raw_p_vals)), "pvalue.txt")
  writeLines(sprintf('{"kind":"min_unadjusted","nTests":%d,"metric":"unadjusted P"}', length(raw_p_vals)), "pmeta.json")
}

plot_title <- ${JSON.stringify(style.title)}
axis_x <- ${JSON.stringify(style.xLabel)}
c_main <- ${JSON.stringify(style.primaryColor)}
c_ref <- ${JSON.stringify(style.accentColor)}
draw <- function() {
  par(mar=c(${style.showXAxis ? 5 : 1.4}, ${style.showYAxis ? 9.5 : 1.5}, ${style.title ? 2.4 : 1.0}, 1.5))
  if (length(p_plot_vals) > 0) {
    barplot(rev(p_plot_vals), names.arg=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) rev(substr(p_plot_names, 1, 16)) else rep("", length(p_plot_vals)), horiz=TRUE, las=1, col=adjustcolor(c_main, alpha.f=${style.fillAlpha}), border=c_main, xaxt=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) "s" else "n", xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", main=plot_title, cex.main=${Number(style.fontScale.toFixed(2))}, cex.names=${Number((0.88 * style.fontScale).toFixed(2))})
    if (${style.showStats ? 'TRUE' : 'FALSE'}) abline(v=-log10(0.05), col=c_ref, lty=2, lwd=${Number((1.6 * style.lineWidth).toFixed(2))})
  } else {
    cnt <- table(grp)
    barplot(cnt, col=adjustcolor(c_main, alpha.f=${style.fillAlpha}), border=c_main, names.arg=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) names(cnt) else rep("", length(cnt)), yaxt=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) "s" else "n", ylab=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) "Count (N)" else "", main=plot_title)
  }
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="table1_sci", width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=c("Covariate Bars", "P = 0.05 Threshold"), colors=c(c_main, c_ref)); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
`;
}

function coxForestScript(fields, opts = {}) {
  const names = new Set(fields.map(f => f.name));
  const nonId = fields.filter(f => !/^(patient_id|case_id|sample_id|notes|last_visit)$/i.test(f.name));
  const timeCol = (opts.timeField && names.has(opts.timeField) ? opts.timeField : '') ||
    pickField(nonId, ['os_months', 'months', 'pfs_months', 'time'], f => f.type === 'number');
  const eventCol = (opts.eventField && names.has(opts.eventField) ? opts.eventField : '') ||
    pickField(nonId, ['os_event', 'event', 'dead', 'status'], () => true);
  const groupCol = (opts.groupField && names.has(opts.groupField) ? opts.groupField : '') ||
    pickField(nonId, ['idh_status', 'group', 'cdkn2a_del', 'mgmt_methylation', 'concordance', 'who_grade'], f => f.name !== timeCol && f.name !== eventCol);
  if (!timeCol || !eventCol) throw new Error('Cox 森林图需要随访时间列与终点事件列。');

  const extraCovs = nonId
    .filter(f => ![timeCol, eventCol, groupCol, 'who_cns5_diagnosis', 'hist_diagnosis', 'location'].includes(f.name))
    .slice(0, 2)
    .map(f => f.name);
  const style = generalFigureStyle(opts.figureOptions, {
    defaultPalette: 'clinsaber',
    title: 'Multivariable Cox Proportional Hazards',
    xLabel: 'Hazard Ratio (95% CI, log scale)',
    yLabel: '',
    width: 8.6,
    height: 4.8
  });

  return `options(scipen=99)
library(survival)
${cohortRead}
t_col <- ${JSON.stringify(timeCol)}
e_col <- ${JSON.stringify(eventCol)}
candidates <- unique(c(${JSON.stringify(groupCol)}, ${rCharVec(extraCovs)}))
candidates <- candidates[nzchar(candidates) & candidates %in% names(d)]

n_total_input <- nrow(d)
time_v <- suppressWarnings(as.numeric(d[[t_col]]))
raw_e <- tolower(trimws(as.character(d[[e_col]])))
event_pos <- raw_e %in% c("true", "1", "yes", "dead", "deceased", "event", "relapse", "progression", "progressed", "是", "死亡", "复发", "进展", "发生")
event_neg <- raw_e %in% c("false", "0", "no", "alive", "censored", "living", "none", "否", "存活", "生存", "删失", "未发生", "无")
valid_time <- is.finite(time_v) & time_v > 0
valid_event <- event_pos | event_neg
n_excluded_time <- sum(!valid_time)
n_excluded_event <- sum(valid_time & !valid_event)
keep <- valid_time & valid_event
d <- d[keep, , drop=FALSE]; time_v <- time_v[keep]; event_v <- event_pos[keep]
if (n_excluded_time + n_excluded_event > 0) {
  cat(sprintf("Cox PH excluded %d/%d rows (invalid_time=%d, invalid_event=%d).\\n", n_excluded_time + n_excluded_event, n_total_input, n_excluded_time, n_excluded_event))
}
if (nrow(d) < 6 || sum(event_v) < 2) stop("有效终点事件数过少，无法拟合多因素 Cox 比例风险模型。")

cov_df <- data.frame(row.names=seq_len(nrow(d)))
used <- character(0)
for (cn in candidates) {
  v_num <- suppressWarnings(as.numeric(d[[cn]]))
  if (sum(is.finite(v_num)) == nrow(d) && length(unique(v_num)) > 2) {
    cov_df[[cn]] <- v_num; used <- c(used, cn)
  } else {
    vc <- as.character(d[[cn]]); vc[is.na(vc)|vc==""] <- "Other"
    if (length(unique(vc)) >= 2 && length(unique(vc)) <= 5) {
      cov_df[[cn]] <- as.factor(vc); used <- c(used, cn)
    }
  }
}
if (!length(used)) stop("未找到具有组间变异的协变量。")

fit <- coxph(Surv(time_v, event_v) ~ ., data=cov_df)
s <- summary(fit)
coefs <- s$coefficients
cis <- s$conf.int
summary_df <- data.frame(
  Variable = rownames(coefs),
  HR = round(cis[, "exp(coef)"], 3),
  CI95_lower = round(cis[, "lower .95"], 3),
  CI95_upper = round(cis[, "upper .95"], 3),
  P_value = signif(coefs[, "Pr(>|z|)"], 3),
  stringsAsFactors = FALSE
)
write.csv(summary_df, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
global_p <- s$logtest["pvalue"]
if (is.finite(global_p)) {
  writeLines(as.character(global_p), "pvalue.txt")
  writeLines('{"kind":"omnibus_logtest","nTests":1,"metric":"likelihood-ratio P"}', "pmeta.json")
}

plot_title <- ${JSON.stringify(style.title)}
axis_x <- ${JSON.stringify(style.xLabel)}
c_main <- ${JSON.stringify(style.primaryColor)}
c_ref <- ${JSON.stringify(style.accentColor)}
draw <- function() {
  k <- nrow(summary_df)
  par(mar=c(${style.showXAxis ? 4.5 : 1.3}, ${style.showYAxis ? 11 : 1.5}, ${style.title ? 2.5 : 1.0}, ${style.showStats ? 9 : 1.5}))
  ys <- rev(seq_len(k))
  lo <- pmax(0.05, summary_df$CI95_lower)
  hi <- pmin(20, summary_df$CI95_upper)
  hr <- pmin(20, pmax(0.05, summary_df$HR))
  xlim_v <- range(c(0.2, 1, 3, lo, hi), na.rm=TRUE)
  plot(hr, ys, xlim=xlim_v, ylim=c(0.4, k + 0.6), log="x", pch=15, cex=${Number((1.5 * style.pointSize).toFixed(2))}, col=if(${style.showPoints ? 'TRUE' : 'FALSE'}) c_main else NA, axes=FALSE, ylab="", xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", main=plot_title, cex.main=${Number(style.fontScale.toFixed(2))}, cex.lab=${Number(style.fontScale.toFixed(2))})
  if (${style.showGrid ? 'TRUE' : 'FALSE'}) abline(h=ys, col="#EEF2F5", lwd=0.7)
  if (${style.showXAxis ? 'TRUE' : 'FALSE'}) axis(1, cex.axis=${Number((0.92 * style.fontScale).toFixed(2))})
  abline(v=1, lty=2, lwd=${Number((1.6 * style.lineWidth).toFixed(2))}, col=c_ref)
  segments(lo, ys, hi, ys, lwd=${Number((2.2 * style.lineWidth).toFixed(2))}, col=c_main)
  if (${style.showPoints ? 'TRUE' : 'FALSE'}) points(hr, ys, pch=15, cex=${Number((1.5 * style.pointSize).toFixed(2))}, col=c_main)
  if (${style.showYAxis ? 'TRUE' : 'FALSE'}) mtext(substr(summary_df$Variable, 1, 22), side=2, at=ys, las=1, line=0.8, cex=${Number((0.82 * style.fontScale).toFixed(2))})
  if (${style.showStats ? 'TRUE' : 'FALSE'}) {
    hr_lbl <- sprintf("%.2f (%.2f-%.2f) P=%s", summary_df$HR, summary_df$CI95_lower, summary_df$CI95_upper, formatC(summary_df$P_value, format="g", digits=2))
    mtext(hr_lbl, side=4, at=ys, las=1, line=0.6, cex=${Number((0.76 * style.fontScale).toFixed(2))})
  }
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="cox_forest", width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=c("HR & 95% CI", "Null Line (HR=1)"), colors=c(c_main, c_ref)); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
`;
}

const rExtractNumHelper = `extract_num <- function(x) {
  if (is.numeric(x)) return(as.numeric(x))
  s <- gsub(",", "", trimws(as.character(x)))
  s[is.na(s) | tolower(s) %in% c("", "na", "null", "未测", "未注明", "-")] <- NA_character_
  has_m <- !is.na(s) & grepl("-?[0-9]+(\\\\.[0-9]+)?", s)
  out <- rep(NA_real_, length(s))
  if (any(has_m)) out[has_m] <- suppressWarnings(as.numeric(regmatches(s[has_m], regexpr("-?[0-9]+(\\\\.[0-9]+)?", s[has_m]))))
  out
}
parse_bin <- function(x) {
  if (is.logical(x)) return(as.integer(x))
  if (is.numeric(x)) return(ifelse(is.na(x), NA_integer_, ifelse(x > 0, 1L, 0L)))
  s <- tolower(trimws(as.character(x)))
  out <- rep(NA_integer_, length(s))
  neg <- s %in% c("0","false","no","否","alive","存活","excluded","wildtype","intact","unmethylated") | grepl("^(否|不可|不能|不完整|不符|排除|阴性)", s)
  pos <- !neg & (s %in% c("1","true","yes","是","dead","死亡","included","mutant","homdel","codel","methylated") | grepl("^(是|可入组|符合|阳性|完整|拟入组)", s))
  out[pos] <- 1L; out[neg] <- 0L
  if (sum(!is.na(out)) < 3 || length(unique(out[!is.na(out)])) < 2) {
    lv <- names(sort(table(s[!is.na(s) & s != "" & !(s %in% c("na","null","未测","未注明"))]), decreasing=TRUE))
    if (length(lv) >= 2) { out <- rep(NA_integer_, length(s)); out[s == lv[2]] <- 1L; out[s != lv[2] & !is.na(s) & s != ""] <- 0L }
  }
  out
}
`;

function hypothesisTestScript(fields, opts = {}) {
  const selectedResponse = matchRequestedField(fields, opts.fieldX);
  const selectedGroup = matchRequestedField(fields, opts.groupField);
  if ((opts.fieldX && !selectedResponse) || (opts.groupField && !selectedGroup)) {
    throw new Error('找不到指定的组间比较字段。请用 data_read 返回的准确字段名设置 field_x（连续指标）和 group_field（分组）。');
  }
  if (selectedResponse && selectedResponse === selectedGroup) {
    throw new Error('field_x 应为连续指标，group_field 应为分组列，两者必须不同。');
  }
  const nonId = fields.filter(f => !/^(patient_id|case_id|sample_id|notes|姓名|患者姓名|患者独立单元ID|ID号|病理号|唯一芯片号|芯片号|报告时间|关联原始行ID)$/i.test(f.name));
  const respCol = selectedResponse ||
    pickField(nonId, ['TMB_标准化数值', 'TMB值', 'TMB大小', 'calibrated_score', 'os_months', 'months', 'age', '年龄', '字段完整率_pct'], f => f.type === 'number' || /tmb|数值|score|age|年龄|月/i.test(f.name)) ||
    nonId[0]?.name;
  const grpCol = selectedGroup ||
    pickField(nonId, ['group', 'idh_status', 'IDH突变DMMR队列入组判断', '能否入组IDH突变DMMR队列', 'POLE队列入组判断', '能否入组POLE队列', '甲基化完整性', '甲基化是否完整', 'who_grade', 'WHO CNS级别', 'concordance', '性别', 'sex'], f => f.name !== respCol && f.type !== 'number') ||
    nonId.find(f => f.name !== respCol)?.name || respCol;
  const style = groupFigureStyle(fields, respCol, grpCol, opts.figureOptions || {});

  return `options(scipen=99)
${cohortRead}
${rExtractNumHelper}
y_col <- ${JSON.stringify(respCol)}
g_col <- ${JSON.stringify(grpCol)}
y_all <- extract_num(d[[y_col]])
g_all <- trimws(as.character(d[[g_col]]))
g_all[is.na(g_all) | g_all == "" | tolower(g_all) %in% c("na","null","未测","未注明")] <- NA_character_
keep <- is.finite(y_all) & !is.na(g_all)
if (sum(keep) < 3) stop(paste0("有效数值样本不足（", y_col, "），请检查变量类型。"))
y <- y_all[keep]
g <- as.factor(g_all[keep])
lv <- levels(g)

# Save observation-level derived dataset with group z-scores & IQR outlier review flags
d_sub <- d[keep, , drop=FALSE]
d_sub[[paste0(y_col, "_clean")]] <- y
grp_med <- ave(y, g, FUN=median)
grp_iqr <- ave(y, g, FUN=function(z) max(IQR(z), 1e-6))
d_sub$iqr_deviation <- round((y - grp_med) / grp_iqr, 3)
d_sub$outlier_review_flag <- abs(y - grp_med) > 1.5 * ave(y, g, FUN=IQR)
write.csv(d_sub, "derived.csv", row.names=FALSE, fileEncoding="UTF-8")

rows_out <- list()
primary_p <- NA_real_
primary_test <- ""
test_labels <- ${rCharVec(style.labels)}

if (length(lv) == 2) {
  x1 <- y[g == lv[1]]; x2 <- y[g == lv[2]]
  n1 <- length(x1); n2 <- length(x2)
  wt <- tryCatch(t.test(x1, x2, var.equal=FALSE), error=function(e) NULL)
  mw <- tryCatch(wilcox.test(x1, x2, conf.int=TRUE, exact=FALSE), error=function(e) NULL)
  # Hedges' g standardized effect size + 95% CI
  sp <- sqrt(((n1 - 1)*var(x1) + (n2 - 1)*var(x2)) / max(1, n1 + n2 - 2))
  cohen_d <- if (is.finite(sp) && sp > 0) (mean(x1) - mean(x2)) / sp else NA_real_
  j_corr <- 1 - (3 / max(4, 4*(n1 + n2 - 2) - 1))
  hedges_g <- cohen_d * j_corr
  se_g <- if (is.finite(hedges_g)) sqrt((n1 + n2)/(n1 * n2) + (hedges_g^2)/(2*(n1 + n2))) else NA_real_
  # Use midranks so tied pairs contribute half to the Mann-Whitney statistic.
  u_stat <- sum(rank(c(x1, x2))[seq_len(n1)]) - as.double(n1) * (n1 + 1) / 2
  rbc <- 2 * u_stat / (as.double(n1) * n2) - 1
  # Hoeffding (1963, section 5b) uses min(n1, n2) as the independent block count.
  rbc_radius <- sqrt(2 * log(2 / 0.05) / min(n1, n2))
  rbc_ci <- c(max(-1, rbc - rbc_radius), min(1, rbc + rbc_radius))
  primary_p <- if (!is.null(wt) && is.finite(wt$p.value)) wt$p.value else if (!is.null(mw)) mw$p.value else NA_real_
  primary_test <- if (!is.null(wt) && is.finite(wt$p.value)) test_labels[1] else test_labels[2]
  rows_out[[1]] <- data.frame(
    Comparison = paste0(lv[1], " (n=", n1, ") vs ", lv[2], " (n=", n2, ")"),
    Method = "Welch's t-test (primary parametric)",
    Group1_Summary = sprintf("%.2f ± %.2f", mean(x1), ifelse(n1>1, sd(x1), 0)),
    Group2_Summary = sprintf("%.2f ± %.2f", mean(x2), ifelse(n2>1, sd(x2), 0)),
    Estimate_Diff = if(!is.null(wt)) round(mean(x1) - mean(x2), 3) else NA,
    CI_95 = if(!is.null(wt)) sprintf("[%.3f, %.3f]", wt$conf.int[1], wt$conf.int[2]) else "-",
    Effect_Size = if(is.finite(hedges_g)) sprintf("Hedges' g = %.3f [%.3f, %.3f]", hedges_g, hedges_g - 1.96*se_g, hedges_g + 1.96*se_g) else "-",
    P_value = if(!is.null(wt) && is.finite(wt$p.value)) signif(wt$p.value, 4) else NA,
    Holm_Adjusted_P = NA_real_,
    P_Adjustment_Basis = "Unadjusted (single 2-group comparison)",
    stringsAsFactors = FALSE
  )
  rows_out[[2]] <- data.frame(
    Comparison = paste0(lv[1], " (n=", n1, ") vs ", lv[2], " (n=", n2, ")"),
    Method = "Mann-Whitney U / Hodges-Lehmann",
    Group1_Summary = sprintf("%.2f [IQR %.2f]", median(x1), IQR(x1)),
    Group2_Summary = sprintf("%.2f [IQR %.2f]", median(x2), IQR(x2)),
    Estimate_Diff = if(!is.null(mw) && !is.null(mw$estimate)) round(as.numeric(mw$estimate), 3) else round(median(x1)-median(x2), 3),
    CI_95 = if(!is.null(mw) && !is.null(mw$conf.int)) sprintf("[%.3f, %.3f]", mw$conf.int[1], mw$conf.int[2]) else "-",
    Effect_Size = sprintf("Rank-biserial r = %.3f (Hoeffding 95%% CI [%.3f, %.3f])", rbc, rbc_ci[1], rbc_ci[2]),
    P_value = if(!is.null(mw) && is.finite(mw$p.value)) signif(mw$p.value, 4) else NA,
    Holm_Adjusted_P = NA_real_,
    P_Adjustment_Basis = "Unadjusted (single 2-group comparison)",
    stringsAsFactors = FALSE
  )
} else if (length(lv) >= 3) {
  wa <- tryCatch(oneway.test(y ~ g, var.equal=FALSE), error=function(e) NULL)
  kw <- tryCatch(kruskal.test(y ~ g), error=function(e) NULL)
  eps2 <- if (!is.null(kw)) round(as.numeric(kw$statistic) / max(1, (length(y)^2 - 1)/(length(y) + 1)), 3) else NA_real_
  primary_p <- if (!is.null(kw) && is.finite(kw$p.value)) kw$p.value else if (!is.null(wa)) wa$p.value else NA_real_
  primary_test <- if (!is.null(kw) && is.finite(kw$p.value)) test_labels[3] else test_labels[4]
  welch_note <- if (!is.null(wa) && is.finite(wa$p.value)) sprintf("Omnibus unadjusted; Welch ANOVA P = %s", formatC(signif(wa$p.value, 4), format="g")) else "Omnibus unadjusted"
  rows_out[[1]] <- data.frame(
    Comparison = paste0("Omnibus (", length(lv), " groups, N=", length(y), ")"),
    Method = "Kruskal-Wallis (primary omnibus) / Welch ANOVA",
    Group1_Summary = paste(sapply(lv, function(l) paste0(l, ": n=", sum(g==l), ", med=", round(median(y[g==l]),2))), collapse="; "),
    Group2_Summary = "-",
    Estimate_Diff = NA,
    CI_95 = "-",
    Effect_Size = if(is.finite(eps2)) paste0("Epsilon^2 = ", eps2) else "-",
    P_value = if(!is.null(kw)) signif(kw$p.value, 4) else NA,
    Holm_Adjusted_P = NA_real_,
    P_Adjustment_Basis = welch_note,
    stringsAsFactors = FALSE
  )
  pairs <- combn(lv, 2, simplify=FALSE)
  raw_ps <- sapply(pairs, function(pr) tryCatch(wilcox.test(y[g==pr[1]], y[g==pr[2]], exact=FALSE)$p.value, error=function(e) NA_real_))
  adj_ps <- p.adjust(raw_ps, method="holm")
  for (i in seq_along(pairs)) {
    pr <- pairs[[i]]; a1 <- y[g==pr[1]]; a2 <- y[g==pr[2]]
    rows_out[[length(rows_out)+1]] <- data.frame(
      Comparison = paste0(pr[1], " vs ", pr[2]),
      Method = "Post-hoc Wilcoxon (Holm)",
      Group1_Summary = sprintf("n=%d, med=%.2f", length(a1), median(a1)),
      Group2_Summary = sprintf("n=%d, med=%.2f", length(a2), median(a2)),
      Estimate_Diff = round(median(a1) - median(a2), 3),
      CI_95 = "-",
      Effect_Size = "-",
      P_value = if(is.finite(raw_ps[i])) signif(raw_ps[i], 4) else NA,
      Holm_Adjusted_P = if(is.finite(adj_ps[i])) signif(adj_ps[i], 4) else NA,
      P_Adjustment_Basis = sprintf("Holm-Bonferroni adjusted (%d pairwise tests)", length(pairs)),
      stringsAsFactors = FALSE
    )
  }
} else {
  rows_out[[1]] <- data.frame(
    Comparison = paste0("Single group (", lv[1], ", N=", length(y), ")"),
    Method = "One-sample summary",
    Group1_Summary = sprintf("Mean %.2f ± %.2f", mean(y), ifelse(length(y)>1, sd(y), 0)),
    Group2_Summary = sprintf("Median %.2f [IQR %.2f]", median(y), IQR(y)),
    Estimate_Diff = round(mean(y), 3), CI_95 = "-", Effect_Size = "-", P_value = NA, Holm_Adjusted_P = NA_real_,
    P_Adjustment_Basis = "Single group (no hypothesis test)", stringsAsFactors = FALSE
  )
}

summary_df <- do.call(rbind, rows_out)
write.csv(summary_df, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
if (is.finite(primary_p)) {
  writeLines(as.character(primary_p), "pvalue.txt")
  writeLines('{"kind":"single_test","nTests":1,"metric":"P"}', "pmeta.json")
}

plot_title <- ${JSON.stringify(style.title)}
axis_y <- ${JSON.stringify(style.yLabel)}
axis_x <- ${JSON.stringify(style.xLabel)}
caption <- ${JSON.stringify(style.caption)}
show_x <- ${style.showXAxis ? 'TRUE' : 'FALSE'}
show_y <- ${style.showYAxis ? 'TRUE' : 'FALSE'}
show_cap <- ${style.showCaption ? 'TRUE' : 'FALSE'} && nzchar(caption)
subtitle <- ${style.subtitle !== undefined ? JSON.stringify(style.subtitle) : `if (${style.showStats ? 'TRUE' : 'FALSE'} && is.finite(primary_p)) sprintf("%s  |  P = %.3g", primary_test, primary_p) else ""`}
counts <- as.integer(table(g))
group_labels <- if (${style.showCounts ? 'TRUE' : 'FALSE'}) sprintf("%s\\n(n = %d)", lv, counts) else lv
box_stats <- boxplot(y ~ g, plot=FALSE)
figure_width <- ${style.aspectPreset === 'auto' ? 'max(7.6, min(12, length(lv) * 1.3 + 2))' : style.width}
figure_height <- ${style.aspectPreset === 'auto' ? 5.2 : style.height}
palette <- ${rCharVec(style.colors)}
cols <- rep(palette, length.out=length(lv))
y_rng <- range(y)
y_lim <- c(${style.yMin !== undefined ? style.yMin : 'y_rng[1]'}, ${style.yMax !== undefined ? style.yMax : 'y_rng[2]'})
draw <- function() {
  mar_b <- if (!show_x && !show_cap) 1.15 else if (!show_cap) 4.25 else if (!show_x) 2.6 else 6.1
  mar_l <- if (show_y) 5.35 else 1.15
  mar_t <- if (!nzchar(plot_title) && !nzchar(subtitle)) 1.15 else 4.1
  par(mar=c(mar_b, mar_l, mar_t, 1.25), mgp=c(3.2, 0.7, 0), tcl=-0.23,
      xaxs="i", bty=${JSON.stringify(style.frameStyle)}, las=1, fg="#44505C", col.axis="#344054")
  plot(NA_real_, NA_real_, xlim=c(0.45, length(lv)+0.55), ylim=y_lim,
       xlab="", ylab="", xaxt="n", yaxt="n", ann=FALSE)
  if (${style.showGrid ? 'TRUE' : 'FALSE'}) abline(h=axTicks(2), col="#E4EAF0", lwd=0.75)
  bxp(box_stats, add=TRUE, axes=FALSE, outline=FALSE, boxwex=0.4,
      boxfill=adjustcolor(cols, alpha.f=${style.fillAlpha}), border=cols,
      lwd=${Number((1.05 * style.lineWidth).toFixed(2))}, medlwd=${Number((2.0 * style.lineWidth).toFixed(2))})
  if (${style.showPoints ? 'TRUE' : 'FALSE'}) {
    set.seed(42)
    marks <- rep(c(21, 24, 22, 23, 25), length.out=length(lv))
    points(as.integer(g)+runif(length(y), -0.145, 0.145), y, pch=marks[as.integer(g)],
           cex=${Number((0.83 * style.pointSize).toFixed(3))}, lwd=0.65, col=cols[as.integer(g)], bg=adjustcolor(cols[as.integer(g)], alpha.f=${style.pointAlpha}))
  }
  if (show_y) {
    axis(2, cex.axis=${Number((0.95 * style.fontScale).toFixed(2))})
    if (nzchar(axis_y)) mtext(axis_y, side=2, line=3.2, las=0, cex=${Number((1.0 * style.fontScale).toFixed(2))}, col="#263647")
  }
  if (show_x) {
    axis(1, at=seq_along(lv), labels=group_labels, tick=FALSE, line=0.1, cex.axis=${Number((0.9 * style.fontScale).toFixed(2))})
    if (nzchar(axis_x)) mtext(axis_x, side=1, line=3.05, cex=${Number((1.0 * style.fontScale).toFixed(2))}, col="#263647")
  }
  if (nzchar(plot_title)) mtext(plot_title, side=3, line=2.25, adj=0, font=2, cex=${Number((1.25 * style.fontScale).toFixed(2))}, col="#1C2C3C")
  if (nzchar(subtitle)) mtext(subtitle, side=3, line=0.9, adj=0, cex=${Number((0.88 * style.fontScale).toFixed(2))}, col="#445667")
  if (show_cap) mtext(caption, side=1, line=if (show_x) 4.9 else 1.4, adj=0, cex=${Number((0.72 * style.fontScale).toFixed(2))}, col="#445667")
  panel <- par("pin")
  widths <- strwidth(lv, units="inches", cex=0.9)
  all(widths < panel[1] / length(lv)) &&
    (!nzchar(plot_title) || strwidth(plot_title, units="inches", cex=${Number((1.25 * style.fontScale).toFixed(2))}, font=2) <= panel[1]) &&
    (!show_x || !nzchar(axis_x) || strwidth(axis_x, units="inches") <= panel[1]) &&
    (!show_y || !nzchar(axis_y) || strwidth(axis_y, units="inches") <= panel[2]) &&
    (!show_cap || strwidth(caption, units="inches", cex=${Number((0.72 * style.fontScale).toFixed(2))}) <= panel[1])
}
clinsaber_svg("figure.svg", width=figure_width, height=figure_height)
svg_fits <- draw()
clinsaber_write_layout(
  kind="hypothesis_test", width_in=figure_width, height_in=figure_height,
  title=plot_title, subtitle=subtitle, xlab=axis_x, ylab=axis_y, caption=caption,
  show_x=show_x, show_y=show_y, show_caption=show_cap,
  groups=lv, counts=counts, colors=cols,
  series_x=seq_along(lv), series_ylo=box_stats$stats[1L, ], series_yhi=box_stats$stats[5L, ], series_halfw=0.24
)
dev.off()
clinsaber_png("figure.png", width=figure_width, height=figure_height, units="in", res=300)
png_fits <- draw()
dev.off()
write.csv(data.frame(group=lv, n=counts, labels_fit=svg_fits && png_fits, font=clinsaber_plot_font,
                     unit=${JSON.stringify(style.unit)}, test=primary_test),
          "figure-metadata.csv", row.names=FALSE, fileEncoding="UTF-8")
`;
}

function logisticForestScript(fields, opts = {}) {
  const names = new Set(fields.map(f => f.name));
  const nonId = fields.filter(f => !/^(patient_id|case_id|sample_id|notes|病理号|芯片号|关联原始行ID)$/i.test(f.name));
  const outCol = (opts.eventField && names.has(opts.eventField) ? opts.eventField : '') ||
    (opts.fieldY && names.has(opts.fieldY) ? opts.fieldY : '') ||
    pickField(nonId, ['能否入组IDH突变DMMR队列', '能否入组POLE队列', 'event', 'os_event', '甲基化是否完整', 'included', 'concordance'], () => true) ||
    nonId[0]?.name;
  const candCols = nonId
    .filter(f => f.name !== outCol && !/^(who_cns5_diagnosis|hist_diagnosis|需要补充的信息|致病性变异（DNA）|免疫组化结果)$/i.test(f.name))
    .slice(0, 6)
    .map(f => f.name);
  const style = generalFigureStyle(opts.figureOptions, {
    defaultPalette: 'clinsaber',
    title: `Logistic Regression OR Forest (${outCol})`,
    xLabel: 'Odds Ratio (95% CI, log scale)',
    yLabel: '',
    width: 8.8,
    height: 4.9
  });

  return `options(scipen=99)
${cohortRead}
${rExtractNumHelper}
y_col <- ${JSON.stringify(outCol)}
cands <- ${rCharVec(candCols)}
y <- parse_bin(d[[y_col]])
keep <- !is.na(y)
if (sum(keep) < 6 || length(unique(y[keep])) < 2) stop(paste0("结局列「", y_col, "」缺少足够的二分类正负样本（需至少包含 0 与 1 两类）。"))
d_clean <- d[keep, , drop=FALSE]
y <- y[keep]

uni_rows <- list()
valid_covs <- character(0)
cov_df <- data.frame(y = y)

for (cn in cands) {
  if (!(cn %in% names(d_clean))) next
  vn <- extract_num(d_clean[[cn]])
  if (sum(is.finite(vn)) >= round(0.6 * nrow(d_clean)) && length(unique(vn[is.finite(vn)])) > 2) {
    vn[!is.finite(vn)] <- median(vn, na.rm=TRUE)
    cov_df[[cn]] <- vn; valid_covs <- c(valid_covs, cn)
  } else {
    vc <- trimws(as.character(d_clean[[cn]]))
    vc[is.na(vc)|vc==""|tolower(vc) %in% c("na","null","未测","未注明")] <- "Missing"
    if (length(unique(vc)) >= 2 && length(unique(vc)) <= 4) {
      cov_df[[cn]] <- as.factor(vc); valid_covs <- c(valid_covs, cn)
    }
  }
}
if (!length(valid_covs)) stop("未找到可用于 Logistic 回归的有效协变量。")

for (cn in valid_covs) {
  f_u <- as.formula(paste("y ~", paste0("\`", cn, "\`")))
  fit_u <- tryCatch(suppressWarnings(glm(f_u, data=cov_df, family=binomial())), error=function(e) NULL)
  if (is.null(fit_u)) next
  cf <- summary(fit_u)$coefficients
  if (nrow(cf) < 2) next
  for (ri in 2:nrow(cf)) {
    est <- cf[ri, 1]; se <- min(cf[ri, 2], 5); pv <- cf[ri, 4]
    uni_rows[[length(uni_rows)+1]] <- data.frame(
      Term = rownames(cf)[ri],
      Variable = cn,
      OR = round(exp(est), 3),
      CI95_lower = round(exp(est - 1.96*se), 3),
      CI95_upper = round(exp(est + 1.96*se), 3),
      P_value = signif(pv, 3),
      Model = "Univariable",
      stringsAsFactors = FALSE
    )
  }
}

mv_covs <- head(valid_covs, max(1, min(3, floor(min(sum(y==1), sum(y==0)) / 2))))
f_mv <- as.formula(paste("y ~", paste(paste0("\`", mv_covs, "\`"), collapse=" + ")))
fit_mv <- tryCatch(suppressWarnings(glm(f_mv, data=cov_df, family=binomial())), error=function(e) NULL)
if (!is.null(fit_mv)) {
  d_clean$predicted_prob <- round(predict(fit_mv, type="response"), 4)
  d_clean$outcome_binary <- y
  write.csv(d_clean, "derived.csv", row.names=FALSE, fileEncoding="UTF-8")
  cf <- summary(fit_mv)$coefficients
  if (nrow(cf) >= 2) {
    for (ri in 2:nrow(cf)) {
      est <- cf[ri, 1]; se <- min(cf[ri, 2], 5); pv <- cf[ri, 4]
      uni_rows[[length(uni_rows)+1]] <- data.frame(
        Term = rownames(cf)[ri],
        Variable = rownames(cf)[ri],
        OR = round(exp(est), 3),
        CI95_lower = round(exp(est - 1.96*se), 3),
        CI95_upper = round(exp(est + 1.96*se), 3),
        P_value = signif(pv, 3),
        Model = "Multivariable",
        stringsAsFactors = FALSE
      )
    }
  }
}

summary_df <- do.call(rbind, uni_rows)
if (is.null(summary_df) || !nrow(summary_df)) stop("Logistic 模型未能收敛，请检查样本量或变量共线性。")
write.csv(summary_df, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
min_p <- min(summary_df$P_value, na.rm=TRUE)
n_p_tests <- sum(is.finite(summary_df$P_value))
if (is.finite(min_p)) {
  writeLines(as.character(min_p), "pvalue.txt")
  writeLines(sprintf('{"kind":"min_unadjusted","nTests":%d,"metric":"unadjusted P"}', n_p_tests), "pmeta.json")
}

plot_df <- subset(summary_df, Model == "Multivariable")
if (!nrow(plot_df)) plot_df <- summary_df
plot_title <- ${JSON.stringify(style.title)}
axis_x <- ${JSON.stringify(style.xLabel)}
c_main <- ${JSON.stringify(style.primaryColor)}
c_ref <- ${JSON.stringify(style.accentColor)}
draw <- function() {
  k <- nrow(plot_df)
  par(mar=c(${style.showXAxis ? 4.5 : 1.3}, ${style.showYAxis ? 12 : 1.5}, ${style.title ? 2.6 : 1.0}, ${style.showStats ? 9.5 : 1.5}))
  ys <- rev(seq_len(k))
  or_v <- pmin(25, pmax(0.04, plot_df$OR))
  lo_v <- pmin(25, pmax(0.04, plot_df$CI95_lower))
  hi_v <- pmin(25, pmax(0.04, plot_df$CI95_upper))
  xl <- range(c(0.2, 1, 5, lo_v, hi_v), na.rm=TRUE)
  plot(or_v, ys, xlim=xl, ylim=c(0.4, k + 0.6), log="x", pch=15, cex=${Number((1.45 * style.pointSize).toFixed(2))}, col=if(${style.showPoints ? 'TRUE' : 'FALSE'}) c_main else NA, axes=FALSE, ylab="", xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", main=plot_title, cex.main=${Number(style.fontScale.toFixed(2))}, cex.lab=${Number(style.fontScale.toFixed(2))})
  if (${style.showGrid ? 'TRUE' : 'FALSE'}) abline(h=ys, col="#EEF2F5", lwd=0.7)
  if (${style.showXAxis ? 'TRUE' : 'FALSE'}) axis(1, cex.axis=${Number((0.92 * style.fontScale).toFixed(2))})
  abline(v=1, lty=2, lwd=${Number((1.6 * style.lineWidth).toFixed(2))}, col=c_ref)
  segments(lo_v, ys, hi_v, ys, lwd=${Number((2.2 * style.lineWidth).toFixed(2))}, col=c_main)
  if (${style.showPoints ? 'TRUE' : 'FALSE'}) points(or_v, ys, pch=15, cex=${Number((1.45 * style.pointSize).toFixed(2))}, col=c_main)
  if (${style.showYAxis ? 'TRUE' : 'FALSE'}) mtext(substr(gsub("\`", "", plot_df$Term), 1, 24), side=2, at=ys, las=1, line=0.8, cex=${Number((0.8 * style.fontScale).toFixed(2))})
  if (${style.showStats ? 'TRUE' : 'FALSE'}) {
    lbl <- sprintf("%.2f (%.2f-%.2f) P=%s", plot_df$OR, plot_df$CI95_lower, plot_df$CI95_upper, formatC(plot_df$P_value, format="g", digits=2))
    mtext(lbl, side=4, at=ys, las=1, line=0.6, cex=${Number((0.76 * style.fontScale).toFixed(2))})
  }
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="logistic_forest", width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=c("OR & 95% CI", "Null Line (OR=1)"), colors=c(c_main, c_ref)); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
`;
}

function rocAucScript(fields, opts = {}) {
  const nonId = fields.filter(f => !/^(patient_id|case_id|sample_id|notes|姓名|患者姓名|患者独立单元ID|ID号|病理号|唯一芯片号|芯片号|报告时间|关联原始行ID)$/i.test(f.name));
  const scoreCol = matchRequestedField(fields, opts.fieldX) ||
    pickField(nonId, ['TMB_标准化数值', 'TMB值', 'TMB大小', 'calibrated_score', 'age', '年龄', 'os_months', 'months'], f => f.type === 'number' || /tmb|数值|score|age|年龄/i.test(f.name)) ||
    nonId[0]?.name;
  const outCol = matchRequestedField(fields, opts.eventField || opts.fieldY) ||
    pickField(nonId, ['POLE队列入组判断', '能否入组POLE队列', 'IDH突变DMMR队列入组判断', '能否入组IDH突变DMMR队列', 'event', 'os_event', 'concordance', '甲基化完整性', '甲基化是否完整'], f => f.name !== scoreCol) ||
    nonId.find(f => f.name !== scoreCol)?.name || scoreCol;
  const hasExplicitTitle = opts.figureOptions && typeof opts.figureOptions.title === 'string';
  const style = generalFigureStyle(opts.figureOptions, {
    defaultPalette: 'clinsaber',
    title: '',
    xLabel: '1 - Specificity (False Positive Rate)',
    yLabel: 'Sensitivity (True Positive Rate)',
    fillAlpha: 0.12,
    width: 8.0,
    height: 5.0
  });

  return `options(scipen=99)
${cohortRead}
${rExtractNumHelper}
s_col <- ${JSON.stringify(scoreCol)}
y_col <- ${JSON.stringify(outCol)}
x <- extract_num(d[[s_col]])
y <- parse_bin(d[[y_col]])
keep <- is.finite(x) & !is.na(y)
x <- x[keep]; y <- y[keep]
if (length(x) < 5 || length(unique(y)) < 2) stop("ROC 分析需要连续型预测指标与包含正负两类的结局列。")

# Ensure positive direction (orient if AUC < 0.5)
pos <- x[y == 1]; neg <- x[y == 0]
mw <- wilcox.test(pos, neg, exact=FALSE)
raw_auc <- as.numeric(mw$statistic) / (length(pos) * length(neg))
direction <- if (raw_auc >= 0.5) 1 else -1
x_dir <- x * direction

cuts <- sort(unique(c(-Inf, x_dir, Inf)))
roc_tbl <- do.call(rbind, lapply(cuts, function(ct) {
  pred <- ifelse(x_dir >= ct, 1L, 0L)
  tp <- sum(pred == 1 & y == 1); fp <- sum(pred == 1 & y == 0)
  fn <- sum(pred == 0 & y == 1); tn <- sum(pred == 0 & y == 0)
  sens <- tp / max(1, tp + fn); spec <- tn / max(1, tn + fp)
  ppv <- if (tp + fp > 0) tp / (tp + fp) else NA_real_
  npv <- if (tn + fn > 0) tn / (tn + fn) else NA_real_
  data.frame(threshold = ct * direction, sensitivity = round(sens, 4), specificity = round(spec, 4), fpr = round(1 - spec, 4), youden = round(sens + spec - 1, 4), ppv = round(ppv, 4), npv = round(npv, 4))
}))
roc_tbl <- roc_tbl[order(roc_tbl$fpr, roc_tbl$sensitivity), ]
write.csv(subset(roc_tbl, is.finite(threshold)), "derived.csv", row.names=FALSE, fileEncoding="UTF-8")

auc_val <- max(raw_auc, 1 - raw_auc)
# Bootstrap 95% CI for AUC
set.seed(123)
boot_aucs <- replicate(400, {
  idx <- sample(seq_along(x_dir), replace=TRUE)
  yb <- y[idx]; xb <- x_dir[idx]
  if (length(unique(yb)) < 2) return(NA_real_)
  as.numeric(wilcox.test(xb[yb==1], xb[yb==0], exact=FALSE)$statistic) / (sum(yb==1)*sum(yb==0))
})
boot_aucs <- boot_aucs[is.finite(boot_aucs)]
ci_lo <- if (length(boot_aucs) > 20) quantile(boot_aucs, 0.025) else max(0, auc_val - 0.12)
ci_hi <- if (length(boot_aucs) > 20) quantile(boot_aucs, 0.975) else min(1, auc_val + 0.12)

finite_roc <- subset(roc_tbl, is.finite(threshold))
best_idx <- which.max(finite_roc$youden)
best <- finite_roc[best_idx, ]

summary_df <- data.frame(
  Predictor = s_col,
  Outcome = y_col,
  N_Total = length(y),
  N_Positive = sum(y == 1),
  AUC = round(auc_val, 3),
  AUC_95CI = sprintf("[%.3f, %.3f]", ci_lo, ci_hi),
  Optimal_Cutoff = round(best$threshold, 3),
  Sensitivity = paste0(round(best$sensitivity * 100, 1), "%"),
  Specificity = paste0(round(best$specificity * 100, 1), "%"),
  P_value = signif(mw$p.value, 4),
  stringsAsFactors = FALSE
)
write.csv(summary_df, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
if (is.finite(mw$p.value)) {
  writeLines(as.character(mw$p.value), "pvalue.txt")
  writeLines('{"kind":"roc_auc","nTests":1,"metric":"AUC P"}', "pmeta.json")
}

c_main <- ${JSON.stringify(style.primaryColor)}
c_cut <- ${JSON.stringify(style.accentColor)}
axis_x <- ${JSON.stringify(style.xLabel)}
axis_y <- ${JSON.stringify(style.yLabel)}
plot_title <- ${hasExplicitTitle ? JSON.stringify(style.title) : `sprintf("ROC Curve: %s -> %s (AUC = %.3f [%.3f-%.3f])", s_col, y_col, auc_val, ci_lo, ci_hi)`}
draw <- function() {
  par(mar=c(${style.showXAxis ? 4.6 : 1.3}, ${style.showYAxis ? 4.6 : 1.2}, ${hasExplicitTitle && !style.title ? 1.0 : 2.6}, 1.2), bty=${JSON.stringify(style.frameStyle)})
  plot(roc_tbl$fpr, roc_tbl$sensitivity, type="l", lwd=${Number((2.6 * style.lineWidth).toFixed(2))}, col=c_main, xlim=c(0,1), ylim=c(0,1),
       xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", ylab=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) axis_y else "",
       xaxt=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) "s" else "n", yaxt=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) "s" else "n",
       main=plot_title, cex.main=${Number((0.92 * style.fontScale).toFixed(2))}, cex.lab=${Number(style.fontScale.toFixed(2))}, cex.axis=${Number((0.92 * style.fontScale).toFixed(2))})
  if (${style.showGrid ? 'TRUE' : 'FALSE'}) grid(col="#E4EAF0", lty=3)
  polygon(c(roc_tbl$fpr, 1, 0), c(roc_tbl$sensitivity, 0, 0), col=adjustcolor(c_main, alpha.f=${style.fillAlpha}), border=NA)
  abline(0, 1, lty=2, col="#94a3b8", lwd=1.4)
  if (${style.showPoints ? 'TRUE' : 'FALSE'}) points(best$fpr, best$sensitivity, pch=19, col=c_cut, cex=${Number((1.35 * style.pointSize).toFixed(2))})
  if (${style.showStats ? 'TRUE' : 'FALSE'}) {
    text(min(0.82, best$fpr + 0.16), max(0.12, best$sensitivity - 0.08),
         sprintf("Best Cut-off = %.2f\\nSens %.1f%%, Spec %.1f%%", best$threshold, best$sensitivity*100, best$specificity*100),
         cex=${Number((0.8 * style.fontScale).toFixed(2))}, col=c_cut)
  }
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="roc_auc", width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, ylab=axis_y, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=c("ROC Curve", "Optimal Cut-off"), colors=c(c_main, c_cut)); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
`;
}

function correlationMatrixScript(fields, opts = {}) {
  const candNames = fields
    .filter(f => !/^(id|patient_id|case_id|sample_id|notes|病理号|芯片号|报告时间|last_visit|关联原始行ID)$/i.test(f.name))
    .map(f => f.name);
  const style = generalFigureStyle(opts.figureOptions, {
    defaultPalette: 'clinsaber',
    title: 'Spearman Correlation Matrix Heatmap',
    width: 8.0,
    height: 5.4
  });

  return `options(scipen=99)
${cohortRead}
${rExtractNumHelper}
cands <- ${rCharVec(candNames)}
num_list <- list()
for (cn in cands) {
  if (!(cn %in% names(d))) next
  v <- extract_num(d[[cn]])
  if (sum(is.finite(v)) >= 4 && length(unique(v[is.finite(v)])) >= 3) {
    num_list[[cn]] <- v
  }
}
if (length(num_list) < 2) stop("数据表中至少需要 2 个数值型（或可提取数值）变量才能计算相关性矩阵。")
num_df <- as.data.frame(num_list, check.names=FALSE)
write.csv(num_df, "derived.csv", row.names=FALSE, fileEncoding="UTF-8")

vars <- names(num_df)
k <- length(vars)
mat_r <- matrix(1, nrow=k, ncol=k, dimnames=list(vars, vars))
pairs <- combn(seq_len(k), 2, simplify=FALSE)
pair_rows <- list()

for (pr in pairs) {
  i <- pr[1]; j <- pr[2]
  xi <- num_df[[i]]; xj <- num_df[[j]]
  ok <- is.finite(xi) & is.finite(xj)
  n_ok <- sum(ok)
  if (n_ok >= 4) {
    sp <- suppressWarnings(cor.test(xi[ok], xj[ok], method="spearman", exact=FALSE))
    pe <- suppressWarnings(cor.test(xi[ok], xj[ok], method="pearson"))
    rho <- as.numeric(sp$estimate)
    mat_r[i, j] <- rho; mat_r[j, i] <- rho
    pair_rows[[length(pair_rows)+1]] <- data.frame(
      Var_X = vars[i],
      Var_Y = vars[j],
      N_Pairs = n_ok,
      Spearman_rho = round(rho, 3),
      Spearman_P = signif(sp$p.value, 4),
      Pearson_r = round(as.numeric(pe$estimate), 3),
      Pearson_95CI = if(!is.null(pe$conf.int)) sprintf("[%.3f, %.3f]", pe$conf.int[1], pe$conf.int[2]) else "-",
      Pearson_P = signif(pe$p.value, 4),
      stringsAsFactors = FALSE
    )
  }
}

summary_df <- do.call(rbind, pair_rows)
if (!is.null(summary_df) && nrow(summary_df) > 0) {
  summary_df$FDR_BH_Q <- signif(p.adjust(summary_df$Spearman_P, method="BH"), 4)
  write.csv(summary_df, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
  min_q <- min(summary_df$FDR_BH_Q, na.rm=TRUE)
  n_corr_tests <- sum(is.finite(summary_df$FDR_BH_Q))
  if (is.finite(min_q)) {
    writeLines(as.character(min_q), "pvalue.txt")
    writeLines(sprintf('{"kind":"min_bh_fdr_q","nTests":%d,"metric":"BH-FDR q"}', n_corr_tests), "pmeta.json")
  }
} else {
  write.csv(data.frame(Detail="Insufficient overlapping numeric pairs"), "summary.csv", row.names=FALSE)
}

plot_title <- ${JSON.stringify(style.title)}
c_pos <- ${JSON.stringify(style.primaryColor)}
c_neg <- ${JSON.stringify(style.accentColor)}
draw <- function() {
  par(mar=c(${style.showXAxis ? 6.5 : 1.4}, ${style.showYAxis ? 7.5 : 1.4}, ${style.title ? 2.5 : 1.0}, 2))
  pal <- colorRampPalette(c(c_neg, "#ffffff", c_pos))(100)
  image(seq_len(k), seq_len(k), mat_r[, k:1, drop=FALSE], zlim=c(-1, 1), col=pal, axes=FALSE, xlab="", ylab="", main=plot_title, cex.main=${Number(style.fontScale.toFixed(2))})
  if (${style.showXAxis ? 'TRUE' : 'FALSE'}) axis(1, at=seq_len(k), labels=substr(vars, 1, 14), las=2, cex.axis=${Number((0.8 * style.fontScale).toFixed(2))})
  if (${style.showYAxis ? 'TRUE' : 'FALSE'}) axis(2, at=seq_len(k), labels=substr(rev(vars), 1, 14), las=1, cex.axis=${Number((0.8 * style.fontScale).toFixed(2))})
  if (${style.showStats ? 'TRUE' : 'FALSE'}) {
    for (ix in seq_len(k)) {
      for (iy in seq_len(k)) {
        val <- mat_r[ix, k - iy + 1]
        text(ix, iy, sprintf("%.2f", val), cex=${Number((0.82 * style.fontScale).toFixed(2))}, font=2, col=ifelse(abs(val) > 0.55, "#ffffff", "#1e293b"))
      }
    }
  }
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="correlation_matrix", width_in=${style.width}, height_in=${style.height}, title=plot_title, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=c("Positive (+1)", "Negative (-1)"), colors=c(c_pos, c_neg)); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
`;
}

function mixedRepeatedScript(fields, opts = {}) {
  const names = new Set(fields.map(f => f.name));
  const unitCol = opts.unitField;
  const respCol = (opts.fieldX && names.has(opts.fieldX) ? opts.fieldX : '') ||
    pickField(fields, ['TMB_标准化数值', 'calibrated_score', 'os_months', 'months', 'age', '年龄'], f => f.name !== unitCol && (f.type === 'number' || /tmb|数值|score|age|年龄|月/i.test(f.name))) ||
    fields.find(f => f.name !== unitCol)?.name || unitCol;
  const fixCol = (opts.groupField && names.has(opts.groupField) ? opts.groupField : '') ||
    pickField(fields, ['group', 'idh_status', '能否入组IDH突变DMMR队列', 'who_grade', '性别', 'sex'], f => f.name !== unitCol && f.name !== respCol) || '';
  const hasExplicitTitle = opts.figureOptions && typeof opts.figureOptions.title === 'string';
  const style = generalFigureStyle(opts.figureOptions, {
    defaultPalette: 'clinsaber',
    title: '',
    xLabel: '',
    yLabel: respCol || '',
    width: 8.2,
    height: 4.8
  });

  return `options(scipen=99)
library(nlme)
${cohortRead}
${rExtractNumHelper}
u_col <- ${JSON.stringify(unitCol)}
y_col <- ${JSON.stringify(respCol)}
x_col <- ${JSON.stringify(fixCol)}
y <- extract_num(d[[y_col]])
u <- trimws(as.character(d[[u_col]]))
u[is.na(u) | u == ""] <- paste0("Unit_", seq_along(u))[is.na(u) | u == ""]
keep <- is.finite(y)
if (sum(keep) < 4) stop("混合效应模型需要至少 4 条有效连续型观测记录。")
df_m <- data.frame(y = y[keep], unit = as.factor(u[keep]))
has_x <- nzchar(x_col) && (x_col %in% names(d))
if (has_x) {
  xv <- trimws(as.character(d[[x_col]][keep]))
  xv[is.na(xv) | xv == ""] <- "Unspecified"
  if (length(unique(xv)) >= 2 && length(unique(xv)) <= 6) df_m$fixed_grp <- as.factor(xv) else has_x <- FALSE
}

fit <- tryCatch(
  if (has_x) lme(y ~ fixed_grp, random = ~ 1 | unit, data = df_m, method = "REML")
  else lme(y ~ 1, random = ~ 1 | unit, data = df_m, method = "REML"),
  error = function(e) NULL
)

if (is.null(fit)) stop("线性混合效应模型未能收敛（请检查独立单元与重复测量结构）。")
vc <- VarCorr(fit)
var_between <- suppressWarnings(as.numeric(vc[1, "Variance"]))
var_within <- suppressWarnings(as.numeric(vc[2, "Variance"]))
icc_val <- if (is.finite(var_between) && is.finite(var_within) && (var_between + var_within) > 0) var_between / (var_between + var_within) else 0

tt <- summary(fit)$tTable
summary_df <- data.frame(
  Term = rownames(tt),
  Estimate = round(tt[, "Value"], 3),
  Std_Error = round(tt[, "Std.Error"], 3),
  DF = tt[, "DF"],
  t_value = round(tt[, "t-value"], 3),
  P_value = signif(tt[, "p-value"], 4),
  N_Obs = nrow(df_m),
  N_Units = length(unique(df_m$unit)),
  ICC = round(icc_val, 3),
  stringsAsFactors = FALSE
)
write.csv(summary_df, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
if (nrow(tt) >= 2 && is.finite(tt[2, "p-value"])) writeLines(as.character(tt[2, "p-value"]), "pvalue.txt")

df_m$blup_fitted <- round(fitted(fit), 3)
df_m$residual <- round(resid(fit), 3)
write.csv(df_m, "derived.csv", row.names=FALSE, fileEncoding="UTF-8")

c_obs <- ${JSON.stringify(style.primaryColor)}
c_blup <- ${JSON.stringify(style.accentColor)}
unit_counts <- table(df_m$unit)
plot_title <- ${hasExplicitTitle ? JSON.stringify(style.title) : `sprintf("Linear Mixed-Effects Model (Obs=%d, Units=%d, ICC=%.3f)", nrow(df_m), length(unit_counts), icc_val)`}
axis_x <- ${opts.figureOptions && typeof opts.figureOptions.xLabel === 'string' ? JSON.stringify(style.xLabel) : `paste0("Independent Units (", u_col, ", K=", length(unit_counts), ")")` }
axis_y <- ${JSON.stringify(style.yLabel)}
draw <- function() {
  par(mar=c(${style.showXAxis ? 5 : 1.3}, ${style.showYAxis ? 4.6 : 1.2}, ${hasExplicitTitle && !style.title ? 1.0 : 2.6}, 1.2), bty=${JSON.stringify(style.frameStyle)})
  plot(as.numeric(df_m$unit), df_m$y, pch=19, cex=${Number((1.0 * style.pointSize).toFixed(2))}, col=adjustcolor(c_obs, alpha.f=${style.pointAlpha}),
       xlab=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) axis_x else "", ylab=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) axis_y else "",
       xaxt=if(${style.showXAxis ? 'TRUE' : 'FALSE'}) "s" else "n", yaxt=if(${style.showYAxis ? 'TRUE' : 'FALSE'}) "s" else "n",
       main=plot_title, cex.main=${Number((0.94 * style.fontScale).toFixed(2))}, cex.lab=${Number(style.fontScale.toFixed(2))})
  if (${style.showGrid ? 'TRUE' : 'FALSE'}) grid(col="#E4EAF0", lty=3)
  if (${style.showPoints ? 'TRUE' : 'FALSE'}) points(as.numeric(df_m$unit), df_m$blup_fitted, pch=4, col=c_blup, cex=${Number((0.95 * style.pointSize).toFixed(2))}, lwd=${Number((1.4 * style.lineWidth).toFixed(2))})
  if (${style.showLegend ? 'TRUE' : 'FALSE'}) legend("topright", legend=c("Raw Observations", "Random-Intercept BLUP"), pch=c(19, 4), col=c(c_obs, c_blup), bty="n", cex=${Number((0.82 * style.fontScale).toFixed(2))})
}
clinsaber_svg("figure.svg", width=${style.width}, height=${style.height}); draw(); clinsaber_write_layout(kind="mixed_repeated", width_in=${style.width}, height_in=${style.height}, title=plot_title, xlab=axis_x, ylab=axis_y, show_x=${style.showXAxis ? 'TRUE' : 'FALSE'}, show_y=${style.showYAxis ? 'TRUE' : 'FALSE'}, groups=c("Raw Observations", "Random-Intercept BLUP"), colors=c(c_obs, c_blup)); dev.off()
clinsaber_png("figure.png", width=${Math.round(style.width * 150)}, height=${Math.round(style.height * 150)}, res=150); draw(); dev.off()
`;
}
