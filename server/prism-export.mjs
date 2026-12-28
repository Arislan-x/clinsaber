import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { dataDir } from './store.mjs';
import { owned, projectOf } from './projects.mjs';
import { resolveAnalysisDiskDir } from './project-fs.mjs';

function xmlEsc(value) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function extractNumeric(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (raw === null || raw === undefined) return null;
  const s = String(raw).replace(/,/g, '').trim();
  if (!s || /^(na|null|nan|未测|未注明|-)$/i.test(s)) return null;
  const m = /-?\d+(?:\.\d+)?/.exec(s);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

function cleanCategory(raw) {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s || /^(na|null|未测|未注明)$/i.test(s)) return null;
  return s;
}

const EVENT_POS = new Set(['true', '1', 'yes', 'dead', 'deceased', 'event', 'relapse', 'progression', 'progressed', '是', '死亡', '复发', '进展', '发生']);
const EVENT_NEG = new Set(['false', '0', 'no', 'alive', 'censored', 'living', 'none', '否', '存活', '生存', '删失', '未发生', '无']);

function parseSurvivalEvent(raw) {
  if (typeof raw === 'boolean') return raw ? 1 : 0;
  if (typeof raw === 'number') return raw > 0 ? 1 : raw === 0 ? 0 : null;
  const s = String(raw ?? '').trim().toLowerCase();
  if (EVENT_POS.has(s)) return 1;
  if (EVENT_NEG.has(s)) return 0;
  return null;
}

function readCsvRows(dir, filename) {
  const file = path.join(dir, filename);
  if (!existsSync(file)) return [];
  const content = readFileSync(file, 'utf8');
  return Papa.parse(content, { header: true, skipEmptyLines: true }).data || [];
}

const ID_COL_RE = /^(id|patient_id|case_id|sample_id|specimen_id|notes|姓名|患者姓名|患者独立单元ID|ID号|病理号|唯一芯片号|芯片号|报告时间|last_visit|关联原始行ID)$/i;

function pickColumn(cols, preferred, predicate = () => true) {
  for (const cand of preferred) {
    if (cand && cols.includes(cand)) return cand;
  }
  return cols.find(predicate) || cols[0] || '';
}

function isMostlyNumericColumn(rows, col) {
  let valid = 0;
  for (const r of rows) {
    if (extractNumeric(r[col]) !== null) valid++;
  }
  return valid >= Math.max(2, Math.floor(rows.length * 0.4));
}

function renderSubcolumn(values) {
  const cells = values.map(v => (v === null || v === undefined || v === '' ? '<d/>' : `<d>${xmlEsc(v)}</d>`)).join('');
  return `<Subcolumn>${cells}</Subcolumn>`;
}

function buildOneWayTableXml(tableId, title, groupSeries, decimals = 3) {
  const yCols = groupSeries.map(g => (
    `<YColumn Width="120" Decimals="${decimals}" Subcolumns="1">` +
    `<Title>${xmlEsc(g.name)}</Title>` +
    renderSubcolumn(g.values) +
    `</YColumn>`
  )).join('\n    ');
  return [
    `<Table ID="${xmlEsc(tableId)}" XFormat="none" TableType="OneWay" EVFormat="AsteriskAfterNumber">`,
    `  <Title>${xmlEsc(title)}</Title>`,
    `  ${yCols}`,
    `</Table>`
  ].join('\n');
}

function buildSurvivalTableXml(tableId, title, timeLabel, subjects, groupNames) {
  const times = subjects.map(s => s.time);
  const xCol = `<XColumn Width="110" Decimals="2" Subcolumns="1"><Title>${xmlEsc(timeLabel)}</Title>${renderSubcolumn(times)}</XColumn>`;
  const yCols = groupNames.map(g => {
    const vals = subjects.map(s => (s.group === g ? s.event : null));
    return `<YColumn Width="110" Decimals="0" Subcolumns="1"><Title>${xmlEsc(g)}</Title>${renderSubcolumn(vals)}</YColumn>`;
  }).join('\n    ');
  return [
    `<Table ID="${xmlEsc(tableId)}" XFormat="numbers" YFormat="survival" TableType="Survival" EVFormat="AsteriskAfterNumber">`,
    `  <Title>${xmlEsc(title)}</Title>`,
    `  ${xCol}`,
    `  ${yCols}`,
    `</Table>`
  ].join('\n');
}

function buildContingencyTableXml(tableId, title, rowLabels, colSeries) {
  const rowTitles = `<RowTitlesColumn Width="130">${renderSubcolumn(rowLabels)}</RowTitlesColumn>`;
  const yCols = colSeries.map(c => (
    `<YColumn Width="110" Decimals="0" Subcolumns="1"><Title>${xmlEsc(c.name)}</Title>${renderSubcolumn(c.counts)}</YColumn>`
  )).join('\n    ');
  return [
    `<Table ID="${xmlEsc(tableId)}" XFormat="none" YFormat="replicates" Replicates="1" TableType="Contingency" EVFormat="AsteriskAfterNumber">`,
    `  <Title>${xmlEsc(title)}</Title>`,
    `  ${rowTitles}`,
    `  ${yCols}`,
    `</Table>`
  ].join('\n');
}

function buildXYTableXml(tableId, title, xLabel, xValues, ySeries, decimals = 4) {
  const xCol = `<XColumn Width="120" Decimals="${decimals}" Subcolumns="1"><Title>${xmlEsc(xLabel)}</Title>${renderSubcolumn(xValues)}</XColumn>`;
  const yCols = ySeries.map(s => (
    `<YColumn Width="120" Decimals="${decimals}" Subcolumns="1"><Title>${xmlEsc(s.name)}</Title>${renderSubcolumn(s.values)}</YColumn>`
  )).join('\n    ');
  return [
    `<Table ID="${xmlEsc(tableId)}" XFormat="numbers" YFormat="replicates" Replicates="1" TableType="XY" EVFormat="AsteriskAfterNumber">`,
    `  <Title>${xmlEsc(title)}</Title>`,
    `  ${xCol}`,
    `  ${yCols}`,
    `</Table>`
  ].join('\n');
}

function buildForestLimitsTableXml(tableId, title, metricLabel, terms, estimates, uppers, lowers) {
  const rowTitles = `<RowTitlesColumn Width="160">${renderSubcolumn(terms)}</RowTitlesColumn>`;
  const yCol = [
    `<YColumn Width="140" Decimals="3" Subcolumns="3">`,
    `  <Title>${xmlEsc(metricLabel)}</Title>`,
    `  ${renderSubcolumn(estimates)}`,
    `  ${renderSubcolumn(uppers)}`,
    `  ${renderSubcolumn(lowers)}`,
    `</YColumn>`
  ].join('\n    ');
  return [
    `<Table ID="${xmlEsc(tableId)}" XFormat="none" YFormat="upper-lower-limits" TableType="Grouped" EVFormat="AsteriskAfterNumber">`,
    `  <Title>${xmlEsc(title)}</Title>`,
    `  ${rowTitles}`,
    `  ${yCol}`,
    `</Table>`
  ].join('\n');
}

export function prismFilenameFor(analysis) {
  const base = String(analysis?.name || 'clinsaber_analysis')
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 72) || 'clinsaber_analysis';
  const shortRun = String(analysis?.runId || analysis?.id || 'run').slice(0, 8);
  return `${base}_${shortRun}.pzfx`;
}

export function buildPrismPzfxForAnalysis(projectId, analysisId) {
  const analysis = owned('analysis', analysisId, projectId);
  const project = projectOf(projectId);
  const runDir = resolveAnalysisDiskDir(analysis, projectId);
  const cohortRows = readCsvRows(runDir, 'cohort.csv');
  const derivedRows = readCsvRows(runDir, 'derived.csv');
  const summaryRows = (analysis.rows && analysis.rows.length) ? analysis.rows : readCsvRows(runDir, 'summary.csv');
  const cols = Object.keys(cohortRows[0] || {}).filter(c => !ID_COL_RE.test(c));
  const numCols = cols.filter(c => isMostlyNumericColumn(cohortRows, c));
  const catCols = cols.filter(c => !numCols.includes(c));

  const tablesXml = [];

  if (analysis.type === 'survival' && cohortRows.length) {
    const timeCol = pickColumn(cols, [analysis.timeField, 'os_months', 'months', 'pfs_months', 'followup_months', 'time'], c => numCols.includes(c));
    const eventCol = pickColumn(cols, [analysis.eventField, 'os_event', 'event', 'dead', 'status']);
    const groupCol = pickColumn(cols, [analysis.groupField, 'group', 'idh_status', 'who_grade'], c => c !== timeCol && c !== eventCol);
    const subjects = [];
    const groupOrder = [];
    for (const row of cohortRows) {
      const t = extractNumeric(row[timeCol]);
      const ev = parseSurvivalEvent(row[eventCol]);
      if (t === null || t <= 0 || ev === null) continue;
      const g = (groupCol && cleanCategory(row[groupCol])) || 'Cohort';
      if (!groupOrder.includes(g)) groupOrder.push(g);
      subjects.push({ time: t, event: ev, group: g });
    }
    if (subjects.length) {
      tablesXml.push(buildSurvivalTableXml('Table0', analysis.name, timeCol, subjects, groupOrder));
    }
  } else if (['hypothesis_test', 'baseline'].includes(analysis.type) && cohortRows.length) {
    const respCol = pickColumn(cols, [analysis.fieldX, 'TMB_标准化数值', 'TMB值', 'calibrated_score', 'age', 'os_months', 'months'], c => numCols.includes(c));
    const groupCol = pickColumn(cols, [analysis.groupField, 'group', 'idh_status', 'who_grade'], c => c !== respCol);
    const map = new Map();
    for (const row of cohortRows) {
      const v = extractNumeric(row[respCol]);
      const g = groupCol ? cleanCategory(row[groupCol]) : 'Cohort';
      if (v === null || !g) continue;
      if (!map.has(g)) map.set(g, []);
      map.get(g).push(v);
    }
    if (map.size) {
      const series = [...map.entries()].map(([name, values]) => ({ name, values }));
      tablesXml.push(buildOneWayTableXml('Table0', `${analysis.name} (${respCol})`, series));
    }
  } else if (['boxplot', 'descriptive', 'histogram', 'density', 'ecdf'].includes(analysis.type) && cohortRows.length) {
    const respCol = pickColumn(cols, [analysis.fieldX, ...numCols]);
    const vals = cohortRows.map(r => extractNumeric(r[respCol])).filter(v => v !== null);
    if (vals.length) {
      tablesXml.push(buildOneWayTableXml('Table0', `${analysis.name} (${respCol})`, [{ name: respCol, values: vals }]));
    }
  } else if (analysis.type === 'contingency' && cohortRows.length) {
    const rowCol = pickColumn(cols, [analysis.fieldX, ...catCols]);
    const colCol = pickColumn(cols, [analysis.fieldY, ...catCols.filter(c => c !== rowCol)]);
    const rowLevels = [];
    const colLevels = [];
    const counts = new Map();
    for (const r of cohortRows) {
      const rv = cleanCategory(r[rowCol]);
      const cv = cleanCategory(r[colCol]);
      if (!rv || !cv) continue;
      if (!rowLevels.includes(rv)) rowLevels.push(rv);
      if (!colLevels.includes(cv)) colLevels.push(cv);
      const key = `${rv}\0${cv}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    if (rowLevels.length && colLevels.length) {
      const colSeries = colLevels.map(cl => ({
        name: cl,
        counts: rowLevels.map(rl => counts.get(`${rl}\0${cl}`) || 0)
      }));
      tablesXml.push(buildContingencyTableXml('Table0', `${rowCol} × ${colCol}`, rowLevels, colSeries));
    }
  } else if (analysis.type === 'roc_auc') {
    if (derivedRows.length && 'fpr' in (derivedRows[0] || {}) && 'sensitivity' in (derivedRows[0] || {})) {
      const xVals = derivedRows.map(r => extractNumeric(r.fpr) ?? 0);
      const yVals = derivedRows.map(r => extractNumeric(r.sensitivity) ?? 0);
      tablesXml.push(buildXYTableXml('Table0', `${analysis.name} · ROC Curve`, '1 - Specificity (FPR)', xVals, [{ name: 'Sensitivity (TPR)', values: yVals }], 4));
    }
    if (cohortRows.length) {
      const scoreCol = pickColumn(cols, [analysis.fieldX, 'TMB_标准化数值', 'calibrated_score', ...numCols]);
      const outCol = pickColumn(cols, [analysis.eventField, analysis.fieldY, 'event', 'os_event'], c => c !== scoreCol);
      const groups = new Map();
      for (const r of cohortRows) {
        const score = extractNumeric(r[scoreCol]);
        const outcome = cleanCategory(r[outCol]);
        if (score === null || !outcome) continue;
        if (!groups.has(outcome)) groups.set(outcome, []);
        groups.get(outcome).push(score);
      }
      if (groups.size >= 2) {
        const id = tablesXml.length ? 'Table1' : 'Table0';
        tablesXml.push(buildOneWayTableXml(id, `${scoreCol} by ${outCol} (Prism ROC Input)`, [...groups.entries()].map(([name, values]) => ({ name, values }))));
      }
    }
  } else if (['cox_forest', 'logistic_forest'].includes(analysis.type) && summaryRows.length) {
    const isCox = analysis.type === 'cox_forest';
    const rows = isCox ? summaryRows : (summaryRows.filter(r => r.Model === 'Multivariable').length ? summaryRows.filter(r => r.Model === 'Multivariable') : summaryRows);
    const terms = rows.map(r => String(r.Variable || r.Term || 'Term'));
    const est = rows.map(r => extractNumeric(isCox ? r.HR : r.OR));
    const hi = rows.map(r => extractNumeric(r.CI95_upper));
    const lo = rows.map(r => extractNumeric(r.CI95_lower));
    tablesXml.push(buildForestLimitsTableXml('Table0', analysis.name, isCox ? 'Hazard Ratio (95% CI)' : 'Odds Ratio (95% CI)', terms, est, hi, lo));
  } else if (['scatter', 'line', 'mixed_repeated'].includes(analysis.type) && cohortRows.length) {
    if (analysis.type === 'scatter') {
      const xCol = pickColumn(cols, [analysis.fieldX, ...numCols]);
      const yCol = pickColumn(cols, [analysis.fieldY, ...numCols.filter(c => c !== xCol)]);
      const pairs = cohortRows
        .map(r => [extractNumeric(r[xCol]), extractNumeric(r[yCol])])
        .filter(([vx, vy]) => vx !== null && vy !== null);
      if (pairs.length) {
        tablesXml.push(buildXYTableXml('Table0', `${xCol} vs ${yCol}`, xCol, pairs.map(p => p[0]), [{ name: yCol, values: pairs.map(p => p[1]) }], 3));
      }
    } else if (analysis.type === 'line') {
      const yCol = pickColumn(cols, [analysis.fieldX, ...numCols]);
      const vals = cohortRows.map(r => extractNumeric(r[yCol])).filter(v => v !== null);
      if (vals.length) {
        tablesXml.push(buildXYTableXml('Table0', analysis.name, 'Observation Index', vals.map((_, i) => i + 1), [{ name: yCol, values: vals }], 3));
      }
    } else if (derivedRows.length && 'y' in (derivedRows[0] || {})) {
      const obs = derivedRows.map(r => extractNumeric(r.y));
      const blup = derivedRows.map(r => extractNumeric(r.blup_fitted));
      tablesXml.push(buildXYTableXml('Table0', analysis.name, 'Observation', obs.map((_, i) => i + 1), [
        { name: 'Observed', values: obs },
        { name: 'BLUP Fitted', values: blup }
      ], 3));
    }
  }

  // Fallback for correlation_matrix, table1_sci, consort_flow, custom, or empty special cases
  if (!tablesXml.length) {
    if (derivedRows.length && analysis.type === 'correlation_matrix') {
      const dCols = Object.keys(derivedRows[0] || {}).filter(c => !ID_COL_RE.test(c));
      const series = dCols.map(c => ({ name: c, values: derivedRows.map(r => extractNumeric(r[c])) }));
      if (series.length) {
        tablesXml.push(buildOneWayTableXml('Table0', `${analysis.name} · Numeric Matrix`, series, 3));
      }
    } else if (numCols.length && cohortRows.length) {
      const groupCol = catCols.includes('group') ? 'group' : catCols[0];
      if (groupCol && numCols.length === 1) {
        const map = new Map();
        for (const r of cohortRows) {
          const g = cleanCategory(r[groupCol]) || 'Group';
          const v = extractNumeric(r[numCols[0]]);
          if (v === null) continue;
          if (!map.has(g)) map.set(g, []);
          map.get(g).push(v);
        }
        if (map.size) {
          tablesXml.push(buildOneWayTableXml('Table0', analysis.name, [...map.entries()].map(([name, values]) => ({ name, values }))));
        }
      }
      if (!tablesXml.length) {
        const series = numCols.slice(0, 12).map(c => ({
          name: c,
          values: cohortRows.map(r => extractNumeric(r[c]))
        }));
        tablesXml.push(buildOneWayTableXml('Table0', analysis.name, series, 3));
      }
    } else if (summaryRows.length) {
      const sCols = Object.keys(summaryRows[0] || {});
      const labelCol = sCols[0] || 'Item';
      const numericSummaryCols = sCols.slice(1).filter(c => summaryRows.some(r => extractNumeric(r[c]) !== null));
      if (numericSummaryCols.length) {
        const rowLabels = summaryRows.map((r, idx) => String(r[labelCol] ?? `Row ${idx + 1}`));
        const colSeries = numericSummaryCols.map(c => ({
          name: c,
          counts: summaryRows.map(r => extractNumeric(r[c]) ?? 0)
        }));
        tablesXml.push(buildContingencyTableXml('Table0', analysis.name, rowLabels, colSeries));
      }
    }
  }

  if (!tablesXml.length) {
    tablesXml.push(buildOneWayTableXml('Table0', analysis.name, [{ name: 'N', values: [analysis.n || 0] }], 0));
  }

  const tableRefs = tablesXml.map((_, idx) => `<Ref ID="Table${idx}"${idx === 0 ? ' Selected="1"' : ''}/>`).join('\n    ');
  const nowIso = new Date().toISOString();
  const notes = [
    `Exported from ClinSaber Workstation`,
    `Project: ${project.name}`,
    `Analysis: ${analysis.name} (${analysis.type})`,
    `R Snapshot: #${String(analysis.runId || analysis.id).slice(0, 8)} · Data v${analysis.sourceVersion} · Included N = ${analysis.n}`,
    analysis.filterSummary ? `Cohort Filter: ${analysis.filterSummary}` : '',
    analysis.pValue != null ? `Primary P-value: ${analysis.pValue}` : '',
    analysis.stale ? `WARNING: Upstream cohort changed after this snapshot was computed.` : ''
  ].filter(Boolean).join('\n');

  const xml = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<GraphPadPrismFile xmlns="http://graphpad.com/prism/Prism.htm" PrismXMLVersion="5.00">`,
    `  <Created>`,
    `    <OriginalVersion CreatedByProgram="GraphPad Prism" CreatedByVersion="9.0.0.0" Login="ClinSaber" DateTime="${xmlEsc(nowIso)}"/>`,
    `  </Created>`,
    `  <InfoSequence>`,
    `    <Ref ID="Info0" Selected="1"/>`,
    `  </InfoSequence>`,
    `  <Info ID="Info0">`,
    `    <Title>${xmlEsc('ClinSaber Provenance · ' + analysis.name)}</Title>`,
    `    <Notes>${xmlEsc(notes)}</Notes>`,
    `    <Constant><Name>Project</Name><Value>${xmlEsc(project.name)}</Value></Constant>`,
    `    <Constant><Name>Analysis ID</Name><Value>${xmlEsc(analysis.id)}</Value></Constant>`,
    `    <Constant><Name>R Snapshot RunId</Name><Value>${xmlEsc(analysis.runId || analysis.id)}</Value></Constant>`,
    `    <Constant><Name>Source Table</Name><Value>${xmlEsc(analysis.tableName || analysis.tableId)}</Value></Constant>`,
    `    <Constant><Name>Cohort Data Version</Name><Value>${xmlEsc('v' + analysis.sourceVersion)}</Value></Constant>`,
    `    <Constant><Name>Included Units (N)</Name><Value>${xmlEsc(analysis.n)}</Value></Constant>`,
    `  </Info>`,
    `  <TableSequence>`,
    `    ${tableRefs}`,
    `  </TableSequence>`,
    `  ${tablesXml.join('\n  ')}`,
    `</GraphPadPrismFile>`,
    ``
  ].join('\n');

  return {
    filename: prismFilenameFor(analysis),
    xml
  };
}
