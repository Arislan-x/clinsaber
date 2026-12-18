import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-prose-verify-'));

const store = await import('../server/store.mjs');
const { createProject, saveSource, linkTable } = await import('../server/projects.mjs');
const { createDataTable } = await import('../server/baserow.mjs');
const { runAnalysis } = await import('../server/analysis.mjs');
const { appendAnalysis, insertCitation, saveDocument } = await import('../server/domain.mjs');
const { markdownToTiptapDoc, tiptapDocToMarkdown, extractTablesFromTiptapDoc } = await import('../server/markdown.mjs');
const { bilingualSyncDocument, verifyDocumentProseWithLineage, exportManuscriptByFormat } = await import('../server/documents-suite.mjs');
const { callTool, buildAcriManifest } = await import('../server/tools.mjs');

test('ACRI manifest exposes read-only document_verify_prose tool', () => {
  const manifest = buildAcriManifest();
  const found = manifest.tools.find(t => t.name === 'document_verify_prose');
  assert.ok(found, 'document_verify_prose must be registered in ACRI manifest');
  assert.equal(manifest.tools.length, manifest.toolCount);
});

test('LLM + R lineage prose verifier separates manual vs auto zones, screens schema_only PHI, and exports zero boundary markers', async t => {
  const proj = createProject({ name: '正文血缘核验专项测试' });
  const rows = [
    { patient_id: 'MRN-2026-9001', patient_name: '张伟强', group: 'A_常规观察组', pfs_months: 20.1, clinical_note: '病理号：PATH-88321；首诊纳入' },
    { patient_id: 'MRN-2026-9002', patient_name: '李秀芳', group: 'A_常规观察组', pfs_months: 20.2, clinical_note: '首诊基线达标' },
    { patient_id: 'MRN-2026-9003', patient_name: '王建国', group: 'A_常规观察组', pfs_months: 20.1, clinical_note: '首诊基线达标' },
    { patient_id: 'MRN-2026-9004', patient_name: '赵敏华', group: 'A_常规观察组', pfs_months: 20.2, clinical_note: '首诊基线达标' },
    { patient_id: 'MRN-2026-9005', patient_name: '孙志远', group: 'A_常规观察组', pfs_months: 20.15, clinical_note: '首诊基线达标' },
    { patient_id: 'MRN-2026-9006', patient_name: '周海燕', group: 'B_立体放疗组', pfs_months: 22.7, clinical_note: '首诊基线达标' },
    { patient_id: 'MRN-2026-9007', patient_name: '吴明轩', group: 'B_立体放疗组', pfs_months: 22.8, clinical_note: '首诊基线达标' },
    { patient_id: 'MRN-2026-9008', patient_name: '郑晓彤', group: 'B_立体放疗组', pfs_months: 22.7, clinical_note: '首诊基线达标' },
    { patient_id: 'MRN-2026-9009', patient_name: '冯国栋', group: 'B_立体放疗组', pfs_months: 22.8, clinical_note: '首诊基线达标' },
    { patient_id: 'MRN-2026-9010', patient_name: '陈思远', group: 'B_立体放疗组', pfs_months: 22.75, clinical_note: '首诊基线达标' }
  ];
  const tableId = await createDataTable('脑膜瘤随访队列', ['patient_id', 'patient_name', 'group', 'pfs_months', 'clinical_note'], rows);
  const src = saveSource({
    name: '脑膜瘤随访受保护源表',
    tableId,
    privacyMode: 'schema_only',
    accessMode: 'read_write',
    stage: 'intermediate'
  });
  const projTable = linkTable(proj.id, { sourceId: src.id, name: '首诊达标独立患者队列' });

  const analysis = await runAnalysis({
    type: 'hypothesis_test',
    name: '组间无进展生存期汇总 (R 4.6.2)',
    projectId: proj.id,
    tableId: projTable.id,
    fieldX: 'pfs_months',
    groupField: 'group',
    autoSync: true
  }, 'human');
  assert.equal(analysis.status, 'complete');

  let doc = store.put('document', 'doc-verify-1', {
    projectId: proj.id,
    title: '脑膜瘤术后立体定向放疗阶段报告',
    content: markdownToTiptapDoc([
      '## 阶段队列结果',
      '本研究共纳入 10 位独立患者（代表病例张伟强 MRN-2026-9001，PATH-88321）。其中 A_常规观察组平均无进展生存期为 19.40 个月，B_立体放疗组平均无进展生存期为 21.20 个月，组间差值为 +1.80 个月。',
      '',
      '| 治疗分组 | 纳入独立患者数 | 平均无进展生存期 (月) |',
      '| --- | --- | --- |',
      '| A_常规观察组 | 5 | 19.40 |',
      '| B_立体放疗组 | 5 | 21.20 |'
    ].join('\n')),
    analysisIds: [],
    analysisLinks: {},
    citationIds: []
  });

  // Link R analysis (which appends heading + 【统计快照 · ...】 anchor paragraph)
  doc = appendAnalysis(doc.id, analysis.id, 'human', doc.version);

  // 1) Test deterministic fallback when no LLM provider is configured
  store.put('settings', 'provider', { baseUrl: '', model: '', apiKey: '', wireApi: 'responses', requiresApiKey: true });
  const fallbackStale = await verifyDocumentProseWithLineage(proj.id, doc.id);
  assert.equal(fallbackStale.mode, 'structural_lineage_only');
  assert.equal(fallbackStale.verdict, 'MISMATCH_FOUND', 'deterministic fallback must flag stale v0 decimals missing updated R means (20.15 / 22.75)');
  assert.ok(fallbackStale.autoAnchorCount >= 1, 'must detect in-editor auto snapshot anchor nodes');
  assert.ok(fallbackStale.issues.some(i => i.lineageTruth.includes('20.15') || i.lineageTruth.includes('22.75')));

  // 2) Test LLM + R lineage verification with strict schema_only PHI screening
  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8999/v1',
    model: 'lineage-auditor-llm',
    wireApi: 'responses',
    requiresApiKey: false
  });

  let capturedPayload = null;
  let llmCalls = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!String(url).includes('127.0.0.1:8999')) {
      throw new TypeError('offline in unit test');
    }
    assert.ok(String(url).endsWith('/responses'));
    llmCalls += 1;
    const body = JSON.parse(options.body);
    capturedPayload = JSON.parse(body.input[1].content);
    return Response.json({
      output_text: JSON.stringify({
        verdict: 'MISMATCH_FOUND',
        summary: '上半部分人工自由正文及手写三线表仍停留在旧均值（19.40 / 21.20），与最新 R 4.6.2 血缘真值（20.15 / 22.75）不一致。',
        issues: [
          {
            severity: 'error',
            category: 'number_drift',
            proseQuote: 'A_常规观察组平均无进展生存期为 19.40 个月，B_立体放疗组平均无进展生存期为 21.20 个月',
            lineageTruth: '组间无进展生存期汇总 (R 4.6.2) (v1)：A_常规观察组均值 20.15，B_立体放疗组均值 22.75，差值 +2.60',
            suggestion: '请将上半部分自由正文与手写三线表中的 19.40、21.20 及 +1.80 更新为 20.15、22.75 及 +2.60。'
          }
        ]
      })
    });
  });

  const llmRes = await callTool('document_verify_prose', { document_id: doc.id }, proj.id);
  assert.equal(llmCalls, 1);
  assert.ok(capturedPayload, 'LLM payload must be captured');

  // Verify manual/auto boundary split: auto-synced snapshot paragraph must NOT be sent as manualProse
  assert.ok(!capturedPayload.manualProse.includes('【统计快照 · '), 'auto snapshot anchor must be excluded from manualProse');

  // Verify zero PHI leakage under schema_only
  const serializedOutbound = JSON.stringify(capturedPayload);
  assert.ok(!serializedOutbound.includes('张伟强'), 'patient name must never leak to LLM');
  assert.ok(!serializedOutbound.includes('MRN-2026-9001'), 'patient MRN must never leak to LLM');
  assert.ok(!serializedOutbound.includes('PATH-88321'), 'pathology accession in notes must never leak to LLM');
  assert.match(capturedPayload.manualProse, /\[已屏蔽\]/);

  // Verify structured R lineage ground truth was passed cleanly
  assert.equal(capturedPayload.lineageGroundTruth.length, 1);
  assert.equal(capturedPayload.lineageGroundTruth[0].sampleSizeN, 10);
  const gtSerialized = JSON.stringify(capturedPayload.lineageGroundTruth[0].summaryRows);
  assert.match(gtSerialized, /20\.15/);
  assert.match(gtSerialized, /22\.75/);

  assert.equal(llmRes.mode, 'llm_plus_lineage');
  assert.equal(llmRes.verdict, 'MISMATCH_FOUND');
  assert.equal(llmRes.privacyProtected, true);
  assert.equal(llmRes.issues.length, 1);

  // 3) Once clinician updates the upper manual prose & table to 20.15 and 22.75, deterministic check passes CONSISTENT
  store.put('settings', 'provider', { baseUrl: '', model: '', apiKey: '', wireApi: 'responses', requiresApiKey: true });
  const updatedDoc = saveDocument(doc.id, {
    content: markdownToTiptapDoc([
      '## 阶段队列结果',
      '本研究共纳入 10 位独立患者。其中 A_常规观察组平均无进展生存期为 20.15 个月，B_立体放疗组平均无进展生存期为 22.75 个月，组间差值为 +2.60 个月。',
      '',
      '| 治疗分组 | 纳入独立患者数 | 平均无进展生存期 (月) |',
      '| --- | --- | --- |',
      '| A_常规观察组 | 5 | 20.15 |',
      '| B_立体放疗组 | 5 | 22.75 |',
      '',
      `## ${analysis.name}`,
      `【统计快照 · ${analysis.name}】本次分析纳入 ${analysis.n} 条记录，数据源版本 v${analysis.sourceVersion}。`
    ].join('\n'))
  }, { actor: 'human' });
  assert.ok(updatedDoc.version > doc.version);

  const fallbackConsistent = await verifyDocumentProseWithLineage(proj.id, doc.id);
  assert.equal(fallbackConsistent.verdict, 'CONSISTENT');
  assert.equal(fallbackConsistent.issues.length, 0);

  // 4) Export-clean guarantee across DOCX, Markdown, HTML, and TXT
  const forbiddenUiMarkers = [
    '人工自由撰写区',
    'Manual Authoring Zone',
    '自动统计快照锚点',
    'Auto-Synced Snapshot Anchor',
    '自动统计血缘与门控审核区',
    'Auto-Synced Statistical Lineage & Gate Zone',
    'AI 正文血缘核验报告',
    'AI Prose Lineage Verification Report'
  ];

  for (const fmt of ['md', 'html', 'txt']) {
    const out = await exportManuscriptByFormat(doc.id, fmt, { actor: 'human' });
    const text = out.buffer.toString('utf8');
    for (const marker of forbiddenUiMarkers) {
      assert.ok(!text.includes(marker), `exported .${fmt} must never contain UI boundary marker "${marker}"`);
    }
  }

  const docxOut = await exportManuscriptByFormat(doc.id, 'docx', { actor: 'human' });
  const zip = await JSZip.loadAsync(docxOut.buffer);
  const docXml = await zip.file('word/document.xml').async('string');
  for (const marker of forbiddenUiMarkers) {
    assert.ok(!docXml.includes(marker), `exported .docx XML must never contain UI boundary marker "${marker}"`);
  }
});

test('1:1 bilingual mirror preserves exact heading, paragraph, 3-line table, citation, and snapshot parity across both panes', async t => {
  const proj = createProject({ name: '1比1中英对照同构测试' });
  const zhMarkdown = [
    '## 队列结局汇总',
    '',
    '本研究共纳入 **20** 位独立患者，按治疗方案分为两组 [1]。',
    '',
    '| 治疗分组 | 纳入人数 | 平均无进展生存期 (月) |',
    '| --- | --- | --- |',
    '| 常规观察组 | 10 | 19.30 |',
    '| 立体放疗组 | 10 | 22.75 |',
    '',
    '【统计快照 · 组间无进展生存期汇总】纳入 20 例独立患者，P = 0.018。'
  ].join('\n');

  const enMarkdown = [
    '## Cohort Outcome Summary',
    '',
    'A total of **20** independent patients were included and stratified into two treatment arms [1].',
    '',
    '| Treatment Arm | Patients (n) | Mean PFS (months) |',
    '| --- | --- | --- |',
    '| Observation | 10 | 19.30 |',
    '| Stereotactic RT | 10 | 22.75 |',
    '',
    '【统计快照 · 组间无进展生存期汇总】Included 20 independent patients, P = 0.018.'
  ].join('\n');

  const paper = store.put('literature', 'paper-bi-1', {
    title: 'Stereotactic radiosurgery for postoperative meningioma',
    authors: 'Chen L, Wang H',
    year: 2025,
    journal: 'Neuro-Oncology',
    status: 'included'
  });
  store.put('project_paper', `${proj.id}:${paper.id}`, { projectId: proj.id, paperId: paper.id });

  let doc = store.put('document', 'doc-bi-1to1', {
    projectId: proj.id,
    title: '1:1 中英对照手稿',
    content: markdownToTiptapDoc(zhMarkdown),
    analysisIds: [],
    analysisLinks: {},
    citationIds: []
  });

  // Initialize 1:1 mirror from body (Left and Right start with identical 1:1 AST structure)
  doc = await bilingualSyncDocument(proj.id, doc.id, { direction: 'init_from_body' });
  assert.equal(doc.bilingual.enabled, true);
  const leftAstInit = markdownToTiptapDoc(doc.bilingual.sourceMarkdown);
  assert.equal(leftAstInit.content.length, doc.content.content.length);
  assert.equal(extractTablesFromTiptapDoc(leftAstInit).length, 1);
  assert.equal(extractTablesFromTiptapDoc(doc.content).length, 1);

  // Sync Left (Chinese) -> Right (English) and verify 1:1 node types & table cell dimensions
  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8998/v1',
    model: 'mirror-translator',
    wireApi: 'responses',
    requiresApiKey: false
  });
  t.mock.method(globalThis, 'fetch', async url => {
    if (!String(url).includes('127.0.0.1:8998')) throw new TypeError('offline');
    return Response.json({ output_text: enMarkdown });
  });

  const synced = await bilingualSyncDocument(proj.id, doc.id, { direction: 'source_to_target' });
  const leftAst = markdownToTiptapDoc(synced.bilingual.sourceMarkdown);
  const rightAst = synced.content;
  assert.deepEqual(
    leftAst.content.map(n => n.type),
    rightAst.content.map(n => n.type),
    'Left Chinese sheet and Right English sheet must preserve 1:1 block AST isomorphism'
  );
  assert.equal(extractTablesFromTiptapDoc(rightAst)[0].rows.length, 2);
  assert.match(tiptapDocToMarkdown(rightAst), /Stereotactic RT/);

  // Inserting a citation while 1:1 mirror is active keeps both panes synchronized
  const cited = insertCitation(doc.id, paper.id, synced.version, 'human');
  assert.match(cited.bilingual.sourceMarkdown, /Stereotactic radiosurgery for postoperative meningioma/);
  assert.match(tiptapDocToMarkdown(cited.content), /Stereotactic radiosurgery for postoperative meningioma/);
});
