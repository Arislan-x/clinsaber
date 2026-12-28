import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function userHome(env = process.env, platform = process.platform) {
  const base = platform === 'win32' ? env.APPDATA || path.join(os.homedir(), 'AppData/Roaming')
    : platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support')
    : env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'ClinSaber');
}

export function hasWorkspace(dir) {
  return ['clinsaber.sqlite', 'medagi.sqlite'].some(name => {
    const file = path.join(dir, name);
    return existsSync(file) && statSync(file).isFile();
  });
}

// Only the location is migrated. Moving a live SQLite database can detach its WAL and project files.
export function selectWorkspace(dir, home = userHome()) {
  if (!path.isAbsolute(dir) || !hasWorkspace(dir)) throw new Error('Invalid ClinSaber data folder');
  mkdirSync(home, { recursive: true });
  const file = path.join(home, 'workspace.json');
  const tmp = file + '.' + process.pid + '.tmp';
  writeFileSync(tmp, JSON.stringify({ directory: dir }), { mode: 0o600 });
  renameSync(tmp, file);
}

export function resolveDataDir(root, env = process.env, home = userHome(env)) {
  const override = env.CLINSABER_DATA_DIR || env.MEDAGI_DATA_DIR;
  if (override) return path.resolve(override);
  const pointer = path.join(home, 'workspace.json');
  if (existsSync(pointer)) {
    const { directory } = JSON.parse(readFileSync(pointer, 'utf8'));
    if (!path.isAbsolute(directory) || !hasWorkspace(directory)) {
      throw new Error('原资料目录不可用 / Workspace unavailable: ' + directory);
    }
    return directory;
  }
  const standard = path.join(home, '.data');
  const legacy = path.join(root, '.data');
  if (!hasWorkspace(standard) && hasWorkspace(legacy)) {
    selectWorkspace(legacy, home);
    return legacy;
  }
  return standard;
}
