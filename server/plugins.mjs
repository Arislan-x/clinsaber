import { randomUUID } from 'node:crypto';
import { get, list, put, remove } from './store.mjs';
import {
  projectOf, projectAssets, projectDataset, resolveTable, linkPaper, createBookmark
} from './projects.mjs';
import { runAnalysis } from './analysis.mjs';
import { addPaper, appendAnalysis } from './domain.mjs';
import { extractFileText } from './checkpoints.mjs';
import { verifyProjectTable } from './verifier.mjs';
import { searchClinicalTrials, clipPageToDocument } from './browser.mjs';
import { extractTablesFromTiptapDoc, markdownToTiptapDoc } from './markdown.mjs';
import { precipitateDataset, materializeAnalysisTable } from './pipeline.mjs';
import { runSciStatAudit, sciStatStatus } from './scistat-bridge.mjs';
import { commitAssetVersion } from './vcs.mjs';
import { assertRSourceSafe } from './r-audit.mjs';

export const builtinPlugins = [
  {
    id: 'plugin:data-scistat-hub',
    name: 'SciStat 实验单元审计与清洗统计插件',
    version: '1.0.0',
    builtin: true,
    inputs: ['data', 'tools'],
    outputs: ['data', 'analysis', 'document'],
    description: '连接【数据库 ↔ 工具库 ↔ 统计分析 ↔ 文稿库】：自动识别样本行与独立患者单元（消除伪重复）、从临床自由文本提取定量指标，主动沉淀「清洗标准化中间表」「独立患者级聚合表」与「字段质量审计表」，并运行全分层 SCI 三线表与效应量检验。'
  },
  {
    id: 'plugin:evidence-verifier-sync',
    name: '显式文献证据核验落库插件 (NeuroEviPath)',
    version: '1.0.0',
    builtin: true,
    inputs: ['literature', 'data', 'tools'],
    outputs: ['data', 'document'],
    description: '连接【文献库 ↔ 工具库 ↔ 数据库 ↔ 文稿库】：对照文献库显式医学主张（WHO CNS5 / cIMPACT-NOW / dMMR-POLE 超突变 / 甲基化质控）逐例扫描项目队列，将病例级裁定状态主动沉淀为「显式证据核验中间表」并生成带引证的核验文稿。'
  },
  {
    id: 'plugin:ctgov-cohort-bridge',
    name: 'ClinicalTrials.gov 试验检索与入组桥接插件',
    version: '1.0.0',
    builtin: true,
    inputs: ['browser', 'data'],
    outputs: ['browser', 'data', 'literature', 'document'],
    description: '连接【浏览器 ↔ 数据库 ↔ 文献库 ↔ 文稿库】：实时检索 ClinicalTrials.gov 临床试验（如 IDH/dMMR 或 POLE 超突变免疫治疗队列），自动将试验注册表沉淀入数据库、收藏至研究浏览器、登记方案文献并生成试验匹配摘要文稿。'
  },
  {
    id: 'plugin:document-asset-harvester',
    name: '文稿与附件表格/DOI 反向收割插件',
    version: '1.0.0',
    builtin: true,
    inputs: ['document'],
    outputs: ['data', 'literature'],
    description: '连接【文稿库 ↔ 数据库 ↔ 文献库】：扫描当前项目所有研究文稿与上传附件（DOCX/MD/TXT）中的结构化表格及学术 DOI，一键反向沉淀为持久化数据库表并归档参考文献。'
  }
];

export function listPlugins(projectId) {
  const custom = [...list('clinsaber_plugin'), ...list('medagi_plugin')]
    .filter((p, idx, arr) => !p.deletedAt && (!p.projectId || p.projectId === projectId) && arr.findIndex(x => x.id === p.id) === idx);
  return [...builtinPlugins, ...custom].map(p => ({
    ...p,
    runtimeStatus: p.id === 'plugin:data-scistat-hub' ? sciStatStatus().engine : 'ready'
  }));
}

export function registerPlugin(projectId, input, actor = 'human') {
  projectOf(projectId);
  const name = String(input.name || '').trim().slice(0, 100);
  if (!name) throw new Error('请输入插件名称。');
  const validAreas = new Set(['data', 'literature', 'analysis', 'document', 'browser', 'tools']);
  const inputs = (Array.isArray(input.inputs) ? input.inputs : ['data']).filter(a => validAreas.has(a));
  const outputs = (Array.isArray(input.outputs) ? input.outputs : ['data', 'analysis']).filter(a => validAreas.has(a));
  const rCode = String(input.rCode || '').slice(0, 25000);
  if (rCode.trim()) assertRSourceSafe(rCode, '注册自定义插件的 R 脚本');
  return put('clinsaber_plugin', input.id || `custom:${randomUUID()}`, {
    projectId: input.global ? null : projectId,
    name,
    version: String(input.version || '0.1.0').slice(0, 24),
    builtin: false,
    inputs: inputs.length ? inputs : ['data'],
    outputs: outputs.length ? outputs : ['data'],
    description: String(input.description || '自定义跨库数据处理与统计插件').slice(0, 500),
    rCode,
    persistSummary: input.persistSummary !== false
  }, { actor, summary: `注册跨六库插件：${name}`, projectId });
}

export function removePlugin(projectId, pluginId, actor = 'human') {
  if (String(pluginId).startsWith('plugin:')) throw new Error('系统内置核心跨库插件不可删除。');
  const kind = get('clinsaber_plugin', pluginId) ? 'clinsaber_plugin' : 'medagi_plugin';
  const existing = get(kind, pluginId);
  if (!existing || (existing.projectId && existing.projectId !== projectId)) throw new Error('找不到该自定义插件。');
  remove(kind, pluginId, actor, projectId);
  return { ok: true };
}

export async function runPlugin(projectId, pluginId, params = {}, actor = 'human') {
  const project = projectOf(projectId);

  if (pluginId === 'plugin:data-scistat-hub') {
    const table = resolveTable(projectId, params.tableId);
    const auditRes = await runSciStatAudit(projectId, {
      tableId: table.id,
      unitField: params.unitField,
      groupField: params.groupField,
      responseField: params.responseField,
      persistIntermediate: true,
      actor
    });

    // Prefer running inferential Table 1 on the deduplicated patient-level table if pseudo-replication was detected!
    const patientTbl = auditRes.precipitatedTables.find(t => t.role === 'patient_deduplicated');
    const cleanTbl = auditRes.precipitatedTables.find(t => t.role === 'specimen_cleaned');
    const targetTableId = patientTbl?.projectTableId || cleanTbl?.projectTableId || table.id;

    const createdAnalyses = [];
    const t1 = await runAnalysis({
      projectId,
      tableId: targetTableId,
      type: 'table1_sci',
      groupField: params.groupField,
      name: `${table.name} · 独立单元校准 SCI 三线表`,
      autoSync: true
    }, actor);
    createdAnalyses.push(t1);
    await materializeAnalysisTable(projectId, t1.id, { which: 'summary', actor });

    try {
      const ht = await runAnalysis({
        projectId,
        tableId: targetTableId,
        type: 'hypothesis_test',
        groupField: params.groupField,
        fieldX: params.responseField,
        name: `${table.name} · 组间效应量与置信区间检验`,
        autoSync: true
      }, actor);
      createdAnalyses.push(ht);
    } catch { /* Non-fatal if cohort has no continuous numeric variable */ }

    const mdReport = [
      `# 严谨统计与中间数据沉淀报告 · ${table.name}`,
      `**1. 实验单元与独立性审查（Experimental Unit Audit）**：${auditRes.experimentalUnit.pseudoReplicationWarning}`,
      `- 原始表格总记录数：${auditRes.experimentalUnit.totalRows} 条 ｜ 识别独立单元列：\`${auditRes.experimentalUnit.unitField || 'id'}\`（共 ${auditRes.experimentalUnit.uniqueUnits} 个独立患者单元）。`,
      `- 自动提取定量特征列：${auditRes.extractedNumericColumns.length ? auditRes.extractedNumericColumns.map(c => `${c.field} → ${c.derivedField} (${c.parsedCount}例)`).join('；') : '原表已完成结构化数值编码'}。`,
      `**2. 已主动沉淀的中间与派生数据资产**：`,
      ...auditRes.precipitatedTables.map(t => `- **${t.name}**（${t.rowCount} 行，Git 已提交版本快照）`)
    ].join('\n\n');

    let doc = put('document', randomUUID(), {
      projectId,
      title: `统计审计与沉淀报告 · ${table.name}`,
      folderId: null,
      content: markdownToTiptapDoc(mdReport),
      analysisIds: [],
      analysisLinks: {},
      citationIds: []
    }, { actor, summary: `插件生成统计审计文稿：${table.name}`, projectId });

    for (const a of createdAnalyses) {
      doc = appendAnalysis(doc.id, a.id, actor);
    }
    await commitAssetVersion('document', doc.id, { projectId, actor, message: `SciStat 插件生成统计审计与沉淀报告` });

    return {
      pluginId,
      summary: `已完成「${table.name}」实验单元核查、自动沉淀 ${auditRes.precipitatedTables.length + 1} 张中间/统计表，并生成 ${createdAnalyses.length} 项严谨统计快照与可追溯报告文稿。`,
      experimentalUnit: auditRes.experimentalUnit,
      precipitatedTables: auditRes.precipitatedTables,
      analysisIds: createdAnalyses.map(a => a.id),
      documentId: doc.id
    };
  }

  if (pluginId === 'plugin:evidence-verifier-sync') {
    const table = resolveTable(projectId, params.tableId);
    const dataset = await projectDataset(projectId, table.id);
    const packId = params.packId || 'auto';
    const report = await verifyProjectTable(projectId, { tableId: table.id, limit: 5000, packId });
    const caseMap = new Map();
    for (const r of dataset.rows) {
      const fullCheck = (await verifyProjectTable(projectId, { tableId: table.id, rowId: r.id, packId })).cases[0];
      if (fullCheck) caseMap.set(r.id, fullCheck);
    }

    const verdictLabels = {
      VERIFIED_CONSISTENT: '一致 (SUPPORTED)',
      CONFLICT_REQUIRES_REVIEW: '证据冲突待复核 (CONFLICT)',
      QC_BORDERLINE: '灰区质控预警 (BORDERLINE)',
      INCOMPLETE_EVIDENCE: '关键检测待补齐 (INCOMPLETE)'
    };

    const firstKeyFields = dataset.fields.slice(0, 4).map(f => f.name);
    const verifiedRows = dataset.rows.map(r => {
      const c = caseMap.get(r.id);
      const base = Object.fromEntries(firstKeyFields.map(k => [k, r[k] ?? null]));
      const nonOk = (c?.checks || []).filter(x => x.state !== 'SUPPORTED');
      return {
        ...base,
        核验总体裁定: verdictLabels[c?.overall] || c?.overall || '未核验',
        冲突项数: (c?.checks || []).filter(x => x.state === 'CONFLICTING_EVIDENCE').length,
        灰区质控项数: (c?.checks || []).filter(x => x.state === 'INDETERMINATE_QC').length,
        待补测项数: (c?.checks || []).filter(x => x.state === 'UNKNOWN_NOT_TESTED').length,
        问题域与判读依据: nonOk.length
          ? nonOk.map(x => `[${x.domain}] ${x.detail}`).join('；')
          : '全部受检条目符合显式医学证据判据',
        引证文献标题: Array.from(new Set((c?.checks || []).map(x => x.citation?.paperTitle).filter(Boolean))).join(' | ')
      };
    });

    const precip = await precipitateDataset({
      projectId,
      name: `${table.name} · 显式证据核验中间表`,
      stage: 'intermediate',
      fields: Object.keys(verifiedRows[0] || {}),
      rows: verifiedRows,
      parentSourceId: dataset.sourceId,
      privacyMode: dataset.privacyMode,
      originRevision: { dataVersion: dataset.version, projection: dataset.projectionKey },
      originArea: 'tools',
      originKind: 'verifier',
      originId: table.id,
      originName: '显式证据核验器',
      transform: 'neuro_evipath_row_verification',
      actor,
      gitMessage: `沉淀「${table.name}」显式医学证据逐例核验中间表（N=${verifiedRows.length}）`
    });

    const citedPaperIds = Array.from(new Set(
      [...caseMap.values()].flatMap(c => c.checks.map(chk => chk.citation?.paperId)).filter(pid => pid && get('literature', pid))
    ));
    for (const pid of citedPaperIds) linkPaper(projectId, { paperId: pid });

    const md = [
      `# 显式医学证据核验落库报告 · ${table.name}`,
      `共逐例核验 **${verifiedRows.length}** 条记录，结果已同步沉淀至数据库中间表 **「${precip.source.name}」**。`,
      `- 证据完全一致：${report.summary.consistent} 条 ｜ 诊断/分级冲突：${report.summary.conflicts} 条 ｜ 灰区质控预警：${report.summary.borderlineQc} 条 ｜ 待补测分子/随访项：${report.summary.incomplete} 条。`
    ].join('\n\n');

    const doc = put('document', randomUUID(), {
      projectId,
      title: `证据核验与落库报告 · ${table.name}`,
      folderId: null,
      content: markdownToTiptapDoc(md),
      analysisIds: [],
      analysisLinks: {},
      citationIds: citedPaperIds
    }, { actor, summary: `显式证据核验落库插件完成（N=${verifiedRows.length}）`, projectId });
    await commitAssetVersion('document', doc.id, { projectId, actor, message: `生成显式证据核验文稿并关联引文` });

    return {
      pluginId,
      summary: `已完成 ${verifiedRows.length} 条记录显式证据核验，主动沉淀中间表「${precip.source.name}」，关联 ${citedPaperIds.length} 篇核心文献并生成报告文稿。`,
      precipitatedTable: { sourceId: precip.source.id, projectTableId: precip.projectTable?.id, name: precip.source.name },
      documentId: doc.id,
      verificationSummary: report.summary
    };
  }

  if (pluginId === 'plugin:ctgov-cohort-bridge') {
    const defaultQuery = params.query || (project.name.includes('MSI') ? 'hypermutated dMMR POLE glioma immunotherapy' : 'IDH mutant diffuse glioma targeted therapy');
    const ct = await searchClinicalTrials(defaultQuery, 8);
    if (ct.offline || !ct.studies?.length) {
      return {
        pluginId,
        ok: false,
        offline: Boolean(ct.offline),
        error: ct.error || ct.networkNotice || 'ClinicalTrials.gov 未返回匹配试验',
        summary: ct.offline
          ? `ClinicalTrials.gov 当前离线或不可达（${ct.error || ct.networkNotice || '网络不可用'}），未向数据库或文稿库写入任何记录。`
          : `ClinicalTrials.gov 未检索到匹配「${ct.query}」的临床试验，未落库任何记录。`,
        precipitatedTable: null,
        documentId: null,
        studyCount: 0
      };
    }
    const trialRows = ct.studies.map(s => ({
      NCT编号: s.nctId,
      试验名称: s.title,
      状态: s.status,
      分期: s.phase,
      计划入组人数: s.enrollment ?? null,
      目标疾病: s.conditions,
      干预药物方案: s.interventions,
      最低年龄: s.minAge,
      入排核心标准摘要: s.eligibilitySnippet,
      注册链接: s.url
    }));

    const precip = await precipitateDataset({
      projectId,
      name: `${project.name} · 匹配临床试验注册表`,
      stage: 'intermediate',
      fields: Object.keys(trialRows[0]),
      rows: trialRows,
      originArea: 'browser',
      originKind: 'clinical_trials',
      originId: ct.query,
      originName: 'ClinicalTrials.gov',
      transform: 'ctgov_study_harvest',
      actor,
      gitMessage: `由研究浏览器检索并沉淀 ${trialRows.length} 项匹配临床试验`
    });

    const bmUrl = `https://clinicaltrials.gov/search?term=${encodeURIComponent(ct.query)}`;
    createBookmark(projectId, { name: `ClinicalTrials: ${ct.query.slice(0, 36)}`, url: bmUrl });

    if (ct.studies[0]) {
      const top = ct.studies[0];
      const paper = addPaper({
        title: `[Clinical Trial ${top.nctId}] ${top.title}`,
        authors: 'ClinicalTrials.gov Study Investigators',
        year: new Date().getFullYear(),
        journal: `ClinicalTrials.gov (${top.phase})`,
        url: top.url,
        status: 'included',
        evidenceTier: 'exploratory',
        tags: `临床试验,${top.nctId},队列匹配`,
        notes: `干预方案：${top.interventions}。入排摘要：${top.eligibilitySnippet}`,
        claims: [{
          statement: `${top.nctId}（${top.phase}）招募条件：${top.eligibilitySnippet.slice(0, 240)}`,
          status: 'exploratory',
          polarity: 'conditional',
          domain: '临床试验入组',
          condition: top.conditions.slice(0, 120)
        }]
      }, actor);
      linkPaper(projectId, { paperId: paper.id });
    }

    const doc = clipPageToDocument(projectId, {
      title: `临床试验匹配简报（${ct.query}）`,
      url: bmUrl,
      summary: `共检索并沉淀 ${trialRows.length} 项临床试验至项目数据库表「${precip.source.name}」。`,
      excerpts: ct.studies.map(s => `${s.nctId} (${s.phase}, ${s.status}): ${s.title} — ${s.interventions}`)
    }, actor);
    await commitAssetVersion('document', doc.id, { projectId, actor, message: `保存临床试验匹配简报文稿` });

    return {
      pluginId,
      summary: `已跨四库联通完成临床试验检索：沉淀「${precip.source.name}」（${trialRows.length} 项试验）至数据库、收藏检索页至浏览器、归档代表性试验主张至文献库并生成简报文稿。`,
      precipitatedTable: { sourceId: precip.source.id, projectTableId: precip.projectTable?.id, name: precip.source.name },
      documentId: doc.id,
      studyCount: trialRows.length
    };
  }

  if (pluginId === 'plugin:document-asset-harvester') {
    const docs = projectAssets('document', projectId);
    const files = projectAssets('document_file', projectId);
    const harvestedTables = [];
    const discoveredDois = new Set();

    for (const d of docs) {
      const extracted = extractTablesFromTiptapDoc(d.content);
      const rawJson = JSON.stringify(d.content || {});
      for (const m of rawJson.matchAll(/\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/gi)) {
        discoveredDois.add(m[0].replace(/[.,;>)"'\\]+$/, ''));
      }
      for (let i = 0; i < extracted.length; i++) {
        const tbl = extracted[i];
        if (!tbl.rows?.length) continue;
        const pRes = await precipitateDataset({
          projectId,
          name: `${d.title} · 提取表${extracted.length > 1 ? i + 1 : ''}`,
          stage: 'intermediate',
          fields: tbl.fields,
          rows: tbl.rows,
          originArea: 'document',
          originKind: 'document',
          originId: d.id,
          originName: d.title,
          transform: 'extract_tiptap_table',
          actor
        });
        harvestedTables.push({ name: pRes.source.name, rowCount: pRes.rowCount, projectTableId: pRes.projectTable?.id });
      }
    }

    for (const f of files) {
      try {
        const txtObj = await extractFileText(projectId, f.id);
        const text = txtObj.text || '';
        for (const m of text.matchAll(/\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/gi)) {
          discoveredDois.add(m[0].replace(/[.,;>)"']+$/, ''));
        }
        const ast = markdownToTiptapDoc(text);
        const tablesInFile = extractTablesFromTiptapDoc(ast);
        for (let i = 0; i < tablesInFile.length; i++) {
          const tbl = tablesInFile[i];
          if (!tbl.rows?.length) continue;
          const pRes = await precipitateDataset({
            projectId,
            name: `${f.title} · 附件提取表${tablesInFile.length > 1 ? i + 1 : ''}`,
            stage: 'intermediate',
            projectScoped: true,
            fields: tbl.fields,
            rows: tbl.rows,
            originArea: 'document',
            originKind: 'file',
            originId: f.id,
            originName: f.title,
            transform: 'extract_file_table',
            actor
          });
          harvestedTables.push({ name: pRes.source.name, rowCount: pRes.rowCount, projectTableId: pRes.projectTable?.id });
        }
      } catch { /* ignore unreadable binary formats */ }
    }

    const linkedPapers = [];
    for (const doi of [...discoveredDois].slice(0, 10)) {
      const p = addPaper({
        title: `文稿识别引证文献 (DOI: ${doi})`,
        authors: '待 PubMed 补全元数据',
        year: new Date().getFullYear(),
        journal: 'DOI Harvested',
        doi,
        url: `https://doi.org/${doi}`,
        status: 'included'
      }, actor);
      linkPaper(projectId, { paperId: p.id });
      linkedPapers.push(p.id);
    }

    return {
      pluginId,
      summary: `已扫描 ${docs.length} 篇文稿与 ${files.length} 份附件：反向沉淀 ${harvestedTables.length} 张结构化表格至数据库，归档 ${linkedPapers.length} 篇 DOI 文献至文献库。`,
      harvestedTables,
      linkedPaperCount: linkedPapers.length
    };
  }

  // Custom registered plugin execution
  const custom = get('clinsaber_plugin', pluginId) || get('medagi_plugin', pluginId);
  if (!custom || custom.deletedAt) throw new Error('找不到指定的跨库插件。');
  const table = resolveTable(projectId, params.tableId);
  if (custom.rCode) {
    assertRSourceSafe(custom.rCode, `自定义插件「${custom.name}」的 R 脚本`);
    const analysis = await runAnalysis({
      projectId,
      tableId: table.id,
      type: 'custom',
      name: `${custom.name} · 插件分析`,
      code: custom.rCode,
      autoSync: true
    }, actor);
    let mat = null;
    if (custom.persistSummary) {
      try { mat = await materializeAnalysisTable(projectId, analysis.id, { which: 'summary', actor }); } catch { }
    }
    return {
      pluginId,
      summary: `已执行自定义插件「${custom.name}」（N=${analysis.n}）${mat ? `，并沉淀结果表「${mat.source.name}」` : ''}。`,
      analysisIds: [analysis.id],
      precipitatedTable: mat ? { sourceId: mat.source.id, projectTableId: mat.projectTable?.id, name: mat.source.name } : null
    };
  }
  return { pluginId, summary: `插件「${custom.name}」已就绪。` };
}

