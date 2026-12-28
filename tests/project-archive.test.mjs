import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-archive-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const { createChatSession, addMessage, messages, history } = await import('../server/store.mjs');
const { createProject } = await import('../server/projects.mjs');
const { createTextOrHtmlAssetFile } = await import('../server/documents-suite.mjs');
const { routeWorkspace } = await import('../server/workspace.mjs');

function request(pathname, method = 'GET', payload) {
  return routeWorkspace({
    u: new URL('/api' + pathname, 'http://localhost'), method,
    body: async () => payload, json: (_, value) => value
  });
}

for (const action of ['archive', 'legacy DELETE']) {
  test(`project ${action} is reversible and preserves files and conversations`, async () => {
    const { id } = createProject({ name: 'Archive ' + action });
    const file = createTextOrHtmlAssetFile(id, { title: 'Draft', format: 'md', content: 'Saved text' });
    const { session_id } = createChatSession(id);
    addMessage(session_id, 'user', { text: 'Saved conversation' }, id);
    const summary = async () => (await request('/projects')).find(p => p.id === id);
    const directory = async () => (await request('/catalog')).areas.document.find(p => p.id === id);

    if (action === 'archive') await request('/catalog/action', 'POST', { action, kind: 'project', id });
    else await request('/projects/' + id, 'DELETE');
    assert.ok((await summary()).deletedAt);
    assert.equal(await directory(), undefined);
    assert.ok(history(id).some(entry => entry.summary === '归档项目'));
    await assert.rejects(request('/workspace/' + id + '/state'), { status: 404 });

    await request('/projects/' + id + '/restore', 'POST');
    const restored = await summary();
    assert.equal(restored.deletedAt, null);
    assert.equal(restored.sessions[0].session_id, session_id);
    assert.equal(messages(session_id)[0].body.text, 'Saved conversation');
    assert.ok((await directory()).items.some(item => item.id === file.id));
  });
}
