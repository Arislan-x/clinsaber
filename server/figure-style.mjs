// Embedded in analysis.R so a run can render the same figure outside the workstation.
export const plotDeviceSetup = String.raw`# ClinSaber figure devices
clinsaber_plot_font <- (function() {
  configured <- Sys.getenv("CLINSABER_PLOT_FONT", unset = Sys.getenv("MEDAGI_PLOT_FONT"))
  if (nzchar(configured)) return(configured)
  if (.Platform$OS.type == "windows") {
    families <- c("Microsoft YaHei", "DengXian", "SimHei", "SimSun")
    files <- c("msyh.ttc", "Deng.ttf", "simhei.ttf", "simsun.ttc")
    installed <- file.exists(file.path(Sys.getenv("WINDIR", "C:/Windows"), "Fonts", files))
    if (any(installed)) return(families[which(installed)[1L]])
  } else if (Sys.info()[["sysname"]] == "Darwin") {
    return("PingFang SC")
  } else if (nzchar(Sys.which("fc-list"))) {
    fonts <- suppressWarnings(system2("fc-list", c(":lang=zh-cn", "family"), stdout=TRUE, stderr=FALSE))
    if (length(fonts)) return(trimws(strsplit(fonts[1L], ",", fixed=TRUE)[[1L]][1L]))
  }
  "sans"
})()
clinsaber_svg <- function(..., family=clinsaber_plot_font) {
  grDevices::svg(..., family=family, antialias="gray")
}
clinsaber_png <- function(..., family=clinsaber_plot_font) {
  if (capabilities("cairo")) grDevices::png(..., type="cairo", family=family, antialias="gray")
  else grDevices::png(...)
}
clinsaber_ai <- function(..., family=clinsaber_plot_font) {
  if (capabilities("cairo")) grDevices::cairo_pdf(..., family=family)
  else grDevices::pdf(...)
}
clinsaber_json_str <- function(s) {
  if (length(s) == 0L || is.na(s[1L])) return('""')
  x <- enc2utf8(as.character(s[1L]))
  x <- gsub("\\\\", "\\\\\\\\", x)
  x <- gsub('"', '\\\\"', x)
  x <- gsub("\r", "", x)
  x <- gsub("\n", "\\\\n", x)
  x <- gsub("\t", " ", x)
  paste0('"', x, '"')
}
clinsaber_num_str <- function(v, fallback=0) {
  val <- if (length(v) > 0L && is.finite(v[1L])) as.numeric(v[1L]) else as.numeric(fallback)
  sprintf("%.5f", val)
}
clinsaber_clamp01 <- function(v) pmin(0.995, pmax(0.005, as.numeric(v)))
clinsaber_write_layout <- function(
  kind = "chart",
  width_in = 8,
  height_in = 5,
  title = "",
  subtitle = "",
  xlab = "",
  ylab = "",
  caption = "",
  show_x = TRUE,
  show_y = TRUE,
  show_caption = FALSE,
  groups = character(0),
  counts = integer(0),
  colors = character(0),
  series_x = numeric(0),
  series_ylo = numeric(0),
  series_yhi = numeric(0),
  series_halfw = 0.24
) {
  plt <- tryCatch(par("plt"), error=function(e) c(0.12, 0.94, 0.16, 0.86))
  usr <- tryCatch(par("usr"), error=function(e) c(0, 1, 0, 1))
  xlog <- isTRUE(tryCatch(par("xlog"), error=function(e) FALSE))
  ylog <- isTRUE(tryCatch(par("ylog"), error=function(e) FALSE))
  p_left <- clinsaber_clamp01(plt[1L])
  p_right <- clinsaber_clamp01(plt[2L])
  p_top <- clinsaber_clamp01(1 - plt[4L])
  p_bottom <- clinsaber_clamp01(1 - plt[3L])
  p_w <- max(0.02, p_right - p_left)
  p_h <- max(0.02, p_bottom - p_top)

  map_x <- function(vx) {
    tx <- if (xlog && vx > 0) log10(vx) else vx
    span <- usr[2L] - usr[1L]
    if (!is.finite(span) || abs(span) < 1e-12) return(p_left + p_w * 0.5)
    clinsaber_clamp01(p_left + ((tx - usr[1L]) / span) * p_w)
  }
  map_y <- function(vy) {
    ty <- if (ylog && vy > 0) log10(vy) else vy
    span <- usr[4L] - usr[3L]
    if (!is.finite(span) || abs(span) < 1e-12) return(p_top + p_h * 0.5)
    clinsaber_clamp01(p_bottom - ((ty - usr[3L]) / span) * p_h)
  }

  t_top <- 0.008
  t_h <- max(0.055, p_top - 0.012)
  y_left <- 0.006
  y_w <- max(0.045, p_left - 0.01)
  bot_space <- max(0.05, 1 - p_bottom)
  x_h <- if (isTRUE(show_caption) && nzchar(caption)) bot_space * 0.66 else min(0.18, bot_space * 0.92)
  c_top <- min(0.955, p_bottom + x_h)
  c_h <- max(0.038, 0.992 - c_top)

  box_json <- function(l, t, w, h, txt="", vis=TRUE) {
    sprintf(
      '{"left":%s,"top":%s,"width":%s,"height":%s,"text":%s,"visible":%s}',
      clinsaber_num_str(l), clinsaber_num_str(t),
      clinsaber_num_str(max(0.02, w)), clinsaber_num_str(max(0.02, h)),
      clinsaber_json_str(txt), if (isTRUE(vis)) "true" else "false"
    )
  }

  ng <- length(groups)
  series_items <- character(0)
  if (ng > 0L) {
    has_coords <- length(series_x) == ng && length(series_ylo) == ng && length(series_yhi) == ng
    for (i in seq_len(ng)) {
      col_i <- if (length(colors) >= i && nzchar(colors[i])) colors[i] else "#0072B2"
      cnt_i <- if (length(counts) >= i && is.finite(counts[i])) as.integer(counts[i]) else NA_integer_
      if (has_coords && is.finite(series_x[i]) && is.finite(series_ylo[i]) && is.finite(series_yhi[i])) {
        lx <- map_x(series_x[i] - series_halfw)
        rx <- map_x(series_x[i] + series_halfw)
        ty <- min(map_y(series_ylo[i]), map_y(series_yhi[i]))
        by <- max(map_y(series_ylo[i]), map_y(series_yhi[i]))
        sl <- min(lx, rx)
        sw <- max(0.04, abs(rx - lx))
        st <- max(p_top, ty - 0.015)
        sh <- max(0.05, min(p_bottom, by + 0.015) - st)
      } else {
        band_w <- min(0.22, (p_w * 0.88) / max(1L, ng))
        sl <- p_left + 0.02 + (i - 1L) * (band_w + 0.012)
        st <- p_top + 0.02
        sw <- max(0.06, band_w)
        sh <- 0.075
      }
      cnt_json <- if (is.na(cnt_i)) "null" else as.character(cnt_i)
      series_items <- c(series_items, sprintf(
        '{"index":%d,"label":%s,"count":%s,"color":%s,"positioned":%s,"box":{"left":%s,"top":%s,"width":%s,"height":%s}}',
        i - 1L, clinsaber_json_str(groups[i]), cnt_json, clinsaber_json_str(col_i),
        if (has_coords) "true" else "false",
        clinsaber_num_str(sl), clinsaber_num_str(st), clinsaber_num_str(sw), clinsaber_num_str(sh)
      ))
    }
  }

  json_out <- paste0(
    '{"kind":', clinsaber_json_str(kind),
    ',"widthIn":', clinsaber_num_str(width_in, 8),
    ',"heightIn":', clinsaber_num_str(height_in, 5),
    ',"font":', clinsaber_json_str(clinsaber_plot_font),
    ',"plotBox":{"left":', clinsaber_num_str(p_left),
    ',"top":', clinsaber_num_str(p_top),
    ',"width":', clinsaber_num_str(p_w),
    ',"height":', clinsaber_num_str(p_h), '}',
    ',"regions":{',
      '"title":', box_json(p_left, t_top, p_w, t_h, title, nzchar(title)), ',',
      '"yAxis":', box_json(y_left, p_top, y_w, p_h, ylab, isTRUE(show_y)), ',',
      '"xAxis":', box_json(p_left, p_bottom, p_w, x_h, xlab, isTRUE(show_x)), ',',
      '"caption":', box_json(p_left, c_top, p_w, c_h, caption, isTRUE(show_caption) && nzchar(caption)),
    '}',
    ',"subtitle":', clinsaber_json_str(subtitle),
    ',"series":[', paste(series_items, collapse=","), ']}'
  )
  tryCatch(writeLines(enc2utf8(json_out), "figure-layout.json", useBytes=TRUE), error=function(e) NULL)
}
medagi_plot_font <- clinsaber_plot_font
medagi_svg <- clinsaber_svg
medagi_png <- clinsaber_png
# End ClinSaber figure devices

`;

export function withPlotDevices(script) {
  const clean = withoutPlotDevices(script);
  return plotDeviceSetup + clean;
}

export function withoutPlotDevices(script) {
  for (const [start, end] of [
    ['# ClinSaber figure devices\n', '# End ClinSaber figure devices\n\n'],
    ['# MedAGI figure devices\n', '# End MedAGI figure devices\n\n']
  ]) {
    if (script.startsWith(start)) {
      const at = script.indexOf(end);
      if (at >= 0) return script.slice(at + end.length);
    }
  }
  return script;
}

export const FIGURE_PALETTES = {
  okabe_ito: ['#0072B2', '#D55E00', '#009E73', '#8A5E9A', '#6F5F2A', '#405C88'],
  clinsaber: ['#216957', '#C38B43', '#326A96', '#8E5A9E', '#B84A39', '#0F766E'],
  nature: ['#3C5488', '#00A087', '#E64B35', '#4DBBD5', '#8491B4', '#F39B7F'],
  nejm: ['#0072B5', '#BC3C29', '#E18727', '#20854E', '#7876B1', '#6F99AD'],
  lancet: ['#00468B', '#ED0000', '#42B540', '#0099B4', '#925E9F', '#AD002A'],
  jama: ['#374E55', '#DF8F44', '#00A1D5', '#B24745', '#79AF97', '#6A6599'],
  blue_green: ['#2B6CB0', '#2F855A', '#0987A0', '#38A169', '#3182CE', '#2C7A7B'],
  monochrome: ['#18181B', '#71717A', '#A1A1AA', '#3F3F46', '#D4D4D8', '#52525B']
};

const PALETTE_ALIASES = {
  default: 'default',
  okabe_ito: 'okabe_ito',
  'okabe-ito': 'okabe_ito',
  colorblind: 'okabe_ito',
  clinsaber: 'clinsaber',
  emerald: 'clinsaber',
  nature: 'nature',
  npg: 'nature',
  nature_npg: 'nature',
  nature_emerald: 'nature',
  nejm: 'nejm',
  nejm_navy: 'nejm',
  lancet: 'lancet',
  lancet_cobalt: 'lancet',
  jama: 'jama',
  blue_green: 'blue_green',
  'blue-green': 'blue_green',
  bluegreen: 'blue_green',
  teal: 'blue_green',
  '蓝绿': 'blue_green',
  '蓝绿配色': 'blue_green',
  monochrome: 'monochrome',
  mono: 'monochrome',
  grayscale: 'monochrome',
  greyscale: 'monochrome',
  minimal_ink: 'monochrome',
  '黑白': 'monochrome',
  '黑白灰': 'monochrome'
};

export function normalizeHexColor(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  const m6 = /^#?([0-9a-fA-F]{6})$/.exec(trimmed);
  if (m6) return '#' + m6[1].toUpperCase();
  const m3 = /^#?([0-9a-fA-F]{3})$/.exec(trimmed);
  if (m3) {
    const [r, g, b] = m3[1].toUpperCase().split('');
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return '';
}

export function normalizePaletteName(value) {
  if (typeof value !== 'string') return undefined;
  const key = value.trim().toLowerCase();
  if (!key) return undefined;
  if (PALETTE_ALIASES[key]) return PALETTE_ALIASES[key];
  if (key.includes('nature') || key.includes('npg')) return 'nature';
  if (key.includes('nejm')) return 'nejm';
  if (key.includes('lancet')) return 'lancet';
  if (key.includes('jama')) return 'jama';
  if (key.includes('blue') && key.includes('green') || key.includes('蓝绿')) return 'blue_green';
  if (key.includes('mono') || key.includes('gray') || key.includes('grey') || key.includes('黑白')) return 'monochrome';
  if (key.includes('okabe') || key.includes('blind')) return 'okabe_ito';
  return undefined;
}

function clampNum(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return undefined;
  return Math.min(max, Math.max(min, Number(n.toFixed(3))));
}

function cleanTextOpt(value, maxLen = 160) {
  if (typeof value !== 'string') return undefined;
  return value.replace(/[\r\n\t]+/g, ' ').trim().slice(0, maxLen);
}

export function normalizeFigureOptions(raw = {}) {
  if (!raw || typeof raw !== 'object') return {};
  const out = {};
  if (raw.language === 'en' || raw.language === 'zh') out.language = raw.language;
  const pal = normalizePaletteName(raw.palette);
  if (pal) out.palette = pal;

  if (Array.isArray(raw.customColors)) {
    const cleaned = raw.customColors.slice(0, 12).map(c => normalizeHexColor(c));
    while (cleaned.length && !cleaned[cleaned.length - 1]) cleaned.pop();
    if (cleaned.length) out.customColors = cleaned;
  }

  for (const [key, maxLen] of [
    ['title', 160], ['subtitle', 160], ['xLabel', 120], ['yLabel', 120], ['unit', 80], ['caption', 220]
  ]) {
    if (typeof raw[key] === 'string') {
      out[key] = cleanTextOpt(raw[key], maxLen);
    }
  }

  if (typeof raw.showAxes === 'boolean') {
    out.showXAxis = raw.showAxes;
    out.showYAxis = raw.showAxes;
  }
  for (const key of ['showXAxis', 'showYAxis', 'showGrid', 'showPoints', 'showStats', 'showCounts', 'showCaption', 'showLegend']) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }

  if (['l', 'o', 'n'].includes(raw.frameStyle)) out.frameStyle = raw.frameStyle;
  if (['auto', 'journal_4_3', 'wide_16_9', 'square_1_1', 'tall_3_4'].includes(raw.aspectPreset)) {
    out.aspectPreset = raw.aspectPreset;
  }

  const pSize = clampNum(raw.pointSize, 0.35, 2.5);
  if (pSize !== undefined) out.pointSize = pSize;
  const pAlpha = clampNum(raw.pointAlpha, 0.05, 1);
  if (pAlpha !== undefined) out.pointAlpha = pAlpha;
  const fAlpha = clampNum(raw.fillAlpha, 0, 0.95);
  if (fAlpha !== undefined) out.fillAlpha = fAlpha;
  const lw = clampNum(raw.lineWidth, 0.5, 4);
  if (lw !== undefined) out.lineWidth = lw;
  const fs = clampNum(raw.fontScale, 0.65, 1.6);
  if (fs !== undefined) out.fontScale = fs;

  if (raw.yMin === null) out.yMin = undefined;
  else if (raw.yMin !== undefined && raw.yMin !== '' && Number.isFinite(Number(raw.yMin))) out.yMin = Number(raw.yMin);
  if (raw.yMax === null) out.yMax = undefined;
  else if (raw.yMax !== undefined && raw.yMax !== '' && Number.isFinite(Number(raw.yMax))) out.yMax = Number(raw.yMax);

  return out;
}

export function resolvePaletteColors(options = {}, defaultPalette = 'clinsaber') {
  const palKey = (options.palette && options.palette !== 'default' && FIGURE_PALETTES[options.palette])
    ? options.palette
    : (FIGURE_PALETTES[defaultPalette] ? defaultPalette : 'clinsaber');
  const base = [...FIGURE_PALETTES[palKey]];
  if (Array.isArray(options.customColors)) {
    for (let i = 0; i < options.customColors.length; i++) {
      const hex = normalizeHexColor(options.customColors[i]);
      if (hex) {
        if (i < base.length) base[i] = hex;
        else base.push(hex);
      }
    }
  }
  return base;
}

export function resolveCanvasDimensions(options = {}, defaultWidth = 8.0, defaultHeight = 5.0) {
  switch (options.aspectPreset) {
    case 'journal_4_3': return { width: 7.6, height: 5.7 };
    case 'wide_16_9': return { width: 9.2, height: 5.175 };
    case 'square_1_1': return { width: 6.4, height: 6.4 };
    case 'tall_3_4': return { width: 6.0, height: 7.5 };
    default: return { width: defaultWidth, height: defaultHeight };
  }
}

function appendUnitSmart(baseLabel, unit, en, explicitUnit) {
  if (!baseLabel || !unit) return baseLabel;
  if (baseLabel.includes(unit)) return baseLabel;
  // Avoid double-appending default units when user already provided a parenthesized unit in yLabel.
  if (!explicitUnit && /[（(][^）)]*(?:\/|%|mut|Mb|mm|cm|mg|g|L|岁|月|年|天)/i.test(baseLabel)) {
    return baseLabel;
  }
  return baseLabel + (en ? ` (${unit})` : `（${unit}）`);
}

export function generalFigureStyle(rawOptions = {}, defaults = {}) {
  const opts = normalizeFigureOptions(rawOptions);
  const defaultPalette = defaults.defaultPalette || 'clinsaber';
  const colors = resolvePaletteColors(opts, defaultPalette);
  const showXAxis = opts.showXAxis ?? true;
  const showYAxis = opts.showYAxis ?? true;
  const autoFrame = (!showXAxis && !showYAxis) ? 'n' : (defaults.frameStyle || 'l');
  const dims = resolveCanvasDimensions(opts, defaults.width || 8.0, defaults.height || 5.0);
  return {
    language: opts.language || 'zh',
    palette: opts.palette || 'default',
    colors,
    primaryColor: colors[0] || '#216957',
    accentColor: colors[1] || '#B84A39',
    tertiaryColor: colors[2] || '#326A96',
    title: opts.title !== undefined ? opts.title : (defaults.title ?? ''),
    subtitle: opts.subtitle !== undefined ? opts.subtitle : (defaults.subtitle ?? undefined),
    xLabel: opts.xLabel !== undefined ? opts.xLabel : (defaults.xLabel ?? ''),
    yLabel: opts.yLabel !== undefined ? opts.yLabel : (defaults.yLabel ?? ''),
    unit: opts.unit !== undefined ? opts.unit : (defaults.unit ?? ''),
    caption: opts.caption !== undefined ? opts.caption : (defaults.caption ?? ''),
    showXAxis,
    showYAxis,
    showGrid: opts.showGrid ?? (defaults.showGrid ?? true),
    frameStyle: opts.frameStyle || autoFrame,
    showPoints: opts.showPoints ?? true,
    showStats: opts.showStats ?? true,
    showCounts: opts.showCounts ?? true,
    showCaption: opts.showCaption ?? Boolean(opts.caption || defaults.showCaption),
    showLegend: opts.showLegend ?? true,
    pointSize: opts.pointSize ?? 1,
    pointAlpha: opts.pointAlpha ?? 0.65,
    fillAlpha: opts.fillAlpha ?? (defaults.fillAlpha ?? 0.16),
    lineWidth: opts.lineWidth ?? 1,
    fontScale: opts.fontScale ?? 1,
    yMin: opts.yMin,
    yMax: opts.yMax,
    aspectPreset: opts.aspectPreset || 'auto',
    width: dims.width,
    height: dims.height
  };
}

export function groupFigureStyle(fields, response, group, rawOptions = {}) {
  const opts = normalizeFigureOptions(rawOptions);
  const en = opts.language === 'en';
  const tmb = response === 'TMB_标准化数值';
  const fieldLabel = name => fields.find(field => field.name === name)?.label || name || '';
  const responseLabel = tmb ? (en ? 'Tumor mutational burden' : '肿瘤突变负荷') : fieldLabel(response);
  const groupLabel = group === 'group' ? (en ? 'Study group' : '研究分组') : fieldLabel(group);
  const explicitUnit = opts.unit !== undefined;
  const unit = explicitUnit ? opts.unit : (tmb ? (en ? 'mutations/Mb' : '突变数/Mb') : '');
  const rawY = opts.yLabel !== undefined ? opts.yLabel : responseLabel;
  const yLabel = appendUnitSmart(rawY, unit, en, explicitUnit);
  const defaultCaption = en
    ? 'Dots show observations. Boxes show median and IQR. Whiskers end within 1.5 × IQR of the box.'
    : '每点为一个纳入观测。箱体表示中位数与四分位距，须线止于 1.5 倍四分位距内的观测值。';

  const base = generalFigureStyle(opts, {
    defaultPalette: 'okabe_ito',
    title: en ? responseLabel + ' by group' : responseLabel + '分布',
    xLabel: groupLabel,
    yLabel,
    unit,
    caption: defaultCaption,
    showCaption: true,
    fillAlpha: 0.14,
    width: 7.6,
    height: 5.2
  });

  return {
    ...base,
    yLabel,
    unit,
    labels: en
      ? ['Welch t-test', 'Mann–Whitney U', 'Kruskal–Wallis', 'Welch ANOVA']
      : ['Welch t 检验', 'Mann–Whitney U 检验', 'Kruskal–Wallis 检验', 'Welch 方差分析']
  };
}
