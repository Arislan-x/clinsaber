import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import Papa from 'papaparse';
import { dataDir } from './store.mjs';
import { projectDataset, sourceDataset, sensitiveNamePattern } from './projects.mjs';
import { assertKnownPatientUnits, auditPatientUnits, cleanAndAuditDataset, precipitateDataset } from './pipeline.mjs';
import { sanitizedEnv } from './r-audit.mjs';

function resolveSciStatPaths() {
  const home = os.homedir();
  const pythonExe = process.env.SCISTAT_PYTHON || path.join(home, '.agents', 'venvs', 'sci-skills', 'Scripts', 'python.exe');
  const skillDir = process.env.SCISTAT_SKILL_DIR || path.join(home, '.agents', 'skills', 'scientific-statistics');
  const scriptPath = path.join(skillDir, 'scripts', 'scistat.py');
  return {
    available: existsSync(pythonExe) && existsSync(scriptPath),
    pythonExe,
    skillDir,
    scriptPath
  };
}

export function sciStatStatus() {
  const info = resolveSciStatPaths();
  return { available: info.available, engine: info.available ? 'python-scistat-v0.2' : 'builtin-r-fallback' };
}

function execSciStat(args, cwd) {
  const { available, pythonExe, skillDir, scriptPath } = resolveSciStatPaths();
  if (!available) throw new Error('本地 Python SciStat 虚拟环境未就绪。');
  return new Promise((resolve, reject) => {
    const env = sanitizedEnv({
      PYTHONIOENCODING: 'utf-8',
      PYTHONPATH: [path.join(skillDir, 'src'), skillDir, process.env.PYTHONPATH || ''].filter(Boolean).join(path.delimiter)
    });
    const child = spawn(pythonExe, [scriptPath, ...args], { cwd, windowsHide: true, env });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('SciStat 执行超时（60s）。')); }, 60000);
    child.stdout.on('data', b => { stdout += b.toString(); });
    child.stderr.on('data', b => { stderr += b.toString(); });
    child.on('error', e => { clearTimeout(timer); reject(e); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) reject(new Error(`SciStat 返回码 ${code}: ${(stderr || stdout).slice(-800)}`));
      else resolve({ stdout, stderr });
    });
  });
}

/**
 * Runs deterministic Scientific Statistics (`inspect` + `hierarchy` + optional `compare` / `correlate` / `batch-check`)
 * via the installed `scientific-statistics` Python engine (falling back seamlessly to `cleanAndAuditDataset` if unavailable),
 * and proactively precipitates intermediate diagnostic/cleaned datasets into ClinSaber's Data Library.
 */
export async function runSciStatAudit(projectId, {
  sourceId,
  tableId,
  command = 'audit',
  responseField,
  groupField,
  xField,
  yField,
  batchField,
  unitField,
  method,
  persistIntermediate = true,
  actor = 'ai'
} = {}) {
  // Always run ClinSaber's clinical data cleaner & experimental-unit precipitation first!
  const cleanReport = await cleanAndAuditDataset(projectId, {
    sourceId,
    tableId,
    patientKeyField: unitField,
    persistIntermediate,
    actor
  });

  const dataset = sourceId ? await sourceDataset(sourceId) : await projectDataset(projectId, tableId);
  if (['compare', 'correlate'].includes(command)) {
    const audit = auditPatientUnits(dataset, cleanReport.experimentalUnit.unitField);
    assertKnownPatientUnits(dataset, audit);
    if (audit.hasRepeatedUnits) throw new Error('检测到重复患者单元。请用独立患者级聚合表运行 SciStat 推断分析。');
  }
  const workDir = path.join(dataDir, 'scistat-runs', randomUUID());
  mkdirSync(workDir, { recursive: true });
  const csvPath = path.join(workDir, 'input.csv');
  // Pandas treats both Boolean cells and all-Boolean text columns as NumPy bools.
  const booleanFields = new Set(dataset.fields.filter(field => {
    const values = dataset.rows.map(row => row[field.name]).filter(value => value != null && value !== '');
    return values.length && values.every(value => typeof value === 'boolean' || /^(true|false)$/i.test(String(value)));
  }).map(field => field.name));
  const scientificRows = dataset.rows.map(row => Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key, booleanFields.has(key) && value != null && value !== '' ? Number(String(value).toLowerCase() === 'true') : value
    ])
  ));
  writeFileSync(csvPath, Papa.unparse(scientificRows), 'utf8');

  const { available } = resolveSciStatPaths();
  const pythonResults = {};

  if (available) {
    try {
      const inspectJsonPath = path.join(workDir, 'inspection.json');
      await execSciStat(['inspect', csvPath, '--output', inspectJsonPath], workDir);
      if (existsSync(inspectJsonPath)) pythonResults.inspect = JSON.parse(readFileSync(inspectJsonPath, 'utf8'));
    } catch (e) {
      pythonResults.inspectError = e.message;
    }

    try {
      const hierarchyJsonPath = path.join(workDir, 'hierarchy.json');
      const hArgs = ['hierarchy', csvPath, '--output', hierarchyJsonPath];
      const detectedUnit = unitField || cleanReport.experimentalUnit.unitField;
      if (detectedUnit && dataset.fields.some(f => f.name === detectedUnit)) {
        hArgs.push('--sample-column', detectedUnit, '--experimental-unit-column', detectedUnit);
      }
      await execSciStat(hArgs, workDir);
      if (existsSync(hierarchyJsonPath)) pythonResults.hierarchy = JSON.parse(readFileSync(hierarchyJsonPath, 'utf8'));
    } catch (e) {
      pythonResults.hierarchyError = e.message;
    }

    if (command === 'compare' && responseField && groupField) {
      try {
        const cmpPath = path.join(workDir, 'compare.json');
        const cArgs = ['compare', csvPath, '--response', responseField, '--group', groupField, '--output', cmpPath];
        cArgs.push('--method', method || 'welch');
        const { stdout } = await execSciStat(cArgs, workDir);
        pythonResults.compare = existsSync(cmpPath) ? JSON.parse(readFileSync(cmpPath, 'utf8')) : JSON.parse(stdout);
      } catch (e) {
        pythonResults.compareError = e.message;
      }
    } else if (command === 'correlate' && xField && yField) {
      try {
        const corPath = path.join(workDir, 'correlate.json');
        const cArgs = ['correlate', csvPath, '--x', xField, '--y', yField, '--output', corPath];
        if (method) cArgs.push('--method', method);
        const { stdout } = await execSciStat(cArgs, workDir);
        pythonResults.correlate = existsSync(corPath) ? JSON.parse(readFileSync(corPath, 'utf8')) : JSON.parse(stdout);
      } catch (e) {
        pythonResults.correlateError = e.message;
      }
    } else if (command === 'batch-check' && groupField && batchField) {
      try {
        const bArgs = ['batch-check', csvPath, '--factor', groupField, '--nuisance', batchField];
        const { stdout } = await execSciStat(bArgs, workDir);
        pythonResults.batchCheck = JSON.parse(stdout);
      } catch (e) {
        pythonResults.batchCheckError = e.message;
      }
    }
  }

  // Precipitate a structured Data Quality & Missingness Audit Summary table into `data` (stage: 'derived')
  let qualityTable = null;
  if (persistIntermediate && projectId && cleanReport.fieldQuality?.length) {
    const qRows = cleanReport.fieldQuality.map(fq => ({
      字段名: fq.field,
      字段类型: fq.type,
      有效非空记录数: fq.nonMissingCount,
      缺失记录数: fq.missingCount,
      缺失率_pct: fq.missingPct,
      可提取数值记录数: fq.extractableNumericCount,
      质控建议: fq.missingPct >= 40 ? '高缺失预警（建模慎用或标明缺失机制）' : fq.extractableNumericCount > 0 ? '已自动提取数值至清洗中间表' : '完备可用'
    }));
    const qRes = await precipitateDataset({
      projectId,
      name: `${cleanReport.tableName} · 字段质量与缺失率审计表`,
      stage: 'derived',
      fields: Object.keys(qRows[0]),
      rows: qRows,
      parentSourceId: cleanReport.sourceId,
      originArea: 'tools',
      originKind: 'scistat',
      originId: 'plugin:data-scistat-hub',
      originName: 'SciStat 严谨统计核验引擎',
      transform: 'field_quality_audit',
      actor,
      gitMessage: `沉淀字段缺失率与数据质量审计表（${qRows.length} 个字段）`
    });
    qualityTable = {
      sourceId: qRes.source.id,
      projectTableId: qRes.projectTable?.id || null,
      name: qRes.source.name,
      rowCount: qRes.rowCount
    };
  }

  const protectedData = dataset.privacyMode === 'schema_only';
  const safeExperimentalUnit = protectedData && cleanReport.experimentalUnit
    ? (() => {
        const { repeatedUnits, unitIds, rowIds, ...countsOnly } = cleanReport.experimentalUnit;
        return countsOnly;
      })()
    : cleanReport.experimentalUnit;
  const diagnostics = protectedData ? {
    ...(pythonResults.inspect && { inspect: { status: 'completed' } }),
    ...(pythonResults.hierarchy && { hierarchy: { status: 'completed' } }),
    ...(pythonResults.compare && !sensitiveNamePattern.test(groupField || '') && { compare: pythonResults.compare }),
    ...(pythonResults.correlate && ![xField, yField].some(field => sensitiveNamePattern.test(field || '')) && { correlate: pythonResults.correlate }),
    ...Object.fromEntries(Object.keys(pythonResults).filter(key => key.endsWith('Error')).map(key => [key, '本地 SciStat 诊断失败，详细信息仅可在本机检查。']))
  } : pythonResults;
  return {
    sourceId: dataset.sourceId,
    ...(protectedData ? { privacyProtected: true } : {}),
    engine: available ? 'python-scistat-v0.2 + clinsaber-r' : 'clinsaber-builtin-auditor',
    experimentalUnit: safeExperimentalUnit,
    extractedNumericColumns: cleanReport.extractedNumericColumns,
    precipitatedTables: [
      ...cleanReport.precipitatedTables,
      ...(qualityTable ? [{ role: 'field_quality_audit', ...qualityTable }] : [])
    ],
    pythonDiagnostics: diagnostics
  };
}
