import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { get, list, put, root } from './store.mjs';
import { pseudonymizeKey as installationPseudonymizeKey } from './projects.mjs';
import { precipitateDataset, cleanAndAuditDataset } from './pipeline.mjs';
import { resolveWsiPythonBin } from './wsi-bridge.mjs';

export const TOOL_PACKS_DIR = path.join(root, 'tool-packs');

function pseudonymizeKey(raw, salt = 'clinsaber-toolpack-v1') {
  return installationPseudonymizeKey(raw, salt);
}

export function validateToolPackManifest(manifest) {
  if (!manifest || typeof manifest !== 'object') throw new Error('Tool-Pack manifest 必须是 JSON 对象。');
  const id = String(manifest.id || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{1,63}$/.test(id)) {
    throw new Error('Tool-Pack id 必须为 2–64 位小写字母、数字、连字符或下划线。');
  }
  const zhName = String(manifest.name?.zh || manifest.name || '').trim();
  const enName = String(manifest.name?.en || manifest.name?.zh || manifest.name || '').trim();
  if (!zhName) throw new Error(`Tool-Pack (${id}) 缺少 name 名称声明。`);
  const narrow = manifest.narrowWaist || {};
  const patientKeyField = String(narrow.patientKeyField || 'patient_id').trim();
  if (!patientKeyField) throw new Error(`Tool-Pack (${id}) 必须在 narrowWaist.patientKeyField 声明独立患者假名列。`);

  const connector = manifest.connector || { type: 'http_json', endpoint: 'http://127.0.0.1:5000/extract' };
  if (connector.type === 'http_json') {
    const u = new URL(String(connector.endpoint || ''));
    if (!['127.0.0.1', 'localhost'].includes(u.hostname)) {
      throw new Error('为保障患者隐私不出域，Tool-Pack HTTP 连接器仅允许绑定本机回环地址 (127.0.0.1 / localhost)。');
    }
  }

  return {
    id,
    toolKey: String(manifest.toolKey || `pack:${id}`),
    version: String(manifest.version || '1.0.0'),
    author: String(manifest.author || 'ClinSaber Open Community'),
    modality: String(manifest.modality || 'Multimodal Clinical Tool'),
    name: { zh: zhName, en: enName },
    description: {
      zh: String(manifest.description?.zh || manifest.description || '').trim(),
      en: String(manifest.description?.en || manifest.description?.zh || manifest.description || '').trim()
    },
    acceptedFormats: Array.isArray(manifest.acceptedFormats) ? manifest.acceptedFormats.map(String) : [],
    capabilities: Array.isArray(manifest.capabilities) ? manifest.capabilities.map(String) : ['read', 'process'],
    externalViewerUrl: manifest.externalViewerUrl ? String(manifest.externalViewerUrl) : '',
    narrowWaist: {
      specimenField: String(narrow.specimenField || 'specimen_id'),
      patientKeyField,
      privacyMode: narrow.privacyMode === 'full' ? 'full' : 'schema_only',
      outputs: Array.isArray(narrow.outputs) ? narrow.outputs.map(String) : []
    },
    parameters: Array.isArray(manifest.parameters) ? manifest.parameters : [],
    connector
  };
}

export function listInstalledToolPacks() {
  const packs = new Map();
  if (existsSync(TOOL_PACKS_DIR)) {
    for (const ent of readdirSync(TOOL_PACKS_DIR, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const manifestFile = path.join(TOOL_PACKS_DIR, ent.name, 'tool-pack.json');
      if (!existsSync(manifestFile)) continue;
      try {
        const raw = JSON.parse(readFileSync(manifestFile, 'utf8'));
        const validated = validateToolPackManifest(raw);
        packs.set(validated.id, { ...validated, source: 'filesystem', packDir: path.join(TOOL_PACKS_DIR, ent.name) });
      } catch { /* skip malformed third-party pack */ }
    }
  }
  for (const rec of list('clinsaber_tool_pack')) {
    if (rec.deletedAt) continue;
    try {
      const validated = validateToolPackManifest(rec.manifest || rec);
      if (!packs.has(validated.id)) {
        packs.set(validated.id, { ...validated, source: 'registered', packDir: null });
      }
    } catch { /* ignore */ }
  }
  return [...packs.values()];
}

export function registerCommunityToolPack(projectId, manifestInput, actor = 'human') {
  const validated = validateToolPackManifest(manifestInput);
  if (validated.connector.type === 'local_script') {
    throw new Error('在线 JSON 注册仅支持本机 HTTP 连接器 (http_json)；本地脚本型工具包请直接放入仓库 tool-packs/<id>/ 目录。');
  }
  put('clinsaber_tool_pack', validated.id, { manifest: validated }, { actor, summary: `注册社区工具包：${validated.name.zh}`, projectId });
  const assetId = `${projectId}:tool:pack:${validated.id}`;
  const existing = get('tool_asset', assetId);
  put('tool_asset', assetId, {
    projectId,
    name: validated.name.zh,
    description: validated.description.zh,
    status: 'available',
    toolKey: `pack:${validated.id}`,
    packId: validated.id,
    builtin: false,
    folderId: existing?.folderId ?? null,
    url: validated.externalViewerUrl || '',
    deletedAt: null
  }, { actor, summary: `挂载工具包至工具库：${validated.name.zh}`, projectId });
  return validated;
}

export async function executeDeclarativeToolPack(projectId, packId, params = {}, actor = 'human') {
  const pack = listInstalledToolPacks().find(p => p.id === packId || p.toolKey === packId);
  if (!pack) throw new Error(`未找到已安装的工具包：${packId}`);

  let rawResult = null;
  if (pack.connector.type === 'http_json') {
    const u = new URL(pack.connector.endpoint);
    if (!['127.0.0.1', 'localhost'].includes(u.hostname)) {
      throw new Error('禁止连接非本机回环地址的外部工具服务。');
    }
    const r = await fetch(u.href, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId, params, narrowWaist: pack.narrowWaist }),
      signal: AbortSignal.timeout(60000)
    });
    rawResult = await r.json();
    if (!r.ok) throw new Error(rawResult?.error || `本机连接器返回 HTTP ${r.status}`);
  } else if (pack.connector.type === 'local_script') {
    if (!pack.packDir) throw new Error('本地脚本工具包缺少目录上下文。');
    const entryPath = path.resolve(pack.packDir, String(pack.connector.entry || 'worker.mjs'));
    if (!entryPath.startsWith(pack.packDir + path.sep) || !existsSync(entryPath)) {
      throw new Error('工具包入口脚本路径无效或不存在。');
    }
    const bin = pack.connector.runtime === 'python' ? resolveWsiPythonBin() : process.execPath;
    const res = spawnSync(bin, [entryPath], {
      cwd: pack.packDir,
      input: JSON.stringify({ params, narrowWaist: pack.narrowWaist }),
      encoding: 'utf8',
      timeout: 90000,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true
    });
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error((res.stderr || res.stdout || '工具包脚本执行失败').trim().slice(0, 280));
    }
    const lastLine = String(res.stdout || '').trim().split(/\r?\n/).at(-1) || '{}';
    rawResult = JSON.parse(lastLine);
  } else {
    throw new Error(`工具包 ${pack.id} 为专用交互工作台，请在其专属阅片与处理界面中运行。`);
  }

  const inputRows = Array.isArray(rawResult?.rows) ? rawResult.rows : [];
  if (!inputRows.length) throw new Error(`工具包「${pack.name.zh}」未返回任何结构化观测记录。`);

  const ptField = pack.narrowWaist.patientKeyField;
  const sanitizedRows = inputRows.map((r, idx) => {
    const copy = { ...r };
    copy[ptField] = pseudonymizeKey(copy[ptField] ?? copy.patient_id ?? copy.case_id ?? `ROW_${idx + 1}`);
    return copy;
  });

  const uniquePatients = new Set(sanitizedRows.map(r => r[ptField])).size;
  const tableName = String(params.tableName || rawResult.tableName || `${pack.name.zh} · 定量特征队列 (${sanitizedRows.length} 条)`).trim().slice(0, 110);

  const saved = await precipitateDataset({
    projectId,
    name: tableName,
    stage: 'raw',
    fields: Object.keys(sanitizedRows[0]),
    rows: sanitizedRows,
    originArea: 'tools',
    originKind: 'tool_pack',
    originId: pack.id,
    originName: `${pack.name.en} v${pack.version}`,
    transform: `toolpack_${pack.id}_schema_only`,
    visibility: 'private',
    privacyMode: pack.narrowWaist.privacyMode,
    actor,
    gitMessage: `通过工具包 ${pack.id} 沉淀多模态队列（${sanitizedRows.length} 行 · ${uniquePatients} 名独立患者）`
  });

  let cleanAudit = null;
  if (sanitizedRows.length > uniquePatients && saved.projectTable?.id) {
    cleanAudit = await cleanAndAuditDataset(projectId, {
      tableId: saved.projectTable.id,
      patientKeyField: ptField,
      persistIntermediate: true,
      actor
    });
  }
  const dedupTable = cleanAudit?.precipitatedTables?.find(t => t.role === 'patient_deduplicated');

  return {
    ok: true,
    packId: pack.id,
    tableName,
    records: sanitizedRows.length,
    uniquePatients,
    repeatUnitsDetected: sanitizedRows.length - uniquePatients,
    sourceId: saved.source.id,
    projectTableId: dedupTable?.projectTableId || saved.projectTable?.id,
    rawProjectTableId: saved.projectTable?.id,
    deduplicatedProjectTableId: dedupTable?.projectTableId || null,
    previewSummary: rawResult.summary || ''
  };
}
