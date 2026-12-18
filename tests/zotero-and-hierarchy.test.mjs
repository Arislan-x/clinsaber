import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

process.env.CLINSABER_DATA_DIR = mkdtempSync(path.join(tmpdir(), 'clinsaber-zotero-tier-test-'));
process.env.BASEROW_URL = 'http://127.0.0.1:19999';

const { createDataTable } = await import('../server/baserow.mjs');
const { createProject, saveSource, createSubset, linkTable, sharedSources, tables } = await import('../server/projects.mjs');
const { catalogState, catalogAction } = await import('../server/catalog.mjs');
const { cleanAndAuditDataset, precipitateDataset } = await import('../server/pipeline.mjs');
const { addPaper } = await import('../server/domain.mjs');
const {
  parseBibliography,
  exportBibliography,
  formatPaperCitation,
  inspectLocalZotero,
  readLocalZoteroItems
} = await import('../server/zotero.mjs');

test('Data Library enforces two-tier boundary: Shared Databases hold only root databases while subsets, cleaned, and derived tables live in Project Tables', async () => {
  const proj = createProject({ name: '分层数据边界测试课题' });
  const rawTableId = await createDataTable('专病主数据库', ['patient_id', 'age', 'tmb_note', 'group'], [
    { patient_id: 'P01', age: 45, tmb_note: '18.4 muts/Mb', group: 'A' },
    { patient_id: 'P01', age: 45, tmb_note: '20.2 muts/Mb', group: 'A' },
    { patient_id: 'P02', age: 58, tmb_note: '6.5 muts/Mb', group: 'B' }
  ]);
  const rootSource = saveSource({ name: '专病主数据库', tableId: rawTableId, visibility: 'private' });
  const linked = await linkTable(proj.id, { name: '课题基线引用表', sourceId: rootSource.id });

  // 1. Subset, cleaned intermediate table, and statistical derived table must NOT pollute top-half Shared Databases
  const subset = await createSubset({ name: '年龄筛选子集', parentId: rootSource.id, rowIds: [1, 3] });
  await linkTable(proj.id, { name: '年龄筛选子表', sourceId: subset.id });

  const cleaned = await cleanAndAuditDataset(proj.id, { tableId: linked.id, persistIntermediate: true, actor: 'human' });
  assert.ok(cleaned.precipitatedTables.length >= 2);

  const derived = await precipitateDataset({
    projectId: proj.id,
    name: 'TMB 组间比较统计派生汇总表',
    stage: 'derived',
    fields: ['Comparison', 'P_value'],
    rows: [{ Comparison: 'A vs B', P_value: 0.042 }],
    parentSourceId: rootSource.id
  });

  const cat = catalogState();
  const topIds = new Set(cat.sources.map(s => s.id));
  assert.ok(topIds.has(rootSource.id), 'Root multi-dimensional database appears in Shared Databases');
  assert.ok(!topIds.has(subset.id), 'Row subset must not pollute top-half Shared Databases');
  for (const pt of cleaned.precipitatedTables) {
    assert.ok(!topIds.has(pt.sourceId), 'Cleaned/deduplicated intermediate table must not pollute top-half Shared Databases');
  }
  assert.ok(!topIds.has(derived.source.id), 'Statistical derived table must not pollute top-half Shared Databases');

  // All intermediate, derived, and subset tables are cleanly available in bottom-half Project Tables
  const projTableItems = cat.areas.data.find(g => g.id === proj.id).items;
  assert.ok(projTableItems.length >= 5);
  assert.ok(projTableItems.some(i => i.tag === '中间表'));
  assert.ok(projTableItems.some(i => i.tag === '派生表'));
  assert.ok(projTableItems.some(i => i.tag === '子集'));

  // 2. Explicit clinician promotion publishes a curated project table to Shared Databases
  const dedupTableId = cleaned.precipitatedTables.find(t => t.role === 'patient_deduplicated').projectTableId;
  const promoted = await catalogAction({
    action: 'promote',
    kind: 'table',
    id: dedupTableId,
    projectId: proj.id,
    name: '专病标准独立患者主库'
  });
  assert.ok(sharedSources().some(s => s.id === promoted.id));
  assert.equal(tables(proj.id).length, projTableItems.length);
});

test('Literature Library blocks author-initial fragments, formats citations/abstracts, and round-trips BibTeX, RIS, and local Zotero SQLite', () => {
  // 1. Reject broken author-initial fragments
  assert.throws(() => addPaper({ title: 'G', authors: 'Hart, S', year: 1988, journal: 'Adv. Psychol.' }), /不完整/);
  assert.throws(() => addPaper({ title: '& Hochberg, Y', authors: 'Benjamini, Y', year: 1995, journal: 'JRSSB' }), /不完整/);
  assert.throws(() => addPaper({ title: 'et al', authors: 'Louis, D. N.', year: 2021, journal: 'Neuro-Oncology' }), /不完整/);

  // 2. Persist abstract, pmid, shortCite, and citeKey
  const bh = addPaper({
    title: 'Controlling the false discovery rate: a practical and powerful approach to multiple testing',
    authors: 'Benjamini, Y. & Hochberg, Y.',
    year: 1995,
    journal: 'J. R. Stat. Soc. B',
    volume: '57',
    pages: '289–300',
    doi: '10.1111/j.2517-6161.1995.tb02031.x',
    abstract: 'This paper approaches the problems of multiple significance testing by controlling the expected proportion of falsely rejected hypotheses.'
  });
  assert.equal(bh.shortCite, 'Benjamini & Hochberg, 1995');
  assert.match(bh.citeKey, /^benjamini1995/);
  assert.match(bh.abstract, /multiple significance testing/);
  assert.match(formatPaperCitation(bh, 'nature'), /Benjamini, Y\. & Hochberg, Y\..*57, 289–300 \(1995\)/);

  // 3. BibTeX & RIS round-trip preserving abstracts
  const bibOut = exportBibliography([bh], 'bibtex');
  const [fromBib] = parseBibliography(bibOut, 'auto');
  assert.equal(fromBib.title, bh.title);
  assert.equal(fromBib.abstract, bh.abstract);
  assert.equal(fromBib.doi, bh.doi);

  const risOut = exportBibliography([bh], 'ris');
  const [fromRis] = parseBibliography(risOut, 'auto');
  assert.equal(fromRis.title, bh.title);
  assert.equal(fromRis.abstract, bh.abstract);

  // 4. Local Zotero SQLite snapshot inspection and item sync
  const zoteroDir = mkdtempSync(path.join(tmpdir(), 'clinsaber-mock-zotero-'));
  const zoteroDbPath = path.join(zoteroDir, 'zotero.sqlite');
  const zdb = new DatabaseSync(zoteroDbPath);
  zdb.exec(`
    CREATE TABLE itemTypes (itemTypeID INTEGER PRIMARY KEY, typeName TEXT);
    CREATE TABLE items (itemID INTEGER PRIMARY KEY, itemTypeID INTEGER, key TEXT, dateModified TEXT);
    CREATE TABLE deletedItems (itemID INTEGER PRIMARY KEY);
    CREATE TABLE fields (fieldID INTEGER PRIMARY KEY, fieldName TEXT);
    CREATE TABLE itemDataValues (valueID INTEGER PRIMARY KEY, value TEXT);
    CREATE TABLE itemData (itemID INTEGER, fieldID INTEGER, valueID INTEGER);
    CREATE TABLE creators (creatorID INTEGER PRIMARY KEY, firstName TEXT, lastName TEXT, fieldMode INTEGER);
    CREATE TABLE itemCreators (itemID INTEGER, creatorID INTEGER, orderIndex INTEGER);
    CREATE TABLE collections (collectionID INTEGER PRIMARY KEY, key TEXT, collectionName TEXT, parentCollectionID INTEGER);
    CREATE TABLE collectionItems (collectionID INTEGER, itemID INTEGER);
    CREATE TABLE tags (tagID INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE itemTags (itemID INTEGER, tagID INTEGER);

    INSERT INTO itemTypes VALUES (1, 'journalArticle'), (2, 'attachment');
    INSERT INTO items VALUES (101, 1, 'ZOTKEY01', '2026-12-07 10:00:00'), (102, 2, 'ATTKEY02', '2026-12-07 10:00:00');
    INSERT INTO fields VALUES (1, 'title'), (2, 'abstractNote'), (3, 'date'), (4, 'publicationTitle'), (5, 'DOI'), (6, 'extra');
    INSERT INTO itemDataValues VALUES
      (1, 'DNA methylation-based classification of central nervous system tumours'),
      (2, 'Accurate pathological diagnosis is crucial for optimal management of patients with CNS tumours.'),
      (3, '2018-03-14'),
      (4, 'Nature'),
      (5, '10.1038/nature26000'),
      (6, 'PMID: 29539639');
    INSERT INTO itemData VALUES (101,1,1), (101,2,2), (101,3,3), (101,4,4), (101,5,5), (101,6,6);
    INSERT INTO creators VALUES (1, 'David', 'Capper', 0), (2, 'Stefan M.', 'Pfister', 0);
    INSERT INTO itemCreators VALUES (101, 1, 0), (101, 2, 1);
    INSERT INTO collections VALUES (10, 'COL_NEURO', 'Neuro-Oncology Atlas', NULL);
    INSERT INTO collectionItems VALUES (10, 101);
    INSERT INTO tags VALUES (1, 'DNA Methylation');
    INSERT INTO itemTags VALUES (101, 1);
  `);
  zdb.close();

  const status = inspectLocalZotero(zoteroDbPath);
  assert.equal(status.available, true);
  assert.equal(status.totalItems, 1);
  assert.equal(status.collections[0].name, 'Neuro-Oncology Atlas');

  const synced = readLocalZoteroItems({ customPath: zoteroDbPath, collectionKey: 'COL_NEURO' });
  assert.equal(synced.collectionName, 'Neuro-Oncology Atlas');
  assert.equal(synced.items.length, 1);
  assert.equal(synced.items[0].pmid, '29539639');
  assert.equal(synced.items[0].doi, '10.1038/nature26000');
  assert.match(synced.items[0].abstract, /Accurate pathological diagnosis/);
});
