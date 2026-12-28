import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';
import pkg from '../package.json' with { type: 'json' };

const { platform, arch } = process;
const base = path.resolve('release', 'ClinSaber-v' + pkg.version, 'ClinSaber-' + platform + '-' + arch);
const mac = platform === 'darwin';
const win = platform === 'win32';
const executablePath = process.env.CLINSABER_TEST_EXE || path.join(base,
  mac ? 'ClinSaber.app/Contents/MacOS/ClinSaber' : win ? 'ClinSaber.exe' : 'ClinSaber');
const resources = path.resolve(path.dirname(executablePath), mac ? '../Resources/app' : 'resources/app');
const portable = path.join(resources, '.runtime/R/bin/Rscript.exe');
const r = existsSync(portable) ? portable : process.env.RSCRIPT_PATH || 'Rscript';
const test = 'x <- data.frame(id=c(1,1,2), value=c(1,3,5)); stopifnot(nrow(unique(x["id"]))==2, mean(x$value)==3); cat("ok")';
assert.match(execFileSync(r, ['--vanilla', '-e', test], { encoding: 'utf8', windowsHide: true, timeout: 30000 }), /ok/);
const node = path.join(resources, '.runtime/node', win ? 'node.exe' : 'bin/node');
assert.equal(execFileSync(node, ['-p', 'process.arch'], { encoding: 'utf8', windowsHide: true }).trim(), arch);

const tmp = mkdtempSync(path.join(tmpdir(), 'clinsaber-app-'));
const file = path.join(tmp, 'Demo manuscript.csmd');
writeFileSync(file, JSON.stringify({ schema: 'clinsaber-manuscript/v1', title: 'Synthetic', content: { type: 'doc' }, markdown: 'Synthetic preview' }));
const free = createServer();
await new Promise(resolve => free.listen(0, '127.0.0.1', resolve));
const port = String(free.address().port);
await new Promise(resolve => free.close(resolve));
const origin = 'http://127.0.0.1:' + port;
const env = { ...process.env, CLINSABER_DATA_DIR: tmp, CLINSABER_PROJECTS_DIR: path.join(tmp, 'projects'),
  BASEROW_URL: 'http://127.0.0.1:1', CLINSABER_PORT: port };
let app, child;
try {
  app = await _electron.launch({ executablePath, args: [file], env, timeout: 45000 });
  child = app.process();
  const page = await app.firstWindow();
  page.setDefaultTimeout(15000);
  await page.locator('.native-file-preview[open]').waitFor();
  assert.equal(await page.locator('.native-file-preview pre').innerText(), 'Synthetic preview');
  await page.locator('.native-file-preview .modal-actions button').first().click();
  await page.locator('.native-file-preview').waitFor({ state: 'detached' });
  assert.equal(await app.evaluate(({ app }) => app.getVersion()), pkg.version);
  assert.equal(await page.evaluate(() => window.clinSaberDesktop.ownsBackend), true);
  assert.equal((await (await fetch(origin + '/api/acri/manifest', { headers: { origin } })).json()).version, pkg.version);
  await page.evaluate(() => history.replaceState(null, '', '/?view=document&project=followup'));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  for (let tries = 0; tries < 30; tries++) {
    if (!await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())) break;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false);
  assert.equal((await (await fetch(origin + '/api/health')).json()).service, 'ClinSaber');
  await app.evaluate(({ app }) => { app.emit('activate'); });
  await page.locator('.desktop-power').click();
  await page.locator('dialog.desktop-exit .danger-outline').evaluate(button => { setTimeout(() => button.click(), 100); });
  await app.waitForEvent('close', { timeout: 15000 });
  assert.equal(child.exitCode, 0);
  await assert.rejects(fetch(origin + '/api/health'));
  console.log('Verified Electron, Node, R, .csmd, tray, service lifecycle:', platform, arch, pkg.version);
} finally {
  if (child && child.exitCode === null) await app.evaluate(() => process.exit(1)).catch(() => {});
  try { rmSync(tmp, { recursive: true, force: true, maxRetries: 5 }); }
  catch (err) { console.warn('Temporary profile still in use:', err.code); }
}
