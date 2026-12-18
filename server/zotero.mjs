import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Validates that a candidate bibliographic title is not an author-initial fragment
 * (such as "G", "R", "& Hochberg, Y", "et al") produced by naive period splitting.
 */
export function isValidPaperTitle(rawTitle) {
  const t = String(rawTitle || '').trim();
  if (t.length < 4) return false;
  if (/^(?:&\s*)?[A-Z][a-zA-Z'-]*,\s*[A-Z](?:\.[A-Z]\.?)?$/i.test(t)) return false;
  if (/^et\s+al\.?$/i.test(t)) return false;
  if (/^[A-Z](?:\.\s*[A-Z])*\.?$/.test(t)) return false;
  return true;
}

export function cleanDoi(rawDoi) {
  let d = String(rawDoi || '').trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '')
    .replace(/^doi:\s*/i, '')
    .replace(/[.,;>\s]+$/, '');
  // Guard against unbalanced trailing '(' truncation without ')'
  const openParens = (d.match(/\(/g) || []).length;
  const closeParens = (d.match(/\)/g) || []).length;
  if (openParens > closeParens) d = '';
  return d;
}

function parseAuthorSurnames(authorsStr) {
  const raw = String(authorsStr || '').trim();
  if (!raw) return { surnames: [], hasEtAl: false };
  const hasEtAl = /\bet\s+al\.?/i.test(raw);
  const cleaned = raw.replace(/,?\s*\bet\s+al\.?/gi, '').trim();
  if (!cleaned) return { surnames: [], hasEtAl };

  // Handle " & " or " and " between authors
  // Detect whether format is "Surname, I. I., Surname2, I." vs "Brat DJ, Aldape K" vs "First Last; First2 Last2"
  let parts = [];
  if (cleaned.includes(';')) {
    parts = cleaned.split(';').map(s => s.trim()).filter(Boolean);
  } else if (/,\s*[A-Z](?:\.\s*[A-Z])*\.?(?:\s*(?:&|and|,)\s*|$)/.test(cleaned)) {
    // Format like "Benjamini, Y. & Hochberg, Y." or "Laird, N. M. & Ware, J. H." or "Louis, D. N., Perry, A."
    const chunks = cleaned.split(/\s*(?:&|\band\b)\s*/i);
    for (const chunk of chunks) {
      const matches = [...chunk.matchAll(/([A-Za-zÀ-ÖØ-öø-ÿ'\-\s]+?),\s*(?:[A-Z]\.?\s*)+/g)];
      if (matches.length) {
        for (const m of matches) parts.push(m[1].replace(/^,\s*/, '').trim());
      } else if (chunk.trim()) {
        parts.push(chunk.split(',')[0].trim());
      }
    }
    return { surnames: parts.filter(Boolean), hasEtAl };
  } else {
    parts = cleaned.split(/\s*(?:,|&|\band\b)\s*/i).map(s => s.trim()).filter(Boolean);
  }

  const surnames = parts.map(part => {
    const noParen = part.replace(/\([^)]*\)/g, '').trim() || part.trim();
    if (noParen.includes(',')) return noParen.split(',')[0].trim();
    if (/\b(?:Consortium|Group|Committee|Investigators|Organization|Society|Network|Association|Ministry|Institute)\b/i.test(noParen)) {
      return noParen;
    }
    const tokens = noParen.split(/\s+/).filter(Boolean);
    if (tokens.length === 1) return tokens[0];
    // "Brat DJ" or "von Elm E" -> trailing all-caps initials vs "David N. Louis" -> last word is surname
    const last = tokens.at(-1);
    if (/^[A-Z]{1,4}\.?$/.test(last) && tokens.length >= 2) {
      return tokens.slice(0, -1).join(' ');
    }
    return last;
  }).filter(Boolean);

  return { surnames, hasEtAl };
}

export function computeShortCite(paper) {
  const { surnames, hasEtAl } = parseAuthorSurnames(paper?.authors);
  const year = paper?.year ? String(paper.year).slice(0, 4) : 'n.d.';
  if (!surnames.length) {
    const shortTitle = String(paper?.title || 'Untitled').slice(0, 22);
    return `${shortTitle} (${year})`;
  }
  if (surnames.length === 1 && !hasEtAl) return `${surnames[0]}, ${year}`;
  if (surnames.length === 2 && !hasEtAl) return `${surnames[0]} & ${surnames[1]}, ${year}`;
  return `${surnames[0]} et al., ${year}`;
}

export function computeCiteKey(paper) {
  if (paper?.citeKey && /^[a-zA-Z0-9_:-]{3,48}$/.test(paper.citeKey)) return paper.citeKey;
  const { surnames } = parseAuthorSurnames(paper?.authors);
  const first = (surnames[0] || 'ref').toLowerCase().replace(/[^a-z0-9]/g, '') || 'ref';
  const year = String(paper?.year || '').match(/\d{4}/)?.[0] || 'nd';
  const stop = new Set(['the', 'and', 'for', 'with', 'from', 'into', 'that', 'this', 'study', 'using', 'based', 'towards', 'clinical', 'medical']);
  const word = (String(paper?.title || '').toLowerCase().match(/[a-z0-9]{4,}/g) || []).find(w => !stop.has(w)) || 'paper';
  return `${first}${year}${word.slice(0, 12)}`;
}

function escapeBibtexValue(val) {
  return String(val ?? '')
    .replace(/[{}]/g, '')
    .replace(/([&%$#_])/g, '\\$1')
    .replace(/\^/g, '\\^{}')
    .replace(/~/g, '\\~{}');
}

function unescapeBibtexValue(val) {
  return String(val ?? '')
    .replace(/\\\^\{\}/g, '^')
    .replace(/\\~\{\}/g, '~')
    .replace(/\\([&%$#_])/g, '$1');
}

function splitAuthorsForRis(authorsStr) {
  const raw = String(authorsStr || '').trim();
  if (!raw) return [];
  if (raw.includes(';')) {
    return raw.split(/\s*;\s*/).map(s => s.trim()).filter(Boolean);
  }
  const out = [];
  const ampChunks = raw.split(/\s*(?:&|\band\b)\s*/i).map(s => s.trim()).filter(Boolean);
  for (const chunk of ampChunks) {
    // Multiple "Surname, I. I., Surname2, I." entries
    const pairMatches = [...chunk.matchAll(/([A-Za-zÀ-ÖØ-öø-ÿ'\-\s]+?,\s*(?:[A-Z]\.?\s*)+)(?=,\s*|$)/g)]
      .map(m => m[1].replace(/^,\s*/, '').trim())
      .filter(Boolean);
    if (pairMatches.length >= 2) {
      out.push(...pairMatches);
      continue;
    }
    if (chunk.includes(',')) {
      const commaParts = chunk.split(/\s*,\s*/).filter(Boolean);
      // Only split on comma if every piece looks like an independent multi-word name (e.g. "Brat DJ, Aldape K" or "David Louis, Arie Perry"),
      // NOT "Surname, Given" where the first part is a single surname token.
      if (commaParts.length >= 2 && commaParts.every(p => p.split(/\s+/).length >= 2)) {
        out.push(...commaParts);
        continue;
      }
    }
    out.push(chunk);
  }
  return out;
}

export function formatPaperCitation(paper, style = 'nature') {
  const authors = paper.authors || 'Unknown authors';
  const title = String(paper.title || '').replace(/\.+$/, '');
  const journal = paper.journal || '';
  const year = paper.year || 'n.d.';
  const vol = paper.volume ? String(paper.volume) : '';
  const issue = paper.issue ? String(paper.issue) : '';
  const pages = paper.pages ? String(paper.pages) : '';
  const doi = cleanDoi(paper.doi);
  const key = computeCiteKey(paper);

  if (style === 'bibtex') {
    const fields = [
      ['title', paper.title],
      ['author', paper.authors],
      ['journal', journal],
      ['year', paper.year],
      ['volume', vol],
      ['number', issue],
      ['pages', pages],
      ['doi', doi],
      ['pmid', paper.pmid],
      ['url', paper.url || (doi ? `https://doi.org/${doi}` : '')],
      ['abstract', paper.abstract],
      ['keywords', paper.tags]
    ].filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '');
    return `@article{${key},\n` + fields.map(([k, v]) => `  ${k} = {${escapeBibtexValue(v)}}`).join(',\n') + '\n}';
  }

  if (style === 'ris') {
    const lines = ['TY  - JOUR', `TI  - ${paper.title || ''}`];
    for (const a of splitAuthorsForRis(paper.authors)) {
      lines.push(`AU  - ${a}`);
    }
    if (year && year !== 'n.d.') lines.push(`PY  - ${year}`);
    if (journal) lines.push(`JO  - ${journal}`);
    if (vol) lines.push(`VL  - ${vol}`);
    if (issue) lines.push(`IS  - ${issue}`);
    if (pages) lines.push(`SP  - ${pages}`);
    if (doi) lines.push(`DO  - ${doi}`);
    if (paper.pmid) lines.push(`AN  - ${paper.pmid}`);
    if (paper.abstract) lines.push(`AB  - ${String(paper.abstract).replace(/\r?\n/g, ' ')}`);
    if (paper.url) lines.push(`UR  - ${paper.url}`);
    for (const kw of String(paper.tags || '').split(/[,，;；]/).map(s => s.trim()).filter(Boolean)) {
      lines.push(`KW  - ${kw}`);
    }
    lines.push('ER  - ');
    return lines.join('\n');
  }

  if (style === 'apa') {
    const volIssue = vol ? (issue ? `, ${vol}(${issue})` : `, ${vol}`) : '';
    const pg = pages ? `, ${pages}` : '';
    const doiLink = doi ? ` https://doi.org/${doi}` : '';
    return `${authors} (${year}). ${title}.${journal ? ` ${journal}` : ''}${volIssue}${pg}.${doiLink}`.replace(/\.\./g, '.');
  }

  // Default: Nature / Vancouver medical citation
  const volPages = [vol, pages].filter(Boolean).join(', ');
  const venue = [journal, volPages].filter(Boolean).join(' ');
  const doiPart = doi ? ` https://doi.org/${doi}` : (paper.pmid ? ` PMID:${paper.pmid}` : '');
  return `${authors}. ${title}.${venue ? ` ${venue}` : ''} (${year}).${doiPart}`.replace(/\.\./g, '.');
}

export function exportBibliography(papers, format = 'bibtex') {
  const fmt = format === 'ris' ? 'ris' : 'bibtex';
  return papers.map(p => formatPaperCitation(p, fmt)).join('\n\n') + '\n';
}

function parseBibtex(text) {
  const items = [];
  // Normalize single-line BibTeX entries so trailing brace is reliably matched
  const normalized = String(text || '').replace(/\r\n/g, '\n');
  const blocks = [];
  let idx = 0;
  while (idx < normalized.length) {
    const at = normalized.indexOf('@', idx);
    if (at < 0) break;
    const open = normalized.indexOf('{', at);
    if (open < 0) break;
    let depth = 0;
    let end = -1;
    for (let i = open; i < normalized.length; i++) {
      if (normalized[i] === '{') depth++;
      else if (normalized[i] === '}') {
        depth--;
        if (depth === 0) { end = i; break; }
      }
    }
    if (end < 0) break;
    blocks.push(normalized.slice(at, end + 1));
    idx = end + 1;
  }

  for (const block of blocks) {
    const head = block.match(/^@(\w+)\s*\{\s*([^,\s]+)\s*,([\s\S]*)\}$/);
    if (!head) continue;
    const [, entryType, citeKey, body] = head;
    if (['comment', 'preamble', 'string'].includes(entryType.toLowerCase())) continue;
    const fields = {};
    let pos = 0;
    while (pos < body.length) {
      const eqMatch = body.slice(pos).match(/^\s*,?\s*([a-zA-Z0-9_-]+)\s*=\s*/);
      if (!eqMatch) break;
      const fieldName = eqMatch[1].toLowerCase();
      pos += eqMatch[0].length;
      let val = '';
      if (body[pos] === '{') {
        let d = 0;
        const start = pos + 1;
        for (; pos < body.length; pos++) {
          if (body[pos] === '{') d++;
          else if (body[pos] === '}') {
            d--;
            if (d === 0) { val = body.slice(start, pos); pos++; break; }
          }
        }
      } else if (body[pos] === '"') {
        const start = ++pos;
        while (pos < body.length && !(body[pos] === '"' && body[pos - 1] !== '\\')) pos++;
        val = body.slice(start, pos++);
      } else {
        const bare = body.slice(pos).match(/^([^,\n}]+)/);
        if (bare) { val = bare[1].trim(); pos += bare[0].length; }
        else break;
      }
      fields[fieldName] = unescapeBibtexValue(val).replace(/\s+/g, ' ').replace(/[{}]/g, '').trim();
    }
    if (!isValidPaperTitle(fields.title)) continue;
    const authors = (fields.author || '').split(/\s+and\s+/i).map(s => s.trim()).filter(Boolean).join('; ');
    const doi = cleanDoi(fields.doi);
    const pmid = (fields.pmid || '').match(/\d+/)?.[0] || '';
    items.push({
      citeKey: citeKey.trim(),
      title: fields.title,
      authors,
      year: parseInt(fields.year, 10) || fields.year || '',
      journal: fields.journal || fields.booktitle || fields.publisher || '',
      volume: fields.volume || '',
      issue: fields.number || fields.issue || '',
      pages: (fields.pages || '').replace(/--/g, '–'),
      doi,
      pmid,
      url: fields.url || (doi ? `https://doi.org/${doi}` : pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : ''),
      abstract: fields.abstract || '',
      tags: (fields.keywords || '').replace(/\s*;\s*/g, ','),
      source: 'bibtex',
      verified: Boolean(doi || pmid)
    });
  }
  return items;
}

function parseRisOrNbib(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const isNbib = lines.some(l => /^PMID-\s+\d+/.test(l) || /^FAU\s*-\s+/.test(l));
  const items = [];
  let current = null;
  let lastTag = '';

  const flush = () => {
    if (current && isValidPaperTitle(current.title)) {
      const doi = cleanDoi(current.doi);
      const pmid = String(current.pmid || '').match(/\d+/)?.[0] || '';
      items.push({
        title: current.title.trim(),
        authors: current.authors.join(', '),
        year: parseInt(current.year, 10) || current.year || '',
        journal: current.journal.trim(),
        volume: current.volume.trim(),
        issue: current.issue.trim(),
        pages: [current.sp, current.ep].filter(Boolean).join('–') || current.pages.trim(),
        doi,
        pmid,
        url: current.url || (doi ? `https://doi.org/${doi}` : pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : ''),
        abstract: current.abstract.trim(),
        tags: [...new Set(current.tags)].slice(0, 12).join(','),
        source: isNbib ? 'pubmed-nbib' : 'ris',
        verified: Boolean(doi || pmid)
      });
    }
    current = null;
    lastTag = '';
  };

  const makeBlank = () => ({
    title: '', authors: [], year: '', journal: '', volume: '', issue: '', sp: '', ep: '', pages: '',
    doi: '', pmid: '', url: '', abstract: '', tags: []
  });

  for (const line of lines) {
    if (!line.trim() && isNbib) {
      flush();
      continue;
    }
    const tagMatch = line.match(/^([A-Z0-9]{2,4})\s*-\s?(.*)$/);
    if (tagMatch) {
      const [, tag, valRaw] = tagMatch;
      const val = valRaw.trim();
      lastTag = tag;
      if (tag === 'TY' || (isNbib && tag === 'PMID')) {
        flush();
        current = makeBlank();
        if (tag === 'PMID') current.pmid = val;
        continue;
      }
      if (tag === 'ER') {
        flush();
        continue;
      }
      if (!current) current = makeBlank();
      if (['TI', 'T1'].includes(tag)) current.title = [current.title, val].filter(Boolean).join(' ');
      else if (['AU', 'A1', 'FAU'].includes(tag)) {
        if (tag === 'AU' && current.authors.length && isNbib) { /* FAU already captured */ }
        else current.authors.push(val);
      }
      else if (['PY', 'Y1', 'DA', 'DP'].includes(tag) && !current.year) current.year = val.match(/\d{4}/)?.[0] || val;
      else if (['JO', 'JF', 'T2', 'JT', 'TA'].includes(tag) && (!current.journal || tag === 'JT' || tag === 'JF')) current.journal = val;
      else if (['VL', 'VI'].includes(tag)) current.volume = val;
      else if (['IS', 'IP'].includes(tag)) current.issue = val;
      else if (tag === 'SP') current.sp = val;
      else if (tag === 'EP') current.ep = val;
      else if (tag === 'PG') current.pages = val;
      else if (tag === 'DO') current.doi = val;
      else if (['LID', 'AID'].includes(tag) && /\[doi\]/i.test(val)) current.doi = val.replace(/\s*\[doi\].*$/i, '');
      else if (tag === 'AN' && /^\d+$/.test(val)) current.pmid = val;
      else if (['AB', 'N2'].includes(tag)) current.abstract = [current.abstract, val].filter(Boolean).join(' ');
      else if (tag === 'UR') current.url = val;
      else if (['KW', 'MH', 'OT'].includes(tag)) current.tags.push(val.replace(/^\*/, '').split('/')[0]);
    } else if (current && /^\s{2,}\S/.test(line)) {
      const cont = line.trim();
      if (['TI', 'T1'].includes(lastTag)) current.title += ' ' + cont;
      else if (['AB', 'N2'].includes(lastTag)) current.abstract += ' ' + cont;
      else if (['JT', 'JO', 'JF'].includes(lastTag)) current.journal += ' ' + cont;
    }
  }
  flush();
  return items;
}

function parseCslJson(text) {
  const parsed = JSON.parse(text);
  const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed.items) ? parsed.items : [parsed];
  const items = [];
  for (const item of arr) {
    if (!item || !isValidPaperTitle(item.title)) continue;
    const authors = Array.isArray(item.author)
      ? item.author.map(a => a.literal || [a.family, a.given].filter(Boolean).join(', ')).filter(Boolean).join('; ')
      : String(item.authors || '');
    const year = item.issued?.['date-parts']?.[0]?.[0] || item.year || '';
    const doi = cleanDoi(item.DOI || item.doi);
    const pmid = String(item.PMID || item.pmid || (String(item.note || '').match(/PMID:\s*(\d+)/i)?.[1] || '')).trim();
    items.push({
      citeKey: item['citation-key'] || item.citeKey || item.id || '',
      title: String(item.title).trim(),
      authors,
      year,
      journal: item['container-title'] || item.journalAbbreviation || item.journal || '',
      volume: item.volume || '',
      issue: item.issue || '',
      pages: item.page || item.pages || '',
      doi,
      pmid,
      url: item.URL || item.url || (doi ? `https://doi.org/${doi}` : pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : ''),
      abstract: String(item.abstract || '').trim(),
      tags: Array.isArray(item.tags) ? item.tags.map(t => t.tag || t).join(',') : String(item.keywords || ''),
      source: 'csl-json',
      verified: Boolean(doi || pmid)
    });
  }
  return items;
}

export function parseBibliography(text, format = 'auto') {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  const detected = format !== 'auto'
    ? format
    : (trimmed.startsWith('[') || trimmed.startsWith('{'))
      ? 'csl-json'
      : /@\w+\s*\{/.test(trimmed)
        ? 'bibtex'
        : /^(?:TY|PMID|TI)\s*-/m.test(trimmed)
          ? 'ris'
          : 'unknown';

  if (detected === 'csl-json') return parseCslJson(trimmed);
  if (detected === 'bibtex') return parseBibtex(trimmed);
  if (detected === 'ris' || detected === 'nbib') return parseRisOrNbib(trimmed);
  throw new Error('未识别的题录格式。请粘贴或上传 Zotero 导出的 BibTeX (.bib)、RIS (.ris)、PubMed (.nbib) 或 CSL-JSON (.json)。');
}

function discoverZoteroCustomDataDirs() {
  const dirs = [];
  const profileRoots = [
    process.env.APPDATA && path.join(process.env.APPDATA, 'Zotero', 'Zotero', 'Profiles'),
    path.join(os.homedir(), 'Library', 'Application Support', 'Zotero', 'Profiles'),
    path.join(os.homedir(), '.zotero', 'zotero')
  ].filter(Boolean);
  for (const rootDir of profileRoots) {
    if (!existsSync(rootDir)) continue;
    try {
      for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const prefsFile = path.join(rootDir, entry.name, 'prefs.js');
        if (!existsSync(prefsFile)) continue;
        const prefsText = readFileSync(prefsFile, 'utf8');
        const m = prefsText.match(/user_pref\(\s*"extensions\.zotero\.dataDir"\s*,\s*"([^"]+)"\s*\)/);
        if (m?.[1]) {
          const unescaped = m[1].replace(/\\\\/g, '\\');
          dirs.push(path.join(unescaped, 'zotero.sqlite'));
        }
      }
    } catch { /* ignore unreadable profile dir */ }
  }
  return dirs;
}

export function resolveZoteroExecutablePath() {
  const candidates = [
    process.env.CLINSABER_ZOTERO_BIN,
    'C:\\Program Files\\Zotero\\zotero.exe',
    'C:\\Program Files (x86)\\Zotero\\zotero.exe',
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Zotero', 'zotero.exe'),
    '/Applications/Zotero.app/Contents/MacOS/zotero',
    '/usr/bin/zotero'
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

export function resolveZoteroSqlitePath(customPath) {
  const candidates = [
    customPath,
    process.env.CLINSABER_ZOTERO_DB,
    ...discoverZoteroCustomDataDirs(),
    path.join(os.homedir(), 'Zotero', 'zotero.sqlite')
  ].filter(Boolean);
  for (const p of candidates) {
    const abs = path.resolve(String(p));
    if (existsSync(abs)) return abs;
  }
  return null;
}

export async function probeLiveZoteroConnector(port = 23119) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/connector/ping`, {
      signal: AbortSignal.timeout(1200)
    });
    const text = (await r.text()).trim();
    return { connectorOnline: r.ok, statusText: text.slice(0, 120), endpoint: `http://127.0.0.1:${port}` };
  } catch {
    return { connectorOnline: false, statusText: 'Zotero desktop client offline', endpoint: `http://127.0.0.1:${port}` };
  }
}

export async function inspectLocalZoteroAsync(customPath) {
  const base = inspectLocalZotero(customPath);
  const desktopExecutable = resolveZoteroExecutablePath();
  const live = await probeLiveZoteroConnector();
  return {
    ...base,
    desktopInstalled: Boolean(desktopExecutable),
    desktopExecutable,
    connectorOnline: live.connectorOnline,
    connectorEndpoint: live.endpoint
  };
}

export async function pushPapersToLiveZotero(papers = [], { port = 23119 } = {}) {
  if (!Array.isArray(papers) || !papers.length) {
    throw new Error('当前没有可推送的文献条目。');
  }
  const live = await probeLiveZoteroConnector(port);
  if (!live.connectorOnline) {
    throw new Error('未检测到运行中的 Zotero 桌面客户端（127.0.0.1:23119）。请先启动 Zotero 7 客户端，或直接导出 BibTeX (.bib) / RIS (.ris) 文件导入。');
  }
  const items = papers.map((p, idx) => {
    const rawAuthors = String(p.authors || '').trim();
    const authorChunks = rawAuthors.includes(';')
      ? rawAuthors.split(';')
      : rawAuthors.split(/,(?=\s*[A-Za-zÀ-ÖØ-öø-ÿ'-]+\s+[A-Z])/);
    const creators = authorChunks
      .map(s => s.trim())
      .filter(Boolean)
      .map(raw => {
        if (raw.includes(',')) {
          const [lastName, ...rest] = raw.split(',').map(x => x.trim());
          return { lastName, firstName: rest.join(' '), creatorType: 'author' };
        }
        const parts = raw.split(/\s+/);
        if (parts.length === 1) return { lastName: parts[0], firstName: '', creatorType: 'author' };
        if (/^[A-Z]{1,4}\.?$/.test(parts.at(-1)) && parts.length >= 2) {
          return { lastName: parts.slice(0, -1).join(' '), firstName: parts.at(-1), creatorType: 'author' };
        }
        return { lastName: parts.at(-1), firstName: parts.slice(0, -1).join(' '), creatorType: 'author' };
      });
    const doi = cleanDoi(p.doi);
    return {
      id: computeCiteKey(p) + '-' + idx,
      itemType: 'journalArticle',
      title: String(p.title || 'Untitled'),
      creators,
      date: p.year ? String(p.year) : '',
      publicationTitle: String(p.journal || ''),
      volume: p.volume ? String(p.volume) : '',
      issue: p.issue ? String(p.issue) : '',
      pages: p.pages ? String(p.pages) : '',
      DOI: doi,
      url: p.url || (doi ? `https://doi.org/${doi}` : ''),
      abstractNote: String(p.abstract || ''),
      extra: p.pmid ? `PMID: ${p.pmid}` : '',
      tags: String(p.tags || '').split(/[,，;；]/).map(s => s.trim()).filter(Boolean).map(tag => ({ tag }))
    };
  });
  const sessionID = 'clinsaber-' + Date.now();
  const r = await fetch(`http://127.0.0.1:${port}/connector/saveItems`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Zotero-Connector-API-Version': '3'
    },
    body: JSON.stringify({
      sessionID,
      uri: 'http://127.0.0.1:4311/',
      items
    }),
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok && r.status !== 201) {
    const errText = (await r.text().catch(() => '')).slice(0, 200);
    throw new Error(`Zotero Connector 推送返回 HTTP ${r.status}${errText ? ': ' + errText : ''}`);
  }
  return { ok: true, pushedCount: items.length, endpoint: `http://127.0.0.1:${port}/connector/saveItems` };
}

function withReadonlyZoteroSnapshot(dbFilePath, fn) {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'clinsaber-zotero-ro-'));
  try {
    const snapDb = path.join(tmpDir, 'zotero.sqlite');
    copyFileSync(dbFilePath, snapDb);
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(dbFilePath + suffix)) {
        try { copyFileSync(dbFilePath + suffix, snapDb + suffix); } catch { /* ignore transient lock */ }
      }
    }
    const zdb = new DatabaseSync(snapDb);
    try {
      return fn(zdb);
    } finally {
      zdb.close();
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function inspectLocalZotero(customPath) {
  const dbPath = resolveZoteroSqlitePath(customPath);
  if (!dbPath) {
    return { available: false, dbPath: null, totalItems: 0, collections: [] };
  }
  try {
    return withReadonlyZoteroSnapshot(dbPath, zdb => {
      const hasDeletedCollections = Boolean(
        zdb.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='deletedCollections'").get()
      );
      const excludedTypes = "'attachment','note','annotation'";
      const totalRow = zdb.prepare(`
        SELECT COUNT(*) AS cnt
        FROM items i
        JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
        WHERE it.typeName NOT IN (${excludedTypes})
          AND i.itemID NOT IN (SELECT itemID FROM deletedItems)
      `).get();

      const colSql = `
        SELECT c.collectionID, c.key, c.collectionName, c.parentCollectionID,
               (SELECT COUNT(*)
                FROM collectionItems ci
                JOIN items i ON i.itemID = ci.itemID
                JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
                WHERE ci.collectionID = c.collectionID
                  AND it.typeName NOT IN (${excludedTypes})
                  AND i.itemID NOT IN (SELECT itemID FROM deletedItems)) AS itemCount
        FROM collections c
        ${hasDeletedCollections ? 'WHERE c.collectionID NOT IN (SELECT collectionID FROM deletedCollections)' : ''}
        ORDER BY c.collectionName ASC
      `;
      const rawCols = zdb.prepare(colSql).all();
      const byId = new Map(rawCols.map(c => [c.collectionID, c]));
      const fullPathName = col => {
        const chain = [col.collectionName];
        let cur = col;
        const seen = new Set([col.collectionID]);
        while (cur.parentCollectionID && byId.has(cur.parentCollectionID) && !seen.has(cur.parentCollectionID)) {
          seen.add(cur.parentCollectionID);
          cur = byId.get(cur.parentCollectionID);
          chain.unshift(cur.collectionName);
        }
        return chain.join(' / ');
      };

      return {
        available: true,
        dbPath,
        totalItems: Number(totalRow?.cnt || 0),
        collections: rawCols.map(c => ({
          key: c.key,
          collectionId: c.collectionID,
          name: c.collectionName,
          pathName: fullPathName(c),
          itemCount: Number(c.itemCount || 0)
        }))
      };
    });
  } catch (err) {
    return { available: false, dbPath, error: err.message, totalItems: 0, collections: [] };
  }
}

export function readLocalZoteroItems({ customPath, collectionKey = '', query = '', limit = 100 } = {}) {
  const dbPath = resolveZoteroSqlitePath(customPath);
  if (!dbPath) throw new Error('未在本机默认目录检测到 Zotero 数据库（~/Zotero/zotero.sqlite），可使用 BibTeX (.bib) 或 RIS (.ris) 导入。');

  return withReadonlyZoteroSnapshot(dbPath, zdb => {
    const excludedTypes = "'attachment','note','annotation'";
    const maxRows = Math.max(1, Math.min(500, Number(limit) || 100));
    let collectionRow = null;
    if (collectionKey) {
      collectionRow = zdb.prepare('SELECT collectionID, key, collectionName FROM collections WHERE key = ?').get(String(collectionKey));
      if (!collectionRow) throw new Error('找不到所选的 Zotero 文献夹。');
    }

    const itemRows = collectionRow
      ? zdb.prepare(`
          SELECT i.itemID, i.key, it.typeName, i.dateModified
          FROM items i
          JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
          JOIN collectionItems ci ON ci.itemID = i.itemID
          WHERE ci.collectionID = ?
            AND it.typeName NOT IN (${excludedTypes})
            AND i.itemID NOT IN (SELECT itemID FROM deletedItems)
          ORDER BY i.dateModified DESC
          LIMIT ?
        `).all(collectionRow.collectionID, maxRows)
      : zdb.prepare(`
          SELECT i.itemID, i.key, it.typeName, i.dateModified
          FROM items i
          JOIN itemTypes it ON it.itemTypeID = i.itemTypeID
          WHERE it.typeName NOT IN (${excludedTypes})
            AND i.itemID NOT IN (SELECT itemID FROM deletedItems)
          ORDER BY i.dateModified DESC
          LIMIT ?
        `).all(maxRows);

    if (!itemRows.length) return { collectionName: collectionRow?.collectionName || null, items: [] };

    const getFieldsStmt = zdb.prepare(`
      SELECT f.fieldName, idv.value
      FROM itemData id
      JOIN fields f ON f.fieldID = id.fieldID
      JOIN itemDataValues idv ON idv.valueID = id.valueID
      WHERE id.itemID = ?
    `);
    const getCreatorsStmt = zdb.prepare(`
      SELECT c.firstName, c.lastName, c.fieldMode
      FROM itemCreators ic
      JOIN creators c ON c.creatorID = ic.creatorID
      WHERE ic.itemID = ?
      ORDER BY ic.orderIndex ASC
    `);
    const getTagsStmt = zdb.prepare(`
      SELECT t.name
      FROM itemTags itg
      JOIN tags t ON t.tagID = itg.tagID
      WHERE itg.itemID = ?
    `);

    const qLower = String(query || '').trim().toLowerCase();
    const results = [];
    for (const row of itemRows) {
      const fMap = {};
      for (const f of getFieldsStmt.all(row.itemID)) fMap[f.fieldName] = f.value;
      const title = String(fMap.title || '').trim();
      if (!isValidPaperTitle(title)) continue;

      const creators = getCreatorsStmt.all(row.itemID).map(c =>
        c.fieldMode === 1 ? c.lastName : [c.lastName, c.firstName].filter(Boolean).join(', ')
      ).filter(Boolean);
      const authors = creators.join('; ');
      const year = String(fMap.date || '').match(/\d{4}/)?.[0] || '';
      const journal = fMap.publicationTitle || fMap.journalAbbreviation || fMap.proceedingsTitle || fMap.bookTitle || '';
      const doi = cleanDoi(fMap.DOI);
      const extra = String(fMap.extra || '');
      const pmid = extra.match(/PMID:\s*(\d+)/i)?.[1] || '';
      const citeKeyFromExtra = extra.match(/Citation Key:\s*([^\s\r\n]+)/i)?.[1] || '';
      const abstract = String(fMap.abstractNote || '').trim();
      const tags = getTagsStmt.all(row.itemID).map(t => t.name).filter(Boolean).slice(0, 12).join(',');

      const record = {
        zoteroKey: row.key,
        citeKey: citeKeyFromExtra || undefined,
        title,
        authors,
        year: year ? Number(year) : '',
        journal,
        volume: fMap.volume || '',
        issue: fMap.issue || '',
        pages: fMap.pages || '',
        doi,
        pmid,
        url: fMap.url || (doi ? `https://doi.org/${doi}` : pmid ? `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` : ''),
        abstract,
        tags,
        source: 'zotero',
        verified: Boolean(doi || pmid)
      };

      if (qLower) {
        const hay = [record.title, record.authors, record.journal, record.year, record.doi, record.pmid, record.abstract, record.tags].join(' ').toLowerCase();
        if (!hay.includes(qLower)) continue;
      }
      results.push(record);
    }

    return {
      collectionName: collectionRow?.collectionName || null,
      items: results
    };
  });
}
