import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-v5-test-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999'; // Zero-Docker SQLite mode

const store = await import('../server/store.mjs');
const { createDataTable, updateRow } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable, sourceDataset, projectDataset } = await import('../server/projects.mjs');
const { callTool } = await import('../server/tools.mjs');
const { cleanAndAuditDataset, precipitateDataset, materializeAnalysisTable, computeSixLibraryGraph } = await import('../server/pipeline.mjs');
const { runPlugin } = await import('../server/plugins.mjs');
const { runSkill } = await import('../server/skills.mjs');
const { extractHtmlTables } = await import('../server/browser.mjs');
const { executeR, runAnalysis, synchronizeAnalyses } = await import('../server/analysis.mjs');
const { exportManuscriptByFormat } = await import('../server/documents-suite.mjs');
const { dispatchResearchMail } = await import('../server/mailer.mjs');
const { getGitHistory, recordSourceAndLinkedTablesCommit, restoreGitCommit } = await import('../server/vcs.mjs');

test('R recomputation versions the same result table and preserves manually edited results', async () => {
  const proj = createProject({ name: '合成数据重算' });
  const input = await precipitateDataset({
    projectId: proj.id, name: '合成输入', stage: 'raw',
    fields: ['case_id', 'age'],
    rows: [{ case_id: 'S1', age: 27 }, { case_id: 'S2', age: 33 }, { case_id: 'S3', age: 39 }]
  });
  const options = {
    projectId: proj.id, tableId: input.projectTable.id, type: 'descriptive', name: '年龄汇总', fieldX: 'age'
  };
  const a = await runAnalysis({ ...options, autoSync: true }, 'human');
  const table = await materializeAnalysisTable(proj.id, a.id);
  const sameName = await runAnalysis({ ...options, autoSync: false }, 'human');
  const second = await materializeAnalysisTable(proj.id, sameName.id);
  assert.notEqual(second.source.id, table.source.id);
  assert.notEqual(second.projectTable.id, table.projectTable.id);

  const before = await sourceDataset(table.source.id);
  const beforeGit = await getGitHistory('table', table.projectTable.id, proj.id);
  await updateRow(1, { age: 42 }, { tableId: input.source.tableId });
  await synchronizeAnalyses();
  const updated = store.get('analysis', a.id);
  assert.notEqual(updated.runId, a.runId);
  assert.equal(updated.precipitatedTables[0].tableId, table.projectTable.id);
  assert.equal(updated.precipitatedTables[0].runId, updated.runId);
  const reflected = await sourceDataset(table.source.id);
  assert.notDeepEqual(reflected.rows, before.rows);
  assert.equal(reflected.lineageMeta.originRunId, updated.runId);
  assert.ok((await getGitHistory('table', table.projectTable.id, proj.id)).commitCount > beforeGit.commitCount);

  const first = reflected.fields[0].name;
  await updateRow(reflected.rows[0].id, { [first]: '医生备注' }, { tableId: reflected.tableId, expectedVersion: reflected.version });
  await recordSourceAndLinkedTablesCommit(table.source.id, { projectId: proj.id });
  await updateRow(1, { age: 48 }, { tableId: input.source.tableId });
  await synchronizeAnalyses();
  const guarded = store.get('analysis', a.id);
  assert.equal(guarded.precipitatedTables[0].syncIssue, 'edited');
  assert.equal(guarded.precipitatedTables[0].runId, updated.runId);
  assert.equal((await sourceDataset(table.source.id)).rows[0][first], '医生备注');
  const refreshed = await materializeAnalysisTable(proj.id, a.id);
  assert.equal(refreshed.projectTable.id, table.projectTable.id);
  assert.equal(store.get('analysis', a.id).precipitatedTables[0].runId, guarded.runId);

  const currentTable = store.get('project_table', input.projectTable.id);
  store.put('project_table', currentTable.id, { ...currentTable, filter: { ...currentTable.filter, minAge: 18 } });
  await synchronizeAnalyses();
  const afterFilter = store.get('analysis', a.id);
  assert.notEqual(afterFilter.runId, guarded.runId);
  assert.equal(afterFilter.sourceFingerprint, guarded.sourceFingerprint);
  assert.equal(afterFilter.precipitatedTables[0].runId, afterFilter.runId);
  await restoreGitCommit('table', table.projectTable.id, { projectId: proj.id, sha: beforeGit.headSha });
  const restored = await sourceDataset(table.source.id);
  assert.equal(restored.lineageMeta.originRunId, a.runId);
  assert.deepEqual(restored.rows, before.rows);
});

test('figure review versions its findings and replots with the same cohort and statistical results', async () => {
  const project = createProject({ name: '合成图表重绘' });
  const data = await precipitateDataset({
    projectId: project.id, name: '合成患者单位', stage: 'raw', fields: ['patient_id', 'group', 'TMB_标准化数值'],
    rows: [1, 2, 4, 25, 6, 7, 9, 11].map((value, i) => ({
      patient_id: 'unit-' + i, group: i < 4 ? '随访甲组' : '随访乙组', TMB_标准化数值: value
    }))
  });
  const first = await runAnalysis({
    projectId: project.id, tableId: data.projectTable.id, type: 'hypothesis_test',
    fieldX: 'TMB_标准化数值', groupField: 'group', name: '中文组间比较'
  });
  const reviewArgs = { skill_id: 'builtin:statistical-figure-review', analysis_id: first.id };
  const review = await callTool('skill_run', reviewArgs, project.id);
  assert.equal(review.runId, first.runId);
  assert.ok(review.checks.some(check => check.status === 'pass' && check.evidence.includes('4 / 4')));
  assert.ok(review.checks.some(check => check.check === '实际可读性' && check.status === 'review'));
  const revised = await callTool('skill_run', {
    ...reviewArgs, mode: 'replot', language: 'en', title: 'TMB distribution in the follow-up cohort',
    x_label: 'Treatment arm', y_label: 'TMB', unit: 'mut/Mb'
  }, project.id);
  const second = store.get('analysis', first.id);
  assert.notEqual(second.runId, first.runId);
  assert.equal(second.sourceFingerprint, first.sourceFingerprint);
  assert.equal(second.pValue, first.pValue);
  assert.deepEqual(second.rows, first.rows);
  assert.equal(second.figureOptions.xLabel, 'Treatment arm');
  assert.equal(revised.auditTableId, review.auditTableId);
  const saved = await projectDataset(project.id, revised.auditTableId);
  assert.equal(saved.stage, 'derived');
  assert.equal(saved.lineageMeta.originRunId, second.runId);
  assert.ok((await getGitHistory('table', revised.auditTableId, project.id)).commitCount >= 2);
  const png = readFileSync(path.join(store.dataDir, 'analyses', second.runId, 'figure.png'));
  assert.equal(png.readUInt32BE(16), 2280);
});

test('portable Windows SVG renders different Chinese characters as distinct glyphs', {
  skip: process.platform !== 'win32' || !existsSync(path.join(process.env.WINDIR || 'C:/Windows', 'Fonts', 'msyh.ttc'))
}, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'clinsaber-plot-glyphs-'));
  await executeR('clinsaber_svg("figure.svg"); plot.new(); text(0.5, 0.5, "肿瘤突变负荷"); dev.off()\n', dir);
  const svg = readFileSync(path.join(dir, 'figure.svg'), 'utf8');
  const glyphs = [...svg.matchAll(/<use\b[^>]*href="#([^"]+)"/g)].map(match => match[1]);
  assert.equal(glyphs.length, 6);
  assert.equal(new Set(glyphs).size, 6);
});

test('proactive data precipitation detects repeated patient specimens, extracts embedded clinical numbers, and rolls up independent patient units', async () => {
  const proj = createProject({ name: '多标本伪重复审计课题' });
  const rawFields = ['姓名', '病理号', '年龄', '性别', '致病性变异（DNA）', '能否入组IDH突变DMMR队列', '能否入组POLE队列', '甲基化谱报告'];
  const rawRows = [
    { '姓名': '患者甲', '病理号': 'P24-01A', '年龄': 34, '性别': '男', '致病性变异（DNA）': 'IDH1 p.R132H 41.2%; MSH2 c.942+3A>T; 28.4 muts/Mb; MSI-H', '能否入组IDH突变DMMR队列': '是', '能否入组POLE队列': '否', '甲基化谱报告': 'PMMRDIA' },
    { '姓名': '患者甲', '病理号': 'P24-01B', '年龄': 35, '性别': '男', '致病性变异（DNA）': 'IDH1 p.R132H 44.8%; MSH2 c.942+3A>T; 35.6 muts/Mb; MSI-H', '能否入组IDH突变DMMR队列': '是', '能否入组POLE队列': '否', '甲基化谱报告': 'PMMRDIA' },
    { '姓名': '患者乙', '病理号': 'P24-02', '年龄': 54, '性别': '女', '致病性变异（DNA）': 'POLE p.P286H 21.6%; 262.7个突变/Mb; MSI-H', '能否入组IDH突变DMMR队列': '否', '能否入组POLE队列': '是', '甲基化谱报告': 'pHGG RTK1' },
    { '姓名': '患者丙', '病理号': 'P24-03', '年龄': 49, '性别': '男', '致病性变异（DNA）': 'IDH1 p.R132H 38.0%; MLH1 mut; 19.5 muts/Mb', '能否入组IDH突变DMMR队列': '是', '能否入组POLE队列': '否', '甲基化谱报告': 'NA' },
    { '姓名': '患者丁', '病理号': 'P24-04', '年龄': 62, '性别': '女', '致病性变异（DNA）': 'POLE p.V411L 30.1%; 188.4 muts/Mb', '能否入组IDH突变DMMR队列': '否', '能否入组POLE队列': '是', '甲基化谱报告': 'GBM' },
    { '姓名': '患者戊', '病理号': 'P24-05', '年龄': 41, '性别': '男', '致病性变异（DNA）': 'MSH6 p.F1088Sfs*2; 14.2 muts/Mb', '能否入组IDH突变DMMR队列': '否', '能否入组POLE队列': '否', '甲基化谱报告': 'NA' },
    { '姓名': '患者己', '病理号': 'P24-06', '年龄': 29, '性别': '女', '致病性变异（DNA）': 'IDH1 p.R132H 45.0%; MSH6 mut; 24.8 muts/Mb', '能否入组IDH突变DMMR队列': '是', '能否入组POLE队列': '否', '甲基化谱报告': 'PMMRDIA' },
    { '姓名': '患者庚', '病理号': 'P24-07', '年龄': 58, '性别': '男', '致病性变异（DNA）': 'POLE p.P286R 29.0%; 310.5 muts/Mb', '能否入组IDH突变DMMR队列': '否', '能否入组POLE队列': '是', '甲基化谱报告': 'GBM' }
  ];

  const tid = await createDataTable('多标本测试原始表', rawFields, rawRows);
  const src = saveSource({ name: '多标本MSI队列', tableId: tid, visibility: 'private', readOnly: false, privacyMode: 'full', stage: 'raw' });
  const pTbl = await linkTable(proj.id, { name: '多标本MSI队列', sourceId: src.id });

  const audit = await cleanAndAuditDataset(proj.id, { tableId: pTbl.id, patientKeyField: '姓名', persistIntermediate: true });
  assert.equal(audit.experimentalUnit.totalRows, 8);
  assert.equal(audit.experimentalUnit.uniqueUnits, 7);
  assert.equal(audit.experimentalUnit.hasRepeatedUnits, true);
  assert.equal(audit.precipitatedTables.length, 2);

  const specEntry = audit.precipitatedTables.find(t => t.role === 'specimen_cleaned');
  const patEntry = audit.precipitatedTables.find(t => t.role === 'patient_deduplicated');
  assert.ok(specEntry && patEntry);
  assert.equal(specEntry.rowCount, 8);
  assert.equal(patEntry.rowCount, 7); // 7 independent patients!

  const patDataset = await sourceDataset(patEntry.sourceId);
  assert.equal(patDataset.stage, 'intermediate');
  const patJia = patDataset.rows.find(r => r['姓名'] === '患者甲');
  assert.equal(patJia['标本记录数'], 2);
  assert.equal(patJia['TMB_标准化数值'], 35.6);

  await assert.rejects(callTool('analysis_run', {
    table_id: patEntry.projectTableId, type: 'hypothesis_test', field_x: '性别', group_field: '性别'
  }, proj.id), /两者必须不同/);

  await assert.rejects(callTool('analysis_run', {
    table_id: specEntry.projectTableId,
    type: 'hypothesis_test',
    field_x: 'TMB_标准化数值',
    group_field: '能否入组POLE队列'
  }, proj.id), /存在重复标本/);

  // Run advanced R statistical presets on deduplicated patient table + specimen LMM
  const hyp = await callTool('analysis_run', {
    table_id: patEntry.projectTableId,
    type: 'hypothesis_test',
    field_x: 'TMB_标准化数值',
    group_field: '能否入组POLE队列',
    persist_intermediate: true
  }, proj.id);
  assert.equal(hyp.status, 'complete');
  assert.ok(hyp.rows.some(r => String(r.Effect_Size).includes("Hedges' g")));
  const nonparametric = hyp.rows.find(row => row.Method.startsWith('Mann-Whitney'));
  assert.equal(nonparametric.Effect_Size, 'Rank-biserial r = -1.000 (Hoeffding 95% CI [-1.000, 0.568])');
  assert.ok(hyp.precipitatedSummaryTable?.projectTableId);

  const roc = await callTool('analysis_run', {
    table_id: patEntry.projectTableId,
    type: 'roc_auc',
    field_x: 'TMB_标准化数值',
    event_field: '能否入组POLE队列'
  }, proj.id);
  assert.equal(roc.status, 'complete');
  assert.ok(Number(roc.rows[0].AUC) >= 0.9);

  const logit = await callTool('analysis_run', {
    table_id: patEntry.projectTableId,
    type: 'logistic_forest',
    event_field: '能否入组IDH突变DMMR队列'
  }, proj.id);
  assert.equal(logit.status, 'complete');
  assert.ok(logit.hasDerivedCsv);
  const derivedMat = await materializeAnalysisTable(proj.id, logit.id, { which: 'derived' });
  assert.equal(derivedMat.stage, 'intermediate');

  const corr = await callTool('analysis_run', {
    table_id: patEntry.projectTableId,
    type: 'correlation_matrix'
  }, proj.id);
  assert.equal(corr.status, 'complete');
  assert.ok('FDR_BH_Q' in corr.rows[0]);

  const lmm = await callTool('analysis_run', {
    table_id: specEntry.projectTableId,
    type: 'mixed_repeated',
    field_x: 'TMB_标准化数值',
    group_field: '能否入组IDH突变DMMR队列'
  }, proj.id);
  assert.equal(lmm.status, 'complete');
  assert.equal(lmm.rows[0].N_Obs, 8);
  assert.equal(lmm.rows[0].N_Units, 7);
  assert.ok(existsSync(path.join(store.dataDir, 'analyses', lmm.runId, 'figure.svg')));

  await updateRow(1, { '年龄': 36 }, { tableId: tid });
  assert.ok((await projectDataset(proj.id, patEntry.projectTableId)).upstreamStale);
  await assert.rejects(runAnalysis({
    projectId: proj.id, tableId: patEntry.projectTableId, type: 'correlation_matrix'
  }), /中间表已过期/);
  const recleaned = await cleanAndAuditDataset(proj.id, { tableId: pTbl.id, patientKeyField: '姓名', persistIntermediate: true });
  assert.equal(recleaned.precipitatedTables.find(t => t.role === 'patient_deduplicated').projectTableId, patEntry.projectTableId);
  assert.equal((await projectDataset(proj.id, patEntry.projectTableId)).upstreamStale, false);
});

test('patient rollups require resolved identifiers and preserve missing and negative measurements', async () => {
  const project = createProject({ name: 'Patient-unit quality regression' });
  const input = await precipitateDataset({
    projectId: project.id, stage: 'raw', name: 'Synthetic specimens',
    fields: ['patient_id', 'specimen_id', 'rural_registry', 'age', 'change', 'included'],
    rows: [
      { patient_id: 'P1', specimen_id: 'S1', rural_registry: 'P1', age: null, change: '-4分', included: false },
      { patient_id: 'P1', specimen_id: 'S2', rural_registry: 'P1', age: 40, change: '-2分', included: false },
      { patient_id: null, specimen_id: 'S3', rural_registry: 'P2', age: null, change: null, included: true },
      { patient_id: null, specimen_id: 'S4', rural_registry: 'P3', age: 50, change: '-5分', included: true },
      { patient_id: null, specimen_id: 'S5', rural_registry: 'P3', age: null, change: '-3分', included: false }
    ]
  });
  const tableId = input.projectTable.id;
  const audit = await cleanAndAuditDataset(project.id, { tableId, alwaysRollupPatient: true });
  assert.equal(audit.experimentalUnit.uniqueUnits, 1);
  assert.equal(audit.experimentalUnit.unidentifiedRows, 3);
  assert.deepEqual(audit.precipitatedTables.map(table => table.role), ['specimen_cleaned']);
  const specimens = await sourceDataset(audit.precipitatedTables[0].sourceId);
  assert.ok(!specimens.rows.find(row => row.specimen_id === 'S3')['患者独立单元ID']);
  await assert.rejects(runAnalysis({ projectId: project.id, tableId, type: 'baseline' }), /缺少患者标识/);

  const confirmed = await cleanAndAuditDataset(project.id, { tableId, patientKeyField: 'rural_registry' });
  const result = confirmed.precipitatedTables.find(table => table.role === 'patient_deduplicated');
  const patients = await sourceDataset(result.sourceId);
  const p1 = patients.rows.find(row => row['患者独立单元ID'] === 'P1');
  const p2 = patients.rows.find(row => row['患者独立单元ID'] === 'P2');
  const p3 = patients.rows.find(row => row['患者独立单元ID'] === 'P3');
  assert.equal(p1.age, 40);
  assert.equal(p1['change_数值'], -2);
  assert.equal(p1.included, false);
  assert.equal(p2.age ?? null, null);
  assert.equal(p2['change_数值'] ?? null, null);
  assert.ok(!p3.included);
  assert.equal(patients.count, 3);
});

test('Schema-only cleanup extracts explicit TMB and VAF from notes without returning patient details', async () => {
  const project = createProject({ name: '备注抽取隐私回归' });
  const raw = await precipitateDataset({
    projectId: project.id, name: '合成标本', stage: 'raw', privacyMode: 'schema_only',
    fields: ['patient_id', '标本编号', 'notes'],
    rows: [
      { patient_id: 'fixture-one', 标本编号: 'private-specimen-a', notes: 'private-note-a TMB=15 muts/Mb; VAF 33％; unrelated 70%' },
      { patient_id: 'fixture-one', 标本编号: 'private-specimen-b', notes: 'private-note-b TMB: 21; VAF: 34%' },
      { patient_id: 'fixture-two', 标本编号: 'private-specimen-c', notes: 'private-note-c TMB: 12; VAF=37%' }
    ]
  });
  const report = await callTool('data_clean_and_precipitate', { table_id: raw.projectTable.id }, project.id);
  assert.equal(report.privacyProtected, true);
  assert.equal(report.experimentalUnit.uniqueUnits, 2);
  assert.equal(report.experimentalUnit.repeatedUnitCount, 1);
  assert.equal('repeatedUnits' in report.experimentalUnit, false);
  assert.doesNotMatch(JSON.stringify(report), /fixture-one|private-note/);
  const cleaned = report.precipitatedTables.find(table => table.role === 'specimen_cleaned');
  assert.deepEqual(report.extractedNumericColumns.map(column => [column.derivedField, column.parsedCount]), [
    ['TMB_标准化数值', 3], ['最高突变丰度VAF_pct', 3]
  ]);
  const local = await sourceDataset(cleaned.sourceId);
  assert.equal(local.rows[0]['最高突变丰度VAF_pct'], 33);
  assert.equal(local.rows[1]['TMB_标准化数值'], 21);
  assert.equal((await callTool('data_read', { table_id: cleaned.projectTableId }, project.id)).rows.length, 0);
});

test('protected Table 1 excludes specimen identifiers from analysis reads, document exports, and email attachments', async () => {
  const project = createProject({ name: '统计摘要隐私回归' });
  const raw = await precipitateDataset({
    projectId: project.id, name: '匿名统计输入', stage: 'raw', privacyMode: 'schema_only',
    fields: ['patient_id', 'specimen_id', 'group', 'age'],
    rows: [31, 43, 48, 50, 55, 61].map((age, index) => ({
      patient_id: 'f-' + index, specimen_id: 'synthetic-private-' + index, group: index < 3 ? 'A' : 'B', age
    }))
  });
  const report = await callTool('analysis_run', { type: 'table1_sci', table_id: raw.projectTable.id, group_field: 'group' }, project.id);
  assert.ok(report.rows.some(row => row.Variable === 'Sample Size (N)'));
  assert.doesNotMatch(JSON.stringify(report.rows), /specimen_id|synthetic-private/);
  const safeMail = await dispatchResearchMail(project.id, {
    mode: 'eml', attachments: [{ kind: 'table', id: report.precipitatedSummaryTable.projectTableId }]
  });
  assert.equal(safeMail.deliveryMode, 'eml_package');
  const previous = store.get('analysis', report.id);
  const legacyRows = [{ Variable: 'specimen_id: synthetic-private-0' }, ...previous.rows];
  store.put('analysis', previous.id, { ...previous, rows: legacyRows });
  const modelRead = await callTool('analysis_read', { analysis_id: report.id }, project.id);
  assert.doesNotMatch(JSON.stringify(modelRead.rows), /specimen_id|synthetic-private/);

  const doc = store.put('document', 'protected-table1-report', {
    projectId: project.id, title: '旧版统计表报告', content: { type: 'doc', content: [] },
    analysisIds: [previous.id], citationIds: []
  });
  for (const format of ['docx', 'pptx', 'html', 'md', 'txt']) {
    const { buffer } = await exportManuscriptByFormat(doc.id, format);
    let text = buffer.toString('utf8');
    if (format === 'docx' || format === 'pptx') {
      const zip = await JSZip.loadAsync(buffer);
      const parts = Object.keys(zip.files);
      assert.ok(!parts.some(name => /\/media\/.*\.png$/i.test(name)), format);
      text = (await Promise.all(parts.filter(name => name.endsWith('.xml')).map(name => zip.file(name).async('string')))).join('\n');
    }
    assert.match(text, /Sample Size \(N\)/, format);
    assert.doesNotMatch(text, /specimen_id|synthetic-private/, format);
  }

  const legacySummary = await precipitateDataset({
    projectId: project.id, name: '旧版派生统计表', stage: 'derived', rows: legacyRows,
    fields: Object.keys(previous.rows[0]), parentSourceId: raw.source.id, originArea: 'analysis',
    originKind: 'analysis', originId: previous.id, transform: 'summary'
  });
  const blocked = await dispatchResearchMail(project.id, {
    mode: 'eml', attachments: [{ kind: 'analysis', id: previous.id }, { kind: 'table', id: legacySummary.projectTable.id }]
  });
  assert.equal(blocked.blockedByPrivacyGate, true);
  assert.deepEqual(blocked.privacy.warnings.map(warning => warning.kind), ['analysis', 'table']);
});

test('six-library plugins, verifier writeback, HTML table extraction, and Nature stats audit skill connect all 6 libraries', async () => {
  const proj = createProject({ name: '六库全贯通验证项目' });
  const rawRes = await precipitateDataset({
    projectId: proj.id,
    name: '测试原始分子队列',
    stage: 'raw',
    fields: ['case_id', 'age', 'idh_status', 'codel_1p19q', 'cdkn2a_del', 'who_grade', 'os_months', 'os_event'],
    rows: [
      { case_id: 'K1', age: 36, idh_status: 'IDH-mutant', codel_1p19q: 'Non-codel', cdkn2a_del: 'HomDel', who_grade: 'WHO 3级', os_months: 19, os_event: true },
      { case_id: 'K2', age: 42, idh_status: 'IDH-mutant', codel_1p19q: 'Non-codel', cdkn2a_del: 'Intact', who_grade: 'WHO 2级', os_months: 52, os_event: false },
      { case_id: 'K3', age: 58, idh_status: 'IDH-wildtype', codel_1p19q: 'Non-codel', cdkn2a_del: 'HomDel', who_grade: 'WHO 4级', os_months: 12, os_event: true },
      { case_id: 'K4', age: 61, idh_status: 'IDH-wildtype', codel_1p19q: 'Non-codel', cdkn2a_del: 'Intact', who_grade: 'WHO 4级', os_months: 14, os_event: true },
      { case_id: 'K5', age: 33, idh_status: 'IDH-mutant', codel_1p19q: 'Codel', cdkn2a_del: 'Intact', who_grade: 'WHO 2级', os_months: 70, os_event: false },
      { case_id: 'K6', age: 47, idh_status: 'IDH-mutant', codel_1p19q: 'Non-codel', cdkn2a_del: 'HomDel', who_grade: 'WHO 4级', os_months: 24, os_event: true }
    ]
  });

  // Evidence Verifier Plugin (`literature` + `tools` -> `data` + `document`)
  const verPlug = await runPlugin(proj.id, 'plugin:evidence-verifier-sync', { tableId: rawRes.projectTable.id });
  assert.ok(verPlug.precipitatedTable.projectTableId);
  assert.ok(verPlug.documentId);
  const verified = await projectDataset(proj.id, verPlug.precipitatedTable.projectTableId);
  assert.deepEqual(verified.rows.map(row => row.case_id), ['K1', 'K2', 'K3', 'K4', 'K5', 'K6']);
  assert.ok(verified.rows.every(row => row.核验总体裁定 && row.核验总体裁定 !== '未核验'));
  assert.equal(store.get('source', verPlug.precipitatedTable.sourceId).stage, 'intermediate');

  // Document table & DOI harvester (`document` -> `data` + `literature`)
  await callTool('document_create', {
    title: '外部协作补充文稿',
    text: '参考研究 DOI: 10.1093/neuonc/noab106\n\n| 标志物 | 阳性率 |\n|---|---|\n| IDH1 | 65% |\n| POLE | 12% |'
  }, proj.id);
  const harv = await runPlugin(proj.id, 'plugin:document-asset-harvester', {});
  assert.ok(harv.harvestedTables.length >= 1);
  assert.ok(harv.linkedPaperCount >= 1);

  // Browser HTML table parser
  const htmlTables = extractHtmlTables('<table><caption>Trial Summary</caption><tr><th>Arm</th><th>ORR</th></tr><tr><td>Nivo+Ipi</td><td>38%</td></tr></table>');
  assert.equal(htmlTables.length, 1);
  assert.equal(htmlTables[0].rows[0].ORR, '38%');

  // Nature manuscript statistical reporting audit skill
  const auditSkill = await runSkill(proj.id, 'builtin:manuscript-stats-audit', { tableId: rawRes.projectTable.id });
  assert.ok(auditSkill.documentId);

  const graph = computeSixLibraryGraph(proj.id);
  assert.equal(graph.nodes.length, 6);
  assert.ok(graph.connectedBridgeCount >= 4);
});
