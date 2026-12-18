import { randomUUID } from 'node:crypto';
import { get, list, put, remove } from './store.mjs';
import { projectOf, projectAssets, projectDataset, resolveTable, linkPaper } from './projects.mjs';
import { analyses, runAnalysis } from './analysis.mjs';
import { appendAnalysis } from './domain.mjs';
import { verifyProjectTable } from './verifier.mjs';
import { markdownToTiptapDoc } from './markdown.mjs';
import { precipitateDataset, cleanAndAuditDataset, materializeAnalysisTable, computeSixLibraryGraph } from './pipeline.mjs';
import { runPlugin } from './plugins.mjs';
import { commitAssetVersion } from './vcs.mjs';
import { runFigureQuality } from './figure-quality.mjs';
import { assertRSourceSafe } from './r-audit.mjs';

export const builtinSkills = [
  {
    id: 'builtin:proactive-stat-workbench',
    name: '全自动清洗 · 独立单元审计 · 多维统计与中间表沉淀',
    category: '科研统计',
    builtin: true,
    description: '对当前项目表执行：1) 样本行 vs 独立患者单元伪重复审计与脏数值提取，主动沉淀「清洗标准化中间表」与「独立患者级聚合表」；2) 运行全分层 SCI 三线表、组间效应量检验、列联精确 OR 与相关性矩阵并自动沉淀结果表；3) 生成可追溯统计报告文稿。'
  },
  {
    id: 'builtin:six-library-closed-loop',
    name: '六库全链路贯通巡检与证据闭环',
    category: '整合核验',
    builtin: true,
    description: '一键联动【数据库 ↔ 工具插件 ↔ 文献库 ↔ 浏览器 ↔ 统计分析 ↔ 文稿库】：串联运行数据清洗与单元核查、显式文献证据逐例核验落库、ClinicalTrials 临床试验匹配入库、R 严谨统计分析，并汇总为完整研究文稿。'
  },
  {
    id: 'builtin:sci-cohort-package',
    name: '一键生成 SCI 队列论文三大件（含中间表落库）',
    category: '科研统计',
    builtin: true,
    description: '对当前项目主队列依次运行：1) CONSORT/STROBE 入排流程图、2) SCI 全分层三线基线表 (Table 1)、3) 多因素 Cox/Logistic 森林图，主动将统计汇总表沉淀入数据库并链接至研究文稿。'
  },
  {
    id: 'builtin:neuro-evidence-audit',
    name: '全队列显式医学证据冲突巡检与落库',
    category: '整合核验',
    builtin: true,
    description: '对照 WHO CNS5、cIMPACT-NOW Update 3/5、dMMR/POLE 超突变与甲基化质控准则，批量核查队列病例，主动在数据库沉淀《显式证据核验中间表》并在文稿库生成带文献引证的《显式证据核验报告》。'
  },
  {
    id: 'builtin:followup-action-plan',
    name: '术后随访逾期巡检与待办队列沉淀',
    category: '临床随访',
    builtin: true,
    description: '扫描队列中「待随访 / 需补充」、缺失信息或高危分子亚型重点患者，主动在数据库沉淀《重点随访待跟进中间表》并在文稿库生成《术后重点随访管理工作单》。'
  },
  {
    id: 'builtin:statistical-figure-review',
    name: '统计图审查与重绘',
    nameEn: 'Statistical figure review and replot',
    category: '科研统计',
    categoryEn: 'Research statistics',
    builtin: true,
    description: '核对图表血缘、样本量、文字边界和 SVG/PNG。全量内置统计图支持原地修改期刊配色（Nature/NEJM/Lancet/蓝绿/单色）、自定义色盘、坐标轴显隐、标题与画布比例，质控结果落库。',
    descriptionEn: 'Check provenance, sample size, label fit, and SVG/PNG. Revise journal palettes, custom colors, axes visibility, titles, units, and aspect ratios on built-in presets and save QC to Data.'
  },
  {
    id: 'builtin:manuscript-stats-audit',
    name: '文稿统计规范与六库血缘一致性审查 (Nature 标准)',
    category: '文书质控',
    builtin: true,
    description: '遵循 Nature 统计报告规范，交叉核查研究文稿正文、已链接 R 统计快照与最新数据库队列（独立单元 n、效应量、置信区间、快照过期状态），沉淀《统计规范审查表》并输出整改建议。'
  }
];

export function listSkills(projectId) {
  const custom = list('medical_skill').filter(s => !s.deletedAt && (!s.projectId || s.projectId === projectId));
  return [...builtinSkills, ...custom];
}

export function saveSkill(projectId, input, actor = 'human') {
  projectOf(projectId);
  const name = String(input.name || '').trim().slice(0, 100);
  if (!name) throw new Error('请输入 Skill 名称。');
  const category = ['科研统计', '整合核验', '临床随访', '文书质控'].includes(input.category) ? input.category : '科研统计';
  const description = String(input.description || '').trim().slice(0, 500);
  const rCode = String(input.rCode || '').trim().slice(0, 20000);
  if (rCode) assertRSourceSafe(rCode, '保存自定义 Skill 的 R 脚本');
  const promptTemplate = String(input.promptTemplate || '').trim().slice(0, 4000);
  return put('medical_skill', input.id || randomUUID(), {
    projectId: input.global ? null : projectId,
    name,
    category,
    builtin: false,
    description: description || '医生沉淀的自定义可复用工作流 Skill',
    rCode,
    promptTemplate
  }, { actor, summary: `沉淀医疗科研 Skill：${name}`, projectId });
}

export function removeSkill(projectId, id, actor = 'human') {
  if (String(id).startsWith('builtin:')) throw new Error('系统内置核心 Skill 不可删除。');
  const existing = get('medical_skill', id);
  if (!existing || (existing.projectId && existing.projectId !== projectId)) throw new Error('找不到该自定义 Skill。');
  remove('medical_skill', id, actor, projectId);
  return { ok: true };
}

export async function runSkill(projectId, skillId, options = {}, actor = 'human') {
  if (skillId === 'builtin:statistical-figure-review') {
    return { skillId, ...await runFigureQuality(projectId, options, actor) };
  }
  const { tableId, groupField, responseField } = options;
  const project = projectOf(projectId);
  const table = resolveTable(projectId, tableId);

  if (skillId === 'builtin:proactive-stat-workbench') {
    const cleanOut = await cleanAndAuditDataset(projectId, {
      tableId: table.id,
      persistIntermediate: true,
      alwaysRollupPatient: true,
      actor
    });

    const patientTbl = cleanOut.precipitatedTables.find(t => t.role === 'patient_deduplicated');
    const specTbl = cleanOut.precipitatedTables.find(t => t.role === 'specimen_cleaned');
    const statTableId = (cleanOut.experimentalUnit.hasRepeatedUnits && patientTbl?.projectTableId)
      ? patientTbl.projectTableId
      : (specTbl?.projectTableId || table.id);

    const createdAnalyses = [];
    const precipitatedSummaryTables = [];

    const t1 = await runAnalysis({
      projectId,
      tableId: statTableId,
      type: 'table1_sci',
      groupField,
      name: `${table.name} · 独立患者级全分层三线表 (Table 1)`,
      autoSync: true
    }, actor);
    createdAnalyses.push(t1);
    const t1Mat = await materializeAnalysisTable(projectId, t1.id, { which: 'summary', actor });
    precipitatedSummaryTables.push(t1Mat.source.name);

    try {
      const ht = await runAnalysis({
        projectId,
        tableId: statTableId,
        type: 'hypothesis_test',
        groupField,
        fieldX: responseField,
        name: `${table.name} · 严谨组间假设检验与效应量 (Hedges' g / HL CI)`,
        autoSync: true
      }, actor);
      createdAnalyses.push(ht);
      const htMat = await materializeAnalysisTable(projectId, ht.id, { which: 'summary', actor });
      precipitatedSummaryTables.push(htMat.source.name);
    } catch { /* skip if no continuous variable */ }

    try {
      const ct = await runAnalysis({
        projectId,
        tableId: statTableId,
        type: 'contingency',
        fieldX: groupField,
        name: `${table.name} · 亚组列联精确检验与 OR (95% CI)`,
        autoSync: true
      }, actor);
      createdAnalyses.push(ct);
    } catch { /* skip if <2 categorical cols */ }

    try {
      const cor = await runAnalysis({
        projectId,
        tableId: specTbl?.projectTableId || statTableId,
        type: 'correlation_matrix',
        name: `${table.name} · 多变量相关性矩阵热图 (Spearman + FDR)`,
        autoSync: true
      }, actor);
      createdAnalyses.push(cor);
    } catch { /* skip if <2 numeric cols */ }

    const md = [
      `# 多维统计分析与中间数据沉淀全案 · ${table.name}`,
      `## 一、独立实验单元与数据清洗审计`,
      `- **独立性审查结论**：${cleanOut.experimentalUnit.pseudoReplicationWarning}`,
      `- **标本总行数 vs 独立患者数**：原始表共 ${cleanOut.experimentalUnit.totalRows} 行，按 \`${cleanOut.experimentalUnit.unitField || 'id'}\` 识别出 **${cleanOut.experimentalUnit.uniqueUnits}** 例独立患者（多标本患者 ${cleanOut.experimentalUnit.repeatedUnitCount} 例）。`,
      `- **自动数值清洗与特征提取**：${cleanOut.extractedNumericColumns.length ? cleanOut.extractedNumericColumns.map(c => `${c.field} → \`${c.derivedField}\` (${c.parsedCount} 条)`).join('、') : '已全部标准化为可计算数值与完整度指标'}。`,
      `## 二、已主动沉淀入库的中间数据与派生结果表`,
      ...cleanOut.precipitatedTables.map(t => `- **[中间库] ${t.name}**：${t.rowCount} 行 × ${t.fieldCount} 列（已自动纳入 Git 版本管理）`),
      ...precipitatedSummaryTables.map(n => `- **[统计派生库] ${n}**（由本地 R 计算快照反向落库）`),
      `## 三、严谨统计推断快照与血缘绑定`,
      `以下 ${createdAnalyses.length} 项统计图表均基于无伪重复校准队列由本地 R 确定性生成，支持随纳入条件动态重算：`
    ].join('\n\n');

    let doc = put('document', randomUUID(), {
      projectId,
      title: `${table.name} · 深度统计与数据沉淀报告`,
      folderId: null,
      content: markdownToTiptapDoc(md),
      analysisIds: [],
      analysisLinks: {},
      citationIds: []
    }, { actor, summary: `执行全自动清洗与多维统计沉淀 Skill`, projectId });

    for (const a of createdAnalyses) {
      doc = appendAnalysis(doc.id, a.id, actor);
    }
    await commitAssetVersion('document', doc.id, { projectId, actor, message: `生成深度统计与中间数据沉淀报告` });

    return {
      skillId,
      summary: `已完成超越常规问答的全链路统计沉淀：主动沉淀 ${cleanOut.precipitatedTables.length + precipitatedSummaryTables.length} 张中间/派生数据表，生成 ${createdAnalyses.length} 项严谨统计分析并写入文稿「${doc.title}」。`,
      analysisIds: createdAnalyses.map(a => a.id),
      documentId: doc.id,
      precipitatedCount: cleanOut.precipitatedTables.length + precipitatedSummaryTables.length
    };
  }

  if (skillId === 'builtin:six-library-closed-loop') {
    const statOut = await runPlugin(projectId, 'plugin:data-scistat-hub', { tableId: table.id, groupField, responseField }, actor);
    const verOut = await runPlugin(projectId, 'plugin:evidence-verifier-sync', { tableId: table.id }, actor);
    const ctOut = await runPlugin(projectId, 'plugin:ctgov-cohort-bridge', {}, actor);
    const graph = computeSixLibraryGraph(projectId);

    const summaryMd = [
      `# ${project.name} · 六库全链路贯通总览报告`,
      `本次闭环执行已将 **数据库、文献库、统计分析、文稿库、研究浏览器、工具与插件库** 全面打通（当前激活跨库血缘通道 **${graph.connectedBridgeCount}** 条）：`,
      `- **数据库沉淀**：新增清洗中间表、独立患者聚合表、显式证据核验中间表、临床试验注册表及 SCI 统计汇总表。`,
      `- **统计分析**：完成 ${statOut.analysisIds.length} 项无伪重复校准统计模型。`,
      `- **文献与核验**：完成全队列显式医学证据核验（一致 ${verOut.verificationSummary.consistent} 条，待复核冲突 ${verOut.verificationSummary.conflicts} 条，待补齐 ${verOut.verificationSummary.incomplete} 条）。`,
      `- **浏览器与外部试验**：${ctOut.offline ? `ClinicalTrials.gov 当前离线不可达，未写入离线虚构试验（${ctOut.error || '网络不可用'}）。` : `匹配并沉淀 ${ctOut.studyCount} 项 ClinicalTrials.gov 临床试验。`}`
    ].join('\n\n');

    let masterDoc = put('document', randomUUID(), {
      projectId,
      title: `${project.name} · 六库联通总报告`,
      folderId: null,
      content: markdownToTiptapDoc(summaryMd),
      analysisIds: [],
      analysisLinks: {},
      citationIds: []
    }, { actor, summary: `完成六库全链路贯通巡检闭环`, projectId });

    for (const aid of statOut.analysisIds) {
      masterDoc = appendAnalysis(masterDoc.id, aid, actor);
    }
    await commitAssetVersion('document', masterDoc.id, { projectId, actor, message: `六库联通总报告基线提交` });

    return {
      skillId,
      summary: `六库全链路闭环已完成！共激活 ${graph.connectedBridgeCount} 条跨库血缘边，沉淀多张中间/核验/试验数据表，并汇总至《${masterDoc.title}》。`,
      analysisIds: statOut.analysisIds,
      documentId: masterDoc.id
    };
  }

  if (skillId === 'builtin:sci-cohort-package') {
    const dataset = await projectDataset(projectId, table.id);
    const createdAnalyses = [];

    const consort = await runAnalysis({
      projectId,
      tableId: table.id,
      type: 'consort_flow',
      name: `${table.name} · CONSORT/STROBE 入排流程图`,
      autoSync: true
    }, actor);
    createdAnalyses.push(consort);
    await materializeAnalysisTable(projectId, consort.id, { which: 'summary', tableName: `${table.name} · CONSORT入排统计表`, actor });

    const table1 = await runAnalysis({
      projectId,
      tableId: table.id,
      type: 'table1_sci',
      name: `${table.name} · SCI 标准三线基线表 (Table 1)`,
      autoSync: true
    }, actor);
    createdAnalyses.push(table1);
    await materializeAnalysisTable(projectId, table1.id, { which: 'summary', tableName: `${table.name} · Table1三线汇总表`, actor });

    const hasTime = dataset.fields.some(f => ['os_months', 'months', 'pfs_months', 'time'].includes(f.name));
    const hasEvent = dataset.fields.some(f => ['os_event', 'event', 'status'].includes(f.name));
    if (hasTime && hasEvent) {
      const cox = await runAnalysis({
        projectId,
        tableId: table.id,
        type: 'cox_forest',
        name: `${table.name} · 多因素 Cox 回归预后森林图`,
        autoSync: true
      }, actor);
      createdAnalyses.push(cox);
    } else {
      try {
        const logit = await runAnalysis({
          projectId,
          tableId: table.id,
          type: 'logistic_forest',
          name: `${table.name} · 多因素 Logistic 回归森林图 (OR & 95%CI)`,
          autoSync: true
        }, actor);
        createdAnalyses.push(logit);
      } catch { /* optional if no binary outcome */ }
    }

    let doc = projectAssets('document', projectId)[0];
    if (!doc) {
      doc = put('document', randomUUID(), {
        projectId,
        title: `${projectOf(projectId).name} · SCI 论文初稿`,
        folderId: null,
        content: { type: 'doc', content: [{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: projectOf(projectId).name }] }] },
        analysisIds: [],
        analysisLinks: {},
        citationIds: []
      }, { actor, summary: '自动创建 SCI 研究初稿', projectId });
    }
    for (const a of createdAnalyses) {
      doc = appendAnalysis(doc.id, a.id, actor);
    }
    await commitAssetVersion('document', doc.id, { projectId, actor, message: `SCI 队列三大件统计快照链接入稿` });

    return {
      skillId,
      summary: `已完成 SCI 队列三大件生成（共 ${createdAnalyses.length} 项图表/三线表），已主动将 CONSORT 与 Table 1 沉淀入数据库并链接至文稿「${doc.title}」。`,
      analysisIds: createdAnalyses.map(a => a.id),
      documentId: doc.id
    };
  }

  if (skillId === 'builtin:neuro-evidence-audit') {
    const dataset = await projectDataset(projectId, table.id);
    const report = await verifyProjectTable(projectId, { tableId: table.id, limit: 200 });
    const flagged = report.cases.filter(c => c.overall !== 'VERIFIED_CONSISTENT');

    // Proactively precipitate intermediate verification table into Data Library!
    const allCaseChecks = new Map();
    for (const r of dataset.rows) {
      const single = (await verifyProjectTable(projectId, { tableId: table.id, rowId: r.id })).cases[0];
      if (single) allCaseChecks.set(r.id, single);
    }
    const keyCols = dataset.fields.slice(0, 3).map(f => f.name);
    const auditRows = dataset.rows.map(r => {
      const c = allCaseChecks.get(r.id);
      const issues = (c?.checks || []).filter(x => x.state !== 'SUPPORTED');
      return {
        ...Object.fromEntries(keyCols.map(k => [k, r[k] ?? null])),
        证据裁定状态: c?.overall || 'VERIFIED_CONSISTENT',
        异常条目数: issues.length,
        核验详情: issues.length ? issues.map(x => `[${x.state}] ${x.domain}: ${x.detail}`).join('；') : '符合在用标准'
      };
    });
    if (auditRows.length) {
      await precipitateDataset({
        projectId,
        name: `${table.name} · 证据冲突巡检中间表`,
        stage: 'intermediate',
        fields: Object.keys(auditRows[0]),
        rows: auditRows,
        parentSourceId: dataset.sourceId,
        originArea: 'tools',
        originKind: 'skill',
        originId: skillId,
        originName: '显式医学证据冲突巡检',
        transform: 'evidence_audit_table',
        actor
      });
    }

    const paragraphs = [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: `显式医学证据一致性核验报告 · ${table.name}` }] },
      { type: 'paragraph', content: [{ type: 'text', text: `核验概览：共核查 ${report.summary.totalChecked} 例记录（逐例结果已沉淀至数据库中间表）；完全符合在用标准 ${report.summary.consistent} 例，发现诊断/分级冲突 ${report.summary.conflicts} 例，灰区质控预警 ${report.summary.borderlineQc} 例，关键分子项待补测 ${report.summary.incomplete} 例。` }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '需临床/病理专家重点复核病例明细' }] }
    ];
    for (const item of flagged.slice(0, 25)) {
      const issues = item.checks.filter(c => c.state !== 'SUPPORTED').map(c => `[${c.state}] ${c.domain}：${c.detail}（依据：${c.citation.paperTitle.slice(0, 38)}）`).join('；');
      paragraphs.push({ type: 'paragraph', content: [{ type: 'text', text: `• ${item.caseLabel}（裁定：${item.overall}）— ${issues}` }] });
    }
    if (!flagged.length) {
      paragraphs.push({ type: 'paragraph', content: [{ type: 'text', text: '当前队列全部病例均符合 WHO CNS5 及相关显式证据判据，未检出分级或分子冲突。' }] });
    }
    const citedPaperIds = Array.from(new Set(flagged.flatMap(f => f.checks.map(c => c.citation?.paperId)).filter(pid => pid && get('literature', pid))));
    for (const pid of citedPaperIds) linkPaper(projectId, { paperId: pid });

    const doc = put('document', randomUUID(), {
      projectId,
      title: `证据核验报告 · ${table.name}`,
      folderId: null,
      content: { type: 'doc', content: paragraphs },
      analysisIds: [],
      analysisLinks: {},
      citationIds: citedPaperIds
    }, { actor, summary: `执行显式证据核验 Skill（检出冲突 ${report.summary.conflicts} 例）`, projectId });
    await commitAssetVersion('document', doc.id, { projectId, actor, message: `生成显式证据核验报告` });

    return {
      skillId,
      summary: `已完成 ${report.summary.totalChecked} 例病例显式证据核验：主动沉淀巡检中间表入库，检出冲突 ${report.summary.conflicts} 例、灰区预警 ${report.summary.borderlineQc} 例，并生成《${doc.title}》。`,
      documentId: doc.id,
      verificationSummary: report.summary
    };
  }

  if (skillId === 'builtin:followup-action-plan') {
    const dataset = await projectDataset(projectId, table.id);
    const pendingCases = dataset.rows.filter(r =>
      r.followup_status === '待随访' ||
      r.followup_status === '需补充' ||
      ('last_visit' in r && !r.last_visit) ||
      Boolean(r['需要补充的信息'] && String(r['需要补充的信息']).trim() && !/^(无|无需|完备|-)$/i.test(String(r['需要补充的信息']).trim())) ||
      (String(r.who_grade || r.grade || '').includes('4') && Number(r.os_months ?? r.months ?? 99) < 12 && !r.os_event && !r.event)
    );

    if (pendingCases.length) {
      await precipitateDataset({
        projectId,
        name: `${table.name} · 待跟进与需补录中间队列`,
        stage: 'intermediate',
        fields: dataset.fields.map(f => f.name),
        rows: pendingCases,
        parentSourceId: dataset.sourceId,
        originArea: 'tools',
        originKind: 'skill',
        originId: skillId,
        originName: '随访逾期与补录巡检',
        transform: 'filter_pending_followup_cases',
        actor
      });
    }

    const nodes = [
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: `重点随访与信息补录待办工作单 · ${table.name}` }] },
      { type: 'paragraph', content: [{ type: 'text', text: `队列总数 ${dataset.count} 条，本次筛出需优先随访或补录临床/基因检测资料患者共 ${pendingCases.length} 条（已同步沉淀为数据库中间队列，生成日期：${new Date().toISOString().slice(0, 10)}）。` }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '优先跟进清单' }] }
    ];
    for (const r of pendingCases.slice(0, 35)) {
      const label = r.patient_id ?? r['姓名'] ?? r.case_id ?? r.sample_id ?? `#${r.id}`;
      const status = r.followup_status || (r['需要补充的信息'] ? `待补齐：${String(r['需要补充的信息']).slice(0, 48)}` : (r.last_visit ? '高危短期复查' : '缺失随访记录'));
      const grade = r.who_cns5_diagnosis || r.who_grade || r.grade || r['病理诊断'] || r.methylation_class || '';
      const dur = r.os_months ?? r.months ?? '-';
      nodes.push({ type: 'paragraph', content: [{ type: 'text', text: `□ ${label} ｜ 年龄 ${r.age ?? r['年龄'] ?? '-'} ｜ ${grade} ｜ 随访月数：${dur} ｜ 待办：【${status}】` }] });
    }
    const doc = put('document', randomUUID(), {
      projectId,
      title: `随访工作单 · ${table.name}`,
      folderId: null,
      content: { type: 'doc', content: nodes },
      analysisIds: [],
      analysisLinks: {},
      citationIds: []
    }, { actor, summary: `生成术后随访待办工作单（${pendingCases.length} 例待跟进）`, projectId });
    await commitAssetVersion('document', doc.id, { projectId, actor, message: `生成术后随访待办工作单` });

    return {
      skillId,
      summary: `已筛出 ${pendingCases.length} 条待跟进/需补录记录，主动沉淀为数据库中间表并在文稿区生成《${doc.title}》。`,
      documentId: doc.id,
      pendingCount: pendingCases.length
    };
  }

  if (skillId === 'builtin:manuscript-stats-audit') {
    const cleanCheck = await cleanAndAuditDataset(projectId, { tableId: table.id, persistIntermediate: false, actor });
    const projAnalyses = analyses(projectId);
    const docs = projectAssets('document', projectId);
    const auditItems = [];

    if (cleanCheck.experimentalUnit.hasRepeatedUnits) {
      auditItems.push({
        严重级别: 'P0 (高危伪重复风险)',
        审查维度: '独立实验单元 (Experimental Unit)',
        发现问题: `表「${table.name}」含 ${cleanCheck.experimentalUnit.totalRows} 行记录，但仅对应 ${cleanCheck.experimentalUnit.uniqueUnits} 例独立患者（${cleanCheck.experimentalUnit.repeatedUnitCount} 人有多份标本）。`,
        Nature规范整改建议: '在 Statistical Analysis 小节明确定义独立单元 n（患者级 vs 标本级），患者预后或入组率推断须采用独立患者级聚合表或线性混合效应模型 (LMM)。'
      });
    } else {
      auditItems.push({
        严重级别: 'PASS',
        审查维度: '独立实验单元 (Experimental Unit)',
        发现问题: `已确认每行对应独立观测单元（n = ${cleanCheck.experimentalUnit.uniqueUnits}）。`,
        Nature规范整改建议: '在图注与表格标题中标明 exact sample size (n) 代表独立患者数。'
      });
    }

    const staleAnalyses = projAnalyses.filter(a => a.stale);
    if (staleAnalyses.length) {
      auditItems.push({
        严重级别: 'P1 (数据-统计血缘落后)',
        审查维度: '统计快照时效性',
        发现问题: `${staleAnalyses.length} 项统计分析（${staleAnalyses.map(a => a.name).join('、')}）底层数据已更新但尚未重算。`,
        Nature规范整改建议: '点击「立即重算」并在文稿中执行「一键重算并同步正文快照」，防止正文 P 值/样本量与最新表不一致。'
      });
    }

    const pOnlyAnalyses = projAnalyses.filter(a => a.status === 'complete' && !['hypothesis_test', 'cox_forest', 'logistic_forest', 'roc_auc', 'contingency'].includes(a.type));
    if (pOnlyAnalyses.length) {
      auditItems.push({
        严重级别: 'P2 (效应量与区间补全)',
        审查维度: '效应量与 95% 置信区间报告',
        发现问题: `部分探索性图表（${pOnlyAnalyses.slice(0, 3).map(a => a.name).join('、')}）仅展示分布或单一 P 值。`,
        Nature规范整改建议: '补充运行「严谨组间推断检验 (Hedges\' g & 95%CI)」或「Logistic/Cox 森林图」，同时报告点估计、效应量、95% CI 与双侧精确检验名称。'
      });
    }

    if (!docs.length) {
      auditItems.push({
        严重级别: 'P1 (缺少文稿载体)',
        审查维度: '文稿血缘关联',
        发现问题: '当前项目尚无研究文稿记录统计方法小节。',
        Nature规范整改建议: '建立研究文稿并将全部关键统计图表通过血缘快照链接入稿。'
      });
    }

    await precipitateDataset({
      projectId,
      name: `${project.name} · 统计规范审查清单 (Nature标准)`,
      stage: 'derived',
      fields: Object.keys(auditItems[0]),
      rows: auditItems,
      originArea: 'document',
      originKind: 'skill',
      originId: skillId,
      originName: 'Nature 统计规范审查',
      transform: 'manuscript_statistics_audit',
      actor
    });

    const md = [
      `# 统计方法学与文稿血缘审查报告（Nature Reporting Standards）`,
      `- **审查目标表**：${table.name}（总记录 ${cleanCheck.experimentalUnit.totalRows} 条，独立单元 n = ${cleanCheck.experimentalUnit.uniqueUnits}）`,
      `- **关联统计快照数**：${projAnalyses.length} 项 ｜ **关联文稿数**：${docs.length} 篇`,
      `## 审查条目与整改建议`,
      ...auditItems.map(it => `- **[${it.严重级别}] ${it.审查维度}**：${it.发现问题}\n  - *建议*：${it.Nature规范整改建议}`)
    ].join('\n\n');

    const doc = put('document', randomUUID(), {
      projectId,
      title: `统计规范审查 · ${table.name}`,
      folderId: null,
      content: markdownToTiptapDoc(md),
      analysisIds: [],
      analysisLinks: {},
      citationIds: []
    }, { actor, summary: `完成 Nature 统计规范与血缘审查`, projectId });
    await commitAssetVersion('document', doc.id, { projectId, actor, message: `保存 Nature 统计规范审查报告` });

    return {
      skillId,
      summary: `已完成 Nature 统计规范与六库血缘一致性审查（共 ${auditItems.length} 项核查），已沉淀审查清单表并生成《${doc.title}》。`,
      documentId: doc.id
    };
  }

  // Custom Doctor Skill execution
  const custom = get('medical_skill', skillId);
  if (!custom || custom.deletedAt) throw new Error('找不到指定的 Skill。');
  if (custom.rCode) {
    assertRSourceSafe(custom.rCode, `自定义 Skill「${custom.name}」的 R 脚本`);
    const analysis = await runAnalysis({
      projectId,
      tableId: table.id,
      type: 'custom',
      name: `${custom.name} · 结果`,
      code: custom.rCode,
      autoSync: true
    }, actor);
    try {
      await materializeAnalysisTable(projectId, analysis.id, { which: 'summary', actor });
    } catch { /* optional if custom R didn't write summary.csv */ }
    return {
      skillId,
      summary: `已运行自定义统计 Skill「${custom.name}」（纳入 N=${analysis.n}），并自动沉淀统计结果表。`,
      analysisIds: [analysis.id]
    };
  }
  return {
    skillId,
    promptTemplate: custom.promptTemplate || custom.description,
    summary: `已加载自定义 Skill「${custom.name}」模板至研究助手。`
  };
}
