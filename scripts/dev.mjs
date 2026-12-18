import { spawn } from 'node:child_process';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
const children = [spawn(process.execPath, ['--watch', 'server/index.mjs'], { cwd: root, stdio: 'inherit' }), spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { cwd: root, stdio: 'inherit' })];
let closing = false;
function close(code = 0) { if (closing) return; closing = true; for (const c of children) c.kill(); process.exitCode = code; }
for (const c of children) c.on('exit', code => close(code ?? 1));
process.on('SIGINT', () => close());
process.on('SIGTERM', () => close());
