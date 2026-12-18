import JSZip from 'jszip';
import Papa from 'papaparse';

export type ParsedClientTable = {
  fields: string[];
  rows: Record<string, string | number | boolean | null>[];
};

const BUILTIN_DATE_NUMFMTS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58
]);

function unescapeXml(s: string): string {
  return String(s ?? '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9A-Fa-f]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&amp;/g, '&');
}

function colIndexFromRef(colLetters: string): number {
  let idx = 0;
  for (let i = 0; i < colLetters.length; i++) {
    idx = idx * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function isDateFormatCode(code?: string): boolean {
  if (!code) return false;
  const cleaned = String(code)
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '')
    .replace(/_.|\*./g, '')
    .toLowerCase();
  if (!cleaned || /[0#?]/.test(cleaned)) return false;
  return /[ymdhs]/.test(cleaned);
}

function parseDateStyleDetector(stylesXml?: string): (idx: number) => boolean {
  if (!stylesXml) return () => false;
  const customFormats = new Map<number, string>();
  for (const m of stylesXml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
    const id = Number(m[1].match(/\bnumFmtId="(\d+)"/)?.[1]);
    const code = unescapeXml(m[1].match(/\bformatCode="([^"]*)"/)?.[1] || '');
    if (Number.isFinite(id)) customFormats.set(id, code);
  }
  const cellXfsBlock = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || '';
  const xfIsDate: boolean[] = [];
  for (const m of cellXfsBlock.matchAll(/<xf\b([^>/]*)(?:\/>|>[\s\S]*?<\/xf>)/g)) {
    const numFmtId = Number(m[1].match(/\bnumFmtId="(\d+)"/)?.[1] ?? 0);
    const applyNumberFormat = m[1].match(/\bapplyNumberFormat="([^"]*)"/)?.[1];
    if (applyNumberFormat === '0') {
      xfIsDate.push(false);
      continue;
    }
    xfIsDate.push(BUILTIN_DATE_NUMFMTS.has(numFmtId) || isDateFormatCode(customFormats.get(numFmtId)));
  }
  return styleIdx => Boolean(xfIsDate[Number(styleIdx)] ?? false);
}

function excelSerialToIso(serial: number): string {
  const adjusted = serial >= 60 ? serial - 25569 : serial - 25568;
  const totalSeconds = Math.round(adjusted * 86400);
  const dt = new Date(totalSeconds * 1000);
  if (Number.isNaN(dt.getTime())) return String(serial);
  const iso = dt.toISOString();
  const remSeconds = ((totalSeconds % 86400) + 86400) % 86400;
  return remSeconds === 0 ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
}

function extractTextRuns(xmlFragment: string): string {
  const parts: string[] = [];
  for (const m of xmlFragment.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)) {
    parts.push(unescapeXml(m[1]));
  }
  return parts.join('');
}

function parseWorksheetGrid(
  xml: string,
  sharedStrings: string[],
  isDateStyle: (idx: number) => boolean
): (string | number | boolean | null)[][] {
  const grid: (string | number | boolean | null)[][] = [];
  for (const rowMatch of xml.matchAll(/<(?:\w+:)?row\b[^>]*>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const rowCells: (string | number | boolean | null)[] = [];
    let nextCol = 0;
    for (const cellMatch of rowMatch[1].matchAll(/<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = cellMatch[1] || '';
      const inner = cellMatch[2] || '';
      const ref = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
      const colIdx = ref ? colIndexFromRef(ref) : nextCol;
      nextCol = colIdx + 1;
      const cellType = attrs.match(/\bt="([^"]+)"/)?.[1] || '';
      const styleIdx = Number(attrs.match(/\bs="(\d+)"/)?.[1] ?? -1);
      const rawV = inner.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];

      let val: string | number | boolean | null = null;
      if (cellType === 'inlineStr') {
        const isBlock = inner.match(/<(?:\w+:)?is\b[^>]*>([\s\S]*?)<\/(?:\w+:)?is>/)?.[1] || inner;
        val = extractTextRuns(isBlock);
      } else if (cellType === 's') {
        const sIdx = Number(rawV);
        val = Number.isFinite(sIdx) ? (sharedStrings[sIdx] ?? '') : '';
      } else if (cellType === 'b') {
        val = rawV === '1' || String(rawV).toLowerCase() === 'true';
      } else if (cellType === 'str' || cellType === 'e') {
        val = rawV !== undefined ? unescapeXml(rawV) : '';
      } else if (rawV !== undefined) {
        const num = Number(rawV);
        if (Number.isFinite(num)) {
          val = styleIdx >= 0 && isDateStyle(styleIdx) && num > 1000 && num < 80000
            ? excelSerialToIso(num)
            : num;
        } else {
          val = unescapeXml(rawV);
        }
      }
      while (rowCells.length < colIdx) rowCells.push(null);
      rowCells[colIdx] = val;
    }
    grid.push(rowCells);
  }
  return grid;
}

function coerceScalar(v: unknown): string | number | boolean | null {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v;
  const s = String(v).trim();
  if (!s) return null;
  if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) {
    if (/^0\d+$/.test(s)) return s;
    const n = Number(s);
    if (Number.isSafeInteger(n) || (!Number.isInteger(n) && Number.isFinite(n))) return n;
  }
  return String(v).replace(/\r\n/g, '\n').trim();
}

function normalizeGridToTable(grid: unknown[][]): ParsedClientTable {
  const nonEmpty = (grid || []).filter(r => Array.isArray(r) && r.some(c => c != null && String(c).trim() !== ''));
  if (!nonEmpty.length) return { fields: [], rows: [] };
  const rawHeader = nonEmpty[0];
  const maxCols = nonEmpty.reduce((m, r) => Math.max(m, r.length), rawHeader.length);
  const used = new Set<string>();
  const colKeys: (string | null)[] = [];
  const fields: string[] = [];

  for (let c = 0; c < maxCols; c++) {
    const headerVal = String(rawHeader[c] ?? '').replace(/\s+/g, ' ').trim();
    const hasBodyData = nonEmpty.slice(1).some(r => r[c] != null && String(r[c]).trim() !== '');
    if (!headerVal && !hasBodyData) {
      colKeys.push(null);
      continue;
    }
    const base = (headerVal || `col_${c + 1}`).slice(0, 80);
    let unique = base;
    let suffix = 2;
    while (used.has(unique)) unique = `${base}_${suffix++}`;
    used.add(unique);
    colKeys.push(unique);
    fields.push(unique);
  }

  const rows: Record<string, string | number | boolean | null>[] = [];
  for (const r of nonEmpty.slice(1)) {
    const obj: Record<string, string | number | boolean | null> = {};
    let hasValue = false;
    for (let c = 0; c < maxCols; c++) {
      const key = colKeys[c];
      if (!key) continue;
      const val = coerceScalar(r[c]);
      obj[key] = val;
      if (val !== null && val !== '') hasValue = true;
    }
    if (hasValue) rows.push(obj);
  }
  return { fields, rows };
}

function decodeBytes(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\ufeff/, '');
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes).replace(/^\ufeff/, '');
    } catch {
      return new TextDecoder().decode(bytes).replace(/^\ufeff/, '');
    }
  }
}

export async function parseClientSpreadsheet(
  buffer: ArrayBuffer,
  filename: string,
  sheetName?: string
): Promise<ParsedClientTable> {
  const bytes = new Uint8Array(buffer);
  const isZip = bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  if (/\.xlsx$/i.test(filename) || isZip) {
    const zip = await JSZip.loadAsync(bytes);
    const wbXml = await zip.file('xl/workbook.xml')?.async('string');
    if (!wbXml) throw new Error('无效的 Excel (.xlsx) 文件结构。');
    const relsXml = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) || '';
    const relMap = new Map<string, string>();
    for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
      const id = m[1].match(/\bId="([^"]+)"/)?.[1];
      const target = m[1].match(/\bTarget="([^"]+)"/)?.[1];
      if (id && target) {
        const clean = target.startsWith('/') ? target.slice(1) : target.startsWith('xl/') ? target : `xl/${target}`;
        relMap.set(id, clean);
      }
    }
    const sheets: { name: string; path: string }[] = [];
    for (const m of wbXml.matchAll(/<(?:\w+:)?sheet\b([^>]*)\/?>/g)) {
      const sName = unescapeXml(m[1].match(/\bname="([^"]+)"/)?.[1] || '');
      const rId = m[1].match(/\b(?:r:)?id="([^"]+)"/)?.[1];
      const pathInZip = (rId && relMap.get(rId)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
      if (zip.file(pathInZip)) sheets.push({ name: sName || `Sheet${sheets.length + 1}`, path: pathInZip });
    }
    if (!sheets.length) throw new Error('Excel 文件中未找到工作表。');

    const sharedStrings: string[] = [];
    const ssFile = zip.file('xl/sharedStrings.xml');
    if (ssFile) {
      const ssXml = await ssFile.async('string');
      for (const m of ssXml.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)) {
        sharedStrings.push(extractTextRuns(m[1]));
      }
    }
    const stylesXml = await zip.file('xl/styles.xml')?.async('string');
    const isDateStyle = parseDateStyleDetector(stylesXml);
    const chosen = (sheetName && sheets.find(s => s.name === sheetName)) || sheets[0];
    const xml = await zip.file(chosen.path)!.async('string');
    return normalizeGridToTable(parseWorksheetGrid(xml, sharedStrings, isDateStyle));
  }

  const text = decodeBytes(bytes);
  const parsed = Papa.parse<string[]>(text, { header: false, skipEmptyLines: 'greedy' });
  if (parsed.errors.length && !parsed.data?.length) {
    throw new Error('CSV 格式无法解析。');
  }
  return normalizeGridToTable(parsed.data);
}
