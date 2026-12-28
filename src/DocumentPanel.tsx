import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent, Node, mergeAttributes, type Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Italic, Heading2, List, Download, Check, Clock, Copy, RotateCcw, BookOpen, RefreshCw, Code2, Table2, AlertTriangle, ShieldCheck, LoaderCircle, GitBranch, Languages, ArrowLeftRight, Sparkles, X } from 'lucide-react';
import type { BilingualConfig, Manuscript, Paper, Analysis, ProjectTable, ProjectFile, GitHistoryState, ProseLineageVerificationResult } from './types';
import { api, apiRequest, downloadFile } from './api';
import GitVersionModal from './GitVersionModal';
import { useStaleDelivery, type StaleOverride } from './StaleDeliveryDialog';
import { formatCompactTime, formatTimeTooltip, formatUpdatedLabel, useI18n } from './i18n';
import { useDesktopDraft } from './DesktopControls';
import { InlineEditableTitle } from './Interactions';
import {
  alignSentenceSpans,
  alignTopBlockIndex,
  computeInfoWeight,
  extractHardAnchors,
  findSentenceIndexAtChar,
  segmentAcademicSentences,
  type SentenceAlignmentMap,
  type SentenceSpan,
  type TopBlockDescriptor
} from './bilingual-align';

const TableNode = Node.create({
  name: 'table',
  group: 'block',
  content: 'tableRow+',
  isolating: true,
  parseHTML() { return [{ tag: 'table' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['div', { class: 'manuscript-table-wrap' }, ['table', mergeAttributes({ class: 'manuscript-table' }, HTMLAttributes), ['tbody', 0]]];
  }
});

type TranslationDirection = 'primary_to_secondary' | 'secondary_to_primary' | 'swap_primary_secondary';
type ExportFormat = 'docx' | 'pptx' | 'html' | 'md' | 'txt';
type ExportVariant = 'primary' | 'secondary';

const TableRowNode = Node.create({
  name: 'tableRow',
  content: '(tableCell | tableHeader)+',
  parseHTML() { return [{ tag: 'tr' }]; },
  renderHTML({ HTMLAttributes }) { return ['tr', mergeAttributes(HTMLAttributes), 0]; }
});

const TableHeaderNode = Node.create({
  name: 'tableHeader',
  content: 'block+',
  isolating: true,
  parseHTML() { return [{ tag: 'th' }]; },
  renderHTML({ HTMLAttributes }) { return ['th', mergeAttributes(HTMLAttributes), 0]; }
});

const TableCellNode = Node.create({
  name: 'tableCell',
  content: 'block+',
  isolating: true,
  parseHTML() { return [{ tag: 'td' }]; },
  renderHTML({ HTMLAttributes }) { return ['td', mergeAttributes(HTMLAttributes), 0]; }
});

function splitMdRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map(c => c.replace(/\\\|/g, '|').trim());
}

function isMdSep(line: string): boolean {
  const cells = splitMdRow(line);
  return cells.length >= 2 && cells.every(c => /^:?-{2,}:?$/.test(c));
}

function inlineMdNodes(raw: string): JSONContent[] {
  const normalized = raw.replace(/<br\s*\/?>/gi, '\n');
  if (!normalized) return [];
  const lines = normalized.split('\n');
  const out: JSONContent[] = [];
  lines.forEach((text, lineIdx) => {
    if (lineIdx > 0) out.push({ type: 'hardBreak' });
    const rx = /(\*\*([^\n]+?)\*\*|`([^`\n]+)`|\*([^*\n]+)\*)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(text)) !== null) {
      if (m.index > last) out.push({ type: 'text', text: text.slice(last, m.index) });
      if (m[2] !== undefined) out.push({ type: 'text', text: m[2], marks: [{ type: 'bold' }] });
      else if (m[3] !== undefined) out.push({ type: 'text', text: m[3], marks: [{ type: 'code' }] });
      else if (m[4] !== undefined) out.push({ type: 'text', text: m[4], marks: [{ type: 'italic' }] });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  });
  return out;
}

function mdPara(text: string): JSONContent {
  const c = inlineMdNodes(text);
  return c.length ? { type: 'paragraph', content: c } : { type: 'paragraph' };
}

function parseRawMarkdownNodes(md: string): JSONContent[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const nodes: JSONContent[] = [];
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      nodes.push({
        type: 'codeBlock',
        content: codeLines.length ? [{ type: 'text', text: codeLines.join('\n') }] : []
      });
      continue;
    }
    const hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hm) {
      nodes.push({ type: 'heading', attrs: { level: Math.min(3, hm[1].length) }, content: inlineMdNodes(hm[2].trim()) });
      i++; continue;
    }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      nodes.push({ type: 'horizontalRule' });
      i++; continue;
    }
    if (trimmed.includes('|') && i + 1 < lines.length && isMdSep(lines[i + 1])) {
      const headers = splitMdRow(trimmed);
      const colCount = Math.max(1, headers.length);
      const rows: JSONContent[] = [{
        type: 'tableRow',
        content: Array.from({ length: colCount }, (_, idx) => ({ type: 'tableHeader', content: [mdPara(headers[idx] ?? '')] }))
      }];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (!isMdSep(lines[i])) {
          const cells = splitMdRow(lines[i]);
          rows.push({
            type: 'tableRow',
            content: Array.from({ length: colCount }, (_, idx) => ({ type: 'tableCell', content: [mdPara(cells[idx] ?? '')] }))
          });
        }
        i++;
      }
      nodes.push({ type: 'table', content: rows });
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const quoteParas: JSONContent[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        const qt = lines[i].trim().replace(/^>\s?/, '').trim();
        if (qt) quoteParas.push(mdPara(qt));
        i++;
      }
      nodes.push({ type: 'blockquote', content: quoteParas.length ? quoteParas : [{ type: 'paragraph' }] });
      continue;
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: JSONContent[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push({ type: 'listItem', content: [mdPara(lines[i].trim().replace(/^[-*+]\s+/, ''))] });
        i++;
      }
      nodes.push({ type: 'bulletList', content: items });
      continue;
    }
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: JSONContent[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push({ type: 'listItem', content: [mdPara(lines[i].trim().replace(/^\d+[.)]\s+/, ''))] });
        i++;
      }
      nodes.push({ type: 'orderedList', content: items });
      continue;
    }
    nodes.push(mdPara(trimmed));
    i++;
  }
  return nodes.length ? nodes : [{ type: 'paragraph' }];
}

function markdownToDocJson(md: string): JSONContent {
  return { type: 'doc', content: parseRawMarkdownNodes(md) };
}

function plainTextOfJsonNode(node?: JSONContent | null): string {
  if (!node) return '';
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  return (node.content || []).map(plainTextOfJsonNode).join('');
}

function inlineJsonToMarkdown(node?: JSONContent | null): string {
  if (!node) return '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'text') {
    let s = node.text || '';
    const marks = (node.marks || []).map(m => m.type);
    if (marks.includes('code')) s = `\`${s}\``;
    if (marks.includes('bold')) s = `**${s}**`;
    if (marks.includes('italic')) s = `*${s}*`;
    return s;
  }
  return (node.content || []).map(inlineJsonToMarkdown).join('');
}

function docJsonToMarkdown(docContent: JSONContent): string {
  const out: string[] = [];
  for (const node of docContent?.content || []) {
    if (node.type === 'heading') {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2));
      out.push(`${'#'.repeat(level)} ${inlineJsonToMarkdown(node).trim()}`);
    } else if (node.type === 'paragraph') {
      out.push(inlineJsonToMarkdown(node));
    } else if (node.type === 'bulletList') {
      const items = (node.content || []).map(li => `- ${inlineJsonToMarkdown(li).replace(/\n+/g, ' ').trim()}`);
      out.push(items.join('\n'));
    } else if (node.type === 'orderedList') {
      const items = (node.content || []).map((li, idx) => `${idx + 1}. ${inlineJsonToMarkdown(li).replace(/\n+/g, ' ').trim()}`);
      out.push(items.join('\n'));
    } else if (node.type === 'blockquote') {
      const lines = (node.content || []).map(p => `> ${inlineJsonToMarkdown(p)}`);
      out.push(lines.join('\n'));
    } else if (node.type === 'codeBlock') {
      out.push('```\n' + plainTextOfJsonNode(node) + '\n```');
    } else if (node.type === 'horizontalRule') {
      out.push('---');
    } else if (node.type === 'table' && Array.isArray(node.content) && node.content.length) {
      const rows = node.content.map(tr =>
        (tr.content || []).map(cell => inlineJsonToMarkdown(cell).replace(/\n+/g, '<br/>').replace(/\|/g, '\\|').trim())
      );
      const colCount = Math.max(1, ...rows.map(r => r.length));
      const pad = (r: string[]) => Array.from({ length: colCount }, (_, idx) => r[idx] ?? '');
      const header = `| ${pad(rows[0]).join(' | ')} |`;
      const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      const body = rows.slice(1).map(r => `| ${pad(r).join(' | ')} |`);
      out.push([header, sep, ...body].join('\n'));
    } else {
      out.push(plainTextOfJsonNode(node));
    }
  }
  const joined = out.join('\n\n').trim();
  return joined ? joined + '\n' : '';
}

function displayLangTitle(code: string, t: (zh: string, en: string) => string): string {
  switch (code) {
    case 'zh-CN': return t('简体中文 (zh-CN)', 'Chinese (zh-CN)');
    case 'en-US': return t('学术英文 (en-US)', 'Academic English (en-US)');
    case 'ja-JP': return '日本語 (ja-JP)';
    case 'ko-KR': return '한국어 (ko-KR)';
    case 'de-DE': return 'Deutsch (de-DE)';
    case 'fr-FR': return 'Français (fr-FR)';
    case 'es-ES': return 'Español (es-ES)';
    default: return code;
  }
}

function shortLangName(code: string, t: (zh: string, en: string) => string): string {
  switch (code) {
    case 'zh-CN': return t('中文', 'Chinese');
    case 'en-US': return t('英文', 'English');
    case 'ja-JP': return t('日语', 'Japanese');
    case 'ko-KR': return t('韩语', 'Korean');
    case 'de-DE': return t('德语', 'German');
    case 'fr-FR': return t('法语', 'French');
    case 'es-ES': return t('西语', 'Spanish');
    default: return code;
  }
}

function shortLangCode(code: string): string {
  switch (code) {
    case 'zh-CN': return 'ZH';
    case 'en-US': return 'EN';
    case 'ja-JP': return 'JA';
    case 'ko-KR': return 'KO';
    case 'de-DE': return 'DE';
    case 'fr-FR': return 'FR';
    case 'es-ES': return 'ES';
    default: return code.split('-')[0].toUpperCase();
  }
}

function shortTranslateAction(code: string, t: (zh: string, en: string) => string): string {
  switch (code) {
    case 'zh-CN': return t('译为中文', 'to Chinese');
    case 'en-US': return t('译为英文', 'to English');
    case 'ja-JP': return t('译为日语', 'to Japanese');
    case 'ko-KR': return t('译为韩语', 'to Korean');
    case 'de-DE': return t('译为德语', 'to German');
    case 'fr-FR': return t('译为法语', 'to French');
    case 'es-ES': return t('译为西语', 'to Spanish');
    default: return code;
  }
}

function defaultSecondaryLanguageFor(primaryLang: string): string {
  if (primaryLang === 'zh-CN') return 'en-US';
  if (primaryLang === 'en-US') return 'zh-CN';
  return 'zh-CN';
}

function detectClientLanguage(text: string, fallbackLang = 'zh-CN'): string {
  const clean = String(text || '')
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
    if (/[äöüßÄÖÜ]/.test(clean) || (clean.match(/\b(und|der|die|das|für|mit|studie|patienten|ergebnisse)\b/gi) || []).length >= 2) return 'de-DE';
    if (/[éèêëàâùûçœæ]/i.test(clean) || (clean.match(/\b(les|des|dans|pour|avec|étude|patients|résultats)\b/gi) || []).length >= 2) return 'fr-FR';
    if (/[ñ¿¡]/i.test(clean) || (clean.match(/\b(los|las|del|para|con|estudio|pacientes)\b/gi) || []).length >= 2) return 'es-ES';
    return 'en-US';
  }
  if (cjk > 0) return 'zh-CN';
  if (latin > 0) return 'en-US';
  return fallbackLang;
}

function normalizeClientBilingual(
  raw: BilingualConfig | null | undefined,
  primaryBodyMd: string,
  fallbackLang: string
): BilingualConfig | null {
  if (!raw) return null;
  const detectedPrimary = detectClientLanguage(primaryBodyMd, fallbackLang);
  if (raw.mode === 'primary_secondary') {
    const primaryLangPref = raw.primaryLangPref || 'auto';
    const primaryLang = primaryLangPref === 'auto'
      ? detectClientLanguage(primaryBodyMd, raw.primaryLang || fallbackLang)
      : primaryLangPref;
    const secondaryLangPref = raw.secondaryLangPref || 'auto';
    let secondaryLang = secondaryLangPref === 'auto'
      ? defaultSecondaryLanguageFor(primaryLang)
      : secondaryLangPref;
    if (secondaryLangPref === 'auto' && secondaryLang === primaryLang) {
      secondaryLang = defaultSecondaryLanguageFor(primaryLang);
    }
    const secondaryMarkdown = typeof raw.secondaryMarkdown === 'string'
      ? raw.secondaryMarkdown
      : (raw.sourceMarkdown || '');
    return {
      ...raw,
      mode: 'primary_secondary',
      primaryLangPref,
      secondaryLangPref,
      primaryLang,
      secondaryLang,
      secondaryMarkdown,
      sourceLang: secondaryLang,
      targetLang: primaryLang,
      sourceMarkdown: secondaryMarkdown
    };
  }

  const hadGenuineSync = Boolean(raw.lastSyncedAt) &&
    typeof raw.sourceMarkdown === 'string' &&
    raw.sourceMarkdown.trim().length > 0 &&
    raw.sourceMarkdown.trim() !== primaryBodyMd.trim();

  if (hadGenuineSync) {
    const primaryLang = raw.targetLang || detectedPrimary;
    const secondaryLang = raw.sourceLang || defaultSecondaryLanguageFor(primaryLang);
    return {
      ...raw,
      mode: 'primary_secondary',
      primaryLangPref: primaryLang,
      secondaryLangPref: secondaryLang,
      primaryLang,
      secondaryLang,
      secondaryMarkdown: raw.sourceMarkdown,
      sourceLang: secondaryLang,
      targetLang: primaryLang,
      sourceMarkdown: raw.sourceMarkdown
    };
  }

  const primaryLang = detectedPrimary;
  const secondaryLang = defaultSecondaryLanguageFor(primaryLang);
  return {
    ...raw,
    mode: 'primary_secondary',
    primaryLangPref: 'auto',
    secondaryLangPref: 'auto',
    primaryLang,
    secondaryLang,
    secondaryMarkdown: '',
    sourceLang: secondaryLang,
    targetLang: primaryLang,
    sourceMarkdown: '',
    lastSyncedAt: undefined,
    needsSync: false
  };
}

type PaneSide = 'primary' | 'companion';

type BlockSubPath =
  | { kind: 'direct' }
  | { kind: 'list'; itemIdx: number; paraIdx: number }
  | { kind: 'quote'; paraIdx: number }
  | { kind: 'table'; rowIdx: number; colIdx: number; paraIdx: number };

function extractTopBlockSignatures(docJson: JSONContent): string[] {
  return (docJson?.content || []).map(node => docJsonToMarkdown({ type: 'doc', content: [node] }).trim());
}

function sameNumberSet(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

type PaneHighlightTarget = {
  topIdx: number;
  blockPos: number;
  pmFrom: number;
  pmTo: number;
  sentenceIndex: number;
  sentenceCount: number;
};

type PairedReadingHighlight = {
  sourceSide: PaneSide;
  mode: 'cursor' | 'hover';
  primary: PaneHighlightTarget;
  companion: PaneHighlightTarget;
};

type PmNodeLike = {
  type: { name: string };
  attrs?: Record<string, unknown>;
  isText?: boolean;
  isTextblock?: boolean;
  text?: string;
  textContent: string;
  nodeSize: number;
  childCount: number;
  content: { size: number };
  child(index: number): PmNodeLike;
  forEach(fn: (node: PmNodeLike, offset: number, index: number) => void): void;
};

type PmDocLike = PmNodeLike & {
  resolve(pos: number): {
    depth: number;
    index(depth?: number): number;
    before(depth?: number): number;
    start(depth?: number): number;
    node(depth?: number): PmNodeLike;
  };
};

const topDescriptorCache = new WeakMap<object, TopBlockDescriptor[]>();
const sentenceSpanMemo = new Map<string, SentenceSpan[]>();
const sentenceAlignMemo = new Map<string, SentenceAlignmentMap>();

function getCachedSentences(text: string, langCode: string): SentenceSpan[] {
  const key = `${langCode}\u0000${text}`;
  const hit = sentenceSpanMemo.get(key);
  if (hit) return hit;
  if (sentenceSpanMemo.size > 400) sentenceSpanMemo.clear();
  const res = segmentAcademicSentences(text, langCode);
  sentenceSpanMemo.set(key, res);
  return res;
}

function getCachedAlignment(srcText: string, srcLang: string, tgtText: string, tgtLang: string): SentenceAlignmentMap {
  const key = `${srcLang}\u0000${srcText}\u0001${tgtLang}\u0000${tgtText}`;
  const hit = sentenceAlignMemo.get(key);
  if (hit) return hit;
  if (sentenceAlignMemo.size > 300) sentenceAlignMemo.clear();
  const srcSpans = getCachedSentences(srcText, srcLang);
  const tgtSpans = getCachedSentences(tgtText, tgtLang);
  const res = alignSentenceSpans(srcSpans, tgtSpans);
  sentenceAlignMemo.set(key, res);
  return res;
}

function getDocTopDescriptors(docObj: PmDocLike): TopBlockDescriptor[] {
  const key = docObj as unknown as object;
  const cached = topDescriptorCache.get(key);
  if (cached) return cached;
  const list: TopBlockDescriptor[] = [];
  for (let i = 0; i < docObj.childCount; i++) {
    const ch = docObj.child(i);
    const txt = (ch.textContent || '').trim();
    list.push({
      index: i,
      type: ch.type.name,
      headingLevel: ch.type.name === 'heading' ? Number(ch.attrs?.level || 2) : undefined,
      text: txt,
      anchors: extractHardAnchors(txt),
      infoWeight: computeInfoWeight(txt)
    });
  }
  topDescriptorCache.set(key, list);
  return list;
}

function buildTextblockCharMap(leafNode: PmNodeLike, leafContentStart: number): { text: string; posMap: number[] } {
  let text = '';
  const posMap: number[] = [];
  leafNode.forEach((child, offset) => {
    if (child.isText && child.text) {
      for (let k = 0; k < child.text.length; k++) {
        posMap.push(leafContentStart + offset + k);
      }
      text += child.text;
    } else if (child.type.name === 'hardBreak') {
      posMap.push(leafContentStart + offset);
      text += '\n';
    }
  });
  posMap.push(leafContentStart + leafNode.content.size);
  return { text, posMap };
}

function findFirstTextblockIn(container: PmNodeLike, containerPos: number): { node: PmNodeLike; contentStart: number } | null {
  if (container.isTextblock) {
    return { node: container, contentStart: containerPos + 1 };
  }
  let found: { node: PmNodeLike; contentStart: number } | null = null;
  container.forEach((child, offset) => {
    if (found) return;
    const childPos = containerPos + 1 + offset;
    found = findFirstTextblockIn(child, childPos);
  });
  return found;
}

function extractSourceUnitAtPos(ed: Editor, rawPos: number): {
  topIdx: number;
  subPath: BlockSubPath;
  visualBlockPos: number;
  text: string;
  posMap: number[];
  charOffset: number;
} | null {
  const doc = ed.state.doc as unknown as PmDocLike;
  if (!doc || doc.childCount === 0 || doc.content.size === 0) return null;
  let pos = Math.max(0, Math.min(doc.content.size, rawPos));
  let $pos = doc.resolve(pos);

  if ($pos.depth === 0) {
    const idx = Math.min(doc.childCount - 1, Math.max(0, $pos.index(0)));
    let topStart = 0;
    for (let k = 0; k < idx; k++) topStart += doc.child(k).nodeSize;
    const firstTb = findFirstTextblockIn(doc.child(idx), topStart);
    if (!firstTb) return null;
    pos = Math.min(doc.content.size, firstTb.contentStart);
    $pos = doc.resolve(pos);
    if ($pos.depth === 0) return null;
  }

  const topIdx = $pos.index(0);
  if (topIdx < 0 || topIdx >= doc.childCount) return null;
  const topNode = doc.child(topIdx);
  const topPos = $pos.before(1);

  let subPath: BlockSubPath = { kind: 'direct' };
  let visualBlockPos = topPos;

  if (topNode.type.name === 'table') {
    const rowIdx = $pos.depth >= 2 ? $pos.index(1) : 0;
    const colIdx = $pos.depth >= 3 ? $pos.index(2) : 0;
    const paraIdx = $pos.depth >= 4 ? $pos.index(3) : 0;
    subPath = { kind: 'table', rowIdx, colIdx, paraIdx };
    visualBlockPos = $pos.depth >= 3 ? $pos.before(3) : topPos;
  } else if (topNode.type.name === 'bulletList' || topNode.type.name === 'orderedList') {
    const itemIdx = $pos.depth >= 2 ? $pos.index(1) : 0;
    const paraIdx = $pos.depth >= 3 ? $pos.index(2) : 0;
    subPath = { kind: 'list', itemIdx, paraIdx };
    visualBlockPos = $pos.depth >= 2 ? $pos.before(2) : topPos;
  } else if (topNode.type.name === 'blockquote') {
    const paraIdx = $pos.depth >= 2 ? $pos.index(1) : 0;
    subPath = { kind: 'quote', paraIdx };
    visualBlockPos = $pos.depth >= 2 ? $pos.before(2) : topPos;
  }

  let leafNode: PmNodeLike | null = null;
  let leafContentStart = 0;
  for (let d = $pos.depth; d >= 1; d--) {
    const nd = $pos.node(d);
    if (nd.isTextblock) {
      leafNode = nd;
      leafContentStart = $pos.start(d);
      break;
    }
  }
  if (!leafNode) {
    const fb = findFirstTextblockIn(topNode, topPos);
    if (!fb) return null;
    leafNode = fb.node;
    leafContentStart = fb.contentStart;
  }

  const { text, posMap } = buildTextblockCharMap(leafNode, leafContentStart);
  if (!text.trim()) return null;

  let charOffset = text.length;
  for (let k = 0; k < posMap.length; k++) {
    if (posMap[k] >= pos) {
      charOffset = Math.min(text.length, k);
      break;
    }
  }

  return { topIdx, subPath, visualBlockPos, text, posMap, charOffset };
}

function nthChildWithPos(parent: PmNodeLike, parentPos: number, rawIndex: number): { node: PmNodeLike; pos: number } | null {
  if (parent.childCount === 0) return null;
  const target = Math.max(0, Math.min(parent.childCount - 1, rawIndex));
  let curPos = parentPos + 1;
  for (let i = 0; i < parent.childCount; i++) {
    const ch = parent.child(i);
    if (i === target) return { node: ch, pos: curPos };
    curPos += ch.nodeSize;
  }
  return null;
}

function extractPeerUnit(peerEd: Editor, peerTopIdx: number, subPath: BlockSubPath): {
  visualBlockPos: number;
  text: string;
  posMap: number[];
} | null {
  const peerDoc = peerEd.state.doc as unknown as PmDocLike;
  if (!peerDoc || peerTopIdx < 0 || peerTopIdx >= peerDoc.childCount) return null;

  let peerTopPos = 0;
  for (let i = 0; i < peerTopIdx; i++) peerTopPos += peerDoc.child(i).nodeSize;
  const peerTopNode = peerDoc.child(peerTopIdx);

  let visualBlockPos = peerTopPos;
  let containerNode = peerTopNode;
  let containerPos = peerTopPos;
  let preferredParaIdx = 0;

  if (peerTopNode.type.name === 'table') {
    const rowPick = nthChildWithPos(peerTopNode, peerTopPos, subPath.kind === 'table' ? subPath.rowIdx : 0);
    if (!rowPick) return null;
    const cellPick = nthChildWithPos(rowPick.node, rowPick.pos, subPath.kind === 'table' ? subPath.colIdx : 0);
    if (!cellPick) return null;
    visualBlockPos = cellPick.pos;
    containerNode = cellPick.node;
    containerPos = cellPick.pos;
    preferredParaIdx = subPath.kind === 'table' ? subPath.paraIdx : 0;
  } else if (peerTopNode.type.name === 'bulletList' || peerTopNode.type.name === 'orderedList') {
    const itemPick = nthChildWithPos(peerTopNode, peerTopPos, subPath.kind === 'list' ? subPath.itemIdx : 0);
    if (!itemPick) return null;
    visualBlockPos = itemPick.pos;
    containerNode = itemPick.node;
    containerPos = itemPick.pos;
    preferredParaIdx = subPath.kind === 'list' ? subPath.paraIdx : 0;
  } else if (peerTopNode.type.name === 'blockquote') {
    const quotePick = nthChildWithPos(peerTopNode, peerTopPos, subPath.kind === 'quote' ? subPath.paraIdx : 0);
    if (!quotePick) return null;
    visualBlockPos = quotePick.pos;
    containerNode = quotePick.node;
    containerPos = quotePick.pos;
  }

  let leafTarget: { node: PmNodeLike; contentStart: number } | null = null;
  if (containerNode.isTextblock) {
    leafTarget = { node: containerNode, contentStart: containerPos + 1 };
  } else if (containerNode.childCount > 0) {
    const paraPick = nthChildWithPos(containerNode, containerPos, preferredParaIdx);
    if (paraPick) leafTarget = findFirstTextblockIn(paraPick.node, paraPick.pos);
    if (!leafTarget) leafTarget = findFirstTextblockIn(containerNode, containerPos);
  }
  if (!leafTarget) return null;

  const { text, posMap } = buildTextblockCharMap(leafTarget.node, leafTarget.contentStart);
  if (!text.trim()) return null;
  return { visualBlockPos, text, posMap };
}

function resolvePairedReadingHighlight(
  sourceSide: PaneSide,
  mode: 'cursor' | 'hover',
  rawPos: number,
  primaryEd: Editor | null,
  companionEd: Editor | null,
  primaryLang: string,
  secondaryLang: string
): PairedReadingHighlight | null {
  if (!primaryEd || !companionEd) return null;
  const srcEd = sourceSide === 'primary' ? primaryEd : companionEd;
  const peerEd = sourceSide === 'primary' ? companionEd : primaryEd;
  const srcLang = sourceSide === 'primary' ? primaryLang : secondaryLang;
  const peerLang = sourceSide === 'primary' ? secondaryLang : primaryLang;

  const srcUnit = extractSourceUnitAtPos(srcEd, rawPos);
  if (!srcUnit) return null;

  const srcTopDescs = getDocTopDescriptors(srcEd.state.doc as unknown as PmDocLike);
  const peerTopDescs = getDocTopDescriptors(peerEd.state.doc as unknown as PmDocLike);
  const peerTopIdx = alignTopBlockIndex(srcUnit.topIdx, srcTopDescs, peerTopDescs);
  if (peerTopIdx < 0) return null;

  const peerUnit = extractPeerUnit(peerEd, peerTopIdx, srcUnit.subPath);
  if (!peerUnit) return null;

  const alignment = getCachedAlignment(srcUnit.text, srcLang, peerUnit.text, peerLang);
  if (!alignment.srcSentences.length || !alignment.tgtSentences.length) return null;

  const srcSentIdx = findSentenceIndexAtChar(alignment.srcSentences, srcUnit.charOffset);
  if (srcSentIdx < 0 || srcSentIdx >= alignment.srcSentences.length) return null;
  const alignedPeer = alignment.srcToTgt[srcSentIdx] || { fromIdx: 0, toIdx: 0 };

  const srcSpan = alignment.srcSentences[srcSentIdx];
  const peerStartSpan = alignment.tgtSentences[Math.max(0, Math.min(alignment.tgtSentences.length - 1, alignedPeer.fromIdx))];
  const peerEndSpan = alignment.tgtSentences[Math.max(0, Math.min(alignment.tgtSentences.length - 1, alignedPeer.toIdx))];

  const srcPmFrom = srcUnit.posMap[Math.min(srcUnit.posMap.length - 1, srcSpan.from)];
  const srcPmTo = srcUnit.posMap[Math.min(srcUnit.posMap.length - 1, srcSpan.to)];
  const peerPmFrom = peerUnit.posMap[Math.min(peerUnit.posMap.length - 1, peerStartSpan.from)];
  const peerPmTo = peerUnit.posMap[Math.min(peerUnit.posMap.length - 1, peerEndSpan.to)];

  const selfTarget: PaneHighlightTarget = {
    topIdx: srcUnit.topIdx,
    blockPos: srcUnit.visualBlockPos,
    pmFrom: srcPmFrom,
    pmTo: Math.max(srcPmFrom, srcPmTo),
    sentenceIndex: srcSentIdx,
    sentenceCount: alignment.srcSentences.length
  };
  const peerTarget: PaneHighlightTarget = {
    topIdx: peerTopIdx,
    blockPos: peerUnit.visualBlockPos,
    pmFrom: peerPmFrom,
    pmTo: Math.max(peerPmFrom, peerPmTo),
    sentenceIndex: alignedPeer.fromIdx,
    sentenceCount: alignment.tgtSentences.length
  };

  return sourceSide === 'primary'
    ? { sourceSide, mode, primary: selfTarget, companion: peerTarget }
    : { sourceSide, mode, primary: peerTarget, companion: selfTarget };
}

function pmRangeToDomRange(ed: Editor | null, pmFrom: number, pmTo: number): Range | null {
  if (!ed || !ed.view || ed.isDestroyed || pmTo <= pmFrom) return null;
  const docSize = ed.state.doc.content.size;
  const safeFrom = Math.max(0, Math.min(docSize, pmFrom));
  const safeTo = Math.max(safeFrom, Math.min(docSize, pmTo));
  if (safeTo <= safeFrom) return null;
  try {
    const start = ed.view.domAtPos(safeFrom);
    const end = ed.view.domAtPos(safeTo);
    const maxStart = start.node.nodeType === 3 ? (start.node.textContent?.length ?? 0) : start.node.childNodes.length;
    const maxEnd = end.node.nodeType === 3 ? (end.node.textContent?.length ?? 0) : end.node.childNodes.length;
    const range = window.document.createRange();
    range.setStart(start.node, Math.max(0, Math.min(maxStart, start.offset)));
    range.setEnd(end.node, Math.max(0, Math.min(maxEnd, end.offset)));
    return range.collapsed ? null : range;
  } catch {
    return null;
  }
}

function hasNativeCssHighlightSupport(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as { Highlight?: unknown; CSS?: { highlights?: { set?: unknown; delete?: unknown } } };
  return typeof w.Highlight === 'function' && typeof w.CSS?.highlights?.set === 'function';
}

function sameHighlightPair(a: PairedReadingHighlight | null, b: PairedReadingHighlight | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.sourceSide === b.sourceSide &&
    a.mode === b.mode &&
    a.primary.blockPos === b.primary.blockPos &&
    a.primary.pmFrom === b.primary.pmFrom &&
    a.primary.pmTo === b.primary.pmTo &&
    a.companion.blockPos === b.companion.blockPos &&
    a.companion.pmFrom === b.companion.pmFrom &&
    a.companion.pmTo === b.companion.pmTo
  );
}

type AssistBlockOverlay = {
  top: number;
  left: number;
  width: number;
  height: number;
  role: 'self' | 'peer' | 'hover-self' | 'hover-peer';
  showAlignAction?: boolean;
};

type AssistRectOverlay = {
  top: number;
  left: number;
  width: number;
  height: number;
  role: 'self' | 'peer' | 'hover';
};

function paperScale(element: Element) {
  return Number(getComputedStyle(element).getPropertyValue('--paper-scale')) || 1;
}

// DOM rects include the screen transform, while editor overlays use layout pixels.
function layoutRect(rect: DOMRect, scale: number) {
  return scale === 1 ? rect : new DOMRect(rect.x / scale, rect.y / scale, rect.width / scale, rect.height / scale);
}

function measureDomBlockInCanvas(ed: Editor, blockPos: number, canvasRect: DOMRect, pmEl: Element, scale: number): { top: number; left: number; width: number; height: number } | null {
  try {
    let el = ed.view.nodeDOM(blockPos) as HTMLElement | null;
    if (!el || !(el instanceof HTMLElement)) {
      const resolved = ed.view.domAtPos(Math.min(ed.state.doc.content.size, blockPos + 1));
      let cur: globalThis.Node | null = resolved.node;
      while (cur && cur !== pmEl) {
        if (cur instanceof HTMLElement && (cur.parentElement === pmEl || cur.tagName === 'TD' || cur.tagName === 'TH' || cur.tagName === 'LI')) {
          el = cur;
          break;
        }
        cur = cur.parentNode;
      }
    }
    if (!el || !pmEl.contains(el)) return null;
    const r = layoutRect(el.getBoundingClientRect(), scale);
    if (r.width <= 0 || r.height <= 0) return null;
    const isCell = el.tagName === 'TD' || el.tagName === 'TH';
    const padX = isCell ? 3 : 9;
    const padY = isCell ? 2 : 6;
    let rawLeft = r.left - padX;
    let rawRight = r.right + padX;
    const tableWrap = el.closest('.manuscript-table-wrap');
    if (tableWrap instanceof HTMLElement) {
      const wr = layoutRect(tableWrap.getBoundingClientRect(), scale);
      rawLeft = Math.max(rawLeft, wr.left);
      rawRight = Math.min(rawRight, wr.right);
    }
    const minCanvasLeft = canvasRect.left - 12;
    const maxCanvasRight = canvasRect.right + 12;
    rawLeft = Math.max(rawLeft, minCanvasLeft);
    rawRight = Math.min(rawRight, maxCanvasRight);
    if (rawRight - rawLeft <= 2) return null;
    return {
      top: Math.round(r.top - canvasRect.top - padY),
      left: Math.round(rawLeft - canvasRect.left),
      width: Math.round(rawRight - rawLeft),
      height: Math.round(r.height + padY * 2)
    };
  } catch {
    return null;
  }
}

function EditorZoneCanvas({
  editor,
  linkedNames,
  layoutDepsKey,
  tagLabel,
  cursorAssist,
  hoverAssist,
  peerArrived = false,
  useFallbackRects = false,
  alignLabel,
  alignHint,
  onAlignPeerHere,
  blockSyncState = 'hidden',
  blockSyncLabel,
  blockSyncHint,
  onSyncThisBlock,
  onHoverCoords,
  onHoverLeave,
  onAltClickCoords
}: {
  editor: Editor | null;
  linkedNames: string[];
  layoutDepsKey: string;
  tagLabel: string;
  cursorAssist?: { target: PaneHighlightTarget; role: 'self' | 'peer' } | null;
  hoverAssist?: { target: PaneHighlightTarget; role: 'hover-self' | 'hover-peer' } | null;
  peerArrived?: boolean;
  useFallbackRects?: boolean;
  alignLabel?: string;
  alignHint?: string;
  onAlignPeerHere?: () => void;
  blockSyncState?: 'hidden' | 'dirty' | 'running' | 'done';
  blockSyncLabel?: string;
  blockSyncHint?: string;
  onSyncThisBlock?: () => void;
  onHoverCoords?: (clientX: number, clientY: number) => void;
  onHoverLeave?: () => void;
  onAltClickCoords?: (clientX: number, clientY: number) => boolean;
}) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [boxes, setBoxes] = useState<Array<{ top: number; height: number }>>([]);
  const [assistBlocks, setAssistBlocks] = useState<AssistBlockOverlay[]>([]);
  const [fallbackSentRects, setFallbackSentRects] = useState<AssistRectOverlay[]>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !editor) {
      setBoxes([]);
      setAssistBlocks([]);
      setFallbackSentRects([]);
      return;
    }
    const linkedNameSet = new Set(linkedNames);
    let raf = 0;
    const measure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const pm = canvas.querySelector('.ProseMirror');
        if (!pm) {
          setBoxes([]);
          setAssistBlocks([]);
          setFallbackSentRects([]);
          return;
        }
        const scale = paperScale(canvas);
        const canvasRect = layoutRect(canvas.getBoundingClientRect(), scale);
        if (canvasRect.width <= 0) return;
        const children = Array.from(pm.children) as HTMLElement[];
        const nextBoxes: Array<{ top: number; height: number }> = [];
        for (let i = 0; i < children.length; i++) {
          const cur = children[i];
          const txt = (cur.textContent || '').trim();
          if (cur.tagName === 'P' && (txt.startsWith('【统计快照 · ') || txt.startsWith('[Statistical Snapshot · '))) {
            let startEl = cur;
            if (i > 0 && /^H[1-3]$/.test(children[i - 1].tagName)) {
              const prevTxt = (children[i - 1].textContent || '').trim();
              if (prevTxt && (linkedNameSet.has(prevTxt) || txt.includes(prevTxt))) {
                startEl = children[i - 1];
              }
            }
            const sRect = layoutRect(startEl.getBoundingClientRect(), scale);
            const eRect = layoutRect(cur.getBoundingClientRect(), scale);
            nextBoxes.push({
              top: Math.max(0, Math.round(sRect.top - canvasRect.top - 8)),
              height: Math.max(24, Math.round(eRect.bottom - sRect.top + 16))
            });
          }
        }
        setBoxes(prev =>
          prev.length === nextBoxes.length && prev.every((b, idx) => b.top === nextBoxes[idx].top && b.height === nextBoxes[idx].height)
            ? prev
            : nextBoxes
        );

        const nextAssist: AssistBlockOverlay[] = [];
        if (cursorAssist) {
          const m = measureDomBlockInCanvas(editor, cursorAssist.target.blockPos, canvasRect, pm, scale);
          if (m) {
            nextAssist.push({
              ...m,
              role: cursorAssist.role,
              showAlignAction: cursorAssist.role === 'self'
            });
          }
        }
        if (hoverAssist && (!cursorAssist || hoverAssist.target.blockPos !== cursorAssist.target.blockPos)) {
          const m = measureDomBlockInCanvas(editor, hoverAssist.target.blockPos, canvasRect, pm, scale);
          if (m) {
            nextAssist.push({
              ...m,
              role: hoverAssist.role,
              showAlignAction: false
            });
          }
        }
        setAssistBlocks(prev =>
          prev.length === nextAssist.length &&
          prev.every((b, idx) =>
            b.top === nextAssist[idx].top &&
            b.left === nextAssist[idx].left &&
            b.width === nextAssist[idx].width &&
            b.height === nextAssist[idx].height &&
            b.role === nextAssist[idx].role &&
            b.showAlignAction === nextAssist[idx].showAlignAction
          )
            ? prev
            : nextAssist
        );

        if (useFallbackRects) {
          const rects: AssistRectOverlay[] = [];
          const pushRangeRects = (t: PaneHighlightTarget, role: 'self' | 'peer' | 'hover') => {
            const r = pmRangeToDomRange(editor, t.pmFrom, t.pmTo);
            if (!r) return;
            const startEl = r.startContainer instanceof HTMLElement ? r.startContainer : r.startContainer.parentElement;
            const tableWrap = startEl?.closest('.manuscript-table-wrap');
            const wr = tableWrap instanceof HTMLElement ? layoutRect(tableWrap.getBoundingClientRect(), scale) : null;
            for (const rect of Array.from(r.getClientRects())) {
              const cr = layoutRect(rect, scale);
              if (cr.width > 0 && cr.height > 0) {
                const clampedLeft = Math.max(cr.left, wr ? wr.left : canvasRect.left - 8, canvasRect.left - 8);
                const clampedRight = Math.min(cr.right, wr ? wr.right : canvasRect.right + 8, canvasRect.right + 8);
                if (clampedRight - clampedLeft > 1) {
                  rects.push({
                    top: Math.round(cr.top - canvasRect.top),
                    left: Math.round(clampedLeft - canvasRect.left),
                    width: Math.round(clampedRight - clampedLeft),
                    height: Math.round(cr.height),
                    role
                  });
                }
              }
            }
          };
          if (cursorAssist) pushRangeRects(cursorAssist.target, cursorAssist.role);
          if (hoverAssist) pushRangeRects(hoverAssist.target, 'hover');
          setFallbackSentRects(rects);
        } else {
          setFallbackSentRects(prev => (prev.length ? [] : prev));
        }
      });
    };
    measure();
    editor.on('transaction', measure);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(canvas);
    canvas.addEventListener('scroll', measure, { capture: true, passive: true });
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(raf);
      editor.off('transaction', measure);
      ro?.disconnect();
      canvas.removeEventListener('scroll', measure, { capture: true });
      window.removeEventListener('resize', measure);
    };
  }, [
    editor,
    linkedNames,
    layoutDepsKey,
    cursorAssist?.role,
    cursorAssist?.target.blockPos,
    cursorAssist?.target.pmFrom,
    cursorAssist?.target.pmTo,
    hoverAssist?.role,
    hoverAssist?.target.blockPos,
    hoverAssist?.target.pmFrom,
    hoverAssist?.target.pmTo,
    useFallbackRects
  ]);

  return (
    <div
      className="editor-zone-canvas"
      ref={canvasRef}
      onMouseMove={onHoverCoords ? e => onHoverCoords(e.clientX, e.clientY) : undefined}
      onMouseLeave={onHoverLeave}
      onMouseDownCapture={onAltClickCoords ? e => {
        if (e.altKey && e.button === 0) {
          if (onAltClickCoords(e.clientX, e.clientY)) {
            e.preventDefault();
            e.stopPropagation();
          }
        }
      } : undefined}
    >
      {fallbackSentRects.map((rc, idx) => (
        <div
          key={`sent-${idx}`}
          className={`reading-assist-sent-rect is-${rc.role}`}
          aria-hidden="true"
          style={{ top: `${rc.top}px`, left: `${rc.left}px`, width: `${rc.width}px`, height: `${rc.height}px` }}
        />
      ))}
      <EditorContent editor={editor} />
      {assistBlocks.map((ab, idx) => (
        <div
          key={`assist-${ab.role}-${idx}`}
          className={`reading-assist-block-box is-${ab.role}` + (ab.role === 'peer' && peerArrived ? ' is-peer-arrived' : '')}
          aria-hidden={!ab.showAlignAction ? 'true' : undefined}
          style={{ top: `${ab.top}px`, left: `${ab.left}px`, width: `${ab.width}px`, height: `${ab.height}px` }}
        >
          {ab.showAlignAction && (
            <div className="reading-assist-action-bar">
              {blockSyncState !== 'hidden' && onSyncThisBlock && blockSyncLabel && (
                <button
                  type="button"
                  className={
                    'reading-assist-sync-btn' +
                    (blockSyncState === 'done' ? ' is-done' : '') +
                    (blockSyncState === 'running' ? ' is-running' : '')
                  }
                  disabled={blockSyncState === 'running'}
                  title={blockSyncHint || blockSyncLabel}
                  onMouseDown={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (blockSyncState === 'dirty') onSyncThisBlock();
                  }}
                >
                  {blockSyncState === 'running' ? <LoaderCircle size={11} className="spin" /> : <RefreshCw size={10} />}
                  <span>{blockSyncLabel}</span>
                </button>
              )}
              {onAlignPeerHere && alignLabel && (
                <button
                  type="button"
                  className="reading-assist-jump-btn"
                  title={alignHint || alignLabel}
                  onMouseDown={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    onAlignPeerHere();
                  }}
                >
                  {alignLabel}
                </button>
              )}
            </div>
          )}
        </div>
      ))}
      {boxes.map((box, idx) => (
        <div
          key={idx}
          className="auto-snapshot-overlay-box"
          aria-hidden="true"
          style={{ top: `${box.top}px`, height: `${box.height}px` }}
        >
          <span className="auto-snapshot-overlay-tag">{tagLabel}</span>
        </div>
      ))}
    </div>
  );
}

function normalizeDocContent(docContent: JSONContent): JSONContent {
  if (!docContent?.content?.length) return docContent;
  let changed = false;
  const next: JSONContent[] = [];
  for (const node of docContent.content) {
    if (node.type === 'paragraph' && node.content?.length && node.content.every(c => !c.marks?.length)) {
      const raw = node.content.map(c => c.text || '').join('');
      const rawLines = raw.split(/\r?\n/);
      const hasTableOrHeadings = rawLines.length >= 2 && (
        rawLines.some((l, idx) => idx + 1 < rawLines.length && l.includes('|') && isMdSep(rawLines[idx + 1])) ||
        rawLines.some(l => /^#{1,3}\s+\S/.test(l.trim()))
      );
      if (hasTableOrHeadings) {
        next.push(...parseRawMarkdownNodes(raw));
        changed = true;
        continue;
      }
    }
    next.push(node);
  }
  return changed ? { ...docContent, content: next } : docContent;
}

export default function DocumentPanel({
  document,
  workspaceFullscreen,
  papers,
  analyses,
  scope,
  modelConfigured,
  translationModelLabel = '',
  usingDedicatedTranslation = false,
  guided,
  onViewAnalysis,
  onViewTable,
  onOpenFile,
  onOpenInBrowser,
  onRename,
  onRefresh,
  onError
}: {
  document: Manuscript;
  workspaceFullscreen: boolean;
  papers: Paper[];
  analyses: Analysis[];
  scope: string;
  modelConfigured: boolean;
  translationModelLabel?: string;
  usingDedicatedTranslation?: boolean;
  guided: boolean;
  onViewAnalysis: (id: string) => void;
  onViewTable?: (tableId: string) => void;
  onOpenFile?: (fileId: string) => void;
  onOpenInBrowser?: (renderUrl: string, title: string) => void;
  onRename?: (nextName: string) => Promise<unknown> | void;
  onRefresh: () => Promise<void> | void;
  onError: (s: string) => void;
}) {
  const { lang, t } = useI18n();
  const endpoint = scope + '/documents/' + document.id;
  const baseVersion = useRef(document.version);
  const bodyDirty = useRef(false), draftDirty = useRef(false);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const autoTranslation = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  useDesktopDraft(dirty || saving);
  const [lastSavedAt, setLastSavedAt] = useState(document.updated);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [citations, setCitations] = useState(false);
  const [openTraceId, setOpenTraceId] = useState<string | null>(null);
  const normalizedDocContent = useMemo(() => normalizeDocContent(document.content), [document.content]);
  const [primaryBodyMd, setPrimaryBodyMd] = useState(() => docJsonToMarkdown(normalizedDocContent));
  const [extractingTable, setExtractingTable] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [gitInfo, setGitInfo] = useState<GitHistoryState | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportVariant, setExportVariant] = useState<ExportVariant>('primary');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('docx');
  const [exportToDownload, setExportToDownload] = useState(true);
  const [exportToProject, setExportToProject] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [verifyingProse, setVerifyingProse] = useState(false);
  const [proseVerifyResult, setProseVerifyResult] = useState<ProseLineageVerificationResult | null>(null);
  const [proseVerifyEditedSince, setProseVerifyEditedSince] = useState(false);
  const [activePane, setActivePane] = useState<'primary' | 'companion'>('primary');
  const [readingAssist, setReadingAssist] = useState<boolean>(() => {
    try { return localStorage.getItem('clinsaber-bilingual-reading-assist') !== '0'; } catch { return true; }
  });
  const [cursorPair, setCursorPair] = useState<PairedReadingHighlight | null>(null);
  const [hoverPair, setHoverPair] = useState<PairedReadingHighlight | null>(null);
  const [primaryLeadPx, setPrimaryLeadPx] = useState<number>(0);
  const [companionLeadPx, setCompanionLeadPx] = useState<number>(0);
  const [alignedFlashSide, setAlignedFlashSide] = useState<PaneSide | null>(null);
  const [dirtyPrimaryBlocks, setDirtyPrimaryBlocks] = useState<Set<number>>(() => new Set());
  const [dirtyCompanionBlocks, setDirtyCompanionBlocks] = useState<Set<number>>(() => new Set());
  const [blockSyncing, setBlockSyncing] = useState<{ side: PaneSide; topIdx: number } | null>(null);
  const [blockSyncedFlash, setBlockSyncedFlash] = useState<{ side: PaneSide; topIdx: number } | null>(null);
  const syncedPrimaryBlockSigsRef = useRef<Set<string>>(new Set(extractTopBlockSignatures(normalizedDocContent)));
  const syncedCompanionBlockSigsRef = useRef<Set<string>>(new Set());
  const blockSyncedFlashTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const primaryScrollerRef = useRef<HTMLDivElement | null>(null);
  const companionScrollerRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const chromeRef = useRef<HTMLDivElement | null>(null);
  const [chromeHeightPx, setChromeHeightPx] = useState<number>(0);
  const [chromeCollapsed, setChromeCollapsed] = useState<boolean>(false);
  const [chromePeek, setChromePeek] = useState<boolean>(false);
  const chromeHoveredRef = useRef<boolean>(false);
  const chromeRevealTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const chromeEpochRef = useRef<number>(0);
  const chromeSpacerTransitionUntilRef = useRef<number>(0);
  const alignFlashTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastKeystrokeAtRef = useRef<number>(0);
  const hoverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nativeCssHighlight = useMemo(() => hasNativeCssHighlightSupport(), []);
  const stale = useStaleDelivery(onError);

  function toggleReadingAssist(next: boolean) {
    setReadingAssist(next);
    try { localStorage.setItem('clinsaber-bilingual-reading-assist', next ? '1' : '0'); } catch { /* ignore */ }
  }

  const uiDefaultLang = lang === 'en' ? 'en-US' : 'zh-CN';
  const [bilingual, setBilingual] = useState<BilingualConfig | null>(() =>
    normalizeClientBilingual(document.bilingual, docJsonToMarkdown(normalizedDocContent), uiDefaultLang)
  );
  const normBilingual = useMemo(
    () => normalizeClientBilingual(bilingual, primaryBodyMd, uiDefaultLang),
    [bilingual, primaryBodyMd, uiDefaultLang]
  );
  const latestBilingual = useRef<BilingualConfig | null>(normBilingual);
  latestBilingual.current = normBilingual;

  const bilingualOpen = Boolean(normBilingual?.enabled);
  const detectedPrimaryLang = useMemo(() => detectClientLanguage(primaryBodyMd, uiDefaultLang), [primaryBodyMd, uiDefaultLang]);
  const primaryLangPref = normBilingual?.primaryLangPref || 'auto';
  const secondaryLangPref = normBilingual?.secondaryLangPref || 'auto';
  const primaryLang = normBilingual?.primaryLang || detectedPrimaryLang;
  const secondaryLang = normBilingual?.secondaryLang || defaultSecondaryLanguageFor(primaryLang);
  const journalStyle = normBilingual?.journalStyle || 'nature';
  const secondaryDraft = normBilingual?.secondaryMarkdown ?? '';
  const [translating, setTranslating] = useState(false);
  const [translatingDir, setTranslatingDir] = useState<TranslationDirection | null>(null);
  const [translateElapsedSec, setTranslateElapsedSec] = useState(0);
  const [translationFailed, setTranslationFailed] = useState(false);
  const [translationErrorMsg, setTranslationErrorMsg] = useState('');
  const [liveAutoSyncing, setLiveAutoSyncing] = useState(false);
  const [streamProgress, setStreamProgress] = useState<{
    completedBlocks: number;
    totalBlocks: number;
    cachedBlocks: number;
    dirtyBlocks: number;
  } | null>(null);

  useEffect(() => {
    if (!translating) {
      setTranslateElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setTranslateElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [translating]);
  const latestContent = useRef<JSONContent>(normalizedDocContent);
  const latestPrimaryMdRef = useRef<string>(primaryBodyMd);
  latestPrimaryMdRef.current = primaryBodyMd;
  const inFlight = useRef<Promise<boolean> | null>(null);
  const documentWriteInFlight = useRef(false);
  const translationInFlight = useRef(false);
  const liveTranslateAbort = useRef<AbortController | null>(null);
  const conflicted = useRef(false);
  const saveRef = useRef<() => Promise<boolean>>(async () => true);
  const translateRef = useRef<(direction: TranslationDirection, opts?: { liveAuto?: boolean }) => void>(() => { });

  function replaceBilingual(value: BilingualConfig | null, nextPrimaryMd?: string) {
    const normalized = normalizeClientBilingual(value, nextPrimaryMd ?? primaryBodyMd, uiDefaultLang);
    latestBilingual.current = normalized;
    setBilingual(normalized);
  }

  function scheduleSave() {
    setDirty(true);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => void saveRef.current(), 800);
  }

  function scheduleTranslation(candidatePrimaryMd?: string) {
    clearTimeout(autoTranslation.current);
    const draft = latestBilingual.current;
    const effectiveMd = candidatePrimaryMd ?? latestPrimaryMdRef.current;
    if (draft?.enabled && draft.autoSync && effectiveMd.trim() && !conflicted.current
      && (modelConfigured || draft.primaryLang === draft.secondaryLang)) {
      autoTranslation.current = setTimeout(() => translateRef.current('primary_to_secondary', { liveAuto: true }), 900);
    }
  }

  function editDraft(patch: Partial<BilingualConfig>) {
    const draft = latestBilingual.current;
    if (!draft) return;
    draftDirty.current = true;
    const merged: BilingualConfig = {
      ...draft,
      mode: 'primary_secondary',
      ...patch
    };
    if (merged.secondaryMarkdown !== undefined) {
      merged.sourceMarkdown = merged.secondaryMarkdown;
    }
    if (merged.primaryLang) merged.targetLang = merged.primaryLang;
    if (merged.secondaryLang) merged.sourceLang = merged.secondaryLang;
    replaceBilingual(merged);
    setTranslationFailed(false);
    setTranslationErrorMsg('');
    scheduleSave();
    if (Object.hasOwn(patch, 'enabled')) clearTimeout(autoTranslation.current);
    else if (!Object.hasOwn(patch, 'secondaryMarkdown')) scheduleTranslation();
  }

  const editor = useEditor({
    extensions: [StarterKit, TableNode, TableRowNode, TableHeaderNode, TableCellNode],
    content: normalizedDocContent,
    onFocus: () => setActivePane('primary'),
    onUpdate: ({ editor }) => {
      if (documentWriteInFlight.current) return;
      const nextJson = editor.getJSON();
      latestContent.current = nextJson;
      const nextPrimaryMd = docJsonToMarkdown(nextJson);
      latestPrimaryMdRef.current = nextPrimaryMd;
      setPrimaryBodyMd(nextPrimaryMd);
      const curSigs = extractTopBlockSignatures(nextJson);
      const nextDirty = new Set<number>();
      for (let i = 0; i < curSigs.length; i++) {
        if (curSigs[i] && !syncedPrimaryBlockSigsRef.current.has(curSigs[i])) nextDirty.add(i);
      }
      setDirtyPrimaryBlocks(prev => (sameNumberSet(prev, nextDirty) ? prev : nextDirty));
      bodyDirty.current = true;
      setProseVerifyEditedSince(true);
      clearTimeout(autoTranslation.current);
      if (liveTranslateAbort.current) {
        liveTranslateAbort.current.abort();
        liveTranslateAbort.current = null;
      }
      scheduleSave();
      scheduleTranslation(nextPrimaryMd);
    },
      editorProps: {
        attributes: { 'aria-label': t('主文稿编辑器', 'Primary manuscript editor'), spellcheck: 'false' },
        handleKeyDown: () => {
          lastKeystrokeAtRef.current = Date.now();
          return false;
        }
      }
  });

  const initialCompanionDoc = useMemo(
    () => markdownToDocJson(
      normalizeClientBilingual(document.bilingual, docJsonToMarkdown(normalizedDocContent), uiDefaultLang)?.secondaryMarkdown || ''
    ),
    [document.id]
  );
  const companionLastMdRef = useRef<string>(docJsonToMarkdown(initialCompanionDoc));
  if (syncedCompanionBlockSigsRef.current.size === 0 && initialCompanionDoc.content?.length) {
    for (const sig of extractTopBlockSignatures(initialCompanionDoc)) {
      if (sig) syncedCompanionBlockSigsRef.current.add(sig);
    }
  }
  const companionEditor = useEditor({
    extensions: [StarterKit, TableNode, TableRowNode, TableHeaderNode, TableCellNode],
    content: initialCompanionDoc,
    onFocus: () => setActivePane('companion'),
    onUpdate: ({ editor: rightEd }) => {
      if (documentWriteInFlight.current) return;
      const rightJson = rightEd.getJSON();
      const nextMd = docJsonToMarkdown(rightJson);
      if (nextMd === companionLastMdRef.current) return;
      companionLastMdRef.current = nextMd;
      const curSigs = extractTopBlockSignatures(rightJson);
      const nextDirty = new Set<number>();
      for (let i = 0; i < curSigs.length; i++) {
        if (curSigs[i] && !syncedCompanionBlockSigsRef.current.has(curSigs[i])) nextDirty.add(i);
      }
      setDirtyCompanionBlocks(prev => (sameNumberSet(prev, nextDirty) ? prev : nextDirty));
      // Direct manual edits on Secondary manuscript pause automatic Primary -> Secondary overwrite
      editDraft({
        secondaryMarkdown: nextMd,
        ...(latestBilingual.current?.autoSync ? { autoSync: false } : {})
      });
    },
    editorProps: {
      attributes: { 'aria-label': t('副文稿编辑器', 'Secondary manuscript editor'), spellcheck: 'false' },
      handleKeyDown: () => {
        lastKeystrokeAtRef.current = Date.now();
        return false;
      }
    }
  });

  const assistActive = Boolean(bilingualOpen && readingAssist && primaryBodyMd.trim() && secondaryDraft.trim());
  const assistRefs = useRef({ assistActive, primaryLang, secondaryLang });
  assistRefs.current = { assistActive, primaryLang, secondaryLang };

  function alignOppositePaneToClickedBlock(sourceSide: PaneSide) {
    if (!editor || !companionEditor || !cursorPair) return;
    const selfEd = sourceSide === 'primary' ? editor : companionEditor;
    const peerEd = sourceSide === 'primary' ? companionEditor : editor;
    const peerSide: PaneSide = sourceSide === 'primary' ? 'companion' : 'primary';
    const selfT = sourceSide === 'primary' ? cursorPair.primary : cursorPair.companion;
    const peerT = sourceSide === 'primary' ? cursorPair.companion : cursorPair.primary;
    const peerScroller = peerSide === 'primary' ? primaryScrollerRef.current : companionScrollerRef.current;

    try {
      const selfRange = pmRangeToDomRange(selfEd, selfT.pmFrom, selfT.pmTo);
      const peerRange = pmRangeToDomRange(peerEd, peerT.pmFrom, peerT.pmTo);
      const selfTop = selfRange
        ? selfRange.getBoundingClientRect().top
        : selfEd.view.coordsAtPos(Math.max(1, Math.min(selfEd.state.doc.content.size, selfT.pmFrom))).top;
      const peerTop = peerRange
        ? peerRange.getBoundingClientRect().top
        : peerEd.view.coordsAtPos(Math.max(1, Math.min(peerEd.state.doc.content.size, peerT.pmFrom))).top;

      if (peerScroller && getComputedStyle(peerScroller).overflowY !== 'visible') {
        const oldLead = peerSide === 'primary' ? primaryLeadPx : companionLeadPx;
        const oldScroll = peerScroller.scrollTop;
        const screenDiff = (selfTop - peerTop) / paperScale(peerScroller);
        const desiredNetShift = (oldLead - oldScroll) + screenDiff;
        const setPeerLead = peerSide === 'primary' ? setPrimaryLeadPx : setCompanionLeadPx;

        if (desiredNetShift <= 0) {
          if (oldLead !== 0) setPeerLead(0);
          peerScroller.scrollTo({
            top: Math.max(0, Math.round(-desiredNetShift)),
            behavior: 'smooth'
          });
        } else {
          if (oldScroll > 0) peerScroller.scrollTo({ top: 0, behavior: 'smooth' });
          setPeerLead(Math.min(720, Math.round(desiredNetShift)));
        }
      } else if (stageRef.current) {
        const stageRect = stageRef.current.getBoundingClientRect();
        const targetY = stageRect.top + stageRect.height * 0.36;
        stageRef.current.scrollBy({ top: (peerTop - targetY) / paperScale(stageRef.current), behavior: 'smooth' });
      }

      clearTimeout(alignFlashTimerRef.current);
      setAlignedFlashSide(peerSide);
      alignFlashTimerRef.current = setTimeout(() => setAlignedFlashSide(null), 1300);
    } catch {
      // Ignore transient DOM geometry errors during rapid layout changes.
    }
  }

  function jumpCursorToPane(targetSide: PaneSide, targetPmFrom: number) {
    const targetEd = targetSide === 'primary' ? editor : companionEditor;
    if (!targetEd || targetEd.isDestroyed) return;
    const safePos = Math.max(1, Math.min(targetEd.state.doc.content.size, targetPmFrom));
    clearTimeout(hoverTimerRef.current);
    setHoverPair(null);
    setActivePane(targetSide);
    targetEd.chain().focus().setTextSelection(safePos).run();
    requestAnimationFrame(() => {
      const scroller = (targetSide === 'primary' ? primaryScrollerRef.current : companionScrollerRef.current) || stageRef.current;
      if (!scroller || targetEd.isDestroyed) return;
      try {
        const coords = targetEd.view.coordsAtPos(safePos);
        const stageRect = scroller.getBoundingClientRect();
        if (coords.top < stageRect.top + 56 || coords.bottom > stageRect.bottom - 56) {
          const targetCenter = stageRect.top + stageRect.height * 0.38;
          scroller.scrollBy({ top: (coords.top - targetCenter) / paperScale(scroller), behavior: 'smooth' });
        }
      } catch {
        // Ignore if view coordinates are momentarily unavailable.
      }
    });
  }

  function handlePaneHoverCoords(side: PaneSide, clientX: number, clientY: number) {
    if (!assistRefs.current.assistActive) return;
    if (Date.now() - lastKeystrokeAtRef.current < 450) return;
    clearTimeout(hoverTimerRef.current);
    hoverTimerRef.current = setTimeout(() => {
      const { assistActive: liveAssist, primaryLang: pLang, secondaryLang: sLang } = assistRefs.current;
      if (!liveAssist || !editor || !companionEditor) return;
      const srcEd = side === 'primary' ? editor : companionEditor;
      if (srcEd.isDestroyed) return;
      const pmRect = srcEd.view.dom.getBoundingClientRect();
      if (
        clientY < pmRect.top - 4 ||
        clientY > pmRect.bottom + 4 ||
        clientX < pmRect.left - 8 ||
        clientX > pmRect.right + 8
      ) {
        setHoverPair(prev => (prev ? null : prev));
        return;
      }
      const hit = srcEd.view.posAtCoords({ left: clientX, top: clientY });
      if (!hit) {
        setHoverPair(prev => (prev ? null : prev));
        return;
      }
      const next = resolvePairedReadingHighlight(side, 'hover', hit.pos, editor, companionEditor, pLang, sLang);
      setHoverPair(prev => {
        if (!next) return prev ? null : prev;
        return sameHighlightPair(prev, next) ? prev : next;
      });
    }, 45);
  }

  function handlePaneHoverLeave() {
    clearTimeout(hoverTimerRef.current);
    setHoverPair(prev => (prev ? null : prev));
  }

  function handlePaneAltClick(sourceSide: PaneSide, clientX: number, clientY: number): boolean {
    const { assistActive: liveAssist, primaryLang: pLang, secondaryLang: sLang } = assistRefs.current;
    if (!liveAssist || !editor || !companionEditor) return false;
    const srcEd = sourceSide === 'primary' ? editor : companionEditor;
    if (srcEd.isDestroyed) return false;
    const hit = srcEd.view.posAtCoords({ left: clientX, top: clientY });
    if (!hit) return false;
    const pair = resolvePairedReadingHighlight(sourceSide, 'cursor', hit.pos, editor, companionEditor, pLang, sLang);
    if (!pair) return false;
    const targetSide: PaneSide = sourceSide === 'primary' ? 'companion' : 'primary';
    const targetPos = targetSide === 'primary' ? pair.primary.pmFrom : pair.companion.pmFrom;
    jumpCursorToPane(targetSide, targetPos);
    return true;
  }

  useEffect(() => {
    if (!editor || !companionEditor || !assistActive) {
      setCursorPair(null);
      setHoverPair(null);
      return;
    }
    const syncFromSide = (side: PaneSide) => {
      const { assistActive: liveAssist, primaryLang: pLang, secondaryLang: sLang } = assistRefs.current;
      if (!liveAssist) return;
      const srcEd = side === 'primary' ? editor : companionEditor;
      if (srcEd.isDestroyed) return;
      const head = srcEd.state.selection.head;
      const next = resolvePairedReadingHighlight(side, 'cursor', head, editor, companionEditor, pLang, sLang);
      setCursorPair(prev => (sameHighlightPair(prev, next) ? prev : next));
    };

    const onPrimarySel = () => {
      if (editor.isFocused) syncFromSide('primary');
    };
    const onCompanionSel = () => {
      if (companionEditor.isFocused) syncFromSide('companion');
    };

    syncFromSide(activePane);
    editor.on('selectionUpdate', onPrimarySel);
    editor.on('focus', onPrimarySel);
    companionEditor.on('selectionUpdate', onCompanionSel);
    companionEditor.on('focus', onCompanionSel);
    return () => {
      editor.off('selectionUpdate', onPrimarySel);
      editor.off('focus', onPrimarySel);
      companionEditor.off('selectionUpdate', onCompanionSel);
      companionEditor.off('focus', onCompanionSel);
    };
  }, [editor, companionEditor, assistActive, activePane, primaryLang, secondaryLang, primaryBodyMd, secondaryDraft]);

  useEffect(() => {
    if (!nativeCssHighlight) return;
    const cssHighlights = (window.CSS as unknown as {
      highlights?: { set(k: string, v: unknown): void; delete(k: string): void };
    })?.highlights;
    const HighlightCtor = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    if (!cssHighlights || !HighlightCtor) return;

    if (!assistActive) {
      cssHighlights.delete('cs-bi-self-sent');
      cssHighlights.delete('cs-bi-peer-sent');
      cssHighlights.delete('cs-bi-hover-sent');
      return;
    }

    if (cursorPair) {
      const selfEd = cursorPair.sourceSide === 'primary' ? editor : companionEditor;
      const peerEd = cursorPair.sourceSide === 'primary' ? companionEditor : editor;
      const selfT = cursorPair.sourceSide === 'primary' ? cursorPair.primary : cursorPair.companion;
      const peerT = cursorPair.sourceSide === 'primary' ? cursorPair.companion : cursorPair.primary;
      const selfRange = pmRangeToDomRange(selfEd, selfT.pmFrom, selfT.pmTo);
      const peerRange = pmRangeToDomRange(peerEd, peerT.pmFrom, peerT.pmTo);
      if (selfRange) cssHighlights.set('cs-bi-self-sent', new HighlightCtor(selfRange));
      else cssHighlights.delete('cs-bi-self-sent');
      if (peerRange) cssHighlights.set('cs-bi-peer-sent', new HighlightCtor(peerRange));
      else cssHighlights.delete('cs-bi-peer-sent');
    } else {
      cssHighlights.delete('cs-bi-self-sent');
      cssHighlights.delete('cs-bi-peer-sent');
    }

    const hoverDiffersFromCursor =
      hoverPair &&
      (!cursorPair ||
        hoverPair.primary.pmFrom !== cursorPair.primary.pmFrom ||
        hoverPair.primary.pmTo !== cursorPair.primary.pmTo ||
        hoverPair.companion.pmFrom !== cursorPair.companion.pmFrom ||
        hoverPair.companion.pmTo !== cursorPair.companion.pmTo);

    if (hoverDiffersFromCursor && hoverPair) {
      const r1 = pmRangeToDomRange(editor, hoverPair.primary.pmFrom, hoverPair.primary.pmTo);
      const r2 = pmRangeToDomRange(companionEditor, hoverPair.companion.pmFrom, hoverPair.companion.pmTo);
      const valid = [r1, r2].filter((r): r is Range => Boolean(r));
      if (valid.length) cssHighlights.set('cs-bi-hover-sent', new HighlightCtor(...valid));
      else cssHighlights.delete('cs-bi-hover-sent');
    } else {
      cssHighlights.delete('cs-bi-hover-sent');
    }
  }, [nativeCssHighlight, assistActive, cursorPair, hoverPair, editor, companionEditor, primaryBodyMd, secondaryDraft]);

  useEffect(() => {
    setPrimaryLeadPx(0);
    setCompanionLeadPx(0);
    setAlignedFlashSide(null);
    setBlockSyncing(null);
    setBlockSyncedFlash(null);
  }, [document.id, bilingualOpen]);

  useEffect(() => {
    if (chromeRevealTimerRef.current !== undefined) {
      clearTimeout(chromeRevealTimerRef.current);
      chromeRevealTimerRef.current = undefined;
    }
    chromeHoveredRef.current = false;
    chromeEpochRef.current += 1;
    setChromeCollapsed(false);
    setChromePeek(false);
  }, [document.id]);

  useEffect(() => {
    syncedPrimaryBlockSigsRef.current = new Set(extractTopBlockSignatures(normalizedDocContent).filter(Boolean));
    syncedCompanionBlockSigsRef.current = new Set(extractTopBlockSignatures(initialCompanionDoc).filter(Boolean));
    setDirtyPrimaryBlocks(new Set());
    setDirtyCompanionBlocks(new Set());
  }, [document.id]);

  useEffect(() => () => {
    clearTimeout(hoverTimerRef.current);
    clearTimeout(alignFlashTimerRef.current);
    clearTimeout(blockSyncedFlashTimerRef.current);
    clearTimeout(chromeRevealTimerRef.current);
    const cssHighlights = (window.CSS as unknown as {
      highlights?: { delete(k: string): void };
    })?.highlights;
    cssHighlights?.delete('cs-bi-self-sent');
    cssHighlights?.delete('cs-bi-peer-sent');
    cssHighlights?.delete('cs-bi-hover-sent');
  }, []);

  useEffect(() => {
    if (!companionEditor) return;
    const incomingDoc = markdownToDocJson(secondaryDraft);
    const canonicalIncomingMd = docJsonToMarkdown(incomingDoc);
    if (canonicalIncomingMd !== companionLastMdRef.current) {
      companionLastMdRef.current = canonicalIncomingMd;
      companionEditor.commands.setContent(incomingDoc, { emitUpdate: false });
    }
  }, [companionEditor, secondaryDraft]);

  useEffect(() => {
    const onStream = (ev: Event) => {
      const pkt = (ev as CustomEvent<{
        docId?: string;
        direction?: TranslationDirection;
        partialMarkdown?: string;
        completedBlocks?: number;
        totalBlocks?: number;
        cachedBlocks?: number;
        dirtyBlocks?: number;
      }>).detail;
      if (!pkt || pkt.docId !== document.id || !translationInFlight.current) return;
      if (typeof pkt.completedBlocks === 'number' && typeof pkt.totalBlocks === 'number') {
        setStreamProgress({
          completedBlocks: pkt.completedBlocks,
          totalBlocks: pkt.totalBlocks,
          cachedBlocks: pkt.cachedBlocks || 0,
          dirtyBlocks: pkt.dirtyBlocks || 0
        });
      }
      if (typeof pkt.partialMarkdown === 'string' && pkt.partialMarkdown.trim()) {
        if (pkt.direction === 'primary_to_secondary' && companionEditor) {
          const nextDoc = markdownToDocJson(pkt.partialMarkdown);
          companionLastMdRef.current = docJsonToMarkdown(nextDoc);
          companionEditor.commands.setContent(nextDoc, { emitUpdate: false });
        } else if (pkt.direction === 'secondary_to_primary' && editor) {
          const nextDoc = markdownToDocJson(pkt.partialMarkdown);
          editor.commands.setContent(nextDoc, { emitUpdate: false });
        }
      }
    };
    window.addEventListener('clinsaber:bilingual-stream', onStream);
    return () => window.removeEventListener('clinsaber:bilingual-stream', onStream);
  }, [document.id, companionEditor, editor]);

  saveRef.current = () => {
    clearTimeout(pending.current);
    if (inFlight.current) return inFlight.current;
    if (conflicted.current || documentWriteInFlight.current) return Promise.resolve(false);
    if (!bodyDirty.current && !draftDirty.current) return Promise.resolve(true);
    setSaving(true);
    inFlight.current = (async () => {
      try {
        while (bodyDirty.current || draftDirty.current) {
          const content = bodyDirty.current ? latestContent.current : undefined;
          const draft = draftDirty.current ? latestBilingual.current : undefined;
          const saved = await api<Manuscript>(endpoint, 'PATCH', {
            patch: { content, bilingual: draft }, expectedVersion: baseVersion.current
          });
          baseVersion.current = saved.version;
          if (saved.updated) setLastSavedAt(saved.updated);
          if (content === latestContent.current) bodyDirty.current = false;
          if (!draftDirty.current || draft === latestBilingual.current) {
            draftDirty.current = false;
            replaceBilingual(saved.bilingual ?? null);
          }
        }
        setDirty(false);
        void onRefresh();
        return true;
      } catch (e) {
        if ((e as { status?: number }).status === 409) {
          conflicted.current = true;
          setConflict(true);
          void onRefresh();
        } else {
          onError(t('草稿暂未保存，下一次编辑会重试。', 'The draft is unsaved. Editing again will retry.'));
        }
        return false;
      } finally {
        inFlight.current = null;
        setSaving(false);
      }
    })();
    return inFlight.current;
  };

  useEffect(() => {
    if (!editor || document.version <= baseVersion.current || saving || translating || syncingId) return;
    if (bodyDirty.current || draftDirty.current) {
      clearTimeout(pending.current);
      clearTimeout(autoTranslation.current);
      conflicted.current = true;
      setConflict(true);
      return;
    }
    editor.commands.setContent(normalizedDocContent, { emitUpdate: false });
    latestContent.current = normalizedDocContent;
    const nextPrimaryMd = docJsonToMarkdown(normalizedDocContent);
    setPrimaryBodyMd(nextPrimaryMd);
    baseVersion.current = document.version;
    if (document.updated) setLastSavedAt(document.updated);
    replaceBilingual(document.bilingual ?? null, nextPrimaryMd);
    conflicted.current = false;
    setConflict(false);
  }, [document.version, document.bilingual, normalizedDocContent, editor, saving, translating, syncingId]);

  useEffect(() => () => {
    clearTimeout(autoTranslation.current);
    liveTranslateAbort.current?.abort();
    void saveRef.current();
  }, []);

  useEffect(() => {
    setProseVerifyResult(null);
    setProseVerifyEditedSince(false);
    setActivePane('primary');
    setLastSavedAt(document.updated);
  }, [document.id]);

  useEffect(() => {
    if (!dirty && !saving && document.updated) setLastSavedAt(document.updated);
  }, [document.updated, dirty, saving]);

  useEffect(() => {
    let live = true;
    api<GitHistoryState>(`${scope}/vcs?kind=document&id=${encodeURIComponent(document.id)}`)
      .then(g => { if (live) setGitInfo(g); })
      .catch(e => console.warn('Document Git info refresh failed', e));
    return () => { live = false; };
  }, [scope, document.id, document.version]);

  async function cite(p: Paper) {
    if (!(await saveRef.current())) return;
    try {
      const updated = await api<Manuscript>(endpoint + '/citation', 'POST', { paperId: p.id, expectedVersion: baseVersion.current });
      baseVersion.current = updated.version;
      if (updated.updated) setLastSavedAt(updated.updated);
      if (!bodyDirty.current) {
        latestContent.current = normalizeDocContent(updated.content);
        editor?.commands.setContent(latestContent.current, { emitUpdate: false });
      }
      if (!draftDirty.current && updated.bilingual) {
        replaceBilingual(updated.bilingual);
      }
      await onRefresh();
      setCitations(false);
    } catch (e) { onError((e as Error).message); }
  }

  async function syncAnalysisToDoc(analysisId: string) {
    if (!(await saveRef.current()) || documentWriteInFlight.current) return;
    clearTimeout(autoTranslation.current);
    documentWriteInFlight.current = true;
    editor?.setEditable(false, false);
    companionEditor?.setEditable(false, false);
    setSyncingId(analysisId);
    try {
      const updated = await api<Manuscript>(endpoint + '/sync-analysis', 'POST', { analysisId, expectedVersion: baseVersion.current });
      baseVersion.current = updated.version;
      if (updated.updated) setLastSavedAt(updated.updated);
      const nextNorm = normalizeDocContent(updated.content);
      editor?.commands.setContent(nextNorm, { emitUpdate: false });
      latestContent.current = nextNorm;
      const nextPrimaryMd = docJsonToMarkdown(nextNorm);
      setPrimaryBodyMd(nextPrimaryMd);
      if (!draftDirty.current) replaceBilingual(updated.bilingual ?? null, nextPrimaryMd);
      await onRefresh();
    } catch (e) { onError((e as Error).message); }
    finally {
      documentWriteInFlight.current = false;
      editor?.setEditable(true, false);
      companionEditor?.setEditable(true, false);
      setSyncingId(null);
    }
  }

  async function changeCitationStyle(nextStyle: 'vancouver' | 'author_year') {
    if (!(await saveRef.current())) return;
    try {
      const saved = await api<Manuscript>(endpoint, 'PATCH', { patch: { citationStyle: nextStyle }, expectedVersion: baseVersion.current });
      baseVersion.current = saved.version;
      if (saved.updated) setLastSavedAt(saved.updated);
      await onRefresh();
    } catch (e) { onError((e as Error).message); }
  }

  const citationStyle = document.citationStyle || 'vancouver';
  const orderedRefPapers: Paper[] = [];
  const seenRefs = new Set<string>();
  for (const cid of document.citationIds || []) {
    const p = papers.find(x => x.id === cid);
    if (p && !seenRefs.has(p.id)) { seenRefs.add(p.id); orderedRefPapers.push(p); }
  }
  for (const p of papers.filter(x => x.status === 'included')) {
    if (!seenRefs.has(p.id)) { seenRefs.add(p.id); orderedRefPapers.push(p); }
  }

  const linkedItems = (document.analysisIds || []).map(id => {
    const a = analyses.find(item => item.id === id);
    const snap = document.analysisLinks?.[id];
    const runChanged = Boolean(a && snap && snap.runId !== (a.runId || a.id));
    const needsAttention = Boolean(a && (a.stale || runChanged));
    return { id, analysis: a, snap, runChanged, needsAttention };
  }).filter(x => x.analysis);

  const linkedNames = useMemo(
    () => (document.analysisIds || [])
      .map(aid => analyses.find(x => x.id === aid)?.name?.trim())
      .filter((v): v is string => Boolean(v)),
    [document.analysisIds, analyses]
  );

  const hasTable = Boolean(
    normalizedDocContent?.content?.some(n => n.type === 'table') ||
    (bilingualOpen && /\n\|[\s:-]+\|/.test(secondaryDraft))
  );
  const normalWidths = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const stage = stageRef.current;
    const viewport = stage?.parentElement;
    const sheet = stage?.querySelector<HTMLElement>('.paper-sheet');
    if (!stage || !viewport || !sheet) return;

    // Keep the original line measure. Observe the unscaled parent so magnification
    // cannot feed back into its own measurement when the directory is resized.
    const layout = bilingualOpen ? 'split' : hasTable ? 'table' : 'text';
    const measure = () => {
      const available = viewport.clientWidth;
      if (!available) return;
      if (!workspaceFullscreen) {
        normalWidths.current.set(layout, bilingualOpen ? available : sheet.getBoundingClientRect().width);
        return;
      }

      const normal = normalWidths.current.get(layout);
      let scale: number;
      if (bilingualOpen) {
        // A stacked mobile layout is not a usable two-column reference width.
        scale = available / (normal && normal > 680 ? normal : 1440);
      } else {
        const style = getComputedStyle(stage);
        const gutters = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) + 16;
        const width = normal || parseFloat(getComputedStyle(sheet).maxWidth);
        stage.style.setProperty('--paper-width', width + 'px');
        scale = 1 + 0.75 * (available / (width + gutters) - 1);
      }
      stage.style.setProperty('--paper-scale', String(Math.max(1, Math.min(2, scale))));
    };
    measure();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(viewport);
    if (!workspaceFullscreen) observer?.observe(sheet);
    return () => {
      observer?.disconnect();
      stage.style.removeProperty('--paper-scale');
      stage.style.removeProperty('--paper-width');
    };
  }, [workspaceFullscreen, bilingualOpen, hasTable]);

  const canTranslate = modelConfigured || primaryLang === secondaryLang;
  const activeFormatEditor = bilingualOpen && activePane === 'companion' ? companionEditor : editor;
  const primaryToolbarLocked = translating && translatingDir !== 'primary_to_secondary';

  async function extractTableToProject() {
    if (dirty || saving) { onError(t('请等待文稿自动保存完成后再提取表格。', 'Wait for the manuscript to finish saving before extracting tables.')); return; }
    setExtractingTable(true);
    try {
      const res = await api<{ projectTable: ProjectTable }>(endpoint + '/extract-table', 'POST', { name: document.title });
      await onRefresh();
      if (onViewTable && res.projectTable?.id) onViewTable(res.projectTable.id);
    } catch (e) { onError((e as Error).message); }
    finally { setExtractingTable(false); }
  }

  async function runProseLineageVerification() {
    if (!(await saveRef.current())) return;
    setVerifyingProse(true);
    try {
      const res = await api<ProseLineageVerificationResult>(endpoint + '/verify-prose', 'POST', {});
      setProseVerifyResult(res);
      setProseVerifyEditedSince(false);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setVerifyingProse(false);
    }
  }

  /** Executes user-chosen export (Primary or Secondary manuscript; to Downloads, to Project, or both). */
  async function executeExportChoice(override?: StaleOverride) {
    await saveRef.current();
    if (exportToProject) {
      await api<ProjectFile>(`${endpoint}/save-file`, 'POST', {
        format: exportFormat,
        variant: exportVariant,
        ...(override ?? {})
      });
      await onRefresh();
    }
    if (exportToDownload) {
      const extra = override ? `&allowStale=true&staleReason=${encodeURIComponent(override.staleReason)}` : '';
      const langSuffix = exportVariant === 'secondary' ? `_${secondaryLang.split('-')[0].toLowerCase()}` : '';
      const baseName = document.title.replace(/\.(docx|pptx|html|htm|txt|md)$/i, '');
      await downloadFile(
        `${endpoint}/export?format=${exportFormat}&variant=${exportVariant}${extra}`,
        `${baseName}${langSuffix}.${exportFormat}`
      );
    }
    setExportModalOpen(false);
  }

  function openExportDialog() {
    if (exportVariant === 'secondary' && !secondaryDraft.trim()) {
      setExportVariant('primary');
    }
    setExportModalOpen(true);
  }

  async function toggleBilingualStudio() {
    if (latestBilingual.current) {
      editDraft({ enabled: !latestBilingual.current.enabled });
      return;
    }
    if (!(await saveRef.current()) || documentWriteInFlight.current) return;
    documentWriteInFlight.current = true;
    setTranslating(true);
    editor?.setEditable(false, false);
    companionEditor?.setEditable(false, false);
    try {
      const updated = await api<Manuscript>(endpoint + '/bilingual', 'POST', {
        direction: 'init_primary_secondary',
        expectedVersion: baseVersion.current
      });
      baseVersion.current = updated.version;
      if (updated.updated) setLastSavedAt(updated.updated);
      replaceBilingual(updated.bilingual ?? null);
      void onRefresh();
    } catch (e) {
      console.warn('Bilingual studio init failed', e);
      onError(t('双语对照视图暂时无法开启，请刷新后重试。', 'The bilingual mirror view could not open. Refresh and try again.'));
      void onRefresh();
    } finally {
      documentWriteInFlight.current = false;
      setTranslating(false);
      editor?.setEditable(true, false);
      companionEditor?.setEditable(true, false);
    }
  }

  async function runBilingualSync(direction: TranslationDirection, opts?: { liveAuto?: boolean }) {
    const isLiveAuto = Boolean(opts?.liveAuto && direction === 'primary_to_secondary');
    clearTimeout(autoTranslation.current);
    if (documentWriteInFlight.current) return;
    if (translationInFlight.current) {
      if (isLiveAuto && liveTranslateAbort.current) {
        liveTranslateAbort.current.abort();
      } else {
        return;
      }
    }
    if (!(await saveRef.current()) || documentWriteInFlight.current) return;
    const draft = latestBilingual.current;
    if (!draft?.enabled) return;
    const curPrimaryMd = latestPrimaryMdRef.current;
    if (direction === 'primary_to_secondary' && !curPrimaryMd.trim()) return;
    if (direction === 'secondary_to_primary' && !secondaryDraft.trim()) return;
    if (direction === 'swap_primary_secondary' && !secondaryDraft.trim() && curPrimaryMd.trim()) return;

    const mutatesPrimary = direction !== 'primary_to_secondary';
    if (mutatesPrimary) {
      documentWriteInFlight.current = true;
      editor?.setEditable(false, false);
    }
    companionEditor?.setEditable(false, false);

    const controller = new AbortController();
    liveTranslateAbort.current = direction === 'primary_to_secondary' ? controller : null;
    translationInFlight.current = true;
    setTranslating(true);
    setLiveAutoSyncing(isLiveAuto);
    setTranslatingDir(direction);
    setStreamProgress(null);
    setTranslationFailed(false);
    setTranslationErrorMsg('');
    try {
      const updated = await apiRequest<Manuscript>(endpoint + '/bilingual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction,
          primaryLang: draft.primaryLang,
          secondaryLang: draft.secondaryLang,
          primaryLangPref: draft.primaryLangPref,
          secondaryLangPref: draft.secondaryLangPref,
          journalStyle: draft.journalStyle,
          realtime: direction !== 'swap_primary_secondary',
          liveAuto: isLiveAuto,
          ...(direction !== 'primary_to_secondary' ? { secondaryMarkdown: draft.secondaryMarkdown } : {}),
          expectedVersion: baseVersion.current
        }),
        signal: controller.signal
      });
      if (controller.signal.aborted) return;
      baseVersion.current = Math.max(baseVersion.current, updated.version);
      if (updated.updated) setLastSavedAt(updated.updated);
      let effectivePrimaryMd = latestPrimaryMdRef.current;
      if (mutatesPrimary) {
        const nextNorm = normalizeDocContent(updated.content);
        editor?.commands.setContent(nextNorm, { emitUpdate: false });
        latestContent.current = nextNorm;
        effectivePrimaryMd = docJsonToMarkdown(nextNorm);
        latestPrimaryMdRef.current = effectivePrimaryMd;
        setPrimaryBodyMd(effectivePrimaryMd);
        bodyDirty.current = false;
      }
      draftDirty.current = false;
      replaceBilingual(updated.bilingual ?? null, effectivePrimaryMd);
      const nextSecMd = normalizeClientBilingual(updated.bilingual ?? null, effectivePrimaryMd, uiDefaultLang)?.secondaryMarkdown ?? '';
      const nextCompanionDoc = markdownToDocJson(nextSecMd);
      companionLastMdRef.current = docJsonToMarkdown(nextCompanionDoc);
      companionEditor?.commands.setContent(nextCompanionDoc, { emitUpdate: false });
      syncedPrimaryBlockSigsRef.current = new Set(extractTopBlockSignatures(latestContent.current).filter(Boolean));
      syncedCompanionBlockSigsRef.current = new Set(extractTopBlockSignatures(nextCompanionDoc).filter(Boolean));
      setDirtyPrimaryBlocks(new Set());
      setDirtyCompanionBlocks(new Set());
      void onRefresh();
    } catch (e) {
      if (controller.signal.aborted || (e as { name?: string })?.name === 'AbortError') {
        return;
      }
      if ((e as { status?: number }).status === 409) {
        if (isLiveAuto) {
          void onRefresh();
        } else {
          conflicted.current = true;
          setConflict(true);
          void onRefresh();
        }
      } else {
        setTranslationFailed(true);
        const serverMsg = (e as Error)?.message?.trim();
        const specificMsg = serverMsg && serverMsg !== 'Internal server error.' && serverMsg !== '服务器错误。' ? serverMsg : '';
        setTranslationErrorMsg(specificMsg);
        if (!isLiveAuto) {
          onError(
            specificMsg
              || t('未能完成 1:1 双语同步。请检查模型连接，或核对引文、数字与表格结构后重试。', '1:1 bilingual sync failed. Check the model connection or verify citations, numbers, and table structure.')
          );
        }
      }
    } finally {
      if (liveTranslateAbort.current === controller) {
        liveTranslateAbort.current = null;
      }
      if (mutatesPrimary) {
        documentWriteInFlight.current = false;
        editor?.setEditable(true, false);
      }
      translationInFlight.current = false;
      setTranslating(false);
      setLiveAutoSyncing(false);
      setTranslatingDir(null);
      setStreamProgress(null);
      companionEditor?.setEditable(true, false);
      if (bodyDirty.current || draftDirty.current) {
        void saveRef.current();
        scheduleTranslation();
      }
    }
  }
  translateRef.current = (direction, opts) => void runBilingualSync(direction, opts);

  async function runSingleBlockSync(sourceSide: PaneSide) {
    if (!cursorPair || !editor || !companionEditor) return;
    if (translating || translationInFlight.current || blockSyncing || documentWriteInFlight.current || !canTranslate || conflict) {
      return;
    }
    clearTimeout(autoTranslation.current);
    if (!(await saveRef.current()) || documentWriteInFlight.current) return;
    const draft = latestBilingual.current;
    if (!draft?.enabled) return;

    const direction: TranslationDirection = sourceSide === 'primary' ? 'primary_to_secondary' : 'secondary_to_primary';
    const srcTopIdx = sourceSide === 'primary' ? cursorPair.primary.topIdx : cursorPair.companion.topIdx;
    const peerTopIdx = sourceSide === 'primary' ? cursorPair.companion.topIdx : cursorPair.primary.topIdx;
    const srcEd = sourceSide === 'primary' ? editor : companionEditor;
    const peerEd = sourceSide === 'primary' ? companionEditor : editor;
    const srcJson = srcEd.getJSON();
    const srcSigs = extractTopBlockSignatures(srcJson);
    const syncedSigs = sourceSide === 'primary' ? syncedPrimaryBlockSigsRef.current : syncedCompanionBlockSigsRef.current;
    const srcCount = srcEd.state.doc.childCount;
    const peerCount = peerEd.state.doc.childCount;
    const unchangedCount = srcSigs.filter(s => s && syncedSigs.has(s)).length;
    const insertTarget = srcCount > peerCount && unchangedCount >= peerCount;

    const mutatesPrimary = direction === 'secondary_to_primary';
    if (mutatesPrimary) {
      documentWriteInFlight.current = true;
    }
    setBlockSyncing({ side: sourceSide, topIdx: srcTopIdx });
    setTranslationFailed(false);
    setTranslationErrorMsg('');

    const prevPrimaryScroll = primaryScrollerRef.current?.scrollTop ?? 0;
    const prevCompanionScroll = companionScrollerRef.current?.scrollTop ?? 0;

    try {
      const updated = await apiRequest<Manuscript>(endpoint + '/bilingual', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          direction,
          primaryLang: draft.primaryLang,
          secondaryLang: draft.secondaryLang,
          primaryLangPref: draft.primaryLangPref,
          secondaryLangPref: draft.secondaryLangPref,
          journalStyle: draft.journalStyle,
          blockScope: {
            sourceBlockIndex: srcTopIdx,
            targetBlockIndex: insertTarget ? Math.min(peerCount, srcTopIdx) : peerTopIdx,
            insertTarget
          },
          ...(direction !== 'primary_to_secondary' ? { secondaryMarkdown: draft.secondaryMarkdown } : {}),
          expectedVersion: baseVersion.current
        })
      });

      baseVersion.current = Math.max(baseVersion.current, updated.version);
      if (updated.updated) setLastSavedAt(updated.updated);

      let effectivePrimaryMd = latestPrimaryMdRef.current;
      if (mutatesPrimary) {
        const nextNorm = normalizeDocContent(updated.content);
        editor.commands.setContent(nextNorm, { emitUpdate: false });
        latestContent.current = nextNorm;
        effectivePrimaryMd = docJsonToMarkdown(nextNorm);
        latestPrimaryMdRef.current = effectivePrimaryMd;
        setPrimaryBodyMd(effectivePrimaryMd);
        bodyDirty.current = false;

        const updatedPrimarySigs = extractTopBlockSignatures(nextNorm);
        const appliedTargetIdx = insertTarget ? Math.min(peerCount, srcTopIdx) : Math.min(Math.max(0, updatedPrimarySigs.length - 1), peerTopIdx);
        if (updatedPrimarySigs[appliedTargetIdx]) {
          syncedPrimaryBlockSigsRef.current.add(updatedPrimarySigs[appliedTargetIdx]);
        }
        if (srcSigs[srcTopIdx]) {
          syncedCompanionBlockSigsRef.current.add(srcSigs[srcTopIdx]);
        }
        setDirtyCompanionBlocks(prev => {
          const copy = new Set(prev);
          copy.delete(srcTopIdx);
          return copy;
        });
      } else {
        draftDirty.current = false;
        replaceBilingual(updated.bilingual ?? null, effectivePrimaryMd);
        const nextSecMd = normalizeClientBilingual(updated.bilingual ?? null, effectivePrimaryMd, uiDefaultLang)?.secondaryMarkdown ?? '';
        const nextCompanionDoc = markdownToDocJson(nextSecMd);
        companionLastMdRef.current = docJsonToMarkdown(nextCompanionDoc);
        companionEditor.commands.setContent(nextCompanionDoc, { emitUpdate: false });

        const updatedCompanionSigs = extractTopBlockSignatures(nextCompanionDoc);
        const appliedTargetIdx = insertTarget ? Math.min(peerCount, srcTopIdx) : Math.min(Math.max(0, updatedCompanionSigs.length - 1), peerTopIdx);
        if (updatedCompanionSigs[appliedTargetIdx]) {
          syncedCompanionBlockSigsRef.current.add(updatedCompanionSigs[appliedTargetIdx]);
        }
        if (srcSigs[srcTopIdx]) {
          syncedPrimaryBlockSigsRef.current.add(srcSigs[srcTopIdx]);
        }
        setDirtyPrimaryBlocks(prev => {
          const copy = new Set(prev);
          copy.delete(srcTopIdx);
          return copy;
        });
      }

      if (mutatesPrimary) {
        draftDirty.current = false;
        replaceBilingual(updated.bilingual ?? null, effectivePrimaryMd);
      }

      requestAnimationFrame(() => {
        if (primaryScrollerRef.current) primaryScrollerRef.current.scrollTop = prevPrimaryScroll;
        if (companionScrollerRef.current) companionScrollerRef.current.scrollTop = prevCompanionScroll;
      });

      const peerSide: PaneSide = sourceSide === 'primary' ? 'companion' : 'primary';
      clearTimeout(alignFlashTimerRef.current);
      setAlignedFlashSide(peerSide);
      alignFlashTimerRef.current = setTimeout(() => setAlignedFlashSide(null), 1300);

      clearTimeout(blockSyncedFlashTimerRef.current);
      setBlockSyncedFlash({ side: sourceSide, topIdx: srcTopIdx });
      blockSyncedFlashTimerRef.current = setTimeout(() => setBlockSyncedFlash(null), 1300);

      void onRefresh();
    } catch (e) {
      if ((e as { status?: number }).status === 409) {
        conflicted.current = true;
        setConflict(true);
        void onRefresh();
      } else {
        const serverMsg = (e as Error)?.message?.trim();
        onError(
          serverMsg || t('当前段落同步失败，请检查模型连接或引文/数值格式后重试。', 'Failed to sync this paragraph. Check the model connection or citation/number formatting.')
        );
      }
    } finally {
      if (mutatesPrimary) {
        documentWriteInFlight.current = false;
      }
      setBlockSyncing(null);
    }
  }

  const autoAnchorTagLabel = t(
    '自动统计快照锚点 · 随「同步文稿数值」自动更新（导出不含虚线框）',
    'Auto-Synced Snapshot Anchor · Updates on lineage sync (dashed frame excluded on export)'
  );

  const sharedLineageAndReferences = (linkedItems.length > 0 || orderedRefPapers.length > 0) ? (
    <>
      {linkedItems.length > 0 && (
        <div className="manuscript-zone-divider" aria-hidden="true">
          <span className="zone-guide-pill auto">
            {t('自动统计血缘与门控审核区', 'Auto-Synced Statistical Lineage & Gate Zone')}
          </span>
          <span className="zone-guide-desc">
            {t('以下图表、样本量与 P 值由 R 4.6.2 血缘实时追踪并受导出门控保护（虚线分隔线导出时自动移除）', 'Charts, N, and P-values below are tracked by R 4.6.2 lineage and guarded on export (dashed divider excluded on export)')}
          </span>
        </div>
      )}
      {linkedItems.map(({ id, analysis: a, snap, needsAttention }) => {
        if (!a) return null;
        const cols = Object.keys(a.rows?.[0] || {});
        const traceOpen = openTraceId === id;
        const engineTagZh = translationModelLabel
          ? ` · ${usingDedicatedTranslation ? '独立快译模型' : '当前模型'}：${translationModelLabel}`
          : '';
        const engineTagEn = translationModelLabel
          ? ` · ${usingDedicatedTranslation ? 'Dedicated fast model' : 'Model'}: ${translationModelLabel}`
          : '';
        return (
          <section className={'linked-analysis ' + (needsAttention ? 'outdated' : 'verified')} key={id}>
            <div className="lineage-header">
              <div className="lineage-badges">
                <span className={'lineage-status ' + (needsAttention ? 'warn' : 'ok')}>
                  {needsAttention ? <AlertTriangle size={12} /> : <ShieldCheck size={12} />}
                  {a.stale ? t('待重算', 'Recalculation needed')
                    : needsAttention ? t(`正文待同步 · N=${snap?.n} → ${a.n}`, `Manuscript sync needed · N=${snap?.n} → ${a.n}`)
                      : t('数据与脚本已对齐', 'Data and script in sync')}
                </span>
                <button className="lineage-chip" onClick={() => onViewAnalysis(id)} title={t('打开统计分析详情', 'Open analysis details')}>
                  {a.name} · N={a.n}{a.pValue != null ? ` · P=${a.pValue.toPrecision(3)}` : ''}
                </button>
                {onViewTable && a.tableId && (
                  <button className="lineage-chip" onClick={() => onViewTable(a.tableId)} title={t('追溯来源项目数据表', 'Trace to the source table')}>
                    <Table2 size={12} />{t('来源表：', 'Source table: ')}{a.tableName || a.tableId} (v{a.sourceVersion})
                  </button>
                )}
                <button className="lineage-chip" onClick={() => setOpenTraceId(traceOpen ? null : id)}>
                  <Code2 size={12} />{traceOpen ? t('收起 R 脚本溯源', 'Hide R script trace') : t(`追溯 R 脚本 (#${(a.runId || id).slice(0, 6)})`, `Trace R script (#${(a.runId || id).slice(0, 6)})`)}
                </button>
              </div>
              <div className="lineage-actions">
                {needsAttention && (
                  <button className="button compact primary" disabled={!!syncingId || translating || conflict} onClick={() => void syncAnalysisToDoc(id)}>
                    {syncingId === id ? <LoaderCircle size={12} className="spin" /> : <RefreshCw size={12} />}
                    {a.stale ? t('重算并同步', 'Recalculate and sync') : t('同步文稿数值', 'Sync manuscript values')}
                  </button>
                )}
              </div>
            </div>

            {a.filterSummary && (
              <div className="lineage-criteria">
                {t('纳入条件快照：', 'Inclusion criteria snapshot: ')}{a.filterSummary}
                {snap && snap.runId !== (a.runId || id) && t(` ｜ 文稿原快照：N=${snap.n} (${snap.filterSummary || '旧条件'})`, ` | Manuscript snapshot: N=${snap.n} (${snap.filterSummary || 'previous criteria'})`)}
              </div>
            )}

            {a.chart && <img src={'/api' + scope + '/analyses/' + id + '/figure.svg?v=' + a.updated} alt={a.name} />}

            {traceOpen && (
              <div className="lineage-drawer">
                {snap && (
                  <div className="snapshot-diff-grid">
                    <div>
                      <b>{t('文稿上次记录快照', 'Snapshot last recorded in the manuscript')}</b>
                      <span>{t('样本量 N = ', 'Sample size N = ')}{snap.n} | {t('数据 v', 'Data v')}{snap.sourceVersion} | {t('快照 #', 'Snapshot #')}{snap.runId.slice(0, 6)}</span>
                      <small>{t('条件：', 'Criteria: ')}{snap.filterSummary || t('默认', 'Default')}</small>
                    </div>
                    <div>
                      <b>{t('当前最新队列与 R 结果', 'Current cohort and R result')}</b>
                      <span>{t('样本量 N = ', 'Sample size N = ')}{a.n} | {t('数据 v', 'Data v')}{a.sourceVersion} | {t('快照 #', 'Snapshot #')}{(a.runId || id).slice(0, 6)}</span>
                      <small>{t('条件：', 'Criteria: ')}{a.filterSummary || t('默认', 'Default')}</small>
                    </div>
                  </div>
                )}
                <div className="lineage-drawer-links">
                  <strong>{t('生成此图的精确 R 脚本与快照文件：', 'The exact R script and snapshot files behind this figure:')}</strong>
                  <a href={'/api' + scope + '/analyses/' + id + '/cohort.csv'}>{t('下载当时数据快照 (cohort.csv)', 'Download the data snapshot (cohort.csv)')}</a>
                  <a href={'/api' + scope + '/analyses/' + id + '/summary.csv'}>{t('下载统计结果表 (summary.csv)', 'Download the result table (summary.csv)')}</a>
                  <a href={'/api' + scope + '/analyses/' + id + '/analysis.R'}>{t('下载 R 脚本 (analysis.R)', 'Download the R script (analysis.R)')}</a>
                </div>
                {!!cols.length && (
                  <div className="sheet-scroll result-scroll">
                    <table className="result-table">
                      <thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
                      <tbody>{a.rows.map((r, idx) => <tr key={idx}>{cols.map(c => <td key={c}>{r[c] ?? ''}</td>)}</tr>)}</tbody>
                    </table>
                  </div>
                )}
                <pre className="script-preview">{a.code}</pre>
              </div>
            )}
          </section>
        );
      })}

      {orderedRefPapers.length > 0 && (
        <section className="manuscript-references">
          <h3>{t('参考文献', 'References')} ({citationStyle === 'author_year' ? 'Author-Year' : t('Vancouver 顺序编码', 'Vancouver numbered')} · {t(`共 ${orderedRefPapers.length} 篇`, `${orderedRefPapers.length} total`)})</h3>
          <ol className={citationStyle === 'author_year' ? 'author-year-list' : ''}>
            {orderedRefPapers.map((p, idx) => (
              <li key={p.id}>
                <span>
                  {citationStyle === 'author_year'
                    ? `${p.authors} (${p.year}). ${p.title}. ${p.journal}.${p.doi ? ' https://doi.org/' + p.doi : ''}`
                    : `[${idx + 1}] ${p.authors}. ${p.title}. ${p.journal}. ${p.year}.${p.doi ? ' doi:' + p.doi : ''}`}
                </span>
                <small className={'tier-chip ' + (p.evidenceTier === 'exploratory' ? 'exploratory' : 'in_use')}>
                  {p.evidenceTier === 'exploratory' ? t('在野探索', 'Exploratory') : t('在用标准', 'In-Use')}
                </small>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  ) : null;

  const hasSharedStage = Boolean(bilingualOpen && sharedLineageAndReferences);
  const chromeStateRef = useRef({
    collapsed: chromeCollapsed,
    peek: chromePeek,
    height: chromeHeightPx,
    citations,
    conflict,
    hasSharedStage
  });
  chromeStateRef.current = {
    collapsed: chromeCollapsed,
    peek: chromePeek,
    height: chromeHeightPx,
    citations,
    conflict,
    hasSharedStage
  };

  function hasFocusedControlInChrome(): boolean {
    const root = chromeRef.current;
    if (!root || typeof window === 'undefined') return false;
    const active = window.document.activeElement;
    if (!active || !root.contains(active)) return false;
    const tag = active.tagName;
    return tag === 'SELECT' || tag === 'INPUT' || tag === 'TEXTAREA';
  }

  function cancelPendingChromeReveal() {
    if (chromeRevealTimerRef.current !== undefined) {
      clearTimeout(chromeRevealTimerRef.current);
      chromeRevealTimerRef.current = undefined;
    }
  }

  function revealChromePeekNow() {
    cancelPendingChromeReveal();
    if (chromeStateRef.current.collapsed && !chromeStateRef.current.peek) {
      chromeEpochRef.current += 1;
      setChromePeek(true);
    }
  }

  function scheduleRevealChromePeek(delayMs = 170) {
    if (!chromeStateRef.current.collapsed || chromeStateRef.current.peek) return;
    if (chromeRevealTimerRef.current !== undefined) return;
    chromeRevealTimerRef.current = setTimeout(() => {
      chromeRevealTimerRef.current = undefined;
      if (chromeStateRef.current.collapsed && !chromeStateRef.current.peek) {
        chromeEpochRef.current += 1;
        setChromePeek(true);
      }
    }, delayMs);
  }

  useLayoutEffect(() => {
    const el = chromeRef.current;
    if (!el) return;
    const measureChrome = () => {
      const h = Math.round(el.offsetHeight);
      if (h > 0) {
        setChromeHeightPx(prev => (prev === h ? prev : h));
      }
    };
    measureChrome();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measureChrome) : null;
    ro?.observe(el);
    window.addEventListener('resize', measureChrome);
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', measureChrome);
    };
  }, [document.id, bilingualOpen, citations, conflict]);

  useEffect(() => {
    if (conflict) {
      cancelPendingChromeReveal();
      chromeEpochRef.current += 1;
      setChromeCollapsed(false);
      setChromePeek(false);
    }
  }, [conflict]);

  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const lastTopMap = new WeakMap<HTMLElement, number>();
    const runMap = new WeakMap<HTMLElement, { down: number; up: number; epoch: number }>();

    const onStageScrollCapture = (ev: Event) => {
      if (typeof window !== 'undefined') {
        if (window.innerWidth <= 760) return;
        if (window.matchMedia?.('(any-hover: none)').matches) return;
      }
      const target = ev.target;
      if (
        !(target instanceof HTMLElement) ||
        (target !== stageRef.current &&
          target !== primaryScrollerRef.current &&
          target !== companionScrollerRef.current)
      ) {
        return;
      }

      const curTop = target.scrollTop;
      const prevTop = lastTopMap.get(target) ?? curTop;
      lastTopMap.set(target, curTop);
      const dy = curTop - prevTop;
      if (Math.abs(dy) < 0.5) return;

      const curEpoch = chromeEpochRef.current;
      const rawRun = runMap.get(target);
      const prevRun = rawRun && rawRun.epoch === curEpoch ? rawRun : { down: 0, up: 0, epoch: curEpoch };
      const state = chromeStateRef.current;

      if (dy > 0) {
        const nextDown = prevRun.down + dy;
        runMap.set(target, { down: nextDown, up: 0, epoch: curEpoch });
        if (!state.collapsed) {
          if (Date.now() < chromeSpacerTransitionUntilRef.current) return;
          if (state.conflict || state.citations || chromeHoveredRef.current || hasFocusedControlInChrome()) return;
          const targetOverflow = target.scrollHeight - target.clientHeight;
          const stageOverflow = (stageRef.current?.scrollHeight ?? 0) - (stageRef.current?.clientHeight ?? 0);
          if (targetOverflow <= 72 && stageOverflow <= 72) return;
          if (curTop >= 56 && nextDown >= 48) {
            cancelPendingChromeReveal();
            chromeEpochRef.current += 1;
            chromeSpacerTransitionUntilRef.current = Date.now() + 560;
            setChromeCollapsed(true);
            setChromePeek(false);
          }
        } else if (state.peek && nextDown >= 48 && !state.conflict) {
          const active = typeof window !== 'undefined' ? window.document.activeElement : null;
          const editingTitleInput = active instanceof HTMLInputElement && active.type === 'text' && Boolean(chromeRef.current?.contains(active));
          if (!editingTitleInput) {
            if (active instanceof HTMLSelectElement && chromeRef.current?.contains(active)) {
              active.blur();
            }
            if (state.citations) {
              setCitations(false);
            }
            cancelPendingChromeReveal();
            chromeHoveredRef.current = false;
            chromeEpochRef.current += 1;
            setChromePeek(false);
          }
        }
      } else {
        const nextUp = prevRun.up + (-dy);
        runMap.set(target, { down: 0, up: nextUp, epoch: curEpoch });
        if (state.collapsed) {
          if (Date.now() < chromeSpacerTransitionUntilRef.current) return;
          const stageTop = stageRef.current?.scrollTop ?? 0;
          const priTop = primaryScrollerRef.current?.scrollTop ?? 0;
          const secTop = companionScrollerRef.current?.scrollTop ?? 0;
          if (stageTop <= 10 && priTop <= 10 && secTop <= 10 && (nextUp >= 12 || curTop <= 2)) {
            cancelPendingChromeReveal();
            chromeEpochRef.current += 1;
            chromeSpacerTransitionUntilRef.current = Date.now() + 560;
            setChromeCollapsed(false);
            setChromePeek(false);
          }
        }
      }
    };

    const onStageWheel = (ev: WheelEvent) => {
      if (!chromeStateRef.current.collapsed) return;
      if (Date.now() < chromeSpacerTransitionUntilRef.current) return;
      if (ev.deltaY < -12) {
        const stageTop = stageRef.current?.scrollTop ?? 0;
        const priTop = primaryScrollerRef.current?.scrollTop ?? 0;
        const secTop = companionScrollerRef.current?.scrollTop ?? 0;
        if (stageTop <= 10 && priTop <= 10 && secTop <= 10) {
          cancelPendingChromeReveal();
          chromeEpochRef.current += 1;
          chromeSpacerTransitionUntilRef.current = Date.now() + 560;
          setChromeCollapsed(false);
          setChromePeek(false);
        }
      }
    };

    stageEl.addEventListener('scroll', onStageScrollCapture, { capture: true, passive: true });
    stageEl.addEventListener('wheel', onStageWheel, { passive: true });
    return () => {
      stageEl.removeEventListener('scroll', onStageScrollCapture, { capture: true });
      stageEl.removeEventListener('wheel', onStageWheel);
    };
  }, [document.id]);

  const initialCreatedAt = gitInfo?.commits?.length ? gitInfo.commits[gitInfo.commits.length - 1]?.created : undefined;
  const effectiveUpdatedAt = lastSavedAt || gitInfo?.commits?.[0]?.created;
  const docTimeTooltip = formatTimeTooltip({ updated: effectiveUpdatedAt, created: initialCreatedAt }, lang);
  const docUpdatedText = formatUpdatedLabel(effectiveUpdatedAt, lang);
  const canSwap = Boolean(secondaryDraft.trim()) || !primaryBodyMd.trim();
  const primaryBlockCount = useMemo(
    () => (primaryBodyMd.trim() ? parseRawMarkdownNodes(primaryBodyMd).length : 0),
    [primaryBodyMd]
  );
  const secondaryBlockCount = useMemo(
    () => (secondaryDraft.trim() ? parseRawMarkdownNodes(secondaryDraft).length : 0),
    [secondaryDraft]
  );

  const chromeMeasured = chromeHeightPx > 0;

  return (
    <div
      ref={panelRef}
      className={
        'document-panel' +
        (chromeMeasured ? ' has-measured-chrome' : '') +
        (chromeCollapsed ? ' is-chrome-collapsed' : '') +
        (chromeCollapsed && chromePeek ? ' is-chrome-peek' : '')
      }
      onMouseMove={e => {
        if (!chromeStateRef.current.collapsed || chromeStateRef.current.peek) return;
        if (e.buttons !== 0) {
          cancelPendingChromeReveal();
          return;
        }
        const panelTop = panelRef.current?.getBoundingClientRect().top ?? 0;
        const offsetFromTop = e.clientY - panelTop;
        const triggerBand = 16;
        if (offsetFromTop <= triggerBand) {
          scheduleRevealChromePeek(170);
        } else if (offsetFromTop > triggerBand + 8) {
          cancelPendingChromeReveal();
        }
      }}
      onMouseLeave={() => {
        cancelPendingChromeReveal();
      }}
    >
      <div
        className="doc-chrome-spacer"
        style={chromeMeasured ? { height: `${chromeCollapsed ? 0 : chromeHeightPx}px` } : undefined}
        aria-hidden="true"
      />
      {chromeCollapsed && !chromePeek && (
        <div
          className="doc-chrome-top-sensor"
          aria-hidden="true"
          onMouseEnter={e => {
            if (e.buttons === 0) scheduleRevealChromePeek(170);
          }}
          onMouseMove={e => {
            if (e.buttons === 0) scheduleRevealChromePeek(170);
          }}
          onMouseLeave={() => {
            cancelPendingChromeReveal();
          }}
        >
          <span className="doc-chrome-peek-pill" />
        </div>
      )}
      <div
        ref={chromeRef}
        className="doc-top-chrome"
        onMouseEnter={() => {
          chromeHoveredRef.current = true;
        }}
        onMouseLeave={() => {
          chromeHoveredRef.current = false;
        }}
        onFocusCapture={() => {
          if (chromeStateRef.current.collapsed && !chromeStateRef.current.peek) {
            revealChromePeekNow();
          }
        }}
      >
      <div className="panel-heading">
        <div>
          <div className="eyebrow eyebrow-with-meta">
            <span>
              {t('原生研究文稿 (.csmd) · 1:1 主副双语 · Git 与图表血缘', 'Native Research Manuscript (.csmd) · 1:1 Primary & Secondary · Git & Lineage')}
              {document.sourceFileTitle ? ` · ${t(`源自 ${document.sourceFileTitle}`, `From ${document.sourceFileTitle}`)}` : ''}
            </span>
            {document.relPath && (
              <code className="explicit-path-pill" title={t('项目显式存储路径（可在左侧目录右键打开所在文件夹）', 'Explicit project storage path (right-click in directory to open containing folder)')}>
                {document.relPath}
              </code>
            )}
            {docUpdatedText && (
              <time className="meta-timestamp" dateTime={effectiveUpdatedAt} title={docTimeTooltip || undefined}>
                <Clock size={11} />
                <span>{docUpdatedText}</span>
              </time>
            )}
          </div>
          <InlineEditableTitle
            value={document.title}
            hint={t('慢速双击可重命名', 'Slow double-click to rename')}
            preserveExtension={false}
            onRename={onRename}
          />
        </div>
        <div className="heading-actions">
          {bilingualOpen && (
            <button
              type="button"
              className="button"
              disabled={translating || !!syncingId || conflict || !canSwap}
              title={!canSwap
                ? t('副文稿尚无内容，请先点击下方「主文稿 → 副文稿」翻译生成或输入内容后再调换', 'Generate or write the Secondary manuscript first before swapping')
                : t('一键调换主文稿与副文稿的正文，并自动对调主副文稿语言', 'Swap Primary and Secondary manuscripts along with their languages')}
              onClick={() => void runBilingualSync('swap_primary_secondary')}
            >
              {translating && translatingDir === 'swap_primary_secondary'
                ? <LoaderCircle size={14} className="spin" />
                : <ArrowLeftRight size={14} />}
              <span>{t('调换主副', 'Swap')}</span>
            </button>
          )}
          <button
            type="button"
            className={'button ' + (bilingualOpen ? 'primary' : '')}
            aria-pressed={bilingualOpen}
            disabled={translating || !!syncingId}
            title={bilingualOpen
              ? t('收起右侧副文稿，仅显示主文稿（副文稿内容保留）', 'Hide the Secondary manuscript pane (Secondary content is preserved)')
              : t('开启主文稿与副文稿 1:1 同格式（标题、段落、三线表完全对齐）并排对照与互译', 'Open 1:1 side-by-side Primary & Secondary manuscript view')}
            onClick={() => void toggleBilingualStudio()}
          >
            <Languages size={14} />
            <span>{bilingualOpen ? t('收起副文稿', 'Hide Secondary') : t('1:1 双语对照', '1:1 Bilingual')}</span>
          </button>
          <button
            type="button"
            className="button git-doc-btn"
            title={t('查看文稿 Git 分支、提交历史、行级差异与回滚', 'Git history, line diff & rollback')}
            disabled={translating || !!syncingId}
            onClick={() => void saveRef.current().then(saved => { if (saved) setGitOpen(true); })}
          >
            <GitBranch size={14} />
            <span>{gitInfo ? `${gitInfo.activeBranch} #${gitInfo.headShortSha}` : 'Git'}</span>
          </button>
          <button
            type="button"
            className="button"
            disabled={exporting || translating}
            title={t('自选导出主文稿或副文稿，可导出到下载目录和/或当前项目组', 'Choose Primary or Secondary manuscript to export to Downloads and/or Project')}
            onClick={openExportDialog}
          >
            {exporting ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
            <span>{t('导出', 'Export')}</span>
          </button>
        </div>
      </div>

      <div className="editor-toolbar">
        <div className="toolbar-group">
          <button disabled={primaryToolbarLocked} title={t('加粗', 'Bold')} aria-label={t('加粗', 'Bold')} className={activeFormatEditor?.isActive('bold') ? 'active' : ''} onClick={() => activeFormatEditor?.chain().focus().toggleBold().run()}><Bold size={16} /></button>
          <button disabled={primaryToolbarLocked} title={t('斜体', 'Italic')} aria-label={t('斜体', 'Italic')} className={activeFormatEditor?.isActive('italic') ? 'active' : ''} onClick={() => activeFormatEditor?.chain().focus().toggleItalic().run()}><Italic size={16} /></button>
          <button disabled={primaryToolbarLocked} title={t('二级标题', 'Heading 2')} aria-label={t('二级标题', 'Heading 2')} className={activeFormatEditor?.isActive('heading', { level: 2 }) ? 'active' : ''} onClick={() => activeFormatEditor?.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={18} /></button>
          <button disabled={primaryToolbarLocked} title={t('列表', 'List')} aria-label={t('列表', 'List')} className={activeFormatEditor?.isActive('bulletList') ? 'active' : ''} onClick={() => activeFormatEditor?.chain().focus().toggleBulletList().run()}><List size={18} /></button>
        </div>
        <button className="text-button" disabled={primaryToolbarLocked} onClick={() => setCitations(!citations)}><BookOpen size={15} />{t('插入引文', 'Insert Citation')}</button>
        {hasTable && (
          <button className="text-button" disabled={extractingTable || translating} onClick={() => void extractTableToProject()}>
            {extractingTable ? <LoaderCircle size={14} className="spin" /> : <Table2 size={15} />}
            {t('表格落入数据库', 'Extract Table to DB')}
          </button>
        )}
        <button
          type="button"
          className={'text-button prose-verify-trigger ' + (proseVerifyResult?.verdict === 'MISMATCH_FOUND' ? 'has-issue' : proseVerifyResult?.verdict === 'CONSISTENT' ? 'is-ok' : '')}
          disabled={verifyingProse || translating || !!syncingId}
          title={t('使用 LLM + R 4.6.2 血缘结构真值交叉核验上半部分人工撰写正文与手写表格数值', 'Cross-verify manual prose and manual tables against R 4.6.2 statistical lineage using LLM')}
          onClick={() => void runProseLineageVerification()}
        >
          {verifyingProse ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={15} />}
          {verifyingProse ? t('AI 核验中…', 'AI Verifying…') : t('AI 血缘核验正文', 'AI Verify Prose')}
        </button>
        <select
          className="citation-style-select"
          aria-label={t('引文参考文献格式', 'Citation style')}
          disabled={translating}
          value={citationStyle}
          onChange={e => void changeCitationStyle(e.target.value as 'vancouver' | 'author_year')}
        >
          <option value="vancouver">Vancouver [1]</option>
          <option value="author_year">Author-Year</option>
        </select>
        <span className="save-state" title={docTimeTooltip || undefined}>
          <Check size={13} />
          {saving
            ? t('保存中…', 'Saving…')
            : dirty
              ? t('未保存', 'Unsaved')
              : `${t('已保存', 'Saved')} · v${baseVersion.current}${effectiveUpdatedAt ? ` · ${formatCompactTime(effectiveUpdatedAt, lang)}` : ''}`}
        </span>
      </div>

      {conflict && (
        <div className="notice warning">
          <span>{t('文稿有新的修改。请复制本地草稿，再载入最新版本。', 'The manuscript has changed. Copy your local draft before loading the latest version.')}</span>
          <button onClick={() => {
            const local = [bodyDirty.current ? editor?.getText() : '', draftDirty.current ? secondaryDraft : ''].filter(Boolean);
            void navigator.clipboard.writeText(local.join('\n\n'));
          }}><Copy size={14} />{t('复制本地草稿', 'Copy local draft')}</button>
          <button onClick={() => {
            const nextNorm = normalizeDocContent(document.content);
            editor?.commands.setContent(nextNorm, { emitUpdate: false });
            latestContent.current = nextNorm;
            const nextPrimaryMd = docJsonToMarkdown(nextNorm);
            setPrimaryBodyMd(nextPrimaryMd);
            baseVersion.current = document.version;
            replaceBilingual(document.bilingual ?? null, nextPrimaryMd);
            bodyDirty.current = false;
            draftDirty.current = false;
            conflicted.current = false;
            setDirty(false);
            setConflict(false);
          }}><RotateCcw size={14} />{t('载入最新', 'Load latest')}</button>
        </div>
      )}

      {citations && (
        <div className="citation-picker">
          {papers.map(p => (
            <button key={p.id} onClick={() => void cite(p)}>
              <span>{p.title}</span>
              <small>{p.authors} · {p.year} · {p.journal}</small>
            </button>
          ))}
          {!papers.length && <p>{t('当前项目文献库暂无文献，请先在「文献库」关联或检索文献。', 'This project has no references yet. Link or search references in the Literature library first.')}</p>}
        </div>
      )}

      {bilingualOpen && (() => {
        const toSecondaryAction = shortTranslateAction(secondaryLang, t);
        const toPrimaryAction = shortTranslateAction(primaryLang, t);
        const defaultPairedSecondary = defaultSecondaryLanguageFor(primaryLang);
        const streamDetailZh = streamProgress
          ? `${streamProgress.completedBlocks}/${streamProgress.totalBlocks} 段${streamProgress.cachedBlocks > 0 ? `，缓存复用 ${streamProgress.cachedBlocks} 段` : ''}`
          : '';
        const streamDetailEn = streamProgress
          ? `${streamProgress.completedBlocks}/${streamProgress.totalBlocks} blocks${streamProgress.cachedBlocks > 0 ? `, ${streamProgress.cachedBlocks} cached` : ''}`
          : '';
        const statusHintText = translating
          ? t(
              `${liveAutoSyncing ? '实时增量同步' : '实时流式翻译'}${streamDetailZh ? ` (${streamDetailZh})` : ''}${translateElapsedSec > 0 ? ` · ${translateElapsedSec}s` : ''}…`,
              `${liveAutoSyncing ? 'Live sync' : 'Streaming 1:1'}${streamDetailEn ? ` (${streamDetailEn})` : ''}${translateElapsedSec > 0 ? ` · ${translateElapsedSec}s` : ''}…`
            )
          : !canTranslate ? t('请先连接模型', 'Connect model first')
            : translationFailed
              ? (translationErrorMsg ? `${t('同步未成功：', 'Sync failed: ')}${translationErrorMsg}` : t('同步未成功，原稿已保留', 'Sync failed; drafts preserved'))
              : !secondaryDraft.trim() && primaryBodyMd.trim()
                ? t(`点右侧「主 → 副」生成副稿`, `Click "Pri → Sec" to translate`)
                : normBilingual?.needsSync ? t('有新修改，可按需同步', 'Edits pending sync')
                  : normBilingual?.lastSyncedAt
                    ? t(`已 1:1 对齐 (${formatCompactTime(normBilingual.lastSyncedAt, lang)})`, `1:1 synced (${formatCompactTime(normBilingual.lastSyncedAt, lang)})`)
                    : t('主副均支持直接编辑与导出', 'Both editable & exportable');
        const engineTagZh = translationModelLabel
          ? ` · ${usingDedicatedTranslation ? '独立快译模型' : '当前模型'}：${translationModelLabel}`
          : '';
        const engineTagEn = translationModelLabel
          ? ` · ${usingDedicatedTranslation ? 'Dedicated fast model' : 'Model'}: ${translationModelLabel}`
          : '';
        return (
          <div className="bilingual-control-bar">
            <Languages size={14} className="bilingual-bar-icon" />
            <label className="git-inline-label" title={t('主文稿语言', 'Primary manuscript language')}>
              {t('主', 'Pri')}
              <select
                aria-label={t('主文稿语言', 'Primary manuscript language')}
                value={primaryLangPref}
                disabled={translating}
                onChange={e => {
                  const nextPref = e.target.value;
                  const nextPri = nextPref === 'auto' ? detectedPrimaryLang : nextPref;
                  const resetSecToAuto = secondaryLangPref === 'auto' || secondaryLang === nextPri;
                  const nextSecPref = resetSecToAuto ? 'auto' : secondaryLangPref;
                  const nextSec = nextSecPref === 'auto' ? defaultSecondaryLanguageFor(nextPri) : nextSecPref;
                  editDraft({
                    primaryLangPref: nextPref,
                    primaryLang: nextPri,
                    secondaryLangPref: nextSecPref,
                    secondaryLang: nextSec
                  });
                }}
              >
                <option value="auto">
                  {t(`默认(${shortLangName(detectedPrimaryLang, t)})`, `Auto (${shortLangCode(detectedPrimaryLang)})`)}
                </option>
                <option value="zh-CN">{t('中文', 'Chinese')}</option>
                <option value="en-US">{t('英文', 'English')}</option>
                <option value="ja-JP">日本語</option>
                <option value="ko-KR">한국어</option>
                <option value="de-DE">Deutsch</option>
                <option value="fr-FR">Français</option>
                <option value="es-ES">Español</option>
              </select>
            </label>
            <label className="git-inline-label" title={t('副文稿语言', 'Secondary manuscript language')}>
              {t('副', 'Sec')}
              <select
                aria-label={t('副文稿语言', 'Secondary manuscript language')}
                value={secondaryLangPref}
                disabled={translating}
                onChange={e => {
                  const nextSecPref = e.target.value;
                  const nextSec = nextSecPref === 'auto' ? defaultSecondaryLanguageFor(primaryLang) : nextSecPref;
                  editDraft({
                    secondaryLangPref: nextSecPref,
                    secondaryLang: nextSec
                  });
                }}
              >
                <option value="auto">
                  {t(`默认(${shortLangName(defaultPairedSecondary, t)})`, `Auto (${shortLangCode(defaultPairedSecondary)})`)}
                </option>
                <option value="zh-CN">{t('中文', 'Chinese')}</option>
                <option value="en-US">{t('英文', 'English')}</option>
                <option value="ja-JP">日本語</option>
                <option value="ko-KR">한국어</option>
                <option value="de-DE">Deutsch</option>
                <option value="fr-FR">Français</option>
                <option value="es-ES">Español</option>
              </select>
            </label>
            <label className="git-inline-label" title={t('目标学术期刊语体', 'Target academic journal style')}>
              {t('语体', 'Style')}
              <select aria-label={t('目标学术期刊语体', 'Target academic journal style')} value={journalStyle} disabled={translating} onChange={e => editDraft({ journalStyle: e.target.value as typeof journalStyle })}>
                <option value="nature">Nature / npj</option>
                <option value="nejm">NEJM / Lancet</option>
                <option value="clinical">{t('临床报告', 'Clinical')}</option>
              </select>
            </label>
            <label className="bilingual-autosync" title={t('开启后编辑左栏主文稿停笔约 0.9s 即自动按段落哈希增量同步至副文稿（未改动段落 0ms 复用缓存，不锁定主文稿输入）', 'Automatically sync modified blocks from Primary → Secondary ~0.9s after typing pauses (unchanged blocks reuse cache in 0ms without locking the editor)')}>
              <input
                type="checkbox"
                checked={Boolean(normBilingual?.autoSync)}
                disabled={(translating && !liveAutoSyncing) || !canTranslate}
                onChange={e => editDraft({ autoSync: e.target.checked })}
              />
              {t('自动同步', 'Auto-sync')}
            </label>
            <label
              className="bilingual-autosync bilingual-reading-assist-toggle"
              title={t(
                '阅读辅助：单击/移动光标或鼠标悬停时 1:1 联动高亮双栏对应句与单元格；点击当前段落右上角「⇄ 对侧跳至此处」可使对面对应句平滑对齐到同一视线高度（Alt + 单击可跨栏跳转光标）',
                'Reading assist: click/move cursor or hover to highlight paired sentences & cells; click "⇄ Align peer" on your active block to glide the opposite pane’s counterpart right next to it (Alt+Click jumps cursor across)'
              )}
            >
              <input
                type="checkbox"
                checked={readingAssist}
                onChange={e => toggleReadingAssist(e.target.checked)}
              />
              {t('阅读辅助', 'Read assist')}
            </label>
            <small className="bilingual-status-hint" role="status" title={statusHintText}>
              {statusHintText}
            </small>
            <div className="bilingual-actions">
              <button
                type="button"
                className="button compact"
                disabled={translating || !!syncingId || !canTranslate || conflict || !secondaryDraft.trim()}
                title={t(`将右栏副文稿 1:1 反向翻译同步回左栏主文稿（${toPrimaryAction}）${engineTagZh}`, `Translate Secondary back into Primary (${toPrimaryAction})${engineTagEn}`)}
                onClick={() => void runBilingualSync('secondary_to_primary')}
              >
                {translating && translatingDir === 'secondary_to_primary' ? <LoaderCircle size={13} className="spin" /> : null}
                {t(`副 → 主（${toPrimaryAction}）`, `Sec → Pri (${shortLangCode(primaryLang)})`)}
              </button>
              <button
                type="button"
                className="button primary compact"
                disabled={translating || !!syncingId || !canTranslate || conflict || !primaryBodyMd.trim()}
                title={t(`将左栏主文稿 1:1 翻译生成右栏副文稿（${toSecondaryAction}）${engineTagZh}`, `Translate Primary into Secondary (${toSecondaryAction})${engineTagEn}`)}
                onClick={() => void runBilingualSync('primary_to_secondary')}
              >
                {translating && translatingDir === 'primary_to_secondary'
                  ? <LoaderCircle size={13} className="spin" />
                  : <Languages size={13} />}
                {t(`主 → 副（${toSecondaryAction}）`, `Pri → Sec (${shortLangCode(secondaryLang)})`)}
              </button>
            </div>
          </div>
        );
      })()}
      </div>

      <div className="paper-viewport">
        <div
          ref={stageRef}
          className={
            'paper-stage' +
            (bilingualOpen ? ' bilingual-split-stage' : '') +
            (bilingualOpen && sharedLineageAndReferences ? ' has-shared-stage' : '')
          }
        >
        {(() => {
          const sharedSectionTitle =
            linkedItems.length > 0 && orderedRefPapers.length > 0
              ? t(
                  `共享图表与参考文献（${linkedItems.length} 项统计图表 · ${orderedRefPapers.length} 篇文献）`,
                  `Shared Figures & References (${linkedItems.length} figures · ${orderedRefPapers.length} references)`
                )
              : linkedItems.length > 0
                ? t(
                    `共享统计图表与血缘（${linkedItems.length} 项）`,
                    `Shared Statistical Figures & Lineage (${linkedItems.length})`
                  )
                : t(
                    `共享参考文献（${orderedRefPapers.length} 篇）`,
                    `Shared References (${orderedRefPapers.length})`
                  );
          const primarySheetEl = (
            <div
              className={'paper-sheet ' + (hasTable ? 'has-table ' : '') + (bilingualOpen && activePane === 'primary' ? 'is-focused-pane' : '')}
              style={bilingualOpen && primaryLeadPx > 0 ? { marginTop: `${primaryLeadPx}px` } : undefined}
              aria-label={bilingualOpen ? t('左栏主文稿', 'Left Primary Manuscript') : undefined}
            >
              {bilingualOpen && (
                <div className="bilingual-sheet-head">
                  <strong>{displayLangTitle(primaryLang, t)}</strong>
                  <span className="bilingual-sheet-badge primary">{t('主文稿', 'Primary Manuscript')}</span>
                </div>
              )}
              {bilingualOpen && translating && translatingDir === 'secondary_to_primary' && (
                <div className="notice" role="status" style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <LoaderCircle size={15} className="spin" />
                  <span>
                    {t(
                      `AI 正在将副文稿 1:1 逐段译入主文稿（${secondaryBlockCount > 0 ? `共 ${secondaryBlockCount} 个段落/块，` : ''}${translateElapsedSec > 0 ? `已用 ${translateElapsedSec}s，` : ''}耗时视篇幅与模型速度而定）…`,
                      `AI is translating Secondary → Primary 1:1 (${secondaryBlockCount > 0 ? `${secondaryBlockCount} blocks, ` : ''}${translateElapsedSec > 0 ? `${translateElapsedSec}s elapsed; ` : ''}duration varies by length & model)…`
                    )}
                  </span>
                </div>
              )}

              {proseVerifyResult && (
                <aside
                  className={'prose-verify-card verdict-' + proseVerifyResult.verdict.toLowerCase()}
                  aria-label={t('AI 正文血缘核验报告', 'AI Prose Lineage Verification Report')}
                >
                  <div className="prose-verify-head">
                    <div className="prose-verify-badges">
                      <span className="prose-verify-verdict">
                        {proseVerifyResult.verdict === 'CONSISTENT' ? <ShieldCheck size={14} /> : <AlertTriangle size={14} />}
                        {proseVerifyResult.verdict === 'CONSISTENT'
                          ? t('血缘核验通过 · 正文与 R 统计真值一致', 'Lineage Verified · Prose matches R ground truth')
                          : proseVerifyResult.verdict === 'MISMATCH_FOUND'
                            ? t('检出自由正文/手写表数值漂移', 'Manual Prose / Table Drift Detected')
                            : proseVerifyResult.verdict === 'STALE_LINEAGE'
                              ? t('关联统计快照待同步', 'Linked Statistical Snapshot Needs Sync')
                              : t('尚未关联 R 统计血缘', 'No Linked R Statistical Lineage')}
                      </span>
                      <span className="prose-verify-mode-pill">
                        {proseVerifyResult.mode === 'llm_plus_lineage'
                          ? t(`LLM + R 血缘结构 (${proseVerifyResult.model || 'LLM'})`, `LLM + R Lineage (${proseVerifyResult.model || 'LLM'})`)
                          : t('确定性 R 血缘数值扫描', 'Deterministic R Lineage Scan')}
                      </span>
                      {proseVerifyResult.privacyProtected && (
                        <span className="prose-verify-mode-pill privacy">
                          {t('PHI 已本机脱敏', 'PHI Screened Locally')}
                        </span>
                      )}
                      {proseVerifyEditedSince && (
                        <span className="prose-verify-mode-pill edited">
                          {t('正文已修改', 'Edited since check')}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      className="prose-verify-close"
                      aria-label={t('关闭核验卡片', 'Dismiss verification card')}
                      onClick={() => setProseVerifyResult(null)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <p className="prose-verify-summary">{proseVerifyResult.summary}</p>
                  {proseVerifyResult.issues.length > 0 && (
                    <ul className="prose-verify-issues">
                      {proseVerifyResult.issues.map((iss, idx) => (
                        <li key={idx} className={'severity-' + iss.severity}>
                          <div className="issue-row-top">
                            <span className={'issue-sev-pill ' + iss.severity}>
                              {iss.severity === 'error'
                                ? t('数值不一致', 'Mismatch')
                                : iss.severity === 'warning'
                                  ? t('待核对', 'Warning')
                                  : t('提示', 'Info')}
                            </span>
                            {iss.proseQuote && (
                              <span className="issue-quote">
                                <b>{t('正文摘录：', 'Prose: ')}</b>{iss.proseQuote}
                              </span>
                            )}
                          </div>
                          {iss.lineageTruth && (
                            <div className="issue-truth">
                              <b>{t('R 血缘真值：', 'R Lineage Truth: ')}</b>{iss.lineageTruth}
                            </div>
                          )}
                          {iss.suggestion && (
                            <div className="issue-fix">
                              <b>{t('修订建议：', 'Suggestion: ')}</b>{iss.suggestion}
                            </div>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  <small className="prose-verify-export-note">
                    {t('注：此核验卡片与下方虚线边界仅在编辑器内显示，导出 Word / Markdown / HTML / PPTX 时自动剔除。', 'Note: This verification card and the dashed zone boundaries below are editor-only and excluded from all exports.')}
                  </small>
                </aside>
              )}

              <EditorZoneCanvas
                editor={editor}
                linkedNames={linkedNames}
                layoutDepsKey={`primary:${bilingualOpen}:${document.version}:${assistActive}`}
                tagLabel={autoAnchorTagLabel}
                cursorAssist={
                  assistActive && cursorPair
                    ? {
                        target: cursorPair.primary,
                        role: cursorPair.sourceSide === 'primary' ? 'self' : 'peer'
                      }
                    : null
                }
                hoverAssist={
                  assistActive && hoverPair
                    ? {
                        target: hoverPair.primary,
                        role: hoverPair.sourceSide === 'primary' ? 'hover-self' : 'hover-peer'
                      }
                    : null
                }
                peerArrived={alignedFlashSide === 'primary'}
                useFallbackRects={!nativeCssHighlight}
                alignLabel={
                  alignedFlashSide === 'companion'
                    ? t('✓ 对侧已对齐', '✓ Aligned')
                    : t('⇄ 对侧跳至此处', '⇄ Align peer')
                }
                alignHint={t('使右栏副文稿对应的段落/句子平滑跳转对齐到当前段落同一高度', 'Glide the opposite pane’s paired sentence to align horizontally with this block')}
                onAlignPeerHere={() => alignOppositePaneToClickedBlock('primary')}
                blockSyncState={
                  !canTranslate || !cursorPair || cursorPair.sourceSide !== 'primary'
                    ? 'hidden'
                    : blockSyncing?.side === 'primary' && blockSyncing.topIdx === cursorPair.primary.topIdx
                      ? 'running'
                      : blockSyncedFlash?.side === 'primary' && blockSyncedFlash.topIdx === cursorPair.primary.topIdx
                        ? 'done'
                        : dirtyPrimaryBlocks.has(cursorPair.primary.topIdx)
                          ? 'dirty'
                          : 'hidden'
                }
                blockSyncLabel={
                  blockSyncing?.side === 'primary'
                    ? t('正在译此段…', 'Syncing…')
                    : blockSyncedFlash?.side === 'primary'
                      ? t('✓ 此段已更新', '✓ Block synced')
                      : t('仅更正对侧此段', 'Sync block')
                }
                blockSyncHint={t('仅将当前修改过的段落发送给模型重译并原地更新右栏对应段落，不影响其他段落', 'Translate only this modified block and update its counterpart in Secondary without touching other blocks')}
                onSyncThisBlock={() => void runSingleBlockSync('primary')}
                onHoverCoords={assistActive ? (x, y) => handlePaneHoverCoords('primary', x, y) : undefined}
                onHoverLeave={assistActive ? handlePaneHoverLeave : undefined}
                onAltClickCoords={assistActive ? (x, y) => handlePaneAltClick('primary', x, y) : undefined}
              />

              {!bilingualOpen && sharedLineageAndReferences}
            </div>
          );

          if (!bilingualOpen) return primarySheetEl;

          return (
            <>
              <div ref={primaryScrollerRef} className="bilingual-pane-scroller is-primary-scroller">
                {primarySheetEl}
              </div>

              <div ref={companionScrollerRef} className="bilingual-pane-scroller is-companion-scroller">
                <div
                  className={'paper-sheet bilingual-mirror-sheet ' + (hasTable ? 'has-table ' : '') + (activePane === 'companion' ? 'is-focused-pane' : '')}
                  style={companionLeadPx > 0 ? { marginTop: `${companionLeadPx}px` } : undefined}
                  aria-label={t('右栏副文稿', 'Right Secondary Manuscript')}
                >
                  <div className="bilingual-sheet-head">
                    <strong>{displayLangTitle(secondaryLang, t)}</strong>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      {translating && translatingDir === 'primary_to_secondary' && Boolean(secondaryDraft.trim()) && (
                        <small style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--green)' }}>
                          <LoaderCircle size={12} className="spin" />
                          {streamProgress
                            ? t(
                                `增量同步 ${streamProgress.completedBlocks}/${streamProgress.totalBlocks} 段${streamProgress.cachedBlocks > 0 ? `（复用 ${streamProgress.cachedBlocks}）` : ''}`,
                                `Syncing ${streamProgress.completedBlocks}/${streamProgress.totalBlocks}`
                              )
                            : t('增量同步中…', 'Syncing…')}
                        </small>
                      )}
                      <span className="bilingual-sheet-badge">{t('副文稿', 'Secondary Manuscript')}</span>
                    </span>
                  </div>
                  {translating && translatingDir === 'primary_to_secondary' && !secondaryDraft.trim() && (
                    <div className="notice" role="status" style={{ marginBottom: 12, display: 'flex', alignItems: 'center', gap: 8 }}>
                      <LoaderCircle size={15} className="spin" />
                      <span>
                        {t(
                          `AI 正在将左栏主文稿 1:1 流式译入副文稿（${streamProgress ? `已上屏 ${streamProgress.completedBlocks} / ${streamProgress.totalBlocks} 段，` : primaryBlockCount > 0 ? `共 ${primaryBlockCount} 个段落/块，` : ''}${translateElapsedSec > 0 ? `已用 ${translateElapsedSec}s，` : ''}首段译完即刻显现）…`,
                          `AI is streaming Primary → Secondary 1:1 (${streamProgress ? `${streamProgress.completedBlocks} / ${streamProgress.totalBlocks} blocks rendered, ` : primaryBlockCount > 0 ? `${primaryBlockCount} blocks, ` : ''}${translateElapsedSec > 0 ? `${translateElapsedSec}s elapsed; ` : ''}paragraphs appear progressively)…`
                        )}
                      </span>
                    </div>
                  )}
                  {!translating && !secondaryDraft.trim() && activePane !== 'companion' && (
                    <p className="quiet-hint" style={{ margin: '0 0 10px', fontSize: 12.5 }}>
                      {t(
                        `当前副文稿为空：可点击上方「主 → 副（${shortTranslateAction(secondaryLang, t)}）」一键生成，也可直接在此处输入编写。`,
                        `Secondary manuscript is empty: click "Pri → Sec (${shortLangCode(secondaryLang)})" above to generate, or type directly here.`
                      )}
                    </p>
                  )}
                  <EditorZoneCanvas
                    editor={companionEditor}
                    linkedNames={linkedNames}
                    layoutDepsKey={`secondary:${bilingualOpen}:${secondaryDraft.length}:${assistActive}`}
                    tagLabel={autoAnchorTagLabel}
                    cursorAssist={
                      assistActive && cursorPair
                        ? {
                            target: cursorPair.companion,
                            role: cursorPair.sourceSide === 'companion' ? 'self' : 'peer'
                          }
                        : null
                    }
                    hoverAssist={
                      assistActive && hoverPair
                        ? {
                            target: hoverPair.companion,
                            role: hoverPair.sourceSide === 'companion' ? 'hover-self' : 'hover-peer'
                          }
                        : null
                    }
                    peerArrived={alignedFlashSide === 'companion'}
                    useFallbackRects={!nativeCssHighlight}
                    alignLabel={
                      alignedFlashSide === 'primary'
                        ? t('✓ 对侧已对齐', '✓ Aligned')
                        : t('⇄ 对侧跳至此处', '⇄ Align peer')
                    }
                    alignHint={t('使左栏主文稿对应的段落/句子平滑跳转对齐到当前段落同一高度', 'Glide the opposite pane’s paired sentence to align horizontally with this block')}
                    onAlignPeerHere={() => alignOppositePaneToClickedBlock('companion')}
                    blockSyncState={
                      !canTranslate || !cursorPair || cursorPair.sourceSide !== 'companion'
                        ? 'hidden'
                        : blockSyncing?.side === 'companion' && blockSyncing.topIdx === cursorPair.companion.topIdx
                          ? 'running'
                          : blockSyncedFlash?.side === 'companion' && blockSyncedFlash.topIdx === cursorPair.companion.topIdx
                            ? 'done'
                            : dirtyCompanionBlocks.has(cursorPair.companion.topIdx)
                              ? 'dirty'
                              : 'hidden'
                    }
                    blockSyncLabel={
                      blockSyncing?.side === 'companion'
                        ? t('正在译此段…', 'Syncing…')
                        : blockSyncedFlash?.side === 'companion'
                          ? t('✓ 此段已更新', '✓ Block synced')
                          : t('仅更正对侧此段', 'Sync block')
                    }
                    blockSyncHint={t('仅将当前修改过的副文稿段落反向重译并原地更新左栏主文稿对应段落，不影响其他段落', 'Reverse-translate only this modified block into Primary without touching other blocks')}
                    onSyncThisBlock={() => void runSingleBlockSync('companion')}
                    onHoverCoords={assistActive ? (x, y) => handlePaneHoverCoords('companion', x, y) : undefined}
                    onHoverLeave={assistActive ? handlePaneHoverLeave : undefined}
                    onAltClickCoords={assistActive ? (x, y) => handlePaneAltClick('companion', x, y) : undefined}
                  />
                </div>
              </div>

              {sharedLineageAndReferences && (
                <div
                  className={'paper-sheet bilingual-shared-lineage ' + (hasTable ? 'has-table' : '')}
                  aria-label={t('主副双稿共享图表与参考文献', 'Shared Figures and References Across Primary & Secondary')}
                >
                  <div className="bilingual-sheet-head">
                    <strong>{sharedSectionTitle}</strong>
                    <span className="bilingual-sheet-badge shared">{t('主副双稿共享', 'Shared Across Both')}</span>
                  </div>
                  {sharedLineageAndReferences}
                </div>
              )}
            </>
          );
        })()}
        </div>
      </div>

      {exportModalOpen && (
        <div className="modal-backdrop" onClick={() => !exporting && setExportModalOpen(false)}>
          <form
            className="modal"
            onClick={e => e.stopPropagation()}
            onSubmit={e => {
              e.preventDefault();
              if (!exportToDownload && !exportToProject) return;
              setExporting(true);
              void stale.guard(executeExportChoice).finally(() => setExporting(false));
            }}
          >
            <div className="modal-title">
              <h2>{t('导出文稿', 'Export Manuscript')}</h2>
              <button className="icon-button" type="button" disabled={exporting} onClick={() => setExportModalOpen(false)} aria-label={t('关闭', 'Close')}>
                <X size={18} />
              </button>
            </div>

            <label>
              {t('选择导出的文稿版本', 'Manuscript Version to Export')}
              <select
                value={exportVariant}
                disabled={exporting}
                onChange={e => setExportVariant(e.target.value as ExportVariant)}
              >
                <option value="primary">
                  {t(`主文稿 · ${displayLangTitle(primaryLang, t)}`, `Primary Manuscript · ${displayLangTitle(primaryLang, t)}`)}
                </option>
                <option value="secondary" disabled={!secondaryDraft.trim()}>
                  {secondaryDraft.trim()
                    ? t(`副文稿 · ${displayLangTitle(secondaryLang, t)}`, `Secondary Manuscript · ${displayLangTitle(secondaryLang, t)}`)
                    : t(`副文稿 · ${displayLangTitle(secondaryLang, t)}（暂无内容）`, `Secondary Manuscript · ${displayLangTitle(secondaryLang, t)} (Empty)`)}
                </option>
              </select>
            </label>

            <label>
              {t('导出文件格式', 'Export Format')}
              <select
                value={exportFormat}
                disabled={exporting}
                onChange={e => setExportFormat(e.target.value as ExportFormat)}
              >
                <option value="docx">{t('Word 文档 (.docx)', 'Word Document (.docx)')}</option>
                <option value="pptx">{t('汇报幻灯片 (.pptx)', 'Presentation Slides (.pptx)')}</option>
                <option value="html">{t('HTML 交互网页 (.html)', 'Interactive HTML (.html)')}</option>
                <option value="md">{t('Markdown 文档 (.md)', 'Markdown (.md)')}</option>
                <option value="txt">{t('纯文本 (.txt)', 'Plain Text (.txt)')}</option>
              </select>
            </label>

            <fieldset style={{ border: 'none', padding: 0, margin: '4px 0 0', display: 'grid', gap: 8 }}>
              <legend style={{ fontSize: 12.5, fontWeight: 600, marginBottom: 4 }}>
                {t('导出目标位置（可二选一，也可同时勾选）', 'Export Destination (select either or both)')}
              </legend>
              <label className="provider-check">
                <input
                  type="checkbox"
                  checked={exportToDownload}
                  disabled={exporting}
                  onChange={e => setExportToDownload(e.target.checked)}
                />
                <span>{t('导出到下载目录（浏览器直接下载至本地）', 'Export to Downloads folder (browser download)')}</span>
              </label>
              <label className="provider-check">
                <input
                  type="checkbox"
                  checked={exportToProject}
                  disabled={exporting}
                  onChange={e => setExportToProject(e.target.checked)}
                />
                <span>{t('保存到当前项目的「文稿」库', 'Export to Project (save into current project Manuscript library)')}</span>
              </label>
            </fieldset>

            {!exportToDownload && !exportToProject && (
              <small className="stale-flag">{t('请至少勾选一个导出目标位置。', 'Select at least one export destination.')}</small>
            )}

            <div className="modal-actions">
              <button type="button" className="button" disabled={exporting} onClick={() => setExportModalOpen(false)}>
                {t('取消', 'Cancel')}
              </button>
              <button type="submit" className="button primary" disabled={exporting || (!exportToDownload && !exportToProject)}>
                {exporting ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
                {exporting ? t('导出中…', 'Exporting…') : t('确认导出', 'Export')}
              </button>
            </div>
          </form>
        </div>
      )}

      {gitOpen && (
        <GitVersionModal
          scope={scope}
          assetKind="document"
          assetId={document.id}
          assetTitle={document.title}
          onClose={() => setGitOpen(false)}
          onApplied={async () => {
            await onRefresh();
            const g = await api<GitHistoryState>(`${scope}/vcs?kind=document&id=${encodeURIComponent(document.id)}`).catch(e => { console.warn('Document Git info refresh after apply failed', e); return null; });
            if (g) setGitInfo(g);
          }}
          onError={onError}
        />
      )}
      {stale.dialog}
    </div>
  );
}
