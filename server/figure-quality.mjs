import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import Papa from 'papaparse';
import { analyses, rerunAnalysis } from './analysis.mjs';
import { normalizeFigureOptions, resolvePaletteColors } from './figure-style.mjs';
import { precipitateDataset } from './pipeline.mjs';
import { projectDataset } from './projects.mjs';
import { dataDir } from './store.mjs';

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function plotFiles(runId) {
  const directory = path.join(dataDir, 'analyses', runId);
  const read = name => {
    const file = path.join(directory, name);
    return existsSync(file) ? readFileSync(file) : Buffer.alloc(0);
  };
  const svg = read('figure.svg').toString('utf8');
  const png = read('figure.png');
  const validPng = png.length >= 33 && png.subarray(0, 8).equals(pngSignature)
    && png.toString('ascii', 12, 16) === 'IHDR';
  const metadata = read('figure-metadata.csv').toString('utf8');
  const layoutRaw = read('figure-layout.json').toString('utf8');
  let layout = null;
  if (layoutRaw) {
    try { layout = JSON.parse(layoutRaw); } catch { layout = null; }
  }
  return {
    svg: /<svg\b[^>]*>[\s\S]*<\/svg>\s*$/.test(svg),
    png: validPng,
    width: validPng ? png.readUInt32BE(16) : 0,
    height: validPng ? png.readUInt32BE(20) : 0,
    groups: metadata ? Papa.parse(metadata, { header: true, skipEmptyLines: true }).data : [],
    layout
  };
}

function assessFigure(analysis, files, language) {
  const t = (zh, en) => language === 'en' ? en : zh;
  const checks = [];
  const add = (check, status, evidence, action = '') => checks.push({ check, status, evidence, action });
  add(t('导出文件', 'Export files'), files.svg && files.png ? 'pass' : 'fail',
    'SVG' + (files.svg ? ' ✓' : ' ×') + (files.png ? ' · PNG ' + files.width + ' × ' + files.height : ' · PNG ×'),
    files.svg && files.png ? '' : t('重新导出矢量图和位图。', 'Regenerate the vector and raster exports.'));
  add(t('统计快照', 'Analysis snapshot'), analysis.stale ? 'fail' : 'pass',
    t('队列数据版本 ', 'Cohort data version ') + analysis.sourceVersion + ' · N = ' + analysis.n,
    analysis.stale ? t('先核对最新队列并重算，再引用此图。', 'Review the current cohort and recompute before using the figure.') : '');
  const unit = analysis.experimentalUnit;
  const repeated = Boolean(unit?.hasRepeatedUnits);
  const unitKnown = Number.isInteger(unit?.identifiedUnits) && Boolean(unit.field);
  const unitsVerified = unitKnown && !repeated && unit.unidentifiedRows === 0;
  add(t('独立观测单元', 'Independent units'), unitsVerified ? 'pass' : 'review',
    unitKnown ? t('已识别独立单元 ', 'Identified units ') + unit.identifiedUnits +
      (unit.unidentifiedRows ? t('，缺少单元标识 ', ', missing unit identifiers ') + unit.unidentifiedRows : '')
      : t('快照未记录可核验的独立单元。', 'The snapshot has no verifiable unit identifier.'),
    repeated ? t('核对重复测量表示方式及模型。', 'Check how repeated measurements and their model are represented.') : '');
  if (analysis.type === 'hypothesis_test') {
    const counts = files.groups.map(group => Number(group.n));
    const plotted = counts.reduce((sum, n) => sum + n, 0);
    const validCounts = counts.length > 0 && counts.every(n => Number.isInteger(n) && n > 0) && plotted <= analysis.n;
    add(t('组样本量', 'Group sample sizes'), validCounts ? 'pass' : files.groups.length ? 'fail' : 'review',
      validCounts ? t('各组 n（绘图顺序）', 'Group n in plot order') + ' ' + counts.join(' / ') + ' · ' + plotted + '/' + analysis.n
        : t('暂无可核验的绘图样本量。', 'Plot sample sizes are unavailable.'),
      validCounts && plotted < analysis.n
        ? t('在图注交代指标或分组缺失导致的排除。', 'Describe exclusions for missing measurements or groups in the caption.') : '');
    const first = files.groups[0];
    add(t('坐标、单位与检验标注', 'Axes, units and test label'), first?.unit && (analysis.pValue == null || first.test) ? 'pass' : 'review',
      first ? [first.unit, first.test].filter(Boolean).join(' · ') || t('无单位或检验元数据。', 'Units or test metadata are missing.')
        : t('旧版图缺少坐标和检验元数据。', 'This render predates axis and test metadata.'),
      first?.unit ? '' : t('若指标有量纲，请填写已核实的单位。', 'Add the verified unit if the measure has one.'));
    add(t('文字边界', 'Label fit'), first ? first.labels_fit === 'TRUE' ? 'pass' : 'fail' : 'review',
      first ? t('渲染字体 ', 'Rendering font ') + first.font : t('旧版图未记录字体与文字宽度。', 'This render predates font and label fit measurements.'),
      first?.labels_fit === 'TRUE' ? '' : t('重新出图，必要时缩短标题或轴标签。', 'Regenerate the plot and shorten titles or axis labels if needed.'));
    const hasIntervals = analysis.rows?.some(row => Number.isFinite(Number(row.P_value)) && row.P_value !== null
      && row.CI_95 && row.CI_95 !== '-' && row.Effect_Size && row.Effect_Size !== '-');
    add(t('估计值与区间', 'Estimates and intervals'), hasIntervals ? 'pass' : 'review',
      hasIntervals ? t('关联结果表包含效应量与差值区间。', 'The linked summary includes effect sizes and intervals for group differences.')
        : t('关联结果表缺少可核对的效应量与差值区间。', 'Effect sizes and intervals for group differences could not be verified.'));
  }
  add(t('实际可读性', 'Visual legibility'), 'review',
    t('在目标版面宽度查看 SVG 和 PNG。', 'Inspect the SVG and PNG at the intended display size.'),
    t('核对缺字、裁切、组别区分以及图型是否回答研究问题。', 'Check missing glyphs, clipping, group differentiation, and suitability for the research question.'));
  return checks;
}

export async function runFigureQuality(projectId, {
  analysisId,
  mode = 'review',
  language = 'zh',
  palette,
  customColors,
  title,
  subtitle,
  xLabel,
  yLabel,
  unit,
  caption,
  showAxes,
  showXAxis,
  showYAxis,
  showGrid,
  frameStyle,
  showPoints,
  showStats,
  showCounts,
  showCaption,
  showLegend,
  pointSize,
  pointAlpha,
  fillAlpha,
  lineWidth,
  fontScale,
  yMin,
  yMax,
  aspectPreset
} = {}, actor = 'human') {
  if (!['review', 'replot'].includes(mode)) throw new Error('请选择审查或重新出图。');
  let analysis = analyses(projectId).find(item => item.id === analysisId);
  if (!analysis || analysis.status !== 'complete') throw new Error('请选择当前课题中已完成的统计分析。');
  if (mode === 'replot') {
    if (analysis.type === 'custom') {
      throw new Error('自定义 R 脚本分析请通过 analysis_r（传入 analysis_id）或底部 R 脚本编辑器修改代码重绘。');
    }
    const cohort = await projectDataset(projectId, analysis.tableId);
    const sameInput = analysis.sourceFingerprint
      ? analysis.sourceFingerprint === cohort.fingerprint : analysis.sourceVersion === cohort.version;
    if (!sameInput || analysis.stale || JSON.stringify(analysis.filter) !== JSON.stringify(cohort.table.filter)) {
      throw new Error('队列已变更，请先核对并更新统计快照，再修改图表。');
    }
    if (analyses(projectId).find(item => item.id === analysisId)?.version !== analysis.version) {
      throw new Error('统计分析已更新，请重新打开图表后再修改。');
    }
    const prevOpts = { ...(analysis.figureOptions || {}) };
    if (palette !== undefined && !Array.isArray(customColors)) {
      delete prevOpts.customColors;
    }
    const incoming = normalizeFigureOptions({
      language,
      palette,
      customColors,
      title,
      subtitle,
      xLabel,
      yLabel,
      unit,
      caption,
      showAxes,
      showXAxis,
      showYAxis,
      showGrid,
      frameStyle,
      showPoints,
      showStats,
      showCounts,
      showCaption,
      showLegend,
      pointSize,
      pointAlpha,
      fillAlpha,
      lineWidth,
      fontScale,
      yMin,
      yMax,
      aspectPreset
    });
    const merged = { ...prevOpts, ...incoming };
    if (Array.isArray(customColors) && customColors.length === 0) {
      delete merged.customColors;
    }
    if (yMin === null) delete merged.yMin;
    if (yMax === null) delete merged.yMax;
    analysis = await rerunAnalysis(projectId, analysis.id, { figureOptions: merged }, actor, cohort);
  }
  const runId = analysis.runId || analysis.id;
  const files = plotFiles(runId);
  const checks = assessFigure(analysis, files, language);
  const report = await precipitateDataset({
    projectId,
    name: '图表质控 · ' + analysis.name,
    stage: 'derived',
    fields: ['check', 'status', 'evidence', 'action'],
    rows: checks,
    parentSourceId: analysis.sourceId,
    originArea: 'analysis',
    originKind: 'figure_audit',
    originId: analysis.id,
    originName: analysis.name,
    originRunId: runId,
    transform: 'figure_quality',
    privacyMode: 'full',
    actor
  });
  const failed = checks.filter(check => check.status === 'fail').length;
  const pending = checks.filter(check => check.status === 'review').length;
  const summary = language === 'en'
    ? 'Figure review saved. ' + failed + ' failed, ' + pending + ' to review.'
    : '图表质控已落库。未通过 ' + failed + ' 项，待复核 ' + pending + ' 项。';
  const defaultPal = analysis.type === 'hypothesis_test' ? 'okabe_ito' : 'clinsaber';
  const resolvedColors = files.layout?.series?.length
    ? files.layout.series.map(s => s.color)
    : resolvePaletteColors(analysis.figureOptions || {}, defaultPal);
  return {
    summary,
    analysisIds: [analysis.id],
    runId,
    figureOptions: analysis.figureOptions || {},
    resolvedColors,
    auditTableId: report.projectTable.id,
    checks
  };
}
