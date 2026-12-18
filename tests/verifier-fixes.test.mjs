import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// Isolated data dir: importing the verifier imports the store (which opens/creates the SQLite file).
const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-verifier-fixes-'));
process.env.CLINSABER_DATA_DIR = tempDir;

const verifier = await import('../server/verifier.mjs');
const {
  parseBoolish, toNum, parseTmbValue, gradeLevel,
  normalizeIdh, normalizeCodel, normalizeCdkn2a,
  selectActiveRulePacks, listRulePacks, verifyPatientRow
} = verifier;

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

const fieldsOf = names => names.map((name, i) => ({ id: i + 1, name }));
const run = (row, names, options = { packId: 'auto' }) => verifyPatientRow(row, fieldsOf(names), options);
const checkOn = (report, domainPart) => (report.checks || []).find(c => String(c.domain).includes(domainPart));

test('parseBoolish/toNum read Chinese and English flags without coercing unknowns to true', () => {
  for (const v of ['是', '有', '阳性', 'yes', 'Y', 'true', 'TRUE', '1', 1, true, 'mutant', 'Mutant', '检出']) {
    assert.equal(parseBoolish(v), true, `expected truthy for ${JSON.stringify(v)}`);
  }
  for (const v of ['否', '无', '阴性', 'no', 'N', 'false', 'FALSE', '0', 0, false, 'wildtype', '未见', '未检出']) {
    assert.equal(parseBoolish(v), false, `expected falsy for ${JSON.stringify(v)}`);
  }
  for (const v of ['', '   ', null, undefined, 'NA', '未测', 'unknown', 'pending', '3', 3]) {
    assert.equal(parseBoolish(v), null, `expected unknown for ${JSON.stringify(v)}`);
  }

  assert.equal(toNum(''), NaN, "empty string must not read as 0");
  assert.equal(toNum('   '), NaN);
  assert.equal(toNum('未测'), NaN);
  assert.equal(toNum(0), 0);
  assert.equal(toNum('38%'), 38);
  assert.equal(toNum('5.8 mmol/L'), 5.8);
  assert.equal(toNum('≥10'), 10);
  assert.equal(toNum('2026-01-01'), NaN, 'a date is not a scalar metric');
});

test('normalisers map clinical labels and refuse to guess', () => {
  assert.equal(normalizeIdh('IDH-mutant'), 'mutant');
  assert.equal(normalizeIdh('IDH1 R132H 突变'), 'mutant');
  assert.equal(normalizeIdh('IDH-wildtype'), 'wildtype');
  assert.equal(normalizeIdh('野生型'), 'wildtype');
  assert.equal(normalizeIdh('待复核'), null);
  assert.equal(normalizeIdh(''), null);

  assert.equal(normalizeCodel('Codel'), 'codel');
  assert.equal(normalizeCodel('1p/19q 共缺失'), 'codel');
  assert.equal(normalizeCodel('Non-codel'), 'non-codel');
  assert.equal(normalizeCodel('非共缺失'), 'non-codel');
  assert.equal(normalizeCodel(''), null);

  assert.equal(normalizeCdkn2a('HomDel'), 'homdel');
  assert.equal(normalizeCdkn2a('Intact'), 'intact');
  assert.equal(normalizeCdkn2a('Heterozygous loss'), 'intact', 'heterozygous loss is not a homozygous deletion');
  assert.equal(normalizeCdkn2a(''), null);

  assert.equal(gradeLevel({ who_grade: 'WHO 4级' }), 4);
  assert.equal(gradeLevel({ who_grade: 'grade IV' }), 4);
  assert.equal(gradeLevel({ who_grade: '四级' }), 4);
  assert.equal(gradeLevel({ who_grade: 'WHO 3级' }), 3);
  assert.equal(Number.isNaN(gradeLevel({ who_grade: '' })), true);
});

test('TMB is read from the number adjacent to mut/Mb, never from an unrelated number', () => {
  // 'POLE p.P286R, 22 muts/Mb' used to yield 286 because the first number in the text won.
  assert.equal(parseTmbValue('', 'POLE p.P286R, 22 muts/Mb'), 22);
  assert.equal(parseTmbValue('', 'POLE p.P286H 21.6%; 262.7个突变/Mb; MSI-H'), 262.7);
  assert.equal(parseTmbValue('', 'POLE p.P286R'), null, 'a hotspot without TMB must not invent a value');
  assert.equal(parseTmbValue(262.7, ''), 262.7, 'structured TMB column wins');
  assert.equal(parseTmbValue('', 'TMB=45.2'), 45.2);
});

test('RANO pseudoprogression uses time since radiotherapy when available and flags the follow-up proxy', () => {
  const names = ['idh_status', 'codel_1p19q', 'cdkn2a_del', 'who_grade', 'followup_status', 'last_visit', 'months', 'event', 'months_since_rt'];
  const base = {
    idh_status: 'IDH-mutant', codel_1p19q: 'Non-codel', cdkn2a_del: 'Intact', who_grade: 'WHO 2级',
    followup_status: '已完成', last_visit: '2026-01-01', months: 2.5, event: '是'
  };

  const proxy = run(base, names);
  const proxyCheck = checkOn(proxy, 'RANO');
  assert.equal(proxyCheck.state, 'INDETERMINATE_QC');
  assert.match(proxyCheck.detail, /proxy/, 'baseline behaviour must be labelled as a proxy');

  const real = run({ ...base, months: 9, months_since_rt: 2 }, names);
  const realCheck = checkOn(real, 'RANO');
  assert.equal(realCheck.state, 'INDETERMINATE_QC');
  assert.match(realCheck.detail, /距放疗结束仅 2 个月/);
  assert.doesNotMatch(realCheck.detail, /proxy/);

  const outside = run({ ...base, months: 2.5, months_since_rt: 8 }, names);
  assert.equal(checkOn(outside, 'RANO'), undefined, 'events outside the window need no pseudoprogression QC');
});

test('CNV flags: unknown is "not tested", not silently "no amplification"', () => {
  const names = ['calibrated_score', 'methylation_class', 'egfr_amp', 'chr7_gain_chr10_loss'];
  const negated = run({ id: 1, calibrated_score: 0.95, methylation_class: 'MC_GBM_RTK_II', egfr_amp: '否', chr7_gain_chr10_loss: 'FALSE' }, names);
  assert.equal(checkOn(negated, 'CNV').state, 'INDETERMINATE_QC', "'否'/'FALSE' are negatives, not positives");

  const positive = run({ id: 2, calibrated_score: 0.95, methylation_class: 'MC_GBM_RTK_II', egfr_amp: '阳性', chr7_gain_chr10_loss: '否' }, names);
  assert.equal(checkOn(positive, 'CNV').state, 'SUPPORTED');

  const blank = run({ id: 3, calibrated_score: 0.95, methylation_class: 'MC_GBM_RTK_II', egfr_amp: '', chr7_gain_chr10_loss: '' }, names);
  assert.equal(checkOn(blank, 'CNV').state, 'UNKNOWN_NOT_TESTED');
  assert.equal(checkOn(blank, 'CNV').detail.includes('无法完成 CNV 正交印证'), true);
});

test('RECIST progression is measured against the nadir when a nadir column exists', () => {
  const withNadir = ['baseline_sld_mm', 'followup_sld_mm', 'recist_response', 'nadir_sld_mm'];
  // 40 -> 20 (nadir) -> 26: -35% vs baseline (a PR by baseline alone) but +30%/+6 mm vs nadir = PD.
  const regrowth = run({ id: 1, baseline_sld_mm: 40, nadir_sld_mm: 20, followup_sld_mm: 26, recist_response: 'SD' }, withNadir);
  const regrowthCheck = checkOn(regrowth, 'RECIST');
  assert.equal(regrowthCheck.state, 'CONFLICTING_EVIDENCE');
  assert.match(regrowthCheck.detail, /nadir=20/);

  const baselineOnly = ['baseline_sld_mm', 'followup_sld_mm', 'recist_response'];
  const trap = run({ id: 2, baseline_sld_mm: 12, followup_sld_mm: 15, recist_response: 'PD' }, baselineOnly);
  const trapCheck = checkOn(trap, 'RECIST');
  assert.equal(trapCheck.state, 'CONFLICTING_EVIDENCE');
  assert.match(trapCheck.detail, /未使用 nadir/, 'baseline-only comparisons must say so');
});

test('a row with no runnable check is INCOMPLETE_EVIDENCE, never VERIFIED_CONSISTENT', () => {
  const report = run({ id: 1, os_months: 12, os_event: true, smoking: 'yes' }, ['os_months', 'os_event', 'smoking']);
  assert.deepEqual(report.activePacks, []);
  assert.equal(report.noApplicablePack, true);
  assert.equal(report.overall, 'INCOMPLETE_EVIDENCE');
  assert.equal(report.checksRun, 0);
  assert.equal(report.checks[0].state, 'UNKNOWN_NOT_TESTED');
  assert.match(report.checks[0].detail, /未匹配任何临床证据规则包/);

  // The neuro-oncology pack is no longer applied to a table that has no CNS-specific column.
  assert.deepEqual(selectActiveRulePacks(fieldsOf(['followup_status', 'last_visit', 'lesion_size_mm']), 'auto'), []);
});

test('blank 1p/19q and unreadable IDH labels are "not tested", not supporting evidence', () => {
  const names = ['idh_status', 'codel_1p19q', 'who_cns5_diagnosis'];
  const blankCodel = run({ id: 1, idh_status: 'IDH-mutant', codel_1p19q: '' }, names);
  assert.equal(blankCodel.overall, 'INCOMPLETE_EVIDENCE');
  assert.equal(checkOn(blankCodel, '1p/19q').state, 'UNKNOWN_NOT_TESTED');

  const blankDiag = run({ id: 2, idh_status: 'IDH-mutant', codel_1p19q: 'Codel', who_cns5_diagnosis: '' }, names);
  assert.equal(blankDiag.overall, 'INCOMPLETE_EVIDENCE');
  assert.equal(checkOn(blankDiag, '整合诊断').state, 'UNKNOWN_NOT_TESTED');

  const unknownIdh = run({ id: 3, idh_status: '待复核' }, names);
  assert.equal(unknownIdh.overall, 'INCOMPLETE_EVIDENCE');
  assert.equal(checkOn(unknownIdh, '分子分型核心项').state, 'UNKNOWN_NOT_TESTED');
});

test('cardiology SUPPORTED claims about CYP2C19 require the PGx fields to exist', () => {
  const cardioFields = ['echo_lvef_pct', 'hf_phenotype', 'serum_potassium_mmol', 'mra_prescribed'];
  const pgxFields = [...cardioFields, 'cyp2c19_genotype', 'cyp2c19_metabolizer', 'antiplatelet_agent'];

  const withoutPgx = run({ id: 1, echo_lvef_pct: 35, hf_phenotype: 'HFrEF', serum_potassium_mmol: 4.4, mra_prescribed: 'Yes' }, cardioFields);
  assert.equal(withoutPgx.activePacks.includes('cardiology-hf-echo-pgx'), true);
  assert.equal(withoutPgx.checks.some(c => /CYP2C19/i.test(c.domain) && c.state === 'SUPPORTED'), false);
  assert.equal(withoutPgx.checks.some(c => /HFrEF/.test(c.domain) && c.state === 'SUPPORTED'), true);
  assert.equal(withoutPgx.overall, 'VERIFIED_CONSISTENT');

  const concordant = run({ id: 2, echo_lvef_pct: 35, hf_phenotype: 'HFrEF', serum_potassium_mmol: 4.4, mra_prescribed: 'Yes', cyp2c19_genotype: '*1/*1', cyp2c19_metabolizer: 'Normal', antiplatelet_agent: 'Ticagrelor' }, pgxFields);
  const concordantPgx = concordant.checks.find(c => /CYP2C19/i.test(c.domain));
  assert.equal(concordantPgx.state, 'SUPPORTED');

  const mismatch = run({ id: 3, echo_lvef_pct: 35, hf_phenotype: 'HFrEF', serum_potassium_mmol: 4.4, mra_prescribed: 'Yes', cyp2c19_genotype: '*2/*2', cyp2c19_metabolizer: 'Poor', antiplatelet_agent: 'Clopidogrel' }, pgxFields);
  assert.equal(mismatch.overall, 'CONFLICT_REQUIRES_REVIEW');
  assert.equal(mismatch.checks.some(c => /CYP2C19/i.test(c.domain) && c.state === 'SUPPORTED'), false, 'a poor metabolizer on clopidogrel must not also be emitted as concordant');
});

test('critical-care SUPPORTED claim about pathogen-guided therapy requires the mNGS/antibiotic fields', () => {
  const perfusionOnly = ['serum_lactate_mmol', 'pao2_fio2_mmhg'];
  const full = [...perfusionOnly, 'mngs_resistance_gene', 'empirical_antibiotic'];

  const withoutPathogen = run({ id: 1, serum_lactate_mmol: 1.5, pao2_fio2_mmhg: 300 }, perfusionOnly);
  assert.equal(withoutPathogen.checks.some(c => /病原分子结果/.test(c.domain)), false);
  assert.equal(withoutPathogen.overall, 'VERIFIED_CONSISTENT');

  const targeted = run({ id: 2, serum_lactate_mmol: 1.5, pao2_fio2_mmhg: 300, mngs_resistance_gene: 'blaKPC', empirical_antibiotic: 'Ceftazidime-Avibactam' }, full);
  assert.equal(checkOn(targeted, '病原分子结果').state, 'SUPPORTED');

  const meropenem = run({ id: 3, serum_lactate_mmol: 1.5, pao2_fio2_mmhg: 300, mngs_resistance_gene: 'blaKPC', empirical_antibiotic: 'Meropenem' }, full);
  assert.equal(meropenem.overall, 'CONFLICT_REQUIRES_REVIEW');
  assert.equal(meropenem.checks.some(c => /病原分子结果/.test(c.domain) && c.state === 'SUPPORTED'), false);
});

test('exploratory tier is visible in the detail text and counted per row', () => {
  const report = run({ id: 1, calibrated_score: 0.74, methylation_class: 'MC_A_IDH' }, ['calibrated_score', 'methylation_class']);
  const borderline = report.checks.find(c => /甲基化灰区/.test(c.domain));
  assert.equal(borderline.evidenceTier, 'exploratory');
  assert.equal(borderline.packId, 'neuro-oncology-cns5');
  assert.match(borderline.detail, /^\[exploratory\]/);
  assert.equal(report.tierSummary.exploratory, 1);
  assert.equal(report.tierSummary.in_use, 0);
  assert.equal(report.overall, 'QC_BORDERLINE', 'tier must not change the verdict ladder');
});

test('rule-pack loading is cached and safe against caller mutation', () => {
  const first = listRulePacks();
  const second = listRulePacks();
  assert.deepEqual(first.map(p => p.id), second.map(p => p.id));
  assert.equal(first.some(p => p.id === 'neuro-oncology-cns5'), true);
  if (first.length) {
    first[0].name = 'MUTATED-BY-CALLER';
    assert.notEqual(listRulePacks().find(p => p.id === first[0].id).name, 'MUTATED-BY-CALLER');
  }
});
