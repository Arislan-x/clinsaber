import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { dataDir, get } from './store.mjs';
import { analyses, analysisSummaryForExport } from './analysis.mjs';
import { resolveAnalysisArtifactPath } from './project-fs.mjs';
import { owner, projectOf, projectPapers, sourceProtection, tables } from './projects.mjs';
import { upgradeLegacyMarkdownDoc } from './markdown.mjs';

export const PPTX_THEMES = {
  nature_emerald: {
    id: 'nature_emerald',
    nameZh: 'Nature 翡翠学术',
    nameEn: 'Nature Emerald',
    primary: '164638',
    accent: '237A5C',
    soft: 'EEF6F2',
    card: 'FFFFFF',
    cardBorder: 'CCE0D6',
    bg: 'F9FBFA',
    ink: '182822',
    muted: '566D62',
    badgeBg: 'DAEEE4',
    badgeText: '134735'
  },
  nejm_navy: {
    id: 'nejm_navy',
    nameZh: 'NEJM 经典藏青',
    nameEn: 'NEJM Oxford Navy',
    primary: '132B4C',
    accent: '2864A6',
    soft: 'EEF4FB',
    card: 'FFFFFF',
    cardBorder: 'CBD9EA',
    bg: 'F8FAFC',
    ink: '152236',
    muted: '52647C',
    badgeBg: 'DCE8F8',
    badgeText: '13335C'
  },
  academic_crimson: {
    id: 'academic_crimson',
    nameZh: '经典医学绛红',
    nameEn: 'Academic Crimson',
    primary: '7C1D26',
    accent: 'B45309',
    soft: 'FBF1F2',
    card: 'FFFFFF',
    cardBorder: 'E5CDD0',
    bg: 'FCFAFA',
    ink: '281719',
    muted: '6E5256',
    badgeBg: 'F6DFE2',
    badgeText: '781B24'
  },
  lancet_cobalt: {
    id: 'lancet_cobalt',
    nameZh: 'Lancet 现代钴蓝',
    nameEn: 'Lancet Cobalt',
    primary: '0F4C81',
    accent: '0D9488',
    soft: 'EDF6FA',
    card: 'FFFFFF',
    cardBorder: 'C7DBE8',
    bg: 'F8FBFC',
    ink: '132535',
    muted: '50687A',
    badgeBg: 'D9EEF7',
    badgeText: '0D4575'
  },
  minimal_ink: {
    id: 'minimal_ink',
    nameZh: '顶会极简墨黑',
    nameEn: 'Minimalist Ink',
    primary: '18181B',
    accent: '3F3F46',
    soft: 'F4F4F5',
    card: 'FFFFFF',
    cardBorder: 'D4D4D8',
    bg: 'FAFAFA',
    ink: '18181B',
    muted: '52525B',
    badgeBg: 'E4E4E7',
    badgeText: '18181B'
  }
};

const FONT_MAIN = 'Microsoft YaHei';

export function resolvePptxTheme(themeId) {
  return PPTX_THEMES[themeId] || PPTX_THEMES.nature_emerald;
}

function cleanText(str, maxLen = 280) {
  return String(str ?? '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function resolveAnalysisImageBase64(projectId, analysisId) {
  if (!analysisId) return null;
  const a = analyses(projectId).find(x => x.id === analysisId) || get('analysis', analysisId);
  if (!a) return null;
  const { includeFigure } = analysisSummaryForExport(a);
  if (!includeFigure) return null;
  const pngPath = resolveAnalysisArtifactPath(a, 'figure.png', projectId);
  if (!existsSync(pngPath)) return null;
  return `image/png;base64,${readFileSync(pngPath).toString('base64')}`;
}

function addChrome(pres, slide, theme, { title, tag, footerText, pageNum, totalPages }) {
  slide.background = { color: theme.bg };
  // Top thin accent bar
  slide.addShape(pres.ShapeType.rect, {
    x: 0, y: 0, w: 13.333, h: 0.08,
    fill: { color: theme.primary },
    line: { color: theme.primary, width: 0 }
  });

  if (tag) {
    const tagW = Math.min(3.4, Math.max(1.25, cleanText(tag, 28).length * 0.17 + 0.42));
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.65, y: 0.34, w: tagW, h: 0.30,
      rectRadius: 0.08,
      fill: { color: theme.badgeBg },
      line: { color: theme.cardBorder, width: 0.5 }
    });
    slide.addText(cleanText(tag, 28), {
      x: 0.65, y: 0.34, w: tagW, h: 0.30,
      fontFace: FONT_MAIN, fontSize: 9.5, bold: true,
      color: theme.badgeText, align: 'center', valign: 'middle'
    });
  }

  slide.addText(cleanText(title || '研究汇报', 90), {
    x: 0.65, y: tag ? 0.69 : 0.45, w: 12.03, h: 0.55,
    fontFace: FONT_MAIN, fontSize: 21, bold: true,
    color: theme.primary, valign: 'middle'
  });

  slide.addShape(pres.ShapeType.line, {
    x: 0.65, y: 1.32, w: 12.03, h: 0,
    line: { color: theme.cardBorder, width: 1 }
  });

  // Footer
  slide.addText(cleanText(footerText || 'ClinSaber Research Deck', 90), {
    x: 0.65, y: 7.04, w: 9.2, h: 0.28,
    fontFace: FONT_MAIN, fontSize: 9, color: theme.muted, valign: 'middle'
  });
  slide.addText(`${pageNum} / ${totalPages}`, {
    x: 10.6, y: 7.04, w: 2.08, h: 0.28,
    fontFace: FONT_MAIN, fontSize: 9.5, bold: true, color: theme.muted, align: 'right', valign: 'middle'
  });
}

function makeBulletRuns(items, theme, fontSize = 13) {
  const list = (items || []).map(x => cleanText(x, 220)).filter(Boolean);
  if (!list.length) return [{ text: '—', options: { fontFace: FONT_MAIN, fontSize, color: theme.muted } }];
  return list.map((line, idx) => ({
    text: line,
    options: {
      fontFace: FONT_MAIN,
      fontSize,
      color: theme.ink,
      bullet: { code: '2022' },
      paraSpaceAfter: idx < list.length - 1 ? 8 : 0,
      breakLine: true
    }
  }));
}

function renderCoverSlide(pres, slide, spec, s, theme, pageNum, totalPages) {
  slide.background = { color: theme.bg };
  // Left architectural primary panel
  slide.addShape(pres.ShapeType.rect, {
    x: 0, y: 0, w: 4.35, h: 7.5,
    fill: { color: theme.primary },
    line: { color: theme.primary, width: 0 }
  });
  slide.addShape(pres.ShapeType.rect, {
    x: 4.35, y: 0, w: 0.11, h: 7.5,
    fill: { color: theme.accent },
    line: { color: theme.accent, width: 0 }
  });

  slide.addShape(pres.ShapeType.roundRect, {
    x: 0.55, y: 0.72, w: 2.65, h: 0.36,
    rectRadius: 0.08,
    fill: { color: theme.accent },
    line: { color: theme.accent, width: 0 }
  });
  slide.addText(cleanText(s.tag || 'CLINICAL COHORT STUDY', 32), {
    x: 0.55, y: 0.72, w: 2.65, h: 0.36,
    fontFace: FONT_MAIN, fontSize: 9.5, bold: true, color: 'FFFFFF', align: 'center', valign: 'middle'
  });

  slide.addText(cleanText(spec.projectName || 'ClinSaber 临床科研项目', 70), {
    x: 0.55, y: 1.45, w: 3.35, h: 1.2,
    fontFace: FONT_MAIN, fontSize: 16, bold: true, color: 'FFFFFF', valign: 'top'
  });

  const leftNotes = (s.meta || s.bullets || []).slice(0, 3);
  if (leftNotes.length) {
    slide.addText(
      leftNotes.map(line => ({
        text: cleanText(line, 110),
        options: { fontFace: FONT_MAIN, fontSize: 10.5, color: 'E6F2EC', paraSpaceAfter: 8, breakLine: true }
      })),
      { x: 0.55, y: 5.15, w: 3.4, h: 1.8, valign: 'bottom' }
    );
  }

  // Right main stage
  slide.addText(cleanText(s.title || spec.title || '研究阶段汇报', 110), {
    x: 5.05, y: 1.55, w: 7.6, h: 1.85,
    fontFace: FONT_MAIN, fontSize: 27, bold: true, color: theme.primary, valign: 'bottom'
  });

  slide.addShape(pres.ShapeType.rect, {
    x: 5.05, y: 3.58, w: 1.35, h: 0.07,
    fill: { color: theme.accent },
    line: { color: theme.accent, width: 0 }
  });

  if (s.subtitle || spec.subtitle) {
    slide.addText(cleanText(s.subtitle || spec.subtitle, 180), {
      x: 5.05, y: 3.82, w: 7.5, h: 0.95,
      fontFace: FONT_MAIN, fontSize: 13.5, color: theme.muted, valign: 'top'
    });
  }

  const cards = (s.metrics && s.metrics.length ? s.metrics : [
    { label: '数据血缘', value: 'R Snapshot + Git' },
    { label: '隐私边界', value: '127.0.0.1 Local' },
    { label: '页数规模', value: `${totalPages} Slides` }
  ]).slice(0, 3);

  cards.forEach((m, idx) => {
    const cx = 5.05 + idx * 2.56;
    slide.addShape(pres.ShapeType.roundRect, {
      x: cx, y: 5.28, w: 2.38, h: 1.18,
      rectRadius: 0.1,
      fill: { color: theme.soft },
      line: { color: theme.cardBorder, width: 1 }
    });
    slide.addText(cleanText(m.value, 26), {
      x: cx + 0.16, y: 5.42, w: 2.06, h: 0.48,
      fontFace: FONT_MAIN, fontSize: 14, bold: true, color: theme.primary, valign: 'middle'
    });
    slide.addText(cleanText(m.label, 28), {
      x: cx + 0.16, y: 5.92, w: 2.06, h: 0.36,
      fontFace: FONT_MAIN, fontSize: 10, color: theme.muted, valign: 'middle'
    });
  });

  slide.addText(`${pageNum} / ${totalPages}`, {
    x: 10.8, y: 7.02, w: 1.88, h: 0.28,
    fontFace: FONT_MAIN, fontSize: 9.5, color: theme.muted, align: 'right'
  });
}

function renderKpiMetricsSlide(pres, slide, s, theme) {
  const metrics = (s.metrics || []).slice(0, 4);
  const count = Math.max(1, metrics.length);
  const gap = 0.26;
  const totalW = 12.03;
  const cardW = (totalW - gap * (count - 1)) / count;

  metrics.forEach((m, i) => {
    const x = 0.65 + i * (cardW + gap);
    slide.addShape(pres.ShapeType.roundRect, {
      x, y: 1.58, w: cardW, h: 2.22,
      rectRadius: 0.12,
      fill: { color: theme.card },
      line: { color: theme.cardBorder, width: 1 }
    });
    slide.addShape(pres.ShapeType.rect, {
      x: x + 0.22, y: 1.78, w: 0.52, h: 0.07,
      fill: { color: i % 2 === 0 ? theme.primary : theme.accent },
      line: { color: theme.primary, width: 0 }
    });
    slide.addText(cleanText(m.value, 24), {
      x: x + 0.22, y: 1.98, w: cardW - 0.44, h: 0.82,
      fontFace: FONT_MAIN, fontSize: 25, bold: true, color: theme.primary, valign: 'middle'
    });
    slide.addText(cleanText(m.label, 38), {
      x: x + 0.22, y: 2.82, w: cardW - 0.44, h: 0.42,
      fontFace: FONT_MAIN, fontSize: 12, bold: true, color: theme.ink, valign: 'middle'
    });
    if (m.sub) {
      slide.addText(cleanText(m.sub, 56), {
        x: x + 0.22, y: 3.24, w: cardW - 0.44, h: 0.38,
        fontFace: FONT_MAIN, fontSize: 9.5, color: theme.muted, valign: 'top'
      });
    }
  });

  // Bottom key findings card
  slide.addShape(pres.ShapeType.roundRect, {
    x: 0.65, y: 4.08, w: 12.03, h: 2.72,
    rectRadius: 0.12,
    fill: { color: theme.soft },
    line: { color: theme.cardBorder, width: 1 }
  });
  slide.addText(cleanText(s.calloutTitle || '关键队列特征与质控摘要', 48), {
    x: 0.95, y: 4.26, w: 11.4, h: 0.42,
    fontFace: FONT_MAIN, fontSize: 13.5, bold: true, color: theme.primary
  });
  slide.addText(makeBulletRuns((s.bullets || []).slice(0, 4), theme, 12.5), {
    x: 0.95, y: 4.74, w: 11.4, h: 1.86, valign: 'top'
  });
}

function renderFlowSlide(pres, slide, s, theme) {
  const rawSteps = (s.steps && s.steps.length
    ? s.steps
    : (s.bullets || []).slice(0, 4).map((b, idx) => {
        const parts = String(b).split(/[：:]/);
        return parts.length > 1
          ? { title: parts[0].trim(), desc: parts.slice(1).join('：').trim() }
          : { title: `阶段 0${idx + 1}`, desc: b };
      })).slice(0, 4);

  const n = Math.max(2, rawSteps.length);
  const arrowGap = 0.36;
  const totalW = 12.03;
  const cardW = (totalW - arrowGap * (n - 1)) / n;

  rawSteps.forEach((st, idx) => {
    const x = 0.65 + idx * (cardW + arrowGap);
    slide.addShape(pres.ShapeType.roundRect, {
      x, y: 1.72, w: cardW, h: 4.65,
      rectRadius: 0.12,
      fill: { color: theme.card },
      line: { color: theme.cardBorder, width: 1 }
    });
    slide.addShape(pres.ShapeType.ellipse, {
      x: x + 0.24, y: 1.98, w: 0.56, h: 0.56,
      fill: { color: idx % 2 === 0 ? theme.primary : theme.accent },
      line: { color: theme.primary, width: 0 }
    });
    slide.addText(`0${idx + 1}`, {
      x: x + 0.24, y: 1.98, w: 0.56, h: 0.56,
      fontFace: FONT_MAIN, fontSize: 12, bold: true, color: 'FFFFFF', align: 'center', valign: 'middle'
    });
    slide.addText(cleanText(st.title || `步骤 ${idx + 1}`, 36), {
      x: x + 0.24, y: 2.72, w: cardW - 0.48, h: 0.68,
      fontFace: FONT_MAIN, fontSize: 14, bold: true, color: theme.primary, valign: 'top'
    });
    slide.addShape(pres.ShapeType.line, {
      x: x + 0.24, y: 3.48, w: cardW - 0.48, h: 0,
      line: { color: theme.cardBorder, width: 0.75 }
    });
    slide.addText(cleanText(st.desc || '', 180), {
      x: x + 0.24, y: 3.66, w: cardW - 0.48, h: 2.45,
      fontFace: FONT_MAIN, fontSize: 12, color: theme.ink, valign: 'top'
    });

    if (idx < rawSteps.length - 1) {
      slide.addShape(pres.ShapeType.rightArrow, {
        x: x + cardW + 0.06, y: 3.85, w: arrowGap - 0.12, h: 0.28,
        fill: { color: theme.accent },
        line: { color: theme.accent, width: 0 }
      });
    }
  });
}

function renderTwoColCardsSlide(pres, slide, s, theme) {
  const all = s.bullets || [];
  const mid = Math.ceil(all.length / 2);
  const leftItems = s.leftBullets?.length ? s.leftBullets : all.slice(0, mid);
  const rightItems = s.rightBullets?.length ? s.rightBullets : all.slice(mid);

  const cols = [
    { x: 0.65, headColor: theme.primary, title: s.leftTitle || '核心维度 A · 研究方法与纳排', items: leftItems },
    { x: 6.86, headColor: theme.accent, title: s.rightTitle || '核心维度 B · 关键证据与结论', items: rightItems }
  ];

  cols.forEach(col => {
    slide.addShape(pres.ShapeType.roundRect, {
      x: col.x, y: 1.62, w: 5.82, h: 5.12,
      rectRadius: 0.12,
      fill: { color: theme.card },
      line: { color: theme.cardBorder, width: 1 }
    });
    slide.addShape(pres.ShapeType.rect, {
      x: col.x, y: 1.62, w: 5.82, h: 0.56,
      fill: { color: col.headColor },
      line: { color: col.headColor, width: 0 }
    });
    slide.addText(cleanText(col.title, 46), {
      x: col.x + 0.24, y: 1.62, w: 5.34, h: 0.56,
      fontFace: FONT_MAIN, fontSize: 13.5, bold: true, color: 'FFFFFF', valign: 'middle'
    });
    slide.addText(makeBulletRuns(col.items.slice(0, 6), theme, 12.5), {
      x: col.x + 0.26, y: 2.38, w: 5.3, h: 4.12, valign: 'top'
    });
  });
}

function renderNativeTableSlide(pres, slide, s, theme) {
  const headers = (s.tableHeaders || []).map(h => cleanText(h, 40));
  const rows = (s.tableRows || []).slice(0, 8);
  if (!headers.length && rows.length) {
    for (let i = 0; i < rows[0].length; i++) headers.push(`列 ${i + 1}`);
  }
  const colCount = Math.max(1, headers.length);
  const tableData = [
    headers.map(h => ({
      text: h,
      options: {
        fontFace: FONT_MAIN,
        fontSize: 11,
        bold: true,
        color: 'FFFFFF',
        fill: { color: theme.primary },
        align: 'left',
        valign: 'middle',
        margin: [5, 8, 5, 8]
      }
    })),
    ...rows.map((r, rIdx) =>
      headers.map((_, cIdx) => ({
        text: cleanText(r[cIdx] ?? '—', 70),
        options: {
          fontFace: FONT_MAIN,
          fontSize: 10.5,
          color: theme.ink,
          fill: { color: rIdx % 2 === 0 ? 'FFFFFF' : theme.soft },
          align: cIdx === 0 ? 'left' : 'center',
          valign: 'middle',
          margin: [4, 7, 4, 7]
        }
      }))
    )
  ];

  const hasNote = Boolean(s.callout || (s.bullets && s.bullets.length));
  slide.addTable(tableData, {
    x: 0.65,
    y: 1.58,
    w: 12.03,
    colW: Array(colCount).fill(12.03 / colCount),
    border: { type: 'solid', pt: 0.75, color: theme.cardBorder },
    rowH: 0.44
  });

  if (hasNote) {
    const noteText = s.callout || (s.bullets || []).join('；');
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.65, y: 6.08, w: 12.03, h: 0.72,
      rectRadius: 0.08,
      fill: { color: theme.soft },
      line: { color: theme.cardBorder, width: 0.75 }
    });
    slide.addText(cleanText(noteText, 200), {
      x: 0.88, y: 6.08, w: 11.56, h: 0.72,
      fontFace: FONT_MAIN, fontSize: 11, color: theme.primary, valign: 'middle'
    });
  }
}

function renderFigureSlide(pres, slide, s, theme, imageData, fullWidth = false) {
  if (fullWidth && imageData) {
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.65, y: 1.52, w: 12.03, h: 4.58,
      rectRadius: 0.1,
      fill: { color: 'FFFFFF' },
      line: { color: theme.cardBorder, width: 1 }
    });
    slide.addImage({
      data: imageData,
      x: 0.85, y: 1.66, w: 11.63, h: 4.30,
      sizing: { type: 'contain', w: 11.63, h: 4.30 }
    });
    const cap = cleanText(s.callout || (s.bullets || [])[0] || '统计图像与数据快照均源自本地可复现 R 运行结果。', 200);
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.65, y: 6.22, w: 12.03, h: 0.62,
      rectRadius: 0.08,
      fill: { color: theme.soft },
      line: { color: theme.cardBorder, width: 0.75 }
    });
    slide.addText(cap, {
      x: 0.88, y: 6.22, w: 11.56, h: 0.62,
      fontFace: FONT_MAIN, fontSize: 11, color: theme.ink, valign: 'middle'
    });
    return;
  }

  // Left analysis card
  slide.addShape(pres.ShapeType.roundRect, {
    x: 0.65, y: 1.60, w: 4.95, h: 5.15,
    rectRadius: 0.12,
    fill: { color: theme.card },
    line: { color: theme.cardBorder, width: 1 }
  });

  let bulletStartY = 1.86;
  if (s.statBadge) {
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.90, y: 1.84, w: 4.45, h: 0.46,
      rectRadius: 0.08,
      fill: { color: theme.soft },
      line: { color: theme.accent, width: 0.75 }
    });
    slide.addText(cleanText(s.statBadge, 52), {
      x: 0.98, y: 1.84, w: 4.28, h: 0.46,
      fontFace: FONT_MAIN, fontSize: 11.5, bold: true, color: theme.primary, valign: 'middle'
    });
    bulletStartY = 2.46;
  }

  slide.addText(makeBulletRuns((s.bullets || []).slice(0, 5), theme, 12), {
    x: 0.90, y: bulletStartY, w: 4.45, h: 6.55 - bulletStartY, valign: 'top'
  });

  // Right figure card
  slide.addShape(pres.ShapeType.roundRect, {
    x: 5.84, y: 1.60, w: 6.84, h: 5.15,
    rectRadius: 0.12,
    fill: { color: 'FFFFFF' },
    line: { color: theme.cardBorder, width: 1 }
  });

  if (imageData) {
    slide.addImage({
      data: imageData,
      x: 6.02, y: 1.78, w: 6.48, h: 4.78,
      sizing: { type: 'contain', w: 6.48, h: 4.78 }
    });
  } else {
    slide.addText('（该分析暂无图像快照，统计汇总已列于左侧）', {
      x: 6.1, y: 3.8, w: 6.3, h: 0.6,
      fontFace: FONT_MAIN, fontSize: 12, color: theme.muted, align: 'center'
    });
  }
}

function renderStructuredCardsSlide(pres, slide, s, theme) {
  const items = (s.bullets || []).filter(Boolean).slice(0, 6);
  if (s.callout) {
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.65, y: 1.56, w: 12.03, h: 0.78,
      rectRadius: 0.1,
      fill: { color: theme.soft },
      line: { color: theme.accent, width: 0.75 }
    });
    slide.addText(cleanText(s.callout, 190), {
      x: 0.92, y: 1.56, w: 11.5, h: 0.78,
      fontFace: FONT_MAIN, fontSize: 12.5, bold: true, color: theme.primary, valign: 'middle'
    });
  }

  const startY = s.callout ? 2.52 : 1.62;
  const availH = 6.82 - startY;
  const count = Math.max(1, items.length);
  const gap = 0.14;
  const rowH = Math.min(0.96, (availH - gap * (count - 1)) / count);

  items.forEach((line, idx) => {
    const y = startY + idx * (rowH + gap);
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.65, y, w: 12.03, h: rowH,
      rectRadius: 0.08,
      fill: { color: theme.card },
      line: { color: theme.cardBorder, width: 0.75 }
    });
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.84, y: y + (rowH - 0.36) / 2, w: 0.44, h: 0.36,
      rectRadius: 0.06,
      fill: { color: idx % 2 === 0 ? theme.primary : theme.accent },
      line: { color: theme.primary, width: 0 }
    });
    slide.addText(String(idx + 1), {
      x: 0.84, y: y + (rowH - 0.36) / 2, w: 0.44, h: 0.36,
      fontFace: FONT_MAIN, fontSize: 10.5, bold: true, color: 'FFFFFF', align: 'center', valign: 'middle'
    });
    slide.addText(cleanText(line, 210), {
      x: 1.44, y: y + 0.06, w: 11.02, h: rowH - 0.12,
      fontFace: FONT_MAIN, fontSize: 12, color: theme.ink, valign: 'middle'
    });
  });
}

export async function renderDeckSpecToBuffer(spec, projectId = 'followup') {
  const theme = resolvePptxTheme(spec.theme);
  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE';
  pres.author = 'ClinSaber Workstation';
  pres.company = 'ClinSaber';
  pres.subject = cleanText(spec.projectName || 'Clinical Cohort Research', 120);
  pres.title = cleanText(spec.title || '研究汇报', 120);

  const slideSpecs = Array.isArray(spec.slides) && spec.slides.length
    ? spec.slides
    : [{ layout: 'cover', title: spec.title || '研究汇报', subtitle: spec.subtitle || '' }];

  const totalPages = slideSpecs.length;
  const footerText = spec.footer || `ClinSaber · ${spec.projectName || projectId}`;

  slideSpecs.forEach((s, idx) => {
    const slide = pres.addSlide();
    const pageNum = idx + 1;
    const layout = s.layout || (idx === 0 ? 'cover' : 'bullets');

    if (s.notes) {
      slide.addNotes(String(s.notes).slice(0, 2000));
    }

    if (layout === 'cover') {
      renderCoverSlide(pres, slide, spec, s, theme, pageNum, totalPages);
      return;
    }

    addChrome(pres, slide, theme, {
      title: s.title,
      tag: s.tag,
      footerText,
      pageNum,
      totalPages
    });

    const imageData = s.imageData || resolveAnalysisImageBase64(projectId, s.analysisId);

    if (layout === 'kpi_metrics' && s.metrics?.length) {
      renderKpiMetricsSlide(pres, slide, s, theme);
    } else if (layout === 'three_step_flow') {
      renderFlowSlide(pres, slide, s, theme);
    } else if (layout === 'two_col_cards') {
      renderTwoColCardsSlide(pres, slide, s, theme);
    } else if (layout === 'native_table' && (s.tableRows?.length || s.tableHeaders?.length)) {
      renderNativeTableSlide(pres, slide, s, theme);
    } else if ((layout === 'figure_split' || layout === 'figure_full') || imageData) {
      renderFigureSlide(pres, slide, s, theme, imageData, layout === 'figure_full');
    } else {
      renderStructuredCardsSlide(pres, slide, s, theme);
    }
  });

  const out = await pres.write({ outputType: 'nodebuffer', compression: true });
  const rawBuf = Buffer.isBuffer(out) ? out : Buffer.from(out);
  return sanitizePptxContentTypes(rawBuf);
}

/**
 * PptxGenJS 4.0.x emits phantom <Override PartName="/ppt/slideMasters/slideMaster2..N.xml"/>
 * entries in [Content_Types].xml for multi-slide decks even though only slideMaster1.xml exists.
 * Strict readers such as pptx-preview abort _loadContentTypes() when an Override target is missing.
 */
export async function sanitizePptxContentTypes(buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const ctEntry = zip.file('[Content_Types].xml');
  if (!ctEntry) return buffer;
  const ctXml = await ctEntry.async('string');
  let changed = false;
  const cleaned = ctXml.replace(/<Override\b[^>]*PartName="\/([^"]+)"[^>]*\/>/g, (tag, partName) => {
    if (zip.file(partName)) return tag;
    changed = true;
    return '';
  });
  if (!changed) return buffer;
  zip.file('[Content_Types].xml', cleaned);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export function buildSmartDeckSpecFromDocument(docId, options = {}) {
  const d = get('document', docId);
  if (!d) throw new Error('文稿不存在。');
  const projId = owner(d);
  const project = projectOf(projId);
  const projTables = tables(projId);
  const projAnalyses = analyses(projId);
  const projPapers = projectPapers(projId);
  const normalized = upgradeLegacyMarkdownDoc(options.contentOverride || d.content);
  const deckTitle = cleanText(options.titleOverride || d.title || `${project.name} 研究汇报`, 120);
  const themeId = options.theme || 'nature_emerald';

  function plainOf(n) {
    if (!n) return '';
    return n.text || (n.content || []).map(plainOf).join('');
  }

  const linkedAnalyses = (d.analysisIds?.length
    ? d.analysisIds.map(id => projAnalyses.find(a => a.id === id)).filter(Boolean)
    : projAnalyses.filter(a => a.status === 'complete').slice(0, 4));

  const primaryN = linkedAnalyses[0]?.n || 0;
  const primaryP = linkedAnalyses.find(a => a.pValue != null)?.pValue;

  const slides = [];

  // 1. Cover slide
  slides.push({
    layout: 'cover',
    tag: 'CLINSABER REPRODUCIBLE DECK',
    title: deckTitle,
    subtitle: d.bilingual?.enabled
      ? `双语同构研究汇报（${d.bilingual.sourceLang} ↔ ${d.bilingual.targetLang}）· 全链路 R 统计快照与证据核验`
      : `基于「${project.name}」活体队列数据库、文献证据图谱与可复现 R 快照自动构建`,
    meta: [
      `所属项目：${project.name}`,
      `源文稿版本：v${d.version}`,
      `关联统计图：${linkedAnalyses.length} 项 · 参考文献：${(d.citationIds?.length || projPapers.length)} 篇`
    ],
    metrics: [
      { label: '队列数据表', value: `${projTables.length} 张` },
      { label: '独立样本规模', value: primaryN ? `N = ${primaryN}` : `${projAnalyses.length} 项分析` },
      { label: '文献证据锚点', value: `${projPapers.length} 篇` }
    ],
    notes: `本演示文稿由 ClinSaber 基于研究文稿「${d.title}」(v${d.version}) 生成。`
  });

  // 2. Parse document sections into varied slide archetypes!
  const sections = [];
  let cur = { heading: '研究背景与核心目标', paragraphs: [], tables: [] };
  for (const node of normalized?.content || []) {
    if (node.type === 'heading') {
      if (cur.paragraphs.length || cur.tables.length) sections.push(cur);
      cur = { heading: plainOf(node) || '研究章节', paragraphs: [], tables: [] };
    } else if (node.type === 'bulletList' || node.type === 'orderedList') {
      for (const item of node.content || []) {
        const txt = plainOf(item).trim();
        if (txt) cur.paragraphs.push(txt);
      }
    } else if (node.type === 'table') {
      const trs = (node.content || []).map(tr => (tr.content || []).map(c => plainOf(c).trim()));
      if (trs.length) cur.tables.push(trs);
    } else {
      const txt = plainOf(node).trim();
      if (txt) cur.paragraphs.push(txt);
    }
  }
  if (cur.paragraphs.length || cur.tables.length) sections.push(cur);

  // Add Cohort KPI Overview slide if we have real project metrics + intro points
  if (projTables.length || linkedAnalyses.length) {
    const firstSec = sections[0];
    const tableModes = projTables.map(t => {
      try { return sourceProtection(t.sourceId)?.privacyMode || 'full'; } catch { return 'full'; }
    });
    const schemaOnlyCount = tableModes.filter(m => m === 'schema_only').length;
    let privacyMetric;
    if (projTables.length > 0 && schemaOnlyCount === projTables.length) {
      privacyMetric = { label: '隐私安全模式', value: 'Schema-Only (0% 明细外发)', sub: '127.0.0.1 本地计算 · 仅汇总出域' };
    } else if (schemaOnlyCount > 0) {
      privacyMetric = { label: '数据隐私模式', value: '混合隐私模式', sub: `${schemaOnlyCount}/${projTables.length} 表启用 Schema-Only` };
    } else {
      privacyMetric = { label: '数据隐私模式', value: '完整明细模式 (full)', sub: '未启用 Schema-Only 隐私隔离' };
    }
    slides.push({
      layout: 'kpi_metrics',
      tag: 'COHORT OVERVIEW',
      title: '项目队列规模与六库证据总览',
      metrics: [
        { label: '纳入独立样本', value: primaryN ? `N = ${primaryN}` : `${projTables.length} 表`, sub: linkedAnalyses[0]?.tableName || '当前活跃研究队列' },
        { label: '主假设检验', value: primaryP != null ? `P = ${Number(primaryP).toPrecision(3)}` : 'R 确定性计算', sub: linkedAnalyses[0]?.name || '参数/非参数双重估计' },
        { label: '循证文献支撑', value: `${projPapers.length} 篇`, sub: '区分指南在用 vs 在野探索' },
        privacyMetric
      ],
      calloutTitle: firstSec?.heading || '核心研究摘要',
      bullets: (firstSec?.paragraphs?.length ? firstSec.paragraphs : [
        `围绕「${project.name}」建立原始表、清洗中间表与统计派生表三阶可追溯数据链。`,
        '所有组间检验与生存模型均由本地便携 R 引擎实测输出，杜绝大模型心算幻觉。'
      ]).slice(0, 4)
    });
  }

  // Convert remaining sections using varied visual archetypes (Flow, Two-Col Cards, Native Table, Numbered Cards)
  const remaining = (projTables.length || linkedAnalyses.length) ? sections.slice(1) : sections;
  remaining.forEach((sec, idx) => {
    for (const tbl of sec.tables) {
      slides.push({
        layout: 'native_table',
        tag: 'STRUCTURED TABLE',
        title: sec.heading,
        tableHeaders: tbl[0] || [],
        tableRows: tbl.slice(1, 9),
        callout: sec.paragraphs[0] || ''
      });
    }
    if (!sec.paragraphs.length) return;
    const isMethodOrFlow = /方法|流程|路线|步骤|设计|纳排|method|workflow|pipeline|design/i.test(sec.heading);
    if (isMethodOrFlow && sec.paragraphs.length >= 2 && sec.paragraphs.length <= 4) {
      slides.push({
        layout: 'three_step_flow',
        tag: 'STUDY WORKFLOW',
        title: sec.heading,
        bullets: sec.paragraphs
      });
    } else if (sec.paragraphs.length >= 4 || idx % 2 === 1) {
      const half = Math.ceil(sec.paragraphs.length / 2);
      slides.push({
        layout: 'two_col_cards',
        tag: 'KEY INSIGHTS',
        title: sec.heading,
        leftTitle: '核心要点与设计依据',
        rightTitle: '临床发现与方法学意义',
        leftBullets: sec.paragraphs.slice(0, half),
        rightBullets: sec.paragraphs.slice(half)
      });
    } else {
      slides.push({
        layout: 'bullets',
        tag: 'RESEARCH FINDINGS',
        title: sec.heading,
        callout: sec.paragraphs.length > 1 ? sec.paragraphs[0] : undefined,
        bullets: sec.paragraphs.length > 1 ? sec.paragraphs.slice(1) : sec.paragraphs
      });
    }
  });

  // 3. Linked R statistical analyses: figure_split + native_table for summary rows when rich!
  for (const a of linkedAnalyses) {
    const { rows, includeFigure } = analysisSummaryForExport(a);
    const hasImg = Boolean(includeFigure && resolveAnalysisImageBase64(projId, a.id));
    const statBadge = [
      `N = ${a.n}`,
      a.pValue != null ? `P = ${Number(a.pValue).toPrecision(4)}` : null,
      a.tableName ? `来源：${a.tableName}` : null
    ].filter(Boolean).join(' · ');

    if (hasImg) {
      const rowBullets = rows.slice(0, 4).map(r =>
        Object.entries(r)
          .filter(([, v]) => v !== '' && v != null)
          .slice(0, 4)
          .map(([k, v]) => `${k}: ${v}`)
          .join(' | ')
      ).filter(Boolean);

      slides.push({
        layout: 'figure_split',
        tag: 'BIOSTATISTICS & FIGURE',
        title: a.name,
        statBadge,
        analysisId: a.id,
        bullets: [
          `筛选范围：${a.filterSummary || '全部合格纳入记录'}（数据源 v${a.sourceVersion}）`,
          ...rowBullets
        ],
        notes: `分析 ID: ${a.id}, runId: ${a.runId || a.id}`
      });
    } else if (rows.length) {
      const headers = Object.keys(rows[0]).slice(0, 6);
      slides.push({
        layout: 'native_table',
        tag: 'STATISTICAL SUMMARY TABLE',
        title: `${a.name}（汇总三线表）`,
        tableHeaders: headers,
        tableRows: rows.slice(0, 8).map(r => headers.map(h => String(r[h] ?? ''))),
        callout: statBadge
      });
    }
  }

  // 4. References slide if citations exist
  const refPapers = [];
  const seen = new Set();
  for (const cid of d.citationIds || []) {
    const p = get('literature', cid);
    if (p && !p.deletedAt && !seen.has(p.id)) { seen.add(p.id); refPapers.push(p); }
  }
  for (const p of projPapers) {
    if (p.status === 'included' && !seen.has(p.id)) { seen.add(p.id); refPapers.push(p); }
  }
  if (refPapers.length) {
    slides.push({
      layout: 'bullets',
      tag: 'EVIDENCE REFERENCES',
      title: '核心循证文献与指南依据',
      bullets: refPapers.slice(0, 6).map((p, i) => {
        const authorsStr = String(p.authors || 'Unknown authors').slice(0, 38);
        const titleStr = String(p.title || 'Untitled').slice(0, 95);
        const journalStr = String(p.journal || '').trim();
        return `[${i + 1}] ${authorsStr} (${p.year || 'n.d.'}). ${titleStr}.${journalStr ? ` ${journalStr}.` : ''}`;
      })
    });
  }

  return {
    title: deckTitle,
    projectName: project.name,
    theme: themeId,
    sourceDocumentId: d.id,
    slides
  };
}
