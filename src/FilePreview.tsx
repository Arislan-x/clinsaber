import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  BookmarkPlus, ChartNoAxesCombined, ChevronLeft, ChevronRight, Clock, Code2, Check, Copy, Download,
  ExternalLink, Eye, File, FileArchive, FileSpreadsheet, FileText, FolderOpen, Globe, Layers, LoaderCircle, Palette, Presentation, Save, Sparkles, Table2
} from 'lucide-react';
import type { Manuscript, ProjectFile } from './types';
import { api, tr, downloadFile, getUiToken, withSandboxedHtmlCsp } from './api';
import { formatTimeTooltip, formatUpdatedLabel, useI18n } from './i18n';
import { useDesktopDraft } from './DesktopControls';
import MarkdownView from './MarkdownView';
import DocxRichPreview from './DocxRichPreview';
import { installPptxLayoutFixer, repairPptxArchiveForPreview } from './pptx-layout-fixer';
import { CodeStudioBody, useCodeWordWrap, WordWrapToggleButton } from './CodeStudioBody';
import { useStaleDelivery, type StaleOverride } from './StaleDeliveryDialog';
import { InlineEditableTitle } from './Interactions';

import type ZipArchive from 'jszip';

type Page = {
  title?: string;
  bullets?: string[];
  hasTable?: boolean;
  paragraphs: string[];
  images: string[];
};
type Content = { pages: Page[]; text?: string; rawBuffer?: ArrayBuffer; pptxAspectRatio?: number };

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10240 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const parseXml = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
function parseParagraphs(node: Document | Element) {
  return Array.from(node.getElementsByTagNameNS('*', 'p'))
    .map(p => Array.from(p.getElementsByTagNameNS('*', 't')).map(n => n.textContent || '').join(''))
    .map(s => s.trim())
    .filter(Boolean);
}

function stripLeadingBullet(line: string) {
  return line.replace(/^[•·\-–]\s+/, '').trim();
}

function parseSlideShapes(doc: Document) {
  const shapes = Array.from(doc.getElementsByTagNameNS('*', 'sp'));
  const hasTable = doc.getElementsByTagNameNS('*', 'tbl').length > 0;
  let title = '';
  const bullets: string[] = [];

  for (const sp of shapes) {
    const cNvPr = sp.getElementsByTagNameNS('*', 'cNvPr')[0];
    const shapeName = (cNvPr?.getAttribute('name') || '').toLowerCase();
    const paras = parseParagraphs(sp);
    if (!paras.length) continue;

    if (!title && (shapeName.includes('title') || shapeName.includes('标题'))) {
      title = paras[0];
      for (const extra of paras.slice(1)) bullets.push(stripLeadingBullet(extra));
    } else if (!shapeName.includes('footer') && !shapeName.includes('slide number')) {
      for (const p of paras) bullets.push(stripLeadingBullet(p));
    }
  }

  const allParas = parseParagraphs(doc);
  if (!title && allParas.length) {
    const candidate = allParas.find(p => p.length >= 3 && !/^\d+\s*\/\s*\d+$/.test(p)) || allParas[0];
    title = stripLeadingBullet(candidate);
  }
  return { title, bullets, hasTable, paragraphs: allParas };
}

async function readPage(archive: ZipArchive, name: string, objectUrls: Set<string>, signal: AbortSignal, isPptx = false): Promise<Page> {
  const doc = parseXml(await archive.file(name)!.async('string'));
  const folder = name.slice(0, name.lastIndexOf('/') + 1), filename = name.slice(folder.length);
  const relFile = archive.file(folder + '_rels/' + filename + '.rels');
  const rels = relFile ? Array.from(parseXml(await relFile.async('string')).getElementsByTagNameNS('*', 'Relationship')) : [];
  const images: string[] = [];
  for (const node of Array.from(doc.getElementsByTagNameNS('*', 'blip')).slice(0, 32)) {
    if (signal.aborted) break;
    const embed = Array.from(node.attributes).find(a => a.localName === 'embed')?.value;
    const relation = rels.find(r => r.getAttribute('Id') === embed);
    const target = relation?.getAttribute('Target'); if (!target || relation?.getAttribute('TargetMode') === 'External') continue;
    const resolved = new URL(target, 'https://preview.invalid/' + folder);
    if (resolved.origin !== 'https://preview.invalid') continue;
    const asset = archive.file(decodeURIComponent(resolved.pathname.slice(1)));
    const ext = target.split('.').at(-1)?.toLowerCase();
    const type = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ['png', 'gif', 'webp', 'bmp'].includes(ext || '') ? 'image/' + ext : '';
    if (!asset || !type) continue;
    const bytes = await asset.async('arraybuffer');
    if (signal.aborted) break;
    if (bytes.byteLength > 12 * 1024 * 1024) continue;
    if (!isPptx) {
      const blobUrl = URL.createObjectURL(new Blob([bytes], { type }));
      objectUrls.add(blobUrl);
      images.push(blobUrl);
    } else {
      images.push(target);
    }
  }
  if (isPptx) {
    const parsed = parseSlideShapes(doc);
    return { ...parsed, images };
  }
  return { paragraphs: parseParagraphs(doc), images };
}

const EDITABLE_TEXT_FORMATS = new Set([
  'html', 'htm', 'txt', 'md', 'markdown', 'json', 'csv', 'tsv',
  'r', 'rmd', 'qmd', 'py', 'sql', 'yml', 'yaml', 'xml', 'bib', 'ris',
  'tex', 'log', 'sh', 'ps1', 'ini', 'toml', 'cfg', 'conf', 'js', 'ts', 'css'
]);
const IMAGE_FORMATS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg']);
const OFFICE_XML_FORMATS = new Set(['docx', 'pptx']);

async function loadContent(url: string, format: string, signal: AbortSignal, objectUrls: Set<string>, cacheVersion = '0'): Promise<Content> {
  const fmt = format.toLowerCase();
  const sep = url.includes('?') ? '&' : '?';
  const vParam = encodeURIComponent(cacheVersion);
  const fetchUrl = EDITABLE_TEXT_FORMATS.has(fmt)
    ? `${url}?raw=1&_v=${vParam}`
    : `${url}${sep}_v=${vParam}`;
  const uiToken = getUiToken();
  const headers: Record<string, string> = uiToken ? { 'X-ClinSaber-UI-Token': uiToken } : {};
  const response = await fetch(fetchUrl, { signal, cache: 'no-store', headers });
  if (!response.ok) throw new Error(tr('无法读取文件。', 'Could not read the file.'));
  const rawBuffer = await response.arrayBuffer();
  if (EDITABLE_TEXT_FORMATS.has(fmt)) {
    return { pages: [], text: new TextDecoder('utf-8').decode(rawBuffer) };
  }
  const Zip = (await import('jszip')).default;
  const archive = await Zip.loadAsync(rawBuffer.slice(0));
  if (fmt === 'docx') {
    const word = archive.file('word/document.xml'); if (!word) throw new Error(tr('文件不是有效的 Word 文档。', 'Not a valid Word document.'));
    return { pages: [], rawBuffer };
  }
  const names = Object.keys(archive.files).filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  if (!names.length) throw new Error(tr('文件没有可预览的幻灯片。', 'The file has no previewable slides.'));
  const pages: Page[] = [];
  for (let idx = 0; idx < Math.min(names.length, 500); idx++) {
    if (signal.aborted) break;
    pages.push(await readPage(archive, names[idx], objectUrls, signal, true));
  }
  // Repair phantom [Content_Types].xml entries & ensure <p:defaultTextStyle> exists for external PPTX decks
  const { mutated, aspectRatio } = await repairPptxArchiveForPreview(archive);
  const previewBuffer = mutated ? await archive.generateAsync({ type: 'arraybuffer' }) : rawBuffer;
  return { pages, rawBuffer: previewBuffer, pptxAspectRatio: aspectRatio };
}

function PptxNativeStage({
  buffer,
  page,
  pages,
  mode,
  aspectRatio = 16 / 9,
  stageRef
}: {
  buffer: ArrayBuffer;
  page: number;
  pages: Page[];
  mode: 'single' | 'scroll';
  aspectRatio?: number;
  stageRef: React.RefObject<HTMLDivElement | null>;
}) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const previewerRef = useRef<{
    renderSingleSlide: (idx: number) => void;
    destroy: () => void;
    slideCount?: number;
    pptx?: { slides?: unknown[] };
  } | null>(null);
  const [stageWidth, setStageWidth] = useState(860);
  const [ready, setReady] = useState(false);
  const [nativeFailed, setNativeFailed] = useState(false);

  useEffect(() => {
    const container = stageRef.current;
    if (!container) return;
    let raf = 0;
    const safeRatio = aspectRatio > 0.4 && aspectRatio < 4 ? aspectRatio : 16 / 9;
    const measure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const rect = container.getBoundingClientRect();
        if (rect.width <= 120) return;
        const padX = 40;
        const padY = 40;
        const availW = Math.max(320, rect.width - padX);
        const availH = Math.max(240, rect.height - padY);
        const fittedW = mode === 'single'
          ? Math.floor(Math.min(availW, availH * safeRatio, 1520))
          : Math.floor(Math.min(availW, 1240));
        setStageWidth(prev => (Math.abs(prev - fittedW) >= 12 ? fittedW : prev));
      });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [stageRef, mode, aspectRatio]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !buffer) return;
    let cancelled = false;
    setReady(false);
    setNativeFailed(false);
    previewerRef.current = null;
    host.innerHTML = '';

    void (async () => {
      const { init } = await import('pptx-preview');
      if (cancelled || !hostRef.current) return;
      const instance = init(hostRef.current, {
        width: stageWidth,
        mode: 'list'
      });
      const parsed = await instance.load(buffer.slice(0));
      if (cancelled) {
        instance.destroy();
        return;
      }
      const count = parsed?.slides?.length ?? instance.pptx?.slides?.length ?? instance.slideCount ?? 0;
      if (count <= 0) {
        instance.destroy();
        throw new Error('No native renderable slides');
      }
      installPptxLayoutFixer(instance);
      if (instance.wrapper) {
        instance.wrapper.style.background = 'transparent';
        instance.wrapper.style.overflow = 'visible';
      }
      if (mode === 'scroll') {
        for (let i = 0; i < count; i++) {
          instance.htmlRender.renderSlide(i);
        }
      } else {
        const safeIdx = Math.max(0, Math.min(page, count - 1));
        instance.renderSingleSlide(safeIdx);
      }
      previewerRef.current = instance;
      setReady(true);
    })().catch(() => {
      previewerRef.current = null;
      if (hostRef.current) hostRef.current.innerHTML = '';
      if (!cancelled) setNativeFailed(true);
    });

    return () => {
      cancelled = true;
      if (previewerRef.current) {
        try { previewerRef.current.destroy(); } catch { /* ignore */ }
        previewerRef.current = null;
      }
    };
  }, [buffer, stageWidth, mode]);

  useEffect(() => {
    if (!ready || nativeFailed || !previewerRef.current) return;
    const count = previewerRef.current.pptx?.slides?.length ?? previewerRef.current.slideCount ?? 0;
    if (count <= 0) return;
    try {
      if (mode === 'single') {
        const safeIdx = Math.max(0, Math.min(page, count - 1));
        previewerRef.current.renderSingleSlide(safeIdx);
      } else {
        const slideEl = hostRef.current?.querySelector(`.pptx-preview-slide-wrapper-${page}`);
        slideEl?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    } catch {
      previewerRef.current = null;
      if (hostRef.current) hostRef.current.innerHTML = '';
      setReady(false);
      setNativeFailed(true);
    }
  }, [page, mode, ready, nativeFailed]);

  if (nativeFailed) {
    const activeSlides = mode === 'scroll' ? pages : [pages[page] || pages[0]].filter(Boolean);
    return (
      <div className="office-preview">
        {activeSlides.map((sl, idx) => (
          <section key={idx} style={{ marginBottom: mode === 'scroll' ? 24 : 0 }}>
            {sl.title && <h3>{sl.title}</h3>}
            {(sl.bullets?.length ? sl.bullets : sl.paragraphs).map((line, li) => <p key={li}>{line}</p>)}
            {!sl.title && !sl.paragraphs.length && <p>{t('此幻灯片没有可提取的文本内容。', 'No extractable text on this slide.')}</p>}
          </section>
        ))}
      </div>
    );
  }

  return (
    <div className={'pptx-native-host ' + (mode === 'scroll' ? 'scroll-mode' : 'single-mode')} ref={hostRef} />
  );
}

class PreviewErrorBoundary extends Component<
  { resetKey: string; fallbackLabel: string; children: ReactNode },
  { failed: boolean; message: string }
> {
  state = { failed: false, message: '' };
  static getDerivedStateFromError(err: Error) {
    return { failed: true, message: err?.message || 'Preview error' };
  }
  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.failed) {
      this.setState({ failed: false, message: '' });
    }
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="asset-empty" role="alert">
          <FileText size={24} />
          <p>{this.props.fallbackLabel}</p>
          {this.state.message && <small>{this.state.message}</small>}
        </div>
      );
    }
    return this.props.children;
  }
}

const PPTX_THEME_OPTIONS: [string, string, string][] = [
  ['nature_emerald', 'Nature 翡翠学术', 'Nature Emerald'],
  ['nejm_navy', 'NEJM 经典藏青', 'NEJM Oxford Navy'],
  ['academic_crimson', '经典医学绛红', 'Academic Crimson'],
  ['lancet_cobalt', 'Lancet 现代钴蓝', 'Lancet Cobalt'],
  ['minimal_ink', '顶会极简墨黑', 'Minimalist Ink']
];

export default function FilePreview({
  file,
  url,
  scope,
  preview,
  onOpenInBrowser,
  onBookmarkInBrowser,
  onOpenInCompiler,
  onOpenDocument,
  onRename,
  onRefresh,
  onError
}: {
  file: ProjectFile;
  url: string;
  scope?: string;
  preview?: { source: ReactNode; close: ReactNode };
  onOpenInBrowser?: (renderUrl: string, title: string) => void;
  onBookmarkInBrowser?: (renderUrl: string, title: string) => Promise<void>;
  onOpenInCompiler?: (fileId: string) => void;
  onOpenDocument?: (docId: string) => void;
  onRename?: (nextName: string) => Promise<unknown> | void;
  onRefresh?: () => Promise<void>;
  onError?: (msg: string) => void;
}) {
  const { lang, t } = useI18n();
  const [content, setContent] = useState<Content | null>(null);
  const [draftCode, setDraftCode] = useState('');
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  useDesktopDraft(dirty || saving);
  const [converting, setConverting] = useState(false);
  const [restyling, setRestyling] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [copied, setCopied] = useState(false);
  const [htmlTab, setHtmlTab] = useState<'code' | 'split'>('code');
  const [mdMode, setMdMode] = useState<'visual' | 'editor' | 'split'>('visual');
  const [pptxViewMode, setPptxViewMode] = useState<'single' | 'scroll'>('single');
  const [docxLayoutMode, setDocxLayoutMode] = useState<'paper' | 'wide'>('paper');
  const [wordWrap, toggleWordWrap] = useCodeWordWrap('clinsaber-code-word-wrap', true);
  const [error, setError] = useState('');
  const [page, setPage] = useState(0);
  const [lastSavedAt, setLastSavedAt] = useState(file.updated || file.createdAt || '');
  const stageWrapRef = useRef<HTMLDivElement>(null);

  const stale = useStaleDelivery(msg => onError?.(msg));
  const [downloading, setDownloading] = useState(false);
  const [openingExternal, setOpeningExternal] = useState(false);
  const fmt = String(file.format || 'bin').toLowerCase();
  const isPdf = fmt === 'pdf';
  const isHtml = ['html', 'htm'].includes(fmt);
  const isMarkdown = fmt === 'md' || fmt === 'markdown';
  const isPptx = fmt === 'pptx';
  const isDocx = fmt === 'docx';
  const isImage = IMAGE_FORMATS.has(fmt);
  const isEditableText = EDITABLE_TEXT_FORMATS.has(fmt);
  const isSupportedPreview = isPdf || isImage || isEditableText || OFFICE_XML_FORMATS.has(fmt);
  const canRestyleDeck = isPptx && Boolean(scope && (file.canRestylePptx || file.sourceDocumentId || file.deckTheme));
  const showSourceEditor = isEditableText && (!isMarkdown || mdMode !== 'visual');
  const renderUrl = `${location.origin}${url}/render`;

  useEffect(() => {
    setMdMode('visual');
    setPage(0);
    setLastSavedAt(file.updated || file.createdAt || '');
  }, [file.id]);

  useEffect(() => {
    if (file.updated || file.createdAt) setLastSavedAt(file.updated || file.createdAt || '');
  }, [file.updated, file.createdAt]);

  useEffect(() => {
    if (!isSupportedPreview || isPdf || isImage) {
      setContent(null);
      setError('');
      return;
    }
    const controller = new AbortController(), objectUrls = new Set<string>();
    setDirty(false);
    setError('');
    const cacheVersion = `${reloadNonce}:${file.updated || ''}:${file.size || 0}`;
    void loadContent(url, fmt, controller.signal, objectUrls, cacheVersion)
      .then(c => {
        if (!controller.signal.aborted) {
          setContent(c);
          setDraftCode(c.text ?? '');
        }
      })
      .catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => { controller.abort(); for (const image of objectUrls) URL.revokeObjectURL(image); };
  }, [url, fmt, isSupportedPreview, isPdf, isImage, reloadNonce, file.size, file.updated]);

  useEffect(() => {
    if (!isPptx || !content?.pages.length || pptxViewMode !== 'single') return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.key === 'ArrowLeft') setPage(p => Math.max(0, p - 1));
      else if (e.key === 'ArrowRight') setPage(p => Math.min(content.pages.length - 1, p + 1));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isPptx, content?.pages.length, pptxViewMode]);

  async function saveSourceText() {
    if (!scope || !isEditableText) return;
    setSaving(true);
    try {
      const savedFile = await api<ProjectFile | undefined>(`${scope}/files/${file.id}`, 'PATCH', { text: draftCode });
      setDirty(false);
      setLastSavedAt(savedFile?.updated || new Date().toISOString());
      if (onRefresh) await onRefresh();
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  /** Deck / attachment download. Throws on failure so a 409 STALE_DELIVERY can be confirmed; `override` is set only after the user confirms. */
  async function downloadProjectFile(override?: StaleOverride) {
    const query = new URLSearchParams({ download: '1' });
    if (override) { query.set('allowStale', 'true'); query.set('staleReason', override.staleReason); }
    await downloadFile(`${scope}/files/${file.id}?${query}`, file.title);
  }

  function startDownload() {
    if (!scope) { window.location.href = url + '?download=1'; return; }
    setDownloading(true);
    void stale.guard(downloadProjectFile).finally(() => setDownloading(false));
  }

  async function switchPptxTheme(nextTheme: string) {
    if (!scope || !isPptx) return;
    setRestyling(true);
    try {
      const restyled = await api<ProjectFile | undefined>(`${scope}/files/${file.id}/pptx-theme`, 'PATCH', { theme: nextTheme });
      setLastSavedAt(restyled?.updated || new Date().toISOString());
      if (onRefresh) await onRefresh();
      setReloadNonce(n => n + 1);
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setRestyling(false);
    }
  }

  async function convertToNativeManuscript() {
    if (!scope || file.format !== 'docx') return;
    setConverting(true);
    try {
      const created = await api<Manuscript>(`${scope}/files/${file.id}/convert-to-document`, 'POST', {});
      if (onRefresh) await onRefresh();
      if (created?.id) onOpenDocument?.(created.id);
    } catch (e) {
      onError?.((e as Error).message);
    } finally {
      setConverting(false);
    }
  }

  function revealContainingFolder() {
    if (!scope) return;
    void api(`${scope}/files/${encodeURIComponent(file.id)}/reveal`, 'POST', {}).catch(err => {
      onError?.((err as Error).message || t('无法打开所在文件夹。', 'Could not open containing folder.'));
    });
  }

  async function openWithDefaultApp() {
    if (!scope || openingExternal) return;
    setOpeningExternal(true);
    try {
      await api(`${scope}/files/${encodeURIComponent(file.id)}/open`, 'POST', {});
    } catch (err) {
      onError?.((err as Error).message || t('无法调用默认程序打开该文件。', 'Could not open file with default application.'));
    } finally {
      setOpeningExternal(false);
    }
  }

  const lineCount = draftCode ? draftCode.split('\n').length : 1;
  const sizeLabel = formatFileSize(file.size);
  const fileUpdatedText = formatUpdatedLabel(lastSavedAt, lang);
  const fileTimeTooltip = formatTimeTooltip({ updated: lastSavedAt, created: file.createdAt }, lang);
  const UnopenableIcon = ['xlsx', 'xls'].includes(fmt)
    ? FileSpreadsheet
    : ['zip', '7z', 'rar', 'tar', 'gz'].includes(fmt)
      ? FileArchive
      : File;

  return (
    <div className="file-preview">
      <div className="asset-head">
        <div>
          <div className="asset-meta">
            {preview?.source}
            <span>
              {fmt.toUpperCase()}
              {sizeLabel ? ` · ${sizeLabel}` : ''}
              {preview ? null : !isSupportedPreview
                ? t(' · 暂不支持站内直接打开（已按项目目录显示）', ' · Not directly previewable in-station (indexed in project folder)')
                : isImage
                  ? t(' · 图像原件预览', ' · Image Preview')
                  : isMarkdown
                    ? (mdMode === 'visual'
                      ? t(' · 可视化排版视图', ' · Rendered Visual View')
                      : t(' · Markdown 源码编辑器', ' · Markdown Source Editor'))
                    : isHtml
                      ? t(' · 源码编辑器（支持浏览器库与外置浏览器渲染）', ' · Source Editor (Browser Library & External Preview)')
                      : isPptx
                        ? t(` · 1:1 画布只读预览（AI 可编辑）${content?.pages.length ? ` · 共 ${content.pages.length} 页` : ''}`, ` · 1:1 Read-Only Slide Preview (AI-Editable)${content?.pages.length ? ` · ${content.pages.length} slides` : ''}`)
                        : fmt === 'docx'
                          ? t(' · Word 原件只读预览（AI 可编辑 · 可转为原生研究文稿）', ' · Read-Only Word Preview (AI-Editable · Convertible to Native Manuscript)')
                          : isEditableText
                            ? t(' · 文本 / 代码源码编辑器', ' · Text / Source Editor')
                            : ''}
            </span>
            {file.relPath && (
              <code className="explicit-path-pill" title={`${t('项目显式存储路径', 'Explicit project storage path')}: ${file.relPath}`}>
                {file.relPath}
              </code>
            )}
            {fileUpdatedText && (
              <time className="meta-timestamp" dateTime={lastSavedAt} title={fileTimeTooltip || undefined}>
                <Clock size={11} />
                <span>{fileUpdatedText}</span>
              </time>
            )}
          </div>
          <InlineEditableTitle
            value={file.title}
            hint={onRename ? t('慢速双击可重命名', 'Slow double-click to rename') : undefined}
            preserveExtension={true}
            onRename={onRename}
          />
        </div>
        <div className="asset-actions">
          {isDocx && content?.rawBuffer && (
            <div className="browser-mode-switch" role="tablist" aria-label={t('Word 排版视图模式', 'Word layout mode')}>
              <button type="button" className={docxLayoutMode === 'paper' ? 'active' : ''} onClick={() => setDocxLayoutMode('paper')}>
                <FileText size={13} />{t('纸张排版', 'Paper')}
              </button>
              <button type="button" className={docxLayoutMode === 'wide' ? 'active' : ''} onClick={() => setDocxLayoutMode('wide')}>
                <Layers size={13} />{t('宽屏阅读', 'Wide')}
              </button>
            </div>
          )}
          {isPptx && content && content.pages.length > 0 && (
            <>
              <div className="browser-mode-switch" role="tablist" aria-label={t('幻灯片视图模式', 'Slide view mode')}>
                <button type="button" className={pptxViewMode === 'single' ? 'active' : ''} onClick={() => setPptxViewMode('single')}>
                  <Presentation size={13} />{t('单页放映', 'Slide')}
                </button>
                <button type="button" className={pptxViewMode === 'scroll' ? 'active' : ''} onClick={() => setPptxViewMode('scroll')}>
                  <Layers size={13} />{t('连续纵览', 'Scroll')}
                </button>
              </div>
              {pptxViewMode === 'single' && (
                <div className="pptx-nav-pill" role="group" aria-label={t('幻灯片翻页', 'Slide navigation')}>
                  <button className="icon-button" title={t('上一页 (←)', 'Previous slide (←)')} aria-label={t('上一张', 'Previous slide')} disabled={page === 0} onClick={() => setPage(page - 1)}>
                    <ChevronLeft size={16} />
                  </button>
                  <span>{page + 1} / {content.pages.length}</span>
                  <button className="icon-button" title={t('下一页 (→)', 'Next slide (→)')} aria-label={t('下一张', 'Next slide')} disabled={page + 1 >= content.pages.length} onClick={() => setPage(page + 1)}>
                    <ChevronRight size={16} />
                  </button>
                </div>
              )}
              {canRestyleDeck && (
                <label className="pptx-theme-picker" title={t('一键切换整套幻灯片配色母版', 'Switch presentation color theme')}>
                  {restyling ? <LoaderCircle size={13} className="spin" /> : <Palette size={13} />}
                  <select
                    aria-label={t('幻灯片配色母版', 'Presentation theme')}
                    disabled={restyling}
                    value={file.deckTheme || 'nature_emerald'}
                    onChange={e => void switchPptxTheme(e.target.value)}
                  >
                    {PPTX_THEME_OPTIONS.map(([id, zh, en]) => (
                      <option key={id} value={id}>{t(zh, en)}</option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          {isMarkdown && !preview && (
            mdMode === 'visual' ? (
              <button type="button" className="button" onClick={() => setMdMode('editor')}>
                <Code2 size={14} />{t('用编辑器打开', 'Open in Editor')}
              </button>
            ) : (
              <div className="browser-mode-switch" role="tablist" aria-label={t('Markdown 视图模式', 'Markdown view mode')}>
                <button type="button" className={(mdMode as string) === 'visual' ? 'active' : ''} onClick={() => setMdMode('visual')}>
                  <Eye size={13} />{t('可视化阅读', 'Visual Read')}
                </button>
                <button type="button" className={mdMode === 'editor' ? 'active' : ''} onClick={() => setMdMode('editor')}>
                  <Code2 size={13} />{t('源码编辑', 'Source')}
                </button>
                <button type="button" className={mdMode === 'split' ? 'active' : ''} onClick={() => setMdMode('split')}>
                  <Eye size={13} />{t('源码+实时预览', 'Split Preview')}
                </button>
              </div>
            )
          )}
          {isHtml && !preview && (
            <>
              <div className="browser-mode-switch">
                <button type="button" className={htmlTab === 'code' ? 'active' : ''} onClick={() => setHtmlTab('code')}>
                  <Code2 size={13} />{t('源码', 'Code')}
                </button>
                <button type="button" className={htmlTab === 'split' ? 'active' : ''} onClick={() => setHtmlTab('split')}>
                  <Eye size={13} />{t('源码+分屏预览', 'Split Preview')}
                </button>
              </div>
              {onOpenInBrowser && (
                <button type="button" className="button primary" onClick={() => onOpenInBrowser(renderUrl, file.title)}>
                  <Globe size={14} />{t('浏览器库浏览', 'Open in Browser')}
                </button>
              )}
              {onBookmarkInBrowser && (
                <button type="button" className="button" onClick={() => void onBookmarkInBrowser(renderUrl, file.title)}>
                  <BookmarkPlus size={14} />{t('收藏', 'Bookmark')}
                </button>
              )}
              <a className="button" href={`${url}/render`} target="_blank" rel="noreferrer">
                <ExternalLink size={14} />{t('外置打开', 'External')}
              </a>
            </>
          )}
          {isEditableText && (scope || preview) && (
            <>
              <button
                type="button"
                className="button"
                onClick={() => {
                  void navigator.clipboard.writeText(draftCode);
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1800);
                }}
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}{copied ? t('已复制', 'Copied') : t('复制', 'Copy')}
              </button>
              {showSourceEditor && !preview && (
                <button type="button" className="button primary" disabled={!dirty || saving} onClick={() => void saveSourceText()}>
                  {saving ? <LoaderCircle size={14} className="spin" /> : <Save size={14} />}
                  {saving ? t('保存中…', 'Saving…') : dirty ? t('保存', 'Save') : t('已保存', 'Saved')}
                </button>
              )}
            </>
          )}
          {file.format === 'docx' && scope && onOpenDocument && (
            <button
              type="button"
              className="button primary"
              disabled={converting}
              title={t('保留当前 .docx 原件不变，将其标题、段落与表格高保真转化为支持 1:1 中英翻译、人工编辑、Git 版本与统计血缘的原生研究文稿', 'Keep this .docx intact and convert its headings, paragraphs, and tables into a Native Research Manuscript for 1:1 bilingual translation, human editing, Git, and lineage')}
              onClick={() => void convertToNativeManuscript()}
            >
              {converting ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={14} />}
              {converting ? t('转化中…', 'Converting…') : t('转为原生研究文稿', 'Convert to Native Manuscript')}
            </button>
          )}
          {scope && (
            <>
              <button
                type="button"
                className="button file-utility"
                disabled={openingExternal}
                title={t('调用本机默认关联程序直接打开该文件', 'Open this file directly with your default local application')}
                onClick={() => void openWithDefaultApp()}
              >
                {openingExternal ? <LoaderCircle size={14} className="spin" /> : <ExternalLink size={14} />}
                <span>{openingExternal ? t('正在打开…', 'Opening…') : t('默认程序打开', 'Open in App')}</span>
              </button>
              <button
                type="button"
                className="button file-utility"
                title={t('在系统资源管理器中定位该文件的显式项目目录位置', 'Reveal this file in the explicit project folder')}
                onClick={revealContainingFolder}
              >
                <FolderOpen size={14} /><span>{t('所在文件夹', 'Show in Folder')}</span>
              </button>
            </>
          )}
          {scope ? (
            <button type="button" className="button file-utility" title={t('下载', 'Download')} disabled={downloading} onClick={startDownload}>
              {downloading ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}<span>{t('下载', 'Download')}</span>
            </button>
          ) : (
            <a className="button file-utility" title={t('下载', 'Download')} href={url + '?download=1'}><Download size={14} /><span>{t('下载', 'Download')}</span></a>
          )}
          {preview?.close}
        </div>
      </div>

      {/* PDF: deliberately no `sandbox` attribute. Chromium/Firefox refuse to run their built-in PDF viewer inside a sandboxed
          frame (MDN "Embedding PDFs"), so sandbox="allow-same-origin" would only break the preview. The file is served with
          Content-Type: application/pdf + X-Content-Type-Options: nosniff, and the native viewer sandboxes its own content. */}
      {isPdf ? (
        <iframe title={file.title + t(' PDF 预览', ' PDF Preview')} src={url} className="pdf-preview" referrerPolicy="no-referrer" />
      ) : isImage ? (
        <div className="image-file-stage">
          <img
            src={`${url}?_v=${encodeURIComponent(`${reloadNonce}:${file.updated || ''}:${file.size || 0}`)}`}
            alt={file.title}
          />
        </div>
      ) : !isSupportedPreview ? (
        <div className="unopenable-stage-center">
          <div className="unopenable-file-card" role="status">
            <div className="unopenable-file-icon">
              <UnopenableIcon size={28} />
            </div>
            <div className="unopenable-file-body">
              <div className="unopenable-file-badges">
                <span className="unopenable-ext-badge">.{fmt.toUpperCase()}</span>
                {sizeLabel && <span>{sizeLabel}</span>}
                {fileUpdatedText && <span>{fileUpdatedText}</span>}
              </div>
              <h3>{file.title}</h3>
              {file.relPath && (
                <div className="unopenable-path-row">
                  <span>{t('显式存储路径：', 'Explicit Path: ')}</span>
                  <code>{file.relPath}</code>
                </div>
              )}
              <p>
                {['doc', 'ppt'].includes(fmt)
                  ? t('旧版二进制 Office 格式（.doc / .ppt）暂不支持在站内直接解析，已按项目文件夹原位索引。您可直接调用本机默认程序打开，或在资源管理器中定位（另存为 DOCX / PPTX 后即可在站内带格式预览）。', 'Legacy Office binary format (.doc / .ppt) cannot be rendered directly in-station, and is indexed in place. Open it directly with your default local app or reveal it in Explorer.')
                  : ['xlsx', 'xls'].includes(fmt)
                    ? t('Excel 电子表格原件已按项目文件夹结构完整保留显示。您可直接调用本机默认表格软件打开、在资源管理器中定位，或在「数据库」库中导入为活数据表。', 'Excel workbook preserved in place in the project folder. Open it directly with your default spreadsheet app, reveal it in Explorer, or import it into the Data Library.')
                    : t('此文件格式暂不支持在站内画布直接预览，原件已按项目目录完整索引并保留在本地文件夹中。您可直接用本机默认程序打开查看，或在资源管理器中打开所在位置。', 'This file format cannot be rendered directly in-station, and is preserved in place in your project folder. Open it directly with your default local application or reveal it in Explorer.')}
              </p>
              {scope && (
                <div className="unopenable-file-actions">
                  <button
                    type="button"
                    className="button primary"
                    disabled={openingExternal}
                    onClick={() => void openWithDefaultApp()}
                  >
                    {openingExternal ? <LoaderCircle size={15} className="spin" /> : <ExternalLink size={15} />}
                    {openingExternal ? t('正在启动默认程序…', 'Opening…') : t('用默认程序打开', 'Open with Default App')}
                  </button>
                  <button
                    type="button"
                    className="button"
                    onClick={revealContainingFolder}
                  >
                    <FolderOpen size={15} />
                    {t('在资源管理器中打开', 'Show in Explorer')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      ) : error ? (
        <div className="asset-empty">{error}</div>
      ) : !content ? (
        <div className="asset-empty"><LoaderCircle className="spin" size={24} /></div>
      ) : isMarkdown && mdMode === 'visual' ? (
        <article className="office-preview markdown-doc-preview" aria-label={t(`${file.title} 可视化阅读视图`, `${file.title} rendered document`)}>
          {draftCode.trim() ? (
            <MarkdownView text={draftCode} />
          ) : (
            <p className="quiet-hint">{t('当前 Markdown 文档为空。', 'This Markdown document is empty.')}</p>
          )}
        </article>
      ) : preview && isHtml ? (
        <iframe title={file.title} className="pdf-preview" src={renderUrl} sandbox="allow-scripts" referrerPolicy="no-referrer" />
      ) : preview && isEditableText ? (
        <pre className="preview-article">{draftCode}</pre>
      ) : showSourceEditor ? (
        <div className={'code-studio-stage ' + ((isHtml && htmlTab === 'split') || (isMarkdown && mdMode === 'split') ? 'split' : '')}>
          <div className="code-editor-pane">
            <div className="code-editor-bar">
              <span><Code2 size={13} /> {file.title} · {t(`共 ${lineCount} 行`, `${lineCount} lines`)} · UTF-8</span>
              <div className="ide-bar-actions">
                <WordWrapToggleButton wrap={wordWrap} onToggle={toggleWordWrap} />
                <small>{dirty ? t('● 未保存修改（Ctrl+S 保存）', '● Unsaved changes (Ctrl+S to save)') : t('✓ 源码与磁盘已同步', '✓ Synced with disk')}</small>
              </div>
            </div>
            <CodeStudioBody
              value={draftCode}
              wrap={wordWrap}
              onToggleWrap={toggleWordWrap}
              ariaLabel={t(`${file.title} 源码编辑器`, `${file.title} source editor`)}
              onChange={next => { setDraftCode(next); setDirty(true); }}
              onKeyDown={e => {
                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                  e.preventDefault();
                  if (dirty) void saveSourceText();
                }
              }}
            />
          </div>
          {isHtml && htmlTab === 'split' && (
            <div className="code-live-preview">
              <div className="code-editor-bar">
                <span><Globe size={13} /> {t('站内安全沙盒实时渲染预览', 'Sandboxed Live HTML Preview')}</span>
              </div>
              <iframe
                title={t(`${file.title} 实时渲染`, `${file.title} live preview`)}
                srcDoc={withSandboxedHtmlCsp(draftCode)}
                sandbox="allow-scripts"
                className="html-live-iframe"
              />
            </div>
          )}
          {isMarkdown && mdMode === 'split' && (
            <div className="code-live-preview markdown-split-preview">
              <div className="code-editor-bar">
                <span><Eye size={13} /> {t('Markdown 实时排版预览', 'Live Markdown Preview')}</span>
              </div>
              <div className="markdown-split-scroll">
                <MarkdownView text={draftCode} />
              </div>
            </div>
          )}
        </div>
      ) : isPptx && content.rawBuffer ? (
        <div className="pptx-deck-viewer" aria-label={t('1:1 原样演示幻灯片舞台', '1:1 Native Presentation Stage')}>
          <aside className="pptx-filmstrip" aria-label={t('幻灯片目录', 'Slide outline')}>
            {content.pages.map((sl, idx) => (
              <button
                key={idx}
                type="button"
                className={'pptx-thumb-card ' + (idx === page ? 'active' : '')}
                onClick={() => setPage(idx)}
              >
                <div className="pptx-thumb-num">{String(idx + 1).padStart(2, '0')}</div>
                <div className="pptx-thumb-mini">
                  <strong>{sl.title || t(`幻灯片 ${idx + 1}`, `Slide ${idx + 1}`)}</strong>
                  <div className="pptx-thumb-sub">
                    {sl.images.length > 0 && (
                      <span className="pptx-chart-tag"><ChartNoAxesCombined size={10} />{t('含图', 'Fig')}</span>
                    )}
                    {sl.hasTable && (
                      <span className="pptx-chart-tag"><Table2 size={10} />{t('含表', 'Tbl')}</span>
                    )}
                    {!sl.images.length && !sl.hasTable && (
                      <span>{t(`第 ${idx + 1} 页`, `Slide ${idx + 1}`)}</span>
                    )}
                  </div>
                </div>
              </button>
            ))}
          </aside>

          <div className={'pptx-stage-wrap ' + (pptxViewMode === 'scroll' ? 'scroll-stage' : '')} ref={stageWrapRef}>
            <PreviewErrorBoundary
              resetKey={`${file.id}:${reloadNonce}:${pptxViewMode}`}
              fallbackLabel={t('幻灯片画布渲染失败，可点击右上角下载本地查看。', 'Slide canvas preview failed. Use Download above to open locally.')}
            >
              <PptxNativeStage
                buffer={content.rawBuffer}
                page={page}
                pages={content.pages}
                mode={pptxViewMode}
                aspectRatio={content.pptxAspectRatio}
                stageRef={stageWrapRef}
              />
            </PreviewErrorBoundary>
          </div>
        </div>
      ) : isDocx && content.rawBuffer ? (
        <PreviewErrorBoundary
          resetKey={`${file.id}:${reloadNonce}:${docxLayoutMode}`}
          fallbackLabel={t('Word 排版渲染失败，可点击右上角下载本地查看。', 'Word formatted preview failed. Use Download above to open locally.')}
        >
          <DocxRichPreview
            buffer={content.rawBuffer}
            title={file.title}
            layoutMode={docxLayoutMode}
          />
        </PreviewErrorBoundary>
      ) : (
        <article className="office-preview">
          {content.pages[page]?.paragraphs.map((p, i) => <p key={i}>{p}</p>)}
          {content.pages[page]?.images.map((image, i) => <img key={image} src={image} alt={t(`嵌入图片 ${i + 1}`, `Embedded image ${i + 1}`)} />)}
          {!content.pages[page]?.paragraphs.length && !content.pages[page]?.images.length && <p>{t('此页没有可提取的内容。', 'No extractable content on this page.')}</p>}
        </article>
      )}
      {stale.dialog}
    </div>
  );
}
