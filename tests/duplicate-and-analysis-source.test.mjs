import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Readable } from 'node:stream';
import path from 'node:path';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-dup-source-test-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999'; // Zero-Docker SQLite mode

const store = await import('../server/store.mjs');
const { createDataTable } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable, projectDataset, sourceDataset, createFolder } = await import('../server/projects.mjs');
const { catalogAction, nextCopyName } = await import('../server/catalog.mjs');
const { runAnalysis, analyses } = await import('../server/analysis.mjs');
const { materializeAnalysisTable } = await import('../server/pipeline.mjs');
const { routeWorkspace } = await import('../server/workspace.mjs');
const { callTool } = await import('../server/tools.mjs');
const { getGitHistory, flushGitSync } = await import('../server/vcs.mjs');
const { getUiSessionToken } = await import('../server/ui-auth.mjs');
const { saveSettings, publicSettings } = await import('../server/domain.mjs');
const { providerProfileKey } = await import('../server/provider.mjs');

async function invokeRoute(pathname, method = 'GET', payload = undefined) {
  let status = 200;
  let responseBody = null;
  const token = getUiSessionToken();
  const rawBody = payload !== undefined ? JSON.stringify(payload) : '';
  const req = Readable.from(rawBody ? [Buffer.from(rawBody, 'utf8')] : []);
  req.headers = {
    'content-type': 'application/json',
    'x-clinsaber-ui-token': token
  };
  req.method = method;
  const res = {
    writeHead(code) { status = code; },
    end(chunk) {
      responseBody = typeof chunk === 'string' ? JSON.parse(chunk) : chunk;
    }
  };
  const u = new URL('http://127.0.0.1:4311' + pathname);
  await routeWorkspace({
    req,
    res,
    u,
    method,
    json: (_r, val, code = 200) => { status = code; responseBody = val; },
    body: async () => payload ?? {}
  });
  return { status, body: responseBody };
}

test('nextCopyName increments copy suffixes cleanly and preserves file extensions', () => {
  assert.equal(nextCopyName('西南MSI-H入组评估表', ['西南MSI-H入组评估表']), '西南MSI-H入组评估表 (副本)');
  assert.equal(
    nextCopyName('西南MSI-H入组评估表', ['西南MSI-H入组评估表', '西南MSI-H入组评估表 (副本)']),
    '西南MSI-H入组评估表 (副本 2)'
  );
  assert.equal(
    nextCopyName('西南MSI-H入组评估表 (副本)', ['西南MSI-H入组评估表', '西南MSI-H入组评估表 (副本)']),
    '西南MSI-H入组评估表 (副本 2)'
  );
  assert.equal(
    nextCopyName('队列汇报.pptx', ['队列汇报.pptx', '队列汇报 (副本).pptx'], { preserveExt: true }),
    '队列汇报 (副本 2).pptx'
  );
});

test('right-click duplicate clones tables, sources, files, folders, and whole projects with isolated parameters & Git lineage', async () => {
  const proj = createProject({ name: '西南MSI-H队列课题' });
  const rawTableId = await createDataTable(
    '西南MSI-H主库',
    ['patient_id', 'group', 'age', 'tmb', 'os_months', 'os_event'],
    [
      { patient_id: 'PT-01', group: 'POLE', age: 36, tmb: 168.4, os_months: 28, os_event: 0 },
      { patient_id: 'PT-02', group: 'POLE', age: 42, tmb: 142.1, os_months: 31, os_event: 0 },
      { patient_id: 'PT-03', group: 'POLE', age: 51, tmb: 118.5, os_months: 24, os_event: 1 },
      { patient_id: 'PT-04', group: 'POLE', age: 29, tmb: 195.0, os_months: 35, os_event: 0 },
      { patient_id: 'PT-05', group: 'dMMR', age: 48, tmb: 44.2, os_months: 16, os_event: 1 },
      { patient_id: 'PT-06', group: 'dMMR', age: 55, tmb: 38.6, os_months: 14, os_event: 1 },
      { patient_id: 'PT-07', group: 'dMMR', age: 61, tmb: 52.0, os_months: 19, os_event: 0 },
      { patient_id: 'PT-08', group: 'dMMR', age: 45, tmb: 29.8, os_months: 12, os_event: 1 }
    ]
  );
  const src = saveSource({ name: '西南MSI-H主库', tableId: rawTableId, visibility: 'private', privacyMode: 'schema_only' });
  const subFolder = createFolder(proj.id, { area: 'data', name: '亚组评估集' });

  const tableA = await linkTable(proj.id, {
    name: 'POLE亚组评估表',
    sourceId: src.id,
    collectionId: subFolder.id,
    columns: ['patient_id', 'group', 'age', 'tmb'],
    filter: { group: 'POLE', minAge: 30, includedOnly: false, rules: [{ field: 'tmb', op: 'gte', value: 100 }] }
  });

  // 1. Duplicate Table A -> Table B
  const tableB = await catalogAction({ action: 'duplicate', kind: 'table', id: tableA.id, projectId: proj.id });
  assert.equal(tableB.name, 'POLE亚组评估表 (副本)');
  assert.equal(tableB.collectionId, subFolder.id);
  assert.deepEqual(tableB.columns, ['patient_id', 'group', 'age', 'tmb']);
  assert.equal(tableB.filter.group, 'POLE');
  assert.equal(tableB.filter.minAge, 30);

  // Tweaking Table B's filter parameter leaves Table A untouched!
  await invokeRoute(`/api/workspace/${proj.id}/tables/${tableB.id}`, 'PATCH', {
    name: 'dMMR亚组评估表',
    group: 'dMMR',
    minAge: 18,
    includedOnly: false,
    rules: [],
    expectedVersion: tableB.version
  });
  const dsA = await projectDataset(proj.id, tableA.id);
  const dsB = await projectDataset(proj.id, tableB.id);
  assert.equal(dsA.count, 3, 'Table A keeps POLE & age>=30 filter (3 patients)');
  assert.equal(dsB.count, 4, 'Table B now filters dMMR & age>=18 independently (4 patients)');
  const gitB = await getGitHistory('table', tableB.id, proj.id);
  assert.ok(gitB.commitCount >= 2, 'Duplicated table has initial + edit Git commits');

  // 2. Duplicate Folder recursively
  const dupFolder = await catalogAction({ action: 'duplicate', kind: 'folder', id: subFolder.id, projectId: proj.id });
  assert.equal(dupFolder.name, '亚组评估集 (副本)');
  const stateAfterFolderDup = (await invokeRoute(`/api/workspace/${proj.id}/state`)).body;
  const tablesInDupFolder = stateAfterFolderDup.tables.filter(t => t.collectionId === dupFolder.id);
  assert.equal(tablesInDupFolder.length, 2, 'Duplicated folder recursively cloned both tables inside it');

  // 3. Duplicate Source (independent physical database copy, preserving schema_only privacy)
  const dupSrc = await catalogAction({ action: 'duplicate', kind: 'source', id: src.id });
  assert.equal(dupSrc.name, '西南MSI-H主库 (副本)');
  assert.notEqual(dupSrc.tableId, src.tableId);
  assert.equal(dupSrc.privacyMode, 'schema_only');
  const dupSrcDs = await sourceDataset(dupSrc.id);
  assert.equal(dupSrcDs.rows.length, 8);

  // 4. Duplicate File (preserving extension before copy suffix + copying blob)
  const blobDir = path.join(store.dataDir, 'documents');
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(path.join(blobDir, 'file-orig-1'), '<html><body>Report A</body></html>', 'utf8');
  store.put('document_file', 'file-orig-1', {
    projectId: proj.id,
    folderId: null,
    title: 'MSI-H汇报页.html',
    format: 'html',
    size: 34
  });
  const dupFile = await catalogAction({ action: 'duplicate', kind: 'file', id: 'file-orig-1', projectId: proj.id });
  assert.equal(dupFile.title, 'MSI-H汇报页 (副本).html');
  assert.equal(readFileSync(path.join(blobDir, dupFile.id), 'utf8'), '<html><body>Report A</body></html>');

  // 5. Create an analysis & manuscript in Project A, then duplicate the entire Project A -> Project B!
  const fullTable = await linkTable(proj.id, { name: '全队列独立患者表', sourceId: src.id });
  const anaA = await runAnalysis({
    projectId: proj.id,
    tableId: fullTable.id,
    type: 'hypothesis_test',
    name: 'TMB组间比较',
    groupField: 'group',
    fieldX: 'tmb'
  });
  const docCreate = await invokeRoute(`/api/workspace/${proj.id}/documents`, 'POST', { title: 'MSI-H研究主稿' });
  await invokeRoute(`/api/workspace/${proj.id}/documents/${docCreate.body.id}/analysis`, 'POST', {
    analysisId: anaA.id,
    expectedVersion: docCreate.body.version
  });

  const projCopy = await catalogAction({ action: 'duplicate', kind: 'project', id: proj.id });
  assert.equal(projCopy.name, '西南MSI-H队列课题 (副本)');
  const copyState = (await invokeRoute(`/api/workspace/${projCopy.id}/state`)).body;
  assert.equal(copyState.analyses.length, 1);
  assert.notEqual(copyState.analyses[0].id, anaA.id);
  assert.ok(
    copyState.tables.some(t => t.id === copyState.analyses[0].tableId),
    'Cloned project analysis tableId is remapped to the cloned project table'
  );
  assert.ok(
    existsSync(path.join(store.dataDir, 'analyses', copyState.analyses[0].runId, 'figure.svg')),
    'Cloned project analysis preserves figure.svg artifact'
  );
  assert.deepEqual(
    copyState.documents[0].analysisIds,
    [copyState.analyses[0].id],
    'Cloned project manuscript analysisIds are remapped to the cloned analysis'
  );
  await flushGitSync();
});

test('duplicating an analysis and switching its source project table & parameters updates R outputs and precipitated tables cleanly', async () => {
  const proj = createProject({ name: '统计来源表切换验证课题' });

  const t1Raw = await createDataTable(
    '队列一原始库',
    ['patient_id', 'group', 'age', 'tmb'],
    [
      { patient_id: 'A-1', group: 'High', age: 40, tmb: 88.2 },
      { patient_id: 'A-2', group: 'High', age: 45, tmb: 94.5 },
      { patient_id: 'A-3', group: 'High', age: 50, tmb: 79.1 },
      { patient_id: 'A-4', group: 'High', age: 38, tmb: 105.0 },
      { patient_id: 'A-5', group: 'Low', age: 52, tmb: 11.4 },
      { patient_id: 'A-6', group: 'Low', age: 58, tmb: 9.8 },
      { patient_id: 'A-7', group: 'Low', age: 61, tmb: 14.2 },
      { patient_id: 'A-8', group: 'Low', age: 49, tmb: 12.0 }
    ]
  );
  const t2Raw = await createDataTable(
    '队列二独立验证库',
    ['patient_id', 'group', 'age', 'tmb', 'vaf_pct'],
    [
      { patient_id: 'B-1', group: 'High', age: 35, tmb: 120.5, vaf_pct: 42.1 },
      { patient_id: 'B-2', group: 'High', age: 41, tmb: 112.0, vaf_pct: 38.9 },
      { patient_id: 'B-3', group: 'High', age: 44, tmb: 99.4, vaf_pct: 35.4 },
      { patient_id: 'B-4', group: 'Low', age: 56, tmb: 6.5, vaf_pct: 12.2 },
      { patient_id: 'B-5', group: 'Low', age: 60, tmb: 8.1, vaf_pct: 14.0 },
      { patient_id: 'B-6', group: 'Low', age: 63, tmb: 7.4, vaf_pct: 10.8 }
    ]
  );
  const src1 = saveSource({ name: '队列一原始库', tableId: t1Raw, visibility: 'public', readOnly: false });
  const src2 = saveSource({ name: '队列二独立验证库', tableId: t2Raw, visibility: 'public', readOnly: false });

  const projTable1 = await linkTable(proj.id, { name: '训练集队列 (N=8)', sourceId: src1.id });
  const projTable2 = await linkTable(proj.id, { name: '验证集队列 (N=6)', sourceId: src2.id });

  // Create Analysis A on projTable1 and materialize its summary table
  const anaA = await runAnalysis({
    projectId: proj.id,
    tableId: projTable1.id,
    type: 'hypothesis_test',
    name: 'TMB组间推断检验',
    groupField: 'group',
    fieldX: 'tmb'
  });
  await materializeAnalysisTable(proj.id, anaA.id, { which: 'summary', actor: 'human' });
  const anaAWithPrecip = analyses(proj.id).find(x => x.id === anaA.id);
  assert.equal(anaAWithPrecip.n, 8);
  assert.equal(anaAWithPrecip.precipitatedTables?.length, 1);

  // 1. Duplicate Analysis A -> Analysis B via catalog_edit tool
  const anaB = await callTool('catalog_edit', { action: 'duplicate', kind: 'analysis', id: anaA.id }, proj.id);
  assert.equal(anaB.name, 'TMB组间推断检验 (副本)');
  assert.equal(anaB.tableId, projTable1.id);
  assert.equal(anaB.fieldX, 'tmb');
  assert.equal(anaB.groupField, 'group');
  assert.equal(anaB.precipitatedTables, undefined, 'Duplicated analysis does not hijack original precipitated table');

  // 2. Switch Analysis B's source project table from projTable1 -> projTable2 via HTTP rerun endpoint!
  const switchedRes = await invokeRoute(`/api/workspace/${proj.id}/analyses/${anaB.id}/rerun`, 'POST', {
    tableId: projTable2.id
  });
  assert.equal(switchedRes.status, 200);
  assert.equal(switchedRes.body.tableId, projTable2.id);
  assert.equal(switchedRes.body.tableName, '验证集队列 (N=6)');
  assert.equal(switchedRes.body.sourceId, src2.id);
  assert.equal(switchedRes.body.n, 6);

  // 3. Edit Analysis B's parameter (change fieldX from tmb -> vaf_pct and rename) via HTTP rerun endpoint!
  const paramUpdated = await invokeRoute(`/api/workspace/${proj.id}/analyses/${anaB.id}/rerun`, 'POST', {
    tableId: projTable2.id,
    type: 'hypothesis_test',
    name: '验证集 VAF 组间检验',
    groupField: 'group',
    fieldX: 'vaf_pct',
    persistIntermediate: true
  });
  assert.equal(paramUpdated.status, 200);
  assert.equal(paramUpdated.body.name, '验证集 VAF 组间检验');
  assert.equal(paramUpdated.body.fieldX, 'vaf_pct');
  assert.equal(paramUpdated.body.precipitatedTables?.length, 1);

  // 4. Switch Analysis A's source table across different root sources even when it ALREADY has a precipitated summary table!
  const anaASwitched = await callTool('analysis_run', {
    analysis_id: anaA.id,
    type: 'hypothesis_test',
    table_id: projTable2.id,
    group_field: 'group',
    field_x: 'tmb',
    persist_intermediate: true
  }, proj.id);
  assert.equal(anaASwitched.tableId, projTable2.id);
  assert.equal(anaASwitched.n, 6);
  const refreshedAnaA = analyses(proj.id).find(x => x.id === anaA.id);
  assert.ok(
    !refreshedAnaA.precipitatedTables?.some(p => p.syncIssue),
    'Existing precipitated summary table refreshes cleanly without syncIssue when source table switches across root sources'
  );
  await flushGitSync();
});

test('per-model settings store independent API keys & headers across models and gateways without leaking secrets', () => {
  // 0. Legacy single-provider migration: an existing user's saved key is preserved when switching to a 2nd model
  store.put('settings', 'provider_profiles', { profiles: {} });
  store.put('settings', 'provider', {
    baseUrl: 'https://discovery-api.intern-ai.org.cn/v1',
    model: 'Sage-S2.1-Flash',
    apiKey: 'sage-legacy-key-111',
    wireApi: 'responses',
    reasoningEffort: 'high',
    requiresApiKey: true
  });

  // 1. Switch to a brand-new gateway without entering a key: must NOT carry over Sage's key to OpenAI
  const unconfiguredOpenAi = saveSettings({
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.2-sol',
    apiKey: '',
    wireApi: 'responses',
    reasoningEffort: 'xhigh',
    requiresApiKey: true
  });
  assert.equal(unconfiguredOpenAi.hasKey, false, 'Must not copy Sage API key to OpenAI gateway');
  assert.equal(unconfiguredOpenAi.configured, false);

  // 2. Save OpenAI's own key: both Sage and OpenAI now hold independent keys!
  const savedOpenAi = saveSettings({
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.2-sol',
    apiKey: 'sk-openai-key-222',
    wireApi: 'responses',
    reasoningEffort: 'xhigh',
    headers: { 'X-Org': 'openai-org-secret' },
    requiresApiKey: true
  });
  assert.equal(savedOpenAi.configured, true);
  assert.equal(savedOpenAi.hasKey, true);
  assert.equal(store.get('settings', 'provider').apiKey, 'sk-openai-key-222');

  // 3. Save DeepSeek as a 3rd model with its own key
  saveSettings({
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-v4-pro',
    apiKey: 'ds-key-333',
    wireApi: 'chat_completions',
    reasoningEffort: 'default',
    requiresApiKey: true
  });
  assert.equal(store.get('settings', 'provider').apiKey, 'ds-key-333');

  // 4. Switch back to Sage via blank apiKey form save -> restores sage-legacy-key-111 automatically!
  const backToSage = saveSettings({
    baseUrl: 'https://discovery-api.intern-ai.org.cn/v1',
    model: 'Sage-S2.1-Flash',
    apiKey: '',
    wireApi: 'responses',
    reasoningEffort: 'high',
    requiresApiKey: true
  });
  assert.equal(backToSage.configured, true);
  assert.equal(store.get('settings', 'provider').apiKey, 'sage-legacy-key-111');
  assert.deepEqual(store.get('settings', 'provider').headers, {}, 'Must not carry OpenAI custom headers onto Sage');

  // 5. Quick-switch back to OpenAI via activateProfileId -> restores sk-openai-key-222 & its headers!
  const openAiId = providerProfileKey('https://api.openai.com/v1', 'gpt-6.2-sol');
  const activatedOpenAi = saveSettings({ activateProfileId: openAiId });
  assert.equal(activatedOpenAi.model, 'gpt-6.2-sol');
  assert.equal(store.get('settings', 'provider').apiKey, 'sk-openai-key-222');
  assert.equal(store.get('settings', 'provider').headers['X-Org'], 'openai-org-secret');

  // 6. Same-gateway new model can reuse gateway key if blank, or store its own distinct key without overwriting sibling
  saveSettings({
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.2-mini',
    apiKey: '',
    wireApi: 'responses',
    reasoningEffort: 'low'
  });
  assert.equal(store.get('settings', 'provider').apiKey, 'sk-openai-key-222');

  saveSettings({
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.2-mini',
    apiKey: 'sk-openai-mini-dedicated-444',
    wireApi: 'responses',
    reasoningEffort: 'low'
  });
  assert.equal(store.get('settings', 'provider').apiKey, 'sk-openai-mini-dedicated-444');
  saveSettings({ activateProfileId: openAiId });
  assert.equal(store.get('settings', 'provider').apiKey, 'sk-openai-key-222', 'Sibling model key on same gateway stays intact');

  // 7. Public settings JSON must NEVER leak any raw apiKey or header value across all profiles
  const pubJson = JSON.stringify(publicSettings());
  assert.ok(!pubJson.includes('sage-legacy-key-111'));
  assert.ok(!pubJson.includes('sk-openai-key-222'));
  assert.ok(!pubJson.includes('ds-key-333'));
  assert.ok(!pubJson.includes('sk-openai-mini-dedicated-444'));
  assert.ok(!pubJson.includes('openai-org-secret'));
  assert.equal(publicSettings().profiles.length, 4);

  // 8. Delete active profile falls back cleanly to next configured profile
  const afterDel = saveSettings({ deleteProfileId: openAiId });
  assert.equal(afterDel.profiles.length, 3);
  assert.notEqual(afterDel.model, 'gpt-6.2-sol');
  assert.equal(afterDel.configured, true);
});
