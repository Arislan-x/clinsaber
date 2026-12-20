export type SentenceSpan = {
  index: number;
  /** Contiguous range [rawFrom, rawTo) covering inter-sentence spaces for gapless cursor hit-testing */
  rawFrom: number;
  rawTo: number;
  /** Trimmed visual range [from, to) for crisp highlight rendering */
  from: number;
  to: number;
  text: string;
  infoWeight: number;
  anchors: string[];
};

export type AlignedIndexRange = {
  fromIdx: number;
  toIdx: number;
};

export type SentenceAlignmentMap = {
  srcSentences: SentenceSpan[];
  tgtSentences: SentenceSpan[];
  srcToTgt: AlignedIndexRange[];
  tgtToSrc: AlignedIndexRange[];
};

export type TopBlockDescriptor = {
  index: number;
  type: string;
  headingLevel?: number;
  text: string;
  anchors: string[];
  infoWeight: number;
};

const ABBREV_TAIL_RX =
  /(?:^|[\s([{"'“‘])(?:Fig|Figs|Tab|Tabs|Table|Eq|Eqs|Ref|Refs|Supp|Suppl|et\s+al|al|vs|v|cf|e\.g|i\.e|etc|Dr|Drs|Prof|Profs|Mr|Mrs|Ms|No|Nos|Vol|Vols|Iss|pp|p|ca|approx|Dept|Univ|Inc|Ltd|Co|Corp|Jr|Sr|St|Mt|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)\.\s*$/i;

const SINGLE_INITIAL_TAIL_RX = /(?:^|[\s([{"'“‘])[A-Z]\.\s*$/;
const LIST_MARKER_ONLY_RX = /^\s*(?:\(?\d+\)?[.)]|\(?[a-zA-Z]\)[.)]?|[a-zA-Z]\.)\s*$/;
const HAS_MEANINGFUL_CHAR_RX = /[A-Za-z0-9\u00C0-\u024F\u3040-\u30FF\uAC00-\uD7AF\u4E00-\u9FFF]/;

type SegmenterLike = {
  segment(input: string): Iterable<{ segment: string; index: number }>;
};

const segmenterCache = new Map<string, SegmenterLike | null>();

function getSentenceSegmenter(langHint = 'en'): SegmenterLike | null {
  const key = (langHint || 'en').split('-')[0].toLowerCase() || 'en';
  if (segmenterCache.has(key)) return segmenterCache.get(key) ?? null;
  try {
    const SegCtor = (Intl as unknown as { Segmenter?: new (loc: string, opts: { granularity: 'sentence' }) => SegmenterLike }).Segmenter;
    if (typeof SegCtor === 'function') {
      const inst = new SegCtor(key, { granularity: 'sentence' });
      segmenterCache.set(key, inst);
      return inst;
    }
  } catch {
    // Fallback regex splitter is used when Intl.Segmenter is unavailable.
  }
  segmenterCache.set(key, null);
  return null;
}

export function computeInfoWeight(text: string): number {
  if (!text) return 1;
  let weight = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code <= 32) continue;
    // CJK Unified Ideographs, Hiragana/Katakana, Hangul carry ~2.35x Latin character density
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3040 && code <= 0x30ff) ||
      (code >= 0xac00 && code <= 0xd7af)
    ) {
      weight += 2.35;
    } else {
      weight += 1;
    }
  }
  return Math.max(1, weight);
}

export function extractHardAnchors(text: string): string[] {
  if (!text) return [];
  const anchors = new Set<string>();

  // 1. Bracketed numeric citations like [1], [2, 3], [4-6]
  const citRx = /\[(\d+(?:\s*[-–,]\s*\d+)*)\]/g;
  let m: RegExpExecArray | null;
  while ((m = citRx.exec(text)) !== null) {
    anchors.add('cit:' + m[1].replace(/\s+/g, '').replace(/–/g, '-'));
  }

  // 2. Numeric values, decimals, versions (e.g., 18, 72, 4.6.2, 0.003, 85.8)
  const numRx = /\d+(?:\.\d+)+|\b\d+\b/g;
  while ((m = numRx.exec(text)) !== null) {
    const token = m[0];
    // Multi-digit or decimal numbers are strong cross-lingual anchors
    if (token.length >= 2 || token.includes('.')) {
      anchors.add('num:' + token);
    }
  }

  // 3. Technical identifiers, acronyms, model/gene symbols (Qwen3-8B, SHA-256, NMI, IDH1, RECIST)
  const idRx = /\b(?:[A-Z]{2,}[A-Za-z0-9-]*|[A-Za-z]+-\d+[A-Za-z0-9-]*|[A-Za-z]+\d+[A-Za-z0-9-]*)\b/g;
  while ((m = idRx.exec(text)) !== null) {
    anchors.add('id:' + m[0].toLowerCase());
  }

  return Array.from(anchors);
}

function rawSplitLineIntoChunks(line: string, lineOffset: number, langHint?: string): Array<{ start: number; end: number }> {
  if (!line.length) return [];
  const seg = getSentenceSegmenter(langHint);
  const rawChunks: Array<{ start: number; end: number }> = [];

  if (seg) {
    for (const part of seg.segment(line)) {
      const s = part.index;
      const e = s + part.segment.length;
      if (e > s) rawChunks.push({ start: lineOffset + s, end: lineOffset + e });
    }
  } else {
    // Fallback regex sentence tokenizer covering CJK and Western sentence-final punctuation
    const rx = /[^。！？!?.;；\n]+[。！？!?.;；]?['"”’)\]]*\s*/g;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(line)) !== null) {
      rawChunks.push({ start: lineOffset + m.index, end: lineOffset + m.index + m[0].length });
    }
  }

  if (!rawChunks.length) {
    return [{ start: lineOffset, end: lineOffset + line.length }];
  }
  return rawChunks;
}

function shouldMergeWithNext(prevText: string, nextText: string): boolean {
  if (!HAS_MEANINGFUL_CHAR_RX.test(prevText)) return true;
  if (LIST_MARKER_ONLY_RX.test(prevText)) return true;
  if (ABBREV_TAIL_RX.test(prevText)) return true;
  if (SINGLE_INITIAL_TAIL_RX.test(prevText)) return true;
  // Prevent splitting file extensions like "outdated .docx" or decimal continuations
  if (/\.\s*$/.test(prevText) && /^\s*[a-z0-9]/i.test(nextText) && /\.[a-z0-9]{2,5}\b/i.test(prevText.trimEnd().slice(-2) + nextText.trimStart().slice(0, 6))) {
    return true;
  }
  if (!HAS_MEANINGFUL_CHAR_RX.test(nextText)) return true;
  return false;
}

export function segmentAcademicSentences(text: string, langHint?: string): SentenceSpan[] {
  if (!text) return [];

  // Respect explicit hardBreaks (\n) inside a block (e.g., Cover Letter salutations/signatures)
  const mergedRanges: Array<{ start: number; end: number }> = [];
  let cursor = 0;
  while (cursor < text.length) {
    const nl = text.indexOf('\n', cursor);
    const lineEnd = nl === -1 ? text.length : nl + 1;
    const lineBodyEnd = nl === -1 ? text.length : nl;
    const lineSlice = text.slice(cursor, lineBodyEnd);

    if (lineSlice.trim().length > 0) {
      const lineChunks = rawSplitLineIntoChunks(lineSlice, cursor, langHint);
      // Attach trailing '\n' to the last chunk of this line so rawFrom..rawTo stays gapless
      if (nl !== -1 && lineChunks.length > 0) {
        lineChunks[lineChunks.length - 1].end = lineEnd;
      }
      const lineMerged: Array<{ start: number; end: number }> = [];
      for (const ch of lineChunks) {
        if (!lineMerged.length) {
          lineMerged.push({ ...ch });
          continue;
        }
        const last = lineMerged[lineMerged.length - 1];
        const prevStr = text.slice(last.start, last.end);
        const curStr = text.slice(ch.start, ch.end);
        if (shouldMergeWithNext(prevStr, curStr)) {
          last.end = ch.end;
        } else {
          lineMerged.push({ ...ch });
        }
      }
      mergedRanges.push(...lineMerged);
    } else if (mergedRanges.length > 0) {
      mergedRanges[mergedRanges.length - 1].end = lineEnd;
    }
    cursor = lineEnd;
  }

  const spans: SentenceSpan[] = [];
  for (let i = 0; i < mergedRanges.length; i++) {
    const rawFrom = i === 0 ? 0 : mergedRanges[i].start;
    const rawTo = i === mergedRanges.length - 1 ? text.length : mergedRanges[i].end;
    let from = rawFrom;
    let to = rawTo;
    while (from < to && /\s/.test(text[from])) from++;
    while (to > from && /\s/.test(text[to - 1])) to--;
    if (to <= from) continue;
    const clean = text.slice(from, to);
    spans.push({
      index: spans.length,
      rawFrom,
      rawTo,
      from,
      to,
      text: clean,
      infoWeight: computeInfoWeight(clean),
      anchors: extractHardAnchors(clean)
    });
  }

  if (!spans.length && text.trim().length > 0) {
    let from = 0;
    let to = text.length;
    while (from < to && /\s/.test(text[from])) from++;
    while (to > from && /\s/.test(text[to - 1])) to--;
    const clean = text.slice(from, to);
    spans.push({
      index: 0,
      rawFrom: 0,
      rawTo: text.length,
      from,
      to,
      text: clean,
      infoWeight: computeInfoWeight(clean),
      anchors: extractHardAnchors(clean)
    });
  }

  // Ensure gapless rawFrom..rawTo partitions across the whole block
  for (let i = 0; i < spans.length; i++) {
    spans[i].index = i;
    if (i === 0) spans[i].rawFrom = 0;
    if (i + 1 < spans.length) spans[i].rawTo = spans[i + 1].rawFrom;
    else spans[i].rawTo = text.length;
  }

  return spans;
}

export function findSentenceIndexAtChar(spans: SentenceSpan[], charOffset: number): number {
  if (!spans.length) return -1;
  const clamped = Math.max(0, charOffset);
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    if (clamped >= sp.from && clamped <= sp.to) return i;
  }
  for (let i = 0; i < spans.length; i++) {
    const sp = spans[i];
    if (clamped >= sp.rawFrom && clamped < sp.rawTo) return i;
  }
  return spans.length - 1;
}

const BEAD_STEPS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1, 0],
  [1, 2, 0.022],
  [2, 1, 0.022],
  [1, 3, 0.055],
  [3, 1, 0.055],
  [2, 2, 0.068]
];

export function alignSentenceSpans(srcSentences: SentenceSpan[], tgtSentences: SentenceSpan[]): SentenceAlignmentMap {
  const m = srcSentences.length;
  const n = tgtSentences.length;
  if (m === 0 || n === 0) {
    return { srcSentences, tgtSentences, srcToTgt: [], tgtToSrc: [] };
  }
  if (m === 1) {
    return {
      srcSentences,
      tgtSentences,
      srcToTgt: [{ fromIdx: 0, toIdx: n - 1 }],
      tgtToSrc: Array.from({ length: n }, () => ({ fromIdx: 0, toIdx: 0 }))
    };
  }
  if (n === 1) {
    return {
      srcSentences,
      tgtSentences,
      srcToTgt: Array.from({ length: m }, () => ({ fromIdx: 0, toIdx: 0 })),
      tgtToSrc: [{ fromIdx: 0, toIdx: m - 1 }]
    };
  }

  const totalSrcW = srcSentences.reduce((acc, s) => acc + s.infoWeight, 0) || 1;
  const totalTgtW = tgtSentences.reduce((acc, s) => acc + s.infoWeight, 0) || 1;
  const u = srcSentences.map(s => s.infoWeight / totalSrcW);
  const v = tgtSentences.map(s => s.infoWeight / totalTgtW);

  // Restrict anchor bonuses/penalties to anchors actually present on BOTH sides of this block
  const allSrcAnchors = new Set<string>();
  for (const s of srcSentences) for (const a of s.anchors) allSrcAnchors.add(a);
  const sharedParagraphAnchors = new Set<string>();
  for (const t of tgtSentences) {
    for (const a of t.anchors) {
      if (allSrcAnchors.has(a)) sharedParagraphAnchors.add(a);
    }
  }

  const INF = 1e9;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(INF));
  const prevStep: Array<Array<[number, number] | null>> = Array.from({ length: m + 1 }, () => Array(n + 1).fill(null));
  dp[0][0] = 0;

  for (let i = 0; i <= m; i++) {
    for (let j = 0; j <= n; j++) {
      const base = dp[i][j];
      if (base >= INF) continue;
      for (const [di, dj, prior] of BEAD_STEPS) {
        const ni = i + di;
        const nj = j + dj;
        if (ni > m || nj > n) continue;

        let uSum = 0;
        for (let a = i; a < ni; a++) uSum += u[a];
        let vSum = 0;
        for (let b = j; b < nj; b++) vSum += v[b];
        const diff = uSum - vSum;
        let cost = prior + diff * diff;

        if (sharedParagraphAnchors.size > 0) {
          const sSet = new Set<string>();
          for (let a = i; a < ni; a++) {
            for (const anc of srcSentences[a].anchors) {
              if (sharedParagraphAnchors.has(anc)) sSet.add(anc);
            }
          }
          const tSet = new Set<string>();
          for (let b = j; b < nj; b++) {
            for (const anc of tgtSentences[b].anchors) {
              if (sharedParagraphAnchors.has(anc)) tSet.add(anc);
            }
          }
          let matched = 0;
          for (const anc of sSet) {
            if (tSet.has(anc)) matched++;
          }
          const unmatched = (sSet.size - matched) + (tSet.size - matched);
          cost += unmatched * 0.14 - matched * 0.12;
        }

        const candidate = base + cost;
        if (candidate < dp[ni][nj]) {
          dp[ni][nj] = candidate;
          prevStep[ni][nj] = [di, dj];
        }
      }
    }
  }

  // Fallback to proportional monotonic mapping if extreme sentence ratio (>3x) left (m, n) unreachable
  if (!prevStep[m][n]) {
    const srcToTgt: AlignedIndexRange[] = srcSentences.map((_, idx) => {
      const fromIdx = Math.min(n - 1, Math.floor((idx * n) / m));
      const toIdx = Math.min(n - 1, Math.max(fromIdx, Math.ceil(((idx + 1) * n) / m) - 1));
      return { fromIdx, toIdx };
    });
    const tgtToSrc: AlignedIndexRange[] = tgtSentences.map((_, idx) => {
      const fromIdx = Math.min(m - 1, Math.floor((idx * m) / n));
      const toIdx = Math.min(m - 1, Math.max(fromIdx, Math.ceil(((idx + 1) * m) / n) - 1));
      return { fromIdx, toIdx };
    });
    return { srcSentences, tgtSentences, srcToTgt, tgtToSrc };
  }

  const srcToTgt: AlignedIndexRange[] = new Array(m);
  const tgtToSrc: AlignedIndexRange[] = new Array(n);
  let ci = m;
  let cj = n;
  while (ci > 0 && cj > 0) {
    const step = prevStep[ci][cj];
    if (!step) break;
    const [di, dj] = step;
    const i0 = ci - di;
    const j0 = cj - dj;
    for (let a = i0; a < ci; a++) {
      srcToTgt[a] = { fromIdx: j0, toIdx: cj - 1 };
    }
    for (let b = j0; b < cj; b++) {
      tgtToSrc[b] = { fromIdx: i0, toIdx: ci - 1 };
    }
    ci = i0;
    cj = j0;
  }

  for (let a = 0; a < m; a++) {
    if (!srcToTgt[a]) srcToTgt[a] = { fromIdx: 0, toIdx: 0 };
  }
  for (let b = 0; b < n; b++) {
    if (!tgtToSrc[b]) tgtToSrc[b] = { fromIdx: 0, toIdx: 0 };
  }

  return { srcSentences, tgtSentences, srcToTgt, tgtToSrc };
}

function compatibleBlockTypes(a: TopBlockDescriptor, b: TopBlockDescriptor): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'heading' && a.headingLevel && b.headingLevel && a.headingLevel !== b.headingLevel) {
    return false;
  }
  return true;
}

export function alignTopBlockIndex(
  srcIdx: number,
  srcBlocks: TopBlockDescriptor[],
  tgtBlocks: TopBlockDescriptor[]
): number {
  const N = srcBlocks.length;
  const M = tgtBlocks.length;
  if (M === 0 || srcIdx < 0 || srcIdx >= N) return -1;

  const src = srcBlocks[srcIdx];
  if (N === M && compatibleBlockTypes(src, tgtBlocks[srcIdx])) {
    return srcIdx;
  }

  // Handle mid-edit single insertion/deletion via matching structural/anchor prefix & suffix
  let prefix = 0;
  const minLen = Math.min(N, M);
  while (prefix < minLen && compatibleBlockTypes(srcBlocks[prefix], tgtBlocks[prefix])) {
    const sA = srcBlocks[prefix].anchors;
    const tSet = new Set(tgtBlocks[prefix].anchors);
    if (sA.length > 0 && tSet.size > 0) {
      const overlap = sA.some(a => tSet.has(a));
      if (!overlap) break;
    }
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    compatibleBlockTypes(srcBlocks[N - 1 - suffix], tgtBlocks[M - 1 - suffix])
  ) {
    const sA = srcBlocks[N - 1 - suffix].anchors;
    const tSet = new Set(tgtBlocks[M - 1 - suffix].anchors);
    if (sA.length > 0 && tSet.size > 0) {
      const overlap = sA.some(a => tSet.has(a));
      if (!overlap) break;
    }
    suffix++;
  }

  if (srcIdx < prefix) return srcIdx;
  if (srcIdx >= N - suffix) return M - (N - srcIdx);

  const expectedJ = N > 1 ? (srcIdx * (M - 1)) / (N - 1) : 0;
  const srcAnchorSet = new Set(src.anchors);
  let bestJ = Math.min(M - 1, Math.max(0, Math.round(expectedJ)));
  let bestScore = -1e9;

  const winStart = Math.max(0, Math.floor(expectedJ) - 5);
  const winEnd = Math.min(M - 1, Math.ceil(expectedJ) + 5);
  for (let j = winStart; j <= winEnd; j++) {
    const cand = tgtBlocks[j];
    let score = -Math.abs(j - expectedJ) * 0.45;
    if (compatibleBlockTypes(src, cand)) score += 3.0;
    else if (src.type === cand.type) score += 1.5;

    if (srcAnchorSet.size > 0 && cand.anchors.length > 0) {
      let shared = 0;
      for (const a of cand.anchors) {
        if (srcAnchorSet.has(a)) shared++;
      }
      score += shared * 2.4;
    }
    if (src.text && cand.text && src.text === cand.text) {
      score += 4.0;
    }
    if (score > bestScore) {
      bestScore = score;
      bestJ = j;
    }
  }

  return bestJ;
}
