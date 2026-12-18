import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-spark-codiscovery-'));
process.env.CLINSABER_DATA_DIR = tempDir;

const { createDataTable, importRows } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable, projectDataset } = await import('../server/projects.mjs');
const { cleanAndAuditDataset } = await import('../server/pipeline.mjs');
const { runAnalysis } = await import('../server/analysis.mjs');
const { createCheckpoint, resolveCheckpoint } = await import('../server/checkpoints.mjs');
const { listResearchSparks, dismissResearchSparkBanner } = await import('../server/sparks.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('Time-delayed Spark Catcher captures underpowered early hunches, ignores repeat-biopsy pseudo-replication, and auto-awakens when new patients accumulate', async () => {
  const fields = ['patient_id', 'specimen_id', 'group', 'age', 'notes', 'included'];

  // t0: Only 8 patients in hospital cohort (4 in A, 4 in B) -> noisy / underpowered (P > 0.05)
  const initialRows = [
    { patient_id: 'BENCH-PHI-SPARK-001', specimen_id: 'SP-01', group: 'A', age: 44, notes: 'PHI-SECRET-001; TMB=11.0 muts/Mb', included: true },
    { patient_id: 'BENCH-PHI-SPARK-002', specimen_id: 'SP-02', group: 'A', age: 51, notes: 'PHI-SECRET-002; TMB=15.5 muts/Mb', included: true },
    { patient_id: 'BENCH-PHI-SPARK-003', specimen_id: 'SP-03', group: 'A', age: 48, notes: 'PHI-SECRET-003; TMB=12.0 muts/Mb', included: true },
    { patient_id: 'BENCH-PHI-SPARK-004', specimen_id: 'SP-04', group: 'A', age: 39, notes: 'PHI-SECRET-004; TMB=16.8 muts/Mb', included: true },
    { patient_id: 'BENCH-PHI-SPARK-005', specimen_id: 'SP-05', group: 'B', age: 52, notes: 'PHI-SECRET-005; TMB=14.2 muts/Mb', included: true },
    { patient_id: 'BENCH-PHI-SPARK-006', specimen_id: 'SP-06', group: 'B', age: 46, notes: 'PHI-SECRET-006; TMB=18.5 muts/Mb', included: true },
    { patient_id: 'BENCH-PHI-SPARK-007', specimen_id: 'SP-07', group: 'B', age: 60, notes: 'PHI-SECRET-007; TMB=15.0 muts/Mb', included: true },
    { patient_id: 'BENCH-PHI-SPARK-008', specimen_id: 'SP-08', group: 'B', age: 41, notes: 'PHI-SECRET-008; TMB=19.2 muts/Mb', included: true }
  ];

  const proj = createProject({ name: 'Co-Discovery Spark Time-Capsule Study' });
  const rawTid = await createDataTable('Early Glioma Followup', fields, initialRows);
  const rootSrc = saveSource({
    name: 'Shared Hospital Glioma DB',
    tableId: rawTid,
    visibility: 'private',
    privacyMode: 'schema_only'
  });
  const linkedRaw = await linkTable(proj.id, { name: 'Early Cohort', sourceId: rootSrc.id });

  const cleaned = await cleanAndAuditDataset(proj.id, { tableId: linkedRaw.id, persistIntermediate: true, actor: 'ai' });
  const dedupRef = cleaned.precipitatedTables.find(t => t.role === 'patient_deduplicated') || cleaned.precipitatedTables[0];
  const dedupDs = await projectDataset(proj.id, dedupRef.projectTableId);
  const tmbCol = dedupDs.fields.find(f => /TMB/i.test(f.name))?.name;
  assert.ok(tmbCol, 'Extracted TMB column should exist');

  // Run early exploratory test at N = 8 (underpowered, P > 0.05)
  const earlyStat = await runAnalysis({
    projectId: proj.id,
    tableId: dedupRef.projectTableId,
    type: 'hypothesis_test',
    fieldX: tmbCol,
    groupField: 'group',
    name: '早期灰区亚组 TMB 探索'
  }, 'ai');

  assert.equal(earlyStat.n, 8);
  assert.ok(earlyStat.pValue >= 0.05, `Expected underpowered early P >= 0.05, got ${earlyStat.pValue}`);

  // 1. Verify silent dormant spark capture with zero PHI leakage
  let sparks = listResearchSparks(proj.id);
  assert.equal(sparks.length, 1);
  assert.equal(sparks[0].status, 'dormant_accumulating');
  assert.equal(sparks[0].baselineN, 8);
  assert.ok(!/BENCH-PHI-SPARK|PHI-SECRET/i.test(JSON.stringify(sparks[0])), 'Spark ledger must contain zero raw patient identifiers');

  // 2. t0.5: Add 12 REPEAT biopsy rows belonging to the SAME 8 patients (20 rows total, still 8 unique patients!)
  const repeatBiopsies = Array.from({ length: 12 }, (_, idx) => {
    const ptNum = String((idx % 8) + 1).padStart(3, '0');
    return {
      patient_id: `BENCH-PHI-SPARK-${ptNum}`,
      specimen_id: `SP-REP-${idx + 1}`,
      group: idx % 2 === 0 ? 'A' : 'B',
      age: 45,
      notes: `PHI-SECRET-REP-${idx}; TMB=${idx % 2 === 0 ? 9.5 : 24.5} muts/Mb`,
      included: true
    };
  });
  await importRows(repeatBiopsies, rawTid);

  sparks = listResearchSparks(proj.id);
  assert.equal(sparks[0].status, 'dormant_accumulating', 'Repeat biopsies of existing patients must NOT falsely awaken a dormant spark');
  assert.equal(sparks[0].currentN, 8);

  // 3. t1: Six months later, 16 NEW independent patients accumulate into the shared root database (N: 8 -> 24)
  const newPatients = [];
  for (let i = 9; i <= 24; i++) {
    const idStr = String(i).padStart(3, '0');
    const grp = i % 2 === 1 ? 'A' : 'B';
    const tmbVal = grp === 'A' ? 11.2 + (i % 4) * 0.6 : 19.4 + (i % 4) * 0.7;
    newPatients.push({
      patient_id: `BENCH-PHI-SPARK-${idStr}`,
      specimen_id: `SP-NEW-${idStr}`,
      group: grp,
      age: 40 + (i % 20),
      notes: `PHI-SECRET-${idStr}; TMB=${tmbVal} muts/Mb`,
      included: true
    });
  }
  await importRows(newPatients, rawTid);

  sparks = listResearchSparks(proj.id);
  assert.equal(sparks[0].status, 'awakened_resonated', 'Spark should automatically awaken once independent patient N crosses threshold and P < 0.05');
  assert.equal(sparks[0].baselineN, 8);
  assert.equal(sparks[0].currentN, 24);
  assert.ok(sparks[0].currentP < 0.05, `Expected awakened P < 0.05, got ${sparks[0].currentP}`);
  assert.match(sparks[0].awakeningNotice, /8 例增至 24 例/);
  assert.match(sparks[0].awakeningNoticeEn, /grew from 8 to 24/);
  assert.ok(!/BENCH-PHI-SPARK|PHI-SECRET/i.test(JSON.stringify(sparks[0])), 'Awakened spark notice must contain zero raw PHI');

  // Dismissing the chat banner keeps the spark in the permanent ledger
  const dismissed = dismissResearchSparkBanner(proj.id, sparks[0].id);
  assert.equal(dismissed.dismissedBanner, true);

  // 4. Rejecting a Co-Pilot checkpoint with a Why-Not clinical rationale passively anchors a Why-Not spark
  const cp = createCheckpoint({
    projectId: proj.id,
    toolName: 'cohort_update',
    args: {},
    title: '剔除甲基化灰区样本',
    summary: '拟排除校准分 0.50-0.89 病例'
  });
  await resolveCheckpoint(proj.id, cp.checkpointId, {
    decision: 'reject',
    reason: '临床观察发现灰区年轻患者早期复发比例偏高，应保留作为独立探索亚组追踪'
  }, async () => ({}));

  sparks = listResearchSparks(proj.id);
  assert.equal(sparks.length, 2);
  assert.ok(sparks.some(s => s.origin === 'why_not_override' && s.status === 'anchored_rationale'));
});
