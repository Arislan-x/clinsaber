import { useCallback, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { useI18n } from './i18n';

export const paneIds = {
  projects: 'workspace-projects-pane',
  agent: 'workspace-agent-pane',
  directory: 'workspace-directory-pane'
} as const;

type Pane = keyof typeof paneIds;
type PaneSize = { layout: HTMLElement; width: number; min: number; max: number };
type ResizeGesture = {
  handle: HTMLDivElement;
  size: PaneSize;
  pointerId: number;
  startX: number;
  previous: string;
  width: number;
};

function saveWidth(key: string, width: number | null) {
  try {
    if (width === null) localStorage.removeItem(key);
    else localStorage.setItem(key, String(width));
  } catch {
    // The current layout still works when the browser blocks local storage.
  }
}

export default function PaneResizeHandle({ pane, label }: { pane: Pane; label: string }) {
  const { t } = useI18n();
  const handleRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<ResizeGesture | null>(null);
  const setting = `--${pane}-pane-preferred`;
  const storageKey = `clinsaber-pane-width:${pane}`;

  const measure = useCallback((): PaneSize | null => {
    const handle = handleRef.current;
    if (!handle?.offsetWidth) return null;
    const layout = handle.closest<HTMLElement>('.app');
    const panel = document.getElementById(paneIds[pane]);
    const canvas = document.getElementById('workspace-canvas');
    if (!layout || !panel || !canvas) return null;

    const styles = getComputedStyle(layout);
    const min = Number.parseFloat(styles.getPropertyValue(`--${pane}-pane-min`));
    const limit = Number.parseFloat(styles.getPropertyValue(`--${pane}-pane-max`));
    const canvasMinimum = Number.parseFloat(getComputedStyle(canvas).minWidth);
    const width = panel.getBoundingClientRect().width;
    const spare = Math.max(0, canvas.getBoundingClientRect().width - canvasMinimum);
    const max = Math.max(Math.round(width), Math.min(limit, Math.floor(width + spare)));
    handle.setAttribute('aria-valuemin', String(min));
    handle.setAttribute('aria-valuemax', String(max));
    handle.setAttribute('aria-valuenow', String(Math.round(width)));
    return { layout, min, max, width };
  }, [pane]);

  const finish = useCallback((commit: boolean) => {
    const active = gesture.current;
    if (!active) return;
    gesture.current = null;
    const { layout, width } = active.size;
    if (!commit) layout.style.setProperty(setting, active.previous);
    else if (active.width !== Math.round(width)) saveWidth(storageKey, active.width);
    delete layout.dataset.resizingPane;
    delete active.handle.dataset.dragging;
    if (active.handle.hasPointerCapture(active.pointerId)) {
      active.handle.releasePointerCapture(active.pointerId);
    }
  }, [setting, storageKey]);

  useLayoutEffect(() => {
    const layout = handleRef.current?.closest<HTMLElement>('.app');
    if (!layout) return;
    try {
      const stored = Number(localStorage.getItem(storageKey));
      if (stored > 0 && Number.isFinite(stored)) layout.style.setProperty(setting, `${stored}px`);
    } catch {
      // The default widths apply when local storage is unavailable.
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    const panel = document.getElementById(paneIds[pane]);
    const canvas = document.getElementById('workspace-canvas');
    if (panel) observer.observe(panel);
    if (canvas) observer.observe(canvas);
    const interrupt = () => finish(false);
    window.addEventListener('blur', interrupt);
    window.addEventListener('resize', interrupt);
    return () => {
      observer.disconnect();
      window.removeEventListener('blur', interrupt);
      window.removeEventListener('resize', interrupt);
      interrupt();
    };
  }, [finish, measure, pane, setting, storageKey]);

  function start(event: PointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || gesture.current) return;
    const size = measure();
    if (!size || size.layout.dataset.resizingPane) return;
    const handle = event.currentTarget;
    event.preventDefault();
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    gesture.current = {
      handle, size, pointerId: event.pointerId, startX: event.clientX,
      previous: size.layout.style.getPropertyValue(setting),
      width: Math.round(size.width)
    };
    size.layout.dataset.resizingPane = pane;
    handle.dataset.dragging = '';
  }

  function resize(event: PointerEvent<HTMLDivElement>) {
    const active = gesture.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const { layout, width, min, max } = active.size;
    const next = Math.min(max, Math.max(min, Math.round(width + event.clientX - active.startX)));
    if (next === active.width) return;
    active.width = next;
    layout.style.setProperty(setting, next === Math.round(width) ? active.previous : `${next}px`);
  }

  function reset() {
    const size = measure();
    if (!size || size.layout.dataset.resizingPane) return;
    size.layout.style.removeProperty(setting);
    saveWidth(storageKey, null);
    measure();
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && gesture.current) {
      event.preventDefault();
      finish(false);
      return;
    }
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter'].includes(event.key)) return;
    const size = measure();
    if (!size || size.layout.dataset.resizingPane) return;
    event.preventDefault();
    if (event.key === 'Enter') {
      reset();
      return;
    }
    const step = event.shiftKey ? 48 : 12;
    const next = event.key === 'Home' ? size.min
      : event.key === 'End' ? size.max
        : Math.round(size.width) + (event.key === 'ArrowRight' ? step : -step);
    const width = Math.min(size.max, Math.max(size.min, next));
    if (width === Math.round(size.width)) return;
    size.layout.style.setProperty(setting, `${width}px`);
    saveWidth(storageKey, width);
    measure();
  }

  return (
    <div
      className={`pane-resize-handle pane-resize-handle--${pane}`}
      ref={handleRef}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-controls={paneIds[pane]}
      aria-label={label}
      title={t('左右拖动调宽，双击恢复默认宽度', 'Drag to resize. Double-click to reset.')}
      onFocus={measure}
      onPointerDown={start}
      onPointerMove={resize}
      onPointerUp={event => {
        if (gesture.current?.pointerId !== event.pointerId) return;
        resize(event);
        finish(true);
      }}
      onPointerCancel={event => { if (gesture.current?.pointerId === event.pointerId) finish(false); }}
      onLostPointerCapture={event => { if (gesture.current?.pointerId === event.pointerId) finish(false); }}
      onDoubleClick={reset}
      onKeyDown={handleKey}
    />
  );
}
