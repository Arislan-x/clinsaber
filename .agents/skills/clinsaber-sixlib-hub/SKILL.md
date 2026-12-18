---
name: clinsaber-sixlib-hub
description: Orchestrate ClinSaber's six interconnected libraries (Data, Literature, Analysis, Document, Browser, Specialist Tools & Plugins) with proactive raw/intermediate data precipitation, Git version control, and R + Python SciStat biostatistics. Activate whenever analyzing clinical/scientific datasets, running cohort statistics, matching trials/literature, or operating ClinSaber assets.
---

# ClinSaber 六库全链路联通与严谨统计工作流 Skill

本 Skill 将 ClinSaber（临床医生的 AI 原生科研工作站）的六大持久化资产库（`data` 数据库、`literature` 文献库、`analysis` 统计分析库、`document` 文稿库、`browser` 研究浏览器、`tools` 工具与插件库）与本地便携 `R 4.6.2` 及 `Python SciStat` 统计引擎贯通为一个闭环。

## 一、核心原则：超越一次性对话统计，主动沉淀全链路资产

1. **绝不让数据停留在对话框**：
   - **原始数据 (`stage: "raw"`)**：导入或抓取的第一时间登记入 `source` 并建立初始 Git Commit。
   - **中间数据 (`stage: "intermediate"`)**：清洗脏数值（如 `"262.7个突变/Mb"` → `262.7`）、计算字段完整率、按患者去重聚合（消除同一患者多份标本导致的伪重复）、显式医学证据逐例核验结果、ClinicalTrials 匹配矩阵，全部主动沉淀为独立中间表！
   - **统计派生数据 (`stage: "derived"`)**：SCI 三线表（`summary.csv`）、假设检验效应量表、Logistic/LMM 模型预测明细（`derived.csv`）全部反向沉淀入数据库，形成 `数据库 → 统计分析 → 数据库派生表 → 研究文稿` 的完整闭环。
2. **先定独立实验单元，再做统计推断**：
   - 必须先运行 `clean` 或 `scistat` 核查总记录数与独立患者数（`Experimental Unit`）。若存在重复测量或多份标本，患者级结论基于「独立患者级聚合表」或 `mixed_repeated` 随机截距混合效应模型。

## 二、命令行联通程序 (`scripts/clinsaber-cli.mjs`)

在工作区可直接调用确定性 CLI 完成六库读写（无需探针本地 HTTP 端口）：

```powershell
# 1. 查看所有项目及指定项目的六库联通拓扑与待补齐缺口
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs projects
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs sixlib --project "西南MSI-H"

# 2. 导入原始 Excel / CSV 并自动沉淀入库 + Git 提交
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs ingest --project "西南MSI-H" --file "私人test/西南MSI-H.xlsx"

# 3. 执行实验单元审计、临床文本数值提取，主动沉淀「标本级清洗表」与「独立患者聚合表」
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs clean --project "西南MSI-H" --table "西南MSI-H"

# 4. 运行双擎严谨统计（自动输出 SVG/PNG 矢量图并将统计结果表反向沉淀至数据库！）
# 支持预设：table1_sci | hypothesis_test | contingency | logistic_forest | roc_auc | correlation_matrix | mixed_repeated | survival | cox_forest | consort_flow
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs stats --project "西南MSI-H" --table "西南MSI-H · 独立患者级聚合表" --type table1_sci --group "能否入组IDH突变DMMR队列"
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs stats --project "西南MSI-H" --table "西南MSI-H · 独立患者级聚合表" --type hypothesis_test --group "能否入组POLE队列" --x "TMB_标准化数值"

# 5. 调用 Python SciStat 确定性层级核验与数据质量审计
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs scistat --project "西南MSI-H" --mode audit

# 6. 一键执行跨六库插件或全链路闭环 Skill
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs plugin --project "西南MSI-H" --id plugin:evidence-verifier-sync
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs plugin --project "西南MSI-H" --id plugin:ctgov-cohort-bridge --query "hypermutated dMMR POLE glioma"
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs skill --project "西南MSI-H" --id builtin:proactive-stat-workbench
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs skill --project "西南MSI-H" --id builtin:six-library-closed-loop
```

## 三、内置跨六库插件与 Skill 速查表

| 资产类型 | ID | 联通库域 | 自动沉淀产物 |
| :--- | :--- | :--- | :--- |
| **Plugin** | `plugin:data-scistat-hub` | `data + tools → data + analysis + document` | 标本级清洗表、独立患者聚合表、字段缺失率审计表、SCI Table 1、效应量检验图与审计文稿 |
| **Plugin** | `plugin:evidence-verifier-sync` | `literature + data + tools → data + document` | 逐例显式证据核验中间表、指南引证关联与冲突复核报告 |
| **Plugin** | `plugin:ctgov-cohort-bridge` | `browser + data → browser + data + literature + document` | ClinicalTrials 注册试验表、网页收藏、方案证据主张与匹配简报 |
| **Plugin** | `plugin:document-asset-harvester` | `document → data + literature` | 从研究文稿和 DOCX/MD/TXT 附件反向提取的数据表与 DOI 文献 |
| **Skill** | `builtin:proactive-stat-workbench` | `data → data → analysis → data → document` | 完整清洗 + 去重 + 四维统计图表 + 汇总表落库 + 统计报告文稿 |
| **Skill** | `builtin:six-library-closed-loop` | 六库全贯通 | 一次打通全部六个库并输出总览报告 |
| **Skill** | `builtin:manuscript-stats-audit` | `document + analysis + data → data + document` | Nature 统计报告规范核查清单表与整改建议文稿 |
| **Skill** | `builtin:statistical-figure-review` | `analysis → data` | 图表质控派生表与组间比较图重绘。修改坐标、单位或中文显示时参照 [统计图审查与重绘](../statistical-figure-review/SKILL.md)。 |
