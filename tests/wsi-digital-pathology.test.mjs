import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-wsi-test-'));
process.env.CLINSABER_DATA_DIR = tempDir;

const { createProject } = await import('../server/projects.mjs');
const { cleanAndAuditDataset, extractMultimodalClinicalFeatures } = await import('../server/pipeline.mjs');
const { runAnalysis } = await import('../server/analysis.mjs');
const { callTool } = await import('../server/tools.mjs');
const { precipitateWsiCohortToProject } = await import('../server/wsi-bridge.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

// Minimal valid 1x1 RGB JPEG helper + POSIX 512-byte uncompressed TAR builder for portable CI testing
const TINY_TISSUE_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);

function buildPosixTarHeader(name, size) {
  const buf = Buffer.alloc(512, 0);
  Buffer.from(name, 'utf8').copy(buf, 0, 0, 100);
  Buffer.from('0000644\0', 'ascii').copy(buf, 100);
  Buffer.from('0000000\0', 'ascii').copy(buf, 108);
  Buffer.from('0000000\0', 'ascii').copy(buf, 116);
  Buffer.from(size.toString(8).padStart(11, '0') + '\0', 'ascii').copy(buf, 124);
  Buffer.from(Math.floor(Date.now() / 1000).toString(8).padStart(11, '0') + '\0', 'ascii').copy(buf, 136);
  Buffer.from('        ', 'ascii').copy(buf, 148);
  buf[156] = '0'.charCodeAt(0);
  Buffer.from('ustar\0', 'ascii').copy(buf, 257);
  Buffer.from('00', 'ascii').copy(buf, 263);
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += buf[i];
  Buffer.from(sum.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(buf, 148);
  return buf;
}

function writeSyntheticWsiTar(filePath, { cols = 18, rows = 14, mpp = 0.25 } = {}) {
  const chunks = [];
  const addMember = (name, payloadBuf) => {
    chunks.push(buildPosixTarHeader(name, payloadBuf.length));
    chunks.push(payloadBuf);
    const rem = payloadBuf.length % 512;
    if (rem > 0) chunks.push(Buffer.alloc(512 - rem, 0));
  };
  const metaBuf = Buffer.from(JSON.stringify({ PerImgW: 2432, PerImgH: 1824, MPP: mpp, Objective: 40 }), 'utf8');
  addMember('40/00_NM/zjscaninf.json', metaBuf);
  // Sparse boundary tiles establish exact Level-0 pyramid grid dimensions + top level tile
  addMember('40/00_NM/0/R0_C0_tile.jpg', TINY_TISSUE_JPEG);
  addMember(`40/00_NM/0/R${rows - 1}_C${cols - 1}_tile.jpg`, TINY_TISSUE_JPEG);
  addMember('40/00_NM/4/R0_C0_tile.jpg', TINY_TISSUE_JPEG);
  chunks.push(Buffer.alloc(1024, 0));
  writeFileSync(filePath, Buffer.concat(chunks));
}

test('Digital Pathology WSI bridge extracts gigapixel TAR pyramids locally, pseudonymizes under schema_only, and intercepts multi-stain slide pseudo-replication', async () => {
  // 1. Verify 4th-modality narrative parser (Ki-67%, WSI Gigapixels, Hematoxylin OD)
  const parsed = extractMultimodalClinicalFeatures('数字病理阅片：Ki-67 指数: 35%，全切片尺寸: 1.84 GPx，hematoxylin_OD=0.42。');
  assert.equal(parsed.ki67Pct, 35);
  assert.equal(parsed.wsiGigapixels, 1.84);
  assert.equal(parsed.wsiHematoxylinOd, 0.42);

  // 2. Build 6 multi-stain WSI TAR slides belonging to only 4 unique patients (2 patients have paired HE + KI67 slides!)
  const wsiDir = path.join(tempDir, 'wsi-folder');
  mkdirSync(wsiDir, { recursive: true });
  const specs = [
    { name: 'WN99-00101_HE.tar', cols: 20, rows: 15 },
    { name: 'WN99-00101_KI67.tar', cols: 19, rows: 15 },
    { name: 'WN99-00102_HE.tar', cols: 22, rows: 16 },
    { name: 'WN99-00102_GFAP.tar', cols: 21, rows: 16 },
    { name: 'WN99-00103_HE.tar', cols: 16, rows: 12 },
    { name: 'WN99-00104_HE.tar', cols: 24, rows: 18 }
  ];
  for (const s of specs) {
    writeSyntheticWsiTar(path.join(wsiDir, s.name), { cols: s.cols, rows: s.rows });
  }

  const proj = createProject({ name: 'WSI Multi-Stain Pseudorep Audit' });
  const imported = await precipitateWsiCohortToProject(proj.id, {
    mode: 'directory',
    directoryPath: wsiDir,
    limit: 20
  }, 'human');

  assert.equal(imported.slideRecords, 6);
  assert.equal(imported.uniquePatients, 4);
  assert.equal(imported.repeatSlidesDetected, 2);
  assert.equal(imported.privacyMode, 'schema_only');

  // Verify raw accession IDs ("WN99-00101") never leak through schema_only `data_read`
  const modelView = await callTool('data_read', { table_id: imported.projectTableId }, proj.id);
  assert.equal(modelView.rows.length, 0);
  assert.ok(!/WN99-00101/i.test(JSON.stringify(modelView)));

  // Verify pre-inference pseudo-replication gate blocks naive slide-level testing (6 slides vs 4 unique patients!)
  await assert.rejects(
    () => runAnalysis({
      projectId: proj.id,
      tableId: imported.projectTableId,
      type: 'hypothesis_test',
      fieldX: 'wsi_gigapixels',
      groupField: 'stain_modality'
    }),
    /独立患者单元|重复标本/
  );

  // Deduplicate 6 multi-stain WSI slides -> 4 unique patients
  const cleaned = await cleanAndAuditDataset(proj.id, {
    tableId: imported.projectTableId,
    persistIntermediate: true,
    actor: 'ai'
  });
  const dedup = cleaned.precipitatedTables.find(t => t.role === 'patient_deduplicated');
  assert.ok(dedup, 'Should precipitate deduplicated patient-level WSI table');
  assert.equal(dedup.rowCount, 4);
});
