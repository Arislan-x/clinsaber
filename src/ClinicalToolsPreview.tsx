import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowRight, BookmarkPlus, ChartNoAxesCombined, Check, Code2, Copy, Database,
  Eye, FileCode2, FilePlus2, Globe, LoaderCircle, Network, Play, Save, Sparkles, Terminal
} from 'lucide-react';
import { api, tr, withSandboxedHtmlCsp } from './api';
import type { Analysis, Dataset, Field, ClinSaberPlugin, ProjectFile, SixLibraryGraph, View } from './types';
import { useI18n } from './i18n';
import MarkdownView from './MarkdownView';

export function SixLibraryPluginHub({
  scope,
  tables,
  sixLib,
  plugins = [],
  onView,
  onOpenTable,
  onOpenAnalysis,
  onOpenDocument,
  onRefresh,
  onError
}: {
  scope: string;
  tables: { id: string; name: string }[];
  sixLib?: SixLibraryGraph;
  plugins?: ClinSaberPlugin[];
  onView: (v: View) => void;
  onOpenTable: (id: string) => void;
  onOpenAnalysis: (id: string) => void;
  onOpenDocument: (id: string) => void;
  onRefresh: () => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const [targetTable, setTargetTable] = useState(tables[0]?.id || '');
  const [runningId, setRunningId] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{ summary: string; tableId?: string; analysisId?: string; docId?: string } | null>(null);

  const areaLabels: Record<View, string> = {
    data: t('数据库', 'Data'),
    literature: t('文献库', 'Literature'),
    analysis: t('统计分析', 'Statistics'),
    document: t('文稿库', 'Manuscript'),
    browser: t('浏览器', 'Browser'),
    tools: t('工具库', 'Tools')
  };

  useEffect(() => {
    if (!targetTable && tables[0]) setTargetTable(tables[0].id);
  }, [tables, targetTable]);

  async function executePlugin(pluginId: string) {
    setRunningId(pluginId);
    setLastResult(null);
    try {
      const res = await api<{
        summary: string;
        precipitatedTable?: { projectTableId?: string };
        precipitatedTables?: { projectTableId?: string }[];
        harvestedTables?: { projectTableId?: string }[];
        analysisIds?: string[];
        documentId?: string;
      }>(`${scope}/plugins/${encodeURIComponent(pluginId)}/run`, 'POST', { tableId: targetTable || undefined });
      await onRefresh();
      const firstTableId = res.precipitatedTable?.projectTableId
        || res.precipitatedTables?.find(x => x.projectTableId)?.projectTableId
        || res.harvestedTables?.find(x => x.projectTableId)?.projectTableId;
      setLastResult({
        summary: res.summary,
        tableId: firstTableId,
        analysisId: res.analysisIds?.[0],
        docId: res.documentId
      });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setRunningId(null);
    }
  }

  return (
    <div className="sixlib-hub" aria-label={t('六库全链路联通与插件中心', 'Six-Library Pipeline & Plugin Hub')}>
      <div className="sixlib-hub-head">
        <h3><Network size={16} />{t('六库全链路联通中枢 & 可插拔程序引擎', 'Six-Library Pipeline Hub & Pluggable Engines')}</h3>
        {tables.length > 0 && (
          <label className="git-inline-label">
            {t('目标项目队列：', 'Target Cohort:')}
            <select aria-label={t('插件目标项目表', 'Target project table for plugins')} value={targetTable} onChange={e => setTargetTable(e.target.value)}>
              {tables.map(tbl => <option key={tbl.id} value={tbl.id}>{tbl.name}</option>)}
            </select>
          </label>
        )}
      </div>

      {sixLib && (
        <>
          <div className="sixlib-nodes">
            {sixLib.nodes.map(n => (
              <button key={n.area} type="button" className="sixlib-node-card" onClick={() => onView(n.area)}>
                <div className="sixlib-node-top">
                  <span>{areaLabels[n.area] || n.label}</span>
                  <span className="git-sha">{n.total}</span>
                </div>
                <small>{n.metrics}</small>
              </button>
            ))}
          </div>

          {sixLib.crossLinks.length > 0 && (
            <div className="sixlib-bridges">
              {sixLib.crossLinks.map((lk, idx) => (
                <span key={idx} className="sixlib-bridge-pill" title={lk.examples.join(' ｜ ')}>
                  <b>{areaLabels[lk.from]}</b>
                  <ArrowRight size={11} />
                  <b>{areaLabels[lk.to]}</b>
                  <span>· {lk.relation} ({lk.count})</span>
                </span>
              ))}
            </div>
          )}

          {sixLib.gaps.length > 0 && (
            <div className="sixlib-gaps">
              {sixLib.gaps.map((g, idx) => <div key={idx}>{g}</div>)}
            </div>
          )}
        </>
      )}

      {lastResult && (
        <div className="git-compare-banner">
          <span><Sparkles size={13} /> {lastResult.summary}</span>
          <div className="bench-pills">
            {lastResult.tableId && <button type="button" className="button compact" onClick={() => onOpenTable(lastResult.tableId!)}>{t('查看沉淀中间表', 'Open Precipitated Table')}</button>}
            {lastResult.analysisId && <button type="button" className="button compact" onClick={() => onOpenAnalysis(lastResult.analysisId!)}>{t('查看统计图表', 'Open Statistical Plot')}</button>}
            {lastResult.docId && <button type="button" className="button compact primary" onClick={() => onOpenDocument(lastResult.docId!)}>{t('打开汇总报告', 'Open Summary Report')}</button>}
          </div>
        </div>
      )}

      <div className="plugin-grid">
        {plugins.map(pl => (
          <div className="plugin-card" key={pl.id}>
            <div>
              <div className="plugin-card-top">
                <h4>{pl.name}</h4>
                <span className="git-sha">v{pl.version}</span>
              </div>
              <p>{pl.description}</p>
              <div className="plugin-io-badges">
                {pl.inputs.map(i => <span key={'in-' + i} className="plugin-io-tag">{areaLabels[i]}</span>)}
                <span className="plugin-io-arrow">→</span>
                {pl.outputs.map(o => <span key={'out-' + o} className="plugin-io-tag">{areaLabels[o]}</span>)}
              </div>
            </div>
            <div className="plugin-card-foot">
              <small>{pl.runtimeStatus || 'ready'}</small>
              <button
                type="button"
                className="button primary compact"
                disabled={!!runningId || (pl.inputs.includes('data') && !tables.length)}
                onClick={() => void executePlugin(pl.id)}
              >
                {runningId === pl.id ? <LoaderCircle size={13} className="spin" /> : <Play size={12} />}
                {t('运行跨库插件', 'Run Pipeline')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function buildStarterRScript(mode: 'summary' | 'survival' | 'correlation', fields: Field[]): string {
  const numCols = fields.filter(f => f.type === 'number').map(f => f.name);
  const catCols = fields.filter(f => f.type !== 'number' && !/^(patient_id|case_id|specimen_id|sample_id|notes)$/i.test(f.name)).map(f => f.name);
  const yCol = numCols.find(n => /tmb|score|age|months/i.test(n)) || numCols[0] || 'age';
  const xCol = numCols.find(n => n !== yCol) || yCol;
  const grpCol = catCols.find(n => /group|idh|grade|status/i.test(n)) || catCols[0] || fields[0]?.name || 'group';
  const timeCol = numCols.find(n => /os_months|months|time/i.test(n)) || yCol;
  const eventCol = fields.find(f => /os_event|event|dead/i.test(f.name))?.name || grpCol;

  if (mode === 'survival') {
    return `options(scipen = 99)
library(survival)

t_val <- suppressWarnings(as.numeric(d[[${JSON.stringify(timeCol)}]]))
e_raw <- tolower(trimws(as.character(d[[${JSON.stringify(eventCol)}]])))
e_val <- e_raw %in% c("true", "1", "yes", "dead", "是", "死亡")
grp <- as.character(d[[${JSON.stringify(grpCol)}]])
grp[is.na(grp) | grp == ""] <- "Unspecified"

keep <- is.finite(t_val) & t_val > 0
d2 <- d[keep, , drop = FALSE]; t_val <- t_val[keep]; e_val <- e_val[keep]; grp <- grp[keep]

fit <- survfit(Surv(t_val, e_val) ~ grp)
sp <- split(seq_len(nrow(d2)), grp)
summary_df <- do.call(rbind, lapply(names(sp), function(g) {
  idx <- sp[[g]]
  data.frame(Group = g, N = length(idx), Events = sum(e_val[idx]), Median_Time = round(median(t_val[idx], na.rm = TRUE), 2), stringsAsFactors = FALSE)
}))
write.csv(summary_df, "summary.csv", row.names = FALSE, fileEncoding = "UTF-8")
cat("Total evaluable patients:", nrow(d2), "\\n")
print(summary_df)

draw <- function() {
  cols <- c("#1b5e4a", "#2b6cb0", "#c05621", "#6b46c1")
  par(mar = c(4.6, 4.8, 2.4, 1.2), bty = "l")
  plot(fit, col = cols[seq_along(sp)], lwd = 2.4, mark.time = TRUE,
       xlab = ${JSON.stringify(timeCol)}, ylab = "Survival Probability", main = "Kaplan-Meier Survival Curve")
  grid(col = "#e2e8f0", lty = 3)
  legend("bottomleft", legend = paste0(names(sp), " (n=", sapply(sp, length), ")"), col = cols[seq_along(sp)], lwd = 2.4, bty = "n")
}
clinsaber_svg("figure.svg", width = 8.2, height = 4.8); draw(); dev.off()
clinsaber_png("figure.png", width = 1230, height = 720, res = 150); draw(); dev.off()`;
  }

  if (mode === 'correlation') {
    return `options(scipen = 99)
x <- suppressWarnings(as.numeric(d[[${JSON.stringify(xCol)}]]))
y <- suppressWarnings(as.numeric(d[[${JSON.stringify(yCol)}]]))
keep <- is.finite(x) & is.finite(y)
x <- x[keep]; y <- y[keep]

ct_p <- if (length(x) >= 3) cor.test(x, y, method = "pearson") else list(estimate = NA, p.value = NA)
ct_s <- if (length(x) >= 3) suppressWarnings(cor.test(x, y, method = "spearman")) else list(estimate = NA, p.value = NA)

summary_df <- data.frame(
  Pair = paste(${JSON.stringify(xCol)}, "vs", ${JSON.stringify(yCol)}),
  N = length(x),
  Pearson_r = round(unname(ct_p$estimate), 4),
  Pearson_P = signif(ct_p$p.value, 4),
  Spearman_rho = round(unname(ct_s$estimate), 4),
  Spearman_P = signif(ct_s$p.value, 4),
  stringsAsFactors = FALSE
)
write.csv(summary_df, "summary.csv", row.names = FALSE, fileEncoding = "UTF-8")
print(summary_df)

draw <- function() {
  par(mar = c(4.6, 4.8, 2.4, 1.2), bty = "l")
  plot(x, y, pch = 19, col = "#1b5e4a99", xlab = ${JSON.stringify(xCol)}, ylab = ${JSON.stringify(yCol)},
       main = paste(${JSON.stringify(yCol)}, "vs", ${JSON.stringify(xCol)}, "(n =", length(x), ")"))
  if (length(x) >= 2 && sd(x) > 0) abline(lm(y ~ x), col = "#c05621", lwd = 2.2)
  grid(col = "#e2e8f0", lty = 3)
}
clinsaber_svg("figure.svg", width = 8.0, height = 4.8); draw(); dev.off()
clinsaber_png("figure.png", width = 1200, height = 720, res = 150); draw(); dev.off()`;
  }

  return `options(scipen = 99)
grp <- as.character(d[[${JSON.stringify(grpCol)}]])
grp[is.na(grp) | grp == ""] <- "Unspecified"
val <- suppressWarnings(as.numeric(d[[${JSON.stringify(yCol)}]]))
keep <- is.finite(val)
grp <- grp[keep]; val <- val[keep]

sp <- split(val, grp)
summary_df <- do.call(rbind, lapply(names(sp), function(g) {
  v <- sp[[g]]
  data.frame(
    Group = g,
    N = length(v),
    Mean = round(mean(v), 3),
    SD = if (length(v) > 1) round(sd(v), 3) else 0,
    Median = round(median(v), 3),
    IQR = if (length(v) > 1) round(IQR(v), 3) else 0,
    stringsAsFactors = FALSE
  )
}))
write.csv(summary_df, "summary.csv", row.names = FALSE, fileEncoding = "UTF-8")
cat("Cohort rows loaded:", nrow(d), "| Valid numeric observations:", length(val), "\\n")
print(summary_df)

draw <- function() {
  cols <- rep(c("#1b5e4a", "#2b6cb0", "#c05621", "#6b46c1"), length.out = length(sp))
  par(mar = c(4.8, 4.8, 2.4, 1.2), bty = "l")
  boxplot(sp, col = paste0(cols, "28"), border = cols, lwd = 2, las = 1,
          ylab = ${JSON.stringify(yCol)}, main = paste(${JSON.stringify(yCol)}, "by", ${JSON.stringify(grpCol)}))
  stripchart(sp, vertical = TRUE, method = "jitter", pch = 16, col = paste0(cols, "cc"), add = TRUE)
  grid(nx = NA, ny = NULL, col = "#e2e8f0", lty = 3)
}
clinsaber_svg("figure.svg", width = 8.2, height = 4.8); draw(); dev.off()
clinsaber_png("figure.png", width = 1230, height = 720, res = 150); draw(); dev.off()`;
}

type DryRunResult = {
  verified: boolean;
  testedRowCount: number;
  hasSummary: boolean;
  hasSvg: boolean;
  previewRows: Record<string, unknown>[];
  stdout: string;
  svgPreview?: string;
};

export function RStudioBench({
  scope,
  tables,
  onOpenAnalysis,
  onOpenTable,
  onRefresh,
  onError
}: {
  scope: string;
  tables: { id: string; name: string }[];
  onOpenAnalysis: (id: string) => void;
  onOpenTable: (id: string) => void;
  onRefresh: () => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const [tableId, setTableId] = useState(tables[0]?.id || '');
  const [datasetMeta, setDatasetMeta] = useState<{ count: number; fields: Field[] } | null>(null);
  const [scriptTitle, setScriptTitle] = useState('');
  const [rCode, setRCode] = useState('');
  const [running, setRunning] = useState(false);
  const [savingAnalysis, setSavingAnalysis] = useState(false);
  const [savingSkill, setSavingSkill] = useState(false);
  const [outputTab, setOutputTab] = useState<'plot' | 'table' | 'console'>('plot');
  const [result, setResult] = useState<DryRunResult | null>(null);
  const [savedBanner, setSavedBanner] = useState<{ text: string; analysisId?: string; tableId?: string } | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const initializedFor = useRef('');

  useEffect(() => {
    if (!tableId && tables[0]) setTableId(tables[0].id);
  }, [tables, tableId]);

  useEffect(() => {
    if (!tableId) return;
    let live = true;
    api<Dataset>(`${scope}/data?table=${encodeURIComponent(tableId)}`)
      .then(ds => {
        if (!live) return;
        setDatasetMeta({ count: ds.count, fields: ds.fields });
        if (initializedFor.current !== tableId) {
          initializedFor.current = tableId;
          setRCode(buildStarterRScript('summary', ds.fields));
          const tblName = tables.find(x => x.id === tableId)?.name || 'Cohort';
          setScriptTitle(t(`${tblName} · RStudio 自定义统计`, `${tblName} · RStudio custom analysis`));
        }
      })
      .catch(e => { if (live) onError((e as Error).message); });
    return () => { live = false; };
  }, [scope, tableId, tables, onError]);

  function insertFieldSnippet(fieldName: string) {
    const snippet = `d[[${JSON.stringify(fieldName)}]]`;
    const el = editorRef.current;
    if (!el) {
      setRCode(prev => prev + '\n' + snippet);
      return;
    }
    const start = el.selectionStart ?? rCode.length;
    const end = el.selectionEnd ?? rCode.length;
    const next = rCode.slice(0, start) + snippet + rCode.slice(end);
    setRCode(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + snippet.length, start + snippet.length);
    });
  }

  async function runDryRun() {
    if (!tableId || !rCode.trim()) return;
    setRunning(true);
    setSavedBanner(null);
    try {
      const out = await api<DryRunResult>(`${scope}/forge/dry-run`, 'POST', { tableId, rCode });
      setResult(out);
      if (out.svgPreview) setOutputTab('plot');
      else if (out.previewRows?.length) setOutputTab('table');
      else setOutputTab('console');
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  async function persistAsAnalysis() {
    if (!tableId || !rCode.trim()) return;
    setSavingAnalysis(true);
    try {
      const created = await api<Analysis & { precipitatedTables?: { tableId?: string }[] }>(`${scope}/analyses`, 'POST', {
        tableId,
        name: scriptTitle.trim() || t('RStudio 自定义脚本分析', 'RStudio Custom Script Analysis'),
        type: 'custom',
        code: rCode,
        autoSync: true,
        persistIntermediate: true
      });
      await onRefresh();
      setSavedBanner({
        text: t(`已存入「3 统计分析」并同步沉淀统计派生表（N=${created.n}）。`, `Saved to Statistics and precipitated derived summary table (N=${created.n}).`),
        analysisId: created.id,
        tableId: created.precipitatedTables?.[0]?.tableId
      });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSavingAnalysis(false);
    }
  }

  async function persistAsSkill() {
    if (!rCode.trim()) return;
    setSavingSkill(true);
    try {
      const name = scriptTitle.trim() || t('RStudio 自定义统计模板', 'RStudio Custom Statistical Skill');
      await api(`${scope}/skills`, 'POST', {
        name,
        category: '科研统计',
        description: t('由工具库 RStudio 编程台验证并固化的可复用 R 脚本', 'Reusable R script authored and verified in ClinSaber RStudio IDE'),
        rCode,
        global: true
      });
      await onRefresh();
      setSavedBanner({ text: t(`已固化为全局可复用医疗 Skill：「${name}」（可在左下角 + 菜单随时一键调用）。`, `Saved as reusable Medical Skill: "${name}".`) });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSavingSkill(false);
    }
  }

  const lineCount = rCode ? rCode.split('\n').length : 1;
  const previewCols = result?.previewRows?.[0] ? Object.keys(result.previewRows[0]) : [];

  return (
    <div className="specialist-bench rstudio-bench" aria-label={t('RStudio 交互式统计编程台', 'RStudio Interactive Statistical IDE')}>
      <div className="ide-toolbar">
        <div className="ide-toolbar-group">
          <label className="git-inline-label">
            {t('队列环境 d：', 'Cohort d:')}
            <select aria-label={t('选择 RStudio 绑定队列', 'Select cohort table d')} value={tableId} onChange={e => setTableId(e.target.value)}>
              {tables.map(tbl => <option key={tbl.id} value={tbl.id}>{tbl.name}</option>)}
            </select>
          </label>
          <input
            type="text"
            className="ide-title-input"
            aria-label={t('分析或 Skill 标题', 'Analysis or Skill title')}
            placeholder={t('命名此分析或 Skill…', 'Analysis / Skill title…')}
            value={scriptTitle}
            onChange={e => setScriptTitle(e.target.value)}
          />
        </div>
        <div className="ide-toolbar-group">
          {datasetMeta && (
            <div className="ide-template-pills" role="group" aria-label={t('R 脚本模板', 'R script templates')}>
              <button type="button" className="button compact" onClick={() => setRCode(buildStarterRScript('summary', datasetMeta.fields))}>
                {t('模板：分组描述+箱线图', 'Template: Group Summary')}
              </button>
              <button type="button" className="button compact" onClick={() => setRCode(buildStarterRScript('survival', datasetMeta.fields))}>
                {t('模板：KM 生存曲线', 'Template: KM Survival')}
              </button>
              <button type="button" className="button compact" onClick={() => setRCode(buildStarterRScript('correlation', datasetMeta.fields))}>
                {t('模板：双变量相关', 'Template: Correlation')}
              </button>
            </div>
          )}
        </div>
      </div>

      {datasetMeta && (
        <div className="rstudio-env-strip" aria-label={t('当前数据框变量环境', 'Dataframe environment variables')}>
          <span className="env-badge">
            <code>d</code> · {datasetMeta.count} {t('行', 'obs.')} × {datasetMeta.fields.length} {t('列（点击插入变量）：', 'vars (click to insert):')}
          </span>
          <div className="env-var-pills">
            {datasetMeta.fields.map(f => (
              <button
                key={f.id}
                type="button"
                className="env-var-chip"
                title={t(`点击在光标处插入 d[["${f.name}"]]`, `Insert d[["${f.name}"]] at cursor`)}
                onClick={() => insertFieldSnippet(f.name)}
              >
                <code>{f.name}</code>
                <small>{f.type === 'number' ? 'num' : f.type === 'boolean' ? 'bool' : 'chr'}</small>
              </button>
            ))}
          </div>
        </div>
      )}

      {savedBanner && (
        <div className="git-compare-banner">
          <span><Check size={14} /> {savedBanner.text}</span>
          <div className="bench-pills">
            {savedBanner.analysisId && (
              <button type="button" className="button compact primary" onClick={() => onOpenAnalysis(savedBanner.analysisId!)}>
                <ChartNoAxesCombined size={13} />{t('前往统计分析查看', 'View in Statistics')}
              </button>
            )}
            {savedBanner.tableId && (
              <button type="button" className="button compact" onClick={() => onOpenTable(savedBanner.tableId!)}>
                <Database size={13} />{t('查看沉淀派生表', 'View Derived Table')}
              </button>
            )}
          </div>
        </div>
      )}

      <div className="ide-split-grid">
        <div className="code-editor-pane">
          <div className="code-editor-bar">
            <span><Terminal size={13} /> analysis.R · {t(`共 ${lineCount} 行`, `${lineCount} lines`)} · R 4.6.2</span>
            <div className="ide-bar-actions">
              <button type="button" className="button compact primary" disabled={running || !tableId || !rCode.trim()} onClick={() => void runDryRun()}>
                {running ? <LoaderCircle size={13} className="spin" /> : <Play size={13} />}
                {t('试跑脚本 (Ctrl+Enter)', 'Run Script (Ctrl+Enter)')}
              </button>
              <button type="button" className="button compact" disabled={savingAnalysis || !tableId || !rCode.trim()} onClick={() => void persistAsAnalysis()}>
                {savingAnalysis ? <LoaderCircle size={13} className="spin" /> : <Database size={13} />}
                {t('存入统计库并落表', 'Save & Precipitate')}
              </button>
              <button type="button" className="button compact" disabled={savingSkill || !rCode.trim()} onClick={() => void persistAsSkill()}>
                {savingSkill ? <LoaderCircle size={13} className="spin" /> : <Sparkles size={13} />}
                {t('固化为 Skill', 'Save as Skill')}
              </button>
            </div>
          </div>
          <div className="code-editor-body">
            <div className="code-line-gutter" aria-hidden="true">
              {Array.from({ length: Math.min(lineCount, 999) }, (_, i) => <span key={i}>{i + 1}</span>)}
            </div>
            <textarea
              ref={editorRef}
              className="code-textarea"
              aria-label={t('RStudio 脚本代码区', 'RStudio script editor')}
              spellCheck={false}
              value={rCode}
              onChange={e => setRCode(e.target.value)}
              onKeyDown={e => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void runDryRun();
                }
              }}
            />
          </div>
        </div>

        <div className="rstudio-output-pane">
          <div className="code-editor-bar">
            <div className="rstudio-tabs" role="tablist">
              <button type="button" className={outputTab === 'plot' ? 'active' : ''} onClick={() => setOutputTab('plot')}>
                {t('绘图窗口 (Plots)', 'Plots')}
              </button>
              <button type="button" className={outputTab === 'table' ? 'active' : ''} onClick={() => setOutputTab('table')}>
                {t('汇总数据框 (summary.csv)', 'Summary Frame')}
              </button>
              <button type="button" className={outputTab === 'console' ? 'active' : ''} onClick={() => setOutputTab('console')}>
                {t('R 控制台 (Console)', 'R Console')}
              </button>
            </div>
            {result && <small>{t(`已验证 N=${result.testedRowCount}`, `Verified N=${result.testedRowCount}`)}</small>}
          </div>

          <div className="rstudio-output-body">
            {!result ? (
              <div className="ide-empty-hint">
                <Terminal size={22} />
                <p>{t('点击左侧「试跑脚本 (Ctrl+Enter)」，在本机隔离 R 4.6.2 沙箱中实时编译绘图与统计表。', 'Click "Run Script (Ctrl+Enter)" to execute against local R 4.6.2 and inspect plots, summary tables, and console output.')}</p>
              </div>
            ) : outputTab === 'plot' ? (
              result.svgPreview ? (
                <div className="rstudio-plot-canvas">
                  <img
                    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(result.svgPreview)}`}
                    alt={t('R 实时渲染统计矢量图', 'Live R SVG plot output')}
                  />
                </div>
              ) : (
                <div className="ide-empty-hint">
                  <p>{t('当前脚本未生成 figure.svg，可切换至「汇总数据框」或「R 控制台」查看输出。', 'No figure.svg produced by this script. Switch to Summary Frame or R Console.')}</p>
                </div>
              )
            ) : outputTab === 'table' ? (
              previewCols.length > 0 ? (
                <div className="md-table-wrap rstudio-df-wrap">
                  <table className="md-table">
                    <thead>
                      <tr>{previewCols.map(c => <th key={c}>{c}</th>)}</tr>
                    </thead>
                    <tbody>
                      {result.previewRows.map((row, idx) => (
                        <tr key={idx}>
                          {previewCols.map(c => <td key={c}>{String(row[c] ?? '')}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="ide-empty-hint">
                  <p>{t('当前脚本未输出 summary.csv 数据框。', 'No summary.csv written by this script.')}</p>
                </div>
              )
            ) : (
              <pre className="rstudio-console-pre">{result.stdout || t('R 脚本执行完毕（无控制台标准输出）。', 'R execution completed with no stdout output.')}</pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function CodeCompilerBench({
  scope,
  files,
  initialFileId,
  onOpenInBrowser,
  onBookmarkInBrowser,
  onRefresh,
  onError
}: {
  scope: string;
  files: ProjectFile[];
  initialFileId?: string | null;
  onOpenInBrowser?: (renderUrl: string, title: string) => void;
  onBookmarkInBrowser?: (renderUrl: string, title: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const editableFiles = files.filter(f => ['md', 'html', 'htm', 'txt'].includes(f.format));
  const [selectedFileId, setSelectedFileId] = useState<string>(initialFileId || editableFiles[0]?.id || '');
  const [code, setCode] = useState('');
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [creatingFormat, setCreatingFormat] = useState<'md' | 'html' | 'txt'>('md');
  const [newTitle, setNewTitle] = useState('');
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (initialFileId && editableFiles.some(f => f.id === initialFileId)) {
      setSelectedFileId(initialFileId);
    } else if (!selectedFileId && editableFiles[0]) {
      setSelectedFileId(editableFiles[0].id);
    }
  }, [initialFileId, editableFiles, selectedFileId]);

  const activeFile = editableFiles.find(f => f.id === selectedFileId) || null;

  useEffect(() => {
    if (!activeFile) {
      setCode('');
      setDirty(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setDirty(false);
    fetch(`/api${scope}/files/${activeFile.id}?raw=1`, { signal: ctrl.signal })
      .then(async res => {
        if (!res.ok) throw new Error(t('无法读取源码文件。', 'Failed to read source file.'));
        return new TextDecoder('utf-8').decode(await res.arrayBuffer());
      })
      .then(txt => {
        if (!ctrl.signal.aborted) setCode(txt);
      })
      .catch(e => {
        if (!ctrl.signal.aborted) onError((e as Error).message);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [scope, activeFile?.id]);

  async function saveCurrentFile() {
    if (!activeFile) return;
    setSaving(true);
    try {
      await api(`${scope}/files/${activeFile.id}`, 'PATCH', { text: code });
      setDirty(false);
      await onRefresh();
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function createSourceFile() {
    const title = newTitle.trim() || (creatingFormat === 'md' ? t('研究分析笔记', 'Research Notes') : creatingFormat === 'html' ? t('交互汇报看板', 'Interactive Report') : t('实验记录文本', 'Lab Log'));
    setCreating(true);
    try {
      const created = await api<ProjectFile>(`${scope}/files/create`, 'POST', { title, format: creatingFormat });
      setNewTitle('');
      await onRefresh();
      setSelectedFileId(created.id);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setCreating(false);
    }
  }

  const lineCount = code ? code.split('\n').length : 1;
  const byteSize = new TextEncoder().encode(code).length;
  const renderUrl = activeFile ? `${location.origin}/api${scope}/files/${activeFile.id}/render` : '';
  const isHtml = activeFile && ['html', 'htm'].includes(activeFile.format);
  const isMd = activeFile?.format === 'md';

  return (
    <div className="specialist-bench compiler-bench" aria-label={t('源码与标记语言编译器', 'Source & Markup Compiler IDE')}>
      <div className="ide-toolbar">
        <div className="ide-toolbar-group">
          <label className="git-inline-label">
            <FileCode2 size={14} />
            {t('当前源码文件：', 'Source File:')}
            <select
              aria-label={t('选择项目源码文件', 'Select project source file')}
              value={selectedFileId}
              onChange={e => setSelectedFileId(e.target.value)}
            >
              {editableFiles.length === 0 && <option value="">{t('（暂无源码文件，请在右侧新建）', '(No source files yet — create one →)')}</option>}
              {editableFiles.map(f => <option key={f.id} value={f.id}>{f.title} ({f.format.toUpperCase()})</option>)}
            </select>
          </label>
        </div>

        <div className="ide-toolbar-group">
          <select aria-label={t('新建文件格式', 'New file format')} value={creatingFormat} onChange={e => setCreatingFormat(e.target.value as 'md' | 'html' | 'txt')}>
            <option value="md">Markdown (.md)</option>
            <option value="html">HTML (.html)</option>
            <option value="txt">Plain Text (.txt)</option>
          </select>
          <input
            type="text"
            className="ide-title-input"
            aria-label={t('新源码文件名', 'New source file title')}
            placeholder={t('输入文件名新建…', 'New file title…')}
            value={newTitle}
            onChange={e => setNewTitle(e.target.value)}
          />
          <button type="button" className="button compact" disabled={creating} onClick={() => void createSourceFile()}>
            {creating ? <LoaderCircle size={13} className="spin" /> : <FilePlus2 size={13} />}
            {t('新建源码', 'New File')}
          </button>
        </div>
      </div>

      {!activeFile ? (
        <div className="ide-empty-hint">
          <Code2 size={24} />
          <p>{t('当前课题尚无 Markdown / HTML / TXT 源码文件。使用上方「新建源码」即可创建并实时双栏编译预览（新建文件会同步归档在「4 文稿库」中）。', 'No Markdown, HTML, or TXT files in this project yet. Use "New File" above to create one and compile live side-by-side.')}</p>
        </div>
      ) : (
        <div className="ide-split-grid">
          <div className="code-editor-pane">
            <div className="code-editor-bar">
              <span><Code2 size={13} /> {activeFile.title} · {t(`${lineCount} 行 · ${byteSize} B`, `${lineCount} lines · ${byteSize} B`)}</span>
              <div className="ide-bar-actions">
                <button
                  type="button"
                  className="button compact"
                  onClick={() => {
                    void navigator.clipboard.writeText(code);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1600);
                  }}
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}{copied ? t('已复制', 'Copied') : t('复制', 'Copy')}
                </button>
                <button type="button" className="button compact primary" disabled={!dirty || saving || loading} onClick={() => void saveCurrentFile()}>
                  {saving ? <LoaderCircle size={12} className="spin" /> : <Save size={12} />}
                  {dirty ? t('保存 (Ctrl+S)', 'Save (Ctrl+S)') : t('已同步', 'Saved')}
                </button>
              </div>
            </div>
            <div className="code-editor-body">
              <div className="code-line-gutter" aria-hidden="true">
                {Array.from({ length: Math.min(lineCount, 999) }, (_, i) => <span key={i}>{i + 1}</span>)}
              </div>
              <textarea
                className="code-textarea"
                aria-label={t(`${activeFile.title} 编译器源码编辑区`, `${activeFile.title} compiler editor`)}
                spellCheck={false}
                value={code}
                onChange={e => { setCode(e.target.value); setDirty(true); }}
                onKeyDown={e => {
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                    e.preventDefault();
                    if (dirty) void saveCurrentFile();
                  }
                }}
              />
            </div>
          </div>

          <div className="code-live-preview">
            <div className="code-editor-bar">
              <span>
                {isHtml ? <Globe size={13} /> : <Eye size={13} />}
                {' '}
                {isMd
                  ? t('Markdown 实时排版编译输出', 'Live Compiled Markdown Output')
                  : isHtml
                    ? t('HTML 安全沙盒实时渲染', 'Sandboxed Live HTML Output')
                    : t('纯文本输出与结构统计', 'Plain Text Output')}
              </span>
              {isHtml && (
                <div className="ide-bar-actions">
                  {onOpenInBrowser && (
                    <button type="button" className="button compact" onClick={() => onOpenInBrowser(renderUrl, activeFile.title)}>
                      <Globe size={12} />{t('在浏览器库打开', 'Open in Browser')}
                    </button>
                  )}
                  {onBookmarkInBrowser && (
                    <button type="button" className="button compact" onClick={() => void onBookmarkInBrowser(renderUrl, activeFile.title)}>
                      <BookmarkPlus size={12} />{t('收藏渲染页', 'Bookmark')}
                    </button>
                  )}
                </div>
              )}
            </div>
            {isMd ? (
              <div className="markdown-split-scroll">
                {code.trim() ? <MarkdownView text={code} /> : <p className="quiet-hint">{t('在左侧输入 Markdown 源码，此处实时渲染学术排版。', 'Type Markdown on the left to preview live formatted output.')}</p>}
              </div>
            ) : isHtml ? (
              <iframe
                title={t(`${activeFile.title} 沙盒渲染预览`, `${activeFile.title} sandboxed preview`)}
                srcDoc={withSandboxedHtmlCsp(code)}
                sandbox="allow-scripts"
                className="html-live-iframe"
              />
            ) : (
              <pre className="rstudio-console-pre compiler-txt-pre">{code}</pre>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function parseMeasurement(value: string) {
  const measurement = Number(value);
  return value.trim() && Number.isFinite(measurement) && measurement >= 0 ? measurement : null;
}

function diameterProduct(longDiameter: string, shortDiameter: string) {
  const long = parseMeasurement(longDiameter);
  const short = parseMeasurement(shortDiameter);
  if (long === null || short === null) return null;
  const product = long * short;
  return Number.isFinite(product) ? product : null;
}

export function LesionMeasurementCalculator() {
  const { lang, t } = useI18n();
  const calculatorId = useId();
  const [mode, setMode] = useState<'product' | 'sum'>('product');
  const [measurements, setMeasurements] = useState({
    baseline: { long: '', short: '', sum: '' },
    followup: { long: '', short: '', sum: '' }
  });
  const [copyStatus, setCopyStatus] = useState<'idle' | 'copied' | 'failed'>('idle');

  const isProduct = mode === 'product';
  const productLabel = t('单病灶双径乘积', 'Single-lesion diameter product');
  const sumLabel = t('靶病灶径线总和（SLD）', 'Sum of target lesion diameters (SLD)');
  const baseline = isProduct
    ? diameterProduct(measurements.baseline.long, measurements.baseline.short)
    : parseMeasurement(measurements.baseline.sum);
  const followup = isProduct
    ? diameterProduct(measurements.followup.long, measurements.followup.short)
    : parseMeasurement(measurements.followup.sum);
  const difference = baseline !== null && followup !== null ? followup - baseline : null;
  const relativeChange = difference !== null && baseline !== null && baseline > 0 ? difference / baseline : null;
  const unit = isProduct ? 'mm²' : 'mm';

  const locale = lang === 'zh' ? 'zh-CN' : 'en';
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const percentFormatter = new Intl.NumberFormat(locale, {
    style: 'percent', signDisplay: 'exceptZero', maximumFractionDigits: 2
  });
  const formatMeasurement = (value: number | null) => value === null ? '—' : `${formatter.format(value)} ${unit}`;
  const changeText = relativeChange !== null && Number.isFinite(relativeChange)
    ? percentFormatter.format(relativeChange)
    : baseline === 0 && followup !== null ? t('基线为 0', 'Baseline is zero') : '—';
  const results = [
    { label: t('基线测量值', 'Baseline measurement'), value: formatMeasurement(baseline) },
    { label: t('随访测量值', 'Follow-up measurement'), value: formatMeasurement(followup) },
    { label: t('差值（随访 − 基线）', 'Difference (follow-up − baseline)'), value: formatMeasurement(difference) },
    { label: t('较基线变化', 'Change from baseline'), value: changeText }
  ];

  const periods = [
    { key: 'baseline', label: t('基线', 'Baseline') },
    { key: 'followup', label: t('随访', 'Follow-up') }
  ] as const;
  const fields = isProduct ? [
    { key: 'long', label: t('长径（mm）', 'Long diameter (mm)') },
    { key: 'short', label: t('垂直短径（mm）', 'Perpendicular diameter (mm)') }
  ] as const : [
    { key: 'sum', label: t('径线总和（mm）', 'Sum of diameters (mm)') }
  ] as const;

  async function copyMeasurements() {
    if (difference === null) return;
    const summary = [
      isProduct ? productLabel : sumLabel,
      ...results.map(result => `${result.label}\t${result.value}`)
    ];
    try {
      await navigator.clipboard.writeText(summary.join('\n'));
      setCopyStatus('copied');
    } catch (e) {
      console.warn('Clipboard write failed', e);
      setCopyStatus('failed');
    }
  }

  return (
    <div className="specialist-bench spd-bench">
      <div className="bench-toolbar">
        <div className="browser-mode-switch" role="group" aria-label={t('测量方式', 'Measurement method')}>
          <button type="button" aria-pressed={isProduct} className={isProduct ? 'active' : ''}
            onClick={() => { setMode('product'); setCopyStatus('idle'); }}>
            {productLabel}
          </button>
          <button type="button" aria-pressed={!isProduct} className={!isProduct ? 'active' : ''}
            onClick={() => { setMode('sum'); setCopyStatus('idle'); }}>
            {sumLabel}
          </button>
        </div>
        <button type="button" className="button compact" disabled={difference === null} onClick={copyMeasurements} aria-live="polite">
          {copyStatus === 'copied' ? <Check size={13} /> : <Copy size={13} />}
          {copyStatus === 'copied' ? t('已复制测量结果', 'Measurements copied') : t('复制测量结果', 'Copy measurements')}
        </button>
      </div>

      <div className="spd-inputs">
        {periods.map(({ key: period, label }) => (
          <fieldset key={period}>
            <legend>{label}</legend>
            {fields.map(({ key: field, label: fieldLabel }) => {
              const fieldId = `${calculatorId}-${period}-${field}`;
              const value = measurements[period][field];
              const invalid = value !== '' && parseMeasurement(value) === null;
              return (
                <div className="spd-input" key={field}>
                  <label htmlFor={fieldId}>{fieldLabel}</label>
                  <input
                    id={fieldId}
                    type="number"
                    min="0"
                    step="any"
                    value={value}
                    aria-invalid={invalid}
                    aria-describedby={invalid ? `${fieldId}-error` : undefined}
                    onChange={event => {
                      const next = event.target.value;
                      setMeasurements(current => ({
                        ...current,
                        [period]: { ...current[period], [field]: next }
                      }));
                      setCopyStatus('idle');
                    }}
                  />
                  {invalid && (
                    <small className="spd-input-error" id={`${fieldId}-error`}>
                      {t('请输入非负数。', 'Enter a non-negative number.')}
                    </small>
                  )}
                </div>
              );
            })}
          </fieldset>
        ))}
      </div>

      <dl className="spd-results" aria-live="polite">
        {results.map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {copyStatus === 'failed' && (
        <p className="spd-copy-error" role="status">{t('复制失败，请手动选择测量结果并复制。', 'Could not copy. Select the measurements to copy them manually.')}</p>
      )}
    </div>
  );
}

export function ExplicitEvidenceVerifierBench({
  scope,
  tables,
  onJumpPaper,
  onOpenTable,
  onRefresh,
  onError
}: {
  scope: string;
  tables: { id: string; name: string }[];
  onJumpPaper: (paperId: string) => void;
  onOpenTable?: (tableId: string) => void;
  onRefresh?: () => Promise<void>;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const [tableId, setTableId] = useState(tables[0]?.id || '');
  const [packId, setPackId] = useState<string>('auto');
  const [packs, setPacks] = useState<{ id: string; name: string; nameEn?: string; specialty?: string }[]>([]);
  const [report, setReport] = useState<{
    tableName: string;
    activePacks?: { id: string; name: string; nameEn?: string }[];
    summary: { totalChecked: number; consistent: number; conflicts: number; borderlineQc: number; incomplete: number };
    cases: {
      rowId: number;
      caseLabel: string;
      overall: string;
      checks: { domain: string; state: string; detail: string; citation: { paperId: string; paperTitle: string; evidenceTier: string; claimStatement?: string } }[];
    }[];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [precipitating, setPrecipitating] = useState(false);
  const [selectedCase, setSelectedCase] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    api<{ id: string; name: string; nameEn?: string; specialty?: string }[]>(`${scope}/verifier/packs`)
      .then(list => { if (live) setPacks(list); })
      .catch(e => console.warn('Verifier pack list failed to load', e));
    return () => { live = false; };
  }, [scope]);

  async function runVerify(targetTable = tableId, targetPack = packId) {
    if (!targetTable) return;
    setLoading(true);
    try {
      const res = await fetch(`/api${scope}/verifier?table=${encodeURIComponent(targetTable)}&pack=${encodeURIComponent(targetPack)}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('核验失败', 'Verification failed'));
      setReport(data);
      setSelectedCase(data.cases?.[0]?.rowId ?? null);
    } catch (e) { onError((e as Error).message); }
    finally { setLoading(false); }
  }

  async function precipitateToData() {
    if (!tableId) return;
    setPrecipitating(true);
    try {
      const res = await api<{ precipitatedTable?: { projectTableId?: string } }>(
        `${scope}/plugins/${encodeURIComponent('plugin:evidence-verifier-sync')}/run`,
        'POST',
        { tableId, packId }
      );
      if (onRefresh) await onRefresh();
      if (res.precipitatedTable?.projectTableId && onOpenTable) {
        onOpenTable(res.precipitatedTable.projectTableId);
      }
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setPrecipitating(false);
    }
  }

  const activeCase = report?.cases.find(c => c.rowId === selectedCase) || report?.cases[0];
  const stateLabel: Record<string, string> = {
    SUPPORTED: t('SUPPORTED · 满足在用判据', 'SUPPORTED · Matches active criteria'),
    CONFLICTING_EVIDENCE: t('CONFLICT · 证据/分级冲突', 'CONFLICT · Guideline discrepancy'),
    INDETERMINATE_QC: t('INDETERMINATE · 灰区质控预警', 'INDETERMINATE · Borderline QC'),
    UNKNOWN_NOT_TESTED: t('UNKNOWN · 待补测证据', 'UNKNOWN · Missing biomarker')
  };

  return (
    <div className="specialist-bench verifier-bench">
      <div className="bench-toolbar">
        <div className="bench-pills">
          <select aria-label={t('选择待核验项目表', 'Select cohort table to verify')} value={tableId} onChange={e => { setTableId(e.target.value); void runVerify(e.target.value, packId); }}>
            {tables.map(tbl => <option key={tbl.id} value={tbl.id}>{tbl.name}</option>)}
          </select>
          <select aria-label={t('选择临床证据规则包', 'Select clinical rule pack')} value={packId} onChange={e => { setPackId(e.target.value); if (report) void runVerify(tableId, e.target.value); }}>
            <option value="auto">{t('规则包：自动按表结构识别', 'Rule Pack: Auto-detect by Schema')}</option>
            {packs.map(pk => <option key={pk.id} value={pk.id}>{t(pk.name, pk.nameEn || pk.name)}</option>)}
          </select>
          <button className="button primary compact" disabled={loading || !tableId} onClick={() => void runVerify(tableId, packId)}>
            {loading ? t('正在逐例核验…', 'Verifying cases…') : t('执行显式证据核验 V(X, Y, K_v)', 'Run Evidence Verification V(X, Y, K_v)')}
          </button>
          <button className="button compact" disabled={precipitating || !tableId} onClick={() => void precipitateToData()}>
            {precipitating ? <LoaderCircle size={13} className="spin" /> : <Database size={13} />}
            {t('沉淀核验结果至数据库中间表', 'Precipitate Verified Table')}
          </button>
        </div>
        <span className="bench-badge">
          {report?.activePacks?.[0]
            ? t(`当前激活：${report.activePacks[0].id}`, `Active: ${report.activePacks[0].id}`)
            : t('多专科声明式规则引擎', 'Multi-Specialty Rule Engine')}
        </span>
      </div>

      {!report ? (
        <p className="quiet-hint">
          {t(
            '选择上方项目表并点击「执行显式证据核验」，系统将逐例比对患者分子/病理观测值与文献库中的显式医学主张（WHO CNS5 / cIMPACT-NOW / dMMR-POLE 超突变 / RANO），并支持一键沉淀为数据库中间表。',
            'Select a project cohort table above and run verification to check patient molecular/pathological observations against explicit literature claims (WHO CNS5 / cIMPACT-NOW / dMMR-POLE / RANO) and precipitate an intermediate table.'
          )}
        </p>
      ) : (
        <>
          <div className="verifier-kpis">
            <div><strong>{report.summary.totalChecked}</strong><span>{t('核验总例数', 'Total Checked')}</span></div>
            <div className="ok"><strong>{report.summary.consistent}</strong><span>{t('证据完全一致', 'Consistent')}</span></div>
            <div className="conflict"><strong>{report.summary.conflicts}</strong><span>{t('分级/诊断冲突', 'Conflicts')}</span></div>
            <div className="qc"><strong>{report.summary.borderlineQc}</strong><span>{t('灰区质控预警', 'Borderline QC')}</span></div>
            <div className="missing"><strong>{report.summary.incomplete}</strong><span>{t('关键证据缺失', 'Incomplete')}</span></div>
          </div>

          <div className="verifier-columns">
            <div className="verifier-case-list">
              {report.cases.map(c => (
                <button
                  key={c.rowId}
                  className={'verifier-case-btn ' + (activeCase?.rowId === c.rowId ? 'active ' : '') + c.overall.toLowerCase()}
                  onClick={() => setSelectedCase(c.rowId)}
                >
                  <b>{c.caseLabel}</b>
                  <small>
                    {c.overall === 'CONFLICT_REQUIRES_REVIEW'
                      ? t('冲突待复核', 'Conflict')
                      : c.overall === 'QC_BORDERLINE'
                        ? t('灰区质控', 'Borderline')
                        : c.overall === 'INCOMPLETE_EVIDENCE'
                          ? t('待补测', 'Incomplete')
                          : t('一致', 'Consistent')}
                  </small>
                </button>
              ))}
            </div>

            {activeCase && (
              <div className="verifier-case-detail">
                <h4>{t(`病例 ${activeCase.caseLabel} · 条件级证据裁定明细`, `Case ${activeCase.caseLabel} · Rule-Level Verdict Details`)}</h4>
                {activeCase.checks.map((chk, idx) => (
                  <div className={'verify-check-card ' + chk.state.toLowerCase()} key={idx}>
                    <div className="verify-check-top">
                      <strong>{chk.domain}</strong>
                      <span className={'verify-state-pill ' + chk.state.toLowerCase()}>{stateLabel[chk.state] || chk.state}</span>
                    </div>
                    <p>{chk.detail}</p>
                    <div className="verify-citation">
                      <span className={'tier-badge ' + chk.citation.evidenceTier}>
                        {chk.citation.evidenceTier === 'in_use' ? t('在用标准', 'In-Use Standard') : t('前沿探索', 'Exploratory')}
                      </span>
                      <button type="button" className="link-inline" onClick={() => onJumpPaper(chk.citation.paperId)}>
                        {chk.citation.paperTitle}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
