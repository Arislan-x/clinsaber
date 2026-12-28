import { fork } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync } from 'node:fs';
import path from 'node:path';

export function workstationOrigin(port = process.env.CLINSABER_PORT || process.env.MEDAGI_PORT || 4311) {
  const n = Number(port);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new Error('Invalid CLINSABER_PORT');
  return 'http://127.0.0.1:' + n;
}

async function alreadyRunning(origin) {
  try {
    const r = await fetch(origin + '/api/health', { redirect: 'error', signal: AbortSignal.timeout(5000) });
    const status = r.ok && await r.json();
    if (!status?.ok || status.service !== 'ClinSaber') throw new Error('Not ClinSaber');
    return true;
  } catch (error) {
    if (error.cause?.code === 'ECONNREFUSED') return false;
    throw new Error('端口被占用或服务无响应 / Port unavailable: ' + origin);
  }
}

export async function startBackend({ root, dataDir, port, onUnexpectedExit }) {
  const origin = workstationOrigin(port);
  if (await alreadyRunning(origin)) {
    return { origin, owned: false, shutdown: async () => 'stopped' };
  }

  const portable = path.join(root, '.runtime', 'node', process.platform === 'win32' ? 'node.exe' : 'bin/node');
  const execPath = existsSync(portable) ? portable : process.versions.electron ? process.env.NODE || 'node' : process.execPath;
  const env = {
    ...process.env,
    CLINSABER_PORT: new URL(origin).port || '80',
    CLINSABER_DATA_DIR: dataDir,
    PATH: [path.dirname(execPath), process.env.PATH, ...(process.platform === 'darwin'
      ? ['/opt/homebrew/bin', '/usr/local/bin', '/Library/Frameworks/R.framework/Resources/bin'] : [])]
      .filter(p => p && p !== '.').join(path.delimiter)
  };
  mkdirSync(dataDir, { recursive: true });
  const log = openSync(path.join(dataDir, 'desktop-server.log'), 'a', 0o600);
  let child;
  try {
    child = fork(path.join(root, 'server/index.mjs'), ['--production', '--desktop'], {
      cwd: root, execPath, execArgv: [], env, windowsHide: true,
      stdio: ['ignore', log, log, 'ipc']
    });
  } finally {
    closeSync(log);
  }

  let ready = false;
  let exited = false;
  let pending;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      if (child.connected) child.disconnect();
      reject(new Error('ClinSaber 启动超时 / Startup timed out'));
    }, 60000);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('exit', () => {
      clearTimeout(timer);
      exited = true;
      if (!ready) reject(new Error('后端启动失败 / Startup failed: ' + path.join(dataDir, 'desktop-server.log')));
      else if (pending) pending('stopped');
      else onUnexpectedExit?.();
    });
    child.on('message', message => {
      if (message?.type === 'ready') {
        clearTimeout(timer);
        ready = true;
        resolve();
      } else if (message?.type === 'busy') {
        pending?.('busy');
        pending = undefined;
      }
    });
  });

  return {
    origin,
    owned: true,
    async shutdown(cancel = false) {
      if (exited) return 'stopped';
      if (pending || !child.connected) return 'busy';
      return new Promise(resolve => {
        pending = resolve;
        child.send({ type: 'shutdown', cancel });
      });
    }
  };
}
