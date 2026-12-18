import { useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent, Node, mergeAttributes, type Editor, type JSONContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Italic, Heading2, List, Download, Check, Clock, Copy, RotateCcw, BookOpen, RefreshCw, Code2, Table2, AlertTriangle, ShieldCheck, LoaderCircle, GitBranch, Languages, Sparkles, X } from 'lucide-react';
import type { BilingualConfig, Manuscript, Paper, Analysis, ProjectTable, GitHistoryState, ProseLineageVerificationResult } from './types';
import { api, downloadFile } from './api';
import GitVersionModal from './GitVersionModal';
import { useStaleDelivery, type StaleOverride } from './StaleDeliveryDialog';
import { formatCompactTime, formatTimeTooltip, formatUpdatedLabel, useI18n } from './i18n';
import { InlineEditableTitle } from './Interactions';

const TableNode = Node.create({
  name: 'table',
  group: 'block',
  content: 'tableRow+',
  isolating: true,
  parseHTML() { return [{ tag: 'table' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['div', { class: 'manuscript-table-wrap' }, ['table', mergeAttributes({ class: 'manuscript-table' }, HTMLAttributes), ['tbody', 0]]];
  }
});

type TranslationDirection = 'source_to_target' | 'target_to_source';

const TableRowNode = Node.create({
  name: 'tableRow',
  content: '(tableCell | tableHeader)+',
  parseHTML() { return [{ tag: 'tr' }]; },
  renderHTML({ HTMLAttributes }) { return ['tr', mergeAttributes(HTMLAttributes), 0]; }
});

const TableHeaderNode = Node.create({
  name: 'tableHeader',
  content: 'block+',
  isolating: true,
  parseHTML() { return [{ tag: 'th' }]; },
  renderHTML({ HTMLAttributes }) { return ['th', mergeAttributes(HTMLAttributes), 0]; }
});

const TableCellNode = Node.create({
  name: 'tableCell',
  content: 'block+',
  isolating: true,
  parseHTML() { return [{ tag: 'td' }]; },
  renderHTML({ HTMLAttributes }) { return ['td', mergeAttributes(HTMLAttributes), 0]; }
});

function splitMdRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map(c => c.replace(/\\\|/g, '|').trim());
}

function isMdSep(line: string): boolean {
  const cells = splitMdRow(line);
  return cells.length >= 2 && cells.every(c => /^:?-{2,}:?$/.test(c));
}

function inlineMdNodes(raw: string): JSONContent[] {
  const normalized = raw.replace(/<br\s*\/?>/gi, '\n');
  if (!normalized) return [];
  const lines = normalized.split('\n');
  const out: JSONContent[] = [];
  lines.forEach((text, lineIdx) => {
    if (lineIdx > 0) out.push({ type: 'hardBreak' });
    const rx = /(\*\*([^*]+)\*\*|`([^`]+)`|\*([^*\n]+)\*)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(text)) !== null) {
      if (m.index > last) out.push({ type: 'text', text: text.slice(last, m.index) });
      if (m[2] !== undefined) out.push({ type: 'text', text: m[2], marks: [{ type: 'bold' }] });
      else if (m[3] !== undefined) out.push({ type: 'text', text: m[3], marks: [{ type: 'code' }] });
      else if (m[4] !== undefined) out.push({ type: 'text', text: m[4], marks: [{ type: 'italic' }] });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  });
  return out;
}

function mdPara(text: string): JSONContent {
  const c = inlineMdNodes(text);
  return c.length ? { type: 'paragraph', content: c } : { type: 'paragraph' };
}

function parseRawMarkdownNodes(md: string): JSONContent[] {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const nodes: JSONContent[] = [];
  let i = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) { i++; continue; }
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      nodes.push({
        type: 'codeBlock',
        content: codeLines.length ? [{ type: 'text', text: codeLines.join('\n') }] : []
      });
      continue;
    }
    const hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hm) {
      nodes.push({ type: 'heading', attrs: { level: Math.min(3, hm[1].length) }, content: inlineMdNodes(hm[2].trim()) });
      i++; continue;
    }
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      nodes.push({ type: 'horizontalRule' });
      i++; continue;
    }
    if (trimmed.includes('|') && i + 1 < lines.length && isMdSep(lines[i + 1])) {
      const headers = splitMdRow(trimmed);
      const colCount = Math.max(1, headers.length);
      const rows: JSONContent[] = [{
        type: 'tableRow',
        content: Array.from({ length: colCount }, (_, idx) => ({ type: 'tableHeader', content: [mdPara(headers[idx] ?? '')] }))
      }];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (!isMdSep(lines[i])) {
          const cells = splitMdRow(lines[i]);
          rows.push({
            type: 'tableRow',
            content: Array.from({ length: colCount }, (_, idx) => ({ type: 'tableCell', content: [mdPara(cells[idx] ?? '')] }))
          });
        }
        i++;
      }
      nodes.push({ type: 'table', content: rows });
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const quoteParas: JSONContent[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        const qt = lines[i].trim().replace(/^>\s?/, '').trim();
        if (qt) quoteParas.push(mdPara(qt));
        i++;
      }
      nodes.push({ type: 'blockquote', content: quoteParas.length ? quoteParas : [{ type: 'paragraph' }] });
      continue;
    }
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: JSONContent[] = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push({ type: 'listItem', content: [mdPara(lines[i].trim().replace(/^[-*+]\s+/, ''))] });
        i++;
      }
      nodes.push({ type: 'bulletList', content: items });
      continue;
    }
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: JSONContent[] = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push({ type: 'listItem', content: [mdPara(lines[i].trim().replace(/^\d+[.)]\s+/, ''))] });
        i++;
      }
      nodes.push({ type: 'orderedList', content: items });
      continue;
    }
    nodes.push(mdPara(trimmed));
    i++;
  }
  return nodes.length ? nodes : [{ type: 'paragraph' }];
}

function markdownToDocJson(md: string): JSONContent {
  return { type: 'doc', content: parseRawMarkdownNodes(md) };
}

function plainTextOfJsonNode(node?: JSONContent | null): string {
  if (!node) return '';
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  return (node.content || []).map(plainTextOfJsonNode).join('');
}

function inlineJsonToMarkdown(node?: JSONContent | null): string {
  if (!node) return '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'text') {
    let s = node.text || '';
    const marks = (node.marks || []).map(m => m.type);
    if (marks.includes('code')) s = `\`${s}\``;
    if (marks.includes('bold')) s = `**${s}**`;
    if (marks.includes('italic')) s = `*${s}*`;
    return s;
  }
  return (node.content || []).map(inlineJsonToMarkdown).join('');
}

function docJsonToMarkdown(docContent: JSONContent): string {
  const out: string[] = [];
  for (const node of docContent?.content || []) {
    if (node.type === 'heading') {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2));
      out.push(`${'#'.repeat(level)} ${inlineJsonToMarkdown(node).trim()}`);
    } else if (node.type === 'paragraph') {
      out.push(inlineJsonToMarkdown(node));
    } else if (node.type === 'bulletList') {
      const items = (node.content || []).map(li => `- ${inlineJsonToMarkdown(li).replace(/\n+/g, ' ').trim()}`);
      out.push(items.join('\n'));
    } else if (node.type === 'orderedList') {
      const items = (node.content || []).map((li, idx) => `${idx + 1}. ${inlineJsonToMarkdown(li).replace(/\n+/g, ' ').trim()}`);
      out.push(items.join('\n'));
    } else if (node.type === 'blockquote') {
      const lines = (node.content || []).map(p => `> ${inlineJsonToMarkdown(p)}`);
      out.push(lines.join('\n'));
    } else if (node.type === 'codeBlock') {
      out.push('```\n' + plainTextOfJsonNode(node) + '\n```');
    } else if (node.type === 'horizontalRule') {
      out.push('---');
    } else if (node.type === 'table' && Array.isArray(node.content) && node.content.length) {
      const rows = node.content.map(tr =>
        (tr.content || []).map(cell => inlineJsonToMarkdown(cell).replace(/\n+/g, '<br/>').replace(/\|/g, '\\|').trim())
      );
      const colCount = Math.max(1, ...rows.map(r => r.length));
      const pad = (r: string[]) => Array.from({ length: colCount }, (_, idx) => r[idx] ?? '');
      const header = `| ${pad(rows[0]).join(' | ')} |`;
      const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      const body = rows.slice(1).map(r => `| ${pad(r).join(' | ')} |`);
      out.push([header, sep, ...body].join('\n'));
    } else {
      out.push(plainTextOfJsonNode(node));
    }
  }
  const joined = out.join('\n\n').trim();
  return joined ? joined + '\n' : '';
}

function displayLangTitle(code: string, t: (zh: string, en: string) => string): string {
  switch (code) {
    case 'zh-CN': return t('中文正文 (zh-CN)', 'Chinese (zh-CN)');
    case 'en-US': return t('英文正文 (en-US)', 'Academic English (en-US)');
    case 'ja-JP': return '日本語 (ja-JP)';
    case 'de-DE': return 'Deutsch (de-DE)';
    case 'fr-FR': return 'Français (fr-FR)';
    default: return code;
  }
}

function EditorZoneCanvas({
  editor,
  linkedNames,
  layoutDepsKey,
  tagLabel
}: {
  editor: Editor | null;
  linkedNames: string[];
  layoutDepsKey: string;
  tagLabel: string;
}) {
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [boxes, setBoxes] = useState<Array<{ top: number; height: number }>>([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !editor) {
      setBoxes([]);
      return;
    }
    const linkedNameSet = new Set(linkedNames);
    let raf = 0;
    const measure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const pm = canvas.querySelector('.ProseMirror');
        if (!pm) {
          setBoxes([]);
          return;
        }
        const canvasRect = canvas.getBoundingClientRect();
        if (canvasRect.width <= 0) return;
        const children = Array.from(pm.children) as HTMLElement[];
        const nextBoxes: Array<{ top: number; height: number }> = [];
        for (let i = 0; i < children.length; i++) {
          const cur = children[i];
          const txt = (cur.textContent || '').trim();
          if (cur.tagName === 'P' && (txt.startsWith('【统计快照 · ') || txt.startsWith('[Statistical Snapshot · '))) {
            let startEl = cur;
            if (i > 0 && /^H[1-3]$/.test(children[i - 1].tagName)) {
              const prevTxt = (children[i - 1].textContent || '').trim();
              if (prevTxt && (linkedNameSet.has(prevTxt) || txt.includes(prevTxt))) {
                startEl = children[i - 1];
              }
            }
            const sRect = startEl.getBoundingClientRect();
            const eRect = cur.getBoundingClientRect();
            nextBoxes.push({
              top: Math.max(0, Math.round(sRect.top - canvasRect.top - 8)),
              height: Math.max(24, Math.round(eRect.bottom - sRect.top + 16))
            });
          }
        }
        setBoxes(prev =>
          prev.length === nextBoxes.length && prev.every((b, idx) => b.top === nextBoxes[idx].top && b.height === nextBoxes[idx].height)
            ? prev
            : nextBoxes
        );
      });
    };
    measure();
    editor.on('transaction', measure);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    ro?.observe(canvas);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(raf);
      editor.off('transaction', measure);
      ro?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [editor, linkedNames, layoutDepsKey]);

  return (
    <div className="editor-zone-canvas" ref={canvasRef}>
      <EditorContent editor={editor} />
      {boxes.map((box, idx) => (
        <div
          key={idx}
          className="auto-snapshot-overlay-box"
          aria-hidden="true"
          style={{ top: `${box.top}px`, height: `${box.height}px` }}
        >
          <span className="auto-snapshot-overlay-tag">{tagLabel}</span>
        </div>
      ))}
    </div>
  );
}

function normalizeDocContent(docContent: JSONContent): JSONContent {
  if (!docContent?.content?.length) return docContent;
  let changed = false;
  const next: JSONContent[] = [];
  for (const node of docContent.content) {
    if (node.type === 'paragraph' && node.content?.length && node.content.every(c => !c.marks?.length)) {
      const raw = node.content.map(c => c.text || '').join('');
      const rawLines = raw.split(/\r?\n/);
      const hasTableOrHeadings = rawLines.length >= 2 && (
        rawLines.some((l, idx) => idx + 1 < rawLines.length && l.includes('|') && isMdSep(rawLines[idx + 1])) ||
        rawLines.some(l => /^#{1,3}\s+\S/.test(l.trim()))
      );
      if (hasTableOrHeadings) {
        next.push(...parseRawMarkdownNodes(raw));
        changed = true;
        continue;
      }
    }
    next.push(node);
  }
  return changed ? { ...docContent, content: next } : docContent;
}

export default function DocumentPanel({
  document,
  papers,
  analyses,
  scope,
  modelConfigured,
  guided,
  onViewAnalysis,
  onViewTable,
  onOpenFile,
  onOpenInBrowser,
  onRename,
  onRefresh,
  onError
}: {
  document: Manuscript;
  papers: Paper[];
  analyses: Analysis[];
  scope: string;
  modelConfigured: boolean;
  guided: boolean;
  onViewAnalysis: (id: string) => void;
  onViewTable?: (tableId: string) => void;
  onOpenFile?: (fileId: string) => void;
  onOpenInBrowser?: (renderUrl: string, title: string) => void;
  onRename?: (nextName: string) => Promise<unknown> | void;
  onRefresh: () => Promise<void> | void;
  onError: (s: string) => void;
}) {
  const { lang, t } = useI18n();
  const endpoint = scope + '/documents/' + document.id;
  const baseVersion = useRef(document.version);
  const bodyDirty = useRef(false), draftDirty = useRef(false);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const autoTranslation = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState(document.updated);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [citations, setCitations] = useState(false);
  const [openTraceId, setOpenTraceId] = useState<string | null>(null);
  const normalizedDocContent = useMemo(() => normalizeDocContent(document.content), [document.content]);
  const [extractingTable, setExtractingTable] = useState(false);
  const [gitOpen, setGitOpen] = useState(false);
  const [gitInfo, setGitInfo] = useState<GitHistoryState | null>(null);
  const [exporting, setExporting] = useState(false);
  const [verifyingProse, setVerifyingProse] = useState(false);
  const [proseVerifyResult, setProseVerifyResult] = useState<ProseLineageVerificationResult | null>(null);
  const [proseVerifyEditedSince, setProseVerifyEditedSince] = useState(false);
  const [activePane, setActivePane] = useState<'primary' | 'companion'>('primary');
  const stale = useStaleDelivery(onError);

  const [bilingual, setBilingual] = useState(document.bilingual ?? null);
  const latestBilingual = useRef(bilingual);
  const bilingualOpen = Boolean(bilingual?.enabled);
  const sourceLang = bilingual?.sourceLang || 'zh-CN';
  const targetLang = bilingual?.targetLang || 'en-US';
  const journalStyle = bilingual?.journalStyle || 'nature';
  const sourceDraft = bilingual?.sourceMarkdown || '';
  const [translating, setTranslating] = useState(false);
  const [translationFailed, setTranslationFailed] = useState(false);
  const latestContent = useRef<JSONContent>(normalizedDocContent);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const documentWriteInFlight = useRef(false);
  const conflicted = useRef(false);
  const saveRef = useRef<() => Promise<boolean>>(async () => true);
  const translateRef = useRef<(direction: TranslationDirection) => void>(() => { });

  function replaceBilingual(value: BilingualConfig | null) {
    latestBilingual.current = value;
    setBilingual(value);
  }

  function scheduleSave() {
    setDirty(true);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => void saveRef.current(), 1200);
  }

  function scheduleTranslation() {
    clearTimeout(autoTranslation.current);
    const draft = latestBilingual.current;
    if (guided && draft?.enabled && draft.autoSync && draft.sourceMarkdown.trim() && !conflicted.current
      && (modelConfigured || draft.sourceLang === draft.targetLang)) {
      autoTranslation.current = setTimeout(() => translateRef.current('source_to_target'), 3200);
    }
  }

  function editDraft(patch: Partial<BilingualConfig>) {
    const draft = latestBilingual.current;
    if (!draft) return;
    draftDirty.current = true;
    replaceBilingual({ ...draft, ...patch });
    setTranslationFailed(false);
    scheduleSave();
    if (Object.hasOwn(patch, 'enabled')) clearTimeout(autoTranslation.current);
    else scheduleTranslation();
  }

  const editor = useEditor({
    extensions: [StarterKit, TableNode, TableRowNode, TableHeaderNode, TableCellNode],
    content: normalizedDocContent,
    onFocus: () => setActivePane('primary'),
    onUpdate: ({ editor }) => {
      latestContent.current = editor.getJSON();
      bodyDirty.current = true;
      setProseVerifyEditedSince(true);
      // Direct edits on the right pane pause automatic left-to-right replacement.
      if (latestBilingual.current?.autoSync) {
        draftDirty.current = true;
        replaceBilingual({ ...latestBilingual.current, autoSync: false });
      }
      clearTimeout(autoTranslation.current);
      scheduleSave();
    },
    editorProps: { attributes: { 'aria-label': t('研究文稿编辑器', 'Manuscript editor'), spellcheck: 'false' } }
  });

  const companionLastMdRef = useRef<string>(document.bilingual?.sourceMarkdown ?? '');
  const companionEditor = useEditor({
    extensions: [StarterKit, TableNode, TableRowNode, TableHeaderNode, TableCellNode],
    content: useMemo(() => markdownToDocJson(document.bilingual?.sourceMarkdown || ''), [document.id]),
    onFocus: () => setActivePane('companion'),
    onUpdate: ({ editor: leftEd }) => {
      const nextMd = docJsonToMarkdown(leftEd.getJSON());
      companionLastMdRef.current = nextMd;
      editDraft({ sourceMarkdown: nextMd });
    },
    editorProps: { attributes: { 'aria-label': t('1:1 双语对照栏编辑器', '1:1 Bilingual companion editor'), spellcheck: 'false' } }
  });

  useEffect(() => {
    if (!companionEditor) return;
    const incomingMd = bilingual?.sourceMarkdown ?? '';
    if (incomingMd !== companionLastMdRef.current) {
      companionLastMdRef.current = incomingMd;
      companionEditor.commands.setContent(markdownToDocJson(incomingMd), { emitUpdate: false });
    }
  }, [companionEditor, bilingual?.sourceMarkdown]);

  saveRef.current = () => {
    clearTimeout(pending.current);
    if (inFlight.current) return inFlight.current;
    if (conflicted.current || documentWriteInFlight.current) return Promise.resolve(false);
    if (!bodyDirty.current && !draftDirty.current) return Promise.resolve(true);
    setSaving(true);
    inFlight.current = (async () => {
      try {
        while (bodyDirty.current || draftDirty.current) {
          const content = bodyDirty.current ? latestContent.current : undefined;
          const draft = draftDirty.current ? latestBilingual.current : undefined;
          const saved = await api<Manuscript>(endpoint, 'PATCH', {
            patch: { content, bilingual: draft }, expectedVersion: baseVersion.current
          });
          baseVersion.current = saved.version;
          if (saved.updated) setLastSavedAt(saved.updated);
          if (content === latestContent.current) bodyDirty.current = false;
          if (!draftDirty.current || draft === latestBilingual.current) {
            draftDirty.current = false;
            replaceBilingual(saved.bilingual ?? null);
          }
        }
        setDirty(false);
        void onRefresh();
        return true;
      } catch (e) {
        if ((e as { status?: number }).status === 409) {
          conflicted.current = true;
          setConflict(true);
          void onRefresh();
        } else {
          onError(t('草稿暂未保存，下一次编辑会重试。', 'The draft is unsaved. Editing again will retry.'));
        }
        return false;
      } finally {
        inFlight.current = null;
        setSaving(false);
      }
    })();
    return inFlight.current;
  };

  useEffect(() => {
    if (!editor || document.version <= baseVersion.current || saving || translating || syncingId) return;
    if (bodyDirty.current || draftDirty.current) {
      clearTimeout(pending.current);
      clearTimeout(autoTranslation.current);
      conflicted.current = true;
      setConflict(true);
      return;
    }
    editor.commands.setContent(normalizedDocContent, { emitUpdate: false });
    latestContent.current = normalizedDocContent;
    baseVersion.current = document.version;
    if (document.updated) setLastSavedAt(document.updated);
    replaceBilingual(document.bilingual ?? null);
    conflicted.current = false;
    setConflict(false);
  }, [document.version, document.bilingual, normalizedDocContent, editor, saving, translating, syncingId]);

  useEffect(() => () => {
    clearTimeout(autoTranslation.current);
    void saveRef.current();
  }, []);
  useEffect(() => { if (!guided) clearTimeout(autoTranslation.current); }, [guided]);

  useEffect(() => {
    setProseVerifyResult(null);
    setProseVerifyEditedSince(false);
    setActivePane('primary');
    setLastSavedAt(document.updated);
  }, [document.id]);

  useEffect(() => {
    if (!dirty && !saving && document.updated) setLastSavedAt(document.updated);
  }, [document.updated, dirty, saving]);

  useEffect(() => {
    let live = true;
    api<GitHistoryState>(`${scope}/vcs?kind=document&id=${encodeURIComponent(document.id)}`)
      .then(g => { if (live) setGitInfo(g); })
      .catch(e => console.warn('Document Git info refresh failed', e));
    return () => { live = false; };
  }, [scope, document.id, document.version]);

  async function cite(p: Paper) {
    if (!(await saveRef.current())) return;
    try {
      const updated = await api<Manuscript>(endpoint + '/citation', 'POST', { paperId: p.id, expectedVersion: baseVersion.current });
      baseVersion.current = updated.version;
      if (updated.updated) setLastSavedAt(updated.updated);
      if (!bodyDirty.current) {
        latestContent.current = normalizeDocContent(updated.content);
        editor?.commands.setContent(latestContent.current, { emitUpdate: false });
      }
      if (!draftDirty.current && updated.bilingual) {
        replaceBilingual(updated.bilingual);
      }
      await onRefresh();
      setCitations(false);
    } catch (e) { onError((e as Error).message); }
  }

  async function syncAnalysisToDoc(analysisId: string) {
    if (!(await saveRef.current()) || documentWriteInFlight.current) return;
    clearTimeout(autoTranslation.current);
    documentWriteInFlight.current = true;
    editor?.setEditable(false, false);
    companionEditor?.setEditable(false, false);
    setSyncingId(analysisId);
    try {
      const updated = await api<Manuscript>(endpoint + '/sync-analysis', 'POST', { analysisId, expectedVersion: baseVersion.current });
      baseVersion.current = updated.version;
      if (updated.updated) setLastSavedAt(updated.updated);
      const nextNorm = normalizeDocContent(updated.content);
      editor?.commands.setContent(nextNorm, { emitUpdate: false });
      latestContent.current = nextNorm;
      if (!draftDirty.current) replaceBilingual(updated.bilingual ?? null);
      await onRefresh();
    } catch (e) { onError((e as Error).message); }
    finally {
      documentWriteInFlight.current = false;
      editor?.setEditable(true, false);
      companionEditor?.setEditable(true, false);
      setSyncingId(null);
    }
  }

  async function changeCitationStyle(nextStyle: 'vancouver' | 'author_year') {
    if (!(await saveRef.current())) return;
    try {
      const saved = await api<Manuscript>(endpoint, 'PATCH', { patch: { citationStyle: nextStyle }, expectedVersion: baseVersion.current });
      baseVersion.current = saved.version;
      if (saved.updated) setLastSavedAt(saved.updated);
      await onRefresh();
    } catch (e) { onError((e as Error).message); }
  }

  const citationStyle = document.citationStyle || 'vancouver';
  const orderedRefPapers: Paper[] = [];
  const seenRefs = new Set<string>();
  for (const cid of document.citationIds || []) {
    const p = papers.find(x => x.id === cid);
    if (p && !seenRefs.has(p.id)) { seenRefs.add(p.id); orderedRefPapers.push(p); }
  }
  for (const p of papers.filter(x => x.status === 'included')) {
    if (!seenRefs.has(p.id)) { seenRefs.add(p.id); orderedRefPapers.push(p); }
  }

  const linkedItems = (document.analysisIds || []).map(id => {
    const a = analyses.find(item => item.id === id);
    const snap = document.analysisLinks?.[id];
    const runChanged = Boolean(a && snap && snap.runId !== (a.runId || a.id));
    const needsAttention = Boolean(a && (a.stale || runChanged));
    return { id, analysis: a, snap, runChanged, needsAttention };
  }).filter(x => x.analysis);

  const linkedNames = useMemo(
    () => (document.analysisIds || [])
      .map(aid => analyses.find(x => x.id === aid)?.name?.trim())
      .filter((v): v is string => Boolean(v)),
    [document.analysisIds, analyses]
  );

  const hasTable = Boolean(
    normalizedDocContent?.content?.some(n => n.type === 'table') ||
    (bilingualOpen && /\n\|[\s:-]+\|/.test(sourceDraft))
  );
  const canTranslate = modelConfigured || sourceLang === targetLang;
  const activeFormatEditor = bilingualOpen && activePane === 'companion' ? companionEditor : editor;

  async function extractTableToProject() {
    if (dirty || saving) { onError(t('请等待文稿自动保存完成后再提取表格。', 'Wait for the manuscript to finish saving before extracting tables.')); return; }
    setExtractingTable(true);
    try {
      const res = await api<{ projectTable: ProjectTable }>(endpoint + '/extract-table', 'POST', { name: document.title });
      await onRefresh();
      if (onViewTable && res.projectTable?.id) onViewTable(res.projectTable.id);
    } catch (e) { onError((e as Error).message); }
    finally { setExtractingTable(false); }
  }

  async function runProseLineageVerification() {
    if (!(await saveRef.current())) return;
    setVerifyingProse(true);
    try {
      const res = await api<ProseLineageVerificationResult>(endpoint + '/verify-prose', 'POST', {});
      setProseVerifyResult(res);
      setProseVerifyEditedSince(false);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setVerifyingProse(false);
    }
  }

  /** Throws on failure (ApiError carries STALE_DELIVERY details). `override` is set only after the user confirmed "Export anyway". */
  async function exportManuscript(override?: StaleOverride) {
    await saveRef.current(); // best effort: export what the editor shows
    const extra = override ? `&allowStale=true&staleReason=${encodeURIComponent(override.staleReason)}` : '';
    await downloadFile(`${endpoint}/export?format=docx${extra}`, `${document.title}.docx`);
  }

  async function toggleBilingualStudio() {
    if (latestBilingual.current) {
      editDraft({ enabled: !latestBilingual.current.enabled });
      return;
    }
    if (!(await saveRef.current()) || documentWriteInFlight.current) return;
    documentWriteInFlight.current = true;
    setTranslating(true);
    editor?.setEditable(false, false);
    companionEditor?.setEditable(false, false);
    try {
      const updated = await api<Manuscript>(endpoint + '/bilingual', 'POST', {
        direction: 'init_from_body', expectedVersion: baseVersion.current
      });
      baseVersion.current = updated.version;
      if (updated.updated) setLastSavedAt(updated.updated);
      replaceBilingual(updated.bilingual ?? null);
      void onRefresh();
    } catch (e) {
      console.warn('Bilingual studio init failed', e);
      onError(t('双语对照视图暂时无法开启，请刷新后重试。', 'The bilingual mirror view could not open. Refresh and try again.'));
      void onRefresh();
    } finally {
      documentWriteInFlight.current = false;
      setTranslating(false);
      editor?.setEditable(true, false);
      companionEditor?.setEditable(true, false);
    }
  }

  async function runBilingualSync(direction: TranslationDirection) {
    clearTimeout(autoTranslation.current);
    if (!(await saveRef.current()) || documentWriteInFlight.current) return;
    const draft = latestBilingual.current;
    if (!draft?.enabled || (direction === 'source_to_target' && !draft.sourceMarkdown.trim())) return;
    documentWriteInFlight.current = true;
    setTranslating(true);
    setTranslationFailed(false);
    editor?.setEditable(false, false);
    companionEditor?.setEditable(false, false);
    try {
      const updated = await api<Manuscript>(endpoint + '/bilingual', 'POST', {
        direction,
        expectedVersion: baseVersion.current
      });
      baseVersion.current = updated.version;
      if (updated.updated) setLastSavedAt(updated.updated);
      const nextNorm = normalizeDocContent(updated.content);
      editor?.commands.setContent(nextNorm, { emitUpdate: false });
      latestContent.current = nextNorm;
      if (!draftDirty.current) replaceBilingual(updated.bilingual ?? null);
      void onRefresh();
    } catch (e) {
      if ((e as { status?: number }).status === 409) {
        conflicted.current = true;
        setConflict(true);
        void onRefresh();
      } else {
        setTranslationFailed(true);
        onError(t('未能完成 1:1 双语同步。请检查模型连接，或核对引文、数字与表格结构后重试。', '1:1 bilingual sync failed. Check the model connection or verify citations, numbers, and table structure.'));
      }
    } finally {
      documentWriteInFlight.current = false;
      setTranslating(false);
      editor?.setEditable(true, false);
      companionEditor?.setEditable(true, false);
      if (draftDirty.current) {
        void saveRef.current();
        scheduleTranslation();
      }
    }
  }
  translateRef.current = direction => void runBilingualSync(direction);

  const autoAnchorTagLabel = t(
    '自动统计快照锚点 · 随「同步文稿数值」自动更新（导出不含虚线框）',
    'Auto-Synced Snapshot Anchor · Updates on lineage sync (dashed frame excluded on export)'
  );

  const sharedLineageAndReferences = (linkedItems.length > 0 || orderedRefPapers.length > 0) ? (
    <>
      {linkedItems.length > 0 && (
        <div className="manuscript-zone-divider" aria-hidden="true">
          <span className="zone-guide-pill auto">
            {t('自动统计血缘与门控审核区', 'Auto-Synced Statistical Lineage & Gate Zone')}
          </span>
          <span className="zone-guide-desc">
            {t('以下图表、样本量与 P 值由 R 4.6.2 血缘实时追踪并受导出门控保护（虚线分隔线导出时自动移除）', 'Charts, N, and P-values below are tracked by R 4.6.2 lineage and guarded on export (dashed divider excluded on export)')}
          </span>
        </div>
      )}
      {linkedItems.map(({ id, analysis: a, snap, needsAttention }) => {
        if (!a) return null;
        const cols = Object.keys(a.rows?.[0] || {});
        const traceOpen = openTraceId === id;
        return (
          <section className={'linked-analysis ' + (needsAttention ? 'outdated' : 'verified')} key={id}>
            <div className="lineage-header">
              <div className="lineage-badges">
                <span className={'lineage-status ' + (needsAttention ? 'warn' : 'ok')}>
                  {needsAttention ? <AlertTriangle size={12} /> : <ShieldCheck size={12} />}
                  {a.stale ? t('待重算', 'Recalculation needed')
                    : needsAttention ? t(`正文待同步 · N=${snap?.n} → ${a.n}`, `Manuscript sync needed · N=${snap?.n} → ${a.n}`)
                      : t('数据与脚本已对齐', 'Data and script in sync')}
                </span>
                <button className="lineage-chip" onClick={() => onViewAnalysis(id)} title={t('打开统计分析详情', 'Open analysis details')}>
                  {a.name} · N={a.n}{a.pValue != null ? ` · P=${a.pValue.toPrecision(3)}` : ''}
                </button>
                {onViewTable && a.tableId && (
                  <button className="lineage-chip" onClick={() => onViewTable(a.tableId)} title={t('追溯来源项目数据表', 'Trace to the source table')}>
                    <Table2 size={12} />{t('来源表：', 'Source table: ')}{a.tableName || a.tableId} (v{a.sourceVersion})
                  </button>
                )}
                <button className="lineage-chip" onClick={() => setOpenTraceId(traceOpen ? null : id)}>
                  <Code2 size={12} />{traceOpen ? t('收起 R 脚本溯源', 'Hide R script trace') : t(`追溯 R 脚本 (#${(a.runId || id).slice(0, 6)})`, `Trace R script (#${(a.runId || id).slice(0, 6)})`)}
                </button>
              </div>
              <div className="lineage-actions">
                {needsAttention && (
                  <button className="button compact primary" disabled={!!syncingId || translating || conflict} onClick={() => void syncAnalysisToDoc(id)}>
                    {syncingId === id ? <LoaderCircle size={12} className="spin" /> : <RefreshCw size={12} />}
                    {a.stale ? t('重算并同步', 'Recalculate and sync') : t('同步文稿数值', 'Sync manuscript values')}
                  </button>
                )}
              </div>
            </div>

            {a.filterSummary && (
              <div className="lineage-criteria">
                {t('纳入条件快照：', 'Inclusion criteria snapshot: ')}{a.filterSummary}
                {snap && snap.runId !== (a.runId || id) && t(` ｜ 文稿原快照：N=${snap.n} (${snap.filterSummary || '旧条件'})`, ` | Manuscript snapshot: N=${snap.n} (${snap.filterSummary || 'previous criteria'})`)}
              </div>
            )}

            {a.chart && <img src={'/api' + scope + '/analyses/' + id + '/figure.svg?v=' + a.updated} alt={a.name} />}

            {traceOpen && (
              <div className="lineage-drawer">
                {snap && (
                  <div className="snapshot-diff-grid">
                    <div>
                      <b>{t('文稿上次记录快照', 'Snapshot last recorded in the manuscript')}</b>
                      <span>{t('样本量 N = ', 'Sample size N = ')}{snap.n} | {t('数据 v', 'Data v')}{snap.sourceVersion} | {t('快照 #', 'Snapshot #')}{snap.runId.slice(0, 6)}</span>
                      <small>{t('条件：', 'Criteria: ')}{snap.filterSummary || t('默认', 'Default')}</small>
                    </div>
                    <div>
                      <b>{t('当前最新队列与 R 结果', 'Current cohort and R result')}</b>
                      <span>{t('样本量 N = ', 'Sample size N = ')}{a.n} | {t('数据 v', 'Data v')}{a.sourceVersion} | {t('快照 #', 'Snapshot #')}{(a.runId || id).slice(0, 6)}</span>
                      <small>{t('条件：', 'Criteria: ')}{a.filterSummary || t('默认', 'Default')}</small>
                    </div>
                  </div>
                )}
                <div className="lineage-drawer-links">
                  <strong>{t('生成此图的精确 R 脚本与快照文件：', 'The exact R script and snapshot files behind this figure:')}</strong>
                  <a href={'/api' + scope + '/analyses/' + id + '/cohort.csv'}>{t('下载当时数据快照 (cohort.csv)', 'Download the data snapshot (cohort.csv)')}</a>
                  <a href={'/api' + scope + '/analyses/' + id + '/summary.csv'}>{t('下载统计结果表 (summary.csv)', 'Download the result table (summary.csv)')}</a>
                  <a href={'/api' + scope + '/analyses/' + id + '/analysis.R'}>{t('下载 R 脚本 (analysis.R)', 'Download the R script (analysis.R)')}</a>
                </div>
                {!!cols.length && (
                  <div className="sheet-scroll result-scroll">
                    <table className="result-table">
                      <thead><tr>{cols.map(c => <th key={c}>{c}</th>)}</tr></thead>
                      <tbody>{a.rows.map((r, idx) => <tr key={idx}>{cols.map(c => <td key={c}>{r[c] ?? ''}</td>)}</tr>)}</tbody>
                    </table>
                  </div>
                )}
                <pre className="script-preview">{a.code}</pre>
              </div>
            )}
          </section>
        );
      })}

      {orderedRefPapers.length > 0 && (
        <section className="manuscript-references">
          <h3>{t('参考文献', 'References')} ({citationStyle === 'author_year' ? 'Author-Year' : t('Vancouver 顺序编码', 'Vancouver numbered')} · {t(`共 ${orderedRefPapers.length} 篇`, `${orderedRefPapers.length} total`)})</h3>
          <ol className={citationStyle === 'author_year' ? 'author-year-list' : ''}>
            {orderedRefPapers.map((p, idx) => (
              <li key={p.id}>
                <span>
                  {citationStyle === 'author_year'
                    ? `${p.authors} (${p.year}). ${p.title}. ${p.journal}.${p.doi ? ' https://doi.org/' + p.doi : ''}`
                    : `[${idx + 1}] ${p.authors}. ${p.title}. ${p.journal}. ${p.year}.${p.doi ? ' doi:' + p.doi : ''}`}
                </span>
                <small className={'tier-chip ' + (p.evidenceTier === 'exploratory' ? 'exploratory' : 'in_use')}>
                  {p.evidenceTier === 'exploratory' ? t('在野探索', 'Exploratory') : t('在用标准', 'In-Use')}
                </small>
              </li>
            ))}
          </ol>
        </section>
      )}
    </>
  ) : null;

  const initialCreatedAt = gitInfo?.commits?.length ? gitInfo.commits[gitInfo.commits.length - 1]?.created : undefined;
  const effectiveUpdatedAt = lastSavedAt || gitInfo?.commits?.[0]?.created;
  const docTimeTooltip = formatTimeTooltip({ updated: effectiveUpdatedAt, created: initialCreatedAt }, lang);
  const docUpdatedText = formatUpdatedLabel(effectiveUpdatedAt, lang);

  return (
    <div className="document-panel">
      <div className="panel-heading">
        <div>
          <div className="eyebrow eyebrow-with-meta">
            <span>{t('研究文稿 · 1:1 中英对照 · Git 与图表血缘', 'Manuscript · 1:1 Bilingual Mirror · Git & Lineage')}</span>
            {docUpdatedText && (
              <time className="meta-timestamp" dateTime={effectiveUpdatedAt} title={docTimeTooltip || undefined}>
                <Clock size={11} />
                <span>{docUpdatedText}</span>
              </time>
            )}
          </div>
          <InlineEditableTitle
            value={document.title}
            hint={t('慢速双击可重命名', 'Slow double-click to rename')}
            preserveExtension={false}
            onRename={onRename}
          />
        </div>
        <div className="heading-actions">
          <button
            type="button"
            className={'button ' + (bilingualOpen ? 'primary' : '')}
            aria-pressed={bilingualOpen}
            disabled={translating || !!syncingId}
            title={t('开启 1:1 同格式（标题、段落、三线表完全对齐）中英文并排对照编辑', 'Open 1:1 identically formatted side-by-side bilingual view')}
            onClick={() => void toggleBilingualStudio()}
          >
            <Languages size={14} />
            <span>{bilingualOpen ? t('收起对照', 'Single View') : t('1:1 中英对照', 'Bilingual 1:1')}</span>
          </button>
          <button
            type="button"
            className="button git-doc-btn"
            title={t('查看文稿 Git 分支、提交历史、行级差异与回滚', 'Git history, line diff & rollback')}
            disabled={translating || !!syncingId}
            onClick={() => void saveRef.current().then(saved => { if (saved) setGitOpen(true); })}
          >
            <GitBranch size={14} />
            <span>{gitInfo ? `${gitInfo.activeBranch} #${gitInfo.headShortSha}` : 'Git'}</span>
          </button>
          <button
            type="button"
            className="button"
            disabled={exporting}
            title={t('导出为标准 Word (.docx) 手稿文件', 'Export manuscript as Word (.docx)')}
            onClick={() => {
              setExporting(true);
              void stale.guard(exportManuscript).finally(() => setExporting(false));
            }}
          >
            {exporting ? <LoaderCircle size={14} className="spin" /> : <Download size={14} />}
            <span>{t('导出 Word', 'Export .docx')}</span>
          </button>
        </div>
      </div>

      <div className="editor-toolbar">
        <div className="toolbar-group">
          <button disabled={translating} title={t('加粗', 'Bold')} aria-label={t('加粗', 'Bold')} className={activeFormatEditor?.isActive('bold') ? 'active' : ''} onClick={() => activeFormatEditor?.chain().focus().toggleBold().run()}><Bold size={16} /></button>
          <button disabled={translating} title={t('斜体', 'Italic')} aria-label={t('斜体', 'Italic')} className={activeFormatEditor?.isActive('italic') ? 'active' : ''} onClick={() => activeFormatEditor?.chain().focus().toggleItalic().run()}><Italic size={16} /></button>
          <button disabled={translating} title={t('二级标题', 'Heading 2')} aria-label={t('二级标题', 'Heading 2')} className={activeFormatEditor?.isActive('heading', { level: 2 }) ? 'active' : ''} onClick={() => activeFormatEditor?.chain().focus().toggleHeading({ level: 2 }).run()}><Heading2 size={18} /></button>
          <button disabled={translating} title={t('列表', 'List')} aria-label={t('列表', 'List')} className={activeFormatEditor?.isActive('bulletList') ? 'active' : ''} onClick={() => activeFormatEditor?.chain().focus().toggleBulletList().run()}><List size={18} /></button>
        </div>
        <button className="text-button" disabled={translating} onClick={() => setCitations(!citations)}><BookOpen size={15} />{t('插入引文', 'Insert Citation')}</button>
        {hasTable && (
          <button className="text-button" disabled={extractingTable || translating} onClick={() => void extractTableToProject()}>
            {extractingTable ? <LoaderCircle size={14} className="spin" /> : <Table2 size={15} />}
            {t('表格落入数据库', 'Extract Table to DB')}
          </button>
        )}
        <button
          type="button"
          className={'text-button prose-verify-trigger ' + (proseVerifyResult?.verdict === 'MISMATCH_FOUND' ? 'has-issue' : proseVerifyResult?.verdict === 'CONSISTENT' ? 'is-ok' : '')}
          disabled={verifyingProse || translating || !!syncingId}
          title={t('使用 LLM + R 4.6.2 血缘结构真值交叉核验上半部分人工撰写正文与手写表格数值', 'Cross-verify manual prose and manual tables against R 4.6.2 statistical lineage using LLM')}
          onClick={() => void runProseLineageVerification()}
        >
          {verifyingProse ? <LoaderCircle size={14} className="spin" /> : <Sparkles size={15} />}
          {verifyingProse ? t('AI 核验中…', 'AI Verifying…') : t('AI 血缘核验正文', 'AI Verify Prose')}
        </button>
        <select
          className="citation-style-select"
          aria-label={t('引文参考文献格式', 'Citation style')}
          disabled={translating}
          value={citationStyle}
          onChange={e => void changeCitationStyle(e.target.value as 'vancouver' | 'author_year')}
        >
          <option value="vancouver">Vancouver [1]</option>
          <option value="author_year">Author-Year</option>
        </select>
        <span className="save-state" title={docTimeTooltip || undefined}>
          <Check size={13} />
          {saving
            ? t('保存中…', 'Saving…')
            : dirty
              ? t('未保存', 'Unsaved')
              : `${t('已保存', 'Saved')} · v${baseVersion.current}${effectiveUpdatedAt ? ` · ${formatCompactTime(effectiveUpdatedAt, lang)}` : ''}`}
        </span>
      </div>

      {conflict && (
        <div className="notice warning">
          <span>{t('文稿有新的修改。请复制本地草稿，再载入最新版本。', 'The manuscript has changed. Copy your local draft before loading the latest version.')}</span>
          <button onClick={() => {
            const local = [draftDirty.current ? sourceDraft : '', bodyDirty.current ? editor?.getText() : ''].filter(Boolean);
            void navigator.clipboard.writeText(local.join('\n\n'));
          }}><Copy size={14} />{t('复制本地草稿', 'Copy local draft')}</button>
          <button onClick={() => {
            const nextNorm = normalizeDocContent(document.content);
            editor?.commands.setContent(nextNorm, { emitUpdate: false });
            latestContent.current = nextNorm;
            baseVersion.current = document.version;
            replaceBilingual(document.bilingual ?? null);
            bodyDirty.current = false;
            draftDirty.current = false;
            conflicted.current = false;
            setDirty(false);
            setConflict(false);
          }}><RotateCcw size={14} />{t('载入最新', 'Load latest')}</button>
        </div>
      )}

      {citations && (
        <div className="citation-picker">
          {papers.map(p => (
            <button key={p.id} onClick={() => void cite(p)}>
              <span>{p.title}</span>
              <small>{p.authors} · {p.year} · {p.journal}</small>
            </button>
          ))}
          {!papers.length && <p>{t('当前项目文献库暂无文献，请先在「文献库」关联或检索文献。', 'This project has no references yet. Link or search references in the Literature library first.')}</p>}
        </div>
      )}

      {bilingualOpen && (
        <div className="bilingual-control-bar">
          <Languages size={15} />
          <label className="git-inline-label">
            {t('左栏', 'Left')}
            <select value={sourceLang} disabled={translating} onChange={e => editDraft({ sourceLang: e.target.value })}>
              <option value="zh-CN">{t('简体中文', 'Simplified Chinese')}</option>
              <option value="en-US">English</option>
              <option value="ja-JP">日本語</option>
              <option value="de-DE">Deutsch</option>
              <option value="fr-FR">Français</option>
            </select>
          </label>
          <span className="bilingual-arrow">⇄</span>
          <label className="git-inline-label">
            {t('右栏（主导出稿）', 'Right (Primary)')}
            <select value={targetLang} disabled={translating} onChange={e => editDraft({ targetLang: e.target.value })}>
              <option value="en-US">{t('学术英文', 'Academic English')}</option>
              <option value="zh-CN">{t('学术中文', 'Academic Chinese')}</option>
              <option value="ja-JP">日本語</option>
              <option value="de-DE">Deutsch</option>
              <option value="fr-FR">Français</option>
            </select>
          </label>
          <label className="git-inline-label">
            {t('语体', 'Style')}
            <select value={journalStyle} disabled={translating} onChange={e => editDraft({ journalStyle: e.target.value as typeof journalStyle })}>
              <option value="nature">Nature / npj</option>
              <option value="nejm">NEJM / Lancet</option>
              <option value="clinical">{t('临床报告', 'Clinical')}</option>
            </select>
          </label>
          <label className="bilingual-autosync" title={t('修改左栏正文后自动 1:1 翻译同步至右栏', 'Automatically sync Left → Right in 1:1 format after editing')}>
            <input type="checkbox" checked={guided && Boolean(bilingual?.autoSync)} disabled={!guided || translating || !canTranslate} onChange={e => editDraft({ autoSync: e.target.checked })} />
            {t('编辑左栏自动同步', 'Auto-sync Left → Right')}
          </label>
          <small className="bilingual-status-hint" role="status">
            {translating ? t('正在 1:1 同构翻译…', 'Syncing 1:1 mirror…')
              : !canTranslate ? t('连接模型后即可双向 1:1 翻译', 'Connect a model for 1:1 sync')
                : translationFailed ? t('同步未成功，两侧现有正文已完整保留', 'Sync failed; both panes are preserved')
                  : bilingual?.needsSync ? t('两侧有新修改，可点击右侧按钮 1:1 对齐', 'Edits pending 1:1 sync')
                    : bilingual?.lastSyncedAt
                      ? t(`左右栏已 1:1 同格式对齐 (${formatCompactTime(bilingual.lastSyncedAt, lang)})`, `1:1 mirror in sync (${formatCompactTime(bilingual.lastSyncedAt, lang)})`)
                      : t('两侧均支持同格式富文本与表格直接编辑', 'Both panes support rich text & tables')}
          </small>
          <div className="bilingual-actions">
            <button type="button" className="button compact" disabled={translating || !!syncingId || !canTranslate || conflict} onClick={() => void runBilingualSync('target_to_source')}>
              {t('右栏 → 左栏', 'Right → Left')}
            </button>
            <button type="button" className="button primary compact" disabled={translating || !!syncingId || !canTranslate || conflict || !sourceDraft.trim()} onClick={() => void runBilingualSync('source_to_target')}>
              {translating ? <LoaderCircle size={13} className="spin" /> : <Languages size={13} />}
              {t('左栏 → 右栏', 'Left → Right')}
            </button>
          </div>
        </div>
      )}

      <div className={'paper-stage ' + (bilingualOpen ? 'bilingual-split-stage' : '')}>
        {bilingualOpen && (
          <div
            className={'paper-sheet bilingual-mirror-sheet ' + (hasTable ? 'has-table ' : '') + (activePane === 'companion' ? 'is-focused-pane' : '')}
            aria-label={t('左栏 1:1 对照正文', 'Left 1:1 Bilingual Sheet')}
          >
            <div className="bilingual-sheet-head">
              <strong>{displayLangTitle(sourceLang, t)}</strong>
              <span className="bilingual-sheet-badge">{t('1:1 对照栏', '1:1 Mirror')}</span>
            </div>
            <EditorZoneCanvas
              editor={companionEditor}
              linkedNames={linkedNames}
              layoutDepsKey={`left:${bilingualOpen}:${sourceDraft.length}`}
              tagLabel={autoAnchorTagLabel}
            />
          </div>
        )}

        <div
          className={'paper-sheet ' + (hasTable ? 'has-table ' : '') + (bilingualOpen && activePane === 'primary' ? 'is-focused-pane' : '')}
          aria-label={bilingualOpen ? t('右栏 1:1 主导出正文', 'Right 1:1 Primary Sheet') : undefined}
        >
          {bilingualOpen && (
            <div className="bilingual-sheet-head">
              <strong>{displayLangTitle(targetLang, t)}</strong>
              <span className="bilingual-sheet-badge primary">{t('主导出稿 (.docx / .pptx)', 'Primary Export (.docx / .pptx)')}</span>
            </div>
          )}

          {proseVerifyResult && (
            <aside
              className={'prose-verify-card verdict-' + proseVerifyResult.verdict.toLowerCase()}
              aria-label={t('AI 正文血缘核验报告', 'AI Prose Lineage Verification Report')}
            >
              <div className="prose-verify-head">
                <div className="prose-verify-badges">
                  <span className="prose-verify-verdict">
                    {proseVerifyResult.verdict === 'CONSISTENT' ? <ShieldCheck size={14} /> : <AlertTriangle size={14} />}
                    {proseVerifyResult.verdict === 'CONSISTENT'
                      ? t('血缘核验通过 · 正文与 R 统计真值一致', 'Lineage Verified · Prose matches R ground truth')
                      : proseVerifyResult.verdict === 'MISMATCH_FOUND'
                        ? t('检出自由正文/手写表数值漂移', 'Manual Prose / Table Drift Detected')
                        : proseVerifyResult.verdict === 'STALE_LINEAGE'
                          ? t('关联统计快照待同步', 'Linked Statistical Snapshot Needs Sync')
                          : t('尚未关联 R 统计血缘', 'No Linked R Statistical Lineage')}
                  </span>
                  <span className="prose-verify-mode-pill">
                    {proseVerifyResult.mode === 'llm_plus_lineage'
                      ? t(`LLM + R 血缘结构 (${proseVerifyResult.model || 'LLM'})`, `LLM + R Lineage (${proseVerifyResult.model || 'LLM'})`)
                      : t('确定性 R 血缘数值扫描', 'Deterministic R Lineage Scan')}
                  </span>
                  {proseVerifyResult.privacyProtected && (
                    <span className="prose-verify-mode-pill privacy">
                      {t('PHI 已本机脱敏', 'PHI Screened Locally')}
                    </span>
                  )}
                  {proseVerifyEditedSince && (
                    <span className="prose-verify-mode-pill edited">
                      {t('正文已修改', 'Edited since check')}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="prose-verify-close"
                  aria-label={t('关闭核验卡片', 'Dismiss verification card')}
                  onClick={() => setProseVerifyResult(null)}
                >
                  <X size={14} />
                </button>
              </div>
              <p className="prose-verify-summary">{proseVerifyResult.summary}</p>
              {proseVerifyResult.issues.length > 0 && (
                <ul className="prose-verify-issues">
                  {proseVerifyResult.issues.map((iss, idx) => (
                    <li key={idx} className={'severity-' + iss.severity}>
                      <div className="issue-row-top">
                        <span className={'issue-sev-pill ' + iss.severity}>
                          {iss.severity === 'error'
                            ? t('数值不一致', 'Mismatch')
                            : iss.severity === 'warning'
                              ? t('待核对', 'Warning')
                              : t('提示', 'Info')}
                        </span>
                        {iss.proseQuote && (
                          <span className="issue-quote">
                            <b>{t('正文摘录：', 'Prose: ')}</b>{iss.proseQuote}
                          </span>
                        )}
                      </div>
                      {iss.lineageTruth && (
                        <div className="issue-truth">
                          <b>{t('R 血缘真值：', 'R Lineage Truth: ')}</b>{iss.lineageTruth}
                        </div>
                      )}
                      {iss.suggestion && (
                        <div className="issue-fix">
                          <b>{t('修订建议：', 'Suggestion: ')}</b>{iss.suggestion}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              <small className="prose-verify-export-note">
                {t('注：此核验卡片与下方虚线边界仅在编辑器内显示，导出 Word / Markdown / HTML / PPTX 时自动剔除。', 'Note: This verification card and the dashed zone boundaries below are editor-only and excluded from all exports.')}
              </small>
            </aside>
          )}

          <EditorZoneCanvas
            editor={editor}
            linkedNames={linkedNames}
            layoutDepsKey={`right:${bilingualOpen}:${document.version}`}
            tagLabel={autoAnchorTagLabel}
          />

          {!bilingualOpen && sharedLineageAndReferences}
        </div>

        {bilingualOpen && sharedLineageAndReferences && (
          <div className={'paper-sheet bilingual-shared-lineage ' + (hasTable ? 'has-table' : '')}>
            {sharedLineageAndReferences}
          </div>
        )}
      </div>

      {gitOpen && (
        <GitVersionModal
          scope={scope}
          assetKind="document"
          assetId={document.id}
          assetTitle={document.title}
          onClose={() => setGitOpen(false)}
          onApplied={async () => {
            await onRefresh();
            const g = await api<GitHistoryState>(`${scope}/vcs?kind=document&id=${encodeURIComponent(document.id)}`).catch(e => { console.warn('Document Git info refresh after apply failed', e); return null; });
            if (g) setGitInfo(g);
          }}
          onError={onError}
        />
      )}
      {stale.dialog}
    </div>
  );
}
