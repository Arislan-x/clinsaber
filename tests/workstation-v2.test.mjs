import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-v2-test-'));
const store = await import('../server/store.mjs');
const {
  createProject, ensureProjectRoots, selectCohort, describeFilter, summarizeDatasetPrivacy,
  relatePapers, linkPaper
} = await import('../server/projects.mjs');
const { catalogAction, catalogState, createTool } = await import('../server/catalog.mjs');
const { addPaper, addPaperClaim, appendAnalysis, syncDocumentAnalysis } = await import('../server/domain.mjs');
const { executeR } = await import('../server/analysis.mjs');
const { extractFileText, saveProjectPolicy, resolveCheckpoint, feedbackLogs } = await import('../server/checkpoints.mjs');
const { callTool } = await import('../server/tools.mjs');
const { routeWorkspace } = await import('../server/workspace.mjs');

test('builtin specialist tools cannot be deleted via catalogAction or AI catalog_edit', async () => {
  const p = createProject({ name: '神经病理测试课题' });
  const state = catalogState();
  const tools = state.areas.tools.find(g => g.id === p.id).items;
  assert.deepEqual(tools.map(t => t.toolKey).sort(), ['compiler', 'dicom', 'igv', 'r', 'verifier', 'wsi']);
  assert.ok(tools.every(t => t.builtin === true));

  const verifierTool = tools.find(t => t.toolKey === 'verifier');
  assert.ok(verifierTool);
  assert.throws(
    () => catalogAction({ action: 'archive', kind: 'tool', id: verifierTool.id, projectId: p.id }),
    /内置核心工具不可删除/
  );
  await assert.rejects(
    () => callTool('catalog_edit', { action: 'archive', kind: 'tool', id: verifierTool.id }, p.id),
    /内置核心工具不可删除/
  );
});

test('legacy imaging demos are retired while existing external tools remain available', async () => {
  const project = createProject({ name: '合成影像工具测试' });
  const calculatorId = `${project.id}:tool:dicom`;
  const calculator = store.get('tool_asset', calculatorId);
  store.put('tool_asset', calculatorId, { ...calculator, name: '肿瘤影像疗效计算台', description: '旧版自动分级描述' });
  for (const key of ['slides']) {
    store.put('tool_asset', `${project.id}:tool:${key}`, { projectId: project.id, toolKey: key, builtin: true, name: key });
  }
  const external = createTool(project.id, { name: 'OHIF External', url: 'https://ohif.org/' });

  ensureProjectRoots(project);
  const catalog = catalogState().areas.tools.find(group => group.id === project.id).items;
  const state = await routeWorkspace({
    u: new URL(`http://localhost/api/workspace/${project.id}/state`),
    method: 'GET',
    json: (_response, value) => value
  });
  for (const tools of [catalog, state.tools]) {
    assert.ok(!tools.some(tool => ['slides'].includes(tool.toolKey)));
    assert.ok(tools.some(tool => tool.toolKey === 'igv' && tool.builtin));
    assert.ok(tools.some(tool => tool.id === external.id && !tool.builtin));
    assert.equal(tools.find(tool => tool.id === calculatorId).name, 'DICOM 医学影像 PACS 阅片与定量台');
  }
  assert.match(state.tools.find(tool => tool.id === calculatorId).description, /同一病灶的双径乘积/);

  await assert.rejects(
    () => routeWorkspace({
      u: new URL(`http://localhost/api/workspace/${project.id}/tools/bench-writeback`),
      method: 'POST',
      body: () => assert.fail('Retired demo writeback must reject before reading the payload')
    }),
    { status: 410 }
  );
});

test('dynamic multi-field cohort filter rules work on arbitrary clinical and molecular columns', () => {
  const rows = [
    { id: 1, case_id: 'G1', idh_status: 'IDH-mutant', calibrated_score: 0.95, os_months: 48 },
    { id: 2, case_id: 'G2', idh_status: 'IDH-mutant', calibrated_score: 0.72, os_months: 30 },
    { id: 3, case_id: 'G3', idh_status: 'IDH-wildtype', calibrated_score: 0.96, os_months: 14 }
  ];
  const filter = {
    group: 'all',
    minAge: 0,
    includedOnly: false,
    rules: [
      { field: 'idh_status', op: 'eq', value: 'IDH-mutant' },
      { field: 'calibrated_score', op: 'gte', value: 0.9 }
    ]
  };
  const matched = selectCohort(rows, filter);
  assert.deepEqual(matched.map(r => r.id), [1]);
  assert.match(describeFilter(filter, [{ name: 'idh_status', label: 'IDH 状态' }, { name: 'calibrated_score', label: '校准分值' }]), /IDH 状态 = IDH-mutant · 校准分值 ≥ 0.9/);
});

test('private database schema_only mode redacts raw patient rows and free-text notes from AI payload', () => {
  const summary = summarizeDatasetPrivacy({
    count: 2,
    version: 3,
    sourceId: 'demo-cases',
    visibility: 'private',
    readOnly: false,
    fields: [
      { id: 1, name: 'patient_id', label: '病例编号', type: 'text' },
      { id: 2, name: 'age', label: '年龄', type: 'number' },
      { id: 3, name: 'idh_status', label: 'IDH 状态', type: 'text' },
      { id: 4, name: 'notes', label: '备注', type: 'text' }
    ],
    rows: [
      { id: 1, patient_id: 'SECRET-PAT-001', age: 40, idh_status: 'IDH-mutant', notes: '真实姓名张三电话1380000' },
      { id: 2, patient_id: 'SECRET-PAT-002', age: 60, idh_status: 'IDH-wildtype', notes: '真实姓名李四住院号9988' }
    ]
  });
  assert.equal(summary.privacyProtected, true);
  assert.equal(summary.rows.length, 0);
  const serialized = JSON.stringify(summary);
  assert.ok(!serialized.includes('SECRET-PAT-001'));
  assert.ok(!serialized.includes('张三'));
  // Small-n (n=2 < 5) suppresses individual means and singleton categorical counts
  assert.equal(summary.fieldSummaries.find(f => f.name === 'age').suppressed, true);
  assert.equal(summary.fieldSummaries.find(f => f.name === 'age').mean, undefined);
  assert.equal(summary.fieldSummaries.find(f => f.name === 'idh_status').suppressed, true);
  assert.equal(summary.fieldSummaries.find(f => f.name === 'idh_status').levels, undefined);
  // Larger cohort (n=10, 5 per group) exposes safe aggregate mean and group counts without exposing min/max
  const bigger = summarizeDatasetPrivacy({
    count: 10,
    version: 3,
    sourceId: 'demo-cases',
    visibility: 'private',
    readOnly: false,
    fields: [
      { id: 1, name: 'patient_id', label: '病例编号', type: 'text' },
      { id: 2, name: 'age', label: '年龄', type: 'number' },
      { id: 3, name: 'idh_status', label: 'IDH 状态', type: 'text' }
    ],
    rows: Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      patient_id: `SECRET-PAT-${i}`,
      age: i < 5 ? 40 : 60,
      idh_status: i < 5 ? 'IDH-mutant' : 'IDH-wildtype'
    }))
  });
  assert.equal(bigger.fieldSummaries.find(f => f.name === 'age').mean, 50);
  assert.equal(bigger.fieldSummaries.find(f => f.name === 'idh_status').levels.length, 2);
});

test('clinician checkpoint mode intercepts AI writes, logs Why-Not on rejection, and executes on approval', async () => {
  const p = createProject({ name: '核验拦截课题' });
  const doc = await callTool('document_create', { title: '核验测试稿', text: '初始段落' }, p.id);
  saveProjectPolicy(p.id, { checkpointMode: true });

  const intercepted = await callTool('document_append', { id: doc.id, text: 'AI 拟新增结论段', expected_version: doc.version }, p.id, { sessionId: 'cp-session' });
  assert.equal(intercepted.checkpointPending, true);
  assert.ok(!JSON.stringify(store.get('document', doc.id).content).includes('AI 拟新增结论段'));

  const rejected = await resolveCheckpoint(p.id, intercepted.checkpointId, { decision: 'reject', reason: '纳入病例尚未剔除失访，暂不写入结论' }, callTool);
  assert.equal(rejected.status, 'rejected');
  assert.equal(feedbackLogs(p.id)[0].reason, '纳入病例尚未剔除失访，暂不写入结论');
  assert.ok(!JSON.stringify(store.get('document', doc.id).content).includes('AI 拟新增结论段'));

  const second = await callTool('document_append', { id: doc.id, text: '经核验后的严谨结论', expected_version: doc.version }, p.id);
  const approved = await resolveCheckpoint(p.id, second.checkpointId, { decision: 'approve', reason: '核验无误，同意写入' }, callTool);
  assert.equal(approved.status, 'approved');
  assert.match(JSON.stringify(store.get('document', doc.id).content), /经核验后的严谨结论/);

  // Project-scoped history must NOT be empty on non-default projects!
  const projHistory = store.history(p.id);
  assert.ok(projHistory.length >= 3);
});

test('explicit evidence claims, typed graph edges, and DOCX/MD file_read work for AI and clinician', async () => {
  const p = createProject({ name: '证据网络课题' });
  const p1 = addPaper({ title: 'Paper A', authors: 'Author A', year: 2021, journal: 'Neuro-Oncology', doi: '10.1000/a', evidenceTier: 'in_use' });
  const p2 = addPaper({ title: 'Paper B', authors: 'Author B', year: 2025, journal: 'Acta Neuropathol', doi: '10.1000/b', evidenceTier: 'exploratory' });
  linkPaper(p.id, { paperId: p1.id });
  linkPaper(p.id, { paperId: p2.id });

  const withClaim = addPaperClaim(p2.id, { statement: '灰区甲基化分值需正交 CNV 验证', status: 'exploratory', polarity: 'conditional', domain: '质量控制' });
  assert.equal(withClaim.claims.length, 1);
  assert.equal(withClaim.claims[0].status, 'exploratory');

  const edge = relatePapers(p2.id, p1.id, { type: 'conditional_on', note: '限定低纯度样本条件' });
  assert.equal(edge.type, 'conditional_on');

  const blobDir = path.join(store.dataDir, 'documents');
  mkdirSync(blobDir, { recursive: true });
  const zip = new JSZip();
  zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>CDKN2A/B 纯合缺失判读标准</w:t></w:r></w:p></w:body></w:document>');
  const docxBuf = await zip.generateAsync({ type: 'nodebuffer' });
  writeFileSync(path.join(blobDir, 'file-docx-1'), docxBuf);
  store.put('document_file', 'file-docx-1', { projectId: p.id, folderId: null, title: 'protocol.docx', format: 'docx', size: docxBuf.length }, { projectId: p.id });

  const extracted = await extractFileText(p.id, 'file-docx-1');
  assert.match(extracted.text, /CDKN2A\/B 纯合缺失判读标准/);
});

test('manuscript tracks analysis runId snapshot and updates summary prose when synced after R recomputation', async () => {
  const p = createProject({ name: '溯源重算课题' });
  const doc = await callTool('document_create', { title: '论文初稿', text: '前言' }, p.id);
  const runDir1 = path.join(store.dataDir, 'analyses', 'run-1');
  const runDir2 = path.join(store.dataDir, 'analyses', 'run-2');
  mkdirSync(runDir1, { recursive: true }); mkdirSync(runDir2, { recursive: true });
  await executeR('write.csv(data.frame(group="A",N=94),"summary.csv",row.names=FALSE)', runDir1);

  store.put('analysis', 'ana-1', {
    projectId: p.id,
    name: '生存队列分析',
    tableId: 'tbl-1',
    tableName: '随访表',
    type: 'survival',
    status: 'complete',
    sourceVersion: 1,
    sourceFingerprint: 'fp-1',
    filterSummary: '年龄 ≥ 18',
    n: 94,
    pValue: 0.012,
    rows: [{ group: 'A', N: 94 }],
    runId: 'run-1',
    code: '# R v1'
  }, { projectId: p.id });

  const afterInsert = appendAnalysis(doc.id, 'ana-1', 'human');
  assert.equal(afterInsert.analysisLinks['ana-1'].runId, 'run-1');
  assert.equal(afterInsert.analysisLinks['ana-1'].n, 94);
  assert.match(JSON.stringify(afterInsert.content), /纳入 94 条记录/);

  // Simulate background autoSync updating the analysis to N=58 with run-2 (matching current data version)
  store.put('analysis', 'ana-1', {
    ...store.get('analysis', 'ana-1'),
    sourceVersion: 1,
    sourceFingerprint: 'fp-2',
    filterSummary: '年龄 ≥ 45',
    n: 58,
    pValue: 0.0034,
    rows: [{ group: 'A', N: 58 }],
    runId: 'run-2'
  }, { projectId: p.id });

  // Manuscript snapshot still points to run-1 until clinician syncs!
  assert.notEqual(store.get('document', doc.id).analysisLinks['ana-1'].runId, 'run-2');

  const synced = await syncDocumentAnalysis(p.id, doc.id, 'ana-1', 'human');
  assert.equal(synced.analysisLinks['ana-1'].runId, 'run-2');
  assert.equal(synced.analysisLinks['ana-1'].n, 58);
  assert.match(JSON.stringify(synced.content), /纳入 58 条记录/);
  assert.ok(!JSON.stringify(synced.content).includes('纳入 94 条记录'));
});
