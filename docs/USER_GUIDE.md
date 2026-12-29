<p align="left">
  <img src="../website/assets/brand/favicon.svg" width="52" alt="ClinSaber Emblem" />
</p>

# ClinSaber v1.1.3 · Complete User Guide & Button-by-Button Reference

**Language**: **English** | [简体中文](./USER_GUIDE.zh-CN.md)  
**Back to Repository Home**: [README.md](../README.md) · **Official Website**: [https://arislan-x.github.io/clinsaber/guide.html](https://arislan-x.github.io/clinsaber/guide.html)  
**Practice Dataset**: [`examples/synthetic_demo_cohort.csv`](../examples/synthetic_demo_cohort.csv) *(54 synthetic specimen rows across 42 synthetic patients `SYN_PT_001`–`SYN_PT_042`; zero real patient data)*

---

## Contents

- [Part I · 10-Minute End-to-End Quickstart Walkthrough](#part-i--10-minute-end-to-end-quickstart-walkthrough)
- [00 · Global Shell & Directory — Global Four-Pane Shell, Project Rail & Scoped Asset Directory](#sec-shell)
- [01 · Data Workspace — Workspace 01 · Data — Living Git Tables & Patient-Unit Guardrails](#sec-data)
- [02 · Literature & Zotero — Workspace 02 · Literature — Zotero Sync & Explicit Evidence Claims](#sec-literature)
- [03 · R 4.6.2 Statistics — Workspace 03 · Statistics — 20 R 4.6.2 Presets, Interactive Canvas & Vector Export](#sec-statistics)
- [04 · Manuscript Studio — Workspace 04 · Manuscript — 1:1 Bilingual Mirror, Multi-Format Studio & `HTTP 409` Gate](#sec-manuscript)
- [05 · Evidence Browser — Workspace 05 · Browser — Biomedical Identifiers, Trial Table Harvesting & Verified DOIs](#sec-browser)
- [06 · Specialist Tools — Workspace 06 · Tools — 6 Specialist Instrument Benches, Cross-Library Pipelines & Open Tool-Packs](#sec-tools)
- [07 · AI Agent, Co-Pilot & Forge — Right Drawer · ClinSaber Research Agent, Three Autonomy Modes & AI Skill Forge](#sec-agent)
- [08 · Settings, MCP & FAQ — Global Settings Modal (5 Tabs), Hospital Privacy Controls, External MCP & Troubleshooting](#sec-settings)

---

## Part I · 10-Minute End-to-End Quickstart Walkthrough

### Step 01 · Launch ClinSaber in 30 Seconds (Desktop App Window + Any Web Browser)

Download the v1.1.3 installer for Windows (x64 or ARM64), macOS (Apple silicon or Intel), or Debian/Ubuntu (amd64 or arm64). Windows x64 bundles R. For statistical analysis on other platforms, install R and make Rscript available. Open ClinSaber to start the local service. The browser and MCP can connect to that same service. Open .csmd files in read-only preview, resume a previous workspace, and check for new versions. Updates are downloaded and installed manually.

**New in v1.1.3:** Seamless edge-to-edge Windows fullscreen header across light and dark themes; narrow Word Outline drawer dismisses with Esc or outside click without exiting fullscreen; single-entry top-right Theme and Language toggles; custom macOS `.icns` icon and Linux `.deb` `/usr/bin/clinsaber` + Ubuntu 24.04 AppArmor setup.

Preview files across projects without switching the active project. Archive and restore projects from the sidebar. Full-screen zoom preserves manuscript line breaks and saved font sizes.

### Step 02 · Import the Synthetic Practice Cohort & Deduplicate Patients (`01 · Data`)

Open the **`Data`** tab and click **`Import (.xlsx/CSV)`** (or the `+` upload icon next to *Shared Databases*). Select `examples/synthetic_demo_cohort.csv` (`54` specimen rows across `42` synthetic patients, `SYN_PT_001`–`SYN_PT_042`), choose **`🔒 Shared private database`** (enables `Schema-Only` protection by default) with *Also add to this project's tables* checked, and click **`Import`**. Next, open the imported project table and click **`Clean & Dedup`** → keep `patient_id` selected → run. ClinSaber extracts numeric TMB values from free text, collapses repeat biopsies from `54` rows into an independent **`42`-patient intermediate table (`Cleaned`)**, and records an automatic Git commit.

### Step 03 · Filter Inclusion Rules & Run Dual-Track R 4.6.2 Statistics (`03 · Statistics`)

On the `42`-patient cleaned table, click **`Filter`**, add rule `enrolled = Yes` (`39` enrolled patients), and click **`Apply criteria`**. Then click **`Analyze`** directly on the table header: (1) select preset **`SCI Stratified Baseline Table 1 (table1_sci)`** with Group = `treatment_group` and click **`Run R analysis`**; (2) click **`+ New R Analysis`** and run **`Kaplan–Meier Survival Analysis (survival)`** with Group = `treatment_group`, Time = `os_months`, Event = `os_event`. Notice how ClinSaber verifies independent patient units before computing inferential P values, renders interactive vector plots (click titles, axes, or series colors on the canvas to restyle), exports `.svg` / `.png` / `.pptx` / `.ai` / `.pzfx`, and precipitates **`Derived`** summaries back to *Data*.

### Step 04 · Sync Literature & Run Specialty Guideline Rule Verification (`02` & `06`)

Switch to **`Literature`**, click **`Add / Zotero Sync`**, and either query PubMed/DOI (e.g. `WHO CNS5 2021 glioma`), sync your local Zotero desktop library (`~/Zotero/zotero.sqlite` zero-lock read), or import a `.bib` / `.ris` file. Next, open **`Tools`** → **`Workstations (6)`** → **`Evidence Verifier`**, pick your cleaned cohort table, keep **`Rule Pack: Auto-detect by Schema`** (`neuro-oncology-cns5`), and click **`Run Evidence Verification`**. ClinSaber flags the synthetic cases where `IDH_mutant` + `CDKN2A/B Homozygous_Deletion` was misrecorded as `Grade_3` (`Conflict`) and where `CDKN2A/B` was `Untested` (`Incomplete Workup`, never silently treated as negative), then saves a verified intermediate table via **`Precipitate Verified Table`**.

### Step 05 · Bind to a 1:1 Bilingual Manuscript & Experience the `HTTP 409` Freshness Gate (`04`)

Open **`Manuscript`**, click **`New Document`** to create a rich manuscript, and turn on **`1:1 Bilingual View`** for side-by-side Chinese ↔ English editing and citation insertion (`Insert Citation`). Return to **`Statistics`**, select your manuscript in the bottom binding bar, and click **`Link figure & snapshot to manuscript`**. **Now test ClinSaber's signature lineage safeguard**: go back to **`Data`**, change one patient's `enrolled` cell from `Yes` to `No` (or adjust `Filter`), and immediately try clicking **`Export Word (.docx)`** in *Manuscript*. ClinSaber intercepts the outdated export (`HTTP 409 STALE_DELIVERY`), highlights the exact stale analysis block while leaving your handwritten prose untouched, and lets you click **`Recalculate and sync`** (or **`Retry after updating`**) to refresh the bound R numbers cleanly before exporting `.docx`!

---

## Part II · Complete Page-by-Page & Button-by-Button Reference

<a id="sec-shell"></a>

### Global Four-Pane Shell, Project Rail & Scoped Asset Directory

<p align="center">
  <img src="../website/assets/plates/app-data-workspace.png" width="100%" alt="Global Four-Pane Shell, Project Rail &amp; Scoped Asset Directory" />
</p>

ClinSaber uses a unified four-column layout so data tables, R figures, manuscripts, and AI assistance stay visible without window-switching: (1) Far-left **Projects & Sessions Rail**, (2) **Scoped Asset Directory**, (3) **Center Six-Workspace Canvas**, and (4) Far-right **Research Agent & Co-Pilot Drawer**.

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Projects & Sessions** | Top-left icon button | Collapses or expands the far-left project & chat-session sidebar to maximize table or manuscript width. |
| **New Project (+)** | Project rail header | Opens the *New research project* modal (`Project name` + `Research topic / notes`). Each project isolates its own cohort subsets, analyses, manuscripts, and audit logs while sharing cross-project root databases. |
| **New Session (+)** | Hover on any project row | Creates a separate AI conversation thread inside that project; right-click any project or session to `Duplicate project`, `Rename`, `Move to project…`, or `Delete`. |
| **Settings** | Bottom-left of project rail | Opens the 5-tab global *Settings* modal (Theme, Language, Bilingual pair direction, Cloud/Local LLM API keys, External MCP bridge, and `Schema-Only` data privacy controls). |
| **Asset Directory (Folder & Columns Icons)** | Top workspace tab strip (left) | Shows or hides the second-column asset tree (`Hide directory`). Drag the vertical divider between panes to resize, or double-click the divider to restore default width. |
| **Six Workspace Tabs** | Top navigation bar | Switches the center canvas and scoped directory between **`Data`**, **`Literature`**, **`Statistics`** (displays an amber dot when upstream edits make `N` analyses stale), **`Manuscript`**, **`Browser`**, and **`Tools`**. |
| **Refresh** | Top workspace tab strip (right) | Reloads workspace catalog state immediately after external CLI (`scripts/clinsaber-cli.mjs`) or external MCP agent operations. |
| **Workspace Fullscreen (`Esc` to exit)** | Top workspace tab strip (right), next to Refresh | Expands the active workspace across all six libraries and file previews. Click the minimize button or press `Esc` to exit; Windows reserves caption-button space without clipping the divider. |
| **Theme (`Light / Dark`) & Language (`中文 / EN`)** | Top-right station bar | Single-entry 1-click toggles for Light/Dark theme and Simplified Chinese/English interface labels (saved independently per client). |
| **Quit ClinSaber (Power Button)** | Top-right station bar (Desktop app) | Closing the window minimizes to the tray by default; click the power button to quit safely after checking unsaved drafts and active tasks. |
| **Other Projects (Cross-Project Read-Only Preview)** | Bottom of Asset Directory | Browse and open tables, papers, analyses, manuscripts, or files from other projects in read-only preview without switching the active study. |
| **Deliver** | Top-right station bar | Opens *In-Station Mail & Package Delivery*: configure SMTP (`SMTP Setup`), attach manuscripts/plots/tables, or click **`Export .eml Bundle`**. Built-in PHI gate automatically blocks raw private patient tables unless de-identification & IRB authorization are explicitly attested. |
| **Audit Trail** | Top-right station bar | Opens *Project Audit Trail & Why-Not Logs* with 3 tabs: **`Asset History`** (every human & AI operation), **`Checkpoint Why-Not`** (clinician approval/rejection rationales), and **`Research Sparks`**. |
| **Archive Project** | Top-right station bar | Moves the active project into *Archived projects* at the bottom of the left sidebar (restorable anytime via **`Restore`**) while keeping shared raw databases and literature intact. |
| **Asset Right-Click Menu & Drag-to-Chat** | Any item in Asset Directory | Right-click any table, paper, figure, or document to `Rename`, `Duplicate`, `New subfolder`, `Move to folder…`, `Publish to Shared Databases`, `Enable read-only protection`, `Enable privacy mode (no row-level egress)`, or `Quote to assistant` (you can also drag any item straight into the right chat box). |

<a id="sec-data"></a>

### Workspace 01 · Data — Living Git Tables & Patient-Unit Guardrails

<p align="center">
  <img src="../website/assets/plates/app-data-workspace.png" width="100%" alt="Workspace 01 · Data — Living Git Tables &amp; Patient-Unit Guardrails" />
</p>

Workspace 01 separates **Shared Multi-dimensional Databases** (clean department-wide master cohorts in the upper directory) from **Project Tables** (study-specific subsets, `Cleaned` patient rollups, and `Derived` statistical tables in the lower directory). Both humans and AI edit under `expected_version` optimistic locking and cell-level Git history.

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Import Public · Import Private** | Shared Databases overview & directory `+` | Opens the *Import data table* dialog for `.xlsx`, `.xls`, `.csv`, or `.tsv` files. Choose among 3 tiers: **`📁 Current project tables only`**, **`🔒 Shared private database`** (enables `Schema-Only` zero-row-egress protection by default; recommended for hospital data and cohorts > 5,000 rows), or **`🌍 Shared public reference database`** (read-only by default, e.g. TCGA/CGGA). |
| **Link Source · Import (.xlsx/CSV)** | Project Tables overview | Links an existing Shared Database into the current research project without duplicating raw files, or uploads a study-specific spreadsheet directly. |
| **Clean & Dedup** | Active table primary toolbar | Opens *Clean and roll up by patient*: automatically detects (or lets you pick) the patient identifier column (e.g. `patient_id`), standardizes text-embedded numbers (e.g. `TMB 6.4 mut/Mb` → numeric), precipitates an independent **patient-level intermediate table (`Cleaned`)**, and commits to built-in Git so repeat specimens never cause statistical pseudoreplication. |
| **Create Project Table (N) · Sub-table (N)** | Active table primary toolbar (after ticking row checkboxes) | Tick checkboxes on the left of rows (or the header select-all checkbox) and click to materialize the selected cases into a traceable sub-cohort table. |
| **Columns** | Active table primary toolbar | Opens *Configure project table columns & order*: hide irrelevant columns, reorder fields via **`Move up`** & **`Move down`**, or click **`Show all raw columns`** → **`Save column view`**. Only changes this view/export; underlying raw database columns remain 100% intact. |
| **Filter** | Active table primary toolbar | Opens *Set cohort inclusion criteria*: filter by `Group`, `Minimum age`, and unlimited custom rules (`+ Add rule` with `=`, `≠`, `≥`, `≤`, `contains text`, `is true / not empty`, `is false / empty`). Clicking **`Apply criteria`** updates downstream lineage freshness automatically! |
| **Analyze** | Active table primary toolbar (primary button) | Launches the *New rigorous biostatistical analysis* R 4.6.2 modal pre-bound to the current table. |
| **Git History Pill (`main · vN`)** | Compliance sub-toolbar below table header | Opens *Git version control*: switch or create branches (`New branch`, e.g. `strict-criteria`), write milestone commits & tags (`Commit`, `Add tag`), inspect cell-by-cell **`Visual diff`** or **`Snapshot preview`**, and **`Safely roll back to this commit`**. |
| **Local Only (`Schema-Only`) ↔ Full Access** | Compliance sub-toolbar pill | Toggles the ACRI PHI privacy gate on this table. Under **`Local only` (`schema_only`)**, cloud LLMs only see column names/types and locally computed R aggregate summaries—**zero raw patient rows ever leave your computer**. |
| **Read-Only ↔ Editable** | Compliance sub-toolbar pill | Locks a baseline or reference table against accidental cell edits (double-clicking a cell shows `Read-only protection`), or unlocks it for inline double-click cell editing. |
| **Linked Analyses · Search… · Follow-Up Status** | Table sub-toolbar | Jump straight to any R statistical figure bound to this table, instant-filter rows by keyword, or filter clinical follow-up progress (`All / Pending / Needs info / Complete`). |
| **+ Row · + Col · Export Excel (.xlsx) · Export CSV** | Table sub-toolbar (right) | Append a new case record (`+ Row`), add a typed variable column (`+ Col`: Text/Category, Number, Boolean, Date), or export the active filtered view as standard `.xlsx` or `.csv`. |

<a id="sec-literature"></a>

### Workspace 02 · Literature — Zotero Sync & Explicit Evidence Claims

<p align="center">
  <img src="../website/assets/plates/app-literature-zotero.png" width="100%" alt="Workspace 02 · Literature — Zotero Sync &amp; Explicit Evidence Claims" />
</p>

Workspace 02 manages shared and project-scoped references, links directly to your local Zotero desktop library without database lock conflicts, and turns papers from passive PDFs into machine-verifiable **Explicit Evidence Claims** (`In-Use Guideline` vs `Exploratory`).

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Add / Zotero Sync** | Literature header primary button | Opens the 4-tab *Literature & Zotero Hub*: (1) **`PubMed / DOI`** live search & abstract fetch → `Add Reference`; (2) **`Local Zotero`** zero-lock SQLite reader (`Select Zotero collection`, `Filter`, `Sync (N)`, `Import`, plus **`Push to Zotero Desktop via 127.0.0.1:23119`**); (3) **`Import .bib / .ris`** file parser; (4) **`Manual`**. |
| **Evidence Graph** | Literature header bar | Switches from the reference table to the interactive **`Explicit Evidence Network`**, visualizing how guidelines, trials, and biomarker papers support, refine, or supersede one another. |
| **Export .bib · Search Literature** | Literature header bar | Exports active references as standard BibTeX (`.bib`) for Zotero or LaTeX, or filters instantaneously by CiteKey (e.g. `Louis 2021`), abstract keywords, journal, DOI/PMID, or extracted claims. |
| **Copy Cite · Cite in Manuscript** | Reference detail inspector | Copies a formatted Nature/Vancouver citation string to the clipboard, or inserts the citation anchor directly into your active manuscript in Workspace 04. |
| **Refresh Metadata · Fetch Abstract via PubMed/DOI** | Reference detail inspector (Abstract header) | Queries PubMed and Crossref to backfill or update missing structured abstracts, journal volume/pages, and verified DOIs. |
| **Inclusion Status · Evidence Tier** | Reference detail dropdowns | Marks whether a paper is **`Included`** (auto-exported to manuscript bibliography), **`Pending`**, or **`Excluded`**, and classifies its clinical authority as **`Clinical Guideline / In-Use`** vs **`Exploratory Evidence`**. |
| **Extract Claim (+ Add Claim)** | Reference detail inspector | Records structured clinical rules from the paper (Clinical Criterion statement, In-Use vs Exploratory tier, Positive/Conditional/Negative polarity, Diagnosis/Biomarker/Prognosis/Response domain, and target population) used by the *Evidence Verifier*. |
| **Add to Folder · Link Paper** | Reference detail inspector | Files the same reference into multiple project folders without duplication, or creates typed citation/evidence links between two papers with clinical notes. |

<a id="sec-statistics"></a>

### Workspace 03 · Statistics — 20 R 4.6.2 Presets, Interactive Canvas & Vector Export

<p align="center">
  <img src="../website/assets/plates/app-r-statistics.png" width="100%" alt="Workspace 03 · Statistics — 20 R 4.6.2 Presets, Interactive Canvas &amp; Vector Export" />
</p>

Every statistical test runs locally inside ClinSaber's bundled portable **R 4.6.2** engine. Before computing inferential P values, ClinSaber checks independent patient units (blocking un-deduplicated repeat specimens unless a mixed-effects model `mixed_repeated` is chosen), pairs parametric and non-parametric tests with effect sizes and 95% CIs, and keeps every chart bound to its source cohort SHA-256 fingerprint.

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **+ New R Analysis** | Statistics overview & directory `+` | Opens *New rigorous biostatistical analysis* with **20 built-in R 4.6.2 presets**: `Cohort Baseline (baseline)`, `SCI Stratified Table 1 (table1_sci)`, `CONSORT/STROBE Flow (consort_flow)`, `Group Hypothesis Test + Hedges' g (hypothesis_test)`, `Contingency Chi-sq / Exact Fisher + OR (contingency)`, `Logistic Forest Plot (logistic_forest)`, `ROC Curve & Optimal Cut-off (roc_auc)`, `Correlation Heatmap + BH-FDR (correlation_matrix)`, `Linear Mixed-Effects LMM & ICC (mixed_repeated)`, `Kaplan–Meier Survival (survival)`, `Multivariable Cox Forest (cox_forest)`, `Descriptive`, `Histogram`, `Boxplot`, `Scatter`, `Bar`, `Line`, `Density`, `ECDF`, and `Custom R Script (custom)`. |
| **Auto-Recalculate & Auto-Precipitate Checkboxes** | Bottom of New/Edit Analysis modal | Enable *Recalculate in background when source table changes* (`autoSync`) to keep figures fresh automatically, and *Save summary table back into derived tables of Data* (`persistIntermediate`) so Table 1 / HR / OR results become versioned database tables. |
| **Parameters · Re-run Now · Source Table (`Open table`)** | Active analysis top bar | Re-open variable/group settings, force an immediate R 4.6.2 recomputation (clearing any `stale` badge), switch the bound cohort table, or jump straight back to the source spreadsheet. |
| **Interactive Figure Hotspots & Style Studio** | Directly on chart & right-hand studio toggle | Click any **title**, **X/Y axis**, **caption**, or **data series** directly on the vector figure to edit labels, measurement units, axis min/max (`Auto` or custom), or hex colors in place. Toggle the right-hand *Style Studio* to switch journal color palettes, toggle 7 layers (`X-Axis`, `Y-Axis`, `Gridlines`, `Data Marks`, `Stats / P-Value`, `Sample n`, `Caption`), change axis frame style, aspect ratio, or click **`Reset Style`**. |
| **Save Summary Table · Save Model-Derived Table · Download CSV** | Below figure canvas | Materializes `summary.csv` (e.g. publication Table 1 or Cox HR table) or patient-level model predictions into Workspace 01 *Data* (`Derived`), or downloads the exact input cohort snapshot and R output table as `.csv`. |
| **5 Publication Figure Exports (`.svg` · `.png` · `.pptx` · `.ai` · `.pzfx`)** | Export figure and project strip | One-click export into **`.svg`** (pure scalable vector), **`.png`** (high-DPI raster), **`.pptx`** (native editable PowerPoint vector shapes—not a flat pasted image!), **`.ai`** (Adobe Illustrator vector), and **`.pzfx`** (GraphPad Prism project file with embedded data table!). |
| **View / Edit R Script** | Script drawer toggle | Expands the full reproducible R 4.6.2 script executed for this figure so biostatisticians can audit or customize every line and re-run directly. |
| **Select a Manuscript + Link Figure & Snapshot to Manuscript** | Bottom manuscript binding bar | Binds this figure, its quantitative R summary snapshot, and its source cohort SHA-256 lineage directly into a target manuscript in Workspace 04. |

<a id="sec-manuscript"></a>

### Workspace 04 · Manuscript — 1:1 Bilingual Mirror, Multi-Format Studio & `HTTP 409` Gate

<p align="center">
  <img src="../website/assets/plates/app-bilingual-manuscript.png" width="100%" alt="Workspace 04 · Manuscript — 1:1 Bilingual Mirror, Multi-Format Studio &amp; `HTTP 409` Gate" />
</p>

Workspace 04 combines a 1:1 side-by-side Chinese ↔ English academic manuscript editor with native previewers for `.pptx` slide decks, `.pdf`, `.html`, `.md`, and `.txt`. Bound R statistical blocks sit inside dashed lineage zones while your free-written clinical interpretation outside those zones is never silently overwritten.

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **New Document (`Native` / PPTX / HTML / MD / TXT) · Import File · Convert to Native Manuscript** | Manuscript overview, directory `+` & `.docx` preview bar | Create a live **Native Research Manuscript (`Native`)**, Presentation Deck (`.pptx`), HTML page, Markdown note, or plain text file; import local `.docx`/`.pptx`/`.pdf`/`.md`/`.html` files; click **`Convert to Native Manuscript`** on any imported `.docx` to convert its headings, lists, and tables cleanly (stripping Word track-change deletions & Zotero field codes while keeping the original `.docx` intact, or letting AI edit `.docx`/`.pptx` in place via `office_file_edit`); or batch-harvest tables and DOIs into *Data* and *Literature*. |
| **1:1 Primary ↔ Secondary Bilingual Studio (`Primary → Secondary` · `Swap` · Single-Block Sync · `⇄ Align peer`)** | Manuscript top toolbar & bilingual bar | Splits the canvas into equal-rights **Primary** and **Secondary** WYSIWYG sheets (headings, paragraphs, three-line tables, numbers, and `[1]` citations aligned `1:1` with language-aware pairing such as `zh ↔ en` or `ja ↔ zh`). Supports progressive SSE wave auto-sync with a **SHA-256 paragraph cache** (`0 ms` reuse on unchanged blocks), **single-paragraph surgical sync** (updating only the edited block without overwriting hand-polished neighbors), one-click **Primary ↔ Secondary swap**, and abbreviation-safe **Reading Assist** (hover/click `1:1`/`1:2` sentence highlight + **`⇄ Align peer`**). |
| **Git History · Export Primary or Secondary (`DOCX` / `HTML` / `MD`)** | Manuscript top toolbar (right) | **`Git History`** opens branch, commit, line-level diff, and rollback controls. The export menu lets you export either the **Primary** or **Secondary** manuscript independently to Downloads and/or Project Assets—automatically checked by `server/freshness.mjs` so any stale upstream data or unsynced R analysis triggers the **`HTTP 409` Stale Delivery Dialog** before export! |
| **Bold · Italic · Heading 2 · List · Insert Citation · Citation Style** | Formatting & citation toolbar | Rich formatting controls plus one-click **`Insert Citation`** from your project Literature library, automatically maintaining the numbered **`References`** list (e.g. Vancouver numbered style) at the end of the manuscript. |
| **Extract Table to DB** | Formatting & citation toolbar | Detects structured tables pasted or drafted inside the manuscript and precipitates them directly into Workspace 01 *Data* as versioned project tables. |
| **AI Prose Lineage Verification** | Formatting & citation toolbar | Cross-checks numbers written manually in your free prose and hand-typed tables against the ground-truth R 4.6.2 statistical lineage snapshots, surfacing an *AI Prose Lineage Verification Report* whenever manual text drifts from the latest R results. |
| **Lineage Chips (`Source table` · `Trace R script`) & `Recalculate and sync`** | Bound R statistical blocks inside manuscript | Every bound figure/table block displays clickable provenance chips jumping back to its exact R run and source table. When upstream edits mark a block stale, click **`Recalculate and sync`** (or **`Sync manuscript values`**) to re-run R 4.6.2 and refresh the bound snapshot in one click. |
| **Native PPTX Stage & Multi-Format File Previewer (`Slide / Scroll` · `Presentation theme`)** | When opening `.pptx` / `.md` / `.html` / `.pdf` files | For `.pptx` decks: switch **`Slide`** vs **`Scroll`**, navigate with arrow keys, switch the deck's **`Presentation theme`**, and download `.pptx`. For `.md` / `.html`: switch **`Visual Read`**, **`Source`**, **`Split Preview`**, jump to **`Compiler IDE`** or **`Open in Browser`**. |
| **Stale Delivery Interception Dialog (`HTTP 409`)** | Triggered automatically on `.docx` / `.pptx` / mail delivery when stale | Lists every outdated R analysis or unsynced manuscript block so outdated numbers never slip out unnoticed. Click **`Retry after updating`** to recompute & resync automatically, or document an explicit PI-confirmed rationale if exporting a historical version intentionally. |
| **Word (`.docx`) Rich Preview, Narrow `Outline` Drawer & `.csmd` Preview** | Opening `.docx` files or double-clicking `.csmd` files | Toggle `Paper` vs. `Wide` layout. Narrow previews (`< 760 px`) wrap the toolbar and collapse utility buttons into icons so long filenames stay horizontal; Word panes `< 840 px` collapse navigation under **`Outline`** (dismiss with `Esc` or click outside). Double-clicking local `.csmd` files opens read-only preview without altering the source. |

<a id="sec-browser"></a>

### Workspace 05 · Browser — Biomedical Identifiers, Trial Table Harvesting & Verified DOIs

<p align="center">
  <img src="../website/assets/plates/app-evidence-browser.png" width="100%" alt="Workspace 05 · Browser — Biomedical Identifiers, Trial Table Harvesting &amp; Verified DOIs" />
</p>

Workspace 05 brings PubMed, Crossref DOIs, ClinicalTrials.gov (`NCT` IDs), GEO (`GSE` series), and online clinical guidelines inside the workstation so web tables and citations precipitate directly into *Data*, *Literature*, and *Manuscript* with provenance URLs attached.

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Address / Biomedical Query Bar + `Go`** | Browser top bar | Type any `https://` URL, `DOI` (e.g. `10.1093/neuonc/noab106`), `PMID`, `NCT` clinical trial number, `GSE` accession, or medical search terms and click **`Go`** (or click the built-in quick examples for PubMed WHO CNS5 and ClinicalTrials table extraction). |
| **Bookmark · External · Clip to a Project Manuscript** | Browser page action bar | Saves the current database or guideline page into project bookmarks, opens it in your system browser, or clips the extracted clean article content into Workspace 04 *Manuscript* with source URL & access timestamp. |
| **Save Table to Database** | Structured tables detected panel | Automatically parses structured HTML/clinical-trial tables on the visited page (previewing row count, column count, and field names) and precipitates any table into Workspace 01 *Data* (`stage: raw`) in one click. |
| **Add to Library · Add DOI** | Detected paper & DOI chips | Verifies detected DOIs against Crossref/PubMed metadata before adding to Workspace 02 *Literature*. If a DOI cannot be verified online, ClinSaber refuses silent fabrication and asks whether to cancel or explicitly mark **`Add as an unverified entry`**. |

<a id="sec-tools"></a>

### Workspace 06 · Tools — 6 Specialist Instrument Benches, Cross-Library Pipelines & Open Tool-Packs

<p align="center">
  <img src="../website/assets/plates/app-clinical-tools.png" width="100%" alt="Workspace 06 · Tools — 6 Specialist Instrument Benches, Cross-Library Pipelines &amp; Open Tool-Packs" />
</p>

Workspace 06 features three top segments—**`Workstations (6)`**, **`Six-Library Pipelines`**, and **`Open Tool-Packs (tool-packs/)`**—turning local gigapixel pathology slides, DICOM CT/MRI series, VCF/MAF genomics files, and declarative specialty guideline rules into structured patient-level tables ready for R 4.6.2.

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **① Digital Pathology WSI Virtual Microscope** | `Workstations (6)` → WSI tile | Streams local `.tar` / `.svs` / `.tif` / `.ndpi` gigapixel slides (`Load Slides`) without cloud upload. Controls: **`Pan Stage`**, **`ROI Digital H-Score`** (computes 0–300 H-Score), 5 optical-density channels (**`Brightfield`**, **`Hematoxylin H-OD`**, **`DAB Chromogen`**, **`Eosin Stroma`**, **`Tissue Mask`**), **`Fit`**, **`Reset View`**, PiP macro navigator, multi-stain slide tray, and patient-deduplicated morphometry precipitation (**`Open Cohort in Data Library →`**). |
| **② DICOM PACS Viewer & Radiomics** | `Workstations (6)` → DICOM tile | Parses local `.dcm` CT/MRI series (**`Open .dcm Series`** / **`Scan Folder`**). Tools: **`W/L Drag`**, **`1D RECIST`** mm caliper, **`2D RANO`** perpendicular caliper, **`Ellipse ROI`** (HU histogram), 7 window presets (**`Brain`**, **`Stroke`**, **`Subdural`**, **`Soft`**, **`Lung`**, **`Bone`**, **`Invert`**), **`Clear measurements`**, bottom **`Baseline vs Follow-up RECIST / RANO Calculator`** (`Copy measurements`), and radiomics table precipitation (**`Open Radiomics Table →`**). |
| **③ IGV Multi-Track Genome Browser** | `Workstations (6)` → IGV tile | Loads local `.vcf` / `.seg` / `.bed` / `.maf` files (**`Load .vcf / .seg / .bed / .maf`**), jumps to any genomic locus or **`Driver Loci`** chip (`Go`, `Pan Left/Right`, `Zoom In/Out`), sets capture **`Panel size (Mb)`** for TMB estimation, inspects the **`Cohort OncoPrint Matrix`** & **`VCF/MAF Variant Calls`** tabs, and precipitates patient-level molecular cohorts (**`Open Molecular Cohort →`**). |
| **④ Evidence Verifier** | `Workstations (6)` → Evidence Verifier tile | Select a cohort table and a declarative specialty JSON rule pack (`packs/*.json`: Neurosurgery WHO CNS5, Solid-Tumor RECIST/Biomarkers, Cardiology HF/PGx, Critical Care Sepsis-3, or `Auto-detect by Schema`), click **`Run Evidence Verification`**, inspect per-case four-state verdicts (`Consistent`, `Conflict`, `Borderline QC`, `Incomplete Workup`) with linked guideline citations, and click **`Precipitate Verified Table`**. |
| **⑤ RStudio IDE** | `Workstations (6)` → RStudio IDE tile | Interactive R 4.6.2 IDE bound to any selected project cohort `d`: insert column references via clickable **`Dataframe environment variables`** chips, load starter templates (`Group Summary`, `KM Survival`, `Correlation`), press **`Run Script (Ctrl+Enter)`**, inspect **`Plots`**, **`Summary Frame (summary.csv)`**, and **`R Console`**, then click **`Save & Precipitate`** or **`Save as Skill`**. |
| **⑥ Source & Markup Compiler** | `Workstations (6)` → Compiler tile | Split-pane live editor for project `.md`, `.html`, and `.txt` files: create files (`New File`), edit with line numbers (`Save (Ctrl+S)`), preview live rendered output in a sandboxed pane, **`Open in Browser`**, or **`Bookmark`**. |
| **Six-Library Pipelines & Open Tool-Packs** | Top segments 2 & 3 in `Tools` | **`Six-Library Pipelines`** runs end-to-end automated workflows across Data → Literature → R → Manuscript with direct jump buttons to generated tables/plots/reports. **`Open Tool-Packs`** runs declarative `tool-pack.json` modules (**`Execute Pack & Precipitate`**) or mounts local hospital microservice connectors via **`Mount 127.0.0.1 Connector (JSON)`** → **`Validate & Mount`**. |

<a id="sec-agent"></a>

### Right Drawer · ClinSaber Research Agent, Three Autonomy Modes & AI Skill Forge

<p align="center">
  <img src="../website/assets/plates/app-bilingual-manuscript.png" width="100%" alt="Right Drawer · ClinSaber Research Agent, Three Autonomy Modes &amp; AI Skill Forge" />
</p>

The right-hand Research Agent drawer lets you delegate multi-step data cleaning, R modeling, literature verification, and bilingual drafting without surrendering scientific sovereignty. Every control sits directly around the composer box.

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **New Chat · Collapse / Expand Agent** | Top-right of Agent drawer | Starts a fresh conversation context in the active project, or collapses the right drawer into a compact pill (**`Expand ClinSaber Agent`**) when you want full-screen manual table or manuscript editing. |
| **Autonomy Mode Pill (`Guided Auto` · `Ask at Checkpoints` · `Manual`)** | Below chat input box (middle pill) | Click to switch among ClinSaber's 3 collaboration tiers: (1) **`Guided Auto`** (auto-executes tools and precipitates intermediate tables + Git commits); (2) **`Ask at Checkpoints (Co-Pilot)`** (pauses before cohort filters, deduplication, or protocol-defining mutations so the clinician approves or rejects); (3) **`Manual`** (no autonomous writes; full visual GUI workstation). |
| **Cognitive Anchor Card (`Approve` vs. `Reject (Why-Not)`)** | Appears inline in chat under Co-Pilot mode | Displays the exact target asset, proposed mutation parameters, and optimistic-lock version before execution. Type an optional clinical note or rejection rationale in *Review note or rejection rationale (Why-Not)…* and click **`Approve`** or **`Reject (Why-Not)`** (permanently logged in *Audit Trail*). |
| **Skills & AI Forge (`+`)** | Below chat input box (left icon) | Opens the *Research Skills Menu*: run built-in skills (e.g. *Figure review* for CJK glyph, label clipping & sample-size checks) or saved custom skills; click **`Create Skill Manually…`**; or open **`AI Forge Skill / Plugin…`** to synthesize, dry-run (**`Dry-Run Script`**), and sandbox-verify (**`Verify & Save`**) a new reusable R Skill or Cross-Library Pipeline Plugin against a real target table! |
| **Model & Reasoning Switcher Pill** | Below chat input box (right of mode pill) | Switch in one click between any saved cloud or local Ollama model profile, adjust reasoning effort (`Provider default / Low / Medium / High`), or jump straight to *Settings → Models & API*. |
| **Referenced Workspace Assets & Send / Stop (`Enter`)** | Above & right of chat input box | Drag any table, paper, figure, or manuscript into the composer (or right-click `Quote to assistant`) to pin exact asset IDs as context chips (`×` removes a chip), type your research instruction, and click **`Send`** (or **`Stop`** while running). |

<a id="sec-settings"></a>

### Global Settings Modal (5 Tabs), Hospital Privacy Controls, External MCP & Troubleshooting

<p align="center">
  <img src="../website/assets/plates/app-clinical-tools.png" width="100%" alt="Global Settings Modal (5 Tabs), Hospital Privacy Controls, External MCP &amp; Troubleshooting" />
</p>

Click **`Settings`** at the bottom-left of the window to configure appearance, language, cloud or air-gapped local hospital GPUs, external coding agents via MCP, and per-database PHI egress locks.

| UI Button / Control | Location on Screen | Detailed Usage & Behavior |
| :--- | :--- | :--- |
| **Tab 1 · General** | Settings modal → General | Configure **`1:1 Bilingual Mirror Pair`**, desktop **`When closing the window`** behavior (Minimize to tray / Quit / Ask every time), and review the **`Send Message Shortcut`** (`Enter` / `Shift+Enter`). Theme and Language live as single-entry 1-click icons in the top-right bar. |
| **Tab 2 · Models & API + Fast Manuscript Translation (`1-Click Deploy` Local MT)** | Settings modal → Models & API | Configure your **Primary Research Agent** via **`Quick Model Switcher`** cards (OpenAI, Anthropic, Gemini, DeepSeek, or local Ollama) or custom endpoints (`127.0.0.1`-only key storage; **`Save & Test`**). Below, configure **`Manuscript Translation`** independently (*Follow Primary*, *Local Fast Model*, or *Dedicated Cloud API*)—complete with GPU VRAM/RAM/disk pre-flight checks and **`1-Click Deploy`** to pull, smoke-test, and activate a local zero-reasoning-overhead Ollama translation model! |
| **Tab 3 · External Agents & MCP** | Settings modal → External Agents & MCP | Exposes ClinSaber's 62 typed ACRI tools over standard Model Context Protocol (`server/mcp.mjs`) and local HTTP self-discovery. Choose your client (Claude Desktop / Claude Code, OpenAI Codex, Cursor, Google Antigravity / Gemini CLI) and click **`Copy Connection Prompt`** to connect in seconds. |
| **Tab 4 · Data Controls** | Settings modal → Data Controls | Central dashboard listing every private cohort database with an instant **`Schema-Only (Zero Row Exposure)`** vs **`Allow AI Row Inspection`** selector, confirming all SQLite tables, R outputs, and Git commits reside strictly inside your local `.data/` folder. |
| **Tab 5 · System & About (Desktop & Updates)** | Settings → System and About | View version and manually check for updates. In desktop-managed sessions, open **`Logs`**, open the **`Data folder`**, or choose **`Switch folder`** to point to an existing ClinSaber database directory (takes effect after full quit and relaunch; `CLINSABER_DATA_DIR` takes precedence; never merges databases). Back up data and project folders before upgrading. |

