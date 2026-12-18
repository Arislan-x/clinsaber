import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { dataDir, get, put, remove } from './store.mjs';
import { analyses, analysisSummaryForExport } from './analysis.mjs';
import {
  owner, owned, projectOf, projectAssets, projectPapers, projectDataset, folderSlot, checkFolder,
  tables, sourceDataset, sourceLineage, sourceProtection,
  shareableSummaryRows, screenRowsForSensitiveValues, screenTextForSensitiveValues
} from './projects.mjs';
import { saveDocument, exportDocx } from './domain.mjs';
import { isProviderConfigured, providerHeaders, redactProviderError } from './provider.mjs';
import { tiptapDocToMarkdown, markdownToTiptapDoc, upgradeLegacyMarkdownDoc } from './markdown.mjs';
import { commitAssetVersion } from './vcs.mjs';
import { PPTX_THEMES, buildSmartDeckSpecFromDocument, renderDeckSpecToBuffer } from './pptx-studio.mjs';
import { assessDeliveryFreshness, enforceDeliveryFreshness } from './freshness.mjs';
import { projectPolicy } from './checkpoints.mjs';

const blobDir = path.join(dataDir, 'documents');

const LANG_LABELS = {
  'zh-CN': '简体中文 (Chinese)',
  'en-US': '学术英文 (Academic English)',
  'ja-JP': '日本語 (Japanese)',
  'de-DE': 'Deutsch (German)',
  'fr-FR': 'Français (French)'
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function orderedDocumentReferences(doc) {
  const projId = owner(doc);
  const refPapers = [];
  const seen = new Set();
  for (const cid of doc.citationIds || []) {
    const p = get('literature', cid);
    if (p && !p.deletedAt && !seen.has(p.id)) { seen.add(p.id); refPapers.push(p); }
  }
  for (const p of projectPapers(projId).filter(x => x.status === 'included')) {
    if (!seen.has(p.id)) { seen.add(p.id); refPapers.push(p); }
  }
  return refPapers;
}

const protectedText = /【统计快照 · [^】\n]+】|\[\d+(?:\s*[-–,]\s*\d+)*\]|\([^()\n]{1,80},\s*(?:18|19|20)\d{2}[a-z]?\)|[-+−]?(?:\d+(?:[.,]\d+)*|[.,]\d+)(?:[eE][-+]?\d+)?%?/gu;

function translationSnapshot(node) {
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'codeBlock') {
    const text = (node.content || []).map(child => child.text || '').join('');
    const anchor = text.match(/^【统计快照 · [^】]+】/)?.[0];
    return [node.type, node.attrs?.level, anchor, node.type === 'codeBlock' ? text : text.match(protectedText) || []];
  }
  return [node.type, ...(node.content || []).map(translationSnapshot)];
}

async function callModelForTranslation(provider, { markdown, sourceLang, targetLang, journalStyle = 'nature', structured = false, signal }) {
  const srcName = LANG_LABELS[sourceLang] || sourceLang;
  const tgtName = LANG_LABELS[targetLang] || targetLang;
  const styleDesc = journalStyle === 'nejm'
    ? 'New England Journal of Medicine / Lancet clinical trial prose (concise, active clinical precision)'
    : journalStyle === 'clinical'
      ? 'clear clinical research report style'
      : 'Nature Portfolio / npj Digital Medicine academic style (measured, evidence-calibrated verbs, zero hype)';

  const sys = [
    `You are ClinSaber's native bilingual medical manuscript authoring engine.`,
    `Translate and refine the author's ${srcName} working draft into publication-grade ${tgtName} following ${styleDesc}.`,
    ...(structured ? [
      'Translate each entry of the supplied JSON array in place. The entries are consecutive inline fragments that will be rebuilt into the original document.',
      'Preserve each ⟦M0⟧ style placeholder verbatim and in the same entry and order. It contains an immutable citation, number, or statistical anchor.',
      'Return only a JSON array of translated strings of the same length and in the same order. Keep whitespace at the ends of inline fragments.'
    ] : [
      `STRICT PROVENANCE RULES:`,
      `1. Preserve EVERY Markdown heading (#, ##, ###), Markdown table structure (| ... |), and bullet list.`,
      `2. Keep all numbers (including signs, decimals and percentages), code blocks, and citation markers exactly as written and in the same block, table cell and order. Maintain paragraph boundaries.`,
      `3. If a paragraph starts with "【统计快照 · <Name>】", KEEP the exact prefix "【统计快照 · <Name>】" intact at the start of that paragraph so ClinSaber's reactive R snapshot synchronization continues to bind to it, and translate only the remainder of that paragraph into ${tgtName}.`,
      `4. Output ONLY the translated Markdown manuscript without code fences or commentary.`
    ])
  ].join('\n');

  let out;
  const timeout = AbortSignal.timeout(180000);
  const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  if (provider.wireApi === 'responses') {
    const res = await fetch(`${provider.baseUrl}/responses`, {
      method: 'POST',
      headers: providerHeaders(provider),
      body: JSON.stringify({
        model: provider.model,
        input: [
          { role: 'system', content: sys },
          { role: 'user', content: markdown }
        ],
        store: provider.storeResponses === true,
        ...(provider.reasoningEffort && provider.reasoningEffort !== 'default' ? { reasoning: { effort: provider.reasoningEffort } } : {})
      }),
      signal: requestSignal
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`双语引擎接口返回 ${res.status}：${redactProviderError(detail, provider).slice(0, 260)}`);
    }
    const json = await res.json();
    if (json.status && json.status !== 'completed') throw new Error('模型未完成整篇翻译。');
    out = json.output_text || (json.output || []).flatMap(item => item.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('\n');
  } else {
    const res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: providerHeaders(provider),
      body: JSON.stringify({
        model: provider.model,
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: markdown }
        ],
        temperature: 0.2
      }),
      signal: requestSignal
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`双语引擎接口返回 ${res.status}：${redactProviderError(detail, provider).slice(0, 260)}`);
    }
    const json = await res.json();
    if (json.choices?.[0]?.finish_reason === 'length') throw new Error('模型未完成整篇翻译。');
    out = json.choices?.[0]?.message?.content;
  }
  if (typeof out !== 'string' || !out.trim()) throw new Error('模型未返回有效译文。');
  const text = out.trim();
  return text.match(/^```(?:markdown|md|json)[ \t]*\r?\n([\s\S]+)\r?\n```$/i)?.[1] ?? text;
}

async function translateProtectedFragments(provider, source, options) {
  const fragments = [];
  const pending = [];
  const visit = node => {
    if (node.type === 'codeBlock' || node.marks?.some(mark => mark.type === 'code')) return node;
    if (node.type !== 'text') return node.content ? { ...node, content: node.content.map(visit) } : node;
    const facts = [];
    const masked = node.text.replace(protectedText, fact => {
      const token = `⟦M${facts.length}⟧`;
      facts.push({ token, fact });
      return token;
    });
    if (!/\p{L}/u.test(masked.replace(/⟦M\d+⟧/g, ''))) return node;
    const copy = { ...node };
    fragments.push(masked);
    pending.push({ copy, facts });
    return copy;
  };
  const content = visit(source);
  if (!fragments.length) return content;
  const response = await callModelForTranslation(provider, { ...options, markdown: JSON.stringify(fragments), structured: true });
  let translated;
  try { translated = JSON.parse(response); } catch { }
  if (!Array.isArray(translated) || translated.length !== fragments.length) throw new Error('模型未完整返回逐段译文。');
  for (const [i, { copy, facts }] of pending.entries()) {
    const segment = translated[i];
    if (typeof segment !== 'string' || !segment.trim()) throw new Error('模型漏译了一个文本片段。');
    const matches = segment.match(/⟦M\d+⟧/g) || [];
    if (matches.length !== facts.length || facts.some(({ token }, j) => matches[j] !== token)) {
      throw new Error('逐段译文改变了引文或统计占位符。');
    }
    const prefix = copy.text.match(/^\s*/)[0];
    const suffix = copy.text.match(/\s*$/)[0];
    copy.text = prefix + facts.reduce((value, { token, fact }) => value.replace(token, () => fact), segment.trim()) + suffix;
  }
  return content;
}

export async function bilingualSyncDocument(projectId, docId, {
  sourceMarkdown,
  sourceLang,
  targetLang,
  journalStyle,
  direction = 'source_to_target',
  enabled = true,
  expectedVersion,
  signal
} = {}, actor = 'human') {
  projectOf(projectId);
  const doc = owned('document', docId, projectId);
  if (expectedVersion !== undefined && expectedVersion !== doc.version) {
    throw Object.assign(new Error('文稿已被修改，请刷新后再继续。'), { status: 409 });
  }
  const prevBi = doc.bilingual || {};
  const policy = projectPolicy(projectId);
  sourceLang ??= prevBi.sourceLang || policy?.sourceLang || 'zh-CN';
  targetLang ??= prevBi.targetLang || policy?.targetLang || 'en-US';
  journalStyle ??= prevBi.journalStyle || 'nature';
  const currentBodyMd = tiptapDocToMarkdown(upgradeLegacyMarkdownDoc(doc.content));
  const bilingual = { ...prevBi, enabled: Boolean(enabled), sourceLang, targetLang, journalStyle };
  if (direction === 'init_from_body') {
    bilingual.sourceMarkdown = prevBi.sourceMarkdown ?? currentBodyMd;
    const message = '保存双语编辑器设置';
    const saved = saveDocument(docId, { bilingual }, { actor, expectedVersion: doc.version, summary: message });
    await commitAssetVersion('document', docId, { projectId, actor, message });
    return saved;
  }

  if (!['source_to_target', 'target_to_source'].includes(direction)) throw new Error('无效的双语同步方向。');
  const reverse = direction === 'target_to_source';
  const from = reverse ? targetLang : sourceLang;
  const to = reverse ? sourceLang : targetLang;
  const input = reverse ? currentBodyMd : (sourceMarkdown ?? prevBi.sourceMarkdown ?? currentBodyMd);
  if (typeof input !== 'string' || !input.trim()) throw new Error('请先输入需要翻译的正文。');
  const provider = get('settings', 'provider');
  const sameLanguage = from === to;
  if (!sameLanguage && !isProviderConfigured(provider)) throw new Error('请先配置翻译使用的模型。');
  const options = { sourceLang: from, targetLang: to, journalStyle, signal };
  const original = markdownToTiptapDoc(input);
  const signature = JSON.stringify(translationSnapshot(original));
  let translation = sameLanguage ? input : await callModelForTranslation(provider, { ...options, markdown: input });
  let content = sameLanguage ? original : markdownToTiptapDoc(translation);
  if (JSON.stringify(translationSnapshot(content)) !== signature) {
    try {
      content = await translateProtectedFragments(provider, original, options);
      translation = tiptapDocToMarkdown(content);
    } catch {
      signal?.throwIfAborted();
      throw new Error('译文改变了段落结构、引文或统计数值，请重试。');
    }
  }
  if (JSON.stringify(translationSnapshot(content)) !== signature) {
    throw new Error('译文改变了段落结构、引文或统计数值，请重试。');
  }
  bilingual.sourceMarkdown = reverse ? translation : input;
  bilingual.engine = sameLanguage ? 'same-language' : `llm:${provider.model}`;
  bilingual.lastSyncedAt = new Date().toISOString();
  bilingual.needsSync = false;
  const message = `同步双语文稿（${from} → ${to}）`;
  signal?.throwIfAborted();
  const saved = saveDocument(docId, { bilingual, ...(!reverse && { content }) }, {
    actor, expectedVersion: doc.version, summary: message
  });
  await commitAssetVersion('document', docId, { projectId, actor, message });
  return saved;
}

export function exportManuscriptMarkdown(docId) {
  const d = get('document', docId);
  if (!d) throw new Error('文稿不存在。');
  const projId = owner(d);
  const bodyMd = tiptapDocToMarkdown(upgradeLegacyMarkdownDoc(d.content));
  const parts = [`# ${d.title}`, '', bodyMd];

  const linked = analyses(projId);
  for (const analysisId of d.analysisIds || []) {
    const a = linked.find(x => x.id === analysisId);
    if (!a) continue;
    parts.push('', `## ${a.name} (N = ${a.n}${a.pValue != null ? `, P = ${a.pValue.toPrecision(4)}` : ''})`);
    parts.push(`> Provenance: Source Table \`${a.tableName || a.tableId}\` (v${a.sourceVersion}) | Filter: ${a.filterSummary || 'Default'} | R Snapshot \`#${(a.runId || a.id).slice(0, 8)}\``);
    const { rows } = analysisSummaryForExport(a);
    const cols = Object.keys(rows[0] || {});
    if (cols.length) {
      parts.push('', '| ' + cols.join(' | ') + ' |');
      parts.push('| ' + cols.map(() => '---').join(' | ') + ' |');
      for (const r of rows.slice(0, 30)) {
        parts.push('| ' + cols.map(c => String(r[c] ?? '').replace(/\|/g, '\\|')).join(' | ') + ' |');
      }
    }
  }

  const refs = orderedDocumentReferences(d);
  if (refs.length) {
    parts.push('', '## References', '');
    const style = d.citationStyle || 'vancouver';
    refs.forEach((p, idx) => {
      parts.push(style === 'author_year'
        ? `- ${p.authors} (${p.year}). ${p.title}. *${p.journal}*.${p.doi ? ` https://doi.org/${p.doi}` : ''}`
        : `${idx + 1}. ${p.authors}. ${p.title}. *${p.journal}*. ${p.year}.${p.doi ? ` doi:${p.doi}` : ''}`);
    });
  }
  return parts.join('\n') + '\n';
}

export function exportManuscriptText(docId) {
  return exportManuscriptMarkdown(docId)
    .replace(/^#{1,3}\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1');
}

function renderNodeHtml(node) {
  if (!node) return '';
  if (node.type === 'text') {
    let t = escapeHtml(node.text || '');
    for (const mark of node.marks || []) {
      if (mark.type === 'bold') t = `<strong>${t}</strong>`;
      else if (mark.type === 'italic') t = `<em>${t}</em>`;
      else if (mark.type === 'code') t = `<code>${t}</code>`;
    }
    return t;
  }
  if (node.type === 'hardBreak') return '<br />';
  const inner = (node.content || []).map(renderNodeHtml).join('');
  switch (node.type) {
    case 'doc': return inner;
    case 'heading': {
      const lvl = Math.min(3, Math.max(1, Number(node.attrs?.level) || 2));
      return `  <h${lvl}>${inner}</h${lvl}>\n`;
    }
    case 'paragraph': return inner.trim() ? `  <p>${inner}</p>\n` : '';
    case 'bulletList': return `  <ul>\n${inner}  </ul>\n`;
    case 'orderedList': return `  <ol>\n${inner}  </ol>\n`;
    case 'listItem': return `    <li>${inner.replace(/<\/?p>/g, '').trim()}</li>\n`;
    case 'table': return `  <div class="table-wrap">\n    <table>\n${inner}    </table>\n  </div>\n`;
    case 'tableRow': return `      <tr>${inner}</tr>\n`;
    case 'tableHeader': return `<th>${inner.replace(/<\/?p>/g, '').trim()}</th>`;
    case 'tableCell': return `<td>${inner.replace(/<\/?p>/g, '').trim()}</td>`;
    default: return inner;
  }
}

export function exportManuscriptHtml(docId) {
  const d = get('document', docId);
  if (!d) throw new Error('文稿不存在。');
  const projId = owner(d);
  const project = get('project', projId);
  const normalized = upgradeLegacyMarkdownDoc(d.content);
  const bodyHtml = renderNodeHtml(normalized);

  const linked = analyses(projId);
  const analysisBlocks = [];
  for (const analysisId of d.analysisIds || []) {
    const a = linked.find(x => x.id === analysisId);
    if (!a) continue;
    const { rows, includeFigure } = analysisSummaryForExport(a);
    const svgPath = path.join(dataDir, 'analyses', a.runId || analysisId, 'figure.svg');
    const pngPath = path.join(dataDir, 'analyses', a.runId || analysisId, 'figure.png');
    let figureMarkup = '';
    if (includeFigure && existsSync(svgPath)) {
      const b64 = readFileSync(svgPath).toString('base64');
      figureMarkup = `<img class="figure-img" src="data:image/svg+xml;base64,${b64}" alt="${escapeHtml(a.name)}" />`;
    } else if (includeFigure && existsSync(pngPath)) {
      const b64 = readFileSync(pngPath).toString('base64');
      figureMarkup = `<img class="figure-img" src="data:image/png;base64,${b64}" alt="${escapeHtml(a.name)}" />`;
    }
    const cols = Object.keys(rows[0] || {});
    const tableMarkup = cols.length
      ? `<div class="table-wrap"><table><thead><tr>${cols.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${rows.slice(0, 30).map(r => `<tr>${cols.map(c => `<td>${escapeHtml(r[c] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
      : '';
    analysisBlocks.push(`
  <section class="provenance-card">
    <div class="provenance-meta">
      <span class="badge">R Provenance #${escapeHtml((a.runId || a.id).slice(0, 8))}</span>
      <span>Source: ${escapeHtml(a.tableName || a.tableId)} (v${escapeHtml(a.sourceVersion)}) · N = ${escapeHtml(a.n)}${a.pValue != null ? ` · P = ${escapeHtml(Number(a.pValue).toPrecision(4))}` : ''}</span>
    </div>
    <h3>${escapeHtml(a.name)}</h3>
    ${figureMarkup}
    ${tableMarkup}
  </section>`);
  }

  const refs = orderedDocumentReferences(d);
  const style = d.citationStyle || 'vancouver';
  const refHtml = refs.length
    ? `\n  <section class="references">\n    <h2>References</h2>\n    <ol>\n${refs.map((p, i) => `      <li>${escapeHtml(style === 'author_year' ? `${p.authors} (${p.year}). ${p.title}. ${p.journal}.` : `[${i + 1}] ${p.authors}. ${p.title}. ${p.journal}. ${p.year}.`)}${p.doi ? ` <a href="https://doi.org/${escapeHtml(p.doi)}" target="_blank" rel="noreferrer">doi:${escapeHtml(p.doi)}</a>` : ''}</li>`).join('\n')}\n    </ol>\n  </section>`
    : '';

  return `<!DOCTYPE html>
<html lang="${escapeHtml(d.bilingual?.targetLang || 'zh-CN')}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(d.title)} — ClinSaber Interactive Report</title>
  <style>
    :root { --bg: #f8faf9; --card: #ffffff; --ink: #1a2923; --muted: #5a6e64; --accent: #1b5e4a; --border: #dce6e0; }
    @media (prefers-color-scheme: dark) {
      :root { --bg: #0f1513; --card: #16201c; --ink: #e5efe9; --muted: #94a89e; --accent: #4fd1a5; --border: #263630; }
    }
    body { margin: 0; padding: 36px 20px; background: var(--bg); color: var(--ink); font: 15px/1.75 -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans SC", sans-serif; }
    main { max-width: 900px; margin: 0 auto; background: var(--card); border: 1px solid var(--border); border-radius: 12px; padding: 42px 48px; box-shadow: 0 10px 32px rgba(0,0,0,0.04); }
    header { border-bottom: 1px solid var(--border); padding-bottom: 18px; margin-bottom: 26px; }
    .eyebrow { font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; color: var(--accent); font-weight: 600; }
    h1 { margin: 8px 0 6px; font-size: 26px; line-height: 1.35; }
    h2 { margin-top: 28px; font-size: 19px; border-left: 3px solid var(--accent); padding-left: 10px; }
    h3 { margin: 12px 0; font-size: 16px; }
    .meta { font-size: 12px; color: var(--muted); }
    .table-wrap { overflow-x: auto; margin: 16px 0; border: 1px solid var(--border); border-radius: 8px; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th, td { padding: 8px 12px; border-bottom: 1px solid var(--border); text-align: left; }
    th { background: rgba(27, 94, 74, 0.08); font-weight: 600; }
    .provenance-card { margin: 24px 0; padding: 18px 20px; border: 1px solid var(--border); border-radius: 10px; }
    .provenance-meta { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; font-size: 12px; color: var(--muted); }
    .badge { background: rgba(27, 94, 74, 0.12); color: var(--accent); padding: 2px 8px; border-radius: 999px; font-weight: 600; font-family: monospace; }
    .figure-img { display: block; max-width: 100%; height: auto; margin: 14px auto; border-radius: 6px; }
    .references { margin-top: 34px; border-top: 1px solid var(--border); padding-top: 16px; font-size: 13px; }
    a { color: var(--accent); }
  </style>
</head>
<body>
  <main>
    <header>
      <div class="eyebrow">ClinSaber Reproducible Clinical Research Artifact</div>
      <h1>${escapeHtml(d.title)}</h1>
      <div class="meta">Project: ${escapeHtml(project?.name || projId)} · Version v${escapeHtml(d.version)} · Generated ${escapeHtml(new Date().toISOString().slice(0, 19).replace('T', ' '))}</div>
    </header>
${bodyHtml}${analysisBlocks.join('\n')}${refHtml}
  </main>
</body>
</html>
`;
}

export async function exportManuscriptPptx(docId, options = {}) {
  const d = get('document', docId);
  if (!d) throw new Error('文稿不存在。');
  const spec = buildSmartDeckSpecFromDocument(docId, options);
  return renderDeckSpecToBuffer(spec, owner(d));
}

export async function exportManuscriptByFormat(docId, format = 'docx', options = {}) {
  const d = get('document', docId);
  if (!d) throw new Error('文稿不存在。');
  const projId = owner(d);
  let freshnessCheck = null;
  if (!options.skipFreshnessCheck) {
    freshnessCheck = await enforceDeliveryFreshness(projId, { documentId: docId }, {
      allowStale: Boolean(options.allowStale),
      staleReason: options.staleReason || '',
      actor: options.actor || 'human',
      action: `export_${String(format || 'docx').toLowerCase()}`
    });
  }
  const overrideReason = freshnessCheck?.overridden
    ? freshnessCheck.staleReason
    : String(options._freshnessOverrideReason || '').trim();
  const warnExtra = freshnessCheck?.mode === 'warn' && freshnessCheck.warnings?.length
    ? { freshnessWarnings: freshnessCheck.warnings }
    : {};

  const cleanFmt = String(format || 'docx').toLowerCase();
  if (cleanFmt === 'docx') {
    const buffer = await exportDocx(docId, {
      skipFreshnessCheck: true,
      _freshnessOverrideReason: overrideReason
    });
    return { buffer, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx', ...warnExtra };
  }
  if (cleanFmt === 'pptx') return { buffer: await exportManuscriptPptx(docId, options), mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx', ...warnExtra };
  if (cleanFmt === 'html') return { buffer: Buffer.from(exportManuscriptHtml(docId), 'utf8'), mime: 'text/html; charset=utf-8', ext: 'html', ...warnExtra };
  if (cleanFmt === 'md') return { buffer: Buffer.from(exportManuscriptMarkdown(docId), 'utf8'), mime: 'text/markdown; charset=utf-8', ext: 'md', ...warnExtra };
  if (cleanFmt === 'txt') return { buffer: Buffer.from(exportManuscriptText(docId), 'utf8'), mime: 'text/plain; charset=utf-8', ext: 'txt', ...warnExtra };
  throw new Error(`不支持的文稿导出格式：${format}`);
}

export async function saveManuscriptAsProjectFile(projectId, docId, format = 'html', folderId = null, actor = 'human', options = {}) {
  projectOf(projectId);
  const doc = owned('document', docId, projectId);
  const cleanFmt = String(format || 'html').toLowerCase();
  const freshnessCheck = await enforceDeliveryFreshness(projectId, { documentId: docId }, {
    allowStale: Boolean(options.allowStale),
    staleReason: options.staleReason || '',
    actor,
    action: `save_asset_${cleanFmt}`
  });
  const resolvedFolder = folderSlot(projectId, 'document', folderId ?? doc.folderId ?? null);
  const fileId = randomUUID();
  mkdirSync(blobDir, { recursive: true });
  const warnExtra = freshnessCheck.mode === 'warn' && freshnessCheck.warnings?.length
    ? { freshnessWarnings: freshnessCheck.warnings }
    : {};

  if (cleanFmt === 'pptx') {
    const spec = buildSmartDeckSpecFromDocument(docId, { theme: options.theme || 'nature_emerald' });
    const buffer = await renderDeckSpecToBuffer(spec, projectId);
    const safeTitle = `${doc.title.replace(/\.(docx|pptx|html|htm|txt|md)$/i, '')}.pptx`;
    writeFileSync(path.join(blobDir, fileId), buffer);
    put('pptx_deck_spec', fileId, spec, { actor, summary: `保存 PPTX 结构规范：${safeTitle}`, projectId });
    const saved = put('document_file', fileId, {
      projectId,
      folderId: resolvedFolder,
      title: safeTitle,
      format: 'pptx',
      size: buffer.length,
      sourceDocumentId: doc.id,
      deckTheme: spec.theme,
      canRestylePptx: true
    }, { actor, summary: `由研究文稿派生保存 PPTX 幻灯片：${safeTitle}`, projectId });
    return { ...saved, ...warnExtra };
  }

  const { buffer, ext } = await exportManuscriptByFormat(docId, cleanFmt, {
    ...options,
    skipFreshnessCheck: true,
    _freshnessOverrideReason: freshnessCheck.overridden ? freshnessCheck.staleReason : ''
  });
  const safeTitle = `${doc.title.replace(/\.(docx|pptx|html|htm|txt|md)$/i, '')}.${ext}`;
  writeFileSync(path.join(blobDir, fileId), buffer);
  const saved = put('document_file', fileId, {
    projectId,
    folderId: resolvedFolder,
    title: safeTitle,
    format: ext,
    size: buffer.length,
    sourceDocumentId: doc.id
  }, { actor, summary: `由研究文稿派生保存 ${ext.toUpperCase()} 文件：${safeTitle}`, projectId });
  return { ...saved, ...warnExtra };
}

export async function createPptxAssetFile(projectId, { title, theme = 'nature_emerald', folderId = null, allowStale = false, staleReason = '' }, actor = 'human') {
  const proj = projectOf(projectId);
  const resolvedFolder = folderSlot(projectId, 'document', folderId);
  checkFolder(projectId, 'document', resolvedFolder);
  const baseName = String(title || `${proj.name} 阶段汇报`).trim().replace(/\.pptx$/i, '').slice(0, 180);
  const fullTitle = `${baseName}.pptx`;
  const existingDoc = projectAssets('document', projectId)[0];
  const fallbackAnalysisIds = existingDoc ? [] : analyses(projectId).slice(0, 3).map(a => a.id);
  const freshnessCheck = await enforceDeliveryFreshness(
    projectId,
    existingDoc ? { documentId: existingDoc.id } : { analysisIds: fallbackAnalysisIds },
    { allowStale: Boolean(allowStale), staleReason, actor, action: 'create_pptx' }
  );
  const warnExtra = freshnessCheck.mode === 'warn' && freshnessCheck.warnings?.length
    ? { freshnessWarnings: freshnessCheck.warnings }
    : {};
  let spec;
  if (existingDoc) {
    spec = buildSmartDeckSpecFromDocument(existingDoc.id, { titleOverride: baseName, theme });
  } else {
    const tmpDocId = '__temp_pptx_' + randomUUID();
    try {
      put('document', tmpDocId, {
        projectId,
        folderId: resolvedFolder,
        title: baseName,
        version: 1,
        content: {
          type: 'doc',
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '研究设计流程与质量控制' }] },
            { type: 'paragraph', content: [{ type: 'text', text: `原始队列核查：围绕「${proj.name}」导入临床与分子病理随访记录。` }] },
            { type: 'paragraph', content: [{ type: 'text', text: '独立患者去重与核验：自动审计多标本伪重复并对照指南显式主张核验。' }] },
            { type: 'paragraph', content: [{ type: 'text', text: '可复现 R 统计：参数与非参数双重估计、效应量与生存曲线血缘绑定。' }] }
          ]
        },
        analysisIds: fallbackAnalysisIds,
        citationIds: []
      });
      spec = buildSmartDeckSpecFromDocument(tmpDocId, { titleOverride: baseName, theme });
      delete spec.sourceDocumentId;
    } finally {
      remove('document', tmpDocId, 'system', projectId);
    }
  }
  const buffer = await renderDeckSpecToBuffer(spec, projectId);
  const fileId = randomUUID();
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(path.join(blobDir, fileId), buffer);
  put('pptx_deck_spec', fileId, spec, { actor, summary: `创建 PPTX 结构规范：${fullTitle}`, projectId });
  const saved = put('document_file', fileId, {
    projectId,
    folderId: resolvedFolder,
    title: fullTitle,
    format: 'pptx',
    size: buffer.length,
    ...(spec.sourceDocumentId ? { sourceDocumentId: spec.sourceDocumentId } : {}),
    deckTheme: spec.theme,
    canRestylePptx: true
  }, { actor, summary: `新建 PptxGenJS 多版式汇报幻灯片：${fullTitle}`, projectId });
  return { ...saved, ...warnExtra };
}

export async function buildCustomPptxAssetFile(projectId, input, actor = 'ai') {
  const proj = projectOf(projectId);
  const resolvedFolder = folderSlot(projectId, 'document', input.folderId ?? null);
  checkFolder(projectId, 'document', resolvedFolder);
  const slideAnalysisIds = [...new Set((input.slides || []).map(s => s?.analysisId).filter(Boolean))];
  let freshnessCheck = null;
  if (slideAnalysisIds.length || input.documentId) {
    freshnessCheck = await enforceDeliveryFreshness(
      projectId,
      { ...(input.documentId ? { documentId: input.documentId } : {}), ...(slideAnalysisIds.length ? { analysisIds: slideAnalysisIds } : {}) },
      { allowStale: Boolean(input.allowStale), staleReason: input.staleReason || '', actor, action: 'presentation_build' }
    );
  }
  const warnExtra = freshnessCheck?.mode === 'warn' && freshnessCheck.warnings?.length
    ? { freshnessWarnings: freshnessCheck.warnings }
    : {};
  const baseName = String(input.title || `${proj.name} 定制汇报`).trim().replace(/\.pptx$/i, '').slice(0, 180);
  const fullTitle = `${baseName}.pptx`;
  const theme = PPTX_THEMES[input.theme] ? input.theme : 'nature_emerald';
  const spec = {
    title: baseName,
    subtitle: input.subtitle || '',
    projectName: proj.name,
    theme,
    slides: input.slides || []
  };
  const buffer = await renderDeckSpecToBuffer(spec, projectId);
  const fileId = input.overwriteFileId ? owned('document_file', input.overwriteFileId, projectId).id : randomUUID();
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(path.join(blobDir, fileId), buffer);
  put('pptx_deck_spec', fileId, spec, { actor, summary: `AI 构建定制 PPTX 规范：${fullTitle}`, projectId });
  const saved = put('document_file', fileId, {
    projectId,
    folderId: resolvedFolder,
    title: fullTitle,
    format: 'pptx',
    size: buffer.length,
    deckTheme: theme,
    canRestylePptx: true
  }, { actor, summary: `使用 PptxGenJS 定制多版式幻灯片：${fullTitle}（${spec.slides.length} 页）`, projectId });
  return { ...saved, ...warnExtra };
}

export async function updatePptxAssetTheme(projectId, fileId, themeId, actor = 'human') {
  projectOf(projectId);
  const file = owned('document_file', fileId, projectId);
  if (file.format !== 'pptx') throw new Error('仅 PPTX 演示文稿支持切换母版主题。');
  if (!PPTX_THEMES[themeId]) throw new Error('未知的演示文稿配色主题。');

  let spec = get('pptx_deck_spec', fileId);
  if (!spec) {
    const docId = (file.sourceDocumentId && get('document', file.sourceDocumentId))
      ? file.sourceDocumentId
      : projectAssets('document', projectId)[0]?.id;
    if (!docId) throw new Error('该外部上传的 PPTX 未绑定站内结构规范，已保留其原始自定义排版。');
    spec = buildSmartDeckSpecFromDocument(docId, {
      titleOverride: String(file.title || '').replace(/\.pptx$/i, ''),
      theme: themeId
    });
  } else {
    spec = { ...spec, theme: themeId };
  }

  const buffer = await renderDeckSpecToBuffer(spec, projectId);
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(path.join(blobDir, file.id), buffer);
  put('pptx_deck_spec', file.id, spec, { actor, summary: `切换 PPTX 主题至 ${themeId}`, projectId });
  return put('document_file', file.id, {
    ...file,
    size: buffer.length,
    deckTheme: themeId,
    canRestylePptx: true
  }, { actor, summary: `切换 PPTX 配色主题（${PPTX_THEMES[themeId].nameZh}）：${file.title}`, projectId });
}

export function createTextOrHtmlAssetFile(projectId, { title, format = 'html', content = '', folderId = null }, actor = 'human') {
  projectOf(projectId);
  const cleanFmt = String(format || 'html').toLowerCase().replace(/^\./, '');
  if (!['html', 'htm', 'txt', 'md'].includes(cleanFmt)) {
    throw new Error('仅支持在站内直接新建 HTML、TXT 或 Markdown 代码/文本文件。');
  }
  const resolvedFolder = folderSlot(projectId, 'document', folderId);
  checkFolder(projectId, 'document', resolvedFolder);
  const baseName = String(title || (cleanFmt === 'html' ? '交互学术简报' : '研究笔记')).trim().slice(0, 180);
  const fullTitle = baseName.toLowerCase().endsWith(`.${cleanFmt}`) ? baseName : `${baseName}.${cleanFmt}`;
  const defaultHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>${escapeHtml(baseName)}</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 820px; margin: 40px auto; padding: 0 20px; line-height: 1.7; color: #1d2d27; }
    h1 { color: #1b5e4a; border-bottom: 2px solid #dce8e1; padding-bottom: 10px; }
    .card { padding: 16px 20px; border: 1px solid #d5e3db; border-radius: 10px; background: #f8fbf9; }
  </style>
</head>
<body>
  <h1>${escapeHtml(baseName)}</h1>
  <div class="card">
    <p>此 HTML 文档以源码形式保存在 ClinSaber【文稿库】中，可直接编辑代码，并在【浏览器库】内嵌浏览、添加收藏或使用外置浏览器打开。</p>
  </div>
</body>
</html>
`;
  const textBody = String(content || (cleanFmt === 'html' || cleanFmt === 'htm' ? defaultHtml : `# ${baseName}\n\n在此输入研究记录…\n`));
  const buf = Buffer.from(textBody, 'utf8');
  const fileId = randomUUID();
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(path.join(blobDir, fileId), buf);
  return put('document_file', fileId, {
    projectId,
    folderId: resolvedFolder,
    title: fullTitle,
    format: cleanFmt === 'htm' ? 'html' : cleanFmt,
    size: buf.length
  }, { actor, summary: `新建 ${cleanFmt.toUpperCase()} 文稿库资产：${fullTitle}`, projectId });
}

export function updateTextOrHtmlAssetFile(projectId, fileId, textContent, actor = 'human') {
  projectOf(projectId);
  const file = owned('document_file', fileId, projectId);
  if (!['html', 'htm', 'txt', 'md'].includes(file.format)) {
    throw new Error('当前文件为二进制归档格式，不支持纯文本源码直接覆盖。');
  }
  const buf = Buffer.from(String(textContent ?? ''), 'utf8');
  if (buf.length > 10 * 1024 * 1024) throw new Error('源码文本超过 10 MB 上限。');
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(path.join(blobDir, file.id), buf);
  return put('document_file', file.id, {
    ...file,
    size: buf.length
  }, { actor, summary: `更新 ${file.format.toUpperCase()} 源码文件：${file.title}`, projectId });
}

function splitManualAndAutoNodes(docContent, linkedAnalysisNames = new Set()) {
  const normalized = upgradeLegacyMarkdownDoc(docContent);
  const nodes = Array.isArray(normalized?.content) ? normalized.content : [];
  const manualNodes = [];
  const autoAnchorNodes = [];

  const nodePlainText = n => {
    if (!n) return '';
    if (n.type === 'hardBreak') return '\n';
    return (n.text || '') + (n.content || []).map(nodePlainText).join('');
  };

  for (let i = 0; i < nodes.length; i++) {
    const cur = nodes[i];
    const txt = nodePlainText(cur).trim();
    const isSnapshotPara = (s) => s.startsWith('【统计快照 · ') || s.startsWith('[Statistical Snapshot · ');
    if (cur.type === 'paragraph' && isSnapshotPara(txt)) {
      autoAnchorNodes.push(cur);
      continue;
    }
    if (cur.type === 'heading' && linkedAnalysisNames.has(txt) && i + 1 < nodes.length) {
      const nextTxt = nodePlainText(nodes[i + 1]).trim();
      if (isSnapshotPara(nextTxt)) {
        autoAnchorNodes.push(cur);
        continue;
      }
    }
    manualNodes.push(cur);
  }
  return {
    manualDoc: { type: 'doc', content: manualNodes.length ? manualNodes : [{ type: 'paragraph' }] },
    autoAnchorCount: autoAnchorNodes.length
  };
}

function parseJsonObjectLoose(rawText) {
  const s = String(rawText || '').trim();
  if (!s) return null;
  const unfenced = s.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(unfenced);
  } catch {
    const first = unfenced.indexOf('{');
    const last = unfenced.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try { return JSON.parse(unfenced.slice(first, last + 1)); } catch { return null; }
    }
    return null;
  }
}

async function callModelForProseLineageVerification(provider, payload, signal) {
  const sys = [
    'You are ClinSaber\'s clinical manuscript lineage auditor.',
    'You are given:',
    '1) manualProse: The human-authored narrative prose and manual tables from the upper manual zone of a clinical research manuscript (already PHI-screened).',
    '2) lineageGroundTruth: The authoritative, versioned R 4.6.2 statistical analyses, inclusion filters, sample sizes, group summary rows (means, medians, SDs, proportions, differences, P values), and freshness state linked to this manuscript.',
    '3) references: The ordered bibliography linked to this manuscript.',
    '',
    'TASK:',
    'Cross-verify every quantitative and factual claim in manualProse against lineageGroundTruth and references:',
    '- Check total sample size (N), per-group counts, means, medians, SDs, percentages, between-group differences (e.g. Group B minus Group A), P values, effect directions, and eligibility rules.',
    '- Pay special attention to stale numbers left behind in manualProse or manual tables after an upstream cohort revision (for example, manual prose still quoting old v0 means while lineageGroundTruth shows updated R summary values).',
    '- Ignore purely stylistic phrasing if all numbers, directions, denominators, and citations match.',
    '- Never invent raw patient records or claims outside lineageGroundTruth.',
    '- Write summary, proseQuote, lineageTruth, and suggestion in the same language as manualProse (default to Chinese if manualProse is Chinese, English if English).',
    '',
    'OUTPUT STRICT JSON ONLY (no markdown fences, no extra prose):',
    '{"verdict":"CONSISTENT"|"MISMATCH_FOUND","summary":"one concise sentence","issues":[{"severity":"error"|"warning"|"info","category":"number_drift"|"sample_size"|"direction_claim"|"criteria_mismatch"|"citation","proseQuote":"exact short quote from manualProse","lineageTruth":"authoritative value from lineageGroundTruth (include analysis name & version)","suggestion":"how to fix manualProse"}]}'
  ].join('\n');

  const userContent = JSON.stringify(payload, null, 2);
  const timeout = AbortSignal.timeout(90000);
  const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;

  if (provider.wireApi === 'responses') {
    const res = await fetch(`${provider.baseUrl}/responses`, {
      method: 'POST',
      headers: providerHeaders(provider),
      body: JSON.stringify({
        model: provider.model,
        input: [
          { role: 'system', content: sys },
          { role: 'user', content: userContent }
        ],
        store: provider.storeResponses === true,
        ...(provider.reasoningEffort && provider.reasoningEffort !== 'default' ? { reasoning: { effort: provider.reasoningEffort } } : {})
      }),
      signal: requestSignal
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`AI 核验接口返回 ${res.status}：${redactProviderError(detail, provider).slice(0, 260)}`);
    }
    const json = await res.json();
    return json.output_text || (json.output || []).flatMap(item => item.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('\n');
  }

  const res = await fetch(`${provider.baseUrl}/chat/completions`, {
    method: 'POST',
    headers: providerHeaders(provider),
    body: JSON.stringify({
      model: provider.model,
      messages: [
        { role: 'system', content: sys },
        { role: 'user', content: userContent }
      ],
      temperature: 0.1
    }),
    signal: requestSignal
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`AI 核验接口返回 ${res.status}：${redactProviderError(detail, provider).slice(0, 260)}`);
  }
  const json = await res.json();
  return json.choices?.[0]?.message?.content || '';
}

export async function verifyDocumentProseWithLineage(projectId, docId, { signal } = {}) {
  projectOf(projectId);
  const doc = owned('document', docId, projectId);
  const allAnalyses = analyses(projectId);
  const linkedAnalyses = (doc.analysisIds || [])
    .map(id => allAnalyses.find(a => a.id === id))
    .filter(Boolean);

  const linkedNames = new Set(linkedAnalyses.map(a => String(a.name || '').trim()).filter(Boolean));
  const { manualDoc, autoAnchorCount } = splitManualAndAutoNodes(doc.content, linkedNames);
  const manualProseRaw = tiptapDocToMarkdown(manualDoc).trim();

  const seenProtectedIds = new Set();
  const protectedDatasets = [];
  const collectProtectedSource = async srcId => {
    if (!srcId) return;
    try {
      const prot = sourceProtection(srcId);
      if (prot.privacyMode !== 'schema_only') return;
      const rootId = prot.rootId || sourceLineage(srcId).at(-1)?.id || srcId;
      if (!seenProtectedIds.has(rootId)) {
        seenProtectedIds.add(rootId);
        protectedDatasets.push(await sourceDataset(rootId));
      }
      if (srcId !== rootId && !seenProtectedIds.has(srcId)) {
        seenProtectedIds.add(srcId);
        protectedDatasets.push(await sourceDataset(srcId));
      }
    } catch { /* ignore unavailable source */ }
  };
  for (const tbl of tables(projectId)) await collectProtectedSource(tbl.sourceId);
  for (const a of linkedAnalyses) await collectProtectedSource(a.sourceId);

  const screenStr = str => {
    const s = String(str ?? '');
    if (!s || !protectedDatasets.length) return s;
    return screenTextForSensitiveValues(s, protectedDatasets).text;
  };
  const manualProseSafe = screenStr(manualProseRaw);

  const freshness = await assessDeliveryFreshness(projectId, { documentId: docId });
  const lineageGroundTruth = [];
  for (const a of linkedAnalyses) {
    let ds = null;
    try { ds = a.tableId ? await projectDataset(projectId, a.tableId) : null; } catch { ds = null; }
    const exported = analysisSummaryForExport(a);
    let safeRows = shareableSummaryRows(exported.rows || [], a.sourceId);
    if (protectedDatasets.length && a.sourceId && sourceProtection(a.sourceId).privacyMode === 'schema_only') {
      safeRows = screenRowsForSensitiveValues(safeRows, protectedDatasets, { maxRows: 40, maxCellChars: 240 }).rows;
    }
    const linkSnap = doc.analysisLinks?.[a.id] || null;
    lineageGroundTruth.push({
      analysisId: a.id,
      analysisName: screenStr(a.name),
      type: a.type,
      sourceTable: screenStr(a.tableName || ds?.table?.name || a.tableId || ''),
      analysisSourceVersion: a.sourceVersion ?? null,
      currentTableVersion: ds?.version ?? a.sourceVersion ?? null,
      stale: Boolean(a.stale || (ds?.version != null && a.sourceVersion != null && Number(ds.version) !== Number(a.sourceVersion))),
      snapshotSyncedInDoc: Boolean(linkSnap && linkSnap.runId === (a.runId || a.id)),
      inclusionFilter: screenStr(a.filterSummary || '默认全表'),
      sampleSizeN: a.n,
      pValue: a.pValue ?? null,
      summaryRows: safeRows
    });
  }

  const refs = orderedDocumentReferences(doc).map((p, idx) => ({
    index: idx + 1,
    title: p.title,
    year: p.year,
    journal: p.journal
  }));

  if (!linkedAnalyses.length) {
    return {
      checkedAt: new Date().toISOString(),
      verdict: 'NO_LINKED_LINEAGE',
      mode: 'structural_lineage_only',
      model: null,
      checkedAnalysesCount: 0,
      autoAnchorCount,
      summary: '当前文稿尚未关联任何 R 统计分析快照，请先在「统计分析」中将结果链接至本文稿后再执行血缘核验。',
      issues: []
    };
  }

  const deterministicIssues = [];
  for (const item of freshness.items || []) {
    deterministicIssues.push({
      severity: 'warning',
      category: 'stale_lineage',
      proseQuote: item.name || doc.title,
      lineageTruth: item.reason,
      suggestion: item.fix
    });
  }

  // Check out-of-range Vancouver citation markers [k]
  for (const m of manualProseSafe.matchAll(/\[(\d+)\]/g)) {
    const idx = Number(m[1]);
    if (Number.isFinite(idx) && idx > refs.length) {
      deterministicIssues.push({
        severity: 'warning',
        category: 'citation',
        proseQuote: m[0],
        lineageTruth: `当前文稿仅关联 ${refs.length} 篇参考文献`,
        suggestion: `请核对引文角标 ${m[0]} 是否漏插文献或编号越界。`
      });
    }
  }

  const provider = get('settings', 'provider');
  if (isProviderConfigured(provider) && manualProseSafe) {
    const rawReply = await callModelForProseLineageVerification(
      provider,
      { documentTitle: screenStr(doc.title), manualProse: manualProseSafe, lineageGroundTruth, references: refs },
      signal
    );
    const parsed = parseJsonObjectLoose(rawReply);
    if (!parsed || !['CONSISTENT', 'MISMATCH_FOUND'].includes(parsed.verdict)) {
      throw new Error('模型未返回有效的血缘核验结构化结果，请重试。');
    }
    const llmIssues = (Array.isArray(parsed.issues) ? parsed.issues : []).map(it => ({
      severity: ['error', 'warning', 'info'].includes(it?.severity) ? it.severity : 'warning',
      category: String(it?.category || 'number_drift'),
      proseQuote: screenStr(it?.proseQuote || ''),
      lineageTruth: screenStr(it?.lineageTruth || ''),
      suggestion: screenStr(it?.suggestion || '')
    }));
    const mergedIssues = [...deterministicIssues, ...llmIssues];
    const hasMismatch = parsed.verdict === 'MISMATCH_FOUND' || llmIssues.some(i => i.severity === 'error');
    const finalVerdict = hasMismatch
      ? 'MISMATCH_FOUND'
      : (freshness.stale ? 'STALE_LINEAGE' : 'CONSISTENT');
    return {
      checkedAt: new Date().toISOString(),
      verdict: finalVerdict,
      mode: 'llm_plus_lineage',
      model: provider.model || 'configured-llm',
      checkedAnalysesCount: lineageGroundTruth.length,
      autoAnchorCount,
      ...(protectedDatasets.length ? { privacyProtected: true } : {}),
      summary: screenStr(parsed.summary || '') ||
        (finalVerdict === 'CONSISTENT' ? '自由正文数值与关联 R 统计血缘完全一致。' : '发现自由正文与关联统计血缘存在不一致项，请逐条复核。'),
      issues: mergedIssues
    };
  }

  // Fallback when no LLM provider is configured: run deterministic numeric coverage cross-check against lineage summaryRows
  const expectedMetrics = [];
  for (const lg of lineageGroundTruth) {
    for (const row of lg.summaryRows || []) {
      const grpLabel = String(row.group ?? row.Comparison ?? row.Variable ?? row.term ?? '').trim();
      const isParametricRow = !row.Method || /Welch|ANOVA|t-test|parametric/i.test(String(row.Method));
      for (const [k, v] of Object.entries(row)) {
        if (v === null || v === undefined || v === '') continue;
        if (/_mean$|^mean$/i.test(k) && Number.isFinite(Number(v))) {
          expectedMetrics.push({
            analysisName: lg.analysisName,
            version: lg.analysisSourceVersion,
            group: grpLabel,
            metric: k,
            formatted2: Number(v).toFixed(2),
            rawStr: String(Number(v))
          });
        } else if (isParametricRow && (/^Group\d+_Summary$/i.test(k) || /^Group_/i.test(k)) && typeof v === 'string') {
          const pm = v.trim().match(/^(-?\d+\.\d+)\s*±/);
          if (pm) {
            expectedMetrics.push({
              analysisName: lg.analysisName,
              version: lg.analysisSourceVersion,
              group: grpLabel,
              metric: k,
              formatted2: Number(pm[1]).toFixed(2),
              rawStr: String(Number(pm[1]))
            });
          }
        }
      }
    }
  }

  if (manualProseSafe && expectedMetrics.length > 0) {
    const proseDecimals = [...manualProseSafe.matchAll(/\b\d+\.\d{1,4}\b/g)].map(m => m[0]);
    if (proseDecimals.length > 0) {
      const missingMetrics = expectedMetrics.filter(em =>
        !manualProseSafe.includes(em.formatted2) && !manualProseSafe.includes(em.rawStr)
      );
      if (missingMetrics.length > 0) {
        for (const mm of missingMetrics) {
          deterministicIssues.push({
            severity: 'error',
            category: 'number_drift',
            proseQuote: `自由正文/手写表格未检出最新统计值 ${mm.formatted2}`,
            lineageTruth: `${mm.analysisName} (v${mm.version ?? '?'})${mm.group ? ' · ' + mm.group : ''} · ${mm.metric} = ${mm.formatted2}`,
            suggestion: `当前自由正文含小数指标但未出现最新血缘值 ${mm.formatted2}，请核对上半部分文字或手写表格是否仍停留在修订前旧数值。`
          });
        }
      }
    }
  }

  const hasErr = deterministicIssues.some(i => i.severity === 'error');
  const verdict = hasErr ? 'MISMATCH_FOUND' : (freshness.stale ? 'STALE_LINEAGE' : 'CONSISTENT');
  return {
    checkedAt: new Date().toISOString(),
    verdict,
    mode: 'structural_lineage_only',
    model: null,
    checkedAnalysesCount: lineageGroundTruth.length,
    autoAnchorCount,
    summary: hasErr
      ? '确定性血缘数值扫描发现上半部分自由正文可能未同步最新 R 统计均值（连接大模型后可进一步核验语义与差值）。'
      : (freshness.stale
        ? '关联统计快照存在待重算或待同步项，请先同步下半部分血缘快照。'
        : '确定性血缘结构与关键均值扫描通过（当前未配置大模型，配置模型后可执行完整 LLM 语义级正文核验）。'),
    issues: deterministicIssues
  };
}
