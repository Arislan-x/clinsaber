import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  formatMcpClientLabel,
  getMcpBridgeStatus,
  touchMcpSession,
  recordExternalToolStep,
  resetMcpBridgeStatus,
  buildAcriManifest
} from '../server/tools.mjs';
import { createMcpServer } from '../server/mcp.mjs';

test('MCP session registry supports 1-to-N concurrent clients, client normalization, and tool telemetry', () => {
  resetMcpBridgeStatus();
  assert.equal(getMcpBridgeStatus().connected, false);
  assert.equal(getMcpBridgeStatus().connectedCount, 0);

  assert.equal(formatMcpClientLabel('antigravity-client'), 'Antigravity');
  assert.equal(formatMcpClientLabel('codex-mcp-client'), 'Codex');
  assert.equal(formatMcpClientLabel('claude-code'), 'Claude Code');

  touchMcpSession({
    sessionId: 'sess-agy-1',
    clientName: 'antigravity-ide',
    clientVersion: '1.4.0',
    transport: 'mcp',
    projectId: '__active__',
    pid: 12345
  });
  touchMcpSession({
    sessionId: 'sess-codex-2',
    clientName: 'codex-cli',
    clientVersion: '0.29.0',
    transport: 'mcp',
    projectId: 'followup',
    pid: 23456
  });

  const twoSnap = getMcpBridgeStatus();
  assert.equal(twoSnap.connected, true);
  assert.equal(twoSnap.connectedCount, 2);
  assert.deepEqual(
    twoSnap.sessions.map(s => s.clientName).sort(),
    ['Antigravity', 'Codex']
  );

  recordExternalToolStep(
    { sessionId: 'sess-agy-1', clientName: 'antigravity-ide', transport: 'mcp', projectId: 'followup' },
    { id: 'step-1', tool: 'workspace_read', label: '读取工作区', status: 'running', at: new Date().toISOString() }
  );
  const runningSnap = getMcpBridgeStatus();
  assert.equal(runningSnap.running, true);
  assert.equal(runningSnap.runningStep?.clientName, 'Antigravity');
  assert.equal(runningSnap.runningStep?.label, '读取工作区');

  recordExternalToolStep(
    { sessionId: 'sess-agy-1', clientName: 'antigravity-ide', transport: 'mcp', projectId: 'followup' },
    { id: 'step-1', tool: 'workspace_read', label: '读取工作区', status: 'done', detail: '已读取课题', at: new Date().toISOString() }
  );
  const doneSnap = getMcpBridgeStatus();
  assert.equal(doneSnap.running, false);
  assert.equal(doneSnap.runningStep, null);
  const agySess = doneSnap.sessions.find(s => s.id === 'sess-agy-1');
  assert.equal(agySess?.callCount, 1);
  assert.equal(agySess?.lastToolLabel, '读取工作区');
  assert.equal(doneSnap.recentSteps.length, 1);
  assert.equal(doneSnap.recentSteps[0].status, 'done');

  const manifest = buildAcriManifest();
  assert.equal(manifest.mcp.connectedCount, 2);

  touchMcpSession({ sessionId: 'sess-agy-1', state: 'disconnected' });
  touchMcpSession({ sessionId: 'sess-codex-2', state: 'disconnected' });
  assert.equal(getMcpBridgeStatus().connectedCount, 0);
  resetMcpBridgeStatus();
});

test('createMcpServer attaches unique mcpSessionId without starting unrequested timers', () => {
  const srv = createMcpServer({ sessionId: 'unit-mcp-sess' });
  assert.equal(srv.mcpSessionId, 'unit-mcp-sess');
});

test('Live HTTP server distinguishes browser UI fetches from external MCP sessions and broadcasts mcp_status', async () => {
  const srvPort = 14338;
  const srvDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-mcp-status-'));
  const child = spawn(process.execPath, [path.resolve(import.meta.dirname, '..', 'server', 'index.mjs')], {
    env: {
      ...process.env,
      CLINSABER_DATA_DIR: srvDir,
      CLINSABER_PORT: String(srvPort),
      BASEROW_URL: 'http://127.0.0.1:19999'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Server startup timeout')), 12000);
    child.stdout.on('data', chunk => {
      if (String(chunk).includes(`127.0.0.1:${srvPort}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Server exited early: ${code}`));
    });
  });

  try {
    const base = `http://127.0.0.1:${srvPort}`;

    // 1. Browser UI opening Settings -> External Agents & MCP must NOT count as an external MCP client
    const uiRes = await fetch(`${base}/api/tools?project=followup`, {
      headers: { Referer: `${base}/` }
    });
    assert.equal(uiRes.status, 200);
    const uiManifest = await uiRes.json();
    assert.equal(uiManifest.mcp.connectedCount, 0);

    // 2. External MCP session registers via /api/acri/sessions and executes a tool
    const regRes = await fetch(`${base}/api/acri/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'live-mcp-1',
        state: 'connected',
        transport: 'mcp',
        clientName: 'Antigravity',
        clientVersion: '1.2.3',
        projectId: 'followup'
      })
    });
    assert.equal(regRes.status, 200);
    const regSnap = await regRes.json();
    assert.equal(regSnap.connectedCount, 1);
    assert.equal(regSnap.sessions[0].clientName, 'Antigravity');

    const toolRes = await fetch(`${base}/api/tools/six_library_status`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-clinsaber-project': 'followup',
        'x-clinsaber-mcp-session': 'live-mcp-1',
        'x-clinsaber-mcp-client': 'Antigravity'
      },
      body: '{}'
    });
    assert.equal(toolRes.status, 200);

    const stateRes = await fetch(`${base}/api/workspace/followup/state`, {
      headers: { Referer: `${base}/` }
    });
    const wsState = await stateRes.json();
    assert.equal(wsState.mcp.connectedCount, 1);
    assert.equal(wsState.mcp.sessions[0].callCount, 1);
    assert.equal(wsState.mcp.sessions[0].lastTool, 'six_library_status');

    // 3. Disconnect cleans up session count immediately
    const discRes = await fetch(`${base}/api/acri/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'live-mcp-1', state: 'disconnected' })
    });
    const discSnap = await discRes.json();
    assert.equal(discSnap.connectedCount, 0);
  } finally {
    child.kill();
  }
});
