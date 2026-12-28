import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { startBackend, workstationOrigin } from '../desktop/backend.mjs';
import pkg from '../package.json' with { type: 'json' };

const root = path.resolve(import.meta.dirname, '..');

async function listener() {
  const server = http.createServer((_req, res) => res.end('unrelated service'));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

test('desktop only uses a valid loopback port and rejects occupied non-workstation ports', async t => {
  assert.throws(() => workstationOrigin('4311/other'));
  assert.throws(() => workstationOrigin(65536));
  const server = await listener();
  t.after(() => server.close());
  const port = server.address().port;
  await assert.rejects(startBackend({ port, root }), /Port unavailable/);
  assert.equal(await (await fetch(workstationOrigin(port))).text(), 'unrelated service');
});

test('only the desktop owner can stop an idle backend, including with an open SSE connection', { timeout: 30000 }, async t => {
  const server = await listener();
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  const dataDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-desktop-'));
  process.env.CLINSABER_PROJECTS_DIR = path.join(dataDir, 'projects');
  process.env.BASEROW_URL = 'http://127.0.0.1:1';
  const owner = await startBackend({ root, port, dataDir });
  t.after(async () => {
    await owner.shutdown();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 });
  });
  assert.equal(owner.owned, true);
  const attached = await startBackend({ root, port, dataDir });
  assert.equal(attached.owned, false);
  await attached.shutdown();
  const { origin } = owner;
  assert.equal((await (await fetch(origin + '/api/health')).json()).service, 'ClinSaber');
  const manifest = await (await fetch(origin + '/api/acri/manifest', { headers: { origin } })).json();
  assert.equal(manifest.version, pkg.version);
  const stream = await fetch(origin + '/api/events');
  const drained = stream.text();

  // Send an unfinished request, then complete it without making a data change.
  const req = http.request(origin + '/api/tools/unknown', { method: 'POST', headers: { origin, Expect: '100-continue' } });
  req.flushHeaders();
  await once(req, 'continue');
  const response = once(req, 'response');
  try {
    assert.equal(await owner.shutdown(), 'busy');
  } finally {
    req.end('{}');
    (await response)[0].resume();
  }
  assert.equal(await owner.shutdown(), 'stopped');
  assert.match(await drained, /connected/);
  await assert.rejects(fetch(origin + '/api/health'));
});
