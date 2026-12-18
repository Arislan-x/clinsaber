import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-stats-correctness-'));
process.env.CLINSABER_DATA_DIR = tempDir;
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const store = await import('../server/store.mjs');
const { createDataTable, importRows } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable, sourceDataset, safeSummaryRows } = await import('../server/projects.mjs');
const { cleanAndAuditDataset, precipitateDataset } = await import('../server/pipeline.mjs');
const { runAnalysis } = await import('../server/analysis.mjs');
const { formatAnalysisSummary } = await import('../server/domain.mjs');
const { registerOrUpdateSparkFromAnalysis, listResearchSparks, reevaluateDormantSparks } = await import('../server/sparks.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('A1 & A2: Monte Carlo Fisher uses a deterministic table-content seed with B/seed reported; 2x2 uses explicit Fisher label', async () => {
  const proj = createProject({ name: 'Fisher 确定性与标签测试' });

  // 3x3 sparse contingency table (expected counts < 5 -> Monte Carlo Fisher)
  const sparseRows = [
    { patient_id: 'P1', arm: 'A', grade: 'G1' },
    { patient_id: 'P2', arm: 'A', grade: 'G1' },
    { patient_id: 'P3', arm: 'A', grade: 'G2' },
    { patient_id: 'P4', arm: 'B', grade: 'G2' },
    { patient_id: 'P5', arm: 'B', grade: 'G3' },
    { patient_id: 'P6', arm: 'B', grade: 'G1' },
    { patient_id: 'P7', arm: 'C', grade: 'G3' },
    { patient_id: 'P8', arm: 'C', grade: 'G3' },
    { patient_id: 'P9', arm: 'C', grade: 'G2' }
  ];
  const sparse = await precipitateDataset({
    projectId: proj.id, name: '稀疏列联表', stage: 'raw',
    fields: ['patient_id', 'arm', 'grade'], rows: sparseRows
  });

  const mc1 = await runAnalysis({ projectId: proj.id, tableId: sparse.projectTable.id, type: 'contingency', fieldX: 'arm', fieldY: 'grade' });
  const mc2 = await runAnalysis({ projectId: proj.id, tableId: sparse.projectTable.id, type: 'contingency', fieldX: 'arm', fieldY: 'grade' });
  assert.equal(mc1.pValue, mc2.pValue, 'Monte Carlo Fisher p-value must be reproducible across runs');
  assert.match(String(mc1.rows[0].test_method), /B=\d+/, 'Monte Carlo method label must include B');
  assert.match(String(mc1.rows[0].test_method), /seed=\d+/, 'Monte Carlo method label must include seed');

  // Table 1 with 3x3 sparse categorical variable
  const t1a = await runAnalysis({ projectId: proj.id, tableId: sparse.projectTable.id, type: 'table1_sci', groupField: 'arm' });
  const t1b = await runAnalysis({ projectId: proj.id, tableId: sparse.projectTable.id, type: 'table1_sci', groupField: 'arm' });
  const gradeRowA = t1a.rows.find(r => /(?:grade|病理分级):/.test(String(r.Variable)) && r.Test_Method);
  const gradeRowB = t1b.rows.find(r => /(?:grade|病理分级):/.test(String(r.Variable)) && r.Test_Method);
  assert.ok(gradeRowA && gradeRowB);
  assert.equal(gradeRowA.P_value, gradeRowB.P_value, 'Table 1 MC Fisher must be deterministic');
  assert.match(String(gradeRowA.Test_Method), /B=\d+.*seed=\d+/);

  // 2x2 table with expected counts >= 5 -> still Fisher, clear label
  const rows2x2 = [];
  for (let i = 0; i < 12; i++) rows2x2.push({ patient_id: `A${i}`, arm: 'A', resp: i < 8 ? 'Yes' : 'No' });
  for (let i = 0; i < 12; i++) rows2x2.push({ patient_id: `B${i}`, arm: 'B', resp: i < 4 ? 'Yes' : 'No' });
  const ds2x2 = await precipitateDataset({
    projectId: proj.id, name: '2x2 列联表', stage: 'raw',
    fields: ['patient_id', 'arm', 'resp'], rows: rows2x2
  });
  const res2x2 = await runAnalysis({ projectId: proj.id, tableId: ds2x2.projectTable.id, type: 'contingency', fieldX: 'arm', fieldY: 'resp' });
  assert.equal(res2x2.rows[0].test_method, 'Fisher exact test (2x2)');
});

test('A3: KM survival reports not-reached median as NA (never follow-up median) and reports excluded invalid rows without silent censoring', async () => {
  const proj = createProject({ name: '生存中位数与排除行测试' });
  const rows = [
    // Group A: 5 valid rows, only 1 event -> KM median is NOT reached
    { patient_id: 'S1', arm: 'LowRisk', os_months: 10, os_event: '是' },
    { patient_id: 'S2', arm: 'LowRisk', os_months: 18, os_event: '否' },
    { patient_id: 'S3', arm: 'LowRisk', os_months: 24, os_event: '否' },
    { patient_id: 'S4', arm: 'LowRisk', os_months: 30, os_event: '否' },
    { patient_id: 'S5', arm: 'LowRisk', os_months: 36, os_event: '否' },
    // Group B: 5 valid rows, 4 events -> KM median IS reached
    { patient_id: 'S6', arm: 'HighRisk', os_months: 4, os_event: 'dead' },
    { patient_id: 'S7', arm: 'HighRisk', os_months: 8, os_event: 'dead' },
    { patient_id: 'S8', arm: 'HighRisk', os_months: 12, os_event: 'dead' },
    { patient_id: 'S9', arm: 'HighRisk', os_months: 16, os_event: 'dead' },
    { patient_id: 'S10', arm: 'HighRisk', os_months: 20, os_event: 'alive' },
    // Excluded rows: non-positive time + unrecognized event label
    { patient_id: 'S11', arm: 'LowRisk', os_months: 0, os_event: '否' },
    { patient_id: 'S12', arm: 'HighRisk', os_months: 15, os_event: '待复核_unknown' }
  ];
  const ds = await precipitateDataset({
    projectId: proj.id, name: 'KM 测试队列', stage: 'raw',
    fields: ['patient_id', 'arm', 'os_months', 'os_event'], rows
  });

  const km = await runAnalysis({
    projectId: proj.id, tableId: ds.projectTable.id, type: 'survival',
    groupField: 'arm', timeField: 'os_months', eventField: 'os_event'
  });

  const lowRow = km.rows.find(r => r.group === 'LowRisk');
  const highRow = km.rows.find(r => r.group === 'HighRisk');
  assert.ok(lowRow && highRow);
  // Excluded rows must NOT be silently censored into N
  assert.equal(lowRow.N, 5, 'non-positive time row must be excluded');
  assert.equal(highRow.N, 5, 'unrecognized event label row must be excluded, not silently censored');
  assert.equal(lowRow.excluded_invalid_time, 1);
  assert.equal(lowRow.excluded_invalid_event, 1);
  assert.equal(lowRow.excluded_total, 2);
  // KM median not reached must NOT report median follow-up (24)
  assert.notEqual(Number(lowRow.median_survival), 24, 'not-reached KM median must not fall back to observed follow-up median');
  assert.match(String(lowRow.median_survival), /未达到|NA|NR/i);
  assert.equal(lowRow.time_median, 24);
  assert.equal(Number(highRow.median_survival), 12);
  assert.match(km.output, /excluded/i);
});

test('A4: pvalue semantics, correlation BH-FDR q, formatAnalysisSummary labels, and honest hypothesis_test Holm_Adjusted_P', async () => {
  const proj = createProject({ name: 'P 值语义与 Holm 列测试' });
  const rows = [
    { patient_id: 'C1', grp3: 'G1', x1: 10, x2: 20, x3: 100, outcome: '是' },
    { patient_id: 'C2', grp3: 'G1', x1: 12, x2: 23, x3: 95, outcome: '是' },
    { patient_id: 'C3', grp3: 'G1', x1: 14, x2: 27, x3: 90, outcome: '是' },
    { patient_id: 'C4', grp3: 'G2', x1: 20, x2: 39, x3: 80, outcome: '否' },
    { patient_id: 'C5', grp3: 'G2', x1: 22, x2: 43, x3: 75, outcome: '否' },
    { patient_id: 'C6', grp3: 'G2', x1: 25, x2: 49, x3: 70, outcome: '否' },
    { patient_id: 'C7', grp3: 'G3', x1: 35, x2: 71, x3: 40, outcome: '否' },
    { patient_id: 'C8', grp3: 'G3', x1: 38, x2: 75, x3: 35, outcome: '否' },
    { patient_id: 'C9', grp3: 'G3', x1: 42, x2: 83, x3: 30, outcome: '否' }
  ];
  const ds = await precipitateDataset({
    projectId: proj.id, name: '多指标队列', stage: 'raw',
    fields: ['patient_id', 'grp3', 'x1', 'x2', 'x3', 'outcome'], rows
  });

  // 1. Table 1 summary must say "N 项检验中最小的未校正 P"
  const t1 = await runAnalysis({ projectId: proj.id, tableId: ds.projectTable.id, type: 'table1_sci', groupField: 'grp3' });
  const t1Zh = formatAnalysisSummary(t1, 'zh-CN');
  const t1En = formatAnalysisSummary(t1, 'en-US');
  assert.doesNotMatch(t1Zh, /组间检验 P/);
  assert.match(t1Zh, /项检验中最小的未校正 P/);
  assert.match(t1En, /min unadjusted P/i);

  // 2. Correlation matrix pvalue must be min BH-FDR q, not raw Spearman P
  const corr = await runAnalysis({ projectId: proj.id, tableId: ds.projectTable.id, type: 'correlation_matrix' });
  const minQ = Math.min(...corr.rows.map(r => Number(r.FDR_BH_Q)).filter(Number.isFinite));
  assert.ok(Math.abs(corr.pValue - minQ) < 1e-6, `Expected correlation pValue (${corr.pValue}) to equal min FDR_BH_Q (${minQ})`);
  assert.match(formatAnalysisSummary(corr, 'zh-CN'), /BH-FDR q/);
  assert.match(formatAnalysisSummary(corr, 'en-US'), /BH-FDR q/i);

  // 3. Logistic summary must label min unadjusted P across terms
  const logit = await runAnalysis({ projectId: proj.id, tableId: ds.projectTable.id, type: 'logistic_forest', eventField: 'outcome' });
  assert.doesNotMatch(formatAnalysisSummary(logit, 'zh-CN'), /组间检验 P/);
  assert.match(formatAnalysisSummary(logit, 'zh-CN'), /项检验中最小的未校正 P/);

  // 4. hypothesis_test with 3 groups: Omnibus row must NOT put Welch ANOVA P inside Holm_Adjusted_P
  const hyp3 = await runAnalysis({ projectId: proj.id, tableId: ds.projectTable.id, type: 'hypothesis_test', fieldX: 'x1', groupField: 'grp3' });
  const omni = hyp3.rows.find(r => String(r.Comparison).startsWith('Omnibus'));
  const posthoc = hyp3.rows.filter(r => String(r.Method).includes('Post-hoc'));
  assert.ok(omni && posthoc.length === 3);
  assert.ok('Holm_Adjusted_P' in omni, 'Holm_Adjusted_P column must be preserved');
  assert.ok(omni.Holm_Adjusted_P === 'NA' || omni.Holm_Adjusted_P === '' || omni.Holm_Adjusted_P === null, 'Omnibus row must not disguise Welch ANOVA P as Holm_Adjusted_P');
  assert.match(String(omni.P_Adjustment_Basis), /Welch ANOVA/i);
  assert.ok(posthoc.every(r => Number.isFinite(Number(r.Holm_Adjusted_P))));
  assert.equal(safeSummaryRows(hyp3.rows).length, hyp3.rows.length, 'hypothesis_test 3-group summary columns must not collide with sensitiveNamePattern');

  // 5. hypothesis_test with 2 groups: Holm_Adjusted_P must not silently copy raw P without noting unadjusted
  const hyp2 = await runAnalysis({ projectId: proj.id, tableId: ds.projectTable.id, type: 'hypothesis_test', fieldX: 'x1', groupField: 'outcome' });
  assert.ok(hyp2.rows.every(r => r.Holm_Adjusted_P === 'NA' || r.Holm_Adjusted_P === '' || r.Holm_Adjusted_P === null));
  assert.ok(hyp2.rows.every(r => /unadjusted|single/i.test(String(r.P_Adjustment_Basis))));
  assert.equal(safeSummaryRows(hyp2.rows).length, hyp2.rows.length, 'hypothesis_test 2-group summary columns must not collide with sensitiveNamePattern');
});

test('A5: sparks awaken on normal manual rerun, reject sensitive field names, use exploratory wording + retestCount + retestMethod', async () => {
  const proj = createProject({ name: 'Spark 唤醒与诚实文案测试' });
  const rawTid = await createDataTable('Spark Raw DB', ['patient_id', 'group', 'score', 'os_months', 'os_event', 'notes'], [
    { patient_id: 'P1', group: 'A', score: 10, os_months: 12, os_event: true, notes: 'x' },
    { patient_id: 'P2', group: 'A', score: 12, os_months: 14, os_event: false, notes: 'x' },
    { patient_id: 'P3', group: 'A', score: 15, os_months: 16, os_event: false, notes: 'x' },
    { patient_id: 'P4', group: 'A', score: 18, os_months: 18, os_event: false, notes: 'x' },
    { patient_id: 'P5', group: 'B', score: 14, os_months: 10, os_event: true, notes: 'x' },
    { patient_id: 'P6', group: 'B', score: 16, os_months: 13, os_event: false, notes: 'x' },
    { patient_id: 'P7', group: 'B', score: 19, os_months: 15, os_event: false, notes: 'x' },
    { patient_id: 'P8', group: 'B', score: 21, os_months: 17, os_event: false, notes: 'x' }
  ]);
  const src = saveSource({ name: 'Spark Source', tableId: rawTid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'Spark Table', sourceId: src.id });

  // 1. Sensitive field names must NEVER be stored in sparks
  const blocked = registerOrUpdateSparkFromAnalysis({
    id: 'fake-sens', projectId: proj.id, sourceId: src.id, tableId: tbl.id,
    type: 'hypothesis_test', fieldX: 'score', groupField: 'notes', n: 8, pValue: 0.3, filter: {}
  }, 'ai', { watchSpark: true });
  assert.equal(blocked, null, 'Sparks must never persist sensitive field names');

  // 2. Register dormant spark at N=8, P=0.25
  const initial = registerOrUpdateSparkFromAnalysis({
    id: 'run-1', projectId: proj.id, sourceId: src.id, tableId: tbl.id,
    type: 'hypothesis_test', fieldX: 'score', groupField: 'group', name: 'Score vs Group', n: 8, pValue: 0.25, filter: {}
  }, 'ai');
  assert.ok(initial);
  assert.equal(initial.status, 'dormant_accumulating');
  assert.equal(initial.retestCount, 1);

  // 3. Normal manual rerun (watchSpark NOT set!) at N=20, P=0.004 MUST reach awakening branch!
  const awakened = registerOrUpdateSparkFromAnalysis({
    id: 'run-2', projectId: proj.id, sourceId: src.id, tableId: tbl.id,
    type: 'hypothesis_test', fieldX: 'score', groupField: 'group', name: 'Score vs Group', n: 20, pValue: 0.004, filter: {}
  }, 'human');
  assert.ok(awakened, 'Normal rerun on an existing dormant spark must not return early');
  assert.equal(awakened.status, 'awakened_resonated');
  assert.equal(awakened.retestCount, 2);
  assert.ok(awakened.retestMethod, 'retestMethod must be populated');
  assert.doesNotMatch(awakened.awakeningNoticeEn, /stable difference emerging/i);
  assert.match(awakened.awakeningNotice, /探索性/);
  assert.match(awakened.awakeningNotice, /未对重复观测/);
  assert.match(awakened.awakeningNotice, /2 次/);
  assert.match(awakened.awakeningNoticeEn, /preliminary.*exploratory/i);

  // 4. Cox spark background re-evaluation reports log-rank retestMethod
  const coxSpark = registerOrUpdateSparkFromAnalysis({
    id: 'cox-1', projectId: proj.id, sourceId: src.id, tableId: tbl.id,
    type: 'cox_forest', timeField: 'os_months', eventField: 'os_event', groupField: 'group', name: 'Cox Signal', n: 8, pValue: 0.4, filter: {}
  }, 'ai');
  assert.ok(coxSpark);
  const moreRows = [];
  for (let i = 9; i <= 20; i++) {
    const isA = i % 2 === 1;
    moreRows.push({
      patient_id: `P${i}`, group: isA ? 'A' : 'B', score: isA ? 10 : 30,
      os_months: isA ? 30 + i : 3 + (i % 3), os_event: isA ? false : true, notes: 'x'
    });
  }
  await importRows(moreRows, rawTid);
  await reevaluateDormantSparks({ sourceId: src.id, projectId: proj.id });
  const updatedCox = listResearchSparks(proj.id).find(s => s.id === coxSpark.id);
  assert.ok(updatedCox.retestCount >= 2);
  assert.match(String(updatedCox.retestMethod), /log-rank/i);
});

test('A6 & A7: patient rollup records per-column rules & text conflicts in metadata/audit; numeric regex does not exclude idh_* columns', async () => {
  const proj = createProject({ name: 'Rollup 规则与 idh 正则测试' });
  const raw = await precipitateDataset({
    projectId: proj.id, name: 'IDH 与冲突测试表', stage: 'raw',
    fields: ['patient_id', '病案号', 'idh_status', 'idh1_vaf', 'age', 'active_flag', 'diagnosis_note'],
    rows: [
      { patient_id: 'PT1', 病案号: '2026001', idh_status: 'IDH-mutant', idh1_vaf: '41.2%', age: 40, active_flag: true, diagnosis_note: 'Grade 2' },
      { patient_id: 'PT1', 病案号: '2026001', idh_status: 'IDH-mutant', idh1_vaf: '46.8%', age: 42, active_flag: false, diagnosis_note: 'Grade 3' },
      { patient_id: 'PT2', 病案号: '2026002', idh_status: 'IDH-wildtype', idh1_vaf: '0.0%', age: 58, active_flag: true, diagnosis_note: 'Grade 4' },
      { patient_id: 'PT3', 病案号: '2026003', idh_status: 'IDH-mutant', idh1_vaf: '35.0%', age: 36, active_flag: true, diagnosis_note: 'Grade 2' }
    ]
  });

  const audit = await cleanAndAuditDataset(proj.id, { tableId: raw.projectTable.id, persistIntermediate: true });

  // A7: idh1_vaf must NOT be skipped by the ID regex; patient_id and 病案号 MUST still be skipped
  assert.ok(audit.extractedNumericColumns.some(c => c.field === 'idh1_vaf' && c.derivedField === 'idh1_vaf_数值'), 'idh1_vaf must not be excluded by overly broad /id/ regex');
  assert.ok(!audit.extractedNumericColumns.some(c => c.field === '病案号' || c.field === 'patient_id'), 'real ID columns must remain excluded');

  // A6: rollup rules in intermediate table metadata + conflict count in audit return value (values unchanged)
  assert.ok(audit.patientRollupAudit, 'cleanAndAuditDataset must return patientRollupAudit');
  assert.equal(audit.patientRollupAudit.textConflictPatientCount, 1);
  assert.equal(audit.patientRollupAudit.textConflictsByColumn.diagnosis_note, 1);
  assert.equal(audit.patientRollupAudit.booleanConflictPatientCount, 1);

  const patRef = audit.precipitatedTables.find(t => t.role === 'patient_deduplicated');
  assert.ok(patRef);
  const patDs = await sourceDataset(patRef.sourceId);
  const rules = patDs.lineageMeta?.rollupMeta?.rulesByColumn;
  assert.ok(rules, 'intermediate patient table lineageMeta must include rollupMeta.rulesByColumn');
  assert.equal(rules.age, 'first_non_missing');
  assert.equal(rules.idh1_vaf_数值, 'max');
  assert.equal(rules.diagnosis_note, 'distinct_join_pipe');
  assert.equal(rules.active_flag, 'consensus_exact_else_null');
  // Underlying rolled-up values remain unchanged
  const pt1 = patDs.rows.find(r => r.patient_id === 'PT1');
  assert.equal(pt1.diagnosis_note, 'Grade 2 | Grade 3');
  assert.equal(pt1.age, 40);
  assert.equal(pt1.idh1_vaf_数值, 46.8);
});
