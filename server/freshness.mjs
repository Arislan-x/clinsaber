import { get, put, audit } from './store.mjs';
import { projectOf, projectAssets, projectDataset, tables } from './projects.mjs';
import { analyses } from './analysis.mjs';

const VALID_MODES = new Set(['enforce', 'warn', 'off']);

export function getDeliveryMode(projectId) {
  projectOf(projectId);
  const rec = get('settings', `delivery_check:${projectId}`);
  const mode = rec?.mode;
  return VALID_MODES.has(mode) ? mode : 'enforce';
}

export function setDeliveryMode(projectId, mode, actor = 'human') {
  projectOf(projectId);
  const clean = String(mode || '').trim().toLowerCase();
  if (!VALID_MODES.has(clean)) {
    throw Object.assign(new Error('无效的交付新鲜度检查模式，仅支持 enforce、warn 或 off。'), { status: 400 });
  }
  const previousMode = getDeliveryMode(projectId);
  put('settings', `delivery_check:${projectId}`, {
    projectId,
    mode: clean,
    updatedAt: new Date().toISOString()
  }, { actor, summary: `切换交付新鲜度门控模式：${previousMode} → ${clean}`, projectId });
  audit(
    'delivery_mode',
    `delivery_check:${projectId}`,
    actor,
    `切换交付新鲜度门控模式：${previousMode} → ${clean}`,
    { mode: previousMode },
    { mode: clean },
    projectId
  );
  return { mode: clean };
}

/**
 * Strictly read-only assessment of whether deliverables (documents, derived/intermediate tables,
 * linked R analyses, or email attachments) match the current cohort data and latest analysis runs.
 * Never auto-recomputes, never mutates assets, and never creates Git commits.
 */
export async function assessDeliveryFreshness(projectId, { documentId, tableIds, analysisIds, attachments } = {}) {
  projectOf(projectId);
  const mode = getDeliveryMode(projectId);
  const checkedAt = new Date().toISOString();
  const projectAnalyses = analyses(projectId);
  const analysisById = new Map(projectAnalyses.map(a => [a.id, a]));
  const datasetCache = new Map();
  const items = [];
  const seenKeys = new Set();

  const addItem = (kind, id, name, reason, fix, dedupTag = '') => {
    const key = `${kind}:${id}:${dedupTag || reason}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    items.push({ kind, id: String(id || ''), name: String(name || id || ''), reason, fix });
  };

  async function loadDataset(tid) {
    if (!tid) return null;
    if (datasetCache.has(tid)) return datasetCache.get(tid);
    try {
      const ds = await projectDataset(projectId, tid);
      datasetCache.set(tid, ds);
      return ds;
    } catch {
      datasetCache.set(tid, null);
      return null;
    }
  }

  async function checkAnalysis(aid, contextDoc = null) {
    const a = analysisById.get(aid) || get('analysis', aid);
    if (!a || a.deletedAt) {
      addItem(
        'analysis',
        aid,
        aid,
        contextDoc ? `文稿「${contextDoc.title}」引用的统计分析已不存在或已删除` : `统计分析 ${aid} 已不存在或已删除`,
        contextDoc
          ? '移除文稿中失效的统计链接，或重新运行 analysis_run 并运行 document_sync_analysis 更新文稿'
          : '重新运行 analysis_run 生成最新的统计分析',
        'missing'
      );
      return { stale: true, analysis: null, dataset: null };
    }
    if (a.status !== 'complete') {
      addItem(
        'analysis',
        a.id,
        a.name,
        `统计分析「${a.name}」尚未完成（当前状态：${a.status}）`,
        '等待分析完成或重新运行 analysis_run',
        'incomplete'
      );
      return { stale: true, analysis: a, dataset: null };
    }
    const ds = await loadDataset(a.tableId);
    if (!ds) {
      addItem(
        'analysis',
        a.id,
        a.name,
        `统计分析「${a.name}」所依赖的队列数据表已不存在`,
        '检查数据表引用并重新运行 analysis_run',
        'missing_table'
      );
      return { stale: true, analysis: a, dataset: null };
    }
    const filterChanged = a.filter && ds.table?.filter
      ? JSON.stringify(a.filter) !== JSON.stringify(ds.table.filter)
      : false;
    const fpMismatch = Boolean(a.sourceFingerprint && ds.fingerprint && a.sourceFingerprint !== ds.fingerprint);
    const verMismatch = a.sourceVersion != null && ds.version != null && Number(a.sourceVersion) !== Number(ds.version);
    const stale = Boolean(a.stale || ds.upstreamStale || fpMismatch || verMismatch || filterChanged);
    if (stale) {
      const why = ds.upstreamStale
        ? `统计分析「${a.name}」所基于的中间表已落后于上游原始数据`
        : filterChanged
          ? `统计分析「${a.name}」的队列筛选条件已变更`
          : `统计分析「${a.name}」落后于当前队列版本（分析基于 v${a.sourceVersion ?? '?'}，当前队列 v${ds.version ?? '?'}）`;
      const fix = ds.upstreamStale
        ? '运行 data_clean_and_precipitate 刷新中间表，然后重新运行 analysis_run 并运行 document_sync_analysis'
        : contextDoc
          ? '重新运行 analysis_run（或重算分析）并运行 document_sync_analysis 更新文稿中的统计快照'
          : '重新运行 analysis_run 更新统计结果';
      addItem('analysis', a.id, a.name, why, fix, 'stale');
    }
    return { stale, analysis: a, dataset: ds };
  }

  async function checkDocument(docId) {
    const doc = get('document', docId);
    if (!doc || doc.deletedAt) return;
    if (doc.bilingual?.enabled && doc.bilingual?.needsSync) {
      addItem(
        'document',
        doc.id,
        doc.title,
        `双语对照文稿「${doc.title}」左/右栏存在未同步修改，尚未完成 1:1 双语对齐`,
        '运行 document_bilingual_sync 同步 1:1 中英对照文稿',
        'bilingual_needs_sync'
      );
    }
    for (const aid of doc.analysisIds || []) {
      const { stale, analysis: a, dataset: ds } = await checkAnalysis(aid, doc);
      if (stale || !a) continue;
      const link = doc.analysisLinks?.[aid];
      if (!link) continue;
      const runMismatch = Boolean(link.runId && (a.runId || a.id) && link.runId !== (a.runId || a.id));
      const linkFpMismatch = Boolean(link.sourceFingerprint && ds?.fingerprint && link.sourceFingerprint !== ds.fingerprint);
      const linkVerMismatch = link.sourceVersion != null && ds?.version != null && Number(link.sourceVersion) !== Number(ds.version);
      if (runMismatch || linkFpMismatch || linkVerMismatch) {
        addItem(
          'document',
          doc.id,
          doc.title,
          `文稿「${doc.title}」中嵌入的「${a.name}」统计快照（#${String(link.runId || '').slice(0, 8)}）早于最新运行（#${String(a.runId || a.id).slice(0, 8)}）`,
          '运行 document_sync_analysis 更新文稿中的统计快照',
          `doc_link:${aid}`
        );
      }
    }
  }

  async function checkTable(tid) {
    const ds = await loadDataset(tid);
    if (!ds) return;
    const tName = ds.table?.name || tid;
    if (ds.upstreamStale) {
      addItem(
        'table',
        tid,
        tName,
        `数据表「${tName}」的上游原始表已更新，当前表已过期`,
        '运行 data_clean_and_precipitate 或 analysis_materialize_table 刷新该表',
        'upstream_stale'
      );
      return;
    }
    const lineage = ds.lineageMeta;
    const isDerivedFromAnalysis = (ds.stage === 'derived' || ds.table?.stage === 'derived' || lineage?.originArea === 'analysis') && lineage?.originId;
    if (isDerivedFromAnalysis) {
      const a = analysisById.get(lineage.originId) || get('analysis', lineage.originId);
      if (!a || a.deletedAt) {
        addItem(
          'table',
          tid,
          tName,
          `派生结果表「${tName}」对应的来源统计分析已不存在`,
          '重新运行 analysis_run 并运行 analysis_materialize_table 生成最新派生表',
          'derived_missing_analysis'
        );
        return;
      }
      const { stale: analysisStale } = await checkAnalysis(a.id);
      const runMismatch = Boolean(lineage.originRunId && a.runId && lineage.originRunId !== a.runId);
      const ptRef = (a.precipitatedTables || []).find(pt => pt.tableId === tid);
      const ptOutdated = Boolean(ptRef && ((ptRef.runId && a.runId && ptRef.runId !== a.runId) || ptRef.syncIssue));
      if (analysisStale || runMismatch || ptOutdated) {
        addItem(
          'table',
          tid,
          tName,
          `派生表「${tName}」早于统计分析「${a.name}」的最新运行或当前队列版本`,
          '运行 analysis_materialize_table 重新沉淀最新统计结果表',
          'derived_stale'
        );
      }
    }
  }

  async function checkFile(fileId) {
    const f = get('document_file', fileId);
    if (!f || f.deletedAt) return;
    if (f.sourceDocumentId) {
      await checkDocument(f.sourceDocumentId);
    }
    if (f.format === 'pptx') {
      const spec = get('pptx_deck_spec', f.id);
      const slideAnalysisIds = [...new Set((spec?.slides || []).map(s => s.analysisId).filter(Boolean))];
      for (const aid of slideAnalysisIds) {
        await checkAnalysis(aid);
      }
    }
  }

  const hasExplicitScope = Boolean(
    documentId ||
    (Array.isArray(tableIds) && tableIds.length > 0) ||
    (Array.isArray(analysisIds) && analysisIds.length > 0) ||
    (Array.isArray(attachments) && attachments.length > 0)
  );

  if (!hasExplicitScope) {
    for (const d of projectAssets('document', projectId)) {
      await checkDocument(d.id);
    }
    for (const t of tables(projectId)) {
      const stage = t.stage || get('source', t.sourceId)?.stage || 'raw';
      if (stage === 'derived' || stage === 'intermediate') {
        await checkTable(t.id);
      }
    }
    for (const a of projectAnalyses) {
      await checkAnalysis(a.id);
    }
  } else {
    if (documentId) await checkDocument(documentId);
    for (const tid of tableIds || []) await checkTable(tid);
    for (const aid of analysisIds || []) await checkAnalysis(aid);
    for (const att of attachments || []) {
      if (!att || !att.id) continue;
      if (att.kind === 'document') await checkDocument(att.id);
      else if (att.kind === 'table') await checkTable(att.id);
      else if (att.kind === 'analysis') await checkAnalysis(att.id);
      else if (att.kind === 'file') await checkFile(att.id);
    }
  }

  const ok = items.length === 0;
  const summary = ok
    ? '所有关联统计快照、派生表与双语文稿均为最新。'
    : `检测到 ${items.length} 项内容已过期：${items.slice(0, 3).map(i => `${i.name}（${i.reason}）`).join('；')}${items.length > 3 ? ` 等共 ${items.length} 项` : ''}`;

  return { ok, checkedAt, items, summary, mode };
}

export async function enforceDeliveryFreshness(projectId, scope = {}, {
  allowStale = false,
  staleReason = '',
  actor = 'human',
  action = 'delivery'
} = {}) {
  const mode = getDeliveryMode(projectId);
  if (mode === 'off') {
    return { ok: true, mode: 'off', warnings: [], overridden: false, staleReason: '' };
  }
  const assessment = await assessDeliveryFreshness(projectId, scope);
  if (assessment.ok) {
    return { ok: true, mode, warnings: [], overridden: false, staleReason: '', assessment };
  }
  if (mode === 'warn') {
    return {
      ok: true,
      mode: 'warn',
      warnings: assessment.items,
      freshnessWarnings: assessment.items,
      overridden: false,
      staleReason: '',
      assessment
    };
  }

  // enforce mode with stale items
  const cleanReason = String(staleReason || '').trim().slice(0, 300);
  if (allowStale === true) {
    if (!cleanReason) {
      const errMsg = '强制交付过期内容必须提供非空原因（staleReason）。';
      throw Object.assign(new Error(errMsg), {
        status: 400,
        body: {
          error: errMsg,
          code: 'STALE_DELIVERY',
          staleItems: assessment.items
        }
      });
    }
    audit(
      'delivery_override',
      `${action}:${scope.documentId || scope.tableIds?.[0] || scope.analysisIds?.[0] || 'project'}`,
      actor,
      `覆盖交付新鲜度检查（${action}）：${cleanReason}`,
      null,
      {
        action,
        staleReason: cleanReason,
        staleItems: assessment.items.map(i => ({ kind: i.kind, id: i.id, name: i.name, reason: i.reason }))
      },
      projectId
    );
    return {
      ok: true,
      mode: 'enforce',
      warnings: assessment.items,
      overridden: true,
      staleReason: cleanReason,
      assessment
    };
  }

  const fixLines = assessment.items.map(i => `- [${i.kind}] ${i.name}：${i.reason}。建议修复：${i.fix}`).join('\n');
  const message = `交付新鲜度检查未通过（存在 ${assessment.items.length} 项过期内容，已阻止交付）：\n${fixLines}`;
  throw Object.assign(new Error(message), {
    status: 409,
    body: {
      error: message,
      code: 'STALE_DELIVERY',
      staleItems: assessment.items
    }
  });
}
