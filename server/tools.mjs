import { z } from 'zod';
import manifest from '../package.json' with { type: 'json' };
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { root, dataDir, get, list, put, versions, events } from './store.mjs';
import { updateRow, batchUpdateRows, addRow, addField } from './baserow.mjs';
import { runAnalysis, rerunAnalysis, analyses, presets, synchronizeAnalyses } from './analysis.mjs';
import { addPaper, addPaperClaim, updatePaper, searchPubMed, saveDocument, appendAnalysis, syncDocumentAnalysis, insertCitation } from './domain.mjs';
import {
  projectOf, projectAssets, projectPapers, projectDataset, owned, tables, linkPaper, resolveTable,
  linkTable, sourceDataset, sourceLineage, sources, sharedSources, createBookmark, folderSlot, createSubset, createProject,
  normalizeFilter, normalizeColumns, assertWritableSource, sourceProtection, summarizeDatasetPrivacy, safeSummaryRows,
  isSensitiveDatasetField, SPECIMEN_OR_ID_COL,
  screenRowsForSensitiveValues, screenObjectForSensitiveValues, screenTextForSensitiveValues, relatePapers, edgeTypes
} from './projects.mjs';
import { catalogAction, catalogState } from './catalog.mjs';
import { extractFileText, projectPolicy, createCheckpoint } from './checkpoints.mjs';
import { verifyProjectTable } from './verifier.mjs';
import { fetchResearchPage, clipPageToDocument, searchClinicalTrials } from './browser.mjs';
import { listSkills, saveSkill, runSkill } from './skills.mjs';
import { markdownToTiptapDoc, markdownToTiptapNodes } from './markdown.mjs';
import { parseSpreadsheetBuffer } from './spreadsheet.mjs';
import {
  precipitateDataset, cleanAndAuditDataset, materializeAnalysisTable, computeSixLibraryGraph
} from './pipeline.mjs';
import { runSciStatAudit } from './scistat-bridge.mjs';
import { listPlugins, runPlugin, registerPlugin } from './plugins.mjs';
import {
  commitAssetVersion, recordSourceAndLinkedTablesCommit,
  getGitHistory, getGitCommitDetail, restoreGitCommit
} from './vcs.mjs';
import {
  bilingualSyncDocument, saveManuscriptAsProjectFile,
  createTextOrHtmlAssetFile, updateTextOrHtmlAssetFile, buildCustomPptxAssetFile,
  convertFileToNativeDocument, createOrEditOfficeAssetFile,
  verifyDocumentProseWithLineage
} from './documents-suite.mjs';
import { forgeArtifact } from './forge.mjs';
import { assessDeliveryFreshness } from './freshness.mjs';
import { decorateProjectAssetPaths, resolveProjectFileDiskPath, syncProjectExplicitFilesystem } from './project-fs.mjs';
import { dispatchResearchMail } from './mailer.mjs';
import { normalizeFigureOptions, resolvePaletteColors } from './figure-style.mjs';

const figureOptionsInputSchema = z.object({
  language: z.enum(['zh', 'en']).optional(),
  palette: z.string().max(40).describe('配色主题：nature (Nature/NPG)、nejm、lancet、jama、blue_green (蓝绿)、monochrome (黑白灰单色)、okabe_ito (色盲友好)、clinsaber 或 default').optional(),
  custom_colors: z.array(z.string().max(16)).max(12).describe('按分组顺序自定义 #RRGGBB 色值数组，例如 ["#3C5488", "#4DBBD5"]').optional(),
  title: z.string().max(160).describe('主标题；传空字符串 "" 可隐藏标题').optional(),
  subtitle: z.string().max(160).optional(),
  x_label: z.string().max(120).optional(),
  y_label: z.string().max(120).optional(),
  unit: z.string().max(80).optional(),
  caption: z.string().max(220).optional(),
  show_axes: z.boolean().describe('快捷开关：设为 false 同时隐藏横纵坐标轴与边框').optional(),
  show_x_axis: z.boolean().optional(),
  show_y_axis: z.boolean().optional(),
  show_grid: z.boolean().optional(),
  frame_style: z.enum(['l', 'o', 'n']).describe('坐标边框：l=L型三线，o=四周全框，n=无边框').optional(),
  show_points: z.boolean().describe('是否叠加散点/删失标记/截断点').optional(),
  show_stats: z.boolean().describe('是否在图上显示 P 值/检验副标题/数值标注').optional(),
  show_counts: z.boolean().describe('是否在组标签/图例中显示样本量 (n=...)').optional(),
  show_caption: z.boolean().optional(),
  show_legend: z.boolean().optional(),
  point_size: z.number().min(0.35).max(2.5).optional(),
  point_alpha: z.number().min(0.05).max(1).optional(),
  fill_alpha: z.number().min(0).max(0.95).optional(),
  line_width: z.number().min(0.5).max(4).optional(),
  font_scale: z.number().min(0.65).max(1.6).optional(),
  y_min: z.number().nullable().optional(),
  y_max: z.number().nullable().optional(),
  aspect_preset: z.enum(['auto', 'journal_4_3', 'wide_16_9', 'square_1_1', 'tall_3_4']).optional()
});

function mapFigureOptionsInput(input) {
  if (!input || typeof input !== 'object') return undefined;
  return normalizeFigureOptions({
    language: input.language,
    palette: input.palette,
    customColors: input.custom_colors ?? input.customColors,
    title: input.title,
    subtitle: input.subtitle,
    xLabel: input.x_label ?? input.xLabel,
    yLabel: input.y_label ?? input.yLabel,
    unit: input.unit,
    caption: input.caption,
    showAxes: input.show_axes ?? input.showAxes,
    showXAxis: input.show_x_axis ?? input.showXAxis,
    showYAxis: input.show_y_axis ?? input.showYAxis,
    showGrid: input.show_grid ?? input.showGrid,
    frameStyle: input.frame_style ?? input.frameStyle,
    showPoints: input.show_points ?? input.showPoints,
    showStats: input.show_stats ?? input.showStats,
    showCounts: input.show_counts ?? input.showCounts,
    showCaption: input.show_caption ?? input.showCaption,
    showLegend: input.show_legend ?? input.showLegend,
    pointSize: input.point_size ?? input.pointSize,
    pointAlpha: input.point_alpha ?? input.pointAlpha,
    fillAlpha: input.fill_alpha ?? input.fillAlpha,
    lineWidth: input.line_width ?? input.lineWidth,
    fontScale: input.font_scale ?? input.fontScale,
    yMin: input.y_min ?? input.yMin,
    yMax: input.y_max ?? input.yMax,
    aspectPreset: input.aspect_preset ?? input.aspectPreset
  });
}

function documentFor(projectId, id) {
  return id ? owned('document', id, projectId) : projectAssets('document', projectId)[0] || (() => { throw new Error('当前项目没有可编辑文稿。'); })();
}

function modelAuditSummary(report, sourceId = report.sourceId) {
  if (!sourceId || sourceProtection(sourceId).privacyMode !== 'schema_only') return report;
  const { repeatedUnits, unitIds, rowIds, ...experimentalUnit } = report.experimentalUnit || {};
  return { ...report, experimentalUnit, privacyProtected: true };
}

async function protectedDatasetsForProject(projectId) {
  const projTables = tables(projectId);
  const seen = new Set();
  const datasets = [];
  for (const tbl of projTables) {
    if (!tbl.sourceId) continue;
    try {
      const prot = sourceProtection(tbl.sourceId);
      if (prot.privacyMode === 'schema_only') {
        const rootId = prot.rootId || sourceLineage(tbl.sourceId).at(-1)?.id || tbl.sourceId;
        if (!seen.has(rootId)) {
          seen.add(rootId);
          datasets.push(await sourceDataset(rootId));
        }
        if (tbl.sourceId !== rootId && !seen.has(tbl.sourceId)) {
          seen.add(tbl.sourceId);
          datasets.push(await sourceDataset(tbl.sourceId));
        }
      }
    } catch { /* ignore unavailable source */ }
  }
  return datasets;
}

function parentIdsOfLineage(lineage) {
  if (!lineage) return [];
  return [...new Set(
    [...(lineage.parentSourceId ? [lineage.parentSourceId] : []), ...(Array.isArray(lineage.parentSourceIds) ? lineage.parentSourceIds : [])]
      .filter(Boolean)
  )];
}

async function protectedDatasetsForSource(sourceId) {
  if (!sourceId) return [];
  try {
    const prot = sourceProtection(sourceId);
    if (prot.privacyMode !== 'schema_only') return [];
    const rootId = prot.rootId || sourceLineage(sourceId).at(-1)?.id || sourceId;
    const out = [await sourceDataset(rootId)];
    if (sourceId !== rootId) out.push(await sourceDataset(sourceId));
    return out;
  } catch {
    return [];
  }
}

async function protectedDatasetsForLineage(lineage) {
  const parentIds = parentIdsOfLineage(lineage);
  if (!parentIds.length) return [];
  const seen = new Set();
  const out = [];
  for (const pid of parentIds) {
    for (const ds of await protectedDatasetsForSource(pid)) {
      if (ds?.sourceId && !seen.has(ds.sourceId)) {
        seen.add(ds.sourceId);
        out.push(ds);
      }
    }
  }
  return out;
}

async function screenPayloadForProject(payload, projectId) {
  const protectedDatasets = await protectedDatasetsForProject(projectId);
  if (!protectedDatasets.length) return payload;
  const { value, redacted } = screenObjectForSensitiveValues(payload, protectedDatasets);
  if (redacted > 0 && value && typeof value === 'object' && !Array.isArray(value)) {
    return { ...value, privacyProtected: true };
  }
  return value;
}

function modelAnalysis(analysis, protectedDatasets = []) {
  if (!analysis.sourceId || sourceProtection(analysis.sourceId).privacyMode !== 'schema_only') return analysis;
  const { output, code, userCode, ...metadata } = analysis;
  const colSafe = safeSummaryRows(analysis.rows);
  const maxRows = analysis.type === 'custom' ? 40 : 0;
  const maxCellChars = analysis.type === 'custom' ? 240 : 0;
  const screened = screenRowsForSensitiveValues(colSafe, protectedDatasets, { maxRows, maxCellChars });
  return {
    ...metadata,
    rows: screened.rows,
    ...(screened.truncated ? { truncated: true } : {}),
    ...(screened.redacted > 0 ? { redactedCount: screened.redacted } : {}),
    privacyProtected: true
  };
}

function modelDataset(dataset, protectedDatasets = []) {
  const lineage = dataset.lineageMeta;
  const parentIds = parentIdsOfLineage(lineage);
  if (dataset.stage === 'derived' && lineage?.originArea === 'analysis' && parentIds.length
      && (dataset.privacyMode === 'schema_only' || parentIds.some(pid => {
        try { return sourceProtection(pid).privacyMode === 'schema_only'; } catch { return false; }
      }))) {
    const colSafe = safeSummaryRows(dataset.rows);
    const screened = screenRowsForSensitiveValues(colSafe, protectedDatasets, { maxRows: 40, maxCellChars: 240 });
    return {
      ...dataset,
      privacyProtected: true,
      privacyMode: 'schema_only',
      rows: screened.rows,
      count: screened.rows.length,
      ...(screened.truncated ? { truncated: true } : {}),
      ...(screened.redacted > 0 ? { redactedCount: screened.redacted } : {})
    };
  }
  if (dataset.privacyMode === 'schema_only' || (dataset.sourceId && sourceProtection(dataset.sourceId).privacyMode === 'schema_only')) {
    return summarizeDatasetPrivacy(dataset);
  }
  return dataset;
}

async function protectedUploadMetadata(file, projectId) {
  let rowCount = null;
  let columnCount = null;
  if (file.sourceId) {
    try {
      const ds = await sourceDataset(file.sourceId);
      rowCount = ds.rows.length;
      columnCount = ds.fields.length;
    } catch { /* fallback to blob inspection */ }
  }
  if (rowCount === null && ['csv', 'tsv'].includes(String(file.format || '').toLowerCase())) {
    const blobPath = resolveProjectFileDiskPath(file, projectId);
    if (blobPath && existsSync(blobPath)) {
      try {
        const parsed = Papa.parse(readFileSync(blobPath, 'utf8'), { header: true, skipEmptyLines: true });
        rowCount = (parsed.data || []).length;
        columnCount = (parsed.meta?.fields || []).length;
      } catch { /* keep null */ }
    }
  }
  return {
    id: file.id,
    title: file.title,
    format: file.format,
    size: file.size,
    rowCount,
    columnCount,
    projectId,
    privacyProtected: true,
    privacyNotice: '该上传文件包含受保护原始患者数据（schema_only），仅返回文件元数据（名称、大小、行列数），正文与逐行明细保留在本机。'
  };
}

const filterRuleSchema = z.object({
  field: z.string().min(1),
  op: z.enum(['eq', 'neq', 'gte', 'lte', 'contains', 'truthy', 'falsy']),
  value: z.union([z.string(), z.number(), z.boolean()]).optional()
});

const checkpointTools = {
  cohort_update: args => ({
    title: '修改队列纳入/排除标准',
    summary: `拟更新项目表筛选条件：分组=${args.group ?? 'all'}，最小年龄=${args.min_age ?? 0}，仅纳入=${args.included_only ?? false}${args.rules?.length ? `，自定义规则 ${args.rules.length} 条` : ''}。`,
    assetArea: 'data'
  }),
  skill_run: args => args.skill_id === 'builtin:statistical-figure-review' && args.mode === 'replot' ? {
    title: '重新绘制统计图外观',
    summary: `使用现有队列与统计方法重绘图表${args.palette ? `（配色：${args.palette}）` : ''}${args.custom_colors?.length ? `（自定义色值：${args.custom_colors.join(', ')}）` : ''}${args.show_axes === false ? '（隐藏横纵坐标轴）' : ''}，并保存质控记录。`,
    assetArea: 'analysis'
  } : null,
  data_update: args => ({
    title: `修改病例记录 #${args.row_id}`,
    summary: `拟更新字段：${Object.entries(args.patch || {}).map(([k, v]) => `${k}=${v}`).join('，')}。`,
    assetArea: 'data'
  }),
  data_batch_update: args => ({
    title: `批量更新 ${args.updates?.length || 0} 条数据记录`,
    summary: `拟批量修改 ${args.updates?.length || 0} 条记录字段值。`,
    assetArea: 'data'
  }),
  data_enrich_and_project: args => ({
    title: `扩充原始数据库字段并生成项目表「${args.project_table_name}」`,
    summary: `拟在原始数据库为 ${args.row_updates?.length || 0} 条横排记录新增/写入派生列，并在项目表格集汇总生成目标视图「${args.project_table_name}」（展示 ${args.target_columns?.length || 0} 列）。`,
    assetArea: 'data'
  }),
  data_add: args => ({
    title: '新增数据表记录',
    summary: `拟新增一条记录（字段：${Object.keys(args.row || {}).join('、')}）。`,
    assetArea: 'data'
  }),
  document_append: args => ({
    title: '向研究文稿追加正文段落',
    summary: `拟追加内容：「${String(args.text || '').slice(0, 140)}${String(args.text || '').length > 140 ? '…' : ''}」`,
    assetArea: 'document'
  }),
  document_replace_text: args => ({
    title: '修订研究文稿正文表述',
    summary: `拟将「${String(args.old_text || '').slice(0, 60)}」替换为「${String(args.new_text || '').slice(0, 80)}」。`,
    assetArea: 'document'
  }),
  document_insert_analysis: args => ({
    title: '将统计图表与结论链接至文稿',
    summary: `拟将统计分析（${args.analysis_id}）插入研究文稿并建立版本血缘追踪。`,
    assetArea: 'document'
  }),
  literature_update: args => ({
    title: '修改共享文献纳入状态或笔记',
    summary: `拟更新文献（${args.id}）状态/标签/笔记。`,
    assetArea: 'literature'
  }),
  git_restore: args => ({
    title: `回滚 ${args.kind === 'document' ? '研究文稿' : '数据表'} Git 版本至 #${String(args.sha || '').slice(0, 7)}`,
    summary: `拟将资产（${args.id}）状态回滚至历史提交 #${String(args.sha || '').slice(0, 7)}${args.reason ? `（原因：${args.reason}）` : ''}。`,
    assetArea: args.kind === 'document' ? 'document' : 'data'
  }),
  station_mail_send: args => ({
    title: `发送站内学术协作邮件至 ${args.to || '指定收件人'}`,
    summary: `拟发送主题「${args.subject}」（附带 ${(args.attachments || []).length} 个研究资产附件）。`,
    assetArea: 'document'
  }),
  office_file_edit: args => args.file_id ? ({
    title: '修订文稿库 DOCX/PPTX 文件原件',
    summary: args.replacements?.length
      ? `拟在文件（${args.file_id}）执行 ${args.replacements.length} 处原包无损文本替换。`
      : args.append_markdown
        ? `拟向 DOCX 文件（${args.file_id}）末尾追加段落。`
        : `拟重写更新 DOCX 文件（${args.file_id}）。`,
    assetArea: 'document'
  }) : null
};

const toolLabels = {
  workspace_read: '读取当前项目资产与版本状态',
  catalog_read: '读取六库目录结构与共享索引',
  catalog_edit: '调整资产目录或链接关系',
  project_create: '创建新研究项目并初始化六库目录',
  bookmark_add: '收藏在线数据库/工具链接',
  document_create: '新建站内原生研究文稿',
  file_read: '读取项目导入文稿/附件内容',
  file_convert_to_document: '将导入的 Word/MD/TXT 文件转化为原生研究文稿',
  office_file_edit: '新建或原包修订 Word (.docx) / 幻灯片 (.pptx) 文件',
  data_read: '读取项目表结构与数据（遵循隐私策略）',
  data_update: '修改数据表记录',
  data_batch_update: '批量写入多行数据表记录',
  data_enrich_and_project: '在原始数据库扩充派生列并投影生成目标项目表',
  data_add: '新增数据表记录',
  data_sources: '查看共享原始数据库（遵循隐私策略）',
  data_subset_add: '从原始数据库派生记录子集',
  data_field_add: '新增数据表字段列',
  project_table_add: '将数据源引用为当前项目表',
  project_table_columns: '配置项目表显示列与列顺序',
  cohort_update: '调整研究队列纳入/排除标准',
  literature_search: '检索 PubMed 真实文献元数据',
  literature_add: '登记共享文献并归入当前项目',
  literature_update: '更新文献纳入状态与批注',
  literature_relate: '建立显式文献证据关系边',
  literature_claim_add: '提炼文献显式证据主张 (Claim)',
  analysis_run: '调用本地 R 运行预设统计分析',
  analysis_r: '调用本地 R 运行自定义脚本',
  document_read: '读取研究文稿内容与血缘快照',
  document_verify_prose: '使用 LLM 与关联 R 统计血缘交叉核验自由正文与手写表格数值',
  document_append: '向研究文稿追加段落',
  document_replace_text: '精确修订研究文稿段落',
  document_insert_analysis: '将统计分析图表链接至文稿',
  document_sync_analysis: '重算并同步文稿中的统计快照数值',
  document_insert_citation: '向研究文稿插入标准文献引用',
  case_verify: '对病例或队列执行 WHO CNS5 显式医学证据核验',
  browser_fetch: '通过内置研究阅读器读取公开网页/DOI并识别文献',
  browser_clip: '将网页重点内容摘录保存为项目文稿',
  skill_list: '查看当前可用医疗科研与随访 Skill 列表',
  skill_run: '执行标准化医疗科研/核验/随访 Skill',
  skill_save: '将专家常用流程沉淀为可复用医疗 Skill',
  git_log: '读取数据表或研究文稿的 Git 版本提交历史与分支',
  git_diff: '对比数据表或研究文稿两个 Git 提交版本的差异',
  git_commit: '为数据表或文稿保存里程碑 Git 版本提交与标签',
  git_restore: '回滚数据表或研究文稿至指定历史 Git 提交',
  six_library_status: '读取当前项目六库联通拓扑与待补齐血缘缺口',
  data_clean_and_precipitate: '执行实验单元审计、数值清洗并主动沉淀中间数据表',
  data_precipitate_table: '将原始或中间派生表格主动沉淀入数据库并登记血缘',
  analysis_materialize_table: '将统计分析结果表/预测明细表反向沉淀入数据库',
  scistat_run: '调用 SciStat 严谨统计核验引擎（单元层级/混杂诊断/效应量）',
  browser_extract_table: '提取公开网页表格并沉淀至项目数据库',
  browser_clinical_trials: '检索 ClinicalTrials.gov 试验并沉淀至数据库与文献库',
  document_harvest_assets: '从文稿与附件反向收割结构化表格和 DOI 入库',
  plugin_list: '查看工具库中的可执行跨六库插件列表',
  plugin_run: '执行跨六库插件打通数据、文献、统计与文稿',
  plugin_register: '注册自定义跨六库数据处理与统计插件',
  document_bilingual_sync: '执行 1:1 同格式中英双语对照同步',
  document_export_asset: '将文稿导出并沉淀为 Word/PPT/HTML/TXT 库资产',
  presentation_build: '调用 PptxGenJS 自由构建多主题多版式学术汇报 PPTX',
  html_file_create_or_edit: '在文稿库新建或编辑 HTML/TXT 源码并关联浏览器',
  skill_or_plugin_forge: 'AI 自进化编写经 R 沙箱自测的专属 Skill/插件',
  station_mail_send: '经过 PHI 隐私门控发送站内邮件或生成 .eml 包'
};

export const tools = [
  {
    name: 'workspace_read',
    description: '读取当前项目的表、文献（含证据主张与关系网络）、文稿、附件、分析和核验策略；开始工作时先调用。',
    schema: z.object({}),
    run: async (_, p) => {
      syncProjectExplicitFilesystem(p, { scanDisk: true });
      const protectedDatasets = await protectedDatasetsForProject(p);
      const decorated = decorateProjectAssetPaths(p, {
        project: projectOf(p),
        folders: projectAssets('asset_folder', p).filter(f => !f.isRoot),
        analyses: analyses(p),
        documents: projectAssets('document', p),
        files: projectAssets('document_file', p)
      }, { redactHostPaths: protectedDatasets.length > 0 });
      const sparks = list('research_spark').filter(s => s.projectId === p && !s.deletedAt);
      const screenIfNeeded = v => (protectedDatasets.length ? screenObjectForSensitiveValues(v, protectedDatasets).value : v);
      return {
        versions: versions(),
        project: decorated.project,
        policy: projectPolicy(p),
        tables: tables(p),
        literature: projectPapers(p),
        paperEdges: list('paper_edge'),
        documents: screenIfNeeded(decorated.documents),
        files: screenIfNeeded(decorated.files),
        bookmarks: projectAssets('bookmark', p),
        analyses: decorated.analyses.map(a => modelAnalysis(a, protectedDatasets)),
        researchSparks: screenIfNeeded(sparks),
        freshness: await assessDeliveryFreshness(p),
        presets
      };
    }
  },
  {
    name: 'catalog_read',
    description: '查看当前项目的六个资产目录、文件夹与资产 ID，以及共享数据和文献索引。',
    schema: z.object({}),
    run: async (_, p) => {
      const c = catalogState();
      return { areas: Object.fromEntries(Object.entries(c.areas).map(([k, groups]) => [k, groups.find(g => g.id === p)])), sources: c.sources, literature: c.literature };
    }
  },
  {
    name: 'catalog_edit',
    description: '在当前项目创建目录或工具；重命名、复制产生副本（duplicate）、移动、移除目录与资产；把共享文献或数据链接到指定项目文件夹。内置核心工具不可移除。',
    schema: z.object({
      action: z.enum(['create', 'rename', 'duplicate', 'move', 'archive', 'link', 'visibility']),
      kind: z.enum(['folder', 'table', 'paper', 'shared-paper', 'source', 'analysis', 'document', 'file', 'bookmark', 'tool']),
      id: z.string().optional(),
      area: z.enum(['data', 'literature', 'analysis', 'document', 'browser', 'tools']).optional(),
      folderId: z.string().nullable().optional(),
      name: z.string().optional(),
      url: z.string().optional(),
      description: z.string().optional(),
      visibility: z.enum(['private', 'public']).optional()
    }),
    run: async (a, p) => catalogAction({ ...a, projectId: p }, { currentProject: p, actor: 'ai' })
  },
  {
    name: 'project_create',
    description: '当医生明确要求新建一个研究项目时，创建新项目并自动在六库建立同名根目录。在任意外部智能体（Codex、Claude Code、Antigravity、Gemini CLI、Cursor、Windsurf、OpenCode 或 ACRI HTTP 客户端）中调用时，请将 project_dir 设为当前智能体所在项目工作区的本地文件夹绝对路径（未传时自动采用 MCP 客户端当前工作区目录或 x-clinsaber-workspace-root 请求头），项目文稿及既有文件将直接在该目录根下原位读取与保存，统计分析将显式保存在该目录下的 Statistical_Analyses/ 中。',
    schema: z.object({
      name: z.string().trim().min(1).max(120),
      description: z.string().max(300).optional(),
      project_dir: z.string().trim().max(500).optional().describe('项目本地文件夹绝对路径（即当前外部智能体所在项目工作区目录）。未提供时自动绑定当前 MCP / ACRI 客户端工作区目录。')
    }),
    run: async (a, _p, meta) => createProject({
      name: a.name,
      description: a.description,
      project_dir: a.project_dir,
      workspaceRoot: meta?.workspaceRoot
    })
  },
  {
    name: 'bookmark_add',
    description: '把一个在线数据库或工具 URL 收藏到当前项目的浏览器目录。',
    schema: z.object({ name: z.string(), url: z.url(), folderId: z.string().nullable().optional() }),
    run: async (a, p) => createBookmark(p, a)
  },
  {
    name: 'document_create',
    description: '在当前项目创建站内【原生研究文稿】（支持 1:1 双语同构、引文、Git 版本、统计血缘及富文本/三线表人机协同编辑；并非静态 .docx 文件）。注意：当医生要求对数据表进行处理并生成目标表格/队列评估表时，严禁调用此工具写文稿替代建表，必须调用 data_enrich_and_project！',
    schema: z.object({ title: z.string().trim().min(1).max(120), text: z.string().max(30000).optional(), folderId: z.string().nullable().optional() }),
    run: async (a, p) => {
      const created = put('document', randomUUID(), { projectId: p, title: a.title, folderId: folderSlot(p, 'document', a.folderId), content: a.text ? markdownToTiptapDoc(a.text) : { type: 'doc', content: [{ type: 'paragraph' }] }, analysisIds: [], analysisLinks: {}, citationIds: [] }, { actor: 'ai', summary: '创建原生研究文稿', projectId: p });
      await commitAssetVersion('document', created.id, { projectId: p, actor: 'ai', message: `AI 创建原生研究文稿「${a.title}」` });
      return created;
    }
  },
  {
    name: 'file_convert_to_document',
    description: '将文稿库中已导入的 Word (.docx)、Markdown (.md) 或纯文本 (.txt) 文件高保真转化为站内【原生研究文稿】（完整保留原 Word 标题层级、粗斜体、列表与表格，同时原文件保留不动）。转化后即可执行 1:1 中英文双语对照翻译（document_bilingual_sync）、人工直接编辑、Git 版本追踪与统计血缘绑定。',
    schema: z.object({
      file_id: z.string().min(1),
      title: z.string().trim().max(120).optional(),
      folder_id: z.string().nullable().optional()
    }),
    run: async (a, p, meta) => {
      const file = owned('document_file', a.file_id, p);
      const isProtected = file.privacyMode === 'schema_only'
        || Boolean(file.sourceId && sourceProtection(file.sourceId).privacyMode === 'schema_only');
      const created = await convertFileToNativeDocument(p, a.file_id, {
        title: a.title,
        folderId: a.folder_id
      }, meta?.actor || 'ai');
      if (isProtected) {
        return {
          id: created.id,
          title: created.title,
          version: created.version,
          sourceFileId: file.id,
          privacyProtected: true
        };
      }
      return screenPayloadForProject(created, p);
    }
  },
  {
    name: 'office_file_edit',
    description: '在【文稿库】直接新建或修订带格式的 Word (.docx) 与 PowerPoint (.pptx) 二进制文件（人类在站内仅只读预览 .docx/.pptx，但 AI 可通过此工具直接编辑文件！）：① 传入 file_id + replacements 可在 100% 保留原 .docx/.pptx 排版、母版、页眉页脚、图片与表格的前提下执行跨文本块原包无损改字（PPTX 可用 slide_numbers 限定页码）；② 传入 file_id + append_markdown 可向既有 .docx 末尾追加段落、标题或表格；③ 传入 markdown（不传 file_id 为新建 .docx，传 file_id 为整篇重写 .docx）。若用户希望对导入的 .docx 开启站内 1:1 双语翻译或允许人工在画布改字，请优先调用 file_convert_to_document 转化为原生研究文稿。',
    schema: z.object({
      file_id: z.string().optional().describe('已有 .docx 或 .pptx 文件 ID；不传则根据 markdown 新建 .docx 文件'),
      title: z.string().max(180).optional().describe('新建 .docx 文件名，或修订后重命名的文件名'),
      folder_id: z.string().nullable().optional(),
      replacements: z.array(z.object({
        old_text: z.string().min(1).max(4000),
        new_text: z.string().max(8000),
        replace_all: z.boolean().optional().default(true)
      })).max(50).optional().describe('原包无损局部文本替换（同时支持 .docx 与 .pptx，保留全部原版式、母版与图片）'),
      slide_numbers: z.array(z.number().int().positive()).max(100).optional().describe('仅对 .pptx 生效：限定在指定幻灯片页码（从 1 开始）内替换文本'),
      append_markdown: z.string().max(60000).optional().describe('仅对已有 .docx 生效：在保留原文档结构的前提下向末尾追加 Markdown 段落/标题/表格'),
      markdown: z.string().max(120000).optional().describe('新建 .docx 或整篇重写已有 .docx 的完整 Markdown 内容')
    }),
    run: async (a, p, meta) => {
      const res = await createOrEditOfficeAssetFile(p, {
        fileId: a.file_id,
        title: a.title,
        folderId: a.folder_id,
        replacements: a.replacements,
        slideNumbers: a.slide_numbers,
        appendMarkdown: a.append_markdown,
        markdown: a.markdown
      }, meta?.actor || 'ai');
      return screenPayloadForProject(res, p);
    }
  },
  {
    name: 'file_read',
    description: '读取当前项目文稿库中已上传的附件全文内容（支持 TXT、MD、DOCX、PPTX 文本提取及 PDF 摘要信息）。',
    schema: z.object({ file_id: z.string().min(1) }),
    run: async (a, p) => {
      const file = owned('document_file', a.file_id, p);
      const protectedDatasets = await protectedDatasetsForProject(p);
      const isProtectedUpload = file.privacyMode === 'schema_only'
        || Boolean(file.sourceId && sourceProtection(file.sourceId).privacyMode === 'schema_only')
        || (protectedDatasets.length > 0 && ['csv', 'tsv', 'xlsx', 'xls'].includes(String(file.format || '').toLowerCase()));
      if (isProtectedUpload) return protectedUploadMetadata(file, p);
      const extracted = await extractFileText(p, a.file_id);
      if (!protectedDatasets.length) return extracted;
      const { value, redacted } = screenObjectForSensitiveValues(extracted, protectedDatasets);
      return redacted > 0 ? { ...value, privacyProtected: true } : value;
    }
  },
  {
    name: 'data_read',
    description: '读取当前项目表字段与数据。若该数据源开启了【院内私有数据不出域（schema_only）】，仅返回字段结构与脱敏统计摘要，不外发患者明细行。',
    schema: z.object({ table_id: z.string().optional() }),
    run: async (a, p) => {
      const d = await projectDataset(p, a.table_id);
      const parentProtected = await protectedDatasetsForLineage(d.lineageMeta);
      return modelDataset(d, parentProtected);
    }
  },
  {
    name: 'data_enrich_and_project',
    description: '【核心表格生成工具】当医生要求对现有表格进行处理并“生成一个表格 / 入组评估表 / 汇总表 / 增加判读列”时必须调用此工具（不要生成文稿替代！）。它自动执行两步标准操作：① 在底层【原始数据库】为每条横排记录（按原记录 id 一一对应，不合并删行）新增派生字段列并批量写入值；② 在当前项目的【项目表格集】创建或更新目标项目表，按 target_columns 指定的列顺序汇总呈现（例如：前几列患者个人信息原始列 + 后几列新增判读列）。',
    schema: z.object({
      source_id: z.string().optional(),
      table_id: z.string().optional(),
      new_fields: z.array(z.object({
        name: z.string().trim().min(1).max(120),
        type: z.enum(['text', 'number', 'boolean', 'date']).optional().default('text')
      })).optional().default([]),
      row_updates: z.array(z.object({
        row_id: z.number().int().positive(),
        values: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      })).min(1).max(5000),
      project_table_name: z.string().trim().min(1).max(120),
      target_columns: z.array(z.string().trim().min(1)).min(1).max(80),
      update_existing_table_id: z.string().optional(),
      row_ids: z.array(z.number().int().positive()).optional(),
      collection_id: z.string().nullable().optional()
    }),
    run: async (a, p, meta) => {
      const baseSourceId = a.source_id || resolveTable(p, a.table_id).sourceId;
      assertWritableSource(baseSourceId);
      const chain = sourceLineage(baseSourceId);
      const rootSource = chain.at(-1);
      const beforeSource = await sourceDataset(baseSourceId);
      const existingNames = new Set(beforeSource.fields.map(f => f.name));

      // Collect explicit new_fields + any extra keys present in row_updates.values
      const declaredTypeMap = new Map((a.new_fields || []).map(f => [f.name.trim(), f.type || 'text']));
      const candidateNames = [
        ...(a.new_fields || []).map(f => f.name.trim()),
        ...Array.from(new Set(a.row_updates.flatMap(u => Object.keys(u.values || {}).map(k => k.trim()))))
      ].filter((name, idx, arr) => name && !['id', 'order'].includes(name.toLowerCase()) && arr.indexOf(name) === idx);

      const addedFields = [];
      for (const fieldName of candidateNames) {
        if (existingNames.has(fieldName)) continue;
        const sampleVals = a.row_updates.map(u => u.values?.[fieldName]).filter(v => v !== null && v !== undefined && v !== '');
        const explicitType = declaredTypeMap.get(fieldName);
        let resolvedType = explicitType || (
          sampleVals.length && sampleVals.every(v => typeof v === 'boolean') ? 'boolean'
            : sampleVals.length && sampleVals.every(v => typeof v === 'number' && Number.isFinite(v)) ? 'number'
              : 'text'
        );
        if (resolvedType === 'text' && sampleVals.some(v => typeof v === 'string' && (/[\r\n]/.test(v) || v.length > 200))) {
          resolvedType = 'long_text';
        }
        await addField(fieldName, resolvedType, rootSource.tableId, meta?.actor || 'ai', p);
        existingNames.add(fieldName);
        addedFields.push(fieldName);
      }

      const updates = a.row_updates.map(u => ({
        row_id: u.row_id,
        patch: Object.fromEntries(Object.entries(u.values || {}).map(([k, v]) => [k.trim(), v]))
      }));
      const batchRes = await batchUpdateRows(updates, {
        actor: meta?.actor || 'ai',
        tableId: rootSource.tableId,
        projectId: p,
        summary: `在原始数据库「${rootSource.name}」扩充字段并写入 ${updates.length} 条记录`
      });

      const refreshedSource = await sourceDataset(baseSourceId);
      const projectedCols = normalizeColumns(a.target_columns, refreshedSource.fields);
      if (!projectedCols?.length) {
        throw new Error('target_columns 未匹配到有效字段名，请核对列名。');
      }

      let targetTable;
      const existingTbl = a.update_existing_table_id
        ? owned('project_table', a.update_existing_table_id, p)
        : tables(p).find(t => t.sourceId === baseSourceId && t.name === a.project_table_name);

      if (existingTbl) {
        targetTable = put('project_table', existingTbl.id, {
          ...existingTbl,
          name: a.project_table_name,
          columns: projectedCols,
          ...(a.row_ids ? { rowIds: a.row_ids } : {})
        }, { actor: meta?.actor || 'ai', expectedVersion: existingTbl.version, summary: `更新目标项目表视图：${a.project_table_name}`, projectId: p });
      } else {
        targetTable = await linkTable(p, {
          name: a.project_table_name,
          sourceId: baseSourceId,
          collectionId: a.collection_id ?? null,
          rowIds: a.row_ids ?? null,
          columns: projectedCols,
          actor: meta?.actor || 'ai'
        });
      }

      await recordSourceAndLinkedTablesCommit(baseSourceId, {
        actor: meta?.actor || 'ai',
        message: `扩充 ${addedFields.length} 列并写入 ${batchRes.updatedCount} 条记录，生成目标表「${targetTable.name}」`,
        projectId: p
      });
      await commitAssetVersion('table', targetTable.id, {
        projectId: p,
        actor: meta?.actor || 'ai',
        message: `汇总投影目标项目表「${targetTable.name}」（${projectedCols.length} 列）`
      });
      void synchronizeAnalyses();
      return {
        ok: true,
        sourceId: baseSourceId,
        sourceName: rootSource.name,
        addedFields,
        updatedRowCount: batchRes.updatedCount,
        projectTableId: targetTable.id,
        projectTableName: targetTable.name,
        targetColumns: projectedCols
      };
    }
  },
  {
    name: 'data_update',
    description: '修改项目表中的单条记录（公共只读基准库不可直接修改）。expected_version 必须来自最近读取的数据版本；多行修改请优先使用 data_batch_update 或 data_enrich_and_project。',
    schema: z.object({ table_id: z.string().optional(), row_id: z.number(), patch: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])), expected_version: z.number() }),
    run: async (a, p, meta) => {
      const d = await projectDataset(p, a.table_id);
      assertWritableSource(d.sourceId);
      if (!d.rows.some(r => r.id === a.row_id)) throw new Error('记录不在当前项目表中。');
      const res = await updateRow(a.row_id, a.patch, { expectedVersion: a.expected_version, actor: meta?.actor || 'ai', tableId: d.tableId, projectId: p });
      await recordSourceAndLinkedTablesCommit(d.sourceId, { actor: meta?.actor || 'ai', message: `修改记录 #${a.row_id}（${Object.keys(a.patch || {}).join('、')}）`, projectId: p });
      void synchronizeAnalyses();
      if (d.privacyMode === 'schema_only') {
        return { ok: true, rowId: a.row_id, version: res.version, changedFields: Object.keys(a.patch || {}), privacyProtected: true };
      }
      return res;
    }
  },
  {
    name: 'data_batch_update',
    description: '在可编辑项目表中一次性批量修改多条记录的字段值。',
    schema: z.object({
      table_id: z.string().optional(),
      updates: z.array(z.object({
        row_id: z.number().int().positive(),
        patch: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
      })).min(1).max(5000),
      expected_version: z.number().optional()
    }),
    run: async (a, p, meta) => {
      const d = await projectDataset(p, a.table_id);
      assertWritableSource(d.sourceId);
      const allowedIds = new Set(d.rows.map(r => r.id));
      for (const u of a.updates) {
        if (!allowedIds.has(u.row_id)) throw new Error(`记录 #${u.row_id} 不在当前项目表中。`);
      }
      const res = await batchUpdateRows(a.updates, {
        expectedVersion: a.expected_version,
        actor: meta?.actor || 'ai',
        tableId: d.tableId,
        projectId: p
      });
      await recordSourceAndLinkedTablesCommit(d.sourceId, { actor: meta?.actor || 'ai', message: `批量更新 ${res.updatedCount} 条记录（${res.fields.join('、')}）`, projectId: p });
      void synchronizeAnalyses();
      if (d.privacyMode === 'schema_only') {
        return {
          ok: true,
          updatedCount: res.updatedCount,
          rowIds: a.updates.map(u => u.row_id),
          version: res.version,
          changedFields: res.fields || [...new Set(a.updates.flatMap(u => Object.keys(u.patch || {})))],
          privacyProtected: true
        };
      }
      return res;
    }
  },
  {
    name: 'data_add',
    description: '向可编辑的数据源添加记录。不得伪造真实患者。',
    schema: z.object({ table_id: z.string().optional(), row: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])) }),
    run: async (a, p, meta) => {
      const d = await projectDataset(p, a.table_id);
      assertWritableSource(d.sourceId);
      const res = await addRow(a.row, meta?.actor || 'ai', d.tableId, p);
      await recordSourceAndLinkedTablesCommit(d.sourceId, { actor: meta?.actor || 'ai', message: `新增数据记录 #${res.id}`, projectId: p });
      void synchronizeAnalyses();
      if (d.privacyMode === 'schema_only') {
        return { ok: true, rowId: res.id, version: res.version, changedFields: Object.keys(a.row || {}), privacyProtected: true };
      }
      return res;
    }
  },
  {
    name: 'data_sources',
    description: '列出共享原始数据集；传入 source_id 时读取该原始集（私有脱敏库仅返回结构与分布摘要）。',
    schema: z.object({ source_id: z.string().optional() }),
    run: async a => {
      if (!a.source_id) return sharedSources();
      const d = await sourceDataset(a.source_id);
      const parentProtected = await protectedDatasetsForLineage(d.lineageMeta);
      return modelDataset(d, parentProtected);
    }
  },
  {
    name: 'data_subset_add',
    description: '用明确指定的原始行 ID 为当前项目创建筛选子表并沉淀至【项目表格集】（不会污染顶层共享数据库）。',
    schema: z.object({ source_id: z.string(), name: z.string(), row_ids: z.array(z.int().positive()).min(1) }),
    run: async (a, p) => {
      const subset = await createSubset({ parentId: a.source_id, name: a.name, rowIds: a.row_ids });
      const projectTable = await linkTable(p, { sourceId: subset.id, name: a.name, actor: 'ai' });
      await commitAssetVersion('table', projectTable.id, { projectId: p, actor: 'ai', message: `建立项目筛选子表「${projectTable.name}」` });
      return { ...subset, projectTable };
    }
  },
  {
    name: 'data_field_add',
    description: '在可编辑项目表的来源数据表新建字段。用户明确要求添加字段时使用。',
    schema: z.object({ table_id: z.string(), name: z.string().trim().min(1), type: z.enum(['text', 'number', 'boolean', 'date']) }),
    run: async (a, p) => {
      const d = await projectDataset(p, a.table_id);
      assertWritableSource(d.sourceId);
      const res = await addField(a.name, a.type, d.tableId, 'ai', p);
      await recordSourceAndLinkedTablesCommit(d.sourceId, { actor: 'ai', message: `新增字段列「${a.name}」`, projectId: p });
      return res;
    }
  },
  {
    name: 'project_table_add',
    description: '引用共享数据集或其中选定记录与指定列顺序（columns），在当前项目建立项目表。',
    schema: z.object({
      source_id: z.string(),
      name: z.string(),
      row_ids: z.array(z.number()).optional(),
      columns: z.array(z.string()).optional(),
      collection_id: z.string().nullable().optional()
    }),
    run: async (a, p) => {
      const created = await linkTable(p, { sourceId: a.source_id, name: a.name, rowIds: a.row_ids, columns: a.columns, collectionId: a.collection_id ?? null, actor: 'ai' });
      await commitAssetVersion('table', created.id, { projectId: p, actor: 'ai', message: `建立项目表「${created.name}」` });
      return created;
    }
  },
  {
    name: 'project_table_columns',
    description: '配置或调整现有项目表所展示的列集合与列排列顺序（传空数组则恢复展示底层原始数据库的全部列）。',
    schema: z.object({
      table_id: z.string().optional(),
      name: z.string().trim().min(1).max(120).optional(),
      columns: z.array(z.string()).max(100)
    }),
    run: async (a, p, meta) => {
      const t = resolveTable(p, a.table_id);
      if (t.id === 'demo-cohort') throw new Error('默认示例表不支持单独裁剪列，请新建项目表引用。');
      const src = await sourceDataset(t.sourceId);
      const cols = a.columns.length ? normalizeColumns(a.columns, src.fields) : null;
      if (a.columns.length && !cols?.length) throw new Error('未匹配到有效的列名。');
      const updated = put('project_table', t.id, {
        ...t,
        ...(a.name ? { name: a.name } : {}),
        columns: cols
      }, { actor: meta?.actor || 'ai', expectedVersion: t.version, summary: `调整项目表「${a.name || t.name}」展示列视图`, projectId: p });
      await commitAssetVersion('table', t.id, { projectId: p, actor: meta?.actor || 'ai', message: `调整项目表「${updated.name}」列投影视图` });
      return updated;
    }
  },
  {
    name: 'cohort_update',
    description: '保存项目表的队列纳入/排除筛选条件（支持通用多字段规则 rules，以及 group/min_age/included_only）。修改后自动触发绑定分析同步。',
    schema: z.object({
      table_id: z.string().optional(),
      group: z.string().optional(),
      min_age: z.number().min(0).max(120).optional(),
      included_only: z.boolean().optional(),
      rules: z.array(filterRuleSchema).optional(),
      expected_version: z.number()
    }),
    run: async (a, p, meta) => {
      const t = resolveTable(p, a.table_id);
      const actor = meta?.actor || 'ai';
      if (actor === 'ai' && t.sourceId && sourceProtection(t.sourceId).privacyMode === 'schema_only' && Array.isArray(a.rules) && a.rules.length > 0) {
        const srcDs = await sourceDataset(t.sourceId);
        const fieldMap = new Map((srcDs.fields || []).map(f => [f.name, f]));
        for (const rule of a.rules) {
          const f = fieldMap.get(rule.field) || { name: rule.field, label: rule.field, type: 'text' };
          if (isSensitiveDatasetField(f) || SPECIMEN_OR_ID_COL.test(f.name) || SPECIMEN_OR_ID_COL.test(f.label || '')) {
            throw Object.assign(
              new Error(`隐私门控拦截：schema_only 受保护数据源禁止 AI 按患者标识或自由文本敏感列（${rule.field}）构造逐例筛选探测。`),
              { status: 403 }
            );
          }
        }
      }
      const filter = normalizeFilter({
        group: a.group ?? t.filter?.group ?? 'all',
        minAge: a.min_age ?? t.filter?.minAge ?? 0,
        includedOnly: a.included_only ?? t.filter?.includedOnly ?? false,
        rules: a.rules ?? t.filter?.rules ?? []
      }, t.filter);
      const scope = { actor, expectedVersion: a.expected_version, summary: '调整研究队列纳入标准', projectId: p };
      const res = t.id === 'demo-cohort' ? put('project', p, { ...projectOf(p), filter }, scope) : put('project_table', t.id, { ...t, filter }, scope);
      await commitAssetVersion('table', t.id, { projectId: p, actor, message: '调整研究队列纳入/排除标准' });
      void synchronizeAnalyses();
      return res;
    }
  },
  {
    name: 'literature_search',
    description: '通过 PubMed 检索真实文献元数据，网络故障时使用 Crossref。返回来源标识，不能仅凭题录推断全文细节。',
    schema: z.object({ query: z.string() }),
    run: async a => searchPubMed(a.query)
  },
  {
    name: 'literature_add',
    description: '登记一篇共享文献并把链接加入当前项目（可指定 evidence_tier: in_use 或 exploratory）。',
    schema: z.object({
      title: z.string(),
      authors: z.string(),
      year: z.union([z.number(), z.string()]),
      journal: z.string(),
      doi: z.string().optional().default(''),
      pmid: z.string().optional(),
      abstract: z.string().optional(),
      cite_key: z.string().optional(),
      url: z.string().optional().default(''),
      notes: z.string().optional(),
      tags: z.string().optional(),
      status: z.enum(['pending', 'included', 'excluded']).optional(),
      evidence_tier: z.enum(['in_use', 'exploratory']).optional()
    }),
    run: async (a, p) => {
      const paper = addPaper({ ...a, citeKey: a.cite_key, evidenceTier: a.evidence_tier }, 'ai');
      linkPaper(p, { paperId: paper.id });
      return paper;
    }
  },
  {
    name: 'literature_update',
    description: '修改当前项目所引用的共享文献状态（pending/included/excluded）、证据层级（in_use/exploratory）、标签或笔记。',
    schema: z.object({
      id: z.string(),
      status: z.enum(['pending', 'included', 'excluded']).optional(),
      evidence_tier: z.enum(['in_use', 'exploratory']).optional(),
      abstract: z.string().optional(),
      notes: z.string().optional(),
      tags: z.string().optional(),
      expected_version: z.number()
    }),
    run: async (a, p, meta) => {
      if (!projectPapers(p).some(x => x.id === a.id)) throw new Error('这是其他项目或尚未关联的文献。');
      const { id, expected_version, evidence_tier, ...patch } = a;
      return updatePaper(id, { ...patch, ...(evidence_tier ? { evidenceTier: evidence_tier } : {}) }, { actor: meta?.actor || 'ai', expectedVersion: expected_version });
    }
  },
  {
    name: 'literature_relate',
    description: '在共享文献证据网络中建立带语义的关系边（supports 支持、refutes 反驳/冲突、supersedes 迭代更新、conditional_on 条件限定、related 相关）。',
    schema: z.object({
      from_id: z.string(),
      to_id: z.string(),
      type: z.enum(['supports', 'refutes', 'supersedes', 'conditional_on', 'related']).default('supports'),
      note: z.string().max(300).optional()
    }),
    run: async a => relatePapers(a.from_id, a.to_id, { type: a.type, note: a.note, actor: 'ai' })
  },
  {
    name: 'literature_claim_add',
    description: '向指定文献添加一条结构化显式证据主张（Claim），区分临床在用标准（in_use）与前沿在野探索（exploratory）。',
    schema: z.object({
      paper_id: z.string(),
      statement: z.string().min(4).max(600),
      status: z.enum(['in_use', 'exploratory']).default('in_use'),
      polarity: z.enum(['positive', 'negative', 'conditional']).default('positive'),
      domain: z.string().max(40).default('诊断标准'),
      condition: z.string().max(200).optional()
    }),
    run: async (a, p) => {
      if (!projectPapers(p).some(x => x.id === a.paper_id)) throw new Error('请先将该文献关联到当前项目。');
      return addPaperClaim(a.paper_id, a, 'ai');
    }
  },
  {
    name: 'analysis_run',
    description: '在本机 R 运行预设统计分析并绑定到项目表；若传入 analysis_id 则在既有分析上切换来源项目表（table_id）或修改参数并重算。已存在的分析快照只读查看应使用 analysis_read。persist_intermediate=true 时自动沉淀统计汇总表。',
    schema: z.object({
      analysis_id: z.string().describe('可选：传入既有统计分析 ID 时，直接更新该分析的来源项目表或变量参数并重算，而非新建分析。').optional(),
      type: z.enum(Object.keys(presets).filter(type => type !== 'custom')),
      name: z.string().optional(),
      table_id: z.string().optional(),
      field_x: z.string().describe('连续结果/指标列的准确字段名，hypothesis_test 应设为待比较指标（如 TMB_标准化数值），勿传分组列。').optional(),
      field_y: z.string().describe('第二字段，例如相关散点图的 Y 变量或列联表的第二分类列。').optional(),
      group_field: z.string().describe('分类分组列的准确字段名，例如 group。组间比较需和 field_x 不同。').optional(),
      time_field: z.string().optional(),
      event_field: z.string().optional(),
      auto_sync: z.boolean().optional(),
      figure_options: figureOptionsInputSchema.describe('可选：声明式图表外观参数（配色主题 palette、自定义色盘 custom_colors、坐标轴显隐 show_axes/show_x_axis/show_y_axis、标题/轴标签/字号/画布比例等），与前端可视化外观画布人机同权共享。').optional(),
      watch_spark: z.boolean().describe('可选：将本次小样本探索或临床猜想挂载于主数据源持续追踪，待后续新病例积累达标后自动复核唤醒。').optional(),
      spark_hypothesis: z.string().describe('可选：记录医生提出的探索性临床假说或直觉线索（不含患者隐私）。').optional(),
      persist_intermediate: z.boolean().optional().default(true)
    }),
    run: async (a, p) => {
      const resolvedTableId = a.table_id ? resolveTable(p, a.table_id).id : undefined;
      const mappedFigOpts = a.figure_options ? mapFigureOptionsInput(a.figure_options) : undefined;
      const existing = a.analysis_id ? analyses(p).find(x => x.id === a.analysis_id) : null;
      const mergedFigOpts = mappedFigOpts
        ? (() => {
            const base = { ...(existing?.figureOptions || {}) };
            if (a.figure_options?.palette !== undefined && !Array.isArray(a.figure_options?.custom_colors)) delete base.customColors;
            return { ...base, ...mappedFigOpts };
          })()
        : undefined;
      const res = a.analysis_id
        ? await rerunAnalysis(p, a.analysis_id, {
            type: a.type,
            ...(a.name ? { name: a.name } : {}),
            ...(resolvedTableId ? { tableId: resolvedTableId } : {}),
            fieldX: a.field_x ?? null,
            fieldY: a.field_y ?? null,
            groupField: a.group_field ?? null,
            timeField: a.time_field ?? null,
            eventField: a.event_field ?? null,
            ...(mergedFigOpts ? { figureOptions: mergedFigOpts } : {}),
            ...(a.auto_sync !== undefined ? { autoSync: a.auto_sync } : {}),
            watchSpark: a.watch_spark,
            sparkHypothesis: a.spark_hypothesis
          }, 'ai')
        : await runAnalysis({
            type: a.type,
            name: a.name,
            projectId: p,
            tableId: resolvedTableId || resolveTable(p, a.table_id).id,
            fieldX: a.field_x,
            fieldY: a.field_y,
            groupField: a.group_field,
            timeField: a.time_field,
            eventField: a.event_field,
            figureOptions: mappedFigOpts,
            autoSync: a.auto_sync,
            watchSpark: a.watch_spark,
            sparkHypothesis: a.spark_hypothesis
          }, 'ai');
      let precipitated = null;
      if (a.persist_intermediate) {
        try {
          const mat = await materializeAnalysisTable(p, res.id, { which: 'summary', actor: 'ai' });
          precipitated = { sourceId: mat.source.id, projectTableId: mat.projectTable?.id, name: mat.source.name };
        } catch { }
      }
      const protectedDatasets = await protectedDatasetsForSource(res.sourceId);
      const modelResult = modelAnalysis(res, protectedDatasets);
      return precipitated ? { ...modelResult, precipitatedSummaryTable: precipitated } : modelResult;
    }
  },
  {
    name: 'analysis_read',
    description: '只读获取既有分析的当前 R 快照、数据版本、样本量、精确结果与落库表链接。不会重算或创建资产。',
    schema: z.object({ analysis_id: z.string().min(1) }),
    run: async (a, p) => {
      const analysis = analyses(p).find(item => item.id === a.analysis_id);
      if (!analysis) throw new Error('当前项目没有这项统计分析。');
      const protectedDatasets = await protectedDatasetsForSource(analysis.sourceId);
      const { id, name, type, runId, tableId, sourceVersion, status, stale, syncing, n, pValue, rows, truncated, redactedCount, privacyProtected, precipitatedTables } = modelAnalysis(analysis, protectedDatasets);
      const maxReadRows = type === 'custom' && privacyProtected ? 40 : 80;
      const sliced = rows?.slice(0, maxReadRows);
      const isTruncated = Boolean(truncated || (rows && rows.length > maxReadRows));
      return {
        id, name, type, runId, tableId, sourceVersion, status, stale, syncing, n, pValue,
        figureOptions: analysis.figureOptions || {},
        resolvedColors: resolvePaletteColors(analysis.figureOptions || {}, analysis.type === 'hypothesis_test' ? 'okabe_ito' : 'clinsaber'),
        rows: sliced,
        ...(isTruncated ? { truncated: true } : {}),
        ...(redactedCount ? { redactedCount } : {}),
        ...(privacyProtected ? { privacyProtected: true } : {}),
        precipitatedTables
      };
    }
  },
  {
    name: 'analysis_r',
    description: '在本机 R 运行自定义统计脚本（若传入 analysis_id 则更新既有分析的来源项目表或自定义脚本并重算）。变量 d 为当前项目表快照，可将统计摘要写入 summary.csv、派生中间明细写入 derived.csv、P 值写入 pvalue.txt、图形输出为 figure.svg 与 figure.png；开启 persist_intermediate 后自动将结果表与 derived.csv 沉淀入数据库！',
    schema: z.object({
      analysis_id: z.string().optional(),
      table_id: z.string().optional(),
      name: z.string().optional(),
      code: z.string().max(30000),
      auto_sync: z.boolean().optional(),
      persist_intermediate: z.boolean().optional().default(true)
    }),
    run: async (a, p) => {
      const resolvedTableId = a.table_id ? resolveTable(p, a.table_id).id : undefined;
      const res = a.analysis_id
        ? await rerunAnalysis(p, a.analysis_id, {
            type: 'custom',
            ...(a.name ? { name: a.name } : {}),
            code: a.code,
            ...(resolvedTableId ? { tableId: resolvedTableId } : {}),
            ...(a.auto_sync !== undefined ? { autoSync: a.auto_sync } : {})
          }, 'ai')
        : await runAnalysis({
            type: 'custom',
            name: a.name,
            code: a.code,
            tableId: resolvedTableId || resolveTable(p, a.table_id).id,
            autoSync: a.auto_sync,
            projectId: p
          }, 'ai');
      const precipitatedTables = [];
      if (a.persist_intermediate) {
        if (res.hasDerivedCsv) {
          try {
            const dMat = await materializeAnalysisTable(p, res.id, { which: 'derived', actor: 'ai' });
            precipitatedTables.push({ which: 'derived', sourceId: dMat.source.id, projectTableId: dMat.projectTable?.id, name: dMat.source.name });
          } catch { }
        }
        try {
          const sMat = await materializeAnalysisTable(p, res.id, { which: 'summary', actor: 'ai' });
          precipitatedTables.push({ which: 'summary', sourceId: sMat.source.id, projectTableId: sMat.projectTable?.id, name: sMat.source.name });
        } catch { }
      }
      const protectedDatasets = await protectedDatasetsForSource(res.sourceId);
      const modelResult = modelAnalysis(res, protectedDatasets);
      return precipitatedTables.length ? { ...modelResult, precipitatedTables } : modelResult;
    }
  },
  {
    name: 'document_read',
    description: '读取当前项目可编辑文稿的正文、引用文献与统计分析血缘状态。',
    schema: z.object({ id: z.string().optional() }),
    run: async (a, p) => screenPayloadForProject(documentFor(p, a.id), p)
  },
  {
    name: 'document_verify_prose',
    description: '只读调用 LLM + 关联 R 4.6.2 统计血缘真值（遵循 schema_only 隐私脱敏），对文稿上半部分【人工自由撰写区】的正文叙述与手写三线表进行交叉核验，检出队列修订后残留的旧均值、样本量、差值、P 值或越界引文。',
    schema: z.object({ document_id: z.string().optional() }),
    run: async (a, p) => {
      const doc = documentFor(p, a.document_id);
      return screenPayloadForProject(await verifyDocumentProseWithLineage(p, doc.id), p);
    }
  },
  {
    name: 'document_append',
    description: '向实际文稿追加内容（支持 Markdown 段落、列表与表格）。expected_version 用于保护医生正在编辑的内容。',
    schema: z.object({ id: z.string().optional(), text: z.string(), expected_version: z.number() }),
    run: async (a, p, meta) => {
      const d = documentFor(p, a.id);
      const saved = saveDocument(d.id, { content: { ...d.content, content: [...(d.content.content || []), ...markdownToTiptapNodes(a.text)] } }, { actor: meta?.actor || 'ai', expectedVersion: a.expected_version });
      await commitAssetVersion('document', d.id, { projectId: p, actor: meta?.actor || 'ai', message: `追加文稿段落：${String(a.text || '').trim().slice(0, 36)}` });
      return saved;
    }
  },
  {
    name: 'document_replace_text',
    description: '精确替换文稿中一处文本，保留其他内容。须先读取文稿版本；文本不存在或有多处匹配时不修改。',
    schema: z.object({ id: z.string().optional(), old_text: z.string().min(1), new_text: z.string(), expected_version: z.number(), analysis_ids: z.array(z.string()).optional() }),
    run: async (a, p, meta) => {
      const d = documentFor(p, a.id); let matches = 0;
      const visit = node => {
        if (node.type === 'text' && node.text.includes(a.old_text)) {
          matches += node.text.split(a.old_text).length - 1;
          return { ...node, text: node.text.replace(a.old_text, a.new_text) };
        }
        return node.content ? { ...node, content: node.content.map(visit) } : node;
      };
      const content = visit(d.content);
      if (matches !== 1) throw new Error(matches ? '存在多处匹配，请使用更完整的原文。' : '未找到原文，文稿可能已修改，请重新读取。');
      if (a.analysis_ids) {
        for (const id of a.analysis_ids) {
          const item = analyses(p).find(x => x.id === id);
          if (!item || item.stale || item.status !== 'complete') throw new Error('分析来源不存在或已过期。');
        }
      }
      const saved = saveDocument(d.id, { content, ...(a.analysis_ids ? { analysisIds: a.analysis_ids } : {}) }, { actor: meta?.actor || 'ai', expectedVersion: a.expected_version, summary: '修改研究文稿段落' });
      await commitAssetVersion('document', d.id, { projectId: p, actor: meta?.actor || 'ai', message: '修订研究文稿正文段落' });
      return saved;
    }
  },
  {
    name: 'document_insert_analysis',
    description: '将当前项目已完成的分析链接到文稿并记录版本快照血缘。',
    schema: z.object({ document_id: z.string().optional(), analysis_id: z.string(), expected_version: z.number() }),
    run: async (a, p, meta) => {
      const doc = documentFor(p, a.document_id);
      const saved = appendAnalysis(doc.id, a.analysis_id, meta?.actor || 'ai', a.expected_version);
      await commitAssetVersion('document', doc.id, { projectId: p, actor: meta?.actor || 'ai', message: '链接统计图表与快照至文稿' });
      return saved;
    }
  },
  {
    name: 'document_sync_analysis',
    description: '当队列纳入标准改变导致文稿关联的统计分析待更新或数值落后时，一键重算并同步文稿中的统计摘要与血缘版本。',
    schema: z.object({ document_id: z.string().optional(), analysis_id: z.string(), expected_version: z.number().optional() }),
    run: async (a, p, meta) => {
      const doc = documentFor(p, a.document_id);
      const saved = await syncDocumentAnalysis(p, doc.id, a.analysis_id, meta?.actor || 'ai', a.expected_version);
      await commitAssetVersion('document', doc.id, { projectId: p, actor: meta?.actor || 'ai', message: '同步最新统计快照数值至文稿' });
      return saved;
    }
  },
  {
    name: 'document_insert_citation',
    description: '将当前项目文献库中的一篇文献按学术格式插入文稿，并计入参考文献列表。',
    schema: z.object({ document_id: z.string().optional(), paper_id: z.string(), expected_version: z.number() }),
    run: async (a, p, meta) => {
      if (!projectPapers(p).some(x => x.id === a.paper_id)) throw new Error('请先将该文献关联到当前项目文献库。');
      const doc = documentFor(p, a.document_id);
      const saved = insertCitation(doc.id, a.paper_id, a.expected_version, meta?.actor || 'ai');
      await commitAssetVersion('document', doc.id, { projectId: p, actor: meta?.actor || 'ai', message: '插入标准文献引用' });
      return saved;
    }
  },
  {
    name: 'case_verify',
    description: '对照声明式临床规则包（如 neuro-oncology-cns5 神经肿瘤 WHO CNS5/RANO 或 oncology-recist-biomarker 实体瘤 ASCO/CAP & RECIST 1.1，默认 auto 自动按表结构匹配），对单条病例或整个项目队列执行条件级核验。',
    schema: z.object({ table_id: z.string().optional(), row_id: z.number().optional(), pack_id: z.string().optional() }),
    run: async (a, p) => {
      const table = resolveTable(p, a.table_id);
      const report = await verifyProjectTable(p, { tableId: table.id, rowId: a.row_id, packId: a.pack_id || 'auto' });
      if (sourceProtection(table.sourceId).privacyMode !== 'schema_only') return report;
      const { cases, ...summary } = report;
      return { ...summary, privacyProtected: true };
    }
  },
  {
    name: 'browser_fetch',
    description: '使用内置学术阅读器读取公开网页、DOI 或医学文献检索词，自动提取正文摘要及 DOI / PMID。若原站不可达，可读取 Crossref 的 https://api.crossref.org/works/<DOI> 公开题录。',
    schema: z.object({ url_or_query: z.string().min(2) }),
    run: async a => fetchResearchPage(a.url_or_query)
  },
  {
    name: 'browser_clip',
    description: '将网页或在线指南的关键段落摘录保存为当前项目的可编辑研究笔记文稿。',
    schema: z.object({ title: z.string().min(1), url: z.string(), summary: z.string().optional(), excerpts: z.array(z.string()).optional() }),
    run: async (a, p) => clipPageToDocument(p, a, 'ai')
  },
  {
    name: 'skill_list',
    description: '列出当前项目可用的内置及自定义医疗科研/核验/随访 Skill。',
    schema: z.object({}),
    run: async (_, p) => listSkills(p)
  },
  {
    name: 'skill_run',
    description: '执行内置或自定义医疗科研 Skill。builtin:statistical-figure-review 传入 analysis_id：mode=review 核对现有图；mode=replot 可在保持队列与统计真值不变的前提下，原地修改任意内置预设统计图的期刊配色（palette: nature / nejm / lancet / jama / blue_green / monochrome / okabe_ito 或 custom_colors）、坐标轴显隐（show_axes / show_x_axis / show_y_axis）、网格/散点/P值标注、标题/轴标签/单位和画布比例后重新出图。',
    schema: z.object({
      skill_id: z.string().min(1), table_id: z.string().optional(), analysis_id: z.string().optional(),
      mode: z.enum(['review', 'replot']).optional(), language: z.enum(['zh', 'en']).optional(),
      palette: z.string().max(40).optional(),
      custom_colors: z.array(z.string().max(16)).max(12).optional(),
      title: z.string().max(160).optional(), subtitle: z.string().max(160).optional(),
      x_label: z.string().max(120).optional(), y_label: z.string().max(120).optional(),
      unit: z.string().max(80).optional(), caption: z.string().max(220).optional(),
      show_axes: z.boolean().optional(), show_x_axis: z.boolean().optional(), show_y_axis: z.boolean().optional(),
      show_grid: z.boolean().optional(), frame_style: z.enum(['l', 'o', 'n']).optional(),
      show_points: z.boolean().optional(), show_stats: z.boolean().optional(),
      show_counts: z.boolean().optional(), show_caption: z.boolean().optional(), show_legend: z.boolean().optional(),
      point_size: z.number().min(0.35).max(2.5).optional(),
      point_alpha: z.number().min(0.05).max(1).optional(),
      fill_alpha: z.number().min(0).max(0.95).optional(),
      line_width: z.number().min(0.5).max(4).optional(),
      font_scale: z.number().min(0.65).max(1.6).optional(),
      y_min: z.number().nullable().optional(), y_max: z.number().nullable().optional(),
      aspect_preset: z.enum(['auto', 'journal_4_3', 'wide_16_9', 'square_1_1', 'tall_3_4']).optional()
    }),
    run: async (a, p, meta) => screenPayloadForProject(await runSkill(p, a.skill_id, {
      tableId: a.table_id, analysisId: a.analysis_id, mode: a.mode, language: a.language,
      palette: a.palette, customColors: a.custom_colors,
      title: a.title, subtitle: a.subtitle, xLabel: a.x_label, yLabel: a.y_label, unit: a.unit, caption: a.caption,
      showAxes: a.show_axes, showXAxis: a.show_x_axis, showYAxis: a.show_y_axis,
      showGrid: a.show_grid, frameStyle: a.frame_style,
      showPoints: a.show_points, showStats: a.show_stats, showCounts: a.show_counts,
      showCaption: a.show_caption, showLegend: a.show_legend,
      pointSize: a.point_size, pointAlpha: a.point_alpha, fillAlpha: a.fill_alpha,
      lineWidth: a.line_width, fontScale: a.font_scale,
      yMin: a.y_min, yMax: a.y_max, aspectPreset: a.aspect_preset
    }, meta?.actor || 'ai'), p)
  },
  {
    name: 'skill_save',
    description: '将医生反复使用的统计脚本或核验工作流沉淀为持久化医疗 Skill。',
    schema: z.object({
      name: z.string().min(1).max(100),
      category: z.enum(['科研统计', '整合核验', '临床随访', '文书质控']).default('科研统计'),
      description: z.string().max(500).optional(),
      r_code: z.string().max(20000).optional(),
      prompt_template: z.string().max(4000).optional(),
      global: z.boolean().optional()
    }),
    run: async (a, p) => saveSkill(p, { name: a.name, category: a.category, description: a.description, rCode: a.r_code, promptTemplate: a.prompt_template, global: a.global }, 'ai')
  },
  {
    name: 'git_log',
    description: '读取指定数据表（kind="table" 或 "source"）或研究文稿（kind="document"）的内置 Git 版本提交历史、当前分支与标签。',
    schema: z.object({
      kind: z.enum(['source', 'table', 'document']),
      id: z.string().optional().describe('资产 ID；若不传则默认读取当前项目首选数据表或首选文稿')
    }),
    run: async (a, p) => {
      const resolvedId = a.id || (a.kind === 'document' ? documentFor(p).id : a.kind === 'table' ? resolveTable(p).id : resolveTable(p).sourceId);
      if (a.kind === 'document') owned('document', resolvedId, p);
      else if (a.kind === 'table') resolveTable(p, resolvedId);
      return screenPayloadForProject(await getGitHistory(a.kind, resolvedId, p), p);
    }
  },
  {
    name: 'git_diff',
    description: '对比数据表或研究文稿某个 Git 提交版本（sha）与其父提交（compare_to="parent"）或当前最新 HEAD（compare_to="head"）的结构化单元格/行级差异与 Unified Diff。',
    schema: z.object({
      kind: z.enum(['source', 'table', 'document']),
      id: z.string().min(1),
      sha: z.string().min(4),
      compare_to: z.string().optional().default('parent')
    }),
    run: async (a, p) => {
      if (a.kind === 'document') owned('document', a.id, p);
      else {
        const sourceId = a.kind === 'table' ? resolveTable(p, a.id).sourceId : a.id;
        if (sourceProtection(sourceId).privacyMode === 'schema_only') throw new Error('此 Git 差异含受保护数据，仅能在本机界面查看。');
      }
      return screenPayloadForProject(await getGitCommitDetail(a.kind, a.id, a.sha, { compareTo: a.compare_to, projectId: p }), p);
    }
  },
  {
    name: 'git_commit',
    description: '为数据表或研究文稿创建一个带明确说明（及可选里程碑 Tag 标签）的 Git 提交快照。',
    schema: z.object({
      kind: z.enum(['source', 'table', 'document']),
      id: z.string().min(1),
      message: z.string().trim().min(1).max(200),
      tag: z.string().max(50).optional()
    }),
    run: async (a, p) => {
      if (a.kind === 'document') owned('document', a.id, p);
      else if (a.kind === 'table') resolveTable(p, a.id);
      return commitAssetVersion(a.kind, a.id, { projectId: p, actor: 'ai', message: a.message, manual: true, tag: a.tag || '' });
    }
  },
  {
    name: 'git_restore',
    description: '将数据表或研究文稿安全回滚到指定的历史 Git 提交版本（sha），并生成一条可追溯的回滚提交。',
    schema: z.object({
      kind: z.enum(['source', 'table', 'document']),
      id: z.string().min(1),
      sha: z.string().min(4),
      reason: z.string().max(120).optional()
    }),
    run: async (a, p, meta) => {
      if (a.kind === 'document') owned('document', a.id, p);
      else if (a.kind === 'table') resolveTable(p, a.id);
      return restoreGitCommit(a.kind, a.id, { sha: a.sha, reason: a.reason, projectId: p, actor: meta?.actor || 'ai' });
    }
  },
  {
    name: 'six_library_status',
    description: '查看当前项目六个资产库（数据库、文献库、统计分析、文稿库、浏览器、工具与插件库）的实时联通拓扑、已沉淀中间数据表数量与待打通缺口。',
    schema: z.object({}),
    run: async (_, p) => ({ ...computeSixLibraryGraph(p), freshness: await assessDeliveryFreshness(p) })
  },
  {
    name: 'data_clean_and_precipitate',
    description: '【统计前必做审计与中间表沉淀】对指定数据表执行：1) 样本行 vs 独立患者单元伪重复核查；2) 从临床自由文本提取数值型指标（如 TMB、VAF%、年龄）与字段完整率；3) 主动在数据库沉淀「清洗标准化中间表」与「独立患者级聚合表」（带 Git 提交与血缘追踪），不破坏原始数据库。',
    schema: z.object({
      table_id: z.string().optional(),
      source_id: z.string().optional(),
      patient_key_field: z.string().optional(),
      always_rollup_patient: z.boolean().optional().default(false)
    }),
    run: async (a, p) => modelAuditSummary(await cleanAndAuditDataset(p, {
      tableId: a.table_id,
      sourceId: a.source_id,
      patientKeyField: a.patient_key_field,
      alwaysRollupPatient: a.always_rollup_patient,
      persistIntermediate: true,
      actor: 'ai'
    }))
  },
  {
    name: 'data_precipitate_table',
    description: '主动将对话或附件中的原始数据、Excel/CSV 表格、清洗后的中间数据或分组统计汇总表持久化沉淀为【数据库】中的新数据源与项目表（支持 stage: raw / intermediate / derived，自动提交 Git 版本与跨库血缘）。当 stage="raw" 且 project_scoped 不为 true 时，自动作为跨项目共享原始母表登记至顶层【共享数据库 -> 私有数据库】（默认开启 schema_only 脱敏保护）；支持直接传入 rows，或传入 csv / file_base64 / 文稿库附件 file_id 原生解析导入，亦可通过 parent_source_ids 登记多母表合并血缘。',
    schema: z.object({
      name: z.string().trim().min(1).max(120),
      stage: z.enum(['raw', 'intermediate', 'derived']).default('intermediate'),
      fields: z.array(z.string().min(1)).optional(),
      rows: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))).min(1).max(5000).optional(),
      csv: z.string().max(5_000_000).optional(),
      file_base64: z.string().max(15_000_000).optional(),
      file_id: z.string().optional(),
      filename: z.string().max(200).optional(),
      sheet_name: z.string().max(120).optional(),
      project_scoped: z.boolean().optional(),
      privacy_mode: z.enum(['schema_only', 'full']).optional(),
      parent_source_id: z.string().optional(),
      parent_source_ids: z.array(z.string().min(1)).max(20).optional(),
      origin_area: z.enum(['data', 'literature', 'analysis', 'document', 'browser', 'tools']).optional(),
      transform: z.string().max(200).optional()
    }),
    run: async (a, p) => {
      let resolvedFields = a.fields;
      let resolvedRows = a.rows;
      let originKind = 'agent';
      let originId = '';
      let originName = '';
      let inheritFileSchemaOnly = false;

      if (!Array.isArray(resolvedRows) || !resolvedRows.length) {
        if (a.file_id) {
          const file = owned('document_file', a.file_id, p);
          const blobPath = resolveProjectFileDiskPath(file, p);
          if (!blobPath || !existsSync(blobPath)) throw new Error('找不到对应的上传表格附件内容。');
          const parsed = await parseSpreadsheetBuffer(readFileSync(blobPath), file.title || a.filename || '', { sheetName: a.sheet_name });
          resolvedFields = resolvedFields?.length ? resolvedFields : parsed.fields;
          resolvedRows = parsed.rows;
          originKind = 'file';
          originId = file.id;
          originName = file.title || '';
          inheritFileSchemaOnly = file.privacyMode === 'schema_only'
            || Boolean(file.sourceId && (() => { try { return sourceProtection(file.sourceId).privacyMode === 'schema_only'; } catch { return false; } })())
            || (await protectedDatasetsForProject(p)).length > 0;
        } else if (a.file_base64 || a.csv) {
          const buf = a.file_base64 ? Buffer.from(a.file_base64, 'base64') : String(a.csv);
          const parsed = await parseSpreadsheetBuffer(buf, a.filename || '', { sheetName: a.sheet_name });
          resolvedFields = resolvedFields?.length ? resolvedFields : parsed.fields;
          resolvedRows = parsed.rows;
          originKind = 'spreadsheet';
          originName = a.filename || '';
        } else {
          throw new Error('请提供 rows 数据行，或传入 csv / file_base64 / file_id 以解析导入数据表。');
        }
      }

      const isProjectOnlyUpload = a.transform === 'project_spreadsheet_upload';
      const effectiveProjectScoped = a.project_scoped !== undefined
        ? Boolean(a.project_scoped)
        : (isProjectOnlyUpload ? true : a.stage !== 'raw');
      const effectivePrivacyMode = inheritFileSchemaOnly
        ? 'schema_only'
        : (a.privacy_mode || ((a.stage === 'raw' && !effectiveProjectScoped) ? 'schema_only' : 'full'));
      const defaultOriginArea = a.origin_area || (a.stage === 'raw' ? 'data' : 'analysis');
      const defaultTransform = a.transform || ((a.file_id || a.file_base64 || a.csv) ? 'spreadsheet_import' : (a.stage === 'raw' ? 'raw_table_ingest' : 'agent_precipitated'));

      return precipitateDataset({
        projectId: p,
        name: a.name,
        stage: a.stage,
        fields: resolvedFields,
        rows: resolvedRows,
        projectScoped: effectiveProjectScoped,
        privacyMode: effectivePrivacyMode,
        parentSourceId: a.parent_source_id || null,
        parentSourceIds: a.parent_source_ids || null,
        originArea: defaultOriginArea,
        originKind,
        originId,
        originName,
        transform: defaultTransform,
        actor: 'ai'
      });
    }
  },
  {
    name: 'analysis_materialize_table',
    description: '将某次 R 统计分析产出的结果汇总表（summary）、模型派生明细表（derived）或输入快照（cohort）反向沉淀为数据库中的持久化表格。',
    schema: z.object({
      analysis_id: z.string().min(1),
      which: z.enum(['summary', 'derived', 'cohort']).default('summary'),
      table_name: z.string().max(120).optional()
    }),
    run: async (a, p) => materializeAnalysisTable(p, a.analysis_id, { which: a.which, tableName: a.table_name, actor: 'ai' })
  },
  {
    name: 'scistat_run',
    description: '运行 SciStat 确定性科学统计核验引擎（自动串联数据质量审查、独立实验单元层级验证、批次混杂检查、Welch/Mann-Whitney 比较或相关性分析，并主动沉淀审计中间表）。',
    schema: z.object({
      table_id: z.string().optional(),
      command: z.enum(['audit', 'compare', 'correlate', 'batch-check']).default('audit'),
      response_field: z.string().optional(),
      group_field: z.string().optional(),
      x_field: z.string().optional(),
      y_field: z.string().optional(),
      batch_field: z.string().optional(),
      unit_field: z.string().optional(),
      method: z.string().optional()
    }),
    run: async (a, p) => modelAuditSummary(await runSciStatAudit(p, {
      tableId: a.table_id,
      command: a.command,
      responseField: a.response_field,
      groupField: a.group_field,
      xField: a.x_field,
      yField: a.y_field,
      batchField: a.batch_field,
      unitField: a.unit_field,
      method: a.method,
      persistIntermediate: true,
      actor: 'ai'
    }))
  },
  {
    name: 'browser_extract_table',
    description: '从公开学术网页、ClinicalTrials.gov 或 PubMed 检索页提取结构化表格并直接沉淀入当前项目数据库。',
    schema: z.object({
      url_or_query: z.string().min(2),
      table_index: z.number().int().min(0).optional().default(0),
      table_name: z.string().max(120).optional()
    }),
    run: async (a, p) => {
      const page = await fetchResearchPage(a.url_or_query);
      const picked = page.tables?.[a.table_index] || page.tables?.[0];
      if (!picked?.rows?.length) throw new Error('目标页面未识别到可提取的结构化数据表。');
      return precipitateDataset({
        projectId: p,
        name: a.table_name || `${page.title.slice(0, 48)} · 网页提取表`,
        stage: 'raw',
        fields: picked.fields,
        rows: picked.rows,
        originArea: 'browser',
        originKind: 'webpage',
        originId: page.url,
        originName: page.title,
        transform: 'browser_table_extract',
        actor: 'ai'
      });
    }
  },
  {
    name: 'browser_clinical_trials',
    description: '检索 ClinicalTrials.gov 临床试验（支持关键词或 NCT 编号），并可选将试验注册表一键沉淀至数据库。',
    schema: z.object({
      query: z.string().min(2),
      precipitate_to_data: z.boolean().optional().default(true)
    }),
    run: async (a, p) => {
      const ct = await searchClinicalTrials(a.query, 8);
      if (a.precipitate_to_data && ct.studies.length) {
        const rows = ct.studies.map(s => ({
          NCT编号: s.nctId, 试验名称: s.title, 状态: s.status, 分期: s.phase,
          计划入组数: s.enrollment ?? null, 适应证: s.conditions, 干预方案: s.interventions, 入排摘要: s.eligibilitySnippet
        }));
        const saved = await precipitateDataset({
          projectId: p,
          name: `ClinicalTrials · ${ct.query.slice(0, 36)}`,
          stage: 'intermediate',
          fields: Object.keys(rows[0]),
          rows,
          originArea: 'browser',
          originKind: 'clinical_trials',
          originId: ct.query,
          originName: 'ClinicalTrials.gov',
          transform: 'ctgov_search',
          actor: 'ai'
        });
        return { ...ct, precipitatedTable: { sourceId: saved.source.id, projectTableId: saved.projectTable?.id, name: saved.source.name } };
      }
      return ct;
    }
  },
  {
    name: 'document_harvest_assets',
    description: '扫描当前项目的研究文稿与上传附件（DOCX/MD/TXT），将内含的表格反向沉淀至数据库、将 DOI 归档至文献库。',
    schema: z.object({}),
    run: async (_, p) => runPlugin(p, 'plugin:document-asset-harvester', {}, 'ai')
  },
  {
    name: 'plugin_list',
    description: '列出工具库中所有可执行跨六库插件及其连接库域（inputs → outputs）。',
    schema: z.object({}),
    run: async (_, p) => listPlugins(p)
  },
  {
    name: 'plugin_run',
    description: '运行指定的跨六库可执行插件（如 plugin:data-scistat-hub、plugin:evidence-verifier-sync、plugin:ctgov-cohort-bridge、plugin:document-asset-harvester 或自定义插件 ID）。',
    schema: z.object({
      plugin_id: z.string().min(1),
      table_id: z.string().optional(),
      group_field: z.string().optional(),
      response_field: z.string().optional(),
      query: z.string().optional()
    }),
    run: async (a, p) => {
      const result = await runPlugin(p, a.plugin_id, {
        tableId: a.table_id,
        groupField: a.group_field,
        responseField: a.response_field,
        query: a.query
      }, 'ai');
      const audited = result?.experimentalUnit ? modelAuditSummary(result, resolveTable(p, a.table_id).sourceId) : result;
      return screenPayloadForProject(audited, p);
    }
  },
  {
    name: 'plugin_register',
    description: '在工具库注册新的可复用跨六库数据处理/统计插件。',
    schema: z.object({
      name: z.string().min(1).max(100),
      description: z.string().max(500).optional(),
      inputs: z.array(z.enum(['data', 'literature', 'analysis', 'document', 'browser', 'tools'])).optional(),
      outputs: z.array(z.enum(['data', 'literature', 'analysis', 'document', 'browser', 'tools'])).optional(),
      r_code: z.string().max(25000).optional(),
      global: z.boolean().optional().default(true)
    }),
    run: async (a, p) => registerPlugin(p, {
      name: a.name,
      description: a.description,
      inputs: a.inputs,
      outputs: a.outputs,
      rCode: a.r_code,
      global: a.global
    }, 'ai')
  },
  {
    name: 'document_bilingual_sync',
    description: '执行原生研究文稿的【主文稿 ⇄ 副文稿】1:1 同格式多语种同步或主副调换：保持标题层级、段落、三线表结构、文献引用角标 [1] 与 R 统计快照血缘 1:1 一致。支持 direction="primary_to_secondary"（由主文稿翻译生成副文稿，不覆盖主文稿）、"secondary_to_primary"（由副文稿反向同步主文稿）、"swap_primary_secondary"（一键调换主副文稿正文及其语言），以及兼容旧参数 "source_to_target" / "target_to_source"。默认语言配对：中文⇄英文，日语/德语/法语等其他语言默认译为中文。',
    schema: z.object({
      document_id: z.string().optional(),
      primary_lang: z.string().optional(),
      secondary_lang: z.string().optional(),
      secondary_markdown: z.string().max(40000).optional(),
      source_markdown: z.string().max(40000).optional(),
      source_lang: z.string().optional(),
      target_lang: z.string().optional(),
      journal_style: z.enum(['nature', 'nejm', 'clinical']).optional().default('nature'),
      direction: z.enum(['primary_to_secondary', 'secondary_to_primary', 'swap_primary_secondary', 'source_to_target', 'target_to_source']).optional(),
      expected_version: z.number().optional()
    }),
    run: async (a, p, meta) => {
      const doc = documentFor(p, a.document_id);
      const resolvedDir = a.direction || (a.source_markdown !== undefined || a.source_lang !== undefined || a.target_lang !== undefined
        ? 'source_to_target'
        : 'primary_to_secondary');
      return bilingualSyncDocument(p, doc.id, {
        primaryLang: a.primary_lang,
        secondaryLang: a.secondary_lang,
        secondaryMarkdown: a.secondary_markdown,
        sourceMarkdown: a.source_markdown,
        sourceLang: a.source_lang,
        targetLang: a.target_lang,
        journalStyle: a.journal_style,
        direction: resolvedDir,
        enabled: true,
        expectedVersion: a.expected_version,
        signal: meta?.signal
      }, meta?.actor || 'ai');
    }
  },
  {
    name: 'document_export_asset',
    description: '将站内【原生研究文稿】的指定分支（variant="primary" 主文稿 或 variant="secondary" 副文稿）一键派生导出为 Word (.docx)、PowerPoint 汇报幻灯片 (.pptx)、可编辑 HTML 交互报告源码 (.html)、纯文本 (.txt) 或 Markdown (.md)，并持久化存入当前项目的【文稿库】（可选 overwrite_file_id 更新已有同格式派生文件，若为 HTML 可选同步收藏至浏览器库）。',
    schema: z.object({
      document_id: z.string().optional(),
      variant: z.enum(['primary', 'secondary']).optional().default('primary'),
      format: z.enum(['docx', 'pptx', 'html', 'txt', 'md']).default('html'),
      overwrite_file_id: z.string().optional(),
      bookmark_to_browser: z.boolean().optional().default(false),
      allow_stale: z.boolean().optional().default(false),
      stale_reason: z.string().max(300).optional()
    }),
    run: async (a, p, meta) => {
      const doc = documentFor(p, a.document_id);
      const savedFile = await saveManuscriptAsProjectFile(p, doc.id, a.format, doc.folderId ?? null, meta?.actor || 'ai', {
        variant: a.variant,
        overwriteFileId: a.overwrite_file_id,
        allowStale: a.allow_stale,
        staleReason: a.stale_reason
      });
      let bookmark = null;
      if (a.format === 'html' && a.bookmark_to_browser) {
        const renderUrl = `http://127.0.0.1:${process.env.CLINSABER_PORT || process.env.MEDAGI_PORT || 4311}/api/workspace/${p}/files/${savedFile.id}/render`;
        bookmark = createBookmark(p, { name: `${savedFile.title} (HTML 预览)`, url: renderUrl, folderId: null });
      }
      return { file: savedFile, bookmark };
    }
  },
  {
    name: 'html_file_create_or_edit',
    description: '在【文稿库】新建或编辑以源码形式展示的 HTML (.html)、TXT (.txt) 或 Markdown (.md) 文件；对于 HTML 文件可同时收藏至【浏览器库】以便内嵌渲染预览或外置浏览器打开。',
    schema: z.object({
      file_id: z.string().optional().describe('传入已有 file_id 则更新源码；不传则新建文件'),
      title: z.string().max(180).optional(),
      format: z.enum(['html', 'txt', 'md']).default('html'),
      content: z.string().max(120000),
      bookmark_to_browser: z.boolean().optional().default(false)
    }),
    run: async (a, p, meta) => {
      const file = a.file_id
        ? updateTextOrHtmlAssetFile(p, a.file_id, a.content, meta?.actor || 'ai')
        : createTextOrHtmlAssetFile(p, { title: a.title || '定制交互分析视图', format: a.format, content: a.content }, meta?.actor || 'ai');
      let bookmark = null;
      if (file.format === 'html' && a.bookmark_to_browser) {
        const renderUrl = `http://127.0.0.1:${process.env.CLINSABER_PORT || process.env.MEDAGI_PORT || 4311}/api/workspace/${p}/files/${file.id}/render`;
        bookmark = createBookmark(p, { name: `${file.title} (站内 HTML)`, url: renderUrl, folderId: null });
      }
      return { file, renderPath: `/api/workspace/${p}/files/${file.id}/render`, bookmark };
    }
  },
  {
    name: 'skill_or_plugin_forge',
    description: '【AI 自进化锻造炉】对清晰的分析或质控需求，助手优先在 r_code 提供自行编写的 R 脚本，工具会用现有队列在本地隔离目录干跑并保存。省略 r_code 时仅尝试用已配置的模型生成代码，失败应修正或直接提供代码。脚本可在 d 中读取队列并输出 summary.csv、figure.svg 和 figure.png。',
    schema: z.object({
      kind: z.enum(['skill', 'plugin']).default('skill'),
      name: z.string().min(1).max(100),
      category: z.enum(['科研统计', '整合核验', '临床随访', '文书质控']).optional().default('科研统计'),
      description: z.string().max(500).optional(),
      goal: z.string().max(1000).optional(),
      r_code: z.string().max(25000).optional(),
      table_id: z.string().optional(),
      global: z.boolean().optional().default(true)
    }),
    run: async (a, p, meta) => forgeArtifact(p, {
      kind: a.kind,
      name: a.name,
      category: a.category,
      description: a.description,
      goal: a.goal || a.description || a.name,
      rCode: a.r_code,
      tableId: a.table_id,
      global: a.global,
      verify: true,
      requireModel: true,
      signal: meta?.signal
    }, meta?.actor || 'ai')
  },
  {
    name: 'station_mail_send',
    description: '在工作站内直接发送学术协作邮件（若已配置 SMTP）或打包生成标准带附件 .eml 邮件包（支持附带 Word/PPT/HTML/TXT 文稿、R 矢量统计图或派生汇总表；内置 PHI 隐私门控自动拦截未脱敏原始患者表外发）。',
    schema: z.object({
      to: z.string().optional().default(''),
      cc: z.string().optional().default(''),
      subject: z.string().min(1).max(200),
      body_text: z.string().max(20000).optional().default(''),
      attachments: z.array(z.object({
        kind: z.enum(['document', 'file', 'analysis', 'table']),
        id: z.string().min(1),
        format: z.enum(['docx', 'pptx', 'html', 'txt', 'md', 'xlsx', 'csv']).optional()
      })).optional().default([]),
      mode: z.enum(['auto', 'smtp', 'eml']).optional().default('auto'),
      allow_stale: z.boolean().optional().default(false),
      stale_reason: z.string().max(300).optional()
    }),
    run: async (a, p, meta) => dispatchResearchMail(p, {
      to: a.to,
      cc: a.cc,
      subject: a.subject,
      bodyText: a.body_text,
      attachments: a.attachments,
      mode: a.mode,
      allowStale: a.allow_stale,
      staleReason: a.stale_reason
    }, meta?.actor || 'ai')
  },
  {
    name: 'presentation_build',
    description: '【ChatGPT 级定制幻灯片构建器 (PptxGenJS)】当用户要求制作、定制或改版汇报 PPT / 组会幻灯片时优先调用此工具！支持 5 套医学学术配色主题（nature_emerald / nejm_navy / academic_crimson / lancet_cobalt / minimal_ink）与 7 种丰富自由版式：cover（封面）、kpi_metrics（队列核心指标大字卡）、three_step_flow（多步技术路线箭头流）、two_col_cards（双栏对照卡片）、native_table（原生可编辑 SCI 三线表）、figure_split（左结论卡片 + 右 R 统计图，传入 analysisId 即可绑定真实统计图）、figure_full（全幅大图）及 bullets（编号洞察卡片），自动写入演讲备注并沉淀至文稿库。',
    schema: z.object({
      title: z.string().trim().min(1).max(160),
      subtitle: z.string().max(240).optional(),
      theme: z.enum(['nature_emerald', 'nejm_navy', 'academic_crimson', 'lancet_cobalt', 'minimal_ink']).optional().default('nature_emerald'),
      overwrite_file_id: z.string().optional(),
      folder_id: z.string().nullable().optional(),
      allow_stale: z.boolean().optional().default(false),
      stale_reason: z.string().max(300).optional(),
      slides: z.array(z.object({
        layout: z.enum(['cover', 'kpi_metrics', 'three_step_flow', 'two_col_cards', 'native_table', 'figure_split', 'figure_full', 'bullets']),
        tag: z.string().max(40).optional(),
        title: z.string().min(1).max(120),
        subtitle: z.string().max(200).optional(),
        callout: z.string().max(240).optional(),
        calloutTitle: z.string().max(60).optional(),
        statBadge: z.string().max(80).optional(),
        analysisId: z.string().optional(),
        bullets: z.array(z.string().max(240)).max(8).optional(),
        leftTitle: z.string().max(60).optional(),
        rightTitle: z.string().max(60).optional(),
        leftBullets: z.array(z.string().max(220)).max(6).optional(),
        rightBullets: z.array(z.string().max(220)).max(6).optional(),
        metrics: z.array(z.object({
          label: z.string().max(40),
          value: z.string().max(30),
          sub: z.string().max(60).optional()
        })).max(4).optional(),
        steps: z.array(z.object({
          title: z.string().max(40),
          desc: z.string().max(200)
        })).max(4).optional(),
        tableHeaders: z.array(z.string().max(50)).max(8).optional(),
        tableRows: z.array(z.array(z.string().max(100)).max(8)).max(10).optional(),
        notes: z.string().max(2000).optional()
      })).min(1).max(30)
    }),
    run: async (a, p, meta) => buildCustomPptxAssetFile(p, {
      title: a.title,
      subtitle: a.subtitle,
      theme: a.theme,
      overwriteFileId: a.overwrite_file_id,
      folderId: a.folder_id,
      allowStale: a.allow_stale,
      staleReason: a.stale_reason,
      slides: a.slides
    }, meta?.actor || 'ai')
  }
];

export async function callTool(name, args, projectId = 'followup', meta = {}) {
  const t = tools.find(x => x.name === name);
  if (!t) throw new Error('未知工具。');
  if (name !== 'project_create') projectOf(projectId);
  const parsed = t.schema.parse(args);

  const step = {
    id: randomUUID(),
    tool: name,
    label: toolLabels[name] || name,
    projectId,
    sessionId: meta.sessionId || null,
    status: 'running',
    at: new Date().toISOString()
  };
  if (meta.onStep) meta.onStep(step);
  events.emit('agent_step', step);

  try {
    const desc = !meta.bypassCheckpoint && projectPolicy(projectId).checkpointMode ? checkpointTools[name]?.(parsed) : null;
    if (desc) {
      const cp = createCheckpoint({
        projectId,
        sessionId: meta.sessionId || null,
        toolName: name,
        args: parsed,
        title: desc.title,
        summary: desc.summary,
        assetArea: desc.assetArea
      });
      const doneStep = { ...step, status: 'checkpoint', detail: `等待医生核验：${desc.title}` };
      if (meta.onStep) meta.onStep(doneStep);
      events.emit('agent_step', doneStep);
      return cp;
    }

    const result = await t.run(parsed, projectId, meta);
    const detail = result?.privacyProtected ? '隐私脱敏模式：原始患者行未出域' : result?.name || result?.title || '';
    const doneStep = { ...step, status: 'done', detail: String(detail).slice(0, 80) };
    if (meta.onStep) meta.onStep(doneStep);
    events.emit('agent_step', doneStep);
    return result;
  } catch (e) {
    let safeMessage = String(e?.message || '工具执行异常');
    try {
      const protectedDatasets = [
        ...(name !== 'project_create' ? await protectedDatasetsForProject(projectId) : []),
        ...(parsed?.source_id ? await protectedDatasetsForSource(parsed.source_id) : [])
      ];
      if (protectedDatasets.length > 0) {
        const screened = screenTextForSensitiveValues(safeMessage, protectedDatasets);
        safeMessage = screened.text;
      }
    } catch { /* ignore screening fallback failure */ }
    const errStep = { ...step, status: 'error', detail: safeMessage };
    if (meta.onStep) meta.onStep(errStep);
    events.emit('agent_step', errStep);
    if (safeMessage !== e?.message) {
      throw Object.assign(new Error(safeMessage), { status: e?.status, code: e?.code, violations: e?.violations });
    }
    throw e;
  }
}

let activeUiProjectId = '';

const MCP_SESSION_TTL_MS = 65_000;
const HTTP_BRIDGE_TTL_MS = 90_000;
const mcpSessions = new Map();
const recentExternalSteps = [];
let mcpSweepTimer = null;

export function formatMcpClientLabel(rawName, transport = 'mcp') {
  const s = String(rawName || '').trim();
  if (!s) return transport === 'http' ? 'ACRI HTTP' : 'MCP Client';
  if (/antigravity|\bagy\b/i.test(s)) return 'Antigravity';
  if (/codex/i.test(s)) return 'Codex';
  if (/claude[-_ ]?code/i.test(s)) return 'Claude Code';
  if (/claude/i.test(s)) return 'Claude';
  if (/cursor/i.test(s)) return 'Cursor';
  if (/windsurf/i.test(s)) return 'Windsurf';
  if (/gemini/i.test(s)) return 'Gemini CLI';
  return s.slice(0, 40);
}

function stopMcpSweepIfIdle() {
  if (mcpSessions.size === 0 && mcpSweepTimer) {
    clearInterval(mcpSweepTimer);
    mcpSweepTimer = null;
  }
}

function ensureMcpSweepTimer() {
  if (mcpSweepTimer || mcpSessions.size === 0) return;
  mcpSweepTimer = setInterval(() => {
    if (pruneExpiredMcpSessions()) {
      events.emit('mcp_status', getMcpBridgeStatus());
    }
    stopMcpSweepIfIdle();
  }, 15_000);
  mcpSweepTimer.unref?.();
}

function pruneExpiredMcpSessions(now = Date.now()) {
  let removed = false;
  for (const [sid, sess] of mcpSessions.entries()) {
    if (sess.activeTool) continue;
    const ttl = sess.transport === 'http' ? HTTP_BRIDGE_TTL_MS : MCP_SESSION_TTL_MS;
    if (now - sess.lastSeenMs > ttl) {
      mcpSessions.delete(sid);
      removed = true;
    }
  }
  stopMcpSweepIfIdle();
  return removed;
}

export function getMcpBridgeStatus() {
  pruneExpiredMcpSessions();
  const sessions = [...mcpSessions.values()]
    .sort((a, b) => b.lastSeenMs - a.lastSeenMs)
    .map(({ lastSeenMs, rawClientName, activeStepId, activeStartedAt, ...pub }) => pub);
  const activeSession = [...mcpSessions.values()].find(s => s.activeTool);
  const runningStep = activeSession
    ? {
        id: activeSession.activeStepId || activeSession.id,
        tool: activeSession.activeTool,
        label: activeSession.activeToolLabel || activeSession.activeTool,
        clientName: activeSession.clientName,
        transport: activeSession.transport,
        projectId: activeSession.projectId,
        at: activeSession.activeStartedAt || activeSession.lastSeenAt
      }
    : null;
  return {
    connected: sessions.length > 0,
    connectedCount: sessions.length,
    running: Boolean(runningStep),
    sessions,
    runningStep,
    recentSteps: recentExternalSteps.slice(-6)
  };
}

export function touchMcpSession(input = {}) {
  const sessionId = String(input?.sessionId || '').trim().slice(0, 80);
  if (!sessionId) return getMcpBridgeStatus();

  if (input?.state === 'disconnected') {
    const existed = mcpSessions.delete(sessionId);
    stopMcpSweepIfIdle();
    const snap = getMcpBridgeStatus();
    if (existed) events.emit('mcp_status', snap);
    return snap;
  }

  const hadExpired = pruneExpiredMcpSessions();
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const prev = mcpSessions.get(sessionId);
  const transport = input?.transport === 'http' ? 'http' : 'mcp';
  const rawClientName = String(input?.clientName || prev?.rawClientName || '').trim().slice(0, 64);
  const clientName = formatMcpClientLabel(rawClientName, transport);
  const clientVersion = String(input?.clientVersion ?? prev?.clientVersion ?? '').trim().slice(0, 32);
  const rawProj = String(input?.projectId || prev?.projectId || '__active__').trim().slice(0, 80);
  const projectId = rawProj || '__active__';
  const numPid = Number(input?.pid);
  const pid = Number.isFinite(numPid) && numPid > 0 ? numPid : (prev?.pid || null);

  const next = {
    id: sessionId,
    rawClientName,
    clientName,
    clientVersion,
    transport,
    projectId,
    pid,
    connectedAt: prev?.connectedAt || nowIso,
    lastSeenAt: nowIso,
    lastSeenMs: now,
    activeStepId: prev?.activeStepId || null,
    activeTool: prev?.activeTool || null,
    activeToolLabel: prev?.activeToolLabel || null,
    activeStartedAt: prev?.activeStartedAt || null,
    lastTool: prev?.lastTool || null,
    lastToolLabel: prev?.lastToolLabel || null,
    lastToolStatus: prev?.lastToolStatus || null,
    lastToolDetail: prev?.lastToolDetail || '',
    lastToolAt: prev?.lastToolAt || null,
    callCount: prev?.callCount || 0
  };
  mcpSessions.set(sessionId, next);
  ensureMcpSweepTimer();

  const changed = hadExpired
    || !prev
    || prev.clientName !== next.clientName
    || prev.clientVersion !== next.clientVersion
    || prev.projectId !== next.projectId
    || prev.transport !== next.transport;
  const snap = getMcpBridgeStatus();
  if (changed) events.emit('mcp_status', snap);
  return snap;
}

export function recordExternalToolStep(caller = {}, step) {
  if (!step || !step.tool) return getMcpBridgeStatus();
  const sessionId = String(caller?.sessionId || 'acri-http-client').trim().slice(0, 80);
  touchMcpSession({ ...caller, sessionId });
  const sess = mcpSessions.get(sessionId);
  const now = Date.now();
  const nowIso = step.at || new Date(now).toISOString();

  const extStep = {
    id: step.id,
    tool: step.tool,
    label: step.label || toolLabels[step.tool] || step.tool,
    status: step.status,
    detail: step.detail || '',
    clientName: sess?.clientName || formatMcpClientLabel(caller?.clientName, caller?.transport),
    transport: sess?.transport || (caller?.transport === 'http' ? 'http' : 'mcp'),
    projectId: caller?.projectId || sess?.projectId || '__active__',
    at: nowIso
  };

  const existingIdx = recentExternalSteps.findIndex(s => s.id === extStep.id);
  if (existingIdx >= 0) recentExternalSteps[existingIdx] = extStep;
  else {
    recentExternalSteps.push(extStep);
    if (recentExternalSteps.length > 8) recentExternalSteps.splice(0, recentExternalSteps.length - 8);
  }

  if (sess) {
    sess.lastSeenMs = now;
    sess.lastSeenAt = nowIso;
    if (caller?.projectId) sess.projectId = String(caller.projectId).slice(0, 80);
    if (step.status === 'running') {
      sess.activeStepId = step.id;
      sess.activeTool = step.tool;
      sess.activeToolLabel = extStep.label;
      sess.activeStartedAt = nowIso;
    } else {
      sess.activeStepId = null;
      sess.activeTool = null;
      sess.activeToolLabel = null;
      sess.activeStartedAt = null;
      sess.lastTool = step.tool;
      sess.lastToolLabel = extStep.label;
      sess.lastToolStatus = step.status;
      sess.lastToolDetail = extStep.detail;
      sess.lastToolAt = nowIso;
      sess.callCount = (sess.callCount || 0) + 1;
    }
  }

  const snap = getMcpBridgeStatus();
  events.emit('mcp_status', snap);
  return snap;
}

export function resetMcpBridgeStatus() {
  mcpSessions.clear();
  recentExternalSteps.length = 0;
  stopMcpSweepIfIdle();
}

export function setActiveUiProjectId(projectId) {
  if (typeof projectId === 'string' && projectId.trim()) {
    activeUiProjectId = projectId.trim();
  }
}

export function getActiveUiProjectId() {
  if (activeUiProjectId) {
    try {
      const p = get('project', activeUiProjectId);
      if (p && !p.deletedAt) return p.id;
    } catch { /* ignore */ }
  }
  const all = list('project').filter(p => !p.deletedAt);
  return all[0]?.id || 'followup';
}

export function buildAcriManifest({ projectId, apiBaseUrl = 'http://127.0.0.1:4311' } = {}) {
  const resolvedProjectId = projectId && projectId !== '__active__' ? projectId : getActiveUiProjectId();
  let activeProject = null;
  try { activeProject = projectOf(resolvedProjectId); } catch { /* fallback */ }
  const projects = list('project')
    .filter(p => !p.deletedAt)
    .map(p => ({ id: p.id, name: p.name }));

  const portableWinNode = path.join(root, '.runtime', 'node', 'node.exe');
  const portableUnixNode = path.join(root, '.runtime', 'node', 'bin', 'node');
  const nodeBin = existsSync(portableWinNode)
    ? portableWinNode
    : existsSync(portableUnixNode)
      ? portableUnixNode
      : process.execPath;

  return {
    ok: true,
    service: 'ClinSaber',
    version: manifest.version,
    acriVersion: '1.0',
    paradigm: 'Agent-Clinician Research Interface (ACRI)',
    apiBaseUrl,
    activeProjectId: activeProject?.id || resolvedProjectId,
    activeProjectName: activeProject?.name || resolvedProjectId,
    projects,
    mcp: getMcpBridgeStatus(),
    runtime: {
      workspaceRoot: root,
      nodeBin,
      mcpServerPath: path.join(root, 'server', 'mcp.mjs'),
      cliScriptPath: path.join(root, 'scripts', 'clinsaber-cli.mjs'),
      skillDocPath: path.join(root, '.agents', 'skills', 'clinsaber-sixlib-hub', 'SKILL.md')
    },
    acriInvariants: [
      '1. Dual-Boundary PHI Gate: Respect schema_only redaction on private cohorts; never exfiltrate raw patient rows.',
      '2. Zero-Prompt Experimental-Unit Guardrail: Audit specimen rows vs unique patient units via data_clean_and_precipitate before computing inferential P-values.',
      '3. Proactive Three-Tier Precipitation: Persist raw -> intermediate -> derived tables in Data Library with built-in Git commits.',
      '4. Reactive Provenance: Bind R/SciStat runId snapshots to bilingual (A<->B) manuscripts and native OpenXML PPTX decks.'
    ],
    invocation: {
      discoverUrl: `${apiBaseUrl}/api/tools`,
      executeUrlPattern: `${apiBaseUrl}/api/tools/<toolName>`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-clinsaber-project': activeProject?.id || resolvedProjectId
      },
      optionalHeaders: {
        'x-clinsaber-workspace-root': '<URL-encoded absolute path of the external agent active project folder>'
      }
    },
    toolCount: tools.length,
    tools: tools.map(t => {
      let inputSchema = { type: 'object' };
      try {
        if (typeof z.toJSONSchema === 'function') {
          inputSchema = z.toJSONSchema(t.schema);
        }
      } catch { /* fallback */ }
      return {
        name: t.name,
        label: toolLabels[t.name] || t.name,
        description: t.description,
        inputSchema
      };
    })
  };
}
