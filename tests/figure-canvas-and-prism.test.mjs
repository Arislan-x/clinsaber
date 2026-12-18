import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-figure-canvas-'));
process.env.CLINSABER_DATA_DIR = tempDir;
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const store = await import('../server/store.mjs');
const { createDataTable, updateRow } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable } = await import('../server/projects.mjs');
const { precipitateDataset } = await import('../server/pipeline.mjs');
const { runAnalysis, synchronizeAnalyses } = await import('../server/analysis.mjs');
const { withoutPlotDevices } = await import('../server/figure-style.mjs');
const { assertRSourceSafe } = await import('../server/r-audit.mjs');
const { callTool } = await import('../server/tools.mjs');
const { buildPrismPzfxForAnalysis } = await import('../server/prism-export.mjs');
const { exportAnalysisToAi, exportAnalysisToVectorPptx } = await import('../server/vector-export.mjs');
const { routeWorkspace } = await import('../server/workspace.mjs');
const { getUiSessionToken } = await import('../server/ui-auth.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

function cairoRgbForHex(hex) {
  const clean = hex.replace('#', '');
  const chan = byteHex => {
    const v = parseInt(byteHex, 16);
    if (v === 0) return '0%';
    if (v === 255) return '100%';
    const pct = ((v / 255) * 100).toFixed(4).slice(0, 4).replace(/\.$/, '');
    return `${pct.replace('.', '\\.')}\\d*%`;
  };
  return new RegExp(`rgb\\(${chan(clean.slice(0, 2))},\\s*${chan(clean.slice(2, 4))},\\s*${chan(clean.slice(4, 6))}\\)`);
}

test('figure replot updates actual rendered SVG colors, hides axes, deduplicates units, emits figure-layout.json, and survives autoSync', async () => {
  const proj = createProject({ name: '交互画布与配色核验' });
  const data = await precipitateDataset({
    projectId: proj.id,
    name: '独立患者队列',
    stage: 'intermediate',
    fields: ['patient_id', 'group', 'TMB_标准化数值'],
    rows: [
      { patient_id: 'P1', group: 'A组', TMB_标准化数值: 15.2 },
      { patient_id: 'P2', group: 'A组', TMB_标准化数值: 17.8 },
      { patient_id: 'P3', group: 'A组', TMB_标准化数值: 18.4 },
      { patient_id: 'P4', group: 'A组', TMB_标准化数值: 20.6 },
      { patient_id: 'P5', group: 'B组', TMB_标准化数值: 25.4 },
      { patient_id: 'P6', group: 'B组', TMB_标准化数值: 27.0 },
      { patient_id: 'P7', group: 'B组', TMB_标准化数值: 29.2 },
      { patient_id: 'P8', group: 'B组', TMB_标准化数值: 30.8 }
    ]
  });

  const base = await runAnalysis({
    projectId: proj.id,
    tableId: data.projectTable.id,
    type: 'hypothesis_test',
    fieldX: 'TMB_标准化数值',
    groupField: 'group',
    name: 'TMB 组间比较',
    autoSync: true
  });

  // 1. Switch to Nature (NPG) palette and check actual SVG stroke/fill RGB + smart unit dedup
  const natureRes = await callTool('skill_run', {
    skill_id: 'builtin:statistical-figure-review',
    analysis_id: base.id,
    mode: 'replot',
    palette: 'nature',
    y_label: 'TMB（mutations/Mb）'
  }, proj.id);

  assert.deepEqual(natureRes.resolvedColors.slice(0, 2), ['#3C5488', '#00A087']);
  const afterNature = store.get('analysis', base.id);
  assert.equal(afterNature.pValue, base.pValue);
  assert.deepEqual(afterNature.rows, base.rows);
  assert.doesNotThrow(() => assertRSourceSafe(withoutPlotDevices(afterNature.code), '预设生成脚本安全检查'));

  const natureSvg = readFileSync(path.join(store.dataDir, 'analyses', afterNature.runId, 'figure.svg'), 'utf8');
  assert.match(natureSvg, cairoRgbForHex('#3C5488'), 'SVG must render Nature Navy #3C5488');
  assert.match(natureSvg, cairoRgbForHex('#00A087'), 'SVG must render Nature Emerald #00A087');

  const natureLayout = JSON.parse(readFileSync(path.join(store.dataDir, 'analyses', afterNature.runId, 'figure-layout.json'), 'utf8'));
  assert.equal(natureLayout.kind, 'hypothesis_test');
  assert.equal(natureLayout.regions.yAxis.text, 'TMB（mutations/Mb）', 'Must not duplicate unit parentheses');
  assert.equal(natureLayout.series.length, 2);
  assert.equal(natureLayout.series[0].label, 'A组');
  assert.equal(natureLayout.series[0].color, '#3C5488');
  assert.equal(natureLayout.series[1].color, '#00A087');
  assert.equal(natureLayout.series[0].positioned, true);

  // 2. Apply custom per-group blue-green colors and hide both axes
  const customRes = await callTool('skill_run', {
    skill_id: 'builtin:statistical-figure-review',
    analysis_id: base.id,
    mode: 'replot',
    custom_colors: ['#3182CE', '#38A169'],
    show_axes: false,
    title: ''
  }, proj.id);

  assert.deepEqual(customRes.resolvedColors.slice(0, 2), ['#3182CE', '#38A169']);
  const afterCustom = store.get('analysis', base.id);
  const customSvg = readFileSync(path.join(store.dataDir, 'analyses', afterCustom.runId, 'figure.svg'), 'utf8');
  assert.match(customSvg, cairoRgbForHex('#3182CE'), 'SVG must render custom blue #3182CE');
  assert.match(customSvg, cairoRgbForHex('#38A169'), 'SVG must render custom green #38A169');

  const customLayout = JSON.parse(readFileSync(path.join(store.dataDir, 'analyses', afterCustom.runId, 'figure-layout.json'), 'utf8'));
  assert.equal(customLayout.regions.xAxis.visible, false);
  assert.equal(customLayout.regions.yAxis.visible, false);
  assert.equal(customLayout.regions.title.visible, false);

  // 3. analysis_read exposes figureOptions and resolvedColors accurately
  const readOut = await callTool('analysis_read', { analysis_id: base.id }, proj.id);
  assert.equal(readOut.figureOptions.showXAxis, false);
  assert.equal(readOut.figureOptions.showYAxis, false);
  assert.deepEqual(readOut.resolvedColors.slice(0, 2), ['#3182CE', '#38A169']);

  // 4. Upstream table modification + autoSync preserves custom figureOptions
  await updateRow(1, { TMB_标准化数值: 14.5 }, { tableId: data.source.tableId });
  await synchronizeAnalyses();
  const afterSync = store.get('analysis', base.id);
  assert.notEqual(afterSync.runId, afterCustom.runId);
  assert.deepEqual(afterSync.figureOptions.customColors, ['#3182CE', '#38A169']);
  assert.equal(afterSync.figureOptions.showXAxis, false);
  const syncedSvg = readFileSync(path.join(store.dataDir, 'analyses', afterSync.runId, 'figure.svg'), 'utf8');
  assert.match(syncedSvg, cairoRgbForHex('#3182CE'));
  assert.match(syncedSvg, cairoRgbForHex('#38A169'));

  // 5. Native Vector .pptx export contains both DrawingML <a:custGeom> shapes (Slide 1) and asvg:svgBlip (Slide 2)
  const vecPptx = await exportAnalysisToVectorPptx(proj.id, base.id);
  assert.match(vecPptx.filename, /_vector\.pptx$/);
  assert.ok(vecPptx.vectorShapeCount > 10, 'Should extract individual vector shapes from SVG');
  const pptxZip = await JSZip.loadAsync(vecPptx.buffer);
  const slide1Xml = await pptxZip.file('ppt/slides/slide1.xml').async('string');
  const slide2Xml = await pptxZip.file('ppt/slides/slide2.xml').async('string');
  const contentTypesXml = await pptxZip.file('[Content_Types].xml').async('string');
  assert.match(slide1Xml, /<a:custGeom>/, 'Slide 1 must contain native editable DrawingML custom vector geometry');
  assert.match(slide1Xml, /val="3182CE"/, 'Slide 1 vector shapes must preserve custom blue #3182CE');
  assert.match(slide1Xml, /val="38A169"/, 'Slide 1 vector shapes must preserve custom green #38A169');
  assert.match(slide2Xml, /asvg:svgBlip/, 'Slide 2 must contain official Office lossless SVG vector blip');
  assert.ok(pptxZip.file('ppt/media/figure_vector.svg'), 'PPTX archive must embed vector SVG media');
  assert.match(contentTypesXml, /Extension="svg"\s+ContentType="image\/svg\+xml"/);

  // 6. Native Illustrator .ai export produces valid Cairo PDF-stream vector file (%PDF-1.x)
  const aiOut = await exportAnalysisToAi(proj.id, base.id);
  assert.match(aiOut.filename, /\.ai$/);
  assert.equal(aiOut.buffer.subarray(0, 5).toString('ascii'), '%PDF-');
  assert.ok(aiOut.buffer.length > 2000, '.ai vector file must contain vector stream & font subset');
});

test('cross-preset styling works on survival, cox_forest, and roc_auc and exports valid GraphPad Prism .pzfx files with PHI gate', async () => {
  const proj = createProject({ name: '生存与Prism导出核验' });
  const rows = [
    { patient_id: 'U1', group: 'Arm_A', os_months: 8, os_event: 1, score: 12 },
    { patient_id: 'U2', group: 'Arm_A', os_months: 14, os_event: 1, score: 15 },
    { patient_id: 'U3', group: 'Arm_A', os_months: 20, os_event: 0, score: 19 },
    { patient_id: 'U4', group: 'Arm_A', os_months: 26, os_event: 1, score: 14 },
    { patient_id: 'U5', group: 'Arm_B', os_months: 16, os_event: 0, score: 28 },
    { patient_id: 'U6', group: 'Arm_B', os_months: 24, os_event: 0, score: 31 },
    { patient_id: 'U7', group: 'Arm_B', os_months: 31, os_event: 1, score: 35 },
    { patient_id: 'U8', group: 'Arm_B', os_months: 38, os_event: 0, score: 29 }
  ];
  const tid = await createDataTable('Survival Protected', ['patient_id', 'group', 'os_months', 'os_event', 'score'], rows);
  const src = saveSource({ name: 'Survival Protected', tableId: tid, visibility: 'private', privacyMode: 'schema_only' });
  const tbl = await linkTable(proj.id, { name: 'Survival Protected', sourceId: src.id });

  const km = await callTool('analysis_run', {
    type: 'survival',
    table_id: tbl.id,
    group_field: 'group',
    time_field: 'os_months',
    event_field: 'os_event',
    figure_options: { palette: 'lancet', aspect_preset: 'wide_16_9', title: 'KM OS by Arm' }
  }, proj.id);

  const kmStored = store.get('analysis', km.id);
  const kmSvg = readFileSync(path.join(store.dataDir, 'analyses', kmStored.runId, 'figure.svg'), 'utf8');
  assert.match(kmSvg, cairoRgbForHex('#00468B'), 'KM survival SVG must use Lancet blue #00468B');
  assert.match(kmSvg, cairoRgbForHex('#ED0000'), 'KM survival SVG must use Lancet red #ED0000');

  // Replot KM survival via skill_run to monochrome
  await callTool('skill_run', {
    skill_id: 'builtin:statistical-figure-review',
    analysis_id: km.id,
    mode: 'replot',
    palette: 'monochrome',
    show_grid: false
  }, proj.id);
  const kmMono = store.get('analysis', km.id);
  const kmMonoSvg = readFileSync(path.join(store.dataDir, 'analyses', kmMono.runId, 'figure.svg'), 'utf8');
  assert.match(kmMonoSvg, cairoRgbForHex('#18181B'), 'KM survival replot must render Monochrome ink #18181B');

  // Verify GraphPad Prism .pzfx Survival XML structure
  const kmPzfx = buildPrismPzfxForAnalysis(proj.id, km.id);
  assert.match(kmPzfx.filename, /\.pzfx$/);
  assert.match(kmPzfx.xml, /<GraphPadPrismFile xmlns="http:\/\/graphpad\.com\/prism\/Prism\.htm" PrismXMLVersion="5\.00">/);
  assert.match(kmPzfx.xml, /TableType="Survival"/);
  assert.match(kmPzfx.xml, /<Title>Arm_A<\/Title>/);
  assert.match(kmPzfx.xml, /<Title>Arm_B<\/Title>/);

  // Verify ROC .pzfx exports both XY curve and Column table
  const roc = await runAnalysis({
    projectId: proj.id,
    tableId: tbl.id,
    type: 'roc_auc',
    fieldX: 'score',
    eventField: 'os_event',
    figureOptions: { palette: 'nejm' }
  });
  const rocPzfx = buildPrismPzfxForAnalysis(proj.id, roc.id);
  assert.match(rocPzfx.xml, /TableType="XY"/);
  assert.match(rocPzfx.xml, /TableType="OneWay"/);

  // Verify HTTP PHI gate on prism.pzfx for schema_only table
  async function invokeRoute(headers = {}) {
    const urlStr = `/api/workspace/${proj.id}/analyses/${km.id}/prism.pzfx`;
    const req = Object.assign(Readable.from([]), {
      method: 'GET',
      url: urlStr,
      headers: { host: '127.0.0.1:4311', ...headers }
    });
    let status = 200;
    let resHeaders = {};
    const chunks = [];
    const res = {
      writeHead(code, h = {}) { status = code; resHeaders = h; },
      setHeader(k, v) { resHeaders[k] = v; },
      end(buf) { if (buf) chunks.push(Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf))); }
    };
    try {
      await routeWorkspace({
        req,
        res,
        u: new URL('http://127.0.0.1:4311' + urlStr),
        method: 'GET',
        json: (r, obj, code = 200) => { r.writeHead(code, { 'Content-Type': 'application/json' }); r.end(JSON.stringify(obj)); },
        body: async () => ({})
      });
    } catch (err) {
      status = err.status || 500;
      chunks.push(Buffer.from(err.message || 'error'));
    }
    return { status, headers: resHeaders, body: Buffer.concat(chunks).toString('utf8') };
  }

  const blocked = await invokeRoute({});
  assert.equal(blocked.status, 401, 'Unauthenticated request must be blocked on schema_only prism.pzfx');

  const allowed = await invokeRoute({ 'x-clinsaber-ui-token': getUiSessionToken() });
  assert.equal(allowed.status, 200, 'Authenticated clinician UI token must download prism.pzfx');
  assert.match(allowed.headers['Content-Disposition'] || '', /attachment;/);
  assert.match(allowed.body, /TableType="Survival"/);
});

test('RCodeEditor and analysis detail panels do not flex-shrink or cap vertical script resizing', () => {
  const css = readFileSync(path.resolve('src/style.css'), 'utf8');
  const editorTsx = readFileSync(path.resolve('src/RCodeEditor.tsx'), 'utf8');

  assert.match(css, /\.r-editor\{[^}]*flex:none/, '.r-editor must specify flex:none so .asset-content never crushes it');
  assert.match(css, /\.r-editor textarea\{[^}]*resize:vertical[^}]*max-height:none/, '.r-editor textarea must allow unrestricted vertical resizing');
  assert.match(css, /\.result-scroll\{[^}]*flex:none/, '.result-scroll must not collapse to 0px inside .asset-content');
  assert.match(css, /html\[data-theme="dark"\] \.r-editor\{/, '.r-editor must define dark theme styles');
  assert.match(editorTsx, /rows=\{initialRows\}/, 'RCodeEditor textarea should size initial rows to script length');
});
