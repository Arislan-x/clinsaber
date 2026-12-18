import { randomBytes, createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { dataDir, audit, bump, version, events, get, put, list } from './store.mjs';

export const baserowUrl = process.env.BASEROW_URL || 'http://127.0.0.1:8320';
const configPath = path.join(dataDir, 'baserow.local.json');
let config = existsSync(configPath) ? JSON.parse(readFileSync(configPath, 'utf8')) : { email: 'demo@clinsaber.local', password: randomBytes(24).toString('hex') };
let jwt = null;
let ready = false;
let setupPromise;
let offlineUntil = 0;

export const fieldLabels = {
  patient_id: '病例编号',
  case_id: '病例编号',
  sample_id: '样本编号',
  age: '年龄',
  sex: '性别',
  group: '随访分组',
  grade: '病理分级',
  who_grade: 'WHO 分级',
  histology: '组织学形态',
  hist_diagnosis: '原组织学诊断',
  who_cns5_diagnosis: 'WHO CNS5 整合诊断',
  idh_status: 'IDH 状态',
  codel_1p19q: '1p/19q 共缺失',
  mgmt_methylation: 'MGMT 甲基化',
  tert_promoter: 'TERT 启动子',
  cdkn2a_del: 'CDKN2A/B 纯合缺失',
  egfr_amp: 'EGFR 扩增',
  chr7_gain_chr10_loss: '+7/-10 染色体改变',
  methylation_class: 'DNA 甲基化分型簇',
  calibrated_score: '分类器校准分值',
  concordance: '形态-甲基化关系',
  location: '解剖部位',
  tmz_chemo: 'TMZ 化疗',
  months: '随访月数',
  os_months: '总生存期(月)',
  event: '终点事件',
  os_event: '死亡事件',
  last_visit: '最近随访',
  followup_status: '随访状态',
  included: '纳入研究',
  notes: '备注'
};

export function seedRows() {
  return Array.from({ length: 100 }, (_, i) => ({
    patient_id: `DEMO-${String(i + 1).padStart(3, '0')}`,
    age: 22 + ((i * 17) % 53),
    sex: i % 3 === 0 ? '女' : '男',
    group: i % 2 ? '常规随访' : '强化随访',
    grade: ['2级', '3级', '4级'][i % 3],
    months: Number((3 + ((i * 19) % 330) / 10).toFixed(1)),
    event: i % 7 === 0 || i % 11 === 0,
    last_visit: i % 9 === 0 ? null : `2026-${String(8 + (i % 4)).padStart(2, '0')}-${String(1 + (i % 20)).padStart(2, '0')}`,
    followup_status: i % 9 === 0 ? '待随访' : i % 13 === 0 ? '需补充' : '已完成',
    included: i % 17 !== 0,
    notes: '模拟病例 · 不含真实患者信息'
  }));
}

function inferFieldType(name, values) {
  const nonEmpty = values.filter(v => v !== null && v !== undefined && v !== '');
  if (!nonEmpty.length) return name === 'last_visit' ? 'date' : 'text';
  if (nonEmpty.every(v => typeof v === 'boolean')) return 'boolean';
  if (nonEmpty.every(v => typeof v === 'number' && Number.isFinite(v))) return 'number';
  if (nonEmpty.every(v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v))) return 'date';
  return 'text';
}

function buildFieldsFromRows(rows, explicitNames) {
  const names = explicitNames || Object.keys(rows[0] || {}).filter(k => k !== 'id' && k !== 'order');
  return names.map((name, i) => ({
    id: i + 1,
    name,
    type: inferFieldType(name, rows.map(r => r[name])),
    label: fieldLabels[name] || name
  }));
}

function mirrorKey(tableKey) { return 'local-table:' + tableKey; }

function hydrateFromAnalysisSnapshots(tableId) {
  try {
    const src = list('source').find(s => !s.parentId && s.tableId === tableId);
    if (!src) return null;
    const tblIds = new Set(list('project_table').filter(t => t.sourceId === src.id && !t.rowIds).map(t => t.id));
    const candidates = list('analysis')
      .filter(a => tblIds.has(a.tableId) && a.runId)
      .sort((a, b) => (b.n || 0) - (a.n || 0));
    for (const cand of candidates) {
      const csvPath = path.join(dataDir, 'analyses', cand.runId, 'cohort.csv');
      if (existsSync(csvPath)) {
        const parsed = Papa.parse(readFileSync(csvPath, 'utf8'), { header: true, skipEmptyLines: true, dynamicTyping: true });
        if (parsed.data?.length) {
          const rows = parsed.data.map((r, idx) => ({ ...r, id: Number(r.id) || idx + 1 }));
          const fieldNames = (parsed.meta.fields || []).filter(k => k !== 'id' && k !== 'order');
          return { fields: buildFieldsFromRows(rows, fieldNames), rows };
        }
      }
    }
  } catch { }
  return null;
}

function getLocalTable(tableId) {
  const resolvedId = tableId ?? config.tableId ?? 'default';
  const key = (!tableId || tableId === config.tableId) ? 'data' : 'data:' + resolvedId;
  let stored = get('system', mirrorKey(key));
  if (!stored) {
    if (key === 'data') {
      const rows = seedRows().map((r, idx) => ({ id: idx + 1, ...r }));
      stored = put('system', mirrorKey(key), { name: '模拟随访病例', fields: buildFieldsFromRows(rows), rows });
    } else {
      const hydrated = hydrateFromAnalysisSnapshots(Number(resolvedId));
      if (hydrated) {
        stored = put('system', mirrorKey(key), { name: '本地缓存表', ...hydrated });
      } else {
        throw new Error('底层数据表离线且尚无本地镜像。');
      }
    }
  }
  const fields = (stored.fields || []).map((f, i) => ({
    id: f.id || i + 1,
    name: f.name,
    type: f.type || 'text',
    label: fieldLabels[f.name] || f.label || f.name
  }));
  return { key, tableId: resolvedId, fields, rows: stored.rows || [], name: stored.name || '数据表' };
}

function saveLocalTable(key, payload, { dirty = false } = {}) {
  const existing = get('system', mirrorKey(key));
  const localDirty = dirty ? true : Boolean(payload.localDirty ?? false);
  put('system', mirrorKey(key), {
    name: payload.name || existing?.name || '数据表',
    fields: payload.fields,
    rows: payload.rows,
    localDirty,
    ...(localDirty ? { dirtyAt: new Date().toISOString() } : {})
  });
}

function syncFingerprint(key, rows) {
  const hash = createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  const fpKey = key === 'data' ? 'dataset-fingerprint' : 'dataset-fingerprint:' + key.slice(5);
  const previousHash = get('system', fpKey)?.hash;
  if (previousHash && previousHash !== hash) bump(key);
  if (previousHash !== hash) put('system', fpKey, { hash });
}

function isNetworkUnavailable(err) {
  const msg = String(err?.cause?.code || err?.code || err?.message || '');
  return /ECONNREFUSED|ECONNRESET|ETIMEDOUT|UND_ERR|fetch failed|AbortError|timeout/i.test(msg);
}

async function isBaserowAvailable() {
  if (Date.now() < offlineUntil) return false;
  try {
    const r = await fetch(baserowUrl + '/api/_health/', { signal: AbortSignal.timeout(900) });
    if (r.ok || r.status < 500) return true;
  } catch {
    try {
      const r2 = await fetch(baserowUrl + '/api/workspaces/', { signal: AbortSignal.timeout(900) });
      if (r2.status < 500) return true;
    } catch { }
  }
  offlineUntil = Date.now() + 12000;
  return false;
}

async function request(route, options = {}, retry = true) {
  const response = await fetch(baserowUrl + route, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(jwt ? { Authorization: `JWT ${jwt}` } : {}), ...options.headers },
    signal: AbortSignal.timeout(15000)
  });
  if (response.status === 401 && retry) { jwt = null; await login(); return request(route, options, false); }
  if (!response.ok) { const body = await response.text(); throw new Error(`数据库请求失败（${response.status}）：${body.slice(0, 280)}`); }
  return response.status === 204 ? null : response.json();
}

async function login() {
  const r = await request('/api/user/token-auth/', { method: 'POST', body: JSON.stringify({ email: config.email, password: config.password }) }, false);
  jwt = r.token || r.access_token;
}
function saveConfig() { writeFileSync(configPath, JSON.stringify(config, null, 2), { mode: 0o600 }); }

export function ensureDatabase() {
  if (ready) return Promise.resolve();
  if (setupPromise) return setupPromise;
  setupPromise = setup().catch(err => {
    if (isNetworkUnavailable(err)) {
      offlineUntil = Date.now() + 12000;
      getLocalTable(undefined);
      events.emit('change', { kind: 'data' });
      return;
    }
    throw err;
  }).finally(() => { setupPromise = null; });
  return setupPromise;
}

async function setup() {
  if (!(await isBaserowAvailable())) {
    getLocalTable(undefined);
    events.emit('change', { kind: 'data' });
    return;
  }
  if (!existsSync(configPath)) {
    const response = await fetch(baserowUrl + '/api/user/', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'ClinSaber Demo', email: config.email, password: config.password, authenticate: true }), signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error('数据库正在初始化，稍后点击重试。');
    const result = await response.json(); jwt = result.token || result.access_token; saveConfig();
  }
  if (!jwt) await login();
  if (!config.workspaceId) { const workspaces = await request('/api/workspaces/'); const w = workspaces.find(x => x.name === 'ClinSaber Demo' || x.name === 'MedAGI Demo') || await request('/api/workspaces/', { method: 'POST', body: JSON.stringify({ name: 'ClinSaber Demo' }) }); config.workspaceId = w.id; saveConfig(); }
  if (!config.databaseId) { const apps = await request(`/api/applications/workspace/${config.workspaceId}/`); const a = apps.find(x => x.name === '持续病例资产') || await request(`/api/applications/workspace/${config.workspaceId}/`, { method: 'POST', body: JSON.stringify({ name: '持续病例资产', type: 'database' }) }); config.databaseId = a.id; saveConfig(); }
  if (!config.tableId) { const tables = await request(`/api/database/tables/database/${config.databaseId}/`); const t = tables.find(x => x.name === '模拟随访病例') || await request(`/api/database/tables/database/${config.databaseId}/`, { method: 'POST', body: JSON.stringify({ name: '模拟随访病例', fill_example: false }) }); config.tableId = t.id; saveConfig(); }
  const fields = await request(`/api/database/fields/table/${config.tableId}/`);
  const primary = fields.find(f => f.primary);
  if (primary?.name !== 'patient_id') await request(`/api/database/fields/${primary.id}/`, { method: 'PATCH', body: JSON.stringify({ name: 'patient_id', type: 'text' }) });
  const definitions = { age: { type: 'number', number_decimal_places: 0 }, sex: { type: 'text' }, group: { type: 'text' }, grade: { type: 'text' }, months: { type: 'number', number_decimal_places: 1 }, event: { type: 'boolean' }, last_visit: { type: 'date' }, followup_status: { type: 'text' }, included: { type: 'boolean' }, notes: { type: 'long_text' } };
  for (const [name, def] of Object.entries(definitions)) if (!fields.some(f => f.name === name)) await request(`/api/database/fields/table/${config.tableId}/`, { method: 'POST', body: JSON.stringify({ name, ...def }) });
  const existing = await request(`/api/database/rows/table/${config.tableId}/?user_field_names=true&size=200`);
  if (!config.seeded) {
    for (const row of existing.results.filter(r => !r.age && !r.group && !r.notes)) await request(`/api/database/rows/table/${config.tableId}/${row.id}/`, { method: 'DELETE' });
    for (const field of fields.filter(f => ['Notes', 'Active'].includes(f.name))) await request(`/api/database/fields/${field.id}/`, { method: 'DELETE' });
    await request(`/api/database/rows/table/${config.tableId}/batch/?user_field_names=true`, { method: 'POST', body: JSON.stringify({ items: seedRows() }) }); config.seeded = true; saveConfig();
  }
  ready = true; events.emit('change', { kind: 'data' });
}

function dataKey(tableId) { return (!tableId || tableId === config.tableId) ? 'data' : 'data:' + tableId; }
export const dataVersionFor = tableId => version(dataKey(tableId));

export async function readData(tableId) {
  const online = await isBaserowAvailable();
  if (online && !(typeof tableId === 'number' && tableId >= 900000)) {
    try {
      await ensureDatabase();
      const targetId = tableId ?? config.tableId;
      const key = dataKey(targetId);
      const [result, fieldsRaw] = await Promise.all([
        request(`/api/database/rows/table/${targetId}/?user_field_names=true&size=200`),
        request(`/api/database/fields/table/${targetId}/`)
      ]);
      const rows = [...result.results];
      let page = 2;
      while (rows.length < result.count) {
        const next = await request(`/api/database/rows/table/${targetId}/?user_field_names=true&size=200&page=${page++}`);
        if (!next.results.length) throw new Error('数据列表发生变化，请重新读取。');
        rows.push(...next.results);
      }
      const mappedFields = fieldsRaw.map(f => ({ id: f.id, name: f.name, type: f.type, label: fieldLabels[f.name] || f.name }));
      const existingMirror = get('system', mirrorKey(key));
      if (existingMirror?.localDirty) {
        console.warn(`[baserow] Skipping online mirror overwrite for locally modified offline table "${key}" (dirtyAt=${existingMirror.dirtyAt || 'unknown'}) to prevent silent data loss.`);
        const local = getLocalTable(tableId);
        syncFingerprint(local.key, local.rows);
        return { rows: local.rows, count: local.rows.length, fields: local.fields, version: version(local.key), url: '', engine: 'sqlite-local', localDirty: true };
      }
      saveLocalTable(key, { fields: mappedFields, rows }, { dirty: false });
      syncFingerprint(key, rows);
      return { rows, count: result.count, fields: mappedFields, version: version(key), url: `${baserowUrl}/database/${config.databaseId}/table/${targetId}`, engine: 'baserow' };
    } catch (e) {
      if (!isNetworkUnavailable(e)) throw e;
      offlineUntil = Date.now() + 12000;
    }
  }
  const local = getLocalTable(tableId);
  syncFingerprint(local.key, local.rows);
  return { rows: local.rows, count: local.rows.length, fields: local.fields, version: version(local.key), url: '', engine: 'sqlite-local' };
}

export async function updateRow(id, patch, { expectedVersion, actor = 'human', tableId, projectId = null } = {}) {
  const current = await readData(tableId);
  if (expectedVersion !== undefined && expectedVersion !== current.version) throw Object.assign(new Error('数据已更新，请基于最新版本重试。'), { status: 409 });
  const before = current.rows.find(r => r.id === Number(id));
  if (!before) throw Object.assign(new Error('病例不存在。'), { status: 404 });
  const valid = Object.fromEntries(Object.entries(patch).filter(([k]) => current.fields.some(f => f.name === k)));
  if (!Object.keys(valid).length) throw new Error('没有可修改的字段。');
  const rowLabel = before.patient_id ?? before.case_id ?? before.sample_id ?? id;

  if (current.engine === 'baserow') {
    const targetId = tableId ?? config.tableId;
    // Re-check version immediately before PATCH to narrow the Baserow OCC TOCTOU window
    // (residual risk: Baserow REST API does not support native conditional If-Match headers).
    if (expectedVersion !== undefined) {
      const preflight = await readData(targetId);
      if (preflight.version !== expectedVersion) throw Object.assign(new Error('数据已更新，请基于最新版本重试。'), { status: 409 });
    }
    const result = await request(`/api/database/rows/table/${targetId}/${id}/?user_field_names=true`, { method: 'PATCH', body: JSON.stringify(valid) });
    audit('data', id, actor, `更新 ${rowLabel}：${Object.keys(valid).map(k => fieldLabels[k] || k).join('、')}`, before, result, projectId);
    await readData(targetId);
    return { row: result, version: version(dataKey(targetId)) };
  }

  const local = getLocalTable(tableId);
  const updatedRow = { ...before, ...valid };
  const nextRows = local.rows.map(r => r.id === Number(id) ? updatedRow : r);
  saveLocalTable(local.key, { ...local, rows: nextRows }, { dirty: true });
  audit('data', id, actor, `更新 ${rowLabel}：${Object.keys(valid).map(k => fieldLabels[k] || k).join('、')}`, before, updatedRow, projectId);
  syncFingerprint(local.key, nextRows);
  return { row: updatedRow, version: version(local.key) };
}

export async function addRow(row, actor = 'human', tableId, projectId = null) {
  const current = await readData(tableId);
  if (current.engine === 'baserow') {
    const targetId = tableId ?? config.tableId;
    const result = await request(`/api/database/rows/table/${targetId}/?user_field_names=true`, { method: 'POST', body: JSON.stringify(row) });
    audit('data', result.id, actor, '添加数据记录', null, result, projectId);
    await readData(targetId);
    await import('./sparks.mjs').then(m => m.reevaluateDormantSparks({ tableNumberId: targetId })).catch(() => {});
    return result;
  }
  const local = getLocalTable(tableId);
  const nextId = local.rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1;
  const created = { id: nextId, ...Object.fromEntries(local.fields.map(f => [f.name, row[f.name] ?? null])) };
  const nextRows = [...local.rows, created];
  saveLocalTable(local.key, { ...local, rows: nextRows }, { dirty: true });
  audit('data', created.id, actor, '添加数据记录', null, created, projectId);
  syncFingerprint(local.key, nextRows);
  await import('./sparks.mjs').then(m => m.reevaluateDormantSparks({ tableNumberId: tableId ?? null })).catch(() => {});
  return created;
}

export async function batchUpdateRows(updates, { expectedVersion, actor = 'human', tableId, projectId = null, summary } = {}) {
  if (!Array.isArray(updates) || !updates.length) throw new Error('请提供至少一条待更新记录。');
  const current = await readData(tableId);
  if (expectedVersion !== undefined && expectedVersion !== current.version) {
    throw Object.assign(new Error('数据已更新，请基于最新版本重试。'), { status: 409 });
  }
  const validFieldNames = new Set(current.fields.map(f => f.name));
  const patchByRowId = new Map();
  const touchedFields = new Set();

  for (const item of updates) {
    const rid = Number(item.row_id ?? item.id);
    if (!Number.isFinite(rid) || !current.rows.some(r => r.id === rid)) {
      throw Object.assign(new Error(`记录 #${item.row_id ?? item.id} 不存在。`), { status: 404 });
    }
    const cleanPatch = Object.fromEntries(
      Object.entries(item.patch || {}).filter(([k]) => validFieldNames.has(k))
    );
    if (Object.keys(cleanPatch).length) {
      patchByRowId.set(rid, { ...(patchByRowId.get(rid) || {}), ...cleanPatch });
      for (const k of Object.keys(cleanPatch)) touchedFields.add(k);
    }
  }
  if (!patchByRowId.size) throw new Error('没有可修改的有效字段。');

  const auditSummary = summary || `批量更新 ${patchByRowId.size} 条记录（字段：${[...touchedFields].slice(0, 6).map(k => fieldLabels[k] || k).join('、')}${touchedFields.size > 6 ? ' 等' : ''}）`;

  if (current.engine === 'baserow') {
    const targetId = tableId ?? config.tableId;
    // Narrow Baserow TOCTOU window by re-checking version immediately prior to batch PATCH
    // (residual risk: Baserow REST API lacks server-side optimistic locking).
    if (expectedVersion !== undefined) {
      const preflight = await readData(targetId);
      if (preflight.version !== expectedVersion) throw Object.assign(new Error('数据已更新，请基于最新版本重试。'), { status: 409 });
    }
    const entries = [...patchByRowId.entries()].map(([id, patch]) => ({ id, ...patch }));
    for (let i = 0; i < entries.length; i += 100) {
      await request(`/api/database/rows/table/${targetId}/batch/?user_field_names=true`, {
        method: 'PATCH',
        body: JSON.stringify({ items: entries.slice(i, i + 100) })
      });
    }
    audit('data', 'batch', actor, auditSummary, { count: entries.length }, { fields: [...touchedFields], count: entries.length }, projectId);
    const refreshed = await readData(targetId);
    return { updatedCount: entries.length, fields: [...touchedFields], version: refreshed.version };
  }

  const local = getLocalTable(tableId);
  const nextRows = local.rows.map(r => {
    const patch = patchByRowId.get(Number(r.id));
    return patch ? { ...r, ...patch } : r;
  });
  saveLocalTable(local.key, { ...local, rows: nextRows }, { dirty: true });
  audit('data', 'batch', actor, auditSummary, { count: patchByRowId.size }, { fields: [...touchedFields], count: patchByRowId.size }, projectId);
  syncFingerprint(local.key, nextRows);
  return { updatedCount: patchByRowId.size, fields: [...touchedFields], version: version(local.key) };
}

export async function addField(name, type = 'text', tableId, actor = 'human', projectId = null) {
  if (!name?.trim() || !['text', 'long_text', 'number', 'boolean', 'date'].includes(type)) throw new Error('请输入有效的字段名称和类型。');
  const trimmed = name.trim();
  if (['id', 'order'].includes(trimmed.toLowerCase())) throw new Error('id 和 order 为系统保留字段名。');
  const current = await readData(tableId);
  const existingField = current.fields.find(f => f.name === trimmed);
  if (existingField) return existingField;
  if (current.engine === 'baserow') {
    const targetId = tableId ?? config.tableId;
    const result = await request(`/api/database/fields/table/${targetId}/`, { method: 'POST', body: JSON.stringify({ name: trimmed, type, ...(type === 'number' ? { number_decimal_places: 4 } : {}) }) });
    bump(dataKey(targetId));
    audit('data', 'schema', actor, `添加字段：${trimmed}`, null, { name: trimmed, type }, projectId);
    await readData(targetId);
    return result;
  }
  const local = getLocalTable(tableId);
  const normalizedType = type === 'long_text' ? 'text' : type;
  const newField = { id: local.fields.reduce((m, f) => Math.max(m, f.id || 0), 0) + 1, name: trimmed, type: normalizedType, label: fieldLabels[trimmed] || trimmed };
  const nextFields = [...local.fields, newField];
  const nextRows = local.rows.map(r => ({ ...r, [newField.name]: null }));
  saveLocalTable(local.key, { ...local, fields: nextFields, rows: nextRows }, { dirty: true });
  bump(local.key);
  audit('data', 'schema', actor, `添加字段：${trimmed}`, null, { name: trimmed, type: normalizedType }, projectId);
  return newField;
}

export async function importRows(rows, tableId) {
  const current = await readData(tableId);
  if (current.engine === 'baserow') {
    const targetId = tableId ?? config.tableId;
    for (let i = 0; i < rows.length; i += 100) await request(`/api/database/rows/table/${targetId}/batch/?user_field_names=true`, { method: 'POST', body: JSON.stringify({ items: rows.slice(i, i + 100) }) });
    await readData(targetId);
    await import('./sparks.mjs').then(m => m.reevaluateDormantSparks({ tableNumberId: targetId })).catch(() => {});
    return { count: rows.length };
  }
  const local = getLocalTable(tableId);
  let maxId = local.rows.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);
  const added = rows.map(r => ({ id: ++maxId, ...r }));
  const nextRows = [...local.rows, ...added];
  saveLocalTable(local.key, { ...local, rows: nextRows }, { dirty: true });
  syncFingerprint(local.key, nextRows);
  await import('./sparks.mjs').then(m => m.reevaluateDormantSparks({ tableNumberId: tableId ?? null })).catch(() => {});
  return { count: rows.length };
}

export async function createDataTable(name, fields, rows) {
  if (!name?.trim() || !fields?.length || fields.length > 100 || fields.some(f => !f || f.length > 120 || ['id', 'order'].includes(f.toLowerCase()))) {
    throw new Error('CSV 必须有有效的字段名（id 和 order 为系统字段）。');
  }
  if (await isBaserowAvailable()) {
    await ensureDatabase();
    const table = await request(`/api/database/tables/database/${config.databaseId}/`, { method: 'POST', body: JSON.stringify({ name: name.trim().slice(0, 120), fill_example: false }) });
    try {
      const existing = await request(`/api/database/fields/table/${table.id}/`);
      const examples = await request(`/api/database/rows/table/${table.id}/?size=200`);
      for (const row of examples.results) await request(`/api/database/rows/table/${table.id}/${row.id}/`, { method: 'DELETE' });
      for (const field of existing.filter(f => !f.primary)) await request(`/api/database/fields/${field.id}/`, { method: 'DELETE' });
      await request(`/api/database/fields/${existing.find(f => f.primary).id}/`, { method: 'PATCH', body: JSON.stringify({ name: fields[0], type: 'text' }) });
      for (const field of fields.slice(1)) {
        const values = rows.map(r => r[field]).filter(v => v != null && v !== '');
        const isIsoDate = values.length && values.every(v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v));
        const hasMultilineOrLong = values.some(v => typeof v === 'string' && (/[\r\n]/.test(v) || v.length > 200));
        const type = values.length && values.every(v => typeof v === 'boolean') ? 'boolean' : values.length && values.every(v => typeof v === 'number') ? 'number' : isIsoDate ? 'date' : hasMultilineOrLong ? 'long_text' : 'text';
        await addField(field, type, table.id);
      }
      await importRows(rows.map(r => ({ ...r, [fields[0]]: String(r[fields[0]] ?? '').replace(/[\r\n]+/g, ' ') })), table.id);
      return table.id;
    } catch (e) { await request(`/api/database/tables/${table.id}/`, { method: 'DELETE' }).catch(() => { }); throw e; }
  }

  // Native SQLite fallback table creation when Docker/Baserow is offline
  const seq = (get('system', 'local-table-seq')?.next || 900001);
  put('system', 'local-table-seq', { next: seq + 1 });
  const key = 'data:' + seq;
  const typedFields = buildFieldsFromRows(rows, fields);
  const numberedRows = rows.map((r, i) => ({ id: i + 1, ...r, [fields[0]]: String(r[fields[0]] ?? '') }));
  saveLocalTable(key, { name: name.trim().slice(0, 120), fields: typedFields, rows: numberedRows });
  syncFingerprint(key, numberedRows);
  return seq;
}

export async function replaceTableSnapshot(tableId, fields, rows, { actor = 'human', summary = '切换/回滚数据表 Git 版本', projectId = null, expectedVersion } = {}) {
  const current = await readData(tableId);
  if (expectedVersion !== undefined && expectedVersion !== current.version) {
    throw Object.assign(new Error('结果表已被修改。'), { status: 409 });
  }
  const normalizedFields = fields.map((f, i) => (typeof f === 'string'
    ? { id: i + 1, name: f, type: i === 0 ? 'text' : inferFieldType(f, rows.map(row => row[f])), label: fieldLabels[f] || f }
    : { id: f.id || i + 1, name: f.name, type: f.type || 'text', label: fieldLabels[f.name] || f.label || f.name }));

  if (current.engine === 'baserow') {
    const targetId = tableId ?? config.tableId;
    const existingFieldMap = new Map(current.fields.map(f => [f.name, f]));
    for (const f of normalizedFields) {
      if (!existingFieldMap.has(f.name)) {
        const vals = rows.map(r => r[f.name]).filter(v => v != null && v !== '');
        const isLong = f.type === 'text' && vals.some(v => typeof v === 'string' && (/[\r\n]/.test(v) || v.length > 200));
        await addField(f.name, isLong ? 'long_text' : f.type, targetId, actor, projectId);
      }
    }
    const targetFieldSet = new Set(normalizedFields.map(f => f.name));
    for (const oldF of current.fields) {
      if (!targetFieldSet.has(oldF.name) && oldF.id !== current.fields[0]?.id) {
        await request(`/api/database/fields/${oldF.id}/`, { method: 'DELETE' }).catch(() => { });
      }
    }
    const currentIds = new Set(current.rows.map(r => r.id));
    const targetIds = new Set(rows.map(r => r.id));
    for (const curRow of current.rows) {
      if (!targetIds.has(curRow.id)) {
        await request(`/api/database/rows/table/${targetId}/${curRow.id}/`, { method: 'DELETE' });
      }
    }
    const toUpdate = [];
    const toCreate = [];
    for (const r of rows) {
      const payload = Object.fromEntries(normalizedFields.map(f => [f.name, r[f.name] ?? null]));
      if (currentIds.has(r.id)) toUpdate.push({ id: r.id, ...payload });
      else toCreate.push(payload);
    }
    for (let i = 0; i < toUpdate.length; i += 100) {
      await request(`/api/database/rows/table/${targetId}/batch/?user_field_names=true`, { method: 'PATCH', body: JSON.stringify({ items: toUpdate.slice(i, i + 100) }) });
    }
    if (toCreate.length) await importRows(toCreate, targetId);
    bump(dataKey(targetId));
    audit('data', 'vcs', actor, summary, { count: current.rows.length }, { count: rows.length, fields: normalizedFields.map(f => f.name) }, projectId);
    return readData(targetId);
  }

  const local = getLocalTable(tableId);
  const nextRows = rows.map((r, i) => ({
    id: Number(r.id) || i + 1,
    ...Object.fromEntries(normalizedFields.map(f => [f.name, r[f.name] ?? null]))
  }));
  saveLocalTable(local.key, { name: local.name, fields: normalizedFields, rows: nextRows }, { dirty: true });
  bump(local.key);
  syncFingerprint(local.key, nextRows);
  audit('data', 'vcs', actor, summary, { count: local.rows.length }, { count: nextRows.length, fields: normalizedFields.map(f => f.name) }, projectId);
  return readData(tableId);
}
