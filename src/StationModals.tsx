import { useEffect, useState } from 'react';
import {
  Compass, Download, ExternalLink, Flame, FolderOpen, LoaderCircle, Mail,
  AlertTriangle, Play, Send, Settings2, ShieldAlert, ShieldCheck, Sparkles, Wand2, X, Check
} from 'lucide-react';
import { api, type StaleDeliveryItem } from './api';
import { useStaleDelivery, type StaleOverride } from './StaleDeliveryDialog';
import type { Analysis, AutonomyMode, FigureOptions, MailSettings, ProjectSummary, WorkspaceState } from './types';
import { useI18n } from './i18n';

export function GuidedNextStepBanner({
  state,
  autonomyMode,
  busy,
  onQuickAction
}: {
  state: WorkspaceState;
  autonomyMode: AutonomyMode;
  busy: boolean;
  onQuickAction: (action: 'clean' | 'verify' | 'sci_package' | 'bilingual') => void;
}) {
  const { t } = useI18n();
  if (autonomyMode !== 'guided') return null;

  const interTables = state.tables.filter(tbl => tbl.stage === 'intermediate');
  const staleAnalyses = state.analyses.filter(a => a.stale);

  let guideText = '';
  let guideBtn = '';
  let guideAct: 'clean' | 'verify' | 'sci_package' | 'bilingual' | null = null;

  if (state.tables.length > 0 && interTables.length === 0) {
    guideText = t(
      '做推断统计前，请在数据库选中来源表并运行「清洗去重」，核查样本行与独立患者数。',
      'Before inference, select a source table in Data and run Clean & Dedup to check specimen and patient counts.'
    );
    guideBtn = t('选择来源表', 'Select source table');
    guideAct = 'clean';
  } else if (state.analyses.length === 0 && state.tables.length > 0) {
    guideText = t(
      '科研引导：队列已就绪，可一键生成 CONSORT 流程图 + SCI 基线表 Table 1 + 多因素森林图并反向落库。',
      'Guided Tip: Cohort ready — generate CONSORT diagram, SCI Table 1 & forest plot with automatic derived-table lineage.'
    );
    guideBtn = t('生成 SCI 统计三大件', 'Run SCI Stats Suite');
    guideAct = 'sci_package';
  } else if (staleAnalyses.length > 0) {
    guideText = t(
      `血缘提醒：上游队列条件已变更，${staleAnalyses.length} 项关联图表待同步更新以防正文数值失真。`,
      `Lineage Alert: Upstream cohort changed — ${staleAnalyses.length} linked analysis item(s) need re-syncing.`
    );
    guideBtn = t('前往文稿核对同步', 'Review & Sync');
    guideAct = 'bilingual';
  }

  if (!guideAct) return null;

  return (
    <div className="guided-coaching-strip">
      <Compass size={14} />
      <span>{guideText}</span>
      <button type="button" className="button primary compact" disabled={busy} onClick={() => onQuickAction(guideAct!)}>
        <Wand2 size={12} />{guideBtn}
      </button>
    </div>
  );
}

export function FigureReviewModal({
  analyses, selectedId, onClose, onRun, onError
}: {
  analyses: Analysis[];
  selectedId: string | null;
  onClose: () => void;
  onRun: (input: FigureOptions & { analysisId: string; mode: 'review' | 'replot' }) => Promise<void>;
  onError: (message: string) => void;
}) {
  const { lang, t } = useI18n();
  const available = analyses.filter(analysis => analysis.status === 'complete');
  const [analysisId, setAnalysisId] = useState(available.some(analysis => analysis.id === selectedId) ? selectedId! : available[0]?.id || '');
  const [mode, setMode] = useState<'review' | 'replot'>('review');
  const [busy, setBusy] = useState(false);
  const analysis = available.find(item => item.id === analysisId);
  const canReplot = analysis?.type === 'hypothesis_test' && !analysis.stale;
  const heading = t('统计图审查与重绘', 'Statistical figure review and replot');
  const displayFields = [
    ['title', t('图题', 'Figure title')],
    ['xLabel', t('横轴标签', 'X-axis label')],
    ['yLabel', t('纵轴标签', 'Y-axis label')],
    ['unit', t('纵轴单位', 'Y-axis unit')]
  ] as const;

  return (
    <div className="modal-backdrop" onClick={() => { if (!busy) onClose(); }}>
      <form className="modal" role="dialog" aria-modal="true" aria-label={heading} onClick={e => e.stopPropagation()}
        onSubmit={e => {
          e.preventDefault();
          if (!analysis || busy) return;
          const values = new FormData(e.currentTarget);
          const labels = Object.fromEntries(displayFields.flatMap(([key]) => {
            const value = values.get(key);
            return value === null ? [] : [[key, String(value).trim()]];
          }));
          const language = values.get('language') === 'en' ? 'en' : values.get('language') === 'zh' ? 'zh' : lang;
          setBusy(true);
          void onRun({ analysisId, mode, language, ...labels })
            .catch(e => onError((e as Error).message)).finally(() => setBusy(false));
        }}>
        <div className="modal-title">
          <h2>{heading}</h2>
          <button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label={t('关闭', 'Close')}><X size={18} /></button>
        </div>
        <label>{t('统计图', 'Figure')}
          <select value={analysisId} onChange={e => { setAnalysisId(e.target.value); setMode('review'); }} disabled={busy}>
            {available.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <label>{t('操作', 'Action')}
          <select value={mode} onChange={e => setMode(e.target.value === 'replot' ? 'replot' : 'review')} disabled={busy}>
            <option value="review">{t('审查并保存质控表', 'Review and save the checklist')}</option>
            <option value="replot" disabled={!canReplot}>{t('重绘组间比较图并审查', 'Replot and review the group comparison')}</option>
          </select>
        </label>
        {mode === 'replot' && (
          <div key={analysisId}>
            <label>{t('图表语言', 'Figure language')}
              <select name="language" defaultValue={analysis?.figureOptions?.language || lang}>
                <option value="zh">{t('中文', 'Chinese')}</option>
                <option value="en">{t('英语', 'English')}</option>
              </select>
            </label>
            {displayFields.map(([key, label]) => (
              <label key={key}>{label}
                <input name={key} maxLength={120} defaultValue={analysis?.figureOptions?.[key]}
                  placeholder={t('留空使用默认值', 'Leave blank for default')} />
              </label>
            ))}
          </div>
        )}
        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose} disabled={busy}>{t('取消', 'Cancel')}</button>
          <button className="button primary" disabled={busy || !analysis || (mode === 'replot' && !canReplot)}>
            {busy && <LoaderCircle className="spin" size={15} />}{t('运行 Skill', 'Run Skill')}
          </button>
        </div>
      </form>
    </div>
  );
}

type ForgeDryRun = {
  verified: boolean;
  testedRowCount: number;
  hasSummary: boolean;
  hasSvg: boolean;
  hasDerived: boolean;
  previewRows: Record<string, unknown>[];
  stdout?: string;
  auditCard?: {
    runnable?: boolean;
    shellAndNetworkIsolated?: boolean;
    sandboxContained?: boolean;
    staticAuditPassed?: boolean;
    phiSafeSummary?: boolean;
    note?: string;
  };
};

export function SkillPluginForgeModal({
  scope,
  state,
  onClose,
  onForged,
  onError
}: {
  scope: string;
  state: WorkspaceState;
  onClose: () => void;
  onForged: (summary: string) => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const [kind, setKind] = useState<'skill' | 'plugin'>('skill');
  const [tableId, setTableId] = useState(state.tables[0]?.id || '');
  const [name, setName] = useState('');
  const [category, setCategory] = useState<'科研统计' | '整合核验' | '临床随访' | '文书质控'>('科研统计');
  const [goal, setGoal] = useState('');
  const [rCode, setRCode] = useState('');
  const [dryRunning, setDryRunning] = useState(false);
  const [forging, setForging] = useState(false);
  const [dryResult, setDryResult] = useState<ForgeDryRun | null>(null);

  const presets = [
    {
      label: t('亚组中位生存与事件率分层对比', 'Subgroup median survival and event-rate comparison'),
      name: t('分子/随访亚组生存分层与中位OS汇总', 'Molecular / follow-up subgroup survival and median OS summary'),
      goal: t(
        '按分组或分子标志物分层计算样本数、终点事件率及中位生存期，绘制高对比度 Kaplan-Meier 生存曲线并输出汇总表',
        'Stratify by group or molecular marker: compute N, endpoint event rate and median survival, draw a high-contrast Kaplan-Meier curve and output a summary table'
      )
    },
    {
      label: t('连续指标四分位距与异常值质控', 'Continuous-variable IQR and outlier QC'),
      name: t('连续临床指标 IQR 与极端值质控扫描', 'Continuous clinical variable IQR and extreme-value QC scan'),
      goal: t(
        '对队列主要连续数值变量按分组计算 Mean、SD、Median、IQR，输出派生标签表与箱线分布图',
        'For the main continuous variables, compute Mean, SD, Median and IQR by group, and output a derived label table and a box-plot distribution'
      )
    }
  ];

  // Dry run = POST /forge/dry-run only. It executes the R script in the sandbox and NEVER saves anything.
  // (POST /forge persists the artifact, so it is used only by "Verify & Save" below.)
  async function runDryVerify() {
    if (!rCode.trim()) {
      onError(t(
        '沙箱试跑需要 R 脚本。仅有需求描述时，请点「沙箱核验并保存」（会生成代码、核验并保存）。',
        'A dry run needs an R script. With only a goal description, use "Verify & Save" (it generates the code, verifies it and saves it).'
      ));
      return;
    }
    if (!tableId) {
      onError(t('请先选择沙箱验证目标表。', 'Select a sandbox target table first.'));
      return;
    }
    setDryRunning(true);
    setDryResult(null);
    try {
      const res = await api<ForgeDryRun>(`${scope}/forge/dry-run`, 'POST', { tableId, rCode });
      setDryResult(res);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setDryRunning(false);
    }
  }

  async function submitForge() {
    if (!goal.trim() && !rCode.trim()) {
      onError(t('请描述您的高阶分析需求或提供 R 脚本。', 'Describe your analysis goal or provide an R script.'));
      return;
    }
    setForging(true);
    try {
      const res = await api<{ artifact: { name: string }; synthesisEngine: string; verification?: { testedRowCount: number } }>(`${scope}/forge`, 'POST', {
        kind,
        name: name || goal.slice(0, 30) || t('自定义科研模块', 'Custom research module'),
        category,
        description: goal,
        goal,
        rCode: rCode.trim() || undefined,
        tableId,
        global: true,
        verify: true
      });
      await onForged(t(
        `✨ 沙箱自检通过（验证 N=${res.verification?.testedRowCount ?? 0} 行），已沉淀跨项目可复用${kind === 'plugin' ? '插件' : ' Skill'}：「${res.artifact.name}」`,
        `✨ Sandbox check passed (verified on N=${res.verification?.testedRowCount ?? 0} rows). Saved as a reusable cross-project ${kind === 'plugin' ? 'plugin' : 'Skill'}: "${res.artifact.name}"`
      ));
      onClose();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setForging(false);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <section className="modal forge-modal" role="dialog" aria-label={t('AI 自进化 Skill 与插件锻造炉', 'AI Skill & Plugin Forge')} onClick={e => e.stopPropagation()}>
        <div className="modal-title">
          <div>
            <div className="eyebrow">{t('Schema 感知 → R 沙箱干跑自检 → 跨项目复用', 'Schema-Aware → R Sandbox Dry-Run → Cross-Project Reuse')}</div>
            <h2><Flame size={18} /> {t('锻造专属医疗 Skill / 跨库插件', 'Forge Custom Medical Skill / Plugin')}</h2>
          </div>
          <button className="icon-button" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={18} /></button>
        </div>

        <div className="bench-pills" style={{ marginBottom: 10 }}>
          {presets.map(p => (
            <button
              key={p.label}
              type="button"
              className="lineage-chip"
              onClick={() => { setName(p.name); setGoal(p.goal); }}
            >
              <Sparkles size={12} />{t('示例：', 'Preset: ')}{p.label}
            </button>
          ))}
        </div>

        <div className="quick-filter-grid">
          <label>
            {t('沉淀形态', 'Artifact Type')}
            <select value={kind} onChange={e => setKind(e.target.value as 'skill' | 'plugin')}>
              <option value="skill">{t('⚡ 标准化医疗科研 Skill（助手抽屉运行）', '⚡ Medical Research Skill (Agent Drawer)')}</option>
              <option value="plugin">{t('🧩 跨六库流水线 Plugin（工具库闭环落表）', '🧩 Cross-Library Pipeline Plugin')}</option>
            </select>
          </label>
          <label>
            {t('沙箱验证目标表', 'Sandbox Target Table')}
            <select value={tableId} onChange={e => setTableId(e.target.value)}>
              {state.tables.map(tbl => <option key={tbl.id} value={tbl.id}>{tbl.name}</option>)}
            </select>
          </label>
          <label>
            {t('模块名称', 'Module Name')}
            <input value={name} onChange={e => setName(e.target.value)} placeholder={t('例如：IDH亚组生存分层核查', 'e.g., Subgroup Survival & Event Audit')} />
          </label>
          {kind === 'skill' && (
            <label>
              {t('临床分类', 'Category')}
              <select value={category} onChange={e => setCategory(e.target.value as typeof category)}>
                <option value="科研统计">{t('科研统计', 'Biostatistics')}</option>
                <option value="整合核验">{t('整合核验', 'Evidence Audit')}</option>
                <option value="临床随访">{t('临床随访', 'Follow-up')}</option>
                <option value="文书质控">{t('文书质控', 'Manuscript QC')}</option>
              </select>
            </label>
          )}
        </div>

        <label>
          {t('清晰描述分析、绘图或质控需求（自动生成 R 代码并在本地沙箱实测）', 'Describe your statistical, plotting, or QC goal (auto-synthesized & dry-run verified in R)')}
          <textarea
            className="wide-input"
            rows={3}
            value={goal}
            onChange={e => setGoal(e.target.value)}
            placeholder={t('例如：按分组统计样本量、均值标准差与中位生存时间，输出汇总表并绘制生存曲线…', 'e.g., Stratify by group, compute N, Mean/SD & median survival, output summary.csv and KM curve...')}
          />
        </label>

        <details className="provider-advanced">
          <summary>{t('高级：自定义或微调 R 脚本（可选）', 'Advanced: Custom R Script (Optional)')}</summary>
          <textarea
            value={rCode}
            onChange={e => setRCode(e.target.value)}
            placeholder={'# d holds active cohort rows\nsummary <- data.frame(N=nrow(d))\nwrite.csv(summary, "summary.csv", row.names=FALSE)'}
          />
          {rCode.trim() && (
            <button type="button" className="button compact" style={{ marginTop: 8 }} disabled={dryRunning || !tableId} onClick={() => void runDryVerify()}>
              {dryRunning ? <LoaderCircle size={13} className="spin" /> : <Play size={13} />}{t('仅沙箱试跑脚本', 'Dry-Run Script')}
            </button>
          )}
        </details>

        {dryResult && (
          <div className="notice success">
            <ShieldCheck size={16} />
            <span>
              {t(`沙箱验证通过 (N=${dryResult.testedRowCount})：`, `Sandbox verified (N=${dryResult.testedRowCount}):`)}
              {dryResult.hasSummary ? ' ✓ summary.csv' : ''}
              {dryResult.hasSvg ? ' ✓ figure.svg' : ''}
              {dryResult.hasDerived ? ' ✓ derived.csv' : ''}
              {' '}{t('（仅试跑，未保存任何内容）', '(dry run only. Nothing was saved)')}
              {dryResult.auditCard?.note ? ` · ${t(dryResult.auditCard.note, 'Temporary working directory + static audit (not an OS-level sandbox)')}` : ''}
            </span>
            {dryResult.stdout?.trim() && (
              <details className="forge-dry-stdout">
                <summary>{t('R 控制台输出', 'R console output')}</summary>
                <pre className="script-preview">{dryResult.stdout}</pre>
              </details>
            )}
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="button" onClick={onClose}>{t('取消', 'Cancel')}</button>
          <button type="button" className="button primary" disabled={forging || dryRunning || !state.tables.length} onClick={() => void submitForge()}>
            {forging ? <LoaderCircle size={14} className="spin" /> : <Flame size={14} />}
            {forging ? t('沙箱核验中…', 'Verifying in R Sandbox…') : t('沙箱核验并保存', 'Verify & Save')}
          </button>
        </div>
      </section>
    </div>
  );
}

type MailPrivacyWarning = { kind: string; name: string; reason: string };
type MailSendResult = {
  ok: boolean;
  blockedByPrivacyGate?: boolean;
  privacy?: { warnings: MailPrivacyWarning[] };
  message?: string;
  deliveryMode?: string;
  attachmentNames?: string[];
  emlDownloadUrl?: string;
};
/** GET /workspace/:pid/freshness */
type DeliveryFreshness = { ok: boolean; checkedAt?: string; items?: StaleDeliveryItem[]; summary?: unknown; mode?: string };

export function StationMailModal({
  scope,
  state,
  onClose,
  onSent,
  onError
}: {
  scope: string;
  state: WorkspaceState;
  onClose: () => void;
  onSent: (msg: string) => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [subject, setSubject] = useState(() => t(`【临床研究阶段汇报】${state.project.name}`, `[Research progress report] ${state.project.name}`));
  // Deliberately neutral: no claim about privacy or verification. The PHI gate result is shown separately in this dialog.
  const [bodyText, setBodyText] = useState(() => t(
    `老师/合作团队您好：\n\n附件为「${state.project.name}」在 ClinSaber 工作站内整理的分析结果与研究文稿，供审阅。\n\n请审阅指正！`,
    `Hello,\n\nAttached are the analysis results and manuscript materials for "${state.project.name}" prepared in the ClinSaber workstation, for your review.\n\nThank you for your comments.`
  ));
  const [docFormat, setDocFormat] = useState<'docx' | 'pptx' | 'html' | 'txt'>('docx');
  const [selectedDocs, setSelectedDocs] = useState<Set<string>>(() => new Set(state.documents[0] ? [state.documents[0].id] : []));
  const [selectedAnalyses, setSelectedAnalyses] = useState<Set<string>>(() => new Set(state.analyses.slice(0, 2).map(a => a.id)));
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [selectedTables, setSelectedTables] = useState<Set<string>>(new Set());
  const [allowPhiOverride, setAllowPhiOverride] = useState(false);
  const [phiOverrideReason, setPhiOverrideReason] = useState('');
  const [privacyWarnings, setPrivacyWarnings] = useState<MailPrivacyWarning[]>([]);
  const [inspectError, setInspectError] = useState('');
  const [freshness, setFreshness] = useState<DeliveryFreshness | null>(null);
  const stale = useStaleDelivery(onError, 'send');

  const [smtpOpen, setSmtpOpen] = useState(false);
  const [mailCfg, setMailCfg] = useState<MailSettings | null>(state.mailSettings || null);
  const [host, setHost] = useState(state.mailSettings?.host || 'smtp.example.org');
  const [port, setPort] = useState(String(state.mailSettings?.port || 465));
  const [secure, setSecure] = useState(state.mailSettings?.secure ?? true);
  const [user, setUser] = useState(state.mailSettings?.user || '');
  const [pass, setPass] = useState('');
  const [fromName, setFromName] = useState(state.mailSettings?.fromName || t('ClinSaber 临床科研工作站', 'ClinSaber Clinical Research Workstation'));
  const [sending, setSending] = useState(false);
  const [emlDownload, setEmlDownload] = useState<string | null>(null);

  function buildAttachmentsPayload() {
    return [
      ...[...selectedDocs].map(id => ({ kind: 'document', id, format: docFormat })),
      ...[...selectedAnalyses].map(id => ({ kind: 'analysis', id })),
      ...[...selectedFiles].map(id => ({ kind: 'file', id })),
      ...[...selectedTables].map(id => ({ kind: 'table', id, format: 'xlsx' }))
    ];
  }

  useEffect(() => {
    const atts = buildAttachmentsPayload();
    if (!atts.length) {
      setPrivacyWarnings([]);
      setInspectError('');
      return;
    }
    let current = true;
    void api<{ safe: boolean; warnings: MailPrivacyWarning[] }>(`${scope}/mail/inspect`, 'POST', { attachments: atts })
      .then(res => { if (current) { setPrivacyWarnings(res.warnings || []); setInspectError(''); } })
      .catch(e => {
        console.warn('Mail privacy inspection failed', e);
        if (current) setInspectError((e as Error).message);
      });
    return () => { current = false; };
  }, [scope, selectedDocs, selectedAnalyses, selectedFiles, selectedTables, docFormat]);

  // One-line freshness banner. A failed request is ignored on purpose: the server re-checks when sending.
  useEffect(() => {
    let live = true;
    api<DeliveryFreshness>(`${scope}/freshness`)
      .then(res => { if (live && res) setFreshness(res); })
      .catch(e => console.debug('Delivery freshness check unavailable', e));
    return () => { live = false; };
  }, [scope]);

  function describePrivacyWarning(warning: MailPrivacyWarning) {
    if (warning.kind === 'analysis') {
      return t(`统计结果「${warning.name}」含受保护的数据。请先重算生成脱敏汇总表。`,
        `The analysis “${warning.name}” contains protected data. Rerun it to produce a de-identified summary.`);
    }
    if (warning.kind === 'table') {
      return t(`数据表「${warning.name}」含受保护的数据。请选择脱敏汇总表。`,
        `The table “${warning.name}” contains protected data. Select a de-identified summary.`);
    }
    if (warning.kind === 'document') {
      return t(`研究文稿「${warning.name}」内容命中受保护队列的敏感值。请脱敏后再发。`,
        `The manuscript “${warning.name}” contains protected values from a schema_only table. Redact them before sending.`);
    }
    if (warning.kind === 'file') {
      return t(`附件文件「${warning.name}」含受保护数据。请确认脱敏后再发。`,
        `The file “${warning.name}” contains protected data. De-identify it before sending.`);
    }
    return warning.reason;
  }

  async function saveSmtp() {
    try {
      const saved = await api<MailSettings>(`${scope}/mail/settings`, 'POST', {
        host,
        port: Number(port) || 465,
        secure,
        user,
        ...(pass ? { pass } : {}),
        fromEmail: user,
        fromName
      });
      setMailCfg(saved);
      setPass('');
      setSmtpOpen(false);
    } catch (e) {
      onError((e as Error).message);
    }
  }

  /** One send attempt. Throws on failure; `override` (allowStale + staleReason) is added only after the user confirmed in the stale-delivery dialog. */
  async function sendMail(mode: 'smtp' | 'eml', override?: StaleOverride) {
    const res = await api<MailSendResult>(`${scope}/mail/send`, 'POST', {
      to,
      cc,
      subject,
      bodyText,
      attachments: buildAttachmentsPayload(),
      mode,
      allowPhiOverride,
      ...(allowPhiOverride && phiOverrideReason.trim() ? { phiOverrideReason: phiOverrideReason.trim() } : {}),
      ...(override ?? {})
    });
    if (!res.ok && res.blockedByPrivacyGate) {
      const detail = res.privacy?.warnings.map(describePrivacyWarning).join(' ') || res.message || '';
      onError(t(`隐私检查已拦截附件。${detail}`, `The privacy check blocked the attachments. ${detail}`));
      return;
    }
    if (res.emlDownloadUrl) setEmlDownload(`/api${res.emlDownloadUrl.replace(/^\/api/, '')}`);
    if (mode === 'eml' && res.emlDownloadUrl) {
      window.location.href = res.emlDownloadUrl;
    }
    const fileCount = res.attachmentNames?.length || 0;
    await onSent(
      res.deliveryMode === 'smtp_sent'
        ? t(`✉️ 邮件已通过 SMTP 成功发送至 ${to}（附带 ${fileCount} 个文件）！`, `✉️ Sent via SMTP to ${to} with ${fileCount} file(s).`)
        : t(`📦 已打包标准多附件邮件 (.eml，含 ${fileCount} 个文件)，双击即可在本地邮箱客户端直接发出！`, `📦 Packaged a standard multi-attachment email (.eml, ${fileCount} file(s)). Open it in your mail client to send.`)
    );
    if (res.deliveryMode === 'smtp_sent') onClose();
  }

  function dispatch(mode: 'smtp' | 'eml') {
    if (mode === 'smtp' && !to.trim()) {
      onError(t('直发邮件请先填写收件人邮箱。', 'Enter a recipient email address before sending via SMTP.'));
      return;
    }
    setSending(true);
    void stale.guard(override => sendMail(mode, override)).finally(() => setSending(false));
  }

  function toggleSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) {
    setter(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  const staleCount = freshness && freshness.ok === false ? (freshness.items?.length ?? 0) : 0;
  const freshnessSummary = freshness && typeof freshness.summary === 'string' ? freshness.summary : '';

  return (
    <>
    <div className="modal-backdrop" onClick={onClose}>
      <section className="modal forge-modal" role="dialog" aria-label={t('站内邮件与研究交付中心', 'In-Station Mail & Delivery')} onClick={e => e.stopPropagation()}>
        <div className="modal-title">
          <div>
            <div className="eyebrow">{t('多格式研究包投递 · 内置患者隐私 (PHI) 自动门控', 'Multi-Format Research Delivery · Built-in PHI Privacy Gate')}</div>
            <h2><Mail size={18} /> {t('站内邮件与成果交付', 'In-Station Mail & Package Delivery')}</h2>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="button compact" onClick={() => setSmtpOpen(!smtpOpen)}>
              <Settings2 size={13} />{mailCfg?.configured ? `SMTP (${mailCfg.user})` : t('配置 SMTP', 'SMTP Setup')}
            </button>
            <button className="icon-button" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={18} /></button>
          </div>
        </div>

        {freshness && freshness.ok === false && (
          <div className="notice warning mail-fresh-banner" role="status">
            <AlertTriangle size={15} />
            <span>
              {staleCount > 0
                ? t(`有 ${staleCount} 项内容已过期，发送时将请您确认。`, `${staleCount} item(s) are out of date. You will be asked to confirm when sending.`)
                : t('部分内容已过期，发送时将请您确认。', 'Some content is out of date. You will be asked to confirm when sending.')}
              {freshnessSummary ? ` ${freshnessSummary}` : ''}
            </span>
          </div>
        )}

        {smtpOpen && (
          <div className="smtp-config-panel">
            <div className="quick-filter-grid">
              <label>{t('SMTP 服务器', 'SMTP Host')}<input value={host} onChange={e => setHost(e.target.value)} placeholder="smtp.example.org" /></label>
              <label>{t('端口 (465 SSL / 587)', 'Port (465 SSL / 587)')}<input type="number" value={port} onChange={e => setPort(e.target.value)} /></label>
              <label>{t('发件邮箱账号', 'Sender Email')}<input value={user} onChange={e => setUser(e.target.value)} placeholder="researcher@example.org" /></label>
              <label>{t('客户端授权码 / 密码', 'App Password')}<input type="password" value={pass} onChange={e => setPass(e.target.value)} placeholder={mailCfg?.hasPassword ? t('已保存（留空不变）', 'Saved (leave blank to keep)') : 'SMTP password'} /></label>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}>
              <label className="provider-check" style={{ margin: 0 }}>
                <input type="checkbox" checked={secure} onChange={e => setSecure(e.target.checked)} />
                <span>{t('启用 SSL/TLS 加密连接', 'Use SSL/TLS (Port 465)')}</span>
              </label>
              <button type="button" className="button primary compact" onClick={() => void saveSmtp()}><Check size={13} />{t('保存配置', 'Save SMTP')}</button>
            </div>
          </div>
        )}

        <div className="quick-filter-grid">
          <label>{t('收件人邮箱 (逗号分隔)', 'To (comma-separated)')}<input value={to} onChange={e => setTo(e.target.value)} placeholder="pi@example.org" /></label>
          <label>{t('抄送 (Cc)', 'Cc (Optional)')}<input value={cc} onChange={e => setCc(e.target.value)} placeholder="team@example.org" /></label>
        </div>

        <label>{t('邮件主题', 'Subject')}<input value={subject} onChange={e => setSubject(e.target.value)} /></label>
        <label>{t('邮件正文', 'Message Body')}<textarea className="wide-input" rows={4} value={bodyText} onChange={e => setBodyText(e.target.value)} /></label>

        <div className="mail-attachments-box">
          <div className="filter-rules-header">
            <b>{t('随信打包的站内资产', 'Attached Workstation Assets')}</b>
            <label className="git-inline-label">
              {t('原生文稿导出格式：', 'Native Manuscript Format:')}
              <select value={docFormat} onChange={e => setDocFormat(e.target.value as typeof docFormat)}>
                <option value="docx">Word (.docx)</option>
                <option value="pptx">Slides (.pptx)</option>
                <option value="html">HTML (.html)</option>
                <option value="txt">Plain Text (.txt)</option>
              </select>
            </label>
          </div>

          <div className="mail-asset-checklist">
            {state.documents.map(d => (
              <label key={d.id} className="provider-check">
                <input type="checkbox" checked={selectedDocs.has(d.id)} onChange={() => toggleSet(setSelectedDocs, d.id)} />
                <span>📄 {d.title} (.{docFormat})</span>
              </label>
            ))}
            {state.analyses.map(a => (
              <label key={a.id} className="provider-check">
                <input type="checkbox" checked={selectedAnalyses.has(a.id)} onChange={() => toggleSet(setSelectedAnalyses, a.id)} />
                <span>📊 {a.name} (SVG/PNG + CSV + R)</span>
              </label>
            ))}
            {state.files.map(f => (
              <label key={f.id} className="provider-check">
                <input type="checkbox" checked={selectedFiles.has(f.id)} onChange={() => toggleSet(setSelectedFiles, f.id)} />
                <span>📎 {f.title}</span>
              </label>
            ))}
            {state.tables.map(tbl => (
              <label key={tbl.id} className="provider-check">
                <input type="checkbox" checked={selectedTables.has(tbl.id)} onChange={() => toggleSet(setSelectedTables, tbl.id)} />
                <span>🗂️ {tbl.name} ({tbl.stage === 'derived' ? t('派生表·安全', 'Derived·Safe') : tbl.stage === 'intermediate' ? t('中间表', 'Cleaned') : t('原始表·含PHI风险', 'Raw·PHI Check')})</span>
              </label>
            ))}
          </div>
        </div>

        {inspectError && (
          <div className="notice warning mail-inspect-error" role="alert">
            <ShieldAlert size={16} />
            <span>{t(
              `隐私预检未能完成（${inspectError}）。附件是否含受保护数据尚未确认；发送时服务器仍会再次检查。`,
              `The privacy pre-check could not complete (${inspectError}). Whether the attachments contain protected data is not confirmed; the server checks again when sending.`
            )}</span>
          </div>
        )}

        {privacyWarnings.length > 0 && (
          <div className="notice warning" style={{ margin: '12px 0' }}>
            <ShieldAlert size={16} />
            <div>
              <b>{t('PHI 隐私门神拦截预警：', 'PHI Outbound Privacy Gate Warning:')}</b>
              {privacyWarnings.map((w, i) => <div key={i}>{describePrivacyWarning(w)}</div>)}
              <label className="provider-check" style={{ marginTop: 6 }}>
                <input type="checkbox" checked={allowPhiOverride} onChange={e => setAllowPhiOverride(e.target.checked)} />
                <span>{t('确认该附件已完成脱敏且收件方获伦理授权', 'I confirm de-identification & IRB authorization for this recipient')}</span>
              </label>
              {allowPhiOverride && (
                <label style={{ marginTop: 8 }}>
                  {t('覆盖原因与伦理/审批依据（必填，将记入项目审计日志）', 'Override reason & IRB/approval reference (required; recorded in audit log)')}
                  <input
                    value={phiOverrideReason}
                    maxLength={300}
                    onChange={e => setPhiOverrideReason(e.target.value)}
                    placeholder={t('例如：已完成去标识化并获院内伦理批件 IRB-2026-01 授权', 'e.g., De-identified and authorized under IRB-2026-01')}
                  />
                </label>
              )}
            </div>
          </div>
        )}

        <div className="modal-actions">
          <a
            className="button"
            href={`mailto:${encodeURIComponent(to)}?cc=${encodeURIComponent(cc)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyText)}`}
          >
            <ExternalLink size={14} />{t('唤起系统邮件', 'System Mail')}
          </a>
          <button
            type="button"
            className="button"
            disabled={sending || (privacyWarnings.length > 0 && allowPhiOverride && !phiOverrideReason.trim())}
            onClick={() => dispatch('eml')}
          >
            <Download size={14} />{t('下载多附件 .eml 包', 'Export .eml Bundle')}
          </button>
          <button
            type="button"
            className="button primary"
            disabled={sending || (privacyWarnings.length > 0 && (!allowPhiOverride || !phiOverrideReason.trim()))}
            onClick={() => dispatch('smtp')}
          >
            {sending ? <LoaderCircle size={14} className="spin" /> : <Send size={14} />}
            {t('SMTP 直发', 'Send via SMTP')}
          </button>
        </div>
        {emlDownload && (
          <div style={{ textAlign: 'right', marginTop: 8, fontSize: 12 }}>
            <a href={emlDownload} className="text-button"><Download size={12} />{t('重新下载 .eml 邮件包', 'Re-download .eml package')}</a>
          </div>
        )}
      </section>
    </div>
    {stale.dialog}
    </>
  );
}

function previewJoinedFolderPath(baseDir: string, projectName: string, appendProjectName: boolean): string {
  const cleanBase = baseDir.trim();
  if (!cleanBase) return '';
  if (!appendProjectName) return cleanBase;
  const sep = cleanBase.includes('\\') || /^[A-Za-z]:/.test(cleanBase) ? '\\' : '/';
  const trimmedBase = cleanBase.replace(/[\\/]+$/, '');
  const safeName = projectName.trim()
    .replace(/[<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .slice(0, 48) || 'project';
  const lastSeg = trimmedBase.split(/[\\/]/).filter(Boolean).at(-1) || '';
  if (lastSeg.toLowerCase() === safeName.toLowerCase()) return trimmedBase;
  return `${trimmedBase}${sep}${safeName}`;
}

export function ProjectFolderDialog({
  mode,
  targetProject,
  onClose,
  onError,
  onCreated,
  onRelocated
}: {
  mode: 'create' | 'relocate';
  targetProject?: ProjectSummary | null;
  onClose: () => void;
  onError: (msg: string) => void;
  onCreated?: (created: ProjectSummary) => Promise<void> | void;
  onRelocated?: (updated: ProjectSummary) => Promise<void> | void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(() => (mode === 'relocate' ? (targetProject?.name || '') : ''));
  const [description, setDescription] = useState('');
  const [baseDir, setBaseDir] = useState(() => (mode === 'relocate' ? (targetProject?.projectDir || '') : ''));
  const [appendProjectName, setAppendProjectName] = useState(() => mode === 'create');
  const [picking, setPicking] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    let active = true;
    void api<{ defaultParentDir?: string }>('/projects/default-dir')
      .then(res => {
        if (!active || !res?.defaultParentDir) return;
        setBaseDir(prev => prev || res.defaultParentDir || '');
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  async function openNativePicker() {
    setPicking(true);
    try {
      const res = await api<{ cancelled?: boolean; path?: string | null }>('/projects/pick-folder', 'POST', {
        initialDir: baseDir.trim()
      });
      if (!res?.cancelled && res?.path) {
        setBaseDir(res.path);
      }
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setPicking(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (mode === 'create' && !name.trim()) {
      onError(t('请输入项目名称。', 'Please enter a project name.'));
      return;
    }
    if (!baseDir.trim()) {
      onError(t('请选择或输入项目文件夹路径。', 'Please select or enter a project folder path.'));
      return;
    }
    setSubmitting(true);
    try {
      if (mode === 'create') {
        const created = await api<ProjectSummary>('/projects', 'POST', {
          name: name.trim(),
          description: description.trim(),
          projectDir: baseDir.trim(),
          appendProjectName
        });
        await onCreated?.(created);
      } else if (targetProject) {
        const updated = await api<ProjectSummary>(`/projects/${encodeURIComponent(targetProject.id)}/location`, 'PATCH', {
          projectDir: baseDir.trim(),
          appendProjectName
        });
        await onRelocated?.(updated);
      }
    } catch (err) {
      onError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  const effectiveProjectName = mode === 'create' ? name : (targetProject?.name || '');
  const resolvedPreview = previewJoinedFolderPath(baseDir, effectiveProjectName.trim() || t('新项目', 'New project'), appendProjectName);

  return (
    <div className="modal-backdrop">
      <form className="modal project-folder-modal" role="dialog" aria-label={mode === 'create' ? t('新建研究项目', 'New Research Project') : t('更改项目文件夹位置', 'Change Project Folder')} onSubmit={handleSubmit}>
        <div className="modal-title">
          <h2>
            {mode === 'create'
              ? t('新建研究项目', 'New Research Project')
              : t(`更改项目「${targetProject?.name || ''}」文件夹位置`, `Change Folder for "${targetProject?.name || ''}"`)}
          </h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t('关闭', 'Close')}><X size={18} /></button>
        </div>

        {mode === 'create' && (
          <label className="field">
            <span>{t('项目名称', 'Project Name')}</span>
            <input
              autoFocus
              required
              value={name}
              placeholder={t('例如：POLE 超突变胶质瘤队列研究', 'e.g., POLE Hypermutated Glioma Cohort')}
              onChange={e => setName(e.target.value)}
            />
          </label>
        )}

        {mode === 'relocate' && targetProject?.projectDir && (
          <div className="project-folder-current">
            <span>{t('当前项目目录：', 'Current folder: ')}</span>
            <code>{targetProject.projectDir}</code>
          </div>
        )}

        <label className="field">
          <span>{t('项目文件夹位置（统计分析与文稿显式存储路径）', 'Project Folder Location (Explicit Path for Analyses & Manuscripts)')}</span>
          <div className="project-folder-picker-row">
            <input
              required
              value={baseDir}
              placeholder={t('例如：D:\\科研项目', 'e.g., D:\\Research_Projects')}
              onChange={e => setBaseDir(e.target.value)}
            />
            <button
              type="button"
              className="button"
              disabled={picking || submitting}
              onClick={() => void openNativePicker()}
            >
              {picking ? <LoaderCircle size={14} className="spin" /> : <FolderOpen size={14} />}
              {picking ? t('正在打开…', 'Opening…') : t('选择文件夹…', 'Browse…')}
            </button>
          </div>
        </label>

        <label className="project-folder-subcheck">
          <input
            type="checkbox"
            checked={appendProjectName}
            onChange={e => setAppendProjectName(e.target.checked)}
          />
          <span>
            {t('在所选目录下自动建立同名项目子文件夹（若已直接选中目标项目文件夹，可取消勾选）', 'Create a subfolder with the project name inside the selected directory (uncheck to use the selected folder directly)')}
          </span>
        </label>

        {resolvedPreview && (
          <div className="project-folder-preview">
            <div>
              <strong>{t('最终项目根目录：', 'Target project root: ')}</strong>
              <code>{resolvedPreview}</code>
            </div>
            <small>
              {mode === 'create'
                ? t('文稿库将直接原位读取该文件夹内的既有文件与原生 .csmd 文稿（不移动原有文件），并建立 Statistical_Analyses/ 子文件夹存放 R 统计图表与脚本。', 'Will directly index existing files & native .csmd manuscripts in place without moving them, and create Statistical_Analyses/ for R figures & scripts.')
                : t('确认后将自动迁移该项目现有的文稿文件与 Statistical_Analyses/ 统计成果至新文件夹，并直接原位读取目标文件夹内的既有文件。', 'Existing project manuscripts and Statistical_Analyses/ will be migrated to this folder, and any pre-existing files in the folder will be indexed in place.')}
            </small>
          </div>
        )}

        {mode === 'create' && (
          <label className="field">
            <span>{t('研究主题 / 备注（可选）', 'Research Topic / Notes (Optional)')}</span>
            <input
              value={description}
              placeholder={t('例如：多组学整合诊断与生存随访', 'e.g., Multi-omics integrated diagnosis & survival')}
              onChange={e => setDescription(e.target.value)}
            />
          </label>
        )}

        <div className="modal-actions">
          <button type="button" className="button" disabled={submitting} onClick={onClose}>{t('取消', 'Cancel')}</button>
          <button type="submit" className="button primary" disabled={submitting || picking}>
            {submitting ? <LoaderCircle size={14} className="spin" /> : null}
            {mode === 'create' ? t('创建项目', 'Create Project') : t('确认迁移至此文件夹', 'Confirm Folder Location')}
          </button>
        </div>
      </form>
    </div>
  );
}
