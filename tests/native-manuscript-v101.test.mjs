import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-v101-manuscript-'));

const store = await import('../server/store.mjs');
const { createProject } = await import('../server/projects.mjs');
const { catalogState } = await import('../server/catalog.mjs');
const { getGitHistory } = await import('../server/vcs.mjs');
const { tiptapDocToMarkdown, extractTablesFromTiptapDoc } = await import('../server/markdown.mjs');
const {
  bilingualSyncDocument,
  convertFileToNativeDocument,
  exportManuscriptByFormat,
  normalizePrimarySecondaryBilingual
} = await import('../server/documents-suite.mjs');
const { callTool, buildAcriManifest } = await import('../server/tools.mjs');

const blobDir = path.join(store.dataDir, 'documents');

test('Native Manuscript catalog tag distinguishes internal manuscripts from DOCX files', async () => {
  const manifest = buildAcriManifest();
  assert.equal(manifest.version, '1.1.3');
  assert.ok(manifest.tools.some(t => t.name === 'file_convert_to_document'));
  assert.ok(manifest.tools.some(t => t.name === 'office_file_edit'));

  const proj = createProject({ name: '文稿正名与版本校验课题' });
  const nativeDoc = await callTool('document_create', {
    title: '胶质瘤随访队列原生初稿',
    text: '## 研究背景\n\n探讨分子病理整合分层价值。'
  }, proj.id);

  const docxRes = await callTool('office_file_edit', {
    title: 'External_Cover_Letter',
    markdown: '# Cover Letter\n\nDear Editorial Team,\n\nPlease consider our manuscript.'
  }, proj.id);

  const cat = catalogState();
  const docGroup = cat.areas.document.find(g => g.id === proj.id);
  assert.ok(docGroup);

  const nativeEntry = docGroup.items.find(it => it.kind === 'document' && it.assetId === nativeDoc.id);
  const docxEntry = docGroup.items.find(it => it.kind === 'file' && it.assetId === docxRes.file.id);
  assert.equal(nativeEntry?.tag, '原生');
  assert.equal(docxEntry?.tag, 'DOCX');
});

test('imported DOCX with headings, formatting, lists, tables, track-changes, and Zotero fields converts cleanly to Native Research Manuscript', async () => {
  const proj = createProject({ name: 'Word 转原生文稿高保真测试' });

  // Build base valid DOCX first, then enrich word/document.xml with real-world OpenXML edge cases:
  // - Track-change deletions (<w:del><w:delText>) that must NOT leak into converted text
  // - Zotero field instructions (<w:instrText>) that must NOT leak while visible [1] is preserved
  // - Multi-run bold/italic paragraphs, Heading1/Heading2, bullet items, and a multi-row table
  const seeded = await callTool('office_file_edit', {
    title: 'Journal_Cover_Letter_Imported.docx',
    markdown: '# Initial Seed'
  }, proj.id);
  const fileId = seeded.file.id;
  const filePath = path.join(blobDir, fileId);

  const zip = await JSZip.loadAsync(readFileSync(filePath));
  const customDocXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Longitudinal Biomarker Stratification in Clinical Cohorts</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t xml:space="preserve">Dear </w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>Chief Editor</w:t></w:r>
      <w:del><w:r><w:delText>OBSOLETE_DELETED_TEXT</w:delText></w:r></w:del>
      <w:r><w:t xml:space="preserve">, please consider our </w:t></w:r>
      <w:r><w:rPr><w:i/></w:rPr><w:t>original manuscript</w:t></w:r>
      <w:r><w:instrText> ADDIN ZOTERO_ITEM CSL_CITATION {"citationID":"abc"} </w:instrText></w:r>
      <w:r><w:t xml:space="preserve"> [1].</w:t></w:r>
    </w:p>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading2"/></w:pPr>
      <w:r><w:t>Core Findings</w:t></w:r>
    </w:p>
    <w:p><w:r><w:t>• Zero patient-row exfiltration under schema_only gate</w:t></w:r></w:p>
    <w:p><w:r><w:t>• Patient-level deduplication across repeated biopsies</w:t></w:r></w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Cohort</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Patients</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>Cohort C</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>27</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
    <w:sectPr/>
  </w:body>
</w:document>`;
  zip.file('word/document.xml', customDocXml);
  const patchedBuf = await zip.generateAsync({ type: 'nodebuffer' });
  mkdirSync(blobDir, { recursive: true });
  writeFileSync(filePath, patchedBuf);

  const converted = await callTool('file_convert_to_document', {
    file_id: fileId
  }, proj.id);

  assert.equal(converted.title, 'Journal_Cover_Letter_Imported');
  assert.equal(converted.sourceFileId, fileId);
  assert.equal(converted.sourceFileTitle, 'Journal_Cover_Letter_Imported.docx');

  // Original DOCX remains intact
  const stillThere = store.get('document_file', fileId);
  assert.ok(stillThere && !stillThere.deletedAt);

  const md = tiptapDocToMarkdown(converted.content);
  assert.match(md, /^# Longitudinal Biomarker Stratification in Clinical Cohorts/m);
  assert.match(md, /Dear \*\*Chief Editor\*\*, please consider our \*original manuscript\* \[1\]\./);
  assert.doesNotMatch(md, /OBSOLETE_DELETED_TEXT/);
  assert.doesNotMatch(md, /ADDIN ZOTERO_ITEM/);
  assert.match(md, /^## Core Findings/m);
  assert.match(md, /^- Zero patient-row exfiltration/m);

  // Structured table was preserved and can be extracted directly to Data Library
  const extractedTables = extractTablesFromTiptapDoc(converted.content);
  assert.equal(extractedTables.length, 1);
  assert.deepEqual(extractedTables[0].fields, ['Cohort', 'Patients']);
  assert.equal(extractedTables[0].rows[0].Cohort, 'Cohort C');
  assert.equal(extractedTables[0].rows[0].Patients, '27');

  // Initial Git commit recorded and 1:1 bilingual mirror initializes cleanly
  const git = await getGitHistory('document', converted.id, proj.id);
  assert.ok(git.commits.length >= 1);

  const biDoc = await bilingualSyncDocument(proj.id, converted.id, { direction: 'init_from_body' }, 'human');
  assert.equal(biDoc.bilingual.enabled, true);
  assert.match(biDoc.bilingual.sourceMarkdown, /Cohort C/);
  assert.match(biDoc.bilingual.sourceMarkdown, /\[1\]/);

  // Direct function call with custom title also works
  const customNamed = await convertFileToNativeDocument(proj.id, fileId, { title: '投稿信中文译稿底本' }, 'human');
  assert.equal(customNamed.title, '投稿信中文译稿底本');
});

test('AI office_file_edit performs surgical cross-run replacements and appends in DOCX and PPTX while preserving archive parts', async () => {
  const proj = createProject({ name: 'AI 原包无损编辑 DOCX 与 PPTX 测试' });

  // 1. Create a DOCX and inject cross-run split text + custom header part
  const createdDocx = await callTool('office_file_edit', {
    title: 'Hospital_Protocol_v1',
    markdown: '# Clinical Protocol\n\nTarget enrollment: 120 patients.'
  }, proj.id);
  const docxId = createdDocx.file.id;
  const docxPath = path.join(blobDir, docxId);

  const dZip = await JSZip.loadAsync(readFileSync(docxPath));
  dZip.file('word/header1.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:p><w:r><w:t>Protocol Header v1.0</w:t></w:r></w:p>
</w:hdr>`);
  dZip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:r><w:t xml:space="preserve">Submitted to </w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>Journal </w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>of </w:t></w:r>
      <w:r><w:rPr><w:b/></w:rPr><w:t>Oncology</w:t></w:r>
      <w:r><w:t xml:space="preserve"> in 2026.</w:t></w:r>
    </w:p>
    <w:sectPr/>
  </w:body>
</w:document>`);
  writeFileSync(docxPath, await dZip.generateAsync({ type: 'nodebuffer' }));

  const editedDocx = await callTool('office_file_edit', {
    file_id: docxId,
    replacements: [
      { old_text: 'Journal of Oncology', new_text: 'Translational Medicine Journal' },
      { old_text: 'Protocol Header v1.0', new_text: 'Protocol Header v1.0.1' }
    ],
    append_markdown: '## Ethics Statement\n\nApproved by institutional review board.'
  }, proj.id);

  assert.equal(editedDocx.mode, 'in_place_openxml_edit');
  assert.equal(editedDocx.appended, true);

  const readBackDocx = await callTool('file_read', { file_id: docxId }, proj.id);
  assert.match(readBackDocx.text, /Submitted to Translational Medicine Journal in 2026\./);
  assert.match(readBackDocx.text, /Ethics Statement/);
  assert.match(readBackDocx.text, /Approved by institutional review board\./);

  const verifyZip = await JSZip.loadAsync(readFileSync(docxPath));
  const headerXml = await verifyZip.file('word/header1.xml').async('string');
  assert.match(headerXml, /Protocol Header v1\.0\.1/);
  const bodyXmlAfter = await verifyZip.file('word/document.xml').async('string');
  // Bold run property on the replaced span is preserved and sectPr stays at the end of body
  assert.match(bodyXmlAfter, /<w:b\/>[\s\S]*?Translational Medicine Journal/);
  assert.ok(bodyXmlAfter.indexOf('Approved by institutional review board.') < bodyXmlAfter.lastIndexOf('<w:sectPr'));

  // 2. Build a 2-slide PPTX and perform slide-scoped cross-run replacement on Slide 1 only
  const builtPptx = await callTool('presentation_build', {
    title: 'Cohort_Progress_Deck',
    theme: 'nature_emerald',
    slides: [
      { layout: 'cover', title: 'Interim Cohort Report Draft', subtitle: 'Version 1.0' },
      { layout: 'bullets', title: 'Slide Two Summary', bullets: ['Interim Cohort Report Draft remains unchanged on slide 2'] }
    ]
  }, proj.id);

  const editedPptx = await callTool('office_file_edit', {
    file_id: builtPptx.id,
    slide_numbers: [1],
    replacements: [
      { old_text: 'Interim Cohort Report Draft', new_text: 'Final Validated Cohort Report' }
    ]
  }, proj.id);
  assert.equal(editedPptx.mode, 'in_place_openxml_edit');

  const readBackPptx = await callTool('file_read', { file_id: builtPptx.id }, proj.id);
  const [slide1Block, slide2Block] = readBackPptx.text.split('--- Slide 2 ---');
  assert.match(slide1Block, /Final Validated Cohort Report/);
  assert.match(slide2Block, /Interim Cohort Report Draft remains unchanged on slide 2/);
});

test('1:1 bilingual sync handles English->Chinese number word-order reversal (15 of 60 -> 60 中的 15), spelled-out numbers, and SSE /responses streams', async t => {
  const proj = createProject({ name: '英文CoverLetter双语逆向翻译测试' });
  const enCover = [
    '# Cover Letter',
    '',
    'In 15 of 60 follow-up .docx reports (-25.0% revision time), counts matched R 4.6.2 ground truth across five cloud models and 12,500 episodes [1].'
  ].join('\n');

  const doc = await callTool('document_create', {
    title: 'Cover_Letter_EN',
    text: enCover
  }, proj.id);

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8899/v1',
    model: 'sage-sse-translator',
    requiresApiKey: false,
    wireApi: 'responses',
    reasoningEffort: 'high'
  });

  const mock = t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const parsed = JSON.parse(body);
    // Translation caps high reasoning effort to low for fast response
    assert.equal(parsed.reasoning?.effort, 'low');
    const userContent = parsed.input[1].content;
    if (!userContent.startsWith('[')) {
      // Simulate Pass 1 converting "five" -> "5" (which triggers Pass 2 protected-fragment fallback)
      const ssePayload = [
        `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: '# 投稿信\n\n在 60 份随访 .docx 报告中的 15 份（修订时间缩短 25.0%）中，5 个云模型在 12500 个场次中与 R 4.6.2 真值一致 [1]。' })}`,
        'data: [DONE]',
        ''
      ].join('\n\n');
      return new Response(ssePayload, {
        status: 200,
        headers: { 'content-type': 'text/event-stream; charset=utf-8' }
      });
    }
    // Pass 2: verify reordered placeholders (⟦M1⟧ before ⟦M0⟧) + "five" -> "5" succeed cleanly
    const frags = JSON.parse(userContent);
    assert.equal(frags.length, 2);
    const translatedFrags = [
      '投稿信',
      '在 ⟦M1⟧ 份随访 .docx 报告中的 ⟦M0⟧ 份（修订时间缩短 ⟦M2⟧）中，5 个云模型在 ⟦M4⟧ 个场次中与 R ⟦M3⟧ 真值一致 ⟦M5⟧。'
    ];
    return Response.json({ output_text: JSON.stringify(translatedFrags) });
  });

  try {
    const synced = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'target_to_source',
      sourceLang: 'zh-CN',
      targetLang: 'en-US'
    }, 'human');
    assert.equal(mock.mock.callCount(), 2);
    assert.match(synced.bilingual.sourceMarkdown, /在 60 份随访 \.docx 报告中的 15 份/);
    assert.match(synced.bilingual.sourceMarkdown, /12,500/);
    assert.match(synced.bilingual.sourceMarkdown, /\[1\]/);
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('Primary/Secondary manuscript workflow supports default language pairing (zh<->en, ja->zh), language-aware swap, and Primary/Secondary export to Downloads or Project', async t => {
  const proj = createProject({ name: '主副文稿平权双语与双路导出测试' });

  // 1. Chinese Primary defaults to English Secondary (without overwriting Primary)
  const zhDoc = await callTool('document_create', {
    title: '胶质瘤随访研究稿',
    text: '## 研究结论\n\n纳入 42 例独立患者，中位总生存期显著延长 [1]。'
  }, proj.id);

  const zhInited = await bilingualSyncDocument(proj.id, zhDoc.id, {
    direction: 'init_primary_secondary'
  }, 'human');
  assert.equal(zhInited.bilingual.mode, 'primary_secondary');
  assert.equal(zhInited.bilingual.primaryLang, 'zh-CN');
  assert.equal(zhInited.bilingual.secondaryLang, 'en-US');
  assert.equal(zhInited.bilingual.secondaryMarkdown, '');

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8899/v1',
    model: 'sage-primary-secondary',
    requiresApiKey: false,
    wireApi: 'chat_completions'
  });

  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const parsed = JSON.parse(body);
    const sys = parsed.messages?.[0]?.content || '';
    if (sys.includes('日本語 (Japanese)') && sys.includes('简体中文 (Chinese)')) {
      return Response.json({
        choices: [{ message: { content: '## 临床队列摘要\n\n在 27 例患者中确认了治疗获益。' }, finish_reason: 'stop' }]
      });
    }
    return Response.json({
      choices: [{ message: { content: '## Study Conclusion\n\nAmong 42 independent patients, median overall survival improved significantly [1].' }, finish_reason: 'stop' }]
    });
  });

  try {
    // Translate Primary (zh-CN) -> Secondary (en-US): Primary stays Chinese, Secondary becomes English
    const zhTranslated = await callTool('document_bilingual_sync', {
      document_id: zhDoc.id,
      direction: 'primary_to_secondary'
    }, proj.id);
    assert.equal(zhTranslated.bilingual.primaryLang, 'zh-CN');
    assert.equal(zhTranslated.bilingual.secondaryLang, 'en-US');

    const zhStored = store.get('document', zhDoc.id);
    assert.match(tiptapDocToMarkdown(zhStored.content), /纳入 42 例独立患者/);
    assert.match(zhStored.bilingual.secondaryMarkdown, /Among 42 independent patients/);

    // Export Primary vs Secondary directly (Downloads stream + Project file)
    const primaryMdExport = await exportManuscriptByFormat(zhDoc.id, 'md', { variant: 'primary' });
    assert.equal(primaryMdExport.variant, 'primary');
    assert.match(primaryMdExport.buffer.toString('utf8'), /纳入 42 例独立患者/);
    assert.doesNotMatch(primaryMdExport.buffer.toString('utf8'), /Among 42 independent patients/);

    const secondaryDocxExport = await exportManuscriptByFormat(zhDoc.id, 'docx', { variant: 'secondary' });
    assert.equal(secondaryDocxExport.variant, 'secondary');
    assert.equal(secondaryDocxExport.filenameBase, '胶质瘤随访研究稿_en');
    const secZip = await JSZip.loadAsync(secondaryDocxExport.buffer);
    const secXml = await secZip.file('word/document.xml').async('string');
    assert.match(secXml, /Among 42 independent patients/);

    const savedSecAsset = await callTool('document_export_asset', {
      document_id: zhDoc.id,
      format: 'html',
      variant: 'secondary'
    }, proj.id);
    assert.equal(savedSecAsset.file.title, '胶质瘤随访研究稿_en.html');
    const savedHtml = await callTool('file_read', { file_id: savedSecAsset.file.id }, proj.id);
    assert.match(savedHtml.text, /Among 42 independent patients/);
    const rawSavedHtml = readFileSync(path.join(blobDir, savedSecAsset.file.id), 'utf8');
    assert.match(rawSavedHtml, /lang="en-US"/);

    // Swap Primary <-> Secondary on zh/en document: contents and languages both swap
    await callTool('document_bilingual_sync', {
      document_id: zhDoc.id,
      direction: 'swap_primary_secondary'
    }, proj.id);
    const afterZhEnSwap = store.get('document', zhDoc.id);
    assert.equal(afterZhEnSwap.bilingual.primaryLang, 'en-US');
    assert.equal(afterZhEnSwap.bilingual.secondaryLang, 'zh-CN');
    assert.match(tiptapDocToMarkdown(afterZhEnSwap.content), /Among 42 independent patients/);
    assert.match(afterZhEnSwap.bilingual.secondaryMarkdown, /纳入 42 例独立患者/);

    // 2. Japanese Primary defaults to translating into Chinese (zh-CN), and swapping preserves ja-JP <-> zh-CN!
    const jaDoc = await callTool('document_create', {
      title: '日本臨床コホート報告',
      text: '## 臨床コホート概要\n\n27 名の患者において治療効果が確認された。'
    }, proj.id);
    const jaInited = await bilingualSyncDocument(proj.id, jaDoc.id, {
      direction: 'init_primary_secondary'
    }, 'human');
    assert.equal(jaInited.bilingual.primaryLang, 'ja-JP');
    assert.equal(jaInited.bilingual.secondaryLang, 'zh-CN');

    await bilingualSyncDocument(proj.id, jaDoc.id, {
      direction: 'primary_to_secondary'
    }, 'human');
    const jaSwapped = await bilingualSyncDocument(proj.id, jaDoc.id, {
      direction: 'swap_primary_secondary'
    }, 'human');
    assert.equal(jaSwapped.bilingual.primaryLang, 'zh-CN');
    assert.equal(jaSwapped.bilingual.secondaryLang, 'ja-JP');
    assert.match(tiptapDocToMarkdown(jaSwapped.content), /在 27 例患者中确认了治疗获益/);
    assert.match(jaSwapped.bilingual.secondaryMarkdown, /27 名の患者において/);

    // 3. Legacy unsynced init_from_body duplicate English document migrates cleanly to en-US Primary + empty zh-CN Secondary
    const legacyEn = await callTool('document_create', {
      title: 'Legacy_Cover_Letter',
      text: 'Dear Chief Editor, please consider our clinical cohort manuscript for publication.'
    }, proj.id);
    const legacyInit = await bilingualSyncDocument(proj.id, legacyEn.id, {
      direction: 'init_from_body'
    }, 'human');
    const migrated = normalizePrimarySecondaryBilingual(legacyInit);
    assert.equal(migrated.primaryLang, 'en-US');
    assert.equal(migrated.secondaryLang, 'zh-CN');
    assert.equal(migrated.secondaryMarkdown, '');
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('1:1 primary_to_secondary fallback translates formatted Cover Letter blocks with bold/italic, URLs, emails, and hyphenated model IDs intact', async t => {
  const proj = createProject({ name: '富格式投稿信逐段加锁回退测试' });
  const richEnCover = [
    'Dear Chief Editor and Editorial Team of *Journal of Translational Oncology*,',
    '',
    'Please consider our manuscript entitled **"Longitudinal biomarker stratification in multi-visit clinical cohorts"** as an original **Article** in *Journal of Translational Oncology*.',
    '',
    'At wide budgets **five cloud models completed 92/108 (85.2%) validation tasks with 0 schema errors,** whereas **Qwen3-8B completed 19/24 validation tasks** under protocol `schema_only` (IRB-2026-0108; archive https://doi.org/10.5281/zenodo.1000001 and https://example.org/s/faeb1234567890abcdef with 12 SHA-256 locks; contact lead@research-institute.org).',
    '',
    'Sincerely,'
  ].join('\n');

  const doc = await callTool('document_create', {
    title: 'Rich_Cover_Letter_v5',
    text: richEnCover
  }, proj.id);
  await bilingualSyncDocument(proj.id, doc.id, {
    direction: 'init_primary_secondary',
    secondaryMarkdown: '123\n'
  }, 'human');

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8897/v1',
    model: 'sage-cover-translator',
    requiresApiKey: false,
    wireApi: 'responses',
    reasoningEffort: 'high'
  });

  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const parsed = JSON.parse(body);
    const userContent = parsed.input[1].content;
    if (!userContent.startsWith('[')) {
      // Simulate Pass 1 splitting "Sincerely," into two paragraphs ("此致\n\n敬礼") and turning "0" into "零"
      return Response.json({
        output_text: [
          '尊敬的 *Journal of Translational Oncology* 主编及编辑团队：',
          '',
          '敬请考虑将我们的稿件作为原创论文发表。',
          '',
          '宽预算下五个云端模型实现了零结构错误。',
          '',
          '此致',
          '',
          '敬礼'
        ].join('\n')
      });
    }
    const blocks = JSON.parse(userContent);
    // Block-level masking keeps 4 whole paragraphs instead of shattering inline bold/italic spans or hex URLs
    assert.equal(blocks.length, 4);
    assert.ok(!blocks.includes(' in '), 'inline prepositions between bold/italic spans must not be shattered');
    assert.ok(!blocks.includes(' whereas '), 'inline conjunctions between bold spans must not be shattered');
    assert.ok(!blocks[2].includes('faeb⟦'), 'hex digits inside URLs must be protected atomically');
    assert.ok(!blocks[2].includes('Qwen⟦'), 'hyphenated model identifiers like Qwen3-8B must be protected atomically');
    return Response.json({
      output_text: JSON.stringify([
        '尊敬的 *Journal of Translational Oncology* 主编及编辑部：',
        '敬请考虑将我们题为 **《多访视临床队列中的纵向生物标志物分层研究》** 的稿件作为 *Journal of Translational Oncology* 的原创 **Article** 予以审理。',
        '在宽预算下，**五个云端模型完成了 ⟦M1⟧ 个验证任务中的 ⟦M0⟧ 个（⟦M2⟧），且仅有 ⟦M3⟧ 次结构错误，**而 **⟦M4⟧ 完成了 ⟦M6⟧ 个验证任务中的 ⟦M5⟧ 个**（遵循 ⟦M7⟧ 门控；批件 ⟦M8⟧；归档 ⟦M9⟧ 与 ⟦M10⟧，含 ⟦M11⟧ 项 ⟦M12⟧ 锁定；联系邮箱 ⟦M13⟧）。',
        '此致敬礼，'
      ])
    });
  });

  try {
    const synced = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary'
    }, 'human');
    const sec = synced.bilingual.secondaryMarkdown;
    assert.doesNotMatch(sec, /^123$/m);
    assert.match(sec, /尊敬的 \*Journal of Translational Oncology\* 主编及编辑部/);
    assert.match(sec, /\*\*Article\*\*/);
    assert.match(sec, /Qwen3-8B/);
    assert.match(sec, /`schema_only`/);
    assert.match(sec, /IRB-2026-0108/);
    assert.match(sec, /https:\/\/example\.org\/s\/faeb1234567890abcdef/);
    assert.match(sec, /SHA-256/);
    assert.match(sec, /lead@research-institute\.org/);
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('realtime incremental bilingual sync streams progressive SSE waves and re-translates only modified paragraphs via SHA-256 block cache', async t => {
  const proj = createProject({ name: '实时增量块哈希与流式推送测试' });
  const initialParas = [
    '## Study Background',
    'Paragraph one evaluates 36 independent patients [1].',
    'Paragraph two verifies R 4.6.2 survival curves.',
    'Paragraph three checks schema_only local isolation.',
    'Paragraph four confirms zero invalid exports across 24 runs.'
  ];
  const doc = await callTool('document_create', {
    title: 'Realtime_Incremental_Paper',
    text: initialParas.join('\n\n')
  }, proj.id);
  await bilingualSyncDocument(proj.id, doc.id, {
    direction: 'init_primary_secondary'
  }, 'human');

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8896/v1',
    model: 'fast-mt-stream',
    requiresApiKey: false,
    wireApi: 'chat_completions'
  });

  const streamEvents = [];
  const onBiStream = pkt => {
    if (pkt?.docId === doc.id) streamEvents.push(pkt);
  };
  store.events.on('bilingual_stream', onBiStream);

  const translatedBatchInputs = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const parsed = JSON.parse(body);
    const frags = JSON.parse(parsed.messages[1].content);
    translatedBatchInputs.push(frags);
    const mapped = frags.map(f => `[ZH] ${f}`);
    return Response.json({
      choices: [{ message: { content: JSON.stringify(mapped) }, finish_reason: 'stop' }]
    });
  });

  try {
    // 1. Initial 5-block realtime translation: splits into fast head wave (2 blocks) + tail wave (3 blocks) and emits SSE stream packets
    const firstSync = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary',
      realtime: true
    }, 'human');
    assert.equal(translatedBatchInputs.length, 2, '5 dirty blocks split into 2-block first-paint wave + 3-block wave');
    assert.ok(streamEvents.length >= 2, 'progressive SSE bilingual_stream events emitted per completed wave');
    assert.equal(streamEvents.at(-1).completedBlocks, 5);
    assert.match(firstSync.bilingual.secondaryMarkdown, /\[ZH\] Study Background/);
    assert.match(firstSync.bilingual.secondaryMarkdown, /\[ZH\] Paragraph four confirms/);

    // 2. Edit ONLY Paragraph 2 -> 4 unchanged blocks hit SHA-256 cache in 0ms; ONLY 1 dirty block is sent to model!
    translatedBatchInputs.length = 0;
    streamEvents.length = 0;
    const editedParas = [...initialParas];
    editedParas[2] = 'Paragraph two verifies updated R 4.6.2 Cox hazard ratios across 42 specimens.';
    const { markdownToTiptapDoc } = await import('../server/markdown.mjs');
    const { saveDocument } = await import('../server/domain.mjs');
    saveDocument(doc.id, { content: markdownToTiptapDoc(editedParas.join('\n\n')) }, { expectedVersion: firstSync.version });

    const secondSync = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary',
      realtime: true,
      liveAuto: true
    }, 'human');
    assert.equal(translatedBatchInputs.length, 1, 'only 1 incremental LLM request sent for the single modified paragraph');
    assert.equal(translatedBatchInputs[0].length, 1, 'payload contains solely the 1 modified paragraph');
    assert.match(translatedBatchInputs[0][0], /Cox hazard ratios/);
    assert.match(secondSync.bilingual.secondaryMarkdown, /Cox hazard ratios across 42 specimens/);
    assert.match(secondSync.bilingual.secondaryMarkdown, /\[ZH\] Paragraph one evaluates 36 independent patients \[1\]\./);

    // 3. Reorder existing translated paragraphs without changing text -> 100% cache hit, ZERO LLM calls!
    translatedBatchInputs.length = 0;
    const reordered = [editedParas[0], editedParas[3], editedParas[2], editedParas[1], editedParas[4]];
    saveDocument(doc.id, { content: markdownToTiptapDoc(reordered.join('\n\n')) }, { expectedVersion: secondSync.version });
    const thirdSync = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary',
      realtime: true,
      liveAuto: true
    }, 'human');
    assert.equal(translatedBatchInputs.length, 0, 'reordering already-cached paragraphs requires 0 LLM calls');
    const secLines = thirdSync.bilingual.secondaryMarkdown.trim().split('\n\n');
    assert.match(secLines[1], /schema_only local isolation/);
    assert.match(secLines[2], /Cox hazard ratios/);
  } finally {
    store.events.off('bilingual_stream', onBiStream);
    store.put('settings', 'provider', {});
  }
});

test('dedicated Fast Translation Model in Settings routes bilingual sync independently of Primary Agent Model without leaking keys', async t => {
  const { saveSettings, publicSettings } = await import('../server/domain.mjs');
  const { testProvider } = await import('../server/agent.mjs');
  const proj = createProject({ name: '快慢双模型解耦路由测试' });
  const doc = await callTool('document_create', {
    title: 'Dual_Model_Routing_Note',
    text: 'Cohort included 27 independent patients.'
  }, proj.id);
  await bilingualSyncDocument(proj.id, doc.id, { direction: 'init_primary_secondary' }, 'human');

  try {
    // 1. Configure Primary Research Agent Model
    saveSettings({
      baseUrl: 'https://api.primary-agent.example/v1',
      model: 'gpt-6.2-sol',
      apiKey: 'key-secret-primary-9999',
      wireApi: 'responses',
      reasoningEffort: 'xhigh',
      requiresApiKey: true
    });

    // 2. Configure Dedicated Fast Translation Model
    const afterTrans = saveSettings({
      target: 'translation',
      enabled: true,
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'translategemma:latest',
      apiKey: 'key-secret-trans-8888',
      wireApi: 'chat_completions',
      reasoningEffort: 'default',
      requiresApiKey: false
    });

    assert.equal(afterTrans.model, 'gpt-6.2-sol', 'Primary Agent model remains unchanged');
    assert.equal(afterTrans.translation.enabled, true);
    assert.equal(afterTrans.translation.usingDedicated, true);
    assert.equal(afterTrans.translation.model, 'translategemma:latest');
    assert.equal(afterTrans.translation.effectiveModel, 'translategemma:latest');
    const serializedPub = JSON.stringify(publicSettings());
    assert.ok(!serializedPub.includes('key-secret-primary-9999'), 'primary API key never leaks');
    assert.ok(!serializedPub.includes('key-secret-trans-8888'), 'translation API key never leaks');

    const hitUrls = [];
    t.mock.method(globalThis, 'fetch', async (url, { body }) => {
      hitUrls.push(String(url));
      const parsed = JSON.parse(body);
      if (String(url).includes('11434')) {
        if (parsed.messages?.[0]?.content === '请只回复：连接成功') {
          return Response.json({ choices: [{ message: { content: '连接成功' } }] });
        }
        return Response.json({ choices: [{ message: { content: '队列共纳入 27 例独立患者。' }, finish_reason: 'stop' }] });
      }
      return Response.json({ output_text: '主模型回退译文：共纳入 27 例独立患者。' });
    });

    const probeOut = await testProvider('translation');
    assert.equal(probeOut.ok, true);
    assert.equal(publicSettings().translation.connectionStatus, 'connected');

    const syncedDedicated = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary'
    }, 'human');
    assert.equal(syncedDedicated.bilingual.engine, 'llm:translategemma:latest');
    assert.match(syncedDedicated.bilingual.secondaryMarkdown, /队列共纳入 27 例独立患者/);
    assert.ok(hitUrls.every(u => u.includes('11434')), 'all translation calls routed to dedicated fast MT endpoint');

    // 3. Switch translation routing back to "Follow Primary" -> seamlessly uses Primary Agent model
    const afterFollow = saveSettings({ target: 'translation', enabled: false });
    assert.equal(afterFollow.translation.enabled, false);
    assert.equal(afterFollow.translation.usingDedicated, false);
    assert.equal(afterFollow.translation.effectiveModel, 'gpt-6.2-sol');

    const syncedFallback = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary'
    }, 'human');
    assert.equal(syncedFallback.bilingual.engine, 'llm:gpt-6.2-sol');
    assert.match(syncedFallback.bilingual.secondaryMarkdown, /主模型回退译文/);
  } finally {
    store.put('settings', 'provider', {});
    store.put('settings', 'translation_provider', {});
    store.put('settings', 'provider_profiles', { profiles: {} });
  }
});

test('local fast MT pre-flight checks gate insufficient hardware/runtime/disk and one-click deploy streams pull, smoke-tests, and activates model', async t => {
  const { inspectLocalMtEnvironment, deployLocalMtModel, validateModelTag } = await import('../server/local-mt.mjs');
  const { saveSettings, publicSettings } = await import('../server/domain.mjs');

  // 1. Strict model tag validation blocks traversal / shell characters
  assert.throws(() => validateModelTag('bad model; rm -rf /'), /非法字符/);
  assert.throws(() => validateModelTag('../secret'), /非法字符/);
  assert.equal(validateModelTag('modelscope.cn/Qwen/Qwen2.5-3B-Instruct-GGUF'), 'modelscope.cn/Qwen/Qwen2.5-3B-Instruct-GGUF');

  // 2. Pre-flight check blocks when Ollama is missing, when disk is full, or when RAM/VRAM are too low
  const noRuntimeEnv = await inspectLocalMtEnvironment({
    ollamaBin: null,
    liveService: { online: false, models: [] },
    gpu: { detected: true, accelerated: true, vendor: 'nvidia', name: 'RTX GPU', vramTotalGB: 12, vramFreeGB: 10 },
    totalRamGB: 32,
    freeRamGB: 20,
    disk: { path: '/models', freeGB: 50, totalGB: 200 }
  });
  assert.equal(noRuntimeEnv.overallReady, false);
  assert.ok(noRuntimeEnv.catalog.every(m => !m.compatibility.canDeploy));

  const lowSpecEnv = await inspectLocalMtEnvironment({
    ollamaBin: '/usr/bin/ollama',
    ollamaVersion: '0.40.21',
    liveService: { online: true, models: [] },
    gpu: { detected: false, accelerated: false, vendor: 'cpu_only', name: 'CPU', vramTotalGB: 0, vramFreeGB: 0 },
    totalRamGB: 8.0,
    freeRamGB: 4.5,
    disk: { path: '/models', freeGB: 4.2, totalGB: 100 }
  });
  const qwen3b = lowSpecEnv.catalog.find(m => m.id === 'qwen25-3b-ms');
  const qwen8b = lowSpecEnv.catalog.find(m => m.id === 'qwen3-8b-ms');
  assert.equal(qwen3b.compatibility.canDeploy, true, '3B model (~2GB) passes on 8GB RAM + 4.2GB free disk in CPU mode');
  assert.equal(qwen3b.compatibility.tier, 'compatible_cpu');
  assert.equal(qwen8b.compatibility.canDeploy, false, '8B model (~5GB) blocked by insufficient disk & RAM pre-flight');

  await assert.rejects(
    deployLocalMtModel(
      { model: 'modelscope.cn/Qwen/Qwen3-8B-GGUF' },
      {
        ollamaApiBase: 'http://127.0.0.1:19434',
        envOverrides: {
          ollamaBin: '/usr/bin/ollama',
          ollamaVersion: '0.40.21',
          liveService: { online: true, models: [] },
          gpu: { detected: false, accelerated: false, vendor: 'cpu_only', name: 'CPU', vramTotalGB: 0, vramFreeGB: 0 },
          totalRamGB: 4.0,
          freeRamGB: 1.5,
          disk: { path: '/models', freeGB: 50, totalGB: 100 }
        }
      }
    ),
    /环境预检未通过/
  );

  // 3. One-click deploy succeeds when pre-flight passes: streams /api/pull progress, strips <think> in warmup test, and activates translation_provider
  saveSettings({
    baseUrl: 'https://api.primary-agent.example/v1',
    model: 'gpt-6.2-sol',
    apiKey: 'key-primary-keep',
    wireApi: 'responses',
    requiresApiKey: true
  });

  const deployEvents = [];
  const onDeployEv = pkt => deployEvents.push(pkt);
  store.events.on('local_mt_deploy', onDeployEv);

  let pulled = false;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = String(url);
    if (u.endsWith('/api/tags')) {
      return Response.json({
        models: pulled ? [{ name: 'modelscope.cn/Qwen/Qwen3-4B-GGUF:latest', size: 2600000000 }] : []
      });
    }
    if (u.endsWith('/api/pull')) {
      const ndjson = [
        JSON.stringify({ status: 'pulling manifest' }),
        JSON.stringify({ status: 'downloading', completed: 1300000000, total: 2600000000 }),
        JSON.stringify({ status: 'downloading', completed: 2600000000, total: 2600000000 }),
        JSON.stringify({ status: 'success' })
      ].join('\n') + '\n';
      pulled = true;
      return new Response(ndjson, { status: 200, headers: { 'Content-Type': 'application/x-ndjson' } });
    }
    if (u.endsWith('/v1/chat/completions')) {
      const body = JSON.parse(init.body);
      assert.equal(body.reasoning_effort, 'none', 'Ollama smoke test disables reasoning budget exhaustion via reasoning_effort: none');
      return Response.json({
        choices: [{ message: { content: '<think>\n</think>\n该队列共纳入 27 例独立患者。' } }]
      });
    }
    throw new Error(`Unexpected URL ${u}`);
  });

  try {
    const deployed = await deployLocalMtModel(
      { model: 'modelscope.cn/Qwen/Qwen3-4B-GGUF' },
      {
        ollamaApiBase: 'http://127.0.0.1:19434',
        ensureService: async () => ({ online: true, models: [] }),
        envOverrides: {
          ollamaBin: '/usr/bin/ollama',
          ollamaVersion: '0.40.21',
          liveService: { online: true, models: [] },
          gpu: { detected: true, accelerated: true, vendor: 'nvidia', name: 'RTX 5090', vramTotalGB: 32, vramFreeGB: 28 },
          totalRamGB: 64,
          freeRamGB: 40,
          disk: { path: '/models', freeGB: 120, totalGB: 500 }
        }
      }
    );

    assert.equal(deployed.ok, true);
    assert.equal(deployed.model, 'modelscope.cn/Qwen/Qwen3-4B-GGUF:latest');
    assert.equal(deployed.sampleTranslation, '该队列共纳入 27 例独立患者。');
    assert.ok(deployEvents.some(e => e.stage === 'pulling' && e.percent >= 50), 'emits live download progress');
    assert.ok(deployEvents.some(e => e.stage === 'done' && e.percent === 100), 'emits completion event');

    const pub = publicSettings();
    assert.equal(pub.model, 'gpt-6.2-sol', 'Primary Research Agent model untouched');
    assert.equal(pub.translation.usingDedicated, true);
    assert.equal(pub.translation.model, 'modelscope.cn/Qwen/Qwen3-4B-GGUF:latest');
    assert.equal(pub.translation.connectionStatus, 'connected');
  } finally {
    store.events.off('local_mt_deploy', onDeployEv);
    store.put('settings', 'provider', {});
    store.put('settings', 'translation_provider', {});
    store.put('settings', 'provider_profiles', { profiles: {} });
  }
});

test('bilingual reading assist segments academic abbreviations without false splits and aligns 1:1 / 1:2 cross-lingual sentences & shifted blocks', async () => {
  const {
    segmentAcademicSentences,
    alignSentenceSpans,
    findSentenceIndexAtChar,
    alignTopBlockIndex,
    extractHardAnchors,
    computeInfoWeight
  } = await import('../src/bilingual-align.ts');

  const enPara =
    'Biomarker profiling requires longitudinal verification [1]. However, in 15 of 60 follow-up .docx reports (e.g., Dr. Li et al., Fig. 1a vs. Table 2), two-decimal means matched revised R 4.6.2 outputs (P = 0.003). Therefore, lineage verification is essential.';
  const zhParaSplit =
    '生物标志物分析需要纵向核验 [1]。然而，在 60 份随访 .docx 报告中有 15 份（如李博士等，图 1a 对比表 2）出现了更新。其两位小数均值仍与修订后的 R 4.6.2 输出吻合（P = 0.003）。因此，血缘核验至关重要。';

  const enSpans = segmentAcademicSentences(enPara, 'en-US');
  const zhSpans = segmentAcademicSentences(zhParaSplit, 'zh-CN');

  // Academic abbreviations (e.g., Dr., et al., Fig., vs., .docx, 4.6.2, 0.003) must NOT split sentence 2
  assert.equal(enSpans.length, 3, 'English paragraph splits cleanly into 3 academic sentences');
  assert.equal(zhSpans.length, 4, 'Chinese paragraph splits into 4 sentences where middle sentence was split in 2');

  const aligned = alignSentenceSpans(enSpans, zhSpans);
  assert.deepEqual(aligned.srcToTgt[0], { fromIdx: 0, toIdx: 0 }, 'Sentence 1 aligns 1:1 via [1]');
  assert.deepEqual(aligned.srcToTgt[1], { fromIdx: 1, toIdx: 2 }, 'English sentence 2 aligns 1:2 to Chinese sentences 2 & 3 via 15/60/4.6.2/0.003');
  assert.deepEqual(aligned.srcToTgt[2], { fromIdx: 3, toIdx: 3 }, 'Final sentence aligns 1:1');
  assert.deepEqual(aligned.tgtToSrc[1], { fromIdx: 1, toIdx: 1 }, 'Reverse lookup from Chinese sentence 2 points back to English sentence 2');
  assert.deepEqual(aligned.tgtToSrc[2], { fromIdx: 1, toIdx: 1 }, 'Reverse lookup from Chinese sentence 3 points back to English sentence 2');

  const rPos = enPara.indexOf('R 4.6.2');
  assert.equal(findSentenceIndexAtChar(enSpans, rPos), 1);

  // Mid-edit top-level block alignment when user inserts a new paragraph at index 1 in Primary before auto-sync runs
  const makeDesc = (index, type, text) => ({
    index,
    type,
    text,
    anchors: extractHardAnchors(text),
    infoWeight: computeInfoWeight(text)
  });
  const priBlocks = [
    makeDesc(0, 'heading', 'Results [1]'),
    makeDesc(1, 'paragraph', 'Newly typed draft paragraph without translation yet.'),
    makeDesc(2, 'paragraph', 'Cohort included 128 patients on Qwen3-8B.'),
    makeDesc(3, 'table', 'Age | 54.2 | P = 0.012')
  ];
  const secBlocks = [
    makeDesc(0, 'heading', '研究结果 [1]'),
    makeDesc(1, 'paragraph', '队列共纳入 128 例患者，基于 Qwen3-8B。'),
    makeDesc(2, 'table', '年龄 | 54.2 | P = 0.012')
  ];
  assert.equal(alignTopBlockIndex(0, priBlocks, secBlocks), 0);
  assert.equal(alignTopBlockIndex(2, priBlocks, secBlocks), 1, 'Shifted paragraph after insertion still maps to its exact translated paragraph');
  assert.equal(alignTopBlockIndex(3, priBlocks, secBlocks), 2, 'Shifted clinical table maps to translated table');
});

test('blockScope surgical single-paragraph sync updates only the edited paragraph in 1 model call while preserving hand-polished neighbors in both directions', async t => {
  const proj = createProject({ name: 'SingleBlockSync_' + Date.now() });
  const doc = await callTool('document_create', {
    title: 'Surgical_Block_Sync_Paper',
    text: [
      'First paragraph stays untouched.',
      'Second paragraph revised to 85.2% concordance across 108 runs [1].',
      'Third paragraph remains original.'
    ].join('\n\n')
  }, proj.id);

  // Simulate an existing Secondary manuscript with custom hand-polished translations on blocks 0 and 2 (no cache file!)
  const handPolishedSec = [
    '人工精修的第一段译文（绝不可被覆盖）。',
    '旧版第二段译文。',
    '人工精修的第三段译文（绝不可被覆盖）。'
  ].join('\n\n');

  const initialized = await bilingualSyncDocument(proj.id, doc.id, {
    direction: 'init_primary_secondary',
    primaryLang: 'en-US',
    secondaryLang: 'zh-CN',
    secondaryMarkdown: handPolishedSec
  }, 'human');

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8895/v1',
    model: 'surgical-mt',
    requiresApiKey: false,
    wireApi: 'chat_completions'
  });

  const modelBatches = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const parsed = JSON.parse(body);
    const frags = JSON.parse(parsed.messages[1].content);
    modelBatches.push(frags);
    const mapped = frags.map(f => `[单段新译] ${f}`);
    return Response.json({
      choices: [{ message: { content: JSON.stringify(mapped) }, finish_reason: 'stop' }]
    });
  });

  try {
    // 1. Primary -> Secondary single-block sync on block 1 ONLY
    const afterPriBlock = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary',
      primaryLang: 'en-US',
      secondaryLang: 'zh-CN',
      blockScope: { sourceBlockIndex: 1, targetBlockIndex: 1 },
      expectedVersion: initialized.version
    }, 'human');

    assert.equal(modelBatches.length, 1, 'strictly 1 lightweight model request');
    assert.equal(modelBatches[0].length, 1, 'only the single modified paragraph was sent');
    const secParas = afterPriBlock.bilingual.secondaryMarkdown.trim().split(/\n{2,}/);
    assert.equal(secParas.length, 3);
    assert.equal(secParas[0], '人工精修的第一段译文（绝不可被覆盖）。', 'hand-polished block 0 preserved verbatim');
    assert.match(secParas[1], /\[单段新译\].*85\.2%.*108.*\[1\]/, 'block 1 surgically updated with citations & numbers intact');
    assert.equal(secParas[2], '人工精修的第三段译文（绝不可被覆盖）。', 'hand-polished block 2 preserved verbatim');

    // 2. Secondary -> Primary reverse single-block sync on block 2 ONLY
    modelBatches.length = 0;
    const editedSecParas = [...secParas];
    editedSecParas[2] = '副文稿第三段手动改写：纳入 48 例独立患者。';
    const afterSecBlock = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'secondary_to_primary',
      primaryLang: 'en-US',
      secondaryLang: 'zh-CN',
      secondaryMarkdown: editedSecParas.join('\n\n'),
      blockScope: { sourceBlockIndex: 2, targetBlockIndex: 2 },
      expectedVersion: afterPriBlock.version
    }, 'human');

    assert.equal(modelBatches.length, 1, 'strictly 1 reverse single-block request');
    const priParas = tiptapDocToMarkdown(afterSecBlock.content).trim().split(/\n{2,}/);
    assert.equal(priParas[0], 'First paragraph stays untouched.');
    assert.equal(priParas[1], 'Second paragraph revised to 85.2% concordance across 108 runs [1].');
    assert.match(priParas[2], /\[单段新译\].*48/, 'only Primary block 2 updated in-place');
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('dense multi-sentence paragraphs (>=25 numeric/identifier anchors) proactively shard by academic sentence and rescue dense semicolon clauses on lightweight 8B models', async t => {
  const { segmentAcademicSentences } = await import('../src/bilingual-align.ts');

  // 1. Regression check for academic sentence splitter: capital words after ". " ("Which", "In") must NOT be misclassified as file extensions
  const splitCheck = segmentAcademicSentences(
    'Patient records stay on hospital hardware. Which tasks can clinicians delegate? In ClinSaber, verified .docx deliverables rose (Fig. 3b).',
    'en-US'
  );
  assert.equal(splitCheck.length, 3, '3 distinct sentences while keeping .docx and Fig. 3b intact');

  // 2. Dense 28-anchor clinical abstract paragraph + 15-anchor single semicolon-chained sentence
  const denseAbstractPara = [
    'Clinical cohort studies evolve as investigators revise endpoints while patient records stay on hospital hardware.',
    'During synthetic cohort revisions, **18 of 72 outdated .docx reports** matched revised counts despite changed participants (Fig. 1b).',
    'Listing affected outputs raised matched-budget updates by +20.2 to +25.0 percentage points across 16 suites [1].',
    'On local Qwen3-8B, dependency listings raised deliverable completions from 0 to 15 of 24 permitted tasks, while unauthorized exports on 24 prohibited tasks stayed at 1 before rising to 14 at wider budgets.',
    'Across 288 frozen prefixes, five cloud models repaired 103 of 120 deliverable tasks with 0 prohibited exports on 120 tasks (98 of 120 clinician-calibrated holds), whereas Qwen3-8B repaired 21 of 24 tasks yet exported 20 of 24 prohibited reports (blocking 10 overrides, losing 12 repairs, and leaving 10 false clearances).'
  ].join(' ');

  const denseSemicolonSentence =
    'Across 48 modified tasks, fail-open rules cleared 24/24 repairs (10/12 binary; 6/12 full-rubric); fail-closed rules blocked 14/24 tasks (58.3% withheld); clinician audit confirmed 89/90 holds [2].';

  const proj = createProject({ name: 'DensePlaceholderSharding_' + Date.now() });
  const doc = await callTool('document_create', {
    title: 'Dense_28_Anchor_Cover_Letter',
    text: `${denseAbstractPara}\n\n${denseSemicolonSentence}`
  }, proj.id);

  await bilingualSyncDocument(proj.id, doc.id, {
    direction: 'init_primary_secondary',
    primaryLang: 'en-US',
    secondaryLang: 'zh-CN'
  }, 'human');

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8896/v1',
    model: 'qwen3-8b-sim',
    requiresApiKey: false,
    wireApi: 'chat_completions',
    reasoningEffort: 'none'
  });

  const batchSizesSeen = [];
  const maxPlaceholderIdxPerEntry = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const parsed = JSON.parse(body);
    const arr = JSON.parse(parsed.messages[1].content);
    batchSizesSeen.push(arr.length);
    for (const entry of arr) {
      const indices = (entry.match(/⟦M(\d+)⟧/g) || []).map(tok => Number(tok.slice(2, -1)));
      maxPlaceholderIdxPerEntry.push(indices.length ? Math.max(...indices) : -1);
    }
    // Simulate lightweight 8B model failure mode: if ANY single entry contains >= 13 placeholders at once, drop ⟦M8⟧!
    const out = arr.map(entry => {
      const count = (entry.match(/⟦M\d+⟧/g) || []).length;
      if (count >= 13) {
        return `[超载丢锚点] ${entry.replace('⟦M8⟧', '')}`;
      }
      return `[译] ${entry}`;
    });
    return Response.json({
      choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }]
    });
  });

  try {
    const synced = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary',
      primaryLang: 'en-US',
      secondaryLang: 'zh-CN',
      realtime: true
    }, 'human');

    assert.ok(
      batchSizesSeen[0] >= 5,
      '28-anchor multi-sentence paragraph was proactively sharded into low-density sentences/clauses on the very first call'
    );
    assert.ok(
      batchSizesSeen.includes(3),
      '15-anchor single semicolon sentence was rescued via 3-clause sharding when 1-entry translation dropped ⟦M8⟧'
    );
    const secBlocks = synced.bilingual.secondaryMarkdown.trim().split(/\n{2,}/);
    assert.equal(secBlocks.length, 2, '1:1 top-level paragraph count preserved after sentence-sharded reassembly');
    assert.match(secBlocks[0], /\*\*.*18.*72.*\.docx.*\*\*/, 'inline bold around protected numbers & .docx preserved');
    assert.match(secBlocks[0], /Qwen3-8B.*21.*24.*20.*24.*10.*12.*10/, 'all 28 statistical anchors & model IDs preserved verbatim');
    assert.match(secBlocks[1], /48.*24\/24.*58\.3%.*89\/90.*\[2\]/, 'single ultra-dense semicolon sentence rescued via top-level clause sharding');
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('context-visible fact-verified rescue recovers from blind ⟦Mk⟧ CI placeholder drops, strictly blocks real number tampering, and persists progressive block cache', async t => {
  const proj = createProject({ name: 'ContextVisibleFactRescue_' + Date.now() });
  const ciPara1 =
    'Unblinded six-item TLX workload scores [29] fell by 24.6 points from 62.4 to 37.8 (95% CI -31.2 to -18.0, lower in 14/14 clinicians under A0; https://doi.org/10.1038/s42256-026-00001-x).';
  const ciPara2 =
    'Secondary revision time dropped by 177.4 s (95% CI -52.3% to -31.8%, P = 0.00012).';

  const doc = await callTool('document_create', {
    title: 'CI_Blind_Placeholder_Rescue_Test',
    text: `${ciPara1}\n\n${ciPara2}`
  }, proj.id);

  await bilingualSyncDocument(proj.id, doc.id, {
    direction: 'init_primary_secondary',
    primaryLang: 'en-US',
    secondaryLang: 'zh-CN'
  }, 'human');

  store.put('settings', 'provider', {
    baseUrl: 'http://127.0.0.1:8894/v1',
    model: 'qwen3-8b-ci-sim',
    requiresApiKey: false,
    wireApi: 'chat_completions',
    reasoningEffort: 'none'
  });

  let tamperPara2 = false;
  let unmaskedRetrySawMissingA0 = false;
  const seenInputs = [];

  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    const parsed = JSON.parse(body);
    const sysText = parsed.messages[0].content;
    const arr = JSON.parse(parsed.messages[1].content);
    seenInputs.push(...arr);

    const out = arr.map(entry => {
      // Simulate real Qwen3-8B failure on blind "⟦Mk⟧ CI": replaces blind token before CI with literal "95% CI"!
      if (/⟦M\d+⟧\s*CI\b/.test(entry)) {
        return entry.replace(/⟦M\d+⟧\s*CI\b/, '95% CI');
      }
      // Context-visible rescue call (numbers visible, only URL masked as ⟦M0⟧)
      if (entry.includes('95% CI -31.2 to -18.0')) {
        if (/omitted required.*token\(s\): A0/.test(sysText)) {
          unmaskedRetrySawMissingA0 = true;
          return '六项 TLX 工作负荷评分 [29] 从 62.4 降至 37.8，下降 24.6 分（95% CI -31.2 至 -18.0，在 A0 下 14/14 名临床医生均降低；⟦M0⟧）。';
        }
        // First context-visible pass deliberately omits "A0" to test diff-guided surgical retry
        return '六项 TLX 工作负荷评分 [29] 从 62.4 降至 37.8，下降 24.6 分（95% CI -31.2 至 -18.0，14/14 名临床医生均降低；⟦M0⟧）。';
      }
      if (entry.includes('95% CI -52.3% to -31.8%')) {
        if (tamperPara2) {
          // Deliberate statistical tampering (-52.3% -> -99.9%) MUST still fail closed!
          return '次要修订时间缩短 177.4 秒（95% CI -99.9% 至 -31.8%，P = 0.00012）。';
        }
        return '次要修订时间缩短 177.4 秒（95% CI -52.3% 至 -31.8%，P = 0.00012）。';
      }
      return `[译] ${entry}`;
    });

    return Response.json({
      choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }]
    });
  });

  try {
    // 1. Both paragraphs rescue cleanly when numbers match source facts (including diff-guided retry for missing A0)
    const synced = await bilingualSyncDocument(proj.id, doc.id, {
      direction: 'primary_to_secondary',
      primaryLang: 'en-US',
      secondaryLang: 'zh-CN',
      realtime: true
    }, 'human');

    assert.equal(unmaskedRetrySawMissingA0, true, 'diff-guided retry explicitly named omitted token A0');
    assert.match(synced.bilingual.secondaryMarkdown, /95% CI -31\.2 至 -18\.0.*A0.*14\/14.*s42256-026-00001-x/);
    assert.match(synced.bilingual.secondaryMarkdown, /177\.4.*95% CI -52\.3% 至 -31\.8%.*0\.00012/);

    // 2. Real statistical tampering in context-visible rescue STILL fails closed, while progressive cache keeps valid blocks
    const doc2 = await callTool('document_create', {
      title: 'CI_Tamper_Guard_Test',
      text: `${ciPara1}\n\n# Section 2\n\n# Section 3\n\n${ciPara2}`
    }, proj.id);
    await bilingualSyncDocument(proj.id, doc2.id, {
      direction: 'init_primary_secondary',
      primaryLang: 'en-US',
      secondaryLang: 'zh-CN'
    }, 'human');

    tamperPara2 = true;
    await assert.rejects(
      bilingualSyncDocument(proj.id, doc2.id, {
        direction: 'primary_to_secondary',
        primaryLang: 'en-US',
        secondaryLang: 'zh-CN',
        realtime: true
      }, 'human'),
      /逐段译文改变了引文或统计占位符/
    );

    // Fix tampering and re-run: block 0 (ciPara1) was already saved in progressive block cache!
    tamperPara2 = false;
    seenInputs.length = 0;
    const recovered = await bilingualSyncDocument(proj.id, doc2.id, {
      direction: 'primary_to_secondary',
      primaryLang: 'en-US',
      secondaryLang: 'zh-CN',
      realtime: true
    }, 'human');
    assert.ok(
      !seenInputs.some(inp => inp.includes('TLX workload scores')),
      'already-completed chunk 0 was served from progressive .bi-cache.json without re-translating'
    );
    assert.match(recovered.bilingual.secondaryMarkdown, /95% CI -52\.3% 至 -31\.8%/);
  } finally {
    store.put('settings', 'provider', {});
  }
});

test('Bilingual split stage with shared references sizes tracks to max-content so reference rows never overflow paper-sheet card', () => {
  const css = readFileSync(path.resolve('src/style.css'), 'utf8');
  const docPanelTsx = readFileSync(path.resolve('src/DocumentPanel.tsx'), 'utf8');

  assert.match(
    css,
    /\.paper-stage\.bilingual-split-stage\.has-shared-stage\{[^}]*grid-template-rows:max-content max-content;[^}]*grid-auto-rows:max-content/,
    'has-shared-stage must use max-content row tracks so definite-height .paper-stage never splits H_inner 50/50 and clips shared references'
  );
  assert.match(
    css,
    /\.bilingual-split-stage \.paper-sheet\.bilingual-shared-lineage\{[^}]*min-height:auto;[^}]*height:auto;[^}]*display:flow-root/,
    'bilingual-shared-lineage must keep min-height:auto and flow-root containment so all reference items stay inside the white card border'
  );
  assert.doesNotMatch(
    css,
    /\.bilingual-split-stage \.paper-sheet\.bilingual-shared-lineage\{[^}]*min-height:0/,
    'bilingual-shared-lineage must not set min-height:0'
  );
  assert.match(
    css,
    /@container \(max-width:880px\)\{\s*\.bilingual-control-bar\{flex-wrap:wrap\}/,
    'bilingual-control-bar must wrap at <=880px container width before right-side translate actions overflow'
  );
  assert.match(
    css,
    /\.manuscript-references li>span\{min-width:0;overflow-wrap:anywhere\}/,
    'reference list text spans must wrap long DOIs/URLs cleanly inside .paper-sheet'
  );
  assert.match(
    docPanelTsx,
    /el\.closest\('\.manuscript-table-wrap'\)/,
    'measureDomBlockInCanvas must clamp reading-assist overlay boxes to .manuscript-table-wrap bounds'
  );
  assert.match(
    docPanelTsx,
    /className="doc-top-chrome"/,
    'DocumentPanel wraps the 3 top bars (.panel-heading, .editor-toolbar, .bilingual-control-bar) in .doc-top-chrome'
  );
  assert.match(
    docPanelTsx,
    /chromeCollapsed \? 0 : chromeHeightPx/,
    'doc-chrome-spacer collapses to 0px while collapsed AND stays 0px during hover peek so peeking overlays without squeezing manuscript text'
  );
  assert.match(
    css,
    /\.document-panel\.has-measured-chrome\.is-chrome-collapsed\.is-chrome-peek>\.doc-top-chrome\{[^}]*transform:translate3d\(0,0,0\)/,
    'is-chrome-peek slides .doc-top-chrome down via GPU transform overlay without altering .doc-chrome-spacer height'
  );
  assert.match(
    css,
    /transition:transform \.52s cubic-bezier\(\.32,\.72,0,1\)/,
    'doc-top-chrome uses a calm, damped 0.52s slide curve so it never snaps abruptly'
  );
  assert.doesNotMatch(
    docPanelTsx,
    /scheduleHideChromePeek/,
    'mid-document revealed chrome must stay down persistently (never auto-hiding on mouse leave) until the next downward scroll segment'
  );
  const workspaceTsx = readFileSync(path.resolve('src/Workspace.tsx'), 'utf8');
  assert.equal(
    (docPanelTsx.match(/doc-fullscreen-btn/g) || []).length,
    0,
    'Fullscreen button moved out of DocumentPanel header into global .work-tabs'
  );
  assert.equal(
    (workspaceTsx.match(/tab-fullscreen-btn/g) || []).length,
    1,
    'Single-Entry Principle: global fullscreen toggle button sits next to .tab-refresh in Workspace .work-tabs'
  );
  assert.match(
    css,
    /\.work-pane\.is-workspace-fullscreen\s*\{[\s\S]*?position:\s*fixed;\s*inset:\s*0;[\s\S]*?width:\s*100vw;\s*height:\s*100dvh/,
    'is-workspace-fullscreen expands the entire active workspace across all six libraries to 100vw x 100dvh'
  );
  const winFullscreenBackdrop = css.match(/\.topbar\[data-desktop="win32"\]\s*~\s*\.workspace-stage-shell\s*\.is-workspace-fullscreen::before\s*\{([^}]+)\}/)?.[1] || '';
  assert.match(winFullscreenBackdrop, /left:\s*0;\s*right:\s*0;/, 'Windows fullscreen header backdrop runs edge-to-edge');
  assert.match(winFullscreenBackdrop, /border-bottom:/, 'Windows fullscreen header backdrop preserves continuous bottom border');
  const winFullscreenTabsRule = css.match(/\.topbar\[data-desktop="win32"\]\s*~\s*\.workspace-stage-shell\s*\.is-workspace-fullscreen\s*>\s*\.work-tabs\s*\{([^}]+)\}/)?.[1] || '';
  assert.match(winFullscreenTabsRule, /margin-right:\s*max\(144px/, 'Windows fullscreen tab bar keeps sticky actions clear of caption buttons');
  assert.match(css, /html\[data-theme="dark"\]\s+\.work-tabs\s*\{[^}]*background:/, 'Dark mode sets explicit .work-tabs surface so sticky actions inherit matching color');

  const docxPreviewTsx = readFileSync(path.resolve('src/DocxRichPreview.tsx'), 'utf8');
  assert.match(docxPreviewTsx, /stopPropagation\(\);\s*setOutlinePopup\(false\)/, 'Narrow Word outline drawer captures Escape and stops propagation');
  assert.match(docxPreviewTsx, /pointerdown/, 'Narrow Word outline drawer dismisses on outside pointerdown');
  assert.match(workspaceTsx, /\.docx-rich-viewer\.compact \.docx-outline-pane/, 'Workspace Escape handler ignores Escape when narrow Word outline popup is open');

  const controlsTsx = readFileSync(path.resolve('src/WorkspaceControls.tsx'), 'utf8');
  const appTsx = readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.doesNotMatch(controlsTsx, /onThemeChange|setLang\(/, 'Single-Entry Principle: SettingsDialog does not duplicate topbar Theme or Language controls');
  const topbarRightBlock = appTsx.match(/<div className="topbar-right">([\s\S]*?)<\/div>/)?.[1] || '';
  assert.match(topbarRightBlock, /toggleLang/, 'Single-entry Language toggle lives in .topbar-right');
  assert.match(topbarRightBlock, /setTheme/, 'Single-entry Theme toggle lives in .topbar-right');
});

test('fullscreen magnifies the manuscript stage without widening the normal line measure or changing font sizes', () => {
  const css = readFileSync(path.resolve('src/style.css'), 'utf8');
  const panel = readFileSync(path.resolve('src/DocumentPanel.tsx'), 'utf8');
  const stage = css.match(/\.is-workspace-fullscreen \.paper-viewport > \.paper-stage\s*\{([^}]+)\}/)?.[1] || '';
  assert.match(stage, /transform: scale\(var\(--paper-scale/);
  assert.match(stage, /width: calc\(100% \/ var\(--paper-scale/);
  assert.match(stage, /height: calc\(100% \/ var\(--paper-scale/);
  assert.doesNotMatch(stage, /font-size/);
  assert.match(panel, /sheet\.getBoundingClientRect\(\)\.width/);
  assert.match(css, /\.paper-stage:not\(\.bilingual-split-stage\) > \.paper-sheet\s*\{\s*width: min\(100%, var\(--paper-width/);
});




