import fs from 'node:fs';

const req = JSON.parse(fs.readFileSync(0, 'utf8') || '{}');
const params = req.params || {};
const threshold = Number(params.positiveThresholdOd) || 0.22;

const defaultTsv = [
  'Patient\tImage\tNucleus_Area_um2\tCircularity\tDAB_OD',
  'CASE_A\tROI_A1\t68.4\t0.81\t0.34',
  'CASE_A\tROI_A1\t74.2\t0.77\t0.29',
  'CASE_A\tROI_A2\t71.0\t0.79\t0.14',
  'CASE_B\tROI_B1\t51.2\t0.88\t0.09',
  'CASE_B\tROI_B1\t49.8\t0.90\t0.11',
  'CASE_C\tROI_C1\t84.6\t0.71\t0.42',
  'CASE_C\tROI_C2\t88.1\t0.69\t0.38',
  'CASE_D\tROI_D1\t55.4\t0.85\t0.12'
].join('\n');

const rawText = String(params.tsvContent || '').trim() || defaultTsv;
const lines = rawText.replace(/\r\n/g, '\n').split('\n').filter(Boolean);
const sep = lines[0].includes('\t') ? '\t' : ',';
const headers = lines[0].split(sep).map(s => s.trim());
const idxPt = headers.findIndex(h => /patient|case|subject/i.test(h));
const idxImg = headers.findIndex(h => /image|roi|slide/i.test(h));
const idxArea = headers.findIndex(h => /area/i.test(h));
const idxCirc = headers.findIndex(h => /circ/i.test(h));
const idxOd = headers.findIndex(h => /dab|od|mean/i.test(h));

const grouped = new Map();
for (let i = 1; i < lines.length; i++) {
  const c = lines[i].split(sep).map(s => s.trim());
  const pt = c[idxPt >= 0 ? idxPt : 0] || `PT_${i}`;
  const img = c[idxImg >= 0 ? idxImg : 1] || `ROI_${i}`;
  const key = `${pt}::${img}`;
  if (!grouped.has(key)) grouped.set(key, { pt, img, areas: [], circs: [], ods: [] });
  const g = grouped.get(key);
  g.areas.push(Number(c[idxArea >= 0 ? idxArea : 2]) || 60);
  g.circs.push(Number(c[idxCirc >= 0 ? idxCirc : 3]) || 0.8);
  g.ods.push(Number(c[idxOd >= 0 ? idxOd : 4]) || 0.15);
}

const avg = arr => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
const rows = [...grouped.values()].map(g => ({
  Image_ROI_ID: g.img,
  Patient_Key: g.pt,
  Detected_Cells_n: g.areas.length,
  Mean_Nucleus_Area_um2: Number(avg(g.areas).toFixed(2)),
  Mean_Circularity: Number(avg(g.circs).toFixed(3)),
  DAB_Positive_Cell_Pct: Number(((g.ods.filter(v => v >= threshold).length / Math.max(1, g.ods.length)) * 100).toFixed(1))
}));

process.stdout.write(JSON.stringify({
  ok: true,
  summary: `Aggregated ${lines.length - 1} single-cell detections across ${rows.length} ROIs (threshold OD >= ${threshold}).`,
  rows
}) + '\n');
