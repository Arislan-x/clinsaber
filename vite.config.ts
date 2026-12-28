import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error Shared with the uncompiled Node backend.
import { resolveDataDir } from './server/data-paths.mjs';

function readOrInitUiToken() {
  const envToken = String(process.env.CLINSABER_UI_TOKEN || '').trim();
  if (envToken.length >= 16) return envToken;
  const dataDir = resolveDataDir(process.cwd());
  const tokenPath = path.join(dataDir, 'ui-session.token');
  try {
    if (existsSync(tokenPath)) {
      const tok = readFileSync(tokenPath, 'utf8').trim();
      if (tok.length >= 32) return tok;
    }
  } catch { /* fall through */ }
  const generated = randomBytes(32).toString('hex');
  try {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(tokenPath, generated + '\n', { encoding: 'utf8', mode: 0o600 });
  } catch { /* ignore */ }
  return generated;
}

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'clinsaber-ui-token-bootstrap',
      apply: 'serve',
      transformIndexHtml: {
        order: 'pre',
        handler(html) {
          if (process.env.CLINSABER_STRICT_UI_TOKEN === '1') return html;
          const token = readOrInitUiToken();
          return html.replace('</head>', `  <meta name="clinsaber-ui-token" content="${token}">\n</head>`);
        }
      }
    }
  ],
  optimizeDeps: { entries: ['index.html'] },
  server: {
    host: '127.0.0.1',
    port: 4310,
    strictPort: true,
    proxy: { '/api': 'http://127.0.0.1:4311' },
    watch: { ignored: ['**/release/**', '**/.runtime/**', '**/.data/**', '**/dist/**'] }
  },
});
