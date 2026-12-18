import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-v3-test-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999'; // Force offline mode to prove zero-Docker SQLite engine

const store = await import('../server/store.mjs');
const { createDataTable, readData, updateRow, addRow } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable } = await import('../server/projects.mjs');
const { verifyPatientRow, verifyProjectTable } = await import('../server/verifier.mjs');
const { runSkill, saveSkill, listSkills } = await import('../server/skills.mjs');
const { normalizeAndValidatePublicUrl, clipPageToDocument } = await import('../server/browser.mjs');
const { searchPubMed } = await import('../server/domain.mjs');

test('literature searches mark real Crossref metadata as the source after upstream transport failure', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'eutils.ncbi.nlm.nih.gov') throw new TypeError('fetch failed');
    assert.equal(url.hostname, 'api.crossref.org');
    assert.match(url.searchParams.get('query.bibliographic'), /glioma/);
    return Response.json({ message: { items: [{
      title: ['Journal record'], DOI: '10.1234/record', author: [{ given: 'A', family: 'Author' }],
      issued: { 'date-parts': [[2020]] }, 'container-title': ['Test Journal'],
      abstract: '<jats:p>Structured abstract.</jats:p>'
    }] } });
  });
  const [paper] = await searchPubMed('glioma[tiab]');
  assert.equal(paper.source, 'crossref');
  assert.equal(paper.url, 'https://doi.org/10.1234/record');
  assert.equal(paper.abstract, 'Structured abstract.');
  assert.equal(fetch.mock.callCount(), 2);
});

test('zero-Docker SQLite fallback engine supports full CRUD and CSV table creation when Baserow is offline', async () => {
  const defaultData = await readData();
  assert.equal(defaultData.engine, 'sqlite-local');
  assert.equal(defaultData.count, 100);

  const edited = await updateRow(1, { age: 51 }, { expectedVersion: defaultData.version });
  assert.equal(edited.row.age, 51);
  await assert.rejects(() => updateRow(1, { age: 60 }, { expectedVersion: defaultData.version }), e => e.status === 409);

  const newTableId = await createDataTable(
    '离线神经肿瘤测试表',
    ['case_id', 'age', 'idh_status', 'codel_1p19q', 'cdkn2a_del', 'who_grade', 'os_months', 'os_event'],
    [
      { case_id: 'C1', age: 38, idh_status: 'IDH-mutant', codel_1p19q: 'Non-codel', cdkn2a_del: 'HomDel', who_grade: 'WHO 3级', os_months: 18.5, os_event: true },
      { case_id: 'C2', age: 44, idh_status: 'IDH-mutant', codel_1p19q: 'Non-codel', cdkn2a_del: 'Intact', who_grade: 'WHO 2级', os_months: 46.0, os_event: false },
      { case_id: 'C3', age: 61, idh_status: 'IDH-wildtype', codel_1p19q: 'Non-codel', cdkn2a_del: 'HomDel', who_grade: 'WHO 4级', os_months: 11.2, os_event: true },
      { case_id: 'C4', age: 55, idh_status: 'IDH-wildtype', codel_1p19q: 'Non-codel', cdkn2a_del: 'Intact', who_grade: 'WHO 4级', os_months: 15.8, os_event: true },
      { case_id: 'C5', age: 35, idh_status: 'IDH-mutant', codel_1p19q: 'Codel', cdkn2a_del: 'Intact', who_grade: 'WHO 2级', os_months: 68.0, os_event: false },
      { case_id: 'C6', age: 49, idh_status: 'IDH-mutant', codel_1p19q: 'Non-codel', cdkn2a_del: 'HomDel', who_grade: 'WHO 4级', os_months: 22.0, os_event: true }
    ]
  );
  await addRow({ case_id: 'C7', age: 63, idh_status: 'IDH-wildtype', codel_1p19q: 'Non-codel', cdkn2a_del: 'Intact', who_grade: 'WHO 4级', os_months: 9.4, os_event: true }, 'human', newTableId);
  const customData = await readData(newTableId);
  assert.equal(customData.count, 7);

  // Verify NeuroEviPath explicit evidence verifier catches C1's CDKN2A/B HomDel vs WHO Grade 3 conflict!
  const c1Report = verifyPatientRow(customData.rows[0], customData.fields);
  assert.equal(c1Report.overall, 'CONFLICT_REQUIRES_REVIEW');
  assert.ok(c1Report.checks.some(c => c.state === 'CONFLICTING_EVIDENCE' && c.detail.includes('CDKN2A/B')));

  // Wire into a project and run SCI 3-piece package Skill (CONSORT + SCI Table 1 + Multivariable Cox Forest Plot)
  const proj = createProject({ name: '离线全闭环验证项目' });
  const src = saveSource({ name: '神经肿瘤离线源', tableId: newTableId, visibility: 'private', readOnly: false });
  const pTable = await linkTable(proj.id, { name: '分子分层表', sourceId: src.id, filter: { group: 'all', minAge: 36, includedOnly: false, rules: [] } });

  const tableAudit = await verifyProjectTable(proj.id, { tableId: pTable.id });
  assert.equal(tableAudit.summary.conflicts, 1);

  const sciOut = await runSkill(proj.id, 'builtin:sci-cohort-package', { tableId: pTable.id }, 'human');
  assert.equal(sciOut.analysisIds.length, 3);
  for (const aid of sciOut.analysisIds) {
    const a = store.get('analysis', aid);
    assert.equal(a.status, 'complete');
    assert.ok(existsSync(path.join(store.dataDir, 'analyses', a.runId, 'figure.svg')));
  }

  const auditSkillOut = await runSkill(proj.id, 'builtin:neuro-evidence-audit', { tableId: pTable.id }, 'human');
  assert.ok(auditSkillOut.documentId);
  assert.match(JSON.stringify(store.get('document', auditSkillOut.documentId).content), /C1/);

  const customSkill = saveSkill(proj.id, { name: '快速中位生存计算', category: '科研统计', rCode: 'summary <- data.frame(med=median(d$os_months)); write.csv(summary,"summary.csv",row.names=FALSE)' });
  assert.ok(listSkills(proj.id).some(s => s.id === customSkill.id));
  const customOut = await runSkill(proj.id, customSkill.id, { tableId: pTable.id });
  assert.equal(customOut.analysisIds.length, 1);
});

test('built-in research browser blocks SSRF to localhost/private IPs and clips excerpts to manuscript', async () => {
  await assert.rejects(() => normalizeAndValidatePublicUrl('http://127.0.0.1:4311/api/settings'), /私有或回环/);
  await assert.rejects(() => normalizeAndValidatePublicUrl('http://localhost:8320'), /不允许访问本机/);
  await assert.rejects(() => normalizeAndValidatePublicUrl('http://192.168.1.1/admin'), /私有或回环/);

  const p = createProject({ name: '网页摘录项目' });
  const doc = clipPageToDocument(p.id, {
    title: 'WHO CNS5 Summary Notes',
    url: 'https://doi.org/10.1093/neuonc/noab106',
    summary: 'Integrated histomolecular taxonomy.',
    excerpts: ['IDH-mutant astrocytomas with CDKN2A/B homozygous deletion are CNS WHO grade 4.']
  });
  assert.match(JSON.stringify(doc.content), /CDKN2A\/B homozygous deletion/);
});


test('declarative clinical rule packs auto-detect solid-tumor breast & RECIST 1.1 cohorts', async () => {
  const { listRulePacks } = await import('../server/verifier.mjs');
  const packs = listRulePacks();
  assert.ok(packs.some(p => p.id === 'neuro-oncology-cns5'));
  assert.ok(packs.some(p => p.id === 'oncology-recist-biomarker'));

  const bcTableId = await createDataTable(
    '乳腺实体瘤测试队列',
    ['patient_id', 'er_status', 'pr_status', 'her2_ihc', 'her2_ish', 'her2_status', 'hormone_therapy', 'baseline_sld_mm', 'followup_sld_mm', 'recist_response'],
    [
      // B1: 12mm -> 15mm (+25%, +3mm < 5mm) wrongly called PD -> CONFLICT
      { patient_id: 'BC-1', er_status: 'Positive', pr_status: 'Positive', her2_ihc: '1+', her2_ish: 'Negative', her2_status: 'Negative', hormone_therapy: 'Yes', baseline_sld_mm: 12, followup_sld_mm: 15, recist_response: 'PD' },
      // B2: HER2 IHC 2+ without ISH -> QC_BORDERLINE
      { patient_id: 'BC-2', er_status: 'Positive', pr_status: 'Negative', her2_ihc: '2+', her2_ish: '', her2_status: 'Equivocal', hormone_therapy: 'Yes', baseline_sld_mm: 40, followup_sld_mm: 24, recist_response: 'PR' },
      // B3: Consistent PR
      { patient_id: 'BC-3', er_status: 'Positive', pr_status: 'Positive', her2_ihc: '0', her2_ish: 'Negative', her2_status: 'Negative', hormone_therapy: 'Yes', baseline_sld_mm: 30, followup_sld_mm: 18, recist_response: 'PR' }
    ]
  );

  const p = createProject({ name: '乳腺癌跨病种规则包验证' });
  const src = saveSource({ name: '乳腺队列源', tableId: bcTableId, visibility: 'public', readOnly: true });
  const linked = await linkTable(p.id, { name: '乳腺项目表', sourceId: src.id });

  const audit = await verifyProjectTable(p.id, { tableId: linked.id, packId: 'auto' });
  assert.deepEqual(audit.activePacks.map(x => x.id), ['oncology-recist-biomarker']);
  assert.equal(audit.summary.conflicts, 1);
  assert.equal(audit.summary.borderlineQc, 1);
  assert.equal(audit.summary.consistent, 1);
});
