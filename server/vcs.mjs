// ClinSaber built-in asset VCS.
// NOTE: Commit SHAs stored in SQLite (`vcs_commits.sha`) are git-formatted SHA-1 IDs computed over
// canonical JSON snapshots in SQLite (`snapshot_json`) rather than native git-verifiable tree objects
// in `.data/git-repo`. SQLite snapshots remain the authoritative rollback store; the optional native
// `.data/git-repo` mirror intentionally omits plaintext CSV rows for private / schema_only tables.
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import Papa from 'papaparse';
import { db, dataDir, get, list, put, events } from './store.mjs';
import { replaceTableSnapshot } from './baserow.mjs';
import {
  owner, projectOf, owned, sourceOf, sourceLineage, sourceProtection,
  sourceDataset, projectDataset, resolveTable, tables
} from './projects.mjs';
import { synchronizeAnalyses } from './analysis.mjs';
import { tiptapDocToMarkdown, upgradeLegacyMarkdownDoc } from './markdown.mjs';

const execFileAsync = promisify(execFile);

db.exec(`
CREATE TABLE IF NOT EXISTS vcs_commits (
  sha TEXT PRIMARY KEY,
  short_sha TEXT NOT NULL,
  scope_key TEXT NOT NULL,
  asset_kind TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  project_id TEXT,
  branch TEXT NOT NULL,
  parent_sha TEXT,
  actor TEXT NOT NULL,
  author_name TEXT NOT NULL,
  message TEXT NOT NULL,
  is_manual INTEGER NOT NULL DEFAULT 0,
  tree_hash TEXT NOT NULL,
  stats_json TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS vcs_commits_by_scope ON vcs_commits(scope_key, created DESC);
CREATE TABLE IF NOT EXISTS vcs_branches (
  scope_key TEXT NOT NULL,
  name TEXT NOT NULL,
  head_sha TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0,
  created TEXT NOT NULL,
  updated TEXT NOT NULL,
  PRIMARY KEY (scope_key, name)
);
CREATE TABLE IF NOT EXISTS vcs_tags (
  scope_key TEXT NOT NULL,
  name TEXT NOT NULL,
  sha TEXT NOT NULL,
  created TEXT NOT NULL,
  PRIMARY KEY (scope_key, name)
);
`);

export const gitRepoDir = path.join(dataDir, 'git-repo');
let gitAvailablePromise = null;
let gitSyncChain = Promise.resolve();

function checkGitAvailable() {
  if (!gitAvailablePromise) {
    gitAvailablePromise = execFileAsync('git', ['--version'], { timeout: 15000, windowsHide: true })
      .then(() => true)
      .catch(() => { gitAvailablePromise = null; return false; });
  }
  return gitAvailablePromise;
}

async function ensureNativeGitRepo() {
  if (!(await checkGitAvailable())) return false;
  mkdirSync(gitRepoDir, { recursive: true });
  if (!existsSync(path.join(gitRepoDir, '.git'))) {
    await execFileAsync('git', ['init', '-b', 'main'], { cwd: gitRepoDir, windowsHide: true }).catch(async () => {
      await execFileAsync('git', ['init'], { cwd: gitRepoDir, windowsHide: true });
    });
    await execFileAsync('git', ['config', 'user.name', 'ClinSaber VCS'], { cwd: gitRepoDir, windowsHide: true });
    await execFileAsync('git', ['config', 'user.email', 'vcs@clinsaber.local'], { cwd: gitRepoDir, windowsHide: true });
    await execFileAsync('git', ['config', 'core.quotepath', 'false'], { cwd: gitRepoDir, windowsHide: true });
    await execFileAsync('git', ['config', 'core.autocrlf', 'false'], { cwd: gitRepoDir, windowsHide: true });
  }
  return true;
}

function safePathSegment(s) {
  return String(s || 'default').replace(/[^a-zA-Z0-9_\-\u4e00-\u9fa5.]/g, '_').slice(0, 80) || 'item';
}

let warnedNativeGitFailure = false;
function warnNativeGit(context, err) {
  if (!warnedNativeGitFailure || process.env.CLINSABER_VCS_VERBOSE) {
    warnedNativeGitFailure = true;
    console.warn(`[vcs] native git mirror ${context} failed:`, err?.message || err);
  }
}

function enqueueNativeGitWrite(work) {
  gitSyncChain = gitSyncChain.then(work).catch(err => { warnNativeGit('write', err); });
  return gitSyncChain;
}

export function flushGitSync() {
  return gitSyncChain;
}

function authorDisplay(actor) {
  if (actor === 'ai') return { name: 'ClinSaber AI', email: 'ai@clinsaber.local' };
  if (actor === 'ai-verified') return { name: 'ClinSaber AI (医生已核验)', email: 'verified-ai@clinsaber.local' };
  if (actor === 'system') return { name: 'ClinSaber System', email: 'system@clinsaber.local' };
  return { name: '临床研究者 (医生)', email: 'clinician@clinsaber.local' };
}

function localTimezoneOffset(date = new Date()) {
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? '+' : '-';
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, '0');
  const mm = String(abs % 60).padStart(2, '0');
  return `${sign}${hh}${mm}`;
}

function computeGitCommitSha({ treeHash, parentSha, author, timestampSec, message, nonce = '' }) {
  const tz = localTimezoneOffset(new Date(timestampSec * 1000));
  const lines = [`tree ${treeHash}`];
  if (parentSha) lines.push(`parent ${parentSha}`);
  lines.push(`author ${author.name} <${author.email}> ${timestampSec} ${tz}`);
  lines.push(`committer ${author.name} <${author.email}> ${timestampSec} ${tz}`);
  if (nonce) lines.push(`x-clinsaber-nonce ${nonce}`);
  lines.push('', message);
  const body = lines.join('\n');
  return createHash('sha1').update(`commit ${Buffer.byteLength(body)}\0${body}`).digest('hex');
}

export function scopeKeyOf(assetKind, assetId) {
  if (!['source', 'table', 'document'].includes(assetKind)) throw new Error('不支持的 Git 资产类型。');
  return `${assetKind}:${assetId}`;
}

async function captureLiveSnapshot(assetKind, assetId, projectId = null) {
  if (assetKind === 'source') {
    const srcMeta = sourceOf(assetId);
    const ds = await sourceDataset(assetId);
    const cleanRows = ds.rows.map(r => ({
      id: r.id,
      ...Object.fromEntries(ds.fields.map(f => [f.name, r[f.name] ?? null]))
    }));
    const lineageMeta = ds.lineageMeta ?? null;
    const canonical = JSON.stringify({ fields: ds.fields.map(f => ({ name: f.name, type: f.type, label: f.label })), rows: cleanRows, lineageMeta });
    const treeHash = createHash('sha1').update(`tree:source:${canonical}`).digest('hex');
    return {
      treeHash,
      projectId: null,
      snapshot: {
        kind: 'source',
        id: assetId,
        name: srcMeta.name,
        visibility: ds.visibility,
        readOnly: ds.readOnly,
        privacyMode: ds.privacyMode,
        lineageMeta,
        fields: ds.fields,
        rows: cleanRows
      }
    };
  }

  if (assetKind === 'table') {
    const resolvedProj = projectId || owner(get('project_table', assetId)) || 'followup';
    const ds = await projectDataset(resolvedProj, assetId);
    const rawSource = await sourceDataset(ds.sourceId);
    const lineageMeta = rawSource.lineageMeta ?? null;
    const cleanSourceRows = rawSource.rows.map(r => ({
      id: r.id,
      ...Object.fromEntries(rawSource.fields.map(f => [f.name, r[f.name] ?? null]))
    }));
    const projectedFieldNames = ds.fields.map(f => f.name);
    const projectedRows = ds.rows.map(r => ({
      id: r.id,
      ...Object.fromEntries(projectedFieldNames.map(k => [k, r[k] ?? null]))
    }));
    const canonical = JSON.stringify({
      name: ds.table.name,
      columns: ds.table.columns || null,
      filter: ds.table.filter,
      rowIds: ds.table.rowIds || null,
      fields: ds.fields.map(f => ({ name: f.name, type: f.type, label: f.label })),
      rows: projectedRows,
      allFields: rawSource.fields.map(f => ({ name: f.name, type: f.type, label: f.label })),
      lineageMeta
    });
    const treeHash = createHash('sha1').update(`tree:table:${canonical}`).digest('hex');
    return {
      treeHash,
      projectId: resolvedProj,
      snapshot: {
        kind: 'table',
        id: ds.table.id,
        projectId: resolvedProj,
        name: ds.table.name,
        sourceId: ds.sourceId,
        visibility: ds.visibility,
        privacyMode: ds.privacyMode,
        lineageMeta,
        readOnly: ds.readOnly,
        columns: ds.table.columns || null,
        filter: ds.table.filter,
        filterSummary: ds.filterSummary,
        rowIds: ds.table.rowIds || null,
        fields: ds.fields,
        allFields: rawSource.fields,
        rows: projectedRows,
        sourceRows: cleanSourceRows
      }
    };
  }

  // document
  const doc = get('document', assetId);
  if (!doc || doc.deletedAt) throw Object.assign(new Error('文稿不存在。'), { status: 404 });
  const resolvedProj = projectId || owner(doc);
  if (projectId && resolvedProj !== projectId) throw Object.assign(new Error('当前项目没有该文稿。'), { status: 404 });
  const normalizedContent = upgradeLegacyMarkdownDoc(doc.content);
  const markdown = tiptapDocToMarkdown(normalizedContent);
  const canonical = JSON.stringify({
    title: doc.title,
    content: normalizedContent,
    citationStyle: doc.citationStyle || 'vancouver',
    analysisIds: doc.analysisIds || [],
    analysisLinks: doc.analysisLinks || {},
    citationIds: doc.citationIds || [],
    bilingual: doc.bilingual ?? null
  });
  const treeHash = createHash('sha1').update(`tree:doc:${canonical}`).digest('hex');
  return {
    treeHash,
    projectId: resolvedProj,
    snapshot: {
      kind: 'document',
      id: doc.id,
      projectId: resolvedProj,
      title: doc.title,
      content: normalizedContent,
      markdown,
      citationStyle: doc.citationStyle || 'vancouver',
      analysisIds: doc.analysisIds || [],
      analysisLinks: doc.analysisLinks || {},
      citationIds: doc.citationIds || [],
      bilingual: doc.bilingual ?? null
    }
  };
}

function rowLabelOf(row, fields = []) {
  const candidates = ['姓名', 'patient_id', 'case_id', 'sample_id', '病理号'];
  const parts = [];
  for (const k of candidates) {
    if (row?.[k] !== undefined && row?.[k] !== null && String(row[k]).trim() !== '' && String(row[k]) !== 'NA') {
      parts.push(String(row[k]).trim());
      if (parts.length >= 2) break;
    }
  }
  if (!parts.length && fields[0] && row?.[fields[0].name] != null) {
    parts.push(String(row[fields[0].name]).slice(0, 24));
  }
  return parts.length ? `#${row.id} (${parts.join(' · ')})` : `#${row.id}`;
}

export function computeLineDiff(beforeText, afterText) {
  const a = String(beforeText ?? '').replace(/\r\n/g, '\n').split('\n');
  const b = String(afterText ?? '').replace(/\r\n/g, '\n').split('\n');
  if (a.length === 1 && a[0] === '') a.length = 0;
  if (b.length === 1 && b[0] === '') b.length = 0;

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length - 1;
  let endB = b.length - 1;
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--;
    endB--;
  }

  const midA = a.slice(start, endA + 1);
  const midB = b.slice(start, endB + 1);
  const lines = [];

  for (let i = 0; i < start; i++) {
    lines.push({ type: 'context', oldLine: i + 1, newLine: i + 1, text: a[i] });
  }

  if (midA.length * midB.length <= 250000) {
    const m = midA.length, n = midB.length;
    const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        dp[i][j] = midA[i] === midB[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (midA[i] === midB[j]) {
        lines.push({ type: 'context', oldLine: start + i + 1, newLine: start + j + 1, text: midA[i] });
        i++; j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) {
        lines.push({ type: 'del', oldLine: start + i + 1, newLine: null, text: midA[i] });
        i++;
      } else {
        lines.push({ type: 'add', oldLine: null, newLine: start + j + 1, text: midB[j] });
        j++;
      }
    }
    while (i < m) { lines.push({ type: 'del', oldLine: start + i + 1, newLine: null, text: midA[i] }); i++; }
    while (j < n) { lines.push({ type: 'add', oldLine: null, newLine: start + j + 1, text: midB[j] }); j++; }
  } else {
    midA.forEach((txt, idx) => lines.push({ type: 'del', oldLine: start + idx + 1, newLine: null, text: txt }));
    midB.forEach((txt, idx) => lines.push({ type: 'add', oldLine: null, newLine: start + idx + 1, text: txt }));
  }

  for (let k = 1; k < a.length - endA; k++) {
    lines.push({ type: 'context', oldLine: endA + k + 1, newLine: endB + k + 1, text: a[endA + k] });
  }

  let additions = 0, deletions = 0;
  for (const l of lines) {
    if (l.type === 'add') additions++;
    else if (l.type === 'del') deletions++;
  }
  return { lines, additions, deletions };
}

function formatUnifiedDiff(fileName, lineDiff, contextLines = 3) {
  const { lines } = lineDiff;
  const changedIndices = lines.map((l, idx) => (l.type !== 'context' ? idx : -1)).filter(idx => idx >= 0);
  if (!changedIndices.length) return `--- a/${fileName}\n+++ b/${fileName}\n（无文本行差异）`;

  const ranges = [];
  for (const idx of changedIndices) {
    const from = Math.max(0, idx - contextLines);
    const to = Math.min(lines.length - 1, idx + contextLines);
    if (ranges.length && from <= ranges.at(-1)[1] + 1) {
      ranges.at(-1)[1] = Math.max(ranges.at(-1)[1], to);
    } else {
      ranges.push([from, to]);
    }
  }

  const out = [`--- a/${fileName}`, `+++ b/${fileName}`];
  for (const [from, to] of ranges) {
    const slice = lines.slice(from, to + 1);
    const oldStart = slice.find(l => l.oldLine != null)?.oldLine || 1;
    const newStart = slice.find(l => l.newLine != null)?.newLine || 1;
    const oldCount = slice.filter(l => l.type !== 'add').length;
    const newCount = slice.filter(l => l.type !== 'del').length;
    out.push(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`);
    for (const l of slice) {
      const prefix = l.type === 'add' ? '+' : l.type === 'del' ? '-' : ' ';
      out.push(prefix + l.text);
    }
  }
  return out.join('\n');
}

function snapshotToCsv(snap) {
  const colNames = (snap?.fields || []).map(f => f.name);
  if (!colNames.length) return '';
  const data = (snap.rows || []).map(r => Object.fromEntries(colNames.map(c => [c, r[c] ?? ''])));
  return Papa.unparse({ fields: ['id', ...colNames], data: data.map((d, idx) => ({ id: snap.rows[idx]?.id ?? idx + 1, ...d })) });
}

export function diffSnapshots(beforeSnap, afterSnap) {
  const kind = afterSnap?.kind || beforeSnap?.kind || 'table';
  if (kind === 'document') {
    const markdownForDiff = snap => {
      if (!snap) return '';
      const body = snap.markdown ?? tiptapDocToMarkdown(snap.content);
      if (!snap.bilingual) return body;
      if (snap.bilingual.mode === 'primary_secondary') {
        const secLang = snap.bilingual.secondaryLang || snap.bilingual.sourceLang || '';
        const secMd = snap.bilingual.secondaryMarkdown ?? snap.bilingual.sourceMarkdown ?? '';
        return `${body}\n\n---\n\n# 副文稿 (${secLang})\n\n${secMd}`;
      }
      return `${body}\n\n---\n\n# Draft A (${snap.bilingual.sourceLang})\n\n${snap.bilingual.sourceMarkdown ?? ''}`;
    };
    const beforeMd = markdownForDiff(beforeSnap);
    const afterMd = markdownForDiff(afterSnap);
    const ld = computeLineDiff(beforeMd, afterMd);
    const beforeCites = new Set(beforeSnap?.citationIds || []);
    const afterCites = new Set(afterSnap?.citationIds || []);
    const beforeAnalyses = new Set(beforeSnap?.analysisIds || []);
    const afterAnalyses = new Set(afterSnap?.analysisIds || []);
    return {
      kind: 'document',
      stats: {
        lineAdditions: ld.additions,
        lineDeletions: ld.deletions,
        addedCitations: [...afterCites].filter(x => !beforeCites.has(x)).length,
        removedCitations: [...beforeCites].filter(x => !afterCites.has(x)).length,
        addedAnalyses: [...afterAnalyses].filter(x => !beforeAnalyses.has(x)).length,
        removedAnalyses: [...beforeAnalyses].filter(x => !afterAnalyses.has(x)).length
      },
      titleChanged: beforeSnap && afterSnap && beforeSnap.title !== afterSnap.title ? { before: beforeSnap.title, after: afterSnap.title } : null,
      lineDiff: ld.lines.slice(0, 800),
      unifiedDiff: formatUnifiedDiff(`${safePathSegment(afterSnap?.title || 'manuscript')}.md`, ld)
    };
  }

  // Table or Source diff
  const bFields = beforeSnap?.fields || [];
  const aFields = afterSnap?.fields || [];
  const bFieldMap = new Map(bFields.map(f => [f.name, f]));
  const aFieldMap = new Map(aFields.map(f => [f.name, f]));

  const addedFields = aFields.filter(f => !bFieldMap.has(f.name)).map(f => f.label || f.name);
  const removedFields = bFields.filter(f => !aFieldMap.has(f.name)).map(f => f.label || f.name);
  const projectionChanged = Boolean(
    beforeSnap && afterSnap &&
    JSON.stringify(bFields.map(f => f.name)) !== JSON.stringify(aFields.map(f => f.name))
  );
  const filterChanged = Boolean(
    beforeSnap && afterSnap &&
    String(beforeSnap.filterSummary || '') !== String(afterSnap.filterSummary || '')
  );

  const bRows = beforeSnap?.rows || [];
  const aRows = afterSnap?.rows || [];
  const bRowMap = new Map(bRows.map(r => [Number(r.id), r]));
  const aRowMap = new Map(aRows.map(r => [Number(r.id), r]));

  const unionFields = [...aFields];
  for (const bf of bFields) {
    if (!aFieldMap.has(bf.name)) unionFields.push(bf);
  }

  const rowDiffs = [];
  let addedRowCount = 0, removedRowCount = 0, modifiedRowCount = 0, modifiedCellCount = 0;

  for (const ar of aRows) {
    const rid = Number(ar.id);
    const br = bRowMap.get(rid);
    if (!br) {
      addedRowCount++;
      if (rowDiffs.length < 150) {
        rowDiffs.push({
          type: 'added',
          rowId: rid,
          rowLabel: rowLabelOf(ar, aFields),
          changes: aFields.slice(0, 8).map(f => ({ field: f.name, label: f.label || f.name, before: null, after: ar[f.name] ?? null }))
        });
      }
      continue;
    }
    const cellChanges = [];
    for (const f of unionFields) {
      const bv = br[f.name] ?? null;
      const av = ar[f.name] ?? null;
      if (String(bv ?? '') !== String(av ?? '')) {
        cellChanges.push({ field: f.name, label: f.label || f.name, before: bv, after: av });
      }
    }
    if (cellChanges.length) {
      modifiedRowCount++;
      modifiedCellCount += cellChanges.length;
      if (rowDiffs.length < 150) {
        rowDiffs.push({
          type: 'modified',
          rowId: rid,
          rowLabel: rowLabelOf(ar, aFields),
          changes: cellChanges
        });
      }
    }
  }

  for (const br of bRows) {
    const rid = Number(br.id);
    if (!aRowMap.has(rid)) {
      removedRowCount++;
      if (rowDiffs.length < 150) {
        rowDiffs.push({
          type: 'removed',
          rowId: rid,
          rowLabel: rowLabelOf(br, bFields),
          changes: bFields.slice(0, 8).map(f => ({ field: f.name, label: f.label || f.name, before: br[f.name] ?? null, after: null }))
        });
      }
    }
  }

  const beforeCsv = beforeSnap ? snapshotToCsv(beforeSnap) : '';
  const afterCsv = afterSnap ? snapshotToCsv(afterSnap) : '';
  const csvLineDiff = computeLineDiff(beforeCsv, afterCsv);

  return {
    kind: 'table',
    stats: {
      addedFields: addedFields.length,
      removedFields: removedFields.length,
      addedRows: addedRowCount,
      removedRows: removedRowCount,
      modifiedRows: modifiedRowCount,
      modifiedCells: modifiedCellCount
    },
    schemaDiff: {
      addedFields,
      removedFields,
      projectionChanged,
      beforeColumnCount: bFields.length,
      afterColumnCount: aFields.length,
      filterChanged,
      beforeFilter: beforeSnap?.filterSummary || '全部记录',
      afterFilter: afterSnap?.filterSummary || '全部记录'
    },
    rowDiffs,
    unifiedDiff: formatUnifiedDiff(`${safePathSegment(afterSnap?.name || 'cohort')}.csv`, csvLineDiff, 2)
  };
}

function getActiveBranchRow(scopeKey) {
  return db.prepare('SELECT * FROM vcs_branches WHERE scope_key=? AND is_active=1').get(scopeKey)
    || db.prepare("SELECT * FROM vcs_branches WHERE scope_key=? AND name='main'").get(scopeKey)
    || db.prepare('SELECT * FROM vcs_branches WHERE scope_key=? ORDER BY updated DESC LIMIT 1').get(scopeKey);
}

function isSensitiveTableSnapshot(snapshot) {
  return snapshot?.privacyMode === 'schema_only' || snapshot?.visibility === 'private';
}

export function writeMirrorFilesForCommit(repoDir, { assetKind, assetId, projectId, snapshot }) {
  const relFiles = [];
  if (assetKind === 'source') {
    const sSeg = safePathSegment(assetId);
    const dir = path.join(repoDir, 'sources', sSeg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'schema.json'), JSON.stringify({
      name: snapshot.name,
      visibility: snapshot.visibility,
      privacyMode: snapshot.privacyMode,
      fields: snapshot.fields,
      lineageMeta: snapshot.lineageMeta
    }, null, 2), 'utf8');
    relFiles.push(`sources/${sSeg}/schema.json`);
    if (isSensitiveTableSnapshot(snapshot)) {
      const legacyCsv = path.join(dir, 'data.csv');
      if (existsSync(legacyCsv)) { try { rmSync(legacyCsv, { force: true }); } catch { } }
      const manifest = {
        kind: 'source',
        name: snapshot.name,
        visibility: snapshot.visibility || 'private',
        privacyMode: snapshot.privacyMode || 'schema_only',
        rowCount: (snapshot.rows || []).length,
        fields: (snapshot.fields || []).map(f => ({ name: f.name, type: f.type })),
        fingerprint: createHash('sha256').update(JSON.stringify(snapshot.rows || [])).digest('hex'),
        lineageMeta: snapshot.lineageMeta || null,
        note: 'Protected rows are stored only in local SQLite snapshots for rollback; plaintext CSV is not mirrored in git-repo.'
      };
      writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
      relFiles.push(`sources/${sSeg}/manifest.json`);
    } else {
      writeFileSync(path.join(dir, 'data.csv'), snapshotToCsv(snapshot), 'utf8');
      relFiles.push(`sources/${sSeg}/data.csv`);
    }
  } else if (assetKind === 'table') {
    const pSeg = safePathSegment(projectId || 'followup');
    const tSeg = safePathSegment(assetId);
    const dir = path.join(repoDir, 'projects', pSeg, 'tables', tSeg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'view.json'), JSON.stringify({
      name: snapshot.name, sourceId: snapshot.sourceId, visibility: snapshot.visibility, privacyMode: snapshot.privacyMode,
      columns: snapshot.columns, filter: snapshot.filter, rowIds: snapshot.rowIds, lineageMeta: snapshot.lineageMeta
    }, null, 2), 'utf8');
    relFiles.push(`projects/${pSeg}/tables/${tSeg}/view.json`);
    if (isSensitiveTableSnapshot(snapshot)) {
      const legacyCsv = path.join(dir, 'cohort.csv');
      if (existsSync(legacyCsv)) { try { rmSync(legacyCsv, { force: true }); } catch { } }
      const manifest = {
        kind: 'table',
        name: snapshot.name,
        sourceId: snapshot.sourceId,
        visibility: snapshot.visibility || 'private',
        privacyMode: snapshot.privacyMode || 'schema_only',
        rowCount: (snapshot.rows || []).length,
        fields: (snapshot.fields || []).map(f => ({ name: f.name, type: f.type })),
        fingerprint: createHash('sha256').update(JSON.stringify(snapshot.rows || [])).digest('hex'),
        lineageMeta: snapshot.lineageMeta || null,
        note: 'Protected rows are stored only in local SQLite snapshots for rollback; plaintext CSV is not mirrored in git-repo.'
      };
      writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
      relFiles.push(`projects/${pSeg}/tables/${tSeg}/manifest.json`);
    } else {
      writeFileSync(path.join(dir, 'cohort.csv'), snapshotToCsv(snapshot), 'utf8');
      relFiles.push(`projects/${pSeg}/tables/${tSeg}/cohort.csv`);
    }
  } else {
    const pSeg = safePathSegment(projectId || 'followup');
    const dSeg = safePathSegment(assetId);
    const dir = path.join(repoDir, 'projects', pSeg, 'documents', dSeg);
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'manuscript.md'), snapshot.markdown || tiptapDocToMarkdown(snapshot.content), 'utf8');
    writeFileSync(path.join(dir, 'document.json'), JSON.stringify({
      title: snapshot.title, citationStyle: snapshot.citationStyle,
      analysisIds: snapshot.analysisIds, analysisLinks: snapshot.analysisLinks, citationIds: snapshot.citationIds,
      bilingual: snapshot.bilingual, content: snapshot.content
    }, null, 2), 'utf8');
    writeFileSync(path.join(dir, 'draft.md'), snapshot.bilingual?.sourceMarkdown ?? '', 'utf8');
    relFiles.push(`projects/${pSeg}/documents/${dSeg}/manuscript.md`, `projects/${pSeg}/documents/${dSeg}/document.json`, `projects/${pSeg}/documents/${dSeg}/draft.md`);
  }
  return relFiles;
}

function syncFilesToGitRepo({ scopeKey, assetKind, assetId, projectId, branch, actor, message, snapshot, tagName, commitSha = '' }) {
  return enqueueNativeGitWrite(async () => {
    if (!(await ensureNativeGitRepo())) return;
    const author = authorDisplay(actor);
    const relFiles = writeMirrorFilesForCommit(gitRepoDir, { assetKind, assetId, projectId, snapshot });
    const shaSuffix = commitSha ? ` (#${String(commitSha).slice(0, 7)})` : '';

    await execFileAsync('git', ['add', '-A', '--', ...relFiles], { cwd: gitRepoDir, windowsHide: true });
    await execFileAsync('git', [
      'commit',
      '--allow-empty',
      `--author=${author.name} <${author.email}>`,
      '-m',
      `[${scopeKey}@${branch}]${shaSuffix} ${message}`
    ], { cwd: gitRepoDir, windowsHide: true });

    if (tagName) {
      const safeTag = `${safePathSegment(scopeKey)}/${safePathSegment(tagName)}`;
      await execFileAsync('git', ['tag', '-f', safeTag], { cwd: gitRepoDir, windowsHide: true }).catch(err => warnNativeGit('tag', err));
    }
  });
}

export async function commitAssetVersion(assetKind, assetId, {
  projectId = null,
  actor = 'human',
  message = '保存版本快照',
  manual = false,
  tag = '',
  coalesceWindowMs = 0
} = {}) {
  const scopeKey = scopeKeyOf(assetKind, assetId);
  const { treeHash, projectId: resolvedProjectId, snapshot } = await captureLiveSnapshot(assetKind, assetId, projectId);
  const activeBranchRow = getActiveBranchRow(scopeKey);
  const branchName = activeBranchRow?.name || 'main';
  const headCommit = activeBranchRow?.head_sha
    ? db.prepare('SELECT * FROM vcs_commits WHERE sha=?').get(activeBranchRow.head_sha)
    : null;

  const cleanTag = String(tag || '').trim().slice(0, 50);

  // Skip identical no-op auto-commits
  if (headCommit && headCommit.tree_hash === treeHash && !manual) {
    if (cleanTag) {
      db.prepare('INSERT INTO vcs_tags(scope_key,name,sha,created) VALUES (?,?,?,?) ON CONFLICT(scope_key,name) DO UPDATE SET sha=excluded.sha,created=excluded.created')
        .run(scopeKey, cleanTag, headCommit.sha, new Date().toISOString());
    }
    return decodeCommitRow(headCommit, scopeKey);
  }

  // Coalesce rapid consecutive human auto-saves (e.g. typing in manuscript) if untagged and no child commits
  if (
    coalesceWindowMs > 0 &&
    !manual &&
    !cleanTag &&
    headCommit &&
    !headCommit.is_manual &&
    headCommit.actor === actor &&
    headCommit.parent_sha &&
    Date.now() - Date.parse(headCommit.created) < coalesceWindowMs
  ) {
    const hasTag = db.prepare('SELECT 1 FROM vcs_tags WHERE scope_key=? AND sha=?').get(scopeKey, headCommit.sha);
    const hasChildren = db.prepare('SELECT 1 FROM vcs_commits WHERE scope_key=? AND parent_sha=?').get(scopeKey, headCommit.sha);
    if (!hasTag && !hasChildren) {
      const parentCommit = db.prepare('SELECT snapshot_json FROM vcs_commits WHERE sha=?').get(headCommit.parent_sha);
      const beforeSnap = parentCommit ? JSON.parse(parentCommit.snapshot_json) : null;
      const diff = diffSnapshots(beforeSnap, snapshot);
      const nowIso = new Date().toISOString();
      db.prepare('UPDATE vcs_commits SET tree_hash=?, message=?, stats_json=?, snapshot_json=?, created=? WHERE sha=?')
        .run(treeHash, message, JSON.stringify(diff.stats), JSON.stringify(snapshot), nowIso, headCommit.sha);
      db.prepare('UPDATE vcs_branches SET updated=? WHERE scope_key=? AND name=?').run(nowIso, scopeKey, branchName);
      void syncFilesToGitRepo({ scopeKey, assetKind, assetId, projectId: resolvedProjectId, branch: branchName, actor, message, snapshot, commitSha: headCommit.sha });
      return decodeCommitRow(db.prepare('SELECT * FROM vcs_commits WHERE sha=?').get(headCommit.sha), scopeKey);
    }
  }

  const beforeSnap = headCommit ? JSON.parse(headCommit.snapshot_json) : null;
  const diff = diffSnapshots(beforeSnap, snapshot);
  const now = new Date();
  const nowIso = now.toISOString();
  const author = authorDisplay(actor);
  let sha = computeGitCommitSha({
    treeHash,
    parentSha: headCommit?.sha || null,
    author,
    timestampSec: Math.floor(now.getTime() / 1000),
    message
  });
  if (db.prepare('SELECT 1 FROM vcs_commits WHERE sha=?').get(sha)) {
    sha = computeGitCommitSha({
      treeHash,
      parentSha: headCommit?.sha || null,
      author,
      timestampSec: Math.floor(now.getTime() / 1000),
      message,
      nonce: randomUUID()
    });
  }
  const shortSha = sha.slice(0, 7);

  db.prepare(`
    INSERT INTO vcs_commits (
      sha, short_sha, scope_key, asset_kind, asset_id, project_id, branch, parent_sha,
      actor, author_name, message, is_manual, tree_hash, stats_json, snapshot_json, created
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    sha, shortSha, scopeKey, assetKind, assetId, resolvedProjectId, branchName, headCommit?.sha || null,
    actor, author.name, message.trim().slice(0, 240) || '保存快照', manual ? 1 : 0,
    treeHash, JSON.stringify(diff.stats), JSON.stringify(snapshot), nowIso
  );

  if (!activeBranchRow) {
    db.prepare('INSERT INTO vcs_branches(scope_key,name,head_sha,is_active,created,updated) VALUES (?,?,?,1,?,?)')
      .run(scopeKey, 'main', sha, nowIso, nowIso);
  } else {
    db.prepare('UPDATE vcs_branches SET head_sha=?, updated=?, is_active=1 WHERE scope_key=? AND name=?')
      .run(sha, nowIso, scopeKey, branchName);
  }

  if (cleanTag) {
    db.prepare('INSERT INTO vcs_tags(scope_key,name,sha,created) VALUES (?,?,?,?) ON CONFLICT(scope_key,name) DO UPDATE SET sha=excluded.sha,created=excluded.created')
      .run(scopeKey, cleanTag, sha, nowIso);
  }

  void syncFilesToGitRepo({
    scopeKey,
    assetKind,
    assetId,
    projectId: resolvedProjectId,
    branch: branchName,
    actor,
    message,
    snapshot,
    tagName: cleanTag,
    commitSha: sha
  });

  events.emit('change', { kind: 'vcs', scopeKey });
  return decodeCommitRow(db.prepare('SELECT * FROM vcs_commits WHERE sha=?').get(sha), scopeKey);
}

// Edits to linked rows create commits without changing the project table's metadata.
export function activeTableEditTimes() {
  const heads = db.prepare(`
    SELECT c.asset_id, c.created FROM vcs_branches b
    JOIN vcs_commits c ON c.sha = b.head_sha
    WHERE b.is_active = 1 AND c.asset_kind = 'table'
  `).all();
  return new Map(heads.map(row => [row.asset_id, row.created]));
}

export async function recordSourceAndLinkedTablesCommit(sourceId, { actor = 'human', message = '更新数据记录', projectId = null } = {}) {
  if (!sourceId) return;
  const chain = sourceLineage(sourceId);
  const root = chain.at(-1);
  await commitAssetVersion('source', root.id, { actor, message }).catch(() => { });
  if (root.id !== sourceId) {
    await commitAssetVersion('source', sourceId, { actor, message }).catch(() => { });
  }
  const linkedProjectTables = list('project_table').filter(t => !t.deletedAt && (t.sourceId === sourceId || t.sourceId === root.id));
  for (const pt of linkedProjectTables) {
    const pId = owner(pt);
    if (!projectId || pId === projectId) {
      await commitAssetVersion('table', pt.id, { projectId: pId, actor, message }).catch(() => { });
    }
  }
}

function decodeCommitRow(row, scopeKey) {
  if (!row) return null;
  const tags = db.prepare('SELECT name FROM vcs_tags WHERE scope_key=? AND sha=? ORDER BY created').all(scopeKey, row.sha).map(t => t.name);
  const heads = db.prepare('SELECT name, is_active FROM vcs_branches WHERE scope_key=? AND head_sha=?').all(scopeKey, row.sha);
  return {
    sha: row.sha,
    shortSha: row.short_sha,
    scopeKey: row.scope_key,
    assetKind: row.asset_kind,
    assetId: row.asset_id,
    projectId: row.project_id,
    branch: row.branch,
    parentSha: row.parent_sha,
    actor: row.actor,
    authorName: row.author_name,
    message: row.message,
    isManual: Boolean(row.is_manual),
    treeHash: row.tree_hash,
    stats: JSON.parse(row.stats_json || '{}'),
    tags,
    branches: heads.map(h => h.name),
    isHead: heads.some(h => h.is_active === 1),
    created: row.created
  };
}

export async function ensureAssetGitReady(assetKind, assetId, projectId = null) {
  const scopeKey = scopeKeyOf(assetKind, assetId);
  const count = db.prepare('SELECT COUNT(*) AS n FROM vcs_commits WHERE scope_key=?').get(scopeKey)?.n || 0;
  if (count === 0) {
    await commitAssetVersion(assetKind, assetId, {
      projectId,
      actor: 'system',
      message: '初始化 Git 版本基线 (Initial commit)'
    });
    return;
  }
  // Ensure live state is synced if changed externally before VCS inspection
  const activeBranch = getActiveBranchRow(scopeKey);
  const head = activeBranch ? db.prepare('SELECT tree_hash FROM vcs_commits WHERE sha=?').get(activeBranch.head_sha) : null;
  const live = await captureLiveSnapshot(assetKind, assetId, projectId);
  if (!head || head.tree_hash !== live.treeHash) {
    await commitAssetVersion(assetKind, assetId, {
      projectId,
      actor: 'human',
      message: '同步工作区最新变更'
    });
  }
}

export async function getGitHistory(assetKind, assetId, projectId = null) {
  await ensureAssetGitReady(assetKind, assetId, projectId);
  const scopeKey = scopeKeyOf(assetKind, assetId);
  const branches = db.prepare('SELECT name, head_sha, is_active, created, updated FROM vcs_branches WHERE scope_key=? ORDER BY is_active DESC, updated DESC').all(scopeKey)
    .map(b => ({ name: b.name, headSha: b.head_sha, shortSha: b.head_sha.slice(0, 7), active: Boolean(b.is_active), updated: b.updated }));
  const activeBranch = branches.find(b => b.active) || branches[0];
  const tags = db.prepare('SELECT name, sha, created FROM vcs_tags WHERE scope_key=? ORDER BY created DESC').all(scopeKey)
    .map(t => ({ name: t.name, sha: t.sha, shortSha: t.sha.slice(0, 7), created: t.created }));

  // Walk commits reachable from active branch HEAD first, plus other branch commits so full graph is visible
  const allRows = db.prepare('SELECT * FROM vcs_commits WHERE scope_key=? ORDER BY created DESC, rowid DESC LIMIT 120').all(scopeKey);
  const bySha = new Map(allRows.map(r => [r.sha, r]));
  const activeChainShas = new Set();
  let cur = activeBranch?.headSha || null;
  while (cur && bySha.has(cur) && !activeChainShas.has(cur)) {
    activeChainShas.add(cur);
    cur = bySha.get(cur).parent_sha;
  }

  const commits = allRows.map(r => ({
    ...decodeCommitRow(r, scopeKey),
    onActiveBranch: activeChainShas.has(r.sha)
  }));

  return {
    scopeKey,
    assetKind,
    assetId,
    activeBranch: activeBranch?.name || 'main',
    headSha: activeBranch?.headSha || commits[0]?.sha || '',
    headShortSha: (activeBranch?.headSha || commits[0]?.sha || '').slice(0, 7),
    commitCount: commits.length,
    branches,
    tags,
    commits
  };
}

export async function getGitCommitDetail(assetKind, assetId, sha, { compareTo = 'parent', projectId = null } = {}) {
  await ensureAssetGitReady(assetKind, assetId, projectId);
  const scopeKey = scopeKeyOf(assetKind, assetId);
  const targetRow = db.prepare('SELECT * FROM vcs_commits WHERE scope_key=? AND (sha=? OR short_sha=?)').get(scopeKey, sha, sha);
  if (!targetRow) throw Object.assign(new Error('未找到指定的 Git 提交记录。'), { status: 404 });

  const targetSnap = JSON.parse(targetRow.snapshot_json);
  let baseRow = null;
  let baseSnap = null;
  let afterSnap = targetSnap;
  let modeLabel = '与上一提交对比 (Parent → Commit)';

  if (compareTo === 'head') {
    const active = getActiveBranchRow(scopeKey);
    const headRow = active ? db.prepare('SELECT * FROM vcs_commits WHERE sha=?').get(active.head_sha) : null;
    baseRow = targetRow;
    baseSnap = targetSnap;
    afterSnap = headRow ? JSON.parse(headRow.snapshot_json) : targetSnap;
    modeLabel = `该版本 (#${targetRow.short_sha}) → 当前最新 (${active?.name || 'HEAD'})`;
  } else if (compareTo && compareTo !== 'parent') {
    baseRow = db.prepare('SELECT * FROM vcs_commits WHERE scope_key=? AND (sha=? OR short_sha=?)').get(scopeKey, compareTo, compareTo);
    baseSnap = baseRow ? JSON.parse(baseRow.snapshot_json) : null;
    modeLabel = baseRow ? `#${baseRow.short_sha} → #${targetRow.short_sha}` : modeLabel;
  } else if (targetRow.parent_sha) {
    baseRow = db.prepare('SELECT * FROM vcs_commits WHERE sha=?').get(targetRow.parent_sha);
    baseSnap = baseRow ? JSON.parse(baseRow.snapshot_json) : null;
  }

  const diff = diffSnapshots(baseSnap, afterSnap);
  return {
    commit: decodeCommitRow(targetRow, scopeKey),
    compareMode: modeLabel,
    baseCommit: baseRow ? decodeCommitRow(baseRow, scopeKey) : null,
    diff,
    snapshotPreview: targetSnap.kind === 'document'
      ? { kind: 'document', title: targetSnap.title, markdown: targetSnap.markdown, content: targetSnap.content }
      : { kind: 'table', name: targetSnap.name, fields: targetSnap.fields, rows: (targetSnap.rows || []).slice(0, 100), totalRows: (targetSnap.rows || []).length, filterSummary: targetSnap.filterSummary }
  };
}

function restoreSourceLineage(sourceId, snap, options) {
  if (!Object.hasOwn(snap, 'lineageMeta')) return;
  const current = sourceOf(sourceId);
  if (JSON.stringify(current.lineageMeta ?? null) !== JSON.stringify(snap.lineageMeta)) {
    put('source', sourceId, { ...current, lineageMeta: snap.lineageMeta }, options);
  }
}

async function applySnapshotToLiveAsset(assetKind, assetId, snap, { projectId = null, actor = 'human', summary = '切换 Git 版本' } = {}) {
  if (assetKind === 'document') {
    const current = get('document', assetId);
    if (!current || current.deletedAt) throw Object.assign(new Error('文稿不存在。'), { status: 404 });
    put('document', assetId, {
      ...current,
      title: snap.title || current.title,
      content: snap.content,
      citationStyle: snap.citationStyle || current.citationStyle || 'vancouver',
      analysisIds: snap.analysisIds || [],
      analysisLinks: snap.analysisLinks || {},
      citationIds: snap.citationIds || [],
      ...(Object.hasOwn(snap, 'bilingual') && { bilingual: snap.bilingual })
    }, { actor, summary, projectId: projectId || owner(current) });
    return;
  }

  if (assetKind === 'source') {
    const prot = sourceProtection(assetId);
    if (prot.readOnly) throw new Error('该数据库当前处于只读保护状态，请先解除只读后再回滚或切换分支。');
    const root = sourceLineage(assetId).at(-1);
    await replaceTableSnapshot(root.tableId, snap.fields, snap.rows, { actor, summary, projectId });
    restoreSourceLineage(assetId, snap, { actor, summary, projectId });
    void synchronizeAnalyses();
    return;
  }

  // assetKind === 'table'
  const resolvedProj = projectId || snap.projectId || 'followup';
  const tbl = resolveTable(resolvedProj, assetId);
  if (snap.sourceId && snap.sourceId !== tbl.sourceId) throw new Error('此版本关联了不同的来源表。');
  if (tbl.id === 'demo-cohort') {
    const p = projectOf(resolvedProj);
    put('project', resolvedProj, { ...p, filter: snap.filter || p.filter }, { actor, summary, projectId: resolvedProj });
  } else {
    const existing = owned('project_table', assetId, resolvedProj);
    put('project_table', assetId, {
      ...existing,
      name: snap.name || existing.name,
      columns: snap.columns ?? null,
      filter: snap.filter || existing.filter,
      rowIds: snap.rowIds ?? null,
      ...(Object.hasOwn(snap, 'lineageMeta') && { lineageMeta: snap.lineageMeta })
    }, { actor, summary, projectId: resolvedProj });
  }

  const prot = sourceProtection(tbl.sourceId);
  if (!prot.readOnly && Array.isArray(snap.allFields) && Array.isArray(snap.sourceRows)) {
    const root = sourceLineage(tbl.sourceId).at(-1);
    if (!root.parentId) {
      await replaceTableSnapshot(root.tableId, snap.allFields, snap.sourceRows, { actor, summary, projectId: resolvedProj });
      restoreSourceLineage(tbl.sourceId, snap, { actor, summary, projectId: resolvedProj });
    }
  }
  void synchronizeAnalyses();
}

export async function createGitBranch(assetKind, assetId, { name, fromSha, checkout = true, projectId = null, actor = 'human' } = {}) {
  await ensureAssetGitReady(assetKind, assetId, projectId);
  const scopeKey = scopeKeyOf(assetKind, assetId);
  const cleanName = String(name || '').trim();
  if (!/^[a-zA-Z0-9_\-\u4e00-\u9fa5.]{1,50}$/.test(cleanName)) {
    throw new Error('请输入有效的分支名称（支持中英文、数字、下划线与连字符，1-50字符）。');
  }
  if (db.prepare('SELECT 1 FROM vcs_branches WHERE scope_key=? AND name=?').get(scopeKey, cleanName)) {
    throw new Error(`分支「${cleanName}」已存在。`);
  }
  const active = getActiveBranchRow(scopeKey);
  const baseCommit = fromSha
    ? db.prepare('SELECT * FROM vcs_commits WHERE scope_key=? AND (sha=? OR short_sha=?)').get(scopeKey, fromSha, fromSha)
    : db.prepare('SELECT * FROM vcs_commits WHERE sha=?').get(active.head_sha);
  if (!baseCommit) throw new Error('未找到基线提交。');

  const nowIso = new Date().toISOString();
  db.prepare('INSERT INTO vcs_branches(scope_key,name,head_sha,is_active,created,updated) VALUES (?,?,?,0,?,?)')
    .run(scopeKey, cleanName, baseCommit.sha, nowIso, nowIso);

  if (checkout) {
    return switchGitBranch(assetKind, assetId, { name: cleanName, projectId, actor });
  }
  events.emit('change', { kind: 'vcs', scopeKey });
  return getGitHistory(assetKind, assetId, projectId);
}

export async function switchGitBranch(assetKind, assetId, { name, projectId = null, actor = 'human' } = {}) {
  await ensureAssetGitReady(assetKind, assetId, projectId);
  const scopeKey = scopeKeyOf(assetKind, assetId);
  const targetBranch = db.prepare('SELECT * FROM vcs_branches WHERE scope_key=? AND name=?').get(scopeKey, String(name || '').trim());
  if (!targetBranch) throw Object.assign(new Error(`分支「${name}」不存在。`), { status: 404 });

  const targetCommit = db.prepare('SELECT * FROM vcs_commits WHERE sha=?').get(targetBranch.head_sha);
  if (!targetCommit) throw new Error('目标分支指向的提交不存在。');

  const nowIso = new Date().toISOString();
  db.prepare('UPDATE vcs_branches SET is_active=0 WHERE scope_key=?').run(scopeKey);
  db.prepare('UPDATE vcs_branches SET is_active=1, updated=? WHERE scope_key=? AND name=?').run(nowIso, scopeKey, targetBranch.name);

  const snap = JSON.parse(targetCommit.snapshot_json);
  await applySnapshotToLiveAsset(assetKind, assetId, snap, {
    projectId,
    actor,
    summary: `切换 Git 分支至「${targetBranch.name}」(#${targetCommit.short_sha})`
  });

  events.emit('change', { kind: 'vcs', scopeKey });
  return getGitHistory(assetKind, assetId, projectId);
}

export async function createGitTag(assetKind, assetId, { name, sha, projectId = null } = {}) {
  await ensureAssetGitReady(assetKind, assetId, projectId);
  const scopeKey = scopeKeyOf(assetKind, assetId);
  const cleanName = String(name || '').trim();
  if (!/^[a-zA-Z0-9_\-\u4e00-\u9fa5.]{1,50}$/.test(cleanName)) {
    throw new Error('请输入有效的标签名（例如 v1.0 或 入组冻结版）。');
  }
  const active = getActiveBranchRow(scopeKey);
  const targetCommit = sha
    ? db.prepare('SELECT * FROM vcs_commits WHERE scope_key=? AND (sha=? OR short_sha=?)').get(scopeKey, sha, sha)
    : db.prepare('SELECT * FROM vcs_commits WHERE sha=?').get(active.head_sha);
  if (!targetCommit) throw new Error('未找到要标记的提交。');

  const nowIso = new Date().toISOString();
  db.prepare('INSERT INTO vcs_tags(scope_key,name,sha,created) VALUES (?,?,?,?) ON CONFLICT(scope_key,name) DO UPDATE SET sha=excluded.sha,created=excluded.created')
    .run(scopeKey, cleanName, targetCommit.sha, nowIso);

  void enqueueNativeGitWrite(async () => {
    if (!(await ensureNativeGitRepo())) return;
    const safeTag = `${safePathSegment(scopeKey)}/${safePathSegment(cleanName)}`;
    let targetNativeSha = null;
    if (!sha || targetCommit.sha === active?.head_sha) {
      targetNativeSha = 'HEAD';
    } else {
      try {
        const { stdout } = await execFileAsync(
          'git',
          ['log', `--grep=(#${targetCommit.short_sha})`, '-n', '1', '--format=%H'],
          { cwd: gitRepoDir, windowsHide: true }
        );
        const found = String(stdout || '').trim();
        if (/^[0-9a-f]{40}$/i.test(found)) targetNativeSha = found;
      } catch (err) {
        warnNativeGit('tag-lookup', err);
      }
    }
    if (!targetNativeSha) {
      console.warn(`[vcs] skip native mirror tag "${safeTag}": cannot map SQLite commit #${targetCommit.short_sha} to a native git commit.`);
      return;
    }
    await execFileAsync('git', ['tag', '-f', safeTag, targetNativeSha], { cwd: gitRepoDir, windowsHide: true }).catch(err => warnNativeGit('tag', err));
  });

  events.emit('change', { kind: 'vcs', scopeKey });
  return getGitHistory(assetKind, assetId, projectId);
}

export async function restoreGitCommit(assetKind, assetId, { sha, reason = '', projectId = null, actor = 'human' } = {}) {
  await ensureAssetGitReady(assetKind, assetId, projectId);
  const scopeKey = scopeKeyOf(assetKind, assetId);
  const targetCommit = db.prepare('SELECT * FROM vcs_commits WHERE scope_key=? AND (sha=? OR short_sha=?)').get(scopeKey, sha, sha);
  if (!targetCommit) throw Object.assign(new Error('未找到目标 Git 提交版本。'), { status: 404 });

  const snap = JSON.parse(targetCommit.snapshot_json);
  const msg = `回滚至 #${targetCommit.short_sha}（${targetCommit.message.slice(0, 50)}）${reason ? ' · ' + String(reason).trim().slice(0, 80) : ''}`;
  await applySnapshotToLiveAsset(assetKind, assetId, snap, { projectId, actor, summary: msg });

  if (assetKind === 'source') {
    await recordSourceAndLinkedTablesCommit(assetId, { actor, message: msg, projectId });
  } else {
    await commitAssetVersion(assetKind, assetId, { projectId, actor, message: msg, manual: true });
    if (assetKind === 'table' && snap.sourceId) {
      await commitAssetVersion('source', snap.sourceId, { actor, message: msg }).catch(err => console.warn('[vcs] linked source commit on restore failed:', err?.message || err));
    }
  }
  return getGitHistory(assetKind, assetId, projectId);
}
