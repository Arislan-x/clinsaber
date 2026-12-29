<p align="center">
  <img src="./docs/brand/clinsaber-pandamed-emblems.svg" height="104" alt="ClinSaber and PandaMed Official Emblems" />
</p>

<h1 align="center">ACRI &amp; ClinSaber</h1>

<p align="center">
  <strong>The Agent–Clinician Research Interface &amp; AI-Native Research Workstation for Clinicians</strong><br />
  <em>Local-First · Asset-First · Model-Agnostic · Built by Practicing Clinicians for Every Department in the Hospital</em>
</p>

<p align="center">
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a> &nbsp;|&nbsp;
  <a href="https://arislan-x.github.io/clinsaber/"><strong>Official Monograph Website</strong></a> &nbsp;|&nbsp;
  <a href="./docs/USER_GUIDE.md">User Guide</a> &nbsp;|&nbsp;
  <a href="https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.3">Desktop · v1.1.3</a> &nbsp;|&nbsp;
  <a href="./docs/RELEASE_NOTES.md">Release Notes</a>
</p>

**[ClinSaber v1.1.3 · Windows / macOS / Linux](https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.3)** Seamless edge-to-edge Windows fullscreen header in light and dark themes; narrow Word Outline drawer dismisses with Esc or outside click; single-entry top-right Theme and Language toggles; custom macOS `.icns` icon and Linux `.deb` `/usr/bin/clinsaber` + Ubuntu 24.04 AppArmor setup. Back up your data before upgrading. See [setup and migration](./docs/RELEASE_NOTES.md).

---

## I. ACRI & ClinSaber

Most empirical clinical discoveries begin not in clean code repositories, but in living hospital follow-up spreadsheets, pathology slides, imaging series, and progress notes. Yet modern clinical investigators remain trapped between two incompatible worlds:

- **Traditional Desktop Silos (`HCI`)** — Copying and pasting across five disconnected applications (Excel for cleaning, SPSS or R for statistics, Zotero for references, Word for drafting, and web translators) preserves manual control at the cost of broken data lineage: revising a single inclusion criterion forces an entire study's tables, figures, and manuscript numbers to be rebuilt by hand.
- **Stateless Cloud Chatbots & Coding Terminals (`ACI`)** — Uploading patient spreadsheets to public web chat violates hospital ethics and data-protection boundaries, while unguarded shell scripts routinely treat repeat biopsies or multi-stain slides from the same patient as independent observations, inflating statistical significance without transparent provenance.

**ACRI (*Agent–Clinician Research Interface*)** defines a third paradigm purpose-built for clinical cohort science across three unified layers:

1. **Paradigm Layer** — Rejects disposable chat attachments in favor of *versioned clinical tables as first-class stateful objects*, physically separating cloud or local AI reasoning from row-level patient records (`127.0.0.1` disclosure-controlled `schema_only` boundary).
2. **Architecture Layer** — Wires six permanent local research workspaces into one dependency graph governed by cell-level Git history, pre-inference patient-unit deduplication, declarative clinical guideline verification, and delivery-freshness locks.
3. **Protocol Layer** — Exposes one model-agnostic typed tool contract over standard **Model Context Protocol (`MCP stdio`)** and local **ACRI HTTP self-discovery**, allowing built-in assistants, external coding harnesses (OpenAI Codex, Claude Code, Google Gemini / Antigravity, Cursor), and air-gapped hospital GPUs to operate under identical clinical guardrails.

**ClinSaber** (**Clin**ician-centered **S**tateful **A**gent for **B**ilingual, **E**vidence-verified **R**esearch), developed by the **PandaMed Team** within **Wu Lab** (Huashan Hospital, Fudan University), is the open source-available reference workstation built upon ACRI — unifying the clinician's entire empirical research desk on local hardware while keeping scientific authority firmly in human hands.

<p align="center">
  <img src="./website/assets/plates/app-data-workspace.png" width="100%" alt="ClinSaber Workstation uniting scoped cohort databases, local Git lineage, disclosure-controlled privacy locks, and the ACRI Research Agent" />
</p>

---

## II. Our Vision & Expectation

We built ACRI and ClinSaber around two core expectations for the future of clinical research:

- **Delegating Scientific Labor Without Relinquishing Scientific Sovereignty** — An AI-native workstation should serve clinicians across every stage of expertise and trust: actively guiding early-career investigators step by step, pausing at write-ahead checkpoints for high-frequency co-creation with experienced clinician-scientists, and remaining a fast, self-contained visual database, R biostatistics studio, Zotero hub, and bilingual manuscript desk even when operated 100% manually with zero AI API connected. Essential habits of rigorous research — patient-level unit checking, intermediate table precipitation, version control, and privacy protection — should operate as built-in architectural instincts rather than fragile user prompts.
- **Sharing an Out-of-the-Box Paradigm & Open Narrow-Waist Harness** — Rather than enclosing medical AI inside a proprietary cloud service, we aim to contribute an open, inspectable **Clinical Research Harness**. Researchers do not have to abandon their preferred coding agents or departmental tools: any external MCP/HTTP agent can mount ClinSaber's local guardrails directly, and any domain team that writes a lightweight reader for one specialty format (`tool-pack.json`) or one clinical guideline (`packs/*.json`) automatically inherits the entire downstream stack of privacy isolation, patient deduplication, R biostatistics, and bilingual manuscript lineage.

---

## III. Philosophy & Theoretical Foundations

### 1. Epistemology of Scientific Co-Discovery: Human Spark × AI Data Accumulation

Do scientific questions arise from sudden flashes of insight or from the steady accumulation of data? In clinical medicine, neither suffices alone — and large language models cannot originate lived bedside intuition from ward rounds, operating rooms, or microscope stages. ACRI formalizes human–AI collaboration not merely as *workflow automation*, but as **asymmetric discovery collaboration**:

- **Clinicians Output the Spark** — Every informal question voiced while reviewing an outlier case or challenging an automated filter carries embodied clinical intuition — often before the clinician consciously labels that passing hunch a research hypothesis.
- **AI Assists Ambient Inspiration Capture** — Instead of letting bedside hunches evaporate in hallway conversations, ClinSaber quietly preserves exploratory claims alongside established guidelines and records clinician `Why-Not` rationales whenever an investigator overrides an AI proposal.
- **AI Sustains Longitudinal Data Accumulation & Time-Delayed Re-Checking** — Many promising clinical insights fade early simply because only a handful of matching cases exist on day one. ClinSaber continuously extracts and deduplicates longitudinal follow-up cohorts onto shared root databases, quietly anchoring underpowered early sparks and re-checking them in local R as independent patient counts grow over time.

### 2. Three-Layer Governance of Clinical Agent Autonomy

When a living cohort changes behind local privacy controls while downstream analyses and manuscripts already exist, matching summary figures alone no longer certify a valid scientific report. Our theoretical framework decomposes clinical agent autonomy into three distinct layers:

1. **Computational Dependency Layer (*What Must Be Recomputed?*)** — Tracks cryptographic cohort fingerprints (`SHA-256`) and typed object lineage edges across tables, R runs, and bound manuscript blocks so invalidated downstream artifacts are localized and stale exports are intercepted (`HTTP 409`).
2. **Protocol & Scientific Validity Layer (*Is Mechanical Recomputation Still Valid?*)** — Recognizes that identical computational dependency graphs can require opposite clinical actions under a study charter: routine cohort updates allow safe recomputation, whereas prespecified endpoint forks or unit/analyte incompatibilities require halting mechanical pooling and escalating to the investigator.
3. **Execution Authority Layer (*Who Holds Permission to Act?*)** — Separates execution capability from scientific restraint, ensuring through Co-Pilot write-ahead locks and delivery gates that wider tool budgets never convert protocol ambiguities into unauthorized manuscript exports.

### 3. Seven First-Principle Architectural Axioms

| Axiom | Core Principle |
| :--- | :--- |
| **01 · Table as Living Database** | Spreadsheets are Git-versioned relational databases (`raw → intermediate → derived`); evidence verifiers, R plots, and manuscripts are reactive views symmetrically editable by humans (GUI) and AI (ACRI/MCP) under `expected_version` optimistic locks. |
| **02 · Cognitive Anchor Nodes** | The six permanent workspaces act simultaneously as a deterministic reasoning scaffold for AI, write-ahead intervention valves for clinicians, and cross-project asset hubs for research teams. |
| **03 · Zero-Prompt Clinical Rigor** | Pre-inference `M → N` patient-unit verification, mandatory precipitation of cleaned/derived tables into Git, dual parametric/non-parametric estimation with effect sizes & 95% CIs, and `schema_only` privacy gates are enforced by the substrate without prompt engineering. |
| **04 · Full-Spectrum Adaptive Autonomy** | Seamless switching across **Guided** (proactive teaching & chaining), **Co-Pilot** (lock-claimed write-ahead checkpoints + `Why-Not` memory), and **Manual** (zero-AI visual workstation & modular single-workspace use). |
| **05 · Lineage-Preserving Bilingual Studio** | Equal-rights `1:1` Primary ↔ Secondary real-time academic drafting bridges native clinical thinking and international publication prose while preserving `[1]` citations and bound R provenance snapshots. |
| **06 · Self-Evolving Audited Forge & Delivery** | Custom biostatistical needs are synthesized, lexer- and PHI-audited in dry-run R sandboxes, and saved as reusable `Skills` or cross-library `Plugins`, paired with PHI-gated in-station SMTP / `.eml` delivery. |
| **07 · Canvas-First Minimalist Aesthetics** | Single-entry control discipline, bilingual (`English / Simplified Chinese`) and dual-theme (`Light / Dark`) parity, maximizing viewport breathing room for clinical tables, vector figures, and manuscripts. |

---

## IV. Core Benefits for Clinicians & Translational Teams

| Research Dimension | Conventional 5-App Desktop Silos | Stateless Cloud Chat & Generic Agents | ACRI & ClinSaber Workstation |
| :--- | :--- | :--- | :--- |
| **Patient Data Privacy** | Local files, but zero AI assistance | Uploads raw patient spreadsheets to external servers | **`127.0.0.1` `schema_only` boundary**: raw rows, names & MRNs stay local; AI sees schemas & small-cell-suppressed (`< 5`) summaries |
| **Experimental-Unit Validity** | Prone to manual repeat-visit double-counting | Treats specimen rows as independent patients (`M ≠ N`) | **Pre-inference unit gate**: enforces patient-level rollup (`Cleaned`) or routes longitudinal data to mixed-effects models (`LMM`) |
| **Revision & Export Freshness** | Re-copying every table and *P* value by hand | Silent drift between data versions and drafted text | **SHA-256 lineage + `HTTP 409` gate**: flags stale R/manuscript blocks immediately without overwriting free-written prose |
| **Clinical Guideline Audit** | Manual chart-by-chart cross-checking | Unstructured prose prone to treating untested markers as negative | **Declarative JSON Rule Packs**: four-state verdicts (*Consistent*, *Conflict*, *Borderline QC*, *Incomplete Workup*) with DOI provenance |
| **Bilingual Academic Writing** | External translators strip citations & statistical bindings | Overwrites neighboring hand-polished paragraphs | **1:1 Primary ↔ Secondary Studio**: SHA-256 paragraph cache, surgical single-block sync & cross-lingual sentence alignment |
| **Autonomy & Model Choice** | Manual GUI only | Locked to a single cloud vendor or CLI terminal | **Guided / Co-Pilot / Manual** across cloud flagships, Codex/Claude/Gemini MCP clients, and hospital single-GPU Ollama/vLLM |

---

## V. What You Can Do: Six Connected Workspaces & Open Ecosystem

| **01 · Data Workspace** (Shared master & project Git tables) | **02 · Literature & Zotero** (Zero-lock local sync & evidence claims) |
| :---: | :---: |
| <img src="./website/assets/plates/app-data-workspace.png" width="100%" alt="01 Data Workspace" /> | <img src="./website/assets/plates/app-literature-zotero.png" width="100%" alt="02 Literature and Zotero Workspace" /> |
| **03 · R 4.6.2 Biostatistics** (Dual-track inference & editable vector plots) | **04 · Bilingual Manuscript Studio** (1:1 Primary ↔ Secondary & HTTP 409 gate) |
| <img src="./website/assets/plates/app-r-statistics.png" width="100%" alt="03 R 4.6.2 Statistics Workspace" /> | <img src="./website/assets/plates/app-bilingual-manuscript.png" width="100%" alt="04 Bilingual Manuscript Workspace" /> |
| **05 · Evidence Browser** (PubMed, DOI & ClinicalTrials.gov table capture) | **06 · Specialist Tools** (WSI, DICOM, IGV, RStudio, Forge & Rule Verifier) |
| <img src="./website/assets/plates/app-evidence-browser.png" width="100%" alt="05 Evidence Browser Workspace" /> | <img src="./website/assets/plates/app-clinical-tools.png" width="100%" alt="06 Specialist Tools Workspace" /> |

- **01 · Data Workspace** — Separate clean department-wide **Shared Multi-Dimensional Databases** from study-specific **Project Tables** (`Subset`, `Cleaned` patient rollups, and `Derived` statistical summaries); import/export `.xlsx`, `.csv`, and `.tsv`; build multi-rule inclusion filters; extract quantitative values from clinical free text; and inspect cell-by-cell Git diffs, branches, and rollbacks.
- **02 · Literature & Zotero Workspace** — Search PubMed and Crossref live, read your local Zotero 7 SQLite library with zero lock conflicts, push citations back to a running Zotero desktop client (`127.0.0.1:23119`), round-trip `.bib` / `.ris`, and structure papers into **Explicit Evidence Claims** (*In-Use Guideline* vs. *Exploratory*) visualized as an interactive evidence network.
- **03 · R 4.6.2 Biostatistics Workspace** — Run 20 built-in biostatistical presets locally (SCI Stratified Table 1, Welch/Mann–Whitney & ANOVA/Kruskal–Wallis with Hedges' *g* and 95% CIs, exact Fisher OR, Kaplan–Meier survival, multivariable Cox & Logistic forest plots, ROC curves, BH-FDR correlation heatmaps, CONSORT/STROBE flows, and linear mixed-effects models), restyle labels/palettes directly on the vector canvas, inspect or edit the underlying `.R` script, and precipitate summary tables back to the database.
- **04 · Native Bilingual Manuscript & Multi-Format Studio** — Draft in an equal-rights `1:1` Primary ↔ Secondary WYSIWYG editor with automatic Vancouver/Nature bibliography maintenance, dashed R-lineage provenance blocks, AI prose-lineage verification against R ground truth, high-fidelity `.docx → Native Manuscript` conversion, lossless in-place `.docx`/`.pptx` OpenXML editing, native `16:9` PPTX slide preview, and split-pane HTML/Markdown live rendering.
- **05 · Evidence Browser Workspace** — Resolve biomedical identifiers (`PMID`, `DOI`, ClinicalTrials.gov `NCT`, GEO `GSE`) inside the station, harvest structured HTML/trial tables straight into versioned Data tables in one click, and verify detected DOIs online before adding references (explicitly flagging unverified entries rather than fabricating metadata).
- **06 · Specialist Multimodal Instruments & Narrow-Waist Ecosystem** — Read and quantify gigapixel Digital Pathology WSI pyramids (`.svs/.ndpi/.tif/.tar` streaming, Beer–Lambert H&E/DAB optical-density deconvolution, ROI 0–300 Digital H-Score), binary DICOM Part 10 CT/MRI series (Window/Level presets, 1D RECIST & 2D RANO calipers, ROI HU histograms), and IGV multi-track genomics (`.vcf/.maf/.seg/.bed`, OncoPrint, TMB estimation), alongside the multi-specialty Evidence Verifier, interactive RStudio IDE, audited R Skill Forge, and zero-core-edit `tool-pack.json` extensions.

---

## VI. What We Have Built & What ClinSaber Produces

### What We Built (Engineering & Open-Science Foundation)

- **Formalized the ACRI Protocol & Dual-Mode Agent Bridge** — A unified typed schema contract serving the built-in streaming research client, standard `stdio` MCP (`server/mcp.mjs`), and local HTTP self-discovery (`GET /api/tools`, `POST /api/tools/run`) across cloud flagships, external coding agents, and local hospital GPUs.
- **Engineered a Zero-Docker, Zero-Install Local Workstation** — Self-contained `node:sqlite` relational storage (with optional Baserow mode), built-in SHA-1 Git object store, portable Node.js & R 4.6.2 execution engine, multi-channel PHI redaction/screening (`schema_only`), and `HTTP 409` delivery-freshness enforcement.
- **Authored Multi-Specialty Rule Packs & Modality Tool-Packs** — Four transparent declarative JSON clinical guideline packs (`packs/*.json`: *Neurosurgery & WHO CNS5 Neuropathology*, *Solid-Tumor RECIST 1.1 & Biomarkers*, *Cardiology & CYP2C19 Pharmacogenomics*, and *Critical Care Sepsis-3 & Organ Dysfunction*) plus reference Narrow-Waist `tool-packs/` for WSI pathology, QuPath/CellProfiler single-cell morphometry, DICOM radiomics, and genomics.
- **Established a Five-Dimension Verification & Governance Suite** — Comprehensive architectural verification spanning bounded-budget lineage repair, protocol-validity boundaries, practicing clinician crossover and blinded oversight workflows, ethics-approved in-place hospital clinical and digital-pathology structural audits, and deterministic end-to-end software regression suites, accompanied by a seven-chapter bilingual interactive monograph (https://arislan-x.github.io/clinsaber/).

### What ClinSaber Produces (Tangible Outputs of Every Study)

1. **Auditable Three-Tier Clinical Databases (`raw` → `intermediate` → `derived`)** — Reusable master cohorts, patient-deduplicated analytic tables, four-state guideline-verified datasets, and standard `.xlsx` / `.csv` deliverables backed by cell-level Git history.
2. **Submission-Ready Vector Figures & Reproducible R Code** — Five publication formats per analysis: scalable `.svg`, high-DPI `.png`, **native editable PowerPoint vector shapes (`.pptx`)**, **Adobe Illustrator vector files (`.ai`)**, and **GraphPad Prism project files (`.pzfx`)** with embedded cohort data, paired with standalone reproducible `.R` scripts.
3. **Lineage-Verified Bilingual Manuscripts & Academic Slide Decks** — Clean `.docx` manuscripts (Primary or Secondary language, synchronized bibliographies, and freshness-checked statistical results), `16:9` `.pptx` academic presentations, `.html` / `.md` interactive reports, and `.bib` reference libraries.
4. **Cumulative Departmental Research Memory & Reusable Tools** — Structured `Why-Not` clinical adjudication logs, longitudinal bedside Research Sparks monitored across ongoing follow-up, lexer-audited custom R `Skills`, cross-library workflow `Plugins`, and PHI-screened `.eml` / SMTP collaboration packages.

---

## VII. Documentation, Releases, Developer Build & Citation

| Resource | Link & Scope |
| :--- | :--- |
| **Official Monograph Website** | **[https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)** — Seven interactive bilingual chapters covering Evolution, ACRI Paradigm, Six Workspaces, Tool Ecosystem, Verification Scope, Online User Guide, and Team |
| **Complete User Guide & Button Manual** | **[English Manual (`docs/USER_GUIDE.md`)](./docs/USER_GUIDE.md)** · **[中文完整教程 (`docs/USER_GUIDE.zh-CN.md`)](./docs/USER_GUIDE.zh-CN.md)** · **[Synthetic Practice Cohort CSV](./examples/synthetic_demo_cohort.csv)** (`54` simulated specimens → `42` virtual patients) |
| **Portable App & Version Release Notes** | **[GitHub Releases (Desktop installers)](https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.3)** · **[Release Notes & Setup (`docs/RELEASE_NOTES.md`)](./docs/RELEASE_NOTES.md)** |

### Developer Build, CLI & Regression Suite

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

```powershell
# Headless CLI cohort pipeline example
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs ingest --project "HF-Followup" --file "followup.xlsx" --name "cohort"
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs clean --project "HF-Followup" --table "cohort" --unit "patient_id"
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs stats --project "HF-Followup" --table "<patient_table_id>" --type table1_sci --group "treatment_arm"

# Deterministic typecheck, production bundle & end-to-end regression suite
$env:PATH = "$PWD\.runtime\node;$env:PATH"
.\.runtime\node\node.exe .\node_modules\typescript\bin\tsc --noEmit
.\.runtime\node\node.exe .\node_modules\vite\bin\vite.js build
.\.runtime\node\node.exe --test --test-concurrency=1 tests/*.test.mjs
```

### Academic Scope & Source-Available License

> ClinSaber is developed by the **PandaMed Team** within **Wu Lab** (Huashan Hospital, Fudan University; Shanghai Key Laboratory of Clinical and Translational Brain-Computer Interface Research). Academic research collaboration, specialty rule-pack co-development, and commercial licensing inquiries: **`pandamed@126.com`**. ClinSaber is intended strictly for non-commercial academic research and medical teaching (not a clinical diagnostic medical device) and is released as source-available software under [LICENSE](./LICENSE) (*ClinSaber Academic & Non-Commercial Research License*, based on *PolyForm Noncommercial License 1.0.0*).

```bibtex
@software{clinsaber2026,
  title   = {ClinSaber: Local-First AI-Native Clinical Research Workstation and Agent-Clinician Research Interface (ACRI)},
  author  = {Song, Sida and Liu, Xiaojia and Xu, Yueran and Chen, Zecheng and Wu, Jinsong and Chen, Hong and Jin, Lei},
  version = {1.1.3},
  year    = {2026},
  url     = {https://github.com/Arislan-x/clinsaber},
  note    = {PandaMed Team, Wu Lab, Huashan Hospital, Fudan University; Shanghai Key Laboratory of Clinical and Translational Brain-Computer Interface Research}
}
```
