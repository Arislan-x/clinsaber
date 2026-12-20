/** Language helpers for non-React code: same storage key as i18n.tsx ('clinsaber-lang'), default zh. */
export type ApiLang = 'zh' | 'en';
export function currentLang(): ApiLang {
  try {
    const saved = localStorage.getItem('clinsaber-lang') || localStorage.getItem('medagi-lang');
    return saved === 'en' ? 'en' : 'zh';
  } catch {
    return 'zh';
  }
}
export const tr = (zh: string, en: string) => (currentLang() === 'en' ? en : zh);

let cachedUiToken = '';

/** Reads the per-session UI management token from URL bootstrap (?ui_token=), <meta name="clinsaber-ui-token">, or sessionStorage. */
export function getUiToken(): string {
  if (cachedUiToken) return cachedUiToken;
  if (typeof window === 'undefined' || typeof document === 'undefined') return '';
  try {
    const url = new URL(window.location.href);
    const fromQuery = (url.searchParams.get('ui_token') || '').trim();
    if (fromQuery) {
      cachedUiToken = fromQuery;
      try { sessionStorage.setItem('clinsaber-ui-token', fromQuery); } catch { /* ignore */ }
      url.searchParams.delete('ui_token');
      window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);
      return cachedUiToken;
    }
  } catch { /* ignore */ }
  const metaVal = (document.querySelector('meta[name="clinsaber-ui-token"]')?.getAttribute('content') || '').trim();
  if (metaVal) {
    cachedUiToken = metaVal;
    return cachedUiToken;
  }
  try {
    const stored = (sessionStorage.getItem('clinsaber-ui-token') || '').trim();
    if (stored) cachedUiToken = stored;
  } catch { /* ignore */ }
  return cachedUiToken;
}

function withUiAuthHeaders(existing?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (existing) {
    if (existing instanceof Headers) {
      existing.forEach((v, k) => { out[k] = v; });
    } else if (Array.isArray(existing)) {
      for (const [k, v] of existing) out[k] = v;
    } else {
      Object.assign(out, existing);
    }
  }
  const tok = getUiToken();
  if (tok && !out['X-ClinSaber-UI-Token'] && !out['x-clinsaber-ui-token']) {
    out['X-ClinSaber-UI-Token'] = tok;
  }
  return out;
}

const SRCDOC_CSP_META = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'">`;

/** Injects a strict no-network Content-Security-Policy into srcDoc HTML previews so inline scripts cannot exfiltrate data. */
export function withSandboxedHtmlCsp(rawHtml: string): string {
  const html = String(rawHtml ?? '');
  if (!html.trim()) return html;
  if (/<head[\s>]/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, m => `${m}${SRCDOC_CSP_META}`);
  }
  return `<!doctype html><html><head>${SRCDOC_CSP_META}</head><body>${html}</body></html>`;
}

const EXACT_ERROR_EN: Record<string, string> = {
  '没有找到该资源。': 'The requested resource was not found.',
  '文件不存在。': 'The requested file does not exist.',
  '接口不存在。': 'API endpoint not found.',
  '无效路径。': 'Invalid path.',
  '服务器错误。': 'Internal server error.',
  '文件为空。': 'The uploaded file is empty.',
  'CSV 格式无法解析。': 'Unable to parse CSV format.',
  '请输入名称。': 'Please enter a name.',
  '请选择项目。': 'Please select a project.',
  '找不到会话。': 'Chat session not found.',
  '找不到项目。': 'Project not found.',
  '当前项目没有该会话。': 'This session does not belong to the active project.',
  '请输入任务。': 'Please enter a task.',
  '请输入任务或拖入需分析的工作区资产。': 'Please enter a task or attach a workspace asset.',
  '请先配置模型连接。': 'Please configure a model connection in Settings first.',
  '请等待当前任务完成。': 'Please wait for the current agent run to complete.',
  '未知工具。': 'Unknown workstation tool.',
  '原始数据集不存在。': 'Source dataset not found.',
  '请先将原始数据加入当前项目。': 'Please link a dataset into the active project first.',
  '记录不在当前项目表中。': 'Row is not present in the active project table.',
  '当前表包含标本或病灶标识。请先在「清洗去重」中指定患者标识列。': 'This table contains specimen or lesion identifiers. Run Clean & Deduplicate and select the patient identifier column before running inferential tests.',
  '当前项目没有可编辑文稿。': 'There is no editable manuscript in the active project.',
  '请输入文稿标题。': 'Please enter a manuscript title.',
  '请输入 Git 提交说明。': 'Please enter a Git commit message.',
  '请指定有效的 Git 资产类型与 ID。': 'Please specify a valid Git asset type and ID.',
  '该表仍有分析引用。': 'This table is still referenced by active statistical analyses.',
  '该分析仍被文稿引用。': 'This analysis is still linked in a manuscript.',
  '该数据集还有子集或项目引用。': 'This dataset still has derived subsets or project references.',
  '内置核心工具不可删除。': 'Built-in core tools cannot be deleted.',
  '请先清空文件夹。': 'Please empty the folder before removing it.',
  '不允许的 Host 主机头。': 'Disallowed Host header.',
  '不允许的来源。': 'Disallowed request Origin.',
  '已拦截跨站请求。': 'Cross-site request blocked.',
  '已拦截跨站写入请求。': 'Cross-site write request blocked.',
  '统计分析或结果表正在更新，请稍后重试。': 'The statistical analysis or summary table is currently updating; please try again shortly.',
  '找不到指定的统计分析记录。': 'The specified statistical analysis was not found.',
  '请填写收件人邮箱地址。': 'Please enter at least one recipient email address.',
  '强制覆盖 PHI 隐私门控必须填写非空审批原因（phiOverrideReason）。': 'Overriding the PHI privacy gate requires a non-empty justification (phiOverrideReason).',
  '请先填写模型连接信息。': 'Please complete the model connection details first.',
  '接口未返回可读文本。请检查协议和模型设置。': 'The endpoint did not return readable text. Please verify the wire protocol and model ID.',
  '请输入不含账号、查询参数的 API 地址。': 'Enter a clean API Base URL without credentials or query parameters.',
  '此地址使用 HTTP，请明确启用该连接的 HTTP 选项。': 'This endpoint uses plain HTTP. Enable "Allow plain HTTP for intranet endpoints" under Advanced options.',
  '请输入模型名称。': 'Please enter a model ID.',
  '未知的模型接口协议。': 'Unknown model wire protocol.',
  '未知的推理强度。': 'Unknown reasoning effort level.',
  '自定义请求头必须是有效的 JSON 字符串键值对象。': 'Custom headers must be a valid JSON object mapping header names to string values.',
  '请勿覆盖接口传输所需的请求头。': 'Do not override transport-reserved headers (Host, Content-Length, Connection, Content-Type).',
  '找不到该已保存的模型配置。': 'The selected saved model profile could not be found.',
  '请先配置翻译使用的模型。': 'Please configure a model for translation in Settings first.',
  '模型未完成整篇翻译。': 'The model stopped before completing the full translation (output token limit reached).',
  '模型未返回有效译文。': 'The model did not return a valid translation.',
  '模型未完整返回逐段译文。': 'The model did not return a complete block-by-block translation array.',
  '模型漏译了一个文本片段。': 'The model left one of the translated segments empty.',
  '逐段译文改变了引文或统计占位符。': 'The translation altered protected citation or statistical placeholders.',
  '译文改变了段落结构、引文或统计数值，请重试。': 'The translation altered paragraph structure, citations, or statistical numbers. Please retry.',
  '主文稿暂无正文，请先输入主文稿内容。': 'The Primary manuscript is empty. Please enter content first.',
  '副文稿暂无正文，请先输入或由主文稿翻译生成副文稿。': 'The Secondary manuscript is empty. Translate from Primary or type content first.',
  '副文稿尚无内容，请先翻译生成或输入副文稿后再调换主副文稿。': 'The Secondary manuscript is empty. Generate or enter Secondary content before swapping.',
  '指定的待同步段落不存在，请刷新后重试。': 'The specified block to sync could not be found. Refresh and try again.',
  '副文稿暂无正文内容，请先翻译生成或输入副文稿后再导出。': 'The Secondary manuscript has no content yet. Translate or enter content before exporting.',
  '文稿已被修改，请刷新后再继续。': 'The manuscript was modified elsewhere. Refresh before continuing.',
  '本地模型已拉取，但实测翻译未返回有效文本，请检查显存/内存状态。': 'The local model weights were loaded, but the translation smoke test returned empty text. Please check VRAM/RAM availability.',
  '未找到本地 Ollama 可执行程序，请先安装 Ollama 运行时。': 'Local Ollama binary not found. Please install the Ollama runtime first.',
  '尝试自动拉起本地 Ollama 服务超时（端口 11434 未响应），请检查本机防火墙或手动启动 Ollama。': 'Timed out waiting for local Ollama service on port 11434. Check firewall rules or start Ollama manually.',
  '已取消本地模型部署。': 'Local model deployment was cancelled.',
  '本地模型部署失败。': 'Local model deployment failed.',
  '请输入有效的本地模型标签（长度 1–140 字符）。': 'Please enter a valid local model tag (1–140 characters).',
  '模型标签包含非法字符，仅允许字母、数字及 . _ : / -': 'Model tag contains disallowed characters (only letters, digits, and . _ : / - are permitted).'
};

const PATTERN_ERROR_EN: Array<[RegExp, (...m: string[]) => string]> = [
  [/^未获授权的本机管理请求（([^）]+)）/, (_, act) => `Unauthorized local management request (${act}): this action is restricted to an authenticated clinician UI session.`],
  [/^AI 代理无权修改数据库/, () => 'AI agents are not permitted to modify dataset visibility or privacy protection settings; change these in the clinician UI.'],
  [/^AI 代理无权将受保护项目表发布/, () => 'AI agents are not permitted to publish protected project tables as public shared databases.'],
  [/^隐私门控拦截：schema_only 受保护数据源禁止 AI 按患者标识或自由文本敏感列（([^）]+)）/, (_, col) => `Privacy gate blocked: AI filtering on sensitive/identifier column "${col}" is disallowed under schema_only mode.`],
  [/^有 (\d+) 行缺少患者标识/, (_, n) => `${n} row(s) are missing a patient identifier. Complete or explicitly exclude those rows before running inferential statistics.`],
  [/^检测到未归类的潜在标识列「([^」]+)」存在重复记录（(\d+) 行仅对应 (\d+) 个独立值）/, (_, col, rows, units) => `Unclassified identifier column "${col}" contains duplicate keys (${rows} rows across ${units} unique keys). Run Clean & Deduplicate with patient_key_field="${col}" before inferential testing.`],
  [/^同一患者（如 ([^）]+)）存在多条标本\/测量记录/, (_, ex) => `Repeated specimen/measurement rows detected for the same patient (e.g., ${ex}). Run patient-level deduplication or use a mixed-effects model (mixed_repeated) to avoid pseudoreplication.`],
  [/检测到重复患者单元|伪重复/, () => 'Repeated records per patient detected. Deduplicate to independent patient units or use a linear mixed-effects model before inferential testing.'],
  [/^该公共\/基准数据库处于只读保护状态/, () => 'This public/reference dataset is read-only. Unlock read-only protection in the database menu or work on a private project copy.'],
  [/^请求超过 (\d+)\s*MB/, (_, mb) => `Request payload exceeds ${mb} MB.`],
  [/^文件超过 (\d+)\s*MB/, (_, mb) => `Uploaded file exceeds ${mb} MB.`],
  [/版本冲突|已被其他操作更新|expectedVersion/i, () => 'Optimistic lock conflict: this record was updated elsewhere. Refresh and retry.'],
  [/未通过 R 安全审计[，:：]\s*(.*)$/, (_, rest) => `Blocked by R static security audit: ${rest}`],
  [/^Forge R 沙箱安全审计拦截[：:]\s*(.*)$/, (_, rest) => `Blocked by Forge R security audit: ${rest}`],
  [/^R 分析失败：[[]schema_only/, () => 'R execution failed: custom script console/error output was redacted under schema_only privacy protection. Check column names and R syntax.'],
  [/^R 分析失败[：:]\s*(.*)$/s, (_, rest) => `R analysis failed: ${rest}`],
  [/^无法启动 R[：:]\s*(.*)$/, (_, rest) => `Unable to launch R engine: ${rest}`],
  [/^分析超过 120 秒/, () => 'R analysis timed out after 120 seconds and was terminated.'],
  [/交付新鲜度.*过期|存在未同步的过期研究资产/, () => 'Delivery blocked by freshness gate: one or more linked analyses, derived tables, or manuscript snapshots are out of sync with the current cohort.'],
  [/强制导出过期交付资产必须填写非空原因/, () => 'Exporting stale deliverables requires a non-empty override justification (staleReason).'],
  [/^无效的([^：]+)[：:]\s*(.*)$/, (_, fld, val) => `Invalid ${fld}: ${val}`],
  [/^非法([^：]+)[：:]\s*(.*)$/, (_, fld, val) => `Disallowed characters in ${fld}: ${val}`],
  [/^环境预检未通过[：:]\s*(.*)$/, (_, detail) => `System pre-flight check failed: ${localizePreFlightDetailEn(detail)}`],
  [/^正在部署本地模型「([^」]+)」，请等待完成或先取消当前任务。$/, (_, tag) => `Local model "${tag}" is currently deploying. Wait for it to finish or cancel it first.`],
  [/^模型拉取接口返回 (\d+)[：:]\s*(.*)$/, (_, code, rest) => `Local model pull endpoint returned HTTP ${code}: ${rest}`],
  [/^拉取模型失败[：:]\s*(.*)$/, (_, rest) => `Failed to pull model weights: ${rest}`],
  [/^本地模型预热推理失败 \(HTTP (\d+)\)[：:]\s*(.*)$/, (_, code, rest) => `Local model warm-up inference failed (HTTP ${code}): ${rest}`],
  [/^双语引擎接口返回 (\d+)[：:]\s*(.*)$/, (_, code, rest) => `Bilingual translation API returned HTTP ${code}: ${rest}`],
  [/^模型接口返回 (\d+)。(.*)$/, (_, code, rest) => `Model endpoint returned HTTP ${code}. ${rest.replace('网关要求有效的 API Key，请在本地填写。', 'A valid API key is required by this gateway.')}`],
  [/^Responses 接口返回 (\d+)[：:]\s*(.*)$/, (_, code, rest) => `Responses API returned HTTP ${code}: ${rest}`]
];

function localizePreFlightDetailEn(detail: string): string {
  const s = String(detail || '').trim();
  if (s.includes('未检测到本地 Ollama')) return 'Local Ollama runtime not found. Please install Ollama first.';
  const diskM = s.match(/需 ≥ ([0-9.]+) GB，当前仅剩 ([0-9.]+) GB/);
  if (diskM) return `Insufficient free disk space (requires ≥ ${diskM[1]} GB, only ${diskM[2]} GB available).`;
  const hwM = s.match(/需显存 ≥ ([0-9.]+) GB 或系统内存 ≥ ([0-9.]+) GB（当前显存 ([0-9.]+) GB，可用内存 ([0-9./]+) GB）/);
  if (hwM) return `Insufficient hardware resources (requires ≥ ${hwM[1]} GB VRAM or ≥ ${hwM[2]} GB RAM; detected ${hwM[3]} GB VRAM, ${hwM[4]} GB free/total RAM).`;
  return s;
}

export function localizeServerText(raw: string, langOverride?: ApiLang): string {
  const msg = String(raw || '').trim();
  const activeLang = langOverride ?? currentLang();
  if (!msg || activeLang !== 'en') return msg;
  if (EXACT_ERROR_EN[msg]) return EXACT_ERROR_EN[msg];
  for (const [re, fmt] of PATTERN_ERROR_EN) {
    const m = msg.match(re);
    if (m) return fmt(...m);
  }
  return msg;
}

/** One out-of-date deliverable reported by the server-side delivery-freshness check. */
export interface StaleDeliveryItem {
  kind?: string;
  id?: string;
  name?: string;
  reason?: string;
  fix?: string;
}

/**
 * Error thrown by api()/downloadFile() for every non-2xx response.
 * `message` is exactly what callers have always shown (server `error` string, or a status fallback);
 * `status`, `code` and the whole parsed `body` are preserved for callers that need them
 * (e.g. 409 + code 'STALE_DELIVERY' carries `staleItems` in `body`).
 */
export class ApiError extends Error {
  status: number;
  code?: string;
  body: unknown;
  constructor(message: string, status: number, code?: string, body?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

/** Returns the stale items when `error` is a STALE_DELIVERY ApiError, otherwise null. */
export function staleDeliveryItems(error: unknown): StaleDeliveryItem[] | null {
  if (!(error instanceof ApiError) || error.code !== 'STALE_DELIVERY') return null;
  const raw = (error.body as { staleItems?: unknown } | null | undefined)?.staleItems;
  if (!Array.isArray(raw)) return [];
  if (currentLang() !== 'en') return raw as StaleDeliveryItem[];
  return (raw as StaleDeliveryItem[]).map(item => ({
    ...item,
    reason: item.reason
      ? item.reason
          .replace(/上游数据或筛选条件已变更，统计快照待重算/, 'Upstream cohort rows or filter rules changed since this analysis ran')
          .replace(/文稿「([^」]+)」链接的统计分析「([^」]+)」已过期/, 'Linked analysis "$2" in manuscript "$1" is out of date')
          .replace(/统计派生表「([^」]+)」落后于最新统计快照/, 'Derived summary table "$1" lags behind the latest analysis snapshot')
      : item.reason,
    fix: item.fix
      ? item.fix
          .replace(/重新运行或同步该统计分析，并更新关联文稿/, 'Re-run or sync the statistical analysis and update linked manuscript blocks')
          .replace(/在文稿页点击「同步最新统计结果」或运行 document_sync_analysis/, 'Click "Sync Latest Analysis" in the manuscript editor or run document_sync_analysis')
          .replace(/重新沉淀统计结果汇总表/, 'Re-materialize the derived summary table')
      : item.fix
  }));
}

function parseBody(text: string): unknown {
  if (!text.trim()) return undefined;
  try { return JSON.parse(text); } catch { return undefined; }
}

async function failure(response: Response): Promise<ApiError> {
  let text = '';
  try { text = await response.text(); } catch { /* body unreadable: fall back to the status message */ }
  const body = parseBody(text);
  const record = body && typeof body === 'object' ? body as { error?: unknown; code?: unknown } : null;
  const rawServerMessage = record && typeof record.error === 'string' && record.error.trim() ? record.error : '';
  const serverMessage = localizeServerText(rawServerMessage);
  const message = serverMessage
    || (response.status ? tr(`请求未完成（HTTP ${response.status}）。`, `The request did not complete (HTTP ${response.status}).`) : tr('请求未完成。', 'The request did not complete.'));
  return new ApiError(message, response.status, record && typeof record.code === 'string' ? record.code : undefined, body);
}

/** Same robust parsing as api(), for callers that need custom fetch options (e.g. a raw File upload body). `url` excludes the '/api' prefix. */
export async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const mergedInit: RequestInit = {
    ...init,
    headers: withUiAuthHeaders(init?.headers)
  };
  const response = await fetch('/api' + url, mergedInit);
  if (!response.ok) throw await failure(response);
  const text = await response.text();
  if (!text.trim()) return undefined as T; // 204 / empty success body
  const parsed = parseBody(text);
  if (parsed === undefined) {
    throw new ApiError(tr(`服务返回了无法识别的内容（HTTP ${response.status}）。`, `The server returned an unreadable response (HTTP ${response.status}).`), response.status, undefined, text.slice(0, 200));
  }
  return parsed as T;
}

export async function api<T>(url:string, method='GET', body?:unknown):Promise<T>{
  return apiRequest<T>(url, { method, headers: body !== undefined ? { 'Content-Type': 'application/json' } : {}, body: body !== undefined ? JSON.stringify(body) : undefined });
}

function dispositionName(header: string | null) {
  if (!header) return '';
  const star = /filename\*\s*=\s*UTF-8''([^;]+)/i.exec(header);
  if (star) { try { return decodeURIComponent(star[1].trim()); } catch { /* fall through */ } }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain ? plain[1].trim() : '';
}

/**
 * Fetch a server-generated file (export / attachment) and hand it to the browser as a download.
 * Unlike a plain <a href>, a JSON error body (for example 409 STALE_DELIVERY) is surfaced as an ApiError.
 */
export async function downloadFile(url: string, fallbackName = 'download'): Promise<string> {
  // Accepts both '/workspace/...' (relative to the API) and '/api/workspace/...' (already absolute).
  const response = await fetch(url.startsWith('/api/') ? url : '/api' + url, {
    headers: withUiAuthHeaders()
  });
  if (!response.ok) throw await failure(response);
  const blob = await response.blob();
  const name = dispositionName(response.headers.get('Content-Disposition')) || fallbackName;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 15000);
  return name;
}

export const time=(date:string)=>new Intl.DateTimeFormat(currentLang()==='en'?'en-US':'zh-CN',{hour:'2-digit',minute:'2-digit'}).format(new Date(date));
