import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { dataDir, get, list, put, remove, versions, history, chatSession, createChatSession, messages, addMessage } from './store.mjs';
import { addRow, updateRow, addField, createDataTable } from './baserow.mjs';
import { analyses, decorate as decorateAnalysis, analysisSummaryForExport, runAnalysis, rerunAnalysis, presets, synchronizeAnalyses } from './analysis.mjs';
import { addPaper, addPaperClaim, updatePaper, searchPubMed, enrichPaperMetadata, saveDocument, appendAnalysis, syncDocumentAnalysis, insertCitation, exportDocx, publicSettings } from './domain.mjs';
import { exportBibliography, inspectLocalZoteroAsync, parseBibliography, pushPapersToLiveZotero, readLocalZoteroItems } from './zotero.mjs';
import { agentStatus, runAgent, cancelActiveRun } from './agent.mjs';
import {
  projectOf, owned, projectAssets, ensureProjectRoots, createProject, setProjectDeleted, projectSummary,
  sources, sourceOf, sourceProtection, sourceDataset, projectDataset, resolveTable, saveSource, createSubset, linkTable, tables,
  createFolder, checkFolder, folderSlot, paperLinks, projectPapers, linkPaper, relatePapers, removePaperEdge,
  createBookmark, normalizeFilter, normalizeColumns, assertWritableSource, edgeTypes
} from './projects.mjs';
import { catalogAction, catalogState, createTool } from './catalog.mjs';
import { projectPolicy, saveProjectPolicy, checkpoints, feedbackLogs, resolveCheckpoint, createCheckpoint } from './checkpoints.mjs';
import { callTool, setActiveUiProjectId, getMcpBridgeStatus } from './tools.mjs';
import { verifyProjectTable, listRulePacks } from './verifier.mjs';
import { fetchResearchPage, clipPageToDocument, searchClinicalTrials } from './browser.mjs';
import { listSkills, saveSkill, removeSkill, runSkill } from './skills.mjs';
import { inspectSpreadsheetBuffer, parseSpreadsheetBuffer, buildXlsxBuffer } from './spreadsheet.mjs';
import { extractTablesFromTiptapDoc } from './markdown.mjs';
import {
  precipitateDataset, cleanAndAuditDataset, materializeAnalysisTable, computeSixLibraryGraph
} from './pipeline.mjs';
import { listPlugins, registerPlugin, removePlugin, runPlugin } from './plugins.mjs';
import {
  commitAssetVersion, recordSourceAndLinkedTablesCommit,
  getGitHistory, getGitCommitDetail, createGitBranch, switchGitBranch, createGitTag, restoreGitCommit
} from './vcs.mjs';
import {
  bilingualSyncDocument, exportManuscriptByFormat, exportManuscriptMarkdown, saveManuscriptAsProjectFile,
  createPptxAssetFile, updatePptxAssetTheme, createTextOrHtmlAssetFile, updateTextOrHtmlAssetFile,
  convertFileToNativeDocument, verifyDocumentProseWithLineage
} from './documents-suite.mjs';
import { forgeArtifact, dryRunVerifyRCode } from './forge.mjs';
import { publicMailSettings, saveMailSettings, inspectOutboundPrivacy, dispatchResearchMail, readOutboxEml } from './mailer.mjs';
import { dismissResearchSparkBanner, listResearchSparks } from './sparks.mjs';
import { getLocalPathologyArchiveStatus, listReadableWsiSlides, precipitateWsiCohortToProject, renderWsiSlidePreview } from './wsi-bridge.mjs';
import { loadReferenceDicomSeries, parseDicomBuffer, precipitateDicomCohort, scanLocalDicomDirectory } from './dicom-bridge.mjs';
import { buildReferenceIgvDataset, parseCustomGenomicsFiles, precipitateIgvCohort, probeLocalIgvDesktop, sendIgvDesktopLocus, summarizeIgvSamples } from './igv-bridge.mjs';
import { executeDeclarativeToolPack, listInstalledToolPacks, registerCommunityToolPack } from './tool-packs.mjs';
import { assessDeliveryFreshness, setDeliveryMode, enforceDeliveryFreshness } from './freshness.mjs';
import { assertUiAdminRequest } from './ui-auth.mjs';
import { buildPrismPzfxForAnalysis } from './prism-export.mjs';
import { exportAnalysisToAi, exportAnalysisToVectorPptx } from './vector-export.mjs';
import {
  decorateProjectAssetPaths,
  getDefaultProjectsParentDir,
  isEditableTextFormat,
  isPreviewableFileFormat,
  mimeForFileFormat,
  normalizeFileFormat,
  openTargetWithDefaultApp,
  pickNativeFolderDialog,
  projectAreaAbsPath,
  relocateProjectExplicitDir,
  resolveAnalysisArtifactPath,
  resolveAnalysisDiskDir,
  resolveNativeDocumentDiskPath,
  resolveProjectFileDiskPath,
  revealTargetInExplorer,
  syncProjectExplicitFilesystem,
  writeProjectFileBlob
} from './project-fs.mjs';

const formats = {
  pdf: 'application/pdf',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  doc: 'application/msword',
  ppt: 'application/vnd.ms-powerpoint'
};
const allowedAnalysisFiles = new Set(['figure.svg', 'figure.png', 'figure-layout.json', 'cohort.csv', 'analysis.R', 'summary.csv', 'derived.csv']);
const notFound = () => Object.assign(new Error('没有找到该资源。'), { status: 404 });

function assertJsonPostReveal(req, method) {
  if (method !== 'POST') throw notFound();
  const mime = req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (mime !== 'application/json') throw Object.assign(new Error('请在工作站目录中打开文件或目录所在的本地文件夹。'), { status: 415 });
}

function binary(res, buffer, mime, filename, attachment = false) {
  const headers = { 'Content-Type': mime, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
  if (filename) headers['Content-Disposition'] = (attachment ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeURIComponent(filename);
  if (mime === 'image/svg+xml') headers['Content-Security-Policy'] = "sandbox; default-src 'none'; style-src 'unsafe-inline'";
  if (mime.startsWith('text/html')) headers['Content-Security-Policy'] = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; form-action 'none'; frame-ancestors 'self'";
  res.writeHead(200, headers); res.end(buffer);
}

async function upload(req) {
  const chunks = []; let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 40 * 1024 * 1024) throw Object.assign(new Error('文件超过 40 MB。'), { status: 413 });
    chunks.push(chunk);
  }
  if (!length) throw new Error('文件为空。');
  return Buffer.concat(chunks);
}

function snapshot(projectId) {
  const project = projectOf(projectId);
  if (!get('tool_asset', project.id + ':tool:compiler')
    || !get('tool_asset', project.id + ':tool:wsi')
    || !get('tool_asset', project.id + ':tool:igv')
    || ['DICOM', '病灶测量计算器'].includes(get('tool_asset', project.id + ':tool:dicom')?.name)
    || get('tool_asset', project.id + ':tool:r')?.name === 'R 统计分析') {
    ensureProjectRoots(project);
  }
  syncProjectExplicitFilesystem(projectId, { scanDisk: true });
  const decorated = decorateProjectAssetPaths(projectId, {
    project: projectOf(projectId),
    folders: projectAssets('asset_folder', projectId).filter(f => !f.isRoot),
    analyses: analyses(projectId),
    documents: projectAssets('document', projectId),
    files: projectAssets('document_file', projectId)
  });
  return {
    project: decorated.project,
    policy: projectPolicy(projectId),
    sources: sources(),
    tables: tables(projectId),
    folders: decorated.folders,
    literature: list('literature').filter(p => !p.deletedAt),
    paperLinks: paperLinks(projectId),
    paperEdges: list('paper_edge'),
    edgeTypes,
    documents: decorated.documents,
    files: decorated.files,
    analyses: decorated.analyses,
    bookmarks: projectAssets('bookmark', projectId),
    tools: projectAssets('tool_asset', projectId),
    skills: listSkills(projectId),
    plugins: listPlugins(projectId),
    toolPacks: listInstalledToolPacks(),
    sixLib: computeSixLibraryGraph(projectId),
    presets,
    history: history(projectId),
    checkpoints: checkpoints(projectId),
    feedbackLogs: feedbackLogs(projectId),
    researchSparks: listResearchSparks(projectId),
    versions: versions(),
    settings: publicSettings(),
    mailSettings: publicMailSettings(),
    agent: agentStatus(),
    mcp: getMcpBridgeStatus()
  };
}

async function selectedData(projectId, u) {
  const sourceId = u.searchParams.get('source');
  return sourceId ? sourceDataset(sourceId) : projectDataset(projectId, u.searchParams.get('table'));
}

function checkSession(projectId, id) {
  const session = chatSession(id); if (session?.project_id !== projectId) throw notFound();
  return session;
}

export async function routeWorkspace({ req, res, u, method, json, body }) {
  const parts = u.pathname.split('/').slice(2);
  if (parts[0] === 'catalog') {
    if (parts.length === 1 && method === 'GET') return json(res, catalogState());
    if (parts[1] === 'action' && method === 'POST') {
      const b = await body(req);
      if ((b.kind === 'source' && ['visibility', 'protection', 'duplicate'].includes(b.action)) || (b.kind === 'table' && b.action === 'promote')) {
        assertUiAdminRequest(req, '修改数据库隐私与可见性保护策略');
      }
      if (b.kind === 'session' && ['move', 'archive'].includes(b.action) && agentStatus().running) throw Error('请等当前任务结束后再移动或移除会话。');
      return json(res, await catalogAction(b));
    }
    throw notFound();
  }
  if (parts[0] === 'projects') {
    if (parts.length === 1 && method === 'GET') return json(res, projectSummary());
    if (parts.length === 2 && parts[1] === 'default-dir' && method === 'GET') {
      return json(res, { defaultParentDir: getDefaultProjectsParentDir() });
    }
    if (parts.length === 2 && parts[1] === 'pick-folder' && method === 'POST') {
      assertUiAdminRequest(req, '打开本机文件夹选择器');
      const b = await body(req);
      return json(res, await pickNativeFolderDialog({ initialDir: b?.initialDir || '' }));
    }
    if (parts.length === 1 && method === 'POST') {
      const b = await body(req);
      if (b?.projectDir || b?.project_dir) {
        assertUiAdminRequest(req, '在指定本机路径新建研究项目');
      }
      return json(res, createProject(b), 201);
    }
    if (parts.length === 3 && parts[2] === 'location' && method === 'PATCH') {
      assertUiAdminRequest(req, '更改研究项目文件夹位置');
      const b = await body(req);
      const updated = relocateProjectExplicitDir(parts[1], b?.projectDir || b?.project_dir || '', {
        appendProjectName: Boolean(b?.appendProjectName),
        actor: 'human'
      });
      return json(res, updated);
    }
    if (parts.length === 2 && method === 'DELETE') return json(res, setProjectDeleted(parts[1], true));
    if (parts.length === 3 && parts[2] === 'restore' && method === 'POST') return json(res, setProjectDeleted(parts[1], false));
    throw notFound();
  }
  if (parts[0] !== 'workspace') throw notFound();
  const [, projectId, area, id, cmd] = parts;
  projectOf(projectId);

  if (area === 'state' && method === 'GET') {
    setActiveUiProjectId(projectId);
    return json(res, snapshot(projectId));
  }
  // Preview one catalog entry without loading a workspace or changing the active MCP project.
  if (area === 'preview' && method === 'GET' && cmd && parts.length === 5) {
    assertUiAdminRequest(req, '跨项目只读预览');
    const kind = id;
    const assetId = decodeURIComponent(cmd);
    if (kind === 'document') {
      const doc = owned('document', assetId, projectId);
      return json(res, {
        kind, markdown: exportManuscriptMarkdown(doc.id),
        secondary: doc.bilingual?.enabled ? doc.bilingual.secondaryMarkdown || doc.bilingual.sourceMarkdown : undefined
      });
    }
    if (kind === 'analysis') {
      const { n, rows, chart, stale, runId, output, code, tableName } = decorateAnalysis(owned('analysis', assetId, projectId));
      return json(res, { kind, n, rows, chart, stale, runId, output, code, tableName });
    }
    if (kind === 'file') return json(res, { kind, file: owned('document_file', assetId, projectId) });
    if (kind === 'bookmark') return json(res, { kind, bookmark: owned('bookmark', assetId, projectId) });
    if (kind === 'paper') {
      const link = owned('paper_link', assetId, projectId);
      const paper = get('literature', link.paperId);
      if (!paper || paper.deletedAt) throw notFound();
      return json(res, { kind, paper });
    }
    throw notFound();
  }
  if (area === 'sixlib' && method === 'GET') return json(res, computeSixLibraryGraph(projectId));
  if (area === 'freshness' && method === 'GET') return json(res, await assessDeliveryFreshness(projectId));
  if (area === 'delivery-check' && method === 'PATCH') {
    const b = await body(req);
    return json(res, setDeliveryMode(projectId, b.mode));
  }
  if (area === 'vcs') {
    const validateAssetAccess = (kind, assetId) => {
      if (!['source', 'table', 'document'].includes(kind) || !assetId) throw new Error('请指定有效的 Git 资产类型与 ID。');
      if (kind === 'document') owned('document', assetId, projectId);
      else if (kind === 'table') resolveTable(projectId, assetId);
      else sourceOf(assetId);
    };
    if (!id && method === 'GET') {
      const kind = u.searchParams.get('kind') || '';
      const assetId = u.searchParams.get('id') || '';
      validateAssetAccess(kind, assetId);
      return json(res, await getGitHistory(kind, assetId, projectId));
    }
    if (id === 'diff' && method === 'GET') {
      const kind = u.searchParams.get('kind') || '';
      const assetId = u.searchParams.get('id') || '';
      const sha = u.searchParams.get('sha') || '';
      const compareTo = u.searchParams.get('compareTo') || 'parent';
      validateAssetAccess(kind, assetId);
      if (kind === 'source' || kind === 'table') {
        const srcId = kind === 'source' ? assetId : resolveTable(projectId, assetId).sourceId;
        if (srcId && sourceProtection(srcId).privacyMode === 'schema_only') {
          assertUiAdminRequest(req, '读取受保护数据集历史版本快照');
        }
      }
      return json(res, await getGitCommitDetail(kind, assetId, sha, { compareTo, projectId }));
    }
    if (id === 'commit' && method === 'POST') {
      const b = await body(req);
      validateAssetAccess(b.kind, b.id);
      if (!String(b.message || '').trim()) throw new Error('请输入 Git 提交说明。');
      await commitAssetVersion(b.kind, b.id, { projectId, actor: 'human', message: String(b.message).trim(), manual: true, tag: b.tag || '' });
      return json(res, await getGitHistory(b.kind, b.id, projectId), 201);
    }
    if (id === 'branch' && method === 'POST') {
      const b = await body(req);
      validateAssetAccess(b.kind, b.id);
      return json(res, await createGitBranch(b.kind, b.id, { name: b.name, fromSha: b.fromSha, checkout: b.checkout !== false, projectId, actor: 'human' }), 201);
    }
    if (id === 'checkout' && method === 'POST') {
      const b = await body(req);
      validateAssetAccess(b.kind, b.id);
      return json(res, await switchGitBranch(b.kind, b.id, { name: b.branch, projectId, actor: 'human' }));
    }
    if (id === 'tag' && method === 'POST') {
      const b = await body(req);
      validateAssetAccess(b.kind, b.id);
      return json(res, await createGitTag(b.kind, b.id, { name: b.name, sha: b.sha, projectId }), 201);
    }
    if (id === 'restore' && method === 'POST') {
      const b = await body(req);
      validateAssetAccess(b.kind, b.id);
      return json(res, await restoreGitCommit(b.kind, b.id, { sha: b.sha, reason: b.reason, projectId, actor: 'human' }));
    }
    throw notFound();
  }
  if (area === 'policy' && method === 'PATCH') {
    assertUiAdminRequest(req, '修改项目自主度与核验门控策略');
    return json(res, saveProjectPolicy(projectId, await body(req)));
  }
  if (area === 'checkpoints' && id && method === 'POST') {
    assertUiAdminRequest(req, '审批临床写前核验锚点');
    const b = await body(req);
    return json(res, await resolveCheckpoint(projectId, id, b, callTool));
  }
  if (area === 'folders' && id === 'reveal') {
    assertJsonPostReveal(req, method);
    const b = await body(req);
    const targetArea = b?.area === 'analysis' ? 'analysis' : 'document';
    const targetFolderId = b?.folderId ? folderSlot(projectId, targetArea, b.folderId) : null;
    if (targetFolderId) checkFolder(projectId, targetArea, targetFolderId);
    try {
      syncProjectExplicitFilesystem(projectId, { scanDisk: false });
      const absDir = projectAreaAbsPath(projectId, targetArea, targetFolderId);
      if (!absDir) throw notFound();
      await revealTargetInExplorer(absDir, { selectFile: false });
    } catch (error) {
      if (error.status !== 404) throw error;
      return json(res, { error: '无法定位该目录的本地文件夹。', code: 'local_file_unavailable' }, 404);
    }
    return json(res, { ok: true });
  }
  if (area === 'folders' && !id && method === 'POST') return json(res, createFolder(projectId, await body(req)), 201);
  if (area === 'sources' && id === 'subset' && method === 'POST') return json(res, await createSubset(await body(req)), 201);
  if (area === 'sources' && id === 'inspect' && method === 'POST') {
    const b = await body(req);
    const buf = b.fileBase64 ? Buffer.from(b.fileBase64, 'base64') : Buffer.from(String(b.csv || ''), 'utf8');
    return json(res, await inspectSpreadsheetBuffer(buf, b.filename || ''));
  }
  if (area === 'sources' && id === 'import' && method === 'POST') {
    const b = await body(req);
    const buf = b.fileBase64 ? Buffer.from(b.fileBase64, 'base64') : String(b.csv || '');
    const parsed = await parseSpreadsheetBuffer(buf, b.filename || '', { sheetName: b.sheetName });
    const tableName = String(b.name || '').trim() || String(b.filename || '').replace(/\.(xlsx|csv|tsv)$/i, '').trim() || '导入数据表';
    const tableId = await createDataTable(tableName, parsed.fields, parsed.rows);
    const isProjectOnly = b.visibility === 'project_only' || Boolean(b.projectScoped);
    const source = saveSource({
      name: tableName,
      tableId,
      visibility: isProjectOnly ? 'private' : b.visibility,
      privacyMode: b.privacyMode,
      sourceUrl: b.sourceUrl || '',
      projectScoped: isProjectOnly,
      ownerProjectId: projectId || null
    });
    await commitAssetVersion('source', source.id, { actor: 'human', message: `导入初始数据表「${tableName}」（${parsed.rows.length} 行 · ${parsed.fields.length} 列）` });
    if (b.linkToProject) {
      const projectTable = await linkTable(projectId, {
        name: b.projectTableName || tableName,
        sourceId: source.id,
        collectionId: b.collectionId || null
      });
      await commitAssetVersion('table', projectTable.id, { projectId, actor: 'human', message: `导入并建立项目表「${projectTable.name}」` });
      return json(res, { ...source, projectTable }, 201);
    }
    return json(res, source, 201);
  }
  if (area === 'tables' && method === 'POST') {
    const created = await linkTable(projectId, await body(req));
    await commitAssetVersion('table', created.id, { projectId, actor: 'human', message: `引用建立项目表「${created.name}」` });
    return json(res, created, 201);
  }
  if (area === 'tables' && method === 'PATCH') {
    const t = resolveTable(projectId, id), b = await body(req);
    const filter = b.columns !== undefined && b.group === undefined && b.minAge === undefined && b.includedOnly === undefined && b.rules === undefined
      ? t.filter
      : normalizeFilter(b, t.filter);
    const p = projectOf(projectId);
    if (t.id === 'demo-cohort') {
      const result = put('project', p.id, { ...p, filter }, { expectedVersion: b.expectedVersion, summary: '调整项目表队列纳入标准', projectId });
      await commitAssetVersion('table', t.id, { projectId, actor: 'human', message: '调整项目表队列纳入标准' });
      void synchronizeAnalyses();
      return json(res, result);
    }
    let nextColumns = t.columns ?? null;
    if (b.columns !== undefined) {
      if (!b.columns || (Array.isArray(b.columns) && b.columns.length === 0)) {
        nextColumns = null;
      } else {
        const src = await sourceDataset(t.sourceId);
        nextColumns = normalizeColumns(b.columns, src.fields);
      }
    }
    const nextName = b.name ? String(b.name).trim().slice(0, 120) || t.name : t.name;
    const summaryText = b.columns !== undefined ? `调整项目表「${nextName}」列视图配置` : '调整项目表队列纳入标准';
    const result = put('project_table', id, { ...t, name: nextName, filter, columns: nextColumns }, { expectedVersion: b.expectedVersion, summary: summaryText, projectId });
    await commitAssetVersion('table', id, { projectId, actor: 'human', message: summaryText });
    void synchronizeAnalyses();
    return json(res, result);
  }
  if (area === 'data') {
    if (id === 'clean' && method === 'POST') {
      const b = await body(req);
      return json(res, await cleanAndAuditDataset(projectId, {
        sourceId: b.sourceId,
        tableId: b.tableId,
        patientKeyField: b.patientKeyField,
        alwaysRollupPatient: Boolean(b.alwaysRollupPatient),
        persistIntermediate: b.persistIntermediate !== false,
        actor: 'human'
      }), 201);
    }
    if (id === 'precipitate' && method === 'POST') {
      const b = await body(req);
      return json(res, await precipitateDataset({ ...b, projectId, actor: 'human' }), 201);
    }
    const data = await selectedData(projectId, u);
    const isProtectedData = data.privacyMode === 'schema_only' || Boolean(data.sourceId && (() => { try { return sourceProtection(data.sourceId).privacyMode === 'schema_only'; } catch { return false; } })());
    if (!id && method === 'GET') {
      if (isProtectedData) assertUiAdminRequest(req, '读取 schema_only 受保护患者明细');
      return json(res, data);
    }
    if (id === 'export' && method === 'GET') {
      if (isProtectedData) assertUiAdminRequest(req, '导出 schema_only 受保护患者明细');
      if (data.table?.id) {
        await enforceDeliveryFreshness(projectId, { tableIds: [data.table.id] }, {
          allowStale: u.searchParams.get('allowStale') === 'true',
          staleReason: u.searchParams.get('staleReason') || '',
          actor: 'human',
          action: 'export_data'
        });
      }
      const format = u.searchParams.get('format') || 'csv';
      const baseTitle = (data.table?.name || (data.sourceId ? sourceOf(data.sourceId)?.name : '') || 'table').replace(/[\\/:*?"<>|]/g, '_');
      const colNames = data.fields.map(f => f.name);
      if (format === 'xlsx') {
        const xlsxBuf = await buildXlsxBuffer(baseTitle, data.fields, data.rows);
        return binary(res, xlsxBuf, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', `${baseTitle}.xlsx`, true);
      }
      const csvRows = data.rows.map(r => Object.fromEntries(colNames.map(k => [k, r[k] ?? ''])));
      return binary(res, Buffer.from('\ufeff' + Papa.unparse({ fields: colNames, data: csvRows })), 'text/csv; charset=utf-8', `${baseTitle}.csv`, true);
    }
    if (id && /^\d+$/.test(id) && method === 'PATCH') {
      assertWritableSource(data.sourceId);
      if (!data.rows.some(r => r.id === Number(id))) throw notFound();
      const b = await body(req);
      const result = await updateRow(Number(id), b.patch, { expectedVersion: b.expectedVersion, tableId: data.tableId, projectId });
      await recordSourceAndLinkedTablesCommit(data.sourceId, { actor: 'human', message: `修改记录 #${id}（${Object.keys(b.patch || {}).join('、')}）`, projectId });
      void synchronizeAnalyses();
      return json(res, result);
    }
    if (id === 'fields' && method === 'POST') {
      assertWritableSource(data.sourceId);
      const b = await body(req);
      const fieldRes = await addField(b.name, b.type, data.tableId, 'human', projectId);
      await recordSourceAndLinkedTablesCommit(data.sourceId, { actor: 'human', message: `新增字段列「${b.name}」`, projectId });
      return json(res, fieldRes);
    }
    if (!id && method === 'POST') {
      assertWritableSource(data.sourceId);
      const b = await body(req);
      const result = await addRow(b, 'human', data.tableId, projectId);
      await recordSourceAndLinkedTablesCommit(data.sourceId, { actor: 'human', message: `新增记录 #${result.id}`, projectId });
      void synchronizeAnalyses();
      return json(res, result);
    }
  }
  if (area === 'literature') {
    if (id === 'search' && method === 'GET') return json(res, await searchPubMed(u.searchParams.get('q') || ''));
    if (id === 'zotero' && method === 'GET') {
      return json(res, await inspectLocalZoteroAsync(u.searchParams.get('path') || undefined));
    }
    if (id === 'zotero-push' && method === 'POST') {
      const b = await body(req);
      const selectedIds = Array.isArray(b.paperIds) && b.paperIds.length ? new Set(b.paperIds) : null;
      const targetPapers = projectPapers(projectId).filter(p => !selectedIds || selectedIds.has(p.id));
      return json(res, await pushPapersToLiveZotero(targetPapers));
    }
    if (id === 'zotero' && method === 'POST') {
      const b = await body(req);
      const readRes = readLocalZoteroItems({
        customPath: b.dbPath || undefined,
        collectionKey: b.collectionKey || '',
        query: b.query || '',
        limit: b.limit || 120
      });
      if (b.mode === 'preview') return json(res, readRes);
      let targetFolderId = folderSlot(projectId, 'literature', b.folderId);
      if (b.addToProject !== false && !targetFolderId && readRes.collectionName) {
        const existingFolder = projectAssets('asset_folder', projectId)
          .find(f => f.area === 'literature' && !f.isRoot && f.name === `Zotero · ${readRes.collectionName}`);
        targetFolderId = existingFolder
          ? existingFolder.id
          : createFolder(projectId, { area: 'literature', name: `Zotero · ${readRes.collectionName}`, parentId: null }).id;
      }
      const imported = [];
      for (const item of readRes.items) {
        const saved = addPaper({ ...item, status: b.status || 'included', evidenceTier: b.evidenceTier || 'in_use' }, 'human');
        if (b.addToProject !== false) linkPaper(projectId, { paperId: saved.id, folderId: targetFolderId });
        imported.push(saved);
      }
      return json(res, { importedCount: imported.length, collectionName: readRes.collectionName, folderId: targetFolderId, papers: imported }, 201);
    }
    if (id === 'import' && method === 'POST') {
      const b = await body(req);
      const targetFolderId = folderSlot(projectId, 'literature', b.folderId);
      const parsed = parseBibliography(b.content || '', b.format || 'auto');
      if (!parsed.length) throw new Error('未解析到有效文献题录，请检查文件内容是否包含完整标题与作者。');
      const imported = [];
      for (const item of parsed) {
        const saved = addPaper({ ...item, status: b.status || 'included', evidenceTier: b.evidenceTier || 'in_use' }, 'human');
        if (b.addToProject !== false) linkPaper(projectId, { paperId: saved.id, folderId: targetFolderId });
        imported.push(saved);
      }
      return json(res, { importedCount: imported.length, papers: imported }, 201);
    }
    if (id === 'export' && method === 'GET') {
      const fmt = u.searchParams.get('format') === 'ris' ? 'ris' : 'bibtex';
      const exportAll = u.searchParams.get('scope') === 'all';
      const papers = exportAll ? list('literature').filter(p => !p.deletedAt) : projectPapers(projectId);
      const ext = fmt === 'ris' ? 'ris' : 'bib';
      const mime = fmt === 'ris' ? 'application/x-research-info-systems; charset=utf-8' : 'application/x-bibtex; charset=utf-8';
      return binary(res, Buffer.from(exportBibliography(papers, fmt), 'utf8'), mime, `clinsaber-${projectId}.${ext}`, true);
    }
    if (id === 'link' && method === 'POST') return json(res, linkPaper(projectId, await body(req)), 201);
    if (id === 'link' && cmd && method === 'DELETE') { owned('paper_link', cmd, projectId); remove('paper_link', cmd, 'human', projectId); return json(res, { ok: true }); }
    if (id === 'edge' && method === 'POST') {
      const { fromId, toId, type, note, status } = await body(req);
      return json(res, relatePapers(fromId, toId, { type, note, status }), 201);
    }
    if (id === 'edge' && cmd && method === 'DELETE') return json(res, removePaperEdge(decodeURIComponent(cmd)));
    if (id && cmd === 'claim' && method === 'POST') return json(res, addPaperClaim(id, await body(req)), 201);
    if (id && cmd === 'enrich' && method === 'POST') return json(res, await enrichPaperMetadata(id, { projectId, actor: 'human' }));
    if (!id && method === 'POST') {
      const { addToProject, folderId, ...b } = await body(req);
      checkFolder(projectId, 'literature', folderId);
      const p = addPaper(b);
      if (addToProject) linkPaper(projectId, { paperId: p.id, folderId });
      return json(res, p, 201);
    }
    if (id && method === 'PATCH') {
      const b = await body(req);
      return json(res, updatePaper(id, b.patch, { expectedVersion: b.expectedVersion, projectId }));
    }
  }
  if (area === 'analyses') {
    if (!id && method === 'POST') {
      const b = await body(req);
      const created = await runAnalysis({ ...b, projectId, id: undefined });
      if (b.persistIntermediate) {
        try { await materializeAnalysisTable(projectId, created.id, { which: 'summary', actor: 'human' }); } catch { }
      }
      return json(res, created);
    }
    if (id && cmd === 'materialize' && method === 'POST') {
      const b = await body(req);
      return json(res, await materializeAnalysisTable(projectId, id, { which: b.which || 'summary', tableName: b.tableName, actor: 'human' }), 201);
    }
    if (id && cmd === 'rerun' && method === 'POST') {
      const b = await body(req);
      const overrides = {
        ...(typeof b.tableId === 'string' && b.tableId.trim() ? { tableId: resolveTable(projectId, b.tableId.trim()).id } : {}),
        ...(typeof b.type === 'string' && b.type.trim() ? { type: b.type.trim() } : (typeof b.code === 'string' ? { type: 'custom' } : {})),
        ...(typeof b.name === 'string' && b.name.trim() ? { name: b.name.trim() } : {}),
        ...(typeof b.code === 'string' ? { code: b.code } : {}),
        ...(typeof b.autoSync === 'boolean' ? { autoSync: b.autoSync } : {}),
        ...(Object.hasOwn(b, 'fieldX') ? { fieldX: b.fieldX } : {}),
        ...(Object.hasOwn(b, 'fieldY') ? { fieldY: b.fieldY } : {}),
        ...(Object.hasOwn(b, 'groupField') ? { groupField: b.groupField } : {}),
        ...(Object.hasOwn(b, 'timeField') ? { timeField: b.timeField } : {}),
        ...(Object.hasOwn(b, 'eventField') ? { eventField: b.eventField } : {}),
        ...(Object.hasOwn(b, 'figureOptions') ? { figureOptions: b.figureOptions } : {})
      };
      const updated = await rerunAnalysis(projectId, id, overrides);
      if (b.persistIntermediate && !updated.precipitatedTables?.some(p => p.which === 'summary')) {
        try { await materializeAnalysisTable(projectId, updated.id, { which: 'summary', actor: 'human' }); } catch { }
        return json(res, analyses(projectId).find(x => x.id === updated.id) || updated);
      }
      return json(res, updated);
    }
    if (id && cmd === 'figure.pptx' && method === 'GET') {
      const a = owned('analysis', id, projectId);
      if (a.sourceId && (() => { try { return sourceProtection(a.sourceId).privacyMode === 'schema_only'; } catch { return false; } })() && !analysisSummaryForExport(a).includeFigure) {
        assertUiAdminRequest(req, '导出受保护统计图矢量 PPTX');
      }
      const { filename, buffer } = await exportAnalysisToVectorPptx(projectId, id);
      return binary(res, buffer, formats.pptx, filename, true);
    }
    if (id && cmd === 'figure.ai' && method === 'GET') {
      const a = owned('analysis', id, projectId);
      if (a.sourceId && (() => { try { return sourceProtection(a.sourceId).privacyMode === 'schema_only'; } catch { return false; } })() && !analysisSummaryForExport(a).includeFigure) {
        assertUiAdminRequest(req, '导出受保护统计图 Illustrator (.ai)');
      }
      const { filename, buffer } = await exportAnalysisToAi(projectId, id);
      return binary(res, buffer, 'application/postscript', filename, true);
    }
    if (id && cmd === 'prism.pzfx' && method === 'GET') {
      const a = owned('analysis', id, projectId);
      if (a.sourceId && (() => { try { return sourceProtection(a.sourceId).privacyMode === 'schema_only'; } catch { return false; } })()) {
        assertUiAdminRequest(req, '导出受保护队列分析至 GraphPad Prism');
      }
      const { filename, xml } = buildPrismPzfxForAnalysis(projectId, id);
      return binary(res, Buffer.from(xml, 'utf8'), 'application/xml; charset=utf-8', filename, true);
    }
    if (id && cmd === 'reveal') {
      assertJsonPostReveal(req, method);
      try {
        const a = owned('analysis', id, projectId);
        const dir = resolveAnalysisDiskDir(a, projectId);
        if (!dir || !existsSync(dir)) throw notFound();
        await revealTargetInExplorer(dir, { selectFile: false });
      } catch (error) {
        if (error.status !== 404) throw error;
        return json(res, { error: '无法定位该统计分析的本地文件夹。', code: 'local_file_unavailable' }, 404);
      }
      return json(res, { ok: true });
    }
    if (id && allowedAnalysisFiles.has(cmd) && method === 'GET') {
      const a = owned('analysis', id, projectId);
      if (['cohort.csv', 'derived.csv', 'analysis.R'].includes(cmd) && a.sourceId && (() => { try { return sourceProtection(a.sourceId).privacyMode === 'schema_only'; } catch { return false; } })()) {
        assertUiAdminRequest(req, '读取受保护队列分析底层快照');
      }
      const targetFile = resolveAnalysisArtifactPath(a, cmd, projectId);
      if (cmd === 'figure-layout.json' && !existsSync(targetFile)) {
        return json(res, { fallback: true });
      }
      if (!existsSync(targetFile)) throw notFound();
      const data = readFileSync(targetFile);
      const mime = cmd.endsWith('.svg') ? 'image/svg+xml'
        : cmd.endsWith('.png') ? 'image/png'
        : cmd.endsWith('.json') ? 'application/json; charset=utf-8'
        : cmd.endsWith('.csv') ? 'text/csv; charset=utf-8'
        : 'text/plain; charset=utf-8';
      return binary(res, data, mime);
    }
  }
  if (area === 'documents') {
    if (id === 'harvest' && method === 'POST') {
      return json(res, await runPlugin(projectId, 'plugin:document-asset-harvester', {}, 'human'), 201);
    }
    if (!id && method === 'POST') {
      const b = await body(req); const folderId = folderSlot(projectId, 'document', b.folderId);
      const title = String(b.title || '').trim().slice(0, 120); if (!title) throw new Error('请输入文稿标题。');
      const created = put('document', randomUUID(), { projectId, title, folderId, content: { type: 'doc', content: [{ type: 'paragraph' }] }, analysisIds: [], analysisLinks: {}, citationIds: [] }, { summary: '创建文稿', projectId });
      await commitAssetVersion('document', created.id, { projectId, actor: 'human', message: `创建研究文稿「${title}」` });
      return json(res, created, 201);
    }
    const doc = owned('document', id, projectId);
    if (!cmd && method === 'PATCH') {
      const b = await body(req);
      const patch = {};
      if (b.patch?.content !== undefined) patch.content = b.patch.content;
      if (b.patch?.citationStyle !== undefined) patch.citationStyle = b.patch.citationStyle === 'author_year' ? 'author_year' : 'vancouver';
      if (b.patch?.bilingual) {
        const {
          mode, enabled, primaryLang, secondaryLang, primaryLangPref, secondaryLangPref, secondaryMarkdown,
          sourceLang, targetLang, journalStyle, sourceMarkdown, autoSync
        } = b.patch.bilingual;
        const draft = {
          mode, enabled, primaryLang, secondaryLang, primaryLangPref, secondaryLangPref, secondaryMarkdown,
          sourceLang, targetLang, journalStyle, sourceMarkdown, autoSync
        };
        const previous = doc.bilingual || {};
        patch.bilingual = { ...previous, ...Object.fromEntries(Object.entries(draft).filter(([, value]) => value !== undefined)) };
        if (patch.bilingual.mode === 'primary_secondary' && patch.bilingual.secondaryMarkdown !== undefined) {
          patch.bilingual.sourceMarkdown = patch.bilingual.secondaryMarkdown;
          patch.bilingual.sourceLang = patch.bilingual.secondaryLang || patch.bilingual.sourceLang;
          patch.bilingual.targetLang = patch.bilingual.primaryLang || patch.bilingual.targetLang;
        }
        const changed = ['primaryLang', 'secondaryLang', 'primaryLangPref', 'secondaryLangPref', 'secondaryMarkdown', 'sourceLang', 'targetLang', 'journalStyle', 'sourceMarkdown']
          .some(key => patch.bilingual[key] !== previous[key]);
        if (changed || (patch.content && patch.bilingual.enabled)) patch.bilingual.needsSync = true;
      } else if (patch.content && doc.bilingual?.enabled) {
        patch.bilingual = { ...doc.bilingual, needsSync: true };
      }
      const saved = saveDocument(id, patch, { expectedVersion: b.expectedVersion });
      await commitAssetVersion('document', id, {
        projectId,
        actor: 'human',
        message: b.patch?.citationStyle !== undefined ? `切换引文格式为 ${patch.citationStyle}` : '保存研究文稿与双语对照正文',
        coalesceWindowMs: b.patch?.citationStyle !== undefined ? 0 : 45000
      });
      return json(res, saved);
    }
    if (cmd === 'bilingual' && method === 'POST') {
      const b = await body(req);
      const ac = new AbortController();
      res.on('close', () => { if (!res.writableEnded) ac.abort(); });
      return json(res, await bilingualSyncDocument(projectId, id, { ...b, signal: ac.signal }, 'human'));
    }
    if (cmd === 'save-file' && method === 'POST') {
      const b = await body(req);
      return json(res, await saveManuscriptAsProjectFile(projectId, id, b.format || 'html', b.folderId, 'human', {
        variant: b.variant || 'primary',
        theme: b.theme,
        overwriteFileId: b.overwriteFileId,
        allowStale: Boolean(b.allowStale),
        staleReason: b.staleReason || ''
      }), 201);
    }
    if (cmd === 'analysis' && method === 'POST') {
      const b = await body(req);
      owned('analysis', b.analysisId, projectId);
      const saved = appendAnalysis(id, b.analysisId, 'human', b.expectedVersion);
      await commitAssetVersion('document', id, { projectId, actor: 'human', message: '链接并写入统计分析快照' });
      return json(res, saved);
    }
    if (cmd === 'sync-analysis' && method === 'POST') {
      const b = await body(req);
      const saved = await syncDocumentAnalysis(projectId, id, b.analysisId, 'human', b.expectedVersion);
      await commitAssetVersion('document', id, { projectId, actor: 'human', message: '重算并同步最新统计结果至文稿' });
      return json(res, saved);
    }
    if (cmd === 'citation' && method === 'POST') {
      const b = await body(req);
      if (!projectPapers(projectId).some(p => p.id === b.paperId)) throw notFound();
      const saved = insertCitation(id, b.paperId, b.expectedVersion);
      await commitAssetVersion('document', id, { projectId, actor: 'human', message: '插入标准文献引用' });
      return json(res, saved);
    }
    if (cmd === 'extract-table' && method === 'POST') {
      const b = await body(req);
      const extracted = extractTablesFromTiptapDoc(doc.content);
      const picked = extracted[Number(b.tableIndex) || 0];
      if (!picked) throw new Error('当前文稿中未识别到可提取的结构化表格。');
      const tableName = String(b.name || doc.title || '文稿提取表').trim().slice(0, 120);
      const saved = await precipitateDataset({
        projectId,
        name: tableName,
        stage: 'intermediate',
        fields: picked.fields,
        rows: picked.rows,
        originArea: 'document',
        originKind: 'document',
        originId: doc.id,
        originName: doc.title,
        transform: 'extract_document_table',
        actor: 'human'
      });
      return json(res, { source: saved.source, projectTable: saved.projectTable }, 201);
    }
    if (cmd === 'reveal') {
      assertJsonPostReveal(req, method);
      try {
        const docPath = resolveNativeDocumentDiskPath(doc, projectId);
        if (!docPath || !existsSync(docPath)) throw notFound();
        await revealTargetInExplorer(docPath, { selectFile: true });
      } catch (error) {
        if (error.status !== 404) throw error;
        return json(res, { error: '无法定位该原生文稿的本地文件。', code: 'local_file_unavailable' }, 404);
      }
      return json(res, { ok: true });
    }
    if (cmd === 'verify-prose' && method === 'POST') {
      return json(res, await verifyDocumentProseWithLineage(projectId, id));
    }
    if (cmd === 'export' && method === 'GET') {
      const fmt = u.searchParams.get('format') || 'docx';
      const variant = u.searchParams.get('variant') || 'primary';
      const out = await exportManuscriptByFormat(id, fmt, {
        variant,
        allowStale: u.searchParams.get('allowStale') === 'true',
        staleReason: u.searchParams.get('staleReason') || '',
        actor: 'human'
      });
      return binary(res, out.buffer, out.mime, `${out.filenameBase || doc.title}.${out.ext}`, true);
    }
  }
  if (area === 'files') {
    if (id === 'create' && method === 'POST') {
      const b = await body(req);
      if (String(b.format || '').toLowerCase() === 'pptx') {
        return json(res, await createPptxAssetFile(projectId, b, 'human'), 201);
      }
      return json(res, createTextOrHtmlAssetFile(projectId, b, 'human'), 201);
    }
    if (!id && method === 'POST') {
      const title = path.basename(u.searchParams.get('name') || '').trim().slice(0, 220);
      if (!title || title === '.' || title === '..') throw new Error('请输入有效的文件名称。');
      const format = normalizeFileFormat(title);
      const folderId = folderSlot(projectId, 'document', u.searchParams.get('folder'));
      checkFolder(projectId, 'document', folderId);
      const data = await upload(req);
      const fileId = randomUUID();
      const saved = put('document_file', fileId, {
        projectId,
        folderId,
        title,
        format,
        size: data.length,
        createdAt: new Date().toISOString()
      }, { summary: '导入项目文件', projectId });
      writeProjectFileBlob(projectId, saved, data);
      return json(res, { ...saved, previewable: isPreviewableFileFormat(format) }, 201);
    }
    if (id && cmd === 'render' && method === 'GET') {
      const f = owned('document_file', id, projectId);
      if (!['html', 'htm'].includes(f.format)) throw new Error('仅 HTML 文件支持沙盒网页渲染预览。');
      const diskPath = resolveProjectFileDiskPath(f, projectId);
      if (!diskPath || !existsSync(diskPath)) throw notFound();
      return binary(res, readFileSync(diskPath), 'text/html; charset=utf-8', f.title, false);
    }
    if (id && cmd === 'reveal') {
      assertJsonPostReveal(req, method);
      try {
        const file = owned('document_file', id, projectId);
        const filePath = resolveProjectFileDiskPath(file, projectId);
        if (!filePath || !existsSync(filePath)) throw notFound();
        await revealTargetInExplorer(filePath, { selectFile: true });
      } catch (error) {
        if (error.status !== 404) throw error;
        return json(res, { error: '无法定位该文件的本地副本。', code: 'local_file_unavailable' }, 404);
      }
      return json(res, { ok: true });
    }
    if (id && cmd === 'open') {
      assertJsonPostReveal(req, method);
      assertUiAdminRequest(req, '调用本机默认程序打开项目文件');
      try {
        const file = owned('document_file', id, projectId);
        const filePath = resolveProjectFileDiskPath(file, projectId);
        if (!filePath || !existsSync(filePath)) throw notFound();
        await openTargetWithDefaultApp(filePath);
      } catch (error) {
        if (error.status !== 404) throw error;
        return json(res, { error: '无法定位该文件的本地副本。', code: 'local_file_unavailable' }, 404);
      }
      return json(res, { ok: true });
    }
    if (id && cmd === 'convert-to-document' && method === 'POST') {
      const f = owned('document_file', id, projectId);
      if (f.privacyMode === 'schema_only' || (f.sourceId && (() => { try { return sourceProtection(f.sourceId).privacyMode === 'schema_only'; } catch { return false; } })())) {
        assertUiAdminRequest(req, '将受保护附件转化为站内原生研究文稿');
      }
      const b = await body(req);
      return json(res, await convertFileToNativeDocument(projectId, id, { title: b?.title, folderId: b?.folderId }, 'human'), 201);
    }
    if (id && cmd === 'pptx-theme' && method === 'PATCH') {
      const b = await body(req);
      return json(res, await updatePptxAssetTheme(projectId, id, b.theme, 'human'));
    }
    if (id && !cmd && method === 'PATCH') {
      const b = await body(req);
      return json(res, updateTextOrHtmlAssetFile(projectId, id, b.text, 'human'));
    }
    if (id && method === 'GET') {
      const f = owned('document_file', id, projectId);
      if (f.privacyMode === 'schema_only' || (f.sourceId && (() => { try { return sourceProtection(f.sourceId).privacyMode === 'schema_only'; } catch { return false; } })())) {
        assertUiAdminRequest(req, '读取或下载受保护原始附件');
      }
      if (u.searchParams.has('download')) {
        await enforceDeliveryFreshness(projectId, { attachments: [{ kind: 'file', id: f.id }] }, {
          allowStale: u.searchParams.get('allowStale') === 'true',
          staleReason: u.searchParams.get('staleReason') || '',
          actor: 'human',
          action: 'download_file'
        });
      }
      const diskPath = resolveProjectFileDiskPath(f, projectId);
      if (!diskPath || !existsSync(diskPath)) throw notFound();
      const isRawText = (u.searchParams.has('raw') && isEditableTextFormat(f.format)) || (['html', 'htm'].includes(f.format) && !u.searchParams.has('download'));
      const mime = isRawText ? 'text/plain; charset=utf-8' : mimeForFileFormat(f.format);
      const forceAttachment = u.searchParams.has('download') || !isPreviewableFileFormat(f.format);
      return binary(res, readFileSync(diskPath), mime, f.title, forceAttachment);
    }
  }
  if (area === 'forge') {
    if (!id && method === 'POST') return json(res, await forgeArtifact(projectId, await body(req), 'human'), 201);
    if (id === 'dry-run' && method === 'POST') return json(res, await dryRunVerifyRCode(projectId, await body(req)));
    throw notFound();
  }
  if (area === 'mail') {
    if (id === 'settings' && method === 'GET') return json(res, publicMailSettings());
    if (id === 'settings' && method === 'POST') {
      assertUiAdminRequest(req, '修改站内邮件 SMTP 配置');
      return json(res, saveMailSettings(await body(req)));
    }
    if (id === 'inspect' && method === 'POST') {
      const b = await body(req);
      return json(res, await inspectOutboundPrivacy(projectId, b.attachments || [], { subject: b.subject || '', bodyText: b.bodyText || '' }));
    }
    if (id === 'send' && method === 'POST') {
      const b = await body(req);
      if (b.allowPhiOverride) assertUiAdminRequest(req, '覆盖邮件 PHI 隐私门控');
      return json(res, await dispatchResearchMail(projectId, b, 'human'));
    }
    if (id && cmd === 'eml' && method === 'GET') {
      const out = readOutboxEml(projectId, id);
      return binary(res, out.buffer, 'message/rfc822', `${out.subject.replace(/[\\/:*?"<>|]/g, '_')}.eml`, true);
    }
    throw notFound();
  }
  if (area === 'bookmarks' && method === 'POST') return json(res, createBookmark(projectId, await body(req)), 201);
  if (area === 'browser' && id === 'fetch' && method === 'GET') return json(res, await fetchResearchPage(u.searchParams.get('url') || ''));
  if (area === 'browser' && id === 'trials' && method === 'GET') return json(res, await searchClinicalTrials(u.searchParams.get('q') || ''));
  if (area === 'browser' && id === 'extract-table' && method === 'POST') {
    const b = await body(req);
    const saved = await precipitateDataset({
      projectId,
      name: String(b.name || '网页提取数据表').trim().slice(0, 120),
      stage: b.stage || 'raw',
      fields: b.fields,
      rows: b.rows,
      originArea: 'browser',
      originKind: 'webpage',
      originId: b.url || '',
      originName: b.pageTitle || b.url || '网页数据',
      transform: 'browser_extract_table',
      actor: 'human'
    });
    return json(res, saved, 201);
  }
  if (area === 'browser' && id === 'clip' && method === 'POST') return json(res, clipPageToDocument(projectId, await body(req)), 201);
  if (area === 'verifier' && method === 'GET') {
    if (id === 'packs') return json(res, listRulePacks());
    const rowParam = u.searchParams.get('row');
    return json(res, await verifyProjectTable(projectId, {
      tableId: u.searchParams.get('table') || undefined,
      rowId: rowParam ? Number(rowParam) : undefined,
      packId: u.searchParams.get('pack') || 'auto'
    }));
  }
  if (area === 'plugins') {
    if (!id && method === 'GET') return json(res, listPlugins(projectId));
    if (!id && method === 'POST') return json(res, registerPlugin(projectId, await body(req), 'human'), 201);
    if (id && cmd === 'run' && method === 'POST') {
      const b = await body(req);
      return json(res, await runPlugin(projectId, decodeURIComponent(id), b, 'human'));
    }
    if (id && !cmd && method === 'DELETE') return json(res, removePlugin(projectId, decodeURIComponent(id), 'human'));
  }
  if (area === 'skills') {
    if (!id && method === 'GET') return json(res, listSkills(projectId));
    if (!id && method === 'POST') return json(res, saveSkill(projectId, await body(req)), 201);
    if (id && cmd === 'run' && method === 'POST') {
      const b = await body(req);
      if (b.sessionId) checkSession(projectId, b.sessionId);
      const out = await runSkill(projectId, decodeURIComponent(id), b, 'human');
      if (b.sessionId) {
        addMessage(b.sessionId, 'assistant', { text: `【医疗 Skill 执行完成】${out.summary}`, demo: true }, projectId);
      }
      return json(res, out);
    }
    if (id && !cmd && method === 'DELETE') return json(res, removeSkill(projectId, decodeURIComponent(id)));
  }
  if (area === 'tools' && id === 'bench-writeback' && method === 'POST') {
    throw Object.assign(new Error('示例判读写回已停用。'), { status: 410 });
  }
  if (area === 'tools' && method === 'POST') return json(res, createTool(projectId, await body(req)), 201);
  if (area === 'bookmarks' && id && method === 'DELETE') { owned('bookmark', id, projectId); remove('bookmark', id, 'human', projectId); return json(res, { ok: true }); }
  if (area === 'sparks') {
    if (!id && method === 'GET') return json(res, listResearchSparks(projectId));
    if (id && cmd === 'dismiss' && method === 'POST') return json(res, dismissResearchSparkBanner(projectId, id, 'human'));
  }
  if (area === 'wsi') {
    if (id === 'status' && method === 'GET') return json(res, getLocalPathologyArchiveStatus());
    if (id === 'slides' && method === 'GET') {
      return json(res, listReadableWsiSlides({
        mode: u.searchParams.get('mode') || 'archive',
        directoryPath: u.searchParams.get('dir') || '',
        limit: Number(u.searchParams.get('limit')) || 40
      }));
    }
    if (id === 'preview' && method === 'POST') {
      return json(res, renderWsiSlidePreview(await body(req)));
    }
    if (id === 'import' && method === 'POST') return json(res, await precipitateWsiCohortToProject(projectId, await body(req), 'human'), 201);
  }
  if (area === 'dicom') {
    if (id === 'reference' && method === 'GET') {
      return json(res, { ok: true, slices: loadReferenceDicomSeries() });
    }
    if (id === 'scan' && method === 'POST') {
      const b = await body(req);
      return json(res, { ok: true, slices: scanLocalDicomDirectory(b.directoryPath, { limit: Number(b.limit) || 60 }) });
    }
    if (id === 'parse' && method === 'POST') {
      const b = await body(req);
      const files = Array.isArray(b.files) ? b.files : [];
      if (!files.length) throw new Error('请上传至少 1 个 .dcm 医学影像文件。');
      const slices = files.slice(0, 60).map(f => parseDicomBuffer(Buffer.from(String(f.base64 || ''), 'base64'), { fileName: f.name || 'upload.dcm' }));
      return json(res, { ok: true, slices });
    }
    if (id === 'precipitate' && method === 'POST') {
      return json(res, await precipitateDicomCohort(projectId, { ...(await body(req)), actor: 'human' }), 201);
    }
  }
  if (area === 'igv') {
    if (id === 'reference' && method === 'GET') {
      const ref = buildReferenceIgvDataset();
      const desktop = await probeLocalIgvDesktop();
      return json(res, { ok: true, ...ref, ...desktop, sampleSummaries: summarizeIgvSamples(ref) });
    }
    if (id === 'parse' && method === 'POST') {
      const b = await body(req);
      const parsed = parseCustomGenomicsFiles(b.files || [], { panelSizeMb: Number(b.panelSizeMb) || 1.6 });
      const desktop = await probeLocalIgvDesktop();
      return json(res, { ok: true, ...parsed, ...desktop, sampleSummaries: summarizeIgvSamples(parsed) });
    }
    if (id === 'goto' && method === 'POST') {
      const b = await body(req);
      return json(res, await sendIgvDesktopLocus(b.locus));
    }
    if (id === 'precipitate' && method === 'POST') {
      return json(res, await precipitateIgvCohort(projectId, { ...(await body(req)), actor: 'human' }), 201);
    }
  }
  if (area === 'tool-packs') {
    if (!id && method === 'GET') return json(res, listInstalledToolPacks());
    if (id === 'register' && method === 'POST') {
      const b = await body(req);
      return json(res, registerCommunityToolPack(projectId, b.manifest || b, 'human'), 201);
    }
    if (id && cmd === 'run' && method === 'POST') {
      return json(res, await executeDeclarativeToolPack(projectId, id, await body(req), 'human'), 201);
    }
  }
  if (area === 'sessions') {
    if (!id && method === 'POST') return json(res, createChatSession(projectId), 201);
    if (id) { checkSession(projectId, id); if (!cmd && method === 'GET') return json(res, messages(id)); }
    if (cmd === 'stop' && method === 'POST') {
      return json(res, cancelActiveRun(id));
    }
    if (cmd === 'send' && method === 'POST') {
      const b = await body(req);
      const hasRefs = Array.isArray(b.refs) && b.refs.length > 0;
      if (!b.text?.trim() && !hasRefs) throw new Error('请输入任务或拖入需分析的工作区资产。');
      if (!publicSettings().configured) throw new Error('请先配置模型连接。');
      if (agentStatus().running) throw Object.assign(new Error('请等待当前任务完成。'), { status: 409 });
      void runAgent(id, b.text || '', projectId, hasRefs ? b.refs : []).catch(e => addMessage(id, 'error', { text: e.message }, projectId));
      return json(res, { sessionId: id }, 202);
    }
    if (cmd === 'example' && method === 'POST') {
      const tbl = resolveTable(projectId);
      const a = await runAnalysis({ type: 'baseline', projectId, tableId: tbl.id, autoSync: true }, 'demo');
      const d = projectAssets('document', projectId)[0];
      if (d) appendAnalysis(d.id, a.id, 'demo', d.version);
      addMessage(id, 'assistant', {
        text: `示例流程已完成：从项目表「${tbl.name}」读取 ${a.n} 例记录（已启用自动同步快照），在本地 R 完成基线统计并建立文稿血缘链接。你可以修改队列纳入标准，再前往「文稿」页观察图表重算与过期核验提示。`,
        demo: true,
        steps: [
          { id: randomUUID(), tool: 'data_read', label: '读取项目表结构与队列条件', status: 'done', detail: `${tbl.name}（N=${a.n}）` },
          { id: randomUUID(), tool: 'analysis_run', label: '调用本机 R 生成基线表与分布图', status: 'done', detail: a.name },
          ...(d ? [{ id: randomUUID(), tool: 'document_insert_analysis', label: '写入文稿并记录快照血缘', status: 'done', detail: d.title }] : [])
        ]
      }, projectId);
      return json(res, { analysisId: a.id });
    }
    if (cmd === 'checkpoint-demo' && method === 'POST') {
      const tbl = resolveTable(projectId);
      const dataset = await projectDataset(projectId, tbl.id);
      const currentVersion = tbl.id === 'demo-cohort' ? projectOf(projectId).version : tbl.version;
      const hasAge = dataset.fields.some(f => f.name === 'age');
      const hasScore = dataset.fields.some(f => f.name === 'calibrated_score');
      const proposedArgs = hasScore
        ? { table_id: tbl.id, rules: [{ field: 'calibrated_score', op: 'gte', value: 0.9 }], expected_version: currentVersion }
        : hasAge
          ? { table_id: tbl.id, group: tbl.filter?.group || 'all', min_age: (tbl.filter?.minAge || 18) >= 40 ? 18 : 45, included_only: true, rules: tbl.filter?.rules || [], expected_version: currentVersion }
          : { table_id: tbl.id, rules: [{ field: dataset.fields[0]?.name || 'id', op: 'truthy' }], expected_version: currentVersion };
      const title = hasScore ? '收紧甲基化队列纳入阈值（校准分值 ≥ 0.90）' : hasAge ? `调整队列年龄纳入标准（最小年龄 → ${proposedArgs.min_age} 岁）` : '调整项目队列纳入规则';
      const summary = hasScore
        ? `拟在表「${tbl.name}」应用高质量分类阈值（calibrated_score ≥ 0.90），批准后将自动触发绑定 R 图表重算，并在研究文稿中提示哪些段落需同步更新。`
        : `拟将表「${tbl.name}」最小纳入年龄由 ${tbl.filter?.minAge || 18} 岁调整为 ${proposedArgs.min_age} 岁（仅纳入研究=是）。批准后可前往「文稿」页体验从论文图表一键追溯 R 脚本与新旧样本量对比。`;
      saveProjectPolicy(projectId, { checkpointMode: true });
      const cp = createCheckpoint({
        projectId,
        sessionId: id,
        toolName: 'cohort_update',
        args: proposedArgs,
        title,
        summary,
        assetArea: 'data'
      });
      return json(res, cp, 201);
    }
  }
  throw notFound();
}
