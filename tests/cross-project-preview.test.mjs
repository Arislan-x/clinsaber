import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-preview-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999';
process.env.CLINSABER_UI_TOKEN = 'local-preview-test-session';

const { put, get } = await import('../server/store.mjs');
const { createProject, linkTable, saveSource } = await import('../server/projects.mjs');
const { createDataTable } = await import('../server/baserow.mjs');
const { commitAssetVersion } = await import('../server/vcs.mjs');
const { catalogState } = await import('../server/catalog.mjs');
const { createTextOrHtmlAssetFile } = await import('../server/documents-suite.mjs');
const { routeWorkspace } = await import('../server/workspace.mjs');
const { setActiveUiProjectId, getActiveUiProjectId } = await import('../server/tools.mjs');

function preview(projectId, kind, id, method = 'GET') {
  return routeWorkspace({
    req: { headers: { 'x-clinsaber-ui-token': process.env.CLINSABER_UI_TOKEN } },
    u: new URL(`http://localhost/api/workspace/${projectId}/preview/${kind}/${id}`),
    method, json: (_, value) => value
  });
}

test('preview reads only the requested project asset and leaves the UI and MCP project unchanged', async () => {
  const local = createProject({ name: 'Local' });
  const { id: projectId } = createProject({ name: 'Remote' });
  setActiveUiProjectId(local.id);
  const doc = put('document', 'other-doc', {
    projectId, title: 'Other document',
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Preview text' }] }] }
  });
  const file = createTextOrHtmlAssetFile(projectId, { title: 'Readme', format: 'md', content: 'Read only' });
  const mark = put('bookmark', 'mark', { projectId, name: 'Site', url: 'https://example.org/' });
  assert.match((await preview(projectId, 'document', doc.id)).markdown, /Preview text/);
  assert.equal((await preview(projectId, 'file', file.id)).file.title, file.title);
  assert.equal((await preview(projectId, 'bookmark', mark.id)).bookmark.url, mark.url);
  await assert.rejects(preview(local.id, 'document', doc.id), { status: 404 });
  await assert.rejects(preview(projectId, 'document', doc.id, 'POST'), { status: 404 });
  assert.deepEqual(get('document', doc.id), doc);
  assert.equal(getActiveUiProjectId(), local.id);
});

test('cross-project catalog entries use asset edit times and paper links resolve to the original record', async () => {
  const { id: projectId } = createProject({ name: 'Library' });
  const file = createTextOrHtmlAssetFile(projectId, { title: 'Notes', format: 'txt', content: 'Draft' });
  put('literature', 'reference', { title: 'First title', authors: 'Test', year: 2026 });
  const link = put('paper_link', 'link', { projectId, paperId: 'reference' });
  const paper = put('literature', 'reference', { title: 'Revised title', authors: 'Test', year: 2026 });
  const { areas } = catalogState();
  const entry = (area, id) => areas[area].find(p => p.id === projectId).items.find(item => item.id === id);
  assert.equal(entry('document', file.id).updated, file.updated);
  assert.equal(entry('literature', link.id).updated, paper.updated);
  assert.equal((await preview(projectId, 'paper', link.id)).paper.title, paper.title);
});

test('catalog includes the linked table version time and preview returns the saved analysis', async () => {
  const { id: projectId } = createProject({ name: 'Tables' });
  const tableId = await createDataTable('Sample', ['value'], [{ value: '1' }]);
  const source = saveSource({ name: 'Sample', tableId, visibility: 'public' });
  const table = await linkTable(projectId, { name: 'Subset', sourceId: source.id });
  const head = await commitAssetVersion('table', table.id, { projectId, message: 'Test version' });
  const group = catalogState().areas.data.find(p => p.id === projectId);
  assert.equal(group.items.find(item => item.id === table.id).updated, head.created);
  const analysis = put('analysis', 'saved-result', {
    projectId, name: 'Result', tableId: table.id, sourceId: source.id,
    filter: table.filter, n: 1, rows: [{ count: 1 }]
  });
  assert.deepEqual((await preview(projectId, 'analysis', analysis.id)).rows, analysis.rows);
  assert.deepEqual(get('analysis', analysis.id), analysis);
});
