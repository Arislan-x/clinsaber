import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { put } from './store.mjs';
import { folderSlot } from './projects.mjs';
import { crossrefPaper, searchPubMed } from './domain.mjs';

function expandIpv6Groups(rawIp) {
  const clean = String(rawIp || '').toLowerCase().split('%')[0];
  let head = clean;
  // Convert trailing IPv4 dotted quad (e.g. ::ffff:127.0.0.1) into two 16-bit hex groups
  const lastColon = clean.lastIndexOf(':');
  if (lastColon !== -1 && clean.slice(lastColon + 1).includes('.')) {
    const v4Part = clean.slice(lastColon + 1);
    if (!net.isIPv4(v4Part)) return null;
    const octets = v4Part.split('.').map(Number);
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    head = clean.slice(0, lastColon + 1) + hi + ':' + lo;
  }
  const halves = head.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if ((halves.length === 1 && missing !== 0) || missing < 0) return null;
  const groups = [...left, ...new Array(missing).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const nums = groups.map(g => parseInt(g, 16));
  if (nums.some(n => !Number.isInteger(n) || n < 0 || n > 0xffff)) return null;
  return nums;
}

export function isPrivateIp(ip) {
  const raw = String(ip || '').trim().replace(/^\[|\]$/g, '');
  if (!raw) return true;
  if (net.isIPv4(raw)) {
    const [a, b, c] = raw.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata 169.254.0.0/16
    if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918 172.16.0.0/12
    if (a === 192 && b === 0 && c === 0) return true; // IETF protocol 192.0.0.0/24
    if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1 192.0.2.0/24
    if (a === 192 && b === 168) return true; // RFC1918 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking 198.18.0.0/15
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2 198.51.100.0/24
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3 203.0.113.0/24
    if (a >= 224) return true; // Multicast 224.0.0.0/4 & Reserved 240.0.0.0/4
    return false;
  }
  if (net.isIPv6(raw)) {
    const g = expandIpv6Groups(raw);
    if (!g) return true;
    // Unspecified (::) and Loopback (::1)
    if (g.slice(0, 7).every(x => x === 0) && (g[7] === 0 || g[7] === 1)) return true;
    // IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::0:0/96), and NAT64 (64:ff9b::/96)
    const isV4Mapped = g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff;
    const isV4Compat = g.slice(0, 6).every(x => x === 0);
    const isNat64 = g[0] === 0x0064 && g[1] === 0xff9b && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
    if (isV4Mapped || isV4Compat || isNat64) {
      const v4 = `${g[6] >> 8}.${g[6] & 0xff}.${g[7] >> 8}.${g[7] & 0xff}`;
      return isPrivateIp(v4);
    }
    if ((g[0] & 0xfe00) === 0xfc00) return true; // Unique Local fc00::/7
    if ((g[0] & 0xffc0) === 0xfe80) return true; // Link-Local fe80::/10
    if ((g[0] & 0xffc0) === 0xfec0) return true; // Site-Local fec0::/10
    if ((g[0] & 0xff00) === 0xff00) return true; // Multicast ff00::/8
    if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // Documentation 2001:db8::/32
    return false;
  }
  return true;
}

export async function normalizeAndValidatePublicUrl(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) throw new Error('请输入网址、DOI 或 PubMed 检索词。');

  // Support bare DOI (e.g. 10.1093/neuonc/noab106) or PMID:12345
  let targetUrl = trimmed;
  if (/^10\.\d{4,9}\/[-._;()/:A-Z0-9]+$/i.test(trimmed)) {
    targetUrl = 'https://doi.org/' + trimmed;
  } else if (/^(pmid:\s*)?\d{6,9}$/i.test(trimmed)) {
    const pmid = trimmed.replace(/\D/g, '');
    targetUrl = `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`;
  } else if (!/^https?:\/\//i.test(trimmed)) {
    if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed) && !trimmed.includes(' ')) {
      targetUrl = 'https://' + trimmed;
    } else {
      const papers = await searchPubMed(trimmed);
      return { kind: 'pubmed_search', query: trimmed, url: `https://pubmed.ncbi.nlm.nih.gov/?term=${encodeURIComponent(trimmed)}`, papers };
    }
  }

  const parsed = new URL(targetUrl);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('仅支持公开的 HTTP/HTTPS 网页地址。');
  }
  const host = parsed.hostname.toLowerCase();
  const bareHost = host.replace(/^\[|\]$/g, '');
  if (bareHost === 'localhost' || bareHost.endsWith('.localhost') || bareHost.endsWith('.local') || bareHost.endsWith('.internal')) {
    throw new Error('内置阅读器仅用于访问公开学术与在线资源，不允许访问本机或内网私有地址。');
  }
  let address = bareHost;
  let family = net.isIP(bareHost);
  if (family) {
    if (isPrivateIp(bareHost)) throw new Error('不允许访问私有或回环 IP 地址。');
  } else {
    const records = await dns.lookup(bareHost, { all: true });
    if (!records.length || records.some(r => isPrivateIp(r.address))) {
      throw new Error('目标域名解析到私有或受限网络地址，已拦截。');
    }
    address = records[0].address;
    family = records[0].family || net.isIP(address) || 4;
  }
  return { kind: 'url', url: parsed.href, address, family };
}

export function fetchPinnedPublicUrl(urlStr, { address, family, headers = {}, timeoutMs = 15000, maxBytes = 1500000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const isHttps = parsed.protocol === 'https:';
    const bareHost = parsed.hostname.replace(/^\[|\]$/g, '');
    const client = isHttps ? https : http;
    const pinnedLookup = (_hostname, opts, cb) => {
      const callback = typeof opts === 'function' ? opts : cb;
      if (typeof opts === 'object' && opts?.all) {
        callback(null, [{ address, family: family || net.isIP(address) || 4 }]);
      } else {
        callback(null, address, family || net.isIP(address) || 4);
      }
    };
    const reqOptions = {
      protocol: parsed.protocol,
      hostname: bareHost,
      port: parsed.port || (isHttps ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers: {
        Host: parsed.host,
        ...headers
      },
      ...(address ? { lookup: pinnedLookup } : {}),
      ...(isHttps && !net.isIP(bareHost) ? { servername: bareHost } : {})
    };
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };
    const req = client.request(reqOptions, res => {
      const status = res.statusCode || 0;
      const resHeaders = res.headers || {};
      if ([301, 302, 303, 307, 308].includes(status)) {
        res.destroy();
        finish(null, { status, headers: resHeaders, buffer: Buffer.alloc(0), truncated: false });
        return;
      }
      const chunks = [];
      let received = 0;
      let truncated = false;
      res.on('data', chunk => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (received + buf.length >= maxBytes) {
          const remain = maxBytes - received;
          if (remain > 0) chunks.push(buf.subarray(0, remain));
          received = maxBytes;
          truncated = true;
          res.destroy();
          finish(null, { status, headers: resHeaders, buffer: Buffer.concat(chunks), truncated });
          return;
        }
        chunks.push(buf);
        received += buf.length;
      });
      res.on('end', () => finish(null, { status, headers: resHeaders, buffer: Buffer.concat(chunks), truncated }));
      res.on('close', () => {
        if (!settled && truncated) finish(null, { status, headers: resHeaders, buffer: Buffer.concat(chunks), truncated });
      });
      res.on('error', err => {
        if (truncated) finish(null, { status, headers: resHeaders, buffer: Buffer.concat(chunks), truncated });
        else finish(err);
      });
    });
    const timer = setTimeout(() => {
      req.destroy(new Error(`请求超时（>${Math.round(timeoutMs / 1000)}s）。`));
    }, timeoutMs);
    req.on('error', err => finish(err));
    req.end();
  });
}

function decodeEntities(str) {
  return str
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)));
}

function stripHtml(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? decodeEntities(titleMatch[1].replace(/\s+/g, ' ').trim()) : '';

  const descMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)
    || html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
  const description = descMatch ? decodeEntities(descMatch[1].trim()) : '';

  const cleaned = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ');

  const blocks = [];
  const blockRegex = /<(h1|h2|h3|p|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m;
  while ((m = blockRegex.exec(cleaned)) !== null && blocks.length < 120) {
    const tag = m[1].toLowerCase();
    const text = decodeEntities(m[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
    if (text.length >= (tag.startsWith('h') ? 3 : 20)) {
      blocks.push({ tag, text });
    }
  }

  const dois = Array.from(new Set((html.match(/\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/gi) || []).map(d => d.replace(/[.,;>)"']+$/, '')))).slice(0, 12);
  const pmids = Array.from(new Set((html.match(/pubmed\.ncbi\.nlm\.nih\.gov\/(\d{6,9})/gi) || []).map(s => s.split('/').at(-1)))).slice(0, 12);
  const tables = extractHtmlTables(cleaned);

  return { title, description, blocks, dois, pmids, tables };
}

export function extractHtmlTables(html) {
  const out = [];
  const tableRegex = /<table\b[^>]*>([\s\S]*?)<\/table>/gi;
  let tm;
  while ((tm = tableRegex.exec(html)) !== null && out.length < 8) {
    const inner = tm[1];
    const capMatch = inner.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i);
    const caption = capMatch ? decodeEntities(capMatch[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : '';
    const trRegex = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    const rawRows = [];
    let rm;
    while ((rm = trRegex.exec(inner)) !== null && rawRows.length < 300) {
      const cellRegex = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
      const cells = [];
      let cm;
      while ((cm = cellRegex.exec(rm[1])) !== null && cells.length < 40) {
        cells.push(decodeEntities(cm[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()));
      }
      if (cells.some(Boolean)) rawRows.push(cells);
    }
    if (rawRows.length >= 2 && rawRows[0].length >= 2) {
      const fields = rawRows[0].map((h, i) => h || `列_${i + 1}`);
      const rows = rawRows.slice(1).map(cells => Object.fromEntries(fields.map((f, i) => [f, cells[i] ?? ''])));
      out.push({
        index: out.length,
        title: caption || `网页表格 #${out.length + 1}`,
        fields,
        rows
      });
    }
  }
  return out;
}

export function detectEmbedPolicy(headers = {}) {
  const getHeader = name => {
    const v = headers[name] ?? headers[name.toLowerCase()];
    return Array.isArray(v) ? v.join('; ') : String(v || '').trim();
  };
  const xfo = getHeader('x-frame-options');
  if (/\b(deny|sameorigin|allow-from)\b/i.test(xfo)) {
    return { embedBlocked: true, embedReason: `X-Frame-Options: ${xfo}` };
  }
  const csp = getHeader('content-security-policy');
  const faMatch = csp.match(/frame-ancestors\s+([^;]+)/i);
  if (faMatch) {
    const policy = faMatch[1].trim();
    if (!/(^|\s)\*(\s|$)|https?:/i.test(policy) || /\b'none'\b|\b'self'\b/i.test(policy)) {
      return { embedBlocked: true, embedReason: `CSP frame-ancestors ${policy}` };
    }
  }
  return { embedBlocked: false, embedReason: null };
}

export function parseBiomedicalProtocol(rawInput) {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return null;

  if (/^ctgov:/i.test(trimmed)) {
    const q = trimmed.replace(/^ctgov:\s*/i, '').trim();
    return { kind: 'clinical_trials', query: q, canonicalUrl: /^nct\d{8}$/i.test(q) ? `https://clinicaltrials.gov/study/${q.toUpperCase()}` : `https://clinicaltrials.gov/search?term=${encodeURIComponent(q)}` };
  }
  if (/^nct\d{8}$/i.test(trimmed)) {
    const nct = trimmed.toUpperCase();
    return { kind: 'clinical_trials', query: nct, canonicalUrl: `https://clinicaltrials.gov/study/${nct}` };
  }
  if (/^(gse|gds|gpl)\d{3,9}$/i.test(trimmed)) {
    const acc = trimmed.toUpperCase();
    return { kind: 'ncbi_geo', accession: acc, canonicalUrl: `https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=${acc}` };
  }
  if (/^10\.\d{4,9}\/[-._;()/:A-Z0-9]+$/i.test(trimmed)) {
    const doi = trimmed.replace(/[.,;>)"']+$/, '');
    return { kind: 'literature_id', doi, pmid: null, canonicalUrl: `https://doi.org/${doi}` };
  }
  if (/^pmid:\s*\d{5,9}$/i.test(trimmed)) {
    const pmid = trimmed.replace(/\D/g, '');
    return { kind: 'literature_id', doi: null, pmid, canonicalUrl: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/` };
  }

  let parsed;
  try {
    parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : (trimmed.includes('.') && !trimmed.includes(' ') ? `https://${trimmed}` : ''));
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const pathStr = parsed.pathname;

  // 1. ClinicalTrials.gov URLs
  if (host === 'clinicaltrials.gov' || host === 'www.clinicaltrials.gov') {
    const nctMatch = `${pathStr}${parsed.search}`.match(/\b(NCT\d{8})\b/i);
    if (nctMatch) {
      const nct = nctMatch[1].toUpperCase();
      return { kind: 'clinical_trials', query: nct, canonicalUrl: parsed.href };
    }
    const q = parsed.searchParams.get('term') || parsed.searchParams.get('query.term') || parsed.searchParams.get('cond') || parsed.searchParams.get('intr');
    if (q) {
      return { kind: 'clinical_trials', query: q.trim(), canonicalUrl: parsed.href };
    }
  }

  // 2. DOI Resolver URLs (doi.org / dx.doi.org)
  if (host === 'doi.org' || host === 'dx.doi.org') {
    const cleanPath = decodeURIComponent(pathStr.replace(/^\/+/, '')).replace(/[.,;>)"']+$/, '');
    if (/^10\.\d{4,9}\/[-._;()/:A-Z0-9]+$/i.test(cleanPath)) {
      return { kind: 'literature_id', doi: cleanPath, pmid: null, canonicalUrl: parsed.href };
    }
  }

  // 3. PubMed Article URLs
  if ((host === 'pubmed.ncbi.nlm.nih.gov' || host === 'www.ncbi.nlm.nih.gov' || host === 'ncbi.nlm.nih.gov')) {
    const pmidMatch = host === 'pubmed.ncbi.nlm.nih.gov'
      ? pathStr.match(/^\/(\d{5,9})\/?$/)
      : pathStr.match(/^\/pubmed\/(\d{5,9})\/?$/i);
    if (pmidMatch) {
      return { kind: 'literature_id', doi: null, pmid: pmidMatch[1], canonicalUrl: parsed.href };
    }
    // 4. NCBI GEO Dataset / Series / Platform URLs
    if (/^\/geo\b/i.test(pathStr)) {
      const accParam = parsed.searchParams.get('acc') || pathStr.match(/\b((?:GSE|GDS|GPL|GSM)\d{3,9})\b/i)?.[1];
      if (accParam && /^(GSE|GDS|GPL|GSM)\d{3,9}$/i.test(accParam.trim())) {
        return { kind: 'ncbi_geo', accession: accParam.trim().toUpperCase(), canonicalUrl: parsed.href };
      }
    }
  }

  // 5. cBioPortal Cancer Genomics Portal URLs
  if (host === 'www.cbioportal.org' || host === 'cbioportal.org') {
    const rawIds = parsed.searchParams.get('id') || parsed.searchParams.get('studies') || '';
    const studyIds = rawIds.split(',').map(s => s.trim()).filter(s => /^[a-z0-9_.-]+$/i.test(s));
    const keyword = parsed.searchParams.get('q') || parsed.searchParams.get('keyword') || '';
    return { kind: 'cbioportal', studyIds, keyword: keyword.trim(), canonicalUrl: parsed.href };
  }

  return null;
}

export async function searchClinicalTrials(query, limit = 8) {
  const cleanQ = String(query || '').replace(/^ctgov:\s*/i, '').trim();
  if (!cleanQ) throw new Error('请输入临床试验检索词或 NCT 编号。');
  const isNct = /^NCT\d{8}$/i.test(cleanQ);
  const apiUrl = isNct
    ? `https://clinicaltrials.gov/api/v2/studies/${cleanQ.toUpperCase()}`
    : `https://clinicaltrials.gov/api/v2/studies?query.term=${encodeURIComponent(cleanQ)}&pageSize=${Math.min(20, Math.max(1, limit))}`;

  try {
    const resp = await fetch(apiUrl, {
      headers: { 'Accept': 'application/json', 'User-Agent': 'ClinSaber-ResearchReader/1.0' },
      signal: AbortSignal.timeout(15000)
    });
    if (!resp.ok) throw new Error(`ClinicalTrials.gov 返回 ${resp.status}`);
    const payload = await resp.json();
    const rawStudies = isNct ? [payload] : (payload.studies || []);
    const studies = rawStudies.map(st => {
      const proto = st.protocolSection || {};
      const idMod = proto.identificationModule || {};
      const statusMod = proto.statusModule || {};
      const sponsorMod = proto.sponsorCollaboratorsModule || {};
      const descMod = proto.descriptionModule || {};
      const designMod = proto.designModule || {};
      const condMod = proto.conditionsModule || {};
      const armsMod = proto.armsInterventionsModule || {};
      const outcomesMod = proto.outcomesModule || {};
      const eligMod = proto.eligibilityModule || {};
      const nctId = idMod.nctId || '';
      const rawEligibility = String(eligMod.eligibilityCriteria || '').replace(/\s+/g, ' ').trim();
      return {
        nctId,
        title: idMod.briefTitle || idMod.officialTitle || nctId,
        officialTitle: idMod.officialTitle || '',
        sponsor: sponsorMod.leadSponsor?.name || '',
        briefSummary: String(descMod.briefSummary || '').replace(/\s+/g, ' ').trim(),
        status: statusMod.overallStatus || 'UNKNOWN',
        startDate: statusMod.startDateStruct?.date || '',
        completionDate: statusMod.primaryCompletionDateStruct?.date || statusMod.completionDateStruct?.date || '',
        phase: (designMod.phases || []).join(', ') || 'N/A',
        studyType: designMod.studyType || '',
        enrollment: designMod.enrollmentInfo?.count ?? null,
        conditions: (condMod.conditions || []).join('; '),
        interventions: (armsMod.interventions || []).map(x => `${x.type || ''}: ${x.name || ''}`.replace(/^:\s*/, '')).join('; '),
        primaryOutcomes: (outcomesMod.primaryOutcomes || []).slice(0, 4).map(o => `${o.measure || ''}${o.timeFrame ? ` (${o.timeFrame})` : ''}`).filter(Boolean).join('；'),
        minAge: eligMod.minimumAge || '',
        sex: eligMod.sex || 'ALL',
        eligibilitySnippet: rawEligibility.slice(0, 420),
        eligibilityFull: rawEligibility.slice(0, 1800),
        url: nctId ? `https://clinicaltrials.gov/study/${nctId}` : 'https://clinicaltrials.gov/'
      };
    });
    return { source: 'clinicaltrials.gov-v2', ok: true, offline: false, query: cleanQ, studies };
  } catch (err) {
    const message = err?.message || 'ClinicalTrials.gov 当前离线或不可达';
    return {
      source: 'offline-unavailable',
      ok: false,
      offline: true,
      error: message,
      networkNotice: message,
      query: cleanQ,
      studies: []
    };
  }
}

async function fetchLiteratureByIdentifier({ doi, pmid, canonicalUrl }) {
  let paper = null;
  const query = pmid ? `${pmid}[UID]` : doi;
  try {
    const found = await searchPubMed(query);
    if (found?.length) {
      paper = doi
        ? (found.find(p => String(p.doi || '').toLowerCase() === doi.toLowerCase()) || found[0])
        : (found.find(p => String(p.pmid || '') === String(pmid)) || found[0]);
    }
  } catch {
    // Fallback to Crossref below if DOI is available
  }

  if ((!paper || !paper.abstract) && doi) {
    try {
      const crResp = await fetch(`https://api.crossref.org/works/${encodeURIComponent(doi)}`, {
        headers: { Accept: 'application/json', 'User-Agent': 'ClinSaber-ResearchReader/1.0' },
        signal: AbortSignal.timeout(12000)
      });
      if (crResp.ok) {
        const crPaper = crossrefPaper((await crResp.json())?.message || {});
        if (crPaper?.title) {
          paper = paper
            ? { ...crPaper, ...paper, abstract: paper.abstract || crPaper.abstract }
            : crPaper;
        }
      }
    } catch {
      // Keep PubMed record if present
    }
  }

  if (!paper || !paper.title) {
    throw new Error(`未能通过 PubMed / Crossref 公开题录接口解析标识符（${doi || pmid}），请点击右上角「外置打开」直接访问出版商页面。`);
  }

  const blocks = [
    { tag: 'h2', text: paper.title },
    {
      tag: 'p',
      text: [
        paper.authors ? `作者：${paper.authors}` : '',
        paper.journal ? `期刊：${paper.journal}${paper.year ? ` (${paper.year})` : ''}${paper.volume ? ` ${paper.volume}` : ''}${paper.issue ? `(${paper.issue})` : ''}${paper.pages ? `:${paper.pages}` : ''}` : '',
        paper.doi ? `DOI：${paper.doi}` : '',
        paper.pmid ? `PMID：${paper.pmid}` : ''
      ].filter(Boolean).join(' ｜ ')
    }
  ];
  if (paper.abstract) {
    blocks.push({ tag: 'h3', text: '摘要 · Abstract' });
    for (const para of String(paper.abstract).split(/\n{2,}/).map(s => s.trim()).filter(Boolean)) {
      blocks.push({ tag: 'p', text: para });
    }
  } else {
    blocks.push({ tag: 'p', text: '公开题录接口未返回全文摘要文本，可一键将题录纳入本项目文献库或点击「外置打开」查阅出版商原文。' });
  }

  const metaRow = {
    题名: paper.title || '',
    作者: paper.authors || '',
    年份: paper.year || '',
    期刊: paper.journal || '',
    卷期页码: [paper.volume, paper.issue ? `(${paper.issue})` : '', paper.pages ? `:${paper.pages}` : ''].filter(Boolean).join(''),
    DOI: paper.doi || '',
    PMID: paper.pmid || ''
  };

  return {
    mode: 'pubmed_search',
    url: canonicalUrl,
    title: paper.title,
    description: `${paper.journal || '医学文献'}${paper.year ? ` (${paper.year})` : ''} · 已通过官方公开题录接口（PubMed / Crossref）解析，支持一键纳入文献库或摘录为项目文稿。`,
    embedBlocked: true,
    embedReason: 'X-Frame-Options / Publisher Anti-Framing Policy',
    blocks,
    dois: paper.doi ? [paper.doi] : [],
    pmids: paper.pmid ? [String(paper.pmid)] : [],
    papers: [paper],
    tables: [{
      index: 0,
      title: `文献题录_${(paper.pmid || paper.doi || 'record').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 28)}`,
      fields: Object.keys(metaRow),
      rows: [metaRow]
    }]
  };
}

async function fetchNcbiGeoDataset(accession, canonicalUrl) {
  const base = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
  const searchUrl = `${base}esearch.fcgi?db=gds&retmode=json&retmax=8&term=${encodeURIComponent(`${accession}[ACCN]`)}`;
  const sResp = await fetch(searchUrl, {
    headers: { Accept: 'application/json', 'User-Agent': 'ClinSaber-ResearchReader/1.0' },
    signal: AbortSignal.timeout(15000)
  });
  if (!sResp.ok) throw new Error(`NCBI GEO E-utilities 返回 ${sResp.status}`);
  const ids = (await sResp.json())?.esearchresult?.idlist || [];
  if (!ids.length) throw new Error(`NCBI GEO 未找到编号为 ${accession} 的公开数据集。`);

  const sumResp = await fetch(`${base}esummary.fcgi?db=gds&retmode=json&id=${ids.join(',')}`, {
    headers: { Accept: 'application/json', 'User-Agent': 'ClinSaber-ResearchReader/1.0' },
    signal: AbortSignal.timeout(15000)
  });
  if (!sumResp.ok) throw new Error(`NCBI GEO 元数据接口返回 ${sumResp.status}`);
  const resultObj = (await sumResp.json())?.result || {};
  const records = ids.map(id => resultObj[id]).filter(Boolean);
  const rec = records.find(r => String(r.accession || '').toUpperCase() === accession.toUpperCase())
    || records.find(r => String(r.entrytype || '').toUpperCase() === 'GSE')
    || records[0];
  if (!rec) throw new Error(`NCBI GEO 未返回 ${accession} 的有效元数据。`);

  const pmids = Array.isArray(rec.pubmedids) ? rec.pubmedids.map(String).filter(Boolean) : [];
  let linkedPapers = [];
  if (pmids.length) {
    try {
      linkedPapers = await searchPubMed(pmids.slice(0, 4).map(id => `${id}[UID]`).join(' OR '));
    } catch {
      linkedPapers = [];
    }
  }

  const samples = Array.isArray(rec.samples) ? rec.samples : [];
  const totalSamples = Number(rec.n_samples) || samples.length;
  const platform = rec.gpl ? `GPL${String(rec.gpl).replace(/^GPL/i, '')}` : 'N/A';

  const sampleRows = samples.slice(0, 300).map(sm => {
    const rawTitle = String(sm.title || '').trim();
    const setMatch = rawTitle.match(/\[([^\]]+)\]\s*$/);
    return {
      GSM编号: sm.accession || '',
      样本标题: rawTitle,
      队列分组: setMatch ? setMatch[1] : '',
      数据集: rec.accession || accession,
      检测平台: platform,
      物种: rec.taxon || ''
    };
  });

  const blocks = [
    { tag: 'h2', text: `${rec.accession || accession} · ${rec.title || 'NCBI GEO Dataset'}` },
    {
      tag: 'p',
      text: [
        `数据类型：${rec.gdstype || rec.entrytype || 'GEO Series'}`,
        `物种：${rec.taxon || 'Homo sapiens'}`,
        `检测平台：${platform}`,
        `总样本量：n = ${totalSamples}`,
        rec.suppfile ? `原始补充文件格式：${rec.suppfile}` : '',
        rec.pdat ? `公开日期：${rec.pdat}` : '',
        rec.bioproject ? `BioProject：${rec.bioproject}` : ''
      ].filter(Boolean).join(' ｜ ')
    }
  ];
  if (rec.summary) {
    blocks.push({ tag: 'h3', text: '数据集研究摘要 · Summary' });
    blocks.push({ tag: 'p', text: String(rec.summary).replace(/\s+/g, ' ').trim() });
  }
  if (rec.ftplink) {
    blocks.push({ tag: 'p', text: `官方数据下载归档目录（FTP）：${rec.ftplink}` });
  }
  if (samples.length) {
    blocks.push({ tag: 'h3', text: `代表性样本预览（共 ${totalSamples} 例，前 ${Math.min(12, samples.length)} 例）` });
    for (const sm of samples.slice(0, 12)) {
      blocks.push({ tag: 'p', text: `${sm.accession} — ${sm.title}` });
    }
  }

  return {
    mode: 'pubmed_search',
    url: canonicalUrl,
    title: `${rec.accession || accession}: ${rec.title || 'NCBI GEO Dataset'}`,
    description: `NCBI GEO 官方开放接口（Entrez GDS）已解析：${totalSamples} 例样本（平台 ${platform}），可直接将样本元数据清单沉淀至项目「数据库」${linkedPapers.length ? '，或将关联发表文献纳入「文献库」' : ''}。`,
    embedBlocked: true,
    embedReason: 'X-Frame-Options: SAMEORIGIN (ncbi.nlm.nih.gov)',
    blocks,
    dois: linkedPapers.map(p => p.doi).filter(Boolean),
    pmids,
    papers: linkedPapers,
    tables: sampleRows.length ? [{
      index: 0,
      title: `GEO_${rec.accession || accession}_样本清单${totalSamples > sampleRows.length ? `_前${sampleRows.length}例` : ''}`,
      fields: Object.keys(sampleRows[0]),
      rows: sampleRows
    }] : []
  };
}

async function fetchCbioPortalPage({ studyIds = [], keyword = '', canonicalUrl }) {
  const apiBase = 'https://www.cbioportal.org/api';
  const headers = { Accept: 'application/json', 'User-Agent': 'ClinSaber-ResearchReader/1.0' };
  let studies = [];

  if (studyIds.length) {
    const fetched = await Promise.all(studyIds.slice(0, 6).map(async id => {
      const r = await fetch(`${apiBase}/studies/${encodeURIComponent(id)}`, { headers, signal: AbortSignal.timeout(12000) });
      return r.ok ? r.json() : null;
    }));
    studies = fetched.filter(Boolean);
  } else if (keyword) {
    const r = await fetch(`${apiBase}/studies?projection=SUMMARY&keyword=${encodeURIComponent(keyword)}&pageSize=20&pageNumber=0`, {
      headers,
      signal: AbortSignal.timeout(15000)
    });
    if (!r.ok) throw new Error(`cBioPortal API 返回 ${r.status}`);
    studies = await r.json();
  } else {
    const [gliomaResp, tcgaResp] = await Promise.all([
      fetch(`${apiBase}/studies?projection=SUMMARY&keyword=glioma&pageSize=12&pageNumber=0`, { headers, signal: AbortSignal.timeout(15000) }),
      fetch(`${apiBase}/studies?projection=SUMMARY&keyword=tcga&pageSize=12&pageNumber=0`, { headers, signal: AbortSignal.timeout(15000) })
    ]);
    if (!gliomaResp.ok && !tcgaResp.ok) throw new Error(`cBioPortal API 返回 ${gliomaResp.status}`);
    const listA = gliomaResp.ok ? await gliomaResp.json() : [];
    const listB = tcgaResp.ok ? await tcgaResp.json() : [];
    const seen = new Set();
    for (const s of [...listA, ...listB]) {
      if (s?.studyId && !seen.has(s.studyId)) {
        seen.add(s.studyId);
        studies.push(s);
      }
    }
  }

  const rows = studies.slice(0, 50).map(s => ({
    队列ID: s.studyId || '',
    队列名称: s.name || '',
    癌种代码: s.cancerTypeId || '',
    总样本量: s.allSampleCount ?? '',
    参考基因组: s.referenceGenome || '',
    文献引用: s.citation || '',
    PMID: s.pmid || ''
  }));
  const pmids = Array.from(new Set(studies.map(s => String(s.pmid || '').trim()).filter(p => /^\d{5,9}$/.test(p)))).slice(0, 12);

  const headingTitle = studyIds.length === 1 && studies[0]
    ? `cBioPortal 基因组队列 · ${studies[0].name} (${studies[0].studyId})`
    : `cBioPortal for Cancer Genomics · 公开肿瘤基因组队列目录${keyword ? `（检索：${keyword}）` : ''}`;

  const blocks = [
    { tag: 'h2', text: headingTitle },
    {
      tag: 'p',
      text: studyIds.length
        ? `已通过 cBioPortal 官方开放 REST API 解析 ${studies.length} 个指定临床基因组队列。也可在地址栏输入 https://www.cbioportal.org/study/summary?id=lgg_tcga 读取任意特定队列。`
        : `已通过 cBioPortal 官方开放 REST API 实时同步 ${studies.length} 个代表性肿瘤基因组公开队列（含 CNS 胶质瘤与 TCGA 泛癌参考队列），可一键将队列目录表沉淀至「数据库」。`
    },
    ...studies.slice(0, 20).map(s => ({
      tag: 'p',
      text: `[${s.studyId} · n=${s.allSampleCount ?? '-'} · ${s.referenceGenome || 'hg19'}] ${s.name}${s.citation ? ` — ${s.citation}` : ''}${s.pmid ? ` (PMID: ${s.pmid})` : ''}${s.description ? ` ｜ ${String(s.description).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()}` : ''}`
    }))
  ];

  return {
    mode: 'reader',
    url: canonicalUrl,
    title: headingTitle,
    description: `数据源：cBioPortal Public REST API（共匹配 ${studies.length} 个公开肿瘤基因组队列，支持一键提取结构化队列表沉淀至项目「数据库」）。`,
    embedBlocked: true,
    embedReason: 'X-Frame-Options: DENY (www.cbioportal.org)',
    blocks,
    dois: [],
    pmids,
    papers: [],
    tables: rows.length ? [{
      index: 0,
      title: studyIds.length === 1 ? `cBioPortal_${studyIds[0]}` : 'cBioPortal_公开肿瘤基因组队列目录',
      fields: Object.keys(rows[0]),
      rows
    }] : []
  };
}

export async function fetchResearchPage(rawInput) {
  const trimmedInput = String(rawInput || '').trim();
  const bioProto = parseBiomedicalProtocol(trimmedInput);

  if (bioProto?.kind === 'clinical_trials') {
    const ct = await searchClinicalTrials(bioProto.query);
    const tableRows = ct.studies.map(s => ({
      NCT编号: s.nctId,
      试验标题: s.title,
      状态: s.status,
      分期: s.phase,
      样本量: s.enrollment ?? '',
      适应证: s.conditions,
      干预措施: s.interventions,
      关键入排标准: s.eligibilitySnippet
    }));
    const single = ct.studies.length === 1 ? ct.studies[0] : null;
    const blocks = single
      ? [
          { tag: 'h2', text: `${single.nctId} · ${single.title}` },
          ...(single.officialTitle && single.officialTitle !== single.title ? [{ tag: 'p', text: `正式注册全称：${single.officialTitle}` }] : []),
          {
            tag: 'p',
            text: [
              `招募状态：${single.status}`,
              `临床分期：${single.phase}`,
              single.enrollment != null ? `目标/实际样本量：n = ${single.enrollment}` : '',
              single.sponsor ? `主导机构：${single.sponsor}` : '',
              single.startDate ? `启动时间：${single.startDate}` : '',
              single.completionDate ? `预计完成：${single.completionDate}` : ''
            ].filter(Boolean).join(' ｜ ')
          },
          { tag: 'p', text: `目标适应证：${single.conditions || '-'} ｜ 干预药物/方案：${single.interventions || '-'}` },
          ...(single.primaryOutcomes ? [{ tag: 'p', text: `主要研究终点：${single.primaryOutcomes}` }] : []),
          ...(single.briefSummary ? [{ tag: 'h3', text: '研究设计概要 · Brief Summary' }, { tag: 'p', text: single.briefSummary }] : []),
          ...(single.eligibilityFull ? [{ tag: 'h3', text: '入组与排除标准 · Eligibility Criteria' }, { tag: 'p', text: single.eligibilityFull }] : [])
        ]
      : (ct.studies.length
          ? ct.studies.map(s => ({ tag: 'p', text: `[${s.nctId} · ${s.phase} · ${s.status}] ${s.title} ｜ 干预：${s.interventions || '-'} ｜ 入排要点：${s.eligibilitySnippet}` }))
          : [{ tag: 'p', text: ct.offline ? `ClinicalTrials.gov 离线不可达：${ct.error || ct.networkNotice || '无法连接外网'}` : '未检索到匹配的临床试验记录。' }]);

    return {
      mode: 'clinical_trials',
      url: bioProto.canonicalUrl,
      title: single ? `${single.nctId} · ${single.title}` : `ClinicalTrials.gov 临床试验：${ct.query}`,
      offline: Boolean(ct.offline),
      error: ct.error || null,
      embedBlocked: true,
      embedReason: 'X-Frame-Options: SAMEORIGIN (clinicaltrials.gov)',
      description: ct.offline
        ? `ClinicalTrials.gov 当前离线或不可达（${ct.error || ct.networkNotice || '网络错误'}），未返回离线虚构试验。`
        : `共匹配 ${ct.studies.length} 项临床试验（数据源：${ct.source} 官方接口），可一键将试验注册表沉淀至「数据库」或摘录为项目文稿。`,
      blocks,
      dois: [],
      pmids: [],
      papers: [],
      trials: ct.studies,
      tables: tableRows.length ? [{
        index: 0,
        title: `ClinicalTrials_${ct.query.slice(0, 30)}`,
        fields: Object.keys(tableRows[0]),
        rows: tableRows
      }] : []
    };
  }

  if (bioProto?.kind === 'literature_id') {
    return fetchLiteratureByIdentifier(bioProto);
  }

  if (bioProto?.kind === 'ncbi_geo') {
    return fetchNcbiGeoDataset(bioProto.accession, bioProto.canonicalUrl);
  }

  if (bioProto?.kind === 'cbioportal') {
    return fetchCbioPortalPage(bioProto);
  }

  const resolved = await normalizeAndValidatePublicUrl(rawInput);
  if (resolved.kind === 'pubmed_search') {
    const indexName = resolved.papers.some(p => p.source === 'crossref') ? 'Crossref' : 'PubMed';
    const pubTableRows = resolved.papers.map(p => ({
      PMID: p.pmid || '',
      题名: p.title || '',
      作者: p.authors || '',
      年份: p.year || '',
      期刊: p.journal || '',
      DOI: p.doi || ''
    }));
    return {
      mode: 'pubmed_search',
      url: resolved.url,
      title: `${indexName} 检索：${resolved.query}`,
      description: `共检索到 ${resolved.papers.length} 篇相关医学文献，可直接一键纳入文献库或将检索汇总表沉淀入数据库。`,
      embedBlocked: true,
      embedReason: 'X-Frame-Options: SAMEORIGIN (pubmed.ncbi.nlm.nih.gov)',
      blocks: resolved.papers.map(p => ({ tag: 'p', text: `${p.title} — ${p.authors} (${p.year}, ${p.journal})${p.doi ? ' DOI: ' + p.doi : ''}` })),
      dois: resolved.papers.map(p => p.doi).filter(Boolean),
      pmids: resolved.papers.map(p => p.pmid).filter(Boolean),
      papers: resolved.papers,
      tables: pubTableRows.length ? [{ index: 0, title: `PubMed检索_${resolved.query.slice(0, 28)}`, fields: Object.keys(pubTableRows[0]), rows: pubTableRows }] : []
    };
  }

  const target = new URL(resolved.url);
  if (target.hostname === 'api.crossref.org' && /^\/works\/10\.\d{4,9}\//i.test(target.pathname)) {
    const response = await fetchPinnedPublicUrl(resolved.url, {
      address: resolved.address,
      family: resolved.family,
      headers: { Accept: 'application/json', 'User-Agent': 'ClinSaber-ResearchReader/1.0' },
      timeoutMs: 10000,
      maxBytes: 1500000
    });
    if (response.status < 200 || response.status >= 300) throw new Error(`Crossref 题录返回 ${response.status}`);
    const paper = crossrefPaper((JSON.parse(response.buffer.toString('utf8'))).message || {});
    if (!paper.title || !paper.doi) throw new Error('该 DOI 未返回有效题录。');
    return {
      mode: 'reader', url: paper.url, title: paper.title, description: 'Crossref · ' + paper.journal,
      blocks: [{ tag: 'p', text: paper.abstract || `${paper.authors} (${paper.year}). ${paper.journal}. ${paper.doi}` }],
      dois: [paper.doi], pmids: [], papers: [paper], tables: []
    };
  }
  const reqHeaders = {
    'User-Agent': 'ClinSaber-ResearchReader/1.0 (+Local Clinician Research Workstation)',
    'Accept': 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
    'Accept-Encoding': 'identity'
  };
  let current = resolved;
  let response;
  for (let redirects = 0; redirects <= 5; redirects++) {
    response = await fetchPinnedPublicUrl(current.url, {
      address: current.address,
      family: current.family,
      headers: reqHeaders,
      timeoutMs: 15000,
      maxBytes: 1500000
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const redirect = response.headers.location;
    if (!redirect || redirects === 5) throw new Error('公开网页重定向无法完成。');
    const next = new URL(Array.isArray(redirect) ? redirect[0] : redirect, current.url);
    if (!['http:', 'https:'].includes(next.protocol)) throw new Error('公开网页重定向必须使用 HTTP 或 HTTPS。');
    const nextValidated = await normalizeAndValidatePublicUrl(next.href);
    if (nextValidated.kind !== 'url') throw new Error('公开网页重定向目标无效。');
    current = nextValidated;
  }

  if (response.status < 200 || response.status >= 300) {
    // If a publisher article URL embeds a DOI and blocks automated HTML requests (401/403/429), resolve metadata via official PubMed / Crossref APIs
    const embeddedDoi = decodeURIComponent(`${new URL(current.url).pathname}`).match(/\b(10\.\d{4,9}\/[-._;()/:A-Z0-9]+)\b/i)?.[1]?.replace(/[.,;>)"']+$/, '');
    if (embeddedDoi && [401, 403, 406, 429].includes(response.status)) {
      return fetchLiteratureByIdentifier({ doi: embeddedDoi, pmid: null, canonicalUrl: resolved.url });
    }
    throw new Error(`目标网站返回状态码 ${response.status}，可点击右侧「外置打开」直接访问。`);
  }

  const embedPolicy = detectEmbedPolicy(response.headers);
  const contentType = String(response.headers['content-type'] || '');
  const text = new TextDecoder('utf-8').decode(response.buffer);

  if (contentType.includes('text/plain') || contentType.includes('application/json')) {
    return {
      mode: 'reader',
      url: current.url,
      title: new URL(current.url).hostname,
      description: contentType,
      ...embedPolicy,
      blocks: [{ tag: 'p', text: text.slice(0, 12000) }],
      dois: [],
      pmids: [],
      papers: [],
      tables: []
    };
  }

  const parsed = stripHtml(text);
  return {
    mode: 'reader',
    url: current.url,
    title: parsed.title || new URL(current.url).hostname,
    description: parsed.description,
    ...embedPolicy,
    blocks: parsed.blocks.length
      ? parsed.blocks
      : [{
          tag: 'p',
          text: embedPolicy.embedBlocked
            ? '该页面为前端动态单页应用，且目标站点启用了浏览器防嵌入安全头（X-Frame-Options / CSP），请点击右上角「外置打开」在系统浏览器中使用完整交互功能。'
            : '该页面主要由前端动态脚本渲染；可切换至「内嵌沙盒」或点击右上角「外置打开」查看完整交互界面。'
        }],
    dois: parsed.dois,
    pmids: parsed.pmids,
    papers: [],
    tables: parsed.tables || []
  };
}

export function clipPageToDocument(projectId, { title, url, summary, excerpts = [], folderId = null }, actor = 'human') {
  const cleanTitle = String(title || '网页摘录笔记').trim().slice(0, 120);
  const contentNodes = [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: cleanTitle }] },
    { type: 'paragraph', content: [{ type: 'text', text: `来源网址：${url} ｜ 摘录时间：${new Date().toISOString().slice(0, 10)}` }] }
  ];
  if (summary) contentNodes.push({ type: 'paragraph', content: [{ type: 'text', text: String(summary).slice(0, 1000) }] });
  for (const line of excerpts.slice(0, 30)) {
    contentNodes.push({ type: 'paragraph', content: [{ type: 'text', text: String(line).slice(0, 1500) }] });
  }
  return put('document', randomUUID(), {
    projectId,
    title: '摘录 · ' + cleanTitle.slice(0, 100),
    folderId: folderSlot(projectId, 'document', folderId),
    content: { type: 'doc', content: contentNodes },
    analysisIds: [],
    analysisLinks: {},
    citationIds: []
  }, { actor, summary: `保存网页摘录文稿：${cleanTitle.slice(0, 36)}`, projectId });
}
