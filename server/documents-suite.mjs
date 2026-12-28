import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { Document, Paragraph, HeadingLevel, Packer, TextRun, Table, TableRow, TableCell } from 'docx';
import { dataDir, events, get, put, remove } from './store.mjs';
import { analyses, analysisSummaryForExport } from './analysis.mjs';
import {
  owner, owned, projectOf, projectAssets, projectPapers, projectDataset, folderSlot, checkFolder,
  tables, sourceDataset, sourceLineage, sourceProtection,
  shareableSummaryRows, screenRowsForSensitiveValues, screenTextForSensitiveValues
} from './projects.mjs';
import { saveDocument, exportDocx } from './domain.mjs';
import { isProviderConfigured, providerHeaders, redactProviderError } from './provider.mjs';
import { tiptapDocToMarkdown, markdownToTiptapDoc, upgradeLegacyMarkdownDoc, inlineNodeToMarkdown, parseInlineMarks } from './markdown.mjs';
import { commitAssetVersion } from './vcs.mjs';
import { PPTX_THEMES, buildSmartDeckSpecFromDocument, renderDeckSpecToBuffer } from './pptx-studio.mjs';
import { assessDeliveryFreshness, enforceDeliveryFreshness } from './freshness.mjs';
import { projectPolicy } from './checkpoints.mjs';
import {
  isEditableTextFormat,
  resolveAnalysisArtifactPath,
  resolveProjectFileDiskPath,
  writeProjectFileBlob
} from './project-fs.mjs';

const blobDir = path.join(dataDir, 'documents');

const LANG_LABELS = {
  'zh-CN': '简体中文 (Chinese)',
  'en-US': '学术英文 (Academic English)',
  'ja-JP': '日本語 (Japanese)',
  'ko-KR': '한국어 (Korean)',
  'de-DE': 'Deutsch (German)',
  'fr-FR': 'Français (French)',
  'es-ES': 'Español (Spanish)'
};

export function defaultSecondaryLanguageFor(primaryLang) {
  if (primaryLang === 'zh-CN') return 'en-US';
  if (primaryLang === 'en-US') return 'zh-CN';
  // 日语等其他语言默认转换为中文
  return 'zh-CN';
}

export function detectManuscriptLanguage(text, fallbackLang = 'zh-CN') {
  const clean = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/【统计快照 · [^】\n]+】/g, ' ');
  const kana = (clean.match(/[\u3040-\u30ff]/g) || []).length;
  if (kana >= 2) return 'ja-JP';
  const hangul = (clean.match(/[\uac00-\ud7af]/g) || []).length;
  if (hangul >= 2) return 'ko-KR';
  const cjk = (clean.match(/[\u4e00-\u9fff]/g) || []).length;
  const latin = (clean.match(/[A-Za-zÀ-ÖØ-öø-ÿ]/g) || []).length;
  if (cjk >= 4 && cjk * 3 >= latin) return 'zh-CN';
  if (latin >= 6) {
    if (/[äöüßÄÖÜ]/.test(clean) || (clean.match(/\b(und|der|die|das|für|mit|studie|patienten|ergebnisse)\b/gi) || []).length >= 2) {
      return 'de-DE';
    }
    if (/[éèêëàâùûçœæ]/i.test(clean) || (clean.match(/\b(les|des|dans|pour|avec|étude|patients|résultats)\b/gi) || []).length >= 2) {
      return 'fr-FR';
    }
    if (/[ñ¿¡]/i.test(clean) || (clean.match(/\b(los|las|del|para|con|estudio|pacientes)\b/gi) || []).length >= 2) {
      return 'es-ES';
    }
    return 'en-US';
  }
  if (cjk > 0) return 'zh-CN';
  if (latin > 0) return 'en-US';
  return fallbackLang || 'zh-CN';
}

export function normalizePrimarySecondaryBilingual(doc, fallbackLang = 'zh-CN') {
  const currentBodyMd = tiptapDocToMarkdown(upgradeLegacyMarkdownDoc(doc.content));
  const prev = doc.bilingual || {};
  const detectedPrimary = detectManuscriptLanguage(currentBodyMd, fallbackLang);

  if (prev.mode === 'primary_secondary') {
    const primaryLangPref = prev.primaryLangPref || 'auto';
    const primaryLang = primaryLangPref === 'auto'
      ? detectManuscriptLanguage(currentBodyMd, prev.primaryLang || fallbackLang)
      : primaryLangPref;
    const secondaryLangPref = prev.secondaryLangPref || 'auto';
    let secondaryLang = secondaryLangPref === 'auto'
      ? defaultSecondaryLanguageFor(primaryLang)
      : secondaryLangPref;
    if (secondaryLangPref === 'auto' && secondaryLang === primaryLang) {
      secondaryLang = defaultSecondaryLanguageFor(primaryLang);
    }
    const secondaryMarkdown = typeof prev.secondaryMarkdown === 'string'
      ? prev.secondaryMarkdown
      : (typeof prev.sourceMarkdown === 'string' ? prev.sourceMarkdown : '');
    if (doc.id && prev.lastSyncedAt && !prev.needsSync && secondaryMarkdown.trim() && !existsSync(blockCacheFilePath(doc.id))) {
      recordAlignedBlocksToCache(doc.id, markdownToTiptapDoc(currentBodyMd), markdownToTiptapDoc(secondaryMarkdown), primaryLang, secondaryLang, prev.journalStyle || 'nature');
    }
    return {
      mode: 'primary_secondary',
      enabled: Boolean(prev.enabled),
      primaryLangPref,
      secondaryLangPref,
      primaryLang,
      secondaryLang,
      secondaryMarkdown,
      journalStyle: prev.journalStyle || 'nature',
      autoSync: Boolean(prev.autoSync),
      lastSyncedAt: prev.lastSyncedAt,
      needsSync: Boolean(prev.needsSync),
      engine: prev.engine
    };
  }

  // Legacy migration: preserve genuinely synced translations; clear stale duplicate copies from old init_from_body
  const hadGenuineSync = Boolean(prev.lastSyncedAt) &&
    typeof prev.sourceMarkdown === 'string' &&
    prev.sourceMarkdown.trim() &&
    prev.sourceMarkdown.trim() !== currentBodyMd.trim();

  if (hadGenuineSync) {
    const primaryLang = prev.targetLang || detectedPrimary;
    const secondaryLang = prev.sourceLang || defaultSecondaryLanguageFor(primaryLang);
    return {
      mode: 'primary_secondary',
      enabled: Boolean(prev.enabled),
      primaryLangPref: primaryLang,
      secondaryLangPref: secondaryLang,
      primaryLang,
      secondaryLang,
      secondaryMarkdown: prev.sourceMarkdown,
      journalStyle: prev.journalStyle || 'nature',
      autoSync: Boolean(prev.autoSync),
      lastSyncedAt: prev.lastSyncedAt,
      needsSync: Boolean(prev.needsSync),
      engine: prev.engine
    };
  }

  const primaryLang = detectedPrimary;
  const secondaryLang = defaultSecondaryLanguageFor(primaryLang);
  return {
    mode: 'primary_secondary',
    enabled: Boolean(prev.enabled),
    primaryLangPref: 'auto',
    secondaryLangPref: 'auto',
    primaryLang,
    secondaryLang,
    secondaryMarkdown: '',
    journalStyle: prev.journalStyle || 'nature',
    autoSync: Boolean(prev.autoSync),
    lastSyncedAt: undefined,
    needsSync: false,
    engine: undefined
  };
}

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

const protectedText = /`[^`\n]+`|【统计快照 · [^】\n]+】|https?:\/\/[^\s<>)\]}）”’》】、，。；：！？]*[^\s<>.,;:!?)\]}）”’》】、，。；：！？]|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|[A-Za-z]+(?:-[A-Za-z]+)*-?\d+(?:[.-][A-Za-z0-9]+)*|\[\d+(?:\s*[-–,]\s*\d+)*\]|\([^()\n]{1,80},\s*(?:18|19|20)\d{2}[a-z]?\)|(?<![A-Za-z0-9])[-+−]?(?:\d+(?:,\d{3})*(?:\.\d+)*|\.\d+)(?:[eE][-+]?\d+)?%?/gu;

function normalizeProtectedFact(tok) {
  const s = String(tok || '');
  if (
    s.startsWith('`') ||
    s.startsWith('【统计快照') ||
    s.startsWith('[') ||
    s.startsWith('(') ||
    /^https?:\/\//i.test(s) ||
    s.includes('@') ||
    /^[A-Za-z]/.test(s)
  ) {
    return s;
  }
  // Allow thousands separators ("12,500" <-> "12500") and minus/sign phrasing ("-25.0%" <-> "缩短 25.0%")
  // while keeping exact significant digits & decimals ("0.042" !== "0.0042", "29" !== "28").
  return s.replace(/^[-+−]/, '').replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');
}

function structuralAnchorSnapshot(node) {
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'codeBlock') {
    const text = (node.content || []).map(child => child.text || '').join('');
    const anchor = text.match(/^【统计快照 · [^】]+】/)?.[0];
    return [node.type, node.attrs?.level, anchor, node.type === 'codeBlock' ? text : null];
  }
  return [node.type, ...(node.content || []).map(structuralAnchorSnapshot)];
}

function translationSnapshot(node) {
  if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'codeBlock') {
    const text = (node.content || []).map(child => child.text || '').join('');
    const anchor = text.match(/^【统计快照 · [^】]+】/)?.[0];
    const inlineMd = node.type === 'codeBlock' ? text : inlineNodeToMarkdown(node);
    const facts = node.type === 'codeBlock'
      ? text
      : (inlineMd.match(protectedText) || []).map(normalizeProtectedFact).sort();
    return [node.type, node.attrs?.level, anchor, facts];
  }
  return [node.type, ...(node.content || []).map(translationSnapshot)];
}

async function parseResponsesApiOutput(res) {
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('text/event-stream') && res.body) {
    const decoder = new TextDecoder('utf-8');
    let buf = '';
    let acc = '';
    let fallbackDone = '';
    let streamErr = '';
    const consumeLine = rawLine => {
      const line = rawLine.replace(/\r$/, '');
      if (!line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') return;
      try {
        const ev = JSON.parse(dataStr);
        if (ev.type === 'response.output_text.delta' && ev.delta) acc += ev.delta;
        else if (ev.type === 'response.output_text.done' && ev.text) fallbackDone = ev.text;
        else if (ev.type === 'response.failed' || ev.type === 'error') {
          streamErr = ev.response?.error?.message || ev.error?.message || ev.message || '模型流式响应中断。';
        } else if (ev.type === 'response.completed' && !acc && !fallbackDone && Array.isArray(ev.response?.output)) {
          fallbackDone = ev.response.output
            .filter(i => i.type === 'message')
            .flatMap(i => i.content || [])
            .filter(c => c.type === 'output_text')
            .map(c => c.text)
            .join('\n');
        }
      } catch { /* ignore partial SSE chunk */ }
    };
    for await (const chunk of res.body) {
      buf += decoder.decode(chunk, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) !== -1) {
        consumeLine(buf.slice(0, idx));
        buf = buf.slice(idx + 1);
      }
    }
    buf += decoder.decode();
    if (buf.trim()) consumeLine(buf);
    if (!acc && !fallbackDone && streamErr) throw new Error(streamErr);
    return acc || fallbackDone;
  }
  const json = await res.json();
  if (json.error?.message) throw new Error(String(json.error.message));
  if (json.status && json.status !== 'completed') throw new Error('模型未完成整篇翻译。');
  return json.output_text || (json.output || []).flatMap(item => item.content || []).filter(c => c.type === 'output_text').map(c => c.text).join('\n');
}

async function callModelForTranslation(provider, { markdown, sourceLang, targetLang, journalStyle = 'nature', structured = false, blockCount = 0, extraInstruction = '', signal }) {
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
      'Translate each entry of the supplied JSON array of Markdown blocks in place. Each entry is one heading, paragraph, list item, or table cell that will be slotted directly back into the original document.',
      'Preserve inline Markdown emphasis (**bold** and *italic*) around the corresponding translated phrases.',
      'Preserve every ⟦M0⟧ style placeholder verbatim (each placeholder in an entry MUST appear exactly once in that same translated entry; natural target-language word order is encouraged — for example translate "⟦M0⟧ of ⟦M1⟧ reports" naturally as "⟦M1⟧ 份报告中的 ⟦M0⟧ 份" while keeping both placeholders; if an entry starts with ⟦M0⟧ representing a statistical snapshot header, keep ⟦M0⟧ at the very start).',
      'Return ONLY a valid JSON array of translated strings with the exact same length and order, with no Markdown code fences or extra commentary.',
      ...(extraInstruction ? [extraInstruction] : [])
    ] : [
      `STRICT PROVENANCE RULES:`,
      `1. Preserve EVERY Markdown heading (#, ##, ###), Markdown table structure (| ... |), and bullet/numbered list.`,
      `2. Maintain exact 1:1 top-level block boundaries${blockCount > 0 ? ` (input has ${blockCount} top-level blocks; output MUST have ${blockCount} top-level blocks)` : ''}: NEVER merge two paragraphs into one (even if a parenthetical or sentence continues after a blank line) and NEVER split one paragraph into two (for example, translate "Sincerely," as a single paragraph such as "此致敬礼，" rather than splitting into two paragraphs).`,
      `3. Keep every Arabic numeral literally as Arabic digits (including keeping "0" as "0" rather than "零" or "zero"), and preserve all URLs, DOIs, email addresses, model/protocol identifiers, code blocks, and citation markers ([1] or (Author, Year)) in the same paragraph/table cell. Do NOT convert spelled-out number words (such as "two", "three", "five" or "两", "三", "五") into Arabic digits or vice versa.`,
      `4. If a paragraph starts with "【统计快照 · <Name>】", KEEP the exact prefix "【统计快照 · <Name>】" intact at the start of that paragraph so ClinSaber's reactive R snapshot synchronization continues to bind to it, and translate only the remainder of that paragraph into ${tgtName}.`,
      `5. Output ONLY the translated Markdown manuscript without code fences or commentary.`
    ]),
    ...(provider.wireApi !== 'responses' && /qwen3/i.test(provider.model || '') ? ['/no_think'] : [])
  ].join('\n');

  let out;
  const timeout = AbortSignal.timeout(180000);
  const requestSignal = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const fastTranslationEffort = (provider.reasoningEffort && provider.reasoningEffort !== 'default' && provider.reasoningEffort !== 'none')
    ? 'low'
    : null;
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
        ...(fastTranslationEffort ? { reasoning: { effort: fastTranslationEffort } } : {})
      }),
      signal: requestSignal
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`双语引擎接口返回 ${res.status}：${redactProviderError(detail, provider).slice(0, 260)}`);
    }
    out = await parseResponsesApiOutput(res);
  } else {
    const disableLocalCoT = provider.reasoningEffort === 'none' || /:11434\b/.test(provider.baseUrl || '');
    const res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: providerHeaders(provider),
      body: JSON.stringify({
        model: provider.model,
        ...(disableLocalCoT ? { reasoning_effort: 'none' } : {}),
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
    const msgContent = json.choices?.[0]?.message?.content;
    out = Array.isArray(msgContent)
      ? msgContent.map(part => (typeof part === 'string' ? part : part?.text || '')).join('')
      : msgContent;
  }
  if (typeof out !== 'string' || !out.trim()) throw new Error('模型未返回有效译文。');
  const strippedThink = out.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const text = strippedThink || out.trim();
  return text.match(/^```(?:[a-zA-Z0-9_-]+)?[ \t]*\r?\n([\s\S]+?)\r?\n```$/i)?.[1]?.trim() ?? text;
}

function parseTranslatedJsonArray(raw) {
  const trimmed = String(raw || '').trim();
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
  } catch { /* try bracket slice fallback */ }
  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    try {
      const parsed = JSON.parse(trimmed.slice(firstBracket, lastBracket + 1));
      if (Array.isArray(parsed)) return parsed;
    } catch { /* return null */ }
  }
  return null;
}

function validateProtectedSegment(rawSegment, facts) {
  if (typeof rawSegment !== 'string' || !rawSegment.trim()) {
    return { ok: false, reason: 'empty' };
  }
  const normalized = rawSegment.replace(/⟦\s*M(\d+)\s*⟧/g, '⟦M$1⟧');
  const matches = normalized.match(/⟦M\d+⟧/g) || [];
  const matchSet = new Set(matches);
  const anchorMustStayFirst = facts[0]?.fact?.startsWith('【统计快照 · ') && !normalized.trimStart().startsWith(facts[0].token);
  if (
    anchorMustStayFirst ||
    matches.length !== facts.length ||
    matchSet.size !== facts.length ||
    facts.some(({ token }) => !matchSet.has(token))
  ) {
    return { ok: false, reason: 'placeholder_mismatch' };
  }
  return { ok: true, normalized };
}

const DENSE_ABBREV_TAIL_RX =
  /(?:^|[\s([{"'“‘])(?:Fig|Figs|Tab|Tabs|Table|Eq|Eqs|Ref|Refs|Supp|Suppl|et\s+al|al|vs|v|cf|e\.g|i\.e|etc|Dr|Drs|Prof|Profs|Mr|Mrs|Ms|No|Nos|Vol|Vols|Iss|pp|p|ca|approx|Dept|Univ|Inc|Ltd|Co|Corp|Jr|Sr|St|Mt|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.\s*$/i;
const DENSE_INITIAL_TAIL_RX = /(?:^|[\s([{"'“‘])[A-Z]\.\s*$/;

function hasBalancedInlineMarkdown(s) {
  if (((s.match(/`/g) || []).length % 2) !== 0) return false;
  if (((s.match(/\*\*/g) || []).length % 2) !== 0) return false;
  const withoutBold = s.replace(/\*\*/g, '');
  if (((withoutBold.match(/\*/g) || []).length % 2) !== 0) return false;
  return true;
}

function splitBalancedMarkdownSentences(inlineMd, sourceLang = 'en-US') {
  const text = String(inlineMd || '').trim();
  if (!text) return [];
  const locale = String(sourceLang || 'en').split('-')[0].toLowerCase() || 'en';
  let rawParts;
  try {
    const seg = new Intl.Segmenter(locale, { granularity: 'sentence' });
    rawParts = Array.from(seg.segment(text)).map(p => p.segment);
  } catch {
    rawParts = text.match(/[^。！？!?.;；\n]+[。！？!?.;；]?['"”’)\]]*\s*/g) || [text];
  }
  const merged = [];
  for (const part of rawParts) {
    if (!merged.length) {
      merged.push(part);
      continue;
    }
    const prev = merged[merged.length - 1];
    const isFileExt = /\.$/.test(prev) && /^[a-z0-9]{1,5}\b/.test(part);
    const hasSnapshotUnclosed = prev.includes('【统计快照 · ') && !prev.includes('】');
    if (
      !hasBalancedInlineMarkdown(prev) ||
      hasSnapshotUnclosed ||
      DENSE_ABBREV_TAIL_RX.test(prev) ||
      DENSE_INITIAL_TAIL_RX.test(prev) ||
      isFileExt ||
      !/[\p{L}\p{N}]/u.test(prev) ||
      !/[\p{L}\p{N}]/u.test(part)
    ) {
      merged[merged.length - 1] += part;
    } else {
      merged.push(part);
    }
  }
  return merged.map(s => s.trim()).filter(Boolean);
}

function joinTranslatedSentences(parts, targetLang = 'zh-CN') {
  const isCjkTarget = /^(?:zh|ja)/i.test(String(targetLang || ''));
  if (!isCjkTarget) return parts.map(p => p.trim()).filter(Boolean).join(' ');
  let out = '';
  for (const raw of parts) {
    const p = raw.trim();
    if (!p) continue;
    if (!out) {
      out = p;
      continue;
    }
    const needSpace = /[A-Za-z0-9]$/.test(out) && /^[A-Za-z0-9]/.test(p);
    out += (needSpace ? ' ' : '') + p;
  }
  return out;
}

function maskProtectedFacts(text, pattern = protectedText) {
  const facts = [];
  const masked = text.replace(pattern, fact => {
    const token = `⟦M${facts.length}⟧`;
    facts.push({ token, fact });
    return token;
  });
  return { masked, facts };
}

const STRUCTURAL_ONLY_PROTECTED_RX =
  /`[^`\n]+`|【统计快照 · [^】\n]+】|https?:\/\/[^\s<>)\]}）”’》】、，。；：！？]*[^\s<>.,;:!?)\]}）”’》】、，。；：！？]|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gu;

const SPELLED_NUMBER_WORDS_MAP = {
  zero: '0', none: '0',
  one: '1', single: '1', first: '1', january: '1',
  two: '2', both: '2', pair: '2', second: '2', february: '2',
  three: '3', third: '3', march: '3',
  four: '4', fourth: '4', april: '4',
  five: '5', fifth: '5', may: '5',
  six: '6', sixth: '6', june: '6',
  seven: '7', seventh: '7', july: '7',
  eight: '8', eighth: '8', august: '8',
  nine: '9', ninth: '9', september: '9',
  ten: '10', tenth: '10', october: '10',
  eleven: '11', eleventh: '11', november: '11',
  twelve: '12', twelfth: '12', december: '12',
  '零': '0', '无': '0',
  '一': '1', '二': '2', '两': '2', '三': '3', '四': '4',
  '五': '5', '六': '6', '七': '7', '八': '8', '九': '9', '十': '10',
  '十一': '11', '十二': '12'
};

function spelledDigitsPresentInText(text) {
  const present = new Set();
  const s = String(text || '');
  for (const [word, digit] of Object.entries(SPELLED_NUMBER_WORDS_MAP)) {
    if (/^[a-z]+$/i.test(word)) {
      if (new RegExp(`\\b${word}\\b`, 'i').test(s)) present.add(digit);
    } else if (s.includes(word)) {
      present.add(digit);
    }
  }
  return present;
}

function diffProtectedFacts(originalText, candidateText, { allowTargetSpelledWords = false } = {}) {
  const srcFacts = (String(originalText || '').match(protectedText) || []).map(normalizeProtectedFact);
  const tgtFacts = (String(candidateText || '').match(protectedText) || []).map(normalizeProtectedFact);
  const remainingSrc = [...srcFacts];
  const extra = [];
  for (const tf of tgtFacts) {
    const idx = remainingSrc.indexOf(tf);
    if (idx !== -1) {
      remainingSrc.splice(idx, 1);
    } else {
      extra.push(tf);
    }
  }
  const sourceSpelledDigits = spelledDigitsPresentInText(originalText);
  const unexpectedExtra = extra.filter(tok => !sourceSpelledDigits.has(tok));
  let unverifiedMissing = remainingSrc;
  if (allowTargetSpelledWords && remainingSrc.length > 0) {
    const targetSpelledDigits = spelledDigitsPresentInText(candidateText);
    unverifiedMissing = remainingSrc.filter(tok => !targetSpelledDigits.has(tok));
  }
  return {
    ok: unverifiedMissing.length === 0 && unexpectedExtra.length === 0,
    missing: unverifiedMissing,
    extra: unexpectedExtra
  };
}

async function translateVerifiedUnmaskedUnit(provider, originalText, options) {
  const text = String(originalText || '').trim();
  if (!text) return text;
  if (text.includes('\n')) {
    const lines = text.split('\n');
    const outLines = [];
    for (const ln of lines) {
      if (!ln.trim() || !/\p{L}/u.test(ln.replace(protectedText, ''))) {
        outLines.push(ln);
        continue;
      }
      const trLn = await translateVerifiedUnmaskedUnit(provider, ln, options);
      if (!trLn) return null;
      outLines.push(trLn);
    }
    return outLines.join('\n');
  }

  const { masked: structMasked, facts: structFacts } = maskProtectedFacts(text, STRUCTURAL_ONLY_PROTECTED_RX);
  const baseHint =
    'CONTEXT-VISIBLE FACT CHECK: Keep every Arabic numeral (including small integers like Stage 1 -> 阶段 1, 0 -> 0), decimal, percentage (e.g. 95%), ratio (e.g. 27/120), model/arm/figure identifier (e.g. Qwen3-8B, A0, F3, S15, step-0), and bracketed citation (e.g. [29]) verbatim in Arabic/Latin characters. Do NOT convert spelled-out number words (two/four/six/seven or 两/四/六/七) into digits or digits into words.';

  const attemptOnce = async (extraHint, allowTargetSpelledWords = false) => {
    const resp = await callModelForTranslation(provider, {
      ...options,
      markdown: JSON.stringify([structMasked]),
      structured: true,
      extraInstruction: extraHint ? `${baseHint}\n${extraHint}` : baseHint
    });
    const arr = parseTranslatedJsonArray(resp);
    if (!Array.isArray(arr) || arr.length !== 1) return { ok: false };
    const structCheck = validateProtectedSegment(arr[0], structFacts);
    if (!structCheck.ok) return { ok: false };
    const restored = structFacts.reduce(
      (val, { token, fact }) => val.replace(token, () => fact),
      structCheck.normalized.trim()
    );
    const diff = diffProtectedFacts(text, restored, { allowTargetSpelledWords });
    return { ok: diff.ok, restored, diff };
  };

  let res = await attemptOnce('', false);
  if (res.ok) return res.restored;

  if (res.diff) {
    const parts = [];
    if (res.diff.missing.length) {
      parts.push(`omitted required Arabic/Latin token(s): ${[...new Set(res.diff.missing)].join(', ')} (keep them as exact Arabic digits / Latin IDs, e.g. write "1" rather than "一")`);
    }
    if (res.diff.extra.length) {
      parts.push(`introduced unexpected numeric/identifier token(s): ${[...new Set(res.diff.extra)].join(', ')}`);
    }
    res = await attemptOnce(
      `CRITICAL RETRY: Your previous translation ${parts.join('; ')}. Output a JSON array of length 1 preserving every source number, percentage, ratio, citation, and identifier verbatim.`,
      true
    );
    if (res.ok) return res.restored;
  }
  return null;
}

function splitBalancedClauses(text, maxFactsPerClause = 10) {
  const s = String(text || '').trim();
  if (!s) return [];

  // Find all top-level punctuation break points (index inclusive of trailing punctuation)
  const breaks = [];
  let paren = 0;
  let bracket = 0;
  let inCode = false;
  let inMath = false;
  for (let i = 0; i < s.length - 1; i++) {
    const ch = s[i];
    if (ch === '`') { inCode = !inCode; continue; }
    if (inCode) continue;
    if (ch === '$') { inMath = !inMath; continue; }
    if (inMath) continue;
    if (ch === '(' || ch === '（') { paren++; continue; }
    if (ch === ')' || ch === '）') { paren = Math.max(0, paren - 1); continue; }
    if (ch === '[' || ch === '【') { bracket++; continue; }
    if (ch === ']' || ch === '】') { bracket = Math.max(0, bracket - 1); continue; }
    if (paren !== 0 || bracket !== 0) continue;

    const nextCh = s[i + 1] || '';
    const rest = s.slice(i + 1);
    if (ch === ';' || ch === '；') {
      breaks.push({ endIdx: i + 1, strong: true });
    } else if ((ch === ':' && /\s/.test(nextCh)) || ch === '：') {
      breaks.push({ endIdx: i + 1, strong: true });
    } else if ((ch === ',' && /\s/.test(nextCh)) || ch === '，') {
      const isStrongConj = /^\s*(?:whereas|while|whilst|although|though|yet|but|and\s+(?:on|in|across|under|at|for)|而|但|同时|且)\b/i.test(rest)
        || /^\s*(?:而|但|同时|并且|且)/.test(rest);
      breaks.push({ endIdx: i + 1, strong: isStrongConj });
    }
  }
  if (!breaks.length) return [];

  const isValidPiece = piece =>
    Boolean(piece) &&
    /\p{L}/u.test(piece.replace(protectedText, '')) &&
    hasBalancedInlineMarkdown(piece) &&
    !(piece.includes('【统计快照 · ') && !piece.includes('】'));

  const sliceWithPredicate = useAllCommas => {
    const pieces = [];
    let cursor = 0;
    for (const br of breaks) {
      if (!useAllCommas && !br.strong) continue;
      const candidate = s.slice(cursor, br.endIdx).trim();
      const remainder = s.slice(br.endIdx).trim();
      if (!isValidPiece(candidate) || !/\p{L}/u.test(remainder.replace(protectedText, ''))) {
        continue;
      }
      if (useAllCommas && !br.strong) {
        const candFacts = (candidate.match(protectedText) || []).length;
        // Group small comma phrases together until reaching ~half of maxFactsPerClause
        if (candFacts < Math.max(3, Math.floor(maxFactsPerClause / 2))) continue;
      }
      pieces.push(candidate);
      cursor = br.endIdx;
    }
    const tail = s.slice(cursor).trim();
    if (tail) {
      if (pieces.length && !hasBalancedInlineMarkdown(tail)) {
        pieces[pieces.length - 1] += ' ' + tail;
      } else {
        pieces.push(tail);
      }
    }
    return pieces;
  };

  let clauses = sliceWithPredicate(false);
  const stillTooDense =
    clauses.length < 2 ||
    clauses.some(c => (c.match(protectedText) || []).length > maxFactsPerClause);
  if (stillTooDense) {
    const finer = sliceWithPredicate(true);
    if (finer.length > clauses.length) clauses = finer;
  }
  return clauses.length >= 2 ? clauses : [];
}

function ensureClauseTrailingPunctuation(translated, originalClause, isLast, targetLang) {
  if (isLast) return translated;
  const trimmedOrig = String(originalClause || '').trim();
  const trimmedTr = String(translated || '').trim();
  if (!trimmedTr) return trimmedTr;
  if (/[,，;；:：.。!?！？—–-]$/.test(trimmedTr)) return trimmedTr;
  const isCjk = /^(?:zh|ja)/i.test(String(targetLang || ''));
  if (/[;；]$/.test(trimmedOrig)) return trimmedTr + (isCjk ? '；' : ';');
  if (/[:：]$/.test(trimmedOrig)) return trimmedTr + (isCjk ? '：' : ':');
  if (/[,，]$/.test(trimmedOrig)) return trimmedTr + (isCjk ? '，' : ',');
  return trimmedTr;
}

async function translateSubunitsBatch(provider, subunits, options, allowClauseRescue = false) {
  if (!Array.isArray(subunits) || subunits.length <= 1) return null;

  const sentUnits = subunits.map(sent => {
    const { masked, facts } = maskProtectedFacts(sent);
    const translatable = /\p{L}/u.test(masked.replace(/⟦M\d+⟧|\*+/g, ''));
    return { sent, masked, facts, translatable };
  });

  const toSendIndices = [];
  const batchMasked = [];
  sentUnits.forEach((u, idx) => {
    if (u.translatable) {
      toSendIndices.push(idx);
      batchMasked.push(u.masked);
    }
  });
  if (!batchMasked.length) return joinTranslatedSentences(subunits, options.targetLang);

  const resp = await callModelForTranslation(provider, {
    ...options,
    markdown: JSON.stringify(batchMasked),
    structured: true
  });
  const parsed = parseTranslatedJsonArray(resp);
  if (!Array.isArray(parsed) || parsed.length !== batchMasked.length) {
    return null;
  }

  const restoredSentences = sentUnits.map(u => u.sent);
  for (let k = 0; k < toSendIndices.length; k++) {
    const unitIdx = toSendIndices[k];
    const unit = sentUnits[unitIdx];
    const isLastUnit = unitIdx === sentUnits.length - 1;
    let check = validateProtectedSegment(parsed[k], unit.facts);
    if (!check.ok && unit.facts.length > 0) {
      if (allowClauseRescue && unit.facts.length >= 6) {
        const clauses = splitBalancedClauses(unit.sent, 8);
        if (clauses.length >= 2) {
          const clauseRestored = await translateSubunitsBatch(provider, clauses, options, false);
          if (clauseRestored) {
            restoredSentences[unitIdx] = ensureClauseTrailingPunctuation(
              clauseRestored,
              unit.sent,
              isLastUnit,
              options.targetLang
            );
            continue;
          }
        }
      }
      const reqList = unit.facts.map(f => f.token).join(', ');
      const retryOne = await callModelForTranslation(provider, {
        ...options,
        markdown: JSON.stringify([unit.masked]),
        structured: true,
        extraInstruction: `CRITICAL: Output a JSON array of length 1 containing every one of these placeholders verbatim and exactly once: ${reqList}.`
      });
      const retryArr = parseTranslatedJsonArray(retryOne);
      if (Array.isArray(retryArr) && retryArr.length === 1) {
        check = validateProtectedSegment(retryArr[0], unit.facts);
      }
      if (!check.ok) {
        const unmaskedVerified = await translateVerifiedUnmaskedUnit(provider, unit.sent, options);
        if (unmaskedVerified) {
          restoredSentences[unitIdx] = ensureClauseTrailingPunctuation(
            unmaskedVerified,
            unit.sent,
            isLastUnit,
            options.targetLang
          );
          continue;
        }
      }
    }
    if (!check.ok) return null;
    const restoredRaw = unit.facts.reduce(
      (val, { token, fact }) => val.replace(token, () => fact),
      check.normalized.trim()
    );
    restoredSentences[unitIdx] = ensureClauseTrailingPunctuation(
      restoredRaw,
      unit.sent,
      isLastUnit,
      options.targetLang
    );
  }

  return joinTranslatedSentences(restoredSentences, options.targetLang);
}

async function translateDenseBlockBySentences(provider, originalInlineMd, options) {
  if (String(originalInlineMd || '').includes('\n')) {
    const lines = String(originalInlineMd).split('\n');
    const outLines = [];
    for (const ln of lines) {
      if (!ln.trim() || !/\p{L}/u.test(ln.replace(protectedText, ''))) {
        outLines.push(ln);
        continue;
      }
      const lineTranslated =
        (await translateDenseBlockBySentences(provider, ln, options)) ||
        (await translateVerifiedUnmaskedUnit(provider, ln, options));
      if (!lineTranslated) return null;
      outLines.push(lineTranslated);
    }
    return outLines.join('\n');
  }
  const sentences = splitBalancedMarkdownSentences(originalInlineMd, options.sourceLang);
  if (sentences.length >= 2) {
    // Proactively sub-shard any individual ultra-dense sentence (>= 12 anchors) at balanced clause boundaries
    const expandedUnits = [];
    for (const sent of sentences) {
      const factCount = (sent.match(protectedText) || []).length;
      if (factCount >= 12) {
        const subClauses = splitBalancedClauses(sent, 10);
        if (subClauses.length >= 2) {
          expandedUnits.push(...subClauses);
          continue;
        }
      }
      expandedUnits.push(sent);
    }
    return translateSubunitsBatch(provider, expandedUnits, options, true);
  }
  const clauses = splitBalancedClauses(originalInlineMd, 10);
  if (clauses.length >= 2) {
    return translateSubunitsBatch(provider, clauses, options, false);
  }
  return null;
}

async function translateProtectedFragments(provider, source, options) {
  const fragments = [];
  const pending = [];
  const densePending = [];
  const DENSE_FACT_THRESHOLD = 9;

  const visit = (node, parentType = '') => {
    if (node.type === 'codeBlock') return node;
    if (node.type === 'heading' || node.type === 'paragraph') {
      if (!Array.isArray(node.content) || !node.content.length) return node;
      const inlineMd = inlineNodeToMarkdown(node);
      if (!inlineMd.trim()) return node;
      const { masked, facts } = maskProtectedFacts(inlineMd);
      if (!/\p{L}/u.test(masked.replace(/⟦M\d+⟧|\*+/g, ''))) return node;
      const copy = { ...node, content: [...node.content] };
      // Proactively shard paragraphs with >= 9 numeric/identifier placeholders
      const canShardDense =
        facts.length >= DENSE_FACT_THRESHOLD &&
        (inlineMd.includes('\n') ||
          splitBalancedMarkdownSentences(inlineMd, options.sourceLang).length >= 2 ||
          splitBalancedClauses(inlineMd, 10).length >= 2);
      if (canShardDense) {
        densePending.push({ copy, blockType: node.type, parentType, originalInlineMd: inlineMd });
        return copy;
      }
      fragments.push(masked);
      pending.push({ copy, facts, blockType: node.type, parentType, originalInlineMd: inlineMd });
      return copy;
    }
    return node.content ? { ...node, content: node.content.map(child => visit(child, node.type)) } : node;
  };
  const content = visit(source);
  if (!fragments.length && !densePending.length) return content;

  const applyRestoredToCopy = (copy, restoredMd, blockType, parentType, originalInlineMd) => {
    let cleaned = restoredMd.trim();
    if (blockType === 'heading') {
      cleaned = cleaned.replace(/^#{1,6}\s+/, '');
    } else if (parentType === 'listItem' && !/^[-*+]\s+|^\d+[.)]\s+/.test(originalInlineMd)) {
      cleaned = cleaned.replace(/^(?:[-*+]|\d+[.)])\s+/, '');
    }
    if (parentType === 'tableCell' || parentType === 'tableHeader') {
      cleaned = cleaned.replace(/\r?\n+/g, ' ');
    }
    const parsedNodes = parseInlineMarks(cleaned);
    copy.content = parsedNodes.length ? parsedNodes : [{ type: 'text', text: cleaned }];
  };

  // 1. Translate proactively sentence/clause-sharded dense paragraphs
  for (const item of densePending) {
    const restoredDense =
      (await translateDenseBlockBySentences(provider, item.originalInlineMd, options)) ||
      (await translateVerifiedUnmaskedUnit(provider, item.originalInlineMd, options));
    if (!restoredDense) {
      throw new Error('逐段译文改变了引文或统计占位符。');
    }
    applyRestoredToCopy(item.copy, restoredDense, item.blockType, item.parentType, item.originalInlineMd);
  }

  if (!fragments.length) return content;

  // 2. Translate regular blocks in batches
  const BATCH_SIZE = 16;
  const batches = [];
  for (let start = 0; start < fragments.length; start += BATCH_SIZE) {
    batches.push(fragments.slice(start, start + BATCH_SIZE));
  }
  const batchOutputs = new Array(batches.length);
  const CONCURRENCY = 2;
  for (let w = 0; w < batches.length; w += CONCURRENCY) {
    const slice = batches.slice(w, w + CONCURRENCY);
    const resolved = await Promise.all(slice.map(async batch => {
      const response = await callModelForTranslation(provider, {
        ...options,
        markdown: JSON.stringify(batch),
        structured: true
      });
      const parsedBatch = parseTranslatedJsonArray(response);
      if (!Array.isArray(parsedBatch) || parsedBatch.length !== batch.length) {
        throw new Error('模型未完整返回逐段译文。');
      }
      return parsedBatch;
    }));
    resolved.forEach((arr, offset) => { batchOutputs[w + offset] = arr; });
  }
  const translatedAll = batchOutputs.flat();

  for (const [i, item] of pending.entries()) {
    const { copy, facts, blockType, parentType, originalInlineMd } = item;
    let check = validateProtectedSegment(translatedAll[i], facts);
    let rescuedText = null;
    if (!check.ok && facts.length > 0) {
      // First try sentence/clause split rescue if the block contains multiple sentences/clauses
      rescuedText = await translateDenseBlockBySentences(provider, originalInlineMd, options);
      if (!rescuedText) {
        const requiredList = facts.map(f => f.token).join(', ');
        const retryResp = await callModelForTranslation(provider, {
          ...options,
          markdown: JSON.stringify([fragments[i]]),
          structured: true,
          extraInstruction: `CRITICAL: Your output JSON array of length 1 MUST include every one of these placeholders exactly once: ${requiredList}.`
        });
        const retryArr = parseTranslatedJsonArray(retryResp);
        if (Array.isArray(retryArr) && retryArr.length === 1) {
          check = validateProtectedSegment(retryArr[0], facts);
        }
      }
      if (!rescuedText && !check.ok) {
        rescuedText = await translateVerifiedUnmaskedUnit(provider, originalInlineMd, options);
      }
    }
    if (rescuedText) {
      applyRestoredToCopy(copy, rescuedText, blockType, parentType, originalInlineMd);
      continue;
    }
    if (!check.ok) {
      throw new Error(check.reason === 'empty' ? '模型漏译了一个文本片段。' : '逐段译文改变了引文或统计占位符。');
    }
    const restoredMd = facts.reduce((value, { token, fact }) => value.replace(token, () => fact), check.normalized);
    applyRestoredToCopy(copy, restoredMd, blockType, parentType, originalInlineMd);
  }
  return content;
}

function singleBlockMarkdown(blockNode) {
  return tiptapDocToMarkdown({ type: 'doc', content: [blockNode] }).trim();
}

function computeBlockCacheKey(blockMd, from, to, style) {
  return createHash('sha256')
    .update(`${from}->${to}:${style || 'nature'}\n${blockMd}`)
    .digest('hex')
    .slice(0, 28);
}

function blockCacheFilePath(docId) {
  const safeId = String(docId || '').replace(/[^a-zA-Z0-9._-]/g, '_');
  return path.join(blobDir, `${safeId}.bi-cache.json`);
}

function loadDocBlockCache(docId) {
  try {
    const fp = blockCacheFilePath(docId);
    if (!existsSync(fp)) return {};
    const parsed = JSON.parse(readFileSync(fp, 'utf8'));
    return parsed && typeof parsed.entries === 'object' && !Array.isArray(parsed.entries) ? { ...parsed.entries } : {};
  } catch {
    return {};
  }
}

function saveDocBlockCache(docId, entries) {
  try {
    mkdirSync(blobDir, { recursive: true });
    const pairs = Object.entries(entries || {});
    const capped = Object.fromEntries(pairs.slice(-500));
    writeFileSync(blockCacheFilePath(docId), JSON.stringify({ entries: capped }), 'utf8');
  } catch { /* non-fatal cache write */ }
}

function recordAlignedBlocksToCache(docId, srcAst, tgtAst, from, to, style) {
  const srcBlocks = srcAst?.content || [];
  const tgtBlocks = tgtAst?.content || [];
  if (!srcBlocks.length || srcBlocks.length !== tgtBlocks.length) return;
  const cache = loadDocBlockCache(docId);
  let changed = false;
  for (let i = 0; i < srcBlocks.length; i++) {
    if (JSON.stringify(structuralAnchorSnapshot(srcBlocks[i])) !== JSON.stringify(structuralAnchorSnapshot(tgtBlocks[i]))) {
      continue;
    }
    const srcMd = singleBlockMarkdown(srcBlocks[i]);
    const tgtMd = singleBlockMarkdown(tgtBlocks[i]);
    if (!srcMd || !tgtMd) continue;
    const key = computeBlockCacheKey(srcMd, from, to, style);
    if (cache[key] !== tgtMd) {
      cache[key] = tgtMd;
      changed = true;
    }
  }
  if (changed) saveDocBlockCache(docId, cache);
}

function isPassthroughBlockNode(blockNode) {
  if (!blockNode || blockNode.type === 'codeBlock' || blockNode.type === 'horizontalRule') return true;
  const md = singleBlockMarkdown(blockNode);
  if (!md) return true;
  const stripped = md.replace(protectedText, '').replace(/[*_`#>|\-\s]+/g, '');
  return !/\p{L}/u.test(stripped);
}

async function translateRealtimeIncremental({
  projectId,
  docId,
  provider,
  original,
  existingTargetMd,
  hasTrustedExistingSync,
  needsSync,
  from,
  to,
  journalStyle,
  direction,
  signal
}) {
  const srcBlocks = original.content || [];
  const totalBlocks = srcBlocks.length;
  const cacheExisted = Boolean(docId && existsSync(blockCacheFilePath(docId)));
  const cache = loadDocBlockCache(docId);
  const existingTargetAst = typeof existingTargetMd === 'string' && existingTargetMd.trim()
    ? markdownToTiptapDoc(existingTargetMd)
    : null;
  const hasAlignedExisting = Boolean(
    hasTrustedExistingSync &&
    existingTargetAst?.content?.length === totalBlocks &&
    existingTargetAst.content.every((b, idx) =>
      JSON.stringify(structuralAnchorSnapshot(b)) === JSON.stringify(structuralAnchorSnapshot(srcBlocks[idx]))
    )
  );

  // Auto-bootstrap cache only from pristine unedited legacy synced documents that have no cache file yet
  if (hasAlignedExisting && !cacheExisted && !needsSync) {
    for (let i = 0; i < totalBlocks; i++) {
      const sMd = singleBlockMarkdown(srcBlocks[i]);
      const tMd = singleBlockMarkdown(existingTargetAst.content[i]);
      if (sMd && tMd) {
        const k = computeBlockCacheKey(sMd, from, to, journalStyle);
        cache[k] ??= tMd;
      }
    }
  }

  const resolvedNodes = new Array(totalBlocks).fill(null);
  const srcBlockMds = new Array(totalBlocks);
  const dirtyIndices = [];
  let cachedBlocks = 0;

  for (let i = 0; i < totalBlocks; i++) {
    const srcNode = srcBlocks[i];
    const srcMd = singleBlockMarkdown(srcNode);
    srcBlockMds[i] = srcMd;
    if (isPassthroughBlockNode(srcNode)) {
      resolvedNodes[i] = srcNode;
      cachedBlocks++;
      continue;
    }
    const key = computeBlockCacheKey(srcMd, from, to, journalStyle);
    const hitMd = cache[key];
    if (typeof hitMd === 'string' && hitMd.trim()) {
      const hitAst = markdownToTiptapDoc(hitMd);
      if (
        hitAst.content?.length === 1 &&
        JSON.stringify(structuralAnchorSnapshot(hitAst.content[0])) === JSON.stringify(structuralAnchorSnapshot(srcNode))
      ) {
        resolvedNodes[i] = hitAst.content[0];
        cachedBlocks++;
        continue;
      }
    }
    dirtyIndices.push(i);
  }

  if (!dirtyIndices.length) {
    saveDocBlockCache(docId, cache);
    return {
      translatedAst: { type: 'doc', content: resolvedNodes },
      cachedBlocks,
      translatedBlocks: 0,
      totalBlocks
    };
  }

  // Build chunks: small 1–2 block head chunk for fast 2–3s first paint, then 3-block chunks in parallel pool
  const chunks = [];
  if (dirtyIndices.length <= 3) {
    chunks.push(dirtyIndices);
  } else {
    chunks.push(dirtyIndices.slice(0, 2));
    for (let pos = 2; pos < dirtyIndices.length; pos += 3) {
      chunks.push(dirtyIndices.slice(pos, pos + 3));
    }
  }

  let completedBlocks = cachedBlocks;
  const emitProgress = () => {
    let previewNodes;
    if (hasAlignedExisting) {
      previewNodes = resolvedNodes.map((n, idx) => n || existingTargetAst.content[idx]);
    } else {
      previewNodes = [];
      for (let idx = 0; idx < totalBlocks; idx++) {
        if (!resolvedNodes[idx]) break;
        previewNodes.push(resolvedNodes[idx]);
      }
    }
    const partialMarkdown = previewNodes.length
      ? tiptapDocToMarkdown({ type: 'doc', content: previewNodes })
      : '';
    events.emit('bilingual_stream', {
      projectId,
      docId,
      direction,
      partialMarkdown,
      completedBlocks,
      totalBlocks,
      cachedBlocks,
      dirtyBlocks: dirtyIndices.length
    });
  };

  if (cachedBlocks > 0 && dirtyIndices.length > 1) {
    emitProgress();
  }

  const WORKER_CONCURRENCY = 3;
  let nextChunkCursor = 0;
  const runWorker = async () => {
    while (nextChunkCursor < chunks.length) {
      signal?.throwIfAborted();
      const chunkIdx = nextChunkCursor++;
      const blockIdxs = chunks[chunkIdx];
      const subDoc = { type: 'doc', content: blockIdxs.map(i => srcBlocks[i]) };
      const translatedSub = await translateProtectedFragments(provider, subDoc, {
        sourceLang: from,
        targetLang: to,
        journalStyle,
        signal
      });
      signal?.throwIfAborted();
      for (let offset = 0; offset < blockIdxs.length; offset++) {
        const origIdx = blockIdxs[offset];
        const outNode = translatedSub.content[offset];
        resolvedNodes[origIdx] = outNode;
        const outMd = singleBlockMarkdown(outNode);
        if (srcBlockMds[origIdx] && outMd) {
          cache[computeBlockCacheKey(srcBlockMds[origIdx], from, to, journalStyle)] = outMd;
        }
      }
      completedBlocks += blockIdxs.length;
      saveDocBlockCache(docId, cache);
      emitProgress();
    }
  };

  try {
    await Promise.all(
      Array.from({ length: Math.min(WORKER_CONCURRENCY, chunks.length) }, () => runWorker())
    );
  } finally {
    saveDocBlockCache(docId, cache);
  }

  return {
    translatedAst: { type: 'doc', content: resolvedNodes },
    cachedBlocks,
    translatedBlocks: dirtyIndices.length,
    totalBlocks
  };
}

export function resolveTranslationProvider() {
  const dedicated = get('settings', 'translation_provider');
  if (dedicated?.enabled && isProviderConfigured(dedicated)) {
    return dedicated;
  }
  return get('settings', 'provider');
}

export async function bilingualSyncDocument(projectId, docId, {
  sourceMarkdown,
  secondaryMarkdown,
  sourceLang,
  targetLang,
  primaryLang,
  secondaryLang,
  primaryLangPref,
  secondaryLangPref,
  journalStyle,
  direction = 'source_to_target',
  enabled = true,
  realtime = false,
  liveAuto = false,
  blockScope = null,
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
  const currentBodyMd = tiptapDocToMarkdown(upgradeLegacyMarkdownDoc(doc.content));

  // New Primary ⇄ Secondary workflow (v1.0.1+)
  if (['init_primary_secondary', 'primary_to_secondary', 'secondary_to_primary', 'swap_primary_secondary'].includes(direction)) {
    const norm = normalizePrimarySecondaryBilingual(doc, policy?.sourceLang || 'zh-CN');
    const effPrimaryPref = primaryLangPref ?? (primaryLang ? primaryLang : norm.primaryLangPref);
    const effPrimaryLang = primaryLang || (effPrimaryPref === 'auto'
      ? detectManuscriptLanguage(currentBodyMd, norm.primaryLang)
      : effPrimaryPref);
    const effSecondaryPref = secondaryLangPref ?? (secondaryLang ? secondaryLang : norm.secondaryLangPref);
    const effSecondaryLang = secondaryLang || (effSecondaryPref === 'auto'
      ? defaultSecondaryLanguageFor(effPrimaryLang)
      : effSecondaryPref);
    const effStyle = journalStyle || norm.journalStyle || 'nature';
    const curSecMd = secondaryMarkdown !== undefined ? String(secondaryMarkdown) : norm.secondaryMarkdown;

    if (direction === 'init_primary_secondary') {
      const nextBi = {
        ...prevBi,
        mode: 'primary_secondary',
        enabled: Boolean(enabled),
        primaryLangPref: effPrimaryPref,
        secondaryLangPref: effSecondaryPref,
        primaryLang: effPrimaryLang,
        secondaryLang: effSecondaryLang,
        secondaryMarkdown: curSecMd,
        sourceLang: effSecondaryLang,
        targetLang: effPrimaryLang,
        sourceMarkdown: curSecMd,
        journalStyle: effStyle
      };
      const message = '开启主副文稿双语对照视图';
      const saved = saveDocument(docId, { bilingual: nextBi }, { actor, expectedVersion: doc.version, summary: message });
      await commitAssetVersion('document', docId, { projectId, actor, message });
      return saved;
    }

    if (direction === 'swap_primary_secondary') {
      if (!curSecMd.trim() && currentBodyMd.trim()) {
        throw new Error('副文稿尚无内容，请先翻译生成或输入副文稿后再调换主副文稿。');
      }
      const nextPrimaryContent = curSecMd.trim()
        ? markdownToTiptapDoc(curSecMd)
        : { type: 'doc', content: [{ type: 'paragraph' }] };
      const nextSecondaryMd = currentBodyMd;
      const nextPrimaryLang = effSecondaryLang;
      const nextSecondaryLang = effPrimaryLang;
      const nextPrimaryPref = (effPrimaryPref === 'auto' && detectManuscriptLanguage(curSecMd, nextPrimaryLang) === nextPrimaryLang)
        ? 'auto'
        : nextPrimaryLang;
      const nextSecondaryPref = (effSecondaryPref === 'auto' && defaultSecondaryLanguageFor(nextPrimaryLang) === nextSecondaryLang)
        ? 'auto'
        : nextSecondaryLang;
      const nextBi = {
        ...prevBi,
        mode: 'primary_secondary',
        enabled: Boolean(enabled),
        primaryLangPref: nextPrimaryPref,
        secondaryLangPref: nextSecondaryPref,
        primaryLang: nextPrimaryLang,
        secondaryLang: nextSecondaryLang,
        secondaryMarkdown: nextSecondaryMd,
        sourceLang: nextSecondaryLang,
        targetLang: nextPrimaryLang,
        sourceMarkdown: nextSecondaryMd,
        journalStyle: effStyle,
        needsSync: false
      };
      const message = `调换主副文稿与语言（${effPrimaryLang} ⇄ ${effSecondaryLang}）`;
      const saved = saveDocument(docId, { content: nextPrimaryContent, bilingual: nextBi }, {
        actor,
        expectedVersion: doc.version,
        summary: message
      });
      await commitAssetVersion('document', docId, { projectId, actor, message });
      return saved;
    }

    const isPrimaryToSecondary = direction === 'primary_to_secondary';
    const from = isPrimaryToSecondary ? effPrimaryLang : effSecondaryLang;
    const to = isPrimaryToSecondary ? effSecondaryLang : effPrimaryLang;
    const input = isPrimaryToSecondary ? currentBodyMd : curSecMd;
    if (typeof input !== 'string' || !input.trim()) {
      throw new Error(isPrimaryToSecondary ? '主文稿暂无正文，请先输入主文稿内容。' : '副文稿暂无正文，请先输入或由主文稿翻译生成副文稿。');
    }
    const provider = resolveTranslationProvider();
    const sameLanguage = from === to;
    if (!sameLanguage && !isProviderConfigured(provider)) throw new Error('请先配置翻译使用的模型。');
    const original = markdownToTiptapDoc(input);
    const options = { sourceLang: from, targetLang: to, journalStyle: effStyle, blockCount: original.content?.length || 0, signal };
    const signature = JSON.stringify(translationSnapshot(original));
    const structuralSignature = JSON.stringify(structuralAnchorSnapshot(original));
    const isBlockScoped = Boolean(blockScope && typeof blockScope === 'object' && blockScope.sourceBlockIndex !== undefined);
    let translation;
    let translatedAst;
    let blockSyncIndex = -1;
    if (isBlockScoped) {
      const srcBlocks = original.content || [];
      const srcIdx = Number(blockScope.sourceBlockIndex);
      if (!Number.isInteger(srcIdx) || srcIdx < 0 || srcIdx >= srcBlocks.length) {
        throw new Error('指定的待同步段落不存在，请刷新后重试。');
      }
      blockSyncIndex = srcIdx;
      const srcNode = srcBlocks[srcIdx];
      let translatedBlockNode;
      if (sameLanguage || isPassthroughBlockNode(srcNode)) {
        translatedBlockNode = srcNode;
      } else {
        const subDoc = { type: 'doc', content: [srcNode] };
        const translatedSub = await translateProtectedFragments(provider, subDoc, {
          sourceLang: from,
          targetLang: to,
          journalStyle: effStyle,
          signal
        });
        translatedBlockNode = translatedSub.content?.[0];
        if (
          !translatedBlockNode ||
          JSON.stringify(structuralAnchorSnapshot(translatedBlockNode)) !== JSON.stringify(structuralAnchorSnapshot(srcNode))
        ) {
          throw new Error('译文改变了段落结构、引文或统计数值，请重试。');
        }
        const cache = loadDocBlockCache(docId);
        const sMd = singleBlockMarkdown(srcNode);
        const tMd = singleBlockMarkdown(translatedBlockNode);
        if (sMd && tMd) {
          cache[computeBlockCacheKey(sMd, from, to, effStyle)] = tMd;
          saveDocBlockCache(docId, cache);
        }
      }
      const existingTargetMd = isPrimaryToSecondary ? curSecMd : currentBodyMd;
      const existingTargetAst = typeof existingTargetMd === 'string' && existingTargetMd.trim()
        ? markdownToTiptapDoc(existingTargetMd)
        : { type: 'doc', content: [] };
      const nextTargetNodes = [...(existingTargetAst.content || [])];
      if (!nextTargetNodes.length) {
        nextTargetNodes.push(translatedBlockNode);
      } else if (blockScope.insertTarget) {
        const insAt = Number.isInteger(blockScope.targetBlockIndex)
          ? Math.max(0, Math.min(nextTargetNodes.length, Number(blockScope.targetBlockIndex)))
          : Math.min(nextTargetNodes.length, srcIdx);
        nextTargetNodes.splice(insAt, 0, translatedBlockNode);
      } else {
        const tgtIdx = Number.isInteger(blockScope.targetBlockIndex)
          ? Math.max(0, Math.min(nextTargetNodes.length - 1, Number(blockScope.targetBlockIndex)))
          : Math.min(nextTargetNodes.length - 1, srcIdx);
        nextTargetNodes[tgtIdx] = translatedBlockNode;
      }
      translatedAst = { type: 'doc', content: nextTargetNodes };
      translation = tiptapDocToMarkdown(translatedAst);
    } else if (sameLanguage) {
      translation = input;
      translatedAst = original;
    } else if (realtime) {
      const existingTargetMd = isPrimaryToSecondary ? curSecMd : currentBodyMd;
      const rtOut = await translateRealtimeIncremental({
        projectId,
        docId,
        provider,
        original,
        existingTargetMd,
        hasTrustedExistingSync: Boolean(norm.lastSyncedAt),
        needsSync: Boolean(prevBi.needsSync),
        from,
        to,
        journalStyle: effStyle,
        direction,
        signal
      });
      translatedAst = rtOut.translatedAst;
      if (JSON.stringify(structuralAnchorSnapshot(translatedAst)) !== structuralSignature) {
        throw new Error('译文改变了段落结构、引文或统计数值，请重试。');
      }
      translation = tiptapDocToMarkdown(translatedAst);
    } else {
      translation = await callModelForTranslation(provider, { ...options, markdown: input });
      translatedAst = markdownToTiptapDoc(translation);
      let verifiedViaProtectedFallback = false;
      if (JSON.stringify(translationSnapshot(translatedAst)) !== signature) {
        try {
          translatedAst = await translateProtectedFragments(provider, original, options);
          translation = tiptapDocToMarkdown(translatedAst);
          verifiedViaProtectedFallback = true;
        } catch {
          signal?.throwIfAborted();
          throw new Error('译文改变了段落结构、引文或统计数值，请重试。');
        }
      }
      if (verifiedViaProtectedFallback
        ? JSON.stringify(structuralAnchorSnapshot(translatedAst)) !== structuralSignature
        : JSON.stringify(translationSnapshot(translatedAst)) !== signature) {
        throw new Error('译文改变了段落结构、引文或统计数值，请重试。');
      }
      recordAlignedBlocksToCache(docId, original, translatedAst, from, to, effStyle);
    }

    const finalSecondaryMd = isPrimaryToSecondary ? translation : curSecMd;
    const nextBi = {
      ...prevBi,
      mode: 'primary_secondary',
      enabled: Boolean(enabled),
      primaryLangPref: effPrimaryPref,
      secondaryLangPref: effSecondaryPref,
      primaryLang: effPrimaryLang,
      secondaryLang: effSecondaryLang,
      secondaryMarkdown: finalSecondaryMd,
      sourceLang: effSecondaryLang,
      targetLang: effPrimaryLang,
      sourceMarkdown: finalSecondaryMd,
      journalStyle: effStyle,
      engine: sameLanguage ? 'same-language' : `llm:${provider.model}`,
      lastSyncedAt: new Date().toISOString(),
      needsSync: false
    };
    const message = isBlockScoped
      ? (isPrimaryToSecondary
          ? `单段同步更新副文稿第 ${blockSyncIndex + 1} 段（${from} → ${to}）`
          : `单段同步更新主文稿第 ${blockSyncIndex + 1} 段（${from} → ${to}）`)
      : (isPrimaryToSecondary
          ? `由主文稿翻译生成副文稿（${from} → ${to}）`
          : `由副文稿同步更新主文稿（${from} → ${to}）`);
    signal?.throwIfAborted();
    const targetDocForSave = ((liveAuto || isBlockScoped) && isPrimaryToSecondary) ? owned('document', docId, projectId) : doc;
    const saved = saveDocument(docId, {
      bilingual: nextBi,
      ...(!isPrimaryToSecondary && { content: translatedAst })
    }, {
      actor,
      expectedVersion: targetDocForSave.version,
      summary: message
    });
    await commitAssetVersion('document', docId, {
      projectId,
      actor,
      message,
      coalesceWindowMs: (liveAuto || isBlockScoped) ? 45000 : 0
    });
    return saved;
  }

  // Legacy source_to_target / target_to_source / init_from_body contract preserved for compatibility
  sourceLang ??= prevBi.sourceLang || policy?.sourceLang || 'zh-CN';
  targetLang ??= prevBi.targetLang || policy?.targetLang || 'en-US';
  journalStyle ??= prevBi.journalStyle || 'nature';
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
  const provider = resolveTranslationProvider();
  const sameLanguage = from === to;
  if (!sameLanguage && !isProviderConfigured(provider)) throw new Error('请先配置翻译使用的模型。');
  const original = markdownToTiptapDoc(input);
  const options = { sourceLang: from, targetLang: to, journalStyle, blockCount: original.content?.length || 0, signal };
  const signature = JSON.stringify(translationSnapshot(original));
  const structuralSignature = JSON.stringify(structuralAnchorSnapshot(original));
  let translation = sameLanguage ? input : await callModelForTranslation(provider, { ...options, markdown: input });
  let content = sameLanguage ? original : markdownToTiptapDoc(translation);
  let verifiedViaProtectedFallback = false;
  if (JSON.stringify(translationSnapshot(content)) !== signature) {
    try {
      content = await translateProtectedFragments(provider, original, options);
      translation = tiptapDocToMarkdown(content);
      verifiedViaProtectedFallback = true;
    } catch {
      signal?.throwIfAborted();
      throw new Error('译文改变了段落结构、引文或统计数值，请重试。');
    }
  }
  if (verifiedViaProtectedFallback
    ? JSON.stringify(structuralAnchorSnapshot(content)) !== structuralSignature
    : JSON.stringify(translationSnapshot(content)) !== signature) {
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

function resolveDocumentExportVariant(d, variant = 'primary') {
  if (variant !== 'secondary') {
    const norm = normalizePrimarySecondaryBilingual(d);
    return {
      variant: 'primary',
      content: d.content,
      lang: norm.primaryLang || 'zh-CN',
      filenameBase: d.title.replace(/\.(docx|pptx|html|htm|txt|md)$/i, '')
    };
  }
  const norm = normalizePrimarySecondaryBilingual(d);
  const secMd = String(norm.secondaryMarkdown || '').trim();
  if (!secMd) {
    throw new Error('副文稿暂无正文内容，请先翻译生成或输入副文稿后再导出。');
  }
  const shortLang = String(norm.secondaryLang || 'companion').split('-')[0].toLowerCase();
  const cleanTitle = d.title.replace(/\.(docx|pptx|html|htm|txt|md)$/i, '');
  return {
    variant: 'secondary',
    content: markdownToTiptapDoc(secMd),
    lang: norm.secondaryLang || 'zh-CN',
    filenameBase: `${cleanTitle}_${shortLang}`
  };
}

export function exportManuscriptMarkdown(docId, options = {}) {
  const d = get('document', docId);
  if (!d) throw new Error('文稿不存在。');
  const projId = owner(d);
  const rawContent = options.contentOverride || d.content;
  const bodyMd = tiptapDocToMarkdown(upgradeLegacyMarkdownDoc(rawContent));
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

export function exportManuscriptText(docId, options = {}) {
  return exportManuscriptMarkdown(docId, options)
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

export function exportManuscriptHtml(docId, options = {}) {
  const d = get('document', docId);
  if (!d) throw new Error('文稿不存在。');
  const projId = owner(d);
  const project = get('project', projId);
  const normalized = upgradeLegacyMarkdownDoc(options.contentOverride || d.content);
  const bodyHtml = renderNodeHtml(normalized);

  const linked = analyses(projId);
  const analysisBlocks = [];
  for (const analysisId of d.analysisIds || []) {
    const a = linked.find(x => x.id === analysisId);
    if (!a) continue;
    const { rows, includeFigure } = analysisSummaryForExport(a);
    const svgPath = resolveAnalysisArtifactPath(a, 'figure.svg', projId);
    const pngPath = resolveAnalysisArtifactPath(a, 'figure.png', projId);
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
<html lang="${escapeHtml(options.langOverride || d.bilingual?.primaryLang || d.bilingual?.targetLang || 'zh-CN')}">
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

  const resolved = resolveDocumentExportVariant(d, options.variant || 'primary');
  const variantOpts = { ...options, contentOverride: resolved.content, langOverride: resolved.lang };
  const cleanFmt = String(format || 'docx').toLowerCase();
  if (cleanFmt === 'docx') {
    const buffer = await exportDocx(docId, {
      contentOverride: resolved.content,
      skipFreshnessCheck: true,
      _freshnessOverrideReason: overrideReason
    });
    return { buffer, mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', ext: 'docx', filenameBase: resolved.filenameBase, variant: resolved.variant, ...warnExtra };
  }
  if (cleanFmt === 'pptx') return { buffer: await exportManuscriptPptx(docId, variantOpts), mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', ext: 'pptx', filenameBase: resolved.filenameBase, variant: resolved.variant, ...warnExtra };
  if (cleanFmt === 'html') return { buffer: Buffer.from(exportManuscriptHtml(docId, variantOpts), 'utf8'), mime: 'text/html; charset=utf-8', ext: 'html', filenameBase: resolved.filenameBase, variant: resolved.variant, ...warnExtra };
  if (cleanFmt === 'md') return { buffer: Buffer.from(exportManuscriptMarkdown(docId, variantOpts), 'utf8'), mime: 'text/markdown; charset=utf-8', ext: 'md', filenameBase: resolved.filenameBase, variant: resolved.variant, ...warnExtra };
  if (cleanFmt === 'txt') return { buffer: Buffer.from(exportManuscriptText(docId, variantOpts), 'utf8'), mime: 'text/plain; charset=utf-8', ext: 'txt', filenameBase: resolved.filenameBase, variant: resolved.variant, ...warnExtra };
  throw new Error(`不支持的文稿导出格式：${format}`);
}

export async function saveManuscriptAsProjectFile(projectId, docId, format = 'html', folderId = null, actor = 'human', options = {}) {
  projectOf(projectId);
  const doc = owned('document', docId, projectId);
  const cleanFmt = String(format || 'html').toLowerCase();
  const resolved = resolveDocumentExportVariant(doc, options.variant || 'primary');
  const freshnessCheck = await enforceDeliveryFreshness(projectId, { documentId: docId }, {
    allowStale: Boolean(options.allowStale),
    staleReason: options.staleReason || '',
    actor,
    action: `save_asset_${cleanFmt}`
  });
  const resolvedFolder = folderSlot(projectId, 'document', folderId ?? doc.folderId ?? null);
  const existingTarget = options.overwriteFileId ? owned('document_file', options.overwriteFileId, projectId) : null;
  if (existingTarget && existingTarget.format !== (cleanFmt === 'htm' ? 'html' : cleanFmt)) {
    throw new Error(`覆盖目标文件格式（${existingTarget.format}）与导出格式（${cleanFmt}）不一致。`);
  }
  const fileId = existingTarget ? existingTarget.id : randomUUID();
  mkdirSync(blobDir, { recursive: true });
  const warnExtra = freshnessCheck.mode === 'warn' && freshnessCheck.warnings?.length
    ? { freshnessWarnings: freshnessCheck.warnings }
    : {};
  const variantLabel = resolved.variant === 'secondary' ? '副文稿' : '主文稿';

  if (cleanFmt === 'pptx') {
    const spec = buildSmartDeckSpecFromDocument(docId, {
      theme: options.theme || existingTarget?.deckTheme || 'nature_emerald',
      contentOverride: resolved.content,
      titleOverride: resolved.filenameBase
    });
    const buffer = await renderDeckSpecToBuffer(spec, projectId);
    const safeTitle = existingTarget?.title || `${resolved.filenameBase}.pptx`;
    put('pptx_deck_spec', fileId, spec, { actor, summary: `保存 PPTX 结构规范：${safeTitle}`, projectId });
    const saved = put('document_file', fileId, {
      ...(existingTarget || {}),
      projectId,
      folderId: existingTarget ? existingTarget.folderId : resolvedFolder,
      title: safeTitle,
      format: 'pptx',
      size: buffer.length,
      sourceDocumentId: doc.id,
      deckTheme: spec.theme,
      canRestylePptx: true
    }, { actor, summary: `由${variantLabel}派生保存 PPTX 幻灯片：${safeTitle}`, projectId });
    writeProjectFileBlob(projectId, saved, buffer);
    return { ...saved, ...warnExtra };
  }

  const { buffer, ext } = await exportManuscriptByFormat(docId, cleanFmt, {
    ...options,
    variant: resolved.variant,
    skipFreshnessCheck: true,
    _freshnessOverrideReason: freshnessCheck.overridden ? freshnessCheck.staleReason : ''
  });
  const safeTitle = existingTarget?.title || `${resolved.filenameBase}.${ext}`;
  const saved = put('document_file', fileId, {
    ...(existingTarget || {}),
    projectId,
    folderId: existingTarget ? existingTarget.folderId : resolvedFolder,
    title: safeTitle,
    format: ext,
    size: buffer.length,
    sourceDocumentId: doc.id
  }, { actor, summary: `由${variantLabel}派生保存 ${ext.toUpperCase()} 文件：${safeTitle}`, projectId });
  writeProjectFileBlob(projectId, saved, buffer);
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
  writeProjectFileBlob(projectId, saved, buffer);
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
  writeProjectFileBlob(projectId, saved, buffer);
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
  put('pptx_deck_spec', file.id, spec, { actor, summary: `切换 PPTX 主题至 ${themeId}`, projectId });
  const saved = put('document_file', file.id, {
    ...file,
    size: buffer.length,
    deckTheme: themeId,
    canRestylePptx: true
  }, { actor, summary: `切换 PPTX 配色主题（${PPTX_THEMES[themeId].nameZh}）：${file.title}`, projectId });
  writeProjectFileBlob(projectId, saved, buffer);
  return saved;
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
  const saved = put('document_file', fileId, {
    projectId,
    folderId: resolvedFolder,
    title: fullTitle,
    format: cleanFmt === 'htm' ? 'html' : cleanFmt,
    size: buf.length
  }, { actor, summary: `新建 ${cleanFmt.toUpperCase()} 文稿库资产：${fullTitle}`, projectId });
  writeProjectFileBlob(projectId, saved, buf);
  return saved;
}

export function updateTextOrHtmlAssetFile(projectId, fileId, textContent, actor = 'human') {
  projectOf(projectId);
  const file = owned('document_file', fileId, projectId);
  if (!isEditableTextFormat(file.format)) {
    throw new Error('当前文件为二进制归档格式，不支持纯文本源码直接覆盖。');
  }
  const buf = Buffer.from(String(textContent ?? ''), 'utf8');
  if (buf.length > 10 * 1024 * 1024) throw new Error('源码文本超过 10 MB 上限。');
  const saved = put('document_file', file.id, {
    ...file,
    size: buf.length
  }, { actor, summary: `更新 ${file.format.toUpperCase()} 源码文件：${file.title}`, projectId });
  writeProjectFileBlob(projectId, saved, buf);
  return saved;
}

function decodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = Number(dec);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function encodeXmlEntities(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function findXmlBlocks(xml, targetLocalNames, skipLocalNames = new Set()) {
  const blocks = [];
  const tagRx = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<\/?([A-Za-z_][\w.-]*)(?::([A-Za-z_][\w.-]*))?(\s[^<>]*?)?(\/?)>/g;
  let capturing = null;
  let skipName = null;
  let skipDepth = 0;
  let m;

  while ((m = tagRx.exec(xml)) !== null) {
    const raw = m[0];
    if (raw.startsWith('<!--') || raw.startsWith('<?') || raw.startsWith('<![CDATA[')) continue;
    const isClose = raw.startsWith('</');
    const isSelfClose = !isClose && m[4] === '/';
    const localName = m[2] || m[1];

    if (skipDepth > 0) {
      if (localName === skipName) {
        if (isClose) skipDepth--;
        else if (!isSelfClose) skipDepth++;
        if (skipDepth === 0) skipName = null;
      }
      continue;
    }

    if (capturing) {
      if (localName === capturing.localName) {
        if (isClose) {
          capturing.depth--;
          if (capturing.depth === 0) {
            blocks.push({
              localName: capturing.localName,
              attrs: capturing.attrs,
              outerXml: xml.slice(capturing.startIdx, m.index + raw.length),
              innerXml: xml.slice(capturing.innerStartIdx, m.index)
            });
            capturing = null;
          }
        } else if (!isSelfClose) {
          capturing.depth++;
        }
      }
      continue;
    }

    if (isClose) continue;
    if (skipLocalNames.has(localName)) {
      if (!isSelfClose) {
        skipName = localName;
        skipDepth = 1;
      }
      continue;
    }
    if (targetLocalNames.has(localName)) {
      if (isSelfClose) {
        blocks.push({ localName, attrs: m[3] || '', outerXml: raw, innerXml: '' });
      } else {
        capturing = {
          localName,
          attrs: m[3] || '',
          startIdx: m.index,
          innerStartIdx: m.index + raw.length,
          depth: 1
        };
      }
    }
  }
  return blocks;
}

function parseDocxStylesMap(stylesXml) {
  const styles = new Map();
  if (!stylesXml) return styles;
  for (const b of findXmlBlocks(stylesXml, new Set(['style']))) {
    const idMatch = b.attrs.match(/\b(?:\w+:)?styleId="([^"]+)"/);
    if (!idMatch) continue;
    const styleId = decodeXmlEntities(idMatch[1]);
    const nameMatch = b.innerXml.match(/<(?:\w+:)?name\b[^>]*\b(?:\w+:)?val="([^"]+)"/);
    const basedOnMatch = b.innerXml.match(/<(?:\w+:)?basedOn\b[^>]*\b(?:\w+:)?val="([^"]+)"/);
    const outlineMatch = b.innerXml.match(/<(?:\w+:)?outlineLvl\b[^>]*\b(?:\w+:)?val="(\d+)"/);
    styles.set(styleId, {
      id: styleId,
      name: nameMatch ? decodeXmlEntities(nameMatch[1]) : '',
      basedOn: basedOnMatch ? decodeXmlEntities(basedOnMatch[1]) : '',
      outlineLvl: outlineMatch ? Number(outlineMatch[1]) : null
    });
  }
  return styles;
}

function parseDocxNumberingMap(numberingXml) {
  const abstractFmt = new Map();
  const numToKind = new Map();
  if (!numberingXml) return numToKind;
  for (const ab of findXmlBlocks(numberingXml, new Set(['abstractNum']))) {
    const idMatch = ab.attrs.match(/\b(?:\w+:)?abstractNumId="([^"]+)"/);
    if (!idMatch) continue;
    const fmtMatch = ab.innerXml.match(/<(?:\w+:)?numFmt\b[^>]*\b(?:\w+:)?val="([^"]+)"/);
    const fmt = (fmtMatch?.[1] || '').toLowerCase();
    const isOrdered = /^(?:decimal|upperroman|lowerroman|upperletter|lowerletter|ordinal|cardinaltext|chinese|ideograph)/i.test(fmt);
    abstractFmt.set(idMatch[1], isOrdered ? 'orderedList' : 'bulletList');
  }
  for (const nb of findXmlBlocks(numberingXml, new Set(['num']))) {
    const numId = nb.attrs.match(/\b(?:\w+:)?numId="([^"]+)"/)?.[1];
    const absId = nb.innerXml.match(/<(?:\w+:)?abstractNumId\b[^>]*\b(?:\w+:)?val="([^"]+)"/)?.[1];
    if (numId && absId) {
      numToKind.set(numId, abstractFmt.get(absId) || 'bulletList');
    }
  }
  return numToKind;
}

function resolveDocxParagraphStyle(pPrXml, stylesMap) {
  if (!pPrXml) return { kind: 'paragraph' };
  const directOutline = pPrXml.match(/<(?:\w+:)?outlineLvl\b[^>]*\b(?:\w+:)?val="(\d+)"/);
  const styleId = pPrXml.match(/<(?:\w+:)?pStyle\b[^>]*\b(?:\w+:)?val="([^"]+)"/)?.[1];
  const numId = pPrXml.match(/<(?:\w+:)?numId\b[^>]*\b(?:\w+:)?val="([^"]+)"/)?.[1];

  const classifyName = raw => {
    const s = String(raw || '').trim();
    if (!s) return null;
    const hm = s.match(/^(?:heading\s*([1-6])|标题\s*([1-6])|h([1-6]))$/i);
    if (hm) return { kind: 'heading', level: Math.min(3, Math.max(1, Number(hm[1] || hm[2] || hm[3]))) };
    if (/^title$|^标题$/i.test(s)) return { kind: 'heading', level: 1 };
    if (/^subtitle$|^副标题$/i.test(s)) return { kind: 'heading', level: 2 };
    if (/quote|block\s*text|引用/i.test(s)) return { kind: 'blockquote' };
    return null;
  };

  let curId = styleId ? decodeXmlEntities(styleId) : '';
  const visited = new Set();
  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const byId = classifyName(curId);
    if (byId) return byId;
    const info = stylesMap.get(curId);
    if (!info) break;
    const byName = classifyName(info.name);
    if (byName) return byName;
    if (info.outlineLvl != null && info.outlineLvl >= 0 && info.outlineLvl <= 5) {
      return { kind: 'heading', level: Math.min(3, info.outlineLvl + 1) };
    }
    curId = info.basedOn;
  }

  if (directOutline) {
    const lvl = Number(directOutline[1]);
    if (lvl >= 0 && lvl <= 5) return { kind: 'heading', level: Math.min(3, lvl + 1) };
  }
  if (numId && numId !== '0') {
    return { kind: 'listItem', numId };
  }
  return { kind: 'paragraph' };
}

function hasEnabledXmlToggle(rPrXml, tagLocal) {
  if (!rPrXml) return false;
  const rx = new RegExp(`<(?:\\w+:)?${tagLocal}\\b([^>]*?)\\/?>`, 'i');
  const m = rPrXml.match(rx);
  if (!m) return false;
  const val = m[1]?.match(/\b(?:\w+:)?val="([^"]+)"/i)?.[1];
  if (!val) return true;
  return !/^(?:false|0|none|off)$/i.test(val);
}

function extractInlineNodesFromDocxParagraph(pInnerXml) {
  const inline = [];
  const pushInline = node => {
    if (node.type === 'text') {
      if (!node.text) return;
      const prev = inline[inline.length - 1];
      const prevMarks = JSON.stringify(prev?.marks || []);
      const curMarks = JSON.stringify(node.marks || []);
      if (prev && prev.type === 'text' && prevMarks === curMarks) {
        prev.text += node.text;
        return;
      }
    }
    inline.push(node);
  };

  const runs = findXmlBlocks(
    pInnerXml,
    new Set(['r', 'br', 'cr', 'tab']),
    new Set(['pPr', 'del', 'Fallback', 'drawing', 'pict', 'proofErr', 'bookmarkStart', 'bookmarkEnd'])
  );

  for (const item of runs) {
    if (item.localName === 'br' || item.localName === 'cr') {
      pushInline({ type: 'hardBreak' });
      continue;
    }
    if (item.localName === 'tab') {
      pushInline({ type: 'text', text: ' ' });
      continue;
    }
    const rPrBlock = findXmlBlocks(item.innerXml, new Set(['rPr']))[0];
    const rPrXml = rPrBlock?.innerXml || '';
    const marks = [];
    if (hasEnabledXmlToggle(rPrXml, 'b')) marks.push({ type: 'bold' });
    if (hasEnabledXmlToggle(rPrXml, 'i')) marks.push({ type: 'italic' });
    if (/courier|consolas|menlo|monospace/i.test(rPrXml) || /rStyle[^>]*val="[^"]*code/i.test(rPrXml)) {
      marks.push({ type: 'code' });
    }

    const tokens = findXmlBlocks(
      item.innerXml,
      new Set(['t', 'br', 'cr', 'tab']),
      new Set(['rPr', 'instrText', 'delText', 'Fallback', 'drawing', 'pict'])
    );
    for (const tok of tokens) {
      if (tok.localName === 't') {
        const text = decodeXmlEntities(tok.innerXml);
        if (text) pushInline(marks.length ? { type: 'text', text, marks } : { type: 'text', text });
      } else if (tok.localName === 'br' || tok.localName === 'cr') {
        pushInline({ type: 'hardBreak' });
      } else if (tok.localName === 'tab') {
        pushInline(marks.length ? { type: 'text', text: ' ', marks } : { type: 'text', text: ' ' });
      }
    }
  }

  // Trim trailing hardBreaks
  while (inline.length && inline[inline.length - 1].type === 'hardBreak') inline.pop();
  return inline;
}

export async function parseDocxBufferToTiptapDoc(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const docEntry = zip.file('word/document.xml');
  if (!docEntry) throw new Error('文件不是有效的 Word (.docx) 文档。');
  const [docXml, stylesXml, numberingXml] = await Promise.all([
    docEntry.async('string'),
    zip.file('word/styles.xml')?.async('string') || Promise.resolve(''),
    zip.file('word/numbering.xml')?.async('string') || Promise.resolve('')
  ]);

  const stylesMap = parseDocxStylesMap(stylesXml);
  const numMap = parseDocxNumberingMap(numberingXml);
  const bodyBlock = findXmlBlocks(docXml, new Set(['body']))[0];
  const bodyXml = bodyBlock ? bodyBlock.innerXml : docXml;

  const topBlocks = findXmlBlocks(
    bodyXml,
    new Set(['p', 'tbl']),
    new Set(['sectPr', 'del', 'Fallback'])
  );

  const nodes = [];
  const flushList = state => {
    if (state.list) {
      nodes.push(state.list);
      state.list = null;
    }
  };
  const flushQuote = state => {
    if (state.quote) {
      nodes.push(state.quote);
      state.quote = null;
    }
  };
  const acc = { list: null, quote: null };

  for (const blk of topBlocks) {
    if (blk.localName === 'tbl') {
      flushList(acc);
      flushQuote(acc);
      const trBlocks = findXmlBlocks(blk.innerXml, new Set(['tr']), new Set(['tblPr', 'tblGrid', 'del', 'Fallback']));
      const parsedRows = [];
      for (const tr of trBlocks) {
        const tcBlocks = findXmlBlocks(tr.innerXml, new Set(['tc']), new Set(['trPr', 'del', 'Fallback']));
        if (!tcBlocks.length) continue;
        const cells = tcBlocks.map(tc => {
          const pBlocks = findXmlBlocks(tc.innerXml, new Set(['p']), new Set(['tcPr', 'del', 'Fallback']));
          const combinedInline = [];
          pBlocks.forEach(p => {
            const pInline = extractInlineNodesFromDocxParagraph(p.innerXml);
            if (!pInline.length) return;
            if (combinedInline.length > 0) combinedInline.push({ type: 'hardBreak' });
            combinedInline.push(...pInline);
          });
          return combinedInline.length ? { type: 'paragraph', content: combinedInline } : { type: 'paragraph' };
        });
        parsedRows.push(cells);
      }
      if (parsedRows.length > 0) {
        const colCount = Math.max(1, ...parsedRows.map(r => r.length));
        const tableRows = parsedRows.map((rowCells, rowIdx) => ({
          type: 'tableRow',
          content: Array.from({ length: colCount }, (_, colIdx) => ({
            type: rowIdx === 0 ? 'tableHeader' : 'tableCell',
            content: [rowCells[colIdx] || { type: 'paragraph' }]
          }))
        }));
        nodes.push({ type: 'table', content: tableRows });
      }
      continue;
    }

    const pPrBlock = findXmlBlocks(blk.innerXml, new Set(['pPr']))[0];
    const styleInfo = resolveDocxParagraphStyle(pPrBlock?.innerXml || '', stylesMap);
    const inline = extractInlineNodesFromDocxParagraph(blk.innerXml);
    if (!inline.length) continue;

    if (styleInfo.kind === 'listItem') {
      flushQuote(acc);
      const listType = numMap.get(styleInfo.numId) || 'bulletList';
      if (!acc.list || acc.list.type !== listType) {
        flushList(acc);
        acc.list = { type: listType, content: [] };
      }
      acc.list.content.push({
        type: 'listItem',
        content: [{ type: 'paragraph', content: inline }]
      });
      continue;
    }

    flushList(acc);
    if (styleInfo.kind === 'blockquote') {
      if (!acc.quote) acc.quote = { type: 'blockquote', content: [] };
      acc.quote.content.push({ type: 'paragraph', content: inline });
      continue;
    }

    flushQuote(acc);
    if (styleInfo.kind === 'heading') {
      const plainHeading = inline.map(n => n.text || '').join('').trim();
      const cleanHeadingInline = inline.map(({ marks, ...rest }) => (marks?.some(m => m.type === 'code' || m.type === 'italic') ? { ...rest, marks: marks.filter(m => m.type !== 'bold') } : rest));
      if (plainHeading) {
        nodes.push({
          type: 'heading',
          attrs: { level: styleInfo.level },
          content: cleanHeadingInline
        });
      }
      continue;
    }

    // Also support bullet-prefixed plain paragraphs in Word documents that used literal "• " / "- " without numPr
    const firstText = inline[0]?.type === 'text' ? inline[0].text : '';
    const bulletPrefix = firstText.match(/^([•·▪▸]\s+)/);
    if (bulletPrefix) {
      const trimmedFirst = firstText.slice(bulletPrefix[1].length);
      const itemInline = trimmedFirst
        ? [{ ...inline[0], text: trimmedFirst }, ...inline.slice(1)]
        : inline.slice(1);
      if (itemInline.length) {
        acc.list = {
          type: 'bulletList',
          content: [{ type: 'listItem', content: [{ type: 'paragraph', content: itemInline }] }]
        };
        continue;
      }
    }

    nodes.push({ type: 'paragraph', content: inline });
  }

  flushList(acc);
  flushQuote(acc);
  return {
    type: 'doc',
    content: nodes.length ? nodes : [{ type: 'paragraph' }]
  };
}

export async function convertFileToNativeDocument(projectId, fileId, { title, folderId } = {}, actor = 'human') {
  projectOf(projectId);
  const file = owned('document_file', fileId, projectId);
  const fmt = String(file.format || '').toLowerCase();
  if (fmt === 'doc') {
    throw new Error('旧版二进制 .doc 格式暂不支持直接转化，请先另存为 .docx 后再导入转化。');
  }
  if (!['docx', 'md', 'txt'].includes(fmt)) {
    throw new Error(`仅支持将 Word (.docx)、Markdown (.md) 或纯文本 (.txt) 文件转化为站内原生研究文稿（当前格式：${fmt.toUpperCase()}）。`);
  }
  const filePath = resolveProjectFileDiskPath(file, projectId);
  if (!filePath || !existsSync(filePath)) throw new Error('文件原件不存在。');
  const buf = readFileSync(filePath);

  const content = fmt === 'docx'
    ? await parseDocxBufferToTiptapDoc(buf)
    : markdownToTiptapDoc(buf.toString('utf8'));

  const resolvedFolder = folderSlot(projectId, 'document', folderId ?? file.folderId ?? null);
  const strippedBase = String(file.title || '').replace(/\.(docx|md|txt)$/i, '').trim();
  const finalTitle = String(title || strippedBase || '导入研究文稿').trim().slice(0, 120);

  const created = put('document', randomUUID(), {
    projectId,
    title: finalTitle,
    folderId: resolvedFolder,
    content,
    analysisIds: [],
    analysisLinks: {},
    citationIds: [],
    sourceFileId: file.id,
    sourceFileTitle: file.title
  }, {
    actor,
    summary: `将「${file.title}」转化为原生研究文稿「${finalTitle}」`,
    projectId
  });

  await commitAssetVersion('document', created.id, {
    projectId,
    actor,
    message: `由导入文件「${file.title}」转化为原生研究文稿`
  });
  return created;
}

function replaceTextInOpenXmlPart(xml, replacements, nsPrefix = 'w') {
  const pRx = nsPrefix === 'a'
    ? /<a:p(?:\s[^>]*)?>(?:(?!<a:p(?:\s|>))[\s\S])*?<\/a:p>/g
    : /<w:p(?:\s[^>]*)?>(?:(?!<w:p(?:\s|>))[\s\S])*?<\/w:p>/g;
  const counts = replacements.map(() => 0);

  const nextXml = xml.replace(pRx, pXml => {
    const tRx = nsPrefix === 'a'
      ? /<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g
      : /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
    const runs = [];
    let fullLen = 0;
    let tm;
    while ((tm = tRx.exec(pXml)) !== null) {
      const text = decodeXmlEntities(tm[1]);
      runs.push({
        xmlStart: tm.index,
        xmlEnd: tm.index + tm[0].length,
        text,
        charStart: fullLen,
        charEnd: fullLen + text.length,
        dirty: false
      });
      fullLen += text.length;
    }
    if (!runs.length) return pXml;

    let anyChanged = false;
    for (let rIdx = 0; rIdx < replacements.length; rIdx++) {
      const rep = replacements[rIdx];
      const needle = String(rep.old_text ?? rep.oldText ?? '');
      const replacement = String(rep.new_text ?? rep.newText ?? '');
      const replaceAll = rep.replace_all !== false && rep.replaceAll !== false;
      if (!needle) continue;
      if (!replaceAll && counts[rIdx] >= 1) continue;

      // Recompute char offsets before scanning this replacement rule
      let cursor = 0;
      for (const run of runs) {
        run.charStart = cursor;
        run.charEnd = cursor + run.text.length;
        cursor = run.charEnd;
      }
      const fullText = runs.map(r => r.text).join('');
      const matches = [];
      let pos = 0;
      while (pos <= fullText.length - needle.length) {
        const idx = fullText.indexOf(needle, pos);
        if (idx < 0) break;
        matches.push({ start: idx, end: idx + needle.length });
        pos = idx + needle.length;
        if (!replaceAll) break;
      }
      if (!matches.length) continue;

      counts[rIdx] += matches.length;
      anyChanged = true;
      for (let mIdx = matches.length - 1; mIdx >= 0; mIdx--) {
        const { start, end } = matches[mIdx];
        const firstRun = runs.findIndex(r => r.charEnd > start);
        let lastRun = firstRun;
        for (let k = firstRun; k < runs.length; k++) {
          if (runs[k].charStart < end) lastRun = k;
          else break;
        }
        if (firstRun < 0) continue;
        const prefix = runs[firstRun].text.slice(0, start - runs[firstRun].charStart);
        const suffix = runs[lastRun].text.slice(end - runs[lastRun].charStart);
        if (firstRun === lastRun) {
          runs[firstRun].text = prefix + replacement + suffix;
          runs[firstRun].dirty = true;
        } else {
          runs[firstRun].text = prefix + replacement;
          runs[firstRun].dirty = true;
          for (let mid = firstRun + 1; mid < lastRun; mid++) {
            runs[mid].text = '';
            runs[mid].dirty = true;
          }
          runs[lastRun].text = suffix;
          runs[lastRun].dirty = true;
        }
      }
    }

    if (!anyChanged) return pXml;
    let rebuilt = pXml;
    for (let k = runs.length - 1; k >= 0; k--) {
      if (!runs[k].dirty) continue;
      const encoded = encodeXmlEntities(runs[k].text);
      const tagXml = nsPrefix === 'a'
        ? `<a:t>${encoded}</a:t>`
        : `<w:t xml:space="preserve">${encoded}</w:t>`;
      rebuilt = rebuilt.slice(0, runs[k].xmlStart) + tagXml + rebuilt.slice(runs[k].xmlEnd);
    }
    return rebuilt;
  });

  return { xml: nextXml, counts };
}

function tiptapInlineToWordXmlRuns(nodes = [], extraBold = false) {
  const parts = [];
  for (const n of nodes) {
    if (!n) continue;
    if (n.type === 'hardBreak') {
      parts.push('<w:r><w:br/></w:r>');
      continue;
    }
    if (n.type === 'text' && n.text) {
      const marks = (n.marks || []).map(m => m.type);
      const isBold = extraBold || marks.includes('bold');
      const isItalic = marks.includes('italic');
      const isCode = marks.includes('code');
      const rPr = (isBold || isItalic || isCode)
        ? `<w:rPr>${isBold ? '<w:b/>' : ''}${isItalic ? '<w:i/>' : ''}${isCode ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : ''}</w:rPr>`
        : '';
      parts.push(`<w:r>${rPr}<w:t xml:space="preserve">${encodeXmlEntities(n.text)}</w:t></w:r>`);
    } else if (Array.isArray(n.content)) {
      parts.push(tiptapInlineToWordXmlRuns(n.content, extraBold));
    }
  }
  return parts.join('');
}

function markdownToOpenXmlWordBlocks(markdown) {
  const docAst = markdownToTiptapDoc(markdown);
  const xmlBlocks = [];
  for (const n of docAst.content || []) {
    if (n.type === 'heading') {
      const lvl = Math.min(3, Math.max(1, Number(n.attrs?.level) || 2));
      xmlBlocks.push(`<w:p><w:pPr><w:pStyle w:val="Heading${lvl}"/><w:outlineLvl w:val="${lvl - 1}"/></w:pPr>${tiptapInlineToWordXmlRuns(n.content, true)}</w:p>`);
    } else if (n.type === 'bulletList' || n.type === 'orderedList') {
      (n.content || []).forEach((li, idx) => {
        const prefix = n.type === 'orderedList' ? `${idx + 1}. ` : '• ';
        const inner = (li.content || []).flatMap(p => p.content || []);
        xmlBlocks.push(`<w:p><w:r><w:t xml:space="preserve">${encodeXmlEntities(prefix)}</w:t></w:r>${tiptapInlineToWordXmlRuns(inner)}</w:p>`);
      });
    } else if (n.type === 'table' && Array.isArray(n.content)) {
      const trXml = n.content.map((tr, rIdx) => {
        const tcXml = (tr.content || []).map(cell => {
          const inner = (cell.content || []).flatMap(p => p.content || []);
          return `<w:tc><w:p>${tiptapInlineToWordXmlRuns(inner, rIdx === 0 || cell.type === 'tableHeader')}</w:p></w:tc>`;
        }).join('');
        return `<w:tr>${tcXml}</w:tr>`;
      }).join('');
      if (trXml) xmlBlocks.push(`<w:tbl>${trXml}</w:tbl>`);
    } else {
      xmlBlocks.push(`<w:p>${tiptapInlineToWordXmlRuns(n.content)}</w:p>`);
    }
  }
  return xmlBlocks.join('');
}

async function buildDocxBufferFromMarkdown(title, markdown) {
  const docAst = markdownToTiptapDoc(markdown);
  const children = [];

  const buildRuns = (nodes = [], forceBold = false) => {
    const out = [];
    for (const n of nodes) {
      if (!n) continue;
      if (n.type === 'hardBreak') {
        out.push(new TextRun({ break: 1 }));
      } else if (n.type === 'text' && n.text) {
        const marks = (n.marks || []).map(m => m.type);
        out.push(new TextRun({
          text: n.text,
          bold: forceBold || marks.includes('bold'),
          italics: marks.includes('italic'),
          ...(marks.includes('code') ? { font: 'Consolas' } : {})
        }));
      } else if (Array.isArray(n.content)) {
        out.push(...buildRuns(n.content, forceBold));
      }
    }
    return out;
  };

  for (const n of docAst.content || []) {
    if (n.type === 'heading') {
      const lvl = Number(n.attrs?.level) || 2;
      const heading = lvl === 1 ? HeadingLevel.HEADING_1 : lvl === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_2;
      children.push(new Paragraph({ heading, children: buildRuns(n.content) }));
    } else if (n.type === 'bulletList' || n.type === 'orderedList') {
      (n.content || []).forEach((li, idx) => {
        const inner = (li.content || []).flatMap(p => p.content || []);
        if (n.type === 'bulletList') {
          children.push(new Paragraph({ bullet: { level: 0 }, children: buildRuns(inner) }));
        } else {
          children.push(new Paragraph({ children: [new TextRun({ text: `${idx + 1}. ` }), ...buildRuns(inner)], spacing: { after: 120 } }));
        }
      });
    } else if (n.type === 'blockquote') {
      for (const p of n.content || []) {
        children.push(new Paragraph({ indent: { left: 480 }, children: buildRuns(p.content) }));
      }
    } else if (n.type === 'table' && Array.isArray(n.content) && n.content.length) {
      const docxRows = n.content.map((tr, rIdx) => new TableRow({
        children: (tr.content || []).map(cell => {
          const inner = (cell.content || []).flatMap(p => p.content || []);
          return new TableCell({
            children: [new Paragraph({ children: buildRuns(inner, rIdx === 0 || cell.type === 'tableHeader') })]
          });
        })
      }));
      children.push(new Table({ rows: docxRows }));
    } else {
      children.push(new Paragraph({ children: buildRuns(n.content), spacing: { after: 180 } }));
    }
  }

  return Packer.toBuffer(new Document({
    creator: 'ClinSaber',
    title: String(title || '').replace(/\.docx$/i, ''),
    sections: [{ children: children.length ? children : [new Paragraph('')] }]
  }));
}

function applyReplacementsToPlainValue(val, replacements) {
  if (typeof val === 'string') {
    let out = val;
    for (const r of replacements) {
      const needle = String(r.old_text ?? r.oldText ?? '');
      const next = String(r.new_text ?? r.newText ?? '');
      if (!needle) continue;
      out = (r.replace_all === false || r.replaceAll === false)
        ? out.replace(needle, () => next)
        : out.split(needle).join(next);
    }
    return out;
  }
  if (Array.isArray(val)) return val.map(v => applyReplacementsToPlainValue(v, replacements));
  if (val && typeof val === 'object') {
    return Object.fromEntries(Object.entries(val).map(([k, v]) => [k, applyReplacementsToPlainValue(v, replacements)]));
  }
  return val;
}

export async function createOrEditOfficeAssetFile(projectId, {
  fileId = null,
  title,
  folderId = null,
  markdown,
  appendMarkdown,
  replacements,
  slideNumbers
} = {}, actor = 'ai') {
  projectOf(projectId);
  mkdirSync(blobDir, { recursive: true });

  // Case 1: Create new .docx or completely rewrite an existing .docx from Markdown
  if (!fileId || typeof markdown === 'string') {
    if (typeof markdown !== 'string' || !markdown.trim()) {
      throw new Error('新建或整篇重写 Word (.docx) 文件时，请提供非空的 markdown 内容。');
    }
    let existing = null;
    if (fileId) {
      existing = owned('document_file', fileId, projectId);
      if (existing.format !== 'docx') {
        throw new Error('整篇 Markdown 重写仅适用于 Word (.docx) 文件；若需整套重排 PPTX 请调用 presentation_build，若只需局部改字请传入 replacements。');
      }
    }
    const resolvedFolder = existing ? existing.folderId : folderSlot(projectId, 'document', folderId);
    if (!existing) checkFolder(projectId, 'document', resolvedFolder);
    const rawBase = String(title || existing?.title || '研究文档').trim().replace(/\.docx$/i, '').slice(0, 180) || '研究文档';
    const fullTitle = `${rawBase}.docx`;
    const targetId = existing ? existing.id : randomUUID();
    const buffer = await buildDocxBufferFromMarkdown(rawBase, markdown);
    const saved = put('document_file', targetId, {
      ...(existing || {}),
      projectId,
      folderId: resolvedFolder,
      title: fullTitle,
      format: 'docx',
      size: buffer.length
    }, {
      actor,
      summary: existing ? `AI 重写更新 DOCX 文件：${fullTitle}` : `AI 新建 DOCX 文件：${fullTitle}`,
      projectId
    });
    writeProjectFileBlob(projectId, saved, buffer);
    return { file: saved, mode: existing ? 'rewrite_docx' : 'create_docx' };
  }

  // Case 2: Surgical in-archive OpenXML edit on existing .docx or .pptx (preserves 100% original layout, styles, tables, images & slides)
  const existing = owned('document_file', fileId, projectId);
  if (!['docx', 'pptx'].includes(existing.format)) {
    throw new Error(`原包无损修订仅支持 DOCX 与 PPTX 二进制文件（当前格式：${existing.format}；纯文本/源码文件请使用 html_file_create_or_edit）。`);
  }
  const hasReplacements = Array.isArray(replacements) && replacements.length > 0;
  const hasAppend = typeof appendMarkdown === 'string' && appendMarkdown.trim().length > 0;
  if (!hasReplacements && !hasAppend) {
    throw new Error('请提供 replacements（原包局部文本替换）或 append_markdown / markdown。');
  }
  if (hasAppend && existing.format !== 'docx') {
    throw new Error('append_markdown 追加段落仅支持 DOCX 文件；对 PPTX 请使用 replacements 原位改字或 presentation_build 增减幻灯片。');
  }

  const filePath = resolveProjectFileDiskPath(existing, projectId);
  if (!filePath || !existsSync(filePath)) throw new Error('文件原件不存在。');
  const zip = await JSZip.loadAsync(readFileSync(filePath));
  const totalCounts = (replacements || []).map(() => 0);

  if (existing.format === 'docx') {
    const partNames = Object.keys(zip.files).filter(name =>
      /^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/i.test(name)
    );
    if (!partNames.includes('word/document.xml')) throw new Error('无效的 DOCX 文档结构。');

    if (hasReplacements) {
      for (const part of partNames) {
        const xml = await zip.file(part).async('string');
        const { xml: updatedXml, counts } = replaceTextInOpenXmlPart(xml, replacements, 'w');
        counts.forEach((c, idx) => { totalCounts[idx] += c; });
        if (updatedXml !== xml) zip.file(part, updatedXml);
      }
    }

    if (hasAppend) {
      const docXml = await zip.file('word/document.xml').async('string');
      const extraXml = markdownToOpenXmlWordBlocks(appendMarkdown);
      const bodyCloseIdx = docXml.lastIndexOf('</w:body>');
      if (bodyCloseIdx < 0) throw new Error('DOCX 缺少 </w:body> 节点，无法追加段落。');
      const beforeBodyClose = docXml.slice(0, bodyCloseIdx);
      const lastSectIdx = beforeBodyClose.lastIndexOf('<w:sectPr');
      const insertAt = lastSectIdx >= 0 ? lastSectIdx : bodyCloseIdx;
      const mergedXml = docXml.slice(0, insertAt) + extraXml + docXml.slice(insertAt);
      zip.file('word/document.xml', mergedXml);
    }
  } else {
    const allSlides = Object.keys(zip.files)
      .filter(n => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!allSlides.length) throw new Error('无效的 PPTX 演示文稿结构。');

    const allowedSlideSet = Array.isArray(slideNumbers) && slideNumbers.length
      ? new Set(slideNumbers.map(n => Number(n)))
      : null;
    const targetParts = allSlides.filter((_, idx) => !allowedSlideSet || allowedSlideSet.has(idx + 1));
    const notesParts = !allowedSlideSet
      ? Object.keys(zip.files).filter(n => /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(n))
      : [];

    for (const part of [...targetParts, ...notesParts]) {
      const xml = await zip.file(part).async('string');
      const { xml: updatedXml, counts } = replaceTextInOpenXmlPart(xml, replacements, 'a');
      counts.forEach((c, idx) => { totalCounts[idx] += c; });
      if (updatedXml !== xml) zip.file(part, updatedXml);
    }
  }

  if (hasReplacements) {
    const totalReplaced = totalCounts.reduce((a, b) => a + b, 0);
    if (totalReplaced === 0) {
      throw new Error('未在文档中匹配到待替换的原文，请先调用 file_read 核对准确文字后再试。');
    }
    if (existing.format === 'pptx' && (!Array.isArray(slideNumbers) || !slideNumbers.length)) {
      const spec = get('pptx_deck_spec', existing.id);
      if (spec) {
        put('pptx_deck_spec', existing.id, applyReplacementsToPlainValue(spec, replacements), {
          actor,
          summary: `同步更新 PPTX 结构规范文本：${existing.title}`,
          projectId
        });
      }
    }
  }

  const outBuf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  const nextTitle = title
    ? `${String(title).trim().replace(new RegExp(`\\.${existing.format}$`, 'i'), '')}.${existing.format}`
    : existing.title;
  const saved = put('document_file', existing.id, {
    ...existing,
    title: nextTitle,
    size: outBuf.length
  }, {
    actor,
    summary: `AI 原包修订 ${existing.format.toUpperCase()} 文件：${nextTitle}`,
    projectId
  });
  writeProjectFileBlob(projectId, saved, outBuf);

  return {
    file: saved,
    mode: 'in_place_openxml_edit',
    replacedCounts: hasReplacements
      ? replacements.map((r, i) => ({ old_text: r.old_text ?? r.oldText, matches: totalCounts[i] }))
      : [],
    appended: Boolean(hasAppend)
  };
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
    return parseResponsesApiOutput(res);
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
