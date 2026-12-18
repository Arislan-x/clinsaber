import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';

export const root = path.resolve(import.meta.dirname, '..');
export const dataDir = process.env.CLINSABER_DATA_DIR || process.env.MEDAGI_DATA_DIR || path.join(root, '.data');
mkdirSync(dataDir, { recursive: true });
export const events = new EventEmitter();
const dbPath = path.join(dataDir, 'clinsaber.sqlite');
const legacyDbPath = path.join(dataDir, 'medagi.sqlite');
if (!existsSync(dbPath) && existsSync(legacyDbPath)) {
  const legacyDb = new DatabaseSync(legacyDbPath);
  try {
    legacyDb.exec(`VACUUM INTO '${dbPath.replace(/'/g, "''")}';`);
  } finally {
    legacyDb.close();
  }
}
export const db = new DatabaseSync(dbPath);
db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS objects (kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, updated TEXT NOT NULL, PRIMARY KEY(kind,id));
CREATE TABLE IF NOT EXISTS versions (kind TEXT PRIMARY KEY, value INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS history (id TEXT PRIMARY KEY, kind TEXT, object_id TEXT, actor TEXT, summary TEXT, before_body TEXT, after_body TEXT, created TEXT, project_id TEXT);
CREATE TABLE IF NOT EXISTS messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, body TEXT, created TEXT);
CREATE INDEX IF NOT EXISTS messages_by_session ON messages(session_id,created);
CREATE TABLE IF NOT EXISTS chat_sessions (session_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chat_session_meta (session_id TEXT PRIMARY KEY, title TEXT, deleted_at TEXT);
INSERT OR IGNORE INTO chat_sessions (session_id,project_id,created,updated)
SELECT session_id,'followup',MIN(created),MAX(created) FROM messages GROUP BY session_id;
`);
const historyCols = db.prepare('PRAGMA table_info(history)').all();
if (!historyCols.some(c => c.name === 'project_id')) {
  db.exec('ALTER TABLE history ADD COLUMN project_id TEXT;');
}

for (const kind of ['data', 'literature', 'document']) db.prepare('INSERT OR IGNORE INTO versions(kind,value) VALUES (?,1)').run(kind);
export function version(kind) { return db.prepare('SELECT value FROM versions WHERE kind=?').get(kind)?.value || 1; }
export function versions() { return Object.fromEntries(db.prepare('SELECT kind,value FROM versions').all().map(r => [r.kind, r.value])); }
export function list(kind) { return db.prepare('SELECT * FROM objects WHERE kind=? ORDER BY updated DESC').all(kind).map(decode); }
export function get(kind, id) { const row = db.prepare('SELECT * FROM objects WHERE kind=? AND id=?').get(kind, id); return row ? decode(row) : null; }
function decode(row) { return { ...JSON.parse(row.body), id: row.id, version: row.version, updated: row.updated }; }

function inferProjectId(kind, id, body, previous) {
  if (body?.projectId) return body.projectId;
  if (previous?.projectId) return previous.projectId;
  if (kind === 'project') return String(id);
  if (id === 'manuscript' || id === 'demo-cohort' || id === 'followup') return 'followup';
  return null;
}

export function put(kind, id, body, { actor = 'human', summary = '已更新', expectedVersion, projectId } = {}) {
  const previous = get(kind, id);
  if (expectedVersion !== undefined && (previous?.version || 0) !== expectedVersion) throw Object.assign(new Error('内容已被修改，请刷新后再继续。'), { status: 409 });
  const clean = { ...body }; delete clean.id; delete clean.version; delete clean.updated;
  const stamp = new Date().toISOString();
  const nextVersion = (previous?.version || 0) + 1;
  db.prepare('INSERT INTO objects(kind,id,body,version,updated) VALUES (?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body,version=excluded.version,updated=excluded.updated').run(kind, id, JSON.stringify(clean), nextVersion, stamp);
  if (['literature', 'document'].includes(kind)) bump(kind);
  if (kind !== 'settings' && kind !== 'system') audit(kind, id, actor, summary, previous, { ...clean, version: nextVersion }, projectId ?? inferProjectId(kind, id, clean, previous));
  events.emit('change', { kind, id });
  return get(kind, id);
}

export function remove(kind, id, actor = 'human', projectId) {
  const before = get(kind, id);
  db.prepare('DELETE FROM objects WHERE kind=? AND id=?').run(kind, id);
  if (['literature', 'document'].includes(kind)) bump(kind);
  audit(kind, id, actor, '已删除', before, null, projectId ?? inferProjectId(kind, id, null, before));
  events.emit('change', { kind, id });
}

export function bump(kind) { db.prepare('INSERT INTO versions VALUES (?,2) ON CONFLICT(kind) DO UPDATE SET value=value+1').run(kind); events.emit('change', { kind: kind.startsWith('data:') ? 'data' : kind, version: version(kind) }); return version(kind); }

export function audit(kind, objectId, actor, summary, before, after, projectId = null) {
  db.prepare('INSERT INTO history(id,kind,object_id,actor,summary,before_body,after_body,created,project_id) VALUES (?,?,?,?,?,?,?,?,?)').run(
    randomUUID(), kind, String(objectId), actor, summary, before ? JSON.stringify(before) : null, after ? JSON.stringify(after) : null, new Date().toISOString(), projectId
  );
}

export function history(projectId) {
  if (!projectId) return db.prepare('SELECT id,kind,object_id,actor,summary,project_id,created FROM history ORDER BY created DESC LIMIT 100').all();
  if (projectId === 'followup') {
    return db.prepare("SELECT id,kind,object_id,actor,summary,project_id,created FROM history WHERE project_id='followup' OR project_id IS NULL ORDER BY created DESC LIMIT 100").all();
  }
  return db.prepare("SELECT id,kind,object_id,actor,summary,project_id,created FROM history WHERE project_id=? OR (project_id IS NULL AND kind IN ('source','literature','paper_edge')) ORDER BY created DESC LIMIT 100").all(projectId);
}

export function createChatSession(projectId) {
  const stamp = new Date().toISOString();
  const session = { session_id: randomUUID(), project_id: projectId, created: stamp, updated: stamp, title: '新会话' };
  db.prepare('INSERT INTO chat_sessions VALUES (?,?,?,?)').run(session.session_id, projectId, stamp, stamp);
  events.emit('change', { kind: 'chat_session' });
  return session;
}

export function chatSession(id) { return db.prepare('SELECT s.*,m.deleted_at FROM chat_sessions s LEFT JOIN chat_session_meta m USING(session_id) WHERE s.session_id=? AND m.deleted_at IS NULL').get(id); }

export function changeChatSession(id, { title, projectId, deleted = false }) {
  const record = chatSession(id); if (!record) throw Object.assign(new Error('会话不存在。'), { status: 404 });
  if (projectId) db.prepare('UPDATE chat_sessions SET project_id=?,updated=? WHERE session_id=?').run(projectId, new Date().toISOString(), id);
  if (title !== undefined || deleted) db.prepare('INSERT INTO chat_session_meta VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET title=COALESCE(excluded.title,title),deleted_at=excluded.deleted_at').run(id, title ?? null, deleted ? new Date().toISOString() : null);
  events.emit('change', { kind: 'chat_session' });
  return { ok: true };
}

export function addMessage(sessionId, role, body, projectId) {
  const existing = db.prepare('SELECT project_id FROM chat_sessions WHERE session_id=?').get(sessionId);
  const ownerProject = projectId || existing?.project_id || 'followup';
  const m = { id: randomUUID(), session_id: sessionId, role, body, created: new Date().toISOString() };
  db.prepare('INSERT INTO messages VALUES (?,?,?,?,?)').run(m.id, sessionId, role, JSON.stringify(body), m.created);
  db.prepare('INSERT INTO chat_sessions VALUES (?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET updated=excluded.updated').run(sessionId, ownerProject, m.created, m.created);
  events.emit('chat', m);
  return m;
}

export function updateMessage(id, patchBody) {
  const row = db.prepare('SELECT * FROM messages WHERE id=?').get(id);
  if (!row) return null;
  const nextBody = { ...JSON.parse(row.body), ...patchBody };
  db.prepare('UPDATE messages SET body=? WHERE id=?').run(JSON.stringify(nextBody), id);
  const updated = { ...row, body: nextBody };
  events.emit('chat', updated);
  return updated;
}

export function messages(sessionId) { return db.prepare('SELECT * FROM messages WHERE session_id=? ORDER BY created').all(sessionId).map(r => ({ ...r, body: JSON.parse(r.body) })); }

export function sessions(projectId = 'followup') {
  return db.prepare(`SELECT s.*, COALESCE(meta.title,
    (SELECT NULLIF(substr(trim(COALESCE(NULLIF(trim(json_extract(m.body,'$.text')),''), json_extract(m.body,'$.refs[0].name'))),1,80),'') FROM messages m WHERE m.session_id=s.session_id AND m.role='user' ORDER BY m.created,m.rowid LIMIT 1),
    (SELECT '示例研究流程' FROM messages m WHERE m.session_id=s.session_id AND json_extract(m.body,'$.demo')=1 LIMIT 1),
    '新会话') AS title FROM chat_sessions s LEFT JOIN chat_session_meta meta USING(session_id) WHERE s.project_id=? AND meta.deleted_at IS NULL ORDER BY s.updated DESC,s.rowid DESC`).all(projectId);
}

if (!get('project', 'followup')) put('project', 'followup', { name: '胶质瘤术后随访研究', description: '院内术后随访与生存队列 · 模拟病例', filter: { group: 'all', minAge: 18, includedOnly: true, rules: [] }, documentId: 'manuscript', browserUrl: 'https://pubmed.ncbi.nlm.nih.gov/' }, { projectId: 'followup', summary: '初始化随访研究项目' });
if (!get('document', 'manuscript')) put('document', 'manuscript', { projectId: 'followup', title: '术后随访研究 · 工作稿', content: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '胶质瘤术后随访研究' }] }, { type: 'paragraph', content: [{ type: 'text', text: '这是一份可直接编辑、持续保存的研究工作稿。当前病例均为模拟数据，用于验证队列筛选变更、R 统计快照与文稿结果全链路追溯。' }] }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '研究目的' }] }, { type: 'paragraph', content: [{ type: 'text', text: '比较常规随访与强化随访队列的基线特征及生存结局，并记录每次纳入标准调整对应的数据快照版本、R 脚本与统计结论。' }] }, { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '方法与结果' }] }, { type: 'paragraph', content: [{ type: 'text', text: '运行统计分析后可将图表与结论链接至此处；当底层队列纳入条件改变时，文稿会自动标识待重算或待核验状态。' }] }] }, analysisIds: [], analysisLinks: {}, citationIds: [] }, { summary: '创建示例研究工作稿', projectId: 'followup' });
const seeds = [
  {
    id: 'who-cns',
    title: 'The 2021 WHO Classification of Tumors of the Central Nervous System: a summary',
    authors: 'Louis DN, Perry A, Wesseling P, Brat DJ, Cree IA, Figarella-Branger D, et al.',
    year: 2021,
    journal: 'Neuro-Oncology',
    doi: '10.1093/neuonc/noab106',
    url: 'https://doi.org/10.1093/neuonc/noab106',
    status: 'included',
    evidenceTier: 'in_use',
    notes: 'WHO CNS5 核心分类标准；确立组织形态与分子标志物（IDH1/2、1p/19q、CDKN2A/B、TERTp、EGFR、+7/-10）整合诊断体系。',
    tags: 'WHO CNS5,整合诊断,分类标准',
    verified: true,
    claims: [
      { id: 'c-who-1', statement: '成人型弥漫性胶质瘤按 IDH 突变与 1p/19q 共缺失状态划分为星形细胞瘤（IDH突变型）、少突胶质细胞瘤（IDH突变伴1p/19q共缺失）及胶质母细胞瘤（IDH野生型）三大主体。', status: 'in_use', polarity: 'positive', domain: '诊断标准', condition: '成人型弥漫性胶质瘤' },
      { id: 'c-who-2', statement: '当组织学表现与关键分子特征不一致时，整合诊断以决定性分子遗传学改变为优先判读依据（分层报告模式）。', status: 'in_use', polarity: 'positive', domain: '分子标志物', condition: '组织学-分子冲突病例' }
    ]
  },
  {
    id: 'rano',
    title: 'Updated response assessment criteria for high-grade gliomas: response assessment in neuro-oncology working group',
    authors: 'Wen PY, Macdonald DR, Reardon DA, Cloughesy TF, Sorensen AG, Galanis E, et al.',
    year: 2010,
    journal: 'Journal of Clinical Oncology',
    doi: '10.1200/JCO.2009.26.3541',
    url: 'https://doi.org/10.1200/JCO.2009.26.3541',
    status: 'included',
    evidenceTier: 'in_use',
    notes: '高级别胶质瘤术后影像随访与疗效评价标准（RANO），结合 T1 增强靶病灶、T2/FLAIR 非增强病变及激素剂量综合判读。',
    tags: 'RANO,术后随访,影像评估',
    verified: true,
    claims: [
      { id: 'c-rano-1', statement: '放化疗后 12 周内新发或增大的增强病灶需警惕假性进展（Pseudoprogression），除非位于放射野之外或经病理证实，不宜单凭单次 MRI 判定真性进展。', status: 'in_use', polarity: 'conditional', domain: '治疗反应', condition: 'TMZ同步放化疗后 ≤12周' }
    ]
  }
];
if (!get('system', 'seeded')) { for (const paper of seeds) put('literature', paper.id, paper, { summary: '导入示例参考文献' }); put('system', 'seeded', { yes: true }); }
