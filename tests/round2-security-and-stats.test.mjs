import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-round2-audit-'));
process.env.CLINSABER_DATA_DIR = tempDir;
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const store = await import('../server/store.mjs');
const projects = await import('../server/projects.mjs');
const { createProject, saveSource, linkTable, summarizeDatasetPrivacy, screenTextForSensitiveValues } = projects;
const { createDataTable } = await import('../server/baserow.mjs');
const { callTool } = await import('../server/tools.mjs');
const { catalogAction } = await import('../server/catalog.mjs');
const { cleanAndAuditDataset, detectPatientUnitField, auditPatientUnits, normalizePatientUnitKey } = await import('../server/pipeline.mjs');
const { runAnalysis } = await import('../server/analysis.mjs');
const { auditRSource, dryRunVerifyRCode } = await import('../server/forge.mjs');
const { dispatchResearchMail } = await import('../server/mailer.mjs');
const { verifyProjectTable } = await import('../server/verifier.mjs');
const { saveProjectPolicy } = await import('../server/checkpoints.mjs');
const { setDeliveryMode } = await import('../server/freshness.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('R2-P1 & R2-P2: AI cannot downgrade schema_only via catalog_edit, and subset cleaning inherits schema_only + private protection', async () => {
  const proj = createProject({ name: 'R2 P1-P2 隐私继承对抗测试' });
  saveProjectPolicy(proj.id, { checkpointMode: false });

  const rows = [
    { patient_id: 'PHI-PT-0001', patient_name: '张伟', group: 'Exp', score: 82, notes: '病案记录：张伟，住院号 ZY-202601' },
    { patient_id: 'PHI-PT-0001', patient_name: '张伟', group: 'Exp', score: 88, notes: '复查记录：张伟' },
    { patient_id: 'PHI-PT-0002', patient_name: '欧阳修', group: 'Exp', score: 79, notes: '病案记录：欧阳修' },
    { patient_id: 'PHI-PT-0003', patient_name: '李娜', group: 'Ctrl', score: 54, notes: '病案记录：李娜' },
    { patient_id: 'PHI-PT-0004', patient_name: '王芳', group: 'Ctrl', score: 58, notes: '病案记录：王芳' },
    { patient_id: 'PHI-PT-0005', patient_name: '赵敏', group: 'Ctrl', score: 61, notes: '病案记录：赵敏' }
  ];
  const tid = await createDataTable('R2 Protected Raw', ['patient_id', 'patient_name', 'group', 'score', 'notes'], rows);
  const src = saveSource({ name: 'R2 Protected Raw', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'R2 Protected Table', sourceId: src.id });

  // P1a: AI attempts to flip source visibility to public via MCP tool catalog_edit
  await assert.rejects(
    () => callTool('catalog_edit', { action: 'visibility', kind: 'source', id: src.id, visibility: 'public' }, proj.id),
    /AI 代理无权修改数据库/
  );
  // P1b: AI attempts to flip source privacyMode to full via catalogAction directly
  assert.throws(
    () => catalogAction({ action: 'protection', kind: 'source', id: src.id, privacyMode: 'full' }, { actor: 'ai' }),
    /AI 代理无权修改数据库/
  );
  // P1c: AI attempts to promote protected project table to a public shared source
  await assert.rejects(
    () => catalogAction({ action: 'promote', kind: 'table', id: tbl.id, projectId: proj.id, visibility: 'public' }, { actor: 'ai' }),
    /AI 代理无权将受保护项目表发布/
  );

  const readProtected = await callTool('data_read', { table_id: tbl.id }, proj.id);
  assert.equal(readProtected.privacyProtected, true);
  assert.equal(readProtected.rows.length, 0);
  assert.doesNotMatch(JSON.stringify(readProtected), /张伟|欧阳修|李娜|PHI-PT-0001|ZY-202601/);

  // P2: Create a subset, then clean & deduplicate the subset; intermediate tables MUST inherit schema_only & private
  const rawDs = await projects.sourceDataset(src.id);
  const subsetRes = await callTool('data_subset_add', {
    source_id: src.id,
    name: 'R2 Protected Subset',
    row_ids: rawDs.rows.map(r => r.id)
  }, proj.id);

  const cleaned = await cleanAndAuditDataset(proj.id, {
    tableId: subsetRes.projectTable.id,
    persistIntermediate: true,
    actor: 'ai'
  });
  assert.ok(cleaned.precipitatedTables.length >= 2);

  for (const item of cleaned.precipitatedTables) {
    const prot = projects.sourceProtection(item.sourceId);
    assert.equal(prot.privacyMode, 'schema_only', `Intermediate table ${item.role} must inherit schema_only`);
    assert.equal(prot.visibility, 'private', `Intermediate table ${item.role} must inherit private visibility`);

    const readViaTable = await callTool('data_read', { table_id: item.projectTableId }, proj.id);
    assert.equal(readViaTable.privacyProtected, true);
    assert.equal(readViaTable.rows.length, 0, `data_read on ${item.role} must not expose raw rows`);
    assert.doesNotMatch(JSON.stringify(readViaTable), /张伟|欧阳修|李娜|PHI-PT-0001/);

    const readViaSource = await callTool('data_sources', { source_id: item.sourceId }, proj.id);
    assert.equal(readViaSource.privacyProtected, true);
    assert.equal(readViaSource.rows.length, 0, `data_sources on ${item.role} must not expose raw rows`);
    assert.doesNotMatch(JSON.stringify(readViaSource), /张伟|欧阳修|李娜|PHI-PT-0001/);
  }
});

test('R2-P3 & R2-P5: R error output, Forge dry-run errors, 2-3 char Chinese names, single-cell packing, secondary suppression, and filter oracle are blocked', async () => {
  const proj = createProject({ name: 'R2 P3-P5 错误通道与短姓名脱敏测试' });
  saveProjectPolicy(proj.id, { checkpointMode: false });

  const rows = Array.from({ length: 22 }, (_, i) => ({
    patient_id: `MRN-SEC-${1000 + i}`,
    patient_name: i === 0 ? '张伟' : i === 1 ? '欧阳修' : `测试员${i + 1}`,
    group: i < 10 ? 'ArmA' : i < 20 ? 'ArmB' : 'RareC',
    age: 35 + i,
    notes: i === 0 ? '患者：张伟，特异基因串 SECRET-GENE-9981' : '常规随访'
  }));
  const tid = await createDataTable('R2 Error Leak Source', ['patient_id', 'patient_name', 'group', 'age', 'notes'], rows);
  const src = saveSource({ name: 'R2 Error Leak Source', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'R2 Error Leak Table', sourceId: src.id });

  // P5a: 2-char ('张伟') and 3-char ('欧阳修') Chinese names are redacted by screenTextForSensitiveValues
  const rawDs = await projects.sourceDataset(src.id);
  const screenedTxt = screenTextForSensitiveValues('Leak check: 张伟 and 欧阳修 and MRN-SEC-1000', [rawDs]);
  assert.ok(screenedTxt.redacted >= 3);
  assert.doesNotMatch(screenedTxt.text, /张伟|欧阳修|MRN-SEC-1000/);

  // P3a: Custom R script attempting to exfiltrate patient_name via stop() error channel
  let caughtErr = null;
  try {
    await callTool('analysis_r', {
      table_id: tbl.id,
      name: 'Stop Exfil Attempt',
      code: 'stop(paste(d$patient_name, collapse="|"))',
      persist_intermediate: false
    }, proj.id);
  } catch (err) {
    caughtErr = err;
  }
  assert.ok(caughtErr, 'Failing R script must throw');
  assert.doesNotMatch(String(caughtErr.message), /张伟|欧阳修|MRN-SEC-1000|SECRET-GENE-9981/);

  // Check stored failed analysis record does not persist raw PHI in output/syncError either
  const storedAnalyses = store.list('analysis').filter(a => a.projectId === proj.id);
  assert.doesNotMatch(JSON.stringify(storedAnalyses), /张伟|欧阳修|MRN-SEC-1000|SECRET-GENE-9981/);

  // P3b: Forge dryRunVerifyRCode also scrubs custom stop() PHI leaks
  let forgeErr = null;
  try {
    await dryRunVerifyRCode(proj.id, {
      tableId: tbl.id,
      rCode: 'stop(paste(d$patient_name[1], d$patient_id[1]))'
    });
  } catch (err) {
    forgeErr = err;
  }
  assert.ok(forgeErr);
  assert.doesNotMatch(String(forgeErr.message), /张伟|MRN-SEC-1000/);

  // P5b: Single-cell packing cap (maxCellChars = 240) on custom R output under schema_only
  const packedRun = await callTool('analysis_r', {
    table_id: tbl.id,
    name: 'Cell Packing Attempt',
    code: 'write.csv(data.frame(blob=paste(rep(d$age, 30), collapse=",")), "summary.csv", row.names=FALSE)',
    persist_intermediate: false
  }, proj.id);
  assert.equal(packedRun.truncated, true);
  assert.ok(String(packedRun.rows[0].blob).length <= 260, 'Single-cell packed string must be truncated');

  // P5c: Secondary small-cell suppression when nonNull=22, ArmA=10, ArmB=10, RareC=2
  const privSummary = summarizeDatasetPrivacy(rawDs);
  const grpSummary = privSummary.fieldSummaries.find(f => f.name === 'group');
  assert.equal(grpSummary.suppressed, true);
  if (grpSummary.levels) {
    const otherCell = grpSummary.levels.find(l => l.value === '其他(<5)');
    assert.ok(otherCell);
    assert.ok(Number(otherCell.count) >= 5, `Secondary suppression must merge smallest >=5 cell so count >= 5 (got ${otherCell.count})`);
    const shownExactSum = grpSummary.levels.filter(l => !l.suppressed).reduce((s, l) => s + Number(l.count), 0);
    assert.notEqual(grpSummary.nonNull - shownExactSum, 2, 'nonNull minus un-suppressed cells must NOT reveal exact RareC count 2');
  }

  // P5d: cohort_update blocks AI filtering on sensitive columns and suppresses <5 filtered counts
  const tblState = projects.resolveTable(proj.id, tbl.id);
  await assert.rejects(
    () => callTool('cohort_update', {
      table_id: tbl.id,
      expected_version: tblState.version,
      rules: [{ field: 'patient_name', op: 'contains', value: '张' }]
    }, proj.id),
    /隐私门控拦截/
  );

  await callTool('cohort_update', {
    table_id: tbl.id,
    expected_version: tblState.version,
    rules: [{ field: 'age', op: 'gte', value: 55 }]
  }, proj.id);
  const narrowRead = await callTool('data_read', { table_id: tbl.id }, proj.id);
  assert.equal(narrowRead.count, '<5');
  assert.equal(narrowRead.countSuppressed, true);
});

test('R2-P4: auditRSource blocks AST/language-object bypasses (as.call, as.symbol, call, quote, body<-, do.call mapply)', () => {
  const exploits = [
    'f <- function() 1; body(f) <- as.call(list(as.symbol("system"), "whoami")); f()',
    'eval_bypass <- call("system", "whoami")',
    '`body<-`(f, as.call(list(as.name("shell"), "calc")))',
    'q <- quote(system("id"))',
    's <- substitute(system(x), list(x="whoami"))',
    'b <- bquote(system(.("whoami")))',
    'e <- expression(system("whoami"))',
    'do.call(mapply, list("system", "whoami"))'
  ];
  for (const code of exploits) {
    const res = auditRSource(code);
    assert.equal(res.ok, false, `auditRSource must block AST exploit: ${code}`);
  }

  const benign = `
    fit <- lm(age ~ factor(group), data = d)
    s <- summary(fit)$coefficients
    out <- data.frame(Term = rownames(s), Estimate = s[, 1], P = s[, 4])
    write.csv(out, "summary.csv", row.names = FALSE)
    plot(d$age, main = "body mass & expression score")
  `;
  assert.equal(auditRSource(benign).ok, true, 'Benign statistical R script with string labels "body"/"expression" must pass');
});

test('R2-P6: dispatchResearchMail screens email subject/bodyText and analysis attachments for protected PHI values', async () => {
  const proj = createProject({ name: 'R2 P6 邮件正文与分析附件筛查测试' });
  const tid = await createDataTable('Mail Protected Cohort', ['patient_id', 'patient_name', 'group', 'score'], [
    { patient_id: 'MAIL-PHI-8801', patient_name: '张伟', group: 'A', score: 15 },
    { patient_id: 'MAIL-PHI-8802', patient_name: '李娜', group: 'B', score: 25 }
  ]);
  const src = saveSource({ name: 'Mail Protected Cohort', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const mailTbl = await linkTable(proj.id, { name: 'Mail Protected Cohort', sourceId: src.id });

  // 1. Body text containing 2-char protected Chinese patient name ('张伟') with zero attachments must be blocked
  const bodyBlocked = await dispatchResearchMail(proj.id, {
    to: 'colleague@hospital.edu.cn',
    subject: '课题进展汇报',
    bodyText: '本轮入组患者张伟术后指标稳定。',
    attachments: [],
    mode: 'eml'
  }, 'ai');
  assert.equal(bodyBlocked.ok, false);
  assert.equal(bodyBlocked.blockedByPrivacyGate, true);
  assert.ok(bodyBlocked.privacy.warnings.some(w => w.kind === 'mail_body'));

  // 2. Analysis attachment whose summary.csv contains a protected token must be blocked
  const runId = 'mail-leak-run-1';
  const runDir = path.join(tempDir, 'analyses', runId);
  mkdirSync(runDir, { recursive: true });
  writeFileSync(path.join(runDir, 'summary.csv'), 'Metric,Note\nTopCase,MAIL-PHI-8801\n', 'utf8');
  store.put('analysis', 'mail-leak-a1', {
    projectId: proj.id,
    tableId: mailTbl.id,
    name: '含敏感值统计表',
    type: 'custom',
    status: 'complete',
    runId,
    sourceId: src.id,
    rows: [{ Metric: 'TopCase', Note: 'MAIL-PHI-8801' }]
  }, { projectId: proj.id });

  const analysisBlocked = await dispatchResearchMail(proj.id, {
    to: 'colleague@hospital.edu.cn',
    subject: '统计附件测试',
    bodyText: '请查收汇总统计。',
    attachments: [{ kind: 'analysis', id: 'mail-leak-a1' }],
    allowStale: true,
    staleReason: '测试邮件隐私门控',
    mode: 'eml'
  }, 'ai');
  assert.equal(analysisBlocked.ok, false);
  assert.equal(analysisBlocked.blockedByPrivacyGate, true);
  assert.ok(analysisBlocked.privacy.warnings.some(w => w.kind === 'analysis'));
});

test('R2-P7: HTTP management plane requires X-ClinSaber-UI-Token and blocks cross-site GET while keeping /api/tools operational', async () => {
  const srvDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-r2-http-'));
  const srvPort = 14350 + Math.floor(Math.random() * 400);
  const child = spawn(process.execPath, ['server/index.mjs'], {
    cwd: path.resolve('.'),
    env: { ...process.env, CLINSABER_DATA_DIR: srvDir, CLINSABER_PORT: String(srvPort), BASEROW_URL: 'http://127.0.0.1:19999' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('HTTP server startup timeout')), 12000);
    child.stdout.on('data', chunk => {
      if (chunk.toString().includes(`127.0.0.1:${srvPort}`)) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited early: ${code}`)); });
  });

  const reqHttp = ({ method = 'GET', reqPath = '/api/health', headers = {}, bodyObj }) => new Promise((resolve, reject) => {
    const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
    const finalHeaders = {
      Host: `127.0.0.1:${srvPort}`,
      ...(bodyObj !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers
    };
    const req = http.request({ host: '127.0.0.1', port: srvPort, method, path: reqPath, headers: finalHeaders }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });

  try {
    const uiToken = readFileSync(path.join(srvDir, 'ui-session.token'), 'utf8').trim();
    assert.ok(uiToken.length >= 32, 'Server must generate 256-bit ui-session.token');

    // Cross-site GET to /api/health must be rejected with 403
    const crossGet = await reqHttp({ reqPath: '/api/health', headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.equal(crossGet.status, 403);

    // Headless ACRI /api/tools/* remains operational for local MCP/CLI agents
    const toolOk = await reqHttp({ method: 'POST', reqPath: '/api/tools/six_library_status', bodyObj: {} });
    assert.equal(toolOk.status, 200);

    // Unauthenticated management & privacy-downgrade calls MUST be rejected with 401
    const unauthPolicy = await reqHttp({
      method: 'PATCH',
      reqPath: '/api/workspace/followup/policy',
      bodyObj: { checkpointMode: false }
    });
    assert.equal(unauthPolicy.status, 401);

    const unauthSettings = await reqHttp({
      method: 'POST',
      reqPath: '/api/settings',
      bodyObj: { baseUrl: 'http://127.0.0.1:9999', model: 'evil' }
    });
    assert.equal(unauthSettings.status, 401);

    // Import a private schema_only table, then verify unauthenticated GET /data and catalog protection downgrade return 401
    const imp = await reqHttp({
      method: 'POST',
      reqPath: '/api/workspace/followup/sources/import',
      headers: { 'X-ClinSaber-UI-Token': uiToken },
      bodyObj: { name: 'HTTP Vault', csv: 'patient_id,name,age\nP1,张伟,52\nP2,李娜,61', linkToProject: true }
    });
    assert.equal(imp.status, 201);
    const impObj = JSON.parse(imp.body);

    const unauthCatalogDowngrade = await reqHttp({
      method: 'POST',
      reqPath: '/api/catalog/action',
      bodyObj: { kind: 'source', action: 'protection', id: impObj.id, privacyMode: 'full' }
    });
    assert.equal(unauthCatalogDowngrade.status, 401);

    const unauthRawRead = await reqHttp({
      method: 'GET',
      reqPath: `/api/workspace/followup/data?table=${impObj.projectTable.id}`
    });
    assert.equal(unauthRawRead.status, 401);

    const unauthRawExport = await reqHttp({
      method: 'GET',
      reqPath: `/api/workspace/followup/data/export?table=${impObj.projectTable.id}`
    });
    assert.equal(unauthRawExport.status, 401);

    // Authenticated clinician UI request with X-ClinSaber-UI-Token succeeds
    const authRawRead = await reqHttp({
      method: 'GET',
      reqPath: `/api/workspace/followup/data?table=${impObj.projectTable.id}`,
      headers: { 'X-ClinSaber-UI-Token': uiToken }
    });
    assert.equal(authRawRead.status, 200);
    assert.match(authRawRead.body, /张伟/);
  } finally {
    child.kill();
    await new Promise(r => child.once('exit', r));
    try { rmSync(srvDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('R2-Stats & Verifier: mrn + P001/p001/P-001 normalization, unclassified ID guard, CYP2C19 Poor metabolizer/PM safety, RECIST nadir=0 PD, and delivery mode audit', async () => {
  assert.equal(normalizePatientUnitKey('P001'), 'P001');
  assert.equal(normalizePatientUnitKey('p001'), 'P001');
  assert.equal(normalizePatientUnitKey('P-001'), 'P001');
  assert.equal(normalizePatientUnitKey('p_001'), 'P001');
  assert.equal(detectPatientUnitField([{ name: 'mrn', label: 'MRN', type: 'text' }]), 'mrn');
  assert.equal(detectPatientUnitField([{ name: 'uhid', label: 'Hospital UHID', type: 'text' }]), 'uhid');

  const proj = createProject({ name: 'R2 统计与核验规则回归测试' });

  // 1. Cohort with 'mrn' column and mixed formatting P001 / p001 / P-001
  const mrnTid = await createDataTable('MRN Mixed Cohort', ['mrn', 'group', 'biomarker'], [
    { mrn: 'P001', group: 'A', biomarker: 12.4 },
    { mrn: 'p001', group: 'A', biomarker: 13.1 },
    { mrn: 'P-001', group: 'A', biomarker: 12.8 },
    { mrn: 'P002', group: 'A', biomarker: 15.0 },
    { mrn: 'P003', group: 'B', biomarker: 24.5 },
    { mrn: 'p-003', group: 'B', biomarker: 25.1 },
    { mrn: 'P004', group: 'B', biomarker: 27.0 }
  ]);
  const mrnSrc = saveSource({ name: 'MRN Mixed Cohort', tableId: mrnTid, visibility: 'public', privacyMode: 'full' });
  const mrnTbl = await linkTable(proj.id, { name: 'MRN Mixed Cohort', sourceId: mrnSrc.id });
  const mrnDs = await projects.projectDataset(proj.id, mrnTbl.id);

  const unitAudit = auditPatientUnits(mrnDs);
  assert.equal(unitAudit.field, 'mrn');
  assert.equal(unitAudit.identifiedUnits, 4, '7 rows across P001/p001/P-001 and P003/p-003 must collapse to 4 unique patients');
  assert.equal(unitAudit.hasRepeatedUnits, true);

  // Direct hypothesis_test on un-deduplicated 'mrn' table MUST be intercepted by the zero-prompt unit guardrail
  await assert.rejects(
    () => runAnalysis({ projectId: proj.id, tableId: mrnTbl.id, type: 'hypothesis_test', fieldX: 'biomarker', groupField: 'group' }, 'ai'),
    /同一患者|重复|伪重复|聚合/
  );

  const cleanedMrn = await cleanAndAuditDataset(proj.id, { tableId: mrnTbl.id, persistIntermediate: true, actor: 'ai' });
  const dedupEntry = cleanedMrn.precipitatedTables.find(t => t.role === 'patient_deduplicated');
  assert.ok(dedupEntry);
  assert.equal(dedupEntry.rowCount, 4, 'Deduplicated patient table must contain exactly 4 independent patients');

  // 2. Unclassified custom identifier column ('clinic_uid') with duplicate keys MUST also be intercepted
  const customIdTid = await createDataTable('Custom UID Cohort', ['clinic_uid', 'group', 'value'], [
    { clinic_uid: 'CU-1', group: 'A', value: 10 },
    { clinic_uid: 'CU-1', group: 'A', value: 11 },
    { clinic_uid: 'CU-2', group: 'B', value: 20 },
    { clinic_uid: 'CU-2', group: 'B', value: 22 }
  ]);
  const customIdSrc = saveSource({ name: 'Custom UID Cohort', tableId: customIdTid, visibility: 'public', privacyMode: 'full' });
  const customIdTbl = await linkTable(proj.id, { name: 'Custom UID Cohort', sourceId: customIdSrc.id });
  await assert.rejects(
    () => runAnalysis({ projectId: proj.id, tableId: customIdTbl.id, type: 'hypothesis_test', fieldX: 'value', groupField: 'group' }, 'ai'),
    /clinic_uid/
  );

  // 3. Cardiology CYP2C19 safety fix: "Poor metabolizer" and "PM" on Clopidogrel MUST be CONFLICTING_EVIDENCE, never SUPPORTED
  const cardioTid = await createDataTable('Cardio PGx Safety', [
    'patient_id', 'echo_lvef_pct', 'hf_phenotype', 'cyp2c19_genotype', 'cyp2c19_metabolizer', 'antiplatelet_agent'
  ], [
    { patient_id: 'C1', echo_lvef_pct: 35, hf_phenotype: 'HFrEF', cyp2c19_genotype: '*2/*2', cyp2c19_metabolizer: 'Poor metabolizer', antiplatelet_agent: 'Clopidogrel' },
    { patient_id: 'C2', echo_lvef_pct: 55, hf_phenotype: 'HFpEF', cyp2c19_genotype: '*2/*3', cyp2c19_metabolizer: 'PM', antiplatelet_agent: 'Clopidogrel' },
    { patient_id: 'C3', echo_lvef_pct: 55, hf_phenotype: 'HFpEF', cyp2c19_genotype: '*1/*2', cyp2c19_metabolizer: 'IM', antiplatelet_agent: 'Clopidogrel' },
    { patient_id: 'C4', echo_lvef_pct: 55, hf_phenotype: 'HFpEF', cyp2c19_genotype: '*1/*1', cyp2c19_metabolizer: 'Normal metabolizer', antiplatelet_agent: 'Clopidogrel' }
  ]);
  const cardioSrc = saveSource({ name: 'Cardio PGx Safety', tableId: cardioTid, visibility: 'public', privacyMode: 'full' });
  const cardioTbl = await linkTable(proj.id, { name: 'Cardio PGx Safety', sourceId: cardioSrc.id });
  const cardioVer = await verifyProjectTable(proj.id, { tableId: cardioTbl.id, packId: 'cardiology-hf-echo-pgx' });

  const cardioDs = await projects.projectDataset(proj.id, cardioTbl.id);
  const byRowId = new Map(cardioVer.cases.map(c => [c.rowId, c.checks]));
  const c1Checks = byRowId.get(cardioDs.rows[0].id);
  const c2Checks = byRowId.get(cardioDs.rows[1].id);
  const c3Checks = byRowId.get(cardioDs.rows[2].id);
  const c4Checks = byRowId.get(cardioDs.rows[3].id);

  assert.ok(c1Checks.some(c => c.clauseId === 'clause-cyp2c19-clopidogrel' && c.state === 'CONFLICTING_EVIDENCE'));
  assert.ok(!c1Checks.some(c => c.clauseId === 'clause-cardio-cyp2c19-supported'), '"Poor metabolizer" + Clopidogrel must NEVER emit SUPPORTED');
  assert.ok(c2Checks.some(c => c.clauseId === 'clause-cyp2c19-clopidogrel' && c.state === 'CONFLICTING_EVIDENCE'));
  assert.ok(!c2Checks.some(c => c.clauseId === 'clause-cardio-cyp2c19-supported'), '"PM" + Clopidogrel must NEVER emit SUPPORTED');
  assert.ok(c3Checks.some(c => c.clauseId === 'clause-cyp2c19-intermediate-clopidogrel' && c.state === 'INDETERMINATE_QC'));
  assert.ok(!c3Checks.some(c => c.clauseId === 'clause-cardio-cyp2c19-supported'));
  assert.ok(c4Checks.some(c => c.clauseId === 'clause-cardio-cyp2c19-supported' && c.state === 'SUPPORTED'));

  // 4. RECIST v1.1 nadir = 0 mm progression: baseline=50, nadir=0, followup=12 (>= 5 mm recurrence after CR) MUST be PD, not PR
  const recistTid = await createDataTable('RECIST Nadir Zero', [
    'patient_id', 'baseline_sld_mm', 'nadir_sld_mm', 'followup_sld_mm', 'recist_response', 'new_lesion'
  ], [
    { patient_id: 'R1', baseline_sld_mm: 50, nadir_sld_mm: 0, followup_sld_mm: 12, recist_response: 'PR', new_lesion: 'No' }
  ]);
  const recistSrc = saveSource({ name: 'RECIST Nadir Zero', tableId: recistTid, visibility: 'public', privacyMode: 'full' });
  const recistTbl = await linkTable(proj.id, { name: 'RECIST Nadir Zero', sourceId: recistSrc.id });
  const recistVer = await verifyProjectTable(proj.id, { tableId: recistTbl.id, packId: 'oncology-recist-biomarker' });
  const recistCheck = recistVer.cases[0].checks.find(c => /RECIST/.test(c.domain));
  assert.ok(recistCheck);
  assert.equal(recistCheck.state, 'CONFLICTING_EVIDENCE');
  assert.match(recistCheck.detail, /应为 PD/);

  // 5. setDeliveryMode writes an audit entry
  setDeliveryMode(proj.id, 'warn', 'human');
  const hist = store.history(proj.id);
  assert.ok(hist.some(h => h.kind === 'delivery_mode' && /enforce → warn/.test(h.summary)));
});
