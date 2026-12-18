import JSZip from 'jszip';
import Papa from 'papaparse';

function unescapeXml(s) {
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

function escapeXml(s) {
  return String(s ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colIndexFromRef(colLetters) {
  let idx = 0;
  for (let i = 0; i < colLetters.length; i++) {
    idx = idx * 26 + (colLetters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function colLettersFromIndex(idx) {
  let n = idx + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

const BUILTIN_DATE_NUMFMTS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58
]);

function isDateFormatCode(code) {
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

function parseDateStyleDetector(stylesXml) {
  if (!stylesXml) return () => false;
  const customFormats = new Map();
  for (const m of stylesXml.matchAll(/<numFmt\b([^>]*)\/?>/g)) {
    const id = Number(m[1].match(/\bnumFmtId="(\d+)"/)?.[1]);
    const code = unescapeXml(m[1].match(/\bformatCode="([^"]*)"/)?.[1] || '');
    if (Number.isFinite(id)) customFormats.set(id, code);
  }
  const cellXfsBlock = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] || '';
  const xfIsDate = [];
  for (const m of cellXfsBlock.matchAll(/<xf\b([^>/]*)(?:\/>|>[\s\S]*?<\/xf>)/g)) {
    const numFmtId = Number(m[1].match(/\bnumFmtId="(\d+)"/)?.[1] ?? 0);
    const applyNumberFormat = m[1].match(/\bapplyNumberFormat="([^"]*)"/)?.[1];
    if (applyNumberFormat === '0') {
      xfIsDate.push(false);
      continue;
    }
    const isDate = BUILTIN_DATE_NUMFMTS.has(numFmtId) || isDateFormatCode(customFormats.get(numFmtId));
    xfIsDate.push(isDate);
  }
  return styleIdx => Boolean(xfIsDate[Number(styleIdx)] ?? false);
}

function excelSerialToIso(serial) {
  const adjusted = serial >= 60 ? serial - 25569 : serial - 25568;
  const totalSeconds = Math.round(adjusted * 86400);
  const utcMs = totalSeconds * 1000;
  const dt = new Date(utcMs);
  if (Number.isNaN(dt.getTime())) return String(serial);
  const iso = dt.toISOString();
  const remSeconds = ((totalSeconds % 86400) + 86400) % 86400;
  return remSeconds === 0 ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' ');
}

function extractTextRuns(xmlFragment) {
  const withoutPhonetic = xmlFragment.replace(/<(?:\w+:)?rPh\b[^>]*>[\s\S]*?<\/(?:\w+:)?rPh>/g, '');
  let out = '';
  for (const tm of withoutPhonetic.matchAll(/<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g)) {
    out += unescapeXml(tm[1]);
  }
  return out;
}

function coerceScalar(raw) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'boolean' || typeof raw === 'number') return raw;
  const trimmed = String(raw).replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
  if (!trimmed) return null;
  if (/^(true|false)$/i.test(trimmed)) return trimmed.toLowerCase() === 'true';
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    const digitsOnly = trimmed.replace(/^-/, '').split('.')[0];
    if (digitsOnly.length > 15 || (digitsOnly.length > 1 && digitsOnly.startsWith('0'))) {
      return trimmed;
    }
    const n = Number(trimmed);
    if (Number.isFinite(n)) return n;
  }
  return String(raw).replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\r\n/g, '\n').trim();
}

export function normalizeGridToTable(grid) {
  const nonEmptyRows = (grid || []).filter(row => Array.isArray(row) && row.some(c => c !== null && c !== undefined && String(c).trim() !== ''));
  if (nonEmptyRows.length < 2) {
    throw new Error('表格需要包含表头行及至少一条有效数据记录。');
  }

  const headerRaw = nonEmptyRows[0];
  const bodyRows = nonEmptyRows.slice(1);
  const maxCols = Math.max(headerRaw.length, ...bodyRows.map(r => r.length));

  const activeColIndices = [];
  for (let c = 0; c < maxCols; c++) {
    const hasHeader = headerRaw[c] !== null && headerRaw[c] !== undefined && String(headerRaw[c]).trim() !== '';
    const hasBody = bodyRows.some(r => r[c] !== null && r[c] !== undefined && String(r[c]).trim() !== '');
    if (hasHeader || hasBody) activeColIndices.push(c);
  }
  if (!activeColIndices.length) {
    throw new Error('表格没有有效的数据列。');
  }

  const seenNames = new Set();
  const fields = activeColIndices.map((cIdx, pos) => {
    let base = String(headerRaw[cIdx] ?? '')
      .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, ' ')
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, 110);
    if (!base) base = `列_${pos + 1}`;
    if (base.toLowerCase() === 'id') base = '原始ID';
    if (base.toLowerCase() === 'order') base = '原始排序';
    let candidate = base;
    let suffix = 2;
    while (seenNames.has(candidate.toLowerCase())) {
      candidate = `${base}_${suffix++}`;
    }
    seenNames.add(candidate.toLowerCase());
    return candidate;
  });

  const rows = bodyRows.map(r => {
    const obj = {};
    activeColIndices.forEach((cIdx, pos) => {
      obj[fields[pos]] = coerceScalar(r[cIdx]);
    });
    return obj;
  });

  return { fields, rows };
}

function parseWorksheetGrid(sheetXml, sharedStrings, isDateStyle) {
  const rows = [];
  for (const rm of sheetXml.matchAll(/<(?:\w+:)?row\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?row>/g)) {
    const rowNumAttr = rm[1].match(/\br="(\d+)"/)?.[1];
    const rowIdx = rowNumAttr ? Math.max(0, Number(rowNumAttr) - 1) : rows.length;
    const rowArr = rows[rowIdx] || [];
    let nextSeqCol = 0;

    for (const cm of rm[2].matchAll(/<(?:\w+:)?c\b([^>/]*)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const attrs = cm[1];
      const inner = cm[2] || '';
      const refLetters = attrs.match(/\br="([A-Z]+)\d+"/)?.[1];
      const cIdx = refLetters ? colIndexFromRef(refLetters) : nextSeqCol;
      nextSeqCol = cIdx + 1;

      const cellType = attrs.match(/\bt="([^"]+)"/)?.[1] || '';
      const styleIdx = attrs.match(/\bs="(\d+)"/)?.[1];
      const rawV = inner.match(/<(?:\w+:)?v\b[^>]*>([\s\S]*?)<\/(?:\w+:)?v>/)?.[1];

      let val = null;
      if (cellType === 's') {
        val = rawV !== undefined ? (sharedStrings[Number(rawV)] ?? '') : '';
      } else if (cellType === 'inlineStr') {
        const isBlock = inner.match(/<(?:\w+:)?is\b[^>]*>([\s\S]*?)<\/(?:\w+:)?is>/)?.[1] || inner;
        val = extractTextRuns(isBlock);
      } else if (cellType === 'str') {
        val = rawV !== undefined ? unescapeXml(rawV) : '';
      } else if (cellType === 'b') {
        val = rawV === '1' || String(rawV).toLowerCase() === 'true';
      } else if (cellType === 'e') {
        val = null;
      } else if (rawV !== undefined && rawV !== '') {
        const rawStr = unescapeXml(rawV).trim();
        const num = Number(rawStr);
        if (Number.isFinite(num)) {
          if (styleIdx !== undefined && isDateStyle(styleIdx) && num > 1000 && num < 100000) {
            val = excelSerialToIso(num);
          } else {
            const digits = rawStr.replace(/^-/, '').split('.')[0];
            val = digits.length > 15 ? rawStr : num;
          }
        } else {
          val = rawStr;
        }
      }
      rowArr[cIdx] = typeof val === 'string' ? val.replace(/\r\n/g, '\n') : val;
    }
    rows[rowIdx] = rowArr;
  }

  // Propagate horizontal header merges on the first non-empty row if needed
  for (const mm of sheetXml.matchAll(/<(?:\w+:)?mergeCell\b[^>]*\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    const r1 = Number(mm[2]) - 1, r2 = Number(mm[4]) - 1;
    const c1 = colIndexFromRef(mm[1]), c2 = colIndexFromRef(mm[3]);
    if (r1 === r2 && rows[r1] && rows[r1][c1] != null && rows[r1][c1] !== '') {
      for (let c = c1 + 1; c <= c2; c++) {
        if (rows[r1][c] == null || rows[r1][c] === '') rows[r1][c] = `${rows[r1][c1]}_${c - c1 + 1}`;
      }
    }
  }
  return rows;
}

async function loadXlsxWorkbook(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const wbXml = await zip.file('xl/workbook.xml')?.async('string');
  if (!wbXml) throw new Error('无效的 Excel (.xlsx) 文件结构。');

  const relsXml = (await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) || '';
  const relMap = new Map();
  for (const m of relsXml.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = m[1].match(/\bId="([^"]+)"/)?.[1];
    const target = m[1].match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) {
      const normalized = target.startsWith('/') ? target.slice(1) : target.startsWith('xl/') ? target : `xl/${target.replace(/^\.\//, '')}`;
      relMap.set(id, normalized);
    }
  }

  const sheets = [];
  for (const m of wbXml.matchAll(/<(?:\w+:)?sheet\b([^>]*)\/?>/g)) {
    const name = unescapeXml(m[1].match(/\bname="([^"]+)"/)?.[1] || '');
    const rId = m[1].match(/\b(?:r:)?id="([^"]+)"/)?.[1];
    const state = m[1].match(/\bstate="([^"]+)"/)?.[1];
    const pathInZip = (rId && relMap.get(rId)) || `xl/worksheets/sheet${sheets.length + 1}.xml`;
    if (zip.file(pathInZip)) sheets.push({ name: name || `Sheet${sheets.length + 1}`, path: pathInZip, hidden: state === 'veryHidden' });
  }
  if (!sheets.length) {
    for (const f of Object.keys(zip.files).filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()) {
      sheets.push({ name: f.split('/').at(-1).replace('.xml', ''), path: f, hidden: false });
    }
  }
  if (!sheets.length) throw new Error('Excel 文件中未找到工作表。');

  const sharedStrings = [];
  if (zip.file('xl/sharedStrings.xml')) {
    const ssXml = await zip.file('xl/sharedStrings.xml').async('string');
    for (const m of ssXml.matchAll(/<(?:\w+:)?si\b[^>]*>([\s\S]*?)<\/(?:\w+:)?si>/g)) {
      sharedStrings.push(extractTextRuns(m[1]));
    }
  }

  const stylesXml = await zip.file('xl/styles.xml')?.async('string');
  const isDateStyle = parseDateStyleDetector(stylesXml);

  return { zip, sheets, sharedStrings, isDateStyle };
}

function decodeTextSmart(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\ufeff/, '');
  } catch {
    try {
      return new TextDecoder('gb18030').decode(bytes).replace(/^\ufeff/, '');
    } catch {
      return Buffer.from(bytes).toString('utf8').replace(/^\ufeff/, '');
    }
  }
}

export function isZipBuffer(buffer) {
  const b = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer || []);
  return b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
}

export async function inspectSpreadsheetBuffer(buffer, filename = '') {
  const isXlsx = /\.xlsx$/i.test(filename) || isZipBuffer(buffer);
  if (isXlsx) {
    const { zip, sheets, sharedStrings, isDateStyle } = await loadXlsxWorkbook(buffer);
    const sheetSummaries = [];
    for (const s of sheets) {
      const xml = await zip.file(s.path).async('string');
      const grid = parseWorksheetGrid(xml, sharedStrings, isDateStyle);
      const nonEmpty = grid.filter(r => Array.isArray(r) && r.some(c => c != null && String(c).trim() !== ''));
      const columns = (nonEmpty[0] || []).map(c => String(c ?? '').trim()).filter(Boolean);
      sheetSummaries.push({
        name: s.name,
        rowCount: Math.max(0, nonEmpty.length - 1),
        columnCount: columns.length,
        columns: columns.slice(0, 12)
      });
    }
    const defaultSheet = sheetSummaries.find(s => s.rowCount > 0)?.name || sheetSummaries[0]?.name || '';
    return { format: 'xlsx', defaultSheet, sheets: sheetSummaries };
  }

  const text = decodeTextSmart(buffer);
  const parsed = Papa.parse(text, { header: false, skipEmptyLines: 'greedy' });
  const { fields, rows } = normalizeGridToTable(parsed.data);
  return {
    format: 'csv',
    defaultSheet: 'CSV',
    sheets: [{ name: 'CSV', rowCount: rows.length, columnCount: fields.length, columns: fields.slice(0, 12) }]
  };
}

export async function parseSpreadsheetBuffer(buffer, filename = '', { sheetName } = {}) {
  const isXlsx = /\.xlsx$/i.test(filename) || isZipBuffer(buffer);
  if (isXlsx) {
    const { zip, sheets, sharedStrings, isDateStyle } = await loadXlsxWorkbook(buffer);
    let chosen = sheetName ? sheets.find(s => s.name === sheetName) : null;
    if (!chosen) {
      for (const candidate of sheets) {
        const xml = await zip.file(candidate.path).async('string');
        const grid = parseWorksheetGrid(xml, sharedStrings, isDateStyle);
        const nonEmpty = grid.filter(r => Array.isArray(r) && r.some(c => c != null && String(c).trim() !== ''));
        if (nonEmpty.length >= 2) {
          chosen = candidate;
          const table = normalizeGridToTable(grid);
          return { ...table, format: 'xlsx', sheetName: chosen.name, sheetNames: sheets.map(s => s.name) };
        }
      }
      chosen = sheets[0];
    }
    const xml = await zip.file(chosen.path).async('string');
    const grid = parseWorksheetGrid(xml, sharedStrings, isDateStyle);
    const table = normalizeGridToTable(grid);
    return { ...table, format: 'xlsx', sheetName: chosen.name, sheetNames: sheets.map(s => s.name) };
  }

  const text = typeof buffer === 'string' ? buffer.replace(/^\ufeff/, '') : decodeTextSmart(buffer);
  const parsed = Papa.parse(text, { header: false, skipEmptyLines: 'greedy' });
  if (parsed.errors.length && !parsed.data?.length) {
    throw new Error('CSV 格式无法解析。');
  }
  const table = normalizeGridToTable(parsed.data);
  return { ...table, format: 'csv', sheetName: 'CSV', sheetNames: ['CSV'] };
}

export async function buildXlsxBuffer(sheetTitle, fields, rows) {
  const safeSheetName = String(sheetTitle || 'Sheet1').replace(/[\\/?*[\]:]/g, '_').trim().slice(0, 31) || 'Sheet1';
  const colDefs = fields.map(f => (typeof f === 'string' ? { name: f, label: f } : { name: f.name, label: f.label || f.name }));

  const xmlRows = [];
  const headerCells = colDefs.map((col, cIdx) => {
    const ref = `${colLettersFromIndex(cIdx)}1`;
    return `<c r="${ref}" s="1" t="inlineStr"><is><t xml:space="preserve">${escapeXml(col.label)}</t></is></c>`;
  }).join('');
  xmlRows.push(`<row r="1">${headerCells}</row>`);

  rows.forEach((row, rIdx) => {
    const excelRow = rIdx + 2;
    const cells = colDefs.map((col, cIdx) => {
      const ref = `${colLettersFromIndex(cIdx)}${excelRow}`;
      const val = row[col.name];
      if (val === null || val === undefined || val === '') return '';
      if (typeof val === 'number' && Number.isFinite(val)) {
        return `<c r="${ref}"><v>${val}</v></c>`;
      }
      if (typeof val === 'boolean') {
        return `<c r="${ref}" t="b"><v>${val ? 1 : 0}</v></c>`;
      }
      const str = String(val);
      const styleAttr = str.includes('\n') ? ' s="2"' : '';
      return `<c r="${ref}"${styleAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(str)}</t></is></c>`;
    }).filter(Boolean).join('');
    xmlRows.push(`<row r="${excelRow}">${cells}</row>`);
  });

  const lastCol = colLettersFromIndex(Math.max(0, colDefs.length - 1));
  const lastRow = rows.length + 1;
  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <dimension ref="A1:${lastCol}${lastRow}"/>
  <sheetData>${xmlRows.join('')}</sheetData>
</worksheet>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Microsoft YaHei"/></font>
    <font><b/><sz val="11"/><name val="Microsoft YaHei"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFEAF2ED"/></patternFill></fill>
  </fills>
  <borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>
  </cellXfs>
</styleSheet>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="${escapeXml(safeSheetName)}" sheetId="1" r:id="rId1"/></sheets>
</workbook>`;

  const wbRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('xl/workbook.xml', workbookXml);
  zip.file('xl/_rels/workbook.xml.rels', wbRelsXml);
  zip.file('xl/styles.xml', stylesXml);
  zip.file('xl/worksheets/sheet1.xml', sheetXml);

  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
