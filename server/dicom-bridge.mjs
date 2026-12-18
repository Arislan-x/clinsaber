import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { precipitateDataset, cleanAndAuditDataset } from './pipeline.mjs';

const LONG_LENGTH_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OW', 'SQ', 'UC', 'UN', 'UR', 'UT']);
const KNOWN_VRS = new Set([
  'AE', 'AS', 'AT', 'CS', 'DA', 'DS', 'DT', 'FL', 'FD', 'IS', 'LO', 'LT',
  'OB', 'OD', 'OF', 'OL', 'OW', 'PN', 'SH', 'SL', 'SQ', 'SS', 'ST', 'TM',
  'UC', 'UI', 'UL', 'UN', 'UR', 'US', 'UT'
]);

function pseudonymizeId(rawValue, salt) {
  const clean = String(rawValue || '').trim();
  if (!clean) return 'PT-UNKNOWN';
  return 'PT-' + createHash('sha256').update(`${salt}::${clean}`).digest('hex').slice(0, 10).toUpperCase();
}

function cleanDicomStr(buf) {
  return buf.toString('utf8').replace(/\0/g, '').trim();
}

function parseDicomNumbers(str) {
  return String(str || '')
    .split('\\')
    .map(s => Number(s.trim()))
    .filter(n => Number.isFinite(n));
}

/**
 * Pure Node.js DICOM Part 10 binary reader (Explicit/Implicit Little Endian & Encapsulated JPEG/PNG).
 * Never emits raw PatientName / PatientID; hashes PatientID in memory under schema_only.
 */
export function parseDicomBuffer(buffer, { fileName = 'slice.dcm', salt = 'clinsaber-dicom-v1', maxPreviewDim = 256 } = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (buf.length < 140) throw new Error(`${fileName}: 文件过小，不是有效的 DICOM (.dcm) 文件。`);

  const hasDicmMagic = buf.slice(128, 132).toString('ascii') === 'DICM';
  let offset = hasDicmMagic ? 132 : 0;
  let transferSyntax = '1.2.840.10008.1.2.1'; // Default Explicit VR Little Endian
  let implicitVr = false;
  let bigEndian = false;

  const tags = {};
  let pixelDataOffset = -1;
  let pixelDataLength = 0;
  let encapsulatedJpeg = null;

  const readU16 = (off, be = false) => (be ? buf.readUInt16BE(off) : buf.readUInt16LE(off));
  const readU32 = (off, be = false) => (be ? buf.readUInt32BE(off) : buf.readUInt32LE(off));

  while (offset + 8 <= buf.length) {
    const isMetaGroup = buf.readUInt16LE(offset) === 0x0002;
    const be = isMetaGroup ? false : bigEndian;
    const group = readU16(offset, be);
    const element = readU16(offset + 2, be);
    offset += 4;

    if (group === 0xFFFE) {
      const itemLen = readU32(offset, be);
      offset += 4;
      if (itemLen !== 0xFFFFFFFF && itemLen > 0 && offset + itemLen <= buf.length) {
        offset += itemLen;
      }
      continue;
    }

    let vr = '';
    let valueLength = 0;
    const maybeVr = buf.slice(offset, offset + 2).toString('ascii');
    const useExplicit = isMetaGroup || (!implicitVr && KNOWN_VRS.has(maybeVr));

    if (useExplicit && KNOWN_VRS.has(maybeVr)) {
      vr = maybeVr;
      offset += 2;
      if (LONG_LENGTH_VRS.has(vr)) {
        offset += 2; // reserved 2 bytes
        if (offset + 4 > buf.length) break;
        valueLength = readU32(offset, be);
        offset += 4;
      } else {
        valueLength = readU16(offset, be);
        offset += 2;
      }
    } else {
      vr = 'UN';
      valueLength = readU32(offset, be);
      offset += 4;
    }

    const tagKey = `${group.toString(16).padStart(4, '0')},${element.toString(16).padStart(4, '0')}`;

    if (tagKey === '7fe0,0010') {
      if (valueLength === 0xFFFFFFFF) {
        // Encapsulated compressed pixel stream (e.g. JPEG / JPEG2000 fragments)
        let fragOff = offset;
        const jpegChunks = [];
        while (fragOff + 8 <= buf.length) {
          const fg = readU16(fragOff, be);
          const fe = readU16(fragOff + 2, be);
          const flen = readU32(fragOff + 4, be);
          fragOff += 8;
          if (fg === 0xFFFE && fe === 0xE0DD) break; // Sequence Delimitation
          if (fg === 0xFFFE && fe === 0xE000 && flen > 0 && fragOff + flen <= buf.length) {
            const chunk = buf.slice(fragOff, fragOff + flen);
            // Skip Basic Offset Table (first item often has no 0xFFD8 JPEG SOI or small index)
            if (chunk.length > 16 && ((chunk[0] === 0xFF && chunk[1] === 0xD8) || jpegChunks.length > 0)) {
              jpegChunks.push(chunk);
            }
            fragOff += flen;
          } else {
            break;
          }
        }
        if (jpegChunks.length > 0) {
          encapsulatedJpeg = Buffer.concat(jpegChunks);
        }
        break;
      } else {
        pixelDataOffset = offset;
        pixelDataLength = Math.min(valueLength, buf.length - offset);
        break;
      }
    }

    if (valueLength === 0xFFFFFFFF) {
      // Undefined-length sequence: scan forward until Sequence Delimitation Item (FFFE,E0DD)
      let seqOff = offset;
      while (seqOff + 8 <= buf.length) {
        if (readU16(seqOff, be) === 0xFFFE && readU16(seqOff + 2, be) === 0xE0DD) {
          seqOff += 8;
          break;
        }
        seqOff += 2;
      }
      offset = seqOff;
      continue;
    }

    if (offset + valueLength > buf.length) break;
    const valBuf = buf.slice(offset, offset + valueLength);
    offset += valueLength;

    if (tagKey === '0002,0010') {
      transferSyntax = cleanDicomStr(valBuf) || transferSyntax;
      implicitVr = transferSyntax === '1.2.840.10008.1.2';
      bigEndian = transferSyntax === '1.2.840.10008.1.2.2';
    } else if (['0010,0020', '0008,0060', '0008,1030', '0008,103e', '0018,0050', '0018,0060',
      '0020,000d', '0020,000e', '0020,0013', '0020,1041', '0028,0004', '0028,0030',
      '0028,1050', '0028,1051', '0028,1052', '0028,1053'].includes(tagKey)) {
      tags[tagKey] = cleanDicomStr(valBuf);
    } else if (['0028,0002', '0028,0008', '0028,0010', '0028,0011', '0028,0100', '0028,0101', '0028,0103'].includes(tagKey)) {
      if (vr === 'IS' || vr === 'CS') tags[tagKey] = Number(cleanDicomStr(valBuf)) || 0;
      else if (valueLength >= 4 && vr === 'UL') tags[tagKey] = readU32(offset - valueLength, be);
      else if (valueLength >= 2) tags[tagKey] = readU16(offset - valueLength, be);
    }
  }

  const rows = Number(tags['0028,0010']) || 0;
  const cols = Number(tags['0028,0011']) || 0;
  const samplesPerPixel = Number(tags['0028,0002']) || 1;
  const bitsAllocated = Number(tags['0028,0100']) || 16;
  const pixelRep = Number(tags['0028,0103']) || 0;
  const photometric = String(tags['0028,0004'] || 'MONOCHROME2').toUpperCase();
  const modality = String(tags['0008,0060'] || 'CT').toUpperCase();
  const spacing = parseDicomNumbers(tags['0028,0030']);
  const hasPixelSpacing = Number.isFinite(spacing[0]) && spacing[0] > 0;
  const rowSpacingMm = hasPixelSpacing ? spacing[0] : 0.5;
  const colSpacingMm = hasPixelSpacing ? (Number.isFinite(spacing[1]) && spacing[1] > 0 ? spacing[1] : spacing[0]) : 0.5;
  const parsedSliceThickness = parseDicomNumbers(tags['0018,0050'])[0];
  const hasSliceThickness = Number.isFinite(parsedSliceThickness) && parsedSliceThickness > 0;
  const sliceThicknessMm = hasSliceThickness ? parsedSliceThickness : 2.5;
  const uncalibrated = !hasPixelSpacing || !hasSliceThickness;
  const missingCalibTags = [
    ...(!hasPixelSpacing ? ['PixelSpacing(0028,0030)'] : []),
    ...(!hasSliceThickness ? ['SliceThickness(0018,0050)'] : [])
  ];
  const sliceLocationMm = parseDicomNumbers(tags['0020,1041'])[0] ?? 0;
  const instanceNumber = parseDicomNumbers(tags['0020,0013'])[0] || 1;
  const rescaleIntercept = parseDicomNumbers(tags['0028,1052'])[0] ?? 0;
  const rescaleSlope = parseDicomNumbers(tags['0028,1053'])[0] || 1;
  const defaultWc = parseDicomNumbers(tags['0028,1050'])[0];
  const defaultWw = parseDicomNumbers(tags['0028,1051'])[0];

  const rawPatientId = tags['0010,0020'] || path.basename(fileName, path.extname(fileName));
  const patientPseudonym = pseudonymizeId(rawPatientId, salt);
  const seriesUidHash = createHash('sha256').update(String(tags['0020,000e'] || fileName)).digest('hex').slice(0, 8).toUpperCase();

  let previewWidth = 0;
  let previewHeight = 0;
  let huGrid = [];
  let minHu = 0;
  let maxHu = 0;
  let foregroundMean = 0;
  let foregroundSd = 0;
  let p10Hu = 0;
  let p90Hu = 0;
  let entropyBits = 0;
  let hyperdenseAreaMm2 = 0;
  let estimatedLesionDiameterMm = 0;
  let jpegDataUrl = null;

  if (pixelDataOffset >= 0 && rows > 0 && cols > 0) {
    const stepY = Math.max(1, Math.ceil(rows / maxPreviewDim));
    const stepX = Math.max(1, Math.ceil(cols / maxPreviewDim));
    previewHeight = Math.ceil(rows / stepY);
    previewWidth = Math.ceil(cols / stepX);
    const bytesPerSample = Math.max(1, Math.floor(bitsAllocated / 8));
    const pixelStride = bytesPerSample * samplesPerPixel;

    const sampled = [];
    minHu = Infinity;
    maxHu = -Infinity;

    for (let y = 0; y < rows; y += stepY) {
      for (let x = 0; x < cols; x += stepX) {
        const idx = (y * cols + x) * pixelStride;
        let rawVal = 0;
        if (pixelDataOffset + idx + bytesPerSample <= buf.length) {
          if (samplesPerPixel >= 3 && bytesPerSample === 1) {
            const r = buf[pixelDataOffset + idx];
            const g = buf[pixelDataOffset + idx + 1];
            const b = buf[pixelDataOffset + idx + 2];
            rawVal = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
          } else if (bytesPerSample === 2) {
            rawVal = pixelRep === 1
              ? (bigEndian ? buf.readInt16BE(pixelDataOffset + idx) : buf.readInt16LE(pixelDataOffset + idx))
              : (bigEndian ? buf.readUInt16BE(pixelDataOffset + idx) : buf.readUInt16LE(pixelDataOffset + idx));
          } else {
            rawVal = buf[pixelDataOffset + idx];
          }
        }
        let hu = rawVal * rescaleSlope + rescaleIntercept;
        if (photometric === 'MONOCHROME1') hu = -hu;
        const rounded = Math.round(hu * 10) / 10;
        sampled.push(rounded);
        if (rounded < minHu) minHu = rounded;
        if (rounded > maxHu) maxHu = rounded;
      }
    }
    huGrid = sampled;

    const bgThreshold = modality === 'CT' ? -500 : minHu + (maxHu - minHu) * 0.12;
    const fg = sampled.filter(v => v > bgThreshold);
    const pool = fg.length >= 16 ? fg : sampled;
    if (pool.length > 0) {
      const sum = pool.reduce((a, b) => a + b, 0);
      foregroundMean = sum / pool.length;
      const variance = pool.reduce((a, v) => a + (v - foregroundMean) ** 2, 0) / Math.max(1, pool.length - 1);
      foregroundSd = Math.sqrt(variance);
      const sorted = [...pool].sort((a, b) => a - b);
      p10Hu = sorted[Math.floor(sorted.length * 0.1)] ?? sorted[0];
      p90Hu = sorted[Math.floor(sorted.length * 0.9)] ?? sorted.at(-1);

      // First-order radiomic Shannon entropy (32 histogram bins over P02..P98 robust range so skull bone doesn't squash soft-tissue bins)
      const loClip = sorted[Math.floor(sorted.length * 0.02)] ?? sorted[0];
      const hiClip = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.98))] ?? sorted.at(-1);
      const span = Math.max(1e-6, hiClip - loClip);
      const bins = new Array(32).fill(0);
      for (const v of pool) {
        const clamped = Math.max(loClip, Math.min(hiClip, v));
        const b = Math.min(31, Math.max(0, Math.floor(((clamped - loClip) / span) * 32)));
        bins[b]++;
      }
      let ent = 0;
      for (const count of bins) {
        if (count > 0) {
          const p = count / pool.length;
          ent -= p * Math.log2(p);
        }
      }
      entropyBits = ent;

      // Enhancing / hyperdense ROI area (calibrated CT soft-tissue enhancing 58..240 HU, or MRI > mean + 1.35*SD)
      const lesionCut = modality === 'CT' ? 58 : (foregroundMean + 1.35 * foregroundSd);
      const upperCut = modality === 'CT' ? 240 : Infinity; // exclude cortical skull bone > 240 HU
      const lesionPixels = pool.filter(v => v >= lesionCut && v <= upperCut).length;
      const pixelAreaMm2 = (rowSpacingMm * stepY) * (colSpacingMm * stepX);
      hyperdenseAreaMm2 = lesionPixels * pixelAreaMm2;
      estimatedLesionDiameterMm = hyperdenseAreaMm2 > 0 ? 2 * Math.sqrt(hyperdenseAreaMm2 / Math.PI) : 0;
    }
  } else if (encapsulatedJpeg) {
    jpegDataUrl = `data:image/jpeg;base64,${encapsulatedJpeg.toString('base64')}`;
    // Byte-distribution entropy summary on compressed encapsulated frame
    const bins = new Array(32).fill(0);
    const step = Math.max(1, Math.floor(encapsulatedJpeg.length / 4096));
    let n = 0;
    let s = 0;
    for (let i = 0; i < encapsulatedJpeg.length; i += step) {
      const v = encapsulatedJpeg[i];
      bins[Math.min(31, v >> 3)]++;
      s += v;
      n++;
    }
    foregroundMean = n ? s / n : 0;
    for (const c of bins) {
      if (c > 0) {
        const p = c / n;
        entropyBits -= p * Math.log2(p);
      }
    }
  }

  const windowCenter = Number.isFinite(defaultWc) ? defaultWc : (modality === 'CT' ? 40 : Math.round((minHu + maxHu) / 2));
  const windowWidth = Number.isFinite(defaultWw) && defaultWw > 0 ? defaultWw : (modality === 'CT' ? 120 : Math.max(20, Math.round(maxHu - minHu)));

  return {
    fileName: path.basename(fileName),
    patientPseudonym,
    seriesCode: `SER-${seriesUidHash}`,
    modality,
    studyDescription: tags['0008,1030'] || 'Clinical Imaging Study',
    seriesDescription: tags['0008,103e'] || `${modality} Axial Series`,
    instanceNumber,
    rows,
    cols,
    bitsAllocated,
    photometric,
    transferSyntax,
    rowSpacingMm: hasPixelSpacing ? Number(rowSpacingMm.toFixed(4)) : null,
    colSpacingMm: hasPixelSpacing ? Number(colSpacingMm.toFixed(4)) : null,
    sliceThicknessMm: hasSliceThickness ? Number(sliceThicknessMm.toFixed(2)) : null,
    uncalibrated,
    calibrationNote: uncalibrated ? `缺少 DICOM ${missingCalibTags.join(' / ')} 标签，毫米级尺寸未标定，不作为实测值。` : null,
    sliceLocationMm: Number(sliceLocationMm.toFixed(2)),
    windowCenter,
    windowWidth,
    minHu: Number((Number.isFinite(minHu) ? minHu : 0).toFixed(1)),
    maxHu: Number((Number.isFinite(maxHu) ? maxHu : 255).toFixed(1)),
    metrics: {
      foregroundMeanHu: Number(foregroundMean.toFixed(2)),
      foregroundSdHu: Number(foregroundSd.toFixed(2)),
      p10Hu: Number(p10Hu.toFixed(1)),
      p90Hu: Number(p90Hu.toFixed(1)),
      entropyBits: Number(entropyBits.toFixed(3)),
      hyperdenseAreaMm2: hasPixelSpacing ? Number(hyperdenseAreaMm2.toFixed(1)) : null,
      estimatedLesionDiameterMm: hasPixelSpacing ? Number(estimatedLesionDiameterMm.toFixed(1)) : null,
      uncalibrated
    },
    preview: {
      width: previewWidth,
      height: previewHeight,
      stepX: rows > 0 ? Math.max(1, Math.ceil(cols / maxPreviewDim)) : 1,
      stepY: rows > 0 ? Math.max(1, Math.ceil(rows / maxPreviewDim)) : 1,
      huGrid,
      jpegDataUrl
    }
  };
}

function encodeTagExplicitLE(group, element, vr, payloadBuf) {
  const isLong = LONG_LENGTH_VRS.has(vr);
  const padded = payloadBuf.length % 2 === 1
    ? Buffer.concat([payloadBuf, Buffer.from([vr === 'UI' || vr === 'OB' || vr === 'OW' ? 0x00 : 0x20])])
    : payloadBuf;
  const header = Buffer.alloc(isLong ? 12 : 8);
  header.writeUInt16LE(group, 0);
  header.writeUInt16LE(element, 2);
  header.write(vr, 4, 2, 'ascii');
  if (isLong) {
    header.writeUInt16LE(0, 6);
    header.writeUInt32LE(padded.length, 8);
  } else {
    header.writeUInt16LE(padded.length, 6);
  }
  return Buffer.concat([header, padded]);
}

function encodeU16Tag(group, element, vr, val) {
  const b = Buffer.alloc(2);
  b.writeUInt16LE(val, 0);
  return encodeTagExplicitLE(group, element, vr, b);
}

/**
 * Synthesizes spec-compliant binary DICOM Part 10 (.dcm) axial slices (128x128 16-bit signed CT Hounsfield Units)
 * so clinicians can immediately scrub slices, adjust WW/WL, measure mm lesions, and test batch radiomics out-of-the-box.
 */
export function buildReferenceDicomBuffers() {
  const configs = [
    { patientId: 'DEMO_NEURO_01', instance: 1, zMm: 12.5, lesionR: 18, lesionCx: 158, lesionCy: 118, edemaR: 30, ventScale: 1.05, study: 'Baseline Brain Contrast CT', series: 'Baseline Axial C+ 2.5mm' },
    { patientId: 'DEMO_NEURO_01', instance: 2, zMm: 15.0, lesionR: 25, lesionCx: 158, lesionCy: 116, edemaR: 40, ventScale: 1.0, study: 'Baseline Brain Contrast CT', series: 'Baseline Axial C+ 2.5mm' },
    { patientId: 'DEMO_NEURO_01', instance: 3, zMm: 17.5, lesionR: 22, lesionCx: 156, lesionCy: 116, edemaR: 36, ventScale: 0.9, study: 'Baseline Brain Contrast CT', series: 'Baseline Axial C+ 2.5mm' },
    { patientId: 'DEMO_NEURO_01', instance: 4, zMm: 15.0, lesionR: 13, lesionCx: 158, lesionCy: 116, edemaR: 19, ventScale: 1.0, study: 'Week-12 Post-CRT Follow-up CT', series: 'Week-12 Followup C+ 2.5mm' },
    { patientId: 'DEMO_NEURO_02', instance: 1, zMm: 14.0, lesionR: 29, lesionCx: 96, lesionCy: 134, edemaR: 44, ventScale: 0.95, study: 'Baseline Brain Contrast CT', series: 'Baseline Axial C+ 2.5mm' },
    { patientId: 'DEMO_NEURO_03', instance: 1, zMm: 16.0, lesionR: 12, lesionCx: 148, lesionCy: 146, edemaR: 20, ventScale: 1.0, study: 'Baseline Brain Contrast CT', series: 'Baseline Axial C+ 2.5mm' }
  ];

  const size = 256;
  return configs.map((cfg, idx) => {
    const preamble = Buffer.alloc(132, 0);
    preamble.write('DICM', 128, 4, 'ascii');

    const pixels = Buffer.alloc(size * size * 2);
    const cx = 128;
    const cy = 128;
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const dx = (x - cx) / 94;
        const dy = (y - cy) / 108;
        const theta = Math.atan2(dy, dx);
        // Subtle anatomical frontal/occipital cranial contour
        const skullMod = 1.0 + 0.028 * Math.cos(2 * theta) - 0.018 * Math.sin(theta);
        const rEll = Math.sqrt(dx * dx + dy * dy) / skullMod;
        let hu = -996; // surrounding air
        if (rEll <= 1.04 && rEll > 1.0) {
          hu = -45; // scalp / subcutaneous adipose
        } else if (rEll <= 1.0) {
          if (rEll >= 0.962 || (rEll >= 0.912 && rEll <= 0.932)) {
            hu = 920 + Math.round(75 * Math.sin(x * 0.22 + y * 0.17)); // outer & inner cortical tables
          } else if (rEll > 0.932 && rEll < 0.962) {
            hu = 395 + Math.round(55 * Math.cos(x * 0.4 - y * 0.3)); // cancellous diploic bone
          } else if (rEll >= 0.888) {
            // Subarachnoid CSF rim & cortical sulci indentations
            const sulci = Math.sin(theta * 14 + idx * 0.4) * Math.cos(theta * 6);
            hu = sulci > 0.35 ? 11 : 38;
          } else {
            // Gray-white matter differentiation + fine anatomical parenchyma texture
            const microTex = 2.6 * Math.sin(x * 0.21) * Math.cos(y * 0.23) + 1.8 * Math.cos((x + y) * 0.14);
            const gyral = Math.sin(theta * 12) * 0.03;
            const isCorticalRibbon = rEll >= 0.80 + gyral;
            hu = (isCorticalRibbon ? 39.5 : 29.5) + microTex;

            // Deep gray nuclei (thalamus / lentiform nucleus)
            const dThalL = Math.hypot((x - 115) / 11, (y - 130) / 15);
            const dThalR = Math.hypot((x - 141) / 11, (y - 130) / 15);
            if (dThalL < 1.0 || dThalR < 1.0) hu = 37.5 + microTex * 0.6;

            // Interhemispheric falx cerebri with slight mass-effect shift near large tumors
            const shift = (cfg.lesionCx > 128 ? -1 : 1) * (cfg.lesionR > 22 ? 3.2 : 1.0) * Math.exp(-((y - cfg.lesionCy) ** 2) / 1800);
            if (Math.abs(x - (cx + shift)) < 1.4 && (y < 92 || y > 166)) {
              hu = 49;
            }

            // Butterfly frontal & occipital horns of lateral ventricles
            const vs = cfg.ventScale;
            const fHornL = Math.hypot((x - (115 + shift) - (y - 112) * 0.18) / (7.5 * vs), (y - 108) / (20 * vs));
            const fHornR = Math.hypot((x - (141 + shift) + (y - 112) * 0.18) / (7.5 * vs), (y - 108) / (20 * vs));
            const oHornL = Math.hypot((x - (112 + shift) + (y - 148) * 0.24) / (8.5 * vs), (y - 148) / (18 * vs));
            const oHornR = Math.hypot((x - (144 + shift) - (y - 148) * 0.24) / (8.5 * vs), (y - 148) / (18 * vs));
            if (fHornL < 1.0 || fHornR < 1.0 || oHornL < 1.0 || oHornR < 1.0) {
              hu = 8.5; // intraventricular CSF
              if (Math.hypot(x - (113 + shift), y - 146) < 2.6 || Math.hypot(x - (143 + shift), y - 146) < 2.6) {
                hu = 138; // choroid plexus glomus calcification
              }
            }

            // Finger-like vasogenic white-matter edema + irregular ring-enhancing lesion + central necrosis
            const lTheta = Math.atan2(y - cfg.lesionCy, x - cfg.lesionCx);
            const dLes = Math.hypot(x - cfg.lesionCx, y - cfg.lesionCy);
            const edemaContour = cfg.edemaR * (1.0 + 0.18 * Math.cos(3 * lTheta + 0.6) + 0.1 * Math.sin(5 * lTheta));
            const tumorContour = cfg.lesionR * (1.0 + 0.09 * Math.sin(4 * lTheta) + 0.06 * Math.cos(3 * lTheta));
            if (dLes <= edemaContour && rEll < 0.86) {
              const blend = Math.max(0, Math.min(1, (edemaContour - dLes) / 7));
              hu = hu * (1 - blend) + (20.5 + microTex * 0.5) * blend;
            }
            if (dLes <= tumorContour) {
              const coreCut = tumorContour * 0.54;
              if (dLes <= coreCut) {
                hu = 15.5 + 2.2 * Math.sin(x * 0.3) * Math.cos(y * 0.3); // central necrotic core
              } else {
                const rimPos = (dLes - coreCut) / Math.max(1, tumorContour - coreCut);
                const rimPeak = Math.sin(rimPos * Math.PI);
                hu = 64 + 32 * rimPeak + 4 * Math.cos(lTheta * 6); // avid contrast-enhancing rim (64..98 HU)
              }
            }
          }
        }
        const rawStored = Math.max(0, Math.min(4095, Math.round(hu + 1024)));
        pixels.writeUInt16LE(rawStored, (y * size + x) * 2);
      }
    }

    const tags = Buffer.concat([
      encodeTagExplicitLE(0x0002, 0x0010, 'UI', Buffer.from('1.2.840.10008.1.2.1', 'ascii')),
      encodeTagExplicitLE(0x0008, 0x0060, 'CS', Buffer.from('CT', 'ascii')),
      encodeTagExplicitLE(0x0008, 0x1030, 'LO', Buffer.from(cfg.study, 'ascii')),
      encodeTagExplicitLE(0x0008, 0x103E, 'LO', Buffer.from(cfg.series, 'ascii')),
      encodeTagExplicitLE(0x0010, 0x0020, 'LO', Buffer.from(cfg.patientId, 'ascii')),
      encodeTagExplicitLE(0x0018, 0x0050, 'DS', Buffer.from('2.5', 'ascii')),
      encodeTagExplicitLE(0x0018, 0x0060, 'DS', Buffer.from('120', 'ascii')),
      encodeTagExplicitLE(0x0020, 0x000E, 'UI', Buffer.from(`1.2.826.0.1.3680043.8.${100 + idx}`, 'ascii')),
      encodeTagExplicitLE(0x0020, 0x0013, 'IS', Buffer.from(String(cfg.instance), 'ascii')),
      encodeTagExplicitLE(0x0020, 0x1041, 'DS', Buffer.from(String(cfg.zMm), 'ascii')),
      encodeU16Tag(0x0028, 0x0002, 'US', 1),
      encodeTagExplicitLE(0x0028, 0x0004, 'CS', Buffer.from('MONOCHROME2', 'ascii')),
      encodeU16Tag(0x0028, 0x0010, 'US', size),
      encodeU16Tag(0x0028, 0x0011, 'US', size),
      encodeTagExplicitLE(0x0028, 0x0030, 'DS', Buffer.from('0.850\\0.850', 'ascii')),
      encodeU16Tag(0x0028, 0x0100, 'US', 16),
      encodeU16Tag(0x0028, 0x0101, 'US', 12),
      encodeU16Tag(0x0028, 0x0103, 'US', 0),
      encodeTagExplicitLE(0x0028, 0x1050, 'DS', Buffer.from('38', 'ascii')),
      encodeTagExplicitLE(0x0028, 0x1051, 'DS', Buffer.from('95', 'ascii')),
      encodeTagExplicitLE(0x0028, 0x1052, 'DS', Buffer.from('-1024', 'ascii')),
      encodeTagExplicitLE(0x0028, 0x1053, 'DS', Buffer.from('1', 'ascii')),
      encodeTagExplicitLE(0x7FE0, 0x0010, 'OW', pixels)
    ]);

    return {
      fileName: `neuro_ct_${cfg.patientId.toLowerCase()}_slice0${cfg.instance}.dcm`,
      buffer: Buffer.concat([preamble, tags])
    };
  });
}

export function loadReferenceDicomSeries(salt = 'clinsaber-dicom-ref') {
  return buildReferenceDicomBuffers().map(item => parseDicomBuffer(item.buffer, { fileName: item.fileName, salt }));
}

export function scanLocalDicomDirectory(directoryPath, { limit = 60, salt } = {}) {
  const abs = path.resolve(String(directoryPath || ''));
  if (!existsSync(abs) || !statSync(abs).isDirectory()) {
    throw new Error(`找不到本地 DICOM 目录：${directoryPath}`);
  }
  const activeSalt = salt || randomBytes(12).toString('hex');
  const files = [];
  const walk = (dir, depth = 0) => {
    if (depth > 3 || files.length >= limit) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (files.length >= limit) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, depth + 1);
      else if (/\.dcm$/i.test(entry.name) && entry.name.toUpperCase() !== 'DICOMDIR') files.push(full);
    }
  };
  walk(abs);
  if (!files.length) throw new Error('所选目录中未发现 .dcm 医学影像切片文件。');
  return files.map(f => parseDicomBuffer(readFileSync(f), { fileName: f, salt: activeSalt }));
}

export async function precipitateDicomCohort(projectId, {
  slices = [],
  measuredDiameters = {},
  tableName = '',
  actor = 'human'
} = {}) {
  if (!Array.isArray(slices) || !slices.length) {
    throw new Error('请先载入或扫描至少 1 张 DICOM 切片。');
  }

  const rows = slices.map((s, idx) => {
    const manualMm = Number(measuredDiameters[s.fileName] ?? measuredDiameters[String(idx)]);
    const hasManual = Number.isFinite(manualMm) && manualMm > 0;
    const isUncalibrated = Boolean(s.uncalibrated || s.metrics?.uncalibrated || s.metrics?.estimatedLesionDiameterMm == null);
    const targetMm = hasManual
      ? Number(manualMm.toFixed(1))
      : (isUncalibrated ? null : s.metrics.estimatedLesionDiameterMm);
    return {
      影像切片记录ID: `DCM-${String(idx + 1).padStart(3, '0')}`,
      患者假名ID: s.patientPseudonym || 'PT-UNKNOWN',
      序列编码: s.seriesCode || 'SER-01',
      影像模态: s.modality || 'CT',
      检查描述: s.studyDescription || '',
      序列描述: s.seriesDescription || '',
      层厚_mm: s.sliceThicknessMm ?? null,
      像素间距_mm: s.rowSpacingMm ?? null,
      标定状态: isUncalibrated ? 'uncalibrated' : 'calibrated',
      矩阵尺寸: `${s.rows}x${s.cols}`,
      前景均值_HU: s.metrics.foregroundMeanHu,
      前景标准差_HU: s.metrics.foregroundSdHu,
      P90强度_HU: s.metrics.p90Hu,
      纹理香农熵_bits: s.metrics.entropyBits,
      高密度强化面积_mm2: s.metrics.hyperdenseAreaMm2 ?? null,
      靶病灶长径_mm: targetMm,
      测量来源: hasManual ? '人工卡尺测量' : (isUncalibrated ? '未标定（缺少DICOM间距标签）' : '自动阈值估算')
    };
  });

  const uniquePatients = new Set(rows.map(r => r.患者假名ID)).size;
  const finalName = tableName.trim() || `DICOM 影像组学与病灶定量队列 (${rows.length} 层)`;

  const saved = await precipitateDataset({
    projectId,
    name: finalName,
    stage: 'raw',
    fields: Object.keys(rows[0]),
    rows,
    originArea: 'tools',
    originKind: 'dicom_bridge',
    originName: 'DICOM Part 10 Local Reader',
    transform: 'dicom_part10_radiomics_schema_only',
    visibility: 'private',
    privacyMode: 'schema_only',
    actor,
    gitMessage: `沉淀 DICOM 影像组学与病灶测量队列（${rows.length} 层 · ${uniquePatients} 名独立患者）`
  });

  let cleanAudit = null;
  if (rows.length > uniquePatients && saved.projectTable?.id) {
    cleanAudit = await cleanAndAuditDataset(projectId, {
      tableId: saved.projectTable.id,
      patientKeyField: '患者假名ID',
      persistIntermediate: true,
      actor
    });
  }

  const dedupTable = cleanAudit?.precipitatedTables?.find(t => t.role === 'patient_deduplicated');
  return {
    ok: true,
    tableName: finalName,
    sliceRecords: rows.length,
    uniquePatients,
    repeatSlicesDetected: rows.length - uniquePatients,
    sourceId: saved.source.id,
    projectTableId: dedupTable?.projectTableId || saved.projectTable?.id,
    rawProjectTableId: saved.projectTable?.id,
    deduplicatedProjectTableId: dedupTable?.projectTableId || null
  };
}
