import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-v5-'));

const store = await import('../server/store.mjs');
const { saveProjectPolicy, projectPolicy, extractFileText } = await import('../server/checkpoints.mjs');
const { callTool } = await import('../server/tools.mjs');
const { runAnalysis } = await import('../server/analysis.mjs');
const { appendAnalysis, insertCitation, saveDocument } = await import('../server/domain.mjs');
const { bilingualSyncDocument, exportManuscriptByFormat, updateTextOrHtmlAssetFile } = await import('../server/documents-suite.mjs');
const { saveMailSettings, dispatchResearchMail, readOutboxEml } = await import('../server/mailer.mjs');
const { commitAssetVersion, getGitHistory, getGitCommitDetail, restoreGitCommit } = await import('../server/vcs.mjs');
const { saveSource, linkTable } = await import('../server/projects.mjs');
const { createDataTable } = await import('../server/baserow.mjs');

test('three-tier autonomy modes sync cleanly with checkpoint policy and bilingual preferences', () => {
  const initial = projectPolicy('followup');
  assert.equal(initial.autonomyMode, 'guided');
  assert.equal(initial.checkpointMode, false);

  const copilot = saveProjectPolicy('followup', { autonomyMode: 'copilot', sourceLang: 'zh-CN', targetLang: 'en-US' });
  assert.equal(copilot.autonomyMode, 'copilot');
  assert.equal(copilot.checkpointMode, true);

  const manual = saveProjectPolicy('followup', { autonomyMode: 'manual' });
  assert.equal(manual.autonomyMode, 'manual');
  assert.equal(manual.checkpointMode, false);

  saveProjectPolicy('followup', { autonomyMode: 'guided' });
});

test('bilingual A->B manuscript sync preserves citations, R provenance snapshots, and Git commits', async t => {
  const analysis = await runAnalysis({ type: 'baseline', projectId: 'followup', autoSync: true }, 'human');
  let doc = store.get('document', 'manuscript');
  doc = appendAnalysis('manuscript', analysis.id, 'human', doc.version);
  doc = insertCitation('manuscript', 'who-cns', doc.version, 'human');

  const zhDraft = [
    '# 胶质瘤术后随访研究',
    '',
    '## 研究目的',
    '本研究基于独立患者单元评估常规随访与强化随访队列的基线特征及生存结局 [1]。',
    '',
    `【统计快照 · ${analysis.name}】本次分析纳入 ${analysis.n} 条记录，数据源版本 v${analysis.sourceVersion}，组间检验 P = 0.042。`
  ].join('\n');
  let translation = [
    '# Postoperative Follow-up in Diffuse Glioma',
    '',
    '## Study Objectives',
    'We evaluated baseline characteristics and survival outcomes in the routine and intensive surveillance cohorts using independent patient-level experimental units [1].',
    '',
    `【统计快照 · ${analysis.name}】The analysis included ${analysis.n} records from data version v${analysis.sourceVersion}. P = 0.042.`
  ].join('\n');
  const provider = { baseUrl: 'http://127.0.0.1:8888/v1', model: 'control-translator', requiresApiKey: false };
  store.put('settings', 'provider', { ...provider, wireApi: 'responses' });
  const model = t.mock.method(globalThis, 'fetch', async (url, options) => {
    const sent = JSON.parse(options.body);
    if (url.endsWith('/responses')) {
      if (sent.input[1].content.startsWith('[')) return Response.json({ output_text: '["invalid fragments"]' });
      assert.equal(sent.input[1].content, zhDraft);
      return Response.json({ output_text: translation });
    }
    assert.ok(url.endsWith('/chat/completions'));
    assert.match(sent.messages[1].content, /Study Objectives/);
    return Response.json({ choices: [{ message: { content: translation } }] });
  });

  const synced = await callTool('document_bilingual_sync', {
    document_id: 'manuscript',
    source_markdown: zhDraft,
    source_lang: 'zh-CN',
    target_lang: 'en-US',
    journal_style: 'nature',
    direction: 'source_to_target'
  }, 'followup');

  const serialized = JSON.stringify(synced.content);
  assert.match(serialized, /Study Objectives/);
  assert.match(serialized, /independent patient-level experimental units/);
  assert.match(serialized, /\[1\]/);
  assert.ok(synced.analysisIds.includes(analysis.id), 'linked analysisIds must remain intact');
  assert.equal(synced.bilingual.enabled, true);
  assert.equal(synced.bilingual.sourceLang, 'zh-CN');
  assert.equal(synced.bilingual.targetLang, 'en-US');
  assert.equal(synced.bilingual.engine, 'llm:control-translator');

  const gitLog = await getGitHistory('document', 'manuscript', 'followup');
  assert.ok(gitLog.commitCount >= 1);

  translation = translation.replace('0.042', '0.0042');
  await assert.rejects(bilingualSyncDocument('followup', 'manuscript', { sourceMarkdown: zhDraft }), /译文改变/);
  assert.equal(store.get('document', 'manuscript').version, synced.version);

  store.put('settings', 'provider', { ...provider, wireApi: 'chat_completions' });
  translation = zhDraft.replace('术后随访研究', '术后随访队列研究');
  const reversed = await bilingualSyncDocument('followup', 'manuscript', { direction: 'target_to_source' });
  assert.equal(reversed.bilingual.sourceMarkdown, translation);
  assert.deepEqual(reversed.content, synced.content);

  store.put('settings', 'provider', {});
  await assert.rejects(bilingualSyncDocument('followup', 'manuscript'), /先配置/);
  assert.equal(store.get('document', 'manuscript').version, reversed.version);
  assert.equal(model.mock.callCount(), 4);
});

test('failed whole-document translation can retry with protected construct and citation placeholders', async t => {
  const doc = await callTool('document_create', { title: '逐段加锁翻译', text: '旧正文' }, 'followup');
  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8888/v1', model: 'control-translator', requiresApiKey: false, wireApi: 'responses'
  });
  const draft = '# 结果\n\n【统计快照 · 分析】纳入 29 例 [1]。';
  const mock = t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const input = JSON.parse(body).input[1].content;
    if (input === draft) return Response.json({ output_text: '# Results\n\nThe cohort included 28 cases.' });
    const fragments = JSON.parse(input);
    assert.deepEqual(fragments, ['结果', '⟦M0⟧纳入 ⟦M1⟧ 例 ⟦M2⟧。']);
    return Response.json({ output_text: JSON.stringify(['Results', '⟦M0⟧The cohort included ⟦M1⟧ cases ⟦M2⟧.']) });
  });
  try {
    const saved = await bilingualSyncDocument('followup', doc.id, { sourceMarkdown: draft });
    assert.match(JSON.stringify(saved.content), /【统计快照 · 分析】The cohort included 29 cases \[1\]/);
    assert.equal(mock.mock.callCount(), 2);
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('draft-only edits are diffable and reversible with the paired manuscript', async () => {
  const initial = store.get('document', 'manuscript');
  const historyBefore = await getGitHistory('document', initial.id, 'followup');
  saveDocument(initial.id, { bilingual: {
    ...initial.bilingual, sourceMarkdown: initial.bilingual.sourceMarkdown + '\n\n作者修订段', needsSync: true
  } }, { expectedVersion: initial.version });
  await commitAssetVersion('document', initial.id, { projectId: 'followup', message: '保存构思修订' });
  const after = await getGitHistory('document', initial.id, 'followup');
  const detail = await getGitCommitDetail('document', initial.id, after.headSha, { compareTo: 'parent', projectId: 'followup' });
  assert.notEqual(after.headSha, historyBefore.headSha);
  assert.match(detail.diff.unifiedDiff, /作者修订段/);
  await restoreGitCommit('document', initial.id, { sha: historyBefore.headSha, projectId: 'followup' });
  const restored = store.get('document', initial.id);
  assert.deepEqual(restored.bilingual, initial.bilingual);
  assert.deepEqual(restored.content, initial.content);
});

test('multi-format document library supports PPTX slides, HTML source code editing, TXT, and Browser bookmarking', async () => {
  // 1. Export PPTX and verify valid OOXML slide deck with embedded chart media
  const pptxOut = await exportManuscriptByFormat('manuscript', 'pptx');
  assert.equal(pptxOut.ext, 'pptx');
  const zip = await JSZip.loadAsync(pptxOut.buffer);
  assert.ok(zip.file('ppt/presentation.xml'), 'PPTX must contain presentation.xml');
  assert.ok(zip.file('ppt/slides/slide1.xml'), 'PPTX must contain slide1.xml');
  const mediaFiles = Object.keys(zip.files).filter(n => n.startsWith('ppt/media/image'));
  assert.ok(mediaFiles.length >= 1, 'PPTX should embed linked R analysis PNG chart');

  // 2. Materialize HTML report into Document Library + auto-bookmark to Browser Library
  const exportedHtmlAsset = await callTool('document_export_asset', {
    document_id: 'manuscript',
    format: 'html',
    bookmark_to_browser: true
  }, 'followup');
  assert.equal(exportedHtmlAsset.file.format, 'html');
  assert.ok(exportedHtmlAsset.bookmark?.url.includes('/render'));

  const extracted = await extractFileText('followup', exportedHtmlAsset.file.id);
  assert.match(extracted.htmlSource, /<!DOCTYPE html>/i);
  assert.match(extracted.htmlSource, /ClinSaber Reproducible Clinical Research Artifact/);

  // 3. Create & edit custom HTML source code file directly in Document Library
  const customHtml = await callTool('html_file_create_or_edit', {
    title: '胶质瘤交互看板',
    format: 'html',
    content: '<!DOCTYPE html><html><body><h1>Glioma Cohort Board</h1></body></html>',
    bookmark_to_browser: true
  }, 'followup');
  assert.equal(customHtml.file.format, 'html');
  assert.equal(customHtml.file.title, '胶质瘤交互看板.html');

  updateTextOrHtmlAssetFile('followup', customHtml.file.id, '<!DOCTYPE html><html><body><h1>Updated v2 Board</h1></body></html>', 'human');
  const afterEdit = await extractFileText('followup', customHtml.file.id);
  assert.match(afterEdit.htmlSource, /Updated v2 Board/);

  // 4. Plain TXT export check
  const txtOut = await exportManuscriptByFormat('manuscript', 'txt');
  assert.equal(txtOut.ext, 'txt');
  assert.ok(txtOut.buffer.toString('utf8').length > 80);
});

test('AI self-evolving Forge dry-runs R code in sandbox, persists reusable Skill/Plugin, and executes cleanly', async () => {
  const forged = await callTool('skill_or_plugin_forge', {
    kind: 'skill',
    name: '自进化生存与事件率分层核查',
    category: '科研统计',
    goal: '按随访分组分层统计中位生存时间与终点事件率，并绘制生存曲线'
  }, 'followup');

  assert.equal(forged.kind, 'skill');
  assert.equal(forged.verification.verified, true);
  assert.equal(forged.verification.hasSummary, true);
  assert.equal(forged.verification.hasSvg, true);

  const executed = await callTool('skill_run', { skill_id: forged.artifact.id }, 'followup');
  assert.ok(executed.analysisIds?.length === 1);
});

test('agent Forge reports model synthesis failures before persisting a fallback', async t => {
  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8888/v1', model: 'control-forge', requiresApiKey: false, wireApi: 'responses'
  });
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (String(url).endsWith('/responses')) return Promise.resolve(Response.json({}, { status: 503 }));
    return original(url, options);
  });
  try {
    await assert.rejects(callTool('skill_or_plugin_forge', {
      kind: 'skill', name: '未成功的锻造任务', goal: '按组计算样本数与均值', global: false
    }, 'followup'), /模型自动生成 R 代码失败/);
    const skills = await callTool('skill_list', {}, 'followup');
    assert.equal(skills.some(skill => skill.name === '未成功的锻造任务'), false);
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('in-station mailer blocks raw private PHI tables by default and delivers safe multi-attachment mail via SMTP & EML', async () => {
  // Create a private raw patient table and verify PHI outbound privacy gate blocks it
  const rawTid = await createDataTable('院内私密原始随访表', ['patient_id', 'age', 'diagnosis'], [
    { patient_id: 'PT-001', age: 47, diagnosis: 'GBM IDH-wildtype' },
    { patient_id: 'PT-002', age: 39, diagnosis: 'Astrocytoma IDH-mutant' }
  ]);
  const privSrc = saveSource({ name: '院内私密原始随访库', tableId: rawTid, visibility: 'private', privacyMode: 'schema_only' });
  const privProjTbl = await linkTable('followup', { name: '院内私密项目表', sourceId: privSrc.id });

  const blocked = await dispatchResearchMail('followup', {
    to: 'mentor@example.org',
    subject: '测试含原始PHI附件拦截',
    bodyText: '测试正文',
    attachments: [{ kind: 'table', id: privProjTbl.id }],
    mode: 'eml'
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.blockedByPrivacyGate, true);

  // Spin up a local mock SMTP server to verify genuine SMTP delivery + EML generation for safe manuscript + PPTX attachments
  let receivedRaw = '';
  const smtpServer = net.createServer(sock => {
    sock.write('220 mock.smtp.local ESMTP ready\r\n');
    let dataMode = false;
    let buf = '';
    sock.on('data', chunk => {
      buf += chunk.toString('utf8');
      if (dataMode) {
        if (buf.includes('\r\n.\r\n')) {
          receivedRaw = buf;
          buf = '';
          dataMode = false;
          sock.write('250 2.0.0 Queued\r\n');
        }
        return;
      }
      const lines = buf.split(/\r\n/);
      buf = lines.pop() || '';
      for (const line of lines) {
        const upper = line.toUpperCase();
        if (upper.startsWith('EHLO')) sock.write('250 Hello\r\n');
        else if (upper.startsWith('AUTH LOGIN')) sock.write('334 VXNlcm5hbWU6\r\n');
        else if (upper.startsWith('MAIL FROM')) sock.write('250 OK\r\n');
        else if (upper.startsWith('RCPT TO')) sock.write('250 OK\r\n');
        else if (upper === 'DATA') { dataMode = true; sock.write('354 End data with <CR><LF>.<CR><LF>\r\n'); }
        else if (upper === 'QUIT') sock.write('221 Bye\r\n');
        else if (!receivedRaw && !upper.startsWith('MAIL')) {
          // Username / password base64 steps during AUTH LOGIN
          if (!sock._userSent) { sock._userSent = true; sock.write('334 UGFzc3dvcmQ6\r\n'); }
          else sock.write('235 2.7.0 Authentication successful\r\n');
        }
      }
    });
  });

  await new Promise(r => smtpServer.listen(0, '127.0.0.1', r));
  const port = smtpServer.address().port;

  try {
    saveMailSettings({
      host: '127.0.0.1',
      port,
      secure: false,
      user: 'researcher@example.org',
      pass: 'local-auth-token',
      fromName: 'ClinSaber Test'
    });

    const sent = await callTool('station_mail_send', {
      to: 'pi@example.org',
      subject: '阶段性双语文稿与PPT汇报交付',
      body_text: '请查收本研究自动生成的汇报包。',
      attachments: [
        { kind: 'document', id: 'manuscript', format: 'pptx' },
        { kind: 'document', id: 'manuscript', format: 'docx' }
      ],
      mode: 'smtp'
    }, 'followup');

    assert.equal(sent.ok, true);
    assert.equal(sent.deliveryMode, 'smtp_sent');
    assert.equal(sent.attachmentNames.length, 2);
    assert.match(receivedRaw, /Content-Type: multipart\/mixed/);

    const eml = readOutboxEml('followup', sent.mailId);
    assert.ok(eml.buffer.length > 1000);
  } finally {
    smtpServer.close();
  }
});


test('RStudio dry-run returns live SVG preview and Forge self-repairs SSE Responses R code', async t => {
  const { dryRunVerifyRCode } = await import('../server/forge.mjs');
  const dry = await dryRunVerifyRCode('followup', {
    rCode: `summary <- data.frame(N=nrow(d))\nwrite.csv(summary, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")\nclinsaber_svg("figure.svg", width=6, height=4); plot(1:4, 1:4); dev.off()`
  });
  assert.equal(dry.verified, true);
  assert.match(dry.svgPreview, /<svg\b/);

  let callCount = 0;
  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8899/v1',
    model: 'sse-forge-model',
    requiresApiKey: false,
    wireApi: 'responses',
    reasoningEffort: 'high'
  });
  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (String(url).endsWith('/responses')) {
      callCount++;
      const badOrGoodCode = callCount === 1
        ? 'Here is the draft script:\n```r\nstop("intentional first-pass syntax test")\n```'
        : 'Fixed script:\n```r\nsummary <- data.frame(N=nrow(d))\nwrite.csv(summary, "summary.csv", row.names=FALSE, fileEncoding="UTF-8")\nclinsaber_svg("figure.svg", width=6, height=4); plot(1:3, 1:3); dev.off()\nclinsaber_png("figure.png", width=900, height=600, res=120); plot(1:3, 1:3); dev.off()\n```';
      const ssePayload = `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: badOrGoodCode })}\n\ndata: [DONE]\n\n`;
      return Promise.resolve(new Response(ssePayload, { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    }
    return original(url, options);
  });

  try {
    const forged = await callTool('skill_or_plugin_forge', {
      kind: 'skill',
      name: 'SSE 流式自修复锻造测试',
      goal: '计算队列总例数并输出简易图',
      global: false
    }, 'followup');
    assert.equal(callCount, 2);
    assert.equal(forged.synthesisEngine, 'llm:sse-forge-model+repaired');
    assert.equal(forged.verification.verified, true);
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('agent Harness post-check intercepts fabricated mailId and nudges real station_mail_send execution', async t => {
  const { runAgent } = await import('../server/agent.mjs');
  const { createChatSession } = store;
  const session = createChatSession('followup');
  let round = 0;

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8898/v1',
    model: 'lazy-model-guard',
    requiresApiKey: false,
    wireApi: 'chat_completions'
  });

  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (String(url).endsWith('/chat/completions')) {
      round++;
      if (round === 1) {
        return Promise.resolve(Response.json({
          choices: [{ message: { role: 'assistant', content: '已为您打包完成！mailId: 11111111-2222-3333-4444-555555555555，deliveryMode: eml_package' } }]
        }));
      }
      if (round === 2) {
        return Promise.resolve(Response.json({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{
                id: 'call_real_mail',
                type: 'function',
                function: {
                  name: 'station_mail_send',
                  arguments: JSON.stringify({
                    to: 'pi@example.org',
                    subject: '后验护栏实测汇报',
                    body_text: '由后验防幻觉护栏触发真实打包。',
                    attachments: [{ kind: 'document', id: 'manuscript', format: 'docx' }],
                    mode: 'eml'
                  })
                }
              }]
            }
          }]
        }));
      }
      return Promise.resolve(Response.json({
        choices: [{ message: { role: 'assistant', content: '已实际调用 station_mail_send 完成打包。' } }]
      }));
    }
    return original(url, options);
  });

  try {
    await runAgent(session.session_id, '请打包一份汇报邮件给导师（eml 模式）。', 'followup');
    const msgs = store.messages(session.session_id);
    const assistantMsg = msgs.find(m => m.role === 'assistant');
    assert.ok(assistantMsg);
    assert.equal(round, 3);
    assert.ok(assistantMsg.body.steps.some(s => s.tool === 'station_mail_send' && s.status === 'done'));
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('PptxGenJS studio builds multi-archetype 16:9 PPTX with native tables, themes, and AI presentation_build tool', async () => {
  const { createPptxAssetFile, updatePptxAssetTheme } = await import('../server/documents-suite.mjs');

  const asset = await createPptxAssetFile('followup', { title: '胶质瘤随访组会汇报' });
  assert.equal(asset.format, 'pptx');
  assert.equal(asset.canRestylePptx, true);
  assert.equal(asset.deckTheme, 'nature_emerald');
  const leakedTemps = store.list('document').filter(d => String(d.id).startsWith('__temp_pptx_'));
  assert.equal(leakedTemps.length, 0);

  const exported = await exportManuscriptByFormat('manuscript', 'pptx');
  const zip = await JSZip.loadAsync(exported.buffer);
  for (const requiredPart of [
    '[Content_Types].xml',
    '_rels/.rels',
    'ppt/presentation.xml',
    'ppt/theme/theme1.xml',
    'ppt/slideMasters/slideMaster1.xml',
    'ppt/slides/slide1.xml'
  ]) {
    assert.ok(zip.file(requiredPart), `missing OpenXML part: ${requiredPart}`);
  }
  const presXml = await zip.file('ppt/presentation.xml').async('string');
  assert.match(presXml, /cx="12192000"/);
  assert.match(presXml, /cy="6858000"/);
  const ctXml = await zip.file('[Content_Types].xml').async('string');
  const overrideParts = [...ctXml.matchAll(/<Override\b[^>]*PartName="\/([^"]+)"[^>]*\/>/g)].map(m => m[1]);
  assert.ok(overrideParts.length > 0);
  for (const part of overrideParts) {
    assert.ok(zip.file(part), `dangling [Content_Types].xml Override for missing part: ${part}`);
  }

  // Verify AI presentation_build tool with custom archetypes, native table, speaker notes, and theme restyling
  const customDeck = await callTool('presentation_build', {
    title: '成人胶质瘤多模态分子分型组会汇报',
    subtitle: 'WHO CNS5 整合诊断与生存队列复核',
    theme: 'academic_crimson',
    slides: [
      { layout: 'cover', title: '成人胶质瘤多模态分子分型组会汇报', subtitle: '可复现临床队列研究' },
      {
        layout: 'kpi_metrics',
        title: '核心队列规模与统计概览',
        metrics: [
          { label: '独立患者数', value: 'N = 36', sub: '去重自 42 份标本' },
          { label: '中位随访', value: '24.5 月', sub: 'IQR 16.2–33.0' },
          { label: 'Log-rank P', value: '0.014', sub: '强化 vs 常规随访' }
        ],
        bullets: ['已完成同患者重复活检去重与 WHO CNS5 冲突核验。']
      },
      {
        layout: 'three_step_flow',
        title: '三阶研究技术路线',
        steps: [
          { title: '原始库审计', desc: '导入临床与分子病理表' },
          { title: '证据图谱核验', desc: '排查 CDKN2A/B 与甲基化灰区' },
          { title: 'R 生存建模', desc: 'Cox 回归与双语文稿同步' }
        ]
      },
      {
        layout: 'native_table',
        title: '基线特征三线表 (Table 1)',
        tableHeaders: ['指标', '常规随访组', '强化随访组', 'P 值'],
        tableRows: [
          ['年龄 (Mean±SD)', '48.2 ± 11.4', '46.9 ± 10.8', '0.682'],
          ['IDH 突变型, n (%)', '11 (61.1%)', '12 (66.7%)', '0.735']
        ],
        callout: '连续变量采用 Welch t 检验，分类变量采用 Fisher 精确检验。',
        notes: '此处汇报两组基线均衡性。'
      }
    ]
  }, 'followup');

  assert.equal(customDeck.format, 'pptx');
  assert.equal(customDeck.deckTheme, 'academic_crimson');

  const restyled = await updatePptxAssetTheme('followup', customDeck.id, 'nejm_navy', 'human');
  assert.equal(restyled.deckTheme, 'nejm_navy');
  assert.ok(restyled.size > 15000);
});

test('runAgent persists structured AssetRef chips and injects exact internal asset IDs into prompt', async t => {
  const { runAgent } = await import('../server/agent.mjs');
  const session = store.createChatSession('followup');
  let capturedPrompt = '';

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8897/v1',
    model: 'ref-chip-test-model',
    requiresApiKey: false,
    wireApi: 'chat_completions'
  });

  const original = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith('/chat/completions')) {
      const payload = JSON.parse(String(options?.body || '{}'));
      const lastUser = [...(payload.messages || [])].reverse().find(m => m.role === 'user');
      capturedPrompt = String(lastUser?.content || '');
      return Response.json({
        choices: [{ message: { role: 'assistant', content: '已读取引用的内部汇报资产并完成要点提炼。' } }]
      });
    }
    return original(url, options);
  });

  try {
    await runAgent(session.session_id, '', 'followup', [
      { id: 'pptx-demo-1', assetId: 'pptx-demo-1', name: '胶质瘤随访组会汇报.pptx', kind: 'file', area: 'document', tag: 'PPTX' }
    ]);
    const msgs = store.messages(session.session_id);
    const userMsg = msgs.find(m => m.role === 'user');
    assert.ok(userMsg);
    assert.equal(userMsg.body.text, '');
    assert.equal(userMsg.body.refs?.length, 1);
    assert.equal(userMsg.body.refs[0].name, '胶质瘤随访组会汇报.pptx');
    assert.match(capturedPrompt, /id=pptx-demo-1/);
    const sessionRow = store.sessions('followup').find(s => s.session_id === session.session_id);
    assert.equal(sessionRow?.title, '胶质瘤随访组会汇报.pptx');
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('ACRI self-discovery manifest exposes 59 JSON-schema tools, invariants, and active UI project for external agents', async () => {
  const { buildAcriManifest, setActiveUiProjectId, getActiveUiProjectId } = await import('../server/tools.mjs');
  const { createProject } = await import('../server/projects.mjs');
  const extProj = createProject({ name: 'External Agent Live Bridge Cohort' });
  setActiveUiProjectId(extProj.id);
  assert.equal(getActiveUiProjectId(), extProj.id);

  const manifest = buildAcriManifest({ apiBaseUrl: 'http://127.0.0.1:4311' });
  assert.equal(manifest.ok, true);
  assert.equal(manifest.service, 'ClinSaber');
  assert.equal(manifest.acriVersion, '1.0');
  assert.equal(manifest.activeProjectId, extProj.id);
  assert.equal(manifest.activeProjectName, 'External Agent Live Bridge Cohort');
  assert.ok(manifest.toolCount >= 59);
  assert.equal(manifest.tools.length, manifest.toolCount);
  assert.equal(manifest.acriInvariants.length, 4);
  const verifyTool = manifest.tools.find(t => t.name === 'case_verify');
  assert.ok(verifyTool);
  assert.equal(verifyTool.inputSchema?.type, 'object');
  assert.match(manifest.runtime.mcpServerPath, /mcp\.mjs$/);
});
