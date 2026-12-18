import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-multimodal-test-'));
process.env.CLINSABER_DATA_DIR = tempDir;

const { createDataTable } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable, projectDataset, summarizeDatasetPrivacy } = await import('../server/projects.mjs');
const { cleanAndAuditDataset, extractMultimodalClinicalFeatures } = await import('../server/pipeline.mjs');
const { listRulePacks, verifyProjectTable } = await import('../server/verifier.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('multi-specialty rule packs auto-detect Cardiology (Echo + Notes + CYP2C19) and Critical Care (Chest CT + Sepsis-3 + mNGS) cohorts', async () => {
  const packs = listRulePacks();
  assert.ok(packs.some(p => p.id === 'cardiology-hf-echo-pgx'));
  assert.ok(packs.some(p => p.id === 'critical-care-sepsis-organ'));
  assert.ok(packs.some(p => p.id === 'neuro-oncology-cns5'));
  assert.ok(packs.some(p => p.id === 'oncology-recist-biomarker'));

  // 1. Cardiology multimodal cohort
  const cardioProj = createProject({ name: 'Cardiology Multimodal Test' });
  const cardioTid = await createDataTable('Cardiology HF & PCI', [
    'patient_id', 'echo_lvef_pct', 'hf_phenotype', 'serum_potassium_mmol',
    'mra_prescribed', 'cyp2c19_genotype', 'cyp2c19_metabolizer', 'antiplatelet_agent'
  ], [
    { patient_id: 'C-01', echo_lvef_pct: 32, hf_phenotype: 'HFpEF', serum_potassium_mmol: 4.4, mra_prescribed: 'Yes', cyp2c19_genotype: '*1/*1', cyp2c19_metabolizer: 'Normal', antiplatelet_agent: 'Ticagrelor' },
    { patient_id: 'C-02', echo_lvef_pct: 36, hf_phenotype: 'HFrEF', serum_potassium_mmol: 4.5, mra_prescribed: 'Yes', cyp2c19_genotype: '*2/*2', cyp2c19_metabolizer: 'Poor', antiplatelet_agent: 'Clopidogrel' },
    { patient_id: 'C-03', echo_lvef_pct: 45, hf_phenotype: 'HFmrEF', serum_potassium_mmol: 4.3, mra_prescribed: 'No', cyp2c19_genotype: '*1/*2', cyp2c19_metabolizer: 'Intermediate', antiplatelet_agent: 'Ticagrelor' },
    { patient_id: 'C-04', echo_lvef_pct: '', hf_phenotype: 'HFrEF', serum_potassium_mmol: 4.2, mra_prescribed: 'No', cyp2c19_genotype: '*1/*1', cyp2c19_metabolizer: 'Normal', antiplatelet_agent: 'Ticagrelor' },
    { patient_id: 'C-05', echo_lvef_pct: 35, hf_phenotype: 'HFrEF', serum_potassium_mmol: 4.4, mra_prescribed: 'Yes', cyp2c19_genotype: '*1/*1', cyp2c19_metabolizer: 'Normal', antiplatelet_agent: 'Ticagrelor' }
  ]);
  const cardioSrc = saveSource({ name: 'Cardio Source', tableId: cardioTid, visibility: 'private', privacyMode: 'schema_only' });
  const cardioTbl = await linkTable(cardioProj.id, { name: 'Cardio Table', sourceId: cardioSrc.id });
  const cardioAudit = await verifyProjectTable(cardioProj.id, { tableId: cardioTbl.id, packId: 'auto' });

  assert.deepEqual(cardioAudit.activePacks.map(p => p.id), ['cardiology-hf-echo-pgx']);
  assert.equal(cardioAudit.summary.conflicts, 2);
  assert.equal(cardioAudit.summary.borderlineQc, 1);
  assert.equal(cardioAudit.summary.incomplete, 1);
  assert.equal(cardioAudit.summary.consistent, 1);

  // 2. Critical Care Sepsis-3 + Chest CT + mNGS cohort
  const icuProj = createProject({ name: 'ICU Sepsis Multimodal Test' });
  const icuTid = await createDataTable('ICU Sepsis & ARDS', [
    'patient_id', 'sofa_delta', 'serum_lactate_mmol', 'vasopressor_used', 'sepsis_diagnosis',
    'chest_ct_infiltrate', 'pao2_fio2_mmhg', 'ards_recorded', 'mngs_resistance_gene', 'empirical_antibiotic'
  ], [
    { patient_id: 'I-01', sofa_delta: 6, serum_lactate_mmol: 4.6, vasopressor_used: 'Yes', sepsis_diagnosis: 'Uncomplicated Infection', chest_ct_infiltrate: 'Focal', pao2_fio2_mmhg: 280, ards_recorded: 'No', mngs_resistance_gene: 'None', empirical_antibiotic: 'Meropenem' },
    { patient_id: 'I-02', sofa_delta: 7, serum_lactate_mmol: 1.8, vasopressor_used: 'No', sepsis_diagnosis: 'Sepsis', chest_ct_infiltrate: 'Bilateral', pao2_fio2_mmhg: 150, ards_recorded: 'No', mngs_resistance_gene: 'None', empirical_antibiotic: 'Meropenem' },
    { patient_id: 'I-03', sofa_delta: 5, serum_lactate_mmol: 1.9, vasopressor_used: 'No', sepsis_diagnosis: 'Sepsis', chest_ct_infiltrate: 'Focal', pao2_fio2_mmhg: 290, ards_recorded: 'No', mngs_resistance_gene: 'blaKPC', empirical_antibiotic: 'Meropenem' },
    { patient_id: 'I-04', sofa_delta: 4, serum_lactate_mmol: 1.5, vasopressor_used: 'No', sepsis_diagnosis: 'Sepsis', chest_ct_infiltrate: 'Focal', pao2_fio2_mmhg: 310, ards_recorded: 'No', mngs_resistance_gene: 'None', empirical_antibiotic: 'Ceftazidime-Avibactam' }
  ]);
  const icuSrc = saveSource({ name: 'ICU Source', tableId: icuTid, visibility: 'private', privacyMode: 'schema_only' });
  const icuTbl = await linkTable(icuProj.id, { name: 'ICU Table', sourceId: icuSrc.id });
  const icuAudit = await verifyProjectTable(icuProj.id, { tableId: icuTbl.id, packId: 'auto' });

  assert.deepEqual(icuAudit.activePacks.map(p => p.id), ['critical-care-sepsis-organ']);
  assert.equal(icuAudit.summary.conflicts, 3);
  assert.equal(icuAudit.summary.consistent, 1);
});

test('multimodal clinical text extractor parses Imaging (LVEF, SLD, P/F), EHR Notes (eGFR, SOFA, Lactate), and Genomics (CYP2C19, AMR) under schema_only privacy', async () => {
  const parsed = extractMultimodalClinicalFeatures(
    '超声射血分数 LVEF: 38%；增强CT靶病灶总径 SLD=26 mm；氧合指数 PaO2/FiO2=185；肾小球滤过率 eGFR=48 mL/min，SOFA评分: 6，血乳酸=3.4 mmol/L；CYP2C19 *2/*3，痰mNGS检出 blaKPC。'
  );
  assert.equal(parsed.lvefPct, 38);
  assert.equal(parsed.lesionSldMm, 26);
  assert.equal(parsed.pao2Fio2, 185);
  assert.equal(parsed.egfr, 48);
  assert.equal(parsed.sofaScore, 6);
  assert.equal(parsed.lactateMmol, 3.4);
  assert.equal(parsed.cyp2c19Genotype, '*2/*3');
  assert.equal(parsed.resistanceGene, 'blaKPC');

  const proj = createProject({ name: 'Multimodal Rollup Test' });
  const tid = await createDataTable('Multimodal Visits', ['patient_id', 'visit', 'clinical_summary'], [
    { patient_id: 'SECRET-PT-01', visit: 'V1', clinical_summary: '患者张三；心脏超声 LVEF: 37%，eGFR=52，SOFA: 4，血乳酸=2.1 mmol/L，CYP2C19 *2/*2。' },
    { patient_id: 'SECRET-PT-01', visit: 'V2', clinical_summary: '患者张三复诊；心脏超声 LVEF: 41%，eGFR=55，SOFA: 3，血乳酸=1.7 mmol/L，CYP2C19 *2/*2。' },
    { patient_id: 'SECRET-PT-02', visit: 'V1', clinical_summary: '患者李四；心脏超声 LVEF: 56%，eGFR=78，SOFA: 1，血乳酸=1.2 mmol/L，CYP2C19 *1/*1。' }
  ]);
  const src = saveSource({ name: 'Private Multimodal', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'Visits', sourceId: src.id });

  const safePayload = JSON.stringify(summarizeDatasetPrivacy(await projectDataset(proj.id, tbl.id)));
  assert.ok(!safePayload.includes('SECRET-PT-01') && !safePayload.includes('张三'));

  const cleaned = await cleanAndAuditDataset(proj.id, { tableId: tbl.id, persistIntermediate: true, actor: 'test' });
  const rollupRef = cleaned.precipitatedTables.find(t => t.role === 'patient_deduplicated');
  const rollupDs = await projectDataset(proj.id, rollupRef.projectTableId);
  assert.equal(rollupDs.rows.length, 2);
  assert.equal(rollupDs.rows[0]['LVEF_提取_pct'], 41);
  assert.equal(rollupDs.rows[0]['CYP2C19_提取基因型'], '*2/*2');
});
