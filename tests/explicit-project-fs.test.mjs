import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-explicit-fs-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const store = await import('../server/store.mjs');
const { createDataTable } = await import('../server/baserow.mjs');
const { createProject, createFolder, saveSource, linkTable } = await import('../server/projects.mjs');
const { runAnalysis } = await import('../server/analysis.mjs');
const { catalogState, catalogAction } = await import('../server/catalog.mjs');
const { createTextOrHtmlAssetFile } = await import('../server/documents-suite.mjs');
const { routeWorkspace } = await import('../server/workspace.mjs');
const { callTool } = await import('../server/tools.mjs');
const { fromPosixRel, relocateProjectExplicitDir, validateAndResolveProjectDir } = await import('../server/project-fs.mjs');

async function invokeJsonRoute(pathname, method = 'GET', payload = null, rawBuffer = null) {
  const u = new URL('http://127.0.0.1:4311' + pathname);
  const req = rawBuffer
    ? Object.assign(Readable.from([rawBuffer]), { headers: { 'content-type': 'application/octet-stream' } })
    : { headers: { 'content-type': 'application/json' } };
  let status = 200;
  let headers = {};
  let jsonBody;
  let binBody;
  const res = {
    writeHead(code, h = {}) { status = code; headers = h; },
    end(buf) { binBody = buf; }
  };
  await routeWorkspace({
    req,
    res,
    u,
    method,
    json: (_r, val, code = 200) => { status = code; jsonBody = val; },
    body: async () => payload || {}
  });
  return { status, headers, body: jsonBody, binary: binBody };
}

test('explicit project & folder-hierarchy storage persists analyses and native .csmd manuscripts on disk and follows folder moves/renames', async () => {
  const proj = createProject({ name: 'POLE显式目录课题' });
  const rawTableId = await createDataTable('POLE队列', ['patient_id', 'group', 'tmb'], [
    { patient_id: 'P01', group: 'Hotspot', tmb: 165.4 },
    { patient_id: 'P02', group: 'Hotspot', tmb: 198.2 },
    { patient_id: 'P03', group: 'Hotspot', tmb: 142.0 },
    { patient_id: 'P04', group: 'Other', tmb: 58.1 },
    { patient_id: 'P05', group: 'Other', tmb: 72.5 },
    { patient_id: 'P06', group: 'Other', tmb: 64.9 }
  ]);
  const src = saveSource({ name: 'POLE队列', tableId: rawTableId, visibility: 'public' });
  const tbl = await linkTable(proj.id, { name: '独立患者队列', sourceId: src.id });

  // 1. Nested analysis folders -> explicit path on disk
  const anaParent = createFolder(proj.id, { area: 'analysis', name: '第一部分统计' });
  const anaSub = createFolder(proj.id, { area: 'analysis', name: 'TMB推断检验', parentId: anaParent.id });
  const ana = await runAnalysis({
    projectId: proj.id,
    tableId: tbl.id,
    folderId: anaSub.id,
    type: 'hypothesis_test',
    name: 'TMB组间比较',
    groupField: 'group',
    fieldX: 'tmb'
  });

  // 2. Nested document folders -> native manuscript (.csmd) + markdown file
  const docParent = createFolder(proj.id, { area: 'document', name: '投稿主包' });
  const docSub = createFolder(proj.id, { area: 'document', name: '初稿v1', parentId: docParent.id });
  const createdDoc = await invokeJsonRoute(`/api/workspace/${proj.id}/documents`, 'POST', {
    title: 'POLE超突变胶质瘤研究主稿',
    folderId: docSub.id
  });
  assert.equal(createdDoc.status, 201);
  const notesFile = createTextOrHtmlAssetFile(proj.id, {
    title: '审稿回复提纲',
    format: 'md',
    content: '# 回复提纲\n\n逐条核对统计血缘。\n',
    folderId: docSub.id
  });

  const snap1 = (await invokeJsonRoute(`/api/workspace/${proj.id}/state`, 'GET')).body;
  assert.equal(snap1.project.relPath, 'projects/POLE显式目录课题');
  assert.equal(snap1.project.analysesRelPath, 'projects/POLE显式目录课题/Statistical_Analyses');
  assert.equal(snap1.project.documentsRelPath, 'projects/POLE显式目录课题');

  const anaState = snap1.analyses.find(x => x.id === ana.id);
  assert.equal(anaState.relPath, 'projects/POLE显式目录课题/Statistical_Analyses/第一部分统计/TMB推断检验/TMB组间比较');
  const anaAbsDir = fromPosixRel(anaState.relPath);
  assert.ok(existsSync(path.join(anaAbsDir, 'figure.svg')), 'Explicit analysis folder must store figure.svg');
  assert.ok(existsSync(path.join(anaAbsDir, 'summary.csv')), 'Explicit analysis folder must store summary.csv');
  assert.ok(existsSync(path.join(anaAbsDir, 'analysis.R')), 'Explicit analysis folder must store analysis.R');
  assert.ok(existsSync(path.join(anaAbsDir, 'analysis.meta.json')), 'Explicit analysis folder must store analysis.meta.json');

  const docState = snap1.documents.find(x => x.id === createdDoc.body.id);
  assert.equal(docState.relPath, 'projects/POLE显式目录课题/投稿主包/初稿v1/POLE超突变胶质瘤研究主稿.csmd');
  assert.equal(docState.nativeFormat, 'csmd');
  const csmdAbs = fromPosixRel(docState.relPath);
  assert.ok(existsSync(csmdAbs), 'Native manuscript must be materialized as single-extension .csmd in explicit folder path');
  const csmdJson = JSON.parse(readFileSync(csmdAbs, 'utf8'));
  assert.equal(csmdJson.schema, 'clinsaber-manuscript/v1');
  assert.equal(csmdJson.format, 'csmd');
  assert.equal(csmdJson.title, 'POLE超突变胶质瘤研究主稿');

  const mdState = snap1.files.find(x => x.id === notesFile.id);
  assert.equal(mdState.relPath, 'projects/POLE显式目录课题/投稿主包/初稿v1/审稿回复提纲.md');
  assert.equal(mdState.previewable, true);
  assert.ok(existsSync(fromPosixRel(mdState.relPath)));
  assert.ok(!snap1.files.some(f => f.title === 'analysis.meta.json' || f.title === 'cohort.csv'), 'Statistical_Analyses artifacts must not leak into document files');

  // 3. Rename subfolder & move manuscript to parent folder -> physical disk hierarchy moves cleanly
  await catalogAction({ action: 'rename', kind: 'folder', id: docSub.id, projectId: proj.id, name: '终稿v2' });
  await catalogAction({ action: 'move', kind: 'document', id: docState.id, projectId: proj.id, targetProjectId: proj.id, folderId: docParent.id });

  const snap2 = (await invokeJsonRoute(`/api/workspace/${proj.id}/state`, 'GET')).body;
  const movedDoc = snap2.documents.find(x => x.id === docState.id);
  const renamedFolderFile = snap2.files.find(x => x.id === notesFile.id);
  assert.equal(movedDoc.relPath, 'projects/POLE显式目录课题/投稿主包/POLE超突变胶质瘤研究主稿.csmd');
  assert.ok(existsSync(fromPosixRel(movedDoc.relPath)));
  assert.ok(!existsSync(csmdAbs), 'Old manuscript path must be moved, not duplicated');
  assert.equal(renamedFolderFile.relPath, 'projects/POLE显式目录课题/投稿主包/终稿v2/审稿回复提纲.md');
  assert.ok(existsSync(fromPosixRel(renamedFolderFile.relPath)));
});

test('user-chosen projectDir in ClinSaber and Codex MCP workspaceRoot read project root directly and store stats in Statistical_Analyses/', async () => {
  const externalSandbox = mkdtempSync(path.join(tmpdir(), 'clinsaber-user-chosen-'));
  try {
    // 1. ClinSaber UI creation: user selects parent folder + appendProjectName=true
    const uiChosenParent = path.join(externalSandbox, 'ResearchDrive');
    const uiProj = createProject({
      name: '医生自选目录课题',
      projectDir: uiChosenParent,
      appendProjectName: true
    });
    const expectedUiDir = path.join(uiChosenParent, '医生自选目录课题');
    assert.equal(uiProj.projectDir, expectedUiDir);
    assert.ok(!existsSync(path.join(expectedUiDir, 'documents')), 'No redundant documents/ wrapper folder is created');
    assert.ok(existsSync(path.join(expectedUiDir, 'Statistical_Analyses')));

    const uiDoc = await callTool('document_create', { title: '自选目录首稿', text: '# 临床结果\n\n测试正文。' }, uiProj.id);
    const uiSnap = (await invokeJsonRoute(`/api/workspace/${uiProj.id}/state`, 'GET')).body;
    assert.ok(existsSync(path.join(expectedUiDir, '自选目录首稿.csmd')));
    assert.ok(uiSnap.documents.some(d => d.id === uiDoc.id));

    // 2. Relocating an existing project migrates its root manuscripts and Statistical_Analyses/ trees cleanly
    const relocatedDir = path.join(externalSandbox, 'MovedLocation', '课题新家');
    relocateProjectExplicitDir(uiProj.id, relocatedDir, { appendProjectName: false });
    assert.ok(existsSync(path.join(relocatedDir, '自选目录首稿.csmd')));
    assert.ok(existsSync(path.join(relocatedDir, 'Statistical_Analyses')));

    // 3. Codex / MCP project_create binds directly to workspace and indexes pre-existing files in place without moving them
    const codexRepoDir = path.join(externalSandbox, 'Codex_GBM_Study');
    mkdirSync(path.join(codexRepoDir, '已有资料'), { recursive: true });
    writeFileSync(path.join(codexRepoDir, '已有资料', 'Cohort_Archive.7z'), Buffer.from('7Z_MOCK'));
    writeFileSync(path.join(codexRepoDir, '00_研究宪章.md'), '# Charter\n', 'utf8');

    const mcpProj1 = await callTool('project_create', {
      name: 'Codex联动主课题'
    }, 'followup', { workspaceRoot: codexRepoDir });

    assert.equal(mcpProj1.projectDir, codexRepoDir, 'First MCP project in Codex workspace binds directly to Codex project folder');
    assert.ok(existsSync(path.join(codexRepoDir, 'Statistical_Analyses')));
    assert.ok(!existsSync(path.join(codexRepoDir, 'documents')));
    assert.ok(existsSync(path.join(codexRepoDir, '已有资料', 'Cohort_Archive.7z')), 'Pre-existing files stay in place');
    const mcpSnap1 = (await invokeJsonRoute(`/api/workspace/${mcpProj1.id}/state`, 'GET')).body;
    assert.ok(mcpSnap1.files.some(f => f.title === 'Cohort_Archive.7z' && f.previewable === false), 'Existing files inside project root are immediately indexed');
    assert.ok(mcpSnap1.files.some(f => f.title === '00_研究宪章.md' && f.previewable === true));

    // Second MCP project created in the same workspace disambiguates into a named subfolder without clobbering project 1
    const mcpProj2 = await callTool('project_create', {
      name: '亚组探索子课题'
    }, 'followup', { workspaceRoot: codexRepoDir });
    assert.equal(mcpProj2.projectDir, path.join(codexRepoDir, '亚组探索子课题'));
    assert.ok(existsSync(path.join(codexRepoDir, '亚组探索子课题', 'Statistical_Analyses')));

    // 4. Global GUI agent spawned in os.homedir() without project_dir gracefully falls back instead of failing
    const homeFallbackProj = await callTool('project_create', {
      name: '全局桌面智能体新建课题'
    }, 'followup', { workspaceRoot: homedir() });
    assert.ok(homeFallbackProj.projectDir && homeFallbackProj.projectDir !== homedir());

    // 5. CLI invoked by any external terminal agent (Claude Code / Antigravity / Gemini CLI / OpenCode) binds to its current cwd
    const cliAgentWorkspace = path.join(externalSandbox, 'ClaudeCode_Neuro_Workspace');
    mkdirSync(cliAgentWorkspace, { recursive: true });
    const cliScript = path.resolve(import.meta.dirname, '..', 'scripts', 'clinsaber-cli.mjs');
    const cliOut = spawnSync(process.execPath, [cliScript, 'create-project', '--name', 'CLI外部智能体课题'], {
      cwd: cliAgentWorkspace,
      env: process.env,
      encoding: 'utf8'
    });
    assert.equal(cliOut.status, 0, cliOut.stderr);
    const cliCreated = JSON.parse(cliOut.stdout);
    assert.equal(cliCreated.projectDir, cliAgentWorkspace);
    assert.ok(!existsSync(path.join(cliAgentWorkspace, 'documents')));
    assert.ok(existsSync(path.join(cliAgentWorkspace, 'Statistical_Analyses')));

    // 6. Dangerous UNC / drive-root paths are rejected when explicitly specified
    if (process.platform === 'win32') {
      assert.throws(() => validateAndResolveProjectDir('\\\\192.0.2.1\\share\\proj'), /不支持网络共享/);
      assert.throws(() => validateAndResolveProjectDir('C:\\'), /根目录/);
    }
  } finally {
    try { rmSync(externalSandbox, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('document library scans and displays ALL files and subfolders on disk including unopenable binary formats and upgrades legacy .csm.json', async () => {
  const proj = createProject({ name: '全量目录扫描课题' });
  const initSnap = (await invokeJsonRoute(`/api/workspace/${proj.id}/state`, 'GET')).body;
  const docsRootAbs = fromPosixRel(initSnap.project.documentsRelPath);

  // Drop external subfolders + openable & unopenable files + a legacy .csm.json manuscript directly on disk
  const extSubDir = path.join(docsRootAbs, '外部补录材料', '芯片原始包');
  mkdirSync(extSubDir, { recursive: true });
  writeFileSync(path.join(extSubDir, 'EPICv2_IDAT_Raw_Archive.zip'), Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x01, 0x02]));
  writeFileSync(path.join(extSubDir, 'Methylation_Classifier_Model.rds'), Buffer.from('RDS_BINARY_PAYLOAD_MOCK'));
  writeFileSync(path.join(extSubDir, 'Custom_Pipeline.R'), 'summary_df <- data.frame(x=1:3)\n', 'utf8');
  writeFileSync(path.join(docsRootAbs, '外部补录材料', '知网文献参考.caj'), Buffer.from('CAJ_BINARY_MOCK'));
  writeFileSync(path.join(docsRootAbs, '历史备份手稿.csm.json'), JSON.stringify({
    schema: 'clinsaber-manuscript/v1',
    title: '历史备份手稿',
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '旧版双点后缀自动升级测试' }] }] }
  }), 'utf8');

  const uploaded = await invokeJsonRoute(
    `/api/workspace/${proj.id}/files?name=${encodeURIComponent('GraphPad_Survival.pzfx')}`,
    'POST',
    null,
    Buffer.from('<GraphPadPrismFile/>', 'utf8')
  );
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.body.format, 'pzfx');
  assert.equal(uploaded.body.previewable, false);

  const afterSnap = (await invokeJsonRoute(`/api/workspace/${proj.id}/state`, 'GET')).body;
  const cat = catalogState();
  const catGroup = cat.areas.document.find(g => g.id === proj.id);

  // Legacy .csm.json was automatically imported and upgraded on disk to single-dot .csmd
  assert.ok(afterSnap.documents.some(d => d.title === '历史备份手稿'));
  assert.ok(existsSync(path.join(docsRootAbs, '历史备份手稿.csmd')));
  assert.ok(!existsSync(path.join(docsRootAbs, '历史备份手稿.csm.json')));

  const outerFolder = afterSnap.folders.find(f => f.area === 'document' && f.name === '外部补录材料');
  assert.ok(outerFolder);
  const innerFolder = afterSnap.folders.find(f => f.area === 'document' && f.name === '芯片原始包' && f.parentId === outerFolder.id);
  assert.ok(innerFolder);

  const titles = new Set(afterSnap.files.map(f => f.title));
  assert.ok(titles.has('EPICv2_IDAT_Raw_Archive.zip'));
  assert.ok(titles.has('Methylation_Classifier_Model.rds'));
  assert.ok(titles.has('Custom_Pipeline.R'));
  assert.ok(titles.has('知网文献参考.caj'));
  assert.ok(titles.has('GraphPad_Survival.pzfx'));

  const zipEntry = afterSnap.files.find(f => f.title === 'EPICv2_IDAT_Raw_Archive.zip');
  assert.equal(zipEntry.folderId, innerFolder.id);
  assert.equal(zipEntry.previewable, false);

  const catZip = catGroup.items.find(it => it.name === 'EPICv2_IDAT_Raw_Archive.zip');
  assert.ok(catZip);
  assert.equal(catZip.tag, 'ZIP');
  assert.equal(catZip.previewable, false);

  const dlRes = await invokeJsonRoute(`/api/workspace/${proj.id}/files/${zipEntry.id}`, 'GET');
  assert.equal(dlRes.status, 200);
  assert.equal(dlRes.headers['X-Content-Type-Options'], 'nosniff');
  assert.match(String(dlRes.headers['Content-Disposition'] || ''), /^attachment;/);

  unlinkSync(path.join(docsRootAbs, '外部补录材料', '知网文献参考.caj'));
  const afterDeleteSnap = (await invokeJsonRoute(`/api/workspace/${proj.id}/state`, 'GET')).body;
  assert.ok(!afterDeleteSnap.files.some(f => f.title === '知网文献参考.caj'));
  assert.ok(store.dataDir);
});

test('rearranging multi-level folders and files in Explorer never creates empty ghost folders or resurrects moved files at root', async () => {
  const explorerSandbox = mkdtempSync(path.join(tmpdir(), 'clinsaber-explorer-move-'));
  try {
    const projRoot = path.join(explorerSandbox, 'Demo_Explorer_Study');
    mkdirSync(path.join(projRoot, '3.模拟甲资料', '模拟甲 MDT 20990101', '20990101MDT'), { recursive: true });
    mkdirSync(path.join(projRoot, '2.模拟乙资料', '1.模拟乙 SYN-002病理图片'), { recursive: true });
    writeFileSync(path.join(projRoot, '3.模拟甲资料', '模拟甲 MDT 20990101', '20990101MDT', 'MDT讨论纪要.docx'), Buffer.from('DOCX_MOCK'));
    writeFileSync(path.join(projRoot, '2.模拟乙资料', '1.模拟乙 SYN-002病理图片', 'HE_40x.png'), Buffer.from('PNG_MOCK'));

    const proj = createProject({ name: 'Explorer重组防幽灵目录测试', projectDir: projRoot, appendProjectName: false });
    const uploadedSlide = await invokeJsonRoute(
      `/api/workspace/${proj.id}/files?name=${encodeURIComponent('投稿汇报.pptx')}`,
      'POST',
      null,
      Buffer.from('PPTX_MOCK', 'utf8')
    );
    assert.equal(uploadedSlide.status, 201);
    const createdMs = await invokeJsonRoute(`/api/workspace/${proj.id}/documents`, 'POST', {
      title: '主稿v1'
    });
    assert.equal(createdMs.status, 201);

    // Initial scan indexes nested folders & files
    const snap1 = (await invokeJsonRoute(`/api/workspace/${proj.id}/state`, 'GET')).body;
    assert.ok(snap1.folders.some(f => f.name === '模拟甲 MDT 20990101'));
    assert.ok(snap1.folders.some(f => f.name === '20990101MDT'));
    assert.ok(existsSync(path.join(projRoot, '投稿汇报.pptx')));
    assert.ok(existsSync(path.join(projRoot, '主稿v1.csmd')));

    // Simulate user reorganizing folders & files directly in Windows Explorer
    const rawMatDir = path.join(projRoot, '原始材料');
    const engDir = path.join(projRoot, '工程文件');
    mkdirSync(rawMatDir, { recursive: true });
    mkdirSync(engDir, { recursive: true });

    const { renameSync } = await import('node:fs');
    renameSync(path.join(projRoot, '3.模拟甲资料'), path.join(rawMatDir, '3.模拟甲资料'));
    renameSync(path.join(projRoot, '2.模拟乙资料'), path.join(rawMatDir, '2.模拟乙资料'));
    renameSync(path.join(projRoot, '投稿汇报.pptx'), path.join(engDir, '投稿汇报.pptx'));
    renameSync(path.join(projRoot, '主稿v1.csmd'), path.join(engDir, '主稿v1.csmd'));

    // Refresh twice (workspace state + catalog) just like real UI refresh
    const snap2 = (await invokeJsonRoute(`/api/workspace/${proj.id}/state`, 'GET')).body;
    catalogState();
    const snap3 = (await invokeJsonRoute(`/api/workspace/${proj.id}/state`, 'GET')).body;

    // ZERO ghost folders or resurrected files at project root!
    assert.ok(!existsSync(path.join(projRoot, '模拟甲 MDT 20990101')), 'Must NOT create empty ghost child folder at root');
    assert.ok(!existsSync(path.join(projRoot, '20990101MDT')), 'Must NOT create empty ghost grandchild folder at root');
    assert.ok(!existsSync(path.join(projRoot, '1.模拟乙 SYN-002病理图片')), 'Must NOT create empty ghost child folder at root');
    assert.ok(!existsSync(path.join(projRoot, '投稿汇报.pptx')), 'Must NOT resurrect moved uploaded file back at root');
    assert.ok(!existsSync(path.join(projRoot, '主稿v1.csmd')), 'Must NOT resurrect moved .csmd back at root');

    // Moved files and native manuscript are cleanly tracked under their new folders
    const engFolder = snap3.folders.find(f => f.name === '工程文件' && !f.parentId);
    assert.ok(engFolder);
    const movedPptx = snap3.files.find(f => f.title === '投稿汇报.pptx');
    assert.ok(movedPptx);
    assert.equal(movedPptx.folderId, engFolder.id);
    const movedMs = snap3.documents.find(d => d.id === createdMs.body.id);
    assert.ok(movedMs);
    assert.equal(movedMs.folderId, engFolder.id);
    assert.ok(snap2.files.some(f => f.title === 'MDT讨论纪要.docx'));
  } finally {
    try { rmSync(explorerSandbox, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
