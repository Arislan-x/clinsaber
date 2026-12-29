import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Activity, Archive, ArrowUp, Blocks, BookOpen, BrainCircuit, ChartNoAxesCombined, Check, ChevronRight, Clock, Cpu, Database, FileText,
  Flame, FolderOpen, Globe, History, Languages, LoaderCircle, Mail,
  MessageSquare, Moon, PanelLeftClose, Play, Plus, RotateCcw, Settings as SettingsIcon, ShieldAlert, ShieldCheck,
  Sparkles, Square, Sun, Table2, Terminal, Trash2, Wrench, X
} from 'lucide-react';
import { api, ApiError } from './api';
import { desktop, DesktopControls, NativeFiles, useDesktopDraft } from './DesktopControls';
import type { AgentStep, AssetKind, AssetRef, AutonomyMode, Catalog, CatalogItem, ChatMessage, ChatSession, McpBridgeStatus, ProjectSummary, Settings, View, WorkspaceState } from './types';
import { SettingsDialog, SimpleForm, type SettingsTab } from './WorkspaceControls';
import Workspace from './Workspace';
import MarkdownView from './MarkdownView';
import { FigureReviewModal, GuidedNextStepBanner, ProjectFolderDialog, SkillPluginForgeModal, StationMailModal } from './StationModals';
import {
  beginDrag,
  dragTarget,
  isNodeDrag,
  takeDrag,
  menuIcons,
  useContextMenu,
  InlineEditableTitle,
  InlineRenameInput,
  useSlowDoubleClickRename,
  type DragNode
} from './Interactions';
import {
  catalogTagLabel,
  formatCompactTime,
  formatDirectoryTime,
  formatFullTimestamp,
  formatTimeTooltip,
  formatUpdatedLabel,
  useI18n
} from './i18n';
import PaneResizeHandle, { paneIds } from './PaneResizeHandle';
import { ClinSaberMark, ClinSaberPandaCompanion, ClinSaberPandaIcon } from './BrandMarks';

const defaultView = () => {
  const v = new URLSearchParams(location.search).get('view') || (desktop && localStorage.getItem('clinsaber-view'));
  return ['data', 'literature', 'analysis', 'document', 'browser', 'tools'].includes(v || '') ? (v as View) : 'data';
};

function updateLocation(project: string, session: string | null, view: View) {
  const url = new URL(location.href);
  if (project) url.searchParams.set('project', project); else url.searchParams.delete('project');
  if (session) url.searchParams.set('session', session); else url.searchParams.delete('session');
  url.searchParams.set('view', view);
  window.history.replaceState(null, '', url);
  if (desktop) {
    localStorage.setItem('clinsaber-view', view);
    localStorage.setItem('clinsaber-session:' + project, session || '');
  }
}

function formatComposerModel(settings: Settings | null, fallback: string): { primary: string; secondary: string } {
  if (!settings?.model) return { primary: fallback, secondary: '' };
  const raw = settings.model.trim();
  const effortMap: Record<string, string> = { xhigh: 'Max', high: 'High', medium: 'Med', low: 'Fast' };
  const effort = effortMap[(settings.reasoningEffort || '').toLowerCase()] || '';
  if (/^gpt-6\.2-sol$/i.test(raw)) return { primary: '6.2 Sol', secondary: effort || 'Max' };
  const flashMatch = raw.match(/^(.+?)-(Flash|Max|Plus|Pro|Mini)$/i);
  if (flashMatch) return { primary: flashMatch[1], secondary: effort || flashMatch[2] };
  return { primary: raw.replace(/^gpt-/i, ''), secondary: effort };
}

const figureReviewSkillId = 'builtin:statistical-figure-review';

export default function App() {
  const { lang, t, toggleLang } = useI18n();
  const languageAction = t('切换到英文 (English)', 'Switch to Chinese (中文)');
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    const saved = localStorage.getItem('clinsaber-theme') || localStorage.getItem('medagi-theme');
    return saved === 'dark' ? 'dark' : 'light';
  });
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [assetJump, setAssetJump] = useState<CatalogItem | null>(null);
  const [editNode, setEditNode] = useState<{ mode: 'rename' | 'archive' | 'move'; node: DragNode } | null>(null);
  const menu = useContextMenu();
  const sidebarRenamer = useSlowDoubleClickRename();
  const [projectId, setProjectId] = useState(() => new URLSearchParams(location.search).get('project') || localStorage.getItem('clinsaber-project') || localStorage.getItem('medagi-project') || 'followup');
  const [sessionId, setSessionId] = useState<string | null>(() => new URLSearchParams(location.search).get('session') ||
    (desktop && localStorage.getItem('clinsaber-session:' + projectId)) || null);
  const [view, setView] = useState<View>(defaultView);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [liveSteps, setLiveSteps] = useState<AgentStep[]>([]);
  const [liveStream, setLiveStream] = useState<{ thinking: string; text: string }>({ thinking: '', text: '' });
  const [liveMcp, setLiveMcp] = useState<McpBridgeStatus | null>(null);
  const [cpNotes, setCpNotes] = useState<Record<string, string>>({});
  const [resolvingCp, setResolvingCp] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [draftRefs, setDraftRefs] = useState<Record<string, AssetRef[]>>({});
  useDesktopDraft(Object.values(drafts).some(d => !!d.trim()));
  const [dropActive, setDropActive] = useState(false);
  const [toast, setToast] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyTab, setHistoryTab] = useState<'audit' | 'feedback' | 'sparks'>('audit');
  const [composerMenu, setComposerMenu] = useState<'skills' | 'permissions' | 'model' | null>(null);
  const [newSkillOpen, setNewSkillOpen] = useState(false);
  const [figureReviewOpen, setFigureReviewOpen] = useState(false);
  const [forgeOpen, setForgeOpen] = useState(false);
  const [mailOpen, setMailOpen] = useState(false);
  const [form, setForm] = useState<'new' | { archive: ProjectSummary } | null>(null);
  const archiveTarget = form && form !== 'new' ? form.archive : null;
  const [updatingArchive, setUpdatingArchive] = useState(false);
  const [relocateProject, setRelocateProject] = useState<ProjectSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const [pending, setPending] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try { return localStorage.getItem('clinsaber-sidebar-collapsed') === '1'; } catch { return false; }
  });
  const [drawer, setDrawer] = useState(false);

  function toggleSidebarCollapsed(next?: boolean) {
    setSidebarCollapsed(prev => {
      const val = next ?? !prev;
      try { localStorage.setItem('clinsaber-sidebar-collapsed', val ? '1' : '0'); } catch { /* ignore */ }
      return val;
    });
  }
  const [analysisJump, setAnalysisJump] = useState<string | null>(null);
  const [selectedAnalysisId, setSelectedAnalysisId] = useState<string | null>(null);

  const active = useRef({ projectId, sessionId });
  const stateRequest = useRef(0), chatRequest = useRef(0), projectRequest = useRef(0), catalogRequest = useRef(0);
  const chatEnd = useRef<HTMLDivElement>(null);
  const composerWrapRef = useRef<HTMLDivElement>(null);
  const scope = '/workspace/' + projectId;
  const draftKey = projectId + ':' + (sessionId || 'new');
  const prompt = drafts[draftKey] || '';
  const activeRefs = draftRefs[draftKey] || [];
  const error = useCallback((message: string) => setToast(message), []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('clinsaber-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (!composerMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (composerWrapRef.current && !composerWrapRef.current.contains(e.target as Node)) {
        setComposerMenu(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setComposerMenu(null);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [composerMenu]);

  const reloadProjects = useCallback(async () => {
    const token = ++projectRequest.current;
    const result = await api<ProjectSummary[]>('/projects');
    if (token === projectRequest.current) setProjects(result);
    return result;
  }, []);

  const reloadCatalog = useCallback(async () => {
    const token = ++catalogRequest.current;
    const result = await api<Catalog>('/catalog');
    if (token === catalogRequest.current) setCatalog(result);
  }, []);

  const reloadState = useCallback(async (id = active.current.projectId) => {
    if (active.current.projectId !== id) return;
    const token = ++stateRequest.current;
    if (!id) return;
    try {
      const current = await api<WorkspaceState>('/workspace/' + id + '/state');
      if (token === stateRequest.current && active.current.projectId === id) {
        setState(current);
        setSettings(current.settings);
        if (current.mcp) setLiveMcp(current.mcp);
        if (!current.agent.running) {
          setLiveSteps([]);
          setLiveStream({ thinking: '', text: '' });
        }
      }
    } catch (e) {
      if (token === stateRequest.current && active.current.projectId === id && !(e instanceof ApiError && e.status === 404)) {
        error((e as Error).message);
      }
    }
  }, [error]);

  const reloadChat = useCallback(async (id = active.current.projectId, sid = active.current.sessionId) => {
    const token = ++chatRequest.current;
    if (!sid || !id) return;
    try {
      const result = await api<ChatMessage[]>('/workspace/' + id + '/sessions/' + sid);
      if (token === chatRequest.current && active.current.projectId === id && active.current.sessionId === sid) setChat(result);
    } catch (e) {
      if (token === chatRequest.current && active.current.sessionId === sid) error((e as Error).message);
    }
  }, [error]);

  function enter(project: ProjectSummary | null, target?: string | null, item?: CatalogItem) {
    const id = project?.id || '';
    const sid = target !== undefined ? target : project?.sessions[0]?.session_id || null;
    const nextView = item?.area || view;
    if (id === projectId && item) { setAssetJump({ ...item }); changeView(item.area); return; }
    if (id === projectId && sid === sessionId) { setDrawer(false); return; }
    active.current = { projectId: id, sessionId: sid };
    if (id !== projectId) setState(null);
    setChat([]); setLiveSteps([]); setLiveStream({ thinking: '', text: '' });
    setProjectId(id); setSessionId(sid); setView(nextView); setAnalysisJump(null); setAssetJump(item || null); setDrawer(false); setCollapsed(false);
    localStorage.setItem('clinsaber-project', id);
    updateLocation(id, sid, nextView);
  }

  function openProject(id: string, item?: CatalogItem) {
    const p = projects?.find(p => p.id === id && !p.deletedAt);
    if (p) enter(p, undefined, item);
  }

  function selectSession(id: string) {
    if (active.current.sessionId !== id) {
      active.current.sessionId = id;
      setChat([]);
      setSessionId(id);
      updateLocation(projectId, id, view);
    }
    setCollapsed(false); setDrawer(false);
  }

  function changeView(next: View) { setView(next); updateLocation(projectId, sessionId, next); }

  useEffect(() => {
    void reloadProjects().catch(e => error(e.message));
    void reloadCatalog().catch(e => error(e.message));
    void api<Settings>('/settings').then(setSettings).catch(e => console.warn('Settings preload failed', e));
  }, [reloadProjects, reloadCatalog, error]);

  useEffect(() => {
    if (!projects) return;
    const project = projects.find(p => p.id === projectId && !p.deletedAt);
    if (!project) {
      if (projectId || projects.some(p => !p.deletedAt)) enter(projects.find(p => !p.deletedAt) || null);
      return;
    }
    if (!sessionId && project.sessions.length) selectSession(project.sessions[0].session_id);
    else if (sessionId && !project.sessions.some(s => s.session_id === sessionId)) {
      active.current.sessionId = null;
      setSessionId(null);
      setChat([]);
    }
  }, [projects, projectId, sessionId]);

  useEffect(() => { if (projectId) void reloadState(projectId); }, [projectId, reloadState]);
  useEffect(() => { if (projectId && sessionId) void reloadChat(projectId, sessionId); }, [projectId, sessionId, reloadChat]);

  useEffect(() => {
    const stream = new EventSource('/api/events');
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        void reloadState();
        void reloadProjects().catch(e => console.warn('Project list live refresh failed', e));
        void reloadCatalog().catch(e => console.warn('Catalog live refresh failed', e));
      }, 110);
    };
    stream.addEventListener('change', refresh);
    stream.addEventListener('chat', e => {
      if (JSON.parse(e.data).session_id === active.current.sessionId) void reloadChat();
      refresh();
    });
    stream.addEventListener('agent_step', e => {
      try {
        const step = JSON.parse(e.data) as AgentStep & { sessionId?: string | null };
        if (step.sessionId && step.sessionId === active.current.sessionId) {
          setLiveSteps(prev => {
            const idx = prev.findIndex(s => s.id === step.id);
            if (idx >= 0) return prev.map((item, i) => i === idx ? step : item);
            return [...prev, step];
          });
        }
      } catch (e) { console.warn('Malformed agent_step event ignored', e); }
    });
    stream.addEventListener('mcp_status', e => {
      try {
        const pkt = JSON.parse(e.data) as McpBridgeStatus;
        setLiveMcp(pkt);
        window.dispatchEvent(new CustomEvent('clinsaber:mcp-status', { detail: pkt }));
      } catch (err) { console.warn('Malformed mcp_status event ignored', err); }
    });
    stream.addEventListener('agent_stream', e => {
      try {
        const pkt = JSON.parse(e.data) as { sessionId?: string; thinking?: string; text?: string; done?: boolean };
        if (!pkt.sessionId || pkt.sessionId === active.current.sessionId) {
          if (pkt.done) setLiveStream({ thinking: '', text: '' });
          else setLiveStream({ thinking: pkt.thinking || '', text: pkt.text || '' });
        }
      } catch (e) { console.warn('Malformed agent_stream event ignored', e); }
    });
    stream.addEventListener('bilingual_stream', e => {
      try {
        window.dispatchEvent(new CustomEvent('clinsaber:bilingual-stream', { detail: JSON.parse(e.data) }));
      } catch (err) { console.warn('Malformed bilingual_stream event ignored', err); }
    });
    stream.addEventListener('local_mt_deploy', e => {
      try {
        window.dispatchEvent(new CustomEvent('clinsaber:local-mt-deploy', { detail: JSON.parse(e.data) }));
      } catch (err) { console.warn('Malformed local_mt_deploy event ignored', err); }
    });
    return () => { clearTimeout(timer); stream.close(); };
  }, [reloadState, reloadChat, reloadProjects, reloadCatalog]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(''), 7000);
    return () => clearTimeout(timer);
  }, [toast]);

  useEffect(() => { chatEnd.current?.scrollIntoView({ block: 'nearest' }); }, [chat, liveSteps, liveStream.text]);

  async function createSession() {
    if (creating || !projectId) return null;
    setCreating(true);
    try {
      const s = await api<ChatSession>(scope + '/sessions', 'POST');
      await reloadProjects();
      if (active.current.projectId === projectId) selectSession(s.session_id);
      return s.session_id;
    } catch (e) { error((e as Error).message); return null; }
    finally { setCreating(false); }
  }

  async function refreshWorkspace() { await Promise.all([reloadState(), reloadCatalog()]); }

  async function assetAction(value: { action: string; [key: string]: unknown }) {
    const result = await api<{ id?: string; name?: string; title?: string }>('/catalog/action', 'POST', value);
    const [, allProjects] = await Promise.all([refreshWorkspace(), reloadProjects()]);
    if (value.action === 'duplicate' && result) {
      const dupLabel = result.name || result.title;
      if (dupLabel) {
        setToast(t(`已创建副本「${dupLabel}」`, `Created duplicate “${dupLabel}”`));
      }
      if (value.kind === 'project' && result.id) {
        const nextProj = allProjects.find(p => p.id === result.id && !p.deletedAt);
        if (nextProj) enter(nextProj);
      }
    }
    return result;
  }

  function quote(node: DragNode) {
    if (node.kind === 'project' || node.kind === 'session') return;
    if (node.kind === 'message') {
      const text = String(node.text || '').split('\n').map(s => '> ' + s).join('\n');
      if (text) setDrafts(d => ({ ...d, [draftKey]: d[draftKey] ? d[draftKey] + '\n' + text : text }));
      return;
    }
    const targetKey = projectId + ':' + (active.current.sessionId || sessionId || 'new');
    const ref: AssetRef = {
      id: node.id,
      assetId: node.assetId || node.id,
      name: node.name,
      kind: node.kind,
      ...(node.area ? { area: node.area } : {}),
      ...(node.tag ? { tag: node.tag } : {})
    };
    setDraftRefs(prev => {
      const list = prev[targetKey] || [];
      const dedupKey = `${ref.kind}:${ref.assetId || ref.id}`;
      if (list.some(x => `${x.kind}:${x.assetId || x.id}` === dedupKey)) return prev;
      return { ...prev, [targetKey]: [...list, ref] };
    });
  }

  function removeDraftRef(index: number) {
    setDraftRefs(prev => {
      const list = prev[draftKey] || [];
      return { ...prev, [draftKey]: list.filter((_, i) => i !== index) };
    });
  }

  function resolveRefArea(ref: AssetRef): View {
    if (ref.area) return ref.area;
    if (ref.kind === 'table' || ref.kind === 'source') return 'data';
    if (ref.kind === 'paper' || ref.kind === 'shared-paper') return 'literature';
    if (ref.kind === 'analysis') return 'analysis';
    if (ref.kind === 'document' || ref.kind === 'file') return 'document';
    if (ref.kind === 'bookmark') return 'browser';
    if (ref.kind === 'tool') return 'tools';
    return view;
  }

  function jumpToRef(ref: AssetRef) {
    const targetArea = resolveRefArea(ref);
    const targetId = ref.assetId || ref.id;
    if (ref.kind === 'analysis') {
      setAnalysisJump(targetId);
      changeView('analysis');
      return;
    }
    const jumpKind = (ref.kind === 'shared-paper' ? 'paper' : ref.kind) as AssetKind;
    setAssetJump({
      id: ref.id,
      assetId: targetId,
      name: ref.name,
      kind: jumpKind,
      projectId,
      area: targetArea,
      folderId: null,
      tag: ref.tag
    });
    changeView(targetArea);
  }

  function renderRefChip(ref: AssetRef, key: string, onRemove?: () => void) {
    const Icon = ref.kind === 'table' ? Table2
      : ref.kind === 'source' ? Database
      : ref.kind === 'paper' || ref.kind === 'shared-paper' ? BookOpen
      : ref.kind === 'analysis' ? ChartNoAxesCombined
      : ref.kind === 'bookmark' ? Globe
      : ref.kind === 'tool' ? Blocks
      : ref.kind === 'folder' ? FolderOpen
      : FileText;
    const extMatch = ref.name.match(/\.(pptx|ppt|docx|doc|md|html|htm|pdf|txt|xlsx|csv)$/i);
    const badge = ref.kind === 'file'
      ? (catalogTagLabel(ref.tag, t) || (extMatch ? extMatch[1].toUpperCase() : t('文件', 'File')))
      : ref.kind === 'table' ? t('数据表', 'Table')
      : ref.kind === 'source' ? t('数据源', 'DB')
      : ref.kind === 'paper' || ref.kind === 'shared-paper' ? t('文献', 'Paper')
      : ref.kind === 'analysis' ? t('统计', 'Stat')
      : ref.kind === 'document' ? (extMatch ? extMatch[1].toUpperCase() : t('文稿', 'Doc'))
      : ref.kind === 'bookmark' ? t('网页', 'Web')
      : ref.kind === 'tool' ? t('工具', 'Tool')
      : t('目录', 'Dir');
    return (
      <span key={key} className="asset-ref-chip" title={`${badge} · ${ref.name}`}>
        <button
          type="button"
          className="asset-ref-main"
          onPointerDown={e => e.stopPropagation()}
          onClick={() => jumpToRef(ref)}
        >
          <Icon size={13} className="asset-ref-icon" />
          <span className="asset-ref-badge">{badge}</span>
          <span className="asset-ref-name">{ref.name}</span>
        </button>
        {onRemove && (
          <button
            type="button"
            className="asset-ref-remove"
            aria-label={t('移除内部引用 ', 'Remove reference ') + ref.name}
            title={t('移除此引用', 'Remove reference')}
            onPointerDown={e => e.stopPropagation()}
            onClick={onRemove}
          >
            <X size={11} strokeWidth={2.2} />
          </button>
        )}
      </span>
    );
  }

  async function changeProjectArchive(p: ProjectSummary, archive: boolean) {
    setUpdatingArchive(true);
    try {
      if (archive) await api('/catalog/action', 'POST', { action: 'archive', kind: 'project', id: p.id });
      else await api('/projects/' + p.id + '/restore', 'POST');
      setForm(null);
      await Promise.all([reloadProjects(), reloadCatalog()]);
      setToast(archive ? t(`已归档项目「${p.name}」`, `Archived project “${p.name}”`)
        : t(`已恢复项目「${p.name}」`, `Restored project “${p.name}”`));
    } catch (e) { error((e as Error).message); }
    finally { setUpdatingArchive(false); }
  }

  function projectOptions(p: ProjectSummary) {
    return [
      { label: t('新建会话', 'New session'), icon: <Plus size={14} />, run: () => void api<ChatSession>('/workspace/' + p.id + '/sessions', 'POST').then(async s => { const all = await reloadProjects(); const proj = all.find(x => x.id === p.id); if (proj) enter(proj, s.session_id); }).catch(e => error(e.message)) },
      { label: t('更改项目文件夹位置…', 'Change project folder…'), icon: <FolderOpen size={14} />, run: () => setRelocateProject(p) },
      { label: t('创建项目副本', 'Duplicate project'), icon: menuIcons.duplicate, run: () => void assetAction({ action: 'duplicate', kind: 'project', id: p.id }).catch(e => error(e.message)) },
      { label: t('重命名项目', 'Rename project'), icon: menuIcons.rename, run: () => sidebarRenamer.start('project:' + p.id) },
      { label: t('归档项目', 'Archive project'), icon: <Archive size={14} />, run: () => setForm({ archive: p }) }
    ];
  }

  function sessionOptions(s: ChatSession, inline = false) {
    const node: DragNode = { kind: 'session', id: s.session_id, name: s.title, projectId: s.project_id };
    return [
      {
        label: t('重命名会话', 'Rename session'),
        icon: menuIcons.rename,
        run: () => (inline || (s.project_id === projectId && window.innerWidth > 980))
          ? sidebarRenamer.start('session:' + s.session_id)
          : setEditNode({ mode: 'rename', node })
      },
      { label: t('移动到项目…', 'Move to project…'), icon: menuIcons.move, run: () => setEditNode({ mode: 'move', node }) },
      { label: t('移除会话', 'Remove session'), icon: menuIcons.remove, danger: true, run: () => setEditNode({ mode: 'archive', node }) }
    ];
  }

  async function submit(mode: 'send' | 'example' | 'checkpoint-demo' = 'send') {
    const hasPayload = Boolean(prompt.trim() || activeRefs.length);
    if (pending || (mode === 'send' && (!hasPayload || !settings?.configured || state?.agent.running))) return;
    setPending(mode === 'example' ? t('运行示例研究流程…', 'Running the example research flow…') : mode === 'checkpoint-demo' ? t('生成核验检查点…', 'Generating a verification checkpoint…') : t('执行研究任务…', 'Running the research task…'));
    const sent = prompt.trim();
    const sentRefs = [...activeRefs];
    const sourceDraftKey = draftKey;
    try {
      const sid = sessionId || await createSession();
      if (!sid) return;
      if (mode === 'send') {
        const nextKey = projectId + ':' + sid;
        setDrafts(d => ({ ...d, [sourceDraftKey]: '', [nextKey]: '' }));
        setDraftRefs(r => ({ ...r, [sourceDraftKey]: [], [nextKey]: [] }));
        setLiveSteps([]);
        setLiveStream({ thinking: '', text: '' });
      }
      const result = await api<{ analysisId?: string }>(
        scope + '/sessions/' + sid + '/' + mode,
        'POST',
        mode === 'send' ? { text: sent, ...(sentRefs.length ? { refs: sentRefs } : {}) } : {}
      );
      if (active.current.projectId === projectId && active.current.sessionId === sid) {
        if (result.analysisId) {
          setAnalysisJump(result.analysisId);
          setView('analysis');
          updateLocation(projectId, sid, 'analysis');
        }
        await Promise.all([reloadState(projectId), reloadChat(projectId, sid), reloadProjects()]);
      }
    } catch (e) {
      if (mode === 'send') {
        setDrafts(d => ({ ...d, [sourceDraftKey]: d[sourceDraftKey] || sent }));
        if (sentRefs.length) setDraftRefs(r => ({ ...r, [sourceDraftKey]: r[sourceDraftKey]?.length ? r[sourceDraftKey] : sentRefs }));
      }
      error((e as Error).message);
    } finally { setPending(''); }
  }

  async function stopRunningTask() {
    const sid = sessionId || state?.agent.activeSessionId;
    if (!sid) return;
    try {
      await api(`${scope}/sessions/${sid}/stop`, 'POST', {});
      await reloadState();
    } catch (e) {
      error((e as Error).message);
    }
  }

  async function executeSkill(skillId: string, promptTemplate?: string) {
    if (skillId === figureReviewSkillId) {
      setComposerMenu(null);
      setFigureReviewOpen(true);
      return;
    }
    if (promptTemplate && !skillId.startsWith('builtin:')) {
      setDrafts(d => ({ ...d, [draftKey]: promptTemplate }));
      setComposerMenu(null);
      return;
    }
    if (pending) return;
    setComposerMenu(null);
    setPending(t('正在执行医疗科研 Skill…', 'Running clinical research Skill…'));
    try {
      const sid = sessionId || await createSession();
      const out = await api<{ summary: string; documentId?: string; analysisIds?: string[] }>(
        scope + '/skills/' + encodeURIComponent(skillId) + '/run',
        'POST',
        { sessionId: sid }
      );
      await Promise.all([reloadState(projectId), sid ? reloadChat(projectId, sid) : Promise.resolve(), reloadCatalog(), reloadProjects()]);
      setToast(out.summary);
      if (out.documentId) {
        setAssetJump({ id: out.documentId, assetId: out.documentId, name: t('生成文稿', 'Generated manuscript'), kind: 'document', area: 'document', projectId, folderId: null });
        changeView('document');
      } else if (out.analysisIds?.[0]) {
        setAnalysisJump(out.analysisIds[0]);
        changeView('analysis');
      }
    } catch (e) { error((e as Error).message); }
    finally { setPending(''); }
  }

  function openSettings(nextTab: SettingsTab = 'general') {
    setComposerMenu(null);
    setSettingsTab(nextTab);
    setSettingsOpen(true);
  }

  async function quickSwitchReasoningEffort(nextEffort: string) {
    if (!settings) return;
    setComposerMenu(null);
    try {
      const updated = await api<Settings>('/settings', 'POST', {
        baseUrl: settings.baseUrl,
        model: settings.model,
        wireApi: settings.wireApi,
        reasoningEffort: nextEffort,
        requiresApiKey: settings.requiresApiKey,
        storeResponses: settings.storeResponses,
        allowInsecureHttp: settings.allowInsecureHttp
      });
      setSettings(updated);
    } catch (e) {
      error((e as Error).message);
    }
  }

  async function quickSwitchSavedProfile(profileId: string) {
    setComposerMenu(null);
    try {
      const updated = await api<Settings>('/settings', 'POST', { activateProfileId: profileId });
      setSettings(updated);
      setToast(t(`已切换模型至 ${updated.model}`, `Switched model to ${updated.model}`));
    } catch (e) {
      error((e as Error).message);
    }
  }

  async function switchAutonomyMode(nextMode: AutonomyMode) {
    if (!current) return;
    try {
      await api(scope + '/policy', 'PATCH', {
        autonomyMode: nextMode,
        checkpointMode: nextMode === 'copilot'
      });
      await reloadState();
      if (nextMode === 'manual') setCollapsed(true);
      else if (collapsed) setCollapsed(false);
    } catch (e) { error((e as Error).message); }
  }

  async function handleAnchorQuickAction(act: 'clean' | 'verify' | 'sci_package' | 'bilingual') {
    if (!current) return;
    if (act === 'bilingual') { changeView('document'); return; }
    if (act === 'verify') { void executeSkill('builtin:neuro-evidence-audit'); return; }
    if (act === 'sci_package') { void executeSkill('builtin:sci-cohort-package'); return; }
    if (act === 'clean') changeView('data');
  }

  async function handleCheckpointDecision(cpId: string, decision: 'approve' | 'reject') {
    setResolvingCp(cpId);
    try {
      await api(scope + '/checkpoints/' + cpId, 'POST', { decision, reason: cpNotes[cpId] || '' });
      await Promise.all([reloadState(), reloadChat(), reloadCatalog()]);
      if (decision === 'approve' && current?.documents.length) {
        setToast(t('已批准并更新队列条件！可点击右侧「文稿」查看图表与正文溯源预警。', 'Approved and cohort conditions updated. Open Manuscripts to review figure and text lineage warnings.'));
      } else if (decision === 'reject') {
        setToast(t('已驳回该项修改，原因已沉淀至「专家核验与纠偏记录 (Why-Not)」。', 'Change rejected. The reason was saved to the expert verification log (Why-Not).'));
      }
    } catch (e) { error((e as Error).message); }
    finally { setResolvingCp(null); }
  }

  const project = projects?.find(p => p.id === projectId && !p.deletedAt);
  const current = state?.project.id === projectId ? state : null;
  function friendlyError(message: string) { try { const payload = JSON.parse(message); return payload.data?.message || message; } catch { return message; } }

  const pendingCheckpointsCount = current?.checkpoints?.filter(c => c.status === 'pending').length || 0;
  const activeAutonomy: AutonomyMode = current?.policy?.autonomyMode || (current?.policy?.checkpointMode ? 'copilot' : 'guided');
  const mcpStatus = liveMcp || current?.mcp || state?.mcp || null;
  const mcpConnectedCount = mcpStatus?.connectedCount || 0;
  const mcpRunningStep = mcpStatus?.runningStep || null;
  const mcpClientSummary = (mcpStatus?.sessions || []).map(s => s.clientName).join('、');
  const mcpPillStateClass = mcpRunningStep ? 'is-running' : mcpConnectedCount > 0 ? 'is-connected' : 'is-idle';
  const mcpPillLabel = mcpRunningStep
    ? `MCP · ${mcpRunningStep.clientName}: ${mcpRunningStep.label}`
    : mcpConnectedCount === 1
      ? `MCP · ${mcpStatus!.sessions[0].clientName}`
      : mcpConnectedCount > 1
        ? t(`MCP · ${mcpConnectedCount} 已连接`, `MCP · ${mcpConnectedCount} Online`)
        : t('MCP 未连接', 'MCP Idle');
  const mcpPillTooltip = mcpRunningStep
    ? t(
        `外部 MCP 正在执行：${mcpRunningStep.clientName} → ${mcpRunningStep.label}（点击查看连接详情）`,
        `External MCP running: ${mcpRunningStep.clientName} → ${mcpRunningStep.label} (click for connection details)`
      )
    : mcpConnectedCount > 0
      ? t(
          `已连接 ${mcpConnectedCount} 个外部智能体（${mcpClientSummary}）· 点击查看实时调用状态与 MCP 配置`,
          `${mcpConnectedCount} external MCP client(s) connected (${(mcpStatus?.sessions || []).map(s => s.clientName).join(', ')}) · Click for live status & MCP config`
        )
      : t(
          '当前无活跃外部 MCP 客户端连接 · 点击配置 Codex / Antigravity / Claude Code 接入',
          'No active external MCP client connected · Click to configure Codex / Antigravity / Claude Code'
        );
  const externalPendingCheckpoints = (current?.checkpoints || []).filter(
    cp => cp.status === 'pending' && !chat.some(m => m.body.checkpoint?.id === cp.id)
  );
  const mcpProjectSteps = (mcpStatus?.recentSteps || []).filter(
    s => !projectId || s.projectId === '__active__' || s.projectId === projectId
  );

  return (
    <div className={'app multi-project' + (collapsed ? ' chat-collapsed' : '') + (sidebarCollapsed ? ' sidebar-collapsed' : '')} data-view={view}>
      <aside className="sidebar project-sidebar" id={paneIds.projects} aria-hidden={sidebarCollapsed || undefined}>
        <div className="sidebar-brand-row" title={t('ClinSaber · AI 原生临床科研工作站', 'ClinSaber · Clinician Research Studio')}>
          <span className="mini-logo brand-hex-logo" aria-hidden="true"><ClinSaberMark size={39} /></span>
          <div className="sidebar-brand-copy">
            <strong>ClinSaber</strong>
            <small>{t('AI 原生临床科研工作站', 'Clinician Research Studio')}</small>
          </div>
          <button
            type="button"
            className="icon-button sidebar-collapse-btn"
            aria-expanded={!sidebarCollapsed}
            aria-controls={paneIds.projects}
            aria-label={t('收起项目侧栏', 'Collapse Projects sidebar')}
            title={t('收起项目与会话侧栏', 'Collapse Projects & Sessions sidebar')}
            onClick={() => toggleSidebarCollapsed(true)}
          >
            <PanelLeftClose size={16} />
          </button>
        </div>
        <button className="icon-button compact-projects" aria-label={t('项目与会话', 'Projects & Sessions')} onClick={() => setDrawer(!drawer)}><FolderOpen size={20} /></button>
        <nav className={'project-navigation ' + (drawer ? 'open' : '')} aria-label={t('项目与会话', 'Projects & Sessions')} onContextMenu={e => menu.open(e, [{ label: t('新建项目', 'New Project'), icon: <Plus size={14} />, run: () => setForm('new') }])}>
          <div className="project-nav-title">
            <span className="project-nav-title-text">{t('项目与会话', 'Projects & Sessions')}</span>
            <button className="icon-button" aria-label={t('新建项目', 'New Project')} title={t('新建项目', 'New Project')} onClick={() => setForm('new')}><Plus size={16} /></button>
          </div>
          <ul className="project-tree">
            {projects?.filter(p => !p.deletedAt).map(p => (
              <li key={p.id}>
                <div
                  className={'project-tree-row ' + (p.id === projectId ? 'active-project' : '')}
                  onContextMenu={e => menu.open(e, projectOptions(p))}
                  data-clinsaber-drop=""
                  onDragOver={e => dragTarget(e)}
                  onDrop={e => {
                    e.preventDefault();
                    const node = takeDrag(e);
                    if (node?.kind === 'project' && node.id !== p.id) void assetAction({ action: 'reorder', kind: 'project', id: node.id, beforeId: p.id }).catch(err => error(err.message));
                    if (node?.kind === 'session' && node.projectId !== p.id) void assetAction({ action: 'move', kind: 'session', id: node.id, projectId: node.projectId, targetProjectId: p.id }).catch(err => error(err.message));
                  }}
                >
                    {sidebarRenamer.isEditing('project:' + p.id) ? (
                      <div className="project-toggle is-renaming-row">
                        <FolderOpen size={15} />
                        <InlineRenameInput
                          value={p.name}
                          className="tree-rename-input"
                          ariaLabel={t('重命名项目 ', 'Rename project ') + p.name}
                          preserveExtension={false}
                          onCommit={next => assetAction({ action: 'rename', kind: 'project', id: p.id, name: next }).catch(err => error(err.message))}
                          onCancel={sidebarRenamer.stop}
                        />
                      </div>
                    ) : (
                      <button
                        className="project-toggle"
                        aria-current={p.id === projectId ? 'true' : undefined}
                        title={[p.name, p.projectDir ? `${t('项目目录', 'Folder')}: ${p.projectDir}` : '', formatTimeTooltip({ updated: p.updated }, lang)].filter(Boolean).join('\n')}
                        data-clinsaber-drag=""
                        onPointerDown={e => beginDrag(e, { kind: 'project', id: p.id, name: p.name, projectId: p.id })}
                        onKeyDown={e => sidebarRenamer.handleRowKeyDown(e, 'project:' + p.id, true)}
                        onClick={e => {
                          if (sidebarRenamer.handleRowClick(e, 'project:' + p.id)) return;
                          if (p.id === projectId) setDrawer(false);
                          else enter(p);
                        }}
                      >
                        <FolderOpen size={15} />
                        <span data-rename-label="">{p.name}</span>
                        {p.updated && p.id !== projectId && (
                          <time className="sidebar-row-time" dateTime={p.updated}>{formatDirectoryTime(p.updated)}</time>
                        )}
                      </button>
                    )}
                    {p.id === projectId && <button className="icon-button project-add" aria-label={t('新建会话', 'New Session')} title={t('新建会话', 'New Session')} disabled={creating} onClick={() => void createSession()}><Plus size={15} /></button>}
                  </div>
                  {p.id === projectId && (
                    <ul className="project-conversations">
                      {p.sessions.map(s => (
                        <li key={s.session_id}>
                          {sidebarRenamer.isEditing('session:' + s.session_id) ? (
                            <div className="project-session is-renaming-row" aria-current={s.session_id === sessionId ? 'true' : undefined}>
                              <MessageSquare size={14} />
                              <InlineRenameInput
                                value={s.title}
                                className="tree-rename-input"
                                ariaLabel={t('重命名会话 ', 'Rename session ') + s.title}
                                preserveExtension={false}
                                onCommit={next => assetAction({ action: 'rename', kind: 'session', id: s.session_id, projectId: p.id, name: next }).catch(err => error(err.message))}
                                onCancel={sidebarRenamer.stop}
                              />
                            </div>
                          ) : (
                            <button
                              className="project-session"
                              aria-current={s.session_id === sessionId ? 'true' : undefined}
                              title={[s.title, formatTimeTooltip({ updated: s.updated, created: s.created }, lang)].filter(Boolean).join('\n')}
                              data-clinsaber-drag=""
                              onPointerDown={e => beginDrag(e, { kind: 'session', id: s.session_id, name: s.title, projectId: p.id })}
                              onKeyDown={e => sidebarRenamer.handleRowKeyDown(e, 'session:' + s.session_id, true)}
                              onContextMenu={e => menu.open(e, sessionOptions(s, true))}
                              onClick={e => {
                                if (sidebarRenamer.handleRowClick(e, 'session:' + s.session_id)) return;
                                selectSession(s.session_id);
                              }}
                            >
                              <MessageSquare size={14} />
                              <span data-rename-label="">{s.title}</span>
                              {(s.updated || s.created) && (
                                <time className="sidebar-row-time" dateTime={s.updated || s.created}>
                                  {formatDirectoryTime(s.updated || s.created)}
                                </time>
                              )}
                            </button>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
              </li>
            ))}
            <li
              className="project-drop-end"
              data-clinsaber-drop=""
              onDragOver={e => dragTarget(e)}
              onDrop={e => {
                e.preventDefault();
                const node = takeDrag(e);
                if (node?.kind === 'project') void assetAction({ action: 'reorder', kind: 'project', id: node.id, beforeId: '__end__' }).catch(err => error(err.message));
              }}
            />
          </ul>
          {projects?.some(p => p.deletedAt) && (
            <details className="deleted-projects">
              <summary>{t('已归档项目', 'Archived projects')}</summary>
              {projects.filter(p => p.deletedAt).map(p => (
                <button key={p.id} disabled={updatingArchive} aria-label={t('恢复项目 ', 'Restore project ') + p.name} title={t('恢复项目 ', 'Restore project ') + p.name} onClick={() => void changeProjectArchive(p, false)}>
                  <RotateCcw size={13} /><span>{p.name}</span>
                </button>
              ))}
            </details>
          )}
        </nav>
        <div className="sidebar-footer-bar">
          <button
            type="button"
            className="sidebar-settings-trigger"
            aria-label={t('设置', 'Settings')}
            title={t('设置（通用外观、语言、基座模型与隐私护栏）', 'Settings (General, Theme, Language, Models & Privacy)')}
            onClick={() => openSettings('general')}
          >
            <SettingsIcon size={16} className="sidebar-settings-gear" />
            <span className="sidebar-settings-label">{t('设置', 'Settings')}</span>
          </button>
        </div>
      </aside>
      {!sidebarCollapsed && (
        <PaneResizeHandle
          key={`projects-${current?.project.id ?? ''}`}
          pane="projects"
          label={t('调整项目侧栏宽度', 'Resize Projects sidebar')}
        />
      )}

      <header className="topbar" data-desktop={desktop?.platform}>
        <div className="breadcrumbs">
          {sidebarCollapsed && (
            <button
              type="button"
              className="reopen-pane-pill reopen-projects-pill"
              aria-expanded={false}
              aria-controls={paneIds.projects}
              title={t('展开项目与会话侧栏（含全局设置）', 'Expand Projects & Sessions sidebar (and Settings)')}
              onClick={() => toggleSidebarCollapsed(false)}
            >
              <ClinSaberMark size={18} />
              <span>{t('项目', 'Projects')}</span>
              <ChevronRight size={13} className="reopen-pill-chevron" />
            </button>
          )}
          {collapsed && (
            <button
              type="button"
              className="reopen-pane-pill reopen-agent-pill"
              aria-expanded={false}
              aria-controls={paneIds.agent}
              title={t('展开研究智能体对话面板 (Copilot)', 'Expand Research Agent Copilot')}
              onClick={() => setCollapsed(false)}
            >
              <ClinSaberPandaIcon size={17} />
              <span>Copilot</span>
              {pendingCheckpointsCount > 0 && <small className="reopen-pill-badge">{pendingCheckpointsCount}</small>}
              <ChevronRight size={13} className="reopen-pill-chevron" />
            </button>
          )}
          {project && (
            <>
              <InlineEditableTitle
                tag="strong"
                className="active-project-crumb"
                inputClassName="crumb-rename-input"
                value={project.name}
                hint={t('慢速双击可重命名项目', 'Slow double-click to rename project')}
                preserveExtension={false}
                onRename={next => assetAction({ action: 'rename', kind: 'project', id: project.id, name: next }).catch(err => error(err.message))}
              />
              {(current?.project.updated || project.updated) && (
                <time
                  className="crumb-timestamp"
                  dateTime={current?.project.updated || project.updated}
                  title={formatTimeTooltip({ updated: current?.project.updated || project.updated }, lang) || undefined}
                >
                  <Clock size={11} />
                  <span>{formatUpdatedLabel(current?.project.updated || project.updated, lang)}</span>
                </time>
              )}
            </>
          )}
        </div>
        <div className="topbar-right">
          <button
            type="button"
            className={'mcp-status-pill ' + mcpPillStateClass}
            title={mcpPillTooltip}
            aria-label={mcpPillTooltip}
            onClick={() => openSettings('agents')}
          >
            {mcpRunningStep ? (
              <LoaderCircle size={12} className="spin mcp-pill-icon" aria-hidden="true" />
            ) : (
              <span className="mcp-pill-dot" aria-hidden="true" />
            )}
            <span className="mcp-pill-text">{mcpPillLabel}</span>
          </button>
          {current && (
            <button type="button" className="button compact station-action-btn" title={t('站内发送多格式研究包或导出 .eml（内置 PHI 隐私门神）', 'Send research package via SMTP or export .eml (with PHI privacy gate)')} onClick={() => setMailOpen(true)}>
              <Mail size={13} />{t('站内发信', 'Deliver')}
            </button>
          )}
          <button
            type="button"
            className="icon-button"
            title={theme === 'dark' ? t('切换到浅色主题', 'Switch to Light theme') : t('切换到深色主题', 'Switch to Dark theme')}
            aria-label={theme === 'dark' ? t('切换到浅色主题', 'Switch to Light theme') : t('切换到深色主题', 'Switch to Dark theme')}
            onClick={() => setTheme(prev => (prev === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? <Sun size={16} aria-hidden="true" /> : <Moon size={16} aria-hidden="true" />}
          </button>
          <button type="button" className="icon-button" title={languageAction} aria-label={languageAction} onClick={toggleLang}>
            <Languages size={16} aria-hidden="true" />
          </button>
          {current && (
            <button className="icon-button history-btn" title={t('审计轨迹与 Why-Not 记录', 'Audit Trail & Why-Not Logs')} aria-label={t('修改记录', 'Audit Trail')} onClick={() => setHistoryOpen(true)}>
              <History size={16} />
              {(current.feedbackLogs?.length || 0) > 0 && <small className="badge-dot">{current.feedbackLogs.length}</small>}
            </button>
          )}
          {desktop && <DesktopControls theme={theme} clients={mcpConnectedCount} />}
          {desktop && projects && catalog && <NativeFiles catalog={catalog} open={openProject} />}
        </div>
      </header>

      <section
        className="agent-pane"
        id={paneIds.agent}
        data-clinsaber-drop=""
        onDragOver={e => {
          if (!isNodeDrag(e)) return;
          dragTarget(e, true);
          setDropActive(true);
        }}
        onDragLeave={() => setDropActive(false)}
        onDrop={e => {
          setDropActive(false);
          const node = takeDrag(e);
          if (node && project && node.kind !== 'project' && node.kind !== 'session') {
            e.preventDefault();
            quote(node);
          }
        }}
        onContextMenu={e => {
          if (project) menu.open(e, [
            { label: t('新建会话', 'New Session'), icon: <Plus size={14} />, run: () => void createSession() },
            ...(project.sessions.find(s => s.session_id === sessionId) ? sessionOptions(project.sessions.find(s => s.session_id === sessionId)!) : [])
          ]);
        }}
      >
        <div className="agent-heading">
          <div className="agent-heading-title">
            <Activity size={15} />
            <strong>{t('研究智能体', 'Research Agent')}</strong>
            {pendingCheckpointsCount > 0 && <span className="count-dot">{pendingCheckpointsCount} {t('待核验', 'pending')}</span>}
          </div>
          <div className="agent-heading-actions">
            <button className="icon-button" title={t('新建对话', 'New Chat')} aria-label={t('新建对话', 'New Chat')} disabled={!project || creating} onClick={() => void createSession()}><Plus size={16} /></button>
            <button className="icon-button collapse-agent" title={collapsed ? t('展开智能体面板', 'Expand Agent') : t('收起智能体面板', 'Collapse Agent')} aria-label={collapsed ? t('展开助手', 'Expand Agent') : t('收起助手', 'Collapse Agent')} onClick={() => setCollapsed(!collapsed)}><PanelLeftClose size={16} /></button>
          </div>
        </div>

        <div className="conversation">
          <div className="message-list">
            {(current?.researchSparks || [])
              .filter(sp => sp.status === 'awakened_resonated' && !sp.dismissedBanner)
              .map(sp => (
                <div key={sp.id} className="spark-awaken-card" role="status">
                  <div className="spark-awaken-head">
                    <Sparkles size={14} />
                    <strong>{t('灵感 × 数据唤醒', 'Spark × Data Awakened')}</strong>
                    <span className="spark-n-pill">
                      N: {sp.baselineN} → {sp.currentN}
                    </span>
                    <button
                      type="button"
                      className="icon-button spark-dismiss"
                      aria-label={t('已知悉', 'Dismiss')}
                      onClick={() => void api(`${scope}/sparks/${sp.id}/dismiss`, 'POST', {}).then(() => reloadState()).catch(e => error(e.message))}
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <p>{t(sp.awakeningNotice || sp.hypothesis, sp.awakeningNoticeEn || sp.awakeningNotice || sp.hypothesis)}</p>
                  <div className="spark-awaken-actions">
                    <button
                      type="button"
                      className="text-button"
                      onClick={() => { setHistoryTab('sparks'); setHistoryOpen(true); }}
                    >
                      {t('查看线索账本 →', 'Inspect Spark Ledger →')}
                    </button>
                  </div>
                </div>
              ))}
            {chat.map(m => {
              const displayText = m.role === 'error' ? friendlyError(m.body.text) : m.body.text;
              const node: DragNode = { kind: 'message', id: m.id, name: t('会话消息', 'Message'), text: displayText };
              const liveCp = m.body.checkpoint ? (current?.checkpoints?.find(c => c.id === m.body.checkpoint!.id) || m.body.checkpoint) : null;
              const cpStatus = liveCp?.status || m.body.checkpoint?.status;

              return (
                <div
                  key={m.id}
                  className={'message ' + m.role}
                  data-clinsaber-drag=""
                  onPointerDown={e => beginDrag(e, node)}
                  onContextMenu={e => menu.open(e, [
                    { label: t('引用消息', 'Quote'), icon: menuIcons.quote, run: () => quote(node) },
                    { label: t('复制消息', 'Copy'), icon: menuIcons.quote, run: () => void navigator.clipboard.writeText(node.text || '').catch(err => error(err.message)) }
                  ])}
                >
                  <div className="message-label">
                    {m.role === 'user' ? t('研究者', 'Researcher') : m.role === 'error' ? t('未完成', 'Error') : 'ClinSaber'}
                    <span title={formatFullTimestamp(m.created) || undefined}>{formatCompactTime(m.created, lang)}</span>
                  </div>
                  {m.body.demo && <div className="demo-tag">{t('本地确定性演练 · 真实读写数据库与 R', 'Local Deterministic Run · Real DB & R Execution')}</div>}

                  {m.body.thinking && (
                    <details className="step-trace thinking-trace">
                      <summary><BrainCircuit size={12} /> {t('推理路径', 'Reasoning Trace')}</summary>
                      <div className="thinking-pre">{m.body.thinking}</div>
                    </details>
                  )}

                  {m.body.steps && m.body.steps.length > 0 && (
                    <details className="step-trace">
                      <summary>{t(`工具执行轨迹 (${m.body.steps.length} 步)`, `Tool Trace (${m.body.steps.length} steps)`)}</summary>
                      <ul>
                        {m.body.steps.map(s => (
                          <li key={s.id} className={s.status}>
                            <b>{s.label}</b>
                            {s.detail && <small> · {s.detail}</small>}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}

                  {m.body.refs && m.body.refs.length > 0 && (
                    <div className="chat-refs-row" aria-label={t('引用的工作区资产', 'Referenced workspace assets')}>
                      {m.body.refs.map((ref, idx) => renderRefChip(ref, `${ref.kind}:${ref.assetId || ref.id}:${idx}`))}
                    </div>
                  )}

                  {m.body.checkpoint ? (
                    <div className={'checkpoint-card ' + (cpStatus || 'pending')}>
                      <div className="checkpoint-card-head">
                        <ShieldAlert size={15} />
                        <strong>{m.body.checkpoint.title}</strong>
                        <span className={'cp-badge ' + cpStatus}>
                          {cpStatus === 'approved' ? t('✓ 已批准', '✓ Approved') : cpStatus === 'rejected' ? t('✕ 已驳回', '✕ Rejected') : t('待核验', 'Pending')}
                        </span>
                      </div>
                      <p>{m.body.checkpoint.summary}</p>
                      {cpStatus === 'pending' ? (
                        <div className="checkpoint-controls" onPointerDown={e => e.stopPropagation()}>
                          <input
                            placeholder={t('核验批注 / 驳回原因 (沉淀 Why-Not)…', 'Review note or rejection rationale (Why-Not)…')}
                            value={cpNotes[m.body.checkpoint.id] || ''}
                            onChange={e => setCpNotes(prev => ({ ...prev, [m.body.checkpoint!.id]: e.target.value }))}
                          />
                          <div className="checkpoint-btns">
                            <button
                              className="button primary compact"
                              disabled={resolvingCp === m.body.checkpoint.id}
                              onClick={() => void handleCheckpointDecision(m.body.checkpoint!.id, 'approve')}
                            >
                              <Check size={13} />{t('批准执行', 'Approve')}
                            </button>
                            <button
                              className="button compact danger-outline"
                              disabled={resolvingCp === m.body.checkpoint.id}
                              onClick={() => void handleCheckpointDecision(m.body.checkpoint!.id, 'reject')}
                            >
                              <X size={13} />{t('驳回并记 Why-Not', 'Reject (Why-Not)')}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="checkpoint-resolved-footer">
                          {(m.body.checkpoint.reason || (liveCp && 'decisionNote' in liveCp && liveCp.decisionNote)) && (
                            <small>{t('批注：', 'Note: ')}{m.body.checkpoint.reason || ('decisionNote' in liveCp! ? liveCp.decisionNote : '')}</small>
                          )}
                          {cpStatus === 'approved' && current?.documents.length ? (
                            <button className="text-button" onClick={() => changeView('document')}>{t('前往文稿核对溯源 →', 'Verify in Manuscript →')}</button>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ) : m.role === 'assistant' ? (
                    <MarkdownView text={displayText} />
                  ) : displayText ? (
                    <div className="message-text">{displayText}</div>
                  ) : null}
                </div>
              );
            })}

            {!chat.length && current?.tables.length ? (
              <div className="welcome-demos">
                <p className="welcome-hint">{t('可全流程自动串联六库，也可按需单点执行任意环节：', 'Run end-to-end across all 6 libraries, or invoke any single step:')}</p>
                <div className="modular-quick-grid">
                  <button type="button" className="modular-chip" onClick={() => { changeView('literature'); setDrafts(d => ({ ...d, [draftKey]: t('检索与当前项目相关的最新 PubMed 权威指南与高分文献，提炼显式证据主张并关联至文献库。', 'Search PubMed guidelines & key studies for this project, extract explicit evidence claims, and link them to Literature.') })); }}>
                    <BookOpen size={13} /><span>{t('文献检索与引文', 'Literature & Cite')}</span>
                  </button>
                  <button type="button" className="modular-chip" onClick={() => changeView('document')}>
                    <Languages size={13} /><span>{t('双语同构写稿', 'Bilingual Studio')}</span>
                  </button>
                </div>
                <button className="button full demo-flow-btn" disabled={!!pending} onClick={() => void submit('example')}>
                  <Play size={13} /><span>{t('本地演练：R 基线统计 → 血缘沉淀 → 写入文稿', 'Demo: R Baseline Stats → Lineage → Manuscript')}</span>
                </button>
                <button className="button full demo-flow-btn" disabled={!!pending} onClick={() => void submit('checkpoint-demo')}>
                  <ShieldCheck size={13} /><span>{t('本地演练：纳排变更 → Checkpoint 审批 → 自动重算', 'Demo: Criteria Change → Checkpoint → Auto-Recompute')}</span>
                </button>
              </div>
            ) : null}

            {externalPendingCheckpoints.map(cp => (
              <div key={cp.id} className="checkpoint-card pending mcp-checkpoint-card" role="region" aria-label={cp.title}>
                <div className="checkpoint-card-head">
                  <ShieldAlert size={15} />
                  <strong>{cp.title}</strong>
                  <span className="cp-badge pending">{t('MCP 待核验', 'MCP Pending')}</span>
                </div>
                <p>{cp.summary}</p>
                <div className="checkpoint-controls" onPointerDown={e => e.stopPropagation()}>
                  <input
                    placeholder={t('核验批注 / 驳回原因 (沉淀 Why-Not)…', 'Review note or rejection rationale (Why-Not)…')}
                    value={cpNotes[cp.id] || ''}
                    onChange={e => setCpNotes(prev => ({ ...prev, [cp.id]: e.target.value }))}
                  />
                  <div className="checkpoint-btns">
                    <button
                      type="button"
                      className="button primary compact"
                      disabled={resolvingCp === cp.id}
                      onClick={() => void handleCheckpointDecision(cp.id, 'approve')}
                    >
                      <Check size={13} />{t('批准执行', 'Approve')}
                    </button>
                    <button
                      type="button"
                      className="button compact danger-outline"
                      disabled={resolvingCp === cp.id}
                      onClick={() => void handleCheckpointDecision(cp.id, 'reject')}
                    >
                      <X size={13} />{t('驳回并记 Why-Not', 'Reject (Why-Not)')}
                    </button>
                  </div>
                </div>
              </div>
            ))}

            {mcpRunningStep ? (
              <div className="live-agent-box mcp-live-box" role="status" aria-live="polite">
                <div className="agent-working">
                  <LoaderCircle size={14} className="spin" />
                  <span>
                    {t(
                      `外部 MCP（${mcpRunningStep.clientName}）正在执行：${mcpRunningStep.label}`,
                      `External MCP (${mcpRunningStep.clientName}) running: ${mcpRunningStep.label}`
                    )}
                  </span>
                </div>
                {mcpProjectSteps.length > 0 && (
                  <ul className="live-steps">
                    {mcpProjectSteps.map(s => (
                      <li key={s.id} className={s.status}>
                        <span className="step-dot" />
                        <span>{s.clientName} · {s.label}</span>
                        {s.detail && <small>{s.detail}</small>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : mcpProjectSteps.length > 0 ? (
              <details className="step-trace mcp-step-trace">
                <summary>
                  <Terminal size={12} />{' '}
                  {t(
                    `外部 MCP 最近调用轨迹 (${mcpProjectSteps.length} 步)`,
                    `Recent External MCP Trace (${mcpProjectSteps.length} steps)`
                  )}
                </summary>
                <ul>
                  {mcpProjectSteps.map(s => (
                    <li key={s.id} className={s.status}>
                      <b>{s.clientName} · {s.label}</b>
                      {s.detail && <small> · {s.detail}</small>}
                    </li>
                  ))}
                </ul>
              </details>
            ) : null}

            {(pending || current?.agent.running) && (
              <div className="live-agent-box">
                <div className="agent-working">
                  <LoaderCircle size={14} className="spin" />
                  <span>{pending || t('实时流式执行中…', 'Streaming execution…')}</span>
                  {current?.agent.running && (
                    <button type="button" className="button compact danger-outline" style={{ marginLeft: 'auto' }} onClick={() => void stopRunningTask()}>
                      <Square size={11} />{t('中止', 'Stop')}
                    </button>
                  )}
                </div>
                {liveStream.thinking && (
                  <details className="step-trace thinking-trace" open>
                    <summary><BrainCircuit size={12} /> {t('实时思考流', 'Live Thinking')}</summary>
                    <div className="thinking-pre">{liveStream.thinking}</div>
                  </details>
                )}
                {liveSteps.length > 0 && (
                  <ul className="live-steps">
                    {liveSteps.map(s => (
                      <li key={s.id} className={s.status}>
                        <span className="step-dot" />
                        <span>{s.label}</span>
                        {s.detail && <small>{s.detail}</small>}
                      </li>
                    ))}
                  </ul>
                )}
                {liveStream.text && (
                  <div className="streaming-markdown-preview">
                    <MarkdownView text={liveStream.text} />
                  </div>
                )}
              </div>
            )}
            <div ref={chatEnd} />
          </div>
        </div>

        <div className="composer-area" ref={composerWrapRef}>
          {composerMenu === 'skills' && current && (
            <div className="composer-popover skills-popover" role="menu" aria-label={t('医疗科研 Skill 菜单', 'Research Skills Menu')}>
              <div className="popover-section-label">
                <span>{t('医疗科研 Skill', 'Research Skills')}</span>
                <small>{current.skills?.length || 0}</small>
              </div>
              <div className="popover-scroll-list">
                {(current.skills || []).map(sk => (
                  <div className="popover-skill-row" key={sk.id}>
                    <button
                      type="button"
                      className="popover-skill-main"
                      disabled={!!pending || (sk.id === figureReviewSkillId
                        ? !current.analyses.some(analysis => analysis.status === 'complete')
                        : !current.tables.length)}
                      onClick={() => void executeSkill(sk.id, sk.promptTemplate && !sk.rCode ? sk.promptTemplate : undefined)}
                    >
                      <Sparkles size={14} className="popover-row-icon" />
                      <span className="popover-row-body">
                        <strong>{t(sk.name, sk.nameEn || sk.name)}</strong>
                        <small>{t(sk.description, sk.descriptionEn || sk.description)}</small>
                      </span>
                      <span className="popover-tag">{t(sk.category, sk.categoryEn || sk.category)}</span>
                    </button>
                    {!sk.builtin && (
                      <button
                        type="button"
                        className="icon-button popover-row-del"
                        title={t('移除自定义 Skill', 'Delete Skill')}
                        onClick={e => {
                          e.stopPropagation();
                          void api(scope + '/skills/' + encodeURIComponent(sk.id), 'DELETE').then(() => reloadState()).catch(err => error(err.message));
                        }}
                      >
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              <div className="popover-divider" />
              <button
                type="button"
                className="popover-action-item"
                onClick={() => { setComposerMenu(null); setForgeOpen(true); }}
              >
                <Flame size={14} />
                <span>{t('AI 锻造专属 Skill / 插件…', 'AI Forge Skill / Plugin…')}</span>
              </button>
              <button
                type="button"
                className="popover-action-item"
                onClick={() => { setComposerMenu(null); setNewSkillOpen(true); }}
              >
                <Plus size={14} />
                <span>{t('手动新建 Skill…', 'Create Skill Manually…')}</span>
              </button>
            </div>
          )}

          {composerMenu === 'permissions' && current && (
            <div className="composer-popover permissions-popover" role="menu" aria-label={t('执行权限与协同模式', 'Permissions & Collaboration Mode')}>
              <div className="popover-section-label">
                <span>{t('执行权限与协同模式', 'Agent Permissions')}</span>
              </div>
              <button
                type="button"
                className={'popover-perm-item ' + (activeAutonomy === 'guided' ? 'selected' : '')}
                onClick={() => { setComposerMenu(null); void switchAutonomyMode('guided'); }}
              >
                <ShieldAlert size={16} className="perm-tone amber" />
                <span className="popover-row-body">
                  <strong>{t('引导自动', 'Full Guided Auto')}</strong>
                  <small>{t('自动执行工具并主动沉淀中间表与 Git', 'Auto-execute & precipitate tables with Git')}</small>
                </span>
                {activeAutonomy === 'guided' && <Check size={15} className="perm-check" />}
              </button>
              <button
                type="button"
                className={'popover-perm-item ' + (activeAutonomy === 'copilot' ? 'selected' : '')}
                onClick={() => { setComposerMenu(null); void switchAutonomyMode('copilot'); }}
              >
                <ShieldCheck size={16} className="perm-tone green" />
                <span className="popover-row-body">
                  <strong>{t('写前核验', 'Ask at Checkpoints')}</strong>
                  <small>{t('改表或改稿前生成核验卡，医生审批后执行', 'Pause writes for clinician approval & Why-Not')}</small>
                </span>
                {activeAutonomy === 'copilot' && <Check size={15} className="perm-check" />}
              </button>
              <button
                type="button"
                className={'popover-perm-item ' + (activeAutonomy === 'manual' ? 'selected' : '')}
                onClick={() => { setComposerMenu(null); void switchAutonomyMode('manual'); }}
              >
                <Wrench size={15} className="perm-tone slate" />
                <span className="popover-row-body">
                  <strong>{t('纯手动台', 'Manual Workstation')}</strong>
                  <small>{t('收起对话，零 AI 纯手动操作六大库', 'Collapse agent for distraction-free manual work')}</small>
                </span>
                {activeAutonomy === 'manual' && <Check size={15} className="perm-check" />}
              </button>
            </div>
          )}

          {composerMenu === 'model' && settings && (
            <div className="composer-popover model-popover" role="menu" aria-label={t('模型与推理强度切换', 'Model & Reasoning Effort')}>
              {(settings.profiles?.filter(p => p.configured).length || 0) > 1 && (
                <>
                  <div className="popover-section-label">
                    <span>{t('已保存模型切换', 'Saved Models')}</span>
                    <small>{settings.profiles!.filter(p => p.configured).length}</small>
                  </div>
                  <div className="popover-scroll-list">
                    {settings.profiles!.filter(p => p.configured).map(prof => {
                      const host = (() => { try { return new URL(prof.baseUrl).host; } catch { return prof.baseUrl; } })();
                      return (
                        <button
                          key={prof.id}
                          type="button"
                          className={'popover-perm-item ' + (prof.active ? 'selected' : '')}
                          onClick={() => void quickSwitchSavedProfile(prof.id)}
                        >
                          <Cpu size={15} className="perm-tone green" />
                          <span className="popover-row-body">
                            <strong>{prof.model}</strong>
                            <small>{host} · {prof.wireApi === 'responses' ? 'Responses' : 'Chat'}</small>
                          </span>
                          {prof.active && <Check size={15} className="perm-check" />}
                        </button>
                      );
                    })}
                  </div>
                  <div className="popover-divider" />
                </>
              )}
              <div className="popover-section-label">
                <span>{t('当前模型推理强度', 'Reasoning Effort')}</span>
                <small>{settings.model}</small>
              </div>
              {[
                ['low', 'Fast', t('极速响应 · 适合检索、翻译与轻量问答', 'Fast responses for lookups & quick edits')],
                ['medium', 'Medium', t('均衡推理 · 适合常规清洗与图表生成', 'Balanced reasoning for cohort workflows')],
                ['high', 'High', t('深度推理 · 适合复杂统计建模与证据核验', 'Deep reasoning for biostatistics & verification')],
                ['xhigh', 'Max', t('极限推演 · 适合多步跨库攻坚与代码锻造', 'Maximum effort for multi-step synthesis')]
              ].map(([val, tag, desc]) => (
                <button
                  key={val}
                  type="button"
                  className={'popover-perm-item ' + ((settings.reasoningEffort || 'default') === val ? 'selected' : '')}
                  onClick={() => void quickSwitchReasoningEffort(val)}
                >
                  <Cpu size={15} className="perm-tone green" />
                  <span className="popover-row-body">
                    <strong>{tag}</strong>
                    <small>{desc}</small>
                  </span>
                  {(settings.reasoningEffort || 'default') === val && <Check size={15} className="perm-check" />}
                </button>
              ))}
              <div className="popover-divider" />
              <button
                type="button"
                className="popover-action-item"
                onClick={() => openSettings('model')}
              >
                <SettingsIcon size={14} />
                <span>{t('在设置中更换模型或 API 网关…', 'Change model or API endpoint in Settings…')}</span>
              </button>
            </div>
          )}

          <div
            className={'composer codex-pill-composer' + (dropActive ? ' drop-hover' : '')}
          >
            {activeRefs.length > 0 && (
              <div className="composer-refs-tray" aria-label={t('已引用的工作区内部资产', 'Referenced workspace assets')}>
                {activeRefs.map((ref, idx) => renderRefChip(ref, `${ref.kind}:${ref.assetId || ref.id}:${idx}`, () => removeDraftRef(idx)))}
              </div>
            )}
            <textarea
              aria-label={t('交给研究助手的任务', 'Task for Research Agent')}
              value={prompt}
              disabled={!project}
              onChange={e => setDrafts(d => ({ ...d, [draftKey]: e.target.value }))}
              onDrop={e => { if (isNodeDrag(e)) e.preventDefault(); }}
              placeholder={activeRefs.length > 0 ? t('补充针对所引用资产的分析指令（或直接发送）…', 'Ask about the referenced assets (or press Enter)…') : t('和 ClinSaber 一起工作', 'Work with ClinSaber')}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit('send'); } }}
            />
            <div className="composer-footer">
              <div className="composer-tools-left">
                <button
                  type="button"
                  className={'composer-icon-btn ' + (composerMenu === 'skills' ? 'active' : '')}
                  disabled={!current}
                  aria-label={t('医疗科研 Skill 与 AI 锻造', 'Skills & AI Forge')}
                  title={t('调用或锻造医疗科研 Skill', 'Skills & AI Forge')}
                  onClick={() => setComposerMenu(prev => prev === 'skills' ? null : 'skills')}
                >
                  <Plus size={19} strokeWidth={1.85} />
                </button>
                <button
                  type="button"
                  className={
                    'composer-icon-btn perm-btn ' +
                    (activeAutonomy === 'guided' ? 'amber ' : activeAutonomy === 'copilot' ? 'green ' : 'slate ') +
                    (composerMenu === 'permissions' ? 'active' : '')
                  }
                  disabled={!current}
                  aria-label={t('执行权限与协同模式', 'Permissions & Collaboration Mode')}
                  title={
                    activeAutonomy === 'guided'
                      ? t('当前权限：引导自动（点击切换）', 'Mode: Guided Auto (click to switch)')
                      : activeAutonomy === 'copilot'
                        ? t('当前权限：写前核验（点击切换）', 'Mode: Ask at Checkpoints (click to switch)')
                        : t('当前权限：纯手动（点击切换）', 'Mode: Manual (click to switch)')
                  }
                  onClick={() => setComposerMenu(prev => prev === 'permissions' ? null : 'permissions')}
                >
                  {activeAutonomy === 'copilot' ? (
                    <ShieldCheck size={18} strokeWidth={1.85} />
                  ) : activeAutonomy === 'manual' ? (
                    <Wrench size={16} strokeWidth={1.85} />
                  ) : (
                    <ShieldAlert size={18} strokeWidth={1.85} />
                  )}
                </button>
              </div>
              <div className="composer-tools-right">
                {(() => {
                  const m = formatComposerModel(settings, t('选择模型', 'Select Model'));
                  return (
                    <button
                      type="button"
                      className={'composer-model-btn ' + (composerMenu === 'model' ? 'active' : '')}
                      disabled={!settings}
                      title={t('切换推理强度或更换模型', 'Switch reasoning effort or model')}
                      onClick={() => {
                        if (!settings?.configured) openSettings('model');
                        else setComposerMenu(prev => prev === 'model' ? null : 'model');
                      }}
                    >
                      {settings?.connectionStatus !== 'connected' && <span className="status-dot amber" />}
                      <span className="composer-model-primary">{m.primary}</span>
                      {m.secondary && <span className="composer-model-secondary">{m.secondary}</span>}
                    </button>
                  );
                })()}
                {current?.agent.running ? (
                  <button
                    type="button"
                    className="composer-send-circle running"
                    aria-label={t('中止执行', 'Stop')}
                    title={t('中止执行', 'Stop')}
                    onClick={() => void stopRunningTask()}
                  >
                    <Square size={11} fill="currentColor" />
                  </button>
                ) : (
                  <button
                    type="button"
                    className="composer-send-circle"
                    aria-label={t('执行任务', 'Send')}
                    title={t('执行任务', 'Send')}
                    disabled={!project || !settings?.configured || (!prompt.trim() && !activeRefs.length) || !!pending}
                    onClick={() => void submit('send')}
                  >
                    <ArrowUp size={17} strokeWidth={2.1} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      </section>
      {!collapsed && (
        <PaneResizeHandle
          key={`agent-${current?.project.id ?? ''}`}
          pane="agent"
          label={t('调整研究智能体宽度', 'Resize research agent pane')}
        />
      )}

      {current ? (
        <div className="workspace-stage-shell">
          <GuidedNextStepBanner
            state={current}
            autonomyMode={activeAutonomy}
            busy={!!pending || current.agent.running}
            onQuickAction={act => void handleAnchorQuickAction(act)}
          />
          <Workspace
            key={projectId}
            state={current}
            projects={projects}
            scope={scope}
            view={view}
            onView={changeView}
            onRefresh={refreshWorkspace}
            onError={error}
            analysisJump={analysisJump}
            onAnalysisSelected={setSelectedAnalysisId}
            catalog={catalog}
            menu={menu.open}
            onProject={openProject}
            onRelocateProject={pid => {
              const found = projects?.find(x => x.id === pid);
              if (found) setRelocateProject(found);
            }}
            assetJump={assetJump}
            onAction={assetAction}
            onQuote={quote}
          />
        </div>
      ) : (
        <main className="work-pane" id="workspace-canvas">
          <div className="empty-state">
            <ClinSaberPandaCompanion animated={!projects || !!project} className="panda-loading-mark" />
            {projects && !project ? (
              <button className="button primary" onClick={() => setForm('new')}><Plus size={16} />{t('新建项目', 'New project')}</button>
            ) : (
              <p>{t('正在打开本地临床科研工作区…', 'Opening local clinical research workspace…')}</p>
            )}
          </div>
        </main>
      )}

      {menu.element}

      {figureReviewOpen && current && (
        <FigureReviewModal
          key={projectId}
          analyses={current.analyses}
          selectedId={selectedAnalysisId}
          onClose={() => setFigureReviewOpen(false)}
          onError={error}
          onRun={async input => {
            const out = await api<{ summary: string; auditTableId: string; analysisIds: string[] }>(
              scope + '/skills/' + encodeURIComponent(figureReviewSkillId) + '/run', 'POST', input
            );
            await refreshWorkspace();
            setToast(out.summary);
            setFigureReviewOpen(false);
            if (input.mode === 'replot') {
              setAnalysisJump(out.analysisIds[0]);
              changeView('analysis');
            } else {
              setAssetJump({ id: out.auditTableId, assetId: out.auditTableId, name: t('图表质控', 'Figure review'),
                kind: 'table', area: 'data', projectId, folderId: null });
              changeView('data');
            }
          }}
        />
      )}

      {forgeOpen && current && (
        <SkillPluginForgeModal
          scope={scope}
          state={current}
          onClose={() => setForgeOpen(false)}
          onForged={async summary => {
            await refreshWorkspace();
            setToast(summary);
          }}
          onError={error}
        />
      )}

      {mailOpen && current && (
        <StationMailModal
          scope={scope}
          state={current}
          onClose={() => setMailOpen(false)}
          onSent={async summary => {
            await reloadState();
            setToast(summary);
          }}
          onError={error}
        />
      )}

      {editNode && editNode.mode !== 'archive' && (
        <SimpleForm
          title={editNode.mode === 'rename' ? t('重命名「' + editNode.node.name + '」', 'Rename “' + editNode.node.name + '”') : t('移动会话', 'Move session')}
          fields={
            editNode.mode === 'rename'
              ? [{ name: 'name', label: t('名称', 'Name'), placeholder: editNode.node.name }]
              : [{ name: 'targetProjectId', label: t('目标项目', 'Target project'), options: (projects || []).filter(p => !p.deletedAt && p.id !== editNode.node.projectId).map(p => [p.id, p.name]) }]
          }
          onClose={() => setEditNode(null)}
          onError={error}
          onSubmit={async b => {
            await assetAction({ action: editNode.mode, kind: editNode.node.kind, id: editNode.node.id, projectId: editNode.node.projectId, ...b });
            setEditNode(null);
          }}
        />
      )}

      {editNode?.mode === 'archive' && (
        <div className="modal-backdrop">
          <section className="modal" role="dialog" aria-label={t('确认移除', 'Confirm removal')}>
            <h2>{t(`移除「${editNode.node.name}」？`, `Remove “${editNode.node.name}”?`)}</h2>
            <div className="modal-actions">
              <button className="button" onClick={() => setEditNode(null)}>{t('取消', 'Cancel')}</button>
              <button className="button danger" onClick={() => void assetAction({ action: 'archive', kind: editNode.node.kind, id: editNode.node.id, projectId: editNode.node.projectId }).then(() => setEditNode(null)).catch(e => error(e.message))}>{t('移除', 'Remove')}</button>
            </div>
          </section>
        </div>
      )}

      {settingsOpen && settings && (
        <SettingsDialog
          settings={settings}
          initialTab={settingsTab}
          scope={scope}
          state={current}
          catalog={catalog}
          onAction={assetAction}
          onClose={() => setSettingsOpen(false)}
          onSaved={() => { void api<Settings>('/settings').then(setSettings); void reloadState(); void reloadCatalog(); }}
          onError={error}
        />
      )}

      {historyOpen && current && (
        <div className="modal-backdrop" onClick={() => setHistoryOpen(false)}>
          <section className="modal history-modal" role="dialog" aria-label={t('修改记录', 'Audit Trail')} onClick={e => e.stopPropagation()}>
            <div className="modal-title">
              <h2>{t('项目审计轨迹与专家核验沉淀', 'Project Audit Trail & Why-Not Logs')}</h2>
              <button className="icon-button" onClick={() => setHistoryOpen(false)} aria-label={t('关闭', 'Close')}><X size={18} /></button>
            </div>
            <div className="history-tabs">
              <button className={historyTab === 'audit' ? 'active' : ''} onClick={() => setHistoryTab('audit')}>{t('资产修改记录', 'Asset History')} ({current.history.length})</button>
              <button className={historyTab === 'feedback' ? 'active' : ''} onClick={() => setHistoryTab('feedback')}>{t('核验与纠偏 Why-Not', 'Checkpoint Why-Not')} ({current.feedbackLogs?.length || 0})</button>
              <button className={historyTab === 'sparks' ? 'active' : ''} onClick={() => setHistoryTab('sparks')}>{t('灵感与数据线索', 'Research Sparks')} ({current.researchSparks?.length || 0})</button>
            </div>
            <div className="history-list">
              {historyTab === 'audit' ? (
                current.history.length ? current.history.map(h => (
                  <div key={h.id}>
                    <span className={'history-actor ' + (h.actor.startsWith('ai') ? 'ai' : '')}>{h.actor.startsWith('ai') ? 'AI' : h.actor === 'system' ? 'S' : 'Dr'}</span>
                    <span>{h.summary}</span>
                    <small title={formatFullTimestamp(h.created) || undefined}>{formatCompactTime(h.created, lang)}</small>
                  </div>
                )) : <p className="quiet-hint">{t('当前项目暂无修改记录。', 'No audit entries yet.')}</p>
              ) : historyTab === 'feedback' ? (
                current.feedbackLogs?.length ? current.feedbackLogs.map(f => (
                  <div key={f.id} className="feedback-row">
                    <span className={'cp-badge ' + f.decision}>{f.decision === 'approved' ? t('批准', 'Approved') : t('驳回', 'Rejected')}</span>
                    <div>
                      <strong>{f.title}</strong>
                      <p>{f.reason}</p>
                      <small title={formatFullTimestamp(f.created) || undefined}>{f.summary} · {formatCompactTime(f.created, lang)}</small>
                    </div>
                  </div>
                )) : <p className="quiet-hint">{t('暂无核验记录；切换至「核验协同」模式并审批 AI 修改后自动沉淀。', 'No Why-Not logs yet. Switch to Co-Pilot mode to review AI mutations.')}</p>
              ) : (
                current.researchSparks?.length ? current.researchSparks.map(sp => (
                  <div key={sp.id} className="feedback-row spark-ledger-row">
                    <span className={'spark-badge ' + sp.status}>
                      {sp.status === 'awakened_resonated'
                        ? t('已唤醒', 'Awakened')
                        : sp.status === 'dormant_accumulating'
                          ? t('积累中', 'Dormant')
                          : t('直觉留痕', 'Why-Not')}
                    </span>
                    <div>
                      <strong>{sp.title}</strong>
                      <p>
                        {sp.status === 'awakened_resonated'
                          ? t(sp.awakeningNotice || sp.hypothesis, sp.awakeningNoticeEn || sp.awakeningNotice || sp.hypothesis)
                          : sp.hypothesis}
                      </p>
                      <small>
                        {sp.baselineN !== undefined
                          ? t(
                              `独立患者 N: ${sp.baselineN} → ${sp.currentN ?? sp.baselineN}（目标 ≥ ${sp.minPatients || 16}） · P: ${sp.baselineP != null ? Number(sp.baselineP).toFixed(4) : '—'} → ${sp.currentP != null ? Number(sp.currentP).toFixed(4) : '—'}`,
                              `Unique Patients N: ${sp.baselineN} → ${sp.currentN ?? sp.baselineN} (target ≥ ${sp.minPatients || 16}) · P: ${sp.baselineP != null ? Number(sp.baselineP).toFixed(4) : '—'} → ${sp.currentP != null ? Number(sp.currentP).toFixed(4) : '—'}`
                            )
                          : t('来源：核验驳回临床直觉', 'Origin: Clinician Why-Not rationale')}
                        {' · '}
                        <span title={formatFullTimestamp(sp.updatedAt || sp.createdAt) || undefined}>
                          {formatCompactTime(sp.updatedAt || sp.createdAt, lang)}
                        </span>
                      </small>
                    </div>
                  </div>
                )) : <p className="quiet-hint">{t('暂无沉睡或已唤醒的灵感线索；当早期小样本探索尚未达显著门槛或记录 Why-Not 直觉时自动静默捕获，并在后续新病例入库时自动复核唤醒。', 'No dormant or awakened sparks yet. Early underpowered exploratory tests and Why-Not hunches are captured silently and re-evaluated automatically as new patient records accumulate.')}</p>
              )}
            </div>
          </section>
        </div>
      )}

      {form === 'new' && (
        <ProjectFolderDialog
          mode="create"
          onError={error}
          onClose={() => setForm(null)}
          onCreated={async result => {
            const updated = await reloadProjects();
            await reloadCatalog();
            enter(updated.find(p => p.id === result.id) || { ...result, sessions: [] });
            setForm(null);
          }}
        />
      )}

      {relocateProject && (
        <ProjectFolderDialog
          mode="relocate"
          targetProject={relocateProject}
          onError={error}
          onClose={() => setRelocateProject(null)}
          onRelocated={async () => {
            await Promise.all([reloadProjects(), reloadCatalog(), reloadState()]);
            setRelocateProject(null);
            setToast(t('已更新项目文件夹位置并完成目录同步', 'Updated project folder location and synced files'));
          }}
        />
      )}

      {newSkillOpen && current && (
        <SimpleForm
          title={t('手动沉淀医疗科研 / 随访 Skill', 'Create a research / follow-up Skill manually')}
          fields={[
            { name: 'name', label: t('Skill 名称', 'Skill name'), placeholder: t('例如：IDH突变亚组多因素生存复核', 'e.g., Multivariable survival review of the IDH-mutant subgroup') },
            { name: 'category', label: t('专科场景分类', 'Category'), options: [['科研统计', t('科研统计', 'Biostatistics')], ['整合核验', t('整合核验', 'Evidence Audit')], ['临床随访', t('临床随访', 'Follow-up')], ['文书质控', t('文书质控', 'Manuscript QC')]] },
            { name: 'description', label: t('适用场景说明', 'When to use it'), placeholder: t('简要描述该工作流解决的临床或科研任务', 'Briefly describe the clinical or research task this workflow solves') },
            { name: 'promptTemplate', label: t('研究助手任务指令模板（可选）', 'Assistant prompt template (optional)'), placeholder: t('点击该 Skill 时自动填入对话指令…', 'Filled into the chat box when this Skill is clicked…'), optional: true },
            { name: 'rCode', label: t('固化 R 统计代码（可选，填写后点击直接跑 R）', 'Saved R code (optional; runs directly when the Skill is clicked)'), placeholder: 'summary <- data.frame(N=nrow(d)); write.csv(summary,"summary.csv",row.names=FALSE)', optional: true }
          ]}
          onError={error}
          onClose={() => setNewSkillOpen(false)}
          onSubmit={async b => {
            await api(scope + '/skills', 'POST', { ...b, global: true });
            await reloadState();
            setNewSkillOpen(false);
            setComposerMenu('skills');
            setToast(t('已沉淀为可复用医疗 Skill！', 'Saved as reusable Medical Skill!'));
          }}
        />
      )}

      {archiveTarget && (
        <div className="modal-backdrop">
          <section className="modal" role="dialog" aria-label={t('归档项目', 'Archive project')}>
            <div className="modal-title">
              <h2>{t(`归档项目「${archiveTarget.name}」？`, `Archive project “${archiveTarget.name}”?`)}</h2>
              <button className="icon-button" disabled={updatingArchive} onClick={() => setForm(null)} aria-label={t('关闭', 'Close')}><X size={18} /></button>
            </div>
            <p>{t('归档会保留项目文件、数据和会话。你可以随时从左侧栏底部的「已归档项目」恢复。', 'Archiving keeps all project files, data and conversations. Restore the project anytime from Archived projects at the bottom of the sidebar.')}</p>
            {current?.agent.running && <p role="status">{t('请等待当前任务结束后再归档。', 'Wait for the current task to finish before archiving.')}</p>}
            <div className="modal-actions">
              <button className="button" disabled={updatingArchive} onClick={() => setForm(null)}>{t('取消', 'Cancel')}</button>
              <button className="button primary" disabled={updatingArchive || current?.agent.running} onClick={() => void changeProjectArchive(archiveTarget, true)}>{t('确认归档', 'Confirm archive')}</button>
            </div>
          </section>
        </div>
      )}

      {toast && (
        <div className="toast" role="status">
          <span>{toast}</span>
          <button aria-label={t('关闭提示', 'Dismiss notice')} onClick={() => setToast('')}><X size={15} /></button>
        </div>
      )}
    </div>
  );
}
