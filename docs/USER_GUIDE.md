<p align="left">
  <img src="../website/assets/brand/favicon.svg" width="52" alt="ClinSaber Emblem" />
</p>

# ClinSaber v1.0.1 · Complete User Guide & Button-by-Button Reference

**Language**: **English** | [简体中文](./USER_GUIDE.zh-CN.md)  
**Back to Repository Home**: [README.md](../README.md) · **Official Website**: [https://arislan-x.github.io/clinsaber/guide.html](https://arislan-x.github.io/clinsaber/guide.html)  
**Practice Dataset**: [`examples/synthetic_demo_cohort.csv`](../examples/synthetic_demo_cohort.csv) *(54 synthetic specimen rows across 42 synthetic patients `SYN_PT_001`–`SYN_PT_042`; zero real patient data)*

---

## Contents

- [Part I · 10-Minute End-to-End Quickstart Walkthrough](#part-i--10-minute-end-to-end-quickstart-walkthrough)
- [00 · Global Shell & Directory — Global Four-Pane Shell, Project Rail & Scoped Asset Directory](#sec-shell)
- [01 · Data Workspace — Workspace 01 · Data (`数据库 / Data`) — Living Git Tables & Patient-Unit Guardrails](#sec-data)
- [02 · Literature & Zotero — Workspace 02 · Literature (`文献库 / Literature`) — Zotero Sync & Explicit Evidence Claims](#sec-literature)
- [03 · R 4.6.2 Statistics — Workspace 03 · Statistics (`统计分析 / Statistics`) — 20 R 4.6.2 Presets, Interactive Canvas & Vector Export](#sec-statistics)
- [04 · Manuscript Studio — Workspace 04 · Manuscript (`文稿 / Manuscript`) — 1:1 Bilingual Mirror, Multi-Format Studio & `HTTP 409` Gate](#sec-manuscript)
- [05 · Evidence Browser — Workspace 05 · Browser (`浏览器 / Browser`) — Biomedical Identifiers, Trial Table Harvesting & Verified DOIs](#sec-browser)
- [06 · Specialist Tools — Workspace 06 · Tools (`工具库 / Tools`) — 6 Specialist Instrument Benches, Cross-Library Pipelines & Open Tool-Packs](#sec-tools)
- [07 · AI Agent, Co-Pilot & Forge — Right Drawer · ClinSaber Research Agent, Three Autonomy Modes & AI Skill Forge](#sec-agent)
- [08 · Settings, MCP & FAQ — Global Settings Modal (5 Tabs), Hospital Privacy Controls, External MCP & Troubleshooting](#sec-settings)

---

## Part I · 10-Minute End-to-End Quickstart Walkthrough

### Step 01 · Launch ClinSaber in 30 Seconds (Desktop App Window + Any Web Browser)

Extract `ClinSaber-v1.0.1-Windows-x64.zip` to a local folder (such as `D:\ClinSaber`—do not run directly inside a temporary archive preview) and double-click **`Start-ClinSaber.cmd`**. ClinSaber starts its bundled portable Node.js 24 and R 4.6.2 engines on `127.0.0.1:4311` and opens a standalone **Windows desktop application window**—and once running, in addition to the standalone app window, you can also open **`http://127.0.0.1:4311`** in **any web browser** (Edge, Chrome, Firefox, etc.) to browse and operate the full workstation interchangeably on the exact same live local workspace. No Python, R, Docker, or LLM API key is required: **Manual** mode gives full visual access offline. Click **`Settings / 设置`** (bottom-left) anytime to switch **English / 简体中文** and **Light / Dark** themes.

### Step 02 · Import the Synthetic Practice Cohort & Deduplicate Patients (`01 · Data`)

Open the **`Data / 数据库`** tab and click **`Import (.xlsx/CSV) / 上传表格 (.xlsx/CSV)`** (or the `+` upload icon next to *Shared Databases*). Select `examples/synthetic_demo_cohort.csv` (`54` specimen rows across `42` synthetic patients, `SYN_PT_001`–`SYN_PT_042`), choose **`🔒 Shared private database`** (enables `Schema-Only / 明细不出域` protection by default) with *Also add to this project's tables* checked, and click **`Import / 确认导入`**. Next, open the imported project table and click **`Clean & Dedup / 清洗去重`** → keep `patient_id` selected → run. ClinSaber extracts numeric TMB values from free text, collapses repeat biopsies from `54` rows into an independent **`42`-patient intermediate table (`Cleaned / 中间表`)**, and records an automatic Git commit.

### Step 03 · Filter Inclusion Rules & Run Dual-Track R 4.6.2 Statistics (`03 · Statistics`)

On the `42`-patient cleaned table, click **`Filter / 纳入筛选`**, add rule `enrolled = Yes` (`39` enrolled patients), and click **`Apply criteria / 应用纳入标准`**. Then click **`Analyze / 统计分析`** directly on the table header: (1) select preset **`SCI Stratified Baseline Table 1 (table1_sci)`** with Group = `treatment_group` and click **`Run R analysis / 运行 R 分析`**; (2) click **`+ New R Analysis / 新建 R 统计`** and run **`Kaplan–Meier Survival Analysis (survival)`** with Group = `treatment_group`, Time = `os_months`, Event = `os_event`. Notice how ClinSaber verifies independent patient units before computing inferential P values, renders interactive vector plots (click titles, axes, or series colors on the canvas to restyle), exports `.svg` / `.png` / `.pptx` / `.ai` / `.pzfx`, and precipitates **`Derived / 派生表`** summaries back to *Data*.

### Step 04 · Sync Literature & Run Specialty Guideline Rule Verification (`02` & `06`)

Switch to **`Literature / 文献库`**, click **`Add / Zotero Sync / 添加 / Zotero 同步`**, and either query PubMed/DOI (e.g. `WHO CNS5 2021 glioma`), sync your local Zotero desktop library (`~/Zotero/zotero.sqlite` zero-lock read), or import a `.bib` / `.ris` file. Next, open **`Tools / 工具库`** → **`Workstations (6) / 专科仪器台 (6)`** → **`Evidence Verifier / 显式证据核验器`**, pick your cleaned cohort table, keep **`Rule Pack: Auto-detect by Schema`** (`neuro-oncology-cns5`), and click **`Run Evidence Verification / 执行显式证据核验`**. ClinSaber flags the synthetic cases where `IDH_mutant` + `CDKN2A/B Homozygous_Deletion` was misrecorded as `Grade_3` (`Conflict`) and where `CDKN2A/B` was `Untested` (`Incomplete Workup`, never silently treated as negative), then saves a verified intermediate table via **`Precipitate Verified Table / 沉淀核验结果至数据库中间表`**.

### Step 05 · Bind to a 1:1 Bilingual Manuscript & Experience the `HTTP 409` Freshness Gate (`04`)

Open **`Manuscript / 文稿`**, click **`New Document / 新建文稿`** to create a rich manuscript, and turn on **`1:1 Bilingual View / 1:1 双语对照`** for side-by-side Chinese ↔ English editing and citation insertion (`Insert Citation / 插入引文`). Return to **`Statistics / 统计分析`**, select your manuscript in the bottom binding bar, and click **`Link figure & snapshot to manuscript / 链接图表与快照至文稿`**. **Now test ClinSaber's signature lineage safeguard**: go back to **`Data / 数据库`**, change one patient's `enrolled` cell from `Yes` to `No` (or adjust `Filter`), and immediately try clicking **`Export Word (.docx) / 导出 Word (.docx)`** in *Manuscript*. ClinSaber intercepts the outdated export (`HTTP 409 STALE_DELIVERY`), highlights the exact stale analysis block while leaving your handwritten prose untouched, and lets you click **`Recalculate and sync / 重算并同步`** (or **`Retry after updating / 更新后重试`**) to refresh the bound R numbers cleanly before exporting `.docx`!

---

## Part II · Complete Page-by-Page & Button-by-Button Reference

<a id="sec-shell"></a>

### Global Four-Pane Shell, Project Rail & Scoped Asset Directory

<p align="center">
  <img src="../website/assets/plates/app-data-workspace.png" width="100%" alt="Global Four-Pane Shell, Project Rail &amp; Scoped Asset Directory" />
</p>

ClinSaber uses a unified four-column layout so data tables, R figures, manuscripts, and AI assistance stay visible without window-switching: (1) Far-left **Projects & Sessions Rail**, (2) **Scoped Asset Directory**, (3) **Center Six-Workspace Canvas**, and (4) Far-right **Research Agent & Co-Pilot Drawer**.

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Projects & Sessions / 项目与会话** | Top-left icon button | Collapses or expands the far-left project & chat-session sidebar to maximize table or manuscript width. |
| **New Project (+) / 新建项目 (+)** | Project rail header | Opens the *New research project* modal (`Project name` + `Research topic / notes`). Each project isolates its own cohort subsets, analyses, manuscripts, and audit logs while sharing cross-project root databases. |
| **New Session (+) / 新建会话 (+)** | Hover on any project row | Creates a separate AI conversation thread inside that project; right-click any project or session to `Duplicate project / 创建课题副本`, `Rename / 重命名`, `Move to project… / 移动到项目…`, or `Delete / 移除`. |
| **Settings / 设置** | Bottom-left of project rail | Opens the 5-tab global *Settings* modal (Theme, Language, Bilingual pair direction, Cloud/Local LLM API keys, External MCP bridge, and `Schema-Only` data privacy controls). |
| **Asset Directory / 资产目录 (Folder & Columns icons)** | Top workspace tab strip (left) | Shows or hides the second-column asset tree (`Hide directory / 收起目录树加宽画布`). Drag the vertical divider between panes to resize, or double-click the divider to restore default width. |
| **Six Workspace Tabs / 六大工作空间标签** | Top navigation bar | Switches the center canvas and scoped directory between **`Data / 数据库`**, **`Literature / 文献库`**, **`Statistics / 统计分析`** (displays an amber dot when upstream edits make `N` analyses stale), **`Manuscript / 文稿`**, **`Browser / 浏览器`**, and **`Tools / 工具库`**. |
| **Refresh / 刷新资产** | Top workspace tab strip (right) | Reloads workspace catalog state immediately after external CLI (`scripts/clinsaber-cli.mjs`) or external MCP agent operations. |
| **Deliver / 站内发信** | Top-right station bar | Opens *In-Station Mail & Package Delivery*: configure SMTP (`SMTP Setup / 配置 SMTP`), attach manuscripts/plots/tables, or click **`Export .eml Bundle / 下载多附件 .eml 包`**. Built-in PHI gate automatically blocks raw private patient tables unless de-identification & IRB authorization are explicitly attested. |
| **Audit Trail / 修改记录** | Top-right station bar | Opens *Project Audit Trail & Why-Not Logs* with 3 tabs: **`Asset History / 资产修改记录`** (every human & AI operation), **`Checkpoint Why-Not / 核验与纠偏 Why-Not`** (clinician approval/rejection rationales), and **`Research Sparks / 灵感与数据线索`**. |
| **Archive Project / 归档当前课题** | Top-right station bar | Moves the active project into *Archived projects* at the bottom of the left sidebar (restorable anytime via **`Restore / 恢复`**) while keeping shared raw databases and literature intact. |
| **Asset Right-Click Menu & Drag-to-Chat / 资产右键菜单与拖拽引用** | Any item in Asset Directory | Right-click any table, paper, figure, or document to `Rename / 重命名`, `Duplicate / 创建副本`, `New subfolder / 新建子目录`, `Move to folder… / 移动到目录…`, `Publish to Shared Databases / 发布至共享数据库`, `Enable read-only protection / 开启只读保护`, `Enable privacy mode (no row-level egress) / 开启隐私保护（明细不出域）`, or `Quote to assistant / 引用到助手` (you can also drag any item straight into the right chat box). |

<a id="sec-data"></a>

### Workspace 01 · Data (`数据库 / Data`) — Living Git Tables & Patient-Unit Guardrails

<p align="center">
  <img src="../website/assets/plates/app-data-workspace.png" width="100%" alt="Workspace 01 · Data (`数据库 / Data`) — Living Git Tables &amp; Patient-Unit Guardrails" />
</p>

Workspace 01 separates **Shared Multi-dimensional Databases** (clean department-wide master cohorts in the upper directory) from **Project Tables** (study-specific subsets, `Cleaned / 中间表` patient rollups, and `Derived / 派生表` statistical tables in the lower directory). Both humans and AI edit under `expected_version` optimistic locking and cell-level Git history.

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Import Public / 导入公共库 · Import Private / 导入私有库** | Shared Databases overview & directory `+` | Opens the *Import data table* dialog for `.xlsx`, `.xls`, `.csv`, or `.tsv` files. Choose among 3 tiers: **`📁 Current project tables only`**, **`🔒 Shared private database`** (enables `Schema-Only` zero-row-egress protection by default; recommended for hospital data and cohorts > 5,000 rows), or **`🌍 Shared public reference database`** (read-only by default, e.g. TCGA/CGGA). |
| **Link Source / 从数据库引入 · Import (.xlsx/CSV) / 上传表格** | Project Tables overview | Links an existing Shared Database into the current research project without duplicating raw files, or uploads a study-specific spreadsheet directly. |
| **Clean & Dedup / 清洗去重** | Active table primary toolbar | Opens *Clean and roll up by patient*: automatically detects (or lets you pick) the patient identifier column (e.g. `patient_id`), standardizes text-embedded numbers (e.g. `TMB 6.4 mut/Mb` → numeric), precipitates an independent **patient-level intermediate table (`Cleaned / 中间表`)**, and commits to built-in Git so repeat specimens never cause statistical pseudoreplication. |
| **Create Project Table (N) / 以所选 N 例建项目表 · Sub-table (N) / 存为子表 (N)** | Active table primary toolbar (after ticking row checkboxes) | Tick checkboxes on the left of rows (or the header select-all checkbox) and click to materialize the selected cases into a traceable sub-cohort table. |
| **Columns / 列视图** | Active table primary toolbar | Opens *Configure project table columns & order*: hide irrelevant columns, reorder fields via **`Move up / 上移`** & **`Move down / 下移`**, or click **`Show all raw columns / 恢复展示全部原始列`** → **`Save column view / 保存列视图`**. Only changes this view/export; underlying raw database columns remain 100% intact. |
| **Filter / 纳入筛选** | Active table primary toolbar | Opens *Set cohort inclusion criteria*: filter by `Group / 分组`, `Minimum age / 最小年龄`, and unlimited custom rules (`+ Add rule / 添加条件` with `=`, `≠`, `≥`, `≤`, `contains text`, `is true / not empty`, `is false / empty`). Clicking **`Apply criteria / 应用纳入标准`** updates downstream lineage freshness automatically! |
| **Analyze / 统计分析** | Active table primary toolbar (primary button) | Launches the *New rigorous biostatistical analysis* R 4.6.2 modal pre-bound to the current table. |
| **Git History Pill (`main · vN`) / Git 版本胶囊** | Compliance sub-toolbar below table header | Opens *Git version control*: switch or create branches (`New branch / 新建分支`, e.g. `strict-criteria`), write milestone commits & tags (`Commit / 提交版本`, `Add tag / 打标签`), inspect cell-by-cell **`Visual diff / 可视化变更对比`** or **`Snapshot preview / 当时快照预览`**, and **`Safely roll back to this commit / 安全回滚到此提交版本`**. |
| **Local only (`Schema-Only`) ↔ Full access / 明细不出域 ↔ 允许AI读行** | Compliance sub-toolbar pill | Toggles the ACRI PHI privacy gate on this table. Under **`Local only / 明细不出域` (`schema_only`)**, cloud LLMs only see column names/types and locally computed R aggregate summaries—**zero raw patient rows ever leave your computer**. |
| **Read-Only ↔ Editable / 只读 ↔ 可编辑** | Compliance sub-toolbar pill | Locks a baseline or reference table against accidental cell edits (double-clicking a cell shows `Read-only protection / 只读保护中`), or unlocks it for inline double-click cell editing. |
| **Linked analyses / 查看关联分析 · Search… / 搜索记录… · Follow-up status / 随访状态** | Table sub-toolbar | Jump straight to any R statistical figure bound to this table, instant-filter rows by keyword, or filter clinical follow-up progress (`All / Pending 待随访 / Needs info 需补充 / Complete 已完成`). |
| **+ Row / + 行 · + Col / + 列 · Export Excel (.xlsx) · Export CSV** | Table sub-toolbar (right) | Append a new case record (`+ Row`), add a typed variable column (`+ Col`: Text/Category, Number, Boolean, Date), or export the active filtered view as standard `.xlsx` or `.csv`. |

<a id="sec-literature"></a>

### Workspace 02 · Literature (`文献库 / Literature`) — Zotero Sync & Explicit Evidence Claims

<p align="center">
  <img src="../website/assets/plates/app-literature-zotero.png" width="100%" alt="Workspace 02 · Literature (`文献库 / Literature`) — Zotero Sync &amp; Explicit Evidence Claims" />
</p>

Workspace 02 manages shared and project-scoped references, links directly to your local Zotero desktop library without database lock conflicts, and turns papers from passive PDFs into machine-verifiable **Explicit Evidence Claims** (`In-Use Guideline` vs `Exploratory`).

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Add / Zotero Sync / 添加 / Zotero 同步** | Literature header primary button | Opens the 4-tab *Literature & Zotero Hub*: (1) **`PubMed / DOI`** live search & abstract fetch → `Add Reference / 纳入文献库`; (2) **`Local Zotero / 本机 Zotero 直连`** zero-lock SQLite reader (`Select Zotero collection`, `Filter`, `Sync (N) / 一键同步`, `Import / 单篇导入`, plus **`Push to Zotero Desktop via 127.0.0.1:23119`**); (3) **`Import .bib / .ris`** file parser; (4) **`Manual / 手动录入`**. |
| **Evidence Graph / 证据图谱** | Literature header bar | Switches from the reference table to the interactive **`Explicit Evidence Network / 显式文献证据关系图谱`**, visualizing how guidelines, trials, and biomarker papers support, refine, or supersede one another. |
| **Export .bib / 导出 .bib · Search literature / 搜索文献** | Literature header bar | Exports active references as standard BibTeX (`.bib`) for Zotero or LaTeX, or filters instantaneously by CiteKey (e.g. `Louis 2021`), abstract keywords, journal, DOI/PMID, or extracted claims. |
| **Copy Cite / 复制引文 · Cite in Manuscript / 插入当前文稿** | Reference detail inspector | Copies a formatted Nature/Vancouver citation string to the clipboard, or inserts the citation anchor directly into your active manuscript in Workspace 04. |
| **Refresh Metadata / 刷新元数据 · Fetch Abstract via PubMed/DOI / 自动补全摘要** | Reference detail inspector (Abstract header) | Queries PubMed and Crossref to backfill or update missing structured abstracts, journal volume/pages, and verified DOIs. |
| **Inclusion Status / 文献纳入状态 · Evidence Tier / 证据属性** | Reference detail dropdowns | Marks whether a paper is **`Included`** (auto-exported to manuscript bibliography), **`Pending`**, or **`Excluded`**, and classifies its clinical authority as **`Clinical Guideline / In-Use (在用标准)`** vs **`Exploratory Evidence (在野探索)`**. |
| **Extract Claim / 提炼证据主张 (+ Add Claim / 新增主张)** | Reference detail inspector | Records structured clinical rules from the paper (Clinical Criterion statement, In-Use vs Exploratory tier, Positive/Conditional/Negative polarity, Diagnosis/Biomarker/Prognosis/Response domain, and target population) used by the *Evidence Verifier*. |
| **Add to Folder / 归入课题文献夹 · Link Paper / 建立文献关联** | Reference detail inspector | Files the same reference into multiple project folders without duplication, or creates typed citation/evidence links between two papers with clinical notes. |

<a id="sec-statistics"></a>

### Workspace 03 · Statistics (`统计分析 / Statistics`) — 20 R 4.6.2 Presets, Interactive Canvas & Vector Export

<p align="center">
  <img src="../website/assets/plates/app-r-statistics.png" width="100%" alt="Workspace 03 · Statistics (`统计分析 / Statistics`) — 20 R 4.6.2 Presets, Interactive Canvas &amp; Vector Export" />
</p>

Every statistical test runs locally inside ClinSaber's bundled portable **R 4.6.2** engine. Before computing inferential P values, ClinSaber checks independent patient units (blocking un-deduplicated repeat specimens unless a mixed-effects model `mixed_repeated` is chosen), pairs parametric and non-parametric tests with effect sizes and 95% CIs, and keeps every chart bound to its source cohort SHA-256 fingerprint.

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **+ New R Analysis / 新建 R 统计** | Statistics overview & directory `+` | Opens *New rigorous biostatistical analysis* with **20 built-in R 4.6.2 presets**: `Cohort Baseline (baseline)`, `SCI Stratified Table 1 (table1_sci)`, `CONSORT/STROBE Flow (consort_flow)`, `Group Hypothesis Test + Hedges' g (hypothesis_test)`, `Contingency Chi-sq / Exact Fisher + OR (contingency)`, `Logistic Forest Plot (logistic_forest)`, `ROC Curve & Optimal Cut-off (roc_auc)`, `Correlation Heatmap + BH-FDR (correlation_matrix)`, `Linear Mixed-Effects LMM & ICC (mixed_repeated)`, `Kaplan–Meier Survival (survival)`, `Multivariable Cox Forest (cox_forest)`, `Descriptive`, `Histogram`, `Boxplot`, `Scatter`, `Bar`, `Line`, `Density`, `ECDF`, and `Custom R Script (custom)`. |
| **Auto-recalculate & Auto-precipitate checkboxes / 自动后台重算与自动沉淀派生表** | Bottom of New/Edit Analysis modal | Enable *Recalculate in background when source table changes* (`autoSync`) to keep figures fresh automatically, and *Save summary table back into derived tables of Data* (`persistIntermediate`) so Table 1 / HR / OR results become versioned database tables. |
| **Parameters / 参数配置 · Re-run now / 立即重算 · Source table / 来源项目表 (`Open table / 查看表`)** | Active analysis top bar | Re-open variable/group settings, force an immediate R 4.6.2 recomputation (clearing any `stale` badge), switch the bound cohort table, or jump straight back to the source spreadsheet. |
| **Interactive Figure Hotspots & Style Studio / 画布热区原地改字与外观面板** | Directly on chart & right-hand studio toggle | Click any **title**, **X/Y axis**, **caption**, or **data series** directly on the vector figure to edit labels, measurement units, axis min/max (`Auto` or custom), or hex colors in place. Toggle the right-hand *Style Studio* to switch journal color palettes, toggle 7 layers (`X-Axis`, `Y-Axis`, `Gridlines`, `Data Marks`, `Stats / P-Value`, `Sample n`, `Caption`), change axis frame style, aspect ratio, or click **`Reset Style / 恢复默认外观`**. |
| **Save summary table / 沉淀统计汇总表 · Save model-derived table / 沉淀模型派生明细表 · Download CSV** | Below figure canvas | Materializes `summary.csv` (e.g. publication Table 1 or Cox HR table) or patient-level model predictions into Workspace 01 *Data* (`Derived / 派生表`), or downloads the exact input cohort snapshot and R output table as `.csv`. |
| **5 Publication Figure Exports (`.svg` · `.png` · `.pptx` · `.ai` · `.pzfx`)** | Export figure and project strip | One-click export into **`.svg`** (pure scalable vector), **`.png`** (high-DPI raster), **`.pptx`** (native editable PowerPoint vector shapes—not a flat pasted image!), **`.ai`** (Adobe Illustrator vector), and **`.pzfx`** (GraphPad Prism project file with embedded data table!). |
| **View / edit R script / 查看 / 编辑 R 脚本** | Script drawer toggle | Expands the full reproducible R 4.6.2 script executed for this figure so biostatisticians can audit or customize every line and re-run directly. |
| **Select a manuscript + Link figure & snapshot to manuscript / 链接图表与快照至文稿** | Bottom manuscript binding bar | Binds this figure, its quantitative R summary snapshot, and its source cohort SHA-256 lineage directly into a target manuscript in Workspace 04. |

<a id="sec-manuscript"></a>

### Workspace 04 · Manuscript (`文稿 / Manuscript`) — 1:1 Bilingual Mirror, Multi-Format Studio & `HTTP 409` Gate

<p align="center">
  <img src="../website/assets/plates/app-bilingual-manuscript.png" width="100%" alt="Workspace 04 · Manuscript (`文稿 / Manuscript`) — 1:1 Bilingual Mirror, Multi-Format Studio &amp; `HTTP 409` Gate" />
</p>

Workspace 04 combines a 1:1 side-by-side Chinese ↔ English academic manuscript editor with native previewers for `.pptx` slide decks, `.pdf`, `.html`, `.md`, and `.txt`. Bound R statistical blocks sit inside dashed lineage zones while your free-written clinical interpretation outside those zones is never silently overwritten.

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **New Document (`Native` / PPTX / HTML / MD / TXT) · Import File · Convert to Native Manuscript / 转为原生研究文稿** | Manuscript overview, directory `+` & `.docx` preview bar | Create a live **Native Research Manuscript (`Native / 原生`)**, Presentation Deck (`.pptx`), HTML page, Markdown note, or plain text file; import local `.docx`/`.pptx`/`.pdf`/`.md`/`.html` files; click **`Convert to Native Manuscript / 转为原生研究文稿`** on any imported `.docx` to convert its headings, lists, and tables cleanly (stripping Word track-change deletions & Zotero field codes while keeping the original `.docx` intact, or letting AI edit `.docx`/`.pptx` in place via `office_file_edit`); or batch-harvest tables and DOIs into *Data* and *Literature*. |
| **1:1 Primary ↔ Secondary Bilingual Studio (`Primary → Secondary` · `Swap` · Single-Block Sync · `⇄ Align peer`)** | Manuscript top toolbar & bilingual bar | Splits the canvas into equal-rights **Primary** and **Secondary** WYSIWYG sheets (headings, paragraphs, three-line tables, numbers, and `[1]` citations aligned `1:1` with language-aware pairing such as `zh ↔ en` or `ja ↔ zh`). Supports progressive SSE wave auto-sync with a **SHA-256 paragraph cache** (`0 ms` reuse on unchanged blocks), **single-paragraph surgical sync** (updating only the edited block without overwriting hand-polished neighbors), one-click **Primary ↔ Secondary swap**, and abbreviation-safe **Reading Assist** (hover/click `1:1`/`1:2` sentence highlight + **`⇄ Align peer / 对侧跳至此处`**). |
| **Git History / Git 版本 · Export Primary or Secondary (`DOCX` / `HTML` / `MD`)** | Manuscript top toolbar (right) | **`Git History`** opens branch, commit, line-level diff, and rollback controls. The export menu lets you export either the **Primary** or **Secondary** manuscript independently to Downloads and/or Project Assets—automatically checked by `server/freshness.mjs` so any stale upstream data or unsynced R analysis triggers the **`HTTP 409` Stale Delivery Dialog** before export! |
| **Bold · Italic · Heading 2 · List · Insert Citation / 插入引文 · Citation style** | Formatting & citation toolbar | Rich formatting controls plus one-click **`Insert Citation / 插入引文`** from your project Literature library, automatically maintaining the numbered **`References / 参考文献`** list (e.g. Vancouver numbered style) at the end of the manuscript. |
| **Extract Table to DB / 表格落入数据库** | Formatting & citation toolbar | Detects structured tables pasted or drafted inside the manuscript and precipitates them directly into Workspace 01 *Data* as versioned project tables. |
| **AI Prose Lineage Verification / AI 正文血缘核验** | Formatting & citation toolbar | Cross-checks numbers written manually in your free prose and hand-typed tables against the ground-truth R 4.6.2 statistical lineage snapshots, surfacing an *AI Prose Lineage Verification Report* whenever manual text drifts from the latest R results. |
| **Lineage Chips (`Source table` · `Trace R script`) & `Recalculate and sync / 重算并同步`** | Bound R statistical blocks inside manuscript | Every bound figure/table block displays clickable provenance chips jumping back to its exact R run and source table. When upstream edits mark a block stale, click **`Recalculate and sync / 重算并同步`** (or **`Sync manuscript values / 同步文稿数值`**) to re-run R 4.6.2 and refresh the bound snapshot in one click. |
| **Native PPTX Stage & Multi-Format File Previewer (`Slide / Scroll` · `Presentation theme`)** | When opening `.pptx` / `.md` / `.html` / `.pdf` files | For `.pptx` decks: switch **`Slide / 单页放映`** vs **`Scroll / 连续纵览`**, navigate with arrow keys, switch the deck's **`Presentation theme / 幻灯片配色母版`**, and download `.pptx`. For `.md` / `.html`: switch **`Visual Read`**, **`Source`**, **`Split Preview`**, jump to **`Compiler IDE / 编译器台`** or **`Open in Browser / 浏览器库浏览`**. |
| **Stale Delivery Interception Dialog (`HTTP 409`) / 过期数值交付拦截弹窗** | Triggered automatically on `.docx` / `.pptx` / mail delivery when stale | Lists every outdated R analysis or unsynced manuscript block so outdated numbers never slip out unnoticed. Click **`Retry after updating / 更新后重试`** to recompute & resync automatically, or document an explicit PI-confirmed rationale if exporting a historical version intentionally. |

<a id="sec-browser"></a>

### Workspace 05 · Browser (`浏览器 / Browser`) — Biomedical Identifiers, Trial Table Harvesting & Verified DOIs

<p align="center">
  <img src="../website/assets/plates/app-evidence-browser.png" width="100%" alt="Workspace 05 · Browser (`浏览器 / Browser`) — Biomedical Identifiers, Trial Table Harvesting &amp; Verified DOIs" />
</p>

Workspace 05 brings PubMed, Crossref DOIs, ClinicalTrials.gov (`NCT` IDs), GEO (`GSE` series), and online clinical guidelines inside the workstation so web tables and citations precipitate directly into *Data*, *Literature*, and *Manuscript* with provenance URLs attached.

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Address / Biomedical Query Bar + `Go / 访问`** | Browser top bar | Type any `https://` URL, `DOI` (e.g. `10.1093/neuonc/noab106`), `PMID`, `NCT` clinical trial number, `GSE` accession, or medical search terms and click **`Go / 访问`** (or click the built-in quick examples for PubMed WHO CNS5 and ClinicalTrials table extraction). |
| **Bookmark / 收藏 · External / 外置打开 · Clip to a project manuscript / 摘录为项目研究文稿** | Browser page action bar | Saves the current database or guideline page into project bookmarks, opens it in your system browser, or clips the extracted clean article content into Workspace 04 *Manuscript* with source URL & access timestamp. |
| **Save table to database / 沉淀此表至数据库** | Structured tables detected panel | Automatically parses structured HTML/clinical-trial tables on the visited page (previewing row count, column count, and field names) and precipitates any table into Workspace 01 *Data* (`stage: raw`) in one click. |
| **Add to library / 纳入文献库 · Add DOI / 入库 DOI** | Detected paper & DOI chips | Verifies detected DOIs against Crossref/PubMed metadata before adding to Workspace 02 *Literature*. If a DOI cannot be verified online, ClinSaber refuses silent fabrication and asks whether to cancel or explicitly mark **`Add as an unverified entry / 仍添加为「未核实」条目`**. |

<a id="sec-tools"></a>

### Workspace 06 · Tools (`工具库 / Tools`) — 6 Specialist Instrument Benches, Cross-Library Pipelines & Open Tool-Packs

<p align="center">
  <img src="../website/assets/plates/app-clinical-tools.png" width="100%" alt="Workspace 06 · Tools (`工具库 / Tools`) — 6 Specialist Instrument Benches, Cross-Library Pipelines &amp; Open Tool-Packs" />
</p>

Workspace 06 features three top segments—**`Workstations (6) / 专科仪器台 (6)`**, **`Six-Library Pipelines / 六库流水线插件`**, and **`Open Tool-Packs / 开放工具包架 (tool-packs/)`**—turning local gigapixel pathology slides, DICOM CT/MRI series, VCF/MAF genomics files, and declarative specialty guideline rules into structured patient-level tables ready for R 4.6.2.

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **① Digital Pathology WSI Virtual Microscope / 数字病理 WSI 虚拟显微镜与形态学台** | `Workstations (6)` → WSI tile | Streams local `.tar` / `.svs` / `.tif` / `.ndpi` gigapixel slides (`Load Slides / 读取切片`) without cloud upload. Controls: **`Pan Stage / 平移载物台`**, **`ROI Digital H-Score / ROI 数字 H-Score 框选`** (computes 0–300 H-Score), 5 optical-density channels (**`Brightfield`**, **`Hematoxylin H-OD`**, **`DAB Chromogen`**, **`Eosin Stroma`**, **`Tissue Mask`**), **`Fit / 全景`**, **`Reset View / 复位视野`**, PiP macro navigator, multi-stain slide tray, and patient-deduplicated morphometry precipitation (**`Open Cohort in Data Library →`**). |
| **② DICOM PACS Viewer & Radiomics / DICOM 医学影像 PACS 阅片与定量台** | `Workstations (6)` → DICOM tile | Parses local `.dcm` CT/MRI series (**`Open .dcm Series`** / **`Scan Folder`**). Tools: **`W/L Drag / 拖拽调窗`**, **`1D RECIST / 单径 RECIST`** mm caliper, **`2D RANO / 正交双径 RANO`** perpendicular caliper, **`Ellipse ROI / 椭圆 ROI 测值`** (HU histogram), 7 window presets (**`Brain`**, **`Stroke`**, **`Subdural`**, **`Soft`**, **`Lung`**, **`Bone`**, **`Invert`**), **`Clear measurements`**, bottom **`Baseline vs Follow-up RECIST / RANO Calculator`** (`Copy measurements`), and radiomics table precipitation (**`Open Radiomics Table →`**). |
| **③ IGV Multi-Track Genome Browser / IGV 多轨基因组浏览器与变异处理台** | `Workstations (6)` → IGV tile | Loads local `.vcf` / `.seg` / `.bed` / `.maf` files (**`Load .vcf / .seg / .bed / .maf`**), jumps to any genomic locus or **`Driver Loci / 临床热点位点`** chip (`Go / 跳转`, `Pan Left/Right`, `Zoom In/Out`), sets capture **`Panel size (Mb)`** for TMB estimation, inspects the **`Cohort OncoPrint Matrix`** & **`VCF/MAF Variant Calls`** tabs, and precipitates patient-level molecular cohorts (**`Open Molecular Cohort →`**). |
| **④ Evidence Verifier / 显式证据核验器** | `Workstations (6)` → Evidence Verifier tile | Select a cohort table and a declarative specialty JSON rule pack (`packs/*.json`: Neurosurgery WHO CNS5, Solid-Tumor RECIST/Biomarkers, Cardiology HF/PGx, Critical Care Sepsis-3, or `Auto-detect by Schema`), click **`Run Evidence Verification`**, inspect per-case four-state verdicts (`Consistent`, `Conflict`, `Borderline QC`, `Incomplete Workup`) with linked guideline citations, and click **`Precipitate Verified Table`**. |
| **⑤ RStudio IDE / RStudio 统计编程台** | `Workstations (6)` → RStudio IDE tile | Interactive R 4.6.2 IDE bound to any selected project cohort `d`: insert column references via clickable **`Dataframe environment variables`** chips, load starter templates (`Group Summary`, `KM Survival`, `Correlation`), press **`Run Script (Ctrl+Enter) / 试跑脚本`**, inspect **`Plots`**, **`Summary Frame (summary.csv)`**, and **`R Console`**, then click **`Save & Precipitate / 存入统计库并落表`** or **`Save as Skill / 固化为 Skill`**. |
| **⑥ Source & Markup Compiler / 源码与标记语言编译器** | `Workstations (6)` → Compiler tile | Split-pane live editor for project `.md`, `.html`, and `.txt` files: create files (`New File / 新建源码`), edit with line numbers (`Save (Ctrl+S)`), preview live rendered output in a sandboxed pane, **`Open in Browser / 在浏览器库打开`**, or **`Bookmark / 收藏渲染页`**. |
| **Six-Library Pipelines & Open Tool-Packs / 六库流水线插件与开放工具包架** | Top segments 2 & 3 in `Tools` | **`Six-Library Pipelines`** runs end-to-end automated workflows across Data → Literature → R → Manuscript with direct jump buttons to generated tables/plots/reports. **`Open Tool-Packs`** runs declarative `tool-pack.json` modules (**`Execute Pack & Precipitate`**) or mounts local hospital microservice connectors via **`Mount 127.0.0.1 Connector (JSON)`** → **`Validate & Mount`**. |

<a id="sec-agent"></a>

### Right Drawer · ClinSaber Research Agent, Three Autonomy Modes & AI Skill Forge

<p align="center">
  <img src="../website/assets/plates/app-bilingual-manuscript.png" width="100%" alt="Right Drawer · ClinSaber Research Agent, Three Autonomy Modes &amp; AI Skill Forge" />
</p>

The right-hand Research Agent drawer lets you delegate multi-step data cleaning, R modeling, literature verification, and bilingual drafting without surrendering scientific sovereignty. Every control sits directly around the composer box.

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **New Chat / 新建对话 · Collapse / Expand Agent / 收起或展开智能体面板** | Top-right of Agent drawer | Starts a fresh conversation context in the active project, or collapses the right drawer into a compact pill (**`Expand ClinSaber Agent`**) when you want full-screen manual table or manuscript editing. |
| **Autonomy Mode Pill (`Guided Auto` · `Ask at Checkpoints` · `Manual`) / 执行权限与协同模式** | Below chat input box (middle pill) | Click to switch among ClinSaber's 3 collaboration tiers: (1) **`Guided Auto / 引导自动`** (auto-executes tools and precipitates intermediate tables + Git commits); (2) **`Ask at Checkpoints (Co-Pilot) / 写前核验`** (pauses before cohort filters, deduplication, or protocol-defining mutations so the clinician approves or rejects); (3) **`Manual / 纯手动`** (no autonomous writes; full visual GUI workstation). |
| **Cognitive Anchor Card (`Approve / 批准执行` vs `Reject (Why-Not) / 驳回并记 Why-Not`)** | Appears inline in chat under Co-Pilot mode | Displays the exact target asset, proposed mutation parameters, and optimistic-lock version before execution. Type an optional clinical note or rejection rationale in *Review note or rejection rationale (Why-Not)…* and click **`Approve / 批准执行`** or **`Reject (Why-Not) / 驳回并记 Why-Not`** (permanently logged in *Audit Trail*). |
| **Skills & AI Forge (`⚡`) / 医疗科研 Skill 与 AI 锻造** | Below chat input box (left icon) | Opens the *Research Skills Menu*: run built-in skills (e.g. *Figure review / 图表质控* for CJK glyph, label clipping & sample-size checks) or saved custom skills; click **`Create Skill Manually… / 手动新建 Skill…`**; or open **`AI Forge Skill / Plugin… / AI 锻造专属 Skill / 插件…`** to synthesize, dry-run (**`Dry-Run Script`**), and sandbox-verify (**`Verify & Save`**) a new reusable R Skill or Cross-Library Pipeline Plugin against a real target table! |
| **Model & Reasoning Switcher Pill / 模型与推理强度切换** | Below chat input box (right of mode pill) | Switch in one click between any saved cloud or local Ollama model profile, adjust reasoning effort (`Provider default / Low / Medium / High`), or jump straight to *Settings → Models & API*. |
| **Referenced Workspace Assets & Send / Stop (`Enter`)** | Above & right of chat input box | Drag any table, paper, figure, or manuscript into the composer (or right-click `Quote to assistant`) to pin exact asset IDs as context chips (`×` removes a chip), type your research instruction, and click **`Send / 执行任务`** (or **`Stop / 中止执行`** while running). |

<a id="sec-settings"></a>

### Global Settings Modal (5 Tabs), Hospital Privacy Controls, External MCP & Troubleshooting

<p align="center">
  <img src="../website/assets/plates/app-clinical-tools.png" width="100%" alt="Global Settings Modal (5 Tabs), Hospital Privacy Controls, External MCP &amp; Troubleshooting" />
</p>

Click **`Settings / 设置`** at the bottom-left of the window to configure appearance, language, cloud or air-gapped local hospital GPUs, external coding agents via MCP, and per-database PHI egress locks.

| UI Button / Control (`English / 中文`) | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Tab 1 · General / 通用** | Settings modal → General | Switch **`Theme / 外观主题`** (`Light / 浅色` vs `Dark / 深色`), **`Language / 界面语言`** (`English` vs `简体中文`), and **`1:1 Bilingual Mirror Pair / 1:1 双语对照方向`** (`Chinese Left ↔ English SCI Right` vs `English Left ↔ Chinese Right`). |
| **Tab 2 · Models & API + Fast Manuscript Translation (`1-Click Deploy` Local MT)** | Settings modal → Models & API | Configure your **Primary Research Agent** via **`Quick Model Switcher`** cards (OpenAI, Anthropic, Gemini, DeepSeek, or local Ollama) or custom endpoints (`127.0.0.1`-only key storage; **`Save & Test`**). Below, configure **`Manuscript Translation / 文稿双语翻译`** independently (*Follow Primary*, *Local Fast Model*, or *Dedicated Cloud API*)—complete with GPU VRAM/RAM/disk pre-flight checks and **`1-Click Deploy / 一键部署并启用`** to pull, smoke-test, and activate a local zero-reasoning-overhead Ollama translation model! |
| **Tab 3 · External Agents & MCP / 外部智能体接管** | Settings modal → External Agents & MCP | Exposes ClinSaber's 62 typed ACRI tools over standard Model Context Protocol (`server/mcp.mjs`) and local HTTP self-discovery. Choose your client (Claude Desktop / Claude Code, OpenAI Codex, Cursor, Google Antigravity / Gemini CLI) and click **`Copy Connection Prompt / 复制接管指令`** to connect in seconds. |
| **Tab 4 · Data Controls / 数据与隐私** | Settings modal → Data Controls | Central dashboard listing every private cohort database with an instant **`Schema-Only (Zero Row Exposure) / Schema-Only 脱敏（明细不出域）`** vs **`Allow AI Row Inspection / 允许 AI 读取明细行`** selector, confirming all SQLite tables, R outputs, and Git commits reside strictly inside your local `.data/` folder. |
| **Tab 5 · System & Maintenance (`Stop` · `Reset` · `.data` Backup) / 系统维护与排障** | Settings → About & Release folder scripts | (1) **Stop background service**: double-click `Stop-ClinSaber.cmd`; (2) **Backup or migrate projects**: copy the `.data/` folder inside your ClinSaber directory while stopped; (3) **Factory reset clean sandbox**: double-click `Reset-Clean-Workspace.cmd`; (4) **Windows SmartScreen prompt on first launch**: click *More info (更多信息)* → *Run anyway (仍要运行)*; (5) **Custom local port**: set environment variable `CLINSABER_PORT=4320` before launching if port `4311` is occupied. |

