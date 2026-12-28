# ClinSaber Release Notes & Windows Portable Setup

**Language**: **English** | [简体中文](./RELEASE_NOTES.zh-CN.md)  
**Back to Repository Home**: [README.md](../README.md) · **Complete Button Reference**: [docs/USER_GUIDE.md](./USER_GUIDE.md) · **Official Website**: [https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)

---

## Quick Launch on Windows (`v1.1.0` · Zero External Dependencies)

1. Download **[`ClinSaber-v1.1.0-Windows-x64.zip`](https://github.com/Arislan-x/clinsaber/releases/download/v1.1.0/ClinSaber-v1.1.0-Windows-x64.zip)** from [GitHub Releases (`v1.1.0`)](https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.0) and extract the entire archive to a local folder (such as `D:\ClinSaber` — do not launch directly inside a temporary archive preview).
2. Extract ClinSaber-v1.1.0-Windows-x64.zip completely and double-click ClinSaber.exe. Node.js 24 and R 4.6.2 are included. The desktop app runs without a browser or terminal. Open http://127.0.0.1:4311 in a browser to use the same running service. The language icon at the top right switches between English and Chinese.
3. Closing the window hides it in the tray by default. Change this under Settings → General. The power button quits the app and stops only its own backend. Before upgrading, stop the service and back up both data and project folders. The desktop data folder defaults to %APPDATA%\ClinSaber\.data. To reuse an existing workspace, set CLINSABER_DATA_DIR to its absolute data path before launch. Never run two services on the same data folder.

---

## Release History

### `ClinSaber v1.1.0`

- Preview files across projects without switching the active project. Archive and restore projects from the sidebar. Full-screen zoom preserves manuscript line breaks and saved font sizes.
- Desktop, browser and MCP clients share the same live backend. Each client stores its own language and theme preferences.
- SHA-256: `638d7ee59a1db416d5cc19e4f43891605ebe4053cf1de56de328ee05964685cd`

### `ClinSaber v1.0.1`

- **Native Research Manuscript (`Native`) & Lossless OpenXML Office Editing (`62` Typed ACRI/MCP Tools)**: Distinguishes live in-station **Native Research Manuscripts** (supporting `1:1` bilingual synchronization, structured citations, Git history, and R lineage blocks) from static `.docx`/`.pptx` files. Adds one-click **`Convert to Native Manuscript`** (`file_convert_to_document`, stripping Word track-change deletions and Zotero field-code noise while preserving headings, formatting, lists, and extractable tables) alongside lossless cross-run OpenXML editing (`office_file_edit`) for `.docx` and slide-scoped `.pptx` decks.
- **Equal-Rights Primary ↔ Secondary Real-Time Bilingual Studio & Academic Sentence Alignment**: Supports language-aware Primary/Secondary pairing (`zh ↔ en`, `ja ↔ zh`, etc.), one-click Primary ↔ Secondary swap, independent Primary or Secondary export (`DOCX / HTML / MD`), progressive SSE wave streaming with a SHA-256 paragraph block cache (`0 ms` cache reuse on unchanged blocks), surgical single-paragraph (`blockScope`) sync protecting hand-polished neighboring translations, and abbreviation-safe cross-lingual sentence alignment (`Dr.`, `et al.`, `Fig.`, `R 4.6.2`, `P = 0.003` with `1:1` / `1:2` highlight and **`⇄ Align peer`**).
- **Decoupled Fast Translation Routing & 1-Click Local Ollama MT Deployment**: Separates high-frequency manuscript translation from deep-reasoning Primary Research Agent models in *Settings → Models & API*, complete with GPU VRAM / system RAM / disk pre-flight checks and 1-click local open-source fast translation model deployment (`server/local-mt.mjs`).

### `ClinSaber v1.0.0`

- Initial public source-available architecture establishing the **Agent–Clinician Research Interface (ACRI)** across six connected local workspaces (**01 Data**, **02 Literature & Zotero**, **03 R 4.6.2 Statistics**, **04 Bilingual Manuscript Studio**, **05 Evidence Browser**, and **06 Specialist Multimodal Tools**), bundling zero-Docker `node:sqlite` + cell-level SHA-1 Git, disclosure-controlled `schema_only` privacy gates, pre-inference patient-unit deduplication, `HTTP 409` delivery-freshness protection, four multi-specialty declarative JSON rule packs (`packs/*.json`), and Narrow-Waist modality `tool-packs/`.
