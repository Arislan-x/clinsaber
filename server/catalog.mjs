import { randomUUID } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { dataDir, get, list, put, remove, changeChatSession, chatSession } from './store.mjs';
import { createDataTable } from './baserow.mjs';
import {
  areas, owner, projectOf, projectAssets, projectDataset, projectRootId, ensureProjectRoots,
  sourceOf, sourceProtection, sources, sharedSources, sourceDataset, saveSource,
  createFolder, folderSlot, linkPaper, linkTable, resolveTable,
  createProjectRecord, emptyFilter, renameProject, setProjectDeleted, describeFilter
} from './projects.mjs';
import { computeCiteKey, computeShortCite } from './zotero.mjs';
import { activeTableEditTimes, commitAssetVersion } from './vcs.mjs';
import {
  getRecordedRelPath,
  isPreviewableFileFormat,
  projectAreaRelPath,
  resolveProjectFileDiskPath,
  syncAllProjectsExplicitFilesystem,
  syncProjectExplicitFilesystem,
  validateAndResolveProjectDir,
  writeProjectFileBlob
} from './project-fs.mjs';

const names = { data: '数据库', literature: '文献库', analysis: '统计分析', document: '文稿', browser: '浏览器', tools: '工具库' };
const kinds = {
  table: ['project_table', 'data', 'collectionId', 'name'],
  paper: ['paper_link', 'literature', 'folderId', 'title'],
  analysis: ['analysis', 'analysis', 'folderId', 'name'],
  document: ['document', 'document', 'folderId', 'title'],
  file: ['document_file', 'document', 'folderId', 'title'],
  bookmark: ['bookmark', 'browser', 'folderId', 'name'],
  tool: ['tool_asset', 'tools', 'folderId', 'name']
};
const absent = message => Object.assign(new Error(message), { status: 404 });
const nameOf = input => { const text = String(input ?? '').trim().slice(0, 120); if (!text) throw new Error('请输入名称。'); return text; };
const active = kind => list(kind).filter(x => !x.deletedAt);

export function catalogState() {
  syncAllProjectsExplicitFilesystem({ scanDisk: true });
  const projects = active('project').sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id));
  for (const p of projects) {
    if (!get('tool_asset', p.id + ':tool:compiler')
      || !get('tool_asset', p.id + ':tool:wsi')
      || !get('tool_asset', p.id + ':tool:igv')
      || ['DICOM', '病灶测量计算器'].includes(get('tool_asset', p.id + ':tool:dicom')?.name)
      || get('tool_asset', p.id + ':tool:r')?.name === 'R 统计分析') {
      ensureProjectRoots(p);
    }
  }
  const tableEdits = activeTableEditTimes();
  const view = {};
  for (const area of areas) {
    view[area] = projects.map(p => {
      const folders = projectAssets('asset_folder', p.id).filter(f => f.area === area);
      const root = folders.find(f => f.isRoot) || { id: projectRootId(p.id, area), name: p.name, isRoot: true, area, projectId: p.id, parentId: null };
      const items = [];
      for (const [kind, [collection, scope, placement, label]] of Object.entries(kinds)) {
        if (scope !== area) continue;
        for (const item of projectAssets(collection, p.id)) {
          const paper = kind === 'paper' ? get('literature', item.paperId) : null;
          if (kind === 'paper' && (!paper || paper.deletedAt)) continue;
          const isBuiltin = Boolean(item.builtin || (kind === 'tool' && String(item.id).includes(':tool:')));
          const tableStage = kind === 'table' ? (item.stage || get('source', item.sourceId)?.stage) : undefined;
          const isFilteredTable = kind === 'table' && (
            (Array.isArray(item.rowIds) && item.rowIds.length > 0) ||
            (item.filter && describeFilter(item.filter) !== '全部记录（未设排除条件）') ||
            Boolean(get('source', item.sourceId)?.parentId)
          );
          const paperCite = paper ? (paper.shortCite || computeShortCite(paper)) : undefined;
          const rowEdit = kind === 'table' ? tableEdits.get(item.id) : undefined;
          const itemRelPath = kind === 'analysis'
            ? getRecordedRelPath('analysis', item.id)
            : kind === 'document'
              ? getRecordedRelPath('document', item.id)
              : kind === 'file'
                ? getRecordedRelPath('document_file', item.id)
                : null;
          items.push({
            id: item.id,
            assetId: paper?.id || item.id,
            name: paper ? paperCite : item[label],
            fullTitle: paper?.title,
            updated: rowEdit && rowEdit > item.updated ? rowEdit : paper?.updated || item.updated || item.createdAt,
            created: paper?.createdAt || item.createdAt || item.lineageMeta?.precipitatedAt,
            kind,
            area,
            projectId: p.id,
            folderId: item[placement] || null,
            sourceId: item.sourceId,
            builtin: isBuiltin,
            toolKey: item.toolKey,
            ...(itemRelPath ? { relPath: itemRelPath } : {}),
            ...(kind === 'file' ? { previewable: isPreviewableFileFormat(item.format) } : {}),
            tag: kind === 'file'
              ? (item.format || 'BIN').toUpperCase()
              : kind === 'document'
                ? '原生'
                : kind === 'paper'
                ? (paper.journal ? String(paper.journal).slice(0, 18) : String(paper.year || ''))
                : kind === 'tool' && isBuiltin
                  ? '内置'
                  : kind === 'table' && tableStage === 'intermediate'
                    ? '中间表'
                    : kind === 'table' && tableStage === 'derived'
                      ? '派生表'
                      : kind === 'table' && isFilteredTable
                        ? '子集'
                        : undefined
          });
        }
      }
      const rootRelPath = (area === 'analysis' || area === 'document') ? projectAreaRelPath(p.id, area, null) : null;
      return {
        id: p.id,
        name: p.name,
        root: rootRelPath ? { ...root, relPath: rootRelPath } : root,
        folders: folders.filter(f => !f.isRoot).map(f => {
          const fRel = (area === 'analysis' || area === 'document') ? getRecordedRelPath(`folder:${area}`, f.id) : null;
          return fRel ? { ...f, relPath: fRel } : f;
        }),
        items
      };
    });
  }
  return {
    areas: view,
    sources: sharedSources(),
    literature: active('literature').map(p => ({
      id: p.id,
      name: p.title,
      shortCite: p.shortCite || computeShortCite(p),
      citeKey: p.citeKey || computeCiteKey(p),
      journal: p.journal || '',
      year: p.year,
      hasAbstract: Boolean(p.abstract && String(p.abstract).trim()),
      status: p.status || 'pending',
      evidenceTier: p.evidenceTier || 'in_use',
      claimCount: Array.isArray(p.claims) ? p.claims.length : 0
    })),
    labels: names
  };
}

export function createTool(projectId, { name, url = '', description = '', folderId = null, status = 'link' }) {
  projectOf(projectId); folderId = folderSlot(projectId, 'tools', folderId); name = nameOf(name);
  if (url) { const u = new URL(url); if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('工具地址必须是 HTTP 或 HTTPS。'); url = u.href; }
  return put('tool_asset', randomUUID(), { projectId, name, url, description: String(description).slice(0, 500), folderId, builtin: false, status: ['available', 'planned', 'link'].includes(status) ? status : 'link' }, { summary: '添加扩展工具', projectId });
}

function ensureOrigin(kind, id, projectId) {
  const record = get(kind, id);
  if (!record || record.deletedAt || (projectId && owner(record) !== projectId)) throw absent('找不到该资产。');
  return record;
}
function write(kind, record, patch, actor, summary, projectId) {
  return put(kind, record.id, { ...record, ...patch }, { expectedVersion: record.version, actor, summary, projectId: projectId ?? record.projectId });
}
function folderChildren(folder) {
  return active('asset_folder').some(f => f.parentId === folder.id) || Object.values(kinds).some(([kind, area, field]) => area === folder.area && active(kind).some(x => x[field] === folder.id));
}
function cycle(projectId, area, from, target) {
  const visited = new Set();
  while (target) { if (target === from || visited.has(target)) throw new Error('不能把目录移动到自身或其下级。'); visited.add(target); target = folderSlot(projectId, area, get('asset_folder', target)?.parentId); }
}
function reorderProject(id, beforeId) {
  projectOf(id);
  if (beforeId && beforeId !== '__end__') projectOf(beforeId);
  if (id === beforeId) return { ok: true };
  const order = active('project').sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id)).filter(p => p.id !== id);
  const moving = get('project', id);
  if (!beforeId || beforeId === '__end__') order.push(moving);
  else order.splice(order.findIndex(p => p.id === beforeId), 0, moving);
  for (let rank = 0; rank < order.length; rank++) if (order[rank].rank !== rank) put('project', order[rank].id, { ...order[rank], rank }, { summary: '调整项目排序', projectId: order[rank].id });
  return { ok: true };
}

export function nextCopyName(baseName, existingNames = [], { preserveExt = false, maxLen = 120 } = {}) {
  const existing = new Set((existingNames || []).map(x => String(x || '').trim()));
  const raw = String(baseName || '').trim();
  if (preserveExt) {
    const m = raw.match(/^(.*?)(\.[A-Za-z0-9]{1,8})$/);
    const rawStem = m && m[1] ? m[1] : raw;
    const ext = m && m[1] ? m[2] : '';
    const stem = rawStem.replace(/\s*\((?:副本|Copy)(?:\s+\d+)?\)$/i, '').trim() || rawStem || '未命名';
    for (let n = 1; n <= 999; n++) {
      const suffix = n === 1 ? ' (副本)' : ` (副本 ${n})`;
      const candidate = stem.slice(0, Math.max(1, maxLen - suffix.length - ext.length)) + suffix + ext;
      if (!existing.has(candidate)) return candidate;
    }
    return `${stem.slice(0, Math.max(1, maxLen - 12 - ext.length))} (${randomUUID().slice(0, 6)})${ext}`;
  }
  const stem = raw.replace(/\s*\((?:副本|Copy)(?:\s+\d+)?\)$/i, '').trim() || raw || '未命名';
  for (let n = 1; n <= 999; n++) {
    const suffix = n === 1 ? ' (副本)' : ` (副本 ${n})`;
    const candidate = stem.slice(0, Math.max(1, maxLen - suffix.length)) + suffix;
    if (!existing.has(candidate)) return candidate;
  }
  return `${stem.slice(0, Math.max(1, maxLen - 12))} (${randomUUID().slice(0, 6)})`;
}

async function duplicateProjectAsset({
  kind, id, projectId, targetProjectId = projectId, folderId, name, actor = 'human',
  keepOriginalName = false, tableMap = null, analysisMap = null, docMap = null
}) {
  if (kind === 'paper') {
    const linkRec = ensureOrigin('paper_link', id, projectId);
    const destFolder = folderId !== undefined ? folderSlot(targetProjectId, 'literature', folderId) : (targetProjectId === projectId ? folderSlot(projectId, 'literature', linkRec.folderId) : null);
    const linked = linkPaper(targetProjectId, { paperId: linkRec.paperId, folderId: destFolder });
    return { ...linked, kind: 'paper', assetId: linkRec.paperId, area: 'literature', projectId: targetProjectId, folderId: destFolder };
  }

  if (kind === 'table') {
    const record = ensureOrigin('project_table', id, projectId);
    const resolved = resolveTable(projectId, id);
    const siblings = projectAssets('project_table', targetProjectId).map(t => t.name);
    const copyName = name ? nameOf(name) : keepOriginalName ? record.name : nextCopyName(record.name, siblings);
    const destFolder = folderId !== undefined
      ? folderSlot(targetProjectId, 'data', folderId)
      : (targetProjectId === projectId ? folderSlot(projectId, 'data', record.collectionId) : null);
    const baseLineage = record.lineageMeta ? structuredClone(record.lineageMeta) : null;
    const created = await linkTable(targetProjectId, {
      name: copyName,
      sourceId: record.sourceId,
      collectionId: destFolder,
      rowIds: Array.isArray(resolved.rowIds) ? [...resolved.rowIds] : null,
      columns: Array.isArray(resolved.columns) ? [...resolved.columns] : null,
      filter: structuredClone(resolved.filter || emptyFilter),
      stage: record.stage,
      lineageMeta: baseLineage ? { ...baseLineage, copiedFromTableId: record.id } : null,
      actor
    });
    await commitAssetVersion('table', created.id, {
      projectId: targetProjectId,
      actor,
      message: `自「${record.name}」创建项目表副本「${created.name}」`
    });
    return { ...created, kind: 'table', assetId: created.id, area: 'data', projectId: targetProjectId, folderId: created.collectionId };
  }

  if (kind === 'analysis') {
    const record = ensureOrigin('analysis', id, projectId);
    const siblings = projectAssets('analysis', targetProjectId).map(a => a.name);
    const copyName = name ? nameOf(name) : keepOriginalName ? record.name : nextCopyName(record.name, siblings);
    const destFolder = folderId !== undefined
      ? folderSlot(targetProjectId, 'analysis', folderId)
      : (targetProjectId === projectId ? folderSlot(projectId, 'analysis', record.folderId) : null);
    const newId = randomUUID();
    const newRunId = randomUUID();
    const oldRunDir = path.join(dataDir, 'analyses', record.runId || record.id);
    const newRunDir = path.join(dataDir, 'analyses', newRunId);
    if (existsSync(oldRunDir)) {
      mkdirSync(path.dirname(newRunDir), { recursive: true });
      cpSync(oldRunDir, newRunDir, { recursive: true });
    }
    let mappedTableId = record.tableId;
    let mappedTableName = record.tableName;
    if (tableMap && record.tableId && tableMap.has(record.tableId)) {
      mappedTableId = tableMap.get(record.tableId);
      mappedTableName = get('project_table', mappedTableId)?.name || mappedTableName;
    } else if (targetProjectId !== projectId) {
      const targetTables = projectAssets('project_table', targetProjectId);
      const matched = targetTables.find(t => t.sourceId === record.sourceId) || targetTables[0];
      if (matched) {
        mappedTableId = matched.id;
        mappedTableName = matched.name;
      }
    }
    const { id: _ignoreId, version: _ignoreVer, deletedAt: _ignoreDel, precipitatedTables: _ignorePrecip, syncError: _ignoreErr, ...rest } = structuredClone(record);
    const created = put('analysis', newId, {
      ...rest,
      name: copyName,
      projectId: targetProjectId,
      folderId: destFolder,
      tableId: mappedTableId,
      tableName: mappedTableName,
      runId: newRunId,
      deletedAt: null
    }, { actor, summary: `创建统计分析副本：${copyName}`, projectId: targetProjectId });
    syncProjectExplicitFilesystem(targetProjectId, { scanDisk: false });
    return { ...created, kind: 'analysis', assetId: created.id, area: 'analysis', projectId: targetProjectId, folderId: destFolder };
  }

  if (kind === 'document') {
    const record = ensureOrigin('document', id, projectId);
    const siblings = projectAssets('document', targetProjectId).map(d => d.title);
    const copyTitle = name ? nameOf(name) : keepOriginalName ? record.title : nextCopyName(record.title, siblings);
    const destFolder = folderId !== undefined
      ? folderSlot(targetProjectId, 'document', folderId)
      : (targetProjectId === projectId ? folderSlot(projectId, 'document', record.folderId) : null);
    let nextAnalysisIds = [];
    let nextAnalysisLinks = {};
    if (targetProjectId === projectId) {
      nextAnalysisIds = [...(record.analysisIds || [])];
      nextAnalysisLinks = structuredClone(record.analysisLinks || {});
    } else if (analysisMap) {
      nextAnalysisIds = (record.analysisIds || []).map(aid => analysisMap.get(aid)).filter(Boolean);
      for (const [oldAid, snap] of Object.entries(record.analysisLinks || {})) {
        const mappedAid = analysisMap.get(oldAid);
        if (mappedAid) {
          const mappedAnalysis = get('analysis', mappedAid);
          nextAnalysisLinks[mappedAid] = {
            ...structuredClone(snap),
            ...(mappedAnalysis?.runId ? { runId: mappedAnalysis.runId } : {})
          };
        }
      }
    }
    const created = put('document', randomUUID(), {
      projectId: targetProjectId,
      title: copyTitle,
      folderId: destFolder,
      content: structuredClone(record.content || { type: 'doc', content: [{ type: 'paragraph' }] }),
      ...(record.citationStyle ? { citationStyle: record.citationStyle } : {}),
      ...(record.bilingual ? { bilingual: structuredClone(record.bilingual) } : {}),
      analysisIds: nextAnalysisIds,
      analysisLinks: nextAnalysisLinks,
      citationIds: [...(record.citationIds || [])],
      deletedAt: null
    }, { actor, summary: `创建研究文稿副本：${copyTitle}`, projectId: targetProjectId });
    await commitAssetVersion('document', created.id, {
      projectId: targetProjectId,
      actor,
      message: `自「${record.title}」创建研究文稿副本「${created.title}」`
    });
    return { ...created, name: created.title, kind: 'document', assetId: created.id, area: 'document', projectId: targetProjectId, folderId: destFolder };
  }

  if (kind === 'file') {
    const record = ensureOrigin('document_file', id, projectId);
    const siblings = projectAssets('document_file', targetProjectId).map(f => f.title);
    const copyTitle = name
      ? String(name).trim().slice(0, 220) || record.title
      : keepOriginalName
        ? record.title
        : nextCopyName(record.title, siblings, { preserveExt: true, maxLen: 220 });
    const destFolder = folderId !== undefined
      ? folderSlot(targetProjectId, 'document', folderId)
      : (targetProjectId === projectId ? folderSlot(projectId, 'document', record.folderId) : null);
    const newId = randomUUID();
    const oldBlob = resolveProjectFileDiskPath(record, projectId);
    const { id: _ignoreId, version: _ignoreVer, deletedAt: _ignoreDel, ...rest } = structuredClone(record);
    const mappedSourceDocId = rest.sourceDocumentId
      ? (docMap?.get(rest.sourceDocumentId) ?? (targetProjectId === projectId ? rest.sourceDocumentId : undefined))
      : undefined;
    const created = put('document_file', newId, {
      ...rest,
      projectId: targetProjectId,
      folderId: destFolder,
      title: copyTitle,
      diskDiscovered: undefined,
      ...(mappedSourceDocId ? { sourceDocumentId: mappedSourceDocId } : { sourceDocumentId: undefined }),
      deletedAt: null
    }, { actor, summary: `创建文件副本：${copyTitle}`, projectId: targetProjectId });
    if (oldBlob && existsSync(oldBlob)) {
      writeProjectFileBlob(targetProjectId, created, readFileSync(oldBlob));
    }
    return { ...created, name: created.title, kind: 'file', assetId: created.id, area: 'document', projectId: targetProjectId, folderId: destFolder };
  }

  if (kind === 'bookmark') {
    const record = ensureOrigin('bookmark', id, projectId);
    const siblings = projectAssets('bookmark', targetProjectId).map(b => b.name);
    const copyName = name ? nameOf(name) : keepOriginalName ? record.name : nextCopyName(record.name, siblings);
    const destFolder = folderId !== undefined
      ? folderSlot(targetProjectId, 'browser', folderId)
      : (targetProjectId === projectId ? folderSlot(projectId, 'browser', record.folderId) : null);
    const created = put('bookmark', randomUUID(), {
      projectId: targetProjectId,
      folderId: destFolder,
      name: copyName,
      url: record.url,
      deletedAt: null
    }, { actor, summary: `创建网页收藏副本：${copyName}`, projectId: targetProjectId });
    return { ...created, kind: 'bookmark', assetId: created.id, area: 'browser', projectId: targetProjectId, folderId: destFolder };
  }

  if (kind === 'tool') {
    const record = ensureOrigin('tool_asset', id, projectId);
    if (record.builtin || String(record.id).includes(':tool:')) throw Error('内置核心工具无需创建副本。');
    const siblings = projectAssets('tool_asset', targetProjectId).filter(t => !t.builtin).map(t => t.name);
    const copyName = name ? nameOf(name) : keepOriginalName ? record.name : nextCopyName(record.name, siblings);
    const destFolder = folderId !== undefined
      ? folderSlot(targetProjectId, 'tools', folderId)
      : (targetProjectId === projectId ? folderSlot(projectId, 'tools', record.folderId) : null);
    const { id: _ignoreId, version: _ignoreVer, deletedAt: _ignoreDel, ...rest } = structuredClone(record);
    const created = put('tool_asset', randomUUID(), {
      ...rest,
      projectId: targetProjectId,
      folderId: destFolder,
      name: copyName,
      builtin: false,
      deletedAt: null
    }, { actor, summary: `创建外部工具副本：${copyName}`, projectId: targetProjectId });
    return { ...created, kind: 'tool', assetId: created.id, area: 'tools', projectId: targetProjectId, folderId: destFolder };
  }

  throw Error('此资产类型不支持创建副本。');
}

async function duplicateFolderTree(projectId, folderId, { name, actor = 'human' } = {}) {
  const rootFolder = ensureOrigin('asset_folder', folderId, projectId);
  if (rootFolder.isRoot) throw Error('项目根目录请使用「创建项目副本」进行整体复制。');
  const allFolders = projectAssets('asset_folder', projectId).filter(f => f.area === rootFolder.area && !f.isRoot);
  const siblingNames = allFolders.filter(f => (f.parentId || null) === (rootFolder.parentId || null)).map(f => f.name);
  const copyRootName = name ? nameOf(name) : nextCopyName(rootFolder.name, siblingNames);

  const folderMap = new Map();
  const cloneSubtree = (current, parentDestId, overrideName) => {
    const created = createFolder(projectId, {
      area: current.area,
      name: overrideName || current.name,
      parentId: parentDestId
    });
    folderMap.set(current.id, created.id);
    for (const child of allFolders.filter(f => f.parentId === current.id)) {
      cloneSubtree(child, created.id, null);
    }
    return created;
  };
  const newRoot = cloneSubtree(rootFolder, rootFolder.parentId || null, copyRootName);

  for (const [kind, [collection, scope, placement]] of Object.entries(kinds)) {
    if (scope !== rootFolder.area) continue;
    for (const item of projectAssets(collection, projectId)) {
      if (kind === 'tool' && (item.builtin || String(item.id).includes(':tool:'))) continue;
      const oldFolder = item[placement] || null;
      if (!oldFolder || !folderMap.has(oldFolder)) continue;
      await duplicateProjectAsset({
        kind,
        id: item.id,
        projectId,
        targetProjectId: projectId,
        folderId: folderMap.get(oldFolder),
        actor,
        keepOriginalName: true
      });
    }
  }
  return { ...newRoot, kind: 'folder', assetId: newRoot.id, area: newRoot.area, projectId };
}

async function duplicateProject(sourceProjectId, { name, actor = 'human' } = {}) {
  const srcProj = projectOf(sourceProjectId);
  const orderedProjects = active('project').sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id));
  const copyName = name ? nameOf(name) : nextCopyName(srcProj.name, orderedProjects.map(p => p.name));
  const newProjectId = randomUUID();
  let dupProjectDir = undefined;
  if (srcProj.projectDir && path.isAbsolute(srcProj.projectDir)) {
    try {
      dupProjectDir = validateAndResolveProjectDir(path.dirname(srcProj.projectDir), {
        projectName: copyName,
        appendProjectName: true,
        autoDisambiguate: true
      });
    } catch { /* fall back to default internal projects root if parent dir is unavailable */ }
  }
  const newProj = createProjectRecord(newProjectId, {
    name: copyName,
    description: srcProj.description || '',
    filter: structuredClone(srcProj.filter || emptyFilter),
    browserUrl: srcProj.browserUrl || '',
    documentId: null,
    ...(dupProjectDir ? { projectDir: dupProjectDir } : {})
  });

  // Position right after the source project in sidebar order
  const srcIndex = orderedProjects.findIndex(p => p.id === sourceProjectId);
  if (srcIndex >= 0) {
    const nextOrder = [...orderedProjects];
    nextOrder.splice(srcIndex + 1, 0, get('project', newProjectId));
    for (let rank = 0; rank < nextOrder.length; rank++) {
      if (nextOrder[rank] && nextOrder[rank].rank !== rank) {
        put('project', nextOrder[rank].id, { ...nextOrder[rank], rank }, { actor, summary: '同步项目副本排序', projectId: nextOrder[rank].id });
      }
    }
  }

  const oldPolicy = get('project_policy', sourceProjectId);
  if (oldPolicy) {
    put('project_policy', newProjectId, { ...structuredClone(oldPolicy), projectId: newProjectId }, { actor, summary: '复制项目协同策略', projectId: newProjectId });
  }

  // 1. Clone non-root folders across all 6 libraries topologically
  const folderMap = new Map();
  for (const area of areas) {
    const areaFolders = projectAssets('asset_folder', sourceProjectId).filter(f => f.area === area && !f.isRoot);
    const pending = [...areaFolders];
    let progressed = true;
    while (pending.length && progressed) {
      progressed = false;
      for (let i = 0; i < pending.length; i++) {
        const f = pending[i];
        if (!f.parentId || folderMap.has(f.parentId)) {
          const created = createFolder(newProjectId, {
            area,
            name: f.name,
            parentId: f.parentId ? folderMap.get(f.parentId) : null
          });
          folderMap.set(f.id, created.id);
          pending.splice(i, 1);
          i--;
          progressed = true;
        }
      }
    }
  }

  // 2. Clone project tables (recording tableMap for analyses)
  const tableMap = new Map();
  for (const tbl of projectAssets('project_table', sourceProjectId)) {
    const clonedTbl = await duplicateProjectAsset({
      kind: 'table',
      id: tbl.id,
      projectId: sourceProjectId,
      targetProjectId: newProjectId,
      folderId: tbl.collectionId ? (folderMap.get(tbl.collectionId) || null) : null,
      actor,
      keepOriginalName: true
    });
    tableMap.set(tbl.id, clonedTbl.id);
  }

  // 3. Clone literature links
  for (const link of projectAssets('paper_link', sourceProjectId)) {
    linkPaper(newProjectId, {
      paperId: link.paperId,
      folderId: link.folderId ? (folderMap.get(link.folderId) || null) : null
    });
  }

  // 4. Clone analyses (remapping tableId via tableMap & recording analysisMap for manuscripts)
  const analysisMap = new Map();
  for (const a of projectAssets('analysis', sourceProjectId)) {
    const clonedAnalysis = await duplicateProjectAsset({
      kind: 'analysis',
      id: a.id,
      projectId: sourceProjectId,
      targetProjectId: newProjectId,
      folderId: a.folderId ? (folderMap.get(a.folderId) || null) : null,
      actor,
      keepOriginalName: true,
      tableMap
    });
    analysisMap.set(a.id, clonedAnalysis.id);
  }

  // 5. Clone manuscripts (remapping analysisIds & analysisLinks via analysisMap)
  const docMap = new Map();
  for (const doc of projectAssets('document', sourceProjectId)) {
    const clonedDoc = await duplicateProjectAsset({
      kind: 'document',
      id: doc.id,
      projectId: sourceProjectId,
      targetProjectId: newProjectId,
      folderId: doc.folderId ? (folderMap.get(doc.folderId) || null) : null,
      actor,
      keepOriginalName: true,
      analysisMap
    });
    docMap.set(doc.id, clonedDoc.id);
  }
  if (srcProj.documentId && docMap.has(srcProj.documentId)) {
    const latestProj = get('project', newProjectId);
    put('project', newProjectId, { ...latestProj, documentId: docMap.get(srcProj.documentId) }, { actor, summary: '绑定项目主文稿副本', projectId: newProjectId });
  }

  // 6. Clone multi-format files, bookmarks, and external tools
  for (const f of projectAssets('document_file', sourceProjectId)) {
    await duplicateProjectAsset({
      kind: 'file',
      id: f.id,
      projectId: sourceProjectId,
      targetProjectId: newProjectId,
      folderId: f.folderId ? (folderMap.get(f.folderId) || null) : null,
      actor,
      keepOriginalName: true,
      docMap
    });
  }
  for (const bm of projectAssets('bookmark', sourceProjectId)) {
    await duplicateProjectAsset({
      kind: 'bookmark',
      id: bm.id,
      projectId: sourceProjectId,
      targetProjectId: newProjectId,
      folderId: bm.folderId ? (folderMap.get(bm.folderId) || null) : null,
      actor,
      keepOriginalName: true
    });
  }
  for (const tool of projectAssets('tool_asset', sourceProjectId)) {
    if (tool.builtin || String(tool.id).includes(':tool:')) continue;
    await duplicateProjectAsset({
      kind: 'tool',
      id: tool.id,
      projectId: sourceProjectId,
      targetProjectId: newProjectId,
      folderId: tool.folderId ? (folderMap.get(tool.folderId) || null) : null,
      actor,
      keepOriginalName: true
    });
  }

  return { ...get('project', newProjectId), kind: 'project', assetId: newProjectId };
}

export function catalogAction(input, { actor = 'human', currentProject } = {}) {
  const { action, kind, id, projectId, targetProjectId = projectId, area, folderId } = input;
  if (currentProject && ((projectId && projectId !== currentProject) || (targetProjectId && targetProjectId !== currentProject))) throw Error('请先在目标项目中打开会话。');
  if (['rename', 'move', 'archive', 'visibility', 'protection', 'link', 'reorder', 'promote', 'duplicate'].includes(action) && !id) throw Error('缺少资产 ID。');
  if (kind === 'project') {
    if (currentProject) throw Error('项目重命名、复制或归档请由用户在项目栏确认操作。');
    if (action === 'rename') return renameProject(id, input.name);
    if (action === 'duplicate') return duplicateProject(id, { name: input.name, actor });
    if (action === 'archive') return setProjectDeleted(id, true);
    if (action === 'reorder') return reorderProject(id, input.beforeId);
  }
  if (kind === 'session') {
    const chat = chatSession(id); if (!chat || chat.project_id !== projectId) throw absent('找不到会话。');
    projectOf(projectId);
    if (action === 'rename') return changeChatSession(id, { title: nameOf(input.name) });
    if (action === 'move') { projectOf(targetProjectId); return changeChatSession(id, { projectId: targetProjectId }); }
    if (action === 'archive') return changeChatSession(id, { deleted: true });
  }
  if (kind === 'folder' && action === 'create') return createFolder(projectId, { area, name: input.name, parentId: folderId });
  if (kind === 'tool' && action === 'create') return createTool(projectId, input);
  if (kind === 'source') {
    const source = sourceOf(id);
    if (action === 'link') { if (!targetProjectId) throw Error('请选择项目。'); return linkTable(targetProjectId, { sourceId: id, collectionId: folderId, name: input.name }); }
    if (action === 'rename') return write('source', source, { name: nameOf(input.name) }, actor, '重命名数据集');
    if (action === 'duplicate') {
      return (async () => {
        const ds = await sourceDataset(id);
        const rootProt = sourceProtection(id);
        const copyName = input.name ? nameOf(input.name) : nextCopyName(source.name, sources().map(s => s.name));
        const cleanFields = ds.fields.map(f => f.name);
        const cleanRows = ds.rows.map(r => Object.fromEntries(cleanFields.map(k => [k, r[k] ?? null])));
        const newTableId = await createDataTable(copyName, cleanFields, cleanRows);
        const created = saveSource({
          name: copyName,
          tableId: newTableId,
          visibility: rootProt.visibility,
          readOnly: false,
          privacyMode: rootProt.privacyMode,
          stage: 'raw',
          projectScoped: false,
          sourceUrl: source.sourceUrl || '',
          lineageMeta: {
            parentSourceId: source.id,
            originArea: 'data',
            originKind: 'source',
            originId: source.id,
            originName: source.name,
            transform: 'shared_database_publish',
            precipitatedAt: new Date().toISOString()
          }
        });
        await commitAssetVersion('source', created.id, {
          actor,
          message: `自「${source.name}」创建数据库副本「${created.name}」（${cleanRows.length} 行 · ${cleanFields.length} 列）`
        });
        return { ...created, kind: 'source', assetId: created.id, area: 'data' };
      })();
    }
    if (action === 'visibility') {
      if (actor === 'ai') throw Object.assign(new Error('AI 代理无权修改数据库的公开/私有可见性策略，请由研究员在工作站界面操作。'), { status: 403 });
      if (source.parentId) throw new Error('子集沿用原始数据的分类。');
      const vis = input.visibility === 'public' ? 'public' : 'private';
      return write('source', source, {
        visibility: vis,
        readOnly: input.readOnly !== undefined ? Boolean(input.readOnly) : vis === 'public',
        privacyMode: vis === 'private' ? (source.privacyMode || 'schema_only') : 'full'
      }, actor, '调整数据库分类');
    }
    if (action === 'protection') {
      if (actor === 'ai') throw Object.assign(new Error('AI 代理无权修改数据库的隐私脱敏（schema_only）或只读保护策略，请由研究员在工作站界面操作。'), { status: 403 });
      if (source.parentId) throw new Error('请在根数据集上设置保护与隐私策略。');
      const patch = {};
      if (input.readOnly !== undefined) patch.readOnly = Boolean(input.readOnly);
      if (input.privacyMode !== undefined) patch.privacyMode = input.privacyMode === 'full' ? 'full' : 'schema_only';
      return write('source', source, patch, actor, '更新数据库合规与保护设置');
    }
    if (action === 'archive') {
      if (sources().some(s => s.parentId === id) || active('project_table').some(t => t.sourceId === id)) throw Error('该数据集还有子集或项目引用。');
      return write('source', source, { deletedAt: new Date().toISOString() }, actor, '移除数据集目录项');
    }
  }
  if (kind === 'shared-paper') {
    const paper = ensureOrigin('literature', id);
    if (action === 'link') return linkPaper(targetProjectId, { paperId: id, folderId });
    if (action === 'rename') return write('literature', paper, { title: nameOf(input.name) }, actor, '重命名共享文献');
    if (action === 'archive') {
      if (active('paper_link').some(l => l.paperId === id)) throw Error('该文献仍被项目文献库引用，请先移除项目内的文献链接。');
      for (const edge of list('paper_edge').filter(e => e.fromId === id || e.toId === id)) remove('paper_edge', edge.id, actor);
      return write('literature', paper, { deletedAt: new Date().toISOString() }, actor, '移除原始文献');
    }
  }
  if (!projectId) throw Error('请选择项目。'); projectOf(projectId);
  if (kind === 'folder') {
    const f = ensureOrigin('asset_folder', id, projectId);
    if (f.isRoot) throw Error('项目根目录随项目管理。');
    if (action === 'rename') return write('asset_folder', f, { name: nameOf(input.name) }, actor, '重命名目录', projectId);
    if (action === 'duplicate') return duplicateFolderTree(projectId, id, { name: input.name, actor });
    if (action === 'archive') { if (folderChildren(f)) throw Error('请先清空文件夹。'); return write('asset_folder', f, { deletedAt: new Date().toISOString() }, actor, '移除目录', projectId); }
    if (action === 'move') { if (targetProjectId !== projectId) throw Error('子目录只能在其项目内移动。'); const parentId = folderSlot(projectId, f.area, folderId); cycle(projectId, f.area, id, parentId); return write('asset_folder', f, { parentId }, actor, '移动目录', projectId); }
  }
  const def = kinds[kind]; if (!def) throw Error('不支持的目录操作。');
  const [collection, view, placement, label] = def;
  const record = ensureOrigin(collection, id, projectId);
  if (action === 'duplicate') {
    return duplicateProjectAsset({
      kind,
      id,
      projectId,
      targetProjectId,
      folderId: input.folderId,
      name: input.name,
      actor
    });
  }
  if (action === 'rename') {
    if (kind === 'paper') throw Error('可在原始文献库中重命名文献。');
    return write(collection, record, { [label]: nameOf(input.name) }, actor, '重命名资产', projectId);
  }
  if (action === 'archive') {
    if (kind === 'tool' && (record.builtin || String(record.id).includes(':tool:'))) {
      throw Error('内置核心工具不可删除。');
    }
    if (kind === 'paper') { remove(collection, id, actor, projectId); return { ok: true }; }
    if (kind === 'table' && active('analysis').some(a => (a.tableId || 'demo-cohort') === id)) throw Error('该表仍有分析引用。');
    if (kind === 'analysis' && active('document').some(d => d.analysisIds?.includes(id))) throw Error('该分析仍被文稿引用。');
    return write(collection, record, { deletedAt: new Date().toISOString() }, actor, '移除资产目录项', projectId);
  }
  if (action === 'promote' && kind === 'table') {
    return (async () => {
      const ds = await projectDataset(projectId, id);
      const rootProt = sourceProtection(record.sourceId);
      if (actor === 'ai' && (rootProt.privacyMode === 'schema_only' || input.visibility === 'public')) {
        throw Object.assign(new Error('AI 代理无权将受保护项目表发布为公开数据库，请由研究员在工作站界面操作。'), { status: 403 });
      }
      const vis = input.visibility === 'public' ? 'public' : (rootProt.visibility === 'public' ? 'public' : 'private');
      const cleanFields = ds.fields.map(f => f.name);
      const cleanRows = ds.rows.map(r => Object.fromEntries(cleanFields.map(k => [k, r[k] ?? null])));
      if (!cleanRows.length) throw Error('当前项目表为空，无法发布为共享数据库。');
      const publishedName = nameOf(input.name || record.name);
      const newTableId = await createDataTable(publishedName, cleanFields, cleanRows);
      return saveSource({
        name: publishedName,
        tableId: newTableId,
        visibility: vis,
        privacyMode: (vis === 'private' || rootProt.privacyMode === 'schema_only') ? 'schema_only' : 'full',
        stage: 'raw',
        projectScoped: false,
        lineageMeta: {
          parentSourceId: record.sourceId,
          originArea: 'data',
          originKind: 'table',
          originId: record.id,
          originName: record.name,
          transform: 'shared_database_publish',
          precipitatedAt: new Date().toISOString()
        }
      });
    })();
  }
  if (action === 'move' || action === 'link') {
    projectOf(targetProjectId); const target = folderSlot(targetProjectId, view, folderId);
    if (kind === 'paper') {
      if (action === 'move' && targetProjectId === projectId && target === record.folderId) return record;
      const linked = linkPaper(targetProjectId, { paperId: record.paperId, folderId: target });
      if (action === 'move' && targetProjectId === projectId) remove(collection, id, actor, projectId);
      return linked;
    }
    if (kind === 'table' && targetProjectId !== projectId) return linkTable(targetProjectId, { sourceId: record.sourceId, collectionId: target, name: record.name, rowIds: record.rowIds, filter: record.filter });
    if (action === 'link') throw Error('此资产不支持复制引用。');
    if (kind === 'tool' && (record.builtin || String(record.id).includes(':tool:')) && targetProjectId !== projectId) {
      throw Error('内置核心工具已自动存在于所有项目中，仅可在当前项目目录内归档整理。');
    }
    if (targetProjectId !== projectId && (kind === 'analysis' || (kind === 'document' && (record.analysisIds?.length || record.citationIds?.length)))) throw Error('此资产有项目内引用，须留在来源项目。');
    return write(collection, record, { [placement]: target, projectId: targetProjectId }, actor, '移动资产', targetProjectId);
  }
  throw Error('不支持的目录操作。');
}
