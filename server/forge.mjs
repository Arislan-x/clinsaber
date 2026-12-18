import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Papa from 'papaparse';
import { get } from './store.mjs';
import { projectOf, projectDataset, sourceDataset, sourceProtection, resolveTable, summarizeDatasetPrivacy, isSensitiveDatasetField, safeSummaryRows, sensitiveNamePattern, screenRowsForSensitiveValues, screenTextForSensitiveValues } from './projects.mjs';
import { executeR } from './analysis.mjs';
import { auditRSource, assertRSourceSafe, referencedColumnsOf, formatAuditViolations, sanitizedEnv } from './r-audit.mjs';
import { saveSkill } from './skills.mjs';
import { registerPlugin } from './plugins.mjs';
import { isProviderConfigured, providerHeaders, redactProviderError } from './provider.mjs';

export { auditRSource, assertRSourceSafe, sanitizedEnv };

function synthesizeOfflineRTemplate(goal, fields = []) {
  const numFields = fields.filter(f => f.type === 'number' && !isSensitiveDatasetField(f)).map(f => f.name);
  const catFields = fields.filter(f => f.type !== 'number' && !isSensitiveDatasetField(f) && !/^(patient_id|case_id|sample_id|specimen_id|notes)$/i.test(f.name)).map(f => f.name);
  const numCol = numFields.find(n => /os_months|months|age|calibrated_score|tmb/i.test(n)) || numFields[0] || '';
  const grpCol = catFields.find(n => /group|idh_status|who_grade|methylation_class|followup_status/i.test(n)) || catFields[0] || fields[0]?.name || 'id';
  const text = String(goal || '').toLowerCase();

  if (/生存|survival|km|亚组|kaplan/.test(text) && numFields.some(n => /months|time/i.test(n))) {
    const tCol = numFields.find(n => /os_months|months|pfs_months|time/i.test(n)) || numCol;
    const eCol = fields.find(f => /os_event|event|dead|status/i.test(f.name))?.name || grpCol;
    return `options(scipen=99)
library(survival)
t_v <- suppressWarnings(as.numeric(d[[${JSON.stringify(tCol)}]]))
e_raw <- tolower(trimws(as.character(d[[${JSON.stringify(eCol)}]])))
e_v <- e_raw %in% c("true","1","yes","dead","是","死亡")
keep <- is.finite(t_v) & t_v > 0
d2 <- d[keep, , drop=FALSE]; t_v <- t_v[keep]; e_v <- e_v[keep]
grp <- as.character(d2[[${JSON.stringify(grpCol)}]]); grp[is.na(grp)|grp==""] <- "Unspecified"
sp <- split(seq_len(nrow(d2)), grp)
summary <- do.call(rbind, lapply(names(sp), function(g) {
  idx <- sp[[g]]
  sf <- survfit(Surv(t_v[idx], e_v[idx]) ~ 1)
  med <- unname(summary(sf)$table["median"])
  data.frame(Subgroup=g, N=length(idx), Events=sum(e_v[idx]), Event_Rate=paste0(round(mean(e_v[idx])*100,1),"%"), Median_Survival=ifelse(is.na(med), NA, round(med,2)), stringsAsFactors=FALSE)
}))
write.csv(summary, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
cols <- rep(c("#1b5e4a","#2b6cb0","#c05621","#6b46c1","#b83280"), length.out=length(sp))
fit <- survfit(Surv(t_v, e_v) ~ grp)
draw <- function() {
  par(mar=c(4.6,4.8,2.4,1.2), bty="l")
  plot(fit, col=cols, lwd=2.6, mark.time=TRUE, xlab=paste0(${JSON.stringify(tCol)}, " (months)"), ylab="Survival Probability", main="Custom Forged Subgroup Survival Curve")
  grid(col="#e2e8f0", lty=3)
  legend("bottomleft", legend=paste0(names(sp), " (n=", sapply(sp, length), ")"), col=cols, lwd=2.5, cex=0.85, bty="n")
}
clinsaber_svg("figure.svg", width=8.2, height=5.0); draw(); dev.off()
clinsaber_png("figure.png", width=1230, height=750, res=150); draw(); dev.off()
`;
  }

  return `options(scipen=99)
grp <- as.character(d[[${JSON.stringify(grpCol)}]])
grp[is.na(grp) | grp == ""] <- "Unspecified"
sp <- split(d, grp)
num_col <- ${JSON.stringify(numCol)}
summary <- do.call(rbind, lapply(names(sp), function(g) {
  sub <- sp[[g]]
  row <- data.frame(Stratum=g, N=nrow(sub), Share_Pct=round(nrow(sub)*100/max(1,nrow(d)),1), stringsAsFactors=FALSE)
  if (nzchar(num_col) && num_col %in% names(sub)) {
    v <- suppressWarnings(as.numeric(sub[[num_col]]))
    v <- v[is.finite(v)]
    row$Mean <- if(length(v)) round(mean(v), 2) else NA
    row$SD <- if(length(v) > 1) round(sd(v), 2) else 0
    row$Median <- if(length(v)) round(median(v), 2) else NA
    row$IQR <- if(length(v) > 1) round(IQR(v), 2) else 0
  }
  row
}))
write.csv(summary, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")
derived <- data.frame(Row_Index=seq_len(nrow(d)), Forged_Stratum=grp, stringsAsFactors=FALSE)
if (nzchar(num_col) && num_col %in% names(d)) derived[[num_col]] <- suppressWarnings(as.numeric(d[[num_col]]))
write.csv(derived, "derived.csv", row.names=FALSE, fileEncoding="UTF-8")
cols <- rep(c("#1b5e4a","#2b6cb0","#c05621","#6b46c1","#2c7a7b"), length.out=length(sp))
draw <- function() {
  par(mar=c(5.2,4.8,2.5,1.2), bty="l")
  if (nzchar(num_col) && num_col %in% names(d)) {
    vals <- lapply(sp, function(x) suppressWarnings(as.numeric(x[[num_col]])))
    boxplot(vals, col=paste0(cols, "33"), border=cols, lwd=2, las=1, ylab=num_col, main="Forged Stratified Distribution & Effect Summary")
    grid(nx=NA, ny=NULL, col="#e2e8f0", lty=3)
  } else {
    cnt <- sapply(sp, nrow)
    barplot(cnt, col=paste0(cols, "88"), border=cols, las=1, ylab="Records (N)", main="Forged Cohort Stratum Breakdown")
  }
}
clinsaber_svg("figure.svg", width=8.2, height=4.8); draw(); dev.off()
clinsaber_png("figure.png", width=1230, height=720, res=150); draw(); dev.off()
`;
}

function extractRCode(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  const fenced = str.match(/```(?:r|R)?\s*\r?\n([\s\S]*?)```/);
  if (fenced?.[1]?.trim()) return fenced[1].trim();
  return str.replace(/^```(?:r|R)?\s*/i, '').replace(/\s*```$/, '').trim();
}

async function parseResponsesText(res) {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/event-stream') && res.body) {
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let acc = '';
    let fallbackDone = '';
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx).replace(/\r$/, '');
        buf = buf.slice(idx + 1);
        if (!line.startsWith('data:')) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === '[DONE]') continue;
        try {
          const ev = JSON.parse(dataStr);
          if (ev.type === 'response.output_text.delta' && ev.delta) acc += ev.delta;
          else if (ev.type === 'response.output_text.done' && ev.text) fallbackDone = ev.text;
          else if (ev.type === 'response.completed' && !acc && !fallbackDone && Array.isArray(ev.response?.output)) {
            fallbackDone = ev.response.output
              .filter(i => i.type === 'message')
              .flatMap(i => i.content || [])
              .filter(c => c.type === 'output_text')
              .map(c => c.text)
              .join('\n');
          }
        } catch { }
      }
    }
    return acc || fallbackDone;
  }
  const json = await res.json();
  return json.output_text || (json.output || []).flatMap(i => i.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('\n');
}

async function generateRCodeWithModel(provider, { goal, schemaSummary, repairError = '', previousCode = '', signal }) {
  const sys = [
    `You are ClinSaber's Self-Evolving R Skill & Plugin Compiler.`,
    `Write clean, base-R (plus survival package if needed) code for a clinical dataset already loaded in variable \`d\` (from cohort.csv).`,
    `STRICT CONTRACT:`,
    `1. Do NOT call read.csv("cohort.csv") because ClinSaber automatically prepends cohort loading into \`d\`.`,
    `2. Always write a tidy summary data.frame to "summary.csv" using write.csv(..., "summary.csv", row.names=FALSE, fileEncoding="UTF-8").`,
    `3. Render publication-grade plots to BOTH clinsaber_svg("figure.svg", width=8.2, height=4.8) AND clinsaber_png("figure.png", width=1230, height=720, res=150).`,
    `4. Optionally write row-level enriched output to "derived.csv" if appropriate.`,
    `5. Handle missing values (NA / empty strings) defensively so the script never crashes on edge cohorts.`,
    `6. Output ONLY raw executable R code with no markdown fences.`
  ].join('\n');

  const userPrompt = [
    `User clinical/statistical requirement:\n${goal}`,
    `Privacy-safe table schema & field distribution:\n${JSON.stringify({ fields: schemaSummary.fields, fieldSummaries: schemaSummary.fieldSummaries, count: schemaSummary.count }, null, 2)}`,
    ...(repairError
      ? [`Previous R candidate failed dry-run verification with error:\n${repairError}\n\nPrevious R code:\n${previousCode}\n\nFix the R script strictly using existing column names in \`d\` and output ONLY valid R code.`]
      : [])
  ].join('\n\n');
  const timeout = AbortSignal.timeout(75000);
  const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;

  if (provider.wireApi === 'responses') {
    const res = await fetch(`${provider.baseUrl}/responses`, {
      method: 'POST',
      headers: providerHeaders(provider),
      body: JSON.stringify({
        model: provider.model,
        input: [{ role: 'system', content: sys }, { role: 'user', content: userPrompt }],
        store: provider.storeResponses === true,
        ...(provider.reasoningEffort && provider.reasoningEffort !== 'default' ? { reasoning: { effort: provider.reasoningEffort } } : {})
      }),
      signal: requestSignal
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`模型生成代码失败 (${res.status})：${redactProviderError(detail, provider).slice(0, 200)}`);
    }
    return extractRCode(await parseResponsesText(res));
  }

  const res = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: providerHeaders(provider),
    body: JSON.stringify({
      model: provider.model,
      messages: [{ role: 'system', content: sys }, { role: 'user', content: userPrompt }],
      temperature: 0.15
    }),
    signal: requestSignal
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`模型生成代码失败 (${res.status})：${redactProviderError(detail, provider).slice(0, 200)}`);
  }
  const json = await res.json();
  return extractRCode(json.choices?.[0]?.message?.content || '');
}

export function auditForgedRCode(rCode, fields = []) {
  const raw = String(rCode || '');
  const result = auditRSource(raw);
  const blockedReasons = result.violations.map(v => `第 ${v.line} 行：${v.message || v.rule}`);
  const knownNames = (fields || []).map(f => (typeof f === 'string' ? f : f?.name)).filter(Boolean);
  const referencedColumns = referencedColumnsOf(raw, knownNames);

  return {
    ok: result.ok,
    violations: result.violations,
    blockedReasons,
    referencedColumns
  };
}

export async function dryRunVerifyRCode(projectId, { tableId, rCode }) {
  const dataset = await projectDataset(projectId, tableId);
  if (!dataset.rows.length) throw new Error('当前验证表为空，请先选择含记录的数据表进行沙箱试跑。');
  const cleanBody = String(rCode || '').replace(/^\s*d\s*<-\s*read\.csv\(["']cohort\.csv["'][^\n]*\)\r?\n?/, '');
  const staticAudit = auditForgedRCode(cleanBody, dataset.fields);
  if (!staticAudit.ok) {
    throw Object.assign(
      new Error(`Forge R 沙箱安全审计拦截：${formatAuditViolations(staticAudit.violations)}`),
      { status: 400, violations: staticAudit.violations }
    );
  }

  const tmp = mkdtempSync(path.join(os.tmpdir(), 'clinsaber-forge-dryrun-'));
  try {
    writeFileSync(path.join(tmp, 'cohort.csv'), Papa.unparse(dataset.rows), 'utf8');
    const header = 'd <- read.csv("cohort.csv", stringsAsFactors=FALSE, fileEncoding="UTF-8", encoding="UTF-8", check.names=FALSE)\n';
    const prot = dataset.sourceId ? (() => { try { return sourceProtection(dataset.sourceId); } catch { return null; } })() : null;
    const isSchemaOnly = dataset.privacyMode === 'schema_only' || prot?.privacyMode === 'schema_only';
    let rawStdout = '';
    try {
      rawStdout = String(await executeR(header + cleanBody, tmp) || '');
    } catch (rErr) {
      if (isSchemaOnly) {
        const rootDs = prot?.rootId ? await sourceDataset(prot.rootId).catch(() => dataset) : dataset;
        const screenedErr = screenTextForSensitiveValues(String(rErr?.message || ''), [rootDs, dataset]);
        const customPrint = /\b(stop|warning|message|cat|print|dput|writeLines)\s*\(/.test(cleanBody);
        const safeErrMsg = (screenedErr.redacted > 0 || customPrint)
          ? 'R 分析失败：[schema_only 隐私保护模式已屏蔽 Forge 试跑异常输出，请仅使用字段结构编写统计代码]'
          : screenedErr.text;
        throw new Error(safeErrMsg);
      }
      throw rErr;
    }
    const hasSummary = existsSync(path.join(tmp, 'summary.csv'));
    const hasSvg = existsSync(path.join(tmp, 'figure.svg'));
    const hasDerived = existsSync(path.join(tmp, 'derived.csv'));
    const allSummaryRows = hasSummary
      ? Papa.parse(readFileSync(path.join(tmp, 'summary.csv'), 'utf8'), { header: true, skipEmptyLines: true, dynamicTyping: true }).data
      : [];
    const allDerivedRows = hasDerived
      ? Papa.parse(readFileSync(path.join(tmp, 'derived.csv'), 'utf8'), { header: true, skipEmptyLines: true, dynamicTyping: true }).data
      : [];

    let stdoutOut = rawStdout.slice(0, 2400);
    let svgPreview = hasSvg
      ? readFileSync(path.join(tmp, 'figure.svg'), 'utf8').slice(0, 300000)
      : '';
    let stdoutRedacted = 0;
    let svgRedacted = 0;
    let phiSafeSummary = true;

    if (dataset.privacyMode === 'schema_only') {
      if (allSummaryRows.length > 0) {
        const summaryCols = Object.keys(allSummaryRows[0] || {});
        const badHeaders = summaryCols.filter(k => sensitiveNamePattern.test(k));
        const screenedSummary = screenRowsForSensitiveValues(allSummaryRows, [dataset]);
        if (badHeaders.length > 0 || safeSummaryRows(allSummaryRows).length < allSummaryRows.length || screenedSummary.redacted > 0) {
          throw new Error(`Forge 隐私门控拦截：schema_only 模式下 summary.csv 严禁输出患者标识或敏感明细列/值（${badHeaders.join(', ') || '检测到受保护原始值'}）。请仅输出聚合统计量。`);
        }
      }
      if (allDerivedRows.length > 0) {
        const derivedCols = Object.keys(allDerivedRows[0] || {});
        const badDerivedHeaders = derivedCols.filter(k => sensitiveNamePattern.test(k));
        const screenedDerived = screenRowsForSensitiveValues(allDerivedRows, [dataset]);
        if (badDerivedHeaders.length > 0 || screenedDerived.redacted > 0) {
          throw new Error(`Forge 隐私门控拦截：schema_only 模式下 derived.csv 严禁输出患者标识或敏感明细列/值（${badDerivedHeaders.join(', ') || '检测到受保护原始值'}）。请移除敏感列后重试。`);
        }
      }
      if (stdoutOut) {
        const screenedOut = screenTextForSensitiveValues(stdoutOut, [dataset]);
        stdoutOut = screenedOut.text;
        stdoutRedacted = screenedOut.redacted;
      }
      if (svgPreview) {
        const screenedSvg = screenTextForSensitiveValues(svgPreview, [dataset]);
        svgPreview = screenedSvg.text;
        svgRedacted = screenedSvg.redacted;
      }
      phiSafeSummary = stdoutRedacted === 0 && svgRedacted === 0;
    }

    const previewRows = allSummaryRows.slice(0, 12);
    return {
      verified: true,
      testedRowCount: dataset.rows.length,
      hasSummary,
      hasSvg,
      hasDerived,
      previewRows,
      svgPreview,
      stdout: stdoutOut,
      cleanRCode: cleanBody,
      auditCard: {
        runnable: true,
        shellAndNetworkIsolated: false,
        sandboxContained: false,
        staticAuditPassed: true,
        envSanitized: true,
        phiSafeSummary,
        redactedCounts: { stdout: stdoutRedacted, svg: svgRedacted },
        note: '临时工作目录 + 静态审计，非 OS 级沙箱',
        privacyMode: dataset.privacyMode || 'full',
        referencedColumns: staticAudit.referencedColumns
      }
    };
  } finally {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { }
  }
}

export async function forgeArtifact(projectId, {
  kind = 'skill',
  name,
  category = '科研统计',
  description = '',
  goal = '',
  rCode = '',
  promptTemplate = '',
  inputs = ['data'],
  outputs = ['data', 'analysis', 'document'],
  tableId,
  global = true,
  verify = true,
  requireModel = false,
  signal
} = {}, actor = 'human') {
  projectOf(projectId);
  const table = resolveTable(projectId, tableId);
  const dataset = await projectDataset(projectId, table.id);
  const schemaSafe = summarizeDatasetPrivacy(dataset);

  let candidateCode = String(rCode || '').trim();
  let synthesisEngine = candidateCode ? 'provided_code' : 'offline_template';

  if (!candidateCode && goal.trim()) {
    const provider = get('settings', 'provider');
    if (isProviderConfigured(provider)) {
      try {
        candidateCode = await generateRCodeWithModel(provider, { goal, schemaSummary: schemaSafe, signal });
        if (!candidateCode) throw new Error('已配置的模型未返回 R 代码。');
        synthesisEngine = `llm:${provider.model}`;
      } catch (error) {
        signal?.throwIfAborted();
        if (requireModel) throw new Error('模型自动生成 R 代码失败。请根据数据结构生成 R 脚本并以 r_code 提交锻造。', { cause: error });
        candidateCode = synthesizeOfflineRTemplate(goal, dataset.fields);
        synthesisEngine = 'offline_template_fallback';
      }
    } else {
      candidateCode = synthesizeOfflineRTemplate(goal, dataset.fields);
    }
  }

  let verification = null;
  if (candidateCode && verify !== false) {
    try {
      verification = await dryRunVerifyRCode(projectId, { tableId: table.id, rCode: candidateCode });
      candidateCode = verification.cleanRCode;
    } catch (verifyErr) {
      if (synthesisEngine.startsWith('llm:')) {
        const provider = get('settings', 'provider');
        const repaired = await generateRCodeWithModel(provider, {
          goal,
          schemaSummary: schemaSafe,
          repairError: verifyErr.message,
          previousCode: candidateCode,
          signal
        }).catch(() => '');
        if (repaired) {
          verification = await dryRunVerifyRCode(projectId, { tableId: table.id, rCode: repaired });
          candidateCode = verification.cleanRCode;
          synthesisEngine = `${synthesisEngine}+repaired`;
        } else {
          throw verifyErr;
        }
      } else {
        throw verifyErr;
      }
    }
  } else if (candidateCode) {
    // verify:false skips dry-run execution only; static R audit is always enforced.
    assertRSourceSafe(candidateCode, 'Forge 自定义 R 脚本');
  }
  signal?.throwIfAborted();

  const finalName = String(name || (goal ? goal.slice(0, 32) : '自进化分析工作流')).trim().slice(0, 100);
  const finalDesc = String(description || goal || '经本地 R 沙箱干跑核验沉淀的可复用医疗模块').trim().slice(0, 500);

  if (kind === 'plugin') {
    const savedPlugin = registerPlugin(projectId, {
      name: finalName,
      description: finalDesc,
      inputs,
      outputs,
      rCode: candidateCode,
      global
    }, actor);
    return {
      kind: 'plugin',
      artifact: savedPlugin,
      synthesisEngine,
      verification
    };
  }

  const savedSkill = saveSkill(projectId, {
    name: finalName,
    category,
    description: finalDesc,
    rCode: candidateCode,
    promptTemplate,
    global
  }, actor);

  return {
    kind: 'skill',
    artifact: savedSkill,
    synthesisEngine,
    verification
  };
}
