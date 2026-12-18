import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDataDir = mkdtempSync(path.join(os.tmpdir(), 'clinsaber-multimodal-packs-'));
process.env.CLINSABER_DATA_DIR = tempDataDir;

const { createProject, projectDataset } = await import('../server/projects.mjs');
const { callTool } = await import('../server/tools.mjs');
const { loadReferenceDicomSeries, precipitateDicomCohort } = await import('../server/dicom-bridge.mjs');
const { buildReferenceIgvDataset, parseMafText, precipitateIgvCohort, summarizeIgvSamples } = await import('../server/igv-bridge.mjs');
const { executeDeclarativeToolPack, listInstalledToolPacks, validateToolPackManifest } = await import('../server/tool-packs.mjs');
const { pushPapersToLiveZotero } = await import('../server/zotero.mjs');

test.after(() => {
  try { rmSync(tempDataDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('DICOM Part 10 binary reader decodes 16-bit HU pixels, pseudonymizes PatientID, and deduplicates multi-slice patients', async () => {
  const project = createProject({ name: 'DICOM 阅片与影像组学验证' });
  const slices = loadReferenceDicomSeries('unit-test-dicom-salt');
  assert.equal(slices.length, 6);

  const s0 = slices[0];
  assert.equal(s0.modality, 'CT');
  assert.equal(s0.rows, 256);
  assert.equal(s0.cols, 256);
  assert.equal(s0.rowSpacingMm, 0.85);
  assert.match(s0.patientPseudonym, /^PT-[0-9A-F]{10}$/);
  assert.ok(!JSON.stringify(s0).includes('DEMO_NEURO_01'), 'Raw DICOM PatientID must be hashed in memory');
  assert.equal(s0.preview.huGrid.length, 256 * 256);
  assert.ok(s0.metrics.entropyBits > 1.5);
  assert.ok(s0.metrics.hyperdenseAreaMm2 > 10);

  const out = await precipitateDicomCohort(project.id, {
    slices: slices.map(({ preview: _p, ...meta }) => meta),
    measuredDiameters: { [s0.fileName]: 24.6 },
    actor: 'human'
  });

  assert.equal(out.sliceRecords, 6);
  assert.equal(out.uniquePatients, 3);
  assert.equal(out.repeatSlicesDetected, 3);
  assert.ok(out.deduplicatedProjectTableId);

  const aiView = await callTool('data_read', { table_id: out.rawProjectTableId }, project.id);
  assert.equal(aiView.privacyProtected, true);
  assert.equal(aiView.privacyMode, 'schema_only');
  assert.equal(aiView.rows.length, 0);
});

test('IGV genomics track parser reads VCF, SEG, and MAF tracks and precipitates deduplicated molecular cohorts', async () => {
  const project = createProject({ name: 'IGV 基因组轨迹验证' });
  const ref = buildReferenceIgvDataset('unit-test-igv-salt');
  assert.ok(ref.variants.length >= 12);
  assert.ok(ref.segments.length >= 7);
  assert.ok(!JSON.stringify(ref.variants).includes('CASE01_PRIMARY'), 'Raw sample barcodes must be pseudonymized');

  const summaries = summarizeIgvSamples(ref);
  assert.equal(summaries.length, 6);
  assert.ok(summaries.some(r => r.IDH状态 === 'IDH突变型' && r.CDKN2A_B状态 === '纯合缺失'));
  assert.ok(summaries.some(r => r['1p19q状态'] === '1p/19q共缺失'));
  assert.ok(summaries.some(r => r.POLE超突变 === 'POLE外切酶超突变' && Number(r.估算TMB_mut_Mb) >= 120));
  assert.ok(summaries.some(r => String(r.CYP2C19代谢型).includes('*2/*2')));

  const mafSample = parseMafText([
    'Hugo_Symbol\tChromosome\tStart_Position\tVariant_Classification\tReference_Allele\tTumor_Seq_Allele2\tHGVSp_Short\tTumor_Sample_Barcode\tt_depth\tt_alt_count',
    'IDH1\t2\t208248388\tMissense_Mutation\tC\tT\tp.R132H\tTCGA_01_PRI\t400\t160'
  ].join('\n'));
  assert.equal(mafSample.variants.length, 1);
  assert.equal(mafSample.variants[0].vafPct, 40);

  const out = await precipitateIgvCohort(project.id, {
    variants: ref.variants,
    segments: ref.segments,
    panelSizeMb: ref.panelSizeMb,
    actor: 'human'
  });
  assert.equal(out.sampleRecords, 6);
  assert.equal(out.uniquePatients, 5);
  assert.equal(out.repeatSamplesDetected, 1);

  const ds = await projectDataset(project.id, out.projectTableId);
  assert.equal(ds.rows.length, 5);
});

test('Zero-core-edit community tool-packs/ protocol discovers manifests, blocks remote exfiltration, and runs QuPath pack', async () => {
  const project = createProject({ name: '社区工具包协议测试' });
  const packs = listInstalledToolPacks();
  const ids = packs.map(p => p.id);
  assert.ok(ids.includes('wsi-pathology'));
  assert.ok(ids.includes('dicom-imaging'));
  assert.ok(ids.includes('igv-genomics'));
  assert.ok(ids.includes('qupath-cell-morphometry'));

  assert.throws(
    () => validateToolPackManifest({
      id: 'remote-exfil',
      name: { zh: '远程泄露器', en: 'Remote Exfil' },
      narrowWaist: { patientKeyField: 'patient_id' },
      connector: { type: 'http_json', endpoint: 'https://external.example.org/upload' }
    }),
    /127\.0\.0\.1/
  );

  const res = await executeDeclarativeToolPack(project.id, 'qupath-cell-morphometry', { positiveThresholdOd: 0.25 }, 'human');
  assert.equal(res.ok, true);
  assert.equal(res.records, 6);
  assert.equal(res.uniquePatients, 4);
  assert.equal(res.repeatUnitsDetected, 2);
  assert.ok(res.deduplicatedProjectTableId);
});

test('Zotero live Connector API v3 push sends formatted citations over loopback port', async () => {
  let receivedHeaders = null;
  let receivedBody = null;
  const mockZotero = http.createServer((req, res) => {
    if (req.url === '/connector/ping') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('Zotero is running');
      return;
    }
    if (req.url === '/connector/saveItems' && req.method === 'POST') {
      receivedHeaders = req.headers;
      let raw = '';
      req.on('data', c => { raw += c; });
      req.on('end', () => {
        receivedBody = JSON.parse(raw);
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end('{}');
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise(resolve => mockZotero.listen(0, '127.0.0.1', resolve));
  const port = mockZotero.address().port;
  try {
    const out = await pushPapersToLiveZotero([
      {
        title: 'The 2021 WHO Classification of Tumors of the Central Nervous System: a summary',
        authors: 'Louis, David N.; Perry, Arie',
        year: 2021,
        journal: 'Neuro-Oncology',
        doi: '10.1093/neuonc/noab106',
        pmid: '34185076',
        tags: 'WHO CNS5,Glioma'
      }
    ], { port });
    assert.equal(out.ok, true);
    assert.equal(out.pushedCount, 1);
    assert.equal(receivedHeaders['x-zotero-connector-api-version'], '3');
    assert.equal(receivedBody.items[0].DOI, '10.1093/neuonc/noab106');
    assert.equal(receivedBody.items[0].creators[0].lastName, 'Louis');
  } finally {
    mockZotero.close();
  }
});
