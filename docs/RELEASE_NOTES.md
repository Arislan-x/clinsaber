# ClinSaber Release Notes & Windows Portable Setup

**Language**: **English** | [简体中文](./RELEASE_NOTES.zh-CN.md)  
**Back to Repository Home**: [README.md](../README.md) · **Complete Button Reference**: [docs/USER_GUIDE.md](./USER_GUIDE.md) · **Official Website**: [https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)

---

## Quick Launch on Windows (`v1.0.1` · Zero External Dependencies)

1. Download **[`ClinSaber-v1.0.1-Windows-x64.zip`](https://github.com/Arislan-x/clinsaber/releases/download/v1.0.1/ClinSaber-v1.0.1-Windows-x64.zip)** from [GitHub Releases (`v1.0.1`)](https://github.com/Arislan-x/clinsaber/releases/tag/v1.0.1) and extract the entire archive to a local folder (such as `D:\ClinSaber` — do not launch directly inside a temporary archive preview).
2. Double-click **`Start-ClinSaber.cmd`** to launch the local service (`127.0.0.1:4311`, bundling portable Node.js 24 and R 4.6.2) and open ClinSaber in a standalone **Windows desktop application window**. No external Node.js, Python, R, Docker, or cloud LLM API key is required. Once running, you can also open **`http://127.0.0.1:4311`** in any web browser (Edge, Chrome, Firefox) interchangeably against the same live local workspace.
3. Follow the 10-minute walkthrough in **[`docs/USER_GUIDE.md`](./USER_GUIDE.md)** (or `User-Guide.html` inside the extracted folder) using **`examples/synthetic_demo_cohort.csv`** (`54` synthetic specimen rows across `42` simulated patients; zero real patient data). Double-click **`Stop-ClinSaber.cmd`** to stop the local background service.

---

## Release History

### `ClinSaber v1.0.1`

- **Native Research Manuscript (`Native`) & Lossless OpenXML Office Editing (`62` Typed ACRI/MCP Tools)**: Distinguishes live in-station **Native Research Manuscripts** (supporting `1:1` bilingual synchronization, structured citations, Git history, and R lineage blocks) from static `.docx`/`.pptx` files. Adds one-click **`Convert to Native Manuscript`** (`file_convert_to_document`, stripping Word track-change deletions and Zotero field-code noise while preserving headings, formatting, lists, and extractable tables) alongside lossless cross-run OpenXML editing (`office_file_edit`) for `.docx` and slide-scoped `.pptx` decks.
- **Equal-Rights Primary ↔ Secondary Real-Time Bilingual Studio & Academic Sentence Alignment**: Supports language-aware Primary/Secondary pairing (`zh ↔ en`, `ja ↔ zh`, etc.), one-click Primary ↔ Secondary swap, independent Primary or Secondary export (`DOCX / HTML / MD`), progressive SSE wave streaming with a SHA-256 paragraph block cache (`0 ms` cache reuse on unchanged blocks), surgical single-paragraph (`blockScope`) sync protecting hand-polished neighboring translations, and abbreviation-safe cross-lingual sentence alignment (`Dr.`, `et al.`, `Fig.`, `R 4.6.2`, `P = 0.003` with `1:1` / `1:2` highlight and **`⇄ Align peer`**).
- **Decoupled Fast Translation Routing & 1-Click Local Ollama MT Deployment**: Separates high-frequency manuscript translation from deep-reasoning Primary Research Agent models in *Settings → Models & API*, complete with GPU VRAM / system RAM / disk pre-flight checks and 1-click local open-source fast translation model deployment (`server/local-mt.mjs`).

### `ClinSaber v1.0.0`

- Initial public source-available architecture establishing the **Agent–Clinician Research Interface (ACRI)** across six connected local workspaces (**01 Data**, **02 Literature & Zotero**, **03 R 4.6.2 Statistics**, **04 Bilingual Manuscript Studio**, **05 Evidence Browser**, and **06 Specialist Multimodal Tools**), bundling zero-Docker `node:sqlite` + cell-level SHA-1 Git, disclosure-controlled `schema_only` privacy gates, pre-inference patient-unit deduplication, `HTTP 409` delivery-freshness protection, four multi-specialty declarative JSON rule packs (`packs/*.json`), and Narrow-Waist modality `tool-packs/`.
