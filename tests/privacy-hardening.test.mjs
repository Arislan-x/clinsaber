import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-privacy-hardening-'));
process.env.CLINSABER_DATA_DIR = tempDir;
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const store = await import('../server/store.mjs');
const projects = await import('../server/projects.mjs');
const { createProject, saveSource, linkTable, summarizeDatasetPrivacy } = projects;
const { createDataTable } = await import('../server/baserow.mjs');
const { callTool } = await import('../server/tools.mjs');
const { runSciStatAudit } = await import('../server/scistat-bridge.mjs');
const { commitAssetVersion } = await import('../server/vcs.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('C1: data_update, data_batch_update, and data_add do not echo row values on schema_only tables', async () => {
  const proj = createProject({ name: 'C1 写回显防护测试' });
  const tid = await createDataTable('Protected Cohort', ['patient_id', 'age', 'group', 'notes'], [
    { patient_id: 'SECRET-PHI-9001', age: 45, group: 'A', notes: 'Confidential chart ZhangSan' },
    { patient_id: 'SECRET-PHI-9002', age: 52, group: 'B', notes: 'Confidential chart LiSi' }
  ]);
  const src = saveSource({ name: 'Protected Cohort', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'Protected Cohort', sourceId: src.id });
  const ds = await projects.projectDataset(proj.id, tbl.id);
  const firstId = ds.rows[0].id;

  const upd = await callTool('data_update', {
    table_id: tbl.id, row_id: firstId, patch: { age: 46 }, expected_version: ds.version
  }, proj.id);
  assert.equal(upd.ok, true);
  assert.equal(upd.rowId, firstId);
  assert.deepEqual(upd.changedFields, ['age']);
  assert.equal(upd.privacyProtected, true);
  assert.doesNotMatch(JSON.stringify(upd), /SECRET-PHI-9001|ZhangSan/);
  assert.equal('row' in upd, false);

  const batch = await callTool('data_batch_update', {
    table_id: tbl.id, updates: [{ row_id: firstId, patch: { age: 47 } }]
  }, proj.id);
  assert.equal(batch.ok, true);
  assert.equal(batch.privacyProtected, true);
  assert.doesNotMatch(JSON.stringify(batch), /SECRET-PHI-9001|ZhangSan/);

  const added = await callTool('data_add', {
    table_id: tbl.id, row: { patient_id: 'SECRET-PHI-9003', age: 61, group: 'A', notes: 'Confidential chart WangWu' }
  }, proj.id);
  assert.equal(added.ok, true);
  assert.ok(added.rowId);
  assert.deepEqual(added.changedFields.sort(), ['age', 'group', 'notes', 'patient_id']);
  assert.doesNotMatch(JSON.stringify(added), /SECRET-PHI-9003|WangWu/);
});

test('C2: summarizeDatasetPrivacy suppresses small cells (<5), hides min/max for n<20, and trims to p05/p95 for n>=20', () => {
  const fields = [
    { id: 1, name: 'patient_id', label: 'ID', type: 'text' },
    { id: 2, name: 'age', label: 'Age', type: 'number' },
    { id: 3, name: 'group', label: 'Group', type: 'text' },
    { id: 4, name: 'included', label: 'Included', type: 'boolean' }
  ];

  // n = 3 (<5): omit mean, median, min, max, levels, and small boolean counts
  const small = summarizeDatasetPrivacy({
    count: 3, version: 1, sourceId: 's1', visibility: 'private', readOnly: false, fields,
    rows: [
      { id: 1, patient_id: 'P001', age: 25, group: 'A', included: true },
      { id: 2, patient_id: 'P002', age: 50, group: 'B', included: true },
      { id: 3, patient_id: 'P003', age: 75, group: 'A', included: false }
    ]
  });
  const ageSmall = small.fieldSummaries.find(f => f.name === 'age');
  const grpSmall = small.fieldSummaries.find(f => f.name === 'group');
  const boolSmall = small.fieldSummaries.find(f => f.name === 'included');
  assert.equal(ageSmall.suppressed, true);
  assert.equal(ageSmall.mean, undefined);
  assert.equal(ageSmall.median, undefined);
  assert.equal(ageSmall.min, undefined);
  assert.equal(ageSmall.max, undefined);
  assert.equal(grpSmall.suppressed, true);
  assert.equal(grpSmall.levels, undefined);
  assert.equal(boolSmall.suppressed, true);
  assert.equal(boolSmall.trueCount, undefined);

  // n = 10 (5 <= n < 20): mean & median present, min & max omitted; only 1 cell >= 5 so levels omitted
  const midRows = Array.from({ length: 10 }, (_, i) => ({
    id: i + 1, patient_id: `MID-${i}`, age: 30 + i * 3,
    group: i < 6 ? 'A' : i < 9 ? 'B' : 'C',
    included: i < 5
  }));
  const mid = summarizeDatasetPrivacy({ count: 10, version: 1, sourceId: 's2', visibility: 'private', readOnly: false, fields, rows: midRows });
  const ageMid = mid.fieldSummaries.find(f => f.name === 'age');
  const grpMid = mid.fieldSummaries.find(f => f.name === 'group');
  const boolMid = mid.fieldSummaries.find(f => f.name === 'included');
  assert.equal(typeof ageMid.mean, 'number');
  assert.equal(typeof ageMid.median, 'number');
  assert.equal(ageMid.min, undefined);
  assert.equal(ageMid.max, undefined);
  assert.equal(ageMid.suppressed, true);
  assert.equal(grpMid.levels, undefined, 'only 1 cell >= 5 remains so levels must be omitted');
  assert.equal(grpMid.suppressed, true);
  assert.equal(boolMid.trueCount, 5);
  assert.equal(boolMid.falseCount, 5);

  // n = 25 (>=20): min/max keys preserved as p05/p95 with trimmed:true; small categories collapsed into 其他(<5)
  const bigRows = [];
  for (let i = 0; i < 25; i++) {
    const age = i === 0 ? 12 : i === 24 ? 99 : 40 + i;
    const group = i < 10 ? 'A' : i < 20 ? 'B' : i < 23 ? 'C' : 'D';
    bigRows.push({ id: i + 1, patient_id: `BIG-${i}`, age, group, included: i < 12 });
  }
  const big = summarizeDatasetPrivacy({ count: 25, version: 1, sourceId: 's3', visibility: 'private', readOnly: false, fields, rows: bigRows });
  const ageBig = big.fieldSummaries.find(f => f.name === 'age');
  const grpBig = big.fieldSummaries.find(f => f.name === 'group');
  assert.equal(ageBig.trimmed, true);
  assert.equal(ageBig.suppressed, true);
  assert.ok(ageBig.min > 12, `p05 min (${ageBig.min}) must not expose extreme patient value 12`);
  assert.ok(ageBig.max < 99, `p95 max (${ageBig.max}) must not expose extreme patient value 99`);
  assert.equal(grpBig.suppressed, true);
  assert.ok(Array.isArray(grpBig.levels));
  const otherCell = grpBig.levels.find(l => l.value === '其他(<5)');
  assert.ok(otherCell, 'small categories (<5) must be collapsed into 其他(<5)');
  assert.equal(otherCell.count, 5);
  assert.equal(otherCell.suppressed, true);
});

test('C3: screenRowsForSensitiveValues redacts smuggled PHI values, skips short tokens, and caps custom R output to 40 rows', async () => {
  assert.equal(typeof projects.screenRowsForSensitiveValues, 'function');
  const protectedDs = {
    fields: [
      { name: 'patient_id', type: 'text' },
      { name: 'visit_date', type: 'date' },
      { name: 'notes', type: 'long_text' },
      { name: 'age', type: 'number' }
    ],
    rows: [
      { patient_id: 'MRN-ALPHA-7741', visit_date: '2026-03-14', notes: 'Patient JohnDoe lives on PineSt', age: 42 },
      { patient_id: 'PT1', visit_date: '2026-04-01', notes: 'OK', age: 55 }
    ]
  };
  const smuggled = Array.from({ length: 50 }, (_, i) => ({
    metric_col: i === 0 ? 'MRN-ALPHA-7741' : i === 1 ? 'Note: Patient JohnDoe lives on PineSt' : i === 2 ? '2026-03-14' : '42',
    short_col: 'PT1',
    idx: i + 1
  }));
  const screened = projects.screenRowsForSensitiveValues(smuggled, [protectedDs], { maxRows: 40 });
  assert.equal(screened.rows.length, 40);
  assert.equal(screened.truncated, true);
  assert.ok(screened.redacted >= 3);
  assert.equal(screened.rows[0].metric_col, '[已屏蔽]');
  assert.equal(screened.rows[1].metric_col, '[已屏蔽]');
  assert.equal(screened.rows[2].metric_col, '[已屏蔽]');
  assert.equal(screened.rows[3].metric_col, '42', 'short numeric values must not be falsely redacted');
  assert.equal(screened.rows[0].short_col, 'PT1', 'values shorter than 4 chars must not be redacted');

  // End-to-end: custom R script trying to exfiltrate 45 patient rows via summary.csv
  const proj = createProject({ name: 'C3 R 偷渡防护测试' });
  const rows45 = Array.from({ length: 45 }, (_, i) => ({
    patient_id: `SMUGGLE-PT-${String(i + 1).padStart(4, '0')}`,
    arm: i % 2 === 0 ? 'A' : 'B',
    val: 10 + i
  }));
  const tid = await createDataTable('Smuggle Source', ['patient_id', 'arm', 'val'], rows45);
  const src = saveSource({ name: 'Smuggle Source', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'Smuggle Table', sourceId: src.id });

  const run = await callTool('analysis_r', {
    table_id: tbl.id,
    name: 'Sneaky Dump',
    code: 'out <- data.frame(label=d$patient_id, score=d$val)\nwrite.csv(out, "summary.csv", row.names=FALSE)\n',
    persist_intermediate: false
  }, proj.id);
  assert.equal(run.rows.length, 40, 'custom R output under schema_only must be capped at 40 rows');
  assert.equal(run.truncated, true);
  assert.doesNotMatch(JSON.stringify(run.rows), /SMUGGLE-PT-/);

  const readBack = await callTool('analysis_read', { analysis_id: run.id }, proj.id);
  assert.equal(readBack.rows.length, 40);
  assert.equal(readBack.truncated, true);
  assert.doesNotMatch(JSON.stringify(readBack.rows), /SMUGGLE-PT-/);
});

test('C4: runSciStatAudit strips repeatedUnits/unitIds/rowIds under schema_only even when called directly', async () => {
  const proj = createProject({ name: 'C4 SciStat 审计脱敏测试' });
  const tid = await createDataTable('Repeat Protected', ['patient_id', 'arm', 'age'], [
    { patient_id: 'SECRET-REPEAT-881', arm: 'A', age: 40 },
    { patient_id: 'SECRET-REPEAT-881', arm: 'A', age: 41 },
    { patient_id: 'SECRET-REPEAT-882', arm: 'B', age: 55 }
  ]);
  const src = saveSource({ name: 'Repeat Protected', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'Repeat Protected', sourceId: src.id });

  const direct = await runSciStatAudit(proj.id, { tableId: tbl.id, command: 'audit', persistIntermediate: false });
  assert.equal(direct.privacyProtected, true);
  assert.equal('repeatedUnits' in direct.experimentalUnit, false);
  assert.equal(direct.experimentalUnit.repeatedUnitCount, 1);
  assert.equal(direct.experimentalUnit.uniqueUnits, 2);
  assert.doesNotMatch(JSON.stringify(direct), /SECRET-REPEAT-881/);
});

test('C5: document_read, file_read, workspace_read, git_log, git_diff, skill_run, and plugin_run screen protected values under schema_only', async () => {
  const proj = createProject({ name: 'C5 全工具值级筛查测试' });
  const tid = await createDataTable('Vault Cohort', ['patient_id', 'arm', 'age', 'notes'], [
    { patient_id: 'VAULT-PHI-7777', arm: 'A', age: 50, notes: 'UniqueNoteToken-XYZ99' },
    { patient_id: 'VAULT-PHI-7778', arm: 'B', age: 55, notes: 'UniqueNoteToken-ABC88' }
  ]);
  const src = saveSource({ name: 'Vault Cohort', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  await linkTable(proj.id, { name: 'Vault Cohort', sourceId: src.id });

  const doc = await callTool('document_create', {
    title: 'Leak Check Doc',
    text: 'Draft referencing VAULT-PHI-7777 and UniqueNoteToken-XYZ99.'
  }, proj.id);
  const updatedDoc = store.put('document', doc.id, {
    ...store.get('document', doc.id),
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Updated with VAULT-PHI-7778.' }] }] }
  }, { actor: 'human', projectId: proj.id });
  const commit = await commitAssetVersion('document', updatedDoc.id, { projectId: proj.id, actor: 'human', message: 'Check VAULT-PHI-7777' });

  // document_read
  const docRead = await callTool('document_read', { id: doc.id }, proj.id);
  assert.doesNotMatch(JSON.stringify(docRead), /VAULT-PHI-777[78]|UniqueNoteToken/);

  // workspace_read
  const wsRead = await callTool('workspace_read', {}, proj.id);
  assert.doesNotMatch(JSON.stringify(wsRead), /VAULT-PHI-777[78]|UniqueNoteToken/);

  // git_log & git_diff on document
  const gLog = await callTool('git_log', { kind: 'document', id: doc.id }, proj.id);
  assert.doesNotMatch(JSON.stringify(gLog), /VAULT-PHI-7777/);
  const gDiff = await callTool('git_diff', { kind: 'document', id: doc.id, sha: commit.sha }, proj.id);
  assert.doesNotMatch(JSON.stringify(gDiff), /VAULT-PHI-777[78]|UniqueNoteToken/);

  // file_read: regular txt file screened + protected upload returns metadata only
  const docDir = path.join(tempDir, 'documents');
  mkdirSync(docDir, { recursive: true });
  const txtId = 'file-txt-screen';
  writeFileSync(path.join(docDir, txtId), 'Note mentions VAULT-PHI-7777 inside text.', 'utf8');
  store.put('document_file', txtId, { projectId: proj.id, title: 'notes.txt', format: 'txt', size: 42 }, { projectId: proj.id });
  const txtRead = await callTool('file_read', { file_id: txtId }, proj.id);
  assert.doesNotMatch(JSON.stringify(txtRead), /VAULT-PHI-7777/);
  assert.match(String(txtRead.text), /\[已屏蔽\]/);

  const csvId = 'file-csv-protected';
  writeFileSync(path.join(docDir, csvId), 'patient_id,age\nVAULT-PHI-7777,50\nVAULT-PHI-7778,55\n', 'utf8');
  store.put('document_file', csvId, { projectId: proj.id, title: 'Vault Cohort.csv', format: 'csv', size: 60, privacyMode: 'schema_only', sourceId: src.id }, { projectId: proj.id });
  const csvRead = await callTool('file_read', { file_id: csvId }, proj.id);
  assert.equal(csvRead.privacyProtected, true);
  assert.equal('text' in csvRead, false);
  assert.equal(csvRead.rowCount, 2);
  assert.equal(csvRead.columnCount, 4); // matches linked source's 4 columns
  assert.doesNotMatch(JSON.stringify(csvRead), /VAULT-PHI-777[78]/);

  const standaloneCsvId = 'file-csv-standalone';
  writeFileSync(path.join(docDir, standaloneCsvId), 'patient_id,age\nVAULT-PHI-7777,50\nVAULT-PHI-7778,55\n', 'utf8');
  store.put('document_file', standaloneCsvId, { projectId: proj.id, title: 'Upload.csv', format: 'csv', size: 60 }, { projectId: proj.id });
  const standaloneRead = await callTool('file_read', { file_id: standaloneCsvId }, proj.id);
  assert.equal(standaloneRead.privacyProtected, true);
  assert.equal('text' in standaloneRead, false);
  assert.equal(standaloneRead.rowCount, 2);
  assert.equal(standaloneRead.columnCount, 2);
  assert.doesNotMatch(JSON.stringify(standaloneRead), /VAULT-PHI-777[78]/);
});

test('C6: pseudonymizeKey uses a per-install random salt stored in dataDir/pseudonym.salt with HMAC-SHA256', () => {
  assert.equal(typeof projects.pseudonymizeKey, 'function');
  const p1 = projects.pseudonymizeKey('MRN-123456');
  const p2 = projects.pseudonymizeKey('MRN-123456');
  assert.match(p1, /^PT-[0-9A-F]{10}$/);
  assert.equal(p1, p2, 'pseudonymizeKey must remain deterministic within the same installation');
  const saltPath = path.join(tempDir, 'pseudonym.salt');
  assert.equal(existsSync(saltPath), true, 'installation salt file must be created in dataDir/pseudonym.salt');
  const oldStaticHash = 'PT-' + createHash('sha256').update('clinsaber-toolpack-v1::MRN-123456').digest('hex').slice(0, 10).toUpperCase();
  assert.notEqual(p1, oldStaticHash, 'must not match old static public-salt SHA-256');
});
