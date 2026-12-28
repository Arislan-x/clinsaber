#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { list } from '../server/store.mjs';
import { createProject, tables } from '../server/projects.mjs';
import { parseSpreadsheetBuffer } from '../server/spreadsheet.mjs';
import { runAnalysis } from '../server/analysis.mjs';
import { precipitateDataset, cleanAndAuditDataset, materializeAnalysisTable, computeSixLibraryGraph } from '../server/pipeline.mjs';
import { runSciStatAudit } from '../server/scistat-bridge.mjs';
import { listPlugins, runPlugin } from '../server/plugins.mjs';
import { listSkills, runSkill } from '../server/skills.mjs';

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) flags[key] = true;
      else { flags[key] = next; i++; }
    } else {
      positional.push(token);
    }
  }
  return { cmd: positional[0] || 'help', positional: positional.slice(1), flags };
}

function resolveProjectByNameOrId(ref, createIfMissing = false, projectDirFlag = undefined) {
  const activeProjects = list('project').filter(p => !p.deletedAt);
  if (!ref) {
    return activeProjects[0] || createProject({
      name: '默认临床研究项目',
      ...(projectDirFlag ? { projectDir: String(projectDirFlag) } : { workspaceRoot: process.cwd() })
    });
  }
  const exact = activeProjects.find(p => p.id === ref || p.name === ref);
  if (exact) return exact;
  const fuzzy = activeProjects.find(p => p.name.toLowerCase().includes(String(ref).toLowerCase()));
  if (fuzzy) return fuzzy;
  if (createIfMissing) {
    return createProject({
      name: String(ref),
      ...(projectDirFlag ? { projectDir: String(projectDirFlag) } : { workspaceRoot: process.cwd() })
    });
  }
  throw new Error(`未找到项目「${ref}」。可用项目：${activeProjects.map(p => `${p.name}(${p.id})`).join('、')}`);
}

function resolveTableByNameOrId(projectId, ref) {
  const projTables = tables(projectId);
  if (!projTables.length) throw new Error('该项目下尚无数据表，请先导入原始表格。');
  if (!ref) return projTables[0];
  const exact = projTables.find(t => t.id === ref || t.name === ref);
  if (exact) return exact;
  const fuzzy = projTables.find(t => t.name.toLowerCase().includes(String(ref).toLowerCase()));
  if (fuzzy) return fuzzy;
  throw new Error(`未找到数据表「${ref}」。当前项目表：${projTables.map(t => `${t.name}(${t.id})`).join('、')}`);
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));

  if (cmd === 'projects') {
    const items = list('project').filter(p => !p.deletedAt).map(p => ({
      id: p.id,
      name: p.name,
      projectDir: p.projectDir || null,
      tableCount: tables(p.id).length
    }));
    console.log(JSON.stringify(items, null, 2));
    return;
  }

  if (cmd === 'create-project') {
    const projName = String(flags.name || flags.project || '').trim();
    if (!projName) throw new Error('请通过 --name 指定新研究项目名称。');
    const created = createProject({
      name: projName,
      description: flags.description ? String(flags.description) : '',
      ...(flags['project-dir'] ? { projectDir: String(flags['project-dir']) } : { workspaceRoot: process.cwd() })
    });
    console.log(JSON.stringify(created, null, 2));
    return;
  }

  if (cmd === 'sixlib') {
    const proj = resolveProjectByNameOrId(flags.project);
    console.log(JSON.stringify(computeSixLibraryGraph(proj.id), null, 2));
    return;
  }

  if (cmd === 'ingest') {
    if (!flags.file) throw new Error('请通过 --file 指定待导入的 .xlsx 或 .csv 文件路径。');
    const proj = resolveProjectByNameOrId(flags.project, true, flags['project-dir']);
    const absPath = path.resolve(String(flags.file));
    const parsed = await parseSpreadsheetBuffer(readFileSync(absPath), path.basename(absPath), { sheetName: flags.sheet });
    const name = String(flags.name || path.basename(absPath).replace(/\.(xlsx|csv|tsv)$/i, '')).trim();
    const reqStage = String(flags.stage || 'raw');
    const saved = await precipitateDataset({
      projectId: proj.id,
      name,
      stage: reqStage,
      projectScoped: flags['project-only'] !== undefined ? Boolean(flags['project-only']) : reqStage !== 'raw',
      privacyMode: flags.privacy === 'full' ? 'full' : 'schema_only',
      fields: parsed.fields,
      rows: parsed.rows,
      originArea: 'data',
      originKind: 'cli_ingest',
      originId: absPath,
      originName: path.basename(absPath),
      transform: 'spreadsheet_import',
      actor: 'ai'
    });
    console.log(JSON.stringify({
      ok: true,
      projectId: proj.id,
      projectName: proj.name,
      sourceId: saved.source.id,
      projectTableId: saved.projectTable?.id,
      rowCount: saved.rowCount,
      fieldCount: saved.fieldCount
    }, null, 2));
    return;
  }

  if (cmd === 'clean') {
    const proj = resolveProjectByNameOrId(flags.project);
    const tbl = flags.source ? null : resolveTableByNameOrId(proj.id, flags.table);
    const res = await cleanAndAuditDataset(proj.id, {
      sourceId: flags.source ? String(flags.source) : undefined,
      tableId: tbl?.id,
      patientKeyField: flags.unit ? String(flags.unit) : undefined,
      alwaysRollupPatient: Boolean(flags.rollup ?? true),
      persistIntermediate: true,
      actor: 'ai'
    });
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (cmd === 'stats') {
    const proj = resolveProjectByNameOrId(flags.project);
    const tbl = resolveTableByNameOrId(proj.id, flags.table);
    const type = String(flags.type || 'table1_sci');
    const analysis = await runAnalysis({
      projectId: proj.id,
      tableId: tbl.id,
      type,
      name: flags.name ? String(flags.name) : `${tbl.name} · ${type}`,
      groupField: flags.group ? String(flags.group) : undefined,
      fieldX: flags.x ? String(flags.x) : undefined,
      fieldY: flags.y ? String(flags.y) : undefined,
      timeField: flags.time ? String(flags.time) : undefined,
      eventField: flags.event ? String(flags.event) : undefined,
      code: flags.code ? String(flags.code) : undefined,
      autoSync: true
    }, 'ai');

    const precipitated = [];
    if (flags['no-precipitate'] !== true) {
      if (analysis.hasDerivedCsv) {
        try {
          const dm = await materializeAnalysisTable(proj.id, analysis.id, { which: 'derived', actor: 'ai' });
          precipitated.push({ which: 'derived', name: dm.source.name, rowCount: dm.rowCount, tableId: dm.projectTable?.id });
        } catch { }
      }
      try {
        const sm = await materializeAnalysisTable(proj.id, analysis.id, { which: 'summary', actor: 'ai' });
        precipitated.push({ which: 'summary', name: sm.source.name, rowCount: sm.rowCount, tableId: sm.projectTable?.id });
      } catch { }
    }
    console.log(JSON.stringify({
      analysisId: analysis.id,
      name: analysis.name,
      n: analysis.n,
      pValue: analysis.pValue,
      rows: analysis.rows,
      precipitated
    }, null, 2));
    return;
  }

  if (cmd === 'scistat') {
    const proj = resolveProjectByNameOrId(flags.project);
    const tbl = resolveTableByNameOrId(proj.id, flags.table);
    const out = await runSciStatAudit(proj.id, {
      tableId: tbl.id,
      command: flags.mode ? String(flags.mode) : 'audit',
      responseField: flags.response ? String(flags.response) : undefined,
      groupField: flags.group ? String(flags.group) : undefined,
      xField: flags.x ? String(flags.x) : undefined,
      yField: flags.y ? String(flags.y) : undefined,
      batchField: flags.batch ? String(flags.batch) : undefined,
      unitField: flags.unit ? String(flags.unit) : undefined,
      method: flags.method ? String(flags.method) : undefined,
      persistIntermediate: true,
      actor: 'ai'
    });
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'plugin') {
    const proj = resolveProjectByNameOrId(flags.project);
    if (!flags.id) {
      console.log(JSON.stringify(listPlugins(proj.id), null, 2));
      return;
    }
    const tbl = flags.table ? resolveTableByNameOrId(proj.id, flags.table) : tables(proj.id)[0];
    const out = await runPlugin(proj.id, String(flags.id), {
      tableId: tbl?.id,
      groupField: flags.group ? String(flags.group) : undefined,
      responseField: flags.response ? String(flags.response) : undefined,
      query: flags.query ? String(flags.query) : undefined
    }, 'ai');
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  if (cmd === 'skill') {
    const proj = resolveProjectByNameOrId(flags.project);
    if (!flags.id) {
      console.log(JSON.stringify(listSkills(proj.id), null, 2));
      return;
    }
    const tbl = flags.table ? resolveTableByNameOrId(proj.id, flags.table) : undefined;
    const out = await runSkill(proj.id, String(flags.id), {
      tableId: tbl?.id,
      groupField: flags.group ? String(flags.group) : undefined,
      responseField: flags.response ? String(flags.response) : undefined,
      analysisId: flags.analysis ? String(flags.analysis) : undefined,
      mode: flags.mode ? String(flags.mode) : undefined,
      language: flags.lang ? String(flags.lang) : undefined,
      palette: typeof flags.palette === 'string' ? flags.palette : undefined,
      customColors: typeof flags.colors === 'string' ? flags.colors.split(',').map(s => s.trim()).filter(Boolean) : undefined,
      title: typeof flags.title === 'string' ? flags.title : undefined,
      xLabel: typeof flags['x-label'] === 'string' ? flags['x-label'] : undefined,
      yLabel: typeof flags['y-label'] === 'string' ? flags['y-label'] : undefined,
      unit: typeof flags.unit === 'string' ? flags.unit : undefined,
      showAxes: flags['no-axes'] === true ? false : undefined,
      showXAxis: flags['hide-x'] === true ? false : undefined,
      showYAxis: flags['hide-y'] === true ? false : undefined,
      showGrid: flags['no-grid'] === true ? false : undefined,
      showPoints: flags['no-points'] === true ? false : undefined,
      aspectPreset: typeof flags.aspect === 'string' ? flags.aspect : undefined
    }, 'ai');
    console.log(JSON.stringify(out, null, 2));
    return;
  }

  console.log(`ClinSaber 六库联通命令行工具 (clinsaber-cli.mjs)
用法:
  .\\.runtime\\node\\node.exe scripts/clinsaber-cli.mjs projects
  .\\.runtime\\node\\node.exe scripts/clinsaber-cli.mjs sixlib --project "西南MSI-H"
  .\\.runtime\\node\\node.exe scripts/clinsaber-cli.mjs ingest --project "项目名" --file path/to/data.xlsx
  .\\.runtime\\node\\node.exe scripts/clinsaber-cli.mjs clean --project "西南MSI-H" --table "西南MSI-H"
  .\\.runtime\\node\\node.exe scripts/clinsaber-cli.mjs stats --project "西南MSI-H" --type table1_sci --group "能否入组IDH突变DMMR队列"
  .\\.runtime\\node\\node.exe scripts/clinsaber-cli.mjs scistat --project "西南MSI-H" --mode audit
  .\\.runtime\\node\\node.exe scripts/clinsaber-cli.mjs plugin --project "西南MSI-H" --id plugin:data-scistat-hub
  .\\.runtime\\node\\node.exe scripts/clinsaber-cli.mjs skill --project "西南MSI-H" --id builtin:six-library-closed-loop
`);
}

main().catch(err => {
  console.error('clinsaber-cli error:', err.message);
  process.exit(1);
});
