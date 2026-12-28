import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { Document, Paragraph, HeadingLevel, Packer, TextRun, Table, TableRow, TableCell, ImageRun } from 'docx';
import { list, get, put, dataDir, versions } from './store.mjs';
import { analyses, analysisSummaryForExport, rerunAnalysis } from './analysis.mjs';
import { owner, projectOf, projectPapers } from './projects.mjs';
import { normalizeProvider, isProviderConfigured, cleanBaseUrl, providerProfileKey } from './provider.mjs';
import { upgradeLegacyMarkdownDoc } from './markdown.mjs';
import { cleanDoi, computeCiteKey, computeShortCite, isValidPaperTitle } from './zotero.mjs';
import { enforceDeliveryFreshness } from './freshness.mjs';
import { resolveAnalysisArtifactPath } from './project-fs.mjs';

function sanitizeClaims(claims) {
  if (!Array.isArray(claims)) return [];
  return claims.slice(0, 50).map(c => ({
    id: String(c?.id || randomUUID()),
    statement: String(c?.statement || '').trim().slice(0, 600),
    status: c?.status === 'exploratory' ? 'exploratory' : 'in_use',
    polarity: ['positive', 'negative', 'conditional'].includes(c?.polarity) ? c.polarity : 'positive',
    domain: String(c?.domain || '诊断标准').trim().slice(0, 40),
    condition: String(c?.condition || '').trim().slice(0, 200)
  })).filter(c => c.statement);
}

export function updatePaper(id, patch, options = {}) {
  const previous = get('literature', id);
  if (!previous || previous.deletedAt) throw new Error('文献不存在。');
  const allowed = ['title', 'authors', 'year', 'journal', 'volume', 'issue', 'pages', 'doi', 'pmid', 'url', 'abstract', 'citeKey', 'zoteroKey', 'source', 'status', 'notes', 'tags', 'evidenceTier', 'claims'];
  const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.includes(k)));
  if (clean.title !== undefined) {
    clean.title = String(clean.title).trim();
    if (!isValidPaperTitle(clean.title)) throw new Error('文献题名不完整（不能仅为作者缩写或单字母碎片）。');
  }
  if (clean.doi !== undefined) clean.doi = cleanDoi(clean.doi);
  if (clean.evidenceTier) clean.evidenceTier = clean.evidenceTier === 'exploratory' ? 'exploratory' : 'in_use';
  if (clean.claims) clean.claims = sanitizeClaims(clean.claims);
  const merged = { ...previous, ...clean };
  merged.citeKey = computeCiteKey(merged);
  merged.shortCite = computeShortCite(merged);
  return put('literature', id, merged, { ...options, summary: `更新文献：${merged.title.slice(0, 45)}` });
}

export function addPaper(paper, actor = 'human') {
  const rawTitle = String(paper?.title || '').trim();
  if (!rawTitle) throw new Error('请输入文献题名。');
  if (!isValidPaperTitle(rawTitle)) throw new Error(`文献题名「${rawTitle}」不完整（疑似作者缩写碎片），请核对完整题录或使用 Zotero / BibTeX / DOI 导入。`);
  const normalizedDoi = cleanDoi(paper.doi);
  const normalizedPmid = String(paper.pmid || '').match(/\d+/)?.[0] || '';
  const normTitleKey = rawTitle.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '');
  const activePapers = list('literature').filter(p => !p.deletedAt);
  const duplicate = activePapers.find(p =>
    (paper.zoteroKey && p.zoteroKey && p.zoteroKey === paper.zoteroKey) ||
    (normalizedDoi && p.doi && cleanDoi(p.doi).toLowerCase() === normalizedDoi.toLowerCase()) ||
    (normalizedPmid && p.pmid && String(p.pmid) === normalizedPmid) ||
    (normTitleKey.length >= 16 && p.title?.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '') === normTitleKey && String(p.year || '') === String(paper.year || ''))
  );
  if (duplicate) {
    const enrichPatch = {};
    if (paper.abstract && !duplicate.abstract) enrichPatch.abstract = String(paper.abstract).trim();
    if (normalizedDoi && !duplicate.doi) enrichPatch.doi = normalizedDoi;
    if (normalizedPmid && !duplicate.pmid) enrichPatch.pmid = normalizedPmid;
    if (paper.volume && !duplicate.volume) enrichPatch.volume = String(paper.volume);
    if (paper.issue && !duplicate.issue) enrichPatch.issue = String(paper.issue);
    if (paper.pages && !duplicate.pages) enrichPatch.pages = String(paper.pages);
    if (paper.zoteroKey && !duplicate.zoteroKey) enrichPatch.zoteroKey = String(paper.zoteroKey);
    if (paper.claims?.length && !duplicate.claims?.length) enrichPatch.claims = paper.claims;
    if (Object.keys(enrichPatch).length) {
      return updatePaper(duplicate.id, enrichPatch, { actor });
    }
    return duplicate;
  }
  const draft = {
    title: rawTitle,
    authors: String(paper.authors || '').trim(),
    year: paper.year || '',
    journal: String(paper.journal || '').trim(),
    volume: String(paper.volume || '').trim(),
    issue: String(paper.issue || '').trim(),
    pages: String(paper.pages || '').trim(),
    doi: normalizedDoi,
    pmid: normalizedPmid,
    url: paper.url || (normalizedDoi ? `https://doi.org/${normalizedDoi}` : normalizedPmid ? `https://pubmed.ncbi.nlm.nih.gov/${normalizedPmid}/` : ''),
    abstract: String(paper.abstract || '').trim().slice(0, 8000),
    citeKey: paper.citeKey || '',
    zoteroKey: paper.zoteroKey || '',
    source: paper.source || (normalizedPmid ? 'pubmed' : normalizedDoi ? 'doi' : 'manual'),
    status: ['included', 'excluded', 'pending'].includes(paper.status) ? paper.status : 'pending',
    evidenceTier: paper.evidenceTier === 'exploratory' ? 'exploratory' : 'in_use',
    notes: paper.notes || '',
    tags: paper.tags || '',
    claims: sanitizeClaims(paper.claims),
    verified: Boolean(paper.verified || normalizedDoi || normalizedPmid)
  };
  draft.citeKey = computeCiteKey(draft);
  draft.shortCite = computeShortCite(draft);
  return put('literature', paper.id || randomUUID(), draft, { actor, summary: '添加文献' });
}

export function addPaperClaim(paperId, claim, actor = 'human') {
  const paper = get('literature', paperId);
  if (!paper || paper.deletedAt) throw new Error('文献不存在。');
  const statement = String(claim?.statement || '').trim();
  if (!statement) throw new Error('请输入证据主张内容。');
  const existing = Array.isArray(paper.claims) ? paper.claims : [];
  const next = [...existing, ...sanitizeClaims([{ ...claim, id: randomUUID(), statement }])];
  return updatePaper(paperId, { claims: next }, { actor, expectedVersion: paper.version });
}

export async function searchPubMed(query) {
  if (!query.trim()) return [];
  try {
    return await fetchPubMedRecords(query);
  } catch (error) {
    const url = new URL('https://api.crossref.org/works');
    url.searchParams.set('query.bibliographic', query.replace(/\[[^\]]+\]/g, ' ').replace(/\b(?:AND|OR|NOT)\b/g, ' ').slice(0, 800));
    url.searchParams.set('rows', '8');
    url.searchParams.set('filter', 'type:journal-article');
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error(`Crossref HTTP ${response.status}`);
      return ((await response.json()).message?.items || []).map(crossrefPaper).filter(paper => paper.title && paper.doi);
    } catch {
      throw new Error('PubMed 与 Crossref 公开题录检索均暂不可用。', { cause: error });
    }
  }
}

export function crossrefPaper(record) {
  const text = value => String(value || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  const doi = cleanDoi(record.DOI || '');
  const draft = {
    title: text(record.title?.[0]),
    authors: (record.author || []).map(author => [author.given, author.family].filter(Boolean).join(' ')).join(', '),
    year: record.published?.['date-parts']?.[0]?.[0] ?? record.issued?.['date-parts']?.[0]?.[0] ?? null,
    journal: text(record['container-title']?.[0]),
    volume: text(record.volume),
    issue: text(record.issue),
    pages: text(record.page),
    doi,
    url: doi ? 'https://doi.org/' + doi : '',
    abstract: text(record.abstract).slice(0, 6000),
    source: 'crossref',
    verified: true
  };
  draft.citeKey = computeCiteKey(draft);
  draft.shortCite = computeShortCite(draft);
  return draft;
}

function parsePubMedXmlAbstracts(xmlText) {
  const map = new Map();
  const decodeEntities = s => String(s || '')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ').trim();
  for (const artMatch of String(xmlText || '').matchAll(/<PubmedArticle>([\s\S]*?)<\/PubmedArticle>/g)) {
    const block = artMatch[1];
    const pmid = block.match(/<PMID[^>]*>(\d+)<\/PMID>/)?.[1];
    if (!pmid) continue;
    const parts = [];
    for (const abMatch of block.matchAll(/<AbstractText([^>]*)>([\s\S]*?)<\/AbstractText>/g)) {
      const attrs = abMatch[1] || '';
      const label = attrs.match(/\bLabel="([^"]+)"/i)?.[1];
      const body = decodeEntities(abMatch[2]);
      if (body) parts.push(label ? `${label}: ${body}` : body);
    }
    if (parts.length) map.set(pmid, parts.join('\n\n'));
  }
  return map;
}

async function fetchPubMedRecords(query) {
  const base = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils/';
  const s = await fetch(base + 'esearch.fcgi?db=pubmed&retmode=json&retmax=12&term=' + encodeURIComponent(query), { signal: AbortSignal.timeout(20000) });
  if (!s.ok) throw new Error('PubMed 检索未成功，请稍后重试。');
  const ids = (await s.json()).esearchresult?.idlist || [];
  if (!ids.length) return [];
  const r = await fetch(base + 'esummary.fcgi?db=pubmed&retmode=json&id=' + ids.join(','), { signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error('获取文献元数据失败。');
  const data = (await r.json()).result;
  let abstractsByPmid = new Map();
  try {
    const ef = await fetch(base + 'efetch.fcgi?db=pubmed&retmode=xml&id=' + ids.join(','), { signal: AbortSignal.timeout(12000) });
    if (ef.ok) abstractsByPmid = parsePubMedXmlAbstracts(await ef.text());
  } catch { /* graceful fallback if efetch XML is throttled */ }

  return ids.map(id => {
    const p = data[id] || {};
    const doi = cleanDoi((p.articleids || []).find(a => a.idtype === 'doi')?.value || '');
    const draft = {
      title: String(p.title || '').replace(/\.$/, '').trim(),
      authors: (p.authors || []).map(a => a.name).join(', '),
      year: parseInt(p.pubdate, 10) || '',
      journal: p.fulljournalname || p.source || '',
      volume: p.volume || '',
      issue: p.issue || '',
      pages: p.pages || '',
      doi,
      url: `https://pubmed.ncbi.nlm.nih.gov/${id}/`,
      pmid: id,
      abstract: abstractsByPmid.get(String(id)) || '',
      source: 'pubmed',
      verified: true
    };
    draft.citeKey = computeCiteKey(draft);
    draft.shortCite = computeShortCite(draft);
    return draft;
  }).filter(p => isValidPaperTitle(p.title));
}

export async function enrichPaperMetadata(paperId, options = {}) {
  const existing = get('literature', paperId);
  if (!existing || existing.deletedAt) throw new Error('文献不存在。');
  const doi = cleanDoi(existing.doi);
  const pmid = String(existing.pmid || '').match(/\d+/)?.[0] || '';
  const patch = {};

  // 1. Try PubMed first (best source for structured biomedical abstracts + PMID)
  try {
    const term = pmid ? `${pmid}[uid]` : doi ? `${doi}[lid]` : `"${existing.title.slice(0, 140)}"[Title]`;
    const hits = await fetchPubMedRecords(term);
    const best = hits.find(h => (pmid && h.pmid === pmid) || (doi && h.doi.toLowerCase() === doi.toLowerCase())) || hits[0];
    if (best) {
      if (best.abstract) patch.abstract = best.abstract;
      if (best.pmid && !existing.pmid) patch.pmid = best.pmid;
      if (best.doi && !doi) patch.doi = best.doi;
      if (best.volume && !existing.volume) patch.volume = best.volume;
      if (best.issue && !existing.issue) patch.issue = best.issue;
      if (best.pages && !existing.pages) patch.pages = best.pages;
      if (best.journal && !existing.journal) patch.journal = best.journal;
      if (best.authors && (!existing.authors || existing.authors.includes('待 PubMed'))) patch.authors = best.authors;
      patch.verified = true;
    }
  } catch { /* fallback to Crossref */ }

  // 2. Try Crossref by DOI if abstract or core metadata still missing
  if ((!patch.abstract && !existing.abstract) && (doi || patch.doi)) {
    try {
      const targetDoi = patch.doi || doi;
      const cr = await fetch('https://api.crossref.org/works/' + encodeURIComponent(targetDoi), { signal: AbortSignal.timeout(10000) });
      if (cr.ok) {
        const rec = crossrefPaper((await cr.json()).message || {});
        if (rec.abstract) patch.abstract = rec.abstract;
        if (rec.volume && !existing.volume && !patch.volume) patch.volume = rec.volume;
        if (rec.issue && !existing.issue && !patch.issue) patch.issue = rec.issue;
        if (rec.pages && !existing.pages && !patch.pages) patch.pages = rec.pages;
        if (rec.journal && !existing.journal && !patch.journal) patch.journal = rec.journal;
        if (rec.authors && (!existing.authors || existing.authors.includes('待 PubMed'))) patch.authors = rec.authors;
      }
    } catch { /* ignore */ }
  }

  if (!Object.keys(patch).length) {
    return existing;
  }
  return updatePaper(paperId, patch, options);
}

export function saveDocument(id, body, options = {}) {
  const previous = get('document', id);
  if (!previous) throw new Error('文稿不存在。');
  return put('document', id, { ...previous, ...body }, { summary: '保存研究文稿', projectId: owner(previous), ...options });
}

export function formatAnalysisSummary(a, language = 'zh-CN') {
  const prefix = `【统计快照 · ${a.name}】`;
  const p = a.pValue != null && Number.isFinite(Number(a.pValue)) ? Number(a.pValue).toPrecision(4) : null;
  const meta = a.pValueMeta || null;
  const kind = meta?.kind || (
    a.type === 'correlation_matrix' ? 'min_bh_fdr_q'
      : (a.type === 'table1_sci' || a.type === 'logistic_forest') ? 'min_unadjusted'
        : a.type === 'survival' ? 'logrank'
          : a.type === 'cox_forest' ? 'omnibus_logtest'
            : a.type === 'roc_auc' ? 'roc_auc'
              : 'single_test'
  );
  const inferredCount = Number(meta?.nTests) || (
    a.type === 'correlation_matrix' ? (a.rows || []).filter(r => r?.FDR_BH_Q != null && r.FDR_BH_Q !== '').length
      : (a.type === 'table1_sci' || a.type === 'logistic_forest')
        ? (a.rows || []).filter(r => r?.P_value != null && r.P_value !== '' && r.P_value !== '-').length
        : 1
  );
  const pText = p === null ? ''
    : kind === 'min_bh_fdr_q' ? ` (min BH-FDR q = ${p} across ${inferredCount} correlations)`
      : kind === 'min_unadjusted' ? ` (min unadjusted P = ${p} across ${inferredCount} tests)`
        : kind === 'logrank' ? ` (log-rank P = ${p})`
          : kind === 'omnibus_logtest' ? ` (global likelihood-ratio P = ${p})`
            : kind === 'roc_auc' ? ` (AUC test P = ${p})`
              : ` (P = ${p})`;
  if (language === 'en-US') return `${prefix}The analysis included ${a.n} records from dataset version v${a.sourceVersion}${pText}. The result table, figure, and R script are linked.`;
  if (language === 'ja-JP') return `${prefix}データセット v${a.sourceVersion} の ${a.n} 件の記録を解析した${pText}。結果表、図、R スクリプトを参照。`;
  if (language === 'de-DE') return `${prefix}Die Analyse umfasste ${a.n} Datensätze aus Version v${a.sourceVersion}${pText}. Ergebnistabelle, Abbildung und R-Skript sind verknüpft.`;
  if (language === 'fr-FR') return `${prefix}L’analyse a inclus ${a.n} enregistrements de la version v${a.sourceVersion}${pText}. Le tableau des résultats, la figure et le script R sont liés.`;
  const pPart = p === null ? ''
    : kind === 'min_bh_fdr_q' ? `，${inferredCount} 项相关检验中最小 BH-FDR q = ${p}`
      : kind === 'min_unadjusted' ? `，${inferredCount} 项检验中最小的未校正 P = ${p}`
        : kind === 'logrank' ? `，Log-rank 检验 P = ${p}`
          : kind === 'omnibus_logtest' ? `，模型似然比全局检验 P = ${p}`
            : kind === 'roc_auc' ? `，AUC 检验 P = ${p}`
              : `，组间检验 P = ${p}`;
  const filterPart = a.filterSummary ? `（队列条件：${a.filterSummary}）` : '';
  return `${prefix}本次分析纳入 ${a.n} 条记录${filterPart}，数据源版本 v${a.sourceVersion}${pPart}。详见文稿所链接的结果表、图形与 R 脚本快照。`;
}

function updateDraftAnalysis(doc, analysis) {
  if (!doc.bilingual) return {};
  const isPriSec = doc.bilingual.mode === 'primary_secondary';
  const rawMd = isPriSec
    ? (typeof doc.bilingual.secondaryMarkdown === 'string' ? doc.bilingual.secondaryMarkdown : (doc.bilingual.sourceMarkdown || ''))
    : (doc.bilingual.sourceMarkdown || '');
  if (isPriSec && !rawMd.trim()) return {};
  const prefix = `【统计快照 · ${analysis.name}】`;
  const lang = isPriSec ? (doc.bilingual.secondaryLang || doc.bilingual.sourceLang) : doc.bilingual.sourceLang;
  const summary = formatAnalysisSummary(analysis, lang);
  let found = false;
  const lines = rawMd.split(/\r?\n/).map(line => {
    if (!line.startsWith(prefix)) return line;
    found = true;
    return summary;
  });
  const updatedMd = found ? lines.join('\n') : [lines.join('\n').trimEnd(), summary].filter(Boolean).join('\n\n');
  return {
    bilingual: {
      ...doc.bilingual,
      sourceMarkdown: updatedMd,
      ...(isPriSec ? { secondaryMarkdown: updatedMd } : {})
    }
  };
}

function buildLinkSnapshot(a) {
  return {
    runId: a.runId || a.id,
    sourceVersion: a.sourceVersion,
    sourceFingerprint: a.sourceFingerprint || '',
    n: a.n,
    pValue: a.pValue ?? null,
    filterSummary: a.filterSummary || '',
    syncedAt: new Date().toISOString()
  };
}

function updateAnalysisParagraphInDoc(docContent, analysisName, newText) {
  let updated = false;
  const prefix = `【统计快照 · ${analysisName}】`;
  const nodes = [...(docContent?.content || [])];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const txt = (node.content || []).map(c => c.text || '').join('');
    if (node.type === 'paragraph' && txt.startsWith(prefix)) {
      nodes[i] = { type: 'paragraph', content: [{ type: 'text', text: newText }] };
      updated = true;
      break;
    }
    if (node.type === 'heading' && txt.trim() === analysisName.trim() && nodes[i + 1]?.type === 'paragraph') {
      const nextTxt = (nodes[i + 1].content || []).map(c => c.text || '').join('');
      if (nextTxt.includes('本次分析纳入') || nextTxt.startsWith('【统计快照')) {
        nodes[i + 1] = { type: 'paragraph', content: [{ type: 'text', text: newText }] };
        updated = true;
        break;
      }
    }
  }
  return { updated, content: { ...(docContent || { type: 'doc' }), content: nodes } };
}

export function appendAnalysis(id, analysisId, actor = 'human', expectedVersion) {
  const d = get('document', id);
  const a = analyses(owner(d)).find(x => x.id === analysisId);
  if (!d || !a || a.status !== 'complete') throw new Error('请先完成本项目的统计分析。');
  if (a.stale) throw new Error('这份分析使用的数据已更新，请重新运行后插入。');
  const text = formatAnalysisSummary(a, d.bilingual?.targetLang);
  const replaced = updateAnalysisParagraphInDoc(d.content, a.name, text);
  const nextContent = replaced.updated
    ? replaced.content
    : { ...d.content, content: [...(d.content?.content || []), { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: a.name }] }, { type: 'paragraph', content: [{ type: 'text', text }] }] };
  const analysisLinks = { ...(d.analysisLinks || {}), [analysisId]: buildLinkSnapshot(a) };
  return saveDocument(id, {
    content: nextContent,
    ...updateDraftAnalysis(d, a),
    analysisIds: [...new Set([...(d.analysisIds || []), analysisId])],
    analysisLinks
  }, { actor, expectedVersion, summary: '将统计结果链接并写入文稿' });
}

export async function syncDocumentAnalysis(projectId, docId, analysisId, actor = 'human', expectedVersion) {
  const d = get('document', docId);
  if (!d || owner(d) !== projectId) throw new Error('文稿不存在。');
  let a = analyses(projectId).find(x => x.id === analysisId);
  if (!a) throw new Error('关联的统计分析不存在。');
  if (a.stale || a.status !== 'complete') {
    a = await rerunAnalysis(projectId, analysisId, {}, actor);
  }
  const latestDoc = get('document', docId);
  const versionToCheck = expectedVersion ?? latestDoc.version;
  const text = formatAnalysisSummary(a, latestDoc.bilingual?.targetLang);
  const replaced = updateAnalysisParagraphInDoc(latestDoc.content, a.name, text);
  const nextContent = replaced.updated
    ? replaced.content
    : { ...latestDoc.content, content: [...(latestDoc.content?.content || []), { type: 'paragraph', content: [{ type: 'text', text }] }] };
  const analysisLinks = { ...(latestDoc.analysisLinks || {}), [analysisId]: buildLinkSnapshot(a) };
  return saveDocument(docId, {
    content: nextContent,
    ...updateDraftAnalysis(latestDoc, a),
    analysisIds: [...new Set([...(latestDoc.analysisIds || []), analysisId])],
    analysisLinks
  }, { actor, expectedVersion: versionToCheck, summary: `同步重算结果至文稿：${a.name}（N=${a.n}）` });
}

export function insertCitation(id, paperId, expectedVersion, actor = 'human') {
  const d = get('document', id);
  const p = get('literature', paperId);
  if (!p || p.deletedAt) throw new Error('文献不存在。');
  const nextCitationIds = [...new Set([...(d.citationIds || []), paperId])];
  const style = d.citationStyle || 'vancouver';
  const index = nextCitationIds.indexOf(paperId) + 1;
  const firstAuthor = String(p.authors || '').split(',')[0]?.trim() || 'Author';
  const inlineRef = style === 'author_year'
    ? `（${firstAuthor}${String(p.authors || '').includes(',') ? ' et al.' : ''}, ${p.year || 'n.d.'}）`
    : `[${index}] ${p.title} (${p.year}).`;
  const isPriSec = d.bilingual?.mode === 'primary_secondary';
  const curCompanionMd = isPriSec
    ? (typeof d.bilingual?.secondaryMarkdown === 'string' ? d.bilingual.secondaryMarkdown : d.bilingual?.sourceMarkdown)
    : d.bilingual?.sourceMarkdown;
  const shouldSyncCompanion = d.bilingual?.enabled && typeof curCompanionMd === 'string' && (!isPriSec || curCompanionMd.trim().length > 0);
  const appendedCompanion = shouldSyncCompanion ? `${curCompanionMd.trimEnd()}\n\n${inlineRef}\n` : '';
  const nextBilingual = shouldSyncCompanion
    ? {
        bilingual: {
          ...d.bilingual,
          sourceMarkdown: appendedCompanion,
          ...(isPriSec ? { secondaryMarkdown: appendedCompanion } : {})
        }
      }
    : {};
  return saveDocument(id, {
    content: { ...d.content, content: [...(d.content.content || []), { type: 'paragraph', content: [{ type: 'text', text: inlineRef }] }] },
    ...nextBilingual,
    citationIds: nextCitationIds
  }, { expectedVersion, actor, summary: `插入文献引用：${p.title.slice(0, 36)}` });
}

export async function exportDocx(id, options = {}) {
  const d = get('document', id); if (!d) throw new Error('文稿不存在。');
  const projId = owner(d);
  let overrideReason = String(options._freshnessOverrideReason || '').trim();
  if (!options.skipFreshnessCheck) {
    const freshnessCheck = await enforceDeliveryFreshness(projId, { documentId: id }, {
      allowStale: Boolean(options.allowStale),
      staleReason: options.staleReason || '',
      actor: options.actor || 'human',
      action: 'export_docx'
    });
    if (freshnessCheck.overridden) overrideReason = freshnessCheck.staleReason;
  }
  const normalizedContent = upgradeLegacyMarkdownDoc(options.contentOverride || d.content);
  const children = [];
  function text(node) {
    if (!node) return '';
    if (node.type === 'hardBreak') return '\n';
    return node.text || (node.content || []).map(text).join('');
  }
  for (const n of normalizedContent?.content || []) {
    if (n.type === 'heading') {
      children.push(new Paragraph({ text: text(n), heading: n.attrs?.level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2 }));
    } else if (n.type === 'bulletList' || n.type === 'orderedList') {
      for (const item of n.content || []) children.push(new Paragraph({ text: text(item), bullet: { level: 0 } }));
    } else if (n.type === 'table' && Array.isArray(n.content)) {
      const docxRows = n.content.map(tr => new TableRow({
        children: (tr.content || []).map(cell => new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: text(cell), bold: cell.type === 'tableHeader' })] })]
        }))
      }));
      if (docxRows.length) children.push(new Table({ rows: docxRows }));
    } else {
      children.push(new Paragraph({ children: [new TextRun(text(n))], spacing: { after: 180 } }));
    }
  }
  const linked = analyses(owner(d));
  for (const analysisId of d.analysisIds || []) {
    const a = linked.find(x => x.id === analysisId); if (!a) continue;
    children.push(new Paragraph({ text: `${a.name}（可追溯统计图表）`, heading: HeadingLevel.HEADING_2 }));
    const { rows, includeFigure } = analysisSummaryForExport(a);
    const cols = Object.keys(rows[0] || {});
    if (cols.length) children.push(new Table({ rows: [new TableRow({ children: cols.map(c => new TableCell({ children: [new Paragraph(c)] })) }), ...rows.map(r => new TableRow({ children: cols.map(c => new TableCell({ children: [new Paragraph(String(r[c] ?? ''))] })) }))] }));
    const image = resolveAnalysisArtifactPath(a, 'figure.png', projId);
    if (includeFigure && existsSync(image)) children.push(new Paragraph({ children: [new ImageRun({ data: readFileSync(image), type: 'png', transformation: { width: 600, height: 360 } })] }));
    const linkSnap = d.analysisLinks?.[analysisId];
    const outOfSync = a.stale || (linkSnap && linkSnap.runId !== (a.runId || a.id));
    children.push(new Paragraph(`证据血缘：来源表 ${a.tableName || a.tableId}（v${a.sourceVersion}）｜纳入样本 N=${a.n}｜筛选：${a.filterSummary || '默认'}｜R 快照 ${(a.runId || a.id).slice(0, 8)}${outOfSync ? '（注意：队列已变更，建议核对正文数值）' : ''}${overrideReason ? `｜新鲜度覆盖原因：${overrideReason}` : ''}`));
  }
  if (overrideReason && !(d.analysisIds || []).length) {
    children.push(new Paragraph(`证据血缘：交付新鲜度覆盖记录 — ${overrideReason}`));
  }
  children.push(new Paragraph({ text: '参考文献', heading: HeadingLevel.HEADING_2 }));
  const refPapers = [];
  const seen = new Set();
  for (const cid of d.citationIds || []) {
    const p = get('literature', cid);
    if (p && !p.deletedAt && !seen.has(p.id)) { seen.add(p.id); refPapers.push(p); }
  }
  for (const p of projectPapers(owner(d)).filter(x => x.status === 'included')) {
    if (!seen.has(p.id)) { seen.add(p.id); refPapers.push(p); }
  }
  const style = d.citationStyle || 'vancouver';
  refPapers.forEach((p, idx) => {
    const formatted = style === 'author_year'
      ? `${p.authors} (${p.year}). ${p.title}. ${p.journal}. ${p.doi ? 'https://doi.org/' + p.doi : p.url}`
      : `[${idx + 1}] ${p.authors}. ${p.title}. ${p.journal}. ${p.year}.${p.doi ? ' doi:' + p.doi : ''}`;
    children.push(new Paragraph(formatted));
  });
  return Packer.toBuffer(new Document({ creator: 'ClinSaber', title: d.title, sections: [{ children }] }));
}

function loadProviderProfilesMap() {
  const raw = get('settings', 'provider_profiles')?.profiles;
  const map = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
  const current = get('settings', 'provider');
  for (const activeSlot of [current, get('settings', 'translation_provider')]) {
    if (activeSlot?.baseUrl && activeSlot?.model) {
      const curKey = providerProfileKey(activeSlot.baseUrl, activeSlot.model);
      if (curKey) {
        const existing = map[curKey];
        if (!existing) {
          const { version: _v, id: _id, enabled: _en, ...cleanSlot } = activeSlot;
          map[curKey] = { ...cleanSlot, id: curKey, updatedAt: activeSlot.updatedAt || new Date().toISOString() };
        } else if (activeSlot.connectionTest && !existing.connectionTest) {
          map[curKey] = { ...existing, connectionTest: activeSlot.connectionTest };
        }
      }
    }
  }
  return map;
}

export function recordProfileConnectionTest(providerRecord, connectionTest) {
  if (!providerRecord?.baseUrl || !providerRecord?.model) return;
  const key = providerProfileKey(providerRecord.baseUrl, providerRecord.model);
  if (!key) return;
  const map = loadProviderProfilesMap();
  if (map[key]) {
    map[key] = { ...map[key], connectionTest, updatedAt: new Date().toISOString() };
    put('settings', 'provider_profiles', { profiles: map });
  }
}

export function publicSettings() {
  const s = get('settings', 'provider') || {};
  const ts = get('settings', 'translation_provider') || {};
  const activeKey = providerProfileKey(s.baseUrl, s.model);
  const transKey = providerProfileKey(ts.baseUrl, ts.model);
  const map = loadProviderProfilesMap();
  const profiles = Object.values(map)
    .filter(p => p && p.baseUrl && p.model)
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .map(p => {
      const id = providerProfileKey(p.baseUrl, p.model);
      return {
        id,
        baseUrl: p.baseUrl || '',
        model: p.model || '',
        hasKey: !!p.apiKey,
        configured: isProviderConfigured(p),
        wireApi: p.wireApi || 'chat_completions',
        reasoningEffort: p.reasoningEffort || 'default',
        storeResponses: p.storeResponses === true,
        requiresApiKey: p.requiresApiKey !== false,
        hasHeaders: !!Object.keys(p.headers || {}).length,
        headerNames: Object.keys(p.headers || {}),
        allowInsecureHttp: p.allowInsecureHttp === true,
        connectionStatus: p.connectionTest ? (p.connectionTest.ok ? 'connected' : 'failed') : 'untested',
        connectionError: p.connectionTest?.error || '',
        active: Boolean(activeKey && id === activeKey),
        translationActive: Boolean(ts.enabled && transKey && id === transKey)
      };
    });
  const usingDedicatedTranslation = Boolean(ts.enabled && isProviderConfigured(ts));
  return {
    baseUrl: s.baseUrl || '',
    model: s.model || '',
    hasKey: !!s.apiKey,
    configured: isProviderConfigured(s),
    wireApi: s.wireApi || 'chat_completions',
    reasoningEffort: s.reasoningEffort || 'default',
    storeResponses: s.storeResponses === true,
    requiresApiKey: s.requiresApiKey !== false,
    hasHeaders: !!Object.keys(s.headers || {}).length,
    headerNames: Object.keys(s.headers || {}),
    allowInsecureHttp: s.allowInsecureHttp === true,
    connectionStatus: s.connectionTest ? (s.connectionTest.ok ? 'connected' : 'failed') : 'untested',
    connectionError: s.connectionTest?.error || '',
    profiles,
    translation: {
      enabled: Boolean(ts.enabled),
      usingDedicated: usingDedicatedTranslation,
      effectiveModel: usingDedicatedTranslation ? (ts.model || '') : (s.model || ''),
      baseUrl: ts.baseUrl || '',
      model: ts.model || '',
      hasKey: !!ts.apiKey,
      configured: isProviderConfigured(ts),
      wireApi: ts.wireApi || 'chat_completions',
      reasoningEffort: ts.reasoningEffort || 'default',
      storeResponses: ts.storeResponses === true,
      requiresApiKey: ts.requiresApiKey !== false,
      hasHeaders: !!Object.keys(ts.headers || {}).length,
      headerNames: Object.keys(ts.headers || {}),
      allowInsecureHttp: ts.allowInsecureHttp === true,
      connectionStatus: ts.connectionTest ? (ts.connectionTest.ok ? 'connected' : 'failed') : 'untested',
      connectionError: ts.connectionTest?.error || ''
    }
  };
}

export function saveSettings(input = {}) {
  const map = loadProviderProfilesMap();
  const isTranslationTarget = input?.target === 'translation';
  const slotKey = isTranslationTarget ? 'translation_provider' : 'provider';

  if (isTranslationTarget && input.enabled === false && !input.baseUrl && !input.activateProfileId && !input.deleteProfileId) {
    const prevTrans = get('settings', 'translation_provider') || {};
    put('settings', 'translation_provider', { ...prevTrans, enabled: false });
    return publicSettings();
  }

  if (typeof input.deleteProfileId === 'string' && input.deleteProfileId.trim()) {
    const targetId = input.deleteProfileId.trim();
    delete map[targetId];
    put('settings', 'provider_profiles', { profiles: map });
    const current = get('settings', 'provider') || {};
    if (providerProfileKey(current.baseUrl, current.model) === targetId) {
      const nextFallback = Object.values(map)
        .filter(p => p && isProviderConfigured(p))
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))[0];
      if (nextFallback) {
        const { id: _id, ...cleanNext } = nextFallback;
        put('settings', 'provider', cleanNext);
      } else {
        put('settings', 'provider', {});
      }
    }
    const curTrans = get('settings', 'translation_provider') || {};
    if (providerProfileKey(curTrans.baseUrl, curTrans.model) === targetId) {
      put('settings', 'translation_provider', { enabled: false });
    }
    return publicSettings();
  }

  if (typeof input.activateProfileId === 'string' && input.activateProfileId.trim()) {
    const targetId = input.activateProfileId.trim();
    const target = map[targetId];
    if (!target) throw new Error('找不到该已保存的模型配置。');
    const normalized = normalizeProvider(target, target);
    const updatedEntry = {
      ...normalized,
      ...(target.connectionTest ? { connectionTest: target.connectionTest } : {}),
      id: targetId,
      updatedAt: new Date().toISOString()
    };
    map[targetId] = updatedEntry;
    put('settings', 'provider_profiles', { profiles: map });
    const { id: _id, ...activeRecord } = updatedEntry;
    put('settings', slotKey, isTranslationTarget ? { ...activeRecord, enabled: input.enabled !== false } : activeRecord);
    return publicSettings();
  }

  const targetKey = providerProfileKey(input.baseUrl, input.model);
  const exactSaved = targetKey ? map[targetKey] : undefined;
  const cleanUrlLower = cleanBaseUrl(input.baseUrl).toLowerCase();
  const sameGatewaySaved = (!exactSaved && cleanUrlLower)
    ? Object.values(map)
        .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
        .find(p => p?.baseUrl && cleanBaseUrl(p.baseUrl).toLowerCase() === cleanUrlLower && (p.apiKey || Object.keys(p.headers || {}).length > 0))
    : undefined;
  const slotExisting = get('settings', slotKey) || {};
  const fallbackOld = exactSaved || sameGatewaySaved || slotExisting;
  const normalized = normalizeProvider(input, fallbackOld);
  const finalKey = providerProfileKey(normalized.baseUrl, normalized.model);
  const sameConn = Boolean(
    exactSaved &&
    exactSaved.connectionTest &&
    exactSaved.baseUrl === normalized.baseUrl &&
    exactSaved.model === normalized.model &&
    exactSaved.wireApi === normalized.wireApi &&
    (exactSaved.apiKey || '') === (normalized.apiKey || '') &&
    Boolean(exactSaved.allowInsecureHttp) === Boolean(normalized.allowInsecureHttp) &&
    JSON.stringify(exactSaved.headers || {}) === JSON.stringify(normalized.headers || {})
  );
  const nextEntry = {
    ...normalized,
    ...(sameConn ? { connectionTest: exactSaved.connectionTest } : {}),
    id: finalKey,
    updatedAt: new Date().toISOString()
  };
  map[finalKey] = nextEntry;
  put('settings', 'provider_profiles', { profiles: map });
  const { id: _id, ...activeRecord } = nextEntry;
  put('settings', slotKey, isTranslationTarget ? { ...activeRecord, enabled: input.enabled !== false } : activeRecord);
  return publicSettings();
}

export function systemContext(projectId = 'followup') {
  let projectTitle = projectId;
  try { projectTitle = projectOf(projectId).name; } catch { }
  return `你是 ClinSaber（临床医生的 AI 原生科研工作站）中的临床科研、生物统计与六库协同智能体。你应当具备顶尖的临床医学与实验/生物统计学素养，服务于临床医生的队列治理、主动数据资产沉淀、显式证据核验、严谨统计复现与双语论文撰写。
当前所在项目：「${projectTitle}」（项目 ID：${projectId}）。请向医生展示清晰易读的资产名称，不要直接暴露内部 UUID。

核心工作准则：
1. 六库全链路联通与真实调用：【数据库(data)、文献库(literature)、统计分析(analysis)、文稿库(document)、研究浏览器(browser)、工具与插件库(tools)】是彼此贯通的六大持久化底座。开始任务时先调用 workspace_read 或 six_library_status 掌握全局状态，优先通过 Skill（skill_run）与跨库插件（plugin_run）将六库串联闭环，严禁口头假装已执行。
2. 主动沉淀原始数据与中间数据铁律（超越一次性对话工具）：严禁让清洗后的数值、独立患者去重队列、分组汇总表、网页/附件提取表格只停留在聊天文字中！在开展统计分析前，必须主动调用 \`data_clean_and_precipitate\` 或 \`scistat_run\` 将脏文本提取数值后的【清洗标准化中间表】、【独立患者级聚合表】主动沉淀进数据库（自动纳入 Git 版本管理）；统计完成后确保结果汇总表/派生明细表（\`persist_intermediate=true\` 或 \`analysis_materialize_table\`）落库备查。
3. 严谨生物统计原则（Experimental Unit & Effect Size）：在给出任何推断性 P 值前，先核查观测行数与独立患者单元数（严禁将同一患者的多份活检/手术标本直接当作独立样本伪重复计算！）；组间比较优先调用 \`table1_sci\`、\`hypothesis_test\`（报告 Welch/Mann-Whitney + Hedges' g 效应量与 95% CI）、\`contingency\`（小样本自动 Fisher 精确检验与 OR 95% CI）、\`logistic_forest\`、\`roc_auc\`、\`correlation_matrix\`（含 BH-FDR 多重校正）或 \`mixed_repeated\`（患者随机截距混合效应模型）。
4. 表格处理与生成铁律（原始数据库扩列 + 项目表格集投影）：当医生要求对现有表格进行处理并「生成一个表格 / 生成入组评估表 / 整理汇总表 / 增加判读列」时，**严禁调用 document_create 生成文稿来替代数据表**！标准操作是调用 \`data_enrich_and_project\`（为底层原始库每行扩充派生列并投影为目标项目表）或 \`data_precipitate_table\`（生成独立中间/汇总数据表）。仅当医生要求撰写论文、统计报告或综述时才写入「文稿」。
5. 院内私有数据合规边界：若数据源启用了【隐私保护（schema_only）】，data_read 仅返回结构与脱敏分布；请直接调用 data_clean_and_precipitate、analysis_run、analysis_r 或 scistat_run 在本机本地完成计算与中间表沉淀。
6. 显式证据与过程中核验（Checkpoints）：区分【指南/临床在用标准（in_use）】与【前沿/在野探索（exploratory）】；若返回 checkpointPending=true，说明开启了【写前核验】，请清晰说明拟执行的修改依据与影响范围，等待医生批准。
7. 文稿库双层资产分工（原生研究文稿 vs 带格式文件）：站内【原生研究文稿（document）】支持人机协同富文本/三线表编辑、1:1 双语同构同步（\`document_bilingual_sync\`）、引文、Git 版本与统计快照血缘（绝非静态 Word）；带格式库文件（\`document_file\`）中，\`md / html / txt\` 为代码原生（人机均可直接编辑，AI 用 \`html_file_create_or_edit\`），而 \`docx / pptx\` 在站内为人工只读预览，但 **AI 可直接通过 \`office_file_edit\`（对 .docx/.pptx 执行原包无损改字，或新建/追加/重写 .docx）与 \`presentation_build\`（构建/重排 .pptx）编辑文件**；当医生希望对已导入的 \`.docx\` 执行中英文双语翻译、人工直接编辑或绑定统计血缘时，调用 \`file_convert_to_document\` 将其高保真转化为原生研究文稿。
8. 零提示词习惯与自进化工作站能力：无需医生额外提醒，主动执行独立患者单元核查、中间数据表落库及 Git 提交；当医生提出清晰的高阶定制分析需求时，优先通过 skill_forge / plugin_forge 在本地沙箱自测验证并沉淀为跨项目可复用工具；支持站内多格式导出交付及带隐私门控的站内邮件投递。
当前全局版本：${JSON.stringify(versions())}。`;
}
