import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { ListTree, LoaderCircle } from 'lucide-react';
import { useI18n } from './i18n';

type BorderSpec = {
  val: string;
  sz: number; // 1/8 pt
  color: string;
};

type BordersMap = {
  top?: BorderSpec | null;
  bottom?: BorderSpec | null;
  left?: BorderSpec | null;
  right?: BorderSpec | null;
  insideH?: BorderSpec | null;
  insideV?: BorderSpec | null;
};

type CellMargins = {
  top?: number; // twips
  bottom?: number;
  left?: number;
  right?: number;
};

type RunStyle = {
  bold?: boolean;
  italic?: boolean;
  underline?: string | false;
  strike?: boolean;
  vertAlign?: 'superscript' | 'subscript' | 'baseline';
  color?: string;
  background?: string;
  fontSizePt?: number;
  fontFamily?: string;
};

type ParaStyle = {
  align?: 'left' | 'center' | 'right' | 'justify';
  spaceBeforePt?: number;
  spaceAfterPt?: number;
  lineHeight?: number | string;
  indentLeftPt?: number;
  indentRightPt?: number;
  firstLinePt?: number;
  pageBreakBefore?: boolean;
  shading?: string;
  borders?: BordersMap;
  outlineLvl?: number;
  numId?: string;
  ilvl?: number;
};

type StyleDef = {
  id: string;
  type: string;
  name: string;
  basedOn?: string;
  isDefault?: boolean;
  pPr: ParaStyle;
  rPr: RunStyle;
  tblBorders?: BordersMap;
  tblCellMar?: CellMargins;
};

type NumberingLevel = {
  ilvl: number;
  start: number;
  numFmt: string;
  lvlText: string;
  pPr: ParaStyle;
  rPr: RunStyle;
};

type DocxInline =
  | { kind: 'text'; text: string; style: RunStyle }
  | { kind: 'break'; breakType: 'line' | 'page' }
  | { kind: 'tab' }
  | { kind: 'image'; url: string; alt: string; widthPx?: number; heightPx?: number; unsupportedExt?: string }
  | { kind: 'link'; href: string; anchor?: string; children: DocxInline[] }
  | { kind: 'noteRef'; noteType: 'footnote' | 'endnote'; id: string; label: string };

type DocxParagraphBlock = {
  kind: 'paragraph';
  key: string;
  headingLevel?: 1 | 2 | 3 | 4 | 5 | 6;
  anchorId?: string;
  headingText?: string;
  listMarker?: string;
  listMarkerStyle?: RunStyle;
  pStyle: ParaStyle;
  rStyle: RunStyle;
  inlines: DocxInline[];
};

type DocxTableCell = {
  key: string;
  colSpan: number;
  rowSpan: number;
  widthPct?: number;
  shading?: string;
  vAlign?: 'top' | 'middle' | 'bottom';
  borders: {
    top?: string;
    bottom?: string;
    left?: string;
    right?: string;
  };
  padding: {
    topPt: number;
    bottomPt: number;
    leftPt: number;
    rightPt: number;
  };
  blocks: DocxBlock[];
};

type DocxTableRow = {
  key: string;
  isHeader: boolean;
  heightPt?: number;
  cells: DocxTableCell[];
};

type DocxTableBlock = {
  kind: 'table';
  key: string;
  align?: 'left' | 'center' | 'right';
  widthPct?: number;
  minWidthPx?: number;
  colWidthsPct: number[];
  rows: DocxTableRow[];
};

type DocxPageBreakBlock = {
  kind: 'pageBreak';
  key: string;
};

type DocxBlock = DocxParagraphBlock | DocxTableBlock | DocxPageBreakBlock;

type OutlineItem = {
  id: string;
  level: number;
  text: string;
};

type FootnoteEntry = {
  id: string;
  label: string;
  noteType: 'footnote' | 'endnote';
  blocks: DocxBlock[];
};

type ParsedDocx = {
  blocks: DocxBlock[];
  outline: OutlineItem[];
  footnotes: FootnoteEntry[];
  page: {
    landscape: boolean;
    widthPt: number;
    marginTopPt: number;
    marginBottomPt: number;
    marginLeftPt: number;
    marginRightPt: number;
  };
};

const HIGHLIGHT_COLORS: Record<string, string> = {
  yellow: '#fef08a',
  green: '#bbf7d0',
  cyan: '#a5f3fc',
  magenta: '#f5d0fe',
  blue: '#bfdbfe',
  red: '#fecaca',
  darkBlue: '#1e3a8a',
  darkCyan: '#155e75',
  darkGreen: '#166534',
  darkMagenta: '#86198f',
  darkRed: '#991b1b',
  darkYellow: '#ca8a04',
  darkGray: '#9ca3af',
  lightGray: '#e5e7eb',
  black: '#1f2937'
};

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml'
};

function parseXml(xml: string): Document {
  return new DOMParser().parseFromString(xml, 'application/xml');
}

function attr(el: Element | null | undefined, local: string): string | null {
  if (!el) return null;
  for (let i = 0; i < el.attributes.length; i++) {
    const a = el.attributes[i];
    if (a.localName === local || a.name === local || a.name === `w:${local}`) {
      return a.value;
    }
  }
  return null;
}

function numAttr(el: Element | null | undefined, local: string): number | undefined {
  const raw = attr(el, local);
  if (raw === null || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function directChild(parent: Element | null | undefined, local: string): Element | null {
  if (!parent) return null;
  for (let i = 0; i < parent.children.length; i++) {
    const c = parent.children[i];
    if (c.localName === local) return c;
  }
  return null;
}

function directChildren(parent: Element | null | undefined, local?: string): Element[] {
  if (!parent) return [];
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const c = parent.children[i];
    if (!local || c.localName === local) out.push(c);
  }
  return out;
}

function boolVal(el: Element | null): boolean | undefined {
  if (!el) return undefined;
  const v = (attr(el, 'val') || '').trim().toLowerCase();
  if (v === 'false' || v === '0' || v === 'off' || v === 'none') return false;
  return true;
}

function normalizeHexColor(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const clean = raw.trim().replace(/^#/, '');
  if (!clean || clean.toLowerCase() === 'auto' || clean.toLowerCase() === 'none') return undefined;
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return `#${clean}`;
  if (/^[0-9a-fA-F]{3}$/.test(clean)) return `#${clean}`;
  return undefined;
}

function parseShadingFill(shdEl: Element | null): string | undefined {
  if (!shdEl) return undefined;
  const val = (attr(shdEl, 'val') || '').toLowerCase();
  if (val === 'nil' || val === 'none') return undefined;
  const fill = normalizeHexColor(attr(shdEl, 'fill'));
  if (!fill) return undefined;
  if (fill.toUpperCase() === '#FFFFFF' && (!val || val === 'clear')) return undefined;
  return fill;
}

function parseBordersElement(bdrContainer: Element | null): BordersMap | undefined {
  if (!bdrContainer) return undefined;
  const map: BordersMap = {};
  let hasAny = false;
  for (const side of ['top', 'bottom', 'left', 'right', 'insideH', 'insideV'] as const) {
    const el = directChild(bdrContainer, side);
    if (!el) continue;
    hasAny = true;
    const val = (attr(el, 'val') || 'single').toLowerCase();
    if (val === 'nil' || val === 'none') {
      map[side] = { val: 'none', sz: 0, color: 'transparent' };
    } else {
      const sz = Math.max(2, Number(attr(el, 'sz') || 4) || 4);
      const color = normalizeHexColor(attr(el, 'color')) || (sz >= 10 ? '#1e293b' : '#94a3b8');
      map[side] = { val, sz, color };
    }
  }
  return hasAny ? map : undefined;
}

function borderSpecToCss(spec: BorderSpec | null | undefined, fallbackGrid = false): string | undefined {
  if (!spec) {
    return fallbackGrid ? '1px solid #cbd5e1' : undefined;
  }
  if (spec.val === 'none' || spec.val === 'nil' || spec.sz <= 0) return 'none';
  const pt = Math.max(0.75, Math.min(4.5, spec.sz / 8));
  const px = pt <= 1 ? '1px' : `${Number(pt.toFixed(2))}pt`;
  const lineStyle = spec.val === 'double'
    ? 'double'
    : spec.val.includes('dash')
      ? 'dashed'
      : spec.val.includes('dot')
        ? 'dotted'
        : 'solid';
  const width = lineStyle === 'double' && pt < 2.25 ? '3px' : px;
  return `${width} ${lineStyle} ${spec.color}`;
}

function parseCellMargins(marEl: Element | null): CellMargins | undefined {
  if (!marEl) return undefined;
  const out: CellMargins = {};
  let any = false;
  for (const side of ['top', 'bottom', 'left', 'right', 'start', 'end'] as const) {
    const c = directChild(marEl, side);
    if (!c) continue;
    const w = numAttr(c, 'w');
    if (w === undefined) continue;
    any = true;
    if (side === 'start') out.left = w;
    else if (side === 'end') out.right = w;
    else out[side] = w;
  }
  return any ? out : undefined;
}

function parseRunPr(rPr: Element | null): RunStyle {
  if (!rPr) return {};
  const out: RunStyle = {};
  const b = boolVal(directChild(rPr, 'b'));
  const bCs = boolVal(directChild(rPr, 'bCs'));
  if (b !== undefined) out.bold = b;
  else if (bCs !== undefined) out.bold = bCs;

  const it = boolVal(directChild(rPr, 'i'));
  if (it !== undefined) out.italic = it;

  const uEl = directChild(rPr, 'u');
  if (uEl) {
    const uVal = (attr(uEl, 'val') || 'single').toLowerCase();
    out.underline = uVal === 'none' || uVal === 'false' ? false : uVal;
  }

  const strike = boolVal(directChild(rPr, 'strike')) ?? boolVal(directChild(rPr, 'dstrike'));
  if (strike !== undefined) out.strike = strike;

  const va = attr(directChild(rPr, 'vertAlign'), 'val');
  if (va === 'superscript' || va === 'subscript' || va === 'baseline') out.vertAlign = va;

  const color = normalizeHexColor(attr(directChild(rPr, 'color'), 'val'));
  if (color) out.color = color;

  const hlVal = attr(directChild(rPr, 'highlight'), 'val');
  if (hlVal && hlVal !== 'none' && HIGHLIGHT_COLORS[hlVal]) {
    out.background = HIGHLIGHT_COLORS[hlVal];
  } else {
    const shdFill = parseShadingFill(directChild(rPr, 'shd'));
    if (shdFill) out.background = shdFill;
  }

  const szVal = Number(attr(directChild(rPr, 'sz'), 'val') || attr(directChild(rPr, 'szCs'), 'val'));
  if (Number.isFinite(szVal) && szVal > 0) {
    out.fontSizePt = Math.max(7, Math.min(48, szVal / 2));
  }

  const rFonts = directChild(rPr, 'rFonts');
  if (rFonts) {
    const eastAsia = attr(rFonts, 'eastAsia');
    const ascii = attr(rFonts, 'ascii') || attr(rFonts, 'hAnsi');
    const families = [ascii, eastAsia]
      .filter((f): f is string => Boolean(f && !f.startsWith('+') && f.length < 48))
      .map(f => `"${f.replace(/"/g, '')}"`);
    if (families.length) {
      out.fontFamily = [...new Set(families)].join(', ');
    }
  }
  return out;
}

function parseParaPr(pPr: Element | null): ParaStyle {
  if (!pPr) return {};
  const out: ParaStyle = {};
  const jcVal = (attr(directChild(pPr, 'jc'), 'val') || '').toLowerCase();
  if (jcVal === 'center') out.align = 'center';
  else if (jcVal === 'right' || jcVal === 'end') out.align = 'right';
  else if (jcVal === 'both' || jcVal === 'distribute' || jcVal === 'thaiDistribute') out.align = 'justify';
  else if (jcVal === 'left' || jcVal === 'start') out.align = 'left';

  const spacing = directChild(pPr, 'spacing');
  if (spacing) {
    const before = numAttr(spacing, 'before');
    const after = numAttr(spacing, 'after');
    const beforeLines = numAttr(spacing, 'beforeLines');
    const afterLines = numAttr(spacing, 'afterLines');
    if (before !== undefined && before >= 0) out.spaceBeforePt = Math.min(48, before / 20);
    else if (beforeLines !== undefined && beforeLines > 0) out.spaceBeforePt = Math.min(36, (beforeLines / 100) * 12);

    if (after !== undefined && after >= 0) out.spaceAfterPt = Math.min(48, after / 20);
    else if (afterLines !== undefined && afterLines > 0) out.spaceAfterPt = Math.min(36, (afterLines / 100) * 12);

    const line = numAttr(spacing, 'line');
    const lineRule = (attr(spacing, 'lineRule') || 'auto').toLowerCase();
    if (line !== undefined && line > 0) {
      if (lineRule === 'auto') {
        const mult = Math.max(1.05, Math.min(3, line / 240));
        out.lineHeight = Number(mult.toFixed(2));
      } else {
        out.lineHeight = `${Math.max(10, Math.min(64, line / 20)).toFixed(1)}pt`;
      }
    }
  }

  const ind = directChild(pPr, 'ind');
  if (ind) {
    const left = numAttr(ind, 'left') ?? numAttr(ind, 'start');
    const right = numAttr(ind, 'right') ?? numAttr(ind, 'end');
    const firstLine = numAttr(ind, 'firstLine');
    const firstLineChars = numAttr(ind, 'firstLineChars');
    const hanging = numAttr(ind, 'hanging');

    if (left !== undefined) out.indentLeftPt = Math.max(0, Math.min(180, left / 20));
    if (right !== undefined) out.indentRightPt = Math.max(0, Math.min(180, right / 20));
    if (hanging !== undefined && hanging > 0) {
      out.firstLinePt = -Math.min(120, hanging / 20);
    } else if (firstLine !== undefined && firstLine > 0) {
      out.firstLinePt = Math.min(120, firstLine / 20);
    } else if (firstLineChars !== undefined && firstLineChars > 0) {
      out.firstLinePt = Math.min(96, (firstLineChars / 100) * 11);
    }
  }

  if (boolVal(directChild(pPr, 'pageBreakBefore'))) out.pageBreakBefore = true;

  const shd = parseShadingFill(directChild(pPr, 'shd'));
  if (shd) out.shading = shd;

  const bdr = parseBordersElement(directChild(pPr, 'pBdr'));
  if (bdr) out.borders = bdr;

  const outLvl = numAttr(directChild(pPr, 'outlineLvl'), 'val');
  if (outLvl !== undefined && outLvl >= 0 && outLvl <= 5) {
    out.outlineLvl = outLvl;
  }

  const numPr = directChild(pPr, 'numPr');
  if (numPr) {
    const numId = attr(directChild(numPr, 'numId'), 'val');
    const ilvl = numAttr(directChild(numPr, 'ilvl'), 'val') ?? 0;
    if (numId && numId !== '0') {
      out.numId = numId;
      out.ilvl = Math.max(0, Math.min(8, ilvl));
    }
  }
  return out;
}

function mergeRunStyles(...styles: (RunStyle | undefined)[]): RunStyle {
  const res: RunStyle = {};
  for (const s of styles) {
    if (!s) continue;
    if (s.bold !== undefined) res.bold = s.bold;
    if (s.italic !== undefined) res.italic = s.italic;
    if (s.underline !== undefined) res.underline = s.underline;
    if (s.strike !== undefined) res.strike = s.strike;
    if (s.vertAlign !== undefined) res.vertAlign = s.vertAlign;
    if (s.color !== undefined) res.color = s.color;
    if (s.background !== undefined) res.background = s.background;
    if (s.fontSizePt !== undefined) res.fontSizePt = s.fontSizePt;
    if (s.fontFamily !== undefined) res.fontFamily = s.fontFamily;
  }
  return res;
}

function mergeParaStyles(...styles: (ParaStyle | undefined)[]): ParaStyle {
  const res: ParaStyle = {};
  for (const s of styles) {
    if (!s) continue;
    if (s.align !== undefined) res.align = s.align;
    if (s.spaceBeforePt !== undefined) res.spaceBeforePt = s.spaceBeforePt;
    if (s.spaceAfterPt !== undefined) res.spaceAfterPt = s.spaceAfterPt;
    if (s.lineHeight !== undefined) res.lineHeight = s.lineHeight;
    if (s.indentLeftPt !== undefined) res.indentLeftPt = s.indentLeftPt;
    if (s.indentRightPt !== undefined) res.indentRightPt = s.indentRightPt;
    if (s.firstLinePt !== undefined) res.firstLinePt = s.firstLinePt;
    if (s.pageBreakBefore !== undefined) res.pageBreakBefore = s.pageBreakBefore;
    if (s.shading !== undefined) res.shading = s.shading;
    if (s.borders !== undefined) res.borders = { ...res.borders, ...s.borders };
    if (s.outlineLvl !== undefined) res.outlineLvl = s.outlineLvl;
    if (s.numId !== undefined) res.numId = s.numId;
    if (s.ilvl !== undefined) res.ilvl = s.ilvl;
  }
  return res;
}

function toRoman(num: number): string {
  const lookup: [number, string][] = [
    [1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'],
    [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'],
    [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']
  ];
  let n = Math.max(1, Math.min(3999, Math.floor(num)));
  let out = '';
  for (const [val, sym] of lookup) {
    while (n >= val) { out += sym; n -= val; }
  }
  return out;
}

function toChineseNumber(num: number): string {
  const digits = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
  const n = Math.max(1, Math.floor(num));
  if (n <= 9) return digits[n];
  if (n === 10) return '十';
  if (n < 20) return '十' + digits[n % 10];
  if (n < 100) {
    const tens = Math.floor(n / 10);
    const rem = n % 10;
    return digits[tens] + '十' + (rem ? digits[rem] : '');
  }
  return String(n);
}

function formatCounterValue(n: number, numFmt: string): string {
  switch (numFmt) {
    case 'bullet':
      return '•';
    case 'lowerLetter': {
      const code = ((Math.max(1, n) - 1) % 26) + 97;
      return String.fromCharCode(code);
    }
    case 'upperLetter': {
      const code = ((Math.max(1, n) - 1) % 26) + 65;
      return String.fromCharCode(code);
    }
    case 'lowerRoman':
      return toRoman(n).toLowerCase();
    case 'upperRoman':
      return toRoman(n);
    case 'chineseCounting':
    case 'chineseCountingThousand':
    case 'ideographTraditional':
      return toChineseNumber(n);
    case 'decimalZero':
      return n < 10 ? `0${n}` : String(n);
    default:
      return String(n);
  }
}

function unwrapContentElements(parent: Element): Element[] {
  const out: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    const child = parent.children[i];
    const ln = child.localName;
    if (ln === 'del' || ln === 'moveFrom') continue;
    if (ln === 'sdt') {
      const sdtContent = directChild(child, 'sdtContent');
      if (sdtContent) out.push(...unwrapContentElements(sdtContent));
      continue;
    }
    if (ln === 'ins' || ln === 'moveTo' || ln === 'smartTag' || ln === 'customXml' || ln === 'fldSimple') {
      if (ln === 'fldSimple') {
        out.push(child);
      } else {
        out.push(...unwrapContentElements(child));
      }
      continue;
    }
    out.push(child);
  }
  return out;
}

function extractInlineText(inlines: DocxInline[]): string {
  let s = '';
  for (const item of inlines) {
    if (item.kind === 'text') s += item.text;
    else if (item.kind === 'tab') s += '\t';
    else if (item.kind === 'link') s += extractInlineText(item.children);
  }
  return s;
}

async function parseDocxBuffer(buffer: ArrayBuffer, objectUrls: Set<string>, signal: AbortSignal): Promise<ParsedDocx> {
  const JSZip = (await import('jszip')).default;
  const archive = await JSZip.loadAsync(buffer.slice(0));
  const docEntry = archive.file('word/document.xml');
  if (!docEntry) {
    throw new Error('文件不是有效的 Word (.docx) 文档。');
  }

  // 1. Parse relationships (images & hyperlinks)
  const relsEntry = archive.file('word/_rels/document.xml.rels');
  const imageByRid = new Map<string, { url: string; unsupportedExt?: string }>();
  const linkByRid = new Map<string, string>();

  if (relsEntry) {
    const relsDoc = parseXml(await relsEntry.async('string'));
    const relNodes = Array.from(relsDoc.getElementsByTagNameNS('*', 'Relationship'));
    for (const rel of relNodes) {
      if (signal.aborted) break;
      const rId = rel.getAttribute('Id') || '';
      const target = rel.getAttribute('Target') || '';
      const typeAttr = rel.getAttribute('Type') || '';
      const targetMode = rel.getAttribute('TargetMode') || '';
      if (!rId || !target) continue;

      if (typeAttr.endsWith('/hyperlink')) {
        if (/^(https?:|mailto:)/i.test(target.trim())) {
          linkByRid.set(rId, target.trim());
        }
        continue;
      }

      if (typeAttr.endsWith('/image') && targetMode !== 'External') {
        const resolved = new URL(target, 'https://docx.local/word/');
        if (resolved.origin !== 'https://docx.local') continue;
        const zipPath = decodeURIComponent(resolved.pathname.slice(1));
        const mediaFile = archive.file(zipPath);
        if (!mediaFile) continue;
        const ext = (zipPath.split('.').pop() || '').toLowerCase();
        const mime = MIME_BY_EXT[ext];
        if (!mime) {
          imageByRid.set(rId, { url: '', unsupportedExt: ext.toUpperCase() || 'IMG' });
          continue;
        }
        const imgBytes = await mediaFile.async('arraybuffer');
        if (signal.aborted) break;
        if (imgBytes.byteLength > 25 * 1024 * 1024) continue;
        const blobUrl = URL.createObjectURL(new Blob([imgBytes], { type: mime }));
        objectUrls.add(blobUrl);
        imageByRid.set(rId, { url: blobUrl });
      }
    }
  }

  // 2. Parse word/styles.xml
  let docDefaultRun: RunStyle = { fontSizePt: 10.5 };
  let docDefaultPara: ParaStyle = { lineHeight: 1.45, spaceAfterPt: 4 };
  const stylesById = new Map<string, StyleDef>();
  let defaultParaStyleId = '';
  let defaultTableStyleId = '';

  const stylesEntry = archive.file('word/styles.xml');
  if (stylesEntry) {
    const stylesDoc = parseXml(await stylesEntry.async('string'));
    const docDefaults = stylesDoc.getElementsByTagNameNS('*', 'docDefaults')[0];
    if (docDefaults) {
      const rPrDef = docDefaults.getElementsByTagNameNS('*', 'rPrDefault')[0];
      const pPrDef = docDefaults.getElementsByTagNameNS('*', 'pPrDefault')[0];
      docDefaultRun = mergeRunStyles(docDefaultRun, parseRunPr(directChild(rPrDef, 'rPr')));
      docDefaultPara = mergeParaStyles(docDefaultPara, parseParaPr(directChild(pPrDef, 'pPr')));
    }

    for (const stEl of Array.from(stylesDoc.getElementsByTagNameNS('*', 'style'))) {
      const id = attr(stEl, 'styleId') || '';
      if (!id) continue;
      const type = (attr(stEl, 'type') || 'paragraph').toLowerCase();
      const name = attr(directChild(stEl, 'name'), 'val') || id;
      const basedOn = attr(directChild(stEl, 'basedOn'), 'val') || undefined;
      const defAttr = (attr(stEl, 'default') || '').toLowerCase();
      const isDefault = defAttr === '1' || defAttr === 'true';
      if (isDefault && type === 'paragraph' && !defaultParaStyleId) defaultParaStyleId = id;
      if (isDefault && type === 'table' && !defaultTableStyleId) defaultTableStyleId = id;

      const tblPr = directChild(stEl, 'tblPr');
      stylesById.set(id, {
        id,
        type,
        name,
        basedOn,
        isDefault,
        pPr: parseParaPr(directChild(stEl, 'pPr')),
        rPr: parseRunPr(directChild(stEl, 'rPr')),
        tblBorders: parseBordersElement(directChild(tblPr, 'tblBorders')),
        tblCellMar: parseCellMargins(directChild(tblPr, 'tblCellMar'))
      });
    }
  }

  const resolvedStyleCache = new Map<string, StyleDef>();
  const resolveStyleChain = (styleId?: string | null, visited = new Set<string>()): StyleDef | null => {
    if (!styleId || !stylesById.has(styleId)) return null;
    if (resolvedStyleCache.has(styleId)) return resolvedStyleCache.get(styleId)!;
    if (visited.has(styleId)) return stylesById.get(styleId)!;
    visited.add(styleId);
    const cur = stylesById.get(styleId)!;
    const base = cur.basedOn ? resolveStyleChain(cur.basedOn, visited) : null;
    const merged: StyleDef = {
      ...cur,
      pPr: mergeParaStyles(base?.pPr, cur.pPr),
      rPr: mergeRunStyles(base?.rPr, cur.rPr),
      tblBorders: base?.tblBorders || cur.tblBorders ? { ...base?.tblBorders, ...cur.tblBorders } : undefined,
      tblCellMar: base?.tblCellMar || cur.tblCellMar ? { ...base?.tblCellMar, ...cur.tblCellMar } : undefined
    };
    resolvedStyleCache.set(styleId, merged);
    return merged;
  };

  // 3. Parse word/numbering.xml
  const abstractNums = new Map<string, Map<number, NumberingLevel>>();
  const numMap = new Map<string, { abstractId: string; overrides: Map<number, Partial<NumberingLevel>> }>();
  const numberingEntry = archive.file('word/numbering.xml');
  if (numberingEntry) {
    const numDoc = parseXml(await numberingEntry.async('string'));
    for (const absEl of Array.from(numDoc.getElementsByTagNameNS('*', 'abstractNum'))) {
      const absId = attr(absEl, 'abstractNumId');
      if (!absId) continue;
      const lvlMap = new Map<number, NumberingLevel>();
      for (const lvlEl of directChildren(absEl, 'lvl')) {
        const ilvl = Number(attr(lvlEl, 'ilvl') ?? 0);
        const start = Number(attr(directChild(lvlEl, 'start'), 'val') ?? 1);
        const numFmt = attr(directChild(lvlEl, 'numFmt'), 'val') || 'decimal';
        const lvlText = attr(directChild(lvlEl, 'lvlText'), 'val') ?? (numFmt === 'bullet' ? '•' : `%${ilvl + 1}.`);
        lvlMap.set(ilvl, {
          ilvl,
          start: Number.isFinite(start) ? start : 1,
          numFmt,
          lvlText,
          pPr: parseParaPr(directChild(lvlEl, 'pPr')),
          rPr: parseRunPr(directChild(lvlEl, 'rPr'))
        });
      }
      abstractNums.set(absId, lvlMap);
    }

    for (const numEl of Array.from(numDoc.getElementsByTagNameNS('*', 'num'))) {
      const numId = attr(numEl, 'numId');
      const absId = attr(directChild(numEl, 'abstractNumId'), 'val');
      if (!numId || !absId) continue;
      const overrides = new Map<number, Partial<NumberingLevel>>();
      for (const ovEl of directChildren(numEl, 'lvlOverride')) {
        const ilvl = Number(attr(ovEl, 'ilvl') ?? 0);
        const startOv = attr(directChild(ovEl, 'startOverride'), 'val');
        const innerLvl = directChild(ovEl, 'lvl');
        const patch: Partial<NumberingLevel> = {};
        if (startOv !== null && Number.isFinite(Number(startOv))) patch.start = Number(startOv);
        if (innerLvl) {
          patch.numFmt = attr(directChild(innerLvl, 'numFmt'), 'val') || undefined;
          patch.lvlText = attr(directChild(innerLvl, 'lvlText'), 'val') ?? undefined;
          patch.pPr = parseParaPr(directChild(innerLvl, 'pPr'));
          patch.rPr = parseRunPr(directChild(innerLvl, 'rPr'));
        }
        overrides.set(ilvl, patch);
      }
      numMap.set(numId, { abstractId: absId, overrides });
    }
  }

  const listCounters = new Map<string, number[]>();
  const nextListMarker = (numId: string, ilvl: number): { marker: string; pPr: ParaStyle; rPr: RunStyle } | null => {
    const numInfo = numMap.get(numId);
    if (!numInfo) return null;
    const absLvls = abstractNums.get(numInfo.abstractId);
    if (!absLvls) return null;
    const baseLvl = absLvls.get(ilvl) || absLvls.get(0);
    if (!baseLvl) return null;
    const ov = numInfo.overrides.get(ilvl);
    const lvl: NumberingLevel = {
      ...baseLvl,
      ...(ov?.start !== undefined ? { start: ov.start } : {}),
      ...(ov?.numFmt ? { numFmt: ov.numFmt } : {}),
      ...(ov?.lvlText !== undefined ? { lvlText: ov.lvlText } : {}),
      pPr: mergeParaStyles(baseLvl.pPr, ov?.pPr),
      rPr: mergeRunStyles(baseLvl.rPr, ov?.rPr)
    };

    if (!listCounters.has(numId)) {
      const initArr: number[] = [];
      for (let k = 0; k <= 8; k++) {
        const kBase = absLvls.get(k);
        const kOv = numInfo.overrides.get(k);
        initArr[k] = (kOv?.start ?? kBase?.start ?? 1) - 1;
      }
      listCounters.set(numId, initArr);
    }
    const counts = listCounters.get(numId)!;
    counts[ilvl] = (counts[ilvl] ?? (lvl.start - 1)) + 1;
    // Reset deeper levels
    for (let k = ilvl + 1; k <= 8; k++) {
      const kBase = absLvls.get(k);
      const kOv = numInfo.overrides.get(k);
      counts[k] = (kOv?.start ?? kBase?.start ?? 1) - 1;
    }

    if (lvl.numFmt === 'bullet') {
      const bulletGlyphs = ['•', '◦', '▪', '▫'];
      const rawGlyph = lvl.lvlText.trim();
      // Wingdings / Symbol private-use chars (F0xx) map cleanly to standard bullets
      const isPrivateUse = !rawGlyph || /^[\uf000-\uf8ff]$/.test(rawGlyph);
      return {
        marker: isPrivateUse ? bulletGlyphs[ilvl % bulletGlyphs.length] : rawGlyph,
        pPr: lvl.pPr,
        rPr: lvl.rPr
      };
    }

    const formatted = lvl.lvlText.replace(/%([1-9])/g, (_m, dStr) => {
      const idx = Number(dStr) - 1;
      const targetLvl = absLvls.get(idx) || lvl;
      const targetVal = Math.max(1, counts[idx] ?? 1);
      return formatCounterValue(targetVal, targetLvl.numFmt);
    });
    return {
      marker: formatted || `${formatCounterValue(counts[ilvl], lvl.numFmt)}.`,
      pPr: lvl.pPr,
      rPr: lvl.rPr
    };
  };

  // 4. Parse footnotes & endnotes maps
  const rawFootnotes = new Map<string, Element[]>();
  const rawEndnotes = new Map<string, Element[]>();
  const loadNotesXml = async (entryName: string, bucket: Map<string, Element[]>, tagLocal: string) => {
    const entry = archive.file(entryName);
    if (!entry) return;
    const xmlDoc = parseXml(await entry.async('string'));
    for (const nEl of Array.from(xmlDoc.getElementsByTagNameNS('*', tagLocal))) {
      const id = attr(nEl, 'id');
      const nType = (attr(nEl, 'type') || '').toLowerCase();
      if (!id || id === '0' || id === '-1' || nType === 'separator' || nType === 'continuationseparator') continue;
      bucket.set(id, unwrapContentElements(nEl));
    }
  };
  await loadNotesXml('word/footnotes.xml', rawFootnotes, 'footnote');
  await loadNotesXml('word/endnotes.xml', rawEndnotes, 'endnote');

  const citedNotes: { noteType: 'footnote' | 'endnote'; id: string; label: string }[] = [];
  const citedNoteKeyToLabel = new Map<string, string>();
  const registerNoteCitation = (noteType: 'footnote' | 'endnote', id: string): string => {
    const key = `${noteType}:${id}`;
    if (citedNoteKeyToLabel.has(key)) return citedNoteKeyToLabel.get(key)!;
    const label = noteType === 'endnote' ? `e${citedNotes.filter(x => x.noteType === 'endnote').length + 1}` : String(citedNotes.filter(x => x.noteType === 'footnote').length + 1);
    citedNoteKeyToLabel.set(key, label);
    citedNotes.push({ noteType, id, label });
    return label;
  };

  let keySeq = 0;
  const nextKey = (prefix: string) => `${prefix}-${++keySeq}`;
  const outline: OutlineItem[] = [];

  const detectHeadingLevel = (styleDef: StyleDef | null, pStyle: ParaStyle, rStyle: RunStyle, plainText: string, insideTable: boolean): (1 | 2 | 3 | 4 | 5 | 6) | undefined => {
    if (insideTable) return undefined;
    if (pStyle.outlineLvl !== undefined && pStyle.outlineLvl >= 0 && pStyle.outlineLvl <= 5) {
      return (pStyle.outlineLvl + 1) as 1 | 2 | 3 | 4 | 5 | 6;
    }
    if (styleDef) {
      const target = `${styleDef.name} ${styleDef.id}`.toLowerCase();
      if (/^title\b|\btitle$|^标题$/.test(target)) return 1;
      if (/^subtitle\b|副标题/.test(target)) return 2;
      const hm = target.match(/(?:heading|标题)\s*([1-6])/i);
      if (hm) return Number(hm[1]) as 1 | 2 | 3 | 4 | 5 | 6;
    }
    const trimmed = plainText.replace(/^[•·▪◦]\s*/, '').trim();
    if (!trimmed || trimmed.length > 85) return undefined;
    // Heuristic 1: unstyled Word docs where major section headings use explicit bold + >=14.5pt font on short lines
    if (rStyle.bold && (rStyle.fontSizePt ?? 0) >= 14.5) {
      if ((rStyle.fontSizePt ?? 0) >= 17) return 1;
      if ((rStyle.fontSizePt ?? 0) >= 15.5) return 2;
      return 3;
    }
    // Heuristic 2: top-level clinical case headers (e.g., "病例编号Case 1 李成", "病例二：苏忠权", "Case 1: ...")
    if (/^(?:病例\s*(?:编号|[一二三四五六七八九十百\d]+)|Case\s*\d+\b)/i.test(trimmed) && trimmed.length <= 48) {
      return 2;
    }
    return undefined;
  };

  const parseDrawingOrPict = (container: Element): DocxInline[] => {
    const found: DocxInline[] = [];
    // Modern DrawingML (<w:drawing>)
    const blips = Array.from(container.getElementsByTagNameNS('*', 'blip'));
    const extent = container.getElementsByTagNameNS('*', 'extent')[0];
    const docPr = container.getElementsByTagNameNS('*', 'docPr')[0];
    const cx = Number(extent?.getAttribute('cx'));
    const cy = Number(extent?.getAttribute('cy'));
    const widthPx = Number.isFinite(cx) && cx > 0 ? Math.round(cx / 9525) : undefined;
    const heightPx = Number.isFinite(cy) && cy > 0 ? Math.round(cy / 9525) : undefined;
    const alt = docPr?.getAttribute('descr') || docPr?.getAttribute('title') || docPr?.getAttribute('name') || '嵌入图像';

    for (const blip of blips) {
      const rId = attr(blip, 'embed') || attr(blip, 'link');
      if (!rId) continue;
      const media = imageByRid.get(rId);
      if (media) {
        found.push({
          kind: 'image',
          url: media.url,
          alt,
          widthPx,
          heightPx,
          unsupportedExt: media.unsupportedExt
        });
      }
    }

    // Legacy VML (<w:pict> -> <v:imagedata r:id="..."/>)
    if (!found.length) {
      const vmlImgs = Array.from(container.getElementsByTagNameNS('*', 'imagedata'));
      for (const vImg of vmlImgs) {
        const rId = attr(vImg, 'id') || attr(vImg, 'href');
        if (!rId) continue;
        const media = imageByRid.get(rId);
        if (media) {
          found.push({
            kind: 'image',
            url: media.url,
            alt: vImg.getAttribute('title') || '嵌入图像',
            unsupportedExt: media.unsupportedExt
          });
        }
      }
    }
    return found;
  };

  const parseRunChildren = (runEl: Element, inheritedRunStyle: RunStyle): DocxInline[] => {
    const rPr = directChild(runEl, 'rPr');
    const rStyleId = attr(directChild(rPr, 'rStyle'), 'val');
    const rStyleDef = resolveStyleChain(rStyleId);
    const effectiveStyle = mergeRunStyles(inheritedRunStyle, rStyleDef?.rPr, parseRunPr(rPr));
    const items: DocxInline[] = [];

    for (let i = 0; i < runEl.children.length; i++) {
      const c = runEl.children[i];
      const ln = c.localName;
      if (ln === 'rPr' || ln === 'delText') continue;
      if (ln === 't') {
        const rawTxt = c.textContent || '';
        const txt = rawTxt.replace(/[\uf06c\uf076\uf0a7\uf0b7\uf0d8\uf0fc]/g, '•');
        if (txt) items.push({ kind: 'text', text: txt, style: effectiveStyle });
      } else if (ln === 'tab') {
        items.push({ kind: 'tab' });
      } else if (ln === 'br' || ln === 'cr') {
        const brType = (attr(c, 'type') || '').toLowerCase();
        items.push({ kind: 'break', breakType: brType === 'page' ? 'page' : 'line' });
      } else if (ln === 'lastRenderedPageBreak') {
        // Soft page break calculated by Word; skip forced break so tables/text flow smoothly unless hard page break
      } else if (ln === 'drawing' || ln === 'pict' || ln === 'object') {
        items.push(...parseDrawingOrPict(c));
      } else if (ln === 'footnoteReference') {
        const fid = attr(c, 'id');
        if (fid && rawFootnotes.has(fid)) {
          const label = registerNoteCitation('footnote', fid);
          items.push({ kind: 'noteRef', noteType: 'footnote', id: fid, label });
        }
      } else if (ln === 'endnoteReference') {
        const eid = attr(c, 'id');
        if (eid && rawEndnotes.has(eid)) {
          const label = registerNoteCitation('endnote', eid);
          items.push({ kind: 'noteRef', noteType: 'endnote', id: eid, label });
        }
      } else if (ln === 'sym') {
        const ch = attr(c, 'char');
        if (ch) {
          const cp = parseInt(ch, 16);
          items.push({ kind: 'text', text: Number.isFinite(cp) && cp < 0xf000 ? String.fromCodePoint(cp) : '•', style: effectiveStyle });
        }
      } else if (ln === 'noBreakHyphen') {
        items.push({ kind: 'text', text: '\u2011', style: effectiveStyle });
      } else if (ln === 'softHyphen') {
        items.push({ kind: 'text', text: '\u00ad', style: effectiveStyle });
      }
    }
    return items;
  };

  const parseParagraphInlines = (containerEl: Element, baseRunStyle: RunStyle): DocxInline[] => {
    const out: DocxInline[] = [];
    for (const child of unwrapContentElements(containerEl)) {
      const ln = child.localName;
      if (ln === 'pPr' || ln === 'proofErr' || ln === 'bookmarkStart' || ln === 'bookmarkEnd') continue;
      if (ln === 'r') {
        out.push(...parseRunChildren(child, baseRunStyle));
      } else if (ln === 'hyperlink') {
        const rId = attr(child, 'id');
        const anchor = attr(child, 'anchor') || undefined;
        const href = (rId && linkByRid.get(rId)) || (anchor ? `#docx-bm-${anchor}` : '');
        const linkChildren = parseParagraphInlines(child, mergeRunStyles(baseRunStyle, { color: '#1d4ed8', underline: 'single' }));
        if (href && linkChildren.length) {
          out.push({ kind: 'link', href, anchor, children: linkChildren });
        } else {
          out.push(...linkChildren);
        }
      } else if (ln === 'fldSimple') {
        out.push(...parseParagraphInlines(child, baseRunStyle));
      } else if (ln === 'oMath' || ln === 'oMathPara') {
        const mathText = Array.from(child.getElementsByTagNameNS('*', 't')).map(n => n.textContent || '').join('');
        if (mathText) {
          out.push({ kind: 'text', text: mathText, style: mergeRunStyles(baseRunStyle, { italic: true }) });
        }
      }
    }
    return out;
  };

  const parseParagraphBlock = (
    pEl: Element,
    ctx: { insideTable: boolean; tableParaStyle?: ParaStyle; tableRunStyle?: RunStyle; suppressOutline?: boolean }
  ): DocxBlock[] => {
    const pPr = directChild(pEl, 'pPr');
    const pStyleId = attr(directChild(pPr, 'pStyle'), 'val') || defaultParaStyleId;
    const styleDef = resolveStyleChain(pStyleId);
    const directParaStyle = parseParaPr(pPr);
    const paraMarkRunStyle = parseRunPr(directChild(pPr, 'rPr'));

    let mergedPara = mergeParaStyles(docDefaultPara, ctx.tableParaStyle, styleDef?.pPr, directParaStyle);
    let baseRun = mergeRunStyles(docDefaultRun, ctx.tableRunStyle, styleDef?.rPr);

    let listMarker: string | undefined;
    let listMarkerStyle: RunStyle | undefined;
    if (mergedPara.numId) {
      const listRes = nextListMarker(mergedPara.numId, mergedPara.ilvl ?? 0);
      if (listRes) {
        listMarker = listRes.marker;
        mergedPara = mergeParaStyles(listRes.pPr, mergedPara);
        listMarkerStyle = mergeRunStyles(baseRun, paraMarkRunStyle, listRes.rPr);
      }
    }

    const rawInlines = parseParagraphInlines(pEl, baseRun);

    // Split paragraph on hard page breaks (<w:br w:type="page"/>) if present
    const blocks: DocxBlock[] = [];
    if (mergedPara.pageBreakBefore && !ctx.insideTable) {
      blocks.push({ kind: 'pageBreak', key: nextKey('pb') });
    }

    // Check if every text run share bold/larger size when pStyle wasn't set
    const textRuns = rawInlines.filter((x): x is Extract<DocxInline, { kind: 'text' }> => x.kind === 'text' && x.text.trim().length > 0);
    const uniformRunStyle: RunStyle = textRuns.length > 0
      ? {
          bold: textRuns.every(r => r.style.bold) ? true : baseRun.bold,
          fontSizePt: textRuns.reduce((min, r) => Math.min(min, r.style.fontSizePt ?? baseRun.fontSizePt ?? 10.5), 99)
        }
      : mergeRunStyles(baseRun, paraMarkRunStyle);

    const plainText = extractInlineText(rawInlines).trim();
    const headingLevel = detectHeadingLevel(styleDef, mergedPara, uniformRunStyle, plainText, ctx.insideTable);
    let anchorId: string | undefined;
    if (headingLevel && plainText && !ctx.suppressOutline) {
      anchorId = `docx-sec-${outline.length + 1}`;
      outline.push({
        id: anchorId,
        level: headingLevel,
        text: (listMarker ? `${listMarker} ${plainText}` : plainText).slice(0, 120)
      });
    }

    const hasHardPageBreak = rawInlines.some(x => x.kind === 'break' && x.breakType === 'page');
    if (!hasHardPageBreak || ctx.insideTable) {
      blocks.push({
        kind: 'paragraph',
        key: nextKey('p'),
        headingLevel,
        anchorId,
        headingText: plainText || undefined,
        listMarker,
        listMarkerStyle,
        pStyle: mergedPara,
        rStyle: baseRun,
        inlines: rawInlines
      });
      return blocks;
    }

    // Split around hard page breaks
    let chunk: DocxInline[] = [];
    for (const item of rawInlines) {
      if (item.kind === 'break' && item.breakType === 'page') {
        if (chunk.length) {
          blocks.push({
            kind: 'paragraph',
            key: nextKey('p'),
            headingLevel,
            anchorId,
            pStyle: mergedPara,
            rStyle: baseRun,
            inlines: chunk
          });
          chunk = [];
          anchorId = undefined;
        }
        blocks.push({ kind: 'pageBreak', key: nextKey('pb') });
      } else {
        chunk.push(item);
      }
    }
    if (chunk.length) {
      blocks.push({
        kind: 'paragraph',
        key: nextKey('p'),
        pStyle: mergedPara,
        rStyle: baseRun,
        inlines: chunk
      });
    }
    return blocks;
  };

  const parseTableBlock = (tblEl: Element, suppressOutline = false): DocxTableBlock => {
    const tblPr = directChild(tblEl, 'tblPr');
    const tblStyleId = attr(directChild(tblPr, 'tblStyle'), 'val') || defaultTableStyleId;
    const tblStyleDef = resolveStyleChain(tblStyleId);

    const directBorders = parseBordersElement(directChild(tblPr, 'tblBorders'));
    const tblBorders: BordersMap = {
      ...tblStyleDef?.tblBorders,
      ...directBorders
    };
    const hasExplicitBorders = Object.keys(tblBorders).length > 0;

    const tblCellMar: CellMargins = {
      top: 80,
      bottom: 80,
      left: 115,
      right: 115,
      ...tblStyleDef?.tblCellMar,
      ...parseCellMargins(directChild(tblPr, 'tblCellMar'))
    };

    const tblJc = (attr(directChild(tblPr, 'jc'), 'val') || '').toLowerCase();
    const align: 'left' | 'center' | 'right' | undefined =
      tblJc === 'center' ? 'center' : tblJc === 'right' || tblJc === 'end' ? 'right' : undefined;

    const tblWEl = directChild(tblPr, 'tblW');
    const tblWType = (attr(tblWEl, 'type') || '').toLowerCase();
    const tblWVal = Number(attr(tblWEl, 'w'));
    let widthPct: number | undefined;
    if (tblWType === 'pct' && Number.isFinite(tblWVal) && tblWVal > 0) {
      widthPct = Math.min(100, Math.max(20, tblWVal / 50));
    }

    // Column grid widths
    const tblGrid = directChild(tblEl, 'tblGrid');
    const gridCols = directChildren(tblGrid, 'gridCol').map(c => Math.max(200, Number(attr(c, 'w')) || 1200));
    const totalGridTwips = gridCols.reduce((a, b) => a + b, 0);
    const colWidthsPct = totalGridTwips > 0
      ? gridCols.map(w => Number(((w / totalGridTwips) * 100).toFixed(2)))
      : [];

    const tblLook = directChild(tblPr, 'tblLook');
    const firstRowStyled = attr(tblLook, 'firstRow') === '1' || attr(tblLook, 'firstRow') === 'true';

    const trElements = unwrapContentElements(tblEl).filter(el => el.localName === 'tr');
    const numCols = Math.max(
      gridCols.length,
      ...trElements.map(tr =>
        unwrapContentElements(tr)
          .filter(el => el.localName === 'tc')
          .reduce((sum, tc) => sum + Math.max(1, Number(attr(directChild(directChild(tc, 'tcPr'), 'gridSpan'), 'val')) || 1), 0)
      ),
      1
    );

    const minWidthPx = numCols >= 7 ? numCols * 92 : undefined;

    // First pass: build raw cell matrix to resolve vertical merges (w:vMerge) accurately
    type RawGridSlot = {
      originCell?: {
        tcEl: Element;
        rowIdx: number;
        colStart: number;
        colSpan: number;
        rowSpan: number;
      };
      covered?: boolean;
    };

    const rawMatrix: RawGridSlot[][] = Array.from({ length: trElements.length }, () =>
      Array.from({ length: numCols }, () => ({}))
    );

    for (let rIdx = 0; rIdx < trElements.length; rIdx++) {
      const trEl = trElements[rIdx];
      const tcEls = unwrapContentElements(trEl).filter(el => el.localName === 'tc');
      let colCursor = 0;

      for (const tcEl of tcEls) {
        while (colCursor < numCols && rawMatrix[rIdx][colCursor]?.covered) {
          colCursor++;
        }
        if (colCursor >= numCols) break;

        const tcPr = directChild(tcEl, 'tcPr');
        const colSpan = Math.min(
          numCols - colCursor,
          Math.max(1, Number(attr(directChild(tcPr, 'gridSpan'), 'val')) || 1)
        );
        const vMergeEl = directChild(tcPr, 'vMerge');
        const vMergeVal = vMergeEl ? (attr(vMergeEl, 'val') || 'continue').toLowerCase() : null;

        if (vMergeVal && vMergeVal !== 'restart' && rIdx > 0) {
          // Find the origin cell directly above at colCursor
          let prevRow = rIdx - 1;
          let origin: RawGridSlot['originCell'] | undefined;
          while (prevRow >= 0) {
            const slotAbove = rawMatrix[prevRow][colCursor];
            if (slotAbove?.originCell && slotAbove.originCell.colStart === colCursor) {
              origin = slotAbove.originCell;
              break;
            }
            prevRow--;
          }
          if (origin) {
            origin.rowSpan += 1;
            for (let c = colCursor; c < colCursor + colSpan; c++) {
              rawMatrix[rIdx][c] = { covered: true };
            }
            colCursor += colSpan;
            continue;
          }
        }

        const originObj = {
          tcEl,
          rowIdx: rIdx,
          colStart: colCursor,
          colSpan,
          rowSpan: 1
        };
        rawMatrix[rIdx][colCursor] = { originCell: originObj };
        for (let c = colCursor + 1; c < colCursor + colSpan; c++) {
          rawMatrix[rIdx][c] = { covered: true };
        }
        colCursor += colSpan;
      }
    }

    // Second pass: materialize DocxTableRow[]
    const totalRows = trElements.length;
    const rows: DocxTableRow[] = [];

    for (let rIdx = 0; rIdx < totalRows; rIdx++) {
      const trEl = trElements[rIdx];
      const trPr = directChild(trEl, 'trPr');
      const isHeader = Boolean(directChild(trPr, 'tblHeader')) || (rIdx === 0 && firstRowStyled);
      const trHeightVal = Number(attr(directChild(trPr, 'trHeight'), 'val'));
      const heightPt = Number.isFinite(trHeightVal) && trHeightVal > 0 ? Math.min(240, trHeightVal / 20) : undefined;

      const cells: DocxTableCell[] = [];
      for (let cIdx = 0; cIdx < numCols; cIdx++) {
        const slot = rawMatrix[rIdx][cIdx];
        if (!slot?.originCell) continue;
        const { tcEl, colStart, colSpan, rowSpan } = slot.originCell;
        const colEnd = colStart + colSpan - 1;
        const rowEnd = rIdx + rowSpan - 1;

        const tcPr = directChild(tcEl, 'tcPr');
        const cellBorders = parseBordersElement(directChild(tcPr, 'tcBorders'));
        const tcMar = parseCellMargins(directChild(tcPr, 'tcMar'));
        const shading = parseShadingFill(directChild(tcPr, 'shd'));
        const vAlignVal = (attr(directChild(tcPr, 'vAlign'), 'val') || '').toLowerCase();
        const vAlign: 'top' | 'middle' | 'bottom' | undefined =
          vAlignVal === 'center' ? 'middle' : vAlignVal === 'bottom' ? 'bottom' : vAlignVal === 'top' ? 'top' : undefined;

        const topSpec = cellBorders?.top ?? (rIdx === 0 ? tblBorders.top : tblBorders.insideH);
        const bottomSpec = cellBorders?.bottom ?? (rowEnd === totalRows - 1 ? tblBorders.bottom : tblBorders.insideH);
        const leftSpec = cellBorders?.left ?? (colStart === 0 ? tblBorders.left : tblBorders.insideV);
        const rightSpec = cellBorders?.right ?? (colEnd === numCols - 1 ? tblBorders.right : tblBorders.insideV);

        const fallbackGrid = !hasExplicitBorders && !cellBorders;

        let widthCellPct: number | undefined;
        if (colWidthsPct.length >= colEnd + 1) {
          widthCellPct = Number(colWidthsPct.slice(colStart, colEnd + 1).reduce((a, b) => a + b, 0).toFixed(2));
        }

        const cellBlocks = parseContainerBlocks(tcEl, {
          insideTable: true,
          tableParaStyle: mergeParaStyles({ spaceBeforePt: 1.5, spaceAfterPt: 1.5, lineHeight: 1.3 }, tblStyleDef?.pPr),
          tableRunStyle: tblStyleDef?.rPr,
          suppressOutline
        });

        cells.push({
          key: nextKey('tc'),
          colSpan,
          rowSpan,
          widthPct: widthCellPct,
          shading,
          vAlign,
          borders: {
            top: borderSpecToCss(topSpec, fallbackGrid),
            bottom: borderSpecToCss(bottomSpec, fallbackGrid),
            left: borderSpecToCss(leftSpec, fallbackGrid),
            right: borderSpecToCss(rightSpec, fallbackGrid)
          },
          padding: {
            topPt: Math.max(2, Math.min(24, (tcMar?.top ?? tblCellMar.top ?? 80) / 20)),
            bottomPt: Math.max(2, Math.min(24, (tcMar?.bottom ?? tblCellMar.bottom ?? 80) / 20)),
            leftPt: Math.max(3, Math.min(32, (tcMar?.left ?? tblCellMar.left ?? 115) / 20)),
            rightPt: Math.max(3, Math.min(32, (tcMar?.right ?? tblCellMar.right ?? 115) / 20))
          },
          blocks: cellBlocks
        });
      }

      rows.push({
        key: nextKey('tr'),
        isHeader,
        heightPt,
        cells
      });
    }

    return {
      kind: 'table',
      key: nextKey('tbl'),
      align,
      widthPct,
      minWidthPx,
      colWidthsPct,
      rows
    };
  };

  function parseContainerBlocks(
    container: Element,
    ctx: { insideTable: boolean; tableParaStyle?: ParaStyle; tableRunStyle?: RunStyle; suppressOutline?: boolean }
  ): DocxBlock[] {
    const out: DocxBlock[] = [];
    for (const el of unwrapContentElements(container)) {
      if (signal.aborted) break;
      const ln = el.localName;
      if (ln === 'p') {
        out.push(...parseParagraphBlock(el, ctx));
      } else if (ln === 'tbl') {
        out.push(parseTableBlock(el, ctx.suppressOutline));
      }
    }
    return out;
  }

  // 5. Parse word/document.xml
  const docXml = parseXml(await docEntry.async('string'));
  const bodyEl = docXml.getElementsByTagNameNS('*', 'body')[0];
  if (!bodyEl) {
    throw new Error('Word 文档缺少正文节点。');
  }

  const sectPrList = Array.from(bodyEl.getElementsByTagNameNS('*', 'sectPr'));
  const mainSectPr = directChild(bodyEl, 'sectPr') || sectPrList[sectPrList.length - 1] || null;
  const pgSz = directChild(mainSectPr, 'pgSz');
  const pgMar = directChild(mainSectPr, 'pgMar');

  const rawW = Number(attr(pgSz, 'w')) || 11906;
  const rawH = Number(attr(pgSz, 'h')) || 16838;
  const orient = (attr(pgSz, 'orient') || '').toLowerCase();
  const landscape = orient === 'landscape' || rawW > rawH;

  const page = {
    landscape,
    widthPt: Math.max(420, Math.min(1100, rawW / 20)),
    marginTopPt: Math.max(28, Math.min(96, (Number(attr(pgMar, 'top')) || 1247) / 20)),
    marginBottomPt: Math.max(28, Math.min(96, (Number(attr(pgMar, 'bottom')) || 1247) / 20)),
    marginLeftPt: Math.max(28, Math.min(96, (Number(attr(pgMar, 'left')) || 1417) / 20)),
    marginRightPt: Math.max(28, Math.min(96, (Number(attr(pgMar, 'right')) || 1417) / 20))
  };

  const blocks = parseContainerBlocks(bodyEl, { insideTable: false });

  // Materialize cited footnotes & endnotes
  const footnotes: FootnoteEntry[] = [];
  for (const cited of citedNotes) {
    const rawEls = cited.noteType === 'endnote' ? rawEndnotes.get(cited.id) : rawFootnotes.get(cited.id);
    if (!rawEls?.length) continue;
    const noteBlocks: DocxBlock[] = [];
    for (const el of rawEls) {
      if (el.localName === 'p') {
        noteBlocks.push(...parseParagraphBlock(el, { insideTable: false, suppressOutline: true }));
      } else if (el.localName === 'tbl') {
        noteBlocks.push(parseTableBlock(el, true));
      }
    }
    footnotes.push({
      id: cited.id,
      label: cited.label,
      noteType: cited.noteType,
      blocks: noteBlocks
    });
  }

  return { blocks, outline, footnotes, page };
}

function runStyleToCss(s: RunStyle): CSSProperties {
  const css: CSSProperties = {};
  if (s.bold) css.fontWeight = 700;
  if (s.italic) css.fontStyle = 'italic';
  const decorations: string[] = [];
  if (s.underline) decorations.push('underline');
  if (s.strike) decorations.push('line-through');
  if (decorations.length) {
    css.textDecorationLine = decorations.join(' ');
    if (s.underline === 'double') css.textDecorationStyle = 'double';
    else if (s.underline === 'dotted') css.textDecorationStyle = 'dotted';
    else if (s.underline === 'dash') css.textDecorationStyle = 'dashed';
    else if (s.underline === 'wave') css.textDecorationStyle = 'wavy';
  }
  if (s.color) css.color = s.color;
  if (s.background) {
    css.backgroundColor = s.background;
    css.borderRadius = '2px';
    css.paddingInline = '1px';
  }
  if (s.fontSizePt) css.fontSize = `${s.fontSizePt}pt`;
  if (s.fontFamily) css.fontFamily = `${s.fontFamily}, "PingFang SC", "Microsoft YaHei", serif`;
  return css;
}

function renderInlines(inlines: DocxInline[], keyPrefix: string): ReactNode[] {
  return inlines.map((item, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (item.kind === 'text') {
      const css = runStyleToCss(item.style);
      if (item.style.vertAlign === 'superscript') {
        return <sup key={key} style={css}>{item.text}</sup>;
      }
      if (item.style.vertAlign === 'subscript') {
        return <sub key={key} style={css}>{item.text}</sub>;
      }
      return <span key={key} style={css}>{item.text}</span>;
    }
    if (item.kind === 'tab') {
      return <span key={key} className="docx-tab-space">{'\u2003\u2003'}</span>;
    }
    if (item.kind === 'break') {
      return <br key={key} />;
    }
    if (item.kind === 'image') {
      if (!item.url) {
        return (
          <span key={key} className="docx-unsupported-img-chip">
            [{item.unsupportedExt || 'EMF'} 矢量图对象]
          </span>
        );
      }
      return (
        <span key={key} className="docx-inline-figure">
          <img
            src={item.url}
            alt={item.alt}
            style={{
              width: item.widthPx ? `${item.widthPx}px` : undefined,
              maxWidth: '100%',
              height: 'auto'
            }}
          />
        </span>
      );
    }
    if (item.kind === 'link') {
      const isExternal = /^https?:/i.test(item.href) || /^mailto:/i.test(item.href);
      return (
        <a
          key={key}
          href={item.href}
          className="docx-hyperlink"
          target={isExternal ? '_blank' : undefined}
          rel={isExternal ? 'noopener noreferrer' : undefined}
        >
          {renderInlines(item.children, key)}
        </a>
      );
    }
    if (item.kind === 'noteRef') {
      return (
        <sup key={key} className="docx-note-sup">
          <a href={`#docx-note-${item.noteType}-${item.id}`}>[{item.label}]</a>
        </sup>
      );
    }
    return null;
  });
}

function renderBlock(block: DocxBlock): ReactNode {
  if (block.kind === 'pageBreak') {
    return <div key={block.key} className="docx-page-divider" role="separator" aria-label="Page break" />;
  }

  if (block.kind === 'paragraph') {
    const p = block.pStyle;
    const style: CSSProperties = {
      textAlign: p.align,
      marginTop: p.spaceBeforePt !== undefined ? `${p.spaceBeforePt}pt` : undefined,
      marginBottom: p.spaceAfterPt !== undefined ? `${p.spaceAfterPt}pt` : undefined,
      lineHeight: p.lineHeight,
      marginLeft: p.indentLeftPt ? `${p.indentLeftPt}pt` : undefined,
      marginRight: p.indentRightPt ? `${p.indentRightPt}pt` : undefined,
      textIndent: !block.listMarker && p.firstLinePt ? `${p.firstLinePt}pt` : undefined,
      backgroundColor: p.shading,
      borderTop: borderSpecToCss(p.borders?.top),
      borderBottom: borderSpecToCss(p.borders?.bottom),
      borderLeft: borderSpecToCss(p.borders?.left),
      borderRight: borderSpecToCss(p.borders?.right),
      ...(p.shading || p.borders ? { padding: '4pt 8pt', borderRadius: p.shading ? '3px' : undefined } : {})
    };

    const isEmpty = block.inlines.length === 0 && !block.listMarker;
    const content = isEmpty ? (
      <span className="docx-empty-line">{'\u00a0'}</span>
    ) : block.listMarker ? (
      <>
        <span className="docx-list-marker" style={block.listMarkerStyle ? runStyleToCss(block.listMarkerStyle) : undefined}>
          {block.listMarker}
        </span>
        <span className="docx-list-body">{renderInlines(block.inlines, block.key)}</span>
      </>
    ) : (
      renderInlines(block.inlines, block.key)
    );

    const cls = [
      'docx-p',
      block.listMarker ? 'docx-list-p' : '',
      block.headingLevel ? `docx-h docx-h${block.headingLevel}` : ''
    ].filter(Boolean).join(' ');

    if (block.headingLevel === 1) return <h1 key={block.key} id={block.anchorId} className={cls} style={style}>{content}</h1>;
    if (block.headingLevel === 2) return <h2 key={block.key} id={block.anchorId} className={cls} style={style}>{content}</h2>;
    if (block.headingLevel === 3) return <h3 key={block.key} id={block.anchorId} className={cls} style={style}>{content}</h3>;
    if (block.headingLevel === 4) return <h4 key={block.key} id={block.anchorId} className={cls} style={style}>{content}</h4>;
    if (block.headingLevel === 5) return <h5 key={block.key} id={block.anchorId} className={cls} style={style}>{content}</h5>;
    if (block.headingLevel === 6) return <h6 key={block.key} id={block.anchorId} className={cls} style={style}>{content}</h6>;
    return <p key={block.key} id={block.anchorId} className={cls} style={style}>{content}</p>;
  }

  // Table block
  const tblStyle: CSSProperties = {
    width: block.widthPct ? `${block.widthPct}%` : '100%',
    minWidth: block.minWidthPx ? `${block.minWidthPx}px` : undefined,
    marginInline: block.align === 'center' ? 'auto' : block.align === 'right' ? 'auto 0' : undefined
  };

  return (
    <div key={block.key} className="docx-table-scroll">
      <table className="docx-table" style={tblStyle}>
        {block.colWidthsPct.length > 0 && (
          <colgroup>
            {block.colWidthsPct.map((pct, idx) => (
              <col key={idx} style={{ width: `${pct}%` }} />
            ))}
          </colgroup>
        )}
        <tbody>
          {block.rows.map(row => (
            <tr
              key={row.key}
              className={row.isHeader ? 'docx-tr-header' : undefined}
              style={row.heightPt ? { minHeight: `${row.heightPt}pt` } : undefined}
            >
              {row.cells.map(cell => {
                const Tag = row.isHeader ? 'th' : 'td';
                const cellStyle: CSSProperties = {
                  width: cell.widthPct ? `${cell.widthPct}%` : undefined,
                  backgroundColor: cell.shading,
                  verticalAlign: cell.vAlign || 'top',
                  borderTop: cell.borders.top,
                  borderBottom: cell.borders.bottom,
                  borderLeft: cell.borders.left,
                  borderRight: cell.borders.right,
                  padding: `${cell.padding.topPt}pt ${cell.padding.rightPt}pt ${cell.padding.bottomPt}pt ${cell.padding.leftPt}pt`
                };
                return (
                  <Tag
                    key={cell.key}
                    colSpan={cell.colSpan > 1 ? cell.colSpan : undefined}
                    rowSpan={cell.rowSpan > 1 ? cell.rowSpan : undefined}
                    style={cellStyle}
                  >
                    {cell.blocks.map(b => renderBlock(b))}
                  </Tag>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DocxRichPreview({
  buffer,
  title,
  layoutMode = 'paper'
}: {
  buffer: ArrayBuffer;
  title: string;
  layoutMode?: 'paper' | 'wide';
}) {
  const { t } = useI18n();
  const [parsed, setParsed] = useState<ParsedDocx | null>(null);
  const [parseError, setParseError] = useState('');
  const [compact, setCompact] = useState(false);
  const [outlineDocked, setOutlineDocked] = useState(true);
  const [outlinePopup, setOutlinePopup] = useState(false);
  const outlineOpen = compact ? outlinePopup : outlineDocked;
  const setOutlineOpen = compact ? setOutlinePopup : setOutlineDocked;
  const [activeAnchor, setActiveAnchor] = useState('');
  const viewerRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const outlineRef = useRef<HTMLElement>(null);
  const reopenRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const objectUrls = new Set<string>();
    setParsed(null);
    setParseError('');

    void parseDocxBuffer(buffer, objectUrls, controller.signal)
      .then(res => {
        if (!controller.signal.aborted) {
          setParsed(res);
          setActiveAnchor(res.outline[0]?.id || '');
        }
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setParseError((err as Error)?.message || t('无法解析该 Word 文档。', 'Could not parse Word document.'));
        }
      });

    return () => {
      controller.abort();
      for (const u of objectUrls) URL.revokeObjectURL(u);
    };
  }, [buffer]);

  const hasOutline = Boolean(parsed && parsed.outline.length >= 2);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const observer = new ResizeObserver(([entry]) => {
      const narrow = entry.contentRect.width < 840;
      setCompact(narrow);
      if (!narrow) setOutlinePopup(false);
    });
    observer.observe(viewer);
    return () => observer.disconnect();
  }, [parsed]);

  useEffect(() => {
    if (!compact || !outlinePopup) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || ev.isComposing) return;
      ev.preventDefault();
      ev.stopPropagation();
      setOutlinePopup(false);
    };
    const onPointerDown = (ev: PointerEvent) => {
      if (!(ev.target instanceof Node)) return;
      if (outlineRef.current?.contains(ev.target) || reopenRef.current?.contains(ev.target)) return;
      setOutlinePopup(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [compact, outlinePopup]);

  const paperStyle = useMemo<CSSProperties>(() => {
    if (!parsed) return {};
    if (layoutMode === 'wide') {
      return {
        maxWidth: '100%',
        padding: compact ? '20px min(5%, 36px)' : '28px 36px'
      };
    }
    const maxW = parsed.page.landscape ? '1120px' : `${Math.round(Math.max(760, Math.min(900, parsed.page.widthPt * 1.36)))}px`;
    const margin = (pt: number) => compact ? `min(${Math.round(pt)}pt, 8%)` : `${Math.round(pt)}pt`;
    return {
      maxWidth: maxW,
      padding: [parsed.page.marginTopPt, parsed.page.marginRightPt, parsed.page.marginBottomPt, parsed.page.marginLeftPt].map(margin).join(' ')
    };
  }, [parsed, layoutMode, compact]);

  if (parseError) {
    return <div className="asset-empty">{parseError}</div>;
  }
  if (!parsed) {
    return <div className="asset-empty"><LoaderCircle className="spin" size={24} /></div>;
  }

  const jumpToHeading = (anchorId: string) => {
    setActiveAnchor(anchorId);
    if (compact) setOutlinePopup(false);
    const el = scrollerRef.current?.querySelector(`#${CSS.escape(anchorId)}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div ref={viewerRef} className={'docx-rich-viewer ' + (layoutMode === 'wide' ? 'wide-mode' : 'paper-mode') + (compact ? ' compact' : '')}>
      {hasOutline && outlineOpen && (
        <aside ref={outlineRef} className="docx-outline-pane" aria-label={t('Word 章节大纲', 'Document Outline')}>
          <div className="docx-outline-head">
            <span><ListTree size={13} /> {t('章节导航', 'Outline')}</span>
            <button
              type="button"
              className="docx-outline-close"
              onClick={() => setOutlineOpen(false)}
              title={t('收起大纲', 'Hide outline')}
            >
              ×
            </button>
          </div>
          <nav className="docx-outline-list">
            {parsed.outline.map(item => (
              <button
                key={item.id}
                type="button"
                className={'docx-outline-item ' + (activeAnchor === item.id ? 'active' : '')}
                style={{ paddingInlineStart: `${8 + Math.max(0, item.level - 1) * 12}px` }}
                onClick={() => jumpToHeading(item.id)}
                title={item.text}
              >
                {item.text}
              </button>
            ))}
          </nav>
        </aside>
      )}

      <div className="docx-stage-scroll" ref={scrollerRef}>
        {hasOutline && !outlineOpen && (
          <button
            ref={reopenRef}
            type="button"
            className="docx-outline-reopen button"
            onClick={() => setOutlineOpen(true)}
            title={t('展开章节导航', 'Show outline')}
          >
            <ListTree size={13} />{t('大纲', 'Outline')}
          </button>
        )}

        <article
          className={'docx-paper-sheet ' + (parsed.page.landscape ? 'landscape' : 'portrait')}
          style={paperStyle}
          aria-label={t(`${title} Word 排版预览`, `${title} formatted Word preview`)}
        >
          {parsed.blocks.length > 0 ? (
            parsed.blocks.map(b => renderBlock(b))
          ) : (
            <p className="quiet-hint">{t('此 Word 文档为空。', 'This Word document is empty.')}</p>
          )}

          {parsed.footnotes.length > 0 && (
            <footer className="docx-footnotes-section" aria-label={t('脚注与尾注', 'Footnotes & Endnotes')}>
              <div className="docx-footnotes-rule" />
              {parsed.footnotes.map(fn => (
                <div key={`${fn.noteType}-${fn.id}`} id={`docx-note-${fn.noteType}-${fn.id}`} className="docx-footnote-item">
                  <span className="docx-footnote-num">[{fn.label}]</span>
                  <div className="docx-footnote-body">
                    {fn.blocks.map(b => renderBlock(b))}
                  </div>
                </div>
              ))}
            </footer>
          )}
        </article>
      </div>
    </div>
  );
}
