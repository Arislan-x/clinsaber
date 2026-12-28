import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { resolveDataDir, selectWorkspace } from '../server/data-paths.mjs';
import { manuscriptArgument, newerRelease, readManuscript } from '../desktop/services.mjs';

function scratch(t) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'desktop-services-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
  return tmp;
}

function createDatabase(dir) {
  mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'clinsaber.sqlite'));
  db.exec('CREATE TABLE objects (id TEXT PRIMARY KEY)');
  db.close();
}

test('source, desktop and headless share data; an explicit path never changes the default', t => {
  const tmp = scratch(t), home = path.join(tmp, 'profile');
  const legacy = path.join(tmp, '.data');
  assert.equal(resolveDataDir(tmp, {}, home), path.join(home, '.data'));
  createDatabase(legacy);
  assert.equal(resolveDataDir(tmp, {}, home), legacy);
  assert.equal(resolveDataDir(path.join(tmp, 'installed'), {}, home), legacy);
  assert.equal(resolveDataDir(tmp, { CLINSABER_DATA_DIR: tmp }, home), tmp);
  assert.equal(resolveDataDir(tmp, {}, home), legacy);
  const other = path.join(tmp, 'other');
  assert.throws(() => selectWorkspace(other, home));
  createDatabase(other);
  selectWorkspace(other, home);
  assert.equal(resolveDataDir(tmp, {}, home), other);
  rmSync(other, { recursive: true });
  assert.throws(() => resolveDataDir(tmp, {}, home), /Workspace unavailable/);
});

test('when both defaults already exist never merge them or replace desktop data', t => {
  const tmp = scratch(t), home = path.join(tmp, 'profile');
  createDatabase(path.join(tmp, '.data'));
  createDatabase(path.join(home, '.data'));
  assert.equal(resolveDataDir(tmp, {}, home), path.join(home, '.data'));
});

test('opening a csmd requires a valid native document and only returns preview fields', t => {
  const tmp = scratch(t);
  const file = manuscriptArgument(['--flag', 'Test Document.csmd'], tmp);
  assert.equal(file, path.join(tmp, 'Test Document.csmd'));
  assert.equal(manuscriptArgument(['--bad.csmd', 'doc.exe'], tmp), null);
  writeFileSync(file, '{}');
  assert.throws(() => readManuscript(file));
  writeFileSync(file, JSON.stringify({schema:'clinsaber-manuscript/v1', id:'d1', projectId:'p1',
    title:'Test', markdown:'hello', content:{type:'doc'}, internal:'omitted'}));
  assert.deepEqual(readManuscript(file), {title:'Test', id:'d1', projectId:'p1', markdown:'hello'});
});

test('release checks compare numeric versions and reject unexpected tags', () => {
  assert.equal(newerRelease('1.1.1','v1.1.10'), '1.1.10');
  assert.equal(newerRelease('1.1.1','v1.1.1'), null);
  assert.equal(newerRelease('1.1.1','v1.0.9'), null);
  assert.throws(() => newerRelease('1.1.1','file:///unknown'));
});
