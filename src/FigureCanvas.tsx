import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Palette, Eye, EyeOff, RotateCcw, Check, X, Type, LoaderCircle, Code2, Sliders
} from 'lucide-react';
import { api } from './api';
import { useI18n } from './i18n';
import type {
  Analysis, FigureAspectPreset, FigureLayoutMeta, FigureOptions, FigurePaletteId, FigureSeriesHotspot
} from './types';

const JOURNAL_PALETTES: {
  id: FigurePaletteId;
  zh: string;
  en: string;
  colors: string[];
}[] = [
  { id: 'nature', zh: 'Nature (NPG)', en: 'Nature (NPG)', colors: ['#3C5488', '#00A087', '#E64B35', '#4DBBD5', '#8491B4', '#F39B7F'] },
  { id: 'nejm', zh: 'NEJM', en: 'NEJM', colors: ['#0072B5', '#BC3C29', '#E18727', '#20854E', '#7876B1', '#6F99AD'] },
  { id: 'lancet', zh: 'Lancet', en: 'Lancet', colors: ['#00468B', '#ED0000', '#42B540', '#0099B4', '#925E9F', '#AD002A'] },
  { id: 'jama', zh: 'JAMA', en: 'JAMA', colors: ['#374E55', '#DF8F44', '#00A1D5', '#B24745', '#79AF97', '#6A6599'] },
  { id: 'blue_green', zh: '清朗蓝绿', en: 'Blue-Green', colors: ['#2B6CB0', '#2F855A', '#0987A0', '#38A169', '#3182CE', '#2C7A7B'] },
  { id: 'monochrome', zh: '黑白墨阶', en: 'Monochrome', colors: ['#18181B', '#71717A', '#A1A1AA', '#3F3F46', '#D4D4D8', '#52525B'] },
  { id: 'okabe_ito', zh: '色盲友好', en: 'Okabe-Ito', colors: ['#0072B2', '#D55E00', '#009E73', '#8A5E9A', '#6F5F2A', '#405C88'] },
  { id: 'clinsaber', zh: '松墨经典', en: 'ClinSaber Pine', colors: ['#216957', '#C38B43', '#326A96', '#8E5A9E', '#B84A39', '#0F766E'] }
];

const QUICK_SWATCHES = [
  '#3C5488', '#00A087', '#E64B35', '#4DBBD5',
  '#0072B5', '#BC3C29', '#00468B', '#2B6CB0',
  '#2F855A', '#DF8F44', '#18181B', '#71717A'
];

const STRUCTURAL_LABEL_ZH: Record<string, string> = {
  'HR & 95% CI': 'HR 点估计与 95% CI',
  'Null Line (HR=1)': '无效参考线 (HR=1)',
  'OR & 95% CI': 'OR 点估计与 95% CI',
  'Null Line (OR=1)': '无效参考线 (OR=1)',
  'ROC Curve': 'ROC 诊断曲线',
  'Optimal Cut-off': '最佳截断点',
  'Positive (+1)': '正相关色阶 (+1)',
  'Negative (-1)': '负相关色阶 (-1)',
  'Raw Observations': '原始观测值',
  'Random-Intercept BLUP': '随机截距拟合 (BLUP)',
  'Included Flow': '主入组流程框',
  'Excluded Branch': '排除分支框',
  'Covariate Bars': '协变量条形',
  'P = 0.05 Threshold': 'P=0.05 阈值线'
};

function localizeSeriesLabel(label: string, lang: string) {
  if (lang === 'zh' && STRUCTURAL_LABEL_ZH[label]) return STRUCTURAL_LABEL_ZH[label];
  return label;
}

function inferFallbackSeries(a: Analysis, activeColors: string[], t: (zh: string, en: string) => string): FigureSeriesHotspot[] {
  const rows = a.rows || [];
  let labels: { label: string; count: number | null; positioned?: boolean }[] = [];

  if (a.type === 'cox_forest') {
    labels = [
      { label: t('HR 点估计与 95% CI', 'HR & 95% CI'), count: null },
      { label: t('无效参考线 (HR=1)', 'Null Line (HR=1)'), count: null }
    ];
  } else if (a.type === 'logistic_forest') {
    labels = [
      { label: t('OR 点估计与 95% CI', 'OR & 95% CI'), count: null },
      { label: t('无效参考线 (OR=1)', 'Null Line (OR=1)'), count: null }
    ];
  } else if (a.type === 'roc_auc') {
    labels = [
      { label: t('ROC 诊断曲线', 'ROC Curve'), count: null },
      { label: t('最佳截断点', 'Optimal Cut-off'), count: null }
    ];
  } else if (a.type === 'correlation_matrix') {
    labels = [
      { label: t('正相关色阶 (+1)', 'Positive (+1)'), count: null },
      { label: t('负相关色阶 (-1)', 'Negative (-1)'), count: null }
    ];
  } else if (a.type === 'mixed_repeated') {
    labels = [
      { label: t('原始观测值', 'Raw Observations'), count: null },
      { label: t('随机截距拟合 (BLUP)', 'Random-Intercept BLUP'), count: null }
    ];
  } else if (a.type === 'consort_flow') {
    labels = [
      { label: t('主入组流程框', 'Included Flow'), count: null },
      { label: t('排除分支框', 'Excluded Branch'), count: null }
    ];
  } else if (a.type === 'table1_sci') {
    labels = [
      { label: t('协变量条形', 'Covariate Bars'), count: null },
      { label: t('P=0.05 阈值线', 'P = 0.05 Threshold'), count: null }
    ];
  } else if (['descriptive', 'histogram', 'boxplot', 'scatter', 'bar', 'line', 'density', 'ecdf'].includes(a.type)) {
    labels = [{ label: a.fieldX || t('主数据图层', 'Primary Data Layer'), count: null }];
  } else if (rows.length) {
    const first = rows[0];
    if (typeof first.Comparison === 'string') {
      const parts = String(first.Comparison).split(/\s+vs\s+/i);
      for (const part of parts) {
        const m = /^(.+?)\s*\(n\s*=\s*(\d+)\)\s*$/i.exec(part.trim());
        if (m) labels.push({ label: m[1].trim(), count: Number(m[2]), positioned: a.type === 'hypothesis_test' });
      }
    } else if ('group' in first) {
      for (const r of rows.slice(0, 6)) {
        if (r.group) labels.push({ label: String(r.group), count: typeof r.N === 'number' ? r.N : null });
      }
    }
  }

  if (!labels.length) {
    labels = [
      { label: t('主视觉色', 'Primary Color'), count: null },
      { label: t('辅助对比色', 'Accent Color'), count: null }
    ];
  }

  const n = labels.length;
  return labels.map((item, idx) => {
    const bandW = Math.min(0.24, 0.72 / Math.max(1, n));
    const center = 0.18 + ((idx + 0.5) / Math.max(1, n)) * 0.76;
    return {
      index: idx,
      label: item.label,
      count: item.count,
      color: activeColors[idx % activeColors.length] || '#0072B2',
      positioned: Boolean(item.positioned),
      box: {
        left: Math.max(0.14, center - bandW / 2),
        top: 0.22,
        width: bandW,
        height: 0.52
      }
    };
  });
}

type ActivePopover =
  | { kind: 'region'; region: 'title' | 'xAxis' | 'yAxis' | 'caption' }
  | { kind: 'series'; index: number; source: 'canvas' | 'drawer' };

export default function FigureCanvas({
  a,
  scope,
  url,
  busy,
  onApplyStyle,
  onOpenScript
}: {
  a: Analysis;
  scope: string;
  url: string;
  busy: boolean;
  onApplyStyle: (nextOptions: FigureOptions | null) => Promise<void>;
  onOpenScript: () => void;
}) {
  const { lang, t } = useI18n();
  const [studioOpen, setStudioOpen] = useState(false);
  const [layout, setLayout] = useState<FigureLayoutMeta | null>(null);
  const [popover, setPopover] = useState<ActivePopover | null>(null);

  // Local draft states for inline popover editing
  const [draftText, setDraftText] = useState('');
  const [draftUnit, setDraftUnit] = useState('');
  const [draftYMin, setDraftYMin] = useState('');
  const [draftYMax, setDraftYMax] = useState('');
  const [draftHex, setDraftHex] = useState('#3C5488');

  const opts = a.figureOptions || {};
  const [fillAlpha, setFillAlpha] = useState(opts.fillAlpha ?? (a.type === 'hypothesis_test' ? 0.14 : 0.18));
  const [pointSize, setPointSize] = useState(opts.pointSize ?? 1);
  const [lineWidth, setLineWidth] = useState(opts.lineWidth ?? 1);
  const [fontScale, setFontScale] = useState(opts.fontScale ?? 1);

  const sliderTimer = useRef<number | null>(null);

  useEffect(() => {
    const cur = a.figureOptions || {};
    setFillAlpha(cur.fillAlpha ?? (a.type === 'hypothesis_test' ? 0.14 : 0.18));
    setPointSize(cur.pointSize ?? 1);
    setLineWidth(cur.lineWidth ?? 1);
    setFontScale(cur.fontScale ?? 1);
  }, [a.id, a.updated, a.type, a.figureOptions]);

  useEffect(() => {
    let cancelled = false;
    setPopover(null);
    api<FigureLayoutMeta>(`${scope}/analyses/${a.id}/figure-layout.json?v=${encodeURIComponent(a.updated)}`)
      .then(meta => {
        if (!cancelled) setLayout(meta || { fallback: true });
      })
      .catch(() => {
        if (!cancelled) setLayout({ fallback: true });
      });
    return () => { cancelled = true; };
  }, [scope, a.id, a.runId, a.updated]);

  const defaultPaletteId: FigurePaletteId = a.type === 'hypothesis_test' ? 'okabe_ito' : 'clinsaber';
  const activePaletteId: FigurePaletteId = (opts.palette && opts.palette !== 'default') ? opts.palette : defaultPaletteId;

  const resolvedColors = useMemo(() => {
    const pal = JOURNAL_PALETTES.find(p => p.id === activePaletteId)?.colors || JOURNAL_PALETTES[0].colors;
    const base = [...pal];
    if (Array.isArray(opts.customColors)) {
      opts.customColors.forEach((hex, i) => {
        if (hex && /^#[0-9A-Fa-f]{6}$/.test(hex)) {
          if (i < base.length) base[i] = hex.toUpperCase();
          else base.push(hex.toUpperCase());
        }
      });
    }
    return base;
  }, [activePaletteId, opts.customColors]);

  const seriesList: FigureSeriesHotspot[] = useMemo(() => {
    if (layout && !layout.fallback && Array.isArray(layout.series) && layout.series.length > 0) {
      return layout.series.map((s, idx) => ({
        ...s,
        label: localizeSeriesLabel(s.label, lang),
        color: (opts.customColors?.[idx] && /^#[0-9A-Fa-f]{6}$/.test(opts.customColors[idx]))
          ? opts.customColors[idx].toUpperCase()
          : (s.color || resolvedColors[idx % resolvedColors.length])
      }));
    }
    return inferFallbackSeries(a, resolvedColors, t);
  }, [layout, a, opts.customColors, resolvedColors, lang, t]);

  // Only series with true data-space coordinates (e.g. boxplots) render clickable zones on the figure itself
  const positionedSeries = useMemo(() => seriesList.filter(s => s.positioned), [seriesList]);

  const regions = useMemo(() => {
    if (layout && !layout.fallback && layout.regions) return layout.regions;
    return {
      title: { left: 0.13, top: 0.012, width: 0.82, height: 0.135, text: opts.title ?? a.name, visible: true },
      yAxis: { left: 0.008, top: 0.16, width: 0.115, height: 0.66, text: opts.yLabel ?? '', visible: opts.showYAxis ?? true },
      xAxis: { left: 0.13, top: 0.825, width: 0.82, height: 0.11, text: opts.xLabel ?? '', visible: opts.showXAxis ?? true },
      caption: { left: 0.13, top: 0.938, width: 0.82, height: 0.052, text: opts.caption ?? '', visible: opts.showCaption ?? true }
    };
  }, [layout, opts, a.name]);

  const isCustomScript = a.type === 'custom';
  const showX = opts.showXAxis ?? true;
  const showY = opts.showYAxis ?? true;
  const bothAxesHidden = !showX && !showY;
  const showGrid = opts.showGrid ?? true;
  const showPoints = opts.showPoints ?? true;
  const showStats = opts.showStats ?? true;
  const showCounts = opts.showCounts ?? true;
  const showCaption = opts.showCaption ?? (a.type === 'hypothesis_test');
  const frameStyle = opts.frameStyle ?? (bothAxesHidden ? 'n' : 'l');
  const aspectPreset: FigureAspectPreset = opts.aspectPreset ?? 'auto';

  const hasCustomStyle = Boolean(
    a.figureOptions && Object.keys(a.figureOptions).some(k => k !== 'language' && a.figureOptions![k as keyof FigureOptions] !== undefined)
  );

  async function patchStyle(patch: Partial<FigureOptions>, clearCustomColors = false) {
    const base: FigureOptions = { language: opts.language || (lang === 'en' ? 'en' : 'zh'), ...opts };
    if (clearCustomColors) delete base.customColors;
    const next: FigureOptions = { ...base, ...patch };
    await onApplyStyle(next);
  }

  function scheduleSliderPatch(patch: Partial<FigureOptions>) {
    if (sliderTimer.current) window.clearTimeout(sliderTimer.current);
    sliderTimer.current = window.setTimeout(() => {
      void patchStyle(patch);
    }, 260);
  }

  function openRegionPopover(region: 'title' | 'xAxis' | 'yAxis' | 'caption') {
    if (isCustomScript || busy || a.syncing) return;
    const regText = regions[region]?.text || '';
    if (region === 'title') setDraftText(opts.title !== undefined ? opts.title : regText);
    if (region === 'xAxis') setDraftText(opts.xLabel !== undefined ? opts.xLabel : regText);
    if (region === 'yAxis') {
      setDraftText(opts.yLabel !== undefined ? opts.yLabel : regText);
      setDraftUnit(opts.unit !== undefined ? opts.unit : '');
      setDraftYMin(opts.yMin !== undefined && opts.yMin !== null ? String(opts.yMin) : '');
      setDraftYMax(opts.yMax !== undefined && opts.yMax !== null ? String(opts.yMax) : '');
    }
    if (region === 'caption') setDraftText(opts.caption !== undefined ? opts.caption : regText);
    setPopover({ kind: 'region', region });
  }

  function openSeriesPopover(index: number, source: 'canvas' | 'drawer') {
    if (isCustomScript || busy || a.syncing) return;
    if (popover?.kind === 'series' && popover.index === index && popover.source === source) {
      setPopover(null);
      return;
    }
    const target = seriesList[index];
    setDraftHex(target?.color || resolvedColors[index % resolvedColors.length] || '#3C5488');
    setPopover({ kind: 'series', index, source });
  }

  async function applySeriesColor(index: number, hexColor: string) {
    const cleaned = hexColor.trim().toUpperCase();
    if (!/^#[0-9A-F]{6}$/.test(cleaned)) return;
    setDraftHex(cleaned);
    const count = Math.max(seriesList.length, index + 1);
    const nextCustom = Array.from({ length: count }, (_, i) => {
      if (i === index) return cleaned;
      return opts.customColors?.[i] || seriesList[i]?.color || resolvedColors[i % resolvedColors.length];
    });
    await patchStyle({ customColors: nextCustom });
  }

  async function submitRegionPopover() {
    if (!popover || popover.kind !== 'region') return;
    const r = popover.region;
    setPopover(null);
    if (r === 'title') {
      await patchStyle({ title: draftText.trim() });
    } else if (r === 'xAxis') {
      await patchStyle({ xLabel: draftText.trim(), showXAxis: true });
    } else if (r === 'yAxis') {
      const yMinVal = draftYMin.trim() === '' ? null : Number(draftYMin);
      const yMaxVal = draftYMax.trim() === '' ? null : Number(draftYMax);
      await patchStyle({
        yLabel: draftText.trim(),
        ...(draftUnit.trim() !== '' || opts.unit !== undefined ? { unit: draftUnit.trim() } : {}),
        showYAxis: true,
        yMin: yMinVal !== null && Number.isFinite(yMinVal) ? yMinVal : null,
        yMax: yMaxVal !== null && Number.isFinite(yMaxVal) ? yMaxVal : null
      });
    } else if (r === 'caption') {
      await patchStyle({ caption: draftText.trim(), showCaption: Boolean(draftText.trim()) });
    }
  }

  const activeCanvasSeries = popover?.kind === 'series' && popover.source === 'canvas' ? seriesList[popover.index] : null;

  return (
    <div className={`figure-canvas-shell${studioOpen ? ' studio-open' : ''}`}>
      <div className="figure-stage-column">
        <div className="figure-stage-bar">
          {studioOpen && !isCustomScript ? (
            <span className="figure-canvas-hint">
              {positionedSeries.length > 0
                ? t('画布编辑已开启：点击图上标题、坐标轴或箱体即可原地修改', 'Canvas editing active: click any title, axis, or box on the chart to edit')
                : t('画布编辑已开启：点击图上标题或坐标轴可原地改字，配色可在右侧面板切换', 'Canvas editing active: click title or axes on the chart to edit; adjust colors on the right')}
            </span>
          ) : <span />}
          <div className="figure-stage-bar-right">
            {(busy || a.syncing) && (
              <span className="figure-rerender-pill">
                <LoaderCircle size={12} className="spin" />
                {t('R 渲染中…', 'Rendering in R…')}
              </span>
            )}
            <button
              type="button"
              className={`figure-studio-toggle${studioOpen ? ' active' : ''}`}
              aria-expanded={studioOpen}
              onClick={() => {
                setStudioOpen(v => {
                  if (v) setPopover(null);
                  return !v;
                });
              }}
            >
              <Palette size={13} />
              <span>{t('外观画布', 'Figure Studio')}</span>
              {hasCustomStyle && <i className="figure-custom-dot" aria-hidden="true" />}
            </button>
          </div>
        </div>

        <div className="figure-stage-viewport">
          <div className="figure-stage-inner">
            <img src={url + '/figure.svg?v=' + encodeURIComponent(a.updated)} alt={a.name} />

            {studioOpen && !isCustomScript && (
              <div className="figure-hotspot-layer" aria-label={t('可交互图表热区', 'Interactive figure hotspots')}>
                {regions.title && (
                  <button
                    type="button"
                    className={`figure-hotspot region-hotspot${popover?.kind === 'region' && popover.region === 'title' ? ' active' : ''}`}
                    style={{
                      left: `${regions.title.left * 100}%`,
                      top: `${regions.title.top * 100}%`,
                      width: `${regions.title.width * 100}%`,
                      height: `${regions.title.height * 100}%`
                    }}
                    title={t('点击修改主标题', 'Click to edit title')}
                    onClick={() => openRegionPopover('title')}
                  >
                    <span className="hotspot-tag"><Type size={10} />{t('标题', 'Title')}</span>
                  </button>
                )}

                {regions.yAxis && (
                  <button
                    type="button"
                    className={`figure-hotspot region-hotspot${!showY ? ' muted-axis' : ''}${popover?.kind === 'region' && popover.region === 'yAxis' ? ' active' : ''}`}
                    style={{
                      left: `${regions.yAxis.left * 100}%`,
                      top: `${regions.yAxis.top * 100}%`,
                      width: `${regions.yAxis.width * 100}%`,
                      height: `${regions.yAxis.height * 100}%`
                    }}
                    title={t('点击编辑或隐藏纵坐标轴', 'Click to edit or hide Y-axis')}
                    onClick={() => openRegionPopover('yAxis')}
                  >
                    <span className="hotspot-tag">{showY ? t('纵轴', 'Y-Axis') : t('恢复纵轴', 'Show Y')}</span>
                  </button>
                )}

                {regions.xAxis && (
                  <button
                    type="button"
                    className={`figure-hotspot region-hotspot${!showX ? ' muted-axis' : ''}${popover?.kind === 'region' && popover.region === 'xAxis' ? ' active' : ''}`}
                    style={{
                      left: `${regions.xAxis.left * 100}%`,
                      top: `${regions.xAxis.top * 100}%`,
                      width: `${regions.xAxis.width * 100}%`,
                      height: `${regions.xAxis.height * 100}%`
                    }}
                    title={t('点击编辑或隐藏横坐标轴', 'Click to edit or hide X-axis')}
                    onClick={() => openRegionPopover('xAxis')}
                  >
                    <span className="hotspot-tag">{showX ? t('横轴', 'X-Axis') : t('恢复横轴', 'Show X')}</span>
                  </button>
                )}

                {regions.caption && (showCaption || opts.caption) && (
                  <button
                    type="button"
                    className={`figure-hotspot region-hotspot${popover?.kind === 'region' && popover.region === 'caption' ? ' active' : ''}`}
                    style={{
                      left: `${regions.caption.left * 100}%`,
                      top: `${regions.caption.top * 100}%`,
                      width: `${regions.caption.width * 100}%`,
                      height: `${regions.caption.height * 100}%`
                    }}
                    title={t('点击编辑或隐藏底部图注', 'Click to edit or hide caption')}
                    onClick={() => openRegionPopover('caption')}
                  >
                    <span className="hotspot-tag">{t('图注', 'Caption')}</span>
                  </button>
                )}

                {positionedSeries.map(s => (
                  <button
                    key={s.index}
                    type="button"
                    className={`figure-hotspot series-hotspot${popover?.kind === 'series' && popover.index === s.index ? ' active' : ''}`}
                    style={{
                      left: `${s.box.left * 100}%`,
                      top: `${s.box.top * 100}%`,
                      width: `${s.box.width * 100}%`,
                      height: `${s.box.height * 100}%`
                    }}
                    title={t(`点击修改「${s.label}」颜色`, `Click to change "${s.label}" color`)}
                    onClick={() => openSeriesPopover(s.index, 'canvas')}
                  >
                    <span className="hotspot-tag">
                      <i className="swatch-mini" style={{ background: s.color }} />
                      {s.label}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {studioOpen && popover?.kind === 'region' && (
              <div
                className="figure-inline-popover"
                role="dialog"
                aria-label={t('图表标注编辑', 'Edit figure label')}
                onKeyDown={e => {
                  if (e.key === 'Escape') setPopover(null);
                  if (e.key === 'Enter') { e.preventDefault(); void submitRegionPopover(); }
                }}
              >
                <div className="popover-head">
                  <strong>
                    {popover.region === 'title' && t('编辑主标题', 'Edit Main Title')}
                    {popover.region === 'yAxis' && t('纵坐标轴与范围', 'Y-Axis Label & Range')}
                    {popover.region === 'xAxis' && t('横坐标轴与分组标注', 'X-Axis Label & Counts')}
                    {popover.region === 'caption' && t('底部方法学图注', 'Methodology Caption')}
                  </strong>
                  <button type="button" className="icon-close" onClick={() => setPopover(null)} aria-label={t('关闭', 'Close')}>
                    <X size={13} />
                  </button>
                </div>

                <label className="popover-field">
                  <span>{t('显示文本', 'Label text')}</span>
                  <input
                    autoFocus
                    value={draftText}
                    placeholder={t('留空则不显示文字', 'Leave empty to hide label')}
                    onChange={e => setDraftText(e.target.value)}
                  />
                </label>

                {popover.region === 'yAxis' && (
                  <>
                    {a.type === 'hypothesis_test' && (
                      <label className="popover-field">
                        <span>{t('量纲单位（自动防重复括号）', 'Measurement unit')}</span>
                        <input
                          value={draftUnit}
                          placeholder={t('如：突变数/Mb 或 mut/Mb', 'e.g., mut/Mb or %')}
                          onChange={e => setDraftUnit(e.target.value)}
                        />
                      </label>
                    )}
                    <div className="popover-two-col">
                      <label className="popover-field">
                        <span>{t('Y 最小值', 'Y min')}</span>
                        <input
                          type="number"
                          step="any"
                          value={draftYMin}
                          placeholder={t('自动', 'Auto')}
                          onChange={e => setDraftYMin(e.target.value)}
                        />
                      </label>
                      <label className="popover-field">
                        <span>{t('Y 最大值', 'Y max')}</span>
                        <input
                          type="number"
                          step="any"
                          value={draftYMax}
                          placeholder={t('自动', 'Auto')}
                          onChange={e => setDraftYMax(e.target.value)}
                        />
                      </label>
                    </div>
                  </>
                )}

                <div className="popover-actions">
                  {popover.region === 'yAxis' && (
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => { setPopover(null); void patchStyle({ showYAxis: !showY }); }}
                    >
                      {showY ? <EyeOff size={12} /> : <Eye size={12} />}
                      {showY ? t('隐藏纵轴', 'Hide Y-axis') : t('显示纵轴', 'Show Y-axis')}
                    </button>
                  )}
                  {popover.region === 'xAxis' && (
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => { setPopover(null); void patchStyle({ showXAxis: !showX }); }}
                    >
                      {showX ? <EyeOff size={12} /> : <Eye size={12} />}
                      {showX ? t('隐藏横轴', 'Hide X-axis') : t('显示横轴', 'Show X-axis')}
                    </button>
                  )}
                  {(popover.region === 'title' || popover.region === 'caption') && (
                    <button
                      type="button"
                      className="button compact"
                      onClick={() => {
                        const reg = popover.region;
                        setPopover(null);
                        void patchStyle(reg === 'title' ? { title: '' } : { showCaption: false });
                      }}
                    >
                      <EyeOff size={12} />
                      {t('隐藏此项', 'Hide')}
                    </button>
                  )}
                  <button type="button" className="button primary compact" onClick={() => void submitRegionPopover()}>
                    <Check size={12} />{t('应用', 'Apply')}
                  </button>
                </div>
              </div>
            )}

            {studioOpen && popover?.kind === 'series' && popover.source === 'canvas' && activeCanvasSeries && (
              <div
                className="figure-inline-popover"
                role="dialog"
                aria-label={t('分组颜色选择', 'Series color picker')}
                onKeyDown={e => { if (e.key === 'Escape') setPopover(null); }}
              >
                <div className="popover-head">
                  <strong>
                    <i className="swatch-mini" style={{ background: draftHex }} />
                    {activeCanvasSeries.label}
                    {activeCanvasSeries.count != null ? ` (n = ${activeCanvasSeries.count})` : ''}
                  </strong>
                  <button type="button" className="icon-close" onClick={() => setPopover(null)} aria-label={t('关闭', 'Close')}>
                    <X size={13} />
                  </button>
                </div>

                <div className="swatch-grid">
                  {QUICK_SWATCHES.map(hex => (
                    <button
                      key={hex}
                      type="button"
                      className={`swatch-cell${draftHex.toUpperCase() === hex ? ' selected' : ''}`}
                      style={{ background: hex }}
                      title={hex}
                      aria-label={hex}
                      onClick={() => void applySeriesColor(popover.index, hex)}
                    />
                  ))}
                </div>

                <div className="custom-hex-row">
                  <input
                    type="color"
                    aria-label={t('拾色器', 'Color picker')}
                    value={/^#[0-9A-Fa-f]{6}$/.test(draftHex) ? draftHex : '#3C5488'}
                    onChange={e => void applySeriesColor(popover.index, e.target.value)}
                  />
                  <input
                    type="text"
                    className="hex-text-input"
                    aria-label={t('十六进制色值', 'Hex color code')}
                    value={draftHex}
                    maxLength={7}
                    onChange={e => setDraftHex(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' && /^#[0-9A-Fa-f]{6}$/.test(draftHex.trim())) {
                        void applySeriesColor(popover.index, draftHex);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="button primary compact"
                    disabled={!/^#[0-9A-Fa-f]{6}$/.test(draftHex.trim())}
                    onClick={() => void applySeriesColor(popover.index, draftHex)}
                  >
                    {t('确定', 'OK')}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {studioOpen && (
        <aside className="figure-studio-drawer" aria-label={t('统计图外观画布面板', 'Statistical figure style studio')}>
          {isCustomScript ? (
            <div className="studio-custom-notice">
              <p>{t('此图表由自定义 R 脚本生成。你可以直接在下方可编辑 R 代码区调整任意绘图指令并保持随表同步。', 'This figure is rendered from a custom R script. Edit the R code directly below while preserving live cohort sync.')}</p>
              <button type="button" className="button primary compact" onClick={onOpenScript}>
                <Code2 size={13} />{t('打开可编辑 R 脚本', 'Open Editable R Script')}
              </button>
            </div>
          ) : (
            <>
              <section className="studio-section">
                <div className="studio-section-head">
                  <span>{t('顶刊配色主题', 'Journal Palettes')}</span>
                </div>
                <div className="palette-pill-grid">
                  {JOURNAL_PALETTES.map(pal => {
                    const isSelected = !opts.customColors?.length && activePaletteId === pal.id;
                    return (
                      <button
                        key={pal.id}
                        type="button"
                        disabled={busy || a.syncing}
                        className={`palette-pill${isSelected ? ' selected' : ''}`}
                        onClick={() => void patchStyle({ palette: pal.id }, true)}
                      >
                        <span className="palette-dots" aria-hidden="true">
                          {pal.colors.slice(0, 3).map(c => <i key={c} style={{ background: c }} />)}
                        </span>
                        <span className="palette-name">{lang === 'en' ? pal.en : pal.zh}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="studio-section">
                <div className="studio-section-head">
                  <span>{t('逐组 / 图层颜色', 'Series & Layer Colors')}</span>
                </div>
                <div className="series-chip-list">
                  {seriesList.map(s => {
                    const expanded = popover?.kind === 'series' && popover.index === s.index && popover.source === 'drawer';
                    return (
                      <div key={s.index} className="series-chip-item">
                        <button
                          type="button"
                          disabled={busy || a.syncing}
                          className={`series-color-chip${expanded ? ' active' : ''}`}
                          onClick={() => openSeriesPopover(s.index, 'drawer')}
                        >
                          <i style={{ background: s.color }} />
                          <span>{s.label}{s.count != null ? ` (n=${s.count})` : ''}</span>
                          <small>{s.color}</small>
                        </button>
                        {expanded && (
                          <div className="drawer-inline-color-picker">
                            <div className="swatch-grid">
                              {QUICK_SWATCHES.map(hex => (
                                <button
                                  key={hex}
                                  type="button"
                                  className={`swatch-cell${draftHex.toUpperCase() === hex ? ' selected' : ''}`}
                                  style={{ background: hex }}
                                  title={hex}
                                  aria-label={hex}
                                  onClick={() => void applySeriesColor(s.index, hex)}
                                />
                              ))}
                            </div>
                            <div className="custom-hex-row">
                              <input
                                type="color"
                                aria-label={t('拾色器', 'Color picker')}
                                value={/^#[0-9A-Fa-f]{6}$/.test(draftHex) ? draftHex : '#3C5488'}
                                onChange={e => void applySeriesColor(s.index, e.target.value)}
                              />
                              <input
                                type="text"
                                className="hex-text-input"
                                aria-label={t('十六进制色值', 'Hex color code')}
                                value={draftHex}
                                maxLength={7}
                                onChange={e => setDraftHex(e.target.value)}
                                onKeyDown={e => {
                                  if (e.key === 'Enter' && /^#[0-9A-Fa-f]{6}$/.test(draftHex.trim())) {
                                    void applySeriesColor(s.index, draftHex);
                                  }
                                }}
                              />
                              <button
                                type="button"
                                className="button primary compact"
                                disabled={!/^#[0-9A-Fa-f]{6}$/.test(draftHex.trim())}
                                onClick={() => void applySeriesColor(s.index, draftHex)}
                              >
                                {t('确定', 'OK')}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="studio-section">
                <div className="studio-section-head">
                  <span>{t('坐标轴与图层', 'Axes & Layers')}</span>
                </div>
                <div className="layer-toggle-grid">
                  <button
                    type="button"
                    disabled={busy || a.syncing}
                    className={`layer-toggle-btn${bothAxesHidden ? ' active' : ''}`}
                    onClick={() => void patchStyle(
                      bothAxesHidden
                        ? { showXAxis: true, showYAxis: true, frameStyle: 'l' }
                        : { showXAxis: false, showYAxis: false, frameStyle: 'n' }
                    )}
                  >
                    {bothAxesHidden ? <Eye size={12} /> : <EyeOff size={12} />}
                    <span>{bothAxesHidden ? t('恢复横纵坐标轴', 'Restore Axes') : t('一键去横纵坐标轴', 'Remove Both Axes')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={busy || a.syncing}
                    className={`layer-toggle-btn${showX ? ' active' : ''}`}
                    onClick={() => void patchStyle({ showXAxis: !showX })}
                  >
                    <span>{t('横轴 X', 'X-Axis')}</span>
                    <small>{showX ? 'ON' : 'OFF'}</small>
                  </button>
                  <button
                    type="button"
                    disabled={busy || a.syncing}
                    className={`layer-toggle-btn${showY ? ' active' : ''}`}
                    onClick={() => void patchStyle({ showYAxis: !showY })}
                  >
                    <span>{t('纵轴 Y', 'Y-Axis')}</span>
                    <small>{showY ? 'ON' : 'OFF'}</small>
                  </button>
                  <button
                    type="button"
                    disabled={busy || a.syncing}
                    className={`layer-toggle-btn${showGrid ? ' active' : ''}`}
                    onClick={() => void patchStyle({ showGrid: !showGrid })}
                  >
                    <span>{t('辅助网格', 'Gridlines')}</span>
                    <small>{showGrid ? 'ON' : 'OFF'}</small>
                  </button>
                  <button
                    type="button"
                    disabled={busy || a.syncing}
                    className={`layer-toggle-btn${showPoints ? ' active' : ''}`}
                    onClick={() => void patchStyle({ showPoints: !showPoints })}
                  >
                    <span>{t('数据点标记', 'Data Marks')}</span>
                    <small>{showPoints ? 'ON' : 'OFF'}</small>
                  </button>
                  <button
                    type="button"
                    disabled={busy || a.syncing}
                    className={`layer-toggle-btn${showStats ? ' active' : ''}`}
                    onClick={() => void patchStyle({ showStats: !showStats })}
                  >
                    <span>{t('检验 P 值标注', 'Stats / P-Value')}</span>
                    <small>{showStats ? 'ON' : 'OFF'}</small>
                  </button>
                  <button
                    type="button"
                    disabled={busy || a.syncing}
                    className={`layer-toggle-btn${showCounts ? ' active' : ''}`}
                    onClick={() => void patchStyle({ showCounts: !showCounts })}
                  >
                    <span>{t('样本量 (n)', 'Sample n')}</span>
                    <small>{showCounts ? 'ON' : 'OFF'}</small>
                  </button>
                  {a.type === 'hypothesis_test' && (
                    <button
                      type="button"
                      disabled={busy || a.syncing}
                      className={`layer-toggle-btn${showCaption ? ' active' : ''}`}
                      onClick={() => void patchStyle({ showCaption: !showCaption })}
                    >
                      <span>{t('底部图注', 'Caption')}</span>
                      <small>{showCaption ? 'ON' : 'OFF'}</small>
                    </button>
                  )}
                </div>
              </section>

              <section className="studio-section">
                <div className="studio-section-head">
                  <span>{t('边框与画布比例', 'Frame & Aspect Ratio')}</span>
                </div>
                <div className="segmented-row" role="group" aria-label={t('坐标边框样式', 'Axis frame style')}>
                  {([
                    ['l', t('L 型三线', 'L-Frame')],
                    ['o', t('全框', 'Full Box')],
                    ['n', t('无框', 'No Frame')]
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      disabled={busy || a.syncing}
                      className={frameStyle === val ? 'selected' : ''}
                      onClick={() => void patchStyle({ frameStyle: val })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="segmented-row" role="group" aria-label={t('画布宽高比', 'Canvas aspect ratio')}>
                  {([
                    ['auto', t('自适应', 'Auto')],
                    ['journal_4_3', '4 : 3'],
                    ['wide_16_9', '16 : 9'],
                    ['square_1_1', '1 : 1']
                  ] as const).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      disabled={busy || a.syncing}
                      className={aspectPreset === val ? 'selected' : ''}
                      onClick={() => void patchStyle({ aspectPreset: val })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </section>

              <section className="studio-section">
                <div className="studio-section-head">
                  <span><Sliders size={11} /> {t('几何与字号微调', 'Geometry & Typography')}</span>
                </div>
                <div className="studio-sliders">
                  <label>
                    <span>{t('填充浓度', 'Fill opacity')} <em>{Math.round(fillAlpha * 100)}%</em></span>
                    <input
                      type="range"
                      min={0}
                      max={0.85}
                      step={0.05}
                      disabled={busy || a.syncing}
                      value={fillAlpha}
                      onChange={e => {
                        const v = Number(e.target.value);
                        setFillAlpha(v);
                        scheduleSliderPatch({ fillAlpha: v });
                      }}
                    />
                  </label>
                  <label>
                    <span>{t('散点/标记大小', 'Mark size')} <em>{pointSize.toFixed(2)}×</em></span>
                    <input
                      type="range"
                      min={0.5}
                      max={2.0}
                      step={0.1}
                      disabled={busy || a.syncing}
                      value={pointSize}
                      onChange={e => {
                        const v = Number(e.target.value);
                        setPointSize(v);
                        scheduleSliderPatch({ pointSize: v });
                      }}
                    />
                  </label>
                  <label>
                    <span>{t('线条粗细', 'Line weight')} <em>{lineWidth.toFixed(2)}×</em></span>
                    <input
                      type="range"
                      min={0.6}
                      max={2.4}
                      step={0.1}
                      disabled={busy || a.syncing}
                      value={lineWidth}
                      onChange={e => {
                        const v = Number(e.target.value);
                        setLineWidth(v);
                        scheduleSliderPatch({ lineWidth: v });
                      }}
                    />
                  </label>
                  <label>
                    <span>{t('字号比例', 'Font scale')} <em>{Math.round(fontScale * 100)}%</em></span>
                    <input
                      type="range"
                      min={0.75}
                      max={1.35}
                      step={0.05}
                      disabled={busy || a.syncing}
                      value={fontScale}
                      onChange={e => {
                        const v = Number(e.target.value);
                        setFontScale(v);
                        scheduleSliderPatch({ fontScale: v });
                      }}
                    />
                  </label>
                </div>
              </section>

              <div className="studio-footer">
                <button
                  type="button"
                  className="button compact"
                  disabled={busy || a.syncing || !hasCustomStyle}
                  onClick={() => void onApplyStyle(null)}
                >
                  <RotateCcw size={12} />{t('恢复默认外观', 'Reset Style')}
                </button>
              </div>
            </>
          )}
        </aside>
      )}
    </div>
  );
}
