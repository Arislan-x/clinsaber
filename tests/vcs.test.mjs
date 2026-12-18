import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-vcs-test-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const store = await import('../server/store.mjs');
const { createDataTable } = await import('../server/baserow.mjs');
const { createProject, saveSource, linkTable, projectDataset, sourceDataset } = await import('../server/projects.mjs');
const { callTool } = await import('../server/tools.mjs');
const { saveProjectPolicy, resolveCheckpoint } = await import('../server/checkpoints.mjs');
const {
  gitRepoDir, flushGitSync, getGitHistory, getGitCommitDetail,
  commitAssetVersion, createGitBranch, switchGitBranch, createGitTag, restoreGitCommit
} = await import('../server/vcs.mjs');

test('database Git VCS tracks commits, cell-level diffs, branches, tags, rollback, and native .git repo', async () => {
  const proj = createProject({ name: 'Git数据库测试项目' });
  const tblId = await createDataTable(
    '神经肿瘤分子队列',
    ['姓名', '病理号', '年龄', '突变谱'],
    [
      { '姓名': '甲患者', '病理号': 'P-01', '年龄': 32, '突变谱': 'IDH1 R132H; MSI-H' },
      { '姓名': '乙患者', '病理号': 'P-02', '年龄': 54, '突变谱': 'POLE P286H; TMB=262' }
    ]
  );
  const src = saveSource({ name: '神经肿瘤源库', tableId: tblId, visibility: 'private', readOnly: false, privacyMode: 'full' });
  await commitAssetVersion('source', src.id, { actor: 'human', message: '初始入库2例' });

  const pTable = await linkTable(proj.id, { name: '评估队列', sourceId: src.id });
  const initCommit = await commitAssetVersion('table', pTable.id, { projectId: proj.id, actor: 'human', message: '建立初始项目表' });

  // AI enriches columns & projects view -> auto-commits
  const enrichRes = await callTool('data_enrich_and_project', {
    table_id: pTable.id,
    update_existing_table_id: pTable.id,
    new_fields: [{ name: '队列入组结论', type: 'text' }],
    row_updates: [
      { row_id: 1, values: { '队列入组结论': 'IDH+dMMR入组' } },
      { row_id: 2, values: { '队列入组结论': 'POLE队列入组' } }
    ],
    project_table_name: '评估队列',
    target_columns: ['姓名', '病理号', '队列入组结论']
  }, proj.id);
  assert.equal(enrichRes.ok, true);

  const histAfterEnrich = await getGitHistory('table', pTable.id, proj.id);
  assert.ok(histAfterEnrich.commitCount >= 2);
  assert.equal(histAfterEnrich.activeBranch, 'main');

  // Inspect structured table diff on HEAD commit
  const headDetail = await getGitCommitDetail('table', pTable.id, histAfterEnrich.headSha, { compareTo: initCommit.sha, projectId: proj.id });
  assert.equal(headDetail.diff.kind, 'table');
  assert.ok(headDetail.diff.schemaDiff.addedFields.includes('队列入组结论'));
  assert.equal(headDetail.diff.stats.modifiedRows, 2);
  assert.match(headDetail.diff.unifiedDiff, /IDH\+dMMR入组/);

  // Tag v1.0 on main
  await createGitTag('table', pTable.id, { name: 'v1.0-初筛完成', projectId: proj.id });

  // Create branch "探索修正分支", modify row 1 on that branch, then switch back to main!
  await createGitBranch('table', pTable.id, { name: '探索修正分支', checkout: true, projectId: proj.id });
  const curDs = await projectDataset(proj.id, pTable.id);
  await callTool('data_update', {
    table_id: pTable.id,
    row_id: 1,
    patch: { '队列入组结论': '分支实验修订值' },
    expected_version: curDs.version
  }, proj.id);

  assert.equal((await projectDataset(proj.id, pTable.id)).rows[0]['队列入组结论'], '分支实验修订值');

  // Switch back to main -> row 1 immediately reverts to main's value ('IDH+dMMR入组')!
  await switchGitBranch('table', pTable.id, { name: 'main', projectId: proj.id });
  assert.equal((await projectDataset(proj.id, pTable.id)).rows[0]['队列入组结论'], 'IDH+dMMR入组');

  // Switch back to 探索修正分支 -> '分支实验修订值' is preserved!
  await switchGitBranch('table', pTable.id, { name: '探索修正分支', projectId: proj.id });
  assert.equal((await projectDataset(proj.id, pTable.id)).rows[0]['队列入组结论'], '分支实验修订值');

  // Rollback back to initCommit (before 队列入组结论 column was added)
  await switchGitBranch('table', pTable.id, { name: 'main', projectId: proj.id });
  await restoreGitCommit('table', pTable.id, { sha: initCommit.sha, reason: '测试回滚至初始状态', projectId: proj.id });
  const rolledBack = await projectDataset(proj.id, pTable.id);
  assert.equal(rolledBack.fields.length, 4);
  assert.equal((await sourceDataset(src.id)).fields.length, 4);

  // Verify real .git repository on disk has commits & tags when system git CLI is available
  await flushGitSync();
  let hasSystemGit = false;
  try { execFileSync('git', ['--version'], { stdio: 'ignore', windowsHide: true }); hasSystemGit = true; } catch { }
  if (hasSystemGit) {
    assert.ok(existsSync(path.join(gitRepoDir, '.git')));
    const gitLogOut = execFileSync('git', ['log', '--oneline'], { cwd: gitRepoDir, encoding: 'utf8', windowsHide: true });
    assert.match(gitLogOut, /初始入库2例/);
  }
});

test('manuscript Git VCS tracks prose/table edits, line-level diffs, branches, and checkpoint-protected AI git_restore', async () => {
  const proj = createProject({ name: 'Git文稿测试项目' });
  const doc = await callTool('document_create', {
    title: 'MSI-H 临床研究论文',
    text: '# 引言\n\n本研究纳入 31 例 MSI-H 胶质瘤标本。'
  }, proj.id);

  const h1 = await getGitHistory('document', doc.id, proj.id);
  assert.equal(h1.commitCount, 1);
  const v1Sha = h1.headSha;

  const updatedDoc = await callTool('document_append', {
    id: doc.id,
    text: '## 结果\n\n其中 IDH 突变伴 dMMR 共 4 例，POLE 热点突变 1 例。',
    expected_version: store.get('document', doc.id).version
  }, proj.id);
  assert.ok(updatedDoc.version > doc.version);

  const h2 = await getGitHistory('document', doc.id, proj.id);
  assert.equal(h2.commitCount, 2);

  const diffDetail = await getGitCommitDetail('document', doc.id, h2.headSha, { compareTo: 'parent', projectId: proj.id });
  assert.equal(diffDetail.diff.kind, 'document');
  assert.ok(diffDetail.diff.stats.lineAdditions >= 2);
  assert.ok(diffDetail.diff.lineDiff.some(l => l.type === 'add' && l.text.includes('POLE 热点突变')));

  // Branch manuscript for reviewer revision
  await createGitBranch('document', doc.id, { name: '一审修回版', checkout: true, projectId: proj.id });
  await callTool('document_replace_text', {
    id: doc.id,
    old_text: '本研究纳入 31 例 MSI-H 胶质瘤标本。',
    new_text: '本研究纳入 27 例患者（共 31 份纵向与原发 MSI-H 标本）。',
    expected_version: store.get('document', doc.id).version
  }, proj.id);
  assert.match(JSON.stringify(store.get('document', doc.id).content), /27 例患者/);

  // Checkout main -> back to original wording
  await switchGitBranch('document', doc.id, { name: 'main', projectId: proj.id });
  assert.match(JSON.stringify(store.get('document', doc.id).content), /本研究纳入 31 例 MSI-H 胶质瘤标本/);
  assert.ok(JSON.stringify(store.get('document', doc.id).content).includes('POLE 热点突变'));

  // Enable clinician checkpoint mode -> AI calling git_restore is intercepted until approved!
  saveProjectPolicy(proj.id, { checkpointMode: true });
  const cp = await callTool('git_restore', { kind: 'document', id: doc.id, sha: v1Sha, reason: '回退结果段落重写' }, proj.id);
  assert.equal(cp.checkpointPending, true);
  assert.ok(JSON.stringify(store.get('document', doc.id).content).includes('POLE 热点突变'));

  await resolveCheckpoint(proj.id, cp.checkpointId, { decision: 'approve', reason: '同意回退重写' }, callTool);
  assert.ok(!JSON.stringify(store.get('document', doc.id).content).includes('POLE 热点突变'));
});
