import type { JSONContent } from '@tiptap/react';
export type View = 'data' | 'literature' | 'analysis' | 'document' | 'browser' | 'tools';

export interface FilterRule {
  field: string;
  op: 'eq' | 'neq' | 'gte' | 'lte' | 'contains' | 'truthy' | 'falsy';
  value?: string | number | boolean;
}
export interface Filter {
  group: string;
  minAge: number;
  includedOnly: boolean;
  rules?: FilterRule[];
}
export interface AssetTimeMeta {
  updated?: string | null;
  created?: string | null;
}
export interface Project {
  id: string;
  name: string;
  description: string;
  filter: Filter;
  version: number;
  documentId: string | null;
  browserUrl: string;
  projectDir?: string | null;
  relPath?: string | null;
  analysesRelPath?: string | null;
  documentsRelPath?: string | null;
  updated?: string;
  deletedAt?: string | null;
}
export interface EvidenceClaim {
  id: string;
  statement: string;
  status: 'in_use' | 'exploratory';
  polarity: 'positive' | 'negative' | 'conditional';
  domain: string;
  condition?: string;
}
export interface Paper {
  id: string;
  title: string;
  authors: string;
  year: number | string;
  journal: string;
  volume?: string;
  issue?: string;
  pages?: string;
  doi: string;
  pmid?: string;
  url: string;
  abstract?: string;
  citeKey?: string;
  shortCite?: string;
  zoteroKey?: string;
  source?: string;
  status: 'pending' | 'included' | 'excluded';
  evidenceTier?: 'in_use' | 'exploratory';
  claims?: EvidenceClaim[];
  notes: string;
  tags: string;
  version: number;
  updated?: string;
  verified?: boolean;
}
export interface ZoteroStatus {
  available: boolean;
  dbPath: string | null;
  totalItems: number;
  error?: string;
  desktopInstalled?: boolean;
  desktopExecutable?: string | null;
  connectorOnline?: boolean;
  connectorEndpoint?: string;
  collections: { key: string; collectionId: number; name: string; pathName: string; itemCount: number }[];
}
export interface AnalysisLinkSnapshot {
  runId: string;
  sourceVersion: number;
  sourceFingerprint?: string;
  n: number;
  pValue?: number | null;
  filterSummary?: string;
  syncedAt?: string;
}
export type AutonomyMode = 'guided' | 'copilot' | 'manual';

export interface BilingualConfig {
  mode?: 'primary_secondary';
  enabled: boolean;
  primaryLang?: string;
  secondaryLang?: string;
  primaryLangPref?: string;
  secondaryLangPref?: string;
  secondaryMarkdown?: string;
  sourceLang: string;
  targetLang: string;
  journalStyle?: 'nature' | 'nejm' | 'clinical';
  sourceMarkdown: string;
  engine?: string;
  lastSyncedAt?: string;
  autoSync?: boolean;
  needsSync?: boolean;
}

export interface Manuscript {
  id: string;
  title: string;
  content: JSONContent;
  version: number;
  citationStyle?: 'vancouver' | 'author_year';
  bilingual?: BilingualConfig | null;
  analysisIds: string[];
  analysisLinks?: Record<string, AnalysisLinkSnapshot>;
  citationIds?: string[];
  sourceFileId?: string;
  sourceFileTitle?: string;
  relPath?: string | null;
  nativeFormat?: string;
  updated: string;
  folderId?: string | null;
}

export interface ProseLineageIssue {
  severity: 'error' | 'warning' | 'info';
  category: string;
  proseQuote: string;
  lineageTruth: string;
  suggestion: string;
}

export interface ProseLineageVerificationResult {
  checkedAt: string;
  verdict: 'CONSISTENT' | 'MISMATCH_FOUND' | 'STALE_LINEAGE' | 'NO_LINKED_LINEAGE';
  mode: 'llm_plus_lineage' | 'structural_lineage_only';
  model: string | null;
  checkedAnalysesCount: number;
  autoAnchorCount: number;
  privacyProtected?: boolean;
  summary: string;
  issues: ProseLineageIssue[];
}
export type DataStage = 'raw' | 'intermediate' | 'derived';
export interface LineageMeta {
  parentSourceId?: string | null;
  originArea?: View;
  originKind?: string;
  originId?: string;
  originName?: string;
  originRunId?: string;
  transform?: string;
  precipitatedAt?: string;
}

export type FigurePaletteId =
  | 'default'
  | 'nature'
  | 'nejm'
  | 'lancet'
  | 'jama'
  | 'blue_green'
  | 'monochrome'
  | 'okabe_ito'
  | 'clinsaber';

export type FigureAspectPreset = 'auto' | 'journal_4_3' | 'wide_16_9' | 'square_1_1' | 'tall_3_4';

export interface FigureOptions {
  language?: 'zh' | 'en';
  palette?: FigurePaletteId;
  customColors?: string[];
  title?: string;
  subtitle?: string;
  xLabel?: string;
  yLabel?: string;
  unit?: string;
  caption?: string;
  showAxes?: boolean;
  showXAxis?: boolean;
  showYAxis?: boolean;
  showGrid?: boolean;
  frameStyle?: 'l' | 'o' | 'n';
  showPoints?: boolean;
  showStats?: boolean;
  showCounts?: boolean;
  showCaption?: boolean;
  showLegend?: boolean;
  pointSize?: number;
  pointAlpha?: number;
  fillAlpha?: number;
  lineWidth?: number;
  fontScale?: number;
  yMin?: number | null;
  yMax?: number | null;
  aspectPreset?: FigureAspectPreset;
}

export interface FigureRegionBox {
  left: number;
  top: number;
  width: number;
  height: number;
  text?: string;
  visible?: boolean;
}

export interface FigureSeriesHotspot {
  index: number;
  label: string;
  count: number | null;
  color: string;
  positioned: boolean;
  box: { left: number; top: number; width: number; height: number };
}

export interface FigureLayoutMeta {
  fallback?: boolean;
  kind?: string;
  widthIn?: number;
  heightIn?: number;
  font?: string;
  subtitle?: string;
  plotBox?: { left: number; top: number; width: number; height: number };
  regions?: {
    title?: FigureRegionBox;
    yAxis?: FigureRegionBox;
    xAxis?: FigureRegionBox;
    caption?: FigureRegionBox;
  };
  series?: FigureSeriesHotspot[];
}

export interface Analysis {
  id: string;
  name: string;
  type: string;
  status: string;
  sourceVersion: number;
  sourceFingerprint?: string;
  filter: Filter;
  filterSummary?: string;
  n: number;
  code: string;
  userCode?: string;
  rows: Record<string, string | number | null>[];
  output: string;
  pValue: number | null;
  chart: boolean;
  hasDerivedCsv?: boolean;
  precipitatedTables?: {
    which: string;
    sourceId: string;
    tableId?: string | null;
    name: string;
    rowCount: number;
    at: string;
    runId?: string;
    syncIssue?: 'edited' | 'untracked' | 'unavailable';
  }[];
  stale: boolean;
  updated: string;
  tableId: string;
  tableName?: string;
  sourceId?: string;
  groupField?: string;
  timeField?: string;
  eventField?: string;
  fieldX?: string;
  fieldY?: string;
  figureOptions?: FigureOptions;
  folderId?: string | null;
  relPath?: string | null;
  runId?: string;
  autoSync?: boolean;
  syncing?: boolean;
  syncError?: string;
}
export interface Change {
  id: string;
  kind: string;
  object_id: string;
  actor: string;
  summary: string;
  project_id?: string | null;
  created: string;
}
export interface SavedModelProfile {
  id: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  configured: boolean;
  wireApi: 'responses' | 'chat_completions';
  reasoningEffort: string;
  storeResponses: boolean;
  requiresApiKey: boolean;
  hasHeaders: boolean;
  headerNames: string[];
  allowInsecureHttp: boolean;
  connectionStatus: 'untested' | 'connected' | 'failed';
  connectionError: string;
  active: boolean;
  translationActive?: boolean;
}
export interface TranslationProviderSettings {
  enabled: boolean;
  usingDedicated: boolean;
  effectiveModel: string;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  configured: boolean;
  wireApi: 'responses' | 'chat_completions';
  reasoningEffort: string;
  storeResponses: boolean;
  requiresApiKey: boolean;
  hasHeaders: boolean;
  headerNames: string[];
  allowInsecureHttp: boolean;
  connectionStatus: 'untested' | 'connected' | 'failed';
  connectionError: string;
}
export interface LocalMtModelCompatibility {
  alreadyInstalled: boolean;
  installedTag: string | null;
  canDeploy: boolean;
  tier: 'optimal_gpu' | 'compatible_cpu' | 'blocked';
  executionMode: string;
  reasonZh: string;
  reasonEn: string;
}
export interface LocalMtCatalogItem {
  id: string;
  tag: string;
  nameZh: string;
  nameEn: string;
  paramsLabel: string;
  diskGB: number;
  minVramGB: number;
  minRamGB: number;
  minFreeRamGB: number;
  sourceLabelZh: string;
  sourceLabelEn: string;
  descZh: string;
  descEn: string;
  compatibility: LocalMtModelCompatibility;
}
export interface LocalMtEnvironmentReport {
  checkedAt: string;
  platform: string;
  arch: string;
  cpu: { model: string; cores: number };
  memory: { totalGB: number; freeGB: number };
  gpu: {
    detected: boolean;
    accelerated: boolean;
    vendor: string;
    name: string;
    vramTotalGB: number;
    vramFreeGB: number;
    driver: string;
    unifiedMemory: boolean;
    count: number;
  };
  disk: { path: string; freeGB: number; totalGB: number };
  runtime: {
    engine: string;
    installed: boolean;
    binaryPath: string;
    version: string;
    serviceRunning: boolean;
    apiBaseUrl: string;
    downloadUrl: string;
  };
  installedModels: { name: string; sizeGB: number | null; modifiedAt: string; source: string }[];
  overallReady: boolean;
  recommendedTag: string | null;
  catalog: LocalMtCatalogItem[];
  activeDeployment: {
    tag: string;
    stage: string;
    percent: number;
    detailZh: string;
    detailEn: string;
  } | null;
}
export interface Settings {
  baseUrl: string;
  model: string;
  hasKey: boolean;
  configured: boolean;
  wireApi: 'responses' | 'chat_completions';
  reasoningEffort: string;
  storeResponses: boolean;
  requiresApiKey: boolean;
  hasHeaders: boolean;
  headerNames: string[];
  allowInsecureHttp: boolean;
  connectionStatus: 'untested' | 'connected' | 'failed';
  connectionError: string;
  profiles?: SavedModelProfile[];
  translation?: TranslationProviderSettings;
}
export interface ChatSession {
  session_id: string;
  project_id: string;
  title: string;
  created: string;
  updated: string;
}
export interface ProjectSummary extends Project {
  sessions: ChatSession[];
}
export interface Source {
  id: string;
  name: string;
  parentId: string | null;
  rowIds: number[] | null;
  tableId: number | null;
  stage?: DataStage;
  projectScoped?: boolean;
  ownerProjectId?: string | null;
  lineageMeta?: LineageMeta | null;
  visibility: 'private' | 'public';
  readOnly?: boolean;
  privacyMode?: 'schema_only' | 'full';
  sourceUrl?: string;
  updated?: string;
}
export interface ProjectTable {
  id: string;
  name: string;
  sourceId: string;
  collectionId: string | null;
  filter: Filter;
  columns?: string[] | null;
  stage?: DataStage;
  lineageMeta?: LineageMeta | null;
  version: number;
  rowIds: number[] | null;
  updated?: string;
}
export interface AssetFolder {
  id: string;
  name: string;
  area: View;
  parentId: string | null;
  isRoot?: boolean;
  relPath?: string | null;
  diskDiscovered?: boolean;
  updated?: string;
}
export interface PaperLink {
  id: string;
  paperId: string;
  folderId: string | null;
  updated?: string;
}
export type EdgeRelationType = 'supports' | 'refutes' | 'supersedes' | 'conditional_on' | 'related';
export interface PaperEdge {
  id: string;
  fromId: string;
  toId: string;
  type?: EdgeRelationType;
  note?: string;
  status?: 'in_use' | 'exploratory';
  updated?: string;
}
export interface ProjectFile {
  id: string;
  title: string;
  format: string;
  size: number;
  folderId: string | null;
  relPath?: string | null;
  previewable?: boolean;
  diskDiscovered?: boolean;
  sourceDocumentId?: string;
  deckTheme?: string;
  canRestylePptx?: boolean;
  createdAt?: string;
  updated?: string;
}
export interface Bookmark {
  id: string;
  name: string;
  url: string;
  folderId: string | null;
  updated?: string;
}
export interface ProjectTool {
  id: string;
  name: string;
  url: string;
  description: string;
  status: 'planned' | 'available' | 'link';
  builtin?: boolean;
  toolKey?: string;
  packId?: string;
  folderId: string | null;
  updated?: string;
}
export type AssetKind = 'table' | 'paper' | 'analysis' | 'document' | 'file' | 'bookmark' | 'tool';
export interface CatalogItem extends AssetTimeMeta {
  id: string;
  assetId: string;
  kind: AssetKind;
  name: string;
  fullTitle?: string;
  projectId: string;
  area: View;
  folderId: string | null;
  sourceId?: string;
  builtin?: boolean;
  toolKey?: string;
  relPath?: string;
  previewable?: boolean;
  tag?: string;
}
export interface CatalogGroup {
  id: string;
  name: string;
  root: AssetFolder;
  folders: AssetFolder[];
  items: CatalogItem[];
}
export interface Catalog {
  areas: Record<View, CatalogGroup[]>;
  sources: Source[];
  literature: {
    id: string;
    name: string;
    shortCite?: string;
    citeKey?: string;
    journal?: string;
    year: string | number;
    hasAbstract?: boolean;
    status?: string;
    evidenceTier?: string;
    claimCount?: number;
  }[];
  labels: Record<View, string>;
}
export interface AgentStep {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'done' | 'checkpoint' | 'error';
  detail?: string;
  at?: string;
}
export interface CheckpointItem {
  id: string;
  projectId: string;
  sessionId?: string | null;
  toolName: string;
  title: string;
  summary: string;
  assetArea: View;
  status: 'pending' | 'approved' | 'rejected';
  decisionNote?: string;
  created: string;
}
export interface FeedbackLog {
  id: string;
  projectId: string;
  checkpointId: string;
  toolName: string;
  title: string;
  summary: string;
  decision: 'approved' | 'rejected';
  reason: string;
  created: string;
}
export interface McpSessionInfo {
  id: string;
  clientName: string;
  clientVersion?: string;
  transport: 'mcp' | 'http';
  projectId: string;
  pid?: number | null;
  connectedAt: string;
  lastSeenAt: string;
  activeTool: string | null;
  activeToolLabel: string | null;
  lastTool: string | null;
  lastToolLabel: string | null;
  lastToolStatus: 'done' | 'checkpoint' | 'error' | null;
  lastToolDetail?: string;
  lastToolAt: string | null;
  callCount: number;
}
export interface McpExternalStep {
  id: string;
  tool: string;
  label: string;
  status: 'running' | 'done' | 'checkpoint' | 'error';
  detail?: string;
  clientName: string;
  transport: 'mcp' | 'http';
  projectId: string;
  at: string;
}
export interface McpBridgeStatus {
  connected: boolean;
  connectedCount: number;
  running: boolean;
  sessions: McpSessionInfo[];
  runningStep: McpExternalStep | null;
  recentSteps: McpExternalStep[];
}
export interface AppState {
  project: Project;
  literature: Paper[];
  documents: Manuscript[];
  analyses: Analysis[];
  history: Change[];
  versions: Record<string, number>;
  settings: Settings;
  agent: {
    configured: boolean;
    running: boolean;
    engine: string;
    available: boolean;
    activeProjectId?: string | null;
    activeSessionId?: string | null;
    steps?: AgentStep[];
    thinking?: string;
    streamingText?: string;
  };
  mcp?: McpBridgeStatus;
  sessions: ChatSession[];
}
export interface MedicalSkill {
  id: string;
  name: string;
  nameEn?: string;
  category: '科研统计' | '整合核验' | '临床随访' | '文书质控';
  categoryEn?: string;
  builtin?: boolean;
  description: string;
  descriptionEn?: string;
  rCode?: string;
  promptTemplate?: string;
  updated?: string;
}
export interface VerificationCheck {
  domain: string;
  state: 'SUPPORTED' | 'CONFLICTING_EVIDENCE' | 'INDETERMINATE_QC' | 'UNKNOWN_NOT_TESTED';
  detail: string;
  citation: {
    paperId: string;
    paperTitle: string;
    year: string | number;
    evidenceTier: string;
    claimId?: string;
    claimStatement?: string;
  };
}
export interface VerificationReport {
  tableId: string;
  tableName: string;
  literatureCount: number;
  summary: {
    totalChecked: number;
    consistent: number;
    conflicts: number;
    borderlineQc: number;
    incomplete: number;
  };
  cases: {
    rowId: number;
    caseLabel: string;
    overall: 'VERIFIED_CONSISTENT' | 'CONFLICT_REQUIRES_REVIEW' | 'QC_BORDERLINE' | 'INCOMPLETE_EVIDENCE';
    checks: VerificationCheck[];
  }[];
}
export interface ExtractedWebTable {
  index: number;
  title: string;
  fields: string[];
  rows: Record<string, string | number | null>[];
}
export interface ToolPackParameter {
  name: string;
  label: { zh: string; en: string };
  type: 'text' | 'number' | 'select' | 'textarea';
  default?: string | number;
  options?: { value: string; label: { zh: string; en: string } }[];
}
export interface ToolPackManifest {
  id: string;
  toolKey: string;
  version: string;
  author: string;
  modality: string;
  name: { zh: string; en: string };
  description: { zh: string; en: string };
  acceptedFormats: string[];
  capabilities: string[];
  externalViewerUrl?: string;
  narrowWaist: {
    specimenField: string;
    patientKeyField: string;
    privacyMode: 'schema_only' | 'full';
    outputs: string[];
  };
  parameters: ToolPackParameter[];
  connector: {
    type: 'builtin_bridge' | 'local_script' | 'http_json';
    bridge?: string;
    runtime?: string;
    entry?: string;
    endpoint?: string;
  };
  source?: 'filesystem' | 'registered';
}
export interface ClinSaberPlugin {
  id: string;
  name: string;
  version: string;
  builtin?: boolean;
  inputs: View[];
  outputs: View[];
  description: string;
  runtimeStatus?: string;
  updated?: string;
}
export interface SixLibraryGraph {
  projectId: string;
  projectName: string;
  nodes: { area: View; label: string; total: number; metrics: string }[];
  crossLinks: { from: View; to: View; relation: string; count: number; examples: string[] }[];
  connectedBridgeCount: number;
  gaps: string[];
}
export interface ReaderPage {
  mode: 'reader' | 'pubmed_search' | 'clinical_trials';
  url: string;
  title: string;
  description?: string;
  embedBlocked?: boolean;
  embedReason?: string | null;
  blocks: { tag: string; text: string }[];
  dois: string[];
  pmids: string[];
  papers?: Partial<Paper>[];
  tables?: ExtractedWebTable[];
}
export interface MailSettings {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  fromEmail: string;
  fromName: string;
  hasPassword: boolean;
  configured: boolean;
}

export interface ResearchSpark {
  id: string;
  projectId: string;
  origin: 'exploratory_query' | 'why_not_override' | 'conversation';
  status: 'dormant_accumulating' | 'awakened_resonated' | 'anchored_rationale';
  title: string;
  hypothesis: string;
  analysisType?: string;
  fieldX?: string;
  fieldY?: string;
  groupField?: string;
  minPatients?: number;
  baselineN?: number;
  baselineP?: number | null;
  currentN?: number;
  currentP?: number | null;
  secondaryP?: number | null;
  dismissedBanner?: boolean;
  awakenedAt?: string | null;
  awakeningNotice?: string;
  awakeningNoticeEn?: string;
  sourceAnalysisId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceState extends Omit<AppState, 'sessions'> {
  policy: {
    checkpointMode: boolean;
    autonomyMode?: AutonomyMode;
    sourceLang?: string;
    targetLang?: string;
  };
  sources: Source[];
  tables: ProjectTable[];
  folders: AssetFolder[];
  paperLinks: PaperLink[];
  paperEdges: PaperEdge[];
  edgeTypes: Record<string, string>;
  files: ProjectFile[];
  bookmarks: Bookmark[];
  tools: ProjectTool[];
  skills: MedicalSkill[];
  plugins?: ClinSaberPlugin[];
  toolPacks?: ToolPackManifest[];
  sixLib?: SixLibraryGraph;
  presets: Record<string, string>;
  checkpoints: CheckpointItem[];
  feedbackLogs: FeedbackLog[];
  researchSparks?: ResearchSpark[];
  mailSettings?: MailSettings;
}
export type CellValue = string | number | boolean | null;
export interface Row {
  id: number;
  [key: string]: CellValue;
}
export interface Field {
  id: number;
  name: string;
  type: string;
  label: string;
}
export interface Dataset {
  upstreamStale?: boolean;
  rows: Row[];
  fields: Field[];
  allFields?: Field[];
  count: number;
  totalSourceCount?: number;
  version: number;
  url: string;
  sourceId: string;
  stage?: DataStage;
  lineageMeta?: LineageMeta | null;
  visibility?: 'private' | 'public';
  readOnly?: boolean;
  privacyMode?: 'schema_only' | 'full';
  filterSummary?: string;
  table?: ProjectTable;
  tableId: number | null;
}
export interface SpreadsheetInspectResult {
  format: 'xlsx' | 'csv';
  defaultSheet: string;
  sheets: {
    name: string;
    rowCount: number;
    columnCount: number;
    columns: string[];
  }[];
}
export interface AssetRef {
  id: string;
  assetId?: string;
  name: string;
  kind: string;
  area?: View;
  tag?: string;
}
export interface ChatMessage {
  id: string;
  role: string;
  body: {
    text: string;
    refs?: AssetRef[];
    thinking?: string;
    demo?: boolean;
    steps?: AgentStep[];
    checkpoint?: {
      id: string;
      title: string;
      summary: string;
      toolName: string;
      assetArea: View;
      status: 'pending' | 'approved' | 'rejected';
      reason?: string;
    };
  };
  created: string;
}

export type GitAssetKind = 'source' | 'table' | 'document';
export interface GitCommitSummary {
  sha: string;
  shortSha: string;
  scopeKey: string;
  assetKind: GitAssetKind;
  assetId: string;
  projectId?: string | null;
  branch: string;
  parentSha: string | null;
  actor: string;
  authorName: string;
  message: string;
  isManual: boolean;
  treeHash: string;
  stats: {
    addedFields?: number;
    removedFields?: number;
    addedRows?: number;
    removedRows?: number;
    modifiedRows?: number;
    modifiedCells?: number;
    lineAdditions?: number;
    lineDeletions?: number;
  };
  tags: string[];
  branches: string[];
  isHead: boolean;
  onActiveBranch?: boolean;
  created: string;
}

export interface GitHistoryState {
  scopeKey: string;
  assetKind: GitAssetKind;
  assetId: string;
  activeBranch: string;
  headSha: string;
  headShortSha: string;
  commitCount: number;
  branches: { name: string; headSha: string; shortSha: string; active: boolean; updated: string }[];
  tags: { name: string; sha: string; shortSha: string; created: string }[];
  commits: GitCommitSummary[];
}

export interface GitCommitDetail {
  commit: GitCommitSummary;
  compareMode: string;
  baseCommit: GitCommitSummary | null;
  diff: {
    kind: 'table' | 'document';
    stats: Record<string, number>;
    schemaDiff?: {
      addedFields: string[];
      removedFields: string[];
      projectionChanged: boolean;
      beforeColumnCount: number;
      afterColumnCount: number;
      filterChanged: boolean;
      beforeFilter: string;
      afterFilter: string;
    };
    rowDiffs?: {
      type: 'added' | 'removed' | 'modified';
      rowId: number;
      rowLabel: string;
      changes: { field: string; label: string; before: CellValue; after: CellValue }[];
    }[];
    titleChanged?: { before: string; after: string } | null;
    lineDiff?: { type: 'context' | 'add' | 'del'; oldLine: number | null; newLine: number | null; text: string }[];
    unifiedDiff: string;
  };
  snapshotPreview:
    | { kind: 'document'; title: string; markdown: string }
    | { kind: 'table'; name: string; fields: Field[]; rows: Row[]; totalRows: number; filterSummary?: string };
}
