import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { tools } from './tools.mjs';
import manifest from '../package.json' with { type: 'json' };

const api = process.env.CLINSABER_API_URL || process.env.MEDAGI_API_URL || 'http://127.0.0.1:4311';
const defaultProjectHeader = () => process.env.CLINSABER_PROJECT_ID || process.env.MEDAGI_PROJECT_ID || '__active__';

function readClientInfo(server) {
  const info = server?.server?.getClientVersion?.() || null;
  return {
    clientName: String(info?.name || process.env.CLINSABER_MCP_CLIENT || '').trim(),
    clientVersion: String(info?.version || '').trim()
  };
}

function buildMcpHeaders(server, sessionId, projectHeader, withJson = false, workspaceRoot = '') {
  const { clientName, clientVersion } = readClientInfo(server);
  return {
    ...(withJson ? { 'Content-Type': 'application/json' } : {}),
    'x-clinsaber-project': projectHeader,
    'x-clinsaber-mcp-session': sessionId,
    'x-clinsaber-mcp-pid': String(process.pid),
    ...(clientName ? { 'x-clinsaber-mcp-client': encodeURIComponent(clientName) } : {}),
    ...(clientVersion ? { 'x-clinsaber-mcp-version': encodeURIComponent(clientVersion) } : {}),
    ...(workspaceRoot ? { 'x-clinsaber-workspace-root': encodeURIComponent(workspaceRoot) } : {})
  };
}

function isUsableAgentWorkspaceDir(dirPath) {
  if (!dirPath || typeof dirPath !== 'string') return false;
  const trimmed = dirPath.trim();
  if (!trimmed || trimmed.startsWith('\\\\') || (process.platform === 'win32' && trimmed.startsWith('//'))) return false;
  if (!path.isAbsolute(trimmed)) return false;
  const resolved = path.resolve(trimmed);
  const parsed = path.parse(resolved);
  if (resolved.toLowerCase() === parsed.root.toLowerCase()) return false;
  const home = os.homedir();
  if (home && resolved.toLowerCase() === path.resolve(home).toLowerCase()) return false;
  if (process.platform === 'win32') {
    const lower = resolved.toLowerCase();
    const sysRoots = [
      process.env.SystemRoot || 'C:\\Windows',
      process.env.ProgramFiles || 'C:\\Program Files',
      process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)'
    ].map(p => path.resolve(p).toLowerCase());
    if (sysRoots.some(sr => lower === sr || lower.startsWith(sr + '\\'))) return false;
  }
  return true;
}

async function resolveClientWorkspaceRoot(server) {
  const explicitEnv = String(process.env.CLINSABER_WORKSPACE_DIR || '').trim();
  if (isUsableAgentWorkspaceDir(explicitEnv)) return path.resolve(explicitEnv);

  try {
    const caps = server?.server?.getClientCapabilities?.();
    if (caps?.roots && typeof server?.server?.listRoots === 'function') {
      const listed = await Promise.race([
        server.server.listRoots(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('roots timeout')), 1200))
      ]);
      for (const r of listed?.roots || []) {
        if (typeof r?.uri === 'string' && r.uri.startsWith('file://')) {
          const fsPath = fileURLToPath(r.uri);
          if (isUsableAgentWorkspaceDir(fsPath)) return path.resolve(fsPath);
        }
      }
    }
  } catch { /* fallback to IDE / shell workspace env vars */ }

  const rawIdeFolders = String(process.env.WORKSPACE_FOLDER_PATHS || '').split(path.delimiter)[0]?.trim();
  for (const candidate of [
    rawIdeFolders,
    process.env.CURSOR_WORKSPACE_PATH,
    process.env.VSCODE_CWD,
    process.env.INIT_CWD,
    process.env.PWD,
    process.cwd()
  ]) {
    if (isUsableAgentWorkspaceDir(candidate)) return path.resolve(String(candidate));
  }
  return '';
}

export async function reportMcpSession(server, sessionId, state = 'connected', apiBase = api) {
  const { clientName, clientVersion } = readClientInfo(server);
  try {
    await fetch(`${apiBase}/api/acri/sessions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId,
        state,
        transport: 'mcp',
        clientName: clientName || 'MCP Client',
        clientVersion,
        pid: process.pid,
        projectId: defaultProjectHeader()
      }),
      signal: AbortSignal.timeout(1500)
    });
  } catch { /* workstation may not be listening yet; next heartbeat or tool call retries */ }
}

async function resolveProjectHeader(server, sessionId) {
  const raw = defaultProjectHeader();
  if (raw && raw !== '__active__') return raw;
  try {
    const r = await fetch(`${api}/api/acri/manifest`, {
      headers: buildMcpHeaders(server, sessionId, '__active__'),
      signal: AbortSignal.timeout(3000)
    });
    if (r.ok) {
      const m = await r.json();
      if (m?.activeProjectId && m.activeProjectId !== '__active__') return String(m.activeProjectId);
    }
  } catch { /* fallback */ }
  return '__active__';
}

const readOnlyTools = new Set([
  'workspace_read', 'catalog_read', 'six_library_status', 'data_read', 'data_sources',
  'analysis_read', 'document_read', 'document_verify_prose', 'file_read', 'literature_search',
  'git_log', 'git_diff', 'plugin_list', 'skill_list'
]);

const destructiveTools = new Set([
  'git_restore', 'station_mail_send', 'cohort_update', 'data_update', 'data_batch_update',
  'data_enrich_and_project', 'document_replace_text', 'document_bilingual_sync',
  'html_file_create_or_edit', 'office_file_edit', 'presentation_build', 'literature_update', 'catalog_edit',
  'plugin_register', 'skill_save', 'skill_or_plugin_forge', 'project_table_columns'
]);

export function getToolAnnotations(toolName) {
  return {
    readOnlyHint: readOnlyTools.has(toolName),
    destructiveHint: destructiveTools.has(toolName),
    openWorldHint: toolName.startsWith('browser_') || ['literature_search', 'station_mail_send'].includes(toolName)
  };
}

export function createMcpServer({ sessionId = randomUUID() } = {}) {
  const server = new McpServer({ name: 'clinsaber-workstation', version: manifest.version });
  server.mcpSessionId = sessionId;

  server.server.oninitialized = () => {
    void reportMcpSession(server, sessionId, 'connected');
  };

  server.registerResource(
    'acri-manifest',
    'clinsaber://acri/manifest',
    {
      title: 'ClinSaber ACRI Runtime Manifest',
      description: 'Live Agent-Clinical Research Interface (ACRI) manifest, active privacy policy, and six-library state.',
      mimeType: 'application/json'
    },
    async uri => {
      const proj = await resolveProjectHeader(server, sessionId);
      const r = await fetch(`${api}/api/acri/manifest`, {
        headers: buildMcpHeaders(server, sessionId, proj),
        signal: AbortSignal.timeout(15000)
      });
      const text = await r.text();
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text }] };
    }
  );

  server.registerResource(
    'six-library-topology',
    'clinsaber://workspace/six-library-status',
    {
      title: 'ClinSaber Six-Library Topology',
      description: 'Live six-library node counts, lineage bridges, and pending research gaps.',
      mimeType: 'application/json'
    },
    async uri => {
      const proj = await resolveProjectHeader(server, sessionId);
      const r = await fetch(`${api}/api/tools/six_library_status`, {
        method: 'POST',
        headers: buildMcpHeaders(server, sessionId, proj, true),
        body: '{}',
        signal: AbortSignal.timeout(15000)
      });
      const text = await r.text();
      return { contents: [{ uri: uri.href, mimeType: 'application/json', text }] };
    }
  );

  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.schema,
        annotations: getToolAnnotations(tool.name)
      },
      async args => {
        try {
          const proj = await resolveProjectHeader(server, sessionId);
          const wsRoot = tool.name === 'project_create' ? await resolveClientWorkspaceRoot(server) : '';
          const r = await fetch(`${api}/api/tools/${tool.name}`, {
            method: 'POST',
            headers: buildMcpHeaders(server, sessionId, proj, true, wsRoot),
            body: JSON.stringify(args || {}),
            signal: AbortSignal.timeout(150000)
          });
          const data = await r.json();
          if (!r.ok) throw new Error(data.error || '工具执行失败');
          return { content: [{ type: 'text', text: JSON.stringify(data) }] };
        } catch (e) {
          return { isError: true, content: [{ type: 'text', text: e.message }] };
        }
      }
    );
  }
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sessionId = randomUUID();
  const server = createMcpServer({ sessionId });
  await server.connect(new StdioServerTransport());
  void reportMcpSession(server, sessionId, 'connected');
  const hb = setInterval(() => {
    void reportMcpSession(server, sessionId, 'connected');
  }, 20_000);
  hb.unref?.();

  let closing = false;
  const cleanup = async exitAfter => {
    if (closing) return;
    closing = true;
    clearInterval(hb);
    await reportMcpSession(server, sessionId, 'disconnected');
    if (exitAfter) process.exit(0);
  };
  process.stdin.once('end', () => { void cleanup(false); });
  process.stdin.once('close', () => { void cleanup(false); });
  process.once('SIGINT', () => { void cleanup(true); });
  process.once('SIGTERM', () => { void cleanup(true); });
}

