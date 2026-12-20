import http from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Papa from 'papaparse';
import { root, dataDir, get, list, put, history, versions, events, messages, sessions, createChatSession, addMessage, chatSession } from './store.mjs';
import { ensureDatabase, readData, updateRow, addRow, addField, importRows } from './baserow.mjs';
import { analyses, runAnalysis, synchronizeAnalyses } from './analysis.mjs';
import { addPaper, updatePaper, searchPubMed, saveDocument, appendAnalysis, insertCitation, exportDocx, publicSettings, saveSettings } from './domain.mjs';
import { callTool, buildAcriManifest, getActiveUiProjectId } from './tools.mjs';
import { runAgent, testProvider, agentStatus, stopEngine, currentAgentRun, recordAgentStep } from './agent.mjs';
import { routeWorkspace } from './workspace.mjs';
import { owned, projectOf, sourceProtection } from './projects.mjs';
import { assertUiAdminRequest, getUiSessionToken, injectUiTokenMeta } from './ui-auth.mjs';
import { inspectLocalMtEnvironment, deployLocalMtModel, cancelLocalMtDeployment } from './local-mt.mjs';

const production = process.argv.includes('--production');
const port = Number(process.env.CLINSABER_PORT || process.env.MEDAGI_PORT || 4311);
const clients = new Set();
for (const name of ['change', 'chat', 'agent_step', 'agent_stream', 'bilingual_stream', 'local_mt_deploy']) {
  events.on(name, data => { for (const c of clients) c.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`); });
}
function json(res, value, status = 200) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
const MAX_BODY_BYTES = 25 * 1024 * 1024;
async function body(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let totalBytes = 0;
  for await (const b of req) {
    const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      try { req.destroy(); } catch { }
      throw Object.assign(new Error('请求超过 25MB。'), { status: 413 });
    }
    chunks.push(buf);
  }
  if (!totalBytes) return {};
  return JSON.parse(Buffer.concat(chunks, totalBytes).toString('utf8'));
}
const extraOrigins = String(process.env.CLINSABER_ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
const origins = new Set([
  'http://127.0.0.1:4310', 'http://localhost:4310', 'http://[::1]:4310',
  `http://127.0.0.1:${port}`, `http://localhost:${port}`, `http://[::1]:${port}`,
  ...extraOrigins
]);
const extraHosts = String(process.env.CLINSABER_ALLOWED_HOSTS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
const allowedHosts = new Set([
  '127.0.0.1', 'localhost', '[::1]',
  '127.0.0.1:4310', 'localhost:4310', '[::1]:4310',
  `127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`,
  ...extraHosts
]);
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const server = http.createServer(async (req, res) => {
  try {
    const method = req.method || 'GET';
    const hostHeader = String(req.headers.host || '').trim().toLowerCase();
    if (hostHeader && !allowedHosts.has(hostHeader)) return json(res, { error: '不允许的 Host 主机头。' }, 403);
    if (req.headers.origin && !origins.has(req.headers.origin)) return json(res, { error: '不允许的来源。' }, 403);
    const u = new URL(req.url, 'http://127.0.0.1'); const p = u.pathname;
    const isCrossSite = String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site';
    if ((!SAFE_HTTP_METHODS.has(method) || p.startsWith('/api/')) && isCrossSite) {
      return json(res, { error: '已拦截跨站请求。' }, 403);
    }
    if (p === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'Connection': 'keep-alive' });
      res.write(': connected\n\n'); clients.add(res);
      const beat = setInterval(() => res.write(': heartbeat\n\n'), 20000);
      req.on('close', () => { clients.delete(res); clearInterval(beat); });
      return;
    }
    if (p === '/api/health') return json(res, { ok: true, service: 'ClinSaber', r: true, agent: agentStatus() });
    if (p === '/api/projects' || p.startsWith('/api/projects/') || p.startsWith('/api/workspace/') || p === '/api/catalog' || p.startsWith('/api/catalog/')) {
      return await routeWorkspace({ req, res, u, method, json, body });
    }
    if (p === '/api/state') return json(res, { project: get('project', 'followup'), literature: list('literature').filter(x => !x.deletedAt), documents: list('document').filter(x => !x.deletedAt), analyses: analyses(), history: history('followup'), versions: versions(), settings: publicSettings(), agent: agentStatus(), sessions: sessions() });
    if (p === '/api/data' && method === 'GET') {
      try { if (sourceProtection('demo-cases').privacyMode === 'schema_only') assertUiAdminRequest(req, '读取受保护原始数据'); } catch (err) { if (err?.status === 401) throw err; }
      return json(res, await readData());
    }
    if (p === '/api/data' && method === 'POST') { const r = await addRow(await body(req), 'human', undefined, 'followup'); void synchronizeAnalyses(); return json(res, r); }
    if (/^\/api\/data\/\d+$/.test(p) && method === 'PATCH') { const b = await body(req); const r = await updateRow(Number(p.split('/').at(-1)), b.patch, { expectedVersion: b.expectedVersion, projectId: 'followup' }); void synchronizeAnalyses(); return json(res, r); }
    if (p === '/api/data/fields' && method === 'POST') { const b = await body(req); return json(res, await addField(b.name, b.type, undefined, 'human', 'followup')); }
    if (p === '/api/data/import' && method === 'POST') { const b = await body(req); const parsed = Papa.parse(b.csv, { header: true, skipEmptyLines: true, dynamicTyping: true }); if (parsed.errors.length) throw new Error('CSV 格式无法解析。'); return json(res, await importRows(parsed.data)); }
    if (p === '/api/data/export') {
      try { if (sourceProtection('demo-cases').privacyMode === 'schema_only') assertUiAdminRequest(req, '导出受保护原始数据'); } catch (err) { if (err?.status === 401) throw err; }
      const d = await readData();
      res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Disposition': 'attachment; filename="clinsaber-cohort.csv"' });
      return res.end('\ufeff' + Papa.unparse(d.rows));
    }
    if (p === '/api/project' && method === 'PATCH') { const b = await body(req); const current = get('project', 'followup'); const r = put('project', 'followup', { ...current, ...b.patch }, { expectedVersion: b.expectedVersion, summary: '更新研究项目', projectId: 'followup' }); void synchronizeAnalyses(); return json(res, r); }
    if (p === '/api/literature/search') return json(res, await searchPubMed(u.searchParams.get('q') || ''));
    if (p === '/api/literature' && method === 'POST') return json(res, addPaper(await body(req)));
    if (p.startsWith('/api/literature/') && method === 'PATCH') { const b = await body(req); return json(res, updatePaper(p.split('/').at(-1), b.patch, { expectedVersion: b.expectedVersion })); }
    if (p.startsWith('/api/documents/') && method === 'PATCH') { const b = await body(req); const id = p.split('/').at(-1); projectOf(); owned('document', id, 'followup'); return json(res, saveDocument(id, { content: b.patch.content }, { expectedVersion: b.expectedVersion })); }
    if (p === '/api/document/analysis' && method === 'POST') { const b = await body(req); return json(res, appendAnalysis('manuscript', b.analysisId, 'human', b.expectedVersion)); }
    if (p === '/api/document/citation' && method === 'POST') { const b = await body(req); return json(res, insertCitation('manuscript', b.paperId, b.expectedVersion)); }
    if (p === '/api/document/export') { const output = await exportDocx('manuscript'); res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'Content-Disposition': 'attachment; filename="clinsaber-manuscript.docx"' }); return res.end(output); }
    if (p === '/api/analyses' && method === 'POST') return json(res, await runAnalysis({ ...await body(req), projectId: 'followup', id: undefined }));
    if (/^\/api\/analyses\/[a-f0-9-]+\/(figure\.svg|figure\.png|cohort\.csv|analysis\.R|summary\.csv|derived\.csv)$/.test(p)) {
      const [, , , id, file] = p.split('/'); const a = get('analysis', id); const target = path.join(dataDir, 'analyses', a?.runId || id, file);
      if (!a || (a.projectId && a.projectId !== 'followup') || !existsSync(target)) return json(res, { error: '文件不存在。' }, 404);
      if (['cohort.csv', 'derived.csv', 'analysis.R'].includes(file) && a.sourceId && (() => { try { return sourceProtection(a.sourceId).privacyMode === 'schema_only'; } catch { return false; } })()) {
        assertUiAdminRequest(req, '读取受保护队列分析底层快照');
      }
      const mime = file.endsWith('.svg') ? 'image/svg+xml' : file.endsWith('.png') ? 'image/png' : file.endsWith('.csv') ? 'text/csv; charset=utf-8' : 'text/plain; charset=utf-8';
      const headers = {
        'Content-Type': mime,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
        ...(mime === 'image/svg+xml' ? { 'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'" } : {})
      };
      res.writeHead(200, headers);
      return res.end(readFileSync(target));
    }
    if (p === '/api/settings' && method === 'POST') { assertUiAdminRequest(req, '修改模型连接与系统设置'); return json(res, saveSettings(await body(req))); }
    if (p === '/api/settings' && method === 'GET') return json(res, publicSettings());
    if (p === '/api/settings/test' && method === 'POST') {
      assertUiAdminRequest(req, '测试模型连接配置');
      const b = await body(req);
      return json(res, await testProvider(b?.target === 'translation' ? 'translation' : 'agent'));
    }
    if (p === '/api/settings/local-mt/env' && method === 'GET') {
      assertUiAdminRequest(req, '检测本地翻译模型运行环境');
      return json(res, await inspectLocalMtEnvironment());
    }
    if (p === '/api/settings/local-mt/deploy' && method === 'POST') {
      assertUiAdminRequest(req, '一键部署本地翻译模型');
      return json(res, await deployLocalMtModel(await body(req)));
    }
    if (p === '/api/settings/local-mt/cancel' && method === 'POST') {
      assertUiAdminRequest(req, '取消本地翻译模型部署');
      return json(res, cancelLocalMtDeployment());
    }
    if (p === '/api/chat/sessions' && method === 'POST') { const { projectId } = await body(req); if (projectId !== 'followup') return json(res, { error: '找不到项目。' }, 404); return json(res, createChatSession(projectId), 201); }
    if (p === '/api/chat/messages') { const id = u.searchParams.get('session') || 'welcome'; if (chatSession(id)?.project_id && chatSession(id).project_id !== 'followup') return json(res, { error: '当前项目没有该会话。' }, 404); return json(res, messages(id)); }
    if (p === '/api/chat' && method === 'POST') {
      const b = await body(req); if (!b.text?.trim()) throw new Error('请输入任务。'); if (!publicSettings().configured) throw new Error('请先配置模型连接。');
      const id = b.sessionId || randomUUID(); if (chatSession(id)?.project_id && chatSession(id).project_id !== 'followup') return json(res, { error: '当前项目没有该会话。' }, 404);
      void runAgent(id, b.text, 'followup').catch(e => addMessage(id, 'error', { text: e.message }, 'followup'));
      return json(res, { sessionId: id }, 202);
    }
    if (p === '/api/demo' && method === 'POST') {
      const b = await body(req); const sessionId = b.sessionId || 'welcome';
      if (chatSession(sessionId)?.project_id && chatSession(sessionId).project_id !== 'followup') return json(res, { error: '当前项目没有该会话。' }, 404);
      const a = await runAnalysis({ type: 'baseline', autoSync: true }, 'demo'); const d = get('document', 'manuscript'); appendAnalysis('manuscript', a.id, 'demo', d.version);
      addMessage(sessionId, 'assistant', { text: '示例流程已完成：读取了 ' + a.n + ' 条模拟记录，运行 R 并写入文稿。', demo: true }, 'followup');
      return json(res, { analysisId: a.id });
    }
    if ((p === '/api/tools' || p === '/api/acri/manifest') && method === 'GET') {
      const reqProj = u.searchParams.get('project') || req.headers['x-clinsaber-project'] || undefined;
      return json(res, buildAcriManifest({ projectId: reqProj ? String(reqProj) : undefined, apiBaseUrl: `http://127.0.0.1:${port}` }));
    }
    if (p.startsWith('/api/tools/') && method === 'POST') {
      const name = p.split('/').at(-1);
      const headerProject = req.headers['x-clinsaber-project'] || req.headers['x-medagi-project'];
      const runCtx = currentAgentRun();
      const targetProject = (!headerProject || headerProject === '__active__') ? (runCtx.projectId || getActiveUiProjectId()) : String(headerProject);
      const result = await callTool(name, await body(req), targetProject, {
        sessionId: runCtx.sessionId,
        onStep: runCtx.sessionId ? recordAgentStep : undefined
      });
      return json(res, result);
    }
    if (p === '/website' && method === 'GET') {
      res.writeHead(302, { Location: '/website/' });
      return res.end();
    }
    if (p.startsWith('/website/') && method === 'GET') {
      const rel = p === '/website/' ? 'index.html' : p.slice('/website/'.length);
      const webBase = path.join(root, 'website');
      const target = path.resolve(webBase, rel);
      if (!target.startsWith(webBase + path.sep) && target !== path.join(webBase, 'index.html')) {
        return json(res, { error: '无效路径。' }, 400);
      }
      if (!existsSync(target) || statSync(target).isDirectory()) {
        return json(res, { error: '页面不存在。' }, 404);
      }
      const ext = path.extname(target).toLowerCase();
      const types = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.woff2': 'font/woff2',
        '.json': 'application/json; charset=utf-8'
      };
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(readFileSync(target));
    }
    if (production && !p.startsWith('/api/')) {
      const pathname = p === '/' ? 'index.html' : p.slice(1);
      const base = path.join(root, 'dist');
      let target = path.resolve(base, pathname);
      if (!target.startsWith(base + path.sep) && target !== path.join(base, 'index.html')) return json(res, { error: '无效路径。' }, 400);
      if (!existsSync(target)) target = path.join(base, 'index.html');
      const ext = path.extname(target);
      const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
      if (ext === '.html' && !isCrossSite) {
        const uiToken = getUiSessionToken();
        const strictTokenMode = process.env.CLINSABER_STRICT_UI_TOKEN === '1';
        const queryToken = u.searchParams.get('ui_token') || '';
        const allowInject = !strictTokenMode || queryToken === uiToken;
        const rawHtml = readFileSync(target, 'utf8');
        const outHtml = allowInject ? injectUiTokenMeta(rawHtml, uiToken) : rawHtml;
        const headers = {
          'Content-Type': types[ext],
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          ...(allowInject ? { 'Set-Cookie': `clinsaber_ui_token=${uiToken}; HttpOnly; SameSite=Strict; Path=/api` } : {})
        };
        res.writeHead(200, headers);
        return res.end(outHtml);
      }
      res.writeHead(200, { 'Content-Type': types[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      return res.end(readFileSync(target));
    }
    json(res, { error: '接口不存在。' }, 404);
  } catch (e) {
    const payload = e?.body && typeof e.body === 'object' ? e.body : { error: e?.message || '服务器错误。' };
    json(res, payload, e?.status || 400);
  }
});

getUiSessionToken();
server.listen(port, '127.0.0.1', () => console.log(`ClinSaber API http://127.0.0.1:${port}`));
void ensureDatabase().catch(e => console.log('Database setup pending:', e.message));
let checking = false;
setInterval(async () => { if (checking) return; checking = true; try { await readData(); } catch { } finally { checking = false; } }, 30000).unref();
setInterval(() => void synchronizeAnalyses(), 20000).unref();
process.on('SIGINT', () => { stopEngine(); server.close(); process.exit(0); });
process.on('SIGTERM', () => { stopEngine(); server.close(); process.exit(0); });
