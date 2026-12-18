import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-exec-hardening-'));
process.env.CLINSABER_DATA_DIR = tempDir;
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const { createDataTable } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable, createBookmark } = await import('../server/projects.mjs');
const forge = await import('../server/forge.mjs');
const { saveSkill, runSkill } = await import('../server/skills.mjs');
const { registerPlugin, runPlugin } = await import('../server/plugins.mjs');
const { runAnalysis, executeR } = await import('../server/analysis.mjs');
const browser = await import('../server/browser.mjs');
const vcs = await import('../server/vcs.mjs');
const { PPTX_THEMES, buildSmartDeckSpecFromDocument } = await import('../server/pptx-studio.mjs');
const { addPaper } = await import('../server/domain.mjs');
const { parseDicomBuffer } = await import('../server/dicom-bridge.mjs');
const { inspectTarHeaderNodeFallback } = await import('../server/wsi-bridge.mjs');
const { summarizeIgvSamples, buildReferenceIgvDataset } = await import('../server/igv-bridge.mjs');
const { formatPaperCitation, parseBibliography } = await import('../server/zotero.mjs');
const store = await import('../server/store.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('E1 & E2: lexer-based auditRSource blocks bypasses and enforces runtime audit on skills, plugins, custom analysis, and verify:false forge', async () => {
  assert.equal(typeof forge.auditRSource, 'function', 'forge.mjs must export auditRSource');
  const bypasses = [
    'x <- "# not a comment"; system("whoami")',
    'do.call("system", list("whoami"))',
    'fn <- get("system"); fn("whoami")',
    'eval(parse(text = "1+1"))',
    'library(httr)',
    'x <- readLines("\\\\\\\\evil-server\\\\share\\\\secret.txt")',
    'unlink("cohort.csv")',
    'match.fun("system")("whoami")',
    'getFromNamespace("system", "base")("whoami")',
    'source("other.R")',
    'Sys.setenv(FOO="bar")',
    'write.csv(d, "/tmp/leak.csv")'
  ];
  for (const code of bypasses) {
    const res = forge.auditRSource(code);
    assert.equal(res.ok, false, `Expected auditRSource to block: ${code}`);
    assert.ok(Array.isArray(res.violations) && res.violations.length >= 1, `Expected violation details for: ${code}`);
    assert.ok(typeof res.violations[0].line === 'number' && res.violations[0].line >= 1);
  }

  // Legitimate code with hex color '#' inside string literal must pass
  const legit = 'cols <- c("#1b5e4a", "#2b6cb0")\nsummary <- data.frame(N = nrow(d))\nwrite.csv(summary, "summary.csv", row.names = FALSE)';
  assert.equal(forge.auditRSource(legit).ok, true, 'Legitimate script with # in color string should pass');

  const proj = createProject({ name: 'E2 Runtime R Audit Project' });
  const tid = await createDataTable('Clean Cohort', ['arm', 'val'], [
    { arm: 'A', val: 10 },
    { arm: 'B', val: 20 }
  ]);
  const src = saveSource({ name: 'Clean Cohort Src', tableId: tid, visibility: 'public', privacyMode: 'full' });
  const tbl = await linkTable(proj.id, { name: 'Clean Table', sourceId: src.id });

  // verify:false must STILL run static audit
  await assert.rejects(
    forge.forgeArtifact(proj.id, {
      kind: 'skill',
      name: 'Bypass Verify False',
      tableId: tbl.id,
      rCode: 'do.call("system", list("whoami"))',
      verify: false
    }),
    /安全审计/
  );

  // Even if an unsafe custom skill/plugin was previously persisted directly in store, runtime execution must block it
  store.put('medical_skill', 'legacy-unsafe-skill', {
    projectId: proj.id,
    name: 'Legacy Unsafe Skill',
    category: '科研统计',
    builtin: false,
    rCode: 'eval(parse(text = "1+1"))'
  });
  await assert.rejects(
    runSkill(proj.id, 'legacy-unsafe-skill', { tableId: tbl.id }),
    /安全审计/
  );

  store.put('clinsaber_plugin', 'custom:legacy-unsafe-plugin', {
    projectId: proj.id,
    name: 'Legacy Unsafe Plugin',
    builtin: false,
    rCode: 'library(httr); write.csv(data.frame(a=1), "summary.csv")'
  });
  await assert.rejects(
    runPlugin(proj.id, 'custom:legacy-unsafe-plugin', { tableId: tbl.id }),
    /安全审计/
  );

  // Direct custom runAnalysis must also block unsafe R
  await assert.rejects(
    runAnalysis({ projectId: proj.id, tableId: tbl.id, type: 'custom', code: 'get("system")("echo hi")' }),
    /安全审计/
  );

  // Saving unsafe skill or registering unsafe plugin is blocked immediately
  assert.throws(() => saveSkill(proj.id, { name: 'Bad Skill', rCode: 'unlink("cohort.csv")' }), /安全审计/);
  assert.throws(() => registerPlugin(proj.id, { name: 'Bad Plugin', rCode: 'Sys.setenv(A="1")' }), /安全审计/);
});

test('E3, E4, E5: sanitizedEnv strips secrets from R, auditCard is honest, and forge redacts PHI in stdout/svg and blocks PHI in derived.csv', async () => {
  assert.equal(typeof forge.sanitizedEnv, 'function', 'sanitizedEnv must be exported');

  // E4: sanitizedEnv strips secret env vars
  const prevApiKey = process.env.OPENAI_API_KEY;
  const prevToken = process.env.CLINSABER_AUTH_TOKEN;
  const prevRSecret = process.env.R_API_SECRET;
  process.env.OPENAI_API_KEY = 'sk-super-secret-value-12345';
  process.env.CLINSABER_AUTH_TOKEN = 'tok-secret-99999';
  process.env.R_API_SECRET = 'r-secret-88888';
  try {
    const clean = forge.sanitizedEnv();
    assert.equal('OPENAI_API_KEY' in clean, false);
    assert.equal('CLINSABER_AUTH_TOKEN' in clean, false);
    assert.equal('R_API_SECRET' in clean, false);

    // Real executeR must NOT see OPENAI_API_KEY
    const rTmp = mkdtempSync(path.join(tmpdir(), 'clinsaber-r-env-'));
    try {
      const out = await executeR('cat("KEY=", Sys.getenv("OPENAI_API_KEY"), "\\n", sep="")\n', rTmp);
      assert.doesNotMatch(out, /sk-super-secret-value-12345/);
      assert.match(out, /KEY=\r?\n/);
    } finally {
      rmSync(rTmp, { recursive: true, force: true });
    }
  } finally {
    if (prevApiKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevApiKey;
    if (prevToken === undefined) delete process.env.CLINSABER_AUTH_TOKEN; else process.env.CLINSABER_AUTH_TOKEN = prevToken;
    if (prevRSecret === undefined) delete process.env.R_API_SECRET; else process.env.R_API_SECRET = prevRSecret;
  }

  // E3 & E5: schema_only Forge scan + honest auditCard
  const proj = createProject({ name: 'E3 E5 Forge PHI Study' });
  const tid = await createDataTable('PHI Forge Table', ['patient_id', 'arm', 'score', 'notes'], [
    { patient_id: 'SECRET-PT-7701', arm: 'A', score: 12, notes: 'CONFIDENTIAL-CLINICAL-NOTE-7701' },
    { patient_id: 'SECRET-PT-7702', arm: 'A', score: 15, notes: 'CONFIDENTIAL-CLINICAL-NOTE-7702' },
    { patient_id: 'SECRET-PT-7703', arm: 'B', score: 21, notes: 'CONFIDENTIAL-CLINICAL-NOTE-7703' },
    { patient_id: 'SECRET-PT-7704', arm: 'B', score: 24, notes: 'CONFIDENTIAL-CLINICAL-NOTE-7704' }
  ]);
  const src = saveSource({ name: 'PHI Forge Src', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'PHI Forge Linked', sourceId: src.id });

  // E5: derived.csv smuggling PHI must be blocked under schema_only
  await assert.rejects(
    forge.dryRunVerifyRCode(proj.id, {
      tableId: tbl.id,
      rCode: [
        'summary <- data.frame(Arm = c("A", "B"), N = c(2, 2))',
        'write.csv(summary, "summary.csv", row.names = FALSE)',
        'write.csv(data.frame(Tag = d$patient_id, Val = d$score), "derived.csv", row.names = FALSE)'
      ].join('\n')
    }),
    /Forge 隐私门控拦截/
  );

  // E5: stdout and SVG text containing PHI must be redacted under schema_only, and E3 auditCard must be honest
  const leakRun = await forge.dryRunVerifyRCode(proj.id, {
    tableId: tbl.id,
    rCode: [
      'cat("leaked_id:", d$patient_id[1], "\\n")',
      'summary <- data.frame(Arm = c("A", "B"), N = c(2, 2))',
      'write.csv(summary, "summary.csv", row.names = FALSE)',
      'writeLines(paste0("<svg><text>", d$patient_id[1], "</text></svg>"), "figure.svg")'
    ].join('\n')
  });
  assert.doesNotMatch(leakRun.stdout, /SECRET-PT-7701/, 'stdout must redact PHI under schema_only');
  assert.doesNotMatch(leakRun.svgPreview, /SECRET-PT-7701/, 'svgPreview must redact PHI under schema_only');
  assert.match(leakRun.stdout, /\[已屏蔽\]/);
  assert.match(leakRun.svgPreview, /\[已屏蔽\]/);
  assert.equal(leakRun.auditCard.shellAndNetworkIsolated, false, 'auditCard must not falsely claim OS/network isolation');
  assert.equal(leakRun.auditCard.sandboxContained, false, 'auditCard must not falsely claim OS sandbox containment');
  assert.equal(leakRun.auditCard.phiSafeSummary, false, 'phiSafeSummary must be false when stdout/svg leaked PHI');
  assert.match(String(leakRun.auditCard.note || ''), /非 OS 级沙箱/);
});

test('E6, E7, E8: SSRF private IP coverage, offline ClinicalTrials honesty, and createBookmark URL guards', async t => {
  assert.equal(typeof browser.isPrivateIp, 'function', 'browser.mjs must export isPrivateIp');
  const blockedIps = [
    '0.0.0.1', '10.1.2.3', '100.64.0.1', '100.127.255.254', '127.0.0.1',
    '169.254.169.254', '172.16.0.1', '192.0.0.1', '192.0.2.1', '192.168.1.5',
    '198.18.0.1', '198.19.255.1', '198.51.100.1', '203.0.113.1', '224.0.0.1', '240.0.0.1',
    '::', '::1', 'fc00::1', 'fd12:3456::1', 'fe80::1', 'febf::1',
    '::ffff:127.0.0.1', '::ffff:100.64.0.1', '::ffff:169.254.169.254', '::ffff:7f00:1'
  ];
  for (const ip of blockedIps) {
    assert.equal(browser.isPrivateIp(ip), true, `isPrivateIp must reject ${ip}`);
  }
  assert.equal(browser.isPrivateIp('8.8.8.8'), false);
  assert.equal(browser.isPrivateIp('1.1.1.1'), false);
  assert.equal(browser.isPrivateIp('2606:4700:4700::1111'), false);

  await assert.rejects(() => browser.normalizeAndValidatePublicUrl('http://100.64.0.1/internal'), /私有|受限/);
  await assert.rejects(() => browser.normalizeAndValidatePublicUrl('http://[::1]:4311/api/health'), /私有|受限/);
  await assert.rejects(() => browser.normalizeAndValidatePublicUrl('http://198.18.0.1/'), /私有|受限/);

  // E6: Streaming read stops immediately at maxBytes cap and pins lookup to resolved IP while preserving Host header
  let receivedHost = '';
  const streamServer = http.createServer((req, res) => {
    receivedHost = req.headers.host || '';
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    for (let i = 0; i < 64; i++) res.write('A'.repeat(1024));
    res.end();
  });
  await new Promise(r => streamServer.listen(0, '127.0.0.1', r));
  const streamPort = streamServer.address().port;
  try {
    const pinnedRes = await browser.fetchPinnedPublicUrl(`http://example.invalid:${streamPort}/large`, {
      address: '127.0.0.1',
      family: 4,
      maxBytes: 4096,
      timeoutMs: 5000
    });
    assert.equal(pinnedRes.status, 200);
    assert.equal(pinnedRes.truncated, true);
    assert.equal(pinnedRes.buffer.length, 4096);
    assert.equal(receivedHost, `example.invalid:${streamPort}`);
  } finally {
    streamServer.close();
  }

  // E7: ClinicalTrials offline must NOT return fabricated trials or precipitate them in plugin
  const proj = createProject({ name: 'E7 Offline CTGov Study' });
  t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('offline network error'); });
  const ct = await browser.searchClinicalTrials('glioma immunotherapy', 5);
  assert.equal(ct.studies.length, 0, 'Offline ClinicalTrials must return empty studies, never fabricated trials');
  assert.equal(ct.offline, true);
  assert.equal(ct.ok, false);

  const tablesBefore = store.list('project_table').filter(x => x.projectId === proj.id).length;
  const docsBefore = store.list('document').filter(x => x.projectId === proj.id).length;
  const plugRes = await runPlugin(proj.id, 'plugin:ctgov-cohort-bridge', { query: 'glioma' }, 'human');
  assert.equal(plugRes.studyCount, 0);
  assert.equal(plugRes.precipitatedTable, null);
  assert.equal(store.list('project_table').filter(x => x.projectId === proj.id).length, tablesBefore);
  assert.equal(store.list('document').filter(x => x.projectId === proj.id).length, docsBefore);

  // E8: createBookmark blocks private hosts and credentials, but allows in-station /render paths
  assert.throws(() => createBookmark(proj.id, { name: 'Bad Local', url: 'http://127.0.0.1:4311/api/settings' }), /私有|回环|本机|不允许/);
  assert.throws(() => createBookmark(proj.id, { name: 'Bad Metadata', url: 'http://169.254.169.254/latest/meta-data/' }), /私有|回环|不允许/);
  assert.throws(() => createBookmark(proj.id, { name: 'Bad Creds', url: 'https://user:pass@example.org/' }), /凭据|HTTP|有效/);
  const relBm = createBookmark(proj.id, { name: 'Relative Render', url: `/api/workspace/${proj.id}/files/file-123/render` });
  assert.equal(relBm.url, `/api/workspace/${proj.id}/files/file-123/render`);
  const loopRenderBm = createBookmark(proj.id, { name: 'Loopback Render', url: `http://127.0.0.1:4311/api/workspace/${proj.id}/files/file-123/render` });
  assert.ok(loopRenderBm.url.includes('/files/file-123/render'));
  const pubBm = createBookmark(proj.id, { name: 'PubMed', url: 'https://pubmed.ncbi.nlm.nih.gov/34185076/' });
  assert.equal(pubBm.url, 'https://pubmed.ncbi.nlm.nih.gov/34185076/');
});

test('E9: VCS mirror writes manifest only (never plaintext CSV) for private/schema_only tables and uses local timezone offset', async () => {
  assert.equal(typeof vcs.writeMirrorFilesForCommit, 'function', 'vcs.mjs should expose mirror file writer helper');
  const mirrorDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-vcs-mirror-'));
  try {
    const privSnap = {
      kind: 'source',
      id: 'src-secret-1',
      name: 'Private Source',
      visibility: 'private',
      privacyMode: 'schema_only',
      fields: [{ name: 'patient_id', type: 'text' }, { name: 'age', type: 'number' }],
      rows: [{ id: 1, patient_id: 'SUPER-SECRET-PT-99', age: 52 }]
    };
    const rels = vcs.writeMirrorFilesForCommit(mirrorDir, {
      assetKind: 'source',
      assetId: 'src-secret-1',
      snapshot: privSnap
    });
    assert.ok(!rels.some(r => r.endsWith('.csv')), 'Private/schema_only mirror must not emit plaintext CSV');
    assert.ok(rels.some(r => r.endsWith('manifest.json')), 'Private/schema_only mirror must emit manifest.json');
    const manifestPath = path.join(mirrorDir, rels.find(r => r.endsWith('manifest.json')));
    const manifestRaw = readFileSync(manifestPath, 'utf8');
    assert.doesNotMatch(manifestRaw, /SUPER-SECRET-PT-99/, 'Manifest must not contain raw patient row values');
    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.rowCount, 1);
    assert.ok(manifest.fingerprint);
  } finally {
    rmSync(mirrorDir, { recursive: true, force: true });
  }
});

test('E10, E11, E12: PPTX privacy honesty & undefined authors safety, DICOM/IGV honest flags, Zotero BibTeX escaping & RIS Surname, Given splitting', async () => {
  // E10: PPTX theme color, undefined authors, and privacyMode-aware card
  assert.equal(PPTX_THEMES.nature_emerald.badgeBg, 'DAEEE4');
  const proj = createProject({ name: 'E10 Full Privacy PPTX Study' });
  const tid = await createDataTable('Full Public Table', ['arm', 'val'], [{ arm: 'A', val: 1 }, { arm: 'B', val: 2 }]);
  const src = saveSource({ name: 'Full Src', tableId: tid, visibility: 'public', privacyMode: 'full' });
  await linkTable(proj.id, { name: 'Full Table', sourceId: src.id });
  const paper = store.put('literature', 'e10-no-author-paper', {
    title: 'Paper Without Authors Field',
    year: 2025,
    journal: 'Test J',
    status: 'included'
  });
  store.put('paper_link', 'e10-link', { projectId: proj.id, paperId: paper.id, folderId: null });
  const doc = store.put('document', 'e10-doc', {
    projectId: proj.id,
    title: 'Full Mode Deck',
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Overview text.' }] }] },
    analysisIds: [],
    citationIds: [paper.id]
  });
  const plan = buildSmartDeckSpecFromDocument(doc.id);
  const kpiSlide = plan.slides.find(s => s.layout === 'kpi_metrics');
  assert.ok(kpiSlide, 'Expected KPI overview slide');
  assert.doesNotMatch(JSON.stringify(kpiSlide.metrics), /0% 明细外发/, 'Non-schema_only project must not claim 0%明细外发');

  // E11: DICOM without PixelSpacing (0028,0030) or SliceThickness (0018,0050) must be marked uncalibrated:true
  const preamble = Buffer.alloc(132, 0);
  preamble.write('DICM', 128, 'ascii');
  const u16Tag = (g, e, vr, val) => {
    const b = Buffer.alloc(10);
    b.writeUInt16LE(g, 0); b.writeUInt16LE(e, 2); b.write(vr, 4, 2, 'ascii'); b.writeUInt16LE(2, 6); b.writeUInt16LE(val, 8);
    return b;
  };
  const strTag = (g, e, vr, s) => {
    const raw = Buffer.from(s.length % 2 ? s + ' ' : s, 'ascii');
    const b = Buffer.alloc(8 + raw.length);
    b.writeUInt16LE(g, 0); b.writeUInt16LE(e, 2); b.write(vr, 4, 2, 'ascii'); b.writeUInt16LE(raw.length, 6); raw.copy(b, 8);
    return b;
  };
  const pix = Buffer.alloc(8 * 8 * 2, 0);
  const pixHdr = Buffer.alloc(12);
  pixHdr.writeUInt16LE(0x7FE0, 0); pixHdr.writeUInt16LE(0x0010, 2); pixHdr.write('OW', 4, 2, 'ascii'); pixHdr.writeUInt32LE(pix.length, 8);
  const uncalDicom = Buffer.concat([
    preamble,
    strTag(0x0008, 0x0060, 'CS', 'CT'),
    strTag(0x0010, 0x0020, 'LO', 'UNICAL-PT-1'),
    u16Tag(0x0028, 0x0010, 'US', 8),
    u16Tag(0x0028, 0x0011, 'US', 8),
    u16Tag(0x0028, 0x0100, 'US', 16),
    pixHdr,
    pix
  ]);
  const parsedDicom = parseDicomBuffer(uncalDicom, { fileName: 'uncal.dcm' });
  assert.equal(parsedDicom.uncalibrated, true, 'Missing PixelSpacing/SliceThickness must mark uncalibrated:true');
  assert.equal(parsedDicom.metrics.uncalibrated, true);
  assert.equal(parsedDicom.metrics.estimatedLesionDiameterMm, null, 'Uncalibrated DICOM must not report assumed mm diameter as measured');

  // E11: WSI Node fallback (when Python is unavailable) must report null metrics and metrics_available:false instead of 0
  const wsiTar = path.join(tempDir, 'e11-wsi-fallback.tar');
  const buildTarHdr = (name, size) => {
    const b = Buffer.alloc(512, 0);
    Buffer.from(name, 'utf8').copy(b, 0, 0, 100);
    Buffer.from('0000644\0', 'ascii').copy(b, 100);
    Buffer.from('0000000\0', 'ascii').copy(b, 108);
    Buffer.from('0000000\0', 'ascii').copy(b, 116);
    Buffer.from(size.toString(8).padStart(11, '0') + '\0', 'ascii').copy(b, 124);
    Buffer.from('00000000000\0', 'ascii').copy(b, 136);
    Buffer.from('        ', 'ascii').copy(b, 148);
    b[156] = '0'.charCodeAt(0);
    Buffer.from('ustar\0', 'ascii').copy(b, 257);
    Buffer.from('00', 'ascii').copy(b, 263);
    let s = 0; for (let i = 0; i < 512; i++) s += b[i];
    Buffer.from(s.toString(8).padStart(6, '0') + '\0 ', 'ascii').copy(b, 148);
    return b;
  };
  const jpegStub = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const pad512 = buf => (buf.length % 512 ? Buffer.concat([buf, Buffer.alloc(512 - (buf.length % 512), 0)]) : buf);
  const metaJson = Buffer.from(JSON.stringify({ PerImgW: 2432, PerImgH: 1824, MPP: 0.25 }), 'utf8');
  writeFileSync(wsiTar, Buffer.concat([
    buildTarHdr('40/00_NM/zjscaninf.json', metaJson.length), pad512(metaJson),
    buildTarHdr('40/00_NM/0/R0_C0_tile.jpg', jpegStub.length), pad512(jpegStub),
    Buffer.alloc(1024, 0)
  ]));
  const wsiFallback = inspectTarHeaderNodeFallback(wsiTar);
  assert.equal(wsiFallback.metrics_available, false);
  assert.equal(wsiFallback.tissueForegroundPct, null);
  assert.equal(wsiFallback.hematoxylinOdMean, null);
  assert.equal(wsiFallback.secondChannelOdMean, null);
  assert.equal(wsiFallback.cellularityOrPositivityPct, null);

  // E11: IGV summary must mark heuristic:true and keep existing numeric estimates
  const igvRef = buildReferenceIgvDataset('e11-igv-salt');
  const igvRows = summarizeIgvSamples(igvRef);
  assert.ok(igvRows.length > 0);
  assert.equal(igvRows[0].heuristic, true);
  assert.ok(String(igvRows[0].heuristic_disclaimer || '').length > 5);

  // E12: Zotero BibTeX escaping & RIS Surname, Given author splitting
  const specialPaper = {
    title: 'Glioma 50% & $100 #1 a_b^2 ~3',
    authors: 'Louis, David N.; Perry, Arie',
    year: 2021,
    journal: 'Neuro-Oncology & Practice',
    doi: '10.1093/neuonc/noab106'
  };
  const bib = formatPaperCitation(specialPaper, 'bibtex');
  assert.match(bib, /50\\%/);
  assert.match(bib, /\\&/);
  assert.match(bib, /\\\$100/);
  assert.match(bib, /\\#1/);
  assert.match(bib, /a\\_b/);
  assert.match(bib, /\\\^\{\}2/);
  assert.match(bib, /\\~\{\}3/);
  const [roundTripped] = parseBibliography(bib, 'bibtex');
  assert.equal(roundTripped.title, specialPaper.title);

  const ris = formatPaperCitation(specialPaper, 'ris');
  const auLines = ris.split('\n').filter(l => l.startsWith('AU  - '));
  assert.deepEqual(auLines, ['AU  - Louis, David N.', 'AU  - Perry, Arie'], 'RIS must not split Surname, Given in half');

  const singleSurnameGiven = formatPaperCitation({ ...specialPaper, authors: 'Capper, David' }, 'ris');
  const auSingle = singleSurnameGiven.split('\n').filter(l => l.startsWith('AU  - '));
  assert.deepEqual(auSingle, ['AU  - Capper, David']);

  // E13: Biomedical protocol router & iframe X-Frame-Options / CSP detection
  assert.deepEqual(browser.parseBiomedicalProtocol('https://clinicaltrials.gov/study/NCT04145115'), {
    kind: 'clinical_trials',
    query: 'NCT04145115',
    canonicalUrl: 'https://clinicaltrials.gov/study/NCT04145115'
  });
  assert.deepEqual(browser.parseBiomedicalProtocol('https://doi.org/10.1093/neuonc/noab106'), {
    kind: 'literature_id',
    doi: '10.1093/neuonc/noab106',
    pmid: null,
    canonicalUrl: 'https://doi.org/10.1093/neuonc/noab106'
  });
  assert.deepEqual(browser.parseBiomedicalProtocol('https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE109381'), {
    kind: 'ncbi_geo',
    accession: 'GSE109381',
    canonicalUrl: 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE109381'
  });
  assert.deepEqual(browser.parseBiomedicalProtocol('https://www.cbioportal.org/'), {
    kind: 'cbioportal',
    studyIds: [],
    keyword: '',
    canonicalUrl: 'https://www.cbioportal.org/'
  });
  assert.equal(browser.detectEmbedPolicy({ 'x-frame-options': 'SAMEORIGIN' }).embedBlocked, true);
  assert.equal(browser.detectEmbedPolicy({ 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" }).embedBlocked, true);
  assert.equal(browser.detectEmbedPolicy({ 'content-type': 'text/html' }).embedBlocked, false);
});
