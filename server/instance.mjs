import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { resolveDataDir } from './data-paths.mjs';

// An OS-backed SQLite lock is released even if the server crashes. MCP readers
// and CLI processes do not import this HTTP-server-only module.
const dir = resolveDataDir(path.resolve(import.meta.dirname, '..'));
mkdirSync(dir, { recursive: true });
const lease = new DatabaseSync(path.join(dir, 'workstation.lock.sqlite'));
try {
  lease.exec('BEGIN EXCLUSIVE');
} catch (cause) {
  lease.close();
  throw new Error('资料库已在其他后台打开 / Workspace is already open in another service.', { cause });
}
process.once('exit', () => lease.close());
