import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import path from 'node:path';
import { root } from './store.mjs';
import { precipitateDataset } from './pipeline.mjs';

const WSI_EXTENSIONS = new Set(['.tar', '.svs', '.ndpi', '.mrxs', '.tif', '.tiff', '.bif', '.vms', '.scn', '.dcm']);

const STAIN_ALIASES = [
  'H3K27ME3', 'H3K27M', 'KI67', 'KI-67', 'OLIG2', 'IDH1', 'ATRX', 'GFAP', 'P53',
  'MLH1', 'PMS2', 'MSH2', 'MSH6', 'MGMT', 'CD34', 'CD99', 'SOX10', 'STAT6', 'EMA',
  'PDL1', 'CYCD1', 'S100', 'VIM', 'DES', 'PR', 'ER', 'HER2', 'CK', 'HE'
];

function shaUnit(prefix, raw) {
  const clean = String(raw || '').trim().toUpperCase();
  const hex = createHash('sha256').update(`clinsaber-local-unit::${clean}`).digest('hex').slice(0, 10);
  return `${prefix}-${hex}`;
}

export function resolveWsiPythonBin() {
  const candidates = [
    process.env.CLINSABER_WSI_PYTHON,
    path.resolve(root, '.runtime', 'python', 'python.exe'),
    'python'
  ].filter(Boolean);
  return candidates.find(c => c === 'python' || existsSync(c)) || 'python';
}

function invokeWsiWorker(payload, timeoutMs = 120000) {
  const workerPath = path.join(root, 'server', 'wsi_morphometry_worker.py');
  const py = resolveWsiPythonBin();
  const res = spawnSync(py, [workerPath], {
    input: JSON.stringify(payload),
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error((res.stderr || res.stdout || 'WSI morphometry worker failed').trim().slice(0, 320));
  }
  const lastLine = String(res.stdout || '').trim().split(/\r?\n/).at(-1) || '{}';
  return JSON.parse(lastLine);
}

/**
 * Pure Node.js fallback parser for uncompressed Zhongji TAR WSI headers if Python/PIL is absent.
 */
export function inspectTarHeaderNodeFallback(filePath) {
  const st = statSync(filePath);
  const fd = openSync(filePath, 'r');
  try {
    let pos = 0;
    let metaJson = null;
    let scanRoot = '';
    const levelTiles = new Map();
    let topTileOffset = -1;
    let topTileSize = 0;
    let topTileLevel = -1;
    const buf = Buffer.alloc(512);
    while (pos + 512 <= st.size) {
      const bytesRead = readSync(fd, buf, 0, 512, pos);
      if (bytesRead < 512 || buf.every(b => b === 0)) break;
      const name = buf.subarray(0, 100).toString('utf8').split('\0')[0];
      const prefix = buf.subarray(345, 500).toString('utf8').split('\0')[0];
      const fullName = (prefix ? `${prefix}/${name}` : name).replace(/\\/g, '/').replace(/^\/+/, '');
      const sizeOctal = buf.subarray(124, 136).toString('utf8').split('\0')[0].trim();
      const msize = sizeOctal ? parseInt(sizeOctal, 8) : 0;
      if (!Number.isFinite(msize) || msize < 0) break;
      const dataOff = pos + 512;
      if (/(?:^|\/)(?:20|40)\/00_NM\/zjscaninf\.json$/i.test(fullName) && msize < 4 * 1024 * 1024) {
        const mbuf = Buffer.alloc(msize);
        readSync(fd, mbuf, 0, msize, dataOff);
        metaJson = JSON.parse(mbuf.toString('utf8').replace(/^\uFEFF/, ''));
        scanRoot = fullName.slice(0, fullName.lastIndexOf('/'));
      } else if (fullName) {
        const m = fullName.match(/\/(\d+)\/R(\d+)_C(\d+)_[^/]+\.jpe?g$/i) || fullName.match(/^(\d+)\/R(\d+)_C(\d+)_[^/]+\.jpe?g$/i);
        if (m) {
          const lv = Number(m[1]);
          const r = Number(m[2]);
          const c = Number(m[3]);
          const cur = levelTiles.get(lv) || { maxR: 0, maxC: 0 };
          if (r > cur.maxR) cur.maxR = r;
          if (c > cur.maxC) cur.maxC = c;
          levelTiles.set(lv, cur);
          if (lv >= topTileLevel && r === 0 && c === 0 && msize > 0 && msize < 8 * 1024 * 1024) {
            topTileLevel = lv;
            topTileOffset = dataOff;
            topTileSize = msize;
          }
        }
      }
      pos = dataOff + Math.ceil(msize / 512) * 512;
    }
    if (!levelTiles.size) throw new Error('TAR does not contain pyramid R_C JPEG tiles');
    const tileW = Number(metaJson?.PerImgW || 2432);
    const tileH = Number(metaJson?.PerImgH || 1824);
    const sortedLvs = [...levelTiles.keys()].sort((a, b) => a - b);
    const base = levelTiles.get(sortedLvs[0]);
    const widthPx = (base.maxC + 1) * tileW;
    const heightPx = (base.maxR + 1) * tileH;
    let previewDataUrl = null;
    if (topTileOffset >= 0 && topTileSize > 0) {
      const tbuf = Buffer.alloc(topTileSize);
      readSync(fd, tbuf, 0, topTileSize, topTileOffset);
      previewDataUrl = `data:image/jpeg;base64,${tbuf.toString('base64')}`;
    }
    return {
      ok: true,
      format: 'tar',
      sizeMb: Number((st.size / (1024 * 1024)).toFixed(2)),
      widthPx,
      heightPx,
      gigapixels: Number(((widthPx * heightPx) / 1e9).toFixed(4)),
      pyramidLevels: sortedLvs.length,
      mpp: Number(metaJson?.MPP || (scanRoot.includes('40/') ? 0.25 : 0.5)),
      objective: scanRoot.includes('40/') ? 40 : 20,
      tissueForegroundPct: null,
      hematoxylinOdMean: null,
      secondChannelOdMean: null,
      cellularityOrPositivityPct: null,
      metrics_available: false,
      metricsAvailable: false,
      previewDataUrl
    };
  } finally {
    closeSync(fd);
  }
}

function inferCaseAndStainFromFilename(fileName) {
  const stem = path.basename(fileName, path.extname(fileName));
  const caseMatch = stem.match(/(?:^|[^A-Za-z0-9])([A-Za-z]{1,3}\d{2}[-_]\d{3,6})(?=$|[^0-9])/);
  const caseKey = caseMatch ? caseMatch[1].toUpperCase().replace(/_/g, '-') : stem.split(/[-_\s]+/)[0];
  const upper = stem.toUpperCase();
  const stain = STAIN_ALIASES.find(st => new RegExp(`(?:^|[-_\\s])${st.replace('-', '[-_]?')}(?:$|[-_\\s0-9])`).test(upper)) || 'HE';
  return { caseKey, stain: stain === 'KI-67' ? 'KI67' : stain };
}

function discoverDirectoryWsiEntries(dirPath, maxSlides = 60) {
  const resolved = path.resolve(String(dirPath || '').trim());
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error('指定的本地 WSI 切片目录不存在。');
  }
  const found = [];
  function walk(cur, depth) {
    if (depth > 4 || found.length >= maxSlides) return;
    let entries = [];
    try { entries = readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (found.length >= maxSlides) break;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (!ent.name.startsWith('.') && ent.name !== 'node_modules') walk(full, depth + 1);
      } else if (ent.isFile() && WSI_EXTENSIONS.has(path.extname(ent.name).toLowerCase())) {
        const { caseKey, stain } = inferCaseAndStainFromFilename(ent.name);
        found.push({ path: full, fileName: ent.name, caseKey, stain });
      }
    }
  }
  walk(resolved, 0);
  return found;
}

export function listReadableWsiSlides({ mode = 'archive', directoryPath = '', limit = 40 } = {}) {
  if (mode === 'directory' && String(directoryPath || '').trim()) {
    const found = discoverDirectoryWsiEntries(directoryPath, limit);
    return {
      ok: true,
      slides: found.map((f, idx) => ({
        slideIndex: idx,
        slideToken: shaUnit('WSI', f.path),
        patientToken: shaUnit('PT', f.caseKey),
        stain: f.stain,
        stainModality: f.stain === 'HE' ? 'HE' : 'IHC',
        format: path.extname(f.fileName).toLowerCase().replace(/^\./, ''),
        sizeMb: Number((statSync(f.path).size / (1024 * 1024)).toFixed(1))
      }))
    };
  }
  try {
    return invokeWsiWorker({ mode: 'list_readable_slides', limit }, 20000);
  } catch (err) {
    return { ok: false, slides: [], reason: err.message };
  }
}

export function renderWsiSlidePreview({ mode = 'archive', directoryPath = '', slideIndex = 0 } = {}) {
  if (mode === 'directory' && String(directoryPath || '').trim()) {
    const found = discoverDirectoryWsiEntries(directoryPath, Math.max(40, slideIndex + 5));
    if (!found.length) throw new Error('指定目录中未发现可阅片的 WSI 切片文件。');
    const idx = Math.max(0, Math.min(Number(slideIndex) || 0, found.length - 1));
    const chosen = found[idx];
    let res = null;
    try {
      res = invokeWsiWorker({ mode: 'render_file_slide_preview', path: chosen.path, stain: chosen.stain }, 35000);
    } catch {
      if (chosen.path.toLowerCase().endsWith('.tar')) {
        res = {
          ...inspectTarHeaderNodeFallback(chosen.path),
          stain: chosen.stain,
          stainModality: chosen.stain === 'HE' ? 'HE' : 'IHC'
        };
      }
    }
    if (!res?.ok) throw new Error(res?.error || '无法渲染该 WSI 切片预览。');
    return {
      ...res,
      slideIndex: idx,
      slideToken: shaUnit('WSI', chosen.path),
      patientToken: shaUnit('PT', chosen.caseKey)
    };
  }
  return invokeWsiWorker({ mode: 'render_queue_slide_preview', slideIndex: Number(slideIndex) || 0 }, 35000);
}

export function getLocalPathologyArchiveStatus() {
  try {
    return invokeWsiWorker({ mode: 'archive_status' }, 15000);
  } catch (err) {
    return { available: false, reason: err.message };
  }
}

export function inspectWsiFilesBatch(items) {
  try {
    const out = invokeWsiWorker({ mode: 'inspect_wsi_files', items }, 180000);
    return out.results || [];
  } catch {
    return items.map(it => {
      try {
        if (String(it.path).toLowerCase().endsWith('.tar')) {
          return { ...inspectTarHeaderNodeFallback(it.path), stain: it.stain || 'HE', stainModality: (it.stain || 'HE') === 'HE' ? 'HE' : 'IHC' };
        }
      } catch (e) {
        return { ok: false, error: e.message };
      }
      return { ok: false, error: 'WSI worker unavailable' };
    });
  }
}

export function scanLocalWsiDirectory(dirPath, { maxSlides = 150 } = {}) {
  const resolved = path.resolve(String(dirPath || '').trim());
  if (!existsSync(resolved) || !statSync(resolved).isDirectory()) {
    throw new Error('指定的本地 WSI 切片目录不存在。');
  }
  const found = [];
  function walk(cur, depth) {
    if (depth > 4 || found.length >= maxSlides) return;
    let entries = [];
    try { entries = readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (found.length >= maxSlides) break;
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (!ent.name.startsWith('.') && ent.name !== 'node_modules') walk(full, depth + 1);
      } else if (ent.isFile() && WSI_EXTENSIONS.has(path.extname(ent.name).toLowerCase())) {
        const { caseKey, stain } = inferCaseAndStainFromFilename(ent.name);
        found.push({ path: full, fileName: ent.name, caseKey, stain });
      }
    }
  }
  walk(resolved, 0);
  if (!found.length) {
    throw new Error('该目录下未发现支持的数字病理全切片文件（.tar / .svs / .tif / .tiff / .ndpi / .mrxs / .dcm）。');
  }

  const metrics = inspectWsiFilesBatch(found.map(f => ({ path: f.path, stain: f.stain })));
  const rows = [];
  for (let i = 0; i < found.length; i++) {
    const f = found[i];
    const m = metrics[i];
    if (!m?.ok) continue;
    const metricsAvailable = m.metrics_available !== false && m.metricsAvailable !== false;
    rows.push({
      patient_id: shaUnit('PT', f.caseKey),
      specimen_id: shaUnit('WSI', f.path),
      wsi_format: m.format,
      stain: m.stain || f.stain,
      stain_modality: m.stainModality || (f.stain === 'HE' ? 'HE' : 'IHC'),
      wsi_size_mb: m.sizeMb,
      wsi_width_px: m.widthPx,
      wsi_height_px: m.heightPx,
      wsi_gigapixels: m.gigapixels,
      wsi_pyramid_levels: m.pyramidLevels,
      wsi_mpp: m.mpp,
      wsi_tissue_area_pct: metricsAvailable ? m.tissueForegroundPct : null,
      wsi_hematoxylin_od: metricsAvailable ? m.hematoxylinOdMean : null,
      wsi_second_stain_od: metricsAvailable ? m.secondChannelOdMean : null,
      wsi_cellularity_positivity_pct: metricsAvailable ? m.cellularityOrPositivityPct : null,
      metrics_available: metricsAvailable,
      included: true
    });
  }
  if (!rows.length) throw new Error('未能从所选目录解析出有效的金字塔 WSI 切片头与形态学指标。');
  return {
    fields: Object.keys(rows[0]),
    rows,
    totalScanned: rows.length,
    uniquePatientUnits: new Set(rows.map(r => r.patient_id)).size
  };
}

export async function precipitateWsiCohortToProject(projectId, {
  mode = 'archive',
  scope = 'on_disk_queue_wsi',
  directoryPath = '',
  limit = 150,
  tableName = ''
} = {}, actor = 'human') {
  let payload;
  let defaultTitle;
  if (mode === 'directory') {
    payload = scanLocalWsiDirectory(directoryPath, { maxSlides: limit });
    defaultTitle = '本地数字病理 WSI 形态学定量队列';
  } else {
    payload = invokeWsiWorker({ mode: 'archive_import', scope, limit }, 240000);
    if (!payload?.ok || !payload.rows?.length) {
      throw new Error('未能从本机数字病理归档库读取到匹配的已扫描 WSI 队列。');
    }
    defaultTitle = scope === 'on_disk_queue_wsi'
      ? '院内在盘全切片 WSI 形态学与分子整合队列'
      : '院内已扫描 WSI 分子病理整合队列';
  }

  const finalName = String(tableName || defaultTitle).trim().slice(0, 110);
  const saved = await precipitateDataset({
    projectId,
    name: finalName,
    stage: 'raw',
    fields: payload.fields,
    rows: payload.rows,
    originArea: 'tools',
    originKind: 'wsi_bridge',
    originName: mode === 'directory' ? 'Local WSI Directory Scanner' : `Local WSI Archive 127.0.0.1 (${scope})`,
    transform: 'wsi_ruifrok_morphometry_schema_only',
    visibility: 'private',
    privacyMode: 'schema_only',
    readOnly: false,
    projectScoped: false,
    linkToProject: true,
    projectTableName: finalName,
    actor,
    gitMessage: `沉淀数字病理 WSI 多模态队列（${payload.rows.length} 切片 · schema_only 脱敏）`
  });

  const uniquePatients = new Set(payload.rows.map(r => r.patient_id)).size;
  return {
    ok: true,
    tableName: finalName,
    slideRecords: payload.rows.length,
    uniquePatients,
    repeatSlidesDetected: payload.rows.length - uniquePatients,
    sourceId: saved.source.id,
    projectTableId: saved.projectTable?.id,
    privacyMode: 'schema_only'
  };
}
