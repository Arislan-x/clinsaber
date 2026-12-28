import { useEffect, useState, type DragEvent, type MouseEvent } from 'react';
import { Blocks, BookOpen, ChartNoAxesCombined, ChevronDown, ChevronRight, Database, File, FileArchive, FileCode2, FileSpreadsheet, FileText, Folder, FolderOpen, FolderPlus, Globe, Image as ImageIcon, Layers, List, Lock, PanelLeftClose, Plus, Presentation, ShieldCheck, Table2, Unlock } from 'lucide-react';
import { api } from './api';
import type { AssetFolder, AssetTimeMeta, Catalog, CatalogGroup, CatalogItem, Source, View } from './types';
import {
  beginDrag,
  dragTarget,
  takeDrag,
  menuIcons,
  InlineRenameInput,
  useSlowDoubleClickRename,
  type DragNode,
  type MenuAction,
  type MenuOp
} from './Interactions';
import { SimpleForm } from './WorkspaceControls';
import { catalogTagLabel, formatDirectoryTime, formatTimeTooltip, toolDisplayName, useI18n } from './i18n';
import { paneIds } from './PaneResizeHandle';

export type DirectoryPick = { kind: 'source' | 'sources' | 'paper' | 'papers' | 'folder' | 'table' | 'analysis' | 'document' | 'file' | 'bookmark' | 'tool' | 'overview' | 'all'; id?: string };
const kindIcons = { table: Table2, paper: BookOpen, analysis: ChartNoAxesCombined, document: FileText, file: FileText, bookmark: Globe, tool: Blocks };
function fileFormatIcon(tagOrFormat?: string) {
  const fmt = String(tagOrFormat || '').toLowerCase();
  if (fmt === 'pptx' || fmt === 'ppt') return Presentation;
  if (['xlsx', 'xls', 'csv', 'tsv'].includes(fmt)) return FileSpreadsheet;
  if (['zip', '7z', 'rar', 'tar', 'gz'].includes(fmt)) return FileArchive;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'tif', 'tiff'].includes(fmt)) return ImageIcon;
  if (['html', 'htm', 'md', 'json', 'r', 'rmd', 'qmd', 'py', 'sql', 'yml', 'yaml', 'xml', 'bib', 'ris', 'tex', 'js', 'ts', 'css', 'sh', 'ps1'].includes(fmt)) return FileCode2;
  if (['docx', 'doc', 'pdf', 'txt'].includes(fmt)) return FileText;
  return File;
}
type Destination = { projectId: string; folderId: string | null; area: View };
type Action = { action: string; [key: string]: unknown };
type Props = {
  tab: View;
  catalog: Catalog | null;
  projectId: string;
  open: boolean;
  selected: DirectoryPick;
  preview?: CatalogItem;
  highlight: Set<string>;
  menu: MenuOp;
  onPick: (p: DirectoryPick) => void;
  onJump: (node: CatalogItem) => void;
  onProject: (id: string) => void;
  onAction: (a: Action) => Promise<unknown>;
  onQuote: (node: DragNode) => void;
  onError: (s: string) => void;
  onImport: (type: 'public' | 'private') => void;
  onAddPaper: () => void;
  onFolder: () => void;
  onCreatePrimary?: () => void;
  onRelocateProject?: (projectId: string) => void;
  onCollapse?: () => void;
  timestamps?: Record<string, AssetTimeMeta>;
};

function rowStyle(depth: number) { return { paddingInlineStart: 6 + depth * 10 }; }

export default function Directory({ tab, catalog, projectId, open, selected, preview, highlight, menu, onPick, onJump, onProject, onAction, onQuote, onError, onImport, onAddPaper, onFolder, onCreatePrimary, onRelocateProject, onCollapse, timestamps }: Props) {
  const { lang, t } = useI18n();
  const [rootState, setRootState] = useState<Record<string, boolean>>({});
  const [folderState, setFolderState] = useState<Record<string, boolean>>({});
  const [groups, setGroups] = useState({ private: true, public: true });
  const [otherProjectsByTab, setOtherProjectsByTab] = useState<Partial<Record<View, boolean>>>({});
  const [hover, setHover] = useState('');
  const [edit, setEdit] = useState<{ node: DragNode; action: 'rename' | 'move' | 'link' | 'archive' | 'create'; dest?: Destination } | null>(null);
  const renamer = useSlowDoubleClickRename();

  useEffect(() => {
    setOtherProjectsByTab({});
  }, [projectId]);

  const commitInlineRename = (node: DragNode, nextName: string) =>
    onAction({ action: 'rename', kind: node.kind, id: node.id, projectId: node.projectId, name: nextName })
      .catch(e => onError((e as Error).message));

  const isSingleProjectScopedTab =
    tab === 'data' || tab === 'literature' || tab === 'analysis' || tab === 'document' || tab === 'browser';
  const isOtherProject = (id?: string) => isSingleProjectScopedTab && !!id && id !== projectId;
  const switchAction = (id: string) => ({
    label: t('切换到此项目', 'Switch to this project'), icon: <Folder size={14} />, run: () => onProject(id)
  });
  const activeGroups = catalog?.areas[tab] || [];
  const projectTools = tab === 'tools' ? activeGroups.find(group => group.id === projectId)?.items ?? [] : [];
  const builtinTools = Array.from(new Map(
    projectTools.filter(item => item.builtin).map(item => [item.toolKey || item.id, item])
  ).values()).sort((a, b) => (a.toolKey || a.id).localeCompare(b.toolKey || b.id));
  const projectGroups = tab === 'tools'
    ? activeGroups.map(group => ({ ...group, items: group.items.filter(item => !item.builtin) }))
      .filter(group => group.id === projectId || group.folders.length > 0 || group.items.length > 0)
    : activeGroups;
  const currentProjectGroup = projectGroups.find(group => group.id === projectId) || null;
  const otherProjectGroups = projectGroups.filter(group => group.id !== projectId);
  const showOtherProjects = !!otherProjectsByTab[tab] || selected.kind === 'all';
  const builtinLabel = t('内置工具', 'Built-in Tools');
  const action = (request: Action) => void onAction(request).catch(e => onError(e.message));
  const rootKey = (p: string) => tab + ':' + p;
  const expanded = (p: string) => rootState[rootKey(p)] ?? p === projectId;
  const showRoot = (p: string) => setRootState(prev => ({ ...prev, [rootKey(p)]: true }));
  const showFolder = (f: string) => setFolderState(prev => ({ ...prev, [f]: true }));

  const revealLocalPath = (targetProjectId: string, suffix: string, payload: Record<string, unknown> = {}) => {
    const proj = encodeURIComponent(targetProjectId);
    void api('/workspace/' + proj + suffix, 'POST', payload).catch(error => {
      if (error.code === 'local_file_unavailable') {
        onError(t('找不到对应的本地文件或目录副本，请刷新资产后重试。', 'The local file or folder copy could not be found. Refresh the assets and try again.'));
      } else if (error.status === 404) {
        onError(t('工作站后台尚未加载显式文件夹定位功能，请重启 ClinSaber 后重试。', 'The running ClinSaber server has not loaded explicit folder reveal yet. Restart ClinSaber and try again.'));
      } else {
        onError(t('无法打开本地所在文件夹。', 'Could not open the containing local folder.'));
      }
    });
  };

  const context = (node: DragNode, e: MouseEvent, rename = true, remove = true, inlineRowKey?: string) => {
    const items: MenuAction[] = [];
    if (node.projectId && (node.kind === 'file' || node.kind === 'document' || node.kind === 'analysis')) {
      const targetId = encodeURIComponent(node.assetId ?? node.id);
      const endpoint = node.kind === 'file'
        ? `/files/${targetId}/reveal`
        : node.kind === 'document'
          ? `/documents/${targetId}/reveal`
          : `/analyses/${targetId}/reveal`;
      items.push({
        label: t('打开所在文件夹', 'Open Containing Folder'),
        icon: <FolderOpen size={14} />,
        run: () => revealLocalPath(node.projectId!, endpoint, {})
      });
    } else if (node.kind === 'folder' && node.projectId && (tab === 'document' || tab === 'analysis')) {
      items.push({
        label: t('打开本地目录', 'Open Local Folder'),
        icon: <FolderOpen size={14} />,
        run: () => revealLocalPath(node.projectId!, '/folders/reveal', { area: tab, folderId: node.id })
      });
    }
    if (node.kind === 'folder' && node.projectId) {
      items.push({ label: t('新建子目录', 'New subfolder'), icon: <FolderPlus size={14} />, run: () => setEdit({ node, action: 'create', dest: { area: tab, projectId: node.projectId!, folderId: node.id } }) });
    }
    if (rename) {
      items.push({
        label: t('重命名', 'Rename'),
        icon: menuIcons.rename,
        run: () => inlineRowKey ? renamer.start(inlineRowKey) : setEdit({ node, action: 'rename' })
      });
    }
    if (!node.builtin && ['table', 'source', 'analysis', 'document', 'file', 'bookmark', 'tool', 'folder'].includes(node.kind)) {
      items.push({
        label: t('创建副本', 'Duplicate'),
        icon: menuIcons.duplicate,
        run: () => {
          void onAction({
            action: 'duplicate',
            kind: node.kind,
            id: node.id,
            projectId: node.projectId
          }).then(res => {
            const created = res as {
              id?: string;
              assetId?: string;
              kind?: string;
              name?: string;
              area?: View;
              projectId?: string;
              folderId?: string | null;
            } | undefined;
            if (!created?.id) return;
            if (created.kind === 'source') {
              onPick({ kind: 'source', id: created.id });
            } else if (created.kind === 'folder' && created.projectId === projectId) {
              showFolder(created.id);
              onPick({ kind: 'folder', id: created.id });
            } else if (created.projectId && created.area && created.kind) {
              showRoot(created.projectId);
              if (created.folderId) showFolder(created.folderId);
              onJump({
                id: created.id,
                assetId: created.assetId || created.id,
                name: created.name || node.name,
                kind: created.kind as CatalogItem['kind'],
                projectId: created.projectId,
                area: created.area,
                folderId: created.folderId || null
              });
            }
          }).catch(err => onError((err as Error).message));
        }
      });
    }
    if (node.kind === 'source' || node.kind === 'shared-paper') {
      items.push({ label: t('引用到项目目录…', 'Reference into project folder…'), icon: menuIcons.move, run: () => setEdit({ node, action: 'link' }) });
    } else if (node.kind === 'paper') {
      items.push({ label: t('移动到目录…', 'Move to folder…'), icon: menuIcons.move, run: () => setEdit({ node, action: 'move' }) });
      items.push({ label: t('同时归入另一目录…', 'Also file under another folder…'), icon: <Layers size={14} />, run: () => setEdit({ node, action: 'link' }) });
    } else if (node.projectId && !node.builtin) {
      items.push({ label: t('移动到…', 'Move to…'), icon: menuIcons.move, run: () => setEdit({ node, action: 'move' }) });
      if (node.kind === 'table') {
        items.push({
          label: t('发布至共享数据库', 'Publish to Shared Databases'),
          icon: <Database size={14} />,
          run: () => action({ action: 'promote', kind: 'table', id: node.id, projectId: node.projectId })
        });
      }
    } else if (node.projectId && node.builtin && node.folderId) {
      items.push({
        label: t('从项目目录移出', 'Remove from Project Folder'),
        icon: menuIcons.move,
        run: () => action({ action: 'move', kind: node.kind, id: node.id, projectId: node.projectId, folderId: null })
      });
    }
    if (node.kind === 'source') {
      const item = catalog?.sources.find(s => s.id === node.id);
      if (item && !item.parentId) {
        items.push({
          label: item.visibility === 'private' ? t('标记为公共数据库', 'Mark as public database') : t('标记为私有数据库', 'Mark as private database'),
          icon: item.visibility === 'private' ? <Globe size={14} /> : <Lock size={14} />,
          run: () => action({ action: 'visibility', kind: node.kind, id: node.id, visibility: item.visibility === 'private' ? 'public' : 'private' })
        });
        items.push({
          label: item.readOnly ? t('解除只读保护', 'Remove read-only protection') : t('开启只读保护', 'Enable read-only protection'),
          icon: item.readOnly ? <Unlock size={14} /> : <Lock size={14} />,
          run: () => action({ action: 'protection', kind: 'source', id: node.id, readOnly: !item.readOnly })
        });
        if (item.visibility === 'private') {
          items.push({
            label: item.privacyMode === 'schema_only' ? t('允许 AI 读取明细行', 'Allow AI to read row-level data') : t('开启隐私保护（明细不出域）', 'Enable privacy mode (no row-level egress)'),
            icon: <ShieldCheck size={14} />,
            run: () => action({ action: 'protection', kind: 'source', id: node.id, privacyMode: item.privacyMode === 'schema_only' ? 'full' : 'schema_only' })
          });
        }
      }
    }
    items.push({ label: t('引用到助手', 'Quote to assistant'), icon: menuIcons.quote, run: () => onQuote(node) });
    if (remove && !node.builtin) {
      items.push({
        label: node.kind === 'paper' ? t('移除项目引用', 'Remove from project') : node.kind === 'shared-paper' ? t('从原始文献库移除', 'Remove from library') : t('移出目录', 'Remove from folder'),
        icon: menuIcons.remove,
        danger: true,
        run: () => setEdit({ node, action: 'archive' })
      });
    }
    menu(e, items);
  };

  const canPlace = (node: DragNode, dest: Destination) => {
    if (isOtherProject(dest.projectId) || isOtherProject(node.projectId)) return false;
    if (node.kind === 'source') return dest.area === 'data';
    if (node.kind === 'shared-paper') return dest.area === 'literature';
    if (node.builtin) return false;
    return node.area === dest.area && !(node.kind === 'folder' && node.id === dest.folderId) && !['project', 'session', 'message'].includes(node.kind);
  };

  function drop(e: DragEvent, dest: Destination) {
    e.preventDefault(); e.stopPropagation(); setHover('');
    const node = takeDrag(e); if (!node || !canPlace(node, dest)) return;
    const isLink = node.kind === 'source' || node.kind === 'shared-paper' || (node.kind === 'paper' && (e.altKey || e.ctrlKey || dest.projectId !== node.projectId));
    const mode = isLink ? 'link' : 'move';
    void onAction({ action: mode, kind: node.kind, id: node.id, projectId: node.projectId, targetProjectId: dest.projectId, area: dest.area, folderId: dest.folderId })
      .then(() => { showRoot(dest.projectId); if (dest.folderId) showFolder(dest.folderId); })
      .catch(err => onError(err.message));
  }

  const target = (dest: Destination) => {
    if (isOtherProject(dest.projectId)) return {};
    const key = dest.folderId || dest.projectId;
    return {
      'data-clinsaber-drop': '',
      onDragOver: (e: DragEvent) => { dragTarget(e, tab === 'literature' || tab === 'data'); setHover(key); },
      onDragLeave: () => setHover(''),
      onDrop: (e: DragEvent) => drop(e, dest)
    };
  };

  function lookupTime(kind: string, id?: string, projectScope?: string): AssetTimeMeta | undefined {
    if (!id || !timestamps) return undefined;
    if (projectScope && timestamps[`${kind}:${projectScope}:${id}`]) {
      return timestamps[`${kind}:${projectScope}:${id}`];
    }
    return timestamps[`${kind}:${id}`];
  }

  function nodeRow(item: CatalogItem, depth: number) {
    const Icon = item.kind === 'file' ? fileFormatIcon(item.tag) : kindIcons[item.kind];
    const node: DragNode = { ...item };
    const foreign = isOtherProject(item.projectId);
    const current = preview
      ? preview.projectId === item.projectId && preview.kind === item.kind && preview.id === item.id
      : item.projectId === projectId && selected.kind === item.kind && selected.id === item.assetId;
    const name = item.kind === 'tool' ? toolDisplayName(item, t) : item.name;
    const unopenable = item.kind === 'file' && item.previewable === false;
    const baseTitle = item.fullTitle && item.fullTitle !== name ? `${name} — ${item.fullTitle}` : name;
    const pathLine = item.relPath ? `${t('显式路径', 'Path')}: ${item.relPath}` : '';
    const unopenableLine = unopenable ? t('当前格式暂不支持站内直接打开，已在目录中完整显示', 'Not previewable in-station · shown in folder directory') : '';
    const localTime = lookupTime(item.kind, item.assetId, item.projectId) || lookupTime(item.kind, item.id, item.projectId);
    const tMeta = item.builtin ? undefined : {
      updated: item.updated || localTime?.updated, created: item.created || localTime?.created
    };
    const timeTip = formatTimeTooltip(tMeta, lang);
    const shortTime = formatDirectoryTime(tMeta?.updated || tMeta?.created);
    const hoverTitle = [baseTitle, pathLine, unopenableLine, timeTip].filter(Boolean).join('\n');
    const canRename = !foreign && item.kind !== 'paper' && !item.builtin;
    const rowKey = `${item.kind}:${item.id}`;
    if (canRename && renamer.isEditing(rowKey)) {
      return (
        <div
          key={item.id}
          className={'directory-entry is-renaming-row ' + (current ? 'selected' : '')}
          style={rowStyle(depth)}
        >
          <Icon size={14} />
          <InlineRenameInput
            value={name}
            className="tree-rename-input"
            ariaLabel={t('重命名 ', 'Rename ') + name}
            preserveExtension={item.kind === 'file'}
            onCommit={next => commitInlineRename(node, next)}
            onCancel={renamer.stop}
          />
        </div>
      );
    }
    const tagText = !item.builtin && item.tag ? catalogTagLabel(item.tag, t) : '';
    return (
      <button
        key={item.id}
        draggable={false}
        className={'directory-entry ' + (unopenable ? 'is-unopenable-entry ' : '') + (current ? 'selected' : '')}
        style={rowStyle(depth)}
        data-clinsaber-drag={foreign ? undefined : ''}
        onPointerDown={foreign ? undefined : e => beginDrag(e, node)}
        onKeyDown={e => renamer.handleRowKeyDown(e, rowKey, canRename)}
        onContextMenu={e => foreign ? menu(e, [
          { label: t('只读预览', 'Read-only preview'), run: () => onJump(item) },
          switchAction(item.projectId)
        ]) : context(node, e, canRename, !item.builtin, canRename ? rowKey : undefined)}
        aria-current={current ? 'true' : undefined}
        title={hoverTitle}
        onClick={e => {
          if (renamer.handleRowClick(e, rowKey, { canRename })) return;
          onJump(item);
        }}
      >
        <Icon size={14} />
        <span data-rename-label={canRename ? '' : undefined}>{name}</span>
        {tagText && <small>{tagText}</small>}
        {shortTime && <time className="directory-time" dateTime={tMeta?.updated || tMeta?.created || undefined}>{shortTime}</time>}
      </button>
    );
  }

  function children(group: CatalogGroup, parent: string | null, depth: number) {
    return (
      <>
        {group.folders.filter(f => (f.parentId || null) === parent).map(f => folderRow(group, f, depth))}
        {group.items.filter(x => (x.folderId || null) === parent).map(x => nodeRow(x, depth))}
      </>
    );
  }

  function folderRow(group: CatalogGroup, f: AssetFolder, depth: number) {
    const foreign = isOtherProject(group.id);
    const node: DragNode = { kind: 'folder', id: f.id, name: f.name, projectId: group.id, area: tab };
    const dest = { area: tab, projectId: group.id, folderId: f.id };
    const isOpen = folderState[f.id] ?? (isSingleProjectScopedTab && group.id === projectId && depth === 1);
    const isSelected = group.id === projectId && selected.kind === 'folder' && selected.id === f.id;
    const rowKey = `folder:${f.id}`;
    const tMeta = f.updated ? { updated: f.updated } : lookupTime('folder', f.id, group.id);
    const timeTip = formatTimeTooltip(tMeta, lang);
    const shortTime = formatDirectoryTime(tMeta?.updated || tMeta?.created);
    return (
      <div key={f.id}>
        {!foreign && renamer.isEditing(rowKey) ? (
          <div
            className={'directory-entry is-renaming-row ' + (selected.id === f.id ? 'selected' : '')}
            style={rowStyle(depth)}
          >
            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Folder size={14} />
            <InlineRenameInput
              value={f.name}
              className="tree-rename-input"
              ariaLabel={t('重命名目录 ', 'Rename folder ') + f.name}
              preserveExtension={false}
              onCommit={next => commitInlineRename(node, next)}
              onCancel={renamer.stop}
            />
          </div>
        ) : (
          <button
            className={'directory-entry ' + (hover === f.id ? 'drop-target ' : '') + (selected.id === f.id ? 'selected' : '')}
            style={rowStyle(depth)}
            aria-expanded={isOpen}
            data-clinsaber-drag={foreign ? undefined : ''}
            onPointerDown={foreign ? undefined : e => beginDrag(e, node)}
            onKeyDown={e => renamer.handleRowKeyDown(e, rowKey, !foreign)}
            onContextMenu={e => foreign ? menu(e, [switchAction(group.id)]) : context(node, e, true, true, rowKey)}
            {...target(dest)}
            title={[f.name, f.relPath ? `${t('显式路径', 'Path')}: ${f.relPath}` : '', timeTip].filter(Boolean).join('\n')}
            onClick={e => {
              const onLabel = Boolean((e.target as HTMLElement | null)?.closest('[data-rename-label]'));
              const willToggle = !onLabel || !isOpen || isSelected || group.id !== projectId;
              if (renamer.handleRowClick(e, rowKey, {
                canRename: !foreign,
                undoFirstClickToggle: willToggle ? () => setFolderState(p => ({ ...p, [f.id]: isOpen })) : undefined
              })) return;
              if (willToggle) setFolderState(p => ({ ...p, [f.id]: !isOpen }));
              if (group.id === projectId) onPick({ kind: 'folder', id: f.id });
            }}
          >
            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Folder size={14} />
            <span data-rename-label="">{f.name}</span>
            {shortTime && <time className="directory-time" dateTime={tMeta?.updated || tMeta?.created || undefined}>{shortTime}</time>}
          </button>
        )}
        {isOpen && children(group, f.id, depth + 1)}
      </div>
    );
  }

  function rootRow(group: CatalogGroup) {
    const foreign = isOtherProject(group.id);
    const dest = { area: tab, projectId: group.id, folderId: null };
    const isOpen = expanded(group.id);
    const isSelectedOverview = group.id === projectId && selected.kind === 'overview';
    const node: DragNode = { id: group.id, kind: 'project', name: group.name, projectId: group.id, area: tab };
    const rowKey = `project:${group.id}`;
    const tMeta = lookupTime('project', group.id) || (group.root?.updated ? { updated: group.root.updated } : undefined);
    const timeTip = formatTimeTooltip(tMeta, lang);
    const shortTime = formatDirectoryTime(tMeta?.updated || tMeta?.created);
    return (
      <div key={group.id} className="directory-project">
        {!foreign && renamer.isEditing(rowKey) ? (
          <div className={'directory-entry directory-root is-renaming-row ' + (group.id === projectId ? 'current-project' : '')}>
            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Folder size={15} />
            <InlineRenameInput
              value={group.name}
              className="tree-rename-input"
              ariaLabel={t('重命名项目 ', 'Rename project ') + group.name}
              preserveExtension={false}
              onCommit={next => commitInlineRename(node, next)}
              onCancel={renamer.stop}
            />
          </div>
        ) : (
          <button
            className={'directory-entry directory-root ' + (hover === group.id ? 'drop-target ' : '') + (group.id === projectId ? 'current-project' : '')}
            aria-expanded={isOpen}
            title={[group.name, group.root?.relPath ? `${t('显式路径', 'Path')}: ${group.root.relPath}` : '', timeTip].filter(Boolean).join('\n')}
            {...target(dest)}
            onKeyDown={e => renamer.handleRowKeyDown(e, rowKey, !foreign)}
            onClick={e => {
              const onLabel = Boolean((e.target as HTMLElement | null)?.closest('[data-rename-label]'));
              const willToggle = !onLabel || !isOpen || isSelectedOverview || group.id !== projectId;
              if (renamer.handleRowClick(e, rowKey, {
                canRename: !foreign,
                undoFirstClickToggle: willToggle ? () => setRootState(p => ({ ...p, [rootKey(group.id)]: isOpen })) : undefined
              })) return;
              if (willToggle) setRootState(p => ({ ...p, [rootKey(group.id)]: !isOpen }));
              if (group.id === projectId) onPick({ kind: 'overview' });
            }}
            onContextMenu={e => menu(e, foreign ? [switchAction(group.id)] : [
              ...((tab === 'document' || tab === 'analysis') ? [{
                label: t('打开本地项目目录', 'Open local project folder'),
                icon: <FolderOpen size={14} />,
                run: () => revealLocalPath(group.id, '/folders/reveal', { area: tab, folderId: null })
              }] : []),
              ...(onRelocateProject ? [{
                label: t('更改项目文件夹位置…', 'Change project folder…'),
                icon: <FolderOpen size={14} />,
                run: () => onRelocateProject(group.id)
              }] : []),
              switchAction(group.id),
              { label: t('创建项目副本', 'Duplicate project'), icon: menuIcons.duplicate, run: () => action({ action: 'duplicate', kind: 'project', id: group.id }) },
              { label: t('新建子目录', 'New subfolder'), icon: <FolderPlus size={14} />, run: () => setEdit({ node, action: 'create', dest }) },
              { label: t('重命名项目', 'Rename project'), icon: menuIcons.rename, run: () => renamer.start(rowKey) }
            ])}
          >
            {isOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Folder size={15} />
            <span data-rename-label="">{group.name}</span>
            {shortTime && <time className="directory-time" dateTime={tMeta?.updated || tMeta?.created || undefined}>{shortTime}</time>}
          </button>
        )}
        {isOpen && children(group, null, 1)}
      </div>
    );
  }

  function sourceNodes(sources: Source[], parent: string | null, depth: number) {
    return sources.filter(s => s.parentId === parent).map(s => {
      const node: DragNode = { id: s.id, name: s.name, kind: 'source', area: 'data' };
      const Icon = s.visibility === 'public' ? Globe : Lock;
      const stageBadge = s.stage === 'intermediate' ? t('中间', 'Clean') : s.stage === 'derived' ? t('派生', 'Stat') : '';
      const protBadge = s.visibility === 'private'
        ? (s.privacyMode === 'schema_only' ? t('脱敏', 'Safe') : '')
        : (s.readOnly ? t('只读', 'RO') : '');
      const badge = [stageBadge, protBadge].filter(Boolean).join('·');
      const rowKey = `source:${s.id}`;
      const tMeta: AssetTimeMeta = {
        updated: s.updated || lookupTime('source', s.id)?.updated,
        created: s.lineageMeta?.precipitatedAt || lookupTime('source', s.id)?.created
      };
      const timeTip = formatTimeTooltip(tMeta, lang);
      const shortTime = formatDirectoryTime(tMeta.updated || tMeta.created);
      const baseSourceTitle = `${s.name} (${s.visibility === 'public' ? t('公共数据库', 'Public DB') : t('院内/私有数据库', 'Private DB')}${badge ? ' · ' + badge : ''})`;
      return (
        <div key={s.id}>
          {renamer.isEditing(rowKey) ? (
            <div
              className={'directory-entry is-renaming-row ' + (highlight.has(s.id) ? 'linked ' : '') + (selected.kind === 'source' && selected.id === s.id ? 'selected' : '')}
              style={rowStyle(depth)}
            >
              <Icon size={14} className={s.visibility === 'public' ? 'public-icon' : 'private-icon'} />
              <InlineRenameInput
                value={s.name}
                className="tree-rename-input"
                ariaLabel={t('重命名数据库 ', 'Rename database ') + s.name}
                preserveExtension={false}
                onCommit={next => commitInlineRename(node, next)}
                onCancel={renamer.stop}
              />
            </div>
          ) : (
            <button
              draggable={false}
              className={'directory-entry ' + (highlight.has(s.id) ? 'linked ' : '') + (selected.kind === 'source' && selected.id === s.id ? 'selected' : '')}
              style={rowStyle(depth)}
              aria-label={s.name + ' · ' + (s.visibility === 'public' ? t('公共', 'Public') : t('私有', 'Private'))}
              title={[baseSourceTitle, timeTip].filter(Boolean).join('\n')}
              data-clinsaber-drag=""
              onPointerDown={e => beginDrag(e, node)}
              onKeyDown={e => renamer.handleRowKeyDown(e, rowKey, true)}
              onClick={e => {
                if (renamer.handleRowClick(e, rowKey)) return;
                onPick({ kind: 'source', id: s.id });
              }}
              onContextMenu={e => context(node, e, true, true, rowKey)}
            >
              <Icon size={14} className={s.visibility === 'public' ? 'public-icon' : 'private-icon'} />
              <span data-rename-label="">{s.name}</span>
              {badge && <small>{badge}</small>}
              {shortTime && <time className="directory-time" dateTime={tMeta.updated || tMeta.created || undefined}>{shortTime}</time>}
            </button>
          )}
          {sourceNodes(sources, s.id, depth + 1)}
        </div>
      );
    });
  }

  function choices() {
    const orderedGroups = activeGroups.filter(group => !isOtherProject(group.id)).sort((a, b) => (a.id === projectId ? -1 : b.id === projectId ? 1 : 0));
    return orderedGroups.flatMap(g => [
      [g.id + '|', g.name + ' / ' + t('根目录', 'Root')],
      ...g.folders.filter(f => f.id !== edit?.node.id).map(f => [g.id + '|' + f.id, g.name + ' / ' + f.name])
    ]);
  }

  const areaTitles: Record<View, string> = {
    data: t('项目表格集', 'Project Tables'),
    literature: t('项目文献夹', 'Project Literature'),
    analysis: t('统计图表集', 'Analyses'),
    document: t('文稿与多格式库', 'Documents & Files'),
    browser: t('网页与试验收藏', 'Bookmarks'),
    tools: t('专科工具与插件', 'Tools & Plugins')
  };
  const createLabel = tab === 'document' ? t('新建文稿', 'New Document')
    : tab === 'tools' ? t('挂载外部工具', 'Mount External Tool')
      : t('新建资产', 'New Asset');

  const collapseBtn = onCollapse ? (
    <button
      type="button"
      className="icon-button directory-collapse-btn"
      aria-label={t('收起资产目录', 'Collapse asset directory')}
      title={t('收起目录树以加宽工作区画布', 'Collapse directory tree to widen canvas')}
      onClick={onCollapse}
    >
      <PanelLeftClose size={14} />
    </button>
  ) : null;

  return (
    <aside className={'asset-directory ' + (open ? 'open' : '')} id={paneIds.directory} aria-label={t('资产目录', 'Asset Directory')}>
      {tab === 'data' && (
        <section className="directory-section shared-section">
          <div className="directory-heading">
            <b>{t('共享数据库', 'Shared Databases')}</b>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              <button className="icon-button" aria-label={t('导入表格 (.xlsx/CSV)', 'Import Table')} title={t('导入表格 (.xlsx / CSV)', 'Import .xlsx / CSV')} onClick={() => onImport('private')}><Plus size={15} /></button>
              {collapseBtn}
            </div>
          </div>
          <button className={'directory-entry ' + (selected.kind === 'sources' ? 'selected' : '')} onClick={() => onPick({ kind: 'sources' })}>
            <Database size={14} /><span>{t('全部数据源', 'All Data Sources')}</span>
          </button>
          {(['private', 'public'] as const).map(visibility => {
            const Icon = visibility === 'private' ? Lock : Globe;
            const label = visibility === 'private' ? t('私有数据库', 'Private Cohorts') : t('公共数据库', 'Public Cohorts');
            return (
              <div key={visibility}>
                <button
                  className={'directory-entry source-group ' + (hover === visibility ? 'drop-target' : '')}
                  aria-expanded={groups[visibility]}
                  onClick={() => setGroups(p => ({ ...p, [visibility]: !p[visibility] }))}
                  data-clinsaber-drop=""
                  onDragOver={e => { dragTarget(e); setHover(visibility); }}
                  onDragLeave={() => setHover('')}
                  onDrop={e => { e.preventDefault(); setHover(''); const node = takeDrag(e); if (node?.kind === 'source') action({ action: 'visibility', kind: 'source', id: node.id, visibility }); }}
                  onContextMenu={e => menu(e, [{ label: t('导入表格到', 'Import table to ') + label, icon: <Plus size={14} />, run: () => onImport(visibility) }])}
                >
                  <Icon size={14} className={visibility === 'private' ? 'private-icon' : 'public-icon'} />
                  <span>{label}</span>
                  {groups[visibility] ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                </button>
                {groups[visibility] && sourceNodes((catalog?.sources || []).filter(s => s.visibility === visibility), null, 1)}
              </div>
            );
          })}
        </section>
      )}

      {tab === 'literature' && (
        <section className="directory-section shared-section">
          <div className="directory-heading">
            <b>{t('共享文献库', 'Shared Library')}</b>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
              <button className="icon-button" aria-label={t('添加或同步 Zotero 文献', 'Add or Sync Zotero')} title={t('检索 PubMed / 同步本机 Zotero / 导入 BibTeX·RIS', 'Search PubMed / Sync Local Zotero / Import BibTeX·RIS')} onClick={onAddPaper}><Plus size={15} /></button>
              {collapseBtn}
            </div>
          </div>
          <button className={'directory-entry ' + (selected.kind === 'papers' && !selected.id ? 'selected' : '')} onClick={() => onPick({ kind: 'papers' })}>
            <BookOpen size={14} />
            <span>{t('全部题录', 'All References')}</span>
            {!!catalog?.literature.length && <small>{catalog.literature.length}</small>}
          </button>
          <div className="directory-views">
            {[
              ['graph', t('显式证据图谱', 'Evidence Graph')],
              ['tier', t('按在用/在野', 'By Evidence Tier')],
              ['year', t('按发表年份', 'By Year')],
              ['tag', t('按主题标签', 'By Topic Tag')],
              ['author', t('按作者团队', 'By Author')]
            ].map(([id, name]) => (
              <button className={'directory-entry ' + (selected.kind === 'papers' && selected.id === id ? 'selected' : '')} key={id} onClick={() => onPick({ kind: 'papers', id })}>
                <Layers size={12} /><span>{name}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="directory-section">
        <div className="directory-heading">
          <b>{areaTitles[tab]}</b>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
            {onCreatePrimary && (
              <button
                className="icon-button"
                title={tab === 'document' ? t('新建文稿 (原生研究文稿 / PPTX / HTML / MD / TXT)', 'New Document (Native Manuscript / PPTX / HTML / MD / TXT)') : createLabel}
                aria-label={createLabel}
                onClick={onCreatePrimary}
              >
                <Plus size={15} />
              </button>
            )}
            <button className="icon-button" title={t('新建目录', 'New Folder')} aria-label={t('新建目录', 'New Folder')} onClick={onFolder}>
              <FolderPlus size={15} />
            </button>
            {tab !== 'data' && tab !== 'literature' && collapseBtn}
          </div>
        </div>
        {builtinTools.length > 0 && (
          <div className="directory-builtin-tools" role="group" aria-label={builtinLabel}>
            <div className="directory-heading"><b>{builtinLabel}</b></div>
            {builtinTools.map(item => nodeRow(item, 0))}
          </div>
        )}
        {isSingleProjectScopedTab ? (
          <>
            {currentProjectGroup && rootRow(currentProjectGroup)}
            {otherProjectGroups.length > 0 && (
              <div className="directory-other-projects-group">
                <button
                  type="button"
                  className="directory-entry directory-scope-toggle"
                  aria-expanded={showOtherProjects}
                  title={showOtherProjects
                    ? t('收起其他项目', 'Hide other projects')
                    : t(`展开其他 ${otherProjectGroups.length} 个项目`, `Show other projects (${otherProjectGroups.length})`)}
                  onClick={() => {
                    setOtherProjectsByTab(prev => ({ ...prev, [tab]: !showOtherProjects }));
                    if (selected.kind === 'all') onPick({ kind: 'overview' });
                    else if (preview) onPick(selected);
                  }}
                >
                  {showOtherProjects ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                  <Layers size={15} /><span>{t('跨项目总览', 'All Projects')}</span>
                </button>
                {showOtherProjects && (
                  <div className="directory-other-projects-tree">
                    <button className={'directory-entry ' + (selected.kind === 'all' ? 'selected' : '')} onClick={() => onPick({ kind: 'all' })}>
                      <List size={14} /><span>{t('全部项目资产', 'All project assets')}</span>
                    </button>
                    {otherProjectGroups.map(rootRow)}
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          <>
            <button className={'directory-entry ' + (selected.kind === 'all' ? 'selected' : '')} onClick={() => onPick({ kind: 'all' })}>
              <Layers size={14} /><span>{t('跨项目总览', 'All Projects')}</span>
            </button>
            {projectGroups.map(rootRow)}
          </>
        )}
      </section>

      {edit && edit.action !== 'archive' && (
        <SimpleForm
          title={edit.action === 'create' ? t('新建子目录', 'New subfolder') : edit.action === 'rename' ? t('重命名 ', 'Rename ') + edit.node.name : t('选择目标目录', 'Choose a target folder')}
          fields={
            edit.action === 'move' || edit.action === 'link'
              ? [{ name: 'destination', label: t('目标目录', 'Target folder'), options: choices() }]
              : [{ name: 'name', label: t('名称', 'Name'), placeholder: edit.action === 'rename' ? edit.node.name : undefined }]
          }
          onClose={() => setEdit(null)}
          onError={onError}
          onSubmit={async b => {
            const [targetProjectId, folderId] = (b.destination || '').split('|');
            const { node, action: mode, dest } = edit;
            if (mode === 'create' && dest) {
              await onAction({ action: 'create', kind: 'folder', ...dest, name: b.name });
              showRoot(dest.projectId);
            } else if (mode === 'rename') {
              await onAction({ action: 'rename', kind: node.kind, id: node.id, projectId: node.projectId, name: b.name });
            } else if (targetProjectId) {
              const finalAction = mode === 'link' || ['source', 'shared-paper'].includes(node.kind) ? 'link' : 'move';
              await onAction({ action: finalAction, kind: node.kind, id: node.id, projectId: node.projectId, targetProjectId, folderId: folderId || null });
              showRoot(targetProjectId);
              if (folderId) showFolder(folderId);
            }
            setEdit(null);
          }}
        />
      )}

      {edit?.action === 'archive' && (
        <div className="modal-backdrop">
          <section className="modal" role="dialog" aria-label={t('确认移除', 'Confirm removal')}>
            <h2>{t(`移除「${edit.node.name}」？`, `Remove “${edit.node.name}”?`)}</h2>
            <div className="modal-actions">
              <button className="button" onClick={() => setEdit(null)}>{t('取消', 'Cancel')}</button>
              <button
                className="button danger"
                onClick={() => void onAction({ action: 'archive', kind: edit.node.kind, id: edit.node.id, projectId: edit.node.projectId }).then(() => { onPick({ kind: 'overview' }); setEdit(null); }).catch(e => onError(e.message))}
              >
                {t('确认移除', 'Remove')}
              </button>
            </div>
          </section>
        </div>
      )}
    </aside>
  );
}
