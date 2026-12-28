import { useEffect, useState } from 'react';
import { BookmarkPlus, BookOpen, Database, ExternalLink, FilePlus2, Globe, LoaderCircle, Plus, Search, ShieldAlert } from 'lucide-react';
import { api } from './api';
import type { Bookmark, ExtractedWebTable, Manuscript, Paper, ReaderPage } from './types';
import { useI18n } from './i18n';

function isInternalRenderUrl(rawUrl: string) {
  return rawUrl.includes('/files/') && rawUrl.endsWith('/render');
}

/**
 * Sandbox flags for the embedded page.
 * Same-origin (or unparseable / relative) URLs are the app's own pages, rendered project files or the API:
 * they must never combine scripts with allow-same-origin, otherwise they could call the local API with the app's origin.
 * External origins keep allow-same-origin (many research sites break on an opaque origin: storage / cookies) and
 * allow-forms (database search boxes), but not allow-popups: the toolbar already has an "External" link.
 */
function frameSandbox(rawUrl: string) {
  let sameOrigin = true; // fail closed
  try { sameOrigin = new URL(rawUrl, window.location.origin).origin === window.location.origin; } catch { sameOrigin = true; }
  return sameOrigin ? 'allow-scripts' : 'allow-scripts allow-same-origin allow-forms';
}

export default function ResearchBrowser({
  scope,
  folderId,
  initialBookmark,
  readOnly = false,
  externalPreview,
  bookmarks,
  onRefresh,
  onOpenDocument,
  onOpenTable,
  onError
}: {
  scope: string;
  folderId: string | null;
  initialBookmark?: Bookmark;
  readOnly?: boolean;
  externalPreview?: { url: string; title: string; nonce: number } | null;
  bookmarks: Bookmark[];
  onRefresh?: () => Promise<void>;
  onOpenDocument?: (docId: string) => void;
  onOpenTable?: (tableId: string) => void;
  onError: (s: string) => void;
}) {
  const { t } = useI18n();
  const [address, setAddress] = useState(externalPreview?.url || initialBookmark?.url || bookmarks[0]?.url || 'WHO CNS5 IDH-mutant astrocytoma CDKN2A');
  const [mode, setMode] = useState<'reader' | 'iframe'>(externalPreview ? 'iframe' : 'reader');
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState<ReaderPage | null>(null);
  const [savingClip, setSavingClip] = useState(false);
  const [savingTableIdx, setSavingTableIdx] = useState<number | null>(null);
  const [addingBookmark, setAddingBookmark] = useState(false);
  const [unresolvedDoi, setUnresolvedDoi] = useState<string | null>(null);

  function openTarget(targetUrl: string, targetTitle = '') {
    const trimmed = targetUrl.trim();
    if (!trimmed) return;
    setAddress(trimmed);
    if (isInternalRenderUrl(trimmed)) {
      setMode('iframe');
      setPage({
        mode: 'reader',
        url: trimmed,
        title: targetTitle || trimmed,
        embedBlocked: false,
        blocks: [],
        dois: [],
        pmids: []
      });
    } else {
      setMode('reader');
      void loadReader(trimmed);
    }
  }

  useEffect(() => {
    if (externalPreview?.url) {
      openTarget(externalPreview.url, externalPreview.title);
    }
  }, [externalPreview?.nonce]);

  useEffect(() => {
    if (initialBookmark?.url) {
      openTarget(initialBookmark.url, initialBookmark.name);
    }
  }, [initialBookmark?.id, initialBookmark?.url]);

  useEffect(() => {
    if (externalPreview?.url || initialBookmark?.url) return;
    if (bookmarks[0]?.url) {
      openTarget(bookmarks[0].url, bookmarks[0].name);
    } else {
      setMode('reader');
      setPage(null);
    }
  }, [scope]);

  async function loadReader(target = address) {
    if (!target.trim()) return;
    setLoading(true);
    try {
      const result = await api<ReaderPage>(scope + '/browser/fetch?url=' + encodeURIComponent(target.trim()));
      setPage(result);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function saveCurrentBookmark() {
    const url = page?.url || (address.startsWith('http') ? address : '');
    if (!url) { onError(t('请先输入有效的 HTTP/HTTPS 地址后再收藏。', 'Enter a valid HTTP/HTTPS address before bookmarking.')); return; }
    setAddingBookmark(true);
    try {
      await api<Bookmark>(scope + '/bookmarks', 'POST', { name: page?.title || new URL(url).hostname, url, folderId });
      await onRefresh?.();
    } catch (e) { onError((e as Error).message); }
    finally { setAddingBookmark(false); }
  }

  async function clipToManuscript() {
    if (!page) return;
    setSavingClip(true);
    try {
      const doc = await api<Manuscript>(scope + '/browser/clip', 'POST', {
        title: page.title,
        url: page.url,
        summary: page.description,
        excerpts: page.blocks.slice(0, 18).map(b => b.text)
      });
      await onRefresh?.();
      onOpenDocument?.(doc.id);
    } catch (e) { onError((e as Error).message); }
    finally { setSavingClip(false); }
  }

  async function precipitateTable(tbl: ExtractedWebTable) {
    if (!page) return;
    setSavingTableIdx(tbl.index);
    try {
      const saved = await api<{ projectTable?: { id: string } }>(scope + '/browser/extract-table', 'POST', {
        name: `${page.title.slice(0, 42)} · ${tbl.title}`,
        url: page.url,
        pageTitle: page.title,
        stage: page.mode === 'clinical_trials' ? 'intermediate' : 'raw',
        fields: tbl.fields,
        rows: tbl.rows
      });
      await onRefresh?.();
      if (saved.projectTable?.id && onOpenTable) onOpenTable(saved.projectTable.id);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setSavingTableIdx(null);
    }
  }

  async function importDetectedPaper(p: Partial<Paper>) {
    try {
      await api<Paper>(scope + '/literature', 'POST', { ...p, status: 'included', addToProject: true });
      await onRefresh?.();
    } catch (e) { onError((e as Error).message); }
  }

  async function importDoi(doi: string) {
    setUnresolvedDoi(null);
    try {
      const results = await api<Paper[]>(scope + '/literature/search?q=' + encodeURIComponent(doi));
      if (results.length) await importDetectedPaper(results[0]);
      else setUnresolvedDoi(doi); // never invent authors / year: ask the user first
    } catch (e) { onError((e as Error).message); }
  }

  /** Only after the user confirms: a clearly labeled placeholder. The DOI is kept in url/notes (not the doi field) so the server does not mark it verified. */
  async function importUnverifiedDoi(doi: string) {
    await importDetectedPaper({
      title: t(`【未核实】DOI ${doi}`, `[Unverified] DOI ${doi}`),
      authors: '',
      year: '',
      journal: '',
      url: 'https://doi.org/' + doi,
      source: 'unverified_doi',
      tags: 'unverified',
      notes: t(`未能自动检索到该 DOI 的题录，仅作占位，引用前请核对：${doi}`, `No metadata was found for this DOI. Placeholder only; verify before citing: ${doi}`)
    });
    setUnresolvedDoi(null);
  }

  const trimmedAddr = address.trim();
  const activeUrl = isInternalRenderUrl(trimmedAddr)
    ? trimmedAddr
    : (page?.url || (trimmedAddr.startsWith('http://') || trimmedAddr.startsWith('https://') || trimmedAddr.startsWith('/api/') ? trimmedAddr : ''));
  const isBlockedExternalIframe = mode === 'iframe' && Boolean(activeUrl) && !isInternalRenderUrl(activeUrl) && Boolean(page?.embedBlocked && page?.url === activeUrl);

  return (
    <div className="research-browser">
      <form
        className="browser-bar"
        onSubmit={e => {
          e.preventDefault();
          openTarget(address);
        }}
      >
        <Globe size={15} />
        <input
          aria-label={t('研究浏览器地址或检索词', 'Browser URL or query')}
          value={address}
          onChange={e => setAddress(e.target.value)}
          placeholder={t('输入 https:// 网址、DOI、PMID、NCT/GSE编号 或检索词…', 'Enter https:// URL, DOI, PMID, NCT/GSE ID, or query…')}
        />
        <button className="button primary compact" disabled={loading || !address.trim()}>
          {loading ? <LoaderCircle size={13} className="spin" /> : <Search size={13} />}{t('访问', 'Go')}
        </button>
        <div className="browser-mode-switch">
          <button
            type="button"
            className={mode === 'reader' ? 'active' : ''}
            onClick={() => {
              setMode('reader');
              if (activeUrl && !isInternalRenderUrl(activeUrl) && (!page || page.url !== activeUrl || !page.blocks.length) && !loading) {
                void loadReader(activeUrl);
              }
            }}
          >
            {t('智能摘录', 'Reader')}
          </button>
          <button
            type="button"
            className={mode === 'iframe' ? 'active' : ''}
            onClick={() => {
              setMode('iframe');
              if (activeUrl && !isInternalRenderUrl(activeUrl) && (!page || page.url !== activeUrl) && !loading) {
                void loadReader(activeUrl);
              }
            }}
            disabled={!activeUrl}
          >
            {t('内嵌沙盒', 'Sandbox')}
          </button>
        </div>
        {activeUrl && (
          <>
            {!readOnly && <button type="button" className="button compact" disabled={addingBookmark} onClick={() => void saveCurrentBookmark()}>
              <BookmarkPlus size={13} />{t('收藏', 'Bookmark')}
            </button>}
            <a className="button compact" href={activeUrl} target="_blank" rel="noreferrer"><ExternalLink size={13} />{t('外置打开', 'External')}</a>
          </>
        )}
      </form>

      {bookmarks.length > 0 && (
        <div className="bookmark-pills">
          {bookmarks.map(b => (
            <button
              key={b.id}
              className={'lineage-chip ' + (activeUrl === b.url ? 'active-bm' : '')}
              onClick={() => openTarget(b.url, b.name)}
              title={b.url}
            >
              <Globe size={11} />{b.name}
            </button>
          ))}
        </div>
      )}

      {mode === 'iframe' && activeUrl ? (
        <div className="browser-iframe-stage">
          {isBlockedExternalIframe ? (
            <div className="iframe-blocked-panel" role="status">
              <ShieldAlert size={28} />
              <h4>{t('目标站点已启用浏览器防嵌入保护（X-Frame-Options / CSP）', 'This site blocks embedded iframes (X-Frame-Options / CSP)')}</h4>
              <p>
                {t(
                  '在常规网页浏览器中，NCBI、ClinicalTrials.gov、cBioPortal 与学术出版商均禁止第三方页面通过 <iframe> 直接嵌套其交互网页。工作站已通过官方开放接口为您解析结构化内容——请点击上方「智能摘录」在站内审阅、入库文献与提取数据表，或点击右上角「外置打开」访问原站完整交互界面。',
                  'In standard web browsers, biomedical portals and publishers prohibit third-party <iframe> embedding. ClinSaber has already parsed the structured record via official public APIs—select "Reader" above to review and save tables/citations, or click "External" to open the full interactive site.'
                )}
              </p>
              {page?.embedReason && <span className="iframe-blocked-reason">{page.embedReason}</span>}
            </div>
          ) : (
            <>
              {!isInternalRenderUrl(activeUrl) && (
                <div className="iframe-hint">
                  <span>{t('正在以受限沙盒加载外部站点；若目标网站设置了防嵌入策略（X-Frame-Options），请切换回「智能摘录」或点击「外置打开」。', 'Loading the site in a restricted sandbox. If it blocks embedding (X-Frame-Options), switch back to Reader or use External.')}</span>
                </div>
              )}
              <iframe
                key={activeUrl}
                title={t('内置研究网页沙盒', 'Built-in research page sandbox')}
                src={activeUrl}
                className="browser-iframe"
                sandbox={frameSandbox(activeUrl)}
                referrerPolicy="no-referrer"
              />
            </>
          )}
        </div>
      ) : loading && !page ? (
        <div className="asset-empty">
          <LoaderCircle size={26} className="spin" />
          <p>{t('正在通过公开学术接口与结构化解析器读取目标资源…', 'Fetching and parsing structured biomedical resource…')}</p>
        </div>
      ) : page ? (
        <div className="reader-stage">
          <div className="reader-head">
            <div>
              <div className="asset-meta">{page.url}</div>
              <h3>{page.title}</h3>
              {page.description && <p className="reader-desc">{page.description}</p>}
            </div>
            {!readOnly && <button className="button primary compact" disabled={savingClip} onClick={() => void clipToManuscript()}>
              {savingClip ? <LoaderCircle size={13} className="spin" /> : <FilePlus2 size={13} />}{t('摘录为项目研究文稿', 'Clip to a project manuscript')}
            </button>}
          </div>

          {!!(page.tables?.length) && (
            <div className="reader-detected">
              <b>{readOnly ? t('结构化数据表', 'Structured tables') : t('识别到的结构化数据表（可一键沉淀至项目【数据库】）', 'Structured tables detected (save to the project database)')}</b>
              {page.tables.map(tbl => (
                <div className="web-table-box" key={tbl.index}>
                  <div className="web-table-head">
                    <strong>{tbl.title} ({tbl.rows.length} {t('行', 'rows')} × {tbl.fields.length} {t('列', 'cols')})</strong>
                    {!readOnly && <button
                      type="button"
                      className="button primary compact"
                      disabled={savingTableIdx === tbl.index}
                      onClick={() => void precipitateTable(tbl)}
                    >
                      {savingTableIdx === tbl.index ? <LoaderCircle size={13} className="spin" /> : <Database size={13} />}
                      {t('沉淀此表至数据库', 'Save table to database')}
                    </button>}
                  </div>
                  <small className="web-table-fields">{t('字段预览：', 'Fields: ')}{tbl.fields.slice(0, 8).join(' | ')}</small>
                </div>
              ))}
            </div>
          )}

          {!!(page.papers?.length) && (
            <div className="reader-detected">
              <b>{readOnly ? t('PubMed 文献', 'PubMed results') : t('检索到的 PubMed 文献（可一键归入本项目文献库）', 'PubMed results (add to this project literature library)')}</b>
              {page.papers.map((p, i) => (
                <div className="detected-paper-row" key={p.doi || p.url || i}>
                  <div>
                    <strong>{p.title}</strong>
                    <small>{p.authors} · {p.year} · {p.journal}</small>
                  </div>
                  {!readOnly && <button className="button compact" onClick={() => void importDetectedPaper(p)}><Plus size={13} />{t('纳入文献库', 'Add to library')}</button>}
                </div>
              ))}
            </div>
          )}

          {!readOnly && !page.papers?.length && page.dois.length > 0 && (
            <div className="reader-detected">
              <b>{t('页面识别到的学术 DOI（点击自动检索元数据并入库）', 'DOIs found on this page (click to look up metadata and add)')}</b>
              <div className="doi-list">
                {page.dois.map(doi => (
                  <button key={doi} className="lineage-chip" onClick={() => void importDoi(doi)}>
                    <BookOpen size={12} />{t('入库 DOI: ', 'Add DOI: ')}{doi}
                  </button>
                ))}
              </div>
              {unresolvedDoi && (
                <div className="notice warning doi-unresolved" role="alert">
                  <span>{t(`未检索到 DOI ${unresolvedDoi} 的题录，不会自动创建文献记录。`, `No metadata was found for DOI ${unresolvedDoi}, so no record was created automatically.`)}</span>
                  <button type="button" onClick={() => void importUnverifiedDoi(unresolvedDoi)}>{t('仍添加为「未核实」条目', 'Add as an unverified entry')}</button>
                  <button type="button" onClick={() => setUnresolvedDoi(null)}>{t('取消', 'Cancel')}</button>
                </div>
              )}
            </div>
          )}

          <article className="reader-article">
            {page.blocks.map((b, idx) =>
              b.tag === 'h1' || b.tag === 'h2' || b.tag === 'h3'
                ? <h4 key={idx}>{b.text}</h4>
                : <p key={idx}>{b.text}</p>
            )}
          </article>
        </div>
      ) : (
        <div className="asset-empty">
          <Globe size={28} />
          <p>{t('在上方地址栏输入医学数据库网址、DOI、NCT 临床试验号或检索词，即可在工作站内阅读、提取网页表格沉淀至数据库、归档文献 DOI 并摘录为项目文稿。', 'Enter a medical database URL, DOI, NCT number or search terms above to read pages, save web tables to the database, file DOIs and clip pages into manuscripts.')}</p>
          <div className="bench-pills">
            <button className="button compact" onClick={() => { const q = 'WHO CNS5 IDH-mutant astrocytoma CDKN2A'; setAddress(q); void loadReader(q); }}>{t('示例：检索 PubMed (WHO CNS5)', 'Example: search PubMed (WHO CNS5)')}</button>
            <button className="button compact" onClick={() => { const q = 'ctgov:hypermutated dMMR POLE glioma'; setAddress(q); void loadReader(q); }}>{t('示例：检索 ClinicalTrials 临床试验并提表', 'Example: search ClinicalTrials and extract a table')}</button>
            {bookmarks[0] && <button className="button compact" onClick={() => { setAddress(bookmarks[0].url); void loadReader(bookmarks[0].url); }}>{t('读取收藏：', 'Open bookmark: ')}{bookmarks[0].name}</button>}
          </div>
        </div>
      )}
    </div>
  );
}
