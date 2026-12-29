# ClinSaber Release Notes & Windows Portable Setup

**Language**: **English** | [简体中文](./RELEASE_NOTES.zh-CN.md)  
**Back to Repository Home**: [README.md](../README.md) · **Complete Button Reference**: [docs/USER_GUIDE.md](./USER_GUIDE.md) · **Official Website**: [https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)

---

## Desktop setup (v1.1.3)

1. [GitHub Releases · v1.1.3](https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.3) · Download the v1.1.3 installer for Windows (x64 or ARM64), macOS (Apple silicon or Intel), or Debian/Ubuntu (amd64 or arm64). Windows x64 bundles R. For statistical analysis on other platforms, install R and make Rscript available. Open ClinSaber to start the local service. The browser and MCP can connect to that same service.
2. The window closes to the tray by default. Use the power button to exit. Back up the data and project folders before upgrading. In a desktop-managed session, use Settings → System and About to open logs or switch to an existing data directory, then fully quit and relaunch. CLINSABER_DATA_DIR takes precedence. Switching folders never merges databases.
3. Verify SHA256SUMS-1.1.3.txt. Windows installers are not publisher-signed. macOS builds are not notarized.

---

## Release History

### `ClinSaber v1.1.3`

- Seamless edge-to-edge Windows fullscreen header across light and dark themes; narrow Word Outline drawer dismisses with Esc or outside click without exiting fullscreen.
- Single-entry top-right Theme and Language toggles; custom macOS `.icns` app icon; Linux `.deb` `/usr/bin/clinsaber` symlink and Ubuntu 24.04 AppArmor/sandbox setup.
- [Windows, macOS, Debian/Ubuntu · x64 & ARM64](https://github.com/Arislan-x/clinsaber/actions/runs/52498267556)

### `ClinSaber v1.1.2`

- Exit fullscreen with the toolbar button or Esc. File previews wrap the toolbar instead of squeezing long names. In narrow Word previews, open Outline to jump to a section.
- [Windows, macOS, Debian/Ubuntu · x64 & ARM64](https://github.com/Arislan-x/clinsaber/actions/runs/52341221267)

### `ClinSaber v1.1.1`

- Open .csmd files in read-only preview, resume a previous workspace, and check for new versions. Updates are downloaded and installed manually.
- [Windows, macOS, Debian/Ubuntu · x64 & ARM64](https://github.com/Arislan-x/clinsaber/actions/runs/52261266129)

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
