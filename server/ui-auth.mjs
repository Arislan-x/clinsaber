import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { dataDir } from './store.mjs';

let cachedToken = '';

export function ensureUiSessionToken(targetDataDir = dataDir) {
  const envToken = String(process.env.CLINSABER_UI_TOKEN || '').trim();
  if (envToken.length >= 16) return envToken;
  if (cachedToken && targetDataDir === dataDir) return cachedToken;
  const tokenPath = path.join(targetDataDir, 'ui-session.token');
  try {
    if (existsSync(tokenPath)) {
      const existing = readFileSync(tokenPath, 'utf8').trim();
      if (existing.length >= 32) {
        if (targetDataDir === dataDir) cachedToken = existing;
        return existing;
      }
    }
  } catch { /* regenerate */ }
  const generated = randomBytes(32).toString('hex');
  try {
    mkdirSync(targetDataDir, { recursive: true });
    writeFileSync(tokenPath, generated + '\n', { encoding: 'utf8', mode: 0o600 });
  } catch { /* keep in-memory token if filesystem is read-only */ }
  if (targetDataDir === dataDir) cachedToken = generated;
  return generated;
}

export function getUiSessionToken() {
  return ensureUiSessionToken(dataDir);
}

function parseCookieHeader(cookieHeader = '') {
  const out = {};
  for (const part of String(cookieHeader || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

function safeTokenMatch(candidate, expected) {
  if (typeof candidate !== 'string' || !candidate || !expected) return false;
  const a = Buffer.from(candidate.trim(), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function hasValidUiToken(req) {
  if (!req || !req.headers) return false;
  if (String(req.headers['sec-fetch-site'] || '').toLowerCase() === 'cross-site') return false;
  const expected = getUiSessionToken();
  const headerToken = req.headers['x-clinsaber-ui-token'];
  if (typeof headerToken === 'string' && safeTokenMatch(headerToken, expected)) return true;
  if (process.env.CLINSABER_REQUIRE_TOKEN_HEADER === '1') return false;
  const cookies = parseCookieHeader(req.headers.cookie);
  if (cookies.clinsaber_ui_token && safeTokenMatch(cookies.clinsaber_ui_token, expected)) return true;
  return false;
}

export function assertUiAdminRequest(req, actionLabel = '工作站受保护管理操作') {
  if (!hasValidUiToken(req)) {
    throw Object.assign(
      new Error(`未获授权的本机管理请求（${actionLabel}）：仅限研究员在工作站前端界面执行，外部进程与无令牌调用已被拒绝。`),
      { status: 401, code: 'UI_AUTH_REQUIRED' }
    );
  }
}

export function injectUiTokenMeta(html, token = getUiSessionToken()) {
  const metaTag = `<meta name="clinsaber-ui-token" content="${token}">`;
  if (html.includes('name="clinsaber-ui-token"')) return html;
  if (html.includes('</head>')) return html.replace('</head>', `  ${metaTag}\n</head>`);
  return metaTag + '\n' + html;
}
