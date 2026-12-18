<p align="left">
  <img src="./website/assets/brand/favicon.svg" width="54" alt="ClinSaber Emblem" />
</p>

# ClinSaber v1.0.0 · Local-First AI-Native Clinical Research Workstation

**Language**: **English** | [简体中文](./README.zh-CN.md)  
**Official Website**: **[https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)** *(Interactive chapters & online User Guide)*  
**Windows App (`v1.0.0`, Ready-to-Run)**: **[Download `ClinSaber-v1.0.0-Windows-x64.zip`](https://github.com/Arislan-x/clinsaber/releases/download/v1.0.0/ClinSaber-v1.0.0-Windows-x64.zip)** · **[Release Page (`v1.0.0`)](https://github.com/Arislan-x/clinsaber/releases/tag/v1.0.0)** *(Zero-install Windows desktop app + full web-browser control at `http://127.0.0.1:4311` · Bundled Node.js 24 & R 4.6.2)*  
**User Guide & Full Button Reference**: **[English Manual (`docs/USER_GUIDE.md`)](./docs/USER_GUIDE.md)** · **[中文完整教程与全按钮详解 (`docs/USER_GUIDE.zh-CN.md`)](./docs/USER_GUIDE.zh-CN.md)** · **[Practice Cohort CSV](./examples/synthetic_demo_cohort.csv)**

**ClinSaber** (**Clin**ician-centered **S**tateful **A**gent for **B**ilingual, **E**vidence-verified **R**esearch) is a local-first research workstation built for practicing clinicians, clinician-scientists, and translational medicine teams, and serves as the reference implementation of the **Agent–Clinician Research Interface (ACRI)**.

<p align="center">
  <img src="./website/assets/plates/app-r-statistics.png" width="100%" alt="ClinSaber v1.0.0 Statistics Workspace running local R 4.6.2 dual-track biostatistics" />
</p>

> **Academic Scope, Funding & Source-Available License**: ClinSaber is developed by the **PandaMed Team** within **Wu Lab** at Huashan Hospital, Fudan University (Co-First Authors: Sida Song, Xiaojia Liu; Co-Corresponding Authors: Lei Jin `8992@huashan.org.cn`, Hong Chen `cherrychen30@126.com`; Team & Licensing Mailbox: `pandamed@126.com`), supported by the National Natural Science Foundation of China (Young Scientists Fund [Category C], Grant No. `82502447`) and the Shanghai Science and Technology Committee, Shanghai Key Laboratory of Clinical and Translational Brain-Computer Interface Research (`24dz2261500`). ClinSaber is intended strictly for academic research and medical teaching (not a clinical diagnostic medical device) and is released as source-available software for non-commercial academic use under [LICENSE](./LICENSE) (*ClinSaber Academic & Non-Commercial Research License*, based on *PolyForm Noncommercial License 1.0.0*).

---

## Download & Run on Windows (`v1.0.0` · Zero Installation)

1. Download **[`ClinSaber-v1.0.0-Windows-x64.zip`](https://github.com/Arislan-x/clinsaber/releases/download/v1.0.0/ClinSaber-v1.0.0-Windows-x64.zip)** from [GitHub Releases (`v1.0.0`)](https://github.com/Arislan-x/clinsaber/releases/tag/v1.0.0) and extract the entire archive to a local folder (e.g. `D:\ClinSaber`).
2. Double-click **`Start-ClinSaber.cmd`** to start the local service and open ClinSaber in a standalone **Windows desktop application window** (no Node.js, R, Docker, or cloud API keys required). **Once launched, in addition to the standalone desktop app window, you can also open `http://127.0.0.1:4311` directly in any web browser (Edge, Chrome, Firefox, etc.) to browse and operate the full workstation interchangeably on the same live local state.**
3. Open **`User-Guide.html`** inside the extracted folder (or read **[`docs/USER_GUIDE.md`](./docs/USER_GUIDE.md)**) and import **`examples/synthetic_demo_cohort.csv`** (`54` synthetic specimen rows → `42` unique patients) to walk through the 10-minute end-to-end clinical research loop and consult the complete button-by-button UI reference. Double-click `Stop-ClinSaber.cmd` to stop the local background service.

---

## Six Connected Local Workspaces

| **01 · Data Workspace** (Master & project Git tables) | **02 · Literature & Zotero** (CiteKey & zero-lock local sync) |
| :---: | :---: |
| <img src="./website/assets/plates/app-data-workspace.png" width="100%" alt="01 Data Workspace" /> | <img src="./website/assets/plates/app-literature-zotero.png" width="100%" alt="02 Literature and Zotero Workspace" /> |
| **03 · R 4.6.2 Statistics** (Dual parametric/non-parametric & plots) | **04 · Manuscript Studio** (1:1 Chinese ↔ English mirror & Word/PPTX) |
| <img src="./website/assets/plates/app-r-statistics.png" width="100%" alt="03 R 4.6.2 Statistics Workspace" /> | <img src="./website/assets/plates/app-bilingual-manuscript.png" width="100%" alt="04 Bilingual Manuscript Workspace" /> |
| **05 · Evidence Browser** (PubMed, DOI & ClinicalTrials.gov capture) | **06 · Specialist Tools** (WSI, DICOM, IGV, RStudio & Rule Verifier) |
| <img src="./website/assets/plates/app-evidence-browser.png" width="100%" alt="05 Evidence Browser Workspace" /> | <img src="./website/assets/plates/app-clinical-tools.png" width="100%" alt="06 Specialist Tools Workspace" /> |

---

## Architectural Highlights

1. **Table-as-Database & Zero-Docker SQLite Engine**: Spreadsheets become Git-versioned relational tables (`raw -> intermediate -> derived`) running out of the box on built-in `node:sqlite` (with optional Baserow integration), cell-level history, and optimistic concurrency locks (`expected_version`).
2. **Disclosure-Controlled `schema_only` Privacy & Patient-Unit Guardrails**: Protected tables keep raw patient rows, names, and hospital identifiers on local hardware—exposing only column schemas and small-cell-suppressed, percentile-trimmed summaries to AI models while enforcing independent patient-level deduplication before statistical inference.
3. **Three Autonomy Modes & Cognitive Anchor Checkpoints**: Switch seamlessly between **Guided**, **Co-Pilot** (atomic lock-claimed clinician sign-off before inclusion, deduplication, or protocol-defining writes, capturing `Why-Not` clinical rationale), and **Manual** (full visual workstation without connecting any LLM API).
4. **1:1 Bilingual Manuscript Mirror & `HTTP 409` Delivery-Freshness Gate**: Side-by-side identically formatted Chinese and English sheets preserve citations and R provenance snapshots; when upstream cohort edits invalidate bound downstream statistics, `server/freshness.mjs` blocks stale `.docx` / `.pptx` / mail export via `HTTP 409 STALE_DELIVERY` until explicit recomputation and synchronization.
5. **Model-Agnostic ACRI / MCP Contract & Multi-Specialty Rule Packs**: Built-in declarative JSON rule packs (`packs/*.json`) span Neurosurgery & Neuropathology, Solid-Tumor Oncology, Cardiology & Pharmacogenomics, and Critical Care, accessible to both the built-in streaming client and external agents (`server/mcp.mjs`, OpenAI Codex, Claude Code, Google Gemini / Antigravity, Cursor, or air-gapped hospital Ollama / vLLM GPUs).

---

## Developer Build & CLI

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

```powershell
# CLI workflow example
.\.runtime
ode
ode.exe scripts/clinsaber-cli.mjs ingest --project "HF-Followup" --file "followup.xlsx" --name "cohort"
.\.runtime
ode
ode.exe scripts/clinsaber-cli.mjs clean --project "HF-Followup" --table "cohort" --unit "patient_id"
.\.runtime
ode
ode.exe scripts/clinsaber-cli.mjs stats --project "HF-Followup" --table "<patient_table_id>" --type table1_sci --group "treatment_arm"

# Automated deterministic regression suite
$env:PATH = "$PWD\.runtime
ode;$env:PATH"
.\.runtime
ode
ode.exe .
ode_modules	ypescriptin	sc --noEmit
.\.runtime
ode
ode.exe .
ode_modulesiteinite.js build
.\.runtime
ode
ode.exe --test --test-concurrency=1 tests/*.test.mjs
```

---

## Software Citation

```bibtex
@software{clinsaber2026,
  title   = {ClinSaber: Local-First AI-Native Clinical Research Workstation and Agent-Clinician Research Interface (ACRI)},
  author  = {Song, Sida and Liu, Xiaojia and Xu, Yueran and Chen, Zecheng and Wu, Jinsong and Chen, Hong and Jin, Lei},
  version = {1.0.0},
  year    = {2026},
  note    = {PandaMed Team, Wu Lab, Huashan Hospital, Fudan University; Shanghai Key Laboratory of Clinical and Translational Brain-Computer Interface Research}
}
```
