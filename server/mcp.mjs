import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { tools } from './tools.mjs';

const api = process.env.CLINSABER_API_URL || process.env.MEDAGI_API_URL || 'http://127.0.0.1:4311';
const defaultProjectHeader = () => process.env.CLINSABER_PROJECT_ID || process.env.MEDAGI_PROJECT_ID || '__active__';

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

export function createMcpServer() {
  const server = new McpServer({ name: 'clinsaber-workstation', version: '1.0.1' });

  server.registerResource(
    'acri-manifest',
    'clinsaber://acri/manifest',
    {
      title: 'ClinSaber ACRI Runtime Manifest',
      description: 'Live Agent-Clinical Research Interface (ACRI) manifest, active privacy policy, and six-library state.',
      mimeType: 'application/json'
    },
    async uri => {
      const r = await fetch(`${api}/api/acri/manifest`, {
        headers: { 'x-clinsaber-project': defaultProjectHeader() },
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
      const r = await fetch(`${api}/api/tools/six_library_status`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-clinsaber-project': defaultProjectHeader() },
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
          const r = await fetch(`${api}/api/tools/${tool.name}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-clinsaber-project': defaultProjectHeader() },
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
  const server = createMcpServer();
  await server.connect(new StdioServerTransport());
}

