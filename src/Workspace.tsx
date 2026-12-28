import { lazy, Suspense, useEffect, useMemo, useState, useRef, type ReactNode } from 'react';
import {
  Blocks, BookOpen, ChartNoAxesCombined, Check, ChevronRight, Clock, Columns3, Copy, CornerLeftUp, Database, Download, ExternalLink, File, FileArchive, FileCode2, FileSpreadsheet, FileText, Folder,
  FolderOpen, FolderPlus, FolderTree, GitBranch, Globe, Image as ImageIcon, Link2, ListFilter, LoaderCircle, Lock, Maximize2, Minimize2, Plus, Presentation, RefreshCw, ShieldCheck, SlidersHorizontal, Sparkles,
  Table2, Trash2, Unlock, Upload
} from 'lucide-react';
import { api, apiRequest, downloadFile } from './api';
import type {
  Analysis, AssetFolder, AssetTimeMeta, Bookmark, Catalog, CatalogItem, Dataset, EdgeRelationType, Field,
  GitHistoryState, Manuscript, Paper, PaperEdge, ProjectFile, ProjectSummary, ProjectTable, Source, View, WorkspaceState
} from './types';
import { EditableCell, SimpleForm, PaperDialog, CohortFilterDialog, SpreadsheetImportDialog, ColumnProjectionDialog } from './WorkspaceControls';
import GitVersionModal from './GitVersionModal';
import FilePreview from './FilePreview';
import FigureCanvas from './FigureCanvas';
import RCodeEditor from './RCodeEditor';
import ResearchBrowser from './ResearchBrowser';
import { LesionMeasurementCalculator, ExplicitEvidenceVerifierBench, SixLibraryPluginHub, RStudioBench, CodeCompilerBench } from './ClinicalToolsPreview';
import {
  CommunityToolPackShelf,
  DeclarativeToolPackBench,
  DicomImagingReaderBench,
  DigitalPathologyWsiReaderBench,
  IgvGenomicsReaderBench
} from './MultimodalReaderBenches';
import Directory, { type DirectoryPick } from './Directory';
import CrossProjectPreview from './CrossProjectPreview';
import { beginDrag, menuIcons, InlineEditableTitle, InlineRenameInput, type DragNode, type MenuOp } from './Interactions';
import {
  catalogTagLabel,
  filterSummaryLabel,
  followupStatuses,
  formatCompactTime,
  formatCreatedLabel,
  formatTimeTooltip,
  formatUpdatedLabel,
  toolDisplayDescription,
  toolDisplayName,
  useI18n
} from './i18n';
import PaneResizeHandle from './PaneResizeHandle';
import { useStaleDelivery, type StaleOverride } from './StaleDeliveryDialog';
import { ClinSaberPandaCompanion } from './BrandMarks';

const DocumentPanel = lazy(() => import('./DocumentPanel'));

const tabDefs = [
  ['data', '数据库', 'Data', Database],
  ['literature', '文献库', 'Literature', BookOpen],
  ['analysis', '统计分析', 'Statistics', ChartNoAxesCombined],
  ['document', '文稿', 'Manuscript', FileText],
  ['browser', '浏览器', 'Browser', Globe],
  ['tools', '工具库', 'Tools', Blocks]
] as const;

type Pick = DirectoryPick;
type Kind = Pick['kind'];
type Item = {
  id: string;
  name: string;
  kind: Kind;
  folderId?: string | null;
  tag?: string;
  relPath?: string | null;
  previewable?: boolean;
  childCount?: number;
  updated?: string;
  created?: string;
};
type Props = {
  state: WorkspaceState;
  projects?: ProjectSummary[] | null;
  scope: string;
  view: View;
  onView: (v: View) => void;
  onRefresh: () => Promise<void>;
  onError: (s: string) => void;
  analysisJump: string | null;
  onAnalysisSelected: (id: string | null) => void;
  catalog: Catalog | null;
  menu: MenuOp;
  onProject: (id: string, item?: CatalogItem) => void;
  onRelocateProject?: (projectId: string) => void;
  assetJump: CatalogItem | null;
  onAction: (request: { action: string; [key: string]: unknown }) => Promise<unknown>;
  onQuote: (node: DragNode) => void;
};

function safeUrl(value: string) { try { const u = new URL(value); return ['https:', 'http:'].includes(u.protocol) ? u.href : ''; } catch { return ''; } }
const icons = { table: Table2, source: Database, sources: Database, paper: BookOpen, papers: BookOpen, folder: Folder, analysis: ChartNoAxesCombined, document: FileText, file: FileText, bookmark: Globe, tool: Blocks, overview: Folder, all: Folder };
function pickItemIcon(kind: Kind, tag?: string) {
  if (kind !== 'file') return icons[kind];
  const fmt = String(tag || '').toLowerCase();
  if (fmt === 'pptx' || fmt === 'ppt') return Presentation;
  if (['xlsx', 'xls', 'csv', 'tsv'].includes(fmt)) return FileSpreadsheet;
  if (['zip', '7z', 'rar', 'tar', 'gz'].includes(fmt)) return FileArchive;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'tif', 'tiff'].includes(fmt)) return ImageIcon;
  if (['html', 'htm', 'md', 'json', 'r', 'rmd', 'qmd', 'py', 'sql', 'yml', 'yaml', 'xml', 'bib', 'ris', 'tex', 'js', 'ts', 'css', 'sh', 'ps1'].includes(fmt)) return FileCode2;
  if (['docx', 'doc', 'pdf', 'txt'].includes(fmt)) return FileText;
  return File;
}

function TimeChip({ updated, created }: { updated?: string | null; created?: string | null }) {
  const { lang } = useI18n();
  const primary = updated || created;
  if (!primary) return null;
  const text = updated ? formatUpdatedLabel(updated, lang) : formatCreatedLabel(created, lang);
  if (!text) return null;
  const tip = formatTimeTooltip({ updated, created }, lang);
  return (
    <time className="meta-timestamp" dateTime={primary} title={tip || undefined}>
      <Clock size={11} />
      <span>{text}</span>
    </time>
  );
}

function Entry({
  item, depth = 0, active, linked, projectId, area, onPick, onDuplicate, onRename, onReveal, onQuote, menu
}: {
  item: Pick & { name: string; tag?: string; relPath?: string | null; previewable?: boolean; updated?: string; created?: string };
  depth?: number;
  active?: boolean;
  linked?: boolean;
  projectId?: string;
  area?: View;
  onPick: (p: Pick) => void;
  onDuplicate?: (item: Pick & { name: string }) => void;
  onRename?: (item: Pick & { name: string }, nextName: string) => Promise<unknown> | void;
  onReveal?: (item: Pick) => void;
  onQuote?: (node: DragNode) => void;
  menu?: MenuOp;
}) {
  const { lang, t } = useI18n();
  const [editing, setEditing] = useState(false);
  const Icon = pickItemIcon(item.kind, item.tag);
  const unopenable = item.kind === 'file' && item.previewable === false;
  const dragNode: DragNode | null = item.id ? {
    id: item.id,
    assetId: item.id,
    name: item.name,
    kind: item.kind as DragNode['kind'],
    projectId,
    area,
    tag: item.tag
  } : null;
  const canDuplicate = Boolean(onDuplicate && item.id && ['table', 'source', 'analysis', 'document', 'file', 'bookmark', 'tool', 'folder'].includes(item.kind));
  const canRename = Boolean(onRename && item.id && ['table', 'source', 'analysis', 'document', 'file', 'bookmark', 'tool', 'folder'].includes(item.kind));
  const canReveal = Boolean(onReveal && item.id && (['file', 'document', 'analysis'].includes(item.kind) || (item.kind === 'folder' && (area === 'document' || area === 'analysis'))));
  const timeText = formatCompactTime(item.updated || item.created, lang);
  const timeTip = formatTimeTooltip({ updated: item.updated, created: item.created }, lang);
  const tagText = item.tag ? catalogTagLabel(item.tag, t) : '';
  const pathTip = item.relPath ? `${t('显式路径', 'Path')}: ${item.relPath}` : '';
  const unopenableTip = unopenable ? t('当前格式暂不支持站内直接打开，已在目录中完整显示', 'Not previewable in-station · shown in folder directory') : '';

  if (canRename && editing) {
    return (
      <div
        className={'directory-entry is-renaming-row ' + (linked ? 'linked ' : '') + (active ? 'selected' : '')}
        style={{ paddingInlineStart: 8 + depth * 12 }}
      >
        <Icon size={14} />
        <InlineRenameInput
          value={item.name}
          className="tree-rename-input"
          ariaLabel={t('重命名 ', 'Rename ') + item.name}
          preserveExtension={item.kind === 'file'}
          onCommit={next => onRename!(item, next)}
          onCancel={() => setEditing(false)}
        />
      </div>
    );
  }

  return (
    <button
      draggable={false}
      className={'directory-entry ' + (unopenable ? 'is-unopenable-entry ' : '') + (item.kind === 'folder' ? 'is-folder-entry ' : '') + (linked ? 'linked ' : '') + (active ? 'selected' : '')}
      aria-current={active ? 'true' : undefined}
      data-clinsaber-drag={dragNode ? '' : undefined}
      onPointerDown={dragNode ? e => beginDrag(e, dragNode) : undefined}
      onKeyDown={canRename ? e => { if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); setEditing(true); } } : undefined}
      onContextMenu={dragNode && menu && onQuote ? e => menu(e, [
        { label: item.kind === 'folder' ? t('进入文件夹', 'Open Folder') : t('打开资产', 'Open Asset'), run: () => onPick({ kind: item.kind, id: item.id }) },
        ...(canReveal ? [{ label: t('打开所在文件夹', 'Open Containing Folder'), icon: <FolderOpen size={14} />, run: () => onReveal!(item) }] : []),
        ...(canRename ? [{ label: t('重命名', 'Rename'), icon: menuIcons.rename, run: () => setEditing(true) }] : []),
        ...(canDuplicate ? [{ label: t('创建副本', 'Duplicate'), icon: menuIcons.duplicate, run: () => onDuplicate!(item) }] : []),
        { label: t('引用到助手', 'Quote to Agent'), icon: menuIcons.quote, run: () => onQuote(dragNode) }
      ]) : undefined}
      onClick={() => onPick({ kind: item.kind, id: item.id })}
      style={{ paddingInlineStart: 8 + depth * 12 }}
      title={[item.name, pathTip, unopenableTip, timeTip].filter(Boolean).join('\n')}
    >
      <Icon size={14} />
      <span>{item.name}</span>
      {unopenable && <small className="unopenable-hint-tag">{t('仅显示', 'Listed')}</small>}
      {tagText && <small>{tagText}</small>}
      {timeText && <time className="entry-time" dateTime={item.updated || item.created}>{timeText}</time>}
    </button>
  );
}

const builtInFieldLabels = new Map<string, [string, string]>([
  ['patient_id', ['病例编号', 'Case ID']],
  ['case_id', ['病例编号', 'Case ID']],
  ['sample_id', ['样本编号', 'Sample ID']],
  ['age', ['年龄', 'Age']],
  ['sex', ['性别', 'Sex']],
  ['group', ['随访分组', 'Follow-up group']],
  ['grade', ['病理分级', 'Pathology grade']],
  ['who_grade', ['WHO 分级', 'WHO grade']],
  ['histology', ['组织学形态', 'Histology']],
  ['hist_diagnosis', ['原组织学诊断', 'Original histologic diagnosis']],
  ['who_cns5_diagnosis', ['WHO CNS5 整合诊断', 'WHO CNS5 integrated diagnosis']],
  ['idh_status', ['IDH 状态', 'IDH status']],
  ['codel_1p19q', ['1p/19q 共缺失', '1p/19q codeletion']],
  ['mgmt_methylation', ['MGMT 甲基化', 'MGMT methylation']],
  ['tert_promoter', ['TERT 启动子', 'TERT promoter']],
  ['cdkn2a_del', ['CDKN2A/B 纯合缺失', 'CDKN2A/B homozygous deletion']],
  ['egfr_amp', ['EGFR 扩增', 'EGFR amplification']],
  ['chr7_gain_chr10_loss', ['+7/-10 染色体改变', 'Chromosomal +7/-10']],
  ['methylation_class', ['DNA 甲基化分型簇', 'DNA methylation class']],
  ['calibrated_score', ['分类器校准分值', 'Calibrated classifier score']],
  ['concordance', ['形态-甲基化关系', 'Histology–methylation concordance']],
  ['location', ['解剖部位', 'Anatomic location']],
  ['tmz_chemo', ['TMZ 化疗', 'TMZ chemotherapy']],
  ['months', ['随访月数', 'Follow-up months']],
  ['os_months', ['总生存期(月)', 'Overall survival (months)']],
  ['event', ['终点事件', 'Endpoint event']],
  ['os_event', ['死亡事件', 'Death event']],
  ['last_visit', ['最近随访', 'Last follow-up']],
  ['followup_status', ['随访状态', 'Follow-up status']],
  ['included', ['纳入研究', 'Included']],
  ['notes', ['备注', 'Notes']],
]);

function DataSheet({
  scope, selected, source, table, state, onRefresh, onAction, onError, onPick, onView, onAnalysis, onOpenAnalysis, defaultCollection
}: {
  scope: string;
  selected: Pick;
  source?: Source;
  table?: ProjectTable;
  state: WorkspaceState;
  onRefresh: () => Promise<void>;
  onAction: (a: { action: string; [key: string]: unknown }) => Promise<unknown>;
  onError: (s: string) => void;
  onPick: (p: Pick) => void;
  onView: (v: View) => void;
  onAnalysis: () => void;
  onOpenAnalysis: (id: string) => void;
  defaultCollection: string | null;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<Dataset | null>(null);
  const [rawDataset, setRawDataset] = useState<Dataset | null>(null);
  const [failure, setFailure] = useState('');
  const [query, setQuery] = useState(''), [status, setStatus] = useState('');
  const [checked, setChecked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<'subset' | 'link' | 'fields' | 'row' | 'filter' | 'columns' | 'git' | 'clean' | null>(null);
  const [cleaning, setCleaning] = useState(false);
  const [exporting, setExporting] = useState<'csv' | 'xlsx' | null>(null);
  const stale = useStaleDelivery(onError);
  const [gitInfo, setGitInfo] = useState<GitHistoryState | null>(null);
  const sheetFooter = useRef<HTMLDivElement>(null);

  const gitKind = selected.kind === 'source' ? 'source' : 'table';
  const queryString = '?' + (selected.kind === 'source' ? 'source=' : 'table=') + encodeURIComponent(selected.id!);
  const datasetVersion = state.versions;
  const dataEpoch = Object.entries(datasetVersion).filter(([key]) => key === 'data' || key.startsWith('data:')).map(([, v]) => v).join(':');
  const filterVersion = table?.id === 'demo-cohort' ? state.project.version : table?.version;

  useEffect(() => {
    let live = true;
    api<Dataset>(scope + '/data' + queryString).then(d => { if (live) { setData(d); setFailure(''); } }).catch(e => { if (live) setFailure(e.message); });
    api<GitHistoryState>(`${scope}/vcs?kind=${gitKind}&id=${encodeURIComponent(selected.id!)}`).then(g => { if (live) setGitInfo(g); }).catch(e => console.warn('Git info refresh failed', e));
    return () => { live = false; };
  }, [scope, queryString, gitKind, selected.id, dataEpoch, filterVersion]);

  useEffect(() => {
    if (open !== 'filter' || !table) return;
    let live = true;
    api<Dataset>(scope + '/data?source=' + encodeURIComponent(table.sourceId)).then(d => { if (live) setRawDataset(d); }).catch(e => console.warn('Raw source rows could not be loaded for the filter dialog', e));
    return () => { live = false; };
  }, [open, scope, table]);

  const rows = data?.rows.filter(r => (!status || String(r.followup_status ?? '') === status) && Object.values(r).join(' ').toLowerCase().includes(query.trim().toLowerCase())) || [];
  const picked = [...checked].filter(id => data?.rows.some(r => r.id === id));
  const isSource = !!source;
  const rawId = source?.id || table?.sourceId;
  const lineage = rawId ? sourceChain(state.sources, rawId) : [];
  const rootSource = lineage.at(-1);
  const attached = table ? state.analyses.filter(a => a.tableId === table.id) : [];
  const isReadOnly = Boolean(data?.readOnly);
  const canMutateSchema = !isReadOnly && ((isSource && !source.parentId) || !isSource);
  const hasFollowupStatus = Boolean(data?.fields.some(f => f.name === 'followup_status'));
  const collections = state.folders.filter(f => f.area === 'data');
  const labelField = (field: Field) => {
    const labels = builtInFieldLabels.get(field.name);
    return labels && labels[0] === field.label ? { ...field, label: t(...labels) } : field;
  };
  const selectedFields = (data?.fields ?? []).map(labelField);
  const allFields = data?.allFields?.map(labelField) ?? selectedFields;
  const firstField = selectedFields[0];
  // Keep room for the data on narrow screens when a cohort has long identifiers.
  const canPinIdentifier = firstField && ['patient_id', 'case_id', 'sample_id'].includes(firstField.name)
    && data?.rows.every(row => String(row[firstField.name] ?? '').replace(/[^\x00-\x7F]/gu, '00').length <= 18);
  const pinnedField = canPinIdentifier ? firstField.id : undefined;
  const fieldClass = (field: Field) => {
    if (field.id === pinnedField) return 'sheet-identifier';
    if (field.type === 'number') return 'sheet-number';
  };
  const allVisibleSelected = rows.length > 0 && rows.every(row => checked.has(row.id));
  const someVisibleSelected = !allVisibleSelected && rows.some(row => checked.has(row.id));

  const enumMap = new Map<string, string[]>();
  const enumCandidates = new Set(['followup_status', 'group', 'idh_status', 'codel_1p19q', 'mgmt_methylation', 'concordance', 'who_grade']);
  if (data) {
    for (const f of data.fields) {
      if (f.type === 'text' && enumCandidates.has(f.name)) {
        const distinct = Array.from(new Set(data.rows.map(r => String(r[f.name] ?? '')).filter(Boolean)));
        if (distinct.length >= 2 && distinct.length <= 8) enumMap.set(f.name, distinct);
      }
    }
  }

  async function refreshData() { setData(await api<Dataset>(scope + '/data' + queryString)); await onRefresh(); }
  async function edit(row: { id: number }, field: { name: string }, value: unknown, version: number) {
    await api(scope + '/data/' + row.id + queryString, 'PATCH', { patch: { [field.name]: value }, expectedVersion: version });
    await refreshData();
  }
  // Exports go through downloadFile(), not a plain <a href>, so a 409 STALE_DELIVERY can open the shared dialog instead of saving an error page.
  async function exportData(format: 'csv' | 'xlsx', override?: StaleOverride) {
    const extra = (format === 'xlsx' ? '&format=xlsx' : '') + (override ? '&allowStale=true&staleReason=' + encodeURIComponent(override.staleReason) : '');
    await downloadFile(scope + '/data/export' + queryString + extra, `clinsaber-${(source?.name || table?.name || 'cohort').replace(/[\\/:*?"<>|]/g, '_')}.${format}`);
  }
  function startExport(format: 'csv' | 'xlsx') {
    setExporting(format);
    void stale.guard(override => exportData(format, override)).finally(() => setExporting(null));
  }
  async function runCleanAndPrecipitate(patientKeyField: string) {
    setCleaning(true);
    try {
      const out = await api<{
        experimentalUnit: { unitField: string; unidentifiedRows: number };
        precipitatedTables: { role: string; projectTableId?: string }[];
      }>(scope + '/data/clean', 'POST', {
        ...(isSource ? { sourceId: source!.id } : { tableId: table!.id }),
        patientKeyField: patientKeyField || undefined,
        alwaysRollupPatient: true
      });
      await onRefresh();
      setOpen(null);
      const unit = out.experimentalUnit;
      if (!unit.unitField) onError(t('未识别患者标识列，仅生成了清洗表。', 'Patient identifier undetected. Only the cleaned table was created.'));
      else if (unit.unidentifiedRows) onError(t(`有 ${unit.unidentifiedRows} 行缺少患者标识，仅生成了清洗表。`, `${unit.unidentifiedRows} rows lack a patient identifier. Only the cleaned table was created.`));
      const jumpTbl = (out.precipitatedTables.find(table => table.role === 'patient_deduplicated') || out.precipitatedTables[0])?.projectTableId;
      if (jumpTbl) onPick({ kind: 'table', id: jumpTbl });
    } finally {
      setCleaning(false);
    }
  }
  const activeStage = data?.stage || table?.stage || source?.stage || 'raw';
  const activeLineage = data?.lineageMeta || table?.lineageMeta || source?.lineageMeta || null;
  const dataUpdatedAt = table?.updated || source?.updated || gitInfo?.commits?.[0]?.created;
  const dataCreatedAt = activeLineage?.precipitatedAt || (gitInfo?.commits?.length ? gitInfo.commits[gitInfo.commits.length - 1]?.created : undefined);

  const filter = data?.table?.filter || table?.filter;
  function toggleAll() {
    setChecked(prev => {
      const next = new Set(prev);
      const all = rows.length > 0 && rows.every(r => next.has(r.id));
      for (const r of rows) if (all) next.delete(r.id); else next.add(r.id);
      return next;
    });
  }

  return (
    <>
      <Head
        title={source?.name || table?.name || t('数据表', 'Data Table')}
        onRename={
          source
            ? next => onAction({ action: 'rename', kind: 'source', id: source.id, name: next }).catch(e => onError((e as Error).message))
            : table
              ? next => onAction({ action: 'rename', kind: 'table', id: table.id, projectId: state.project.id, name: next }).catch(e => onError((e as Error).message))
              : undefined
        }
        meta={
          <span className="head-meta-inline">
            <span className={'stage-chip ' + activeStage}>
              {activeStage === 'intermediate' ? t('中间清洗表', 'Cleaned') : activeStage === 'derived' ? t('统计派生表', 'Derived') : t('原始表', 'Raw')}
            </span>
            {data?.upstreamStale && <span className="stale-flag">{t('清洗结果已过期，请从上游重新清洗', 'Cleaned table out of date. Clean again from the source.')}</span>}
            {!isSource && lineage.length > 0 && (
              <span className="head-lineage-trail">
                {t('源自', 'From')}: {[...lineage].reverse().map((s, idx) => (
                  <span key={s.id}>{idx > 0 && ' → '}<button type="button" onClick={() => onPick({ kind: 'source', id: s.id })}>{s.name}</button></span>
                ))}
              </span>
            )}
            {activeLineage?.originArea && activeLineage.originArea !== 'data' && (
              <button type="button" className="head-origin-link" onClick={() => onView(activeLineage.originArea!)}>
                <Link2 size={11} />{activeLineage.originName || activeLineage.originArea}
              </button>
            )}
            <TimeChip updated={dataUpdatedAt} created={dataCreatedAt} />
          </span>
        }
      >
        <button className="button" disabled={cleaning || !data?.count || data?.upstreamStale} onClick={() => setOpen('clean')}>
          {cleaning ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}{t('清洗去重', 'Clean & Dedup')}
        </button>
        {isSource ? (
          <button className="button primary" onClick={() => setOpen('link')}>
            <Link2 size={14} />{picked.length ? t(`以所选 ${picked.length} 例建项目表`, `Create Project Table (${picked.length})`) : t('引用入当前项目', 'Link to Project')}
          </button>
        ) : (
          <>
            {picked.length > 0 && <button className="button" onClick={() => setOpen('link')}><FolderPlus size={14} />{t(`存为子表 (${picked.length})`, `Sub-table (${picked.length})`)}</button>}
            {table && table.id !== 'demo-cohort' && (
              <button className="button" onClick={() => setOpen('columns')}>
                <Columns3 size={14} />{t('列视图', 'Columns')}{data?.allFields && data.fields.length < data.allFields.length ? ` (${data.fields.length}/${data.allFields.length})` : ''}
              </button>
            )}
            <button className="button" onClick={() => setOpen('filter')}>
              <ListFilter size={14} />{t('纳入筛选', 'Filter')}
            </button>
            <button className="button primary" disabled={!data?.count} onClick={onAnalysis}>
              <ChartNoAxesCombined size={14} />{t('统计分析', 'Analyze')}
            </button>
          </>
        )}
      </Head>

      {failure ? <Empty label={failure} /> : !data ? (
        <div className="asset-empty panda-wait-box" role="status">
          <ClinSaberPandaCompanion animated className="panda-loading-mark" />
          <span>{t('正在载入队列数据表…', 'Loading cohort table…')}</span>
        </div>
      ) : (
        <>
          <div className="sheet-tools unified-sheet-bar">
            <div className="sheet-bar-left">
              <button
                type="button"
                className="compliance-pill git-pill"
                title={t('查看提交历史、单元格级差异与版本回滚', 'Git history, cell diff & rollback')}
                onClick={() => setOpen('git')}
              >
                <GitBranch size={12} />
                <span>{gitInfo ? `${gitInfo.activeBranch} #${gitInfo.headShortSha}` : 'main'}</span>
              </button>
              {rootSource && rootSource.visibility === 'private' && (
                <button
                  type="button"
                  className={'compliance-pill ' + (rootSource.privacyMode === 'schema_only' ? 'protected' : 'open')}
                  title={t('切换 AI 数据出域门控：脱敏保护模式下逐行患者隐私不出本机', 'Toggle PHI privacy gate: Schema-Only keeps patient rows local')}
                  onClick={() => void onAction({ action: 'protection', kind: 'source', id: rootSource.id, privacyMode: rootSource.privacyMode === 'schema_only' ? 'full' : 'schema_only' }).then(() => refreshData()).catch(e => onError(e.message))}
                >
                  <ShieldCheck size={12} />
                  {rootSource.privacyMode === 'schema_only' ? t('明细不出域', 'Local only') : t('允许AI读行', 'Full access')}
                </button>
              )}
              {rootSource && (
                <button
                  type="button"
                  className={'compliance-pill ' + (isReadOnly ? 'readonly' : 'writable')}
                  title={t('切换表格只读/可编辑保护', 'Toggle read-only protection')}
                  onClick={() => void onAction({ action: 'protection', kind: 'source', id: rootSource.id, readOnly: !isReadOnly }).then(() => refreshData()).catch(e => onError(e.message))}
                >
                  {isReadOnly ? <Lock size={11} /> : <Unlock size={11} />}
                  {isReadOnly ? t('只读', 'Read-Only') : t('可编辑', 'Editable')}
                </button>
              )}
              {!!attached.length && (
                <select className="compact-inline-select" aria-label={t('查看关联分析', 'Linked analyses')} value="" onChange={e => { if (e.target.value) onOpenAnalysis(e.target.value); }}>
                  <option value="">{t(`${attached.length} 项关联图`, `${attached.length} linked plots`)}</option>
                  {attached.map(a => <option key={a.id} value={a.id}>{a.name} (N={a.n}){a.stale ? ' · !' : ''}</option>)}
                </select>
              )}
            </div>

            <div className="sheet-bar-right">
              <input type="search" aria-label={t('筛选表格记录', 'Search rows')} placeholder={t('搜索记录…', 'Search…')} value={query} onChange={e => setQuery(e.target.value)} />
              {hasFollowupStatus && (
                <select aria-label={t('随访状态', 'Follow-up status')} value={status} onChange={e => setStatus(e.target.value)}>
                  <option value="">{t('全部状态', 'All statuses')}</option>
                  {followupStatuses.map(([zh, en]) => <option key={zh} value={zh}>{t(zh, en)}</option>)}
                </select>
              )}
              {canMutateSchema && (
                <>
                  <button className="button compact" title={t('新增一行记录', 'Add row')} onClick={() => setOpen('row')}><Plus size={13} />{t('行', 'Row')}</button>
                  <button className="button compact" title={t('新增一列字段', 'Add column')} onClick={() => setOpen('fields')}><Plus size={13} />{t('列', 'Col')}</button>
                </>
              )}
              <button type="button" className="button compact" disabled={exporting !== null} title={t('导出 Excel (.xlsx)', 'Export Excel (.xlsx)')} onClick={() => startExport('xlsx')}>
                {exporting === 'xlsx' ? <LoaderCircle size={13} className="spin" /> : <FileSpreadsheet size={13} />}Excel
              </button>
              <button type="button" className="icon-button" disabled={exporting !== null} title={t('导出 CSV', 'Export CSV')} aria-label={t('导出 CSV', 'Export CSV')} onClick={() => startExport('csv')}>
                {exporting === 'csv' ? <LoaderCircle size={15} className="spin" /> : <Download size={15} />}
              </button>
            </div>
          </div>

          <button type="button" className="sheet-skip" onClick={() => sheetFooter.current?.focus()}>
            {t('跳至表格末尾', 'Skip to the end of the table')}
          </button>
          <div className="sheet-scroll">
            <table className="project-grid" aria-label={source?.name || table?.name || t('数据表', 'Data table')}>
              <thead>
                <tr>
                  <th scope="col" className="sheet-selector">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      disabled={!rows.length}
                      ref={control => { if (control) control.indeterminate = someVisibleSelected; }}
                      aria-label={allVisibleSelected ? t('取消勾选全部可见记录', 'Deselect all visible records') : t('勾选全部可见记录', 'Select all visible records')}
                      onChange={toggleAll}
                    />
                  </th>
                  {selectedFields.map(f => <th key={f.id} scope="col" className={fieldClass(f)}>{f.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {!rows.length && (
                  <tr><td className="sheet-no-results" colSpan={selectedFields.length + 1}>
                    {data.rows.length ? t('没有符合当前筛选条件的记录。', 'No records match the current filters.') : t('此表暂无记录。', 'This table has no records yet.')}
                  </td></tr>
                )}
                {rows.map(r => (
                  <tr key={r.id} className={checked.has(r.id) ? 'picked' : ''}>
                    <td className="sheet-selector">
                      <input
                        type="checkbox"
                        aria-label={t('选择记录', 'Select record') + ' ' + (r.patient_id ?? r.case_id ?? r.sample_id ?? r.id)}
                        checked={checked.has(r.id)}
                        onChange={e => {
                          const value = e.target.checked;
                          setChecked(prev => { const next = new Set(prev); if (value) next.add(r.id); else next.delete(r.id); return next; });
                        }}
                      />
                    </td>
                    {selectedFields.map(f => (
                      <td key={f.id} className={fieldClass(f)}>
                        <EditableCell row={r} field={f} dataVersion={data.version} readOnly={isReadOnly} enumOptions={enumMap.get(f.name)} onSave={edit} onError={onError} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="sheet-bottom" ref={sheetFooter} tabIndex={-1}>
            <span role="status">
              {t(`${rows.length} / ${data.rows.length} 行可见`, `${rows.length} / ${data.rows.length} rows visible`)}
              {data.totalSourceCount != null && data.totalSourceCount !== data.rows.length && ` · ${t(`来源表 ${data.totalSourceCount} 行`, `${data.totalSourceCount} source rows`)}`}
              {picked.length > 0 && ` · ${t(`已勾选 ${picked.length} 行`, `${picked.length} selected`)}`} · v{data.version}
            </span>
            {data.url && <a href={data.url} target="_blank" rel="noreferrer">Baserow <ExternalLink size={12} /></a>}
          </div>
        </>
      )}

      {open === 'clean' && (
        <SimpleForm
          title={t('清洗与患者级聚合', 'Clean and roll up by patient')}
          submitLabel={t('执行清洗', 'Run cleaning')}
          fields={[{
            name: 'patientKeyField',
            label: t('患者标识列', 'Patient identifier column'),
            options: [['', t('自动识别', 'Detect automatically')], ...allFields.map(field => [field.name, field.label || field.name])]
          }]}
          onClose={() => setOpen(null)}
          onSubmit={({ patientKeyField }) => runCleanAndPrecipitate(patientKeyField)}
          onError={onError}
        />
      )}

      {open === 'link' && rawId && (
        <SimpleForm
          title={picked.length ? t(`以所选 ${picked.length} 条记录建立项目表`, `Create a project table from ${picked.length} selected rows`) : t('引用整个数据集至项目', 'Reference the whole dataset in this project')}
          fields={[
            { name: 'name', label: t('项目表名称', 'Project table name'), placeholder: (source?.name || table?.name || t('子队列', 'Sub-cohort')), optional: true },
            {
              name: 'collectionId',
              label: t('所属表格集', 'Collection'),
              options: [
                ...(defaultCollection ? [[defaultCollection, collections.find(f => f.id === defaultCollection)?.name || t('当前表格集', 'Current collection')]] : []),
                ['', t('项目根目录', 'Project root')],
                ...collections.filter(f => f.id !== defaultCollection).map(f => [f.id, f.name])
              ]
            }
          ]}
          onClose={() => setOpen(null)}
          onError={onError}
          onSubmit={async b => {
            const created = await api<ProjectTable>(scope + '/tables', 'POST', {
              name: b.name || (picked.length ? t(`${source?.name || table?.name}（精选 ${picked.length} 例）`, `${source?.name || table?.name} (${picked.length} selected)`) : source?.name),
              sourceId: rawId,
              collectionId: b.collectionId || null,
              rowIds: picked.length ? picked : null
            });
            setOpen(null); setChecked(new Set()); onPick({ kind: 'table', id: created.id }); await onRefresh();
          }}
        />
      )}

      {open === 'fields' && (
        <SimpleForm
          title={t('新增数据字段列', 'Add column')}
          fields={[
            { name: 'name', label: t('字段英文名或标准名', 'Field name') },
            { name: 'type', label: t('数据类型', 'Data type'), options: [['text', t('文本 / 分类', 'Text / category')], ['number', t('数值', 'Number')], ['boolean', t('布尔勾选', 'Boolean')], ['date', t('日期', 'Date')]] }
          ]}
          onClose={() => setOpen(null)}
          onError={onError}
          onSubmit={async b => { await api(scope + '/data/fields' + queryString, 'POST', b); setOpen(null); await refreshData(); }}
        />
      )}

      {open === 'row' && (
        <SimpleForm
          title={t('新增病例或数据记录', 'Add record')}
          fields={selectedFields.map((f, i) => ({
            name: f.name,
            label: f.label,
            optional: i > 0,
            ...(f.type === 'boolean' ? { options: [['false', t('否', 'No')], ['true', t('是', 'Yes')]] } : {})
          }))}
          onClose={() => setOpen(null)}
          onError={onError}
          onSubmit={async b => {
            const record = Object.fromEntries(selectedFields.map(f => [f.name, f.type === 'boolean' ? b[f.name] === 'true' : f.type === 'number' ? (b[f.name] === '' ? null : Number(b[f.name])) : b[f.name] || null]));
            await api(scope + '/data' + queryString, 'POST', record);
            setOpen(null); await refreshData();
          }}
        />
      )}

      {open === 'filter' && table && filter && data && (
        <CohortFilterDialog
          filter={filter}
          fields={allFields}
          sourceRows={rawDataset?.rows}
          onClose={() => setOpen(null)}
          onError={onError}
          onSave={async nextFilter => {
            await api(scope + '/tables/' + table.id, 'PATCH', { ...nextFilter, expectedVersion: filterVersion });
            await onRefresh();
          }}
        />
      )}

      {open === 'columns' && table && data && (
        <ColumnProjectionDialog
          tableName={table.name}
          allFields={allFields}
          selectedColumns={data.table?.columns ?? table.columns}
          onClose={() => setOpen(null)}
          onError={onError}
          onSave={async (nextColumns, nextName) => {
            await api(scope + '/tables/' + table.id, 'PATCH', { columns: nextColumns, name: nextName, expectedVersion: filterVersion });
            await refreshData();
          }}
        />
      )}

      {open === 'git' && selected.id && (
        <GitVersionModal
          scope={scope}
          assetKind={gitKind}
          assetId={selected.id}
          assetTitle={source?.name || table?.name || t('数据表', 'Data table')}
          readOnly={isReadOnly}
          onClose={() => setOpen(null)}
          onApplied={async () => {
            await refreshData();
            const g = await api<GitHistoryState>(`${scope}/vcs?kind=${gitKind}&id=${encodeURIComponent(selected.id!)}`).catch(e => { console.warn('Git info refresh after apply failed', e); return null; });
            if (g) setGitInfo(g);
          }}
          onError={onError}
        />
      )}
      {stale.dialog}
    </>
  );
}

function EvidenceGraphCanvas({
  papers,
  edges,
  edgeTypes,
  onSelectPaper,
  onDeleteEdge
}: {
  papers: Paper[];
  edges: PaperEdge[];
  edgeTypes: Record<string, string>;
  onSelectPaper: (id: string) => void;
  onDeleteEdge: (edgeId: string) => void;
}) {
  const { t } = useI18n();
  const [selectedEdge, setSelectedEdge] = useState<string | null>(null);
  if (!papers.length) return <Empty label={t('暂无文献节点', 'No reference nodes yet')} />;

  const width = 680, height = Math.max(300, Math.min(440, papers.length * 58));
  const cx = width / 2, cy = height / 2;
  const rx = Math.min(240, width * 0.34), ry = Math.min(145, height * 0.34);

  const coords = new Map<string, { x: number; y: number }>();
  papers.forEach((p, i) => {
    const angle = -Math.PI / 2 + (2 * Math.PI * i) / papers.length;
    coords.set(p.id, {
      x: papers.length === 1 ? cx : cx + rx * Math.cos(angle),
      y: papers.length === 1 ? cy : cy + ry * Math.sin(angle)
    });
  });

  const edgeColors: Record<string, string> = {
    supports: '#1d6b52',
    refutes: '#b83b3b',
    supersedes: '#2b6cb0',
    conditional_on: '#805ad5',
    related: '#64748b'
  };

  return (
    <div className="evidence-graph-wrap">
      <div className="graph-legend">
        <span><i style={{ background: '#1d6b52' }} />{t('在用标准节点 / 支持', 'In-use node / supports')}</span>
        <span><i style={{ background: '#b83b3b' }} />{t('反驳/冲突', 'Refutes / conflict')}</span>
        <span><i style={{ background: '#2b6cb0' }} />{t('迭代更新', 'Supersedes')}</span>
        <span><i style={{ background: '#c38b43' }} />{t('前沿在野研究', 'Exploratory')}</span>
      </div>
      <svg viewBox={`0 0 ${width} ${height}`} className="evidence-graph-svg" role="img" aria-label={t('显式文献证据关系网络', 'Explicit literature evidence graph')}>
        <defs>
          {Object.entries(edgeColors).map(([type, color]) => (
            <marker key={type} id={`arrow-${type}`} viewBox="0 0 10 10" refX="22" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M 0 1 L 10 5 L 0 9 z" fill={color} />
            </marker>
          ))}
        </defs>
        {edges.map(e => {
          const from = coords.get(e.fromId), to = coords.get(e.toId);
          if (!from || !to) return null;
          const rel = e.type || 'related';
          const color = edgeColors[rel] || edgeColors.related;
          const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2;
          return (
            <g key={e.id} onClick={() => setSelectedEdge(selectedEdge === e.id ? null : e.id)} style={{ cursor: 'pointer' }}>
              <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={color} strokeWidth={selectedEdge === e.id ? 3 : 1.9} strokeDasharray={rel === 'conditional_on' ? '5 4' : undefined} markerEnd={`url(#arrow-${rel})`} />
              <rect x={mx - 34} y={my - 10} width="68" height="19" rx="9" fill="#ffffff" stroke={color} strokeWidth="1" />
              <text x={mx} y={my + 3} textAnchor="middle" fontSize="10" fill={color} fontWeight="600">
                {(edgeTypes[rel] || rel).split(' / ')[0]}
              </text>
            </g>
          );
        })}
        {papers.map(p => {
          const pt = coords.get(p.id)!;
          const exploratory = p.evidenceTier === 'exploratory';
          const fill = exploratory ? '#fdf6ea' : '#eaf4ef';
          const stroke = exploratory ? '#c38b43' : '#1d6b52';
          const shortTitle = p.title.length > 26 ? p.title.slice(0, 25) + '…' : p.title;
          return (
            <g key={p.id} transform={`translate(${pt.x}, ${pt.y})`} onClick={() => onSelectPaper(p.id)} style={{ cursor: 'pointer' }}>
              <circle r="18" fill={fill} stroke={stroke} strokeWidth="2.2" />
              <text y="4" textAnchor="middle" fontSize="10" fontWeight="700" fill={stroke}>{p.year || t('文献', 'Ref')}</text>
              <rect x="-86" y="22" width="172" height="22" rx="5" fill="#ffffffea" stroke="#dce5dd" />
              <text y="36" textAnchor="middle" fontSize="10.5" fill="#253e34">{shortTitle}</text>
            </g>
          );
        })}
      </svg>

      {edges.length > 0 && (
        <div className="edge-cards">
          {edges.map(e => {
            const fromP = papers.find(p => p.id === e.fromId);
            const toP = papers.find(p => p.id === e.toId);
            const rel = e.type || 'related';
            return (
              <div key={e.id} className={'edge-card ' + (selectedEdge === e.id ? 'active' : '')}>
                <button className="text-button" onClick={() => onSelectPaper(e.fromId)}>{fromP?.title.slice(0, 42) || e.fromId}</button>
                <span className={'edge-pill ' + rel}>{edgeTypes[rel] || rel}</span>
                <button className="text-button" onClick={() => onSelectPaper(e.toId)}>{toP?.title.slice(0, 42) || e.toId}</button>
                {e.note && <small className="edge-note">{t('说明：', 'Note: ')}{e.note}</small>}
                <button className="icon-button" title={t('删除此关联边', 'Delete this link')} onClick={() => onDeleteEdge(e.id)}><Trash2 size={13} /></button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function clientShortCite(p: Paper): string {
  if (p.shortCite) return p.shortCite;
  const raw = String(p.authors || '').trim();
  const year = p.year ? String(p.year).slice(0, 4) : 'n.d.';
  if (!raw) return `${p.title.slice(0, 20)} (${year})`;
  const hasEtAl = /\bet\s+al\.?/i.test(raw);
  const clean = raw.replace(/,?\s*\bet\s+al\.?/gi, '').trim();
  const parts = clean.includes(';')
    ? clean.split(';').map(s => s.trim()).filter(Boolean)
    : clean.split(/\s*(?:&|\band\b)\s*/i).flatMap(chunk => {
        const m = [...chunk.matchAll(/([A-Za-zÀ-ÖØ-öø-ÿ'\-\s]+?),\s*(?:[A-Z]\.?\s*)+/g)];
        return m.length ? m.map(x => x[1].replace(/^,\s*/, '').trim()) : chunk.split(',').map(s => s.trim());
      }).filter(Boolean);
  const surnameOf = (token: string) => {
    const noParen = token.replace(/\([^)]*\)/g, '').trim() || token.trim();
    if (noParen.includes(',')) return noParen.split(',')[0].trim();
    if (/\b(?:Consortium|Group|Committee|Investigators|Organization|Society|Network|Association|Ministry|Institute)\b/i.test(noParen)) {
      return noParen;
    }
    const w = noParen.split(/\s+/).filter(Boolean);
    if (w.length >= 2 && /^[A-Z]{1,4}\.?$/.test(w[w.length - 1])) return w.slice(0, -1).join(' ');
    return w[w.length - 1] || noParen;
  };
  const s0 = surnameOf(parts[0] || '');
  if (parts.length === 1 && !hasEtAl) return `${s0}, ${year}`;
  if (parts.length === 2 && !hasEtAl) return `${s0} & ${surnameOf(parts[1])}, ${year}`;
  return `${s0} et al., ${year}`;
}

function formatClientCitation(p: Paper, style: 'nature' | 'apa' | 'bibtex'): string {
  const title = (p.title || '').replace(/\.+$/, '');
  const authors = p.authors || 'Unknown authors';
  const year = p.year || 'n.d.';
  const journal = p.journal || '';
  const vol = p.volume || '';
  const issue = p.issue || '';
  const pages = p.pages || '';
  const doi = p.doi || '';
  const citeKey = p.citeKey || (clientShortCite(p).toLowerCase().replace(/[^a-z0-9]+/g, '') || 'ref');

  if (style === 'bibtex') {
    const entries = [
      ['title', p.title],
      ['author', p.authors],
      ['journal', journal],
      ['year', p.year],
      ['volume', vol],
      ['number', issue],
      ['pages', pages],
      ['doi', doi],
      ['pmid', p.pmid],
      ['abstract', p.abstract]
    ].filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
    return `@article{${citeKey},\n` + entries.map(([k, v]) => `  ${k} = {${String(v).replace(/[{}]/g, '')}}`).join(',\n') + '\n}';
  }

  if (style === 'apa') {
    const vi = vol ? (issue ? `, ${vol}(${issue})` : `, ${vol}`) : '';
    const pg = pages ? `, ${pages}` : '';
    const dl = doi ? ` https://doi.org/${doi}` : '';
    return `${authors} (${year}). ${title}.${journal ? ` ${journal}` : ''}${vi}${pg}.${dl}`.replace(/\.\./g, '.');
  }

  const venue = [journal, [vol, pages].filter(Boolean).join(', ')].filter(Boolean).join(' ');
  const dl = doi ? ` https://doi.org/${doi}` : p.pmid ? ` PMID:${p.pmid}` : '';
  return `${authors}. ${title}.${venue ? ` ${venue}` : ''} (${year}).${dl}`.replace(/\.\./g, '.');
}

function Literature({
  state, scope, projectPapers, selected, folderId, title, onRefresh, onError, onPick, onAdd, onRenameFolder, onRenamePaper, onQuote, menu
}: {
  state: WorkspaceState;
  scope: string;
  projectPapers: Paper[];
  selected: Pick;
  folderId: string | null;
  title: string;
  onRefresh: () => Promise<void>;
  onError: (s: string) => void;
  onPick: (p: Pick) => void;
  onAdd: () => void;
  onRenameFolder?: (nextName: string) => Promise<unknown> | void;
  onRenamePaper?: (paperId: string, nextTitle: string) => Promise<unknown> | void;
  onQuote?: (node: DragNode) => void;
  menu?: MenuOp;
}) {
  const { lang, t } = useI18n();
  const [q, setQ] = useState('');
  const [dialog, setDialog] = useState<'link' | 'relation' | 'claim' | null>(null);
  const [citeFmt, setCiteFmt] = useState<'nature' | 'apa' | 'bibtex'>('nature');
  const [copiedId, setCopiedId] = useState<string>('');
  const [enriching, setEnriching] = useState(false);
  const [citing, setCiting] = useState(false);

  const shared = selected.kind === 'papers';
  const paper = state.literature.find(p => p.id === selected.id);
  const folders = state.folders.filter(f => f.area === 'literature');
  const visible = shared
    ? state.literature
    : folderId
      ? projectPapers.filter(p => state.paperLinks.some(l => l.paperId === p.id && under(folders, l.folderId, folderId)))
      : projectPapers;
  const filtered = visible.filter(p => [
    p.title, p.authors, p.journal, p.shortCite, p.citeKey, p.abstract, p.tags, p.year, p.doi, p.pmid,
    ...(p.claims || []).map(c => c.statement)
  ].join(' ').toLowerCase().includes(q.toLowerCase()));
  const relatedEdges = paper ? state.paperEdges.filter(e => e.fromId === paper.id || e.toId === paper.id) : [];
  const activeDoc = state.documents[0];

  function copyCiteText(idKey: string, textValue: string) {
    void navigator.clipboard?.writeText(textValue);
    setCopiedId(idKey);
    window.setTimeout(() => setCopiedId(prev => (prev === idKey ? '' : prev)), 1800);
  }

  async function update(p: Partial<Paper>) {
    try { await api(scope + '/literature/' + paper!.id, 'PATCH', { patch: p, expectedVersion: paper!.version }); await onRefresh(); }
    catch (e) { onError((e as Error).message); }
  }
  async function link(p: Paper, target: string | null) {
    await api(scope + '/literature/link', 'POST', { paperId: p.id, folderId: target });
    await onRefresh();
  }
  async function removeEdge(edgeId: string) {
    try { await api(scope + '/literature/edge/' + encodeURIComponent(edgeId), 'DELETE'); await onRefresh(); }
    catch (e) { onError((e as Error).message); }
  }
  async function enrichAbstract(targetPaper: Paper) {
    setEnriching(true);
    try {
      await api(scope + '/literature/' + targetPaper.id + '/enrich', 'POST', {});
      await onRefresh();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setEnriching(false);
    }
  }
  async function citeInActiveManuscript(targetPaper: Paper) {
    if (!activeDoc) {
      onError(t('当前项目尚无研究文稿，请先在【文稿】库创建文稿。', 'No manuscript in this project yet. Create one in Manuscript Library first.'));
      return;
    }
    setCiting(true);
    try {
      if (!projectPapers.some(p => p.id === targetPaper.id)) {
        await api(scope + '/literature/link', 'POST', { paperId: targetPaper.id, folderId: null });
      }
      await api(`${scope}/documents/${activeDoc.id}/citation`, 'POST', {
        paperId: targetPaper.id,
        expectedVersion: activeDoc.version
      });
      await onRefresh();
      setCopiedId('cited:' + targetPaper.id);
      window.setTimeout(() => setCopiedId(''), 2000);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setCiting(false);
    }
  }

  const grouped = new Map<string, Paper[]>();
  if (shared && ['tag', 'year', 'author', 'tier'].includes(selected.id || '')) {
    for (const p of filtered) {
      const names = selected.id === 'tag'
        ? p.tags.split(/[,，;；]/)
        : selected.id === 'author'
          ? p.authors.split(/[,，;]/)
          : selected.id === 'tier'
            ? [p.evidenceTier === 'exploratory' ? t('前沿/在野探索研究 (Exploratory)', 'Exploratory Research') : t('临床/指南在用标准 (In-Use)', 'Clinical Guideline / In-Use')]
            : [String(p.year || '')];
      for (const name of new Set(names.map(n => n.trim()).filter(Boolean).concat(names.some(n => n.trim()) ? [] : [t('未分类', 'Uncategorized')]))) {
        if (!grouped.has(name)) grouped.set(name, []);
        grouped.get(name)!.push(p);
      }
    }
  }

  function collectionOptions() { return [['', t('项目根目录', 'Project Root')], ...folders.map(f => [f.id, f.name])]; }
  function statusBadge(s: Paper['status']) {
    const labels = {
      included: t('已纳入', 'Included'),
      pending: t('待评估', 'Pending'),
      excluded: t('已排除', 'Excluded')
    };
    return <span className={'status-chip ' + s}>{labels[s] || t('待评估', 'Pending')}</span>;
  }
  function tierBadge(tier?: Paper['evidenceTier']) {
    return <span className={'tier-chip ' + (tier === 'exploratory' ? 'exploratory' : 'in_use')}>{tier === 'exploratory' ? t('在野探索', 'Exploratory') : t('在用标准', 'In-Use')}</span>;
  }

  function listPapers(papers: Paper[]) {
    return papers.map(p => {
      const citeLabel = clientShortCite(p);
      const dragNode: DragNode = {
        id: p.id,
        assetId: p.id,
        name: citeLabel,
        kind: shared ? 'shared-paper' : 'paper',
        projectId: state.project.id,
        area: 'literature',
        tag: p.year ? String(p.year) : undefined
      };
      const abstractOrSummary = p.abstract?.trim()
        || (p.claims?.length ? t(`核心证据主张：${p.claims[0].statement}`, `Core claim: ${p.claims[0].statement}`) : '')
        || (p.notes && !p.notes.startsWith('Manuscript Reference') ? p.notes : '');

      return (
        <div
          className="paper-cite-card"
          key={p.id}
          data-clinsaber-drag=""
          onPointerDown={e => beginDrag(e, dragNode)}
          onContextMenu={menu && onQuote ? e => menu(e, [
            { label: t('查看题录与摘要详情', 'Open Citation & Abstract'), run: () => onPick({ kind: 'paper', id: p.id }) },
            { label: t('复制标准引用 (Cite)', 'Copy Citation'), run: () => copyCiteText(p.id, formatClientCitation(p, 'nature')) },
            { label: t('引用到智能体对话', 'Quote to Agent'), icon: menuIcons.quote, run: () => onQuote(dragNode) }
          ]) : undefined}
          onClick={() => onPick({ kind: 'paper', id: p.id })}
        >
          <div className="paper-cite-top">
            <div className="paper-cite-meta">
              <span className="cite-key-badge">{citeLabel}</span>
              {p.journal && <i className="paper-journal-label">{p.journal}{p.volume ? ` ${p.volume}` : ''}{p.pages ? `, ${p.pages}` : ''}</i>}
              {p.pmid && <small className="paper-id-chip">PMID:{p.pmid}</small>}
              {p.doi && <small className="paper-id-chip">DOI:{p.doi}</small>}
              {p.abstract?.trim() && <small className="abs-tag">{t('摘要', 'Abstract')}</small>}
              {!!p.claims?.length && <small className="claim-count-tag">{t(`${p.claims.length} 条主张`, `${p.claims.length} claims`)}</small>}
              {p.updated && (
                <time className="meta-timestamp compact" dateTime={p.updated} title={formatTimeTooltip({ updated: p.updated }, lang)}>
                  <Clock size={10} />
                  <span>{formatCompactTime(p.updated, lang)}</span>
                </time>
              )}
            </div>
            <div className="paper-list-chips" onClick={e => e.stopPropagation()}>
              <button
                type="button"
                className="button compact cite-copy-btn"
                title={t('复制 Nature / Vancouver 标准引文', 'Copy Nature / Vancouver citation')}
                onClick={() => copyCiteText(p.id, formatClientCitation(p, 'nature'))}
              >
                {copiedId === p.id ? <Check size={12} /> : <Copy size={12} />}
                <span>{copiedId === p.id ? t('已复制', 'Copied') : 'Cite'}</span>
              </button>
              {tierBadge(p.evidenceTier)}
              {statusBadge(p.status)}
            </div>
          </div>

          <strong className="paper-card-title">{p.title}</strong>
          <div className="paper-card-authors">{p.authors}</div>

          {abstractOrSummary && (
            <p className="paper-card-abstract">{abstractOrSummary}</p>
          )}
        </div>
      );
    });
  }

  if (paper && selected.kind === 'paper') {
    const claims = paper.claims || [];
    const citeLabel = clientShortCite(paper);
    const formattedCite = formatClientCitation(paper, citeFmt);
    return (
      <>
        <Head
          title={citeLabel + (paper.journal ? ` · ${paper.journal}` : '')}
          meta={
            <span className="head-meta-inline">
              <span>{projectPapers.some(p => p.id === paper.id) ? t('当前项目引用题录 · 支持一键 Cite 与证据核验', 'Linked Project Reference · Citation & Evidence Node') : t('共享文献库题录', 'Shared Reference Library')}</span>
              <TimeChip updated={paper.updated} />
            </span>
          }
        >
          <button className="button" onClick={() => setDialog('link')}><Link2 size={14} />{t('归入项目文献夹', 'Add to Folder')}</button>
          <button className="button primary" onClick={() => setDialog('claim')}><Plus size={14} />{t('提炼证据主张', 'Extract Claim')}</button>
        </Head>

        <div className="library-paper">
          <InlineEditableTitle
            className="paper-detail-fulltitle"
            value={paper.title}
            hint={t('慢速双击可修改题名', 'Slow double-click to edit title')}
            preserveExtension={false}
            onRename={onRenamePaper ? next => onRenamePaper(paper.id, next) : undefined}
          />
          <div className="paper-meta-bar">
            <span>
              {paper.authors} · <b>{paper.year}</b> · <i>{paper.journal}</i>
              {paper.volume ? ` ${paper.volume}` : ''}{paper.issue ? `(${paper.issue})` : ''}{paper.pages ? `: ${paper.pages}` : ''}
              {paper.pmid ? ` · PMID: ${paper.pmid}` : ''}{paper.doi ? ` · DOI: ${paper.doi}` : ''}
            </span>
            {safeUrl(paper.url) && <a href={safeUrl(paper.url)} target="_blank" rel="noreferrer"><ExternalLink size={14} />{t('打开原文 / PubMed', 'Open Source / PubMed')}</a>}
          </div>

          <section className="cite-showcase-card" aria-label={t('标准学术引用', 'Formatted Citation')}>
            <div className="cite-showcase-head">
              <div className="cite-showcase-left">
                <b>{t('标准学术引用 (Cite)', 'Citation')}</b>
                <code className="cite-key-code">@{paper.citeKey || citeLabel.toLowerCase().replace(/[^a-z0-9]+/g, '')}</code>
                <div className="cgpt-segmented cite-fmt-tabs">
                  <button type="button" className={citeFmt === 'nature' ? 'active' : ''} onClick={() => setCiteFmt('nature')}>Nature / Vancouver</button>
                  <button type="button" className={citeFmt === 'apa' ? 'active' : ''} onClick={() => setCiteFmt('apa')}>Author-Year</button>
                  <button type="button" className={citeFmt === 'bibtex' ? 'active' : ''} onClick={() => setCiteFmt('bibtex')}>BibTeX</button>
                </div>
              </div>
              <div className="cite-showcase-actions">
                <button type="button" className="button compact" onClick={() => copyCiteText('detail-cite', formattedCite)}>
                  {copiedId === 'detail-cite' ? <Check size={13} /> : <Copy size={13} />}
                  {copiedId === 'detail-cite' ? t('已复制引文', 'Copied') : t('复制引文', 'Copy Cite')}
                </button>
                {activeDoc && (
                  <button type="button" className="button compact primary" disabled={citing} onClick={() => void citeInActiveManuscript(paper)}>
                    {copiedId === 'cited:' + paper.id ? <Check size={13} /> : <FileText size={13} />}
                    {copiedId === 'cited:' + paper.id ? t('已插入文稿', 'Cited in Doc') : t('插入当前文稿', 'Cite in Manuscript')}
                  </button>
                )}
              </div>
            </div>
            <pre className="cite-preview-box">{formattedCite}</pre>
          </section>

          <section className="abstract-showcase-card" aria-label={t('论文摘要', 'Abstract')}>
            <div className="cite-showcase-head">
              <b>{t('论文摘要 (Abstract)', 'Abstract')}</b>
              <button type="button" className="button compact" disabled={enriching} onClick={() => void enrichAbstract(paper)}>
                {enriching ? <LoaderCircle size={13} className="spin" /> : <RefreshCw size={13} />}
                {paper.abstract?.trim() ? t('刷新 PubMed/DOI 元数据', 'Refresh Metadata') : t('从 PubMed / DOI 自动补全摘要', 'Fetch Abstract via PubMed/DOI')}
              </button>
            </div>
            <textarea
              key={paper.version + ':abstract:' + (paper.abstract || '').length}
              className="abstract-editor-box"
              rows={paper.abstract?.trim() ? 6 : 3}
              placeholder={t('暂无摘要文本。可点击右上角「从 PubMed / DOI 自动补全摘要」，或直接在此粘贴/编辑论文结构化摘要…', 'No abstract stored yet. Click "Fetch Abstract via PubMed/DOI" above or paste the structured abstract here…')}
              defaultValue={paper.abstract || ''}
              onBlur={e => { if (e.target.value !== (paper.abstract || '')) void update({ abstract: e.target.value }); }}
            />
          </section>

          <div className="paper-schema-controls">
            <label>
              {t('纳入状态', 'Inclusion Status')}
              <select aria-label={t('文献纳入状态', 'Inclusion Status')} value={paper.status} onChange={e => void update({ status: e.target.value as Paper['status'] })}>
                <option value="included">{t('纳入本研究（自动导出至文稿参考文献）', 'Included (exported to manuscript references)')}</option>
                <option value="pending">{t('待核验评估', 'Pending evaluation')}</option>
                <option value="excluded">{t('已排除', 'Excluded')}</option>
              </select>
            </label>
            <label>
              {t('证据属性（Schema）', 'Evidence Tier')}
              <select aria-label={t('证据属性', 'Evidence Tier')} value={paper.evidenceTier || 'in_use'} onChange={e => void update({ evidenceTier: e.target.value as Paper['evidenceTier'] })}>
                <option value="in_use">{t('临床/指南在用标准 (In-Use)', 'Clinical Guideline / In-Use')}</option>
                <option value="exploratory">{t('前沿/在野探索证据 (Exploratory)', 'Exploratory Evidence')}</option>
              </select>
            </label>
          </div>

          <div className="claims-panel">
            <div className="library-relations">
              <b>{t(`显式证据主张 (Evidence Claims · ${claims.length})`, `Explicit Evidence Claims (${claims.length})`)}</b>
              <button className="button compact" onClick={() => setDialog('claim')}><Plus size={13} />{t('新增主张', 'Add Claim')}</button>
            </div>
            {claims.length ? claims.map(c => (
              <div className="claim-card" key={c.id}>
                <div className="claim-tags">
                  <span className={'tier-chip ' + c.status}>{c.status === 'exploratory' ? t('在野探索', 'Exploratory') : t('在用标准', 'In-Use')}</span>
                  <span className="claim-domain">{c.domain}</span>
                  <span className={'claim-polarity ' + c.polarity}>{c.polarity === 'negative' ? t('排除/反证', 'Negative') : c.polarity === 'conditional' ? t('条件依赖', 'Conditional') : t('正向判据', 'Positive')}</span>
                  {c.condition && <small>{t('适用条件：', 'Condition: ')}{c.condition}</small>}
                  <button
                    className="icon-button claim-delete"
                    title={t('移除此条主张', 'Remove claim')}
                    onClick={() => void update({ claims: claims.filter(item => item.id !== c.id) })}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
                <p>{c.statement}</p>
              </div>
            )) : <p className="quiet-hint">{t('尚未提炼原子证据主张；可结合上方摘要点击「提炼证据主张」记录诊断标准、适用人群或质控阈值。', 'No explicit claims extracted yet. Extract diagnostic or statistical criteria from the abstract above.')}</p>}
          </div>

          <label>{t('主题标签（逗号分隔，自动生成虚拟分组）', 'Topic Tags (comma-separated)')}
            <input key={paper.version + ':tags'} defaultValue={paper.tags} onBlur={e => { if (e.target.value !== paper.tags) void update({ tags: e.target.value }); }} />
          </label>
          <label>{t('研读与核验笔记', 'Reading & Verification Notes')}
            <textarea key={paper.version + ':notes'} defaultValue={paper.notes} onBlur={e => { if (e.target.value !== paper.notes) void update({ notes: e.target.value }); }} />
          </label>

          <div className="library-relations">
            <b>{t('显式证据关系网络（支持 / 反驳 / 迭代 / 限定）', 'Explicit Evidence Relations')}</b>
            <button className="button compact" disabled={state.literature.length < 2} onClick={() => setDialog('relation')}><Plus size={14} />{t('建立文献关联', 'Link Paper')}</button>
          </div>
          {relatedEdges.map(e => {
            const otherId = e.fromId === paper.id ? e.toId : e.fromId;
            const other = state.literature.find(p => p.id === otherId);
            const rel = e.type || 'related';
            return other ? (
              <div className="paper-membership" key={e.id}>
                <span className={'edge-pill ' + rel}>{e.fromId === paper.id ? t('本文 →', 'This →') : t('← 源自', '← From')} {state.edgeTypes?.[rel] || rel}</span>
                <button className="text-button" onClick={() => onPick({ kind: 'paper', id: other.id })}><b>{clientShortCite(other)}</b> · {other.title}</button>
                {e.note && <small>({e.note})</small>}
                <button className="text-button" onClick={() => void removeEdge(e.id)}>{t('移除边', 'Remove')}</button>
              </div>
            ) : null;
          })}

          <div className="library-relations"><b>{t('当前项目归属文献夹（支持一文多夹引用）', 'Project Collections')}</b></div>
          {state.paperLinks.filter(l => l.paperId === paper.id).map(l => (
            <div className="paper-membership" key={l.id}>
              <Folder size={14} />
              <span>{folders.find(f => f.id === l.folderId)?.name || t('项目根目录', 'Project Root')}</span>
              <button className="text-button" onClick={() => void api(scope + '/literature/link/' + l.id, 'DELETE').then(onRefresh).catch(e => onError(e.message))}>{t('移除此引用', 'Unlink')}</button>
            </div>
          ))}
        </div>

        {dialog === 'link' && (
          <SimpleForm
            title={t('归入项目文献夹（允许同一文献存在于多个目录）', 'Add to Project Collection')}
            fields={[{ name: 'folder', label: t('目标文献夹', 'Target Collection'), options: collectionOptions() }]}
            onClose={() => setDialog(null)}
            onError={onError}
            onSubmit={async b => { await link(paper, b.folder || null); setDialog(null); }}
          />
        )}

        {dialog === 'relation' && (
          <SimpleForm
            title={t('建立显式文献证据关系', 'Add Evidence Relation')}
            fields={[
              { name: 'toId', label: t('目标文献', 'Target Reference'), options: state.literature.filter(p => p.id !== paper.id).map(p => [p.id, `${clientShortCite(p)} — ${p.title.slice(0, 65)}`]) },
              {
                name: 'type',
                label: t('证据逻辑关系', 'Relation Type'),
                options: [
                  ['supports', t('支持 / 独立队列验证 (supports)', 'Supports / Validates')],
                  ['refutes', t('反驳 / 结论冲突 (refutes)', 'Refutes / Conflicts')],
                  ['supersedes', t('标准迭代 / 更新替代 (supersedes)', 'Supersedes / Updates')],
                  ['conditional_on', t('适用条件限定 (conditional_on)', 'Conditional On')],
                  ['related', t('背景相关 (related)', 'Related')]
                ]
              },
              { name: 'note', label: t('关系说明 / 冲突归因', 'Note'), placeholder: t('例如：cIMPACT-NOW Update 5 正式并入 WHO CNS5 分级标准', 'e.g., Incorporated into 2021 WHO CNS5'), optional: true }
            ]}
            onClose={() => setDialog(null)}
            onError={onError}
            onSubmit={async b => {
              await api(scope + '/literature/edge', 'POST', { fromId: paper.id, toId: b.toId, type: b.type as EdgeRelationType, note: b.note });
              setDialog(null); await onRefresh();
            }}
          />
        )}

        {dialog === 'claim' && (
          <SimpleForm
            title={t('提炼文献显式证据主张 (Evidence Claim)', 'Extract Explicit Evidence Claim')}
            fields={[
              { name: 'statement', label: t('医学主张 / 判读准则陈述', 'Clinical Claim / Criterion'), placeholder: t('例如：IDH突变星形细胞瘤伴 CDKN2A/B 纯合缺失直接定为 WHO 4 级', 'e.g., IDH-mutant astrocytoma with CDKN2A/B homozygous deletion is CNS WHO grade 4') },
              { name: 'status', label: t('在用 vs 在野状态', 'Evidence Tier'), options: [['in_use', t('指南/临床在用标准 (In-Use)', 'In-Use Standard')], ['exploratory', t('前沿/在野探索主张 (Exploratory)', 'Exploratory')]] },
              { name: 'polarity', label: t('证据极性', 'Polarity'), options: [['positive', t('正向支持 / 必要条件', 'Positive')], ['conditional', t('条件限定', 'Conditional')], ['negative', t('排除标准 / 反证', 'Negative')]] },
              { name: 'domain', label: t('知识域', 'Domain'), defaultValue: '诊断标准', placeholder: t('诊断标准 / 分子标志物 / 预后分层 / 治疗反应', 'Diagnosis / Biomarker / Prognosis / Response') },
              { name: 'condition', label: t('适用人群与前提条件', 'Condition'), placeholder: t('例如：成人弥漫性星形细胞瘤', 'e.g., Adult diffuse astrocytoma'), optional: true }
            ]}
            onClose={() => setDialog(null)}
            onError={onError}
            onSubmit={async b => {
              await api(scope + '/literature/' + paper.id + '/claim', 'POST', b);
              setDialog(null); await onRefresh();
            }}
          />
        )}
      </>
    );
  }

  const exportUrl = `/api${scope}/literature/export?format=bibtex${shared ? '&scope=all' : ''}`;
  return (
    <>
      <Head
        title={shared ? (selected.id === 'graph' ? t('显式文献证据关系图谱', 'Explicit Evidence Network') : t('共享题录与摘要库', 'Shared Citation & Abstract Library')) : title}
        onRename={!shared ? onRenameFolder : undefined}
        meta={shared ? t(`共 ${filtered.length} 篇标准题录 · 支持 Zotero 双向互通 (.bib / 本机直连)`, `${filtered.length} references · Native Zotero & BibTeX sync`) : `${state.project.name} · ${t(`${filtered.length} 篇项目题录`, `${filtered.length} project references`)}`}
      >
        {!shared && <button className="button" onClick={() => onPick({ kind: 'papers', id: 'graph' })}><Link2 size={14} />{t('证据图谱', 'Evidence Graph')}</button>}
        {filtered.length > 0 && (
          <a className="button" href={exportUrl} title={t('导出标准 BibTeX (.bib) 供 Zotero / LaTeX 直接导入', 'Export BibTeX (.bib) for Zotero or LaTeX')}>
            <Download size={14} />{t('导出 .bib', 'Export .bib')}
          </a>
        )}
        <button className="button primary" onClick={onAdd}><Plus size={14} />{t('添加 / Zotero 同步', 'Add / Zotero Sync')}</button>
      </Head>
      <div className="library-paper">
        <input
          className="wide-input"
          aria-label={t('搜索文献', 'Search literature')}
          placeholder={t('按 Cite（如 Capper 2018）、摘要关键词、题名、期刊、DOI/PMID 或证据主张检索…', 'Search by Cite (e.g. Capper 2018), abstract keywords, title, journal, DOI/PMID, or claims…')}
          value={q}
          onChange={e => setQ(e.target.value)}
        />
        {shared && selected.id === 'graph' ? (
          <EvidenceGraphCanvas
            papers={filtered}
            edges={state.paperEdges}
            edgeTypes={state.edgeTypes || {}}
            onSelectPaper={id => onPick({ kind: 'paper', id })}
            onDeleteEdge={id => void removeEdge(id)}
          />
        ) : grouped.size ? (
          [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([n, ps]) => (
            <section key={n}><h3>{n} ({ps.length})</h3><div className="paper-cite-list">{listPapers(ps)}</div></section>
          ))
        ) : filtered.length ? (
          <div className="paper-cite-list">{listPapers(filtered)}</div>
        ) : (
          <Empty label={t('暂无匹配题录，可点击右上角从 PubMed 或本机 Zotero 同步导入', 'No matching references. Click Add / Zotero Sync above.')} />
        )}
      </div>
    </>
  );
}

function NewAnalysis({
  state, scope, folderId, tableId, initial, initialTableId, initialNotice, onClose, onCreated, onError
}: {
  state: WorkspaceState;
  scope: string;
  folderId: string | null;
  tableId?: string;
  initial?: Analysis;
  initialTableId?: string;
  initialNotice?: string;
  onClose: () => void;
  onCreated: (a: Analysis) => Promise<void>;
  onError: (s: string) => void;
}) {
  const isEditing = Boolean(initial);
  const [table, setTable] = useState(initialTableId || initial?.tableId || tableId || state.tables.find(t => t.id === 'demo-cohort')?.id || state.tables[0]?.id || '');
  const [preset, setPreset] = useState(initial?.type || 'baseline');
  const [fields, setFields] = useState<Dataset['fields']>([]);
  const [analysisName, setAnalysisName] = useState(initial?.name || '');
  const [groupField, setGroupField] = useState(initial?.groupField || '');
  const [fieldX, setFieldX] = useState(initial?.fieldX || '');
  const [fieldY, setFieldY] = useState(initial?.fieldY || '');
  const [timeField, setTimeField] = useState(initial?.timeField || '');
  const [eventField, setEventField] = useState(initial?.eventField || '');
  const [customCode, setCustomCode] = useState(initial?.type === 'custom' ? (initial.userCode ?? initial.code ?? '') : '');
  const [autoSync, setAutoSync] = useState(() => initial ? Boolean(initial.autoSync) : preset !== 'custom');
  const [autoSyncTouched, setAutoSyncTouched] = useState(Boolean(initial));
  const [persistIntermediate, setPersistIntermediate] = useState(() => initial ? Boolean(initial.precipitatedTables?.some(p => p.which === 'summary')) : true);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const { t } = useI18n();

  const isBaseline = preset === 'baseline' || preset === 'table1_sci';
  const isHypothesis = preset === 'hypothesis_test' || preset === 'mixed_repeated';
  const isSurvival = preset === 'survival' || preset === 'cox_forest';
  const isBinaryModel = preset === 'logistic_forest' || preset === 'roc_auc';
  const isContingency = preset === 'contingency';
  const needsFieldX = !['baseline', 'table1_sci', 'consort_flow', 'survival', 'cox_forest', 'logistic_forest', 'correlation_matrix', 'custom'].includes(preset);
  const numericFields = fields.filter(f => f.type === 'number' || /tmb|数值|score|age|months|年龄|完整率/i.test(f.name));
  const catFields = fields.filter(f => !['patient_id', 'case_id', 'sample_id', 'notes'].includes(f.name));
  const optionsX = preset === 'bar' || isContingency ? catFields : (numericFields.length ? numericFields : fields);
  const optionsY = isContingency ? catFields : numericFields;

  useEffect(() => {
    let live = true; setFields([]);
    if (table) api<Dataset>(scope + '/data?table=' + encodeURIComponent(table)).then(d => { if (live) { setFields(d.fields); setFormError(''); } }).catch(e => { if (live) setFormError(e.message); });
    return () => { live = false; };
  }, [scope, table]);

  const defaultGroup = catFields.find(f => ['group', 'idh_status', 'who_grade', 'methylation_class', 'concordance'].includes(f.name))?.name || catFields[0]?.name || '';
  const defaultTime = numericFields.find(f => ['os_months', 'months', 'pfs_months'].includes(f.name))?.name || numericFields[0]?.name || '';
  const defaultEvent = fields.find(f => ['os_event', 'event', 'status'].includes(f.name))?.name || fields[0]?.name || '';
  const defaultBaselineX = numericFields.find(f => f.name === 'age')?.name || numericFields[0]?.name || '';

  const effectiveGroup = catFields.some(f => f.name === groupField) ? groupField : defaultGroup;
  const effectiveFieldX = isBaseline
    ? (numericFields.some(f => f.name === fieldX) ? fieldX : defaultBaselineX)
    : (optionsX.some(f => f.name === fieldX) ? fieldX : (optionsX[0]?.name || ''));
  const effectiveFieldY = optionsY.some(f => f.name === fieldY)
    ? fieldY
    : (optionsY.find(f => f.name !== effectiveFieldX)?.name || optionsY[0]?.name || '');
  const effectiveTime = numericFields.some(f => f.name === timeField) ? timeField : defaultTime;
  const effectiveEvent = fields.some(f => f.name === eventField) ? eventField : defaultEvent;

  return (
    <div className="modal-backdrop">
      <form
        className="modal analysis-form"
        aria-label={isEditing ? t('编辑统计参数与来源表', 'Edit analysis parameters & source table') : t('新建分析', 'New analysis')}
        onSubmit={e => {
          e.preventDefault();
          setBusy(true); setFormError('');
          const nextFieldX = (isBaseline || needsFieldX) ? (effectiveFieldX || undefined) : undefined;
          const nextFieldY = (preset === 'scatter' || isContingency) ? (effectiveFieldY || undefined) : undefined;
          const nextGroup = (isBaseline || isSurvival || isHypothesis) ? (effectiveGroup || undefined) : undefined;
          const nextTime = isSurvival ? (effectiveTime || undefined) : undefined;
          const nextEvent = (isSurvival || isBinaryModel) ? (effectiveEvent || undefined) : undefined;
          const request = isEditing
            ? api<Analysis>(scope + '/analyses/' + initial!.id + '/rerun', 'POST', {
                tableId: table,
                type: preset,
                name: analysisName.trim() || state.presets[preset],
                fieldX: nextFieldX ?? null,
                fieldY: nextFieldY ?? null,
                groupField: nextGroup ?? null,
                timeField: nextTime ?? null,
                eventField: nextEvent ?? null,
                ...(preset === 'custom' ? { code: customCode } : {}),
                autoSync,
                persistIntermediate
              })
            : api<Analysis>(scope + '/analyses', 'POST', {
                tableId: table,
                folderId,
                type: preset,
                name: analysisName.trim() || undefined,
                fieldX: nextFieldX,
                fieldY: nextFieldY,
                groupField: nextGroup,
                timeField: nextTime,
                eventField: nextEvent,
                code: preset === 'custom' ? customCode : undefined,
                autoSync,
                persistIntermediate
              });
          void request.then(onCreated).catch(err => { setFormError(err.message); onError(err.message); }).finally(() => setBusy(false));
        }}
      >
        <div className="modal-title">
          <h2>{isEditing ? t('修改来源项目表与统计参数', 'Edit Source Table & Analysis Parameters') : t('新建严谨生物统计分析', 'New rigorous biostatistical analysis')}</h2>
        </div>
        {initialNotice && <div className="notice warning" role="status">{initialNotice}</div>}
        <label>{t('来源项目表', 'Source table')}
          <select aria-label={t('来源项目表', 'Source table')} value={table} onChange={e => setTable(e.target.value)}>
            {state.tables.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        <label>{t('统计与绘图预设', 'Analysis & figure preset')}
          <select
            aria-label={t('分析预设', 'Analysis preset')}
            value={preset}
            onChange={e => {
              const next = e.target.value;
              setPreset(next);
              if (!autoSyncTouched) setAutoSync(next !== 'custom');
            }}
          >
            {Object.entries(state.presets).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select>
        </label>

        {(isBaseline || isSurvival || isHypothesis) && catFields.length > 0 && (
          <label>{t('分组比较变量 (Group)', 'Group variable')}
            <select name="groupField" value={effectiveGroup} onChange={e => setGroupField(e.target.value)}>
              {catFields.map(f => <option value={f.name} key={f.id}>{f.label} ({f.name})</option>)}
            </select>
          </label>
        )}

        {isBinaryModel && fields.length > 0 && (
          <label>{t('二分类结局列 (Outcome: 是/否 或 1/0)', 'Binary outcome column (yes/no or 1/0)')}
            <select name="eventField" value={effectiveEvent} onChange={e => setEventField(e.target.value)} required>
              {fields.map(f => <option value={f.name} key={f.id}>{f.label} ({f.name})</option>)}
            </select>
          </label>
        )}

        {isBaseline && numericFields.length > 0 && (
          <label>{t('主要连续型指标（用于均值/中位数与箱线图）', 'Primary continuous variable (means / medians & box plot)')}
            <select name="fieldX" value={effectiveFieldX} onChange={e => setFieldX(e.target.value)}>
              {numericFields.map(f => <option value={f.name} key={f.id}>{f.label} ({f.name})</option>)}
            </select>
          </label>
        )}

        {isSurvival && (
          <>
            <label>{t('随访时间列 (Time)', 'Follow-up time column')}
              <select name="timeField" value={effectiveTime} onChange={e => setTimeField(e.target.value)} required>
                {numericFields.map(f => <option value={f.name} key={f.id}>{f.label} ({f.name})</option>)}
              </select>
            </label>
            <label>{t('终点事件列 (Event: 1/true 为发生事件)', 'Event column (1/true means the event occurred)')}
              <select name="eventField" value={effectiveEvent} onChange={e => setEventField(e.target.value)} required>
                {fields.map(f => <option value={f.name} key={f.id}>{f.label} ({f.name})</option>)}
              </select>
            </label>
          </>
        )}

        {needsFieldX && (
          <label>{isContingency ? t('行分组变量', 'Row grouping variable') : t('分析变量 X', 'Analysis variable X')}
            <select name="fieldX" value={effectiveFieldX} onChange={e => setFieldX(e.target.value)} required>
              {optionsX.map(f => <option value={f.name} key={f.id}>{f.label}</option>)}
            </select>
          </label>
        )}
        {(preset === 'scatter' || isContingency) && (
          <label>{isContingency ? t('列分组变量', 'Column grouping variable') : t('纵轴变量 Y', 'Y-axis variable')}
            <select name="fieldY" value={effectiveFieldY} onChange={e => setFieldY(e.target.value)} required>
              {optionsY.map(f => <option value={f.name} key={f.id}>{f.label}</option>)}
            </select>
          </label>
        )}
        {preset === 'custom' && (
          <label>{t('自定义 R 脚本', 'Custom R script')}
            <textarea
              className="wide-input r-modal-code"
              aria-label={t('R 脚本', 'R script')}
              name="code"
              value={customCode}
              onChange={e => setCustomCode(e.target.value)}
              required
              rows={12}
              spellCheck={false}
              placeholder={t('# d 为当前筛选后的项目表快照\nsummary <- data.frame(N=nrow(d))\nwrite.csv(summary, "summary.csv", row.names=FALSE)', '# d holds the current filtered project table snapshot\nsummary <- data.frame(N=nrow(d))\nwrite.csv(summary, "summary.csv", row.names=FALSE)')}
            />
          </label>
        )}

        <label>{t('分析结果名称', 'Result name')}
          <input name="name" value={analysisName} onChange={e => setAnalysisName(e.target.value)} placeholder={state.presets[preset]} />
        </label>
        <label className="provider-check">
          <input type="checkbox" name="autoSync" checked={autoSync} onChange={e => { setAutoSyncTouched(true); setAutoSync(e.target.checked); }} />
          <span>{t('当来源项目表数据或纳入筛选改变时，自动后台重算此图表', 'Recalculate this figure in the background when the source table or inclusion filter changes')}</span>
        </label>
        <label className="provider-check">
          <input type="checkbox" name="persistIntermediate" checked={persistIntermediate} onChange={e => setPersistIntermediate(e.target.checked)} />
          <span>{t('计算完成后，主动将统计结果汇总表反向沉淀至【数据库】派生库', 'After the run, save the summary table back into the derived tables of Data')}</span>
        </label>

        {formError && <p role="alert">{formError}</p>}
        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose} disabled={busy}>{t('取消', 'Cancel')}</button>
          <button className="button primary" disabled={busy || !table || (needsFieldX && !optionsX.length) || (isSurvival && !numericFields.length)}>
            {busy ? <LoaderCircle className="spin" size={14} /> : <ChartNoAxesCombined size={14} />}
            {isEditing ? t('保存并运行 R 分析', 'Save & Run R') : t('运行 R 分析', 'Run R analysis')}
          </button>
        </div>
      </form>
    </div>
  );
}

function AnalysisDetail({
  a, state, scope, onTable, onRename, onRefresh, onError
}: {
  a: Analysis;
  state: WorkspaceState;
  scope: string;
  onTable: (id: string) => void;
  onRename?: (nextName: string) => Promise<unknown> | void;
  onRefresh: () => Promise<void>;
  onError: (s: string) => void;
}) {
  const { lang, t } = useI18n();
  const [busy, setBusy] = useState(false), [script, setScript] = useState(false), [doc, setDoc] = useState(() => state.documents[0]?.id || '');
  const [matBusy, setMatBusy] = useState(false);
  const [exportingFmt, setExportingFmt] = useState<string | null>(null);
  const [editConfig, setEditConfig] = useState<{ tableId?: string; notice?: string } | null>(null);
  const table = state.tables.find(t => t.id === a.tableId);
  const url = '/api' + scope + '/analyses/' + a.id;
  const fields = Object.keys(a.rows?.[0] || {});
  const tablesToReview = a.precipitatedTables?.filter(link => link.syncIssue) || [];

  async function rerun(options: object = {}) {
    setBusy(true);
    try { await api(scope + '/analyses/' + a.id + '/rerun', 'POST', options); await onRefresh(); }
    catch (e) { onError((e as Error).message); }
    finally { setBusy(false); }
  }

  async function switchSourceTable(nextTableId: string) {
    if (!nextTableId || nextTableId === a.tableId) return;
    setBusy(true);
    try {
      await api(scope + '/analyses/' + a.id + '/rerun', 'POST', { tableId: nextTableId });
      await onRefresh();
    } catch (e) {
      const msg = (e as Error).message || '';
      if (/字段|列|group_field|field_x|随访时间|终点事件/.test(msg)) {
        setEditConfig({
          tableId: nextTableId,
          notice: t('新来源项目表字段与原表不同，请确认下方分析变量列后运行 R 分析。', 'The selected table uses different columns. Confirm the variables below and run R.')
        });
      } else {
        onError(msg);
      }
    } finally {
      setBusy(false);
    }
  }

  async function triggerExport(fmtKey: string, endpointPath: string, filename: string) {
    setExportingFmt(fmtKey);
    try {
      await downloadFile(endpointPath, filename);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setExportingFmt(prev => (prev === fmtKey ? null : prev));
    }
  }

  async function materialize(which: 'summary' | 'derived') {
    setMatBusy(true);
    try {
      const res = await api<{ projectTable?: { id: string } }>(scope + '/analyses/' + a.id + '/materialize', 'POST', { which });
      await onRefresh();
      if (res.projectTable?.id) onTable(res.projectTable.id);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setMatBusy(false);
    }
  }

  return (
    <>
      <Head
        title={a.name}
        onRename={onRename}
        meta={
          <span className="head-meta-inline">
            <span>{t(`${state.project.name} · R 快照 #${(a.runId || a.id).slice(0, 8)}`, `${state.project.name} · R snapshot #${(a.runId || a.id).slice(0, 8)}`)}</span>
            {a.relPath && (
              <code className="explicit-path-pill" title={t('项目显式存储路径', 'Explicit project storage path')}>
                {a.relPath}
              </code>
            )}
            <TimeChip updated={a.updated} />
          </span>
        }
      >
        <label className="sync-toggle">
          <input type="checkbox" checked={!!a.autoSync} disabled={busy} onChange={e => void rerun({ autoSync: e.target.checked })} />
          <span>{t('自动随表同步', 'Auto-sync with the table')}</span>
        </label>
        <button type="button" className="button" disabled={busy || a.syncing || !state.tables.length} onClick={() => setEditConfig({ tableId: a.tableId })}>
          <SlidersHorizontal size={14} />{t('参数配置', 'Parameters')}
        </button>
        <button className="button primary" disabled={busy || a.syncing} onClick={() => void rerun({})}>
          <RefreshCw size={14} className={busy || a.syncing ? 'spin' : ''} />{t('立即重算', 'Re-run now')}
        </button>
      </Head>

      <div className="source-strip">
        <Link2 size={14} /><span>{t('来源项目表：', 'Source table: ')}</span>
        {state.tables.length > 0 ? (
          <select
            className="source-table-select"
            aria-label={t('来源项目表', 'Source table')}
            value={table ? table.id : a.tableId}
            disabled={busy || a.syncing}
            onChange={e => void switchSourceTable(e.target.value)}
          >
            {!table && a.tableId && (
              <option value={a.tableId}>{a.tableName || a.tableId} ({t('未找到', 'missing')})</option>
            )}
            {state.tables.map(tbl => (
              <option key={tbl.id} value={tbl.id}>{tbl.name}</option>
            ))}
          </select>
        ) : (
          <span>{a.tableName || a.tableId}</span>
        )}
        {table && (
          <button
            type="button"
            className="source-table-jump"
            title={t('打开当前来源项目表', 'Open current source table')}
            onClick={() => onTable(table.id)}
          >
            {t('查看表', 'Open table')} <ExternalLink size={11} />
          </button>
        )}
        <small>{t('｜ 纳入 N = ', ' | Included N = ')}{a.n} · {t('数据 v', 'data v')}{a.sourceVersion}</small>
        {a.filterSummary && <small>{t('｜ 筛选条件：', ' | Filter: ')}{filterSummaryLabel(a.filterSummary, lang)}</small>}
        <small className={a.stale ? 'stale-flag' : ''}>| {a.syncing ? t('R 重算中…', 'R running…') : a.stale ? t('⚠ 队列已变更 · 待重算', '⚠ Cohort changed · recalculation needed') : a.autoSync ? t('✓ 实时同步中', '✓ Live sync') : t('手动快照', 'Manual snapshot')}</small>
      </div>

      {(a.syncError || a.status === 'failed') && <div className="notice warning">{a.syncError || a.output}</div>}
      {tablesToReview.length > 0 && (
        <div className="notice warning" role="status">
          {t('已保留上一次落库的结果表。核对表内编辑后，可用当前 R 结果手动更新。',
            'The previous result tables were kept. Review any table edits before updating them with this R run.')}
        </div>
      )}
      {a.chart && (
        <FigureCanvas
          a={a}
          scope={scope}
          url={url}
          busy={busy}
          onApplyStyle={nextOptions => rerun({ figureOptions: nextOptions })}
          onOpenScript={() => setScript(true)}
        />
      )}

      {!!fields.length && (
        <div className="sheet-scroll result-scroll">
          <table className="result-table">
            <thead><tr>{fields.map(k => <th key={k}>{k}</th>)}</tr></thead>
            <tbody>{a.rows.map((r, i) => <tr key={i}>{fields.map(k => <td key={k}>{r[k] ?? ''}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}

      {a.pValue != null && <div className="source-strip"><strong>{t('组间统计检验 P = ', 'Between-group test P = ')}{a.pValue.toPrecision(4)}</strong></div>}

      <div className="analysis-actions">
        <button className="button primary" disabled={matBusy || a.syncing || !a.rows?.length} onClick={() => void materialize('summary')}>
          <Database size={14} />{a.precipitatedTables?.some(link => link.which === 'summary')
            ? t('以当前结果更新汇总表', 'Update summary from this run')
            : t('沉淀统计汇总表', 'Save summary table')}
        </button>
        {a.hasDerivedCsv && (
          <button className="button" disabled={matBusy || a.syncing} onClick={() => void materialize('derived')}>
            <Sparkles size={14} />{a.precipitatedTables?.some(link => link.which === 'derived')
              ? t('以当前结果更新派生明细表', 'Update derived table from this run')
              : t('沉淀模型派生明细表', 'Save model-derived table')}
          </button>
        )}
        <button
          type="button"
          className="button"
          disabled={busy || a.syncing || exportingFmt !== null}
          onClick={() => void triggerExport('cohort', scope + '/analyses/' + a.id + '/cohort.csv', (a.name || 'analysis') + '_cohort.csv')}
        >
          {t('下载数据快照 (CSV)', 'Download data snapshot (CSV)')}
        </button>
        <button
          type="button"
          className="button"
          disabled={busy || a.syncing || exportingFmt !== null}
          onClick={() => void triggerExport('summary', scope + '/analyses/' + a.id + '/summary.csv', (a.name || 'analysis') + '_summary.csv')}
        >
          {t('下载结果表 (CSV)', 'Download result table (CSV)')}
        </button>

        <div className="analysis-export-suite" role="group" aria-label={t('导出图表与统计工程', 'Export figure and project')}>
          <span className="export-suite-prefix">
            {exportingFmt && ['svg', 'png', 'pptx', 'ai', 'pzfx'].includes(exportingFmt)
              ? <LoaderCircle size={13} className="spin" />
              : <Download size={13} />}
            <span>{t('导出', 'Export')}</span>
          </span>
          {a.chart && (
            <button
              type="button"
              className="export-fmt-btn"
              disabled={busy || a.syncing || exportingFmt !== null}
              title={t('导出可缩放矢量图 (.svg)', 'Export vector figure (.svg)')}
              onClick={() => void triggerExport('svg', scope + '/analyses/' + a.id + '/figure.svg', (a.name || 'figure') + '.svg')}
            >
              SVG
            </button>
          )}
          {a.chart && (
            <button
              type="button"
              className="export-fmt-btn"
              disabled={busy || a.syncing || exportingFmt !== null}
              title={t('导出高清位图 (.png)', 'Export high-res PNG (.png)')}
              onClick={() => void triggerExport('png', scope + '/analyses/' + a.id + '/figure.png', (a.name || 'figure') + '.png')}
            >
              PNG
            </button>
          )}
          {a.chart && (
            <button
              type="button"
              className="export-fmt-btn"
              disabled={busy || a.syncing || exportingFmt !== null}
              title={t('导出原生可编辑矢量幻灯片 (.pptx)', 'Export editable vector PowerPoint (.pptx)')}
              onClick={() => void triggerExport('pptx', scope + '/analyses/' + a.id + '/figure.pptx', (a.name || 'figure') + '_vector.pptx')}
            >
              .pptx
            </button>
          )}
          {a.chart && (
            <button
              type="button"
              className="export-fmt-btn"
              disabled={busy || a.syncing || exportingFmt !== null}
              title={t('导出 Adobe Illustrator 矢量稿 (.ai)', 'Export Adobe Illustrator vector (.ai)')}
              onClick={() => void triggerExport('ai', scope + '/analyses/' + a.id + '/figure.ai', (a.name || 'figure') + '.ai')}
            >
              .ai
            </button>
          )}
          <button
            type="button"
            className="export-fmt-btn"
            disabled={busy || a.syncing || exportingFmt !== null}
            title={t('导出 GraphPad Prism 工程 (.pzfx)', 'Export GraphPad Prism project (.pzfx)')}
            onClick={() => void triggerExport('pzfx', scope + '/analyses/' + a.id + '/prism.pzfx', (a.name || 'analysis') + '.pzfx')}
          >
            Prism
          </button>
        </div>

        <button className="button" onClick={() => setScript(!script)}>{script ? t('收起 R 脚本', 'Hide R script') : t('查看 / 编辑 R 脚本', 'View / edit R script')}</button>
      </div>

      {!!(a.precipitatedTables?.length) && (
        <div className="source-strip">
          <Database size={14} /><span>{t('已反向沉淀至数据库：', 'Saved back to the database: ')}</span>
          {a.precipitatedTables.map(pt => (
            pt.tableId
              ? <button key={pt.sourceId} onClick={() => onTable(pt.tableId!)}>{pt.name} ({t(`${pt.rowCount} 行`, `${pt.rowCount} rows`)})</button>
              : <span key={pt.sourceId}>{pt.name}</span>
          ))}
        </div>
      )}

      {script && (
        <RCodeEditor
          key={a.updated}
          code={a.type === 'custom' ? (a.userCode ?? a.code) : a.code}
          autoSync={!!a.autoSync}
          onRun={(code, keepSync) => rerun({ code, autoSync: keepSync })}
        />
      )}

      {!!state.documents.length && (
        <div className="source-strip">
          <select value={doc} aria-label={t('目标文稿', 'Target manuscript')} onChange={e => setDoc(e.target.value)}>
            <option value="">{t('选择目标文稿', 'Select a manuscript')}</option>
            {state.documents.map(d => <option key={d.id} value={d.id}>{d.title}</option>)}
          </select>
          <button
            className="button primary"
            disabled={!doc || a.status !== 'complete' || a.stale}
            onClick={() => void api(scope + '/documents/' + doc + '/analysis', 'POST', { analysisId: a.id, expectedVersion: state.documents.find(d => d.id === doc)?.version }).then(onRefresh).catch(e => onError(e.message))}
          >
            <FileText size={14} />{t('链接图表与快照至文稿', 'Link figure & snapshot to manuscript')}
          </button>
        </div>
      )}

      {editConfig && (
        <NewAnalysis
          state={state}
          scope={scope}
          folderId={a.folderId || null}
          initial={a}
          initialTableId={editConfig.tableId}
          initialNotice={editConfig.notice}
          onClose={() => setEditConfig(null)}
          onError={onError}
          onCreated={async () => {
            setEditConfig(null);
            await onRefresh();
          }}
        />
      )}
    </>
  );
}

function sourceChain(sources: Source[], id: string) {
  const list: Source[] = [];
  let next = sources.find(s => s.id === id);
  while (next && !list.includes(next)) {
    list.push(next);
    const upId = next.parentId || next.lineageMeta?.parentSourceId || null;
    next = upId ? sources.find(s => s.id === upId) : undefined;
  }
  return list;
}
function under(folders: AssetFolder[], id: string | null | undefined, parent: string): boolean {
  while (id) { if (id === parent) return true; id = folders.find(f => f.id === id)?.parentId; }
  return false;
}
function Head({
  title,
  meta,
  preserveExtension = false,
  onRename,
  children
}: {
  title: string;
  meta?: ReactNode;
  preserveExtension?: boolean;
  onRename?: (nextName: string) => Promise<unknown> | void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <div className="asset-head">
      <div>
        {meta && <div className="asset-meta">{meta}</div>}
        <InlineEditableTitle
          value={title}
          hint={onRename ? t('慢速双击可重命名', 'Slow double-click to rename') : undefined}
          preserveExtension={preserveExtension}
          onRename={onRename}
        />
      </div>
      <div className="asset-actions">{children}</div>
    </div>
  );
}
function Empty({ label, children }: { label: string; children?: ReactNode }) {
  return <div className="asset-empty"><Folder size={25} /><p>{label}</p>{children}</div>;
}
function folderAncestorChain(folders: AssetFolder[], activeFolderId: string | null): AssetFolder[] {
  const chain: AssetFolder[] = [];
  const seen = new Set<string>();
  let cur = activeFolderId ? folders.find(f => f.id === activeFolderId) : undefined;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    chain.unshift(cur);
    cur = cur.parentId ? folders.find(f => f.id === cur!.parentId) : undefined;
  }
  return chain;
}
function ExplicitFolderTrail({
  rootRelPath,
  folders,
  activeFolderId,
  onPick
}: {
  rootRelPath?: string | null;
  folders: AssetFolder[];
  activeFolderId: string | null;
  onPick: (p: Pick) => void;
}) {
  const { t } = useI18n();
  const chain = folderAncestorChain(folders, activeFolderId);
  const rootLabel = rootRelPath || 'projects';
  return (
    <nav className="explicit-path-breadcrumb" aria-label={t('显式文件夹路径', 'Explicit folder path')}>
      <button
        type="button"
        className={'explicit-path-seg ' + (!activeFolderId ? 'current' : '')}
        title={t('返回当前项目该库根目录', 'Return to project library root folder')}
        onClick={() => onPick({ kind: 'overview' })}
      >
        {rootLabel}
      </button>
      {chain.map(f => {
        const isCurrent = f.id === activeFolderId;
        return (
          <span key={f.id} className="explicit-path-step">
            <span className="explicit-path-slash">/</span>
            <button
              type="button"
              className={'explicit-path-seg ' + (isCurrent ? 'current' : '')}
              onClick={() => onPick({ kind: 'folder', id: f.id })}
            >
              {f.name}
            </button>
          </span>
        );
      })}
    </nav>
  );
}
function AssetList({
  items, folders, activeFolderId, hierarchical = false, projectId, area, onPick, onDuplicate, onRename, onReveal, onQuote, menu
}: {
  items: Item[];
  folders?: AssetFolder[];
  activeFolderId?: string | null;
  hierarchical?: boolean;
  projectId?: string;
  area?: View;
  onPick: (p: Pick) => void;
  onDuplicate?: (item: Pick & { name: string }) => void;
  onRename?: (item: Pick & { name: string }, nextName: string) => Promise<unknown> | void;
  onReveal?: (item: Pick) => void;
  onQuote?: (node: DragNode) => void;
  menu?: MenuOp;
}) {
  const { t } = useI18n();
  if (hierarchical && folders) {
    const curId = activeFolderId || null;
    const curFolder = curId ? folders.find(f => f.id === curId) : undefined;
    const childFolders = folders.filter(f => (f.parentId || null) === curId);
    const directItems = items.filter(x => (x.folderId || null) === curId);
    const folderEntries: Item[] = childFolders.map(cf => {
      const subFolderCount = folders.filter(sub => sub.id !== cf.id && under(folders, sub.id, cf.id)).length;
      const subItemCount = items.filter(it => under(folders, it.folderId, cf.id)).length;
      const totalInside = subFolderCount + subItemCount;
      return {
        id: cf.id,
        name: cf.name,
        kind: 'folder',
        folderId: cf.parentId,
        relPath: cf.relPath,
        tag: t(`${totalInside} 项`, `${totalInside} items`),
        updated: cf.updated
      };
    });
    const combined = [...folderEntries, ...directItems];
    if (!combined.length && !curFolder) {
      return <Empty label={t('此文件夹暂无内容（可新建、导入或直接向本地项目目录放入任意文件）', 'This folder is empty (create, import, or drop files directly into the local project folder)')} />;
    }
    return (
      <div className="asset-index folder-directory-index">
        {curFolder && (
          <button
            type="button"
            className="directory-entry directory-up-entry"
            onClick={() => onPick(curFolder.parentId ? { kind: 'folder', id: curFolder.parentId } : { kind: 'overview' })}
          >
            <CornerLeftUp size={14} />
            <span>.. {t('返回上级文件夹', 'Up to parent folder')}</span>
            <small>{curFolder.parentId ? (folders.find(f => f.id === curFolder.parentId)?.name || '') : t('项目根目录', 'Root')}</small>
          </button>
        )}
        {combined.map(x => (
          <Entry
            key={`${x.kind}:${x.id}`}
            item={x}
            projectId={projectId}
            area={area}
            onPick={onPick}
            onDuplicate={onDuplicate}
            onRename={onRename}
            onReveal={onReveal}
            onQuote={onQuote}
            menu={menu}
          />
        ))}
        {!combined.length && (
          <Empty label={t('此子文件夹暂无文件', 'No files in this subfolder yet')} />
        )}
      </div>
    );
  }
  return items.length ? (
    <div className="asset-index">
      {items.map(x => <Entry key={x.id} item={x} projectId={projectId} area={area} onPick={onPick} onDuplicate={onDuplicate} onRename={onRename} onReveal={onReveal} onQuote={onQuote} menu={menu} />)}
    </div>
  ) : <Empty label={t('此目录暂无资产', 'No assets in this folder')} />;
}

export default function Workspace({ state, projects, scope, view, onView, onRefresh, onError, analysisJump, onAnalysisSelected, catalog, menu, onProject, onRelocateProject, assetJump, onAction, onQuote }: Props) {
  const { lang, t } = useI18n();
  const [picks, setPicks] = useState<Partial<Record<View, Pick>>>(() => {
    const firstTable = state.tables.find(t => t.id === 'demo-cohort') || state.tables[0];
    const firstDoc = state.documents[0];
    const saved: Partial<Record<View, Pick>> = {};
    if (window.clinSaberDesktop) {
      try {
        const last = JSON.parse(localStorage.getItem('clinsaber-picks:' + state.project.id) || '{}');
        for (const area of Object.keys(last) as View[]) {
          const item = last[area];
          if (catalog?.areas[area]?.some(group => group.id === state.project.id &&
            group.items.some(i => i.assetId === item.id && i.kind === item.kind))) saved[area] = item;
        }
      } catch { /* Ignore an invalid local preference. */ }
    }
    return {
      ...(firstTable ? { data: { kind: 'table', id: firstTable.id } } : {}),
      ...(firstDoc ? { document: { kind: 'document', id: firstDoc.id } } : {}),
      ...saved
    };
  });
  const [operation, setOperation] = useState<'folder' | 'document' | 'code_file' | 'bookmark' | 'paper' | 'analysis' | 'tool' | null>(null);
  const [sourceImport, setSourceImport] = useState<File | null>(null);
  const [visibility, setVisibility] = useState<'project_only' | 'public' | 'private'>('private');
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const [dirCollapsed, setDirCollapsed] = useState(false);
  const [browserPreview, setBrowserPreview] = useState<{ url: string; title: string; nonce: number } | null>(null);
  const sourceInput = useRef<HTMLInputElement>(null), docInput = useRef<HTMLInputElement>(null);

  const tab = view;
  const selected = picks[tab] || { kind: 'overview' };
  const [previewEntry, setPreviewEntry] = useState<CatalogItem | null>(null);
  const previewGroup = previewEntry?.area === tab && previewEntry.projectId !== state.project.id
    ? catalog?.areas[tab].find(group => group.id === previewEntry.projectId) : undefined;
  const preview = previewGroup?.items.find(item => item.kind === previewEntry?.kind && item.id === previewEntry.id);
  useEffect(() => { setPreviewEntry(null); }, [tab, state.project.id]);
  const [destinations, setDestinations] = useState<Partial<Record<View, string | null>>>({});
  const [compilerFileId, setCompilerFileId] = useState<string | null>(null);
  const [toolsHubTab, setToolsHubTab] = useState<'instruments' | 'pipelines' | 'toolpacks'>('instruments');
  const pptxStale = useStaleDelivery(onError);
  const folders = state.folders.filter(f => f.area === tab);
  const folderId = selected.kind === 'folder' ? selected.id || null : destinations[tab] || null;

  const pick = (next: Pick, area: View = tab) => {
    if (window.clinSaberDesktop) {
      localStorage.setItem('clinsaber-picks:' + state.project.id, JSON.stringify({ ...picks, [area]: next }));
    }
    setPreviewEntry(null);
    setPicks(p => ({ ...p, [area]: next }));
    setDirectoryOpen(false);
    if (next.kind === 'folder' || next.kind === 'overview') setDestinations(p => ({ ...p, [area]: next.id || null }));
  };

  useEffect(() => { if (analysisJump) pick({ kind: 'analysis', id: analysisJump }, 'analysis'); }, [analysisJump]);
  useEffect(() => { if (assetJump?.projectId === state.project.id) pick({ kind: assetJump.kind, id: assetJump.assetId }, assetJump.area); }, [assetJump]);

  const earliestHistory = useMemo(() => {
    const map = new Map<string, string>();
    for (const h of state.history || []) {
      if (!h.object_id || !h.created) continue;
      const cur = map.get(h.object_id);
      if (!cur || h.created < cur) map.set(h.object_id, h.created);
    }
    return map;
  }, [state.history]);

  const assetTimestamps = useMemo(() => {
    const out: Record<string, AssetTimeMeta> = {};
    for (const p of projects || []) {
      const earliestSess = p.sessions?.reduce<string | undefined>((acc, s) => (!acc || (s.created && s.created < acc) ? s.created : acc), undefined);
      out[`project:${p.id}`] = { updated: p.updated, created: earliestSess };
    }
    if (state.project.updated) {
      out[`project:${state.project.id}`] = {
        ...out[`project:${state.project.id}`],
        updated: state.project.updated,
        created: out[`project:${state.project.id}`]?.created || earliestHistory.get(state.project.id)
      };
    }
    for (const s of [...(catalog?.sources || []), ...state.sources]) {
      out[`source:${s.id}`] = {
        updated: s.updated || out[`source:${s.id}`]?.updated,
        created: s.lineageMeta?.precipitatedAt || earliestHistory.get(s.id) || out[`source:${s.id}`]?.created
      };
    }
    for (const p of state.literature) {
      out[`paper:${p.id}`] = { updated: p.updated, created: earliestHistory.get(p.id) };
    }
    const pid = state.project.id;
    for (const tbl of state.tables) {
      const meta: AssetTimeMeta = { updated: tbl.updated, created: tbl.lineageMeta?.precipitatedAt || earliestHistory.get(tbl.id) };
      out[`table:${pid}:${tbl.id}`] = meta;
    }
    for (const d of state.documents) {
      const meta: AssetTimeMeta = { updated: d.updated, created: earliestHistory.get(d.id) };
      out[`document:${pid}:${d.id}`] = meta;
    }
    for (const f of state.files) {
      const meta: AssetTimeMeta = { updated: f.updated || f.createdAt, created: f.createdAt || earliestHistory.get(f.id) };
      out[`file:${pid}:${f.id}`] = meta;
    }
    for (const a of state.analyses) {
      const meta: AssetTimeMeta = { updated: a.updated, created: earliestHistory.get(a.id) };
      out[`analysis:${pid}:${a.id}`] = meta;
    }
    for (const b of state.bookmarks) {
      const meta: AssetTimeMeta = { updated: b.updated, created: earliestHistory.get(b.id) };
      out[`bookmark:${pid}:${b.id}`] = meta;
    }
    for (const tl of state.tools) {
      if (tl.builtin) continue;
      const meta: AssetTimeMeta = { updated: tl.updated, created: earliestHistory.get(tl.id) };
      out[`tool:${pid}:${tl.id}`] = meta;
    }
    for (const fl of state.folders) {
      const meta: AssetTimeMeta = { updated: fl.updated, created: earliestHistory.get(fl.id) };
      out[`folder:${pid}:${fl.id}`] = meta;
    }
    return out;
  }, [projects, catalog?.sources, state, earliestHistory]);

  const projectPapers = state.literature.filter(p => state.paperLinks.some(l => l.paperId === p.id));
  const tools = state.tools.map(tool => ({ ...tool, builtin: Boolean(tool.builtin || tool.id.includes(':tool:')) }));
  const items: Item[] =
    tab === 'data'
      ? state.tables.map(t => ({ ...t, kind: 'table', folderId: t.collectionId, updated: t.updated, created: t.lineageMeta?.precipitatedAt || earliestHistory.get(t.id) }))
      : tab === 'literature'
        ? Array.from(new Map(state.paperLinks.map(l => [l.paperId + ':' + (l.folderId || ''), l])).values()).flatMap(l => {
            const paper = state.literature.find(p => p.id === l.paperId);
            return paper ? [{ id: paper.id, name: paper.title, kind: 'paper' as const, folderId: l.folderId, tag: String(paper.year || ''), updated: paper.updated, created: earliestHistory.get(paper.id) }] : [];
          })
        : tab === 'analysis'
          ? state.analyses.map(a => ({ ...a, kind: 'analysis', relPath: a.relPath, tag: a.syncing ? t('同步中', 'Syncing') : a.stale ? t('待更新', 'Stale') : `N=${a.n}`, updated: a.updated, created: earliestHistory.get(a.id) }))
          : tab === 'document'
            ? [
                ...state.documents.map(d => ({ id: d.id, name: d.title, folderId: d.folderId, relPath: d.relPath, kind: 'document' as const, tag: '原生', updated: d.updated, created: earliestHistory.get(d.id) })),
                ...state.files.map(f => ({ id: f.id, name: f.title, folderId: f.folderId, relPath: f.relPath, previewable: f.previewable, kind: 'file' as const, tag: f.format.toUpperCase(), updated: f.updated || f.createdAt, created: f.createdAt || earliestHistory.get(f.id) }))
              ]
            : tab === 'tools'
              ? tools.filter(tool => !tool.builtin).map(tool => ({ ...tool, kind: 'tool', tag: t('外部', 'External'), updated: tool.updated, created: earliestHistory.get(tool.id) }))
              : state.bookmarks.map(b => ({ ...b, kind: 'bookmark', updated: b.updated, created: earliestHistory.get(b.id) }));

  const selectedTable = state.tables.find(t => t.id === selected.id);
  const scopedTables =
    selected.kind === 'table' && selectedTable
      ? [selectedTable]
      : selected.kind === 'folder' && selected.id
        ? state.tables.filter(t => under(folders, t.collectionId, selected.id!))
        : selected.kind === 'overview'
          ? state.tables
          : [];
  const highlight = new Set(scopedTables.flatMap(t => sourceChain(state.sources, t.sourceId).map(s => s.id)));

  const source = state.sources.find(s => s.id === selected.id);
  const analysis = state.analyses.find(a => a.id === selected.id);
  const activeAnalysisId = view === 'analysis' && analysis && !preview ? analysis.id : null;
  useEffect(() => { onAnalysisSelected(activeAnalysisId); }, [activeAnalysisId, onAnalysisSelected]);
  const doc = state.documents.find(d => d.id === selected.id);
  const file = state.files.find(f => f.id === selected.id);
  const bookmark = state.bookmarks.find(b => b.id === selected.id);
  const tool = tools.find(t => t.id === selected.id);
  const builtInToolKey = tool?.builtin ? tool.toolKey : undefined;
  const folder = folders.find(f => f.id === folderId);
  const shownItems = items.filter(x => selected.kind === 'folder' ? under(folders, x.folderId, selected.id!) : true);
  const labels = {
    data: t('项目表格集', 'Project Tables'),
    literature: t('项目文献库', 'Project Literature'),
    analysis: t('项目统计分析', 'Statistical Analyses'),
    document: t('项目文稿库', 'Manuscripts & Files'),
    browser: t('学术浏览器', 'Research Browser'),
    tools: t('专科工具与插件', 'Specialist Tools & Plugins')
  };
  const rootName = labels[tab];

  const doWork = async (fn: () => Promise<unknown>) => { try { await fn(); await onRefresh(); } catch (e) { onError((e as Error).message); } };

  function revealFolderOrAsset(target: { kind: Kind; id?: string }, targetArea: View = tab) {
    const endpoint = target.kind === 'file' && target.id
      ? `${scope}/files/${encodeURIComponent(target.id)}/reveal`
      : target.kind === 'document' && target.id
        ? `${scope}/documents/${encodeURIComponent(target.id)}/reveal`
        : target.kind === 'analysis' && target.id
          ? `${scope}/analyses/${encodeURIComponent(target.id)}/reveal`
          : `${scope}/folders/reveal`;
    const payload = ['file', 'document', 'analysis'].includes(target.kind)
      ? {}
      : { area: targetArea, folderId: target.kind === 'folder' ? (target.id || null) : null };
    void api(endpoint, 'POST', payload).catch(err => onError((err as Error).message));
  }

  async function uploadDocument(f: File) {
    const query = new URLSearchParams({ name: f.name }); if (folderId) query.set('folder', folderId);
    // Same robust parsing as api(): an HTML/empty error body (proxy 502, restart) must not become "Unexpected token <".
    const result = await apiRequest<ProjectFile>(scope + '/files?' + query, { method: 'POST', body: f });
    if (!result?.id) throw new Error(t('上传未返回文件信息，请刷新后重试。', 'The upload did not return a file. Refresh and try again.'));
    pick({ kind: 'file', id: result.id });
  }

  function openAnalysis(id: string) { pick({ kind: 'analysis', id }, 'analysis'); onView('analysis'); }
  function openTable(id: string) { pick({ kind: 'table', id }, 'data'); onView('data'); }
  function openHtmlInBrowser(renderUrl: string, title: string) {
    setBrowserPreview({ url: renderUrl, title, nonce: Date.now() });
    onView('browser');
  }
  async function bookmarkHtmlInBrowser(renderUrl: string, title: string) {
    try {
      const bm = await api<Bookmark>(scope + '/bookmarks', 'POST', { name: `${title} ${t('(站内 HTML)', '(in-station HTML)')}`, url: renderUrl, folderId: null });
      await onRefresh();
      pick({ kind: 'bookmark', id: bm.id }, 'browser');
      setBrowserPreview({ url: renderUrl, title, nonce: Date.now() });
      onView('browser');
    } catch (e) {
      onError((e as Error).message);
    }
  }
  function jump(item: CatalogItem) {
    if (item.projectId === state.project.id) {
      pick({ kind: item.kind, id: item.assetId }, item.area);
      if (!item.builtin) setDestinations(p => ({ ...p, [item.area]: item.folderId }));
    } else if (item.area === 'tools') {
      onProject(item.projectId, item);
    } else {
      setPreviewEntry(item);
      setDirectoryOpen(false);
    }
  }
  function duplicateEntry(item: Pick & { name: string }, itemProjectId = state.project.id) {
    if (!item.id) return;
    void onAction({
      action: 'duplicate',
      kind: item.kind,
      id: item.id,
      projectId: item.kind === 'source' ? undefined : itemProjectId
    }).then(res => {
      const created = res as { id?: string; assetId?: string; kind?: string; area?: View; projectId?: string; name?: string; folderId?: string | null } | undefined;
      if (!created?.id) return;
      if (created.kind === 'source') {
        pick({ kind: 'source', id: created.id }, 'data');
      } else if (created.projectId && created.area && created.kind) {
        jump({
          id: created.id,
          assetId: created.assetId || created.id,
          name: created.name || item.name,
          kind: created.kind as CatalogItem['kind'],
          projectId: created.projectId,
          area: created.area,
          folderId: created.folderId || null
        });
      }
    }).catch(err => onError((err as Error).message));
  }
  function renameEntry(item: Pick & { name: string }, nextName: string, itemProjectId = state.project.id) {
    if (!item.id) return;
    return onAction({
      action: 'rename',
      kind: item.kind,
      id: item.id,
      projectId: item.kind === 'source' ? undefined : itemProjectId,
      name: nextName
    }).catch(err => onError((err as Error).message));
  }
  const renameActiveFolder = folder
    ? (nextName: string) => onAction({ action: 'rename', kind: 'folder', id: folder.id, projectId: state.project.id, name: nextName }).catch(err => onError((err as Error).message))
    : undefined;
  function importSource(type: 'project_only' | 'public' | 'private') { setVisibility(type); sourceInput.current?.click(); }
  const globalItems = catalog?.areas[tab].flatMap(g => g.items
    .filter(item => item.kind !== 'tool' || !item.builtin)
    .map(item => ({ item, project: g.name }))) || [];

  const staleCount = state.analyses.filter(a => a.stale).length;
  const [workspaceFullscreen, setWorkspaceFullscreen] = useState(false);
  const enteredBrowserFullscreenRef = useRef(false);

  function toggleWorkspaceFullscreen() {
    if (!workspaceFullscreen) {
      setWorkspaceFullscreen(true);
      if (typeof window !== 'undefined' && !window.document.fullscreenElement) {
        const req = window.document.documentElement.requestFullscreen;
        if (typeof req === 'function') {
          enteredBrowserFullscreenRef.current = true;
          void req.call(window.document.documentElement).catch(() => {
            enteredBrowserFullscreenRef.current = false;
          });
        }
      }
    } else {
      setWorkspaceFullscreen(false);
      if (typeof window !== 'undefined' && enteredBrowserFullscreenRef.current && window.document.fullscreenElement) {
        enteredBrowserFullscreenRef.current = false;
        void window.document.exitFullscreen?.().catch(() => {});
      } else {
        enteredBrowserFullscreenRef.current = false;
      }
    }
  }

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onFullscreenChange = () => {
      if (!window.document.fullscreenElement && enteredBrowserFullscreenRef.current) {
        enteredBrowserFullscreenRef.current = false;
        setWorkspaceFullscreen(false);
      }
    };
    const onWindowKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !workspaceFullscreen) return;
      if (ev.isComposing || ev.keyCode === 229) return;
      if (window.document.querySelector('.modal-backdrop, dialog[open], .context-menu, .citation-picker')) return;
      if (!window.document.fullscreenElement) {
        enteredBrowserFullscreenRef.current = false;
        setWorkspaceFullscreen(false);
      }
    };
    window.document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onWindowKeyDown);
    return () => {
      window.document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onWindowKeyDown);
    };
  }, [workspaceFullscreen]);

  const tabCounts: Record<View, number> = {
    data: state.tables.length,
    literature: projectPapers.length,
    analysis: state.analyses.length,
    document: state.documents.length + state.files.length,
    browser: state.bookmarks.length,
    tools: state.tools.length
  };

  return (
    <main className={'work-pane scoped-workspace' + (workspaceFullscreen ? ' is-workspace-fullscreen' : '')}>
      <div className="work-tabs">
        <button className="directory-toggle icon-button" aria-label={t('资产目录', 'Asset directory')} aria-expanded={directoryOpen} onClick={() => setDirectoryOpen(!directoryOpen)}><Folder size={16} /></button>
        {dirCollapsed && (
          <button
            type="button"
            className="reopen-pane-pill reopen-directory-pill desktop-dir-toggle"
            aria-expanded={false}
            title={t('展开当前库资产目录树', 'Expand asset directory tree')}
            onClick={() => setDirCollapsed(false)}
          >
            <FolderTree size={14} />
            <span>{t('目录', 'Files')}</span>
            <ChevronRight size={13} className="reopen-pill-chevron" />
          </button>
        )}
        {tabDefs.map(([id, zhLabel, enLabel, Icon]) => {
          const label = lang === 'en' ? enLabel : zhLabel;
          return (
            <button
              key={id}
              className={tab === id ? 'active' : ''}
              aria-current={tab === id ? 'page' : undefined}
              title={tabCounts[id] > 0 ? `${label} (${tabCounts[id]})` : label}
              onClick={() => { onView(id); setDirectoryOpen(false); }}
            >
              <Icon size={14} />
              <span>{label}</span>
              {id === 'analysis' && staleCount > 0 && <span className="tiny-dot amber" title={`${staleCount} ${t('项统计待重算', 'stale analyses')}`} />}
            </button>
          );
        })}
        <div className="work-tabs-actions">
          <button className="tab-refresh icon-button" aria-label={t('刷新资产', 'Refresh')} title={t('刷新资产', 'Refresh')} onClick={() => void onRefresh()}><RefreshCw size={15} /></button>
          <button
            type="button"
            className={'tab-fullscreen-btn icon-button' + (workspaceFullscreen ? ' active' : '')}
            aria-pressed={workspaceFullscreen}
            aria-label={workspaceFullscreen ? t('退出全屏', 'Exit Fullscreen') : t('全屏工作区', 'Fullscreen Workspace')}
            title={
              workspaceFullscreen
                ? t('退出全屏工作区（按 Esc 可退出）', 'Exit fullscreen workspace (press Esc to exit)')
                : t('全屏展开当前工作区（适用全部六库与文件预览，按 Esc 可退出）', 'Fullscreen current workspace across all libraries & previews (press Esc to exit)')
            }
            onClick={toggleWorkspaceFullscreen}
          >
            {workspaceFullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        </div>
      </div>

      <div className={'workspace-columns ' + (dirCollapsed ? 'dir-collapsed' : '')}>
        <Directory
          tab={tab}
          catalog={catalog}
          projectId={state.project.id}
          open={directoryOpen}
          selected={selected}
          preview={preview}
          highlight={highlight}
          menu={menu}
          timestamps={assetTimestamps}
          onPick={pick}
          onJump={jump}
          onProject={onProject}
          onRelocateProject={onRelocateProject}
          onAction={onAction}
          onQuote={onQuote}
          onError={onError}
          onImport={importSource}
          onAddPaper={() => { pick({ kind: 'papers' }); setOperation('paper'); }}
          onFolder={() => setOperation('folder')}
          onCollapse={() => setDirCollapsed(true)}
          onCreatePrimary={
            tab === 'document' ? () => setOperation('document')
              : tab === 'analysis' ? () => setOperation('analysis')
                : tab === 'browser' ? () => setOperation('bookmark')
                  : tab === 'tools' ? () => setOperation('tool')
                    : undefined
          }
        />
        {!dirCollapsed && <PaneResizeHandle pane="directory" label={t('调整资产目录宽度', 'Resize asset directory')} />}

        {preview && previewGroup && (
          <CrossProjectPreview
            key={`${preview.projectId}:${preview.kind}:${preview.id}:${preview.updated}`}
            item={preview}
            projectName={previewGroup.name}
            currentScope={scope}
            onClose={() => setPreviewEntry(null)}
            onError={onError}
          />
        )}
        {/* Keep local edits and the scroll position intact underneath a read-only preview. */}
        <section className="asset-content" hidden={!!preview} id={preview ? undefined : 'workspace-canvas'} aria-label={t('工作区内容', 'Workspace content')}>
          {selected.kind === 'all' ? (
            <>
              <Head title={tab === 'tools' ? t('项目工具总览', 'Project Tools Overview') : t('全部项目资产平铺总览', 'All project assets')} meta={tab === 'tools' ? undefined : catalog?.labels[tab]} />
              <div className="asset-index global-index">
                {globalItems.map(({ item, project }) => {
                  const Icon = icons[item.kind];
                  const foreign = tab !== 'tools' && item.projectId !== state.project.id;
                  const canDup = !foreign && !item.builtin && item.kind !== 'paper';
                  const itemTimeMeta = item.updated || item.created ? item
                    : assetTimestamps[`${item.kind}:${item.projectId}:${item.assetId}`]
                      || assetTimestamps[`${item.kind}:${item.assetId}`];
                  const itemTimeText = formatCompactTime(itemTimeMeta?.updated || itemTimeMeta?.created, lang);
                  const itemTimeTip = formatTimeTooltip(itemTimeMeta, lang);
                  return (
                    <button
                      key={item.id}
                      draggable={false}
                      className="directory-entry"
                      onClick={() => jump(item)}
                      title={[`${item.name} · ${project}`, itemTimeTip].filter(Boolean).join('\n')}
                      data-clinsaber-drag={foreign ? undefined : ''}
                      onPointerDown={foreign ? undefined : e => beginDrag(e, item)}
                      onContextMenu={e => menu(e, [
                        { label: t('打开资产', 'Open asset'), run: () => jump(item) },
                        ...(canDup ? [{ label: t('创建副本', 'Duplicate'), icon: menuIcons.duplicate, run: () => duplicateEntry({ kind: item.kind, id: item.id, name: item.name }, item.projectId) }] : []),
                        ...(foreign ? [] : [{ label: t('引用到助手', 'Quote to assistant'), icon: menuIcons.quote, run: () => onQuote(item) }])
                      ])}
                    >
                      <Icon size={15} />
                      <span>{item.kind === 'tool' ? toolDisplayName(item, t) : item.name}</span>
                      <small>{project}</small>
                      {itemTimeText && <time className="entry-time" dateTime={itemTimeMeta?.updated || itemTimeMeta?.created || undefined}>{itemTimeText}</time>}
                    </button>
                  );
                })}
                {!globalItems.length && <Empty label={tab === 'tools' ? t('暂无项目专属工具', 'No project-specific tools yet') : t('暂无项目资产', 'No project assets yet')} />}
              </div>
            </>
          ) : (
            <>
              {tab === 'data' && (selected.kind === 'table' || selected.kind === 'source') && (
                <DataSheet
                  key={selected.kind + selected.id}
                  scope={scope}
                  selected={selected}
                  source={source}
                  table={selectedTable}
                  state={state}
                  onRefresh={onRefresh}
                  onAction={onAction}
                  onError={onError}
                  onPick={pick}
                  onView={onView}
                  onAnalysis={() => { onView('analysis'); setOperation('analysis'); }}
                  onOpenAnalysis={openAnalysis}
                  defaultCollection={destinations.data || null}
                />
              )}
              {tab === 'data' && selected.kind === 'sources' && (
                <>
                  <Head
                    title={t('共享多维数据库总览', 'Shared Multi-dimensional Databases')}
                    meta={t('跨项目共享原始主库（各项目的筛选子集、清洗中间表与统计派生表均沉淀于下方项目表格集）', 'Cross-project root databases (filtered subsets, cleaned & derived tables live under Project Tables below)')}
                  >
                    <button className="button" onClick={() => importSource('public')}><Globe size={14} />{t('导入公共库', 'Import Public')}</button>
                    <button className="button primary" onClick={() => importSource('private')}><Upload size={15} />{t('导入私有库', 'Import Private')}</button>
                  </Head>
                  <AssetList
                    items={(catalog?.sources || []).map(s => ({
                      ...s,
                      kind: 'source',
                      updated: s.updated,
                      created: s.lineageMeta?.precipitatedAt,
                      tag: s.visibility === 'public'
                        ? t('公共主库', 'Public DB')
                        : `${t('私有主库', 'Private DB')}${s.privacyMode === 'schema_only' ? t('·脱敏', '·Safe') : ''}`
                    }))}
                    projectId={state.project.id}
                    area="data"
                    onPick={pick}
                    onDuplicate={duplicateEntry}
                    onRename={renameEntry}
                    onQuote={onQuote}
                    menu={menu}
                  />
                </>
              )}
              {tab === 'data' && ['overview', 'folder'].includes(selected.kind) && (
                <>
                  <Head
                    title={folder?.name || rootName}
                    onRename={renameActiveFolder}
                    meta={<span className="head-meta-inline"><span>{state.project.name}</span><TimeChip updated={folder?.updated || state.project.updated} /></span>}
                  >
                    <button className="button" onClick={() => pick({ kind: 'sources' })}><Link2 size={15} />{t('从数据库引入', 'Link Source')}</button>
                    <button className="button primary" onClick={() => importSource('project_only')}><Upload size={15} />{t('上传表格 (.xlsx/CSV)', 'Import (.xlsx/CSV)')}</button>
                  </Head>
                  <AssetList items={shownItems} projectId={state.project.id} area={tab} onPick={pick} onDuplicate={duplicateEntry} onRename={renameEntry} onQuote={onQuote} menu={menu} />
                </>
              )}

              {tab === 'literature' && (
                <Literature
                  key={selected.kind + selected.id}
                  state={state}
                  scope={scope}
                  projectPapers={projectPapers}
                  selected={selected}
                  folderId={folderId}
                  title={folder?.name || rootName}
                  onRefresh={onRefresh}
                  onError={onError}
                  onPick={pick}
                  onAdd={() => setOperation('paper')}
                  onRenameFolder={renameActiveFolder}
                  onRenamePaper={(paperId, nextTitle) => onAction({ action: 'rename', kind: 'shared-paper', id: paperId, name: nextTitle }).catch(err => onError((err as Error).message))}
                  onQuote={onQuote}
                  menu={menu}
                />
              )}

              {tab === 'analysis' && (
                analysis ? (
                  <AnalysisDetail
                    a={analysis}
                    state={state}
                    scope={scope}
                    onTable={openTable}
                    onRename={next => onAction({ action: 'rename', kind: 'analysis', id: analysis.id, projectId: state.project.id, name: next }).catch(err => onError((err as Error).message))}
                    onRefresh={onRefresh}
                    onError={onError}
                  />
                ) : (
                  <>
                    <Head
                      title={folder?.name || rootName}
                      onRename={renameActiveFolder}
                      meta={
                        <span className="head-meta-inline">
                          <ExplicitFolderTrail
                            rootRelPath={state.project.analysesRelPath}
                            folders={folders}
                            activeFolderId={selected.kind === 'folder' ? (selected.id || null) : null}
                            onPick={pick}
                          />
                          <TimeChip updated={folder?.updated || state.project.updated} />
                        </span>
                      }
                    >
                      <button className="button" onClick={() => revealFolderOrAsset(selected.kind === 'folder' ? selected : { kind: 'overview' }, 'analysis')}>
                        <FolderOpen size={15} />{t('打开本地目录', 'Open Folder')}
                      </button>
                      <button className="button primary" disabled={!state.tables.length} onClick={() => setOperation('analysis')}><Plus size={15} />{t('新建 R 统计', 'New R Analysis')}</button>
                    </Head>
                    <AssetList
                      items={items}
                      folders={folders}
                      activeFolderId={selected.kind === 'folder' ? (selected.id || null) : null}
                      hierarchical={true}
                      projectId={state.project.id}
                      area={tab}
                      onPick={pick}
                      onDuplicate={duplicateEntry}
                      onRename={renameEntry}
                      onReveal={it => revealFolderOrAsset(it, 'analysis')}
                      onQuote={onQuote}
                      menu={menu}
                    />
                  </>
                )
              )}

              {tab === 'document' && (
                doc ? (
                  <Suspense fallback={<div className="asset-empty panda-wait-box" role="status"><ClinSaberPandaCompanion animated className="panda-loading-mark" /><span>{t('正在载入文稿编辑器…', 'Loading manuscript editor…')}</span></div>}>
                    <DocumentPanel
                      key={doc.id}
                      document={doc}
                      workspaceFullscreen={workspaceFullscreen}
                      scope={scope}
                      modelConfigured={Boolean(state.settings.configured || state.settings.translation?.usingDedicated)}
                      translationModelLabel={state.settings.translation?.effectiveModel || state.settings.model || ''}
                      usingDedicatedTranslation={Boolean(state.settings.translation?.usingDedicated)}
                      guided={(state.policy?.autonomyMode ?? (state.policy?.checkpointMode ? 'copilot' : 'guided')) === 'guided'}
                      papers={projectPapers}
                      analyses={state.analyses}
                      onViewAnalysis={openAnalysis}
                      onViewTable={openTable}
                      onOpenFile={fid => pick({ kind: 'file', id: fid }, 'document')}
                      onOpenInBrowser={openHtmlInBrowser}
                      onRename={next => onAction({ action: 'rename', kind: 'document', id: doc.id, projectId: state.project.id, name: next }).catch(err => onError((err as Error).message))}
                      onRefresh={onRefresh}
                      onError={onError}
                    />
                  </Suspense>
                ) : file ? (
                  <FilePreview
                    key={file.id}
                    file={file}
                    url={'/api' + scope + '/files/' + file.id}
                    scope={scope}
                    onOpenInBrowser={openHtmlInBrowser}
                    onBookmarkInBrowser={bookmarkHtmlInBrowser}
                    onOpenDocument={docId => pick({ kind: 'document', id: docId }, 'document')}
                    onOpenInCompiler={fid => {
                      setCompilerFileId(fid);
                      pick({ kind: 'tool', id: `${state.project.id}:tool:compiler` }, 'tools');
                      onView('tools');
                    }}
                    onRename={next => onAction({ action: 'rename', kind: 'file', id: file.id, projectId: state.project.id, name: next }).catch(err => onError((err as Error).message))}
                    onRefresh={onRefresh}
                    onError={onError}
                  />
                ) : (
                  <>
                    <Head
                      title={folder?.name || rootName}
                      onRename={renameActiveFolder}
                      meta={
                        <span className="head-meta-inline">
                          <ExplicitFolderTrail
                            rootRelPath={state.project.documentsRelPath}
                            folders={folders}
                            activeFolderId={selected.kind === 'folder' ? (selected.id || null) : null}
                            onPick={pick}
                          />
                          <span>{t('· 文件夹内全量文件索引（含原生 .csmd 与未支持预览格式）', '· All folder files indexed (including native .csmd & non-previewable formats)')}</span>
                          <TimeChip updated={folder?.updated || state.project.updated} />
                        </span>
                      }
                    >
                      <button className="button" onClick={() => revealFolderOrAsset(selected.kind === 'folder' ? selected : { kind: 'overview' }, 'document')}>
                        <FolderOpen size={15} />{t('打开本地目录', 'Open Folder')}
                      </button>
                      <button className="button" onClick={() => void doWork(() => api(scope + '/documents/harvest', 'POST', {}))}><Database size={15} />{t('提取表与DOI入库', 'Harvest Tables & DOIs')}</button>
                      <button className="button" onClick={() => docInput.current?.click()}><Upload size={15} />{t('导入本地文件', 'Import File')}</button>
                      <button className="button primary" onClick={() => setOperation('document')}><Plus size={15} />{t('新建文稿', 'New Document')}</button>
                    </Head>
                    <AssetList
                      items={items}
                      folders={folders}
                      activeFolderId={selected.kind === 'folder' ? (selected.id || null) : null}
                      hierarchical={true}
                      projectId={state.project.id}
                      area={tab}
                      onPick={pick}
                      onDuplicate={duplicateEntry}
                      onRename={renameEntry}
                      onReveal={it => revealFolderOrAsset(it, 'document')}
                      onQuote={onQuote}
                      menu={menu}
                    />
                  </>
                )
              )}

              {tab === 'browser' && (
                <>
                  <Head
                    title={bookmark ? bookmark.name : (folder?.name || t('医学研究浏览器', 'Research Browser'))}
                    onRename={
                      bookmark
                        ? next => onAction({ action: 'rename', kind: 'bookmark', id: bookmark.id, projectId: state.project.id, name: next }).catch(err => onError((err as Error).message))
                        : renameActiveFolder
                    }
                    meta={
                      <span className="head-meta-inline">
                        <span>{t(`${state.project.name} · 支持网址、站内 HTML 渲染、DOI/PMID、NCT 与网页表格落库`, `${state.project.name} · Web, HTML Render, DOI/PMID, NCT & Web Table Extraction`)}</span>
                        <TimeChip updated={bookmark?.updated || folder?.updated || state.project.updated} />
                      </span>
                    }
                  />
                  <ResearchBrowser
                    scope={scope}
                    folderId={folderId}
                    initialBookmark={bookmark}
                    externalPreview={browserPreview}
                    bookmarks={state.bookmarks}
                    onRefresh={onRefresh}
                    onOpenDocument={docId => { pick({ kind: 'document', id: docId }, 'document'); onView('document'); }}
                    onOpenTable={openTable}
                    onError={onError}
                  />
                </>
              )}

              {tab === 'tools' && (
                tool ? (
                  <>
                    <Head
                      title={toolDisplayName(tool, t)}
                      onRename={!tool.builtin ? next => onAction({ action: 'rename', kind: 'tool', id: tool.id, projectId: state.project.id, name: next }).catch(err => onError((err as Error).message)) : undefined}
                      meta={
                        <span className="head-meta-inline">
                          <span>{`${state.project.name} · ${tool.builtin ? t('内置工具', 'Built-in tool') : t('外部工具', 'External tool')}`}</span>
                          {!tool.builtin && <TimeChip updated={tool.updated} />}
                        </span>
                      }
                    >
                      {safeUrl(tool.url) && <a className="button primary" href={safeUrl(tool.url)} target="_blank" rel="noreferrer"><ExternalLink size={15} />{t('打开外部台', 'Open External')}</a>}
                      {builtInToolKey === 'r' && <button className="button" onClick={() => onView('analysis')}>{t('前往统计图表库', 'Open Statistics Library')}</button>}
                      {builtInToolKey === 'compiler' && <button className="button" onClick={() => onView('document')}>{t('前往文稿库', 'Open Manuscript Library')}</button>}
                    </Head>
                    <div className="bookmark-url">{toolDisplayDescription(tool, t)}</div>
                    {builtInToolKey === 'r' && (
                      <RStudioBench
                        scope={scope}
                        tables={state.tables}
                        onOpenAnalysis={openAnalysis}
                        onOpenTable={openTable}
                        onRefresh={onRefresh}
                        onError={onError}
                      />
                    )}
                    {builtInToolKey === 'compiler' && (
                      <CodeCompilerBench
                        scope={scope}
                        files={state.files}
                        initialFileId={compilerFileId}
                        onOpenInBrowser={openHtmlInBrowser}
                        onBookmarkInBrowser={bookmarkHtmlInBrowser}
                        onRefresh={onRefresh}
                        onError={onError}
                      />
                    )}
                    {builtInToolKey === 'verifier' && (
                      <ExplicitEvidenceVerifierBench
                        scope={scope}
                        tables={state.tables}
                        onJumpPaper={paperId => { pick({ kind: 'paper', id: paperId }, 'literature'); onView('literature'); }}
                        onOpenTable={openTable}
                        onRefresh={onRefresh}
                        onError={onError}
                      />
                    )}
                    {builtInToolKey === 'dicom' && (
                      <DicomImagingReaderBench
                        key={state.project.id}
                        scope={scope}
                        onOpenTable={openTable}
                        onRefresh={onRefresh}
                        onError={onError}
                        childrenCalculator={<LesionMeasurementCalculator key={state.project.id} />}
                      />
                    )}
                    {builtInToolKey === 'wsi' && (
                      <DigitalPathologyWsiReaderBench
                        key={state.project.id}
                        scope={scope}
                        onOpenTable={openTable}
                        onRefresh={onRefresh}
                        onError={onError}
                      />
                    )}
                    {builtInToolKey === 'igv' && (
                      <IgvGenomicsReaderBench
                        key={state.project.id}
                        scope={scope}
                        onOpenTable={openTable}
                        onRefresh={onRefresh}
                        onError={onError}
                      />
                    )}
                    {!tool.builtin && tool.packId && state.toolPacks?.some(p => p.id === tool.packId) && (
                      <DeclarativeToolPackBench
                        key={tool.id}
                        scope={scope}
                        pack={state.toolPacks.find(p => p.id === tool.packId)!}
                        onOpenTable={openTable}
                        onRefresh={onRefresh}
                        onError={onError}
                      />
                    )}
                  </>
                ) : (
                  <>
                    <Head
                      title={folder?.name || rootName}
                      onRename={renameActiveFolder}
                      meta={
                        <span className="head-meta-inline">
                          <span>{t(`${state.project.name} · 专科工作台与开放生态`, `${state.project.name} · Specialist Workstations & Ecosystem`)}</span>
                          <TimeChip updated={folder?.updated || state.project.updated} />
                        </span>
                      }
                    >
                      <div className="med-seg-group">
                        <button
                          type="button"
                          className={'med-seg-btn ' + (toolsHubTab === 'instruments' ? 'active' : '')}
                          onClick={() => setToolsHubTab('instruments')}
                        >
                          {t('专科仪器台 (6)', 'Workstations (6)')}
                        </button>
                        <button
                          type="button"
                          className={'med-seg-btn ' + (toolsHubTab === 'pipelines' ? 'active' : '')}
                          onClick={() => setToolsHubTab('pipelines')}
                        >
                          {t('六库流水线插件', 'Six-Library Pipelines')}
                        </button>
                        <button
                          type="button"
                          className={'med-seg-btn ' + (toolsHubTab === 'toolpacks' ? 'active' : '')}
                          onClick={() => setToolsHubTab('toolpacks')}
                        >
                          {t('开放工具包架 (tool-packs/)', 'Open Tool-Packs')}
                        </button>
                      </div>
                    </Head>

                    {toolsHubTab === 'instruments' && (
                      <>
                        <div className="med-instrument-deck">
                          {(['wsi', 'dicom', 'igv', 'verifier', 'r', 'compiler'] as const)
                            .map(k => tools.find(x => x.builtin && x.toolKey === k))
                            .filter((x): x is NonNullable<typeof x> => Boolean(x))
                            .map(inst => {
                              const specBadge = inst.toolKey === 'wsi'
                                ? '.tar · .svs · .ndpi · H-Score'
                                : inst.toolKey === 'dicom'
                                  ? '.dcm Part 10 · WW/WL · RANO'
                                  : inst.toolKey === 'igv'
                                    ? '.vcf · .seg · .maf · GRCh38'
                                    : inst.toolKey === 'verifier'
                                      ? 'JSON Rule Packs · 4 Specialties'
                                      : inst.toolKey === 'r'
                                        ? 'Portable R 4.6.2 · Vector SVG'
                                        : 'HTML · Markdown · Live Sandbox';
                              return (
                                <button
                                  key={inst.id}
                                  type="button"
                                  className="med-instrument-tile"
                                  onClick={() => pick({ kind: 'tool', id: inst.id }, 'tools')}
                                >
                                  <div className="med-tile-head">
                                    <strong>{toolDisplayName(inst, t)}</strong>
                                    <span className="med-tile-spec">{specBadge}</span>
                                  </div>
                                  <p>{toolDisplayDescription(inst, t)}</p>
                                  <span className="med-tile-cta">{t('进入工作台 →', 'Launch Workstation →')}</span>
                                </button>
                              );
                            })}
                        </div>
                        {(shownItems.length > 0 || selected.kind === 'folder') && (
                          <AssetList items={shownItems} projectId={state.project.id} area={tab} onPick={pick} onDuplicate={duplicateEntry} onRename={renameEntry} onQuote={onQuote} menu={menu} />
                        )}
                      </>
                    )}

                    {toolsHubTab === 'pipelines' && (
                      <SixLibraryPluginHub
                        scope={scope}
                        tables={state.tables}
                        sixLib={state.sixLib}
                        plugins={state.plugins}
                        onView={onView}
                        onOpenTable={openTable}
                        onOpenAnalysis={openAnalysis}
                        onOpenDocument={docId => { pick({ kind: 'document', id: docId }, 'document'); onView('document'); }}
                        onRefresh={onRefresh}
                        onError={onError}
                      />
                    )}

                    {toolsHubTab === 'toolpacks' && (
                      <CommunityToolPackShelf
                        scope={scope}
                        toolPacks={state.toolPacks}
                        onOpenPack={pk => {
                          const matched = tools.find(x => x.toolKey === pk.toolKey || x.packId === pk.id);
                          if (matched) pick({ kind: 'tool', id: matched.id }, 'tools');
                        }}
                        onOpenTable={openTable}
                        onRefresh={onRefresh}
                        onError={onError}
                      />
                    )}
                  </>
                )
              )}
            </>
          )}
        </section>
      </div>

      <input ref={sourceInput} hidden type="file" accept=".xlsx,.csv,.tsv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" onChange={e => { const f = e.target.files?.[0]; if (f) setSourceImport(f); e.target.value = ''; }} />
      <input ref={docInput} hidden type="file" onChange={e => { const f = e.target.files?.[0]; if (f) void doWork(() => uploadDocument(f)); e.target.value = ''; }} />

      {sourceImport && (
        <SpreadsheetImportDialog
          file={sourceImport}
          scope={scope}
          projectId={state.project.id}
          projectName={state.project.name}
          defaultVisibility={visibility}
          defaultCollectionId={destinations.data || null}
          onClose={() => setSourceImport(null)}
          onError={onError}
          onImported={async res => {
            setSourceImport(null);
            await onRefresh();
            if (res.projectTable) {
              pick({ kind: 'table', id: res.projectTable.id }, 'data');
              onView('data');
            } else {
              pick({ kind: 'source', id: res.id }, 'data');
              onView('data');
            }
          }}
        />
      )}

      {operation === 'folder' && <SimpleForm title={tab === 'data' ? t('新建表格集', 'New Collection') : t('新建文件夹', 'New Folder')} fields={[{ name: 'name', label: t('名称', 'Name') }]} onClose={() => setOperation(null)} onError={onError} onSubmit={async b => { const f = await api<AssetFolder>(scope + '/folders', 'POST', { ...b, area: tab, parentId: folderId }); setOperation(null); pick({ kind: 'folder', id: f.id }); await onRefresh(); }} />}
      {operation === 'document' && (
        <SimpleForm
          title={t('新建文稿', 'New Document')}
          fields={[
            {
              name: 'docType',
              label: t('文稿类型', 'Document Type'),
              options: [
                ['native', t('原生研究文稿（站内活文稿 · 支持 1:1 双语同构、引文、Git 与统计血缘）', 'Native Research Manuscript (Live · 1:1 Bilingual, Citations, Git & Lineage)')],
                ['pptx', t('汇报幻灯片 (.pptx · 自动载入项目统计图与提纲，只读预览 / AI 可编辑)', 'Presentation Slides (.pptx · Cohort & Figures Deck, Read-Only / AI-Editable)')],
                ['html', t('HTML 网页源码 (.html · 代码原生可编辑 + 浏览器库浏览)', 'HTML Source Code (.html · Editable Code & Browser Preview)')],
                ['md', t('Markdown 文档 (.md · 代码原生可编辑 + 可视化排版)', 'Markdown (.md · Editable Source & Visual Reader)')],
                ['txt', t('纯文本 (.txt · 文本原生可编辑)', 'Plain Text (.txt · Editable Text)')]
              ]
            },
            {
              name: 'title',
              label: t('标题 / 文件名', 'Title'),
              placeholder: t('例如：胶质瘤术后随访队列研究初稿', 'e.g., Postoperative Glioma Cohort Study')
            }
          ]}
          onClose={() => setOperation(null)}
          onError={onError}
          onSubmit={async b => {
            const fmt = b.docType || 'native';
            if (fmt === 'native' || fmt === 'docx') {
              const d = await api<Manuscript>(scope + '/documents', 'POST', { title: b.title, folderId });
              setOperation(null);
              pick({ kind: 'document', id: d.id }, 'document');
              await onRefresh();
            } else if (fmt === 'pptx') {
              setOperation(null);
              await pptxStale.guard(async override => {
                const created = await api<ProjectFile>(scope + '/files/create', 'POST', {
                  title: b.title,
                  format: fmt,
                  folderId,
                  ...(override ?? {})
                });
                pick({ kind: 'file', id: created.id }, 'document');
                await onRefresh();
              });
            } else {
              const created = await api<ProjectFile>(scope + '/files/create', 'POST', { title: b.title, format: fmt, folderId });
              setOperation(null);
              pick({ kind: 'file', id: created.id }, 'document');
              await onRefresh();
            }
          }}
        />
      )}
      {operation === 'bookmark' && <SimpleForm title={t('收藏网页 / 在线数据库', 'Bookmark a page / online database')} fields={[{ name: 'name', label: t('名称', 'Name'), optional: true }, { name: 'url', label: t('网页地址', 'Web address'), placeholder: 'https://' }]} onClose={() => setOperation(null)} onError={onError} onSubmit={async b => { const bm = await api<Bookmark>(scope + '/bookmarks', 'POST', { ...b, folderId }); setOperation(null); pick({ kind: 'bookmark', id: bm.id }); await onRefresh(); }} />}
      {operation === 'tool' && <SimpleForm title={t('挂载外部工具', 'Mount External Tool')} fields={[{ name: 'name', label: t('工具名称', 'Tool Name') }, { name: 'url', label: t('工具网址', 'Tool URL'), placeholder: 'https://', optional: true }, { name: 'description', label: t('用途说明', 'Description'), optional: true }]} onClose={() => setOperation(null)} onError={onError} onSubmit={async b => { const item = await api<{ id: string }>(scope + '/tools', 'POST', { ...b, folderId }); setOperation(null); pick({ kind: 'tool', id: item.id }); await onRefresh(); }} />}
      {operation === 'paper' && <PaperDialog scope={scope} folderId={folderId} addToProject={selected.kind !== 'papers'} onClose={() => setOperation(null)} onAdded={p => { if (selected.kind !== 'papers') pick({ kind: 'paper', id: p.id }); void onRefresh(); }} onError={onError} />}
      {operation === 'analysis' && <NewAnalysis state={state} scope={scope} folderId={destinations.analysis || null} tableId={picks.data?.kind === 'table' ? picks.data.id : undefined} onClose={() => setOperation(null)} onError={onError} onCreated={async a => { setOperation(null); openAnalysis(a.id); await onRefresh(); }} />}
      {pptxStale.dialog}
    </main>
  );
}
