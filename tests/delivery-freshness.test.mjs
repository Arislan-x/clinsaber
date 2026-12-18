import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-freshness-test-'));
process.env.CLINSABER_DATA_DIR = tempDir;
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const store = await import('../server/store.mjs');
const { createDataTable, updateRow } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable } = await import('../server/projects.mjs');
const { runAnalysis, rerunAnalysis } = await import('../server/analysis.mjs');
const { appendAnalysis, syncDocumentAnalysis, exportDocx, saveDocument } = await import('../server/domain.mjs');
const { materializeAnalysisTable } = await import('../server/pipeline.mjs');
const { exportManuscriptByFormat, createPptxAssetFile, createTextOrHtmlAssetFile } = await import('../server/documents-suite.mjs');
const { dispatchResearchMail, inspectOutboundPrivacy, saveMailSettings } = await import('../server/mailer.mjs');
const { callTool } = await import('../server/tools.mjs');
const { routeWorkspace } = await import('../server/workspace.mjs');
const { assessDeliveryFreshness, getDeliveryMode, setDeliveryMode } = await import('../server/freshness.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function startTestWorkspaceServer() {
  const sendJson = (res, data, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  };
  const readBody = req => new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      resolve(raw ? JSON.parse(raw) : {});
    });
    req.on('error', reject);
  });
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, `http://${req.headers.host}`);
      await routeWorkspace({ req, res, u, method: req.method, json: sendJson, body: readBody });
    } catch (e) {
      if (e?.body && typeof e.body === 'object') return sendJson(res, e.body, e.status || 400);
      sendJson(res, { error: e?.message || 'error' }, e?.status || 400);
    }
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, baseUrl: `http://127.0.0.1:${server.address().port}` }));
  });
}

test('F1–F4: delivery freshness enforces 409 STALE_DELIVERY across HTTP/tools, allows sync, requires reason for override + audits + DOCX lineage, and supports warn/off modes', async () => {
  const { server, baseUrl } = await startTestWorkspaceServer();
  try {
    const proj = createProject({ name: '交付新鲜度核验项目' });
    assert.equal(getDeliveryMode(proj.id), 'enforce');

    const tid = await createDataTable('新鲜度测试队列', ['patient_id', 'group', 'score'], [
      { patient_id: 'F-P1', group: 'A', score: 10 },
      { patient_id: 'F-P2', group: 'A', score: 12 },
      { patient_id: 'F-P3', group: 'A', score: 14 },
      { patient_id: 'F-P4', group: 'B', score: 25 },
      { patient_id: 'F-P5', group: 'B', score: 27 },
      { patient_id: 'F-P6', group: 'B', score: 30 }
    ]);
    const src = saveSource({ name: '新鲜度测试源', tableId: tid, visibility: 'public', privacyMode: 'full' });
    const tbl = await linkTable(proj.id, { name: '新鲜度队列', sourceId: src.id });

    // Run analysis (autoSync: false so modifying cohort reliably makes it stale) + materialize derived table + link to doc
    const analysis = await runAnalysis({
      projectId: proj.id,
      tableId: tbl.id,
      type: 'hypothesis_test',
      fieldX: 'score',
      groupField: 'group',
      name: 'Score 组间比较',
      autoSync: false
    }, 'human');
    const derived = await materializeAnalysisTable(proj.id, analysis.id, { which: 'summary', actor: 'human' });
    let doc = store.put('document', 'fresh-doc-1', {
      projectId: proj.id,
      title: '新鲜度验证论文',
      content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '研究正文。' }] }] },
      analysisIds: [],
      analysisLinks: {},
      citationIds: []
    }, { actor: 'human', projectId: proj.id });
    doc = appendAnalysis(doc.id, analysis.id, 'human', doc.version);

    // 1. Fresh state passes HTTP freshness, DOCX/HTML/PPTX export, and mail
    const freshResp = await fetch(`${baseUrl}/api/workspace/${proj.id}/freshness`);
    assert.equal(freshResp.status, 200);
    const freshJson = await freshResp.json();
    assert.equal(freshJson.ok, true);
    assert.equal(freshJson.mode, 'enforce');
    assert.equal(freshJson.items.length, 0);

    const okExport = await fetch(`${baseUrl}/api/workspace/${proj.id}/documents/${doc.id}/export?format=docx`);
    assert.equal(okExport.status, 200);

    // Verify read-only freshness field in workspace_read and six_library_status
    const wsRead = await callTool('workspace_read', {}, proj.id);
    assert.equal(wsRead.freshness.ok, true);
    const sixLib = await callTool('six_library_status', {}, proj.id);
    assert.equal(sixLib.freshness.ok, true);

    // 2. Mutate underlying cohort -> analysis + doc + derived table become stale!
    await updateRow(1, { score: 19 }, { tableId: tid, projectId: proj.id });

    const staleCheck = await assessDeliveryFreshness(proj.id, { documentId: doc.id });
    assert.equal(staleCheck.ok, false);
    assert.ok(staleCheck.items.length >= 1);
    assert.ok(staleCheck.items.every(it => it.kind && it.id && it.name && it.reason && it.fix));

    // HTTP export returns 409 STALE_DELIVERY with staleItems
    const blockedExport = await fetch(`${baseUrl}/api/workspace/${proj.id}/documents/${doc.id}/export?format=docx`);
    assert.equal(blockedExport.status, 409);
    const blockedBody = await blockedExport.json();
    assert.equal(blockedBody.code, 'STALE_DELIVERY');
    assert.ok(Array.isArray(blockedBody.staleItems) && blockedBody.staleItems.length >= 1);

    // HTTP mail send returns 409 STALE_DELIVERY
    const blockedMail = await fetch(`${baseUrl}/api/workspace/${proj.id}/mail/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: 'pi@example.org',
        subject: '过期交付测试',
        attachments: [{ kind: 'document', id: doc.id, format: 'docx' }],
        mode: 'eml'
      })
    });
    assert.equal(blockedMail.status, 409);
    const blockedMailBody = await blockedMail.json();
    assert.equal(blockedMailBody.code, 'STALE_DELIVERY');

    // Tool calls reject with actionable fix text embedded in error message
    await assert.rejects(
      callTool('document_export_asset', { document_id: doc.id, format: 'html' }, proj.id),
      err => err.status === 409 && /document_sync_analysis|analysis_run/.test(err.message)
    );
    await assert.rejects(
      callTool('presentation_build', {
        title: '过期统计汇报',
        slides: [{ layout: 'figure_split', title: '图1', analysisId: analysis.id }]
      }, proj.id),
      err => err.status === 409 && /analysis_run/.test(err.message)
    );
    await assert.rejects(
      callTool('station_mail_send', {
        to: 'pi@example.org',
        subject: '过期邮件',
        attachments: [{ kind: 'table', id: derived.projectTable.id }],
        mode: 'eml'
      }, proj.id),
      err => err.status === 409 && /analysis_materialize_table|analysis_run/.test(err.message)
    );

    // 3. Override WITHOUT staleReason must be rejected
    const noReasonResp = await fetch(`${baseUrl}/api/workspace/${proj.id}/documents/${doc.id}/export?format=docx&allowStale=true`);
    assert.ok(noReasonResp.status >= 400 && noReasonResp.status < 500);

    // 4. Override WITH non-empty staleReason succeeds, writes audit log, and appears in DOCX lineage line!
    const reasonText = '导师要求先看初版统计口径';
    const forcedResp = await fetch(
      `${baseUrl}/api/workspace/${proj.id}/documents/${doc.id}/export?format=docx&allowStale=true&staleReason=${encodeURIComponent(reasonText)}`
    );
    assert.equal(forcedResp.status, 200);
    const docxBuf = Buffer.from(await forcedResp.arrayBuffer());
    const zip = await JSZip.loadAsync(docxBuf);
    const docXml = await zip.file('word/document.xml').async('string');
    assert.match(docXml, /导师要求先看初版统计口径/, 'DOCX lineage must record stale override reason');

    const auditRows = store.history(proj.id);
    assert.ok(
      auditRows.some(r => r.kind === 'delivery_override' && String(r.summary || '').includes(reasonText)),
      'Stale override must be recorded in project audit history'
    );

    // 5. Switch to warn mode via PATCH /delivery-check -> allows stale export/mail with freshnessWarnings
    const modeResp = await fetch(`${baseUrl}/api/workspace/${proj.id}/delivery-check`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: 'warn' })
    });
    assert.equal(modeResp.status, 200);
    assert.deepEqual(await modeResp.json(), { mode: 'warn' });

    const warnExport = await exportManuscriptByFormat(doc.id, 'md');
    assert.ok(Array.isArray(warnExport.freshnessWarnings) && warnExport.freshnessWarnings.length >= 1);

    const warnMail = await dispatchResearchMail(proj.id, {
      to: 'pi@example.org',
      subject: 'Warn 模式交付',
      attachments: [{ kind: 'document', id: doc.id, format: 'txt' }],
      mode: 'eml'
    });
    assert.equal(warnMail.ok, true);
    assert.ok(Array.isArray(warnMail.freshnessWarnings) && warnMail.freshnessWarnings.length >= 1);

    // Restore enforce mode
    setDeliveryMode(proj.id, 'enforce');

    // 6. Rerun analysis & sync document -> document export becomes fresh and passes!
    await syncDocumentAnalysis(proj.id, doc.id, analysis.id, 'human');
    const afterSyncExport = await fetch(`${baseUrl}/api/workspace/${proj.id}/documents/${doc.id}/export?format=docx`);
    assert.equal(afterSyncExport.status, 200);

    // 7. Bilingual needsSync:true and deleted linked analysis are also detected
    const latestDoc = store.get('document', doc.id);
    saveDocument(doc.id, {
      bilingual: { enabled: true, sourceLang: 'zh-CN', targetLang: 'en-US', sourceMarkdown: '未同步构思', needsSync: true },
      analysisIds: [...(latestDoc.analysisIds || []), 'non-existent-analysis-id']
    }, { actor: 'human' });
    const biCheck = await assessDeliveryFreshness(proj.id, { documentId: doc.id });
    assert.equal(biCheck.ok, false);
    assert.ok(biCheck.items.some(i => i.kind === 'document' && /双语/.test(i.reason)));
    assert.ok(biCheck.items.some(i => i.kind === 'analysis' && i.id === 'non-existent-analysis-id'));

    // Also test createPptxAssetFile is gated under enforce mode
    await assert.rejects(
      createPptxAssetFile(proj.id, { title: '过期PPT' }, 'human'),
      err => err.status === 409 && err.body?.code === 'STALE_DELIVERY'
    );
  } finally {
    server.close();
  }
});

test('F5: mailer rejects CRLF/header-injected recipients & fromEmail, screens document/file attachments for PHI, rejects unknown attachment kinds, and audits PHI override reason', async () => {
  const proj = createProject({ name: '邮件安全加固项目' });
  const tid = await createDataTable('受保护私密表', ['patient_id', 'arm', 'notes'], [
    { patient_id: 'SECRET-MAIL-8801', arm: 'A', notes: 'CONFIDENTIAL-DIAGNOSIS-8801' },
    { patient_id: 'SECRET-MAIL-8802', arm: 'B', notes: 'CONFIDENTIAL-DIAGNOSIS-8802' }
  ]);
  const src = saveSource({ name: '受保护私密库', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: '受保护队列', sourceId: src.id });

  // 1. CRLF / angle-bracket injection in to, cc, and fromEmail must be rejected
  await assert.rejects(
    dispatchResearchMail(proj.id, { to: 'victim@example.org\r\nRCPT TO:<evil@attacker.org>', subject: 'Inject', mode: 'eml' }),
    /邮箱地址|非法/
  );
  await assert.rejects(
    dispatchResearchMail(proj.id, { to: 'ok@example.org', cc: 'cc@example.org\nBcc:evil@attacker.org', subject: 'Inject CC', mode: 'eml' }),
    /邮箱地址|非法/
  );
  assert.throws(
    () => saveMailSettings({ host: '127.0.0.1', port: 25, user: 'a@example.org', fromEmail: 'a@example.org\r\nDATA' }),
    /邮箱地址|非法/
  );

  // 2. Unknown attachment kind must throw (not silently skip!)
  await assert.rejects(
    inspectOutboundPrivacy(proj.id, [{ kind: 'mystery_blob', id: '123' }]),
    /不支持的附件类型/
  );

  // 3. Document attachment containing raw protected PHI value must be caught by PHI gate
  const leakyDoc = store.put('document', 'leaky-mail-doc', {
    projectId: proj.id,
    title: '误贴患者编号草稿',
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '病例 SECRET-MAIL-8801 出现复发。' }] }] },
    analysisIds: [],
    citationIds: []
  }, { actor: 'human', projectId: proj.id });

  const docBlocked = await dispatchResearchMail(proj.id, {
    to: 'pi@example.org',
    subject: '文稿泄露测试',
    attachments: [{ kind: 'document', id: leakyDoc.id, format: 'txt' }],
    mode: 'eml'
  });
  assert.equal(docBlocked.ok, false);
  assert.equal(docBlocked.blockedByPrivacyGate, true);
  assert.ok(docBlocked.privacy.warnings.some(w => w.kind === 'document' && w.id === leakyDoc.id));

  // 4. File attachment containing raw protected PHI value must be caught by PHI gate
  const leakyFile = createTextOrHtmlAssetFile(proj.id, {
    title: 'leaky-notes',
    format: 'txt',
    content: 'Patient note: CONFIDENTIAL-DIAGNOSIS-8802'
  }, 'human');
  const fileBlocked = await dispatchResearchMail(proj.id, {
    to: 'pi@example.org',
    subject: '附件泄露测试',
    attachments: [{ kind: 'file', id: leakyFile.id }],
    mode: 'eml'
  });
  assert.equal(fileBlocked.ok, false);
  assert.equal(fileBlocked.blockedByPrivacyGate, true);
  assert.ok(fileBlocked.privacy.warnings.some(w => w.kind === 'file' && w.id === leakyFile.id));

  // 5. allowPhiOverride without reason must be rejected; with reason succeeds and writes audit log
  await assert.rejects(
    dispatchResearchMail(proj.id, {
      to: 'pi@example.org',
      subject: '无理由绕过PHI',
      attachments: [{ kind: 'table', id: tbl.id }],
      mode: 'eml',
      allowPhiOverride: true
    }),
    /原因/
  );

  const phiOverrideRes = await dispatchResearchMail(proj.id, {
    to: 'pi@example.org',
    subject: '有审批原因的PHI外发',
    attachments: [{ kind: 'table', id: tbl.id }],
    mode: 'eml',
    allowPhiOverride: true,
    phiOverrideReason: '已获院内 IRB 2026-08 书面授权'
  });
  assert.equal(phiOverrideRes.ok, true);
  assert.ok(
    store.history(proj.id).some(r => r.kind === 'mail_phi_override' && String(r.summary || '').includes('IRB 2026-08')),
    'PHI override must write an audit record with the reason'
  );
});
