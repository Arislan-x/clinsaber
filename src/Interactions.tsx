import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode
} from 'react';
import { Clipboard, Copy, FolderInput, Pencil, Trash2 } from 'lucide-react';
import type { AssetKind, View } from './types';

export type DragNode = {
  id: string;
  name: string;
  kind: AssetKind | 'project' | 'session' | 'folder' | 'source' | 'shared-paper' | 'message';
  projectId?: string;
  area?: View;
  folderId?: string | null;
  assetId?: string;
  builtin?: boolean;
  tag?: string;
  text?: string;
};
export type MenuAction = { label: string; run: () => void; icon?: ReactNode; danger?: boolean };
export type MenuOp = (e: MouseEvent, items: MenuAction[]) => void;
export const dragType = 'application/x-clinsaber-node';

export function beginDrag(e: ReactPointerEvent, node: DragNode) {
  if (e.button !== 0 || e.pointerType !== 'mouse') return;
  if ((e.target as HTMLElement | null)?.closest('input, textarea, select, [data-inline-rename]')) return;
  const { pointerId, clientX: x, clientY: y } = e;
  const data = new DataTransfer();
  data.effectAllowed = 'copyMove';
  data.setData(dragType, JSON.stringify(node));
  data.setData('text/plain', node.text || node.name);
  let dragging = false, target: Element | null = null, ghost: HTMLDivElement | null = null;

  function dispatch(element: Element | null, name: string, event: PointerEvent) {
    element?.dispatchEvent(new window.DragEvent(name, {
      bubbles: true,
      cancelable: true,
      clientX: event.clientX,
      clientY: event.clientY,
      ctrlKey: event.ctrlKey,
      altKey: event.altKey,
      shiftKey: event.shiftKey,
      metaKey: event.metaKey,
      dataTransfer: data
    }));
  }

  function updateGhost(event: PointerEvent) {
    if (!ghost) return;
    const isCopy = node.kind === 'shared-paper' || node.kind === 'source' || (node.kind === 'paper' && (event.altKey || event.ctrlKey));
    ghost.dataset.mode = isCopy ? 'copy' : 'move';
    ghost.style.transform = `translate3d(${event.clientX + 12}px, ${event.clientY + 12}px, 0)`;
  }

  function track(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    if (!dragging && Math.hypot(event.clientX - x, event.clientY - y) < 7) return;
    if (!dragging) {
      dragging = true;
      document.documentElement.dataset.assetDrag = 'true';
      window.getSelection()?.removeAllRanges();
      ghost = document.createElement('div');
      ghost.className = 'clinsaber-drag-ghost';
      ghost.textContent = node.name.slice(0, 38);
      document.body.appendChild(ghost);
    }
    event.preventDefault();
    updateGhost(event);
    const over = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-clinsaber-drop]') || null;
    if (target !== over) { dispatch(target, 'dragleave', event); target = over; }
    dispatch(target, 'dragover', event);
  }

  function cleanup() {
    delete document.documentElement.dataset.assetDrag;
    if (ghost) { ghost.remove(); ghost = null; }
    window.removeEventListener('pointermove', track, true);
    window.removeEventListener('pointerup', end, true);
    window.removeEventListener('pointercancel', cleanup, true);
    window.removeEventListener('blur', cleanup);
  }

  function end(event: PointerEvent) {
    if (event.pointerId !== pointerId) return;
    track(event); cleanup();
    if (!dragging) return;
    const suppress = (click: MouseEvent | Event) => { click.stopPropagation(); click.preventDefault(); };
    window.addEventListener('click', suppress, { capture: true, once: true });
    window.setTimeout(() => window.removeEventListener('click', suppress, true), 100);
    dispatch(target, 'drop', event);
    dispatch(target, 'dragleave', event);
  }

  window.addEventListener('pointermove', track, { capture: true, passive: false });
  window.addEventListener('pointerup', end, true);
  window.addEventListener('pointercancel', cleanup, true);
  window.addEventListener('blur', cleanup);
}

export function isNodeDrag(e: DragEvent) { return e.dataTransfer.types.includes(dragType); }
export function takeDrag(e: DragEvent): DragNode | null { try { return JSON.parse(e.dataTransfer.getData(dragType)); } catch { return null; } }
export function dragTarget(e: DragEvent, copy = false) {
  if (!isNodeDrag(e)) return;
  e.preventDefault(); e.stopPropagation();
  e.dataTransfer.dropEffect = copy ? 'copy' : 'move';
}

export const menuIcons = {
  rename: <Pencil size={14} />,
  duplicate: <Copy size={14} />,
  move: <FolderInput size={14} />,
  quote: <Clipboard size={14} />,
  remove: <Trash2 size={14} />
};

export function useContextMenu() {
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuAction[] } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const open: MenuOp = (e, items) => { e.preventDefault(); e.stopPropagation(); setMenu({ x: e.clientX, y: e.clientY, items }); };
  useLayoutEffect(() => { if (menu) ref.current?.querySelector('button')?.focus(); }, [menu]);
  useEffect(() => {
    if (!menu) return;
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setMenu(null); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    window.addEventListener('pointerdown', outside);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('keydown', escape);
    };
  }, [menu]);
  const element = menu && (
    <div
      className="context-menu"
      role="menu"
      ref={ref}
      style={{ left: Math.max(4, Math.min(menu.x, window.innerWidth - 216)), top: Math.max(4, Math.min(menu.y, window.innerHeight - 14 - menu.items.length * 34)) }}
      onContextMenu={e => e.preventDefault()}
      onKeyDown={e => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        const buttons = Array.from(ref.current?.querySelectorAll('button') || []);
        const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[(i + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      }}
    >
      {menu.items.map(m => (
        <button key={m.label} role="menuitem" className={m.danger ? 'danger' : ''} onClick={() => { setMenu(null); m.run(); }}>
          {m.icon}<span>{m.label}</span>
        </button>
      ))}
    </div>
  );
  return { open, element };
}

export const SLOW_DBLCLICK_MIN_MS = 140;
export const SLOW_DBLCLICK_MAX_MS = 1800;
const KNOWN_FILE_EXT_RE = /^(.+)(\.(?:docx|doc|pptx|ppt|pdf|html|htm|md|txt|csv|tsv|xlsx|xls|pzfx|svg|png|ai|json|bib|ris))$/i;

export function InlineRenameInput({
  value,
  className = '',
  ariaLabel,
  preserveExtension = true,
  onCommit,
  onCancel
}: {
  value: string;
  className?: string;
  ariaLabel?: string;
  preserveExtension?: boolean;
  onCommit: (nextName: string) => Promise<unknown> | void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const doneRef = useRef(false);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const match = preserveExtension ? value.match(KNOWN_FILE_EXT_RE) : null;
    if (match && match[1].length > 0) {
      el.setSelectionRange(0, match[1].length);
    } else {
      el.select();
    }
  }, [preserveExtension, value]);

  async function submit() {
    if (doneRef.current) return;
    doneRef.current = true;
    const trimmed = draft.trim().slice(0, 120);
    if (!trimmed || trimmed === value.trim()) {
      onCancel();
      return;
    }
    setSaving(true);
    try {
      await onCommit(trimmed);
    } finally {
      onCancel();
    }
  }

  function cancel() {
    if (doneRef.current) return;
    doneRef.current = true;
    onCancel();
  }

  return (
    <input
      ref={inputRef}
      type="text"
      data-inline-rename=""
      className={['inline-rename-input', className].filter(Boolean).join(' ')}
      aria-label={ariaLabel || value}
      value={draft}
      maxLength={120}
      disabled={saving}
      onChange={e => setDraft(e.target.value)}
      onPointerDown={e => e.stopPropagation()}
      onMouseDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onDoubleClick={e => e.stopPropagation()}
      onContextMenu={e => e.stopPropagation()}
      onDragStart={e => { e.preventDefault(); e.stopPropagation(); }}
      onKeyUp={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          void submit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        }
      }}
      onBlur={() => {
        if (!doneRef.current) void submit();
      }}
    />
  );
}

export function InlineEditableTitle({
  value,
  tag = 'h2',
  className = '',
  inputClassName = '',
  hint,
  ariaLabel,
  preserveExtension = true,
  onRename
}: {
  value: string;
  tag?: 'h2' | 'strong';
  className?: string;
  inputClassName?: string;
  hint?: string;
  ariaLabel?: string;
  preserveExtension?: boolean;
  onRename?: (nextName: string) => Promise<unknown> | void;
}) {
  const [editing, setEditing] = useState(false);
  const lastClickAt = useRef(0);
  const pointerStart = useRef<{ x: number; y: number } | null>(null);
  const Tag = tag;

  if (!onRename) {
    return <Tag className={className || undefined}>{value}</Tag>;
  }

  if (editing) {
    return (
      <Tag className={[className, 'inline-renaming-heading'].filter(Boolean).join(' ')}>
        <InlineRenameInput
          value={value}
          className={['head-rename-input', inputClassName].filter(Boolean).join(' ')}
          ariaLabel={ariaLabel || hint || value}
          preserveExtension={preserveExtension}
          onCommit={onRename}
          onCancel={() => setEditing(false)}
        />
      </Tag>
    );
  }

  return (
    <Tag
      className={[className, 'inline-renameable-title'].filter(Boolean).join(' ')}
      title={hint ? `${value} — ${hint}` : value}
      onPointerDown={e => {
        if (e.button === 0) pointerStart.current = { x: e.clientX, y: e.clientY };
      }}
      onClick={e => {
        const start = pointerStart.current;
        if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 6) {
          lastClickAt.current = 0;
          return;
        }
        const selectedText = window.getSelection()?.toString() || '';
        if (selectedText.length > 0 && e.detail === 1) {
          lastClickAt.current = 0;
          return;
        }
        const now = performance.now();
        const dt = now - lastClickAt.current;
        if (lastClickAt.current > 0 && dt >= SLOW_DBLCLICK_MIN_MS && dt <= SLOW_DBLCLICK_MAX_MS) {
          e.preventDefault();
          window.getSelection()?.removeAllRanges();
          lastClickAt.current = 0;
          setEditing(true);
          return;
        }
        lastClickAt.current = now;
      }}
    >
      {value}
    </Tag>
  );
}

export function useSlowDoubleClickRename() {
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const lastClickRef = useRef<{ key: string; at: number; restore?: () => void } | null>(null);

  const clear = () => { lastClickRef.current = null; };
  const start = (key: string) => {
    lastClickRef.current = null;
    setEditingKey(key);
  };
  const stop = () => {
    lastClickRef.current = null;
    setEditingKey(null);
  };

  const handleRowClick = (
    e: MouseEvent,
    key: string,
    options?: {
      canRename?: boolean;
      onEnterRename?: () => void;
      undoFirstClickToggle?: () => void;
    }
  ): boolean => {
    const canRename = options?.canRename ?? true;
    const target = e.target as HTMLElement | null;
    const onLabel = Boolean(target?.closest('[data-rename-label]'));
    if (!canRename || !onLabel) {
      lastClickRef.current = null;
      return false;
    }
    const now = performance.now();
    const prev = lastClickRef.current;
    if (prev && prev.key === key) {
      const dt = now - prev.at;
      if (dt >= SLOW_DBLCLICK_MIN_MS && dt <= SLOW_DBLCLICK_MAX_MS) {
        e.preventDefault();
        e.stopPropagation();
        const restore = prev.restore;
        lastClickRef.current = null;
        restore?.();
        options?.onEnterRename?.();
        setEditingKey(key);
        return true;
      }
    }
    lastClickRef.current = {
      key,
      at: now,
      restore: options?.undoFirstClickToggle
    };
    return false;
  };

  const handleRowKeyDown = (e: ReactKeyboardEvent, key: string, canRename = true) => {
    if (!canRename) return;
    if (e.key === 'F2') {
      e.preventDefault();
      e.stopPropagation();
      start(key);
    }
  };

  return {
    editingKey,
    isEditing: (key: string) => editingKey === key,
    start,
    stop,
    clear,
    handleRowClick,
    handleRowKeyDown
  };
}
