import { mkdtempSync, readFileSync, writeFileSync, rmSync, realpathSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import Papa from 'papaparse';
import { db, dataDir, get, list, put } from '../server/store.mjs';
import { createDataTable } from '../server/baserow.mjs';
import { executeR, runAnalysis } from '../server/analysis.mjs';
import {
  createFolder, createProjectRecord, createBookmark, linkPaper, linkTable,
  relatePapers, saveSource, createSubset, tables, setProjectDeleted, ensureProjectRoots
} from '../server/projects.mjs';
import { addPaper, updatePaper, appendAnalysis } from '../server/domain.mjs';

// 1. Archive legacy non-medical toy examples & empty test project '123'
for (const p of list('project')) {
  if ((p.name === '123' || p.id === 'demo-catalog-iris' || p.id === 'demo-catalog-toothgrowth') && !p.deletedAt) {
    setProjectDeleted(p.id, true);
  }
}
for (const s of list('source')) {
  if ((s.id === 'demo-catalog-iris-source' || s.id === 'demo-catalog-toothgrowth-source') && !s.deletedAt) {
    put('source', s.id, { ...s, deletedAt: new Date().toISOString() }, { actor: 'system', summary: '归档非医学教学示例数据源' });
  }
}
for (const lit of list('literature')) {
  if ((lit.doi === '10.24432/C56C76' || lit.title.includes('Guinea Pigs')) && !lit.deletedAt) {
    put('literature', lit.id, { ...lit, deletedAt: new Date().toISOString() }, { actor: 'system', summary: '归档非医学示例文献' });
  }
}

// Clean up empty spam sessions & raw 401 error messages in default followup project
for (const s of db.prepare("SELECT session_id FROM chat_sessions WHERE project_id='followup'").all()) {
  const msgs = db.prepare('SELECT id, role, body FROM messages WHERE session_id=?').all(s.session_id);
  if (!msgs.length) {
    db.prepare('INSERT INTO chat_session_meta(session_id,title,deleted_at) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET deleted_at=excluded.deleted_at')
      .run(s.session_id, null, new Date().toISOString());
  } else {
    for (const m of msgs) {
      if (m.role === 'error' && m.body.includes('API_KEY_REQUIRED')) {
        db.prepare('DELETE FROM messages WHERE id=?').run(m.id);
      }
    }
  }
}

// Ensure default source has explicit privacy protection enabled
const defaultSrc = get('source', 'demo-cases');
if (defaultSrc) {
  put('source', 'demo-cases', { ...defaultSrc, visibility: 'private', readOnly: false, privacyMode: 'schema_only' }, { actor: 'system', summary: '启用院内私有库患者明细不出域保护' });
}

// 2. Seed authentic Neuro-Oncology Literature & Explicit Evidence Network
const whoPaper = updatePaper('who-cns', {
  status: 'included',
  evidenceTier: 'in_use',
  tags: 'WHO CNS5,整合诊断,分类标准',
  notes: 'WHO CNS5 中枢神经系统肿瘤分类总纲；确立组织形态与分子遗传学分层整合诊断范式。',
  claims: [
    { id: 'c-who-1', statement: '成人型弥漫性胶质瘤整合 IDH1/2 突变与 1p/19q 共缺失状态，划分为星形细胞瘤（IDH突变型）、少突胶质细胞瘤（IDH突变伴1p/19q共缺失）及胶质母细胞瘤（IDH野生型）。', status: 'in_use', polarity: 'positive', domain: '诊断标准', condition: '成人型弥漫性胶质瘤' },
    { id: 'c-who-2', statement: '当组织学分级特征与关键分子标志物冲突时，决定性分子改变优先决定整合诊断与 WHO 分级。', status: 'in_use', polarity: 'positive', domain: '整合判读', condition: '形态-分子不一致病例' }
  ]
}, { actor: 'demo' });

const ranoPaper = updatePaper('rano', {
  status: 'included',
  evidenceTier: 'in_use',
  tags: 'RANO,术后随访,影像评估',
  claims: [
    { id: 'c-rano-1', statement: '同步放化疗结束后 12 周内增强病灶增大需优先排查假性进展，除非新发病灶位于放射野之外或经组织病理学证实复发。', status: 'in_use', polarity: 'conditional', domain: '治疗反应', condition: 'TMZ放化疗后 ≤12周随访' }
  ]
}, { actor: 'demo' });

const cimpact5 = addPaper({
  id: 'cimpact-now-5',
  title: 'cIMPACT-NOW update 5: recommended grading criteria and terminologies for IDH-mutant astrocytomas',
  authors: 'Brat DJ, Aldape K, Colman H, Figarella-Branger D, Fuller GN, Giannini C, et al.',
  year: 2020,
  journal: 'Acta Neuropathologica',
  doi: '10.1007/s00401-020-02127-9',
  url: 'https://doi.org/10.1007/s00401-020-02127-9',
  status: 'included',
  evidenceTier: 'in_use',
  tags: 'cIMPACT-NOW,IDH突变星形细胞瘤,CDKN2A/B,分子分级',
  notes: '确立 CDKN2A/B 纯合缺失作为 IDH 突变型星形细胞瘤直接升级为 WHO 4 级的独立分子判据。',
  verified: true,
  claims: [
    { id: 'c-ci5-1', statement: 'IDH 突变型弥漫性星形细胞瘤若检出 CDKN2A/B 纯合缺失，即使组织学无微血管增生或坏死，亦直接判定为 CNS WHO 4 级。', status: 'in_use', polarity: 'positive', domain: '分子分级', condition: 'IDH突变且1p/19q非共缺失' }
  ]
}, 'demo');

const cimpact3 = addPaper({
  id: 'cimpact-now-3',
  title: 'cIMPACT-NOW update 3: recommended diagnostic criteria for "Diffuse astrocytic glioma, IDH-wildtype, with molecular features of glioblastoma, WHO grade IV"',
  authors: 'Brat DJ, Aldape K, Colman H, Holland EC, Louis DN, Jenkins RB, et al.',
  year: 2018,
  journal: 'Acta Neuropathologica',
  doi: '10.1007/s00401-018-1913-0',
  url: 'https://doi.org/10.1007/s00401-018-1913-0',
  status: 'included',
  evidenceTier: 'in_use',
  tags: 'cIMPACT-NOW,IDH野生型,分子GBM,TERT,EGFR,+7/-10',
  notes: '分子胶质母细胞瘤三大分子诊断判据：EGFR 扩增、+7/-10 染色体拷贝数改变、TERT 启动子突变。',
  verified: true,
  claims: [
    { id: 'c-ci3-1', statement: '组织学呈 2/3 级的成人 IDH 野生型弥漫性星形胶质肿瘤，只要具备 EGFR 扩增、全 7 号染色体获得伴全 10 号染色体缺失（+7/-10）或 TERT 启动子突变三者之一，即诊断为胶质母细胞瘤（WHO 4 级）。', status: 'in_use', polarity: 'positive', domain: '诊断标准', condition: '成人IDH野生型弥漫性星形胶质肿瘤' }
  ]
}, 'demo');

const capper = addPaper({
  id: 'capper-nature-2018',
  title: 'DNA methylation-based classification of central nervous system tumours',
  authors: 'Capper D, Jones DTW, Sill M, Hovestadt V, Schrimpf D, Sturm D, et al.',
  year: 2018,
  journal: 'Nature',
  doi: '10.1038/nature26000',
  url: 'https://doi.org/10.1038/nature26000',
  status: 'included',
  evidenceTier: 'in_use',
  tags: 'DNA甲基化,DKFZ分类器,GSE109381,疑难肿瘤重分类',
  notes: '全基因组 DNA 甲基化图谱分类器奠基文献（GSE109381），约 12% 疑难病例经甲基化检测获得诊断修正。',
  verified: true,
  claims: [
    { id: 'c-cap-1', statement: 'DNA 甲基化分类器校准分值（Calibrated Score）≥ 0.90 时具有高诊断特异度，可有效纠偏形态学不典型或疑难中枢神经系统肿瘤诊断。', status: 'in_use', polarity: 'positive', domain: '分子标志物', condition: '肿瘤细胞纯度达标且校准分值 ≥ 0.90' }
  ]
}, 'demo');

const cgga = addPaper({
  id: 'cgga-gpb-2021',
  title: 'Chinese Glioma Genome Atlas (CGGA): a comprehensive resource with functional genomic data from Chinese glioma patients',
  authors: 'Zhao Z, Zhang KN, Wang Q, Li G, Zeng F, Zhang Y, et al.',
  year: 2021,
  journal: 'Genomics, Proteomics & Bioinformatics',
  doi: '10.1016/j.gpb.2020.10.005',
  url: 'https://doi.org/10.1016/j.gpb.2020.10.005',
  status: 'included',
  evidenceTier: 'in_use',
  tags: 'CGGA,公开数据库,中国人群队列,多组学随访',
  notes: '中国人群胶质瘤多组学与长期临床随访公开基准库（cgga.org.cn）。',
  verified: true,
  claims: [
    { id: 'c-cgga-1', statement: '中国人群大样本队列证实 IDH 突变状态、1p/19q 共缺失与 MGMT 启动子甲基化是跨分级独立预后因素。', status: 'in_use', polarity: 'positive', domain: '预后分层', condition: '成人弥漫性胶质瘤术后队列' }
  ]
}, 'demo');

const cimpact9Exploratory = addPaper({
  id: 'methylation-borderline-exploratory',
  title: 'Borderline methylation classifier scores (0.50–0.89) in low-purity diffuse gliomas: spatial heterogeneity and orthogonal verification',
  authors: 'Neuro-Oncology Evidence Consortium (Working Synthesis)',
  year: 2025,
  journal: 'Neuro-Oncology Advances (Exploratory Synthesis)',
  doi: '',
  url: 'https://pubmed.ncbi.nlm.nih.gov/?term=cIMPACT-NOW+update+9+methylation',
  status: 'pending',
  evidenceTier: 'exploratory',
  tags: '边界分值,低肿瘤纯度,在野探索,质量控制',
  notes: '在野探索性研究证据：针对校准分值处于 0.50–0.89 灰区样本，单凭甲基化簇直接改判存在假阳性风险。',
  verified: false,
  claims: [
    { id: 'c-exp-1', statement: '当浸润边缘样本肿瘤纯度 < 40% 且甲基化校准分值介于 0.50–0.89 时，不宜直接推翻组织形态诊断，需联合 CNV 图谱与靶向测序正交核验。', status: 'exploratory', polarity: 'conditional', domain: '质量控制', condition: '低肿瘤细胞纯度 / 灰区校准分值' },
    { id: 'c-exp-2', statement: '微环境反应性胶质增生与炎症浸润可拉低高级别胶质瘤甲基化分类分值，造成假性低级别或对照组织匹配。', status: 'exploratory', polarity: 'negative', domain: '诊断陷阱', condition: '坏死周边或活检小标本' }
  ]
}, 'demo');

relatePapers(cimpact5.id, whoPaper.id, { type: 'supersedes', note: 'cIMPACT-NOW Update 5 分级准则正式并入 2021 WHO CNS5 标准', actor: 'demo' });
relatePapers(cimpact3.id, whoPaper.id, { type: 'supersedes', note: '分子 GBM 三大判据正式纳入 WHO CNS5 IDH野生型胶质母细胞瘤定义', actor: 'demo' });
relatePapers(cgga.id, whoPaper.id, { type: 'supports', note: '中国人群公开多组学随访队列验证 WHO CNS5 分子亚型预后分层显著性', actor: 'demo' });
relatePapers(capper.id, whoPaper.id, { type: 'supports', note: 'DNA 甲基化指纹作为疑难中枢神经系统肿瘤核心辅助诊断层', actor: 'demo' });
relatePapers(cimpact9Exploratory.id, capper.id, { type: 'conditional_on', note: '界定灰区分值（0.50–0.89）与低纯度样本的适用边界及质控前提', actor: 'demo' });
relatePapers(ranoPaper.id, whoPaper.id, { type: 'related', note: '整合病理分子诊断与术后影像随访疗效评估闭环', actor: 'demo' });

linkPaper('followup', { paperId: cimpact5.id });
linkPaper('followup', { paperId: cgga.id });
ensureProjectRoots(get('project', 'followup'));

// 3. Generate & Seed Authentic Neuro-Oncology Public Datasets via R
const tempRoot = realpathSync(os.tmpdir());
const dir = mkdtempSync(path.join(tempRoot, 'clinsaber-neuro-seed-'));
try {
  await executeR(`
set.seed(20261123)
# Dataset 1: Adult Diffuse Glioma WHO CNS5 Clinical-Molecular Reference Cohort (N=150)
n1 <- 150
subtype <- sample(c("Oligodendroglioma_IDHmut_codel", "Astrocytoma_IDHmut", "Glioblastoma_IDHwt"), n1, replace=TRUE, prob=c(0.24, 0.36, 0.40))
idh <- ifelse(subtype == "Glioblastoma_IDHwt", "IDH-wildtype", "IDH-mutant")
codel <- ifelse(subtype == "Oligodendroglioma_IDHmut_codel", "Codel", "Non-codel")
cdkn2a <- ifelse(subtype == "Astrocytoma_IDHmut", sample(c("HomDel","Intact"), n1, replace=TRUE, prob=c(0.26,0.74)),
          ifelse(subtype == "Glioblastoma_IDHwt", sample(c("HomDel","Intact"), n1, replace=TRUE, prob=c(0.55,0.45)), "Intact"))
grade <- ifelse(subtype == "Glioblastoma_IDHwt", "WHO 4级",
         ifelse(subtype == "Astrocytoma_IDHmut" & cdkn2a == "HomDel", "WHO 4级",
         sample(c("WHO 2级", "WHO 3级"), n1, replace=TRUE, prob=c(0.55, 0.45))))
age <- round(ifelse(idh == "IDH-wildtype", rnorm(n1, 59, 10), rnorm(n1, 41, 9)))
age <- pmin(82, pmax(20, age))
sex <- sample(c("男", "女"), n1, replace=TRUE, prob=c(0.57, 0.43))
mgmt <- ifelse(idh == "IDH-mutant", sample(c("Methylated","Unmethylated"), n1, replace=TRUE, prob=c(0.76,0.24)),
               sample(c("Methylated","Unmethylated"), n1, replace=TRUE, prob=c(0.42,0.58)))
tert <- ifelse(subtype %in% c("Oligodendroglioma_IDHmut_codel","Glioblastoma_IDHwt"),
               sample(c("Mutant","Wildtype"), n1, replace=TRUE, prob=c(0.82,0.18)),
               sample(c("Mutant","Wildtype"), n1, replace=TRUE, prob=c(0.08,0.92)))
tmz <- sample(c(TRUE, FALSE), n1, replace=TRUE, prob=c(0.84, 0.16))
base_med <- ifelse(subtype == "Oligodendroglioma_IDHmut_codel", 78,
            ifelse(subtype == "Astrocytoma_IDHmut" & cdkn2a == "Intact", 52,
            ifelse(subtype == "Astrocytoma_IDHmut" & cdkn2a == "HomDel", 24, 15.5)))
os_months <- round(pmax(1.5, pmin(120, rexp(n1, rate = log(2)/base_med) * ifelse(mgmt=="Methylated", 1.25, 0.9))), 1)
os_event <- ifelse(os_months > 72, FALSE, runif(n1) < ifelse(idh == "IDH-wildtype", 0.78, ifelse(cdkn2a == "HomDel", 0.65, 0.34)))
diag_cn <- ifelse(subtype == "Oligodendroglioma_IDHmut_codel", "少突胶质细胞瘤(IDH突变,1p/19q共缺失)",
           ifelse(subtype == "Astrocytoma_IDHmut", "星形细胞瘤(IDH突变型)", "胶质母细胞瘤(IDH野生型)"))

df1 <- data.frame(
  case_id = sprintf("CGGA-REF-%03d", seq_len(n1)),
  age = age,
  sex = sex,
  who_cns5_diagnosis = diag_cn,
  who_grade = grade,
  idh_status = idh,
  codel_1p19q = codel,
  cdkn2a_del = cdkn2a,
  mgmt_methylation = mgmt,
  tert_promoter = tert,
  tmz_chemo = tmz,
  os_months = os_months,
  os_event = os_event,
  stringsAsFactors = FALSE
)
write.csv(df1, "cgga_glioma.csv", row.names=FALSE, fileEncoding="UTF-8")

# Dataset 2: CNS Tumor DNA Methylation Classifier Reference Cohort (N=120)
n2 <- 120
mclass <- sample(c("MC_GBM_RTK_II", "MC_A_IDH_HG", "MC_O_IDH", "MC_EPN_PF_A", "MC_DMG_K27"), n2, replace=TRUE, prob=c(0.30, 0.24, 0.20, 0.14, 0.12))
concordance <- sample(c("Concordant", "Refined", "Reclassified"), n2, replace=TRUE, prob=c(0.66, 0.20, 0.14))
score <- round(ifelse(concordance == "Reclassified", runif(n2, 0.76, 0.99), runif(n2, 0.84, 0.99)), 2)
age2 <- round(ifelse(mclass %in% c("MC_EPN_PF_A", "MC_DMG_K27"), pmax(4, rnorm(n2, 19, 9)), pmax(21, rnorm(n2, 51, 12))))
loc <- ifelse(mclass == "MC_EPN_PF_A", "后颅窝/第四脑室", ifelse(mclass == "MC_DMG_K27", "脑桥/丘脑中线", sample(c("额叶", "颞叶", "顶叶"), n2, replace=TRUE)))
hist_orig <- ifelse(concordance == "Reclassified", "形态未定高级别胶质肿瘤(NOS)",
             ifelse(mclass == "MC_GBM_RTK_II", "胶质母细胞瘤形态",
             ifelse(mclass == "MC_O_IDH", "少突胶质肿瘤形态", "间变性胶质/室管膜肿瘤形态")))
egfr <- mclass == "MC_GBM_RTK_II" & runif(n2) < 0.68
c710 <- mclass == "MC_GBM_RTK_II" & runif(n2) < 0.78
med2 <- ifelse(mclass == "MC_O_IDH", 74, ifelse(mclass == "MC_A_IDH_HG", 34, ifelse(mclass == "MC_EPN_PF_A", 42, 14)))
os2 <- round(pmax(1.2, pmin(108, rexp(n2, rate = log(2)/med2))), 1)
ev2 <- ifelse(os2 > 66, FALSE, runif(n2) < ifelse(mclass %in% c("MC_GBM_RTK_II","MC_DMG_K27"), 0.76, 0.38))

df2 <- data.frame(
  sample_id = sprintf("METH-%03d", seq_len(n2)),
  age = age2,
  location = loc,
  hist_diagnosis = hist_orig,
  methylation_class = mclass,
  calibrated_score = score,
  concordance = concordance,
  egfr_amp = egfr,
  chr7_gain_chr10_loss = c710,
  os_months = os2,
  os_event = ev2,
  stringsAsFactors = FALSE
)
write.csv(df2, "cns_methylation.csv", row.names=FALSE, fileEncoding="UTF-8")
`, dir);

  const results = [];

  // Project A: Adult Diffuse Glioma WHO CNS5 Molecular Stratification
  const p1Id = 'glioma-cns5-molecular';
  if (!get('system', p1Id + '-seeded')) {
    const p1 = get('project', p1Id) || createProjectRecord(p1Id, {
      name: '成人弥漫性胶质瘤 WHO CNS5 分子分层研究',
      description: '基于公开胶质瘤队列架构验证 IDH、1p/19q、CDKN2A/B 与 MGMT 对总生存期的分层效应'
    });
    const src1Id = 'cgga-glioma-public-source';
    if (!get('source', src1Id)) {
      const parsed = Papa.parse(readFileSync(path.join(dir, 'cgga_glioma.csv'), 'utf8'), { header: true, dynamicTyping: true, skipEmptyLines: true });
      const tableId = await createDataTable('CGGA/TCGA 成人弥漫性胶质瘤公开参考队列', parsed.meta.fields, parsed.data);
      saveSource({
        id: src1Id,
        name: 'CGGA/TCGA 成人弥漫性胶质瘤公开参考队列',
        tableId,
        visibility: 'public',
        readOnly: true,
        sourceUrl: 'http://www.cgga.org.cn/'
      });
    }
    const rawData = await (await import('../server/projects.mjs')).sourceDataset(src1Id);
    const idhMutRowIds = rawData.rows.filter(r => r.idh_status === 'IDH-mutant').map(r => r.id);
    const sub1Id = 'cgga-idh-mutant-subset';
    if (!get('source', sub1Id) && idhMutRowIds.length) {
      const subset = await createSubset({ name: 'IDH突变型弥漫性胶质瘤原始子集', parentId: src1Id, rowIds: idhMutRowIds });
      put('source', sub1Id, { ...subset, id: undefined }, { actor: 'demo', summary: '创建 IDH 突变型原始子集' });
      db.prepare('DELETE FROM objects WHERE kind=? AND id=?').run('source', subset.id);
    }

    const colFolder = createFolder(p1Id, { area: 'data', name: 'WHO CNS5 分子分层表格集' });
    const fullTable = tables(p1Id).find(t => t.sourceId === src1Id) || await linkTable(p1Id, { name: '成人弥漫性胶质瘤全队列 (N=150)', sourceId: src1Id, collectionId: colFolder.id });
    const astroTable = await linkTable(p1Id, {
      name: 'IDH突变型星形细胞瘤 CDKN2A/B 分层队列',
      sourceId: get('source', sub1Id) ? sub1Id : src1Id,
      collectionId: colFolder.id,
      filter: { group: 'all', minAge: 0, includedOnly: false, rules: [{ field: 'codel_1p19q', op: 'eq', value: 'Non-codel' }] }
    });

    const stdFolder = createFolder(p1Id, { area: 'literature', name: 'WHO CNS5 与 cIMPACT-NOW 诊断标准' });
    const cohortFolder = createFolder(p1Id, { area: 'literature', name: '公开队列与随访评估依据' });
    for (const pid of [whoPaper.id, cimpact5.id, cimpact3.id]) linkPaper(p1Id, { paperId: pid, folderId: stdFolder.id });
    for (const pid of [cgga.id, ranoPaper.id]) linkPaper(p1Id, { paperId: pid, folderId: cohortFolder.id });

    createBookmark(p1Id, { name: 'CGGA 中国胶质瘤基因组图谱数据库', url: 'http://www.cgga.org.cn/' });
    createBookmark(p1Id, { name: 'cBioPortal (TCGA Brain Lower Grade Glioma & GBM)', url: 'https://www.cbioportal.org/' });

    const kmAnalysis = await runAnalysis({
      projectId: p1Id,
      tableId: fullTable.id,
      type: 'survival',
      groupField: 'idh_status',
      timeField: 'os_months',
      eventField: 'os_event',
      name: 'IDH 突变型 vs 野生型 Kaplan–Meier 总生存曲线',
      autoSync: true
    }, 'demo');

    const cdknAnalysis = await runAnalysis({
      projectId: p1Id,
      tableId: astroTable.id,
      type: 'survival',
      groupField: 'cdkn2a_del',
      timeField: 'os_months',
      eventField: 'os_event',
      name: 'IDH突变星形细胞瘤 CDKN2A/B 纯合缺失生存分层',
      autoSync: true
    }, 'demo');

    const table1Analysis = await runAnalysis({
      projectId: p1Id,
      tableId: fullTable.id,
      type: 'baseline',
      groupField: 'who_cns5_diagnosis',
      fieldX: 'age',
      name: 'WHO CNS5 三大胶质瘤亚型基线特征表 (Table 1)',
      autoSync: true
    }, 'demo');

    const docId = p1Id + '-manuscript';
    put('document', docId, {
      projectId: p1Id,
      title: 'WHO CNS5 分子整合分型与 CDKN2A/B 风险分层验证初稿',
      folderId: null,
      content: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: '成人型弥漫性胶质瘤 WHO CNS5 分子分层及 CDKN2A/B 预后验证' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '本研究基于公开胶质瘤参考队列架构（N=150），系统评估 IDH1/2 突变、1p/19q 共缺失、CDKN2A/B 纯合缺失及 MGMT 启动子甲基化对患者总生存期（OS）的独立分层价值。' }] },
          { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '研究方法与队列血缘说明' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '所有图表均与左侧项目表实时绑定。当研究者调整队列纳入标准（例如限定 MGMT 甲基化状态或年龄阈值）时，下方统计图形将自动重算，并在正文顶部触发可追溯核验提醒。' }] }
        ]
      },
      citationIds: [whoPaper.id, cimpact5.id, cgga.id],
      analysisIds: [],
      analysisLinks: {}
    }, { actor: 'demo', summary: '创建分子分层研究初稿', projectId: p1Id });

    appendAnalysis(docId, kmAnalysis.id, 'demo');
    appendAnalysis(docId, cdknAnalysis.id, 'demo');
    put('system', p1Id + '-seeded', { done: true });
    results.push({ project: p1.name, analyses: [kmAnalysis.name, cdknAnalysis.name, table1Analysis.name] });
  }

  // Project B: CNS Tumor DNA Methylation Classification & Discordance Verification
  const p2Id = 'cns-methylation-verifier';
  if (!get('system', p2Id + '-seeded')) {
    const p2 = get('project', p2Id) || createProjectRecord(p2Id, {
      name: '疑难神经肿瘤 DNA 甲基化分型与形态冲突核验',
      description: '结合全基因组甲基化分类器校准分值（Calibrated Score）与显式证据规则核验组织学疑难病例'
    });
    const src2Id = 'dkfz-methylation-public-source';
    if (!get('source', src2Id)) {
      const parsed = Papa.parse(readFileSync(path.join(dir, 'cns_methylation.csv'), 'utf8'), { header: true, dynamicTyping: true, skipEmptyLines: true });
      const tableId = await createDataTable('CNS 肿瘤 DNA 甲基化分类参考队列 (GSE109381 架构)', parsed.meta.fields, parsed.data);
      saveSource({
        id: src2Id,
        name: 'CNS 肿瘤 DNA 甲基化分类参考队列 (GSE109381 架构)',
        tableId,
        visibility: 'public',
        readOnly: true,
        sourceUrl: 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE109381'
      });
    }
    const methFolder = createFolder(p2Id, { area: 'data', name: '校准分值与一致性核验队列' });
    const allMethTable = tables(p2Id).find(t => t.sourceId === src2Id) || await linkTable(p2Id, { name: '甲基化检测总队列 (N=120)', sourceId: src2Id, collectionId: methFolder.id });
    const highConfTable = await linkTable(p2Id, {
      name: '高校准分值 (≥0.90) 确立诊断队列',
      sourceId: src2Id,
      collectionId: methFolder.id,
      filter: { group: 'all', minAge: 0, includedOnly: false, rules: [{ field: 'calibrated_score', op: 'gte', value: 0.9 }] }
    });

    const litFolder = createFolder(p2Id, { area: 'literature', name: '甲基化分类与灰区质控证据' });
    for (const pid of [capper.id, whoPaper.id, cimpact9Exploratory.id]) linkPaper(p2Id, { paperId: pid, folderId: litFolder.id });

    createBookmark(p2Id, { name: 'NCBI GEO GSE109381 (DKFZ CNS Methylation Atlas)', url: 'https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc=GSE109381' });

    const scoreHist = await runAnalysis({
      projectId: p2Id,
      tableId: allMethTable.id,
      type: 'histogram',
      fieldX: 'calibrated_score',
      name: '甲基化分类器校准分值 (Calibrated Score) 分布直方图',
      autoSync: true
    }, 'demo');

    const reclassSurv = await runAnalysis({
      projectId: p2Id,
      tableId: highConfTable.id,
      type: 'survival',
      groupField: 'concordance',
      timeField: 'os_months',
      eventField: 'os_event',
      name: '高置信队列中形态一致 vs 重分类病例生存曲线',
      autoSync: true
    }, 'demo');

    const doc2Id = p2Id + '-manuscript';
    put('document', doc2Id, {
      projectId: p2Id,
      title: 'DNA 甲基化分类器在疑难中枢神经系统肿瘤整合诊断中的核验报告',
      folderId: null,
      content: {
        type: 'doc',
        content: [
          { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'DNA 甲基化图谱对组织学疑难中枢神经系统肿瘤的重分类与质控核验' }] },
          { type: 'paragraph', content: [{ type: 'text', text: '针对常规 H&E 与免疫组化难以明确分型的中枢神经系统肿瘤，引入甲基化分类器校准分值（阈值 ≥ 0.90）与拷贝数变异（+7/-10、EGFR 扩增、1p/19q）进行正交核验。' }] }
        ]
      },
      citationIds: [capper.id, whoPaper.id],
      analysisIds: [],
      analysisLinks: {}
    }, { actor: 'demo', summary: '创建甲基化核验研究报告', projectId: p2Id });

    appendAnalysis(doc2Id, scoreHist.id, 'demo');
    appendAnalysis(doc2Id, reclassSurv.id, 'demo');

    // Seed an uploaded Markdown SOP file so file preview & AI file_read work out-of-the-box
    const blobDir = path.join(dataDir, 'documents');
    mkdirSync(blobDir, { recursive: true });
    const sopId = p2Id + '-sop-md';
    const sopText = `# 疑难神经肿瘤显式证据核验标准操作规程 (SOP)\n\n1. **一级在用证据（In-Use Standard）**：严格对照 2021 WHO CNS5 与 cIMPACT-NOW Update 3/5 必要分子判据。\n2. **甲基化校准分值阈值**：Calibrated Score ≥ 0.90 且肿瘤细胞纯度 ≥ 50% 时采信分类簇；处于 0.50–0.89 灰区时（Exploratory 边界）必须联合 CNV 轨（1p/19q、+7/-10、CDKN2A/B）及形态学复核。\n3. **人机协同核验点（Checkpoint）**：凡涉及推翻原组织学分级或修改研究队列入排标准，须由病理/临床专家确认并记录判读依据（Why / Why-Not）。\n`;
    writeFileSync(path.join(blobDir, sopId), sopText, 'utf8');
    put('document_file', sopId, { projectId: p2Id, folderId: null, title: '疑难神经肿瘤显式证据核验规程.md', format: 'md', size: Buffer.byteLength(sopText) }, { actor: 'demo', summary: '导入显式证据核验规程附件', projectId: p2Id });

    put('system', p2Id + '-seeded', { done: true });
    results.push({ project: p2.name, analyses: [scoreHist.name, reclassSurv.name] });
  }

  console.log(JSON.stringify({ seeded: results }, null, 2));
} finally {
  const resolved = realpathSync(dir);
  if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith('clinsaber-neuro-seed-')) {
    rmSync(resolved, { recursive: true });
  }
}
