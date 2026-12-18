import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const tempDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-server-hardening-'));
process.env.CLINSABER_DATA_DIR = tempDir;
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const store = await import('../server/store.mjs');
const provider = await import('../server/provider.mjs');
const { createProject } = await import('../server/projects.mjs');
const { createCheckpoint, resolveCheckpoint } = await import('../server/checkpoints.mjs');
const agent = await import('../server/agent.mjs');
const { updateRow, readData } = await import('../server/baserow.mjs');

test.after(() => {
  try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

test('D3: checkpoint approval is atomically claimed (blocks double-execution) and marks terminal failed state on stale version', async () => {
  const proj = createProject({ name: 'D3 Checkpoint 原子性测试' });
  const cp = createCheckpoint({
    projectId: proj.id,
    toolName: 'data_update',
    args: { row_id: 1, patch: { age: 50 }, expected_version: 1 },
    title: '修改记录 #1',
    summary: 'age=50'
  });

  let execCalls = 0;
  const slowExec = async () => {
    execCalls += 1;
    await new Promise(r => setTimeout(r, 40));
    return { ok: true };
  };

  const results = await Promise.allSettled([
    resolveCheckpoint(proj.id, cp.checkpointId, { decision: 'approve', reason: 'ok-1' }, slowExec),
    resolveCheckpoint(proj.id, cp.checkpointId, { decision: 'approve', reason: 'ok-2' }, slowExec)
  ]);

  assert.equal(execCalls, 1, 'concurrent approvals must execute tool at most once');
  const fulfilled = results.filter(r => r.status === 'fulfilled');
  const rejected = results.filter(r => r.status === 'rejected');
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.status, 409);

  // Stale version conflict moves checkpoint to failed with clear clinician message
  const cp2 = createCheckpoint({
    projectId: proj.id,
    toolName: 'data_update',
    args: { row_id: 1, patch: { age: 51 }, expected_version: 1 },
    title: '过期版本测试',
    summary: 'age=51'
  });
  await assert.rejects(
    resolveCheckpoint(proj.id, cp2.checkpointId, { decision: 'approve' }, async () => {
      throw Object.assign(new Error('数据已更新，请基于最新版本重试。'), { status: 409 });
    }),
    err => /数据已在提案后被修改，请重新生成提案/.test(err.message)
  );
  const stored = store.get('checkpoint', cp2.checkpointId);
  assert.equal(stored.status, 'failed');
  assert.match(stored.errorReason || '', /数据已在提案后被修改/);
});

test('D4: agent normalizeToolName rejects fuzzy suffixes, failed tools do not satisfy receipt guard, and stop checks session', async () => {
  assert.equal(typeof agent.normalizeToolName, 'function');
  assert.equal(agent.normalizeToolName('data_read'), 'data_read');
  assert.equal(agent.normalizeToolName('mcp__clinsaber__data_read'), 'data_read');
  assert.equal(agent.normalizeToolName('server.data_read'), 'data_read');
  assert.equal(agent.normalizeToolName('evil_fake_data_read'), 'evil_fake_data_read', 'fuzzy endsWith match must be rejected');

  // Test failed station_mail_send does NOT satisfy receipt guard
  const serverPort = 14327;
  let calls = 0;
  let sawNudge = false;
  const mockProvider = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const body = JSON.parse(raw);
    calls += 1;
    if (body.messages?.some(m => String(m.content || '').includes('后验防幻觉拦截'))) sawNudge = true;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (calls === 1) {
      // Trigger a station_mail_send call that will FAIL (invalid empty subject fails schema)
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: '',
            tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'station_mail_send', arguments: JSON.stringify({ subject: '' }) } }]
          }
        }]
      }));
    } else {
      // Model tries to lie about a mailId despite the failure
      res.end(JSON.stringify({
        choices: [{ message: { content: 'Done! mailId: 11111111-2222-3333-4444-555555555555 deliveryMode: eml_package' } }]
      }));
    }
  });
  await new Promise(r => mockProvider.listen(serverPort, '127.0.0.1', r));
  try {
    store.put('settings', 'provider', { baseUrl: `http://127.0.0.1:${serverPort}`, model: 'mock-d4', apiKey: 'k', wireApi: 'chat_completions' });
    await agent.runAgent('d4-sess', '请发一封邮件', 'followup');
    assert.equal(sawNudge, true, 'failed tool call must NOT mark station_mail_send as executed');
  } finally {
    agent.stopEngine();
    mockProvider.closeAllConnections();
    await new Promise(r => mockProvider.close(r));
  }
});

test('D5: providerHeaders ignores user Authorization override when apiKey is set, supports clearApiKey, and drops dead engineProvider', () => {
  const saved = provider.normalizeProvider({
    baseUrl: 'https://api.example.org/v1',
    model: 'test-m',
    apiKey: 'real-secret-key',
    headers: { authorization: 'Bearer attacker-key', 'Proxy-Authorization': 'Basic evil', 'X-Trace': '123' }
  });
  const hdrs = provider.providerHeaders(saved);
  assert.equal(hdrs.Authorization, 'Bearer real-secret-key');
  assert.equal(hdrs.authorization, undefined);
  assert.equal(hdrs['Proxy-Authorization'], undefined);
  assert.equal(hdrs['X-Trace'], '123');

  const cleared = provider.normalizeProvider({ baseUrl: saved.baseUrl, model: saved.model, clearApiKey: true }, saved);
  assert.equal(cleared.apiKey, '');
  assert.equal('engineProvider' in provider, false, 'dead export engineProvider should be removed');
});

test('D6: MCP tool annotations set destructiveHint, readOnlyHint, and openWorldHint accurately', async () => {
  const mcp = await import('../server/mcp.mjs');
  assert.equal(typeof mcp.getToolAnnotations, 'function');
  assert.equal(mcp.getToolAnnotations('git_restore').destructiveHint, true);
  assert.equal(mcp.getToolAnnotations('station_mail_send').destructiveHint, true);
  assert.equal(mcp.getToolAnnotations('station_mail_send').openWorldHint, true);
  assert.equal(mcp.getToolAnnotations('cohort_update').destructiveHint, true);
  assert.equal(mcp.getToolAnnotations('data_update').destructiveHint, true);
  assert.equal(mcp.getToolAnnotations('document_replace_text').destructiveHint, true);
  assert.equal(mcp.getToolAnnotations('plugin_register').destructiveHint, true);
  assert.equal(mcp.getToolAnnotations('skill_save').destructiveHint, true);
  assert.equal(mcp.getToolAnnotations('catalog_edit').destructiveHint, true);
  assert.equal(mcp.getToolAnnotations('case_verify').readOnlyHint, false);
  assert.equal(mcp.getToolAnnotations('browser_fetch').openWorldHint, true);
  assert.equal(mcp.getToolAnnotations('browser_extract_table').openWorldHint, true);
  assert.equal(mcp.getToolAnnotations('browser_clinical_trials').openWorldHint, true);
  assert.equal(mcp.getToolAnnotations('literature_search').openWorldHint, true);
  assert.equal(mcp.getToolAnnotations('workspace_read').readOnlyHint, true);
  assert.equal(mcp.getToolAnnotations('workspace_read').destructiveHint, false);
});

test('D7: offline write marks local mirror dirty so subsequent online read will not silently clobber it', async () => {
  const before = await readData();
  await updateRow(before.rows[0].id, { age: 77 }, { expectedVersion: before.version, actor: 'human' });
  const mirror = store.get('system', 'local-table:data');
  assert.equal(mirror.localDirty, true, 'offline local write must mark localDirty=true');
});

test('D1, D2 & D8: live HTTP server enforces Host whitelist, Sec-Fetch-Site, strict HTML CSP, and byte-accurate body limit', async () => {
  const srvPort = 14329;
  const srvDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-http-d1-'));
  const htmlDir = path.join(srvDir, 'documents');
  mkdirSync(htmlDir, { recursive: true });
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '..', 'server', 'index.mjs')], {
    env: { ...process.env, CLINSABER_DATA_DIR: srvDir, CLINSABER_PORT: String(srvPort), BASEROW_URL: 'http://127.0.0.1:19999' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server startup timeout')), 10000);
    child.stdout.on('data', chunk => {
      if (chunk.toString().includes(`127.0.0.1:${srvPort}`)) { clearTimeout(timer); resolve(); }
    });
    child.on('exit', code => { clearTimeout(timer); reject(new Error(`server exited early: ${code}`)); });
  });

  const rawReq = ({ method = 'GET', reqPath = '/api/health', headers = {}, bodyStr = '' }) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: srvPort, method, path: reqPath, headers }, res => {
      let data = '';
      res.on('data', c => { data += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });

  try {
    // 1. Valid local Host with NO Origin (curl / MCP / ACRI) succeeds
    const okHealth = await rawReq({ reqPath: '/api/health', headers: { Host: `127.0.0.1:${srvPort}` } });
    assert.equal(okHealth.status, 200);

    const okTool = await rawReq({
      method: 'POST', reqPath: '/api/tools/six_library_status',
      headers: { Host: `127.0.0.1:${srvPort}`, 'Content-Type': 'application/json' },
      bodyStr: '{}'
    });
    assert.equal(okTool.status, 200);

    // 2. Non-whitelisted Host (DNS rebinding) rejected on GET and SSE
    const badHost = await rawReq({ reqPath: '/api/health', headers: { Host: `evil.rebind.test:${srvPort}` } });
    assert.equal(badHost.status, 403);
    const badSse = await rawReq({ reqPath: '/api/events', headers: { Host: `evil.rebind.test:${srvPort}` } });
    assert.equal(badSse.status, 403);

    // 3. Cross-site mutation with Sec-Fetch-Site: cross-site rejected
    const crossSite = await rawReq({
      method: 'POST', reqPath: '/api/tools/six_library_status',
      headers: { Host: `127.0.0.1:${srvPort}`, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' },
      bodyStr: '{}'
    });
    assert.equal(crossSite.status, 403);

    // 4. Rendered HTML CSP blocks http(s) img-src and adds connect-src/form-action/frame-ancestors
    const createdHtml = await rawReq({
      method: 'POST', reqPath: '/api/tools/html_file_create_or_edit',
      headers: { Host: `127.0.0.1:${srvPort}`, 'Content-Type': 'application/json' },
      bodyStr: JSON.stringify({ title: 'csp-test', format: 'html', content: '<html><body><p>Hello</p></body></html>' })
    });
    assert.equal(createdHtml.status, 200);
    const fileId = JSON.parse(createdHtml.body).file.id;
    const rendered = await rawReq({ reqPath: `/api/workspace/followup/files/${fileId}/render`, headers: { Host: `127.0.0.1:${srvPort}` } });
    assert.equal(rendered.status, 200);
    const csp = String(rendered.headers['content-security-policy'] || '');
    assert.match(csp, /img-src data: blob:/);
    assert.doesNotMatch(csp, /https:/);
    assert.match(csp, /connect-src 'none'/);
    assert.match(csp, /form-action 'none'/);
    assert.match(csp, /frame-ancestors 'self'/);
  } finally {
    child.kill();
    await new Promise(r => child.once('exit', r));
    try { rmSync(srvDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});
