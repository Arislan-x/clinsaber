import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-v4-test-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999'; // Zero-Docker SQLite mode

const store = await import('../server/store.mjs');
const { createDataTable } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable, sourceDataset, projectDataset } = await import('../server/projects.mjs');
const { callTool } = await import('../server/tools.mjs');
const { saveProjectPolicy, resolveCheckpoint } = await import('../server/checkpoints.mjs');
const { exportDocx } = await import('../server/domain.mjs');
const { parseSpreadsheetBuffer, inspectSpreadsheetBuffer, buildXlsxBuffer } = await import('../server/spreadsheet.mjs');
const { markdownToTiptapDoc, extractTablesFromTiptapDoc } = await import('../server/markdown.mjs');

test('native XLSX round-trip handles multiline cells, Excel serial dates, and multi-sheet inspection', async () => {
  const xlsxBuf = await buildXlsxBuffer(
    '临床队列Sheet',
    ['姓名', '病理号', '年龄', '致病性变异（DNA）', '原原始列'],
    [
      { '姓名': '张三', '病理号': 'B2024-01', '年龄': 34, '致病性变异（DNA）': 'MSI-H\nIDH1 p.R132H 42.8%\nMSH2 c.942+3A>T', '原原始列': '备注A' },
      { '姓名': '李四', '病理号': 'B2024-02', '年龄': 54, '致病性变异（DNA）': 'MSI-H\nPOLE p.P286H 21.6%', '原原始列': '备注B' }
    ]
  );

  const info = await inspectSpreadsheetBuffer(xlsxBuf, 'cohort.xlsx');
  assert.equal(info.format, 'xlsx');
  assert.equal(info.sheets[0].name, '临床队列Sheet');
  assert.equal(info.sheets[0].rowCount, 2);
  assert.equal(info.sheets[0].columnCount, 5);

  const parsed = await parseSpreadsheetBuffer(xlsxBuf, 'cohort.xlsx');
  assert.deepEqual(parsed.fields, ['姓名', '病理号', '年龄', '致病性变异（DNA）', '原原始列']);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0]['年龄'], 34);
  assert.match(parsed.rows[0]['致病性变异（DNA）'], /IDH1 p\.R132H/);

  const realXlsxPath = path.resolve(import.meta.dirname, '..', '私人test', '西南MSI-H.xlsx');
  if (existsSync(realXlsxPath)) {
    const realParsed = await parseSpreadsheetBuffer(readFileSync(realXlsxPath), '西南MSI-H.xlsx');
    assert.equal(realParsed.rows.length, 31);
    assert.equal(realParsed.fields.length, 19);
    assert.equal(realParsed.fields[0], '姓名');
    // Row 6 (index 4) had Excel serial date 44910 -> 2022-12-15
    assert.match(String(realParsed.rows[4]['报告时间']), /^\d{4}-\d{2}-\d{2}$/);
  }
});

test('data_enrich_and_project adds columns to underlying source rows and projects exact target table in project', async () => {
  const proj = createProject({ name: '西南MSI-H' });
  const rawFields = ['姓名', '病理号', '年龄', '性别', '免疫组化结果', '致病性变异（DNA）', '甲基化谱报告'];
  const rawRows = [
    { '姓名': '刘立荣', '病理号': 'WN24-02110-2', '年龄': 9, '性别': '男', '免疫组化结果': 'NA', '致病性变异（DNA）': 'IDH1 p.R132H 44.3%; 22.06 muts/Mb; MSI-H', '甲基化谱报告': 'PMMRDIA' },
    { '姓名': '吴用陵', '病理号': 'BS202601895-8', '年龄': 54, '性别': '男', '免疫组化结果': 'IDH-1(-)', '致病性变异（DNA）': 'POLE p.P286H 21.68%; 262.7个突变/Mb; MSI-H', '甲基化谱报告': '倾向pHGG RTK1' },
    { '姓名': '代昌红', '病理号': 'B201910513-5', '年龄': 53, '性别': '男', '免疫组化结果': 'IDH-1(-)', '致病性变异（DNA）': 'MSH6 p.F1088Sfs*2; MSI-H', '甲基化谱报告': 'NA' }
  ];

  const tableId = await createDataTable('西南MSI-H原始表', rawFields, rawRows);
  const src = saveSource({ name: '西南MSI-H', tableId, visibility: 'private', readOnly: false, privacyMode: 'full' });
  const baseTable = await linkTable(proj.id, { name: '西南MSI-H', sourceId: src.id });

  const targetColumns = [
    '姓名', '病理号', '年龄', '性别',
    '能否入组IDH突变DMMR队列', '能否入组POLE队列', '甲基化是否完整', 'TMB大小', '需要补充的信息', '是否有价值和潜力'
  ];

  const res = await callTool('data_enrich_and_project', {
    table_id: baseTable.id,
    new_fields: [
      { name: '能否入组IDH突变DMMR队列', type: 'text' },
      { name: '能否入组POLE队列', type: 'text' },
      { name: '甲基化是否完整', type: 'text' },
      { name: 'TMB大小', type: 'text' },
      { name: '需要补充的信息', type: 'text' },
      { name: '是否有价值和潜力', type: 'text' }
    ],
    row_updates: [
      { row_id: 1, values: { '能否入组IDH突变DMMR队列': '是', '能否入组POLE队列': '否', '甲基化是否完整': '完整', 'TMB大小': '22.06', '需要补充的信息': '治疗经过与MMR胚系验证', '是否有价值和潜力': '核心入组病例' } },
      { row_id: 2, values: { '能否入组IDH突变DMMR队列': '否', '能否入组POLE队列': '是', '甲基化是否完整': '完整', 'TMB大小': '262.7', '需要补充的信息': '免疫治疗经过', '是否有价值和潜力': 'POLE队列核心病例' } },
      { row_id: 3, values: { '能否入组IDH突变DMMR队列': '否', '能否入组POLE队列': '否', '甲基化是否完整': '不完整（有芯片号）', 'TMB大小': '未注明', '需要补充的信息': '重跑甲基化、补充治疗史', '是否有价值和潜力': '高（成人MSI-H对照探索）' } }
    ],
    project_table_name: '西南MSI-H · 入组评估目标表',
    target_columns: targetColumns
  }, proj.id);

  assert.equal(res.ok, true);
  assert.equal(res.updatedRowCount, 3);
  assert.equal(res.addedFields.length, 6);

  // 1. Verify underlying Source (原始数据库) now has 7 + 6 = 13 columns on every horizontal row!
  const enrichedSource = await sourceDataset(src.id);
  assert.equal(enrichedSource.fields.length, 13);
  assert.equal(enrichedSource.rows[0]['能否入组IDH突变DMMR队列'], '是');
  assert.equal(enrichedSource.rows[1]['能否入组POLE队列'], '是');
  assert.equal(enrichedSource.rows[2]['免疫组化结果'], 'IDH-1(-)'); // Original columns untouched in source!

  // 2. Verify Project Table (项目表格集) displays ONLY the 10 target columns in exact requested order!
  const targetView = await projectDataset(proj.id, res.projectTableId);
  assert.deepEqual(targetView.fields.map(f => f.name), targetColumns);
  assert.equal(targetView.allFields.length, 13);
  assert.equal(targetView.rows.length, 3);
  assert.equal(targetView.rows[1]['TMB大小'], '262.7');

  // 3. Verify Checkpoint Mode intercepts data_enrich_and_project when enabled
  saveProjectPolicy(proj.id, { checkpointMode: true });
  const cp = await callTool('data_enrich_and_project', {
    table_id: baseTable.id,
    row_updates: [{ row_id: 3, values: { 'TMB大小': '24.32' } }],
    project_table_name: '西南MSI-H · 入组评估目标表',
    target_columns: targetColumns
  }, proj.id);
  assert.equal(cp.checkpointPending, true);
  assert.equal((await sourceDataset(src.id)).rows[2]['TMB大小'], '未注明');

  const approved = await resolveCheckpoint(proj.id, cp.checkpointId, { decision: 'approve', reason: '确认补录TMB' }, callTool);
  assert.equal(approved.status, 'approved');
  assert.equal((await sourceDataset(src.id)).rows[2]['TMB大小'], '24.32');
});

test('markdown tables convert to structured TipTap table AST and export to Word docx', async () => {
  const proj = createProject({ name: '文稿表格兼容验证' });
  const md = `# 队列汇总\n\n| 姓名 | 队列判定 |\n|---|---|\n| **刘立荣** | 可入组 |\n| 吴用陵 | POLE队列 |`;
  const ast = markdownToTiptapDoc(md);
  assert.ok(ast.content.some(n => n.type === 'table'));

  const extracted = extractTablesFromTiptapDoc(ast);
  assert.equal(extracted.length, 1);
  assert.deepEqual(extracted[0].fields, ['姓名', '队列判定']);
  assert.equal(extracted[0].rows[0]['姓名'], '刘立荣');

  const doc = await callTool('document_create', { title: '带表文稿', text: md }, proj.id);
  const docxBuf = await exportDocx(doc.id);
  assert.equal(Buffer.from(docxBuf).subarray(0, 2).toString(), 'PK');
});
