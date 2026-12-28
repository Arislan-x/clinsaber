import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import PptxGenJS from 'pptxgenjs';
import { dataDir } from './store.mjs';
import { owned, projectOf } from './projects.mjs';
import { resolveAnalysisDiskDir } from './project-fs.mjs';
import { executeR } from './analysis.mjs';
import { withoutPlotDevices } from './figure-style.mjs';

const EMU_PER_INCH = 914400;
const EMU_PER_PT = 12700;

function xmlEsc(value) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function safeFileStem(analysis) {
  const base = String(analysis?.name || 'clinsaber_figure')
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 72) || 'clinsaber_figure';
  const shortRun = String(analysis?.runId || analysis?.id || 'run').slice(0, 8);
  return `${base}_${shortRun}`;
}

function toHexByte(n) {
  return Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0').toUpperCase();
}

export function parseSvgColor(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  if (!s || s === 'none' || s === 'transparent') return null;
  if (s === 'white') return 'FFFFFF';
  if (s === 'black') return '1B221F';

  const mHex6 = /^#([0-9a-fA-F]{6})$/.exec(s);
  if (mHex6) return mHex6[1].toUpperCase();
  const mHex3 = /^#([0-9a-fA-F]{3})$/.exec(s);
  if (mHex3) {
    const [r, g, b] = mHex3[1].toUpperCase().split('');
    return `${r}${r}${g}${g}${b}${b}`;
  }
  const mPct = /^rgb\(\s*([\d.]+)%\s*,\s*([\d.]+)%\s*,\s*([\d.]+)%\s*\)$/i.exec(s);
  if (mPct) {
    return (
      toHexByte((Number(mPct[1]) / 100) * 255) +
      toHexByte((Number(mPct[2]) / 100) * 255) +
      toHexByte((Number(mPct[3]) / 100) * 255)
    );
  }
  const mInt = /^rgb\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*\)$/i.exec(s);
  if (mInt) {
    return toHexByte(Number(mInt[1])) + toHexByte(Number(mInt[2])) + toHexByte(Number(mInt[3]));
  }
  return null;
}

function getAttr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i');
  const m = re.exec(tag);
  if (m) return m[1];
  const reSingle = new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i');
  const ms = reSingle.exec(tag);
  return ms ? ms[1] : null;
}

function getStyleOrAttr(tag, name) {
  const direct = getAttr(tag, name);
  if (direct !== null) return direct;
  const style = getAttr(tag, 'style');
  if (!style) return null;
  const re = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i');
  const m = re.exec(style);
  return m ? m[1].trim() : null;
}

export function parseSvgPathCommands(d, dx = 0, dy = 0) {
  if (!d) return [];
  const tokens = String(d).match(/[MmLlHhVvCcQqZz]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi);
  if (!tokens) return [];

  const cmds = [];
  let i = 0;
  let mode = '';
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  const nextNum = () => Number(tokens[i++]);

  while (i < tokens.length) {
    const tok = tokens[i];
    if (/^[A-Za-z]$/.test(tok)) {
      mode = tok;
      i++;
      if (mode === 'Z' || mode === 'z') {
        cmds.push({ cmd: 'Z', pts: [] });
        cx = sx;
        cy = sy;
        mode = '';
      }
      continue;
    }
    if (!mode) { i++; continue; }

    if (mode === 'M' || mode === 'm') {
      const rx = nextNum();
      const ry = nextNum();
      cx = mode === 'm' ? cx + rx : rx;
      cy = mode === 'm' ? cy + ry : ry;
      sx = cx;
      sy = cy;
      cmds.push({ cmd: 'M', pts: [cx + dx, cy + dy] });
      mode = mode === 'm' ? 'l' : 'L';
    } else if (mode === 'L' || mode === 'l') {
      const rx = nextNum();
      const ry = nextNum();
      cx = mode === 'l' ? cx + rx : rx;
      cy = mode === 'l' ? cy + ry : ry;
      cmds.push({ cmd: 'L', pts: [cx + dx, cy + dy] });
    } else if (mode === 'H' || mode === 'h') {
      const rx = nextNum();
      cx = mode === 'h' ? cx + rx : rx;
      cmds.push({ cmd: 'L', pts: [cx + dx, cy + dy] });
    } else if (mode === 'V' || mode === 'v') {
      const ry = nextNum();
      cy = mode === 'v' ? cy + ry : ry;
      cmds.push({ cmd: 'L', pts: [cx + dx, cy + dy] });
    } else if (mode === 'C' || mode === 'c') {
      const x1 = nextNum(), y1 = nextNum();
      const x2 = nextNum(), y2 = nextNum();
      const x = nextNum(), y = nextNum();
      const ax1 = mode === 'c' ? cx + x1 : x1;
      const ay1 = mode === 'c' ? cy + y1 : y1;
      const ax2 = mode === 'c' ? cx + x2 : x2;
      const ay2 = mode === 'c' ? cy + y2 : y2;
      cx = mode === 'c' ? cx + x : x;
      cy = mode === 'c' ? cy + y : y;
      cmds.push({ cmd: 'C', pts: [ax1 + dx, ay1 + dy, ax2 + dx, ay2 + dy, cx + dx, cy + dy] });
    } else if (mode === 'Q' || mode === 'q') {
      const qx = nextNum(), qy = nextNum();
      const x = nextNum(), y = nextNum();
      const aqx = mode === 'q' ? cx + qx : qx;
      const aqy = mode === 'q' ? cy + qy : qy;
      const nx = mode === 'q' ? cx + x : x;
      const ny = mode === 'q' ? cy + y : y;
      const c1x = cx + (2 / 3) * (aqx - cx);
      const c1y = cy + (2 / 3) * (aqy - cy);
      const c2x = nx + (2 / 3) * (aqx - nx);
      const c2y = ny + (2 / 3) * (aqy - ny);
      cx = nx;
      cy = ny;
      cmds.push({ cmd: 'C', pts: [c1x + dx, c1y + dy, c2x + dx, c2y + dy, cx + dx, cy + dy] });
    } else {
      i++;
    }
  }
  return cmds;
}

function circleToCommands(cx, cy, r) {
  const k = 0.55228475 * r;
  return [
    { cmd: 'M', pts: [cx + r, cy] },
    { cmd: 'C', pts: [cx + r, cy + k, cx + k, cy + r, cx, cy + r] },
    { cmd: 'C', pts: [cx - k, cy + r, cx - r, cy + k, cx - r, cy] },
    { cmd: 'C', pts: [cx - r, cy - k, cx - k, cy - r, cx, cy - r] },
    { cmd: 'C', pts: [cx + k, cy - r, cx + r, cy - k, cx + r, cy] },
    { cmd: 'Z', pts: [] }
  ];
}

function parseSvgToVectorItems(svgText) {
  const vbMatch = /\bviewBox\s*=\s*"([^"]+)"/i.exec(svgText);
  let vbW = 547;
  let vbH = 374;
  if (vbMatch) {
    const nums = vbMatch[1].trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums[2] > 0 && nums[3] > 0) {
      vbW = nums[2];
      vbH = nums[3];
    }
  }

  // Extract glyph path definitions from <defs>
  const glyphMap = new Map();
  const defsMatch = /<defs>([\s\S]*?)<\/defs>/i.exec(svgText);
  if (defsMatch) {
    const defsXml = defsMatch[1];
    const glyphRe = /<(?:g|symbol)\b[^>]*\bid\s*=\s*"(glyph-[^"]+)"[^>]*>([\s\S]*?)<\/(?:g|symbol)>/gi;
    let gm;
    while ((gm = glyphRe.exec(defsXml)) !== null) {
      const id = gm[1];
      const inner = gm[2];
      const pm = /\bd\s*=\s*"([^"]*)"/i.exec(inner);
      if (pm && pm[1].trim()) {
        glyphMap.set(id, pm[1]);
      }
    }
  }

  // Strip <defs>...</defs> so clipPath/glyph definitions are not parsed as drawn shapes
  const bodyXml = svgText
    .replace(/^[\s\S]*?<svg\b[^>]*>/i, '')
    .replace(/<\/svg>\s*$/i, '')
    .replace(/<defs>[\s\S]*?<\/defs>/gi, '');

  const items = [];
  // Match either a <g ...>...</g> block containing <use> glyphs, or individual primitive tags
  const tokenRe = /<g\b([^>]*)>([\s\S]*?)<\/g>|<(path|rect|circle|line|polyline|polygon)\b([^>]*?)\/?>/gi;
  let m;
  let idx = 0;

  function pushPrimitive(kind, attrStr, inheritedFill = null, inheritedFillOp = null) {
    const fillHex = parseSvgColor(getStyleOrAttr(attrStr, 'fill')) ?? inheritedFill;
    const strokeHex = parseSvgColor(getStyleOrAttr(attrStr, 'stroke'));
    const fillOpRaw = getStyleOrAttr(attrStr, 'fill-opacity');
    const strokeOpRaw = getStyleOrAttr(attrStr, 'stroke-opacity');
    const fillOpacity = fillOpRaw !== null ? Number(fillOpRaw) : (inheritedFillOp ?? 1);
    const strokeOpacity = strokeOpRaw !== null ? Number(strokeOpRaw) : 1;
    const swRaw = getStyleOrAttr(attrStr, 'stroke-width');
    const strokeWidthPt = swRaw !== null && Number.isFinite(Number(swRaw)) ? Number(swRaw) : 0.75;
    const dashRaw = getStyleOrAttr(attrStr, 'stroke-dasharray');
    const isDashed = Boolean(dashRaw && dashRaw !== 'none');

    if (!fillHex && !strokeHex) return;

    let commands = [];
    if (kind === 'path') {
      const d = getAttr(attrStr, 'd');
      commands = parseSvgPathCommands(d);
    } else if (kind === 'rect') {
      const x = Number(getAttr(attrStr, 'x') || 0);
      const y = Number(getAttr(attrStr, 'y') || 0);
      const w = Number(getAttr(attrStr, 'width') || 0);
      const h = Number(getAttr(attrStr, 'height') || 0);
      // Skip oversized Cairo white background canvas rect
      if ((x < 0 || y < 0 || (w >= vbW * 0.98 && h >= vbH * 0.98)) && fillHex === 'FFFFFF' && !strokeHex) {
        return;
      }
      if (w > 0 && h > 0) {
        commands = [
          { cmd: 'M', pts: [x, y] },
          { cmd: 'L', pts: [x + w, y] },
          { cmd: 'L', pts: [x + w, y + h] },
          { cmd: 'L', pts: [x, y + h] },
          { cmd: 'Z', pts: [] }
        ];
      }
    } else if (kind === 'line') {
      const x1 = Number(getAttr(attrStr, 'x1') || 0);
      const y1 = Number(getAttr(attrStr, 'y1') || 0);
      const x2 = Number(getAttr(attrStr, 'x2') || 0);
      const y2 = Number(getAttr(attrStr, 'y2') || 0);
      commands = [{ cmd: 'M', pts: [x1, y1] }, { cmd: 'L', pts: [x2, y2] }];
    } else if (kind === 'circle') {
      const cx = Number(getAttr(attrStr, 'cx') || 0);
      const cy = Number(getAttr(attrStr, 'cy') || 0);
      const r = Number(getAttr(attrStr, 'r') || 0);
      if (r > 0) commands = circleToCommands(cx, cy, r);
    } else if (kind === 'polyline' || kind === 'polygon') {
      const ptsRaw = (getAttr(attrStr, 'points') || '').trim();
      const nums = ptsRaw.split(/[\s,]+/).map(Number).filter(Number.isFinite);
      if (nums.length >= 4) {
        commands.push({ cmd: 'M', pts: [nums[0], nums[1]] });
        for (let k = 2; k + 1 < nums.length; k += 2) {
          commands.push({ cmd: 'L', pts: [nums[k], nums[k + 1]] });
        }
        if (kind === 'polygon') commands.push({ cmd: 'Z', pts: [] });
      }
    }

    if (!commands.length) return;
    items.push({
      name: `VectorShape_${++idx}`,
      commands,
      fillHex: fillOpacity > 0 ? fillHex : null,
      fillOpacity: Math.max(0, Math.min(1, Number.isFinite(fillOpacity) ? fillOpacity : 1)),
      strokeHex: strokeOpacity > 0 && strokeWidthPt > 0 ? strokeHex : null,
      strokeOpacity: Math.max(0, Math.min(1, Number.isFinite(strokeOpacity) ? strokeOpacity : 1)),
      strokeWidthPt,
      isDashed
    });
  }

  while ((m = tokenRe.exec(bodyXml)) !== null) {
    if (m[1] !== undefined) {
      const gAttrs = m[1];
      const gInner = m[2];
      const gFill = parseSvgColor(getStyleOrAttr(gAttrs, 'fill'));
      const gFillOpRaw = getStyleOrAttr(gAttrs, 'fill-opacity');
      const gFillOp = gFillOpRaw !== null && Number.isFinite(Number(gFillOpRaw)) ? Number(gFillOpRaw) : 1;

      if (/<use\b/i.test(gInner)) {
        const compoundCmds = [];
        const useRe = /<use\b([^>]*?)\/?>/gi;
        let um;
        while ((um = useRe.exec(gInner)) !== null) {
          const uAttrs = um[1];
          const href = (getAttr(uAttrs, 'xlink:href') || getAttr(uAttrs, 'href') || '').replace(/^#/, '');
          const glyphD = glyphMap.get(href);
          if (!glyphD) continue;
          const gx = Number(getAttr(uAttrs, 'x') || 0);
          const gy = Number(getAttr(uAttrs, 'y') || 0);
          const sub = parseSvgPathCommands(glyphD, gx, gy);
          if (sub.length) compoundCmds.push(...sub);
        }
        if (compoundCmds.length && gFill) {
          items.push({
            name: `VectorLabel_${++idx}`,
            commands: compoundCmds,
            fillHex: gFill,
            fillOpacity: gFillOp,
            strokeHex: null,
            strokeOpacity: 1,
            strokeWidthPt: 0,
            isDashed: false
          });
        }
      } else {
        const innerPrimRe = /<(path|rect|circle|line|polyline|polygon)\b([^>]*?)\/?>/gi;
        let pm;
        while ((pm = innerPrimRe.exec(gInner)) !== null) {
          pushPrimitive(pm[1].toLowerCase(), pm[2], gFill, gFillOp);
        }
      }
    } else if (m[3]) {
      pushPrimitive(m[3].toLowerCase(), m[4]);
    }
  }

  return { vbW, vbH, items };
}

function buildDrawingMlShapeXml(shapeId, item, stageOffsetX, stageOffsetY, emuPerUnit) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of item.commands) {
    for (let i = 0; i + 1 < c.pts.length; i += 2) {
      const px = c.pts[i];
      const py = c.pts[i + 1];
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return '';

  const rawW = Math.max(0, maxX - minX);
  const rawH = Math.max(0, maxY - minY);
  const offX = Math.max(0, Math.round(stageOffsetX + minX * emuPerUnit));
  const offY = Math.max(0, Math.round(stageOffsetY + minY * emuPerUnit));
  const extCx = Math.max(0, Math.round(rawW * emuPerUnit));
  const extCy = Math.max(0, Math.round(rawH * emuPerUnit));

  const COORD_SCALE = 100;
  const pathW = Math.max(1, Math.round(rawW * COORD_SCALE));
  const pathH = Math.max(1, Math.round(rawH * COORD_SCALE));
  const toLX = x => Math.max(0, Math.min(pathW, Math.round((x - minX) * COORD_SCALE)));
  const toLY = y => Math.max(0, Math.min(pathH, Math.round((y - minY) * COORD_SCALE)));

  const pathOps = [];
  for (const c of item.commands) {
    if (c.cmd === 'M') {
      pathOps.push(`<a:moveTo><a:pt x="${toLX(c.pts[0])}" y="${toLY(c.pts[1])}"/></a:moveTo>`);
    } else if (c.cmd === 'L') {
      pathOps.push(`<a:lnTo><a:pt x="${toLX(c.pts[0])}" y="${toLY(c.pts[1])}"/></a:lnTo>`);
    } else if (c.cmd === 'C') {
      pathOps.push(
        `<a:cubicBezTo>` +
        `<a:pt x="${toLX(c.pts[0])}" y="${toLY(c.pts[1])}"/>` +
        `<a:pt x="${toLX(c.pts[2])}" y="${toLY(c.pts[3])}"/>` +
        `<a:pt x="${toLX(c.pts[4])}" y="${toLY(c.pts[5])}"/>` +
        `</a:cubicBezTo>`
      );
    } else if (c.cmd === 'Z') {
      pathOps.push(`<a:close/>`);
    }
  }

  let fillXml = '<a:noFill/>';
  if (item.fillHex) {
    const alphaTag = item.fillOpacity < 0.999
      ? `<a:alpha val="${Math.max(1000, Math.min(100000, Math.round(item.fillOpacity * 100000)))}"/>`
      : '';
    fillXml = `<a:solidFill><a:srgbClr val="${item.fillHex}">${alphaTag}</a:srgbClr></a:solidFill>`;
  }

  let lineXml = '<a:ln><a:noFill/></a:ln>';
  if (item.strokeHex) {
    const lineW = Math.max(3175, Math.round(item.strokeWidthPt * emuPerUnit));
    const sAlphaTag = item.strokeOpacity < 0.999
      ? `<a:alpha val="${Math.max(1000, Math.min(100000, Math.round(item.strokeOpacity * 100000)))}"/>`
      : '';
    const dashTag = item.isDashed ? '<a:prstDash val="dash"/>' : '';
    lineXml = `<a:ln w="${lineW}" cap="rnd" cmpd="sng"><a:solidFill><a:srgbClr val="${item.strokeHex}">${sAlphaTag}</a:srgbClr></a:solidFill>${dashTag}<a:round/></a:ln>`;
  }

  return (
    `<p:sp>` +
      `<p:nvSpPr>` +
        `<p:cNvPr id="${shapeId}" name="${xmlEsc(item.name)}"/>` +
        `<p:cNvSpPr/>` +
        `<p:nvPr/>` +
      `</p:nvSpPr>` +
      `<p:spPr>` +
        `<a:xfrm>` +
          `<a:off x="${offX}" y="${offY}"/>` +
          `<a:ext cx="${extCx}" cy="${extCy}"/>` +
        `</a:xfrm>` +
        `<a:custGeom>` +
          `<a:avLst/>` +
          `<a:gdLst/>` +
          `<a:ahLst/>` +
          `<a:cxnLst/>` +
          `<a:rect l="l" t="t" r="r" b="b"/>` +
          `<a:pathLst>` +
            `<a:path w="${pathW}" h="${pathH}">${pathOps.join('')}</a:path>` +
          `</a:pathLst>` +
        `</a:custGeom>` +
        fillXml +
        lineXml +
      `</p:spPr>` +
    `</p:sp>`
  );
}

export async function exportAnalysisToVectorPptx(projectId, analysisId) {
  const analysis = owned('analysis', analysisId, projectId);
  const project = projectOf(projectId);
  const runDir = resolveAnalysisDiskDir(analysis, projectId);
  const svgPath = path.join(runDir, 'figure.svg');
  const pngPath = path.join(runDir, 'figure.png');
  if (!existsSync(svgPath)) {
    throw Object.assign(new Error('当前统计分析尚未生成矢量图形。'), { status: 404 });
  }

  const svgText = readFileSync(svgPath, 'utf8');
  const { vbW, vbH, items } = parseSvgToVectorItems(svgText);

  const pres = new PptxGenJS();
  pres.layout = 'LAYOUT_WIDE'; // 13.3333 x 7.5 in
  pres.author = 'ClinSaber Workstation';
  pres.subject = `${project.name} · ${analysis.name}`;
  pres.title = analysis.name;

  const slideWIn = 13.3333;
  const slideHIn = 7.5;
  const maxBoxWIn = 11.6;
  const maxBoxHIn = 6.35;
  const aspect = vbW / Math.max(1, vbH);
  let targetWIn = maxBoxWIn;
  let targetHIn = targetWIn / aspect;
  if (targetHIn > maxBoxHIn) {
    targetHIn = maxBoxHIn;
    targetWIn = targetHIn * aspect;
  }
  const leftIn = (slideWIn - targetWIn) / 2;
  const topIn = 0.36 + (maxBoxHIn - targetHIn) / 2;

  // Slide 1: Native Editable Vector Shapes (<p:sp><a:custGeom>)
  const slide1 = pres.addSlide();
  slide1.background = { color: 'FFFFFF' };
  slide1.addText(
    `${project.name} · R #${String(analysis.runId || analysis.id).slice(0, 8)} · N=${analysis.n}  |  可编辑原生矢量形状页（可直接点选任意箱体、散点、线条改色或拖动）`,
    {
      x: 0.55, y: 7.06, w: 12.2, h: 0.28,
      fontFace: 'Microsoft YaHei', fontSize: 8.5, color: '64748B', align: 'center'
    }
  );

  // Slide 2: Official Office asvg:svgBlip Lossless Vector SVG Graphic
  const slide2 = pres.addSlide();
  slide2.background = { color: 'FFFFFF' };
  if (existsSync(pngPath)) {
    const pngBase64 = `image/png;base64,${readFileSync(pngPath).toString('base64')}`;
    slide2.addImage({
      data: pngBase64,
      x: leftIn,
      y: topIn,
      w: targetWIn,
      h: targetHIn
    });
  }
  slide2.addText(
    `${project.name} · R #${String(analysis.runId || analysis.id).slice(0, 8)} · N=${analysis.n}  |  Office 无损矢量 SVG 原图页（整图无损缩放，可在 PowerPoint 中右键「转换为形状」）`,
    {
      x: 0.55, y: 7.06, w: 12.2, h: 0.28,
      fontFace: 'Microsoft YaHei', fontSize: 8.5, color: '64748B', align: 'center'
    }
  );

  const baseBuf = await pres.write({ outputType: 'nodebuffer' });
  const zip = await JSZip.loadAsync(baseBuf);

  // Inject native DrawingML vector shapes into Slide 1
  const slide1File = zip.file('ppt/slides/slide1.xml');
  if (slide1File && items.length > 0) {
    let s1Xml = await slide1File.async('string');
    let maxId = 10;
    for (const idMatch of s1Xml.matchAll(/\bid="(\d+)"/g)) {
      const n = Number(idMatch[1]);
      if (n > maxId) maxId = n;
    }
    const stageOffX = Math.round(leftIn * EMU_PER_INCH);
    const stageOffY = Math.round(topIn * EMU_PER_INCH);
    const emuPerUnit = (targetWIn * EMU_PER_INCH) / Math.max(1, vbW);

    const shapesXml = items
      .map(item => buildDrawingMlShapeXml(++maxId, item, stageOffX, stageOffY, emuPerUnit))
      .filter(Boolean)
      .join('');

    s1Xml = s1Xml.replace('</p:spTree>', `${shapesXml}</p:spTree>`);
    zip.file('ppt/slides/slide1.xml', s1Xml);
  }

  // Inject lossless SVG vector blip (asvg:svgBlip) into Slide 2
  const slide2File = zip.file('ppt/slides/slide2.xml');
  const slide2RelsFile = zip.file('ppt/slides/_rels/slide2.xml.rels');
  const contentTypesFile = zip.file('[Content_Types].xml');
  if (slide2File && slide2RelsFile && contentTypesFile && existsSync(pngPath)) {
    zip.file('ppt/media/figure_vector.svg', Buffer.from(svgText, 'utf8'));

    let ctXml = await contentTypesFile.async('string');
    if (!/\bExtension="svg"/i.test(ctXml)) {
      ctXml = ctXml.replace(
        '</Types>',
        '<Default Extension="svg" ContentType="image/svg+xml"/></Types>'
      );
      zip.file('[Content_Types].xml', ctXml);
    }

    let relsXml = await slide2RelsFile.async('string');
    const svgRelId = 'rIdVecSvg99';
    if (!relsXml.includes(svgRelId)) {
      relsXml = relsXml.replace(
        '</Relationships>',
        `<Relationship Id="${svgRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/figure_vector.svg"/></Relationships>`
      );
      zip.file('ppt/slides/_rels/slide2.xml.rels', relsXml);
    }

    let s2Xml = await slide2File.async('string');
    const svgExtXml =
      `<a:extLst>` +
        `<a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}">` +
          `<asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svgRelId}"/>` +
        `</a:ext>` +
      `</a:extLst>`;

    if (/<a:blip\b[^>]*\/>/.test(s2Xml)) {
      s2Xml = s2Xml.replace(/<a:blip\b([^>]*)\/>/, `<a:blip$1>${svgExtXml}</a:blip>`);
    } else if (/<a:blip\b[^>]*>/.test(s2Xml)) {
      s2Xml = s2Xml.replace(/<\/a:blip>/, `${svgExtXml}</a:blip>`);
    }
    zip.file('ppt/slides/slide2.xml', s2Xml);
  }

  const outBuffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
  return {
    filename: `${safeFileStem(analysis)}_vector.pptx`,
    buffer: outBuffer,
    vectorShapeCount: items.length
  };
}

export async function exportAnalysisToAi(projectId, analysisId) {
  const analysis = owned('analysis', analysisId, projectId);
  const runDir = resolveAnalysisDiskDir(analysis, projectId);
  const cachedAiPath = path.join(runDir, 'figure.ai');

  if (existsSync(cachedAiPath)) {
    const existing = readFileSync(cachedAiPath);
    if (existing.length > 64 && existing.subarray(0, 5).toString('ascii') === '%PDF-') {
      return { filename: `${safeFileStem(analysis)}.ai`, buffer: existing };
    }
  }

  const rFilePath = path.join(runDir, 'analysis.R');
  const cohortPath = path.join(runDir, 'cohort.csv');
  const rawScript = existsSync(rFilePath) ? readFileSync(rFilePath, 'utf8') : String(analysis.code || '');
  if (!rawScript.trim() || !existsSync(cohortPath)) {
    throw Object.assign(new Error('当前统计分析缺少可重放的矢量绘图脚本或队列快照。'), { status: 404 });
  }

  const cleanScript = withoutPlotDevices(rawScript);
  const svgCallRe = /\b(?:clinsaber_svg|medagi_svg|svg)\s*\(\s*(?:(?:filename|file)\s*=\s*)?["']figure\.svg["']/;
  if (!svgCallRe.test(cleanScript)) {
    throw Object.assign(new Error('当前分析未包含矢量图形输出调用。'), { status: 400 });
  }

  const aiScript = cleanScript.replace(svgCallRe, 'clinsaber_ai("figure.ai"');
  const tmp = mkdtempSync(path.join(tmpdir(), 'clinsaber-ai-export-'));
  try {
    copyFileSync(cohortPath, path.join(tmp, 'cohort.csv'));
    await executeR(aiScript, tmp);
    const builtAi = path.join(tmp, 'figure.ai');
    if (!existsSync(builtAi)) {
      throw new Error('R Cairo 未能生成 .ai 矢量文件。');
    }
    const buf = readFileSync(builtAi);
    try { writeFileSync(cachedAiPath, buf); } catch { /* cache best-effort */ }
    return {
      filename: `${safeFileStem(analysis)}.ai`,
      buffer: buf
    };
  } finally {
    try { rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}
