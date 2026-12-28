import type ZipArchive from 'jszip';

type RawXmlNode = {
  attrs?: Record<string, string | number>;
  [key: string]: unknown;
};

type ThemeFontPair = {
  latin: string;
  ea: string;
};

type ThemeFontMap = {
  major: ThemeFontPair;
  minor: ThemeFontPair;
};

type InlineRunMeta = {
  isBr?: boolean;
  isTab?: boolean;
  text: string;
  size?: number;
  latinFont?: string;
  eaFont?: string;
  charSpacingPx?: number;
  baseline?: number;
};

type ParagraphMeta = {
  align: 'l' | 'ctr' | 'r' | 'just' | 'dist';
  hasBuNone: boolean;
  lnSpcPct?: number;
  lnSpcPts?: number;
  spaceBeforePx: number;
  spaceAfterPx: number;
  endParaSize?: number;
  runs: InlineRunMeta[];
};

type TextBodyMeta = {
  wrap: 'none' | 'square';
  hasSpAutoFit: boolean;
  hasNormAutofit: boolean;
  defaultTopAnchor: boolean;
  explicitAnchor?: string;
  boxLeft: number;
  boxTop: number;
  boxWidth: number;
  boxHeight: number;
  fontScale: number;
  lnSpcReduction: number;
  isTableCell?: boolean;
  paragraphs: ParagraphMeta[];
};

const WEAK_GENERIC_FONTS = new Set(['', 'Calibri', 'Arial', 'Times New Roman']);

function asArray<T>(val: T | T[] | undefined | null): T[] {
  if (val === undefined || val === null) return [];
  return Array.isArray(val) ? val : [val];
}

function getPath(obj: unknown, path: string[]): any {
  let cur: any = obj;
  for (const key of path) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[key];
  }
  return cur;
}

function decodeXmlText(raw: unknown): string {
  if (typeof raw === 'number') return String(raw);
  if (typeof raw !== 'string') return '';
  if (!raw.includes('&')) return raw;
  return raw
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex: string) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) ? String.fromCodePoint(cp) : _;
    })
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/**
 * Pre-repairs PPTX ZIP archives before passing them to `pptx-preview`:
 * 1. Strips phantom `<Override>` entries in `[Content_Types].xml` (e.g. PptxGenJS 4.0.x).
 * 2. Ensures `<p:defaultTextStyle>` exists in `ppt/presentation.xml` so `pptx-preview`'s
 *    `slideMaster._parseDefaultTextStyle()` never throws `Object.keys(undefined)` before
 *    parsing master nodes or default left paragraph alignment.
 */
export async function repairPptxArchiveForPreview(archive: ZipArchive): Promise<{
  mutated: boolean;
  aspectRatio: number;
}> {
  let mutated = false;
  let aspectRatio = 16 / 9;

  const ctEntry = archive.file('[Content_Types].xml');
  if (ctEntry) {
    const ctXml = await ctEntry.async('string');
    let stripped = false;
    const cleanedXml = ctXml.replace(/<Override\b[^>]*PartName="\/([^"]+)"[^>]*\/>/g, (tag, partName: string) => {
      if (archive.file(partName)) return tag;
      stripped = true;
      return '';
    });
    if (stripped) {
      archive.file('[Content_Types].xml', cleanedXml);
      mutated = true;
    }
  }

  const presEntry = archive.file('ppt/presentation.xml');
  if (presEntry) {
    let presXml = await presEntry.async('string');
    const szMatch = presXml.match(/<p:sldSz\b[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
    if (szMatch) {
      const cx = parseInt(szMatch[1], 10);
      const cy = parseInt(szMatch[2], 10);
      if (cx > 0 && cy > 0) aspectRatio = cx / cy;
    }
    if (!/<p:defaultTextStyle[\s>]/.test(presXml) && presXml.includes('</p:presentation>')) {
      const fallbackDefaultStyle =
        '<p:defaultTextStyle>' +
        '<a:defPPr><a:defRPr lang="zh-CN"/></a:defPPr>' +
        '<a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1800"/></a:lvl1pPr>' +
        '<a:lvl2pPr marL="457200" algn="l"><a:defRPr sz="1800"/></a:lvl2pPr>' +
        '<a:lvl3pPr marL="914400" algn="l"><a:defRPr sz="1800"/></a:lvl3pPr>' +
        '</p:defaultTextStyle>';
      presXml = presXml.replace('</p:presentation>', `${fallbackDefaultStyle}</p:presentation>`);
      archive.file('ppt/presentation.xml', presXml);
      mutated = true;
    }
  }

  return { mutated, aspectRatio };
}

function extractFontGroup(groupNode: RawXmlNode | undefined, fallbackLatin: string, fallbackEa: string): ThemeFontPair {
  const latin = String(getPath(groupNode, ['a:latin', 'attrs', 'typeface']) || '').trim() || fallbackLatin;
  let ea = String(getPath(groupNode, ['a:ea', 'attrs', 'typeface']) || '').trim();
  if (!ea) {
    const fonts = asArray<RawXmlNode>(getPath(groupNode, ['a:font']));
    const hans = fonts.find(f => String(f?.attrs?.script || '') === 'Hans');
    if (hans?.attrs?.typeface) ea = String(hans.attrs.typeface).trim();
  }
  return { latin, ea: ea || fallbackEa };
}

function extractThemeFontMap(themeObj: any): ThemeFontMap {
  const scheme = getPath(themeObj, ['source', 'a:theme', 'a:themeElements', 'a:fontScheme']) as RawXmlNode | undefined;
  return {
    major: extractFontGroup(getPath(scheme, ['a:majorFont']), 'Calibri Light', 'Microsoft YaHei'),
    minor: extractFontGroup(getPath(scheme, ['a:minorFont']), 'Calibri', 'Microsoft YaHei')
  };
}

function resolveThemeFontToken(raw: string | undefined, themeFonts: ThemeFontMap): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  switch (trimmed) {
    case '+mj-lt':
      return themeFonts.major.latin;
    case '+mn-lt':
      return themeFonts.minor.latin;
    case '+mj-ea':
    case '+mj-cs':
      return themeFonts.major.ea;
    case '+mn-ea':
    case '+mn-cs':
      return themeFonts.minor.ea;
    default:
      return trimmed;
  }
}

function extractRPrFontsAndMetrics(
  rPr: RawXmlNode | undefined,
  themeFonts: ThemeFontMap
): {
  latinFont?: string;
  eaFont?: string;
  size?: number;
  charSpacingPx?: number;
  baseline?: number;
} {
  if (!rPr || typeof rPr !== 'object') return {};
  const attrs = rPr.attrs || {};
  const rawLatin = resolveThemeFontToken(
    getPath(rPr, ['a:latin', 'attrs', 'typeface']) as string | undefined,
    themeFonts
  );
  const rawEa = resolveThemeFontToken(
    getPath(rPr, ['a:ea', 'attrs', 'typeface']) as string | undefined,
    themeFonts
  );
  const szRaw = attrs.sz !== undefined ? parseInt(String(attrs.sz), 10) : NaN;
  const spcRaw = attrs.spc !== undefined ? parseInt(String(attrs.spc), 10) : NaN;
  const baseRaw = attrs.baseline !== undefined ? parseInt(String(attrs.baseline), 10) : NaN;

  return {
    latinFont: rawLatin || undefined,
    eaFont: rawEa || undefined,
    size: Number.isFinite(szRaw) && szRaw > 0 ? szRaw / 100 : undefined,
    charSpacingPx: Number.isFinite(spcRaw) ? spcRaw / 100 : undefined,
    baseline: Number.isFinite(baseRaw) && baseRaw !== 0 ? baseRaw : undefined
  };
}

function normalizeAlign(rawAlign: string | undefined, fallback: 'l' | 'ctr'): 'l' | 'ctr' | 'r' | 'just' | 'dist' {
  if (!rawAlign) return fallback;
  switch (rawAlign) {
    case 'l':
      return 'l';
    case 'ctr':
      return 'ctr';
    case 'r':
      return 'r';
    case 'just':
    case 'justLow':
    case 'thaiDist':
      return 'just';
    case 'dist':
      return 'dist';
    default:
      return fallback;
  }
}

function findInheritedPlaceholderNodes(node: any): any[] {
  const chain: any[] = [];
  const ctx = node?.ctx;
  const type = node?.type;
  const idx = node?.idx;
  if (!ctx || (!type && !idx)) return chain;
  const findIn = (container: any) => {
    if (!container) return null;
    if (type && typeof container.getNodeByType === 'function') {
      const hit = container.getNodeByType(type);
      if (hit) return hit;
    }
    if (idx && typeof container.getNodeByIdx === 'function') {
      return container.getNodeByIdx(idx) || null;
    }
    return null;
  };
  if (ctx.slideType === 'slide') {
    const masterHit = findIn(ctx.slideLayout?.slideMaster);
    if (masterHit) chain.push(masterHit);
    const layoutHit = findIn(ctx.slideLayout);
    if (layoutHit) chain.push(layoutHit);
  } else if (ctx.slideType === 'slideLayout') {
    const masterHit = findIn(ctx.slideMaster);
    if (masterHit) chain.push(masterHit);
  }
  return chain;
}

function collectInheritedDefRPrChain(node: any, txBodySource: RawXmlNode | undefined, levelZeroBased: number): RawXmlNode[] {
  const lvlKey = `a:lvl${levelZeroBased + 1}pPr`;
  const list: RawXmlNode[] = [];
  const ctx = node?.ctx;
  const master =
    ctx?.slideType === 'slide'
      ? ctx.slideLayout?.slideMaster
      : ctx?.slideType === 'slideLayout'
        ? ctx.slideMaster
        : ctx;

  const defTs = getPath(master, ['pptx', 'defaultTextStyleSource', lvlKey, 'a:defRPr']);
  if (defTs) list.push(defTs);

  const txStyles = getPath(master, ['source', 'p:sldMaster', 'p:txStyles']);
  if (txStyles) {
    const isTitle = ['title', 'ctrTitle', 'subTitle'].includes(String(node?.type || ''));
    const isBody = ['body', 'obj'].includes(String(node?.type || '')) || (!isTitle && Boolean(node?.idx));
    const bucket = isTitle ? 'p:titleStyle' : isBody ? 'p:bodyStyle' : !node?.isTextBox ? 'p:otherStyle' : '';
    if (bucket) {
      const masterDef = getPath(txStyles, [bucket, lvlKey, 'a:defRPr']);
      if (masterDef) list.push(masterDef);
    }
  }

  for (const ph of findInheritedPlaceholderNodes(node)) {
    const phDef = getPath(ph, ['textBody', 'source', 'a:lstStyle', lvlKey, 'a:defRPr']);
    if (phDef) list.push(phDef);
  }

  const localLstDef = getPath(txBodySource, ['a:lstStyle', lvlKey, 'a:defRPr']);
  if (localLstDef) list.push(localLstDef);

  return list;
}

function collectInheritedPPrChain(node: any, txBodySource: RawXmlNode | undefined, levelZeroBased: number): RawXmlNode[] {
  const lvlKey = `a:lvl${levelZeroBased + 1}pPr`;
  const list: RawXmlNode[] = [];
  const ctx = node?.ctx;
  const master =
    ctx?.slideType === 'slide'
      ? ctx.slideLayout?.slideMaster
      : ctx?.slideType === 'slideLayout'
        ? ctx.slideMaster
        : ctx;

  if (node?.isTextBox) {
    const defPPr = getPath(master, ['pptx', 'defaultTextStyleSource', lvlKey]);
    if (defPPr) list.push(defPPr);
  } else {
    const otherPPr = getPath(master, ['source', 'p:sldMaster', 'p:txStyles', 'p:otherStyle', lvlKey]);
    if (otherPPr) list.push(otherPPr);
  }

  const type = String(node?.type || '');
  if (['title', 'ctrTitle', 'subTitle'].includes(type)) {
    const titlePPr = getPath(master, ['source', 'p:sldMaster', 'p:txStyles', 'p:titleStyle', lvlKey]);
    if (titlePPr) list.push(titlePPr);
  } else if (['body', 'obj'].includes(type) || Boolean(node?.idx)) {
    const bodyPPr = getPath(master, ['source', 'p:sldMaster', 'p:txStyles', 'p:bodyStyle', lvlKey]);
    if (bodyPPr) list.push(bodyPPr);
  }

  for (const ph of findInheritedPlaceholderNodes(node)) {
    const phPPr = getPath(ph, ['textBody', 'source', 'a:lstStyle', lvlKey]);
    if (phPPr) list.push(phPPr);
  }

  const localLstPPr = getPath(txBodySource, ['a:lstStyle', lvlKey]);
  if (localLstPPr) list.push(localLstPPr);

  return list;
}

function buildFontFamilyCss(latinFont?: string, eaFont?: string): string {
  const families: string[] = [];
  const pushUnique = (name?: string) => {
    if (!name) return;
    const cleaned = name.replace(/^["']+|["']+$/g, '').trim();
    if (!cleaned || cleaned.startsWith('+')) return;
    const quoted = /[\s\u4e00-\u9fff]/.test(cleaned) ? `"${cleaned}"` : cleaned;
    if (!families.includes(quoted)) families.push(quoted);
  };
  pushUnique(latinFont);
  pushUnique(eaFont);
  if (!families.length || (latinFont && WEAK_GENERIC_FONTS.has(latinFont) && !eaFont)) {
    pushUnique('Microsoft YaHei');
    pushUnique('PingFang SC');
  } else {
    pushUnique('Microsoft YaHei');
  }
  families.push('sans-serif');
  return families.join(', ');
}

function patchParagraphModel(
  pObj: any,
  pSource: RawXmlNode | undefined,
  node: any,
  txBodySource: RawXmlNode | undefined,
  themeFonts: ThemeFontMap,
  fallbackAlign: 'l' | 'ctr'
): ParagraphMeta {
  const pPr = (getPath(pSource, ['a:pPr']) || {}) as RawXmlNode;
  const levelRaw = pPr?.attrs?.lvl !== undefined ? parseInt(String(pPr.attrs.lvl), 10) : 0;
  const level = Number.isFinite(levelRaw) && levelRaw >= 0 ? levelRaw : 0;

  const inheritedPPrs = node ? collectInheritedPPrChain(node, txBodySource, level) : [];
  const allPPrs = [...inheritedPPrs, pPr];

  let resolvedRawAlign: string | undefined;
  let hasBuNone = false;
  let hasExplicitBullet = false;
  let lnSpcPct: number | undefined;
  let lnSpcPts: number | undefined;

  for (const curPPr of allPPrs) {
    if (!curPPr || typeof curPPr !== 'object') continue;
    if (curPPr.attrs?.algn) {
      resolvedRawAlign = String(curPPr.attrs.algn);
    }
    if (curPPr['a:buNone'] !== undefined) {
      hasBuNone = true;
      hasExplicitBullet = false;
    }
    if (curPPr['a:buChar'] !== undefined || curPPr['a:buAutoNum'] !== undefined) {
      hasExplicitBullet = true;
      hasBuNone = false;
    }
    const pctVal = getPath(curPPr, ['a:lnSpc', 'a:spcPct', 'attrs', 'val']);
    const ptsVal = getPath(curPPr, ['a:lnSpc', 'a:spcPts', 'attrs', 'val']);
    if (pctVal !== undefined) {
      const parsed = parseInt(String(pctVal), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        lnSpcPct = parsed / 100000;
        lnSpcPts = undefined;
      }
    } else if (ptsVal !== undefined) {
      const parsed = parseInt(String(ptsVal), 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        lnSpcPts = parsed / 100;
        lnSpcPct = undefined;
      }
    }
  }

  if (!resolvedRawAlign) {
    resolvedRawAlign = pObj?.props?.align || pObj?.inheritProps?.align;
  }
  const align = normalizeAlign(resolvedRawAlign, fallbackAlign);

  // Prevent pptx-preview from defaulting missing/justified `align` to `"center"`
  if (pObj?.props) {
    pObj.props.align = align === 'just' ? 'l' : align;
  }

  // Prevent inherited master/layout bullets from leaking when `<a:buNone/>` is active
  if (hasBuNone && !hasExplicitBullet) {
    if (pObj?.props) {
      delete pObj.props.buChar;
      delete pObj.props.buAutoNum;
    }
    if (pObj?.inheritProps) {
      delete pObj.inheritProps.buChar;
      delete pObj.inheritProps.buAutoNum;
    }
  }

  // Reconstruct ordered runs including `<a:tab/>` and `<a:fld>` (slide numbers / dates)
  const inheritedDefRPrs = node ? collectInheritedDefRPrChain(node, txBodySource, level) : [];
  if (pPr?.['a:defRPr']) inheritedDefRPrs.push(pPr['a:defRPr'] as RawXmlNode);

  let baseLatin: string | undefined = themeFonts.minor.latin;
  let baseEa: string | undefined = themeFonts.minor.ea;
  if (['title', 'ctrTitle'].includes(String(node?.type || ''))) {
    baseLatin = themeFonts.major.latin;
    baseEa = themeFonts.major.ea;
  }
  let baseSize: number | undefined = pObj?.inheritRProps?.size;
  for (const defR of inheritedDefRPrs) {
    const info = extractRPrFontsAndMetrics(defR, themeFonts);
    if (info.latinFont) baseLatin = info.latinFont;
    if (info.eaFont) baseEa = info.eaFont;
    if (info.size) baseSize = info.size;
  }

  const endParaInfo = extractRPrFontsAndMetrics(
    getPath(pSource, ['a:endParaRPr']) as RawXmlNode | undefined,
    themeFonts
  );

  // Rebuild `pObj.rows` when `<a:tab>` or `<a:fld>` exists in `pSource`
  if (pSource && (pSource['a:tab'] !== undefined || pSource['a:fld'] !== undefined) && Array.isArray(pObj?.rows)) {
    const rawRuns = asArray<any>(pSource['a:r']).map(item => ({ kind: 'r' as const, node: item, order: Number(item?.attrs?.order ?? 0) }));
    const rawBrs = asArray<any>(pSource['a:br']).map(item => ({ kind: 'br' as const, node: item, order: Number(item?.attrs?.order ?? 0) }));
    const rawTabs = asArray<any>(pSource['a:tab']).map(item => ({ kind: 'tab' as const, node: item, order: Number(item?.attrs?.order ?? 0) }));
    const rawFlds = asArray<any>(pSource['a:fld']).map(item => ({ kind: 'fld' as const, node: item, order: Number(item?.attrs?.order ?? 0) }));
    const merged = [...rawRuns, ...rawBrs, ...rawTabs, ...rawFlds].sort((a, b) => a.order - b.order);

    const rebuiltRows: any[] = [];
    let origRunIdx = 0;
    const origNonBrRuns = pObj.rows.filter((r: any) => !r?.isBr);
    for (const entry of merged) {
      if (entry.kind === 'br') {
        rebuiltRows.push({ isBr: true, __rawNode: entry.node });
      } else if (entry.kind === 'tab') {
        rebuiltRows.push({ props: {}, text: '\u00A0\u00A0\u00A0\u00A0', __isTab: true, __rawNode: entry.node });
      } else if (entry.kind === 'fld') {
        const fldText = getPath(entry.node, ['a:t']);
        const rPr = getPath(entry.node, ['a:rPr']) as RawXmlNode | undefined;
        const info = extractRPrFontsAndMetrics(rPr, themeFonts);
        rebuiltRows.push({
          props: { size: info.size || baseSize },
          text: typeof fldText === 'string' || typeof fldText === 'number' ? String(fldText) : '',
          __rawRPr: rPr
        });
      } else {
        const existing = origNonBrRuns[origRunIdx++] || { props: {}, text: getPath(entry.node, ['a:t']) || '' };
        existing.__rawRPr = getPath(entry.node, ['a:rPr']);
        rebuiltRows.push(existing);
      }
    }
    pObj.rows = rebuiltRows;
  } else if (pSource && Array.isArray(pObj?.rows)) {
    const rawRuns = asArray<any>(pSource['a:r']);
    let rIdx = 0;
    for (const row of pObj.rows) {
      if (!row?.isBr) {
        row.__rawRPr = getPath(rawRuns[rIdx++], ['a:rPr']);
      }
    }
  }

  const runsMeta: InlineRunMeta[] = asArray<any>(pObj?.rows).map(row => {
    if (row?.isBr) {
      return { isBr: true, text: '' };
    }
    const rInfo = extractRPrFontsAndMetrics(row?.__rawRPr, themeFonts);
    const runSize = rInfo.size || row?.props?.size || baseSize || 18;
    const latinFont = rInfo.latinFont || (row?.props?.typeface ? String(row.props.typeface) : undefined) || baseLatin;
    const eaFont = rInfo.eaFont || (row?.props?.typeface ? String(row.props.typeface) : undefined) || baseEa;
    return {
      isTab: Boolean(row?.__isTab),
      text: decodeXmlText(row?.text),
      size: runSize,
      latinFont,
      eaFont,
      charSpacingPx: rInfo.charSpacingPx,
      baseline: rInfo.baseline
    };
  });

  const mergedPProps = { ...(pObj?.inheritProps || {}), ...(pObj?.props || {}) };
  return {
    align,
    hasBuNone,
    lnSpcPct,
    lnSpcPts,
    spaceBeforePx: Number(mergedPProps.spaceBefore) || 0,
    spaceAfterPx: Number(mergedPProps.spaceAfter) || 0,
    endParaSize: endParaInfo.size || baseSize || 18,
    runs: runsMeta
  };
}

function parseCoordUnitConverter(vals: number[], allowWpsTwips: boolean): (v: number) => number {
  const maxAbs = vals.reduce((m, v) => Math.max(m, Number.isFinite(v) ? Math.abs(v) : 0), 0);
  if (allowWpsTwips && maxAbs > 0 && maxAbs <= 25000) {
    return (v: number) => v / 20;
  }
  return (v: number) => v / 12700;
}

/**
 * Fixes a critical `pptx-preview@1.0.7` group coordinate bug where any group child at `x="0"`
 * (or `|x| <= 20000` EMU, <= 1.57pt) had `u(0) === "point"`, causing `y`, `cx` (width), and `cy` (height)
 * to be divided by `20` instead of `12700` (exploding child dimensions & offsets by 635x!).
 */
function recomputeGroupTreeGeometry(groupNode: any, parentGroup: any | null, isWps: boolean): void {
  if (!groupNode || typeof groupNode !== 'object') return;
  const xfrm = getPath(groupNode, ['source', 'p:grpSpPr', 'a:xfrm']) as RawXmlNode | undefined;
  if (xfrm) {
    const offX = parseInt(String(getPath(xfrm, ['a:off', 'attrs', 'x']) ?? '0'), 10) || 0;
    const offY = parseInt(String(getPath(xfrm, ['a:off', 'attrs', 'y']) ?? '0'), 10) || 0;
    const extCx = parseInt(String(getPath(xfrm, ['a:ext', 'attrs', 'cx']) ?? '0'), 10) || 0;
    const extCy = parseInt(String(getPath(xfrm, ['a:ext', 'attrs', 'cy']) ?? '0'), 10) || 0;
    const convOwn = parseCoordUnitConverter([offX, offY, extCx, extCy], Boolean(parentGroup && isWps));

    const chOffX = parseInt(String(getPath(xfrm, ['a:chOff', 'attrs', 'x']) ?? '0'), 10) || 0;
    const chOffY = parseInt(String(getPath(xfrm, ['a:chOff', 'attrs', 'y']) ?? '0'), 10) || 0;
    const chExtCx = parseInt(String(getPath(xfrm, ['a:chExt', 'attrs', 'cx']) ?? '0'), 10) || 0;
    const chExtCy = parseInt(String(getPath(xfrm, ['a:chExt', 'attrs', 'cy']) ?? '0'), 10) || 0;
    const convCh = parseCoordUnitConverter([chOffX, chOffY, chExtCx, chExtCy], isWps);

    groupNode.offset = { x: Math.round(convOwn(offX)), y: Math.round(convOwn(offY)) };
    groupNode.extend = { w: Math.round(convOwn(extCx)), h: Math.round(convOwn(extCy)) };
    groupNode.chOffset = { x: Math.round(convCh(chOffX)), y: Math.round(convCh(chOffY)) };
    groupNode.chExtend = { w: Math.round(convCh(chExtCx)), h: Math.round(convCh(chExtCy)) };

    if (parentGroup && parentGroup.chExtend) {
      const sx = parentGroup.chExtend.w === 0 ? 0 : parentGroup.extend.w / parentGroup.chExtend.w;
      const sy = parentGroup.chExtend.h === 0 ? 0 : parentGroup.extend.h / parentGroup.chExtend.h;
      groupNode.extend.w = groupNode.extend.w * sx;
      groupNode.extend.h = groupNode.extend.h * sy;
      groupNode.offset.x = (groupNode.offset.x - parentGroup.chOffset.x) * sx;
      groupNode.offset.y = (groupNode.offset.y - parentGroup.chOffset.y) * sy;
    }
  }

  for (const child of asArray<any>(groupNode.nodes)) {
    if (!child || typeof child !== 'object') continue;
    if ('chExtend' in child) {
      recomputeGroupTreeGeometry(child, groupNode, isWps);
      continue;
    }
    const cXfrm = (getPath(child, ['source', 'p:spPr', 'a:xfrm']) ||
      getPath(child, ['source', 'p:xfrm'])) as RawXmlNode | undefined;
    if (!cXfrm || !groupNode.chExtend) continue;
    const cxOff = parseInt(String(getPath(cXfrm, ['a:off', 'attrs', 'x']) ?? '0'), 10) || 0;
    const cyOff = parseInt(String(getPath(cXfrm, ['a:off', 'attrs', 'y']) ?? '0'), 10) || 0;
    const cxExt = parseInt(String(getPath(cXfrm, ['a:ext', 'attrs', 'cx']) ?? '0'), 10) || 0;
    const cyExt = parseInt(String(getPath(cXfrm, ['a:ext', 'attrs', 'cy']) ?? '0'), 10) || 0;
    const convChild = parseCoordUnitConverter([cxOff, cyOff, cxExt, cyExt], isWps);

    const rawX = Math.round(convChild(cxOff));
    const rawY = Math.round(convChild(cyOff));
    const rawW = Math.round(convChild(cxExt));
    const rawH = Math.round(convChild(cyExt));
    const sx = groupNode.chExtend.w === 0 ? 0 : groupNode.extend.w / groupNode.chExtend.w;
    const sy = groupNode.chExtend.h === 0 ? 0 : groupNode.extend.h / groupNode.chExtend.h;

    child.extend = { w: rawW * sx, h: rawH * sy };
    child.offset = {
      x: (rawX - groupNode.chOffset.x) * sx,
      y: (rawY - groupNode.chOffset.y) * sy
    };
  }
}

function patchShapeNode(node: any, themeFonts: ThemeFontMap, isWps = false, isInsideGroup = false): void {
  if (!node || typeof node !== 'object') return;

  if (!isInsideGroup && 'chExtend' in node) {
    recomputeGroupTreeGeometry(node, null, isWps);
  }

  // Recurse into group shapes & SmartArt diagrams
  if (Array.isArray(node.nodes)) {
    const childInGroup = isInsideGroup || 'chExtend' in node;
    for (const child of node.nodes) {
      patchShapeNode(child, themeFonts, isWps, childInGroup);
    }
  }

  // Patch Tables (1-column gridCol object bug + cell paragraph alignment & typography)
  if (Array.isArray(node.tr) && node.tableGrid) {
    if (!Array.isArray(node.tableGrid.gridCol) || node.tableGrid.gridCol.length === 0) {
      const rawCols = asArray<RawXmlNode>(
        getPath(node, ['source', 'a:graphic', 'a:graphicData', 'a:tbl', 'a:tblGrid', 'a:gridCol'])
      );
      node.tableGrid.gridCol = rawCols.map(col => {
        const w = parseInt(String(col?.attrs?.w || '0'), 10);
        return { width: Number.isFinite(w) && w > 0 ? w / 12700 : 60 };
      });
    }
    const rawTrs = asArray<RawXmlNode>(
      getPath(node, ['source', 'a:graphic', 'a:graphicData', 'a:tbl', 'a:tr'])
    );
    node.tr.forEach((trObj: any, rIdx: number) => {
      const rawTds = asArray<RawXmlNode>(getPath(rawTrs[rIdx], ['a:tc']));
      asArray<any>(trObj?.td).forEach((tdObj: any, cIdx: number) => {
        const rawTc = rawTds[cIdx];
        const rawTxBody = getPath(rawTc, ['a:txBody']) as RawXmlNode | undefined;
        const rawPs = asArray<RawXmlNode>(getPath(rawTxBody, ['a:p']));
        const paras = asArray<any>(tdObj?.paragraphs);
        const pMetas = paras.map((pObj, pIdx) =>
          patchParagraphModel(pObj, rawPs[pIdx], null, rawTxBody, themeFonts, 'l')
        );
        tdObj.__csMeta = {
          wrap: getPath(rawTc, ['a:tcPr', 'attrs', 'horzOverflow']) === 'overflow' ? 'none' : 'square',
          hasSpAutoFit: false,
          hasNormAutofit: false,
          defaultTopAnchor: false,
          boxLeft: 0,
          boxTop: 0,
          boxWidth: 0,
          boxHeight: Number(trObj?.props?.height) || 0,
          fontScale: 1,
          lnSpcReduction: 0,
          isTableCell: true,
          paragraphs: pMetas
        } satisfies TextBodyMeta;
      });
    });
  }

  // Patch Shape textBody
  const tb = node.textBody;
  if (!tb || !Array.isArray(tb.paragraphs) || tb.paragraphs.length === 0) return;

  const txSource = tb.source as RawXmlNode | undefined;
  const bodyPr = (getPath(txSource, ['a:bodyPr']) || {}) as RawXmlNode;
  const inheritedPlaceholders = findInheritedPlaceholderNodes(node);

  let rawWrap: string | undefined;
  let explicitAnchor: string | undefined;
  let anchorCtr = false;
  let hasSpAutoFit = false;
  let hasNormAutofit = false;

  for (const ph of inheritedPlaceholders) {
    const phBp = getPath(ph, ['textBody', 'source', 'a:bodyPr']) as RawXmlNode | undefined;
    if (!phBp) continue;
    if (phBp.attrs?.wrap) rawWrap = String(phBp.attrs.wrap);
    if (phBp.attrs?.anchor) explicitAnchor = String(phBp.attrs.anchor);
    if (phBp.attrs?.anchorCtr === '1') anchorCtr = true;
    if (phBp['a:spAutoFit'] !== undefined) {
      hasSpAutoFit = true;
      hasNormAutofit = false;
    } else if (phBp['a:normAutofit'] !== undefined) {
      hasNormAutofit = true;
      hasSpAutoFit = false;
    } else if (phBp['a:noAutofit'] !== undefined) {
      hasSpAutoFit = false;
      hasNormAutofit = false;
    }
  }

  if (bodyPr.attrs?.wrap) rawWrap = String(bodyPr.attrs.wrap);
  if (bodyPr.attrs?.anchor) explicitAnchor = String(bodyPr.attrs.anchor);
  if (bodyPr.attrs?.anchorCtr === '1') anchorCtr = true;
  if (bodyPr['a:spAutoFit'] !== undefined) {
    hasSpAutoFit = true;
    hasNormAutofit = false;
  } else if (bodyPr['a:normAutofit'] !== undefined) {
    hasNormAutofit = true;
    hasSpAutoFit = false;
  } else if (bodyPr['a:noAutofit'] !== undefined) {
    hasSpAutoFit = false;
    hasNormAutofit = false;
  }

  const wrap: 'none' | 'square' = rawWrap === 'none' ? 'none' : 'square';
  const nodeType = String(node.type || '');
  const isGeometricNonPlaceholderShape = !node.isTextBox && !nodeType && !node.idx;
  const fallbackAlign: 'l' | 'ctr' =
    anchorCtr || nodeType === 'ctrTitle' || nodeType === 'subTitle' || isGeometricNonPlaceholderShape
      ? 'ctr'
      : 'l';

  const defaultTopAnchor =
    !explicitAnchor &&
    nodeType !== 'ctrTitle' &&
    (Boolean(node.isTextBox) || hasSpAutoFit || Boolean(nodeType) || Boolean(node.idx));

  const mergedBodyProps = { ...(tb.inheritProps || {}), ...(tb.props || {}) };
  const fontScale = Number(mergedBodyProps?.normAutofit?.fontScale) || 1;
  const lnSpcReduction = Number(mergedBodyProps?.normAutofit?.lnSpcReduction) || 0;

  const rawPs = asArray<RawXmlNode>(getPath(txSource, ['a:p']));
  const pMetas = tb.paragraphs.map((pObj: any, idx: number) =>
    patchParagraphModel(pObj, rawPs[idx], node, txSource, themeFonts, fallbackAlign)
  );

  tb.__csMeta = {
    wrap,
    hasSpAutoFit,
    hasNormAutofit,
    defaultTopAnchor,
    explicitAnchor,
    boxLeft: 0,
    boxTop: 0,
    boxWidth: Number(node.extend?.w) || 0,
    boxHeight: Number(node.extend?.h) || 0,
    fontScale,
    lnSpcReduction,
    paragraphs: pMetas
  } satisfies TextBodyMeta;
}

const ELEMENT_META_MAP = new WeakMap<HTMLElement, TextBodyMeta>();

function applyTextWrapperDomFixes(tw: HTMLElement, meta: TextBodyMeta): void {
  const baseLeft = parseFloat(tw.style.left || '0') || 0;
  const baseTop = parseFloat(tw.style.top || '0') || 0;
  const baseW = parseFloat(tw.style.width || '0') || meta.boxWidth;
  meta.boxLeft = baseLeft;
  if (baseW > 0) meta.boxWidth = baseW;

  // Fix 1: Top vertical anchor for textboxes, placeholders, and spAutoFit shapes without explicit `anchor="ctr"` / `"b"`
  if (!meta.isTableCell && meta.defaultTopAnchor) {
    // In `pptx-preview`, non-textbox shapes without explicit anchor were shifted to `top + h/2` with `translateY(-50%)`
    const hadCenterTranslate = tw.style.transform.includes('translateY(-50%)');
    if (hadCenterTranslate) {
      const recoveredTop = Math.max(0, baseTop - meta.boxHeight / 2);
      tw.style.top = `${recoveredTop}px`;
      tw.style.transform = tw.style.transform.replace(/translateY\(-50%\)/g, '').trim();
    }
  }

  const hasVerticalCenter = tw.style.transform.includes('translateY(-50%)');

  // Fix 2: `wrap="none"` — single-line / explicit-break-only boxes must NEVER wrap at box width
  if (!meta.isTableCell && meta.wrap === 'none') {
    tw.style.overflow = 'visible';
    const nonEmptyAligns = meta.paragraphs.map(p => p.align);
    const allCenter = nonEmptyAligns.length > 0 && nonEmptyAligns.every(a => a === 'ctr');
    const allRight = nonEmptyAligns.length > 0 && nonEmptyAligns.every(a => a === 'r');

    if (allCenter && baseW > 0) {
      tw.style.left = `${baseLeft + baseW / 2}px`;
      tw.style.width = 'max-content';
      tw.style.minWidth = `${baseW}px`;
      tw.style.transform = hasVerticalCenter ? 'translate(-50%, -50%)' : 'translateX(-50%)';
    } else if (allRight && baseW > 0) {
      tw.style.left = `${baseLeft + baseW}px`;
      tw.style.width = 'max-content';
      tw.style.minWidth = `${baseW}px`;
      tw.style.transform = hasVerticalCenter ? 'translate(-100%, -50%)' : 'translateX(-100%)';
    } else {
      tw.style.width = 'max-content';
      if (baseW > 0) tw.style.minWidth = `${baseW}px`;
    }
  }

  // Fix 3: Paragraph & Run typography
  const pWrappers = Array.from(tw.children).filter(
    (ch): ch is HTMLElement => ch instanceof HTMLElement && ch.tagName === 'DIV'
  );
  const lnSpcFactor = Math.max(0.62, 1 - (meta.lnSpcReduction || 0));

  pWrappers.forEach((pWrapDiv, pIdx) => {
    const pMeta = meta.paragraphs[pIdx];
    if (!pMeta) return;

    // Remove pptx-preview's bogus `margin: Math.floor(0.2 * u())px 0 0 0` on every paragraph
    pWrapDiv.style.margin = '0';
    const padTop = pIdx === 0 ? 0 : Math.floor(pMeta.spaceBeforePx);
    const padBottom = pIdx === pWrappers.length - 1 ? 0 : Math.floor(pMeta.spaceAfterPx);
    pWrapDiv.style.padding = `${padTop}px 0 ${padBottom}px 0`;

    const pEl = pWrapDiv.querySelector('p');
    if (!(pEl instanceof HTMLElement)) return;

    // Exact paragraph horizontal alignment
    switch (pMeta.align) {
      case 'l':
        pEl.style.textAlign = 'left';
        pEl.style.textAlignLast = '';
        break;
      case 'ctr':
        pEl.style.textAlign = 'center';
        pEl.style.textAlignLast = '';
        break;
      case 'r':
        pEl.style.textAlign = 'right';
        pEl.style.textAlignLast = '';
        break;
      case 'just':
        pEl.style.textAlign = 'justify';
        pEl.style.textAlignLast = 'left';
        break;
      case 'dist':
        pEl.style.textAlign = 'justify';
        pEl.style.textAlignLast = 'justify';
        break;
    }

    // Exact whitespace & wrapping rules
    if (meta.wrap === 'none') {
      pEl.style.whiteSpace = 'pre';
      pEl.style.wordBreak = 'normal';
      pEl.style.overflowWrap = 'normal';
    } else {
      pEl.style.whiteSpace = 'pre-wrap';
      pEl.style.wordBreak = 'normal';
      pEl.style.overflowWrap = 'break-word';
    }

    // Exact line-height (PowerPoint 100% single spacing ≈ 1.18–1.20x em, plus exact `<a:spcPts>` support)
    if (pMeta.lnSpcPts && pMeta.lnSpcPts > 0) {
      pEl.style.lineHeight = `${(pMeta.lnSpcPts * lnSpcFactor).toFixed(2)}px`;
    } else if (pMeta.lnSpcPct && pMeta.lnSpcPct > 0) {
      pEl.style.lineHeight = `${(pMeta.lnSpcPct * 1.16 * lnSpcFactor).toFixed(3)}`;
    } else {
      pEl.style.lineHeight = `${(1.18 * lnSpcFactor).toFixed(3)}`;
    }

    // Empty spacer paragraph height fix (`a:endParaRPr`)
    if (pMeta.runs.length === 0) {
      const spacerPx = (pMeta.endParaSize || 18) * (meta.fontScale || 1);
      pEl.style.fontSize = `${spacerPx}px`;
      const nbsp = pEl.firstElementChild;
      if (nbsp instanceof HTMLElement) {
        nbsp.style.fontSize = `${spacerPx}px`;
      }
      return;
    }

    // Fix inline runs (`<span>` / `<br>`)
    const domChildren = Array.from(pEl.children) as HTMLElement[];
    const hasBulletPrefix = domChildren.length === pMeta.runs.length + 1;
    const offset = hasBulletPrefix ? 1 : 0;

    if (hasBulletPrefix && domChildren[0]) {
      domChildren[0].style.marginRight = '6px';
      domChildren[0].style.whiteSpace = 'pre';
    }

    let maxRunBasePx = 0;
    pMeta.runs.forEach((rMeta, rIdx) => {
      const el = domChildren[offset + rIdx];
      if (!el || rMeta.isBr || el.tagName === 'BR') return;

      const basePx = (rMeta.size || 18) * (meta.fontScale || 1);
      if (basePx > maxRunBasePx) maxRunBasePx = basePx;
      el.textContent = rMeta.text;
      el.style.fontFamily = buildFontFamilyCss(rMeta.latinFont, rMeta.eaFont);
      el.style.wordBreak = 'inherit';
      el.style.overflowWrap = 'inherit';
      el.style.whiteSpace = 'inherit';

      // Undo pptx-preview's bogus `-0.04 * h` letter-spacing and `0.85x` SimSun/SimHei shrink
      if (rMeta.charSpacingPx !== undefined) {
        el.style.letterSpacing = `${rMeta.charSpacingPx}px`;
      } else {
        el.style.letterSpacing = '';
      }

      // Superscript / subscript (`baseline`)
      if (rMeta.baseline && rMeta.baseline !== 0) {
        el.style.fontSize = `${(basePx * 0.64).toFixed(2)}px`;
        el.style.verticalAlign = rMeta.baseline > 0 ? 'super' : 'sub';
        el.style.lineHeight = '0';
      } else {
        el.style.fontSize = `${basePx.toFixed(2)}px`;
      }
    });
    if (maxRunBasePx > 0) {
      pEl.style.fontSize = `${maxRunBasePx.toFixed(2)}px`;
    }
  });

  ELEMENT_META_MAP.set(tw, meta);
  tw.dataset.csPptxFixed = '1';
}

function patchRenderedNodeDom(node: any, el: HTMLElement | null | undefined): void {
  if (!node || !(el instanceof HTMLElement)) return;

  // Group shapes & SmartArt diagrams: match child DOM elements to rendered child nodes in order
  if (Array.isArray(node.nodes) && (el.classList.contains('group') || el.classList.contains('smart-chart-diagram'))) {
    const isDiagram = el.classList.contains('smart-chart-diagram');
    const renderedChildNodes = node.nodes.filter(
      (ch: any) => ch && ('path' in ch || 'textBody' in ch || (!isDiagram && 'chExtend' in ch))
    );
    const domChildren = Array.from(el.children) as HTMLElement[];
    const count = Math.min(renderedChildNodes.length, domChildren.length);
    for (let i = 0; i < count; i++) {
      patchRenderedNodeDom(renderedChildNodes[i], domChildren[i]);
    }
    return;
  }

  // Table nodes: fix full table width, merged `colspan` cell widths, and cell `.text-wrapper`
  if (Array.isArray(node.tr) && node.tableGrid) {
    const tableEl = el.querySelector('table');
    const gridCols: { width: number }[] = asArray(node.tableGrid.gridCol);
    if (tableEl instanceof HTMLTableElement) {
      const totalGridW = gridCols.reduce((sum, c) => sum + (Number(c?.width) || 0), 0);
      if (totalGridW > 0) {
        tableEl.style.width = `${totalGridW}px`;
      } else if (node.extend?.w > 0) {
        tableEl.style.width = `${node.extend.w}px`;
      }
      tableEl.style.tableLayout = 'fixed';

      const trEls = Array.from(tableEl.rows);
      node.tr.forEach((trObj: any, rIdx: number) => {
        const trEl = trEls[rIdx];
        if (!trEl) return;
        let domCellIdx = 0;
        asArray<any>(trObj?.td).forEach((tdObj: any, colIdx: number) => {
          if (tdObj?.props?.vMerge || tdObj?.props?.hMerge) return;
          const tdEl = trEl.cells[domCellIdx++];
          if (!tdEl) return;
          const span = Math.max(1, parseInt(String(tdObj?.props?.gridSpan || '1'), 10) || 1);
          if (span > 1 && gridCols.length > 0) {
            let spanW = 0;
            for (let k = 0; k < span; k++) {
              spanW += Number(gridCols[colIdx + k]?.width) || 30;
            }
            if (spanW > 0) tdEl.style.width = `${spanW}px`;
          }
          tdEl.style.boxSizing = 'border-box';
          const tw = tdEl.querySelector(':scope > .text-wrapper');
          if (tw instanceof HTMLElement && tdObj?.__csMeta) {
            applyTextWrapperDomFixes(tw, tdObj.__csMeta);
          }
        });
      });
    }
    return;
  }

  // Regular Shape `.text-wrapper`
  if (node.textBody?.__csMeta) {
    const tw = el.querySelector(':scope > .text-wrapper');
    if (tw instanceof HTMLElement) {
      applyTextWrapperDomFixes(tw, node.textBody.__csMeta);
    }
  }
}

function scaleWrapperTypography(tw: HTMLElement, factor: number): void {
  const els = tw.querySelectorAll<HTMLElement>('p, span');
  els.forEach(item => {
    const curFs = parseFloat(item.style.fontSize || '');
    if (Number.isFinite(curFs) && curFs > 0) {
      item.style.fontSize = `${(curFs * factor).toFixed(2)}px`;
    }
    const lh = item.style.lineHeight || '';
    if (lh.endsWith('px')) {
      const curLh = parseFloat(lh);
      if (Number.isFinite(curLh) && curLh > 0) {
        item.style.lineHeight = `${(curLh * factor).toFixed(2)}px`;
      }
    }
  });
}

/**
 * Post-render live DOM measurement pass in the unscaled `pptx.width x pptx.height` space:
 * 1. Prevents 1-line PowerPoint text boxes from wrapping 1-2 trailing characters onto a 2nd line
 *    when browser glyph metrics are slightly wider (<= 18%) than Windows GDI / PowerPoint.
 * 2. Auto-fits fixed-height boxes (`!hasSpAutoFit`) that overflow vertically due to browser line metrics.
 */
function autoFitRenderedSlideDom(slideWrapper: HTMLElement): void {
  const wrappers = slideWrapper.querySelectorAll<HTMLElement>('.text-wrapper[data-cs-pptx-fixed="1"]');
  wrappers.forEach(tw => {
    const meta = ELEMENT_META_MAP.get(tw);
    if (!meta || meta.isTableCell || meta.wrap === 'none') return;

    const nonEmptyParas = meta.paragraphs.filter(p => p.runs.some(r => r.text.trim().length > 0));
    const hasExplicitBr = meta.paragraphs.some(p => p.runs.some(r => r.isBr));
    let maxFontPx = 12;
    for (const p of meta.paragraphs) {
      for (const r of p.runs) {
        if (r.size) maxFontPx = Math.max(maxFontPx, r.size * (meta.fontScale || 1));
      }
    }

    // Pass 1: Single-line tight box anti-wrap guard
    if (
      meta.paragraphs.length === 1 &&
      nonEmptyParas.length === 1 &&
      !hasExplicitBr &&
      meta.boxHeight > 0 &&
      meta.boxHeight <= maxFontPx * 2.15
    ) {
      const pEl = tw.querySelector('p');
      if (pEl instanceof HTMLElement && pEl.offsetHeight > maxFontPx * 1.72) {
        const padL = parseFloat(tw.style.paddingLeft || '0') || 0;
        const padR = parseFloat(tw.style.paddingRight || '0') || 0;
        const availW = Math.max(16, (tw.clientWidth || meta.boxWidth) - padL - padR);

        pEl.style.whiteSpace = 'pre';
        const naturalSingleLineW = pEl.scrollWidth;
        if (naturalSingleLineW > 0 && naturalSingleLineW <= availW * 1.2) {
          if (naturalSingleLineW > availW) {
            const fitRatio = Math.max(0.84, (availW / naturalSingleLineW) * 0.99);
            scaleWrapperTypography(tw, fitRatio);
          }
          return;
        }
        pEl.style.whiteSpace = 'pre-wrap';
      }
    }

    // Pass 2: Fixed-height multi-line vertical overflow auto-fit (when `spAutoFit` is NOT set)
    if (!meta.hasSpAutoFit && meta.boxHeight >= maxFontPx * 1.8) {
      const renderedH = tw.scrollHeight;
      if (renderedH > meta.boxHeight * 1.08) {
        const rawRatio = meta.boxHeight / renderedH;
        // Only auto-fit genuine metric/wrapping overflow (avoid shrinking tiny decorative shapes with huge overflow banners)
        if (rawRatio >= 0.62) {
          const factor = Math.max(0.76, Math.min(0.97, Math.sqrt(rawRatio) * 0.96));
          scaleWrapperTypography(tw, factor);
          if (tw.scrollHeight > meta.boxHeight * 1.05) {
            const secondRatio = Math.max(0.85, Math.min(0.97, (meta.boxHeight / tw.scrollHeight) * 0.98));
            scaleWrapperTypography(tw, secondRatio);
          }
        }
      }
    }
  });
}

/**
 * Patches a loaded `pptx-preview` previewer instance (`instance.pptx` + `instance.htmlRender`)
 * before slides are rendered into the DOM.
 */
export function installPptxLayoutFixer(instance: any): void {
  const pptx = instance?.pptx;
  const htmlRender = instance?.htmlRender;
  if (!pptx || !htmlRender || htmlRender.__csLayoutFixerInstalled) return;
  htmlRender.__csLayoutFixerInstalled = true;

  const masterThemeMap = new WeakMap<any, ThemeFontMap>();
  const defaultThemeFonts: ThemeFontMap = pptx.themes?.[0]
    ? extractThemeFontMap(pptx.themes[0])
    : {
        major: { latin: 'Calibri Light', ea: 'Microsoft YaHei' },
        minor: { latin: 'Calibri', ea: 'Microsoft YaHei' }
      };

  const isWps = Boolean(pptx.wps);

  for (const master of asArray<any>(pptx.slideMaster)) {
    const tf = master?.theme ? extractThemeFontMap(master.theme) : defaultThemeFonts;
    masterThemeMap.set(master, tf);
    for (const node of asArray<any>(master?.nodes)) {
      patchShapeNode(node, tf, isWps);
    }
  }

  for (const layout of asArray<any>(pptx.slideLayouts)) {
    const tf = masterThemeMap.get(layout?.slideMaster) || defaultThemeFonts;
    for (const node of asArray<any>(layout?.nodes)) {
      patchShapeNode(node, tf, isWps);
    }
  }

  for (const slide of asArray<any>(pptx.slides)) {
    const tf = masterThemeMap.get(slide?.slideMaster) || defaultThemeFonts;
    for (const node of asArray<any>(slide?.nodes)) {
      patchShapeNode(node, tf, isWps);
    }
  }

  if (typeof htmlRender._renderNode === 'function') {
    const origRenderNode = htmlRender._renderNode.bind(htmlRender);
    htmlRender._renderNode = function patchedRenderNode(node: any): HTMLElement | null {
      const el = origRenderNode(node);
      try {
        patchRenderedNodeDom(node, el);
      } catch {
        // Keep original rendered element if unexpected third-party AST variation occurs
      }
      return el;
    };
  }

  if (typeof htmlRender.renderSlide === 'function') {
    const origRenderSlide = htmlRender.renderSlide.bind(htmlRender);
    htmlRender.renderSlide = function patchedRenderSlide(slideIdx: number): void {
      origRenderSlide(slideIdx);
      try {
        const slideEl = htmlRender.wrapper?.querySelector?.(`.pptx-preview-slide-wrapper-${slideIdx}`);
        if (slideEl instanceof HTMLElement) {
          autoFitRenderedSlideDom(slideEl);
        }
      } catch {
        // Ignore post-render measurement edge cases
      }
    };
  }
}
