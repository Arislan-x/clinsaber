import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject
} from 'react';
import { WrapText } from 'lucide-react';
import { useI18n } from './i18n';

export function useCodeWordWrap(storageKey = 'clinsaber-code-word-wrap', defaultWrap = true) {
  const [wrap, setWrap] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved === '1') return true;
      if (saved === '0') return false;
    } catch { /* ignore */ }
    return defaultWrap;
  });

  const toggleWrap = useCallback(() => {
    setWrap(prev => {
      const next = !prev;
      try { localStorage.setItem(storageKey, next ? '1' : '0'); } catch { /* ignore */ }
      return next;
    });
  }, [storageKey]);

  return [wrap, toggleWrap] as const;
}

export function WordWrapToggleButton({
  wrap,
  onToggle,
  light = false
}: {
  wrap: boolean;
  onToggle: () => void;
  light?: boolean;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className={
        'code-wrap-toggle '
        + (wrap ? 'active ' : '')
        + (light ? 'light' : 'dark')
      }
      aria-pressed={wrap}
      title={t('切换自动换行 / 不换行 (Alt+Z)', 'Toggle Word Wrap / No Wrap (Alt+Z)')}
      onClick={onToggle}
    >
      <WrapText size={12} />
      <span>{wrap ? t('自动换行', 'Word Wrap') : t('不换行', 'No Wrap')}</span>
    </button>
  );
}

const MAX_GUTTER_LINES = 2500;
const LINE_HEIGHT_PX = 21;

export function CodeStudioBody({
  value,
  onChange,
  onKeyDown,
  ariaLabel,
  wrap,
  onToggleWrap,
  textareaRef
}: {
  value: string;
  onChange: (next: string) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void;
  ariaLabel: string;
  wrap: boolean;
  onToggleWrap?: () => void;
  textareaRef?: MutableRefObject<HTMLTextAreaElement | null>;
}) {
  const internalTaRef = useRef<HTMLTextAreaElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const mirrorRef = useRef<HTMLDivElement | null>(null);
  const [taClientWidth, setTaClientWidth] = useState(0);
  const [lineHeights, setLineHeights] = useState<number[] | null>(null);

  const setRefs = useCallback((el: HTMLTextAreaElement | null) => {
    internalTaRef.current = el;
    if (textareaRef) textareaRef.current = el;
  }, [textareaRef]);

  const lines = useMemo(() => {
    const split = (value || '').split('\n');
    return split.length > MAX_GUTTER_LINES ? split.slice(0, MAX_GUTTER_LINES) : split;
  }, [value]);

  useEffect(() => {
    const ta = internalTaRef.current;
    if (!ta) return;
    const updateWidth = () => {
      setTaClientWidth(ta.clientWidth);
    };
    updateWidth();
    const ro = new ResizeObserver(updateWidth);
    ro.observe(ta);
    return () => ro.disconnect();
  }, [wrap]);

  useLayoutEffect(() => {
    if (!wrap) {
      setLineHeights(null);
      return;
    }
    const mirror = mirrorRef.current;
    if (!mirror || taClientWidth <= 0) return;
    mirror.style.width = `${taClientWidth}px`;
    const children = mirror.children;
    const heights = new Array<number>(children.length);
    for (let i = 0; i < children.length; i++) {
      heights[i] = (children[i] as HTMLElement).offsetHeight || LINE_HEIGHT_PX;
    }
    setLineHeights(heights);
  }, [wrap, lines, taClientWidth]);

  const syncScroll = () => {
    if (gutterRef.current && internalTaRef.current) {
      gutterRef.current.scrollTop = internalTaRef.current.scrollTop;
    }
  };

  return (
    <div className={'code-editor-body ' + (wrap ? 'is-wrapped' : 'is-nowrap')}>
      <div className="code-line-gutter" ref={gutterRef} aria-hidden="true">
        {lines.map((_, i) => (
          <span
            key={i}
            style={wrap && lineHeights?.[i] ? { height: `${lineHeights[i]}px` } : undefined}
          >
            {i + 1}
          </span>
        ))}
        <div className="code-gutter-bottom-pad" />
      </div>

      <textarea
        ref={setRefs}
        wrap={wrap ? 'soft' : 'off'}
        className={'code-textarea ' + (wrap ? 'is-wrapped' : 'is-nowrap')}
        aria-label={ariaLabel}
        spellCheck={false}
        value={value}
        onScroll={syncScroll}
        onChange={e => onChange(e.target.value)}
        onKeyDown={e => {
          if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'z' && onToggleWrap) {
            e.preventDefault();
            onToggleWrap();
            return;
          }
          onKeyDown?.(e);
        }}
      />

      {wrap && (
        <div className="code-wrap-mirror" ref={mirrorRef} aria-hidden="true">
          {lines.map((line, i) => (
            <div key={i}>{line || '\u00a0'}</div>
          ))}
        </div>
      )}
    </div>
  );
}
