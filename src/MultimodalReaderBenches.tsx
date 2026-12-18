import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, BoxSelect, Check, Contrast, Crosshair, Database, Dna, Eye,
  FolderOpen, Hand, Layers, LoaderCircle, Maximize2, Microscope, Pause,
  Play, Plus, RotateCcw, Ruler, Scan, Upload, ZoomIn, ZoomOut
} from 'lucide-react';
import { api, tr } from './api';
import { useI18n } from './i18n';
import type { ToolPackManifest } from './types';

/* ============================================================================
 * 1. DIGITAL PATHOLOGY WSI VIRTUAL MICROSCOPE & DIGITAL H-SCORE WORKSTATION
 * ============================================================================ */

interface WsiSlideSummary {
  slideIndex: number;
  slideToken: string;
  patientToken: string;
  stain: string;
  stainModality: string;
  format: string;
  sizeMb: number;
}

interface WsiSlidePreview {
  ok: boolean;
  slideIndex: number;
  slideToken: string;
  patientToken: string;
  stain: string;
  stainModality: string;
  format: string;
  sizeMb: number;
  widthPx: number;
  heightPx: number;
  gigapixels: number;
  pyramidLevels: number;
  mpp: number;
  objective: number;
  tissueForegroundPct: number;
  hematoxylinOdMean: number;
  secondChannelOdMean: number;
  cellularityOrPositivityPct: number;
  previewDataUrl?: string | null;
}

interface PathologyArchiveStatus {
  available: boolean;
  reason?: string;
  openslideAvailable?: boolean;
  totalCases?: number;
  wsiScannedCases?: number;
  uniqueWsiPatients?: number;
  repeatWsiSpecimens?: number;
  onDiskQueueSlides?: number;
  onDiskQueueUniqueCases?: number;
  onDiskQueueTotalGb?: number;
  onDiskFormats?: Record<string, number>;
}

interface RoiQuantStats {
  areaMm2: number;
  foregroundPct: number;
  hOdMean: number;
  ch2OdMean: number;
  hScore: number; // 0 - 300 digital H-Score
  gradeBins: [number, number, number, number]; // % in 0, 1+, 2+, 3+
}

const INV_HE = [
  [1.87798, -0.09871, -0.55178],
  [-1.00767, 1.13473, -0.48040],
  [-0.55611, -0.13019, 1.57358]
];
const INV_HDAB = [
  [1.83804, -0.34139, -0.55794],
  [-1.12748, 0.85458, -0.17433],
  [0.22255, -0.57780, 1.52995]
];

/**
 * Generates a realistic brightfield H&E / IHC histology field on an offscreen canvas
 * when no local slide file is mounted yet, so the virtual microscope is immediately interactive.
 */
function buildProceduralHistologyDataUrl(isIhc = false): string {
  const w = 720;
  const h = 480;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d');
  if (!ctx) return '';

  // Glass background + irregular tissue biopsy section contour
  ctx.fillStyle = '#f5f6f4';
  ctx.fillRect(0, 0, w, h);

  ctx.save();
  ctx.beginPath();
  for (let a = 0; a <= Math.PI * 2 + 0.05; a += 0.08) {
    const rad = 1.0 + 0.08 * Math.sin(a * 3 + 0.4) + 0.05 * Math.cos(a * 5);
    const px = w * 0.5 + Math.cos(a) * (w * 0.42) * rad;
    const py = h * 0.5 + Math.sin(a) * (h * 0.41) * rad;
    if (a === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.clip();

  // Eosinophilic fibrillary matrix / IHC counterstain background
  const grad = ctx.createRadialGradient(w * 0.46, h * 0.48, 30, w * 0.5, h * 0.5, w * 0.46);
  if (isIhc) {
    grad.addColorStop(0, '#e9edf2');
    grad.addColorStop(1, '#dde3ec');
  } else {
    grad.addColorStop(0, '#f0bfd0');
    grad.addColorStop(0.65, '#ebaec3');
    grad.addColorStop(1, '#f3cdd9');
  }
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle fibrillary stroma strokes
  ctx.strokeStyle = isIhc ? 'rgba(182, 194, 214, 0.38)' : 'rgba(218, 128, 162, 0.34)';
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 240; i++) {
    const sx = ((i * 97) % w);
    const sy = ((i * 61) % h);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(sx + 18, sy + ((i % 7) - 3) * 4, sx + 36, sy + ((i % 5) - 2) * 3);
    ctx.stroke();
  }

  // Microvascular branching lumen
  ctx.fillStyle = '#fafaf8';
  ctx.strokeStyle = isIhc ? '#b8947a' : '#c65b7c';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.ellipse(w * 0.36, h * 0.44, 28, 13, 0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // Deterministic cellular nuclei distribution (Hematoxylin blue-purple + DAB brown positive subset)
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let n = 0; n < 680; n++) {
    const nx = 44 + rnd() * (w - 88);
    const ny = 38 + rnd() * (h - 76);
    if (Math.hypot((nx - w * 0.36) / 31, (ny - h * 0.44) / 16) < 1) continue;
    const rx = 2.6 + rnd() * 3.4;
    const ry = 2.1 + rnd() * 2.6;
    const rot = rnd() * Math.PI;
    const dabHotspot = Math.hypot(nx - w * 0.58, ny - h * 0.48) < 135;
    const isPositive = isIhc && (dabHotspot ? rnd() < 0.62 : rnd() < 0.18);

    ctx.beginPath();
    ctx.ellipse(nx, ny, rx, ry, rot, 0, Math.PI * 2);
    if (isPositive) {
      const strong = rnd() > 0.42;
      ctx.fillStyle = strong ? 'rgba(104, 58, 26, 0.90)' : 'rgba(152, 96, 48, 0.82)';
    } else {
      const hyper = rnd() > 0.45;
      ctx.fillStyle = hyper ? 'rgba(68, 52, 126, 0.86)' : 'rgba(102, 86, 158, 0.74)';
    }
    ctx.fill();
  }
  ctx.restore();
  return c.toDataURL('image/jpeg', 0.9);
}

export function DigitalPathologyWsiReaderBench({
  scope,
  onOpenTable,
  onRefresh,
  onError
}: {
  scope: string;
  onOpenTable: (tableId: string) => void;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const { t } = useI18n();
  const [status, setStatus] = useState<PathologyArchiveStatus | null>(null);
  const [loadingStatus, setLoadingStatus] = useState(true);
  const [mode, setMode] = useState<'archive' | 'directory'>('archive');
  const [archiveScope, setArchiveScope] = useState<'on_disk_queue_wsi' | 'wsi_glioma_molecular'>('on_disk_queue_wsi');
  const [dirPath, setDirPath] = useState('');
  const [limit, setLimit] = useState(120);

  const [slides, setSlides] = useState<WsiSlideSummary[]>([]);
  const [selectedSlideIdx, setSelectedSlideIdx] = useState(0);
  const [preview, setPreview] = useState<WsiSlidePreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const [channelMode, setChannelMode] = useState<'rgb' | 'hematoxylin' | 'second' | 'mask'>('rgb');
  const [toolMode, setToolMode] = useState<'pan' | 'roi'>('pan');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragStart, setDragStart] = useState<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const [roiBox, setRoiBox] = useState<{ x1: number; y1: number; x2: number; y2: number; drawing: boolean } | null>(null);
  const [roiStats, setRoiStats] = useState<RoiQuantStats | null>(null);
  const [cursorProbe, setCursorProbe] = useState<{ xPx: number; yPx: number; hOd: number; sOd: number } | null>(null);
  const [fallbackUrl, setFallbackUrl] = useState<string>('');

  const [importing, setImporting] = useState(false);
  const [receipt, setReceipt] = useState<{
    tableName: string;
    slideRecords: number;
    uniquePatients: number;
    repeatSlidesDetected: number;
    projectTableId?: string;
  } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const deconvolvedCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const rawPixelDataRef = useRef<ImageData | null>(null);
  const fileUploadRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setFallbackUrl(buildProceduralHistologyDataUrl(false));
  }, []);

  useEffect(() => {
    let active = true;
    setLoadingStatus(true);
    api<PathologyArchiveStatus>(`${scope}/wsi/status`)
      .then(res => {
        if (!active) return;
        setStatus(res);
        if (!res.available) {
          setMode('directory');
          setPreview({
            ok: true,
            slideIndex: 0,
            slideToken: 'WSI-REF-HE01',
            patientToken: 'PT-REFERENCE',
            stain: 'HE',
            stainModality: 'HE',
            format: 'tar',
            sizeMb: 842.5,
            widthPx: 87552,
            heightPx: 65664,
            gigapixels: 5.7498,
            pyramidLevels: 7,
            mpp: 0.25,
            objective: 40,
            tissueForegroundPct: 64.2,
            hematoxylinOdMean: 0.248,
            secondChannelOdMean: 0.162,
            cellularityOrPositivityPct: 31.4,
            previewDataUrl: buildProceduralHistologyDataUrl(false)
          });
        }
      })
      .catch(() => { if (active) setStatus({ available: false }); })
      .finally(() => { if (active) setLoadingStatus(false); });
    return () => { active = false; };
  }, [scope]);

  async function loadSlideList(targetMode = mode, targetDir = dirPath) {
    if (targetMode === 'directory' && !targetDir.trim()) return;
    try {
      const q = new URLSearchParams({ mode: targetMode, dir: targetDir, limit: '36' });
      const res = await api<{ ok: boolean; slides: WsiSlideSummary[] }>(`${scope}/wsi/slides?${q.toString()}`);
      setSlides(res.slides || []);
      if (res.slides?.length) {
        setSelectedSlideIdx(0);
        void fetchSlidePreview(0, targetMode, targetDir);
      }
    } catch (e) {
      onError((e as Error).message);
    }
  }

  useEffect(() => {
    if (status?.available && mode === 'archive') {
      void loadSlideList('archive', '');
    }
  }, [status?.available, mode]);

  async function fetchSlidePreview(idx: number, targetMode = mode, targetDir = dirPath) {
    setLoadingPreview(true);
    setRoiBox(null);
    setRoiStats(null);
    try {
      const res = await api<WsiSlidePreview>(`${scope}/wsi/preview`, 'POST', {
        mode: targetMode,
        directoryPath: targetDir,
        slideIndex: idx
      });
      setPreview(res);
      setZoom(1);
      setPan({ x: 0, y: 0 });
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoadingPreview(false);
    }
  }

  const activeImageUrl = preview?.previewDataUrl || fallbackUrl;
  const isIhc = (preview?.stainModality || 'HE') === 'IHC';

  // Render image + Beer-Lambert optical density channel onto offscreen/stage canvas
  useEffect(() => {
    const canvas = deconvolvedCanvasRef.current;
    if (!canvas || !activeImageUrl) return;
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth || 720;
      const h = img.naturalHeight || 480;
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, w, h);
      const origFrame = ctx.getImageData(0, 0, w, h);
      rawPixelDataRef.current = origFrame;

      if (channelMode === 'rgb') return;

      const outFrame = ctx.createImageData(w, h);
      const src = origFrame.data;
      const dst = outFrame.data;
      const inv = isIhc ? INV_HDAB : INV_HE;

      for (let i = 0; i < src.length; i += 4) {
        const r = src[i];
        const g = src[i + 1];
        const b = src[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        const isFg = lum < 234 && (lum < 220 || chroma > 10);

        if (channelMode === 'mask') {
          dst[i] = isFg ? 44 : 20;
          dst[i + 1] = isFg ? 158 : 26;
          dst[i + 2] = isFg ? 122 : 24;
          dst[i + 3] = 255;
          continue;
        }

        const od0 = -Math.log10(Math.max(1, r) / 255);
        const od1 = -Math.log10(Math.max(1, g) / 255);
        const od2 = -Math.log10(Math.max(1, b) / 255);
        const hVal = Math.max(0, od0 * inv[0][0] + od1 * inv[1][0] + od2 * inv[2][0]);
        const sVal = Math.max(0, od0 * inv[0][1] + od1 * inv[1][1] + od2 * inv[2][1]);

        if (channelMode === 'hematoxylin') {
          const tNorm = Math.min(1, hVal / 0.85);
          dst[i] = Math.round(246 - tNorm * 204);
          dst[i + 1] = Math.round(247 - tNorm * 194);
          dst[i + 2] = Math.round(252 - tNorm * 88);
        } else {
          const tNorm = Math.min(1, sVal / 0.85);
          if (isIhc) {
            dst[i] = Math.round(249 - tNorm * 124);
            dst[i + 1] = Math.round(245 - tNorm * 176);
            dst[i + 2] = Math.round(238 - tNorm * 210);
          } else {
            dst[i] = Math.round(251 - tNorm * 38);
            dst[i + 1] = Math.round(245 - tNorm * 182);
            dst[i + 2] = Math.round(248 - tNorm * 112);
          }
        }
        dst[i + 3] = 255;
      }
      ctx.putImageData(outFrame, 0, 0);
    };
    img.src = activeImageUrl;
  }, [activeImageUrl, channelMode, isIhc]);

  // Compute digital H-Score (0-300) and OD statistics whenever an ROI rectangle is finished
  function computeRoiMorphometry(box: { x1: number; y1: number; x2: number; y2: number }) {
    const raw = rawPixelDataRef.current;
    if (!raw) return;
    const minX = Math.max(0, Math.min(raw.width - 1, Math.floor(Math.min(box.x1, box.x2) * raw.width)));
    const maxX = Math.max(minX + 1, Math.min(raw.width, Math.ceil(Math.max(box.x1, box.x2) * raw.width)));
    const minY = Math.max(0, Math.min(raw.height - 1, Math.floor(Math.min(box.y1, box.y2) * raw.height)));
    const maxY = Math.max(minY + 1, Math.min(raw.height, Math.ceil(Math.max(box.y1, box.y2) * raw.height)));

    const inv = isIhc ? INV_HDAB : INV_HE;
    let total = 0;
    let fg = 0;
    let hSum = 0;
    let sSum = 0;
    const bins = [0, 0, 0, 0]; // 0, 1+, 2+, 3+

    for (let y = minY; y < maxY; y++) {
      for (let x = minX; x < maxX; x++) {
        total++;
        const off = (y * raw.width + x) * 4;
        const r = raw.data[off];
        const g = raw.data[off + 1];
        const b = raw.data[off + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (lum < 234 && (lum < 220 || chroma > 10)) {
          fg++;
          const od0 = -Math.log10(Math.max(1, r) / 255);
          const od1 = -Math.log10(Math.max(1, g) / 255);
          const od2 = -Math.log10(Math.max(1, b) / 255);
          const hVal = Math.max(0, od0 * inv[0][0] + od1 * inv[1][0] + od2 * inv[2][0]);
          const sVal = Math.max(0, od0 * inv[0][1] + od1 * inv[1][1] + od2 * inv[2][1]);
          hSum += hVal;
          sSum += sVal;
          const targetOd = isIhc ? sVal : hVal;
          if (targetOd >= 0.48) bins[3]++;
          else if (targetOd >= 0.28) bins[2]++;
          else if (targetOd >= 0.14) bins[1]++;
          else bins[0]++;
        }
      }
    }

    const denom = Math.max(1, fg);
    const pct0 = Number(((bins[0] / denom) * 100).toFixed(1));
    const pct1 = Number(((bins[1] / denom) * 100).toFixed(1));
    const pct2 = Number(((bins[2] / denom) * 100).toFixed(1));
    const pct3 = Number(((bins[3] / denom) * 100).toFixed(1));
    const hScore = Math.round(1 * pct1 + 2 * pct2 + 3 * pct3);

    const fullWUm = (preview?.widthPx || raw.width) * (preview?.mpp || 0.25);
    const fullHUm = (preview?.heightPx || raw.height) * (preview?.mpp || 0.25);
    const roiWUm = Math.abs(box.x2 - box.x1) * fullWUm;
    const roiHUm = Math.abs(box.y2 - box.y1) * fullHUm;
    const areaMm2 = Number(((roiWUm * roiHUm) / 1e6).toFixed(3));

    setRoiStats({
      areaMm2,
      foregroundPct: Number(((fg / Math.max(1, total)) * 100).toFixed(1)),
      hOdMean: Number((hSum / denom).toFixed(3)),
      ch2OdMean: Number((sSum / denom).toFixed(3)),
      hScore,
      gradeBins: [pct0, pct1, pct2, pct3]
    });
  }

  function stageNormCoords(clientX: number, clientY: number) {
    const canvas = deconvolvedCanvasRef.current;
    if (!canvas) return { nx: 0.5, ny: 0.5 };
    const rect = canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
    return { nx, ny };
  }

  function handleStagePointerDown(e: React.MouseEvent) {
    if (toolMode === 'pan') {
      setDragStart({ x: e.clientX, y: e.clientY, panX: pan.x, panY: pan.y });
    } else {
      const { nx, ny } = stageNormCoords(e.clientX, e.clientY);
      setRoiBox({ x1: nx, y1: ny, x2: nx, y2: ny, drawing: true });
    }
  }

  function handleStagePointerMove(e: React.MouseEvent) {
    const raw = rawPixelDataRef.current;
    const { nx, ny } = stageNormCoords(e.clientX, e.clientY);
    if (raw) {
      const px = Math.min(raw.width - 1, Math.floor(nx * raw.width));
      const py = Math.min(raw.height - 1, Math.floor(ny * raw.height));
      const off = (py * raw.width + px) * 4;
      const inv = isIhc ? INV_HDAB : INV_HE;
      const od0 = -Math.log10(Math.max(1, raw.data[off]) / 255);
      const od1 = -Math.log10(Math.max(1, raw.data[off + 1]) / 255);
      const od2 = -Math.log10(Math.max(1, raw.data[off + 2]) / 255);
      setCursorProbe({
        xPx: Math.round(nx * (preview?.widthPx || raw.width)),
        yPx: Math.round(ny * (preview?.heightPx || raw.height)),
        hOd: Number(Math.max(0, od0 * inv[0][0] + od1 * inv[1][0] + od2 * inv[2][0]).toFixed(3)),
        sOd: Number(Math.max(0, od0 * inv[0][1] + od1 * inv[1][1] + od2 * inv[2][1]).toFixed(3))
      });
    }

    if (dragStart && toolMode === 'pan') {
      setPan({ x: dragStart.panX + (e.clientX - dragStart.x), y: dragStart.panY + (e.clientY - dragStart.y) });
    } else if (roiBox?.drawing && toolMode === 'roi') {
      setRoiBox(prev => prev ? { ...prev, x2: nx, y2: ny } : null);
    }
  }

  function handleStagePointerUp() {
    setDragStart(null);
    if (roiBox?.drawing) {
      const finished = { ...roiBox, drawing: false };
      if (Math.abs(finished.x2 - finished.x1) > 0.015 && Math.abs(finished.y2 - finished.y1) > 0.015) {
        setRoiBox(finished);
        computeRoiMorphometry(finished);
      } else {
        setRoiBox(null);
      }
    }
  }

  function handleLocalImagePatch(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      const probeImg = new Image();
      probeImg.onload = () => {
        const ihcGuess = /dab|ihc|ki67|idh|atrx|p53/i.test(file.name);
        setPreview({
          ok: true,
          slideIndex: 0,
          slideToken: 'WSI-LOCAL-ROI',
          patientToken: 'PT-LOCAL',
          stain: ihcGuess ? 'IHC-DAB' : 'HE',
          stainModality: ihcGuess ? 'IHC' : 'HE',
          format: file.name.split('.').pop()?.toLowerCase() || 'png',
          sizeMb: Number((file.size / (1024 * 1024)).toFixed(2)),
          widthPx: probeImg.naturalWidth,
          heightPx: probeImg.naturalHeight,
          gigapixels: Number(((probeImg.naturalWidth * probeImg.naturalHeight) / 1e9).toFixed(4)),
          pyramidLevels: 1,
          mpp: 0.25,
          objective: 40,
          tissueForegroundPct: 72.5,
          hematoxylinOdMean: 0.24,
          secondChannelOdMean: 0.18,
          cellularityOrPositivityPct: 28.0,
          previewDataUrl: dataUrl
        });
        setZoom(1);
        setPan({ x: 0, y: 0 });
        setRoiBox(null);
        setRoiStats(null);
      };
      probeImg.src = dataUrl;
    };
    reader.readAsDataURL(file);
  }

  async function runImport() {
    setImporting(true);
    setReceipt(null);
    try {
      const out = await api<{
        tableName: string;
        slideRecords: number;
        uniquePatients: number;
        repeatSlidesDetected: number;
        projectTableId?: string;
      }>(`${scope}/wsi/import`, 'POST', {
        mode,
        scope: archiveScope,
        directoryPath: dirPath,
        limit
      });
      await onRefresh();
      setReceipt(out);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setImporting(false);
    }
  }

  // Calibrated physical micron scale bar
  const fullSlideMicrons = (preview?.widthPx || 40000) * (preview?.mpp || 0.25);
  const stageDisplayMicrons = fullSlideMicrons / Math.max(1, zoom);
  const scaleTargetUm = stageDisplayMicrons > 8000 ? 2000 : stageDisplayMicrons > 2500 ? 500 : stageDisplayMicrons > 800 ? 200 : 50;
  const scaleBarWidthPct = Math.min(34, Math.max(8, (scaleTargetUm / Math.max(1, stageDisplayMicrons)) * 100));

  return (
    <div className="med-workstation">
      {/* Top Acquisition & Cohort Precipitation Bar */}
      <div className="med-ws-header">
        <div className="med-ws-controls">
          <select className="med-select" value={mode} onChange={e => setMode(e.target.value as 'archive' | 'directory')}>
            <option value="archive">{t('本机院内数字病理归档库 (127.0.0.1)', 'Local Hospital WSI Archive (127.0.0.1)')}</option>
            <option value="directory">{t('扫描本地 WSI 目录 (.tar/.svs/.tif/.ndpi)', 'Scan Local WSI Directory (.tar/.svs/.tif/.ndpi)')}</option>
          </select>

          {mode === 'archive' ? (
            <select className="med-select" value={archiveScope} onChange={e => setArchiveScope(e.target.value as 'on_disk_queue_wsi' | 'wsi_glioma_molecular')}>
              <option value="on_disk_queue_wsi">{t('在盘千兆像素原片 + 染色光密度形态学', 'On-Disk Gigapixel WSI + Stain Morphometry')}</option>
              <option value="wsi_glioma_molecular">{t('已扫描 WSI + IDH/1p19q/CDKN2A 分子队列', 'WSI-Scanned + IDH/1p19q/CDKN2A Cohort')}</option>
            </select>
          ) : (
            <>
              <input
                className="med-input"
                value={dirPath}
                onChange={e => setDirPath(e.target.value)}
                placeholder={t('输入本机 WSI 目录路径…', 'Local WSI directory path…')}
              />
              <button type="button" className="button compact" onClick={() => void loadSlideList('directory', dirPath)}>
                <FolderOpen size={13} />{t('读取切片', 'Load Slides')}
              </button>
            </>
          )}

          <input
            ref={fileUploadRef}
            hidden
            type="file"
            accept=".png,.jpg,.jpeg,.webp"
            onChange={e => {
              const f = e.target.files?.[0];
              if (f) handleLocalImagePatch(f);
              e.target.value = '';
            }}
          />
          <button type="button" className="button compact" onClick={() => fileUploadRef.current?.click()}>
            <Upload size={13} />{t('打开病理视野图', 'Open ROI Patch')}
          </button>
        </div>

        <div className="med-ws-controls">
          <label className="med-num-field" title={t('批量落库上限', 'Batch limit')}>
            <span>N ≤</span>
            <input type="number" min={10} max={2000} value={limit} onChange={e => setLimit(Number(e.target.value) || 100)} />
          </label>
          <button
            type="button"
            className="button primary compact"
            disabled={importing || (mode === 'directory' && !dirPath.trim()) || (mode === 'archive' && !status?.available)}
            onClick={() => void runImport()}
          >
            {importing ? <LoaderCircle size={13} className="spin" /> : <Database size={13} />}
            {t('批量提取形态学并落库', 'Batch Extract & Precipitate')}
          </button>
        </div>
      </div>

      {/* Optical Virtual Microscope Workspace */}
      <div className="med-ws-body">
        <div className="med-viewport-column">
          {/* Microscope Optical Toolstrip */}
          <div className="med-toolstrip">
            <div className="med-seg-group" role="group" aria-label={t('交互工具', 'Stage Tool')}>
              <button
                type="button"
                className={'med-seg-btn ' + (toolMode === 'pan' ? 'active' : '')}
                onClick={() => setToolMode('pan')}
              >
                <Hand size={13} />{t('平移载物台', 'Pan Stage')}
              </button>
              <button
                type="button"
                className={'med-seg-btn ' + (toolMode === 'roi' ? 'active' : '')}
                onClick={() => setToolMode('roi')}
              >
                <BoxSelect size={13} />{t('ROI 数字 H-Score 框选', 'ROI Digital H-Score')}
              </button>
            </div>

            <div className="med-seg-group" role="group" aria-label={t('光密度反卷积通道', 'Optical Density Channel')}>
              <button type="button" className={'med-seg-btn ' + (channelMode === 'rgb' ? 'active' : '')} onClick={() => setChannelMode('rgb')}>
                {t('明场 RGB', 'Brightfield')}
              </button>
              <button type="button" className={'med-seg-btn ' + (channelMode === 'hematoxylin' ? 'active' : '')} onClick={() => setChannelMode('hematoxylin')}>
                {t('苏木素核 H-OD', 'Hematoxylin')}
              </button>
              <button type="button" className={'med-seg-btn ' + (channelMode === 'second' ? 'active' : '')} onClick={() => setChannelMode('second')}>
                {isIhc ? t('DAB 显色 OD', 'DAB Chromogen') : t('伊红基质 E-OD', 'Eosin Stroma')}
              </button>
              <button type="button" className={'med-seg-btn ' + (channelMode === 'mask' ? 'active' : '')} onClick={() => setChannelMode('mask')}>
                {t('组织掩膜', 'Tissue Mask')}
              </button>
            </div>

            <div className="med-seg-group">
              {[1, 2, 4, 8].map(z => (
                <button
                  key={z}
                  type="button"
                  className={'med-seg-btn ' + (Math.abs(zoom - z) < 0.2 ? 'active' : '')}
                  onClick={() => { setZoom(z); if (z === 1) setPan({ x: 0, y: 0 }); }}
                >
                  {z === 1 ? t('全景', 'Fit') : `${z * 5}×`}
                </button>
              ))}
              <button
                type="button"
                className="med-seg-btn"
                title={t('复位视野', 'Reset View')}
                onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); setRoiBox(null); setRoiStats(null); }}
              >
                <RotateCcw size={12} />
              </button>
            </div>
          </div>

          {/* Dark Optical Microscope Stage */}
          <div
            ref={stageRef}
            className="med-optical-stage"
            style={{ cursor: toolMode === 'roi' ? 'crosshair' : (dragStart ? 'grabbing' : 'grab') }}
            onMouseDown={handleStagePointerDown}
            onMouseMove={handleStagePointerMove}
            onMouseUp={handleStagePointerUp}
            onMouseLeave={handleStagePointerUp}
            onWheel={e => {
              e.preventDefault();
              setZoom(z => {
                const next = Math.max(1, Math.min(12, Number((z * (e.deltaY < 0 ? 1.18 : 0.85)).toFixed(2))));
                if (next === 1) setPan({ x: 0, y: 0 });
                return next;
              });
            }}
          >
            {loadingPreview ? (
              <div className="med-stage-status"><LoaderCircle size={18} className="spin" />{t('正在流式读取金字塔全切片瓦片…', 'Streaming gigapixel WSI pyramid tiles…')}</div>
            ) : (
              <div
                className="med-stage-transform"
                style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
              >
                <div style={{ position: 'relative', display: 'inline-block' }}>
                  <canvas ref={deconvolvedCanvasRef} className="med-wsi-canvas" />
                  {roiBox && (
                    <div
                      className="med-roi-overlay"
                      style={{
                        left: `${Math.min(roiBox.x1, roiBox.x2) * 100}%`,
                        top: `${Math.min(roiBox.y1, roiBox.y2) * 100}%`,
                        width: `${Math.abs(roiBox.x2 - roiBox.x1) * 100}%`,
                        height: `${Math.abs(roiBox.y2 - roiBox.y1) * 100}%`
                      }}
                    />
                  )}
                </div>
              </div>
            )}

            {/* Top-Left Optical HUD */}
            <div className="med-hud top-left">
              <div className="med-hud-primary">
                {preview?.slideToken || 'WSI-SLIDE'} · <span className="med-hud-tag">{preview?.stain || 'HE'}</span>
              </div>
              <div>{preview?.patientToken || 'PT-ANON'} · {preview?.objective || 40}× ({preview?.mpp || 0.25} µm/px)</div>
              <div>
                {preview ? `${preview.widthPx.toLocaleString()} × ${preview.heightPx.toLocaleString()} px (${preview.gigapixels} GPx · L${preview.pyramidLevels})` : ''}
              </div>
            </div>

            {/* Top-Right Picture-in-Picture Macro Slide Navigator */}
            {activeImageUrl && (
              <div
                className="med-pip-minimap"
                onClick={e => {
                  e.stopPropagation();
                  setPan({ x: 0, y: 0 });
                }}
                title={t('全景缩略导航（点击回中）', 'Macro overview navigator (click to center)')}
              >
                <img src={activeImageUrl} alt="WSI Macro Overview" />
                <div
                  className="med-pip-frame"
                  style={{
                    width: `${Math.min(100, 100 / Math.max(1, zoom))}%`,
                    height: `${Math.min(100, 100 / Math.max(1, zoom))}%`,
                    left: `${Math.max(0, Math.min(85, 50 - 50 / Math.max(1, zoom) - pan.x * 0.08))}%`,
                    top: `${Math.max(0, Math.min(85, 50 - 50 / Math.max(1, zoom) - pan.y * 0.08))}%`
                  }}
                />
              </div>
            )}

            {/* Bottom-Left Physical Micron Scale Bar */}
            <div className="med-hud bottom-left" style={{ width: '48%' }}>
              <div className="med-scale-bar" style={{ width: `${scaleBarWidthPct}%` }}>
                <span>{scaleTargetUm >= 1000 ? `${scaleTargetUm / 1000} mm` : `${scaleTargetUm} µm`}</span>
              </div>
              {cursorProbe && (
                <div className="med-hud-mono">
                  XY ({cursorProbe.xPx.toLocaleString()}, {cursorProbe.yPx.toLocaleString()}) · H-OD {cursorProbe.hOd} · {isIhc ? 'DAB' : 'E'}-OD {cursorProbe.sOd}
                </div>
              )}
            </div>

            <div className="med-hud bottom-right">
              <span>{zoom.toFixed(1)}× {t('光学倍率', 'Digital Mag')}</span>
            </div>
          </div>

          {/* Multi-Stain Glass Slide Tray */}
          {slides.length > 0 && (
            <div className="med-slide-tray" role="listbox" aria-label={t('在盘多染色切片托盘', 'Multi-stain slide tray')}>
              {slides.slice(0, 24).map(s => (
                <button
                  key={s.slideIndex}
                  type="button"
                  className={'med-slide-chip ' + (s.slideIndex === selectedSlideIdx ? 'active' : '')}
                  onClick={() => {
                    setSelectedSlideIdx(s.slideIndex);
                    void fetchSlidePreview(s.slideIndex);
                  }}
                >
                  <span className={'stain-dot ' + (s.stainModality === 'IHC' ? 'ihc' : 'he')} />
                  <b>{s.stain}</b>
                  <small>{s.patientToken.slice(0, 9)}</small>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Right Quantitative Pathology & Digital H-Score Inspector */}
        <aside className="med-inspector-column">
          {status?.available && (
            <div className="med-stat-strip">
              <div><b>{status.wsiScannedCases?.toLocaleString()}</b><span>{t('已扫 WSI 病例', 'WSI Cases')}</span></div>
              <div><b>{status.uniqueWsiPatients?.toLocaleString()}</b><span>{t('独立患者', 'Patients')}</span></div>
              <div><b>{status.onDiskQueueSlides}</b><span>{t('在盘原片', 'On-Disk')}</span></div>
            </div>
          )}

          <div className="med-panel-section">
            <div className="med-section-title">
              <Microscope size={13} />
              <span>{t('全切片 Beer–Lambert 染色形态学', 'Whole-Slide Beer–Lambert Morphometry')}</span>
            </div>
            <div className="med-metric-rows">
              <div><span>{t('前景组织覆盖率', 'Tissue Foreground')}</span><b>{preview?.tissueForegroundPct ?? '—'}%</b></div>
              <div><span>{t('苏木素核光密度均值', 'Mean Hematoxylin OD')}</span><b>{preview?.hematoxylinOdMean ?? '—'}</b></div>
              <div><span>{isIhc ? t('DAB 显色光密度均值', 'Mean DAB Chromogen OD') : t('伊红基质光密度均值', 'Mean Eosin Stroma OD')}</span><b>{preview?.secondChannelOdMean ?? '—'}</b></div>
              <div><span>{isIhc ? t('全片阳性面积占比', 'Slide Positivity %') : t('高核密度细胞区占比', 'High-Nuclearity %')}</span><b>{preview?.cellularityOrPositivityPct ?? '—'}%</b></div>
              <div><span>{t('归档格式与体积', 'Format & Footprint')}</span><b>{(preview?.format || 'tar').toUpperCase()} · {preview?.sizeMb ?? 0} MB</b></div>
            </div>
          </div>

          <div className="med-panel-section">
            <div className="med-section-title">
              <BoxSelect size={13} />
              <span>{t('局部 ROI 四级数字 H-Score (0–300)', 'ROI 4-Tier Digital H-Score (0–300)')}</span>
            </div>
            {roiStats ? (
              <div className="med-hscore-card">
                <div className="med-hscore-top">
                  <div>
                    <small>{t('数字 H-Score 指数', 'Digital H-Score')}</small>
                    <strong>{roiStats.hScore} <span style={{ fontSize: 11, fontWeight: 400 }}>/ 300</span></strong>
                  </div>
                  <div style={{ textAlign: 'right' }}>
                    <small>{t('框选物理面积', 'ROI Area')}</small>
                    <b>{roiStats.areaMm2} mm²</b>
                  </div>
                </div>
                <div className="med-grade-bar">
                  <span style={{ width: `${roiStats.gradeBins[0]}%` }} className="g0" title={`0: ${roiStats.gradeBins[0]}%`} />
                  <span style={{ width: `${roiStats.gradeBins[1]}%` }} className="g1" title={`1+: ${roiStats.gradeBins[1]}%`} />
                  <span style={{ width: `${roiStats.gradeBins[2]}%` }} className="g2" title={`2+: ${roiStats.gradeBins[2]}%`} />
                  <span style={{ width: `${roiStats.gradeBins[3]}%` }} className="g3" title={`3+: ${roiStats.gradeBins[3]}%`} />
                </div>
                <div className="med-grade-legend">
                  <span><i className="g0" />0 ({roiStats.gradeBins[0]}%)</span>
                  <span><i className="g1" />1+ ({roiStats.gradeBins[1]}%)</span>
                  <span><i className="g2" />2+ ({roiStats.gradeBins[2]}%)</span>
                  <span><i className="g3" />3+ ({roiStats.gradeBins[3]}%)</span>
                </div>
                <div className="med-metric-rows" style={{ marginTop: 8 }}>
                  <div><span>ROI H-OD / {isIhc ? 'DAB' : 'E'}-OD</span><b>{roiStats.hOdMean} / {roiStats.ch2OdMean}</b></div>
                  <div><span>{t('ROI 有效组织占比', 'ROI Tissue %')}</span><b>{roiStats.foregroundPct}%</b></div>
                </div>
              </div>
            ) : (
              <p className="med-empty-hint">
                {t(
                  '切换到上方「ROI 数字 H-Score 框选」并在组织区域拖拽矩形，即可实时分级计算 0 / 1+ / 2+ / 3+ 染色强度分布与 H-Score。',
                  'Select "ROI Digital H-Score" above and drag across tissue to compute 0 / 1+ / 2+ / 3+ optical-density bins and H-Score (0–300).'
                )}
              </p>
            )}
          </div>

          {receipt && (
            <div className="med-receipt-box">
              <div className="med-receipt-head">
                <strong>{receipt.tableName}</strong>
                <span>schema_only · Git</span>
              </div>
              <p>
                {t(
                  `已沉淀 ${receipt.slideRecords} 张切片特征，识别 ${receipt.uniquePatients} 名独立患者（拦截 ${receipt.repeatSlidesDetected} 张同患者多染色切片）。`,
                  `Precipitated ${receipt.slideRecords} slides across ${receipt.uniquePatients} unique patients (${receipt.repeatSlidesDetected} multi-stain slides flagged).`
                )}
              </p>
              {receipt.projectTableId && (
                <button type="button" className="button primary compact" style={{ width: '100%' }} onClick={() => onOpenTable(receipt.projectTableId!)}>
                  {t('在数据库中打开队列 →', 'Open Cohort in Data Library →')}
                </button>
              )}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}

/* ============================================================================
 * 2. DICOM PART 10 PACS WORKSTATION, 2D RANO CALIPERS & RADIOMICS PROCESSOR
 * ============================================================================ */

interface DicomSliceData {
  fileName: string;
  patientPseudonym: string;
  seriesCode: string;
  modality: string;
  studyDescription: string;
  seriesDescription: string;
  instanceNumber: number;
  rows: number;
  cols: number;
  bitsAllocated: number;
  rowSpacingMm: number;
  colSpacingMm: number;
  sliceThicknessMm: number;
  sliceLocationMm: number;
  windowCenter: number;
  windowWidth: number;
  minHu: number;
  maxHu: number;
  metrics: {
    foregroundMeanHu: number;
    foregroundSdHu: number;
    p10Hu: number;
    p90Hu: number;
    entropyBits: number;
    hyperdenseAreaMm2: number;
    estimatedLesionDiameterMm: number;
  };
  preview: {
    width: number;
    height: number;
    stepX: number;
    stepY: number;
    huGrid: number[];
    jpegDataUrl?: string | null;
  };
}

interface LineSeg {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export function DicomImagingReaderBench({
  scope,
  onOpenTable,
  onRefresh,
  onError,
  childrenCalculator
}: {
  scope: string;
  onOpenTable: (tableId: string) => void;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
  childrenCalculator?: React.ReactNode;
}) {
  const { t } = useI18n();
  const [slices, setSlices] = useState<DicomSliceData[]>([]);
  const [sliceIdx, setSliceIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [ww, setWw] = useState(95);
  const [wl, setWl] = useState(38);
  const [invertLut, setInvertLut] = useState(false);
  const [cinePlaying, setCinePlaying] = useState(false);
  const [pacsTool, setPacsTool] = useState<'wl' | 'caliper1d' | 'rano2d' | 'roi'>('wl');

  const [dirPath, setDirPath] = useState('');
  const [hoverHu, setHoverHu] = useState<{ x: number; y: number; hu: number } | null>(null);
  const [wlDrag, setWlDrag] = useState<{ sx: number; sy: number; ww0: number; wl0: number } | null>(null);
  const [line1, setLine1] = useState<LineSeg | null>(null);
  const [line2, setLine2] = useState<LineSeg | null>(null);
  const [drawingStroke, setDrawingStroke] = useState<1 | 2 | null>(null);
  const [ellipseRoi, setEllipseRoi] = useState<LineSeg | null>(null);
  const [drawingRoi, setDrawingRoi] = useState(false);

  const [measuredByFile, setMeasuredByFile] = useState<Record<string, number>>({});
  const [bottomPanel, setBottomPanel] = useState<'series' | 'calculator'>('series');
  const [precipitating, setPrecipitating] = useState(false);
  const [receipt, setReceipt] = useState<{
    tableName: string;
    sliceRecords: number;
    uniquePatients: number;
    repeatSlicesDetected: number;
    projectTableId?: string;
  } | null>(null);

  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadRef = useRef<HTMLInputElement | null>(null);
  const activeSlice = slices[sliceIdx] || null;

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    api<{ ok: boolean; slices: DicomSliceData[] }>(`${scope}/dicom/reference`)
      .then(res => {
        if (!mounted) return;
        setSlices(res.slices || []);
        setSliceIdx(1); // Slice #2 shows maximal ring-enhancing lesion cross-section
        if (res.slices?.[1]) {
          setWl(res.slices[1].windowCenter);
          setWw(res.slices[1].windowWidth);
        }
      })
      .catch(e => onError((e as Error).message))
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [scope]);

  useEffect(() => {
    if (!cinePlaying || slices.length <= 1) return;
    const timer = window.setInterval(() => {
      setSliceIdx(i => (i + 1) % slices.length);
    }, 420);
    return () => window.clearInterval(timer);
  }, [cinePlaying, slices.length]);

  const measureLengthMm = (seg: LineSeg | null) => {
    if (!seg || !activeSlice || !activeSlice.preview.width) return 0;
    const dxPx = (seg.x2 - seg.x1) * activeSlice.preview.width * activeSlice.preview.stepX;
    const dyPx = (seg.y2 - seg.y1) * activeSlice.preview.height * activeSlice.preview.stepY;
    return Number(Math.hypot(dxPx * activeSlice.colSpacingMm, dyPx * activeSlice.rowSpacingMm).toFixed(1));
  };

  const d1Mm = useMemo(() => measureLengthMm(line1), [line1, activeSlice]);
  const d2Mm = useMemo(() => measureLengthMm(line2), [line2, activeSlice]);
  const ranoSpdMm2 = useMemo(() => (d1Mm > 0 && d2Mm > 0 ? Number((d1Mm * d2Mm).toFixed(1)) : 0), [d1Mm, d2Mm]);

  // Compute elliptical ROI statistics in real Hounsfield Units
  const roiHuStats = useMemo(() => {
    if (!ellipseRoi || !activeSlice?.preview.huGrid?.length) return null;
    const { width, height, huGrid, stepX, stepY } = activeSlice.preview;
    const cx = ((ellipseRoi.x1 + ellipseRoi.x2) / 2) * width;
    const cy = ((ellipseRoi.y1 + ellipseRoi.y2) / 2) * height;
    const rx = Math.max(1.5, (Math.abs(ellipseRoi.x2 - ellipseRoi.x1) / 2) * width);
    const ry = Math.max(1.5, (Math.abs(ellipseRoi.y2 - ellipseRoi.y1) / 2) * height);

    const vals: number[] = [];
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(height - 1, Math.ceil(cy + ry)); y++) {
      for (let x = Math.max(0, Math.floor(cx - rx)); x <= Math.min(width - 1, Math.ceil(cx + rx)); x++) {
        if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1) {
          vals.push(huGrid[y * width + x]);
        }
      }
    }
    if (!vals.length) return null;
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const sd = Math.sqrt(vals.reduce((a, v) => a + (v - mean) ** 2, 0) / Math.max(1, vals.length - 1));
    const pxArea = (activeSlice.rowSpacingMm * stepY) * (activeSlice.colSpacingMm * stepX);
    return {
      count: vals.length,
      areaMm2: Number((vals.length * pxArea).toFixed(1)),
      meanHu: Number(mean.toFixed(1)),
      sdHu: Number(sd.toFixed(1)),
      minHu: Number(Math.min(...vals).toFixed(1)),
      maxHu: Number(Math.max(...vals).toFixed(1))
    };
  }, [ellipseRoi, activeSlice]);

  // Soft-tissue HU distribution histogram for inspector SVG
  const huHistogram = useMemo(() => {
    const grid = activeSlice?.preview.huGrid;
    if (!grid?.length) return [];
    const bins = new Array(36).fill(0);
    const lo = -120;
    const hi = 240;
    for (let i = 0; i < grid.length; i++) {
      const v = grid[i];
      if (v >= lo && v <= hi) {
        const b = Math.min(35, Math.max(0, Math.floor(((v - lo) / (hi - lo)) * 36)));
        bins[b]++;
      }
    }
    const peak = Math.max(1, ...bins);
    return bins.map((c, idx) => ({
      hu: Math.round(lo + ((idx + 0.5) / 36) * (hi - lo)),
      norm: c / peak
    }));
  }, [activeSlice]);

  // Smooth high-DPI 512x512 bilinear radiological rendering + crisp vector calipers/ROIs
  useEffect(() => {
    const disp = displayCanvasRef.current;
    if (!disp || !activeSlice) return;
    const OUT_DIM = 480;
    disp.width = OUT_DIM;
    disp.height = OUT_DIM;
    const ctx = disp.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = '#0d1211';
    ctx.fillRect(0, 0, OUT_DIM, OUT_DIM);

    const { width, height, huGrid, jpegDataUrl } = activeSlice.preview;
    if (jpegDataUrl && (!huGrid || !huGrid.length)) {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(OUT_DIM / img.naturalWidth, OUT_DIM / img.naturalHeight);
        const dw = img.naturalWidth * scale;
        const dh = img.naturalHeight * scale;
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, (OUT_DIM - dw) / 2, (OUT_DIM - dh) / 2, dw, dh);
      };
      img.src = jpegDataUrl;
      return;
    }

    if (!width || !height || !huGrid.length) return;
    const off = document.createElement('canvas');
    off.width = width;
    off.height = height;
    const offCtx = off.getContext('2d');
    if (!offCtx) return;

    const frame = offCtx.createImageData(width, height);
    const low = wl - ww / 2;
    const span = Math.max(1, ww);

    for (let i = 0; i < huGrid.length; i++) {
      let gray = Math.max(0, Math.min(255, Math.round(((huGrid[i] - low) / span) * 255)));
      if (invertLut) gray = 255 - gray;
      const p = i * 4;
      frame.data[p] = gray;
      frame.data[p + 1] = gray;
      frame.data[p + 2] = gray;
      frame.data[p + 3] = 255;
    }
    offCtx.putImageData(frame, 0, 0);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(off, 0, 0, OUT_DIM, OUT_DIM);

    // Subtle anatomical orientation markers (A / P / R / L) & right-edge 50mm tick ruler
    ctx.save();
    ctx.fillStyle = 'rgba(216, 228, 212, 0.55)';
    ctx.font = '500 11px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    ctx.fillText('A', OUT_DIM / 2, 16);
    ctx.fillText('P', OUT_DIM / 2, OUT_DIM - 8);
    ctx.fillText('R', 14, OUT_DIM / 2 + 4);
    ctx.fillText('L', OUT_DIM - 14, OUT_DIM / 2 + 4);

    // Physical 50 mm vertical tick ruler on right margin
    const fovMm = activeSlice.rows * activeSlice.rowSpacingMm;
    const pxPer10Mm = (10 / Math.max(20, fovMm)) * OUT_DIM;
    const rulerTop = OUT_DIM * 0.28;
    ctx.strokeStyle = 'rgba(216, 228, 212, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(OUT_DIM - 24, rulerTop);
    ctx.lineTo(OUT_DIM - 24, rulerTop + pxPer10Mm * 5);
    for (let tIdx = 0; tIdx <= 5; tIdx++) {
      const ty = rulerTop + tIdx * pxPer10Mm;
      ctx.moveTo(OUT_DIM - (tIdx % 5 === 0 ? 32 : 28), ty);
      ctx.lineTo(OUT_DIM - 24, ty);
    }
    ctx.stroke();
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'right';
    ctx.fillText('50mm', OUT_DIM - 28, rulerTop + pxPer10Mm * 5 + 12);

    // Draw 1D / 2D RANO Calipers
    const drawCaliperLine = (seg: LineSeg, color: string, label: string) => {
      const x1 = seg.x1 * OUT_DIM;
      const y1 = seg.y1 * OUT_DIM;
      const x2 = seg.x2 * OUT_DIM;
      const y2 = seg.y2 * OUT_DIM;
      const ang = Math.atan2(y2 - y1, x2 - x1) + Math.PI / 2;
      const tick = 6;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.moveTo(x1 - Math.cos(ang) * tick, y1 - Math.sin(ang) * tick);
      ctx.lineTo(x1 + Math.cos(ang) * tick, y1 + Math.sin(ang) * tick);
      ctx.moveTo(x2 - Math.cos(ang) * tick, y2 - Math.sin(ang) * tick);
      ctx.lineTo(x2 + Math.cos(ang) * tick, y2 + Math.sin(ang) * tick);
      ctx.stroke();

      ctx.fillStyle = 'rgba(13, 18, 17, 0.82)';
      const mx = (x1 + x2) / 2 + 8;
      const my = (y1 + y2) / 2 - 8;
      ctx.fillRect(mx - 3, my - 11, label.length * 6.8 + 6, 15);
      ctx.fillStyle = color;
      ctx.font = '600 11px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.fillText(label, mx, my);
    };

    if (line1 && d1Mm > 0) drawCaliperLine(line1, '#58d5b5', `D1: ${d1Mm} mm`);
    if (line2 && d2Mm > 0) drawCaliperLine(line2, '#f0c36d', `D2: ${d2Mm} mm`);

    // Draw Elliptical ROI
    if (ellipseRoi) {
      const cx = ((ellipseRoi.x1 + ellipseRoi.x2) / 2) * OUT_DIM;
      const cy = ((ellipseRoi.y1 + ellipseRoi.y2) / 2) * OUT_DIM;
      const rx = Math.max(3, (Math.abs(ellipseRoi.x2 - ellipseRoi.x1) / 2) * OUT_DIM);
      const ry = Math.max(3, (Math.abs(ellipseRoi.y2 - ellipseRoi.y1) / 2) * OUT_DIM);
      ctx.strokeStyle = '#e8b954';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  }, [activeSlice, ww, wl, invertLut, line1, line2, d1Mm, d2Mm, ellipseRoi]);

  function normPt(e: React.MouseEvent<HTMLCanvasElement>) {
    const rect = displayCanvasRef.current!.getBoundingClientRect();
    return {
      nx: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      ny: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)))
    };
  }

  function handleMouseDown(e: React.MouseEvent<HTMLCanvasElement>) {
    const { nx, ny } = normPt(e);
    if (pacsTool === 'wl') {
      setWlDrag({ sx: e.clientX, sy: e.clientY, ww0: ww, wl0: wl });
    } else if (pacsTool === 'caliper1d') {
      setLine2(null);
      setLine1({ x1: nx, y1: ny, x2: nx, y2: ny });
      setDrawingStroke(1);
    } else if (pacsTool === 'rano2d') {
      if (!line1 || (line1 && line2)) {
        setLine2(null);
        setLine1({ x1: nx, y1: ny, x2: nx, y2: ny });
        setDrawingStroke(1);
      } else {
        setLine2({ x1: nx, y1: ny, x2: nx, y2: ny });
        setDrawingStroke(2);
      }
    } else if (pacsTool === 'roi') {
      setEllipseRoi({ x1: nx, y1: ny, x2: nx, y2: ny });
      setDrawingRoi(true);
    }
  }

  function handleMouseMove(e: React.MouseEvent<HTMLCanvasElement>) {
    if (!activeSlice) return;
    const { nx, ny } = normPt(e);
    if (activeSlice.preview.huGrid?.length) {
      const gx = Math.min(activeSlice.preview.width - 1, Math.floor(nx * activeSlice.preview.width));
      const gy = Math.min(activeSlice.preview.height - 1, Math.floor(ny * activeSlice.preview.height));
      const hu = activeSlice.preview.huGrid[gy * activeSlice.preview.width + gx] ?? 0;
      setHoverHu({ x: Math.round(nx * activeSlice.cols), y: Math.round(ny * activeSlice.rows), hu });
    }
    if (wlDrag) {
      const nextWw = Math.max(10, Math.min(2800, Math.round(wlDrag.ww0 + (e.clientX - wlDrag.sx) * 3.2)));
      const nextWl = Math.max(-1000, Math.min(1200, Math.round(wlDrag.wl0 - (e.clientY - wlDrag.sy) * 2.0)));
      setWw(nextWw);
      setWl(nextWl);
    } else if (drawingStroke === 1) {
      setLine1(prev => prev ? { ...prev, x2: nx, y2: ny } : null);
    } else if (drawingStroke === 2) {
      setLine2(prev => prev ? { ...prev, x2: nx, y2: ny } : null);
    } else if (drawingRoi) {
      setEllipseRoi(prev => prev ? { ...prev, x2: nx, y2: ny } : null);
    }
  }

  function handleMouseUp() {
    setWlDrag(null);
    setDrawingStroke(null);
    setDrawingRoi(false);
    if (activeSlice && d1Mm > 1.5) {
      setMeasuredByFile(prev => ({ ...prev, [activeSlice.fileName]: Math.max(d1Mm, d2Mm) }));
    }
  }

  async function handleUploadDcm(fileList: FileList) {
    setLoading(true);
    try {
      const payloads = await Promise.all(
        Array.from(fileList).slice(0, 40).map(
          f => new Promise<{ name: string; base64: string }>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
              const res = String(reader.result || '');
              resolve({ name: f.name, base64: res.includes(',') ? res.split(',')[1] : res });
            };
            reader.onerror = () => reject(new Error(tr('读取 DICOM 文件失败', 'Failed to read the DICOM file')));
            reader.readAsDataURL(f);
          })
        )
      );
      const out = await api<{ ok: boolean; slices: DicomSliceData[] }>(`${scope}/dicom/parse`, 'POST', { files: payloads });
      setSlices(out.slices || []);
      setSliceIdx(0);
      setLine1(null);
      setLine2(null);
      setEllipseRoi(null);
      if (out.slices?.[0]) {
        setWl(out.slices[0].windowCenter);
        setWw(out.slices[0].windowWidth);
      }
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function handleScanDir() {
    if (!dirPath.trim()) return;
    setLoading(true);
    try {
      const out = await api<{ ok: boolean; slices: DicomSliceData[] }>(`${scope}/dicom/scan`, 'POST', { directoryPath: dirPath, limit: 50 });
      setSlices(out.slices || []);
      setSliceIdx(0);
      setLine1(null);
      setLine2(null);
      setEllipseRoi(null);
      if (out.slices?.[0]) {
        setWl(out.slices[0].windowCenter);
        setWw(out.slices[0].windowWidth);
      }
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function handlePrecipitate() {
    if (!slices.length) return;
    setPrecipitating(true);
    setReceipt(null);
    try {
      const out = await api<{
        tableName: string;
        sliceRecords: number;
        uniquePatients: number;
        repeatSlicesDetected: number;
        projectTableId?: string;
      }>(`${scope}/dicom/precipitate`, 'POST', {
        slices: slices.map(({ preview: _p, ...meta }) => meta),
        measuredDiameters: measuredByFile
      });
      await onRefresh();
      setReceipt(out);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setPrecipitating(false);
    }
  }

  return (
    <div className="med-workstation">
      {/* Top Acquisition & Radiomics Precipitation Bar */}
      <div className="med-ws-header">
        <div className="med-ws-controls">
          <input
            ref={uploadRef}
            hidden
            type="file"
            multiple
            accept=".dcm,application/dicom"
            onChange={e => {
              if (e.target.files?.length) void handleUploadDcm(e.target.files);
              e.target.value = '';
            }}
          />
          <button type="button" className="button compact" onClick={() => uploadRef.current?.click()}>
            <Upload size={13} />{t('打开本地 .dcm 序列', 'Open .dcm Series')}
          </button>

          <input
            className="med-input"
            value={dirPath}
            onChange={e => setDirPath(e.target.value)}
            placeholder={t('或输入本地 DICOM 序列目录…', 'Or local DICOM folder path…')}
          />
          <button type="button" className="button compact" disabled={!dirPath.trim()} onClick={() => void handleScanDir()}>
            <FolderOpen size={13} />{t('扫描序列', 'Scan Folder')}
          </button>
        </div>

        <div className="med-ws-controls">
          <button
            type="button"
            className="button primary compact"
            disabled={precipitating || !slices.length}
            onClick={() => void handlePrecipitate()}
          >
            {precipitating ? <LoaderCircle size={13} className="spin" /> : <Database size={13} />}
            {t('提取一阶影像组学并落库', 'Extract Radiomics & Precipitate')}
          </button>
        </div>
      </div>

      {/* Main PACS Diagnostic Body */}
      <div className="med-ws-body">
        <div className="med-viewport-column">
          {/* Radiological PACS Toolstrip */}
          <div className="med-toolstrip">
            <div className="med-seg-group" role="group" aria-label={t('PACS 鼠标工具', 'PACS Mouse Tool')}>
              <button type="button" className={'med-seg-btn ' + (pacsTool === 'wl' ? 'active' : '')} onClick={() => setPacsTool('wl')}>
                <Contrast size={13} />{t('拖拽调窗', 'W/L Drag')}
              </button>
              <button type="button" className={'med-seg-btn ' + (pacsTool === 'caliper1d' ? 'active' : '')} onClick={() => setPacsTool('caliper1d')}>
                <Ruler size={13} />{t('单径 RECIST', '1D RECIST')}
              </button>
              <button type="button" className={'med-seg-btn ' + (pacsTool === 'rano2d' ? 'active' : '')} onClick={() => setPacsTool('rano2d')}>
                <Crosshair size={13} />{t('正交双径 RANO', '2D RANO')}
              </button>
              <button type="button" className={'med-seg-btn ' + (pacsTool === 'roi' ? 'active' : '')} onClick={() => setPacsTool('roi')}>
                <Scan size={13} />{t('椭圆 ROI 测值', 'Ellipse ROI')}
              </button>
            </div>

            <div className="med-seg-group" role="group" aria-label={t('临床窗位预设', 'Window Presets')}>
              <button type="button" className="med-seg-btn" onClick={() => { setWw(95); setWl(38); }}>{t('脑窗', 'Brain')}</button>
              <button type="button" className="med-seg-btn" onClick={() => { setWw(42); setWl(35); }}>{t('卒中', 'Stroke')}</button>
              <button type="button" className="med-seg-btn" onClick={() => { setWw(200); setWl(75); }}>{t('硬膜下', 'Subdural')}</button>
              <button type="button" className="med-seg-btn" onClick={() => { setWw(360); setWl(50); }}>{t('软组织', 'Soft')}</button>
              <button type="button" className="med-seg-btn" onClick={() => { setWw(1500); setWl(-600); }}>{t('肺窗', 'Lung')}</button>
              <button type="button" className="med-seg-btn" onClick={() => { setWw(2000); setWl(450); }}>{t('骨窗', 'Bone')}</button>
              <button type="button" className={'med-seg-btn ' + (invertLut ? 'active' : '')} onClick={() => setInvertLut(v => !v)}>{t('反相', 'Invert')}</button>
            </div>

            <div className="med-seg-group">
              {slices.length > 1 && (
                <button type="button" className={'med-seg-btn ' + (cinePlaying ? 'active' : '')} onClick={() => setCinePlaying(p => !p)}>
                  {cinePlaying ? <Pause size={12} /> : <Play size={12} />}Cine
                </button>
              )}
              <button
                type="button"
                className="med-seg-btn"
                title={t('清除测量标注', 'Clear measurements')}
                onClick={() => { setLine1(null); setLine2(null); setEllipseRoi(null); setInvertLut(false); }}
              >
                <RotateCcw size={12} />
              </button>
            </div>
          </div>

          {/* Dark PACS Viewport with 4-Corner Radiological HUD */}
          <div className="med-pacs-stage">
            {loading ? (
              <div className="med-stage-status"><LoaderCircle size={18} className="spin" />{t('正在解码 DICOM Part 10 像素矩阵…', 'Decoding DICOM Part 10 16-bit HU matrix…')}</div>
            ) : activeSlice ? (
              <canvas
                ref={displayCanvasRef}
                className="med-pacs-canvas"
                style={{ cursor: pacsTool === 'wl' ? 'ns-resize' : 'crosshair' }}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseUp}
                onWheel={e => {
                  if (slices.length > 1) {
                    e.preventDefault();
                    setSliceIdx(idx => Math.max(0, Math.min(slices.length - 1, idx + (e.deltaY > 0 ? 1 : -1))));
                  }
                }}
              />
            ) : (
              <div className="med-stage-status">{t('请打开本地 .dcm 序列。', 'Open a local .dcm series.')}</div>
            )}

            {activeSlice && (
              <>
                <div className="med-hud top-left">
                  <div className="med-hud-primary">{activeSlice.patientPseudonym} · <span className="med-hud-tag">{activeSlice.modality}</span></div>
                  <div>{activeSlice.studyDescription}</div>
                  <div>{activeSlice.seriesDescription} · Im {sliceIdx + 1}/{slices.length}</div>
                </div>

                <div className="med-hud top-right" style={{ textAlign: 'right' }}>
                  <div>DE-IDENTIFIED · PART 10</div>
                  <div>{activeSlice.rows} × {activeSlice.cols} ({activeSlice.bitsAllocated}-bit)</div>
                  <div>Thk {activeSlice.sliceThicknessMm} mm · Loc {activeSlice.sliceLocationMm} mm</div>
                </div>

                <div className="med-hud bottom-left">
                  <div className="med-hud-mono">WL: {wl}  WW: {ww} {invertLut ? '(INV)' : ''}</div>
                  {hoverHu && <div className="med-hud-mono">Px ({hoverHu.x}, {hoverHu.y}) → {hoverHu.hu > 0 ? `+${hoverHu.hu}` : hoverHu.hu} HU</div>}
                </div>

                <div className="med-hud bottom-right" style={{ textAlign: 'right' }}>
                  <div className="med-hud-mono">Sp {activeSlice.rowSpacingMm} mm/px</div>
                </div>
              </>
            )}
          </div>

          {/* Slice Stack Scrubber Strip */}
          {slices.length > 1 && activeSlice && (
            <div className="med-scrubber-bar">
              <span>Im {sliceIdx + 1} / {slices.length}</span>
              <input
                type="range"
                min={0}
                max={slices.length - 1}
                value={sliceIdx}
                onChange={e => setSliceIdx(Number(e.target.value))}
              />
              <span>z = {activeSlice.sliceLocationMm} mm</span>
            </div>
          )}
        </div>

        {/* Right Radiological Telemetry, HU Histogram & RANO/ROI Readout */}
        <aside className="med-inspector-column">
          <div className="med-panel-section">
            <div className="med-section-title">
              <Contrast size={13} />
              <span>{t('软组织 HU 密度分布与当前窗宽', 'Parenchyma HU Histogram & Active Window')}</span>
            </div>
            {huHistogram.length > 0 && (
              <svg viewBox="0 0 260 76" className="med-hu-hist-svg" aria-label="Hounsfield Unit Histogram">
                {(() => {
                  const winLo = Math.max(-120, wl - ww / 2);
                  const winHi = Math.min(240, wl + ww / 2);
                  const x1 = ((winLo + 120) / 360) * 260;
                  const x2 = Math.max(x1 + 2, ((winHi + 120) / 360) * 260);
                  return <rect x={x1} y="2" width={x2 - x1} height="58" fill="rgba(63, 94, 82, 0.22)" stroke="#3f5e52" strokeWidth="0.8" />;
                })()}
                {huHistogram.map((b, i) => {
                  const bh = Math.max(1, b.norm * 54);
                  return (
                    <rect
                      key={i}
                      x={i * (260 / 36) + 0.8}
                      y={60 - bh}
                      width={260 / 36 - 1.4}
                      height={bh}
                      fill={b.hu >= 58 ? '#c78d3a' : '#3f5e52'}
                      opacity={0.85}
                    />
                  );
                })}
                <line x1="0" y1="60" x2="260" y2="60" stroke="currentColor" strokeOpacity="0.25" />
                <text x="2" y="72" fontSize="9" fill="currentColor" opacity="0.6">-120 HU</text>
                <text x="108" y="72" fontSize="9" fill="currentColor" opacity="0.6">35 HU</text>
                <text x="258" y="72" fontSize="9" textAnchor="end" fill="currentColor" opacity="0.6">+240 HU</text>
              </svg>
            )}
            <div className="med-wl-sliders">
              <label>
                <span>WW ({ww})</span>
                <input type="range" min={15} max={2500} value={ww} onChange={e => setWw(Number(e.target.value))} />
              </label>
              <label>
                <span>WL ({wl})</span>
                <input type="range" min={-900} max={1000} value={wl} onChange={e => setWl(Number(e.target.value))} />
              </label>
            </div>
          </div>

          <div className="med-panel-section">
            <div className="med-section-title">
              <Ruler size={13} />
              <span>{t('病灶径线 (RECIST / RANO) 与 ROI 测值', 'Target Calipers & ROI Radiomics')}</span>
            </div>
            <div className="med-metric-rows">
              <div><span>{t('D1 最大长径 (RECIST 1.1)', 'D1 Longest Diameter')}</span><b>{d1Mm > 0 ? `${d1Mm} mm` : `${activeSlice?.metrics.estimatedLesionDiameterMm ?? 0} mm (auto)`}</b></div>
              {d2Mm > 0 && <div><span>{t('D2 正交短径', 'D2 Perpendicular')}</span><b>{d2Mm} mm</b></div>}
              {ranoSpdMm2 > 0 && <div><span>{t('RANO 双径乘积 (SPD)', 'RANO Bidimensional SPD')}</span><b>{ranoSpdMm2} mm²</b></div>}
              <div><span>{t('全层前景均值 ± SD', 'Slice Mean ± SD')}</span><b>{activeSlice?.metrics.foregroundMeanHu ?? 0} ± {activeSlice?.metrics.foregroundSdHu ?? 0} HU</b></div>
              <div><span>{t('一阶纹理香农熵', 'First-Order Entropy')}</span><b>{activeSlice?.metrics.entropyBits ?? 0} bits</b></div>
              <div><span>{t('高密度/强化病灶面积', 'Enhancing Area')}</span><b>{activeSlice?.metrics.hyperdenseAreaMm2 ?? 0} mm²</b></div>
            </div>

            {roiHuStats && (
              <div className="med-roi-readout">
                <div><b>{t('椭圆 ROI 实测', 'Ellipse ROI')}</b> · {roiHuStats.areaMm2} mm² ({roiHuStats.count} px)</div>
                <div>Mean <b>{roiHuStats.meanHu} ± {roiHuStats.sdHu} HU</b> · [{roiHuStats.minHu}, {roiHuStats.maxHu}] HU</div>
              </div>
            )}
          </div>

          {receipt && (
            <div className="med-receipt-box">
              <div className="med-receipt-head">
                <strong>{receipt.tableName}</strong>
                <span>schema_only · Git</span>
              </div>
              <p>
                {t(
                  `已沉淀 ${receipt.sliceRecords} 层影像组学指标，自动归并 ${receipt.uniquePatients} 名独立患者。`,
                  `Precipitated ${receipt.sliceRecords} slice metrics across ${receipt.uniquePatients} unique patients.`
                )}
              </p>
              {receipt.projectTableId && (
                <button type="button" className="button primary compact" style={{ width: '100%' }} onClick={() => onOpenTable(receipt.projectTableId!)}>
                  {t('在数据库中打开影像队列 →', 'Open Radiomics Table →')}
                </button>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Bottom Series Ledger vs 1D/2D Trajectory Calculator */}
      <div className="med-bottom-drawer">
        <div className="med-seg-group" style={{ marginBottom: 8 }}>
          <button type="button" className={'med-seg-btn ' + (bottomPanel === 'series' ? 'active' : '')} onClick={() => setBottomPanel('series')}>
            <Layers size={13} />{t(`序列多层总览 (${slices.length})`, `Series Slice Ledger (${slices.length})`)}
          </button>
          <button type="button" className={'med-seg-btn ' + (bottomPanel === 'calculator' ? 'active' : '')} onClick={() => setBottomPanel('calculator')}>
            <Ruler size={13} />{t('基线 vs 随访 RECIST / RANO 疗效计算台', 'Baseline vs Follow-up RECIST / RANO Calculator')}
          </button>
        </div>

        {bottomPanel === 'series' ? (
          <div className="table-wrap" style={{ maxHeight: 185 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Im</th>
                  <th>{t('患者假名', 'Patient')}</th>
                  <th>{t('序列描述', 'Series')}</th>
                  <th>Z (mm)</th>
                  <th>Mean HU</th>
                  <th>{t('香农熵', 'Entropy')}</th>
                  <th>{t('强化面积', 'Enhancing')}</th>
                  <th>{t('靶病灶径线', 'Target mm')}</th>
                </tr>
              </thead>
              <tbody>
                {slices.map((s, idx) => (
                  <tr
                    key={s.fileName + idx}
                    onClick={() => setSliceIdx(idx)}
                    className={idx === sliceIdx ? 'med-active-row' : ''}
                    style={{ cursor: 'pointer' }}
                  >
                    <td>#{idx + 1}</td>
                    <td><code>{s.patientPseudonym}</code></td>
                    <td>{s.seriesDescription}</td>
                    <td>{s.sliceLocationMm}</td>
                    <td>{s.metrics.foregroundMeanHu}</td>
                    <td>{s.metrics.entropyBits}</td>
                    <td>{s.metrics.hyperdenseAreaMm2} mm²</td>
                    <td><b>{measuredByFile[s.fileName] ?? s.metrics.estimatedLesionDiameterMm} mm</b></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          childrenCalculator
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * 3. IGV MULTI-TRACK GENOME BROWSER, READ PILEUP & ONCOPRINT WORKSTATION
 * ============================================================================ */

interface GeneLocusInfo {
  gene: string;
  chrom: string;
  start: number;
  end: number;
  cytoband: string;
  strand: string;
  specialty: string;
  hotspotPos: number;
  hotspotLabel: string;
  exons: [number, number][];
}

interface IgvVariantCall {
  id: string;
  samplePseudonym: string;
  patientPseudonym: string;
  chrom: string;
  pos: number;
  rsId: string;
  ref: string;
  alt: string;
  qual: number;
  filter: string;
  gene: string;
  hgvsp: string;
  consequence: string;
  clinicalSignificance: string;
  dp: number;
  vafPct: number;
}

interface IgvCnvSegment {
  id: string;
  samplePseudonym: string;
  patientPseudonym: string;
  chrom: string;
  start: number;
  end: number;
  log2Ratio: number;
  state: string;
  gene: string;
}

const CHROM_LENGTHS_BP: Record<string, number> = {
  chr1: 248956422, chr2: 242193529, chr5: 181538259, chr7: 159345973,
  chr9: 138394717, chr10: 133797422, chr12: 133275309, chr15: 101991189,
  chr17: 83257441, chr19: 58617616, chrX: 156040895
};

const BASE_COLORS: Record<string, string> = {
  A: '#2f9e66',
  C: '#2b6cb0',
  G: '#d4881e',
  T: '#c53b34'
};

export function IgvGenomicsReaderBench({
  scope,
  onOpenTable,
  onRefresh,
  onError
}: {
  scope: string;
  onOpenTable: (tableId: string) => void;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const { t } = useI18n();
  const [sourceLabel, setSourceLabel] = useState('');
  const [loci, setLoci] = useState<GeneLocusInfo[]>([]);
  const [variants, setVariants] = useState<IgvVariantCall[]>([]);
  const [segments, setSegments] = useState<IgvCnvSegment[]>([]);
  const [sampleSummaries, setSampleSummaries] = useState<Record<string, string | number>[]>([]);
  const [panelSizeMb, setPanelSizeMb] = useState(1.6);
  const [igvDesktopOnline, setIgvDesktopOnline] = useState(false);

  const [activeChrom, setActiveChrom] = useState('chr2');
  const [viewStart, setViewStart] = useState(208236227);
  const [viewEnd, setViewEnd] = useState(208266074);
  const [locusInput, setLocusInput] = useState('chr2:208,236,227-208,266,074');
  const [selectedVariant, setSelectedVariant] = useState<IgvVariantCall | null>(null);
  const [bottomView, setBottomView] = useState<'oncoprint' | 'variants'>('oncoprint');
  const [loading, setLoading] = useState(true);
  const [precipitating, setPrecipitating] = useState(false);
  const [receipt, setReceipt] = useState<{
    tableName: string;
    sampleRecords: number;
    uniquePatients: number;
    repeatSamplesDetected: number;
    projectTableId?: string;
  } | null>(null);

  const uploadRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    api<{
      sourceLabel: string;
      loci: GeneLocusInfo[];
      variants: IgvVariantCall[];
      segments: IgvCnvSegment[];
      sampleSummaries: Record<string, string | number>[];
      panelSizeMb: number;
      igvDesktopOnline: boolean;
    }>(`${scope}/igv/reference`)
      .then(res => {
        if (!mounted) return;
        setSourceLabel(res.sourceLabel);
        setLoci(res.loci || []);
        setVariants(res.variants || []);
        setSegments(res.segments || []);
        setSampleSummaries(res.sampleSummaries || []);
        setPanelSizeMb(res.panelSizeMb || 1.6);
        setIgvDesktopOnline(Boolean(res.igvDesktopOnline));
        if (res.variants?.[0]) setSelectedVariant(res.variants[0]);
      })
      .catch(e => onError((e as Error).message))
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [scope]);

  function jumpToGene(g: GeneLocusInfo) {
    const pad = Math.round((g.end - g.start) * 0.08);
    const s = Math.max(1, g.start - pad);
    const e = g.end + pad;
    setActiveChrom(g.chrom);
    setViewStart(s);
    setViewEnd(e);
    setLocusInput(`${g.chrom}:${s.toLocaleString()}-${e.toLocaleString()}`);
    const hitVar = variants.find(v => v.chrom === g.chrom && v.pos >= s && v.pos <= e);
    if (hitVar) setSelectedVariant(hitVar);
  }

  function applyLocusInput() {
    const clean = locusInput.trim().replace(/,/g, '');
    const byGene = loci.find(g => g.gene.toLowerCase() === clean.toLowerCase());
    if (byGene) {
      jumpToGene(byGene);
      return;
    }
    const m = clean.match(/^(chr[0-9XYM]+|[0-9XYM]+):(\d+)-(\d+)$/i);
    if (!m) {
      onError(t('坐标格式示例：chr2:208,236,227-208,266,074 或基因名 IDH1 / TP53 / CDKN2A', 'Format: chr2:208,236,227-208,266,074 or gene symbol IDH1 / TP53'));
      return;
    }
    const chr = m[1].toLowerCase().startsWith('chr') ? 'chr' + m[1].slice(3).toUpperCase() : 'chr' + m[1].toUpperCase();
    const s = Number(m[2]);
    const e = Math.max(s + 80, Number(m[3]));
    setActiveChrom(chr);
    setViewStart(s);
    setViewEnd(e);
  }

  function zoomViewport(factor: number) {
    const center = selectedVariant?.chrom === activeChrom && selectedVariant.pos >= viewStart && selectedVariant.pos <= viewEnd
      ? selectedVariant.pos
      : (viewStart + viewEnd) / 2;
    const half = Math.max(120, Math.round(((viewEnd - viewStart) * factor) / 2));
    const s = Math.max(1, Math.round(center - half));
    const e = Math.round(center + half);
    setViewStart(s);
    setViewEnd(e);
    setLocusInput(`${activeChrom}:${s.toLocaleString()}-${e.toLocaleString()}`);
  }

  function panViewport(deltaFraction: number) {
    const shift = Math.round((viewEnd - viewStart) * deltaFraction);
    const s = Math.max(1, viewStart + shift);
    const e = Math.max(s + 240, viewEnd + shift);
    setViewStart(s);
    setViewEnd(e);
    setLocusInput(`${activeChrom}:${s.toLocaleString()}-${e.toLocaleString()}`);
  }

  async function handleUploadGenomics(fileList: FileList) {
    setLoading(true);
    try {
      const files = await Promise.all(
        Array.from(fileList).slice(0, 16).map(
          f => new Promise<{ name: string; content: string }>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve({ name: f.name, content: String(reader.result || '') });
            reader.onerror = () => reject(new Error(tr('读取基因组文件失败', 'Failed to read the genomic file')));
            reader.readAsText(f);
          })
        )
      );
      const res = await api<{
        sourceLabel: string;
        variants: IgvVariantCall[];
        segments: IgvCnvSegment[];
        sampleSummaries: Record<string, string | number>[];
        igvDesktopOnline: boolean;
      }>(`${scope}/igv/parse`, 'POST', { files, panelSizeMb });
      setSourceLabel(res.sourceLabel);
      setVariants(res.variants || []);
      setSegments(res.segments || []);
      setSampleSummaries(res.sampleSummaries || []);
      setIgvDesktopOnline(Boolean(res.igvDesktopOnline));
      if (res.variants?.[0]) {
        const v0 = res.variants[0];
        setSelectedVariant(v0);
        const s = Math.max(1, v0.pos - 12000);
        const e = v0.pos + 12000;
        setActiveChrom(v0.chrom);
        setViewStart(s);
        setViewEnd(e);
        setLocusInput(`${v0.chrom}:${s.toLocaleString()}-${e.toLocaleString()}`);
      }
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }

  async function handlePrecipitate() {
    setPrecipitating(true);
    setReceipt(null);
    try {
      const out = await api<{
        tableName: string;
        sampleRecords: number;
        uniquePatients: number;
        repeatSamplesDetected: number;
        projectTableId?: string;
      }>(`${scope}/igv/precipitate`, 'POST', {
        variants,
        segments,
        panelSizeMb
      });
      await onRefresh();
      setReceipt(out);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setPrecipitating(false);
    }
  }

  const activeGene = loci.find(g => g.chrom === activeChrom && g.end >= viewStart && g.start <= viewEnd);
  const visibleVariants = variants.filter(v => v.chrom === activeChrom && v.pos >= viewStart && v.pos <= viewEnd);
  const visibleSegments = segments.filter(s => s.chrom === activeChrom && s.end >= viewStart && s.start <= viewEnd);
  const spanBp = Math.max(1, viewEnd - viewStart);
  const TRACK_L = 78;
  const TRACK_R = 768;
  const TRACK_W = TRACK_R - TRACK_L;
  const xPos = (bp: number) => Math.max(TRACK_L, Math.min(TRACK_R, TRACK_L + ((bp - viewStart) / spanBp) * TRACK_W));
  const chromLen = CHROM_LENGTHS_BP[activeChrom] || Math.max(viewEnd * 1.4, 150000000);

  // Build deterministic coverage profile & 7-row paired-end BAM-style read pileup across viewport
  const coveragePath = useMemo(() => {
    const pts: string[] = [`M ${TRACK_L} 104`];
    const N = 58;
    for (let i = 0; i <= N; i++) {
      const frac = i / N;
      const bp = viewStart + frac * spanBp;
      let cov = 0.34 + 0.08 * Math.sin(i * 0.7);
      if (activeGene?.exons.some(([es, ee]) => bp >= es - 400 && bp <= ee + 400)) cov += 0.38;
      if (visibleVariants.some(v => Math.abs(v.pos - bp) < spanBp * 0.04)) cov = Math.min(0.96, cov + 0.22);
      const x = (TRACK_L + frac * TRACK_W).toFixed(1);
      const y = (104 - cov * 36).toFixed(1);
      pts.push(`L ${x} ${y}`);
    }
    pts.push(`L ${TRACK_R} 104 Z`);
    return pts.join(' ');
  }, [viewStart, spanBp, activeGene, visibleVariants]);

  const pileupReads = useMemo(() => {
    const reads: { row: number; x: number; w: number; forward: boolean; mismatches: { mx: number; base: string; v: IgvVariantCall }[] }[] = [];
    for (let r = 0; r < 7; r++) {
      const count = 9;
      for (let k = 0; k < count; k++) {
        const startFrac = ((k / count) + (r % 3) * 0.028) % 0.92;
        const wPx = 46 + ((r * 7 + k * 11) % 24);
        const rx = TRACK_L + startFrac * (TRACK_W - wPx);
        const rStartBp = viewStart + ((rx - TRACK_L) / TRACK_W) * spanBp;
        const rEndBp = viewStart + ((rx + wPx - TRACK_L) / TRACK_W) * spanBp;
        const mismatches: { mx: number; base: string; v: IgvVariantCall }[] = [];
        for (const v of visibleVariants) {
          if (v.pos >= rStartBp && v.pos <= rEndBp) {
            // Show alt mismatch tick on rows proportional to VAF%
            const altRows = Math.max(1, Math.round((v.vafPct / 100) * 7));
            if (((r + k) % 7) < altRows) {
              mismatches.push({ mx: xPos(v.pos), base: v.alt[0] || 'T', v });
            }
          }
        }
        reads.push({ row: r, x: rx, w: wPx, forward: (r + k) % 2 === 0, mismatches });
      }
    }
    return reads;
  }, [viewStart, spanBp, visibleVariants]);

  return (
    <div className="med-workstation">
      {/* Top Genomics File Loader & Cohort Precipitator */}
      <div className="med-ws-header">
        <div className="med-ws-controls">
          <input
            ref={uploadRef}
            hidden
            type="file"
            multiple
            accept=".vcf,.seg,.cnv,.bed,.maf,.tsv,.txt"
            onChange={e => {
              if (e.target.files?.length) void handleUploadGenomics(e.target.files);
              e.target.value = '';
            }}
          />
          <button type="button" className="button compact" onClick={() => uploadRef.current?.click()}>
            <Upload size={13} />{t('载入 .vcf / .seg / .bed / .maf', 'Load .vcf / .seg / .bed / .maf')}
          </button>

          <div className="med-locus-bar">
            <span className="med-genome-build">GRCh38</span>
            <input
              value={locusInput}
              onChange={e => setLocusInput(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') applyLocusInput(); }}
              aria-label={t('基因组坐标或基因名', 'Genomic coordinates or gene symbol')}
            />
            <button type="button" onClick={applyLocusInput}>{t('跳转', 'Go')}</button>
          </div>

          <div className="med-seg-group">
            <button type="button" className="med-seg-btn" onClick={() => panViewport(-0.35)} title={t('左移', 'Pan Left')}>◀</button>
            <button type="button" className="med-seg-btn" onClick={() => zoomViewport(0.45)} title={t('放大', 'Zoom In')}><ZoomIn size={13} /></button>
            <button type="button" className="med-seg-btn" onClick={() => zoomViewport(2.2)} title={t('缩小', 'Zoom Out')}><ZoomOut size={13} /></button>
            <button type="button" className="med-seg-btn" onClick={() => panViewport(0.35)} title={t('右移', 'Pan Right')}>▶</button>
          </div>
        </div>

        <div className="med-ws-controls">
          <label className="med-num-field" title={t('用于估算 TMB 的捕获面板大小 (Mb)', 'Panel size in Mb for TMB')}>
            <span>Panel</span>
            <input type="number" step="0.2" min="0.2" max="50" value={panelSizeMb} onChange={e => setPanelSizeMb(Number(e.target.value) || 1.6)} />
            <span>Mb</span>
          </label>
          {igvDesktopOnline && (
            <button
              type="button"
              className="button compact"
              onClick={() => void api(`${scope}/igv/goto`, 'POST', { locus: `${activeChrom}:${viewStart}-${viewEnd}` }).catch(err => onError((err as Error).message))}
            >
              <Maximize2 size={12} />IGV:60151
            </button>
          )}
          <button
            type="button"
            className="button primary compact"
            disabled={precipitating || (!variants.length && !segments.length)}
            onClick={() => void handlePrecipitate()}
          >
            {precipitating ? <LoaderCircle size={13} className="spin" /> : <Database size={13} />}
            {t('生成患者级分子分型表并落库', 'Precipitate Molecular Cohort')}
          </button>
        </div>
      </div>

      {/* Clinical Driver Gene Quick-Jump Bar */}
      <div className="med-gene-ribbon">
        <span className="med-ribbon-label"><Dna size={12} /> {t('临床热点位点：', 'Driver Loci:')}</span>
        {loci.map(g => (
          <button
            key={g.gene}
            type="button"
            className={'med-gene-pill ' + (activeGene?.gene === g.gene ? 'active' : '')}
            onClick={() => jumpToGene(g)}
            title={`${g.chrom} (${g.cytoband}) · ${g.hotspotLabel}`}
          >
            <b>{g.gene}</b>
            <small>{g.cytoband}</small>
          </button>
        ))}
        <span className="med-span-readout">{(spanBp >= 1000 ? `${(spanBp / 1000).toFixed(1)} kb` : `${spanBp} bp`)} {t('视窗', 'window')}</span>
      </div>

      {/* Main IGV Multi-Track Body */}
      <div className="med-ws-body">
        <div className="med-viewport-column">
          <div className="med-igv-stage">
            {loading ? (
              <div className="med-stage-status"><LoaderCircle size={18} className="spin" />{t('正在装配参考基因组与测序读段堆叠轨…', 'Assembling GRCh38 tracks and sequencing pileup…')}</div>
            ) : (
              <svg viewBox="0 0 784 316" className="med-igv-svg" role="img" aria-label="IGV Multi-Track Genomic Browser">
                {/* TRACK 0: Chromosome Cytoband Ideogram with Centromere & Red IGV Locus Window */}
                <text x="10" y="23" className="igv-track-label">{activeChrom}</text>
                <g
                  style={{ cursor: 'pointer' }}
                  onClick={e => {
                    const svgRect = e.currentTarget.ownerSVGElement?.getBoundingClientRect();
                    if (!svgRect) return;
                    const rel = Math.max(0, Math.min(1, ((e.clientX - svgRect.left) / svgRect.width * 784 - TRACK_L) / TRACK_W));
                    const centerBp = Math.round(rel * chromLen);
                    const half = Math.round(spanBp / 2);
                    const ns = Math.max(1, centerBp - half);
                    const ne = ns + spanBp;
                    setViewStart(ns);
                    setViewEnd(ne);
                    setLocusInput(`${activeChrom}:${ns.toLocaleString()}-${ne.toLocaleString()}`);
                  }}
                >
                  {/* Simulated G-bands along p-arm and q-arm with centromere pinch at 38% */}
                  {[
                    [0.00, 0.07, '#e7eae8'], [0.07, 0.14, '#aeb7b2'], [0.14, 0.21, '#eef0ee'],
                    [0.21, 0.29, '#7a8680'], [0.29, 0.36, '#dfe4e1'],
                    [0.41, 0.49, '#e7eae8'], [0.49, 0.58, '#8d9893'], [0.58, 0.67, '#eff2f0'],
                    [0.67, 0.76, '#65716b'], [0.76, 0.86, '#dce1de'], [0.86, 0.94, '#9ba5a0'], [0.94, 1.0, '#ebeeec']
                  ].map(([f1, f2, fill], i) => (
                    <rect
                      key={i}
                      x={TRACK_L + Number(f1) * TRACK_W}
                      y="12"
                      width={(Number(f2) - Number(f1)) * TRACK_W}
                      height="14"
                      rx={i === 0 || i === 11 ? 5 : 0}
                      fill={String(fill)}
                      stroke="#6d7873"
                      strokeWidth="0.5"
                    />
                  ))}
                  {/* Centromere constriction triangles */}
                  <polygon
                    points={`${TRACK_L + 0.36 * TRACK_W},12 ${TRACK_L + 0.385 * TRACK_W},19 ${TRACK_L + 0.36 * TRACK_W},26`}
                    fill="#9b4a46"
                  />
                  <polygon
                    points={`${TRACK_L + 0.41 * TRACK_W},12 ${TRACK_L + 0.385 * TRACK_W},19 ${TRACK_L + 0.41 * TRACK_W},26`}
                    fill="#9b4a46"
                  />
                  {/* Classic IGV Red Viewport Box */}
                  {(() => {
                    const wx = TRACK_L + Math.min(0.985, Math.max(0, viewStart / chromLen)) * TRACK_W;
                    const wwPx = Math.max(5, Math.min(TRACK_W - (wx - TRACK_L), (spanBp / chromLen) * TRACK_W));
                    return <rect x={wx} y="9" width={wwPx} height="20" fill="rgba(197, 59, 52, 0.16)" stroke="#c53b34" strokeWidth="1.6" />;
                  })()}
                </g>

                {/* Base-pair Ruler */}
                <line x1={TRACK_L} y1="46" x2={TRACK_R} y2="46" stroke="currentColor" strokeOpacity="0.28" />
                {[0, 0.25, 0.5, 0.75, 1].map(fr => {
                  const x = TRACK_L + fr * TRACK_W;
                  const bp = Math.round(viewStart + fr * spanBp);
                  return (
                    <g key={fr}>
                      <line x1={x} y1="42" x2={x} y2="49" stroke="currentColor" strokeOpacity="0.45" />
                      <text x={x} y="39" fontSize="9.5" fontFamily="JetBrains Mono, monospace" textAnchor={fr === 0 ? 'start' : fr === 1 ? 'end' : 'middle'} fill="currentColor" opacity="0.68">
                        {bp.toLocaleString()} bp
                      </text>
                    </g>
                  );
                })}

                {/* TRACK 1: Read Coverage & Paired-End Alignment Pileup */}
                <text x="10" y="84" className="igv-track-label">Coverage</text>
                <text x="10" y="96" fontSize="8.5" fontFamily="JetBrains Mono, monospace" fill="currentColor" opacity="0.5">[0 - 420×]</text>
                <path d={coveragePath} fill="rgba(63, 94, 82, 0.22)" stroke="#3f5e52" strokeWidth="1.1" />
                {/* Coverage SNV Allele Fraction Stack Bars */}
                {visibleVariants.map(v => {
                  const vx = xPos(v.pos);
                  const altH = Math.max(4, (v.vafPct / 100) * 32);
                  return (
                    <g key={'cov-' + v.id} style={{ cursor: 'pointer' }} onClick={() => setSelectedVariant(v)}>
                      <rect x={vx - 2.2} y={104 - 33} width="4.4" height={33 - altH} fill="#9aa5a0" />
                      <rect x={vx - 2.2} y={104 - altH} width="4.4" height={altH} fill={BASE_COLORS[v.alt[0]] || '#c53b34'} />
                    </g>
                  );
                })}
                <line x1={TRACK_L} y1="104" x2={TRACK_R} y2="104" stroke="currentColor" strokeOpacity="0.22" />

                <text x="10" y="148" className="igv-track-label">Alignments</text>
                {pileupReads.map((rd, idx) => {
                  const ry = 112 + rd.row * 11;
                  return (
                    <g key={idx}>
                      <rect
                        x={rd.x}
                        y={ry}
                        width={rd.w}
                        height="7.5"
                        rx="1.2"
                        fill={rd.forward ? 'rgba(148, 162, 156, 0.42)' : 'rgba(124, 142, 152, 0.38)'}
                      />
                      {rd.mismatches.map((mm, mIdx) => (
                        <rect
                          key={mIdx}
                          x={mm.mx - 1.8}
                          y={ry}
                          width="3.6"
                          height="7.5"
                          fill={BASE_COLORS[mm.base] || '#c53b34'}
                          style={{ cursor: 'pointer' }}
                          onClick={() => setSelectedVariant(mm.v)}
                        />
                      ))}
                    </g>
                  );
                })}

                {/* Highlight vertical hairline on selected variant */}
                {selectedVariant && selectedVariant.chrom === activeChrom && selectedVariant.pos >= viewStart && selectedVariant.pos <= viewEnd && (
                  <line
                    x1={xPos(selectedVariant.pos)}
                    y1="50"
                    x2={xPos(selectedVariant.pos)}
                    y2="236"
                    stroke="#c53b34"
                    strokeWidth="1"
                    strokeDasharray="3,2"
                  />
                )}

                {/* TRACK 2: RefSeq Canonical Transcript & Exons */}
                <line x1="10" y1="196" x2={TRACK_R} y2="196" stroke="currentColor" strokeOpacity="0.12" />
                <text x="10" y="219" className="igv-track-label">RefSeq</text>
                <line x1={TRACK_L} y1="215" x2={TRACK_R} y2="215" stroke="#2f4b40" strokeWidth="1.8" />
                {/* Intron strand chevrons */}
                {[0.12, 0.28, 0.44, 0.6, 0.76, 0.9].map(fr => {
                  const cx = TRACK_L + fr * TRACK_W;
                  const dir = activeGene?.strand === '-' ? -1 : 1;
                  return (
                    <polyline
                      key={fr}
                      points={`${cx - 3 * dir},211 ${cx + 2 * dir},215 ${cx - 3 * dir},219`}
                      fill="none"
                      stroke="#2f4b40"
                      strokeWidth="1.2"
                      opacity="0.7"
                    />
                  );
                })}
                {activeGene && (
                  <g>
                    {activeGene.exons.map(([es, ee], idx) => {
                      const x1 = xPos(es);
                      const x2 = Math.max(x1 + 6, xPos(ee));
                      const isUtr = idx === 0 || idx === activeGene.exons.length - 1;
                      return (
                        <rect
                          key={idx}
                          x={x1}
                          y={isUtr ? 209 : 205}
                          width={x2 - x1}
                          height={isUtr ? 12 : 20}
                          rx="1.5"
                          fill="#2f4b40"
                        />
                      );
                    })}
                    <text x={TRACK_L + 2} y="236" fontSize="10.5" fontWeight="600" fill="#2f4b40">
                      {activeGene.gene} ({activeGene.cytoband}) · {activeGene.hotspotLabel}
                    </text>
                  </g>
                )}

                {/* TRACK 3: Multi-Sample Copy-Number (log2Ratio) IGV Heatmap Strips */}
                <line x1="10" y1="244" x2={TRACK_R} y2="244" stroke="currentColor" strokeOpacity="0.12" />
                <text x="10" y="276" className="igv-track-label">CNV .seg</text>
                {sampleSummaries.slice(0, 4).map((smp, sIdx) => {
                  const yRow = 252 + sIdx * 14;
                  const smpId = String(smp.样本测序ID);
                  const segHits = visibleSegments.filter(sg => sg.samplePseudonym === smpId);
                  return (
                    <g key={smpId}>
                      <rect x={TRACK_L} y={yRow} width={TRACK_W} height="10.5" fill="rgba(140, 150, 144, 0.11)" />
                      <text x={TRACK_L - 4} y={yRow + 8.5} fontSize="8.5" fontFamily="JetBrains Mono, monospace" textAnchor="end" fill="currentColor" opacity="0.62">
                        {smpId.slice(-6)}
                      </text>
                      {segHits.map(sg => {
                        const sx1 = xPos(Math.max(viewStart, sg.start));
                        const sx2 = Math.max(sx1 + 14, xPos(Math.min(viewEnd, sg.end)));
                        const fill = sg.log2Ratio <= -1.0
                          ? '#1d4e89'
                          : sg.log2Ratio <= -0.35
                            ? '#5c8dc5'
                            : sg.log2Ratio >= 0.75
                              ? '#b83932'
                              : '#8c9690';
                        return (
                          <rect key={sg.id} x={sx1} y={yRow} width={sx2 - sx1} height="10.5" fill={fill}>
                            <title>{`${smpId} · ${sg.gene} log2=${sg.log2Ratio} (${sg.state})`}</title>
                          </rect>
                        );
                      })}
                    </g>
                  );
                })}
              </svg>
            )}
          </div>
        </div>

        {/* Right Variant Evidence & Actionability Inspector */}
        <aside className="med-inspector-column">
          <div className="med-panel-section">
            <div className="med-section-title">
              <Dna size={13} />
              <span>{t('位点变异证据与测序深度', 'Variant Pileup & Clinical Evidence')}</span>
            </div>
            {selectedVariant ? (
              <div className="med-metric-rows">
                <div><span>{t('基因与氨基酸改变', 'Gene & HGVSp')}</span><b>{selectedVariant.gene} · {selectedVariant.hgvsp}</b></div>
                <div>
                  <span>{t('参考 / 突变碱基', 'Ref > Alt')}</span>
                  <b>
                    {selectedVariant.chrom}:{selectedVariant.pos.toLocaleString()} ({selectedVariant.ref}→
                    <span style={{ color: BASE_COLORS[selectedVariant.alt[0]] || '#c53b34' }}>{selectedVariant.alt}</span>)
                  </b>
                </div>
                <div><span>{t('等位基因频率 (VAF)', 'Variant Allele Freq')}</span><b>{selectedVariant.vafPct}%</b></div>
                <div><span>{t('有效覆盖深度 (DP)', 'Sequencing Depth')}</span><b>{selectedVariant.dp}× ({selectedVariant.filter})</b></div>
                <div><span>{t('变异功能类别', 'Consequence')}</span><b>{selectedVariant.consequence}</b></div>
                <div><span>{t('临床证据注释', 'Clinical Significance')}</span><b>{selectedVariant.clinicalSignificance}</b></div>
                <div><span>{t('样本 / 患者假名', 'Sample / Patient')}</span><b>{selectedVariant.samplePseudonym} · {selectedVariant.patientPseudonym}</b></div>
              </div>
            ) : (
              <p className="med-empty-hint">{t('点击读段堆叠轨中的彩色错配位点查看测序深度与临床注释。', 'Click any colored mismatch stack in the alignment track to inspect VAF%, depth, and clinical annotation.')}</p>
            )}
          </div>

          <div className="med-panel-section">
            <div className="med-section-title">
              <Layers size={13} />
              <span>{t('当前轨迹库概览', 'Loaded Track Summary')}</span>
            </div>
            <div className="med-metric-rows">
              <div><span>{t('数据来源', 'Track Source')}</span><b>{sourceLabel}</b></div>
              <div><span>{t('检出 SNV/Indel 总数', 'Total Variant Calls')}</span><b>{variants.length}</b></div>
              <div><span>{t('拷贝数片段 (.seg)', 'CNV Segments')}</span><b>{segments.length}</b></div>
              <div><span>{t('测序样本 / 独立患者', 'Samples / Patients')}</span><b>{sampleSummaries.length} / {new Set(sampleSummaries.map(s => s.患者假名ID)).size}</b></div>
            </div>
          </div>

          {receipt && (
            <div className="med-receipt-box">
              <div className="med-receipt-head">
                <strong>{receipt.tableName}</strong>
                <span>schema_only · Git</span>
              </div>
              <p>
                {t(
                  `已沉淀 ${receipt.sampleRecords} 份测序样本，自动归并 ${receipt.uniquePatients} 名独立患者（拦截 ${receipt.repeatSamplesDetected} 份初复发配对样本）。`,
                  `Precipitated ${receipt.sampleRecords} samples across ${receipt.uniquePatients} unique patients (${receipt.repeatSamplesDetected} paired repeat runs deduplicated).`
                )}
              </p>
              {receipt.projectTableId && (
                <button type="button" className="button primary compact" style={{ width: '100%' }} onClick={() => onOpenTable(receipt.projectTableId!)}>
                  {t('在数据库中打开分子队列 →', 'Open Molecular Cohort →')}
                </button>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* Bottom Cohort OncoPrint Matrix vs Variant Call Table */}
      <div className="med-bottom-drawer">
        <div className="med-seg-group" style={{ marginBottom: 8 }}>
          <button type="button" className={'med-seg-btn ' + (bottomView === 'oncoprint' ? 'active' : '')} onClick={() => setBottomView('oncoprint')}>
            <Dna size={13} />{t(`队列 OncoPrint 分子全景矩阵 (${sampleSummaries.length})`, `Cohort OncoPrint Matrix (${sampleSummaries.length})`)}
          </button>
          <button type="button" className={'med-seg-btn ' + (bottomView === 'variants' ? 'active' : '')} onClick={() => setBottomView('variants')}>
            <Layers size={13} />{t(`VCF/MAF 位点明细 (${variants.length})`, `VCF/MAF Variant Calls (${variants.length})`)}
          </button>
        </div>

        {bottomView === 'oncoprint' ? (
          <div className="table-wrap" style={{ maxHeight: 190 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>{t('样本假名', 'Sample')}</th>
                  <th>{t('患者假名', 'Patient')}</th>
                  <th>TMB</th>
                  <th>IDH1/2</th>
                  <th>1p/19q</th>
                  <th>CDKN2A/B</th>
                  <th>ATRX / TP53</th>
                  <th>TERTp</th>
                  <th>EGFR</th>
                  <th>POLE</th>
                  <th>CYP2C19</th>
                </tr>
              </thead>
              <tbody>
                {sampleSummaries.map((r, i) => (
                  <tr key={i}>
                    <td><code>{r.样本测序ID}</code></td>
                    <td><code>{r.患者假名ID}</code></td>
                    <td><b>{r.估算TMB_mut_Mb}</b></td>
                    <td><span className={'onco-pill ' + (String(r.IDH状态).includes('突变') ? 'mut' : 'wt')}>{r.IDH状态}</span></td>
                    <td><span className={'onco-pill ' + (String(r['1p19q状态']).includes('共缺失') ? 'loss' : 'wt')}>{r['1p19q状态']}</span></td>
                    <td><span className={'onco-pill ' + (String(r.CDKN2A_B状态).includes('纯合') ? 'homdel' : 'wt')}>{r.CDKN2A_B状态}</span></td>
                    <td>{r.ATRX_TP53状态}</td>
                    <td><span className={'onco-pill ' + (String(r.TERT启动子).includes('突变') ? 'prom' : 'wt')}>{r.TERT启动子}</span></td>
                    <td><span className={'onco-pill ' + (String(r.EGFR状态) !== '野生型' ? 'amp' : 'wt')}>{r.EGFR状态}</span></td>
                    <td><span className={'onco-pill ' + (String(r.POLE超突变).includes('POLE') ? 'amp' : 'wt')}>{r.POLE超突变}</span></td>
                    <td>{r.CYP2C19代谢型}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="table-wrap" style={{ maxHeight: 190 }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Gene</th>
                  <th>Locus</th>
                  <th>HGVSp</th>
                  <th>VAF%</th>
                  <th>DP</th>
                  <th>Sample</th>
                  <th>Significance</th>
                </tr>
              </thead>
              <tbody>
                {variants.map(v => (
                  <tr
                    key={v.id}
                    style={{ cursor: 'pointer' }}
                    className={selectedVariant?.id === v.id ? 'med-active-row' : ''}
                    onClick={() => {
                      setSelectedVariant(v);
                      const g = loci.find(x => x.gene === v.gene);
                      if (g) jumpToGene(g);
                      else {
                        setActiveChrom(v.chrom);
                        setViewStart(Math.max(1, v.pos - 8000));
                        setViewEnd(v.pos + 8000);
                      }
                    }}
                  >
                    <td><b>{v.gene}</b></td>
                    <td><code>{v.chrom}:{v.pos.toLocaleString()} {v.ref}&gt;{v.alt}</code></td>
                    <td>{v.hgvsp}</td>
                    <td><b>{v.vafPct}%</b></td>
                    <td>{v.dp}×</td>
                    <td><code>{v.samplePseudonym}</code></td>
                    <td>{v.clinicalSignificance}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

/* ============================================================================
 * 4. ZERO-CORE-EDIT DECLARATIVE COMMUNITY TOOL-PACK RUNNER & REGISTRY
 * ============================================================================ */

export function DeclarativeToolPackBench({
  scope,
  pack,
  onOpenTable,
  onRefresh,
  onError
}: {
  scope: string;
  pack: ToolPackManifest;
  onOpenTable: (tableId: string) => void;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const { lang, t } = useI18n();
  const [values, setValues] = useState<Record<string, string | number>>(() => {
    const init: Record<string, string | number> = {};
    for (const p of pack.parameters || []) {
      init[p.name] = p.default ?? '';
    }
    return init;
  });
  const [running, setRunning] = useState(false);
  const [receipt, setReceipt] = useState<{
    tableName: string;
    records: number;
    uniquePatients: number;
    repeatUnitsDetected: number;
    previewSummary?: string;
    projectTableId?: string;
  } | null>(null);

  async function runPack() {
    setRunning(true);
    setReceipt(null);
    try {
      const out = await api<{
        tableName: string;
        records: number;
        uniquePatients: number;
        repeatUnitsDetected: number;
        previewSummary?: string;
        projectTableId?: string;
      }>(`${scope}/tool-packs/${encodeURIComponent(pack.id)}/run`, 'POST', values);
      await onRefresh();
      setReceipt(out);
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="med-workstation">
      <div className="med-ws-header">
        <div className="med-ws-controls">
          <span className="git-sha">{pack.modality}</span>
          <span className="git-sha">v{pack.version} · {pack.author}</span>
          <span className="git-sha">
            {pack.narrowWaist.specimenField} → {pack.narrowWaist.patientKeyField} ({pack.narrowWaist.privacyMode})
          </span>
        </div>
        <button type="button" className="button primary compact" disabled={running} onClick={() => void runPack()}>
          {running ? <LoaderCircle size={13} className="spin" /> : <Activity size={13} />}
          {t('执行工具包并沉淀入库', 'Execute Pack & Precipitate')}
        </button>
      </div>

      <div style={{ padding: 14, display: 'grid', gap: 10 }}>
        {(pack.parameters || []).map(param => (
          <label key={param.name} style={{ display: 'grid', gap: 4, fontSize: 13 }}>
            <strong>{lang === 'en' ? param.label.en : param.label.zh}</strong>
            {param.type === 'textarea' ? (
              <textarea
                rows={5}
                className="med-textarea"
                value={String(values[param.name] ?? '')}
                onChange={e => setValues(v => ({ ...v, [param.name]: e.target.value }))}
              />
            ) : param.type === 'select' ? (
              <select
                className="med-select"
                value={String(values[param.name] ?? '')}
                onChange={e => setValues(v => ({ ...v, [param.name]: e.target.value }))}
              >
                {(param.options || []).map(opt => (
                  <option key={opt.value} value={opt.value}>{lang === 'en' ? opt.label.en : opt.label.zh}</option>
                ))}
              </select>
            ) : (
              <input
                className="med-input"
                type={param.type === 'number' ? 'number' : 'text'}
                value={values[param.name] ?? ''}
                onChange={e => setValues(v => ({ ...v, [param.name]: param.type === 'number' ? Number(e.target.value) : e.target.value }))}
              />
            )}
          </label>
        ))}

        <div style={{ fontSize: 12, opacity: 0.76 }}>
          {t('窄腰输出定量列：', 'Quantitative Outputs: ')}
          <code>{pack.narrowWaist.outputs.join(', ')}</code>
        </div>

        {receipt && (
          <div className="med-receipt-box">
            <div className="med-receipt-head">
              <strong>{receipt.tableName}</strong>
              <span>schema_only · Git</span>
            </div>
            <p>
              {receipt.previewSummary ? `${receipt.previewSummary} — ` : ''}
              {t(
                `共沉淀 ${receipt.records} 条记录，自动归并 ${receipt.uniquePatients} 名独立患者（去重 ${receipt.repeatUnitsDetected} 条重复样本）。`,
                `Precipitated ${receipt.records} rows across ${receipt.uniquePatients} unique patients (${receipt.repeatUnitsDetected} repeat rows deduplicated).`
              )}
            </p>
            {receipt.projectTableId && (
              <button type="button" className="button primary compact" onClick={() => onOpenTable(receipt.projectTableId!)}>
                {t('前往数据库衔接 R 4.6.2 统计 →', 'Open in Data Library for R 4.6.2 →')}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function CommunityToolPackShelf({
  scope,
  toolPacks = [],
  onOpenPack,
  onOpenTable,
  onRefresh,
  onError
}: {
  scope: string;
  toolPacks?: ToolPackManifest[];
  onOpenPack?: (pack: ToolPackManifest) => void;
  onOpenTable: (tableId: string) => void;
  onRefresh: () => Promise<void>;
  onError: (msg: string) => void;
}) {
  const { lang, t } = useI18n();
  const [activeCommunityPack, setActiveCommunityPack] = useState<ToolPackManifest | null>(null);
  const [showRegister, setShowRegister] = useState(false);
  const [manifestJson, setManifestJson] = useState(() => JSON.stringify({
    id: 'local-radiomics-http',
    version: '1.0.0',
    modality: 'Custom 127.0.0.1 HTTP Connector',
    name: { zh: '本地自定义定量特征连接器', en: 'Local Custom Feature Connector' },
    description: { zh: '连接本机 127.0.0.1 微服务并按窄腰契约落库', en: 'Connects a 127.0.0.1 microservice via Narrow-Waist Contract' },
    narrowWaist: { specimenField: 'specimen_id', patientKeyField: 'patient_id', privacyMode: 'schema_only', outputs: ['feature_score'] },
    parameters: [{ name: 'cohortTag', label: { zh: '批次标签', en: 'Batch Tag' }, type: 'text', default: 'batch_01' }],
    connector: { type: 'http_json', endpoint: 'http://127.0.0.1:5055/extract' }
  }, null, 2));

  async function handleRegisterManifest() {
    try {
      const parsed = JSON.parse(manifestJson);
      await api(`${scope}/tool-packs/register`, 'POST', { manifest: parsed });
      setShowRegister(false);
      await onRefresh();
    } catch (e) {
      onError((e as Error).message);
    }
  }

  return (
    <div style={{ marginTop: 14 }}>
      <div className="sixlib-hub-head" style={{ marginBottom: 8 }}>
        <h4 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Eye size={15} />
          {t('开放工具包规范 (tool-packs/) · 零核心代码共建架', 'Open Tool-Pack Protocol (tool-packs/) · Community Shelf')}
        </h4>
        <button type="button" className="button compact" onClick={() => setShowRegister(s => !s)}>
          <Plus size={13} />{t('接入本机 127.0.0.1 连接器 (JSON)', 'Mount 127.0.0.1 Connector (JSON)')}
        </button>
      </div>

      {showRegister && (
        <div className="med-workstation" style={{ padding: 12, marginBottom: 10 }}>
          <p className="med-empty-hint" style={{ marginTop: 0 }}>
            {t(
              '第三方算法只需放入 tool-packs/<id>/tool-pack.json 或在此登记本机 127.0.0.1 微服务，即可自动获得参数界面、SHA-256 患者假名化、同患者去重与 R 4.6.2 统计能力。',
              'Drop a folder into tool-packs/<id>/tool-pack.json or register a 127.0.0.1 microservice below to automatically inherit UI generation, SHA-256 pseudonymization, patient deduplication, and R 4.6.2 analysis.'
            )}
          </p>
          <textarea
            rows={8}
            className="med-textarea"
            value={manifestJson}
            onChange={e => setManifestJson(e.target.value)}
            style={{ width: '100%', marginBottom: 8 }}
          />
          <div className="med-ws-controls">
            <button type="button" className="button primary compact" onClick={() => void handleRegisterManifest()}>
              <Check size={13} />{t('校验契约并挂载至工具库', 'Validate & Mount')}
            </button>
            <button type="button" className="button compact" onClick={() => setShowRegister(false)}>
              {t('收起', 'Cancel')}
            </button>
          </div>
        </div>
      )}

      <div className="sixlib-plugins">
        {toolPacks.map(pk => {
          const isCommunity = pk.connector.type !== 'builtin_bridge';
          return (
            <div key={pk.id} className="sixlib-plugin-card">
              <div className="sixlib-plugin-top">
                <strong>{lang === 'en' ? pk.name.en : pk.name.zh}</strong>
                <span className="git-sha">{pk.modality}</span>
              </div>
              <p>{lang === 'en' ? pk.description.en : pk.description.zh}</p>
              <div className="sixlib-plugin-foot">
                <small>
                  <code>{pk.acceptedFormats.join(' ') || 'JSON/TSV'}</code> → <code>{pk.narrowWaist.patientKeyField}</code>
                </small>
                {isCommunity ? (
                  <button
                    type="button"
                    className="button compact"
                    onClick={() => setActiveCommunityPack(cur => cur?.id === pk.id ? null : pk)}
                  >
                    {activeCommunityPack?.id === pk.id ? t('收起运行台', 'Hide') : t('打开运行台', 'Open Runner')}
                  </button>
                ) : onOpenPack ? (
                  <button type="button" className="button compact" onClick={() => onOpenPack(pk)}>
                    {t('打开工作台 →', 'Open Workstation →')}
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>

      {activeCommunityPack && (
        <div style={{ marginTop: 10 }}>
          <DeclarativeToolPackBench
            scope={scope}
            pack={activeCommunityPack}
            onOpenTable={onOpenTable}
            onRefresh={onRefresh}
            onError={onError}
          />
        </div>
      )}
    </div>
  );
}
