<p align="left">
  <img src="./website/assets/brand/favicon.svg" width="54" alt="ClinSaber 徽标" />
</p>

# ClinSaber v1.0.1 · 本地优先的临床医生 AI 原生科研工作站

**界面语言**：[English](./README.md) | **简体中文**  
**项目官网**：**[https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)** *（交互式学术专题官网与在线使用教程）*  
**Windows 下载即用版（`v1.0.1`）**：**[下载 `ClinSaber-v1.0.1-Windows-x64.zip`](https://github.com/Arislan-x/clinsaber/releases/download/v1.0.1/ClinSaber-v1.0.1-Windows-x64.zip)** · **[版本发布页 (`v1.0.1`)](https://github.com/Arislan-x/clinsaber/releases/tag/v1.0.1)** *（免安装独立应用端窗口 + 浏览器 `http://127.0.0.1:4311` 双端同步操控 · 已内置便携 Node.js 24、R 4.6.2 与 `62` 项强类型 ACRI/MCP 工具）*  
**完整使用教程与全按钮详解**：**[中文图文手册 (`docs/USER_GUIDE.zh-CN.md`)](./docs/USER_GUIDE.zh-CN.md)** · **[English Manual (`docs/USER_GUIDE.md`)](./docs/USER_GUIDE.md)** · **[配套纯合成练习队列 CSV](./examples/synthetic_demo_cohort.csv)**

**ClinSaber**（**Clin**ician-centered **S**tateful **A**gent for **B**ilingual, **E**vidence-verified **R**esearch）是面向一线临床医生、临床科学家与转化医学团队的本地优先科研工作站，同时也是 **临床研究人机接口（Agent–Clinician Research Interface, ACRI）** 的参考实现。

<p align="center">
  <img src="./website/assets/plates/app-r-statistics.png" width="100%" alt="ClinSaber v1.0.1 统计工作空间本地运行 R 4.6.2 双轨生物统计实机界面" />
</p>

> **学术用途与源码可用许可声明**：ClinSaber 由复旦大学附属华山医院 **Wu Lab**（上海市脑机接口临床试验与转化重点实验室）组内学术团队 **PandaMed Team** 研发（学术协作、专科规则包共建与商业授权联系邮箱：`pandamed@126.com`）。本系统仅供非商业学术科研与医学教学使用（非临床诊断医疗器械），依据 [LICENSE](./LICENSE)（基于 *PolyForm Noncommercial License 1.0.0* 的非商业学术源码可用协议）开放源码。

---

## Windows 免安装下载即用指南（`v1.0.1`）

1. 从 [GitHub Releases (`v1.0.1`)](https://github.com/Arislan-x/clinsaber/releases/tag/v1.0.1) 下载 **[`ClinSaber-v1.0.1-Windows-x64.zip`](https://github.com/Arislan-x/clinsaber/releases/download/v1.0.1/ClinSaber-v1.0.1-Windows-x64.zip)**，完整解压缩到本地任意文件夹（如 `D:\ClinSaber`）。
2. 双击 **`Start-ClinSaber.cmd`** 即可启动本地服务并以**独立桌面应用窗口（应用端）**打开 ClinSaber（无需另装 Node.js、R、Docker，不配云端 API 亦可完整离线运行）。**打开应用后，除了在独立应用端窗口操作外，也可随时在任意网页浏览器（Edge / Chrome / Firefox 等）访问 `http://127.0.0.1:4311` 直接浏览并完整操控全部六大工作空间（应用端与浏览器端实时共享同一套本机数据库与工作区状态）。**
3. 解压目录内随附离线双语图文手册 **`User-Guide.html`**（或在线阅读 **[`docs/USER_GUIDE.zh-CN.md`](./docs/USER_GUIDE.zh-CN.md)**）及零隐私风险的纯合成练习队列 **`examples/synthetic_demo_cohort.csv`**（`54` 条标本 → `42` 名虚拟患者），涵盖 10 分钟实操闭环与全站每个页面、每个按钮的详细使用说明。关闭后台服务双击 `Stop-ClinSaber.cmd`。

---

## `v1.0.1` 版本核心升级

- **原生研究文稿（`原生`）正名与 Office 原包无损编辑（扩展至 `62` 项强类型 ACRI/MCP 工具）**：清晰区分站内活文稿（`原生研究文稿`，支持 1:1 双语同构、引文、Git 与 R 统计血缘）与 `.docx`/`.pptx` 归档文件——新增 **`转为原生研究文稿`**（`file_convert_to_document`，自动滤除 Word 修订删除残留与 Zotero 域代码噪声，高保真保留标题、格式、列表与可入库表格），以及支持跨 XML Run 原地无损替换与追加的 **`office_file_edit`**（保留页眉样式与指定幻灯片页码范围）。
- **主文稿 ↔ 副文稿平权实时流式双语与学术跨语种分句对齐**：支持按主稿语种自动配对副稿（`中 ↔ 英`、`日 ↔ 中` 等）、一键互换主副文稿、主稿/副稿独立按需导出（`DOCX / HTML / MD`）、基于段落 SHA-256 块缓存的渐进式 SSE 波次流式翻译（未改动段落 `0 ms` 命中缓存）、保护邻段人工精修译文的**单段精准同步**（`blockScope`），以及免疫 `Dr.`、`et al.`、`Fig.`、`R 4.6.2`、`P = 0.003` 误切分的 `1:1 / 1:2` 跨语种分句高亮与 **`⇄ 对侧跳至此处`** 视线对齐辅助。
- **快慢双模型解耦路由与本机轻量翻译模型一键预检部署**：在“设置 → 模型与连接”中将文稿高频快译模型与开启深度思考链的科研主模型解耦，内置显存/内存/磁盘环境预检与本地 Ollama 开源轻量翻译模型一键拉取、冒烟自检及零思考链开销激活（`server/local-mt.mjs`）。

---

## 六大实时联动本地工作空间

| **01 · 数据工作空间**（跨课题共享主表与课题 Git 衍生表） | **02 · 文献与 Zotero**（引用短标与本机零锁冲突同步） |
| :---: | :---: |
| <img src="./website/assets/plates/app-data-workspace.png" width="100%" alt="01 数据工作空间" /> | <img src="./website/assets/plates/app-literature-zotero.png" width="100%" alt="02 文献与 Zotero 工作空间" /> |
| **03 · R 4.6.2 生物统计**（参数/非参数双轨检验与高清矢量图） | **04 · 双语文稿空间**（1:1 同格式中英对照写作与 Word/PPT 导出） |
| <img src="./website/assets/plates/app-r-statistics.png" width="100%" alt="03 R 4.6.2 统计工作空间" /> | <img src="./website/assets/plates/app-bilingual-manuscript.png" width="100%" alt="04 双语文稿工作空间" /> |
| **05 · 循证浏览器**（临床试验与 PubMed 检索及网页表格沉淀） | **06 · 专科工具空间**（病理 WSI、DICOM、IGV、RStudio 与指南核验） |
| <img src="./website/assets/plates/app-evidence-browser.png" width="100%" alt="05 循证浏览器工作空间" /> | <img src="./website/assets/plates/app-clinical-tools.png" width="100%" alt="06 专科工具工作空间" /> |

---

## 核心架构特性

1. **表格即活数据库与零 Docker 双模引擎**：研究表格即带单元格级 Git 历史与乐观锁（`expected_version`）的关系型活表（`raw -> intermediate -> derived`），未安装 Docker 的医院电脑可无缝运行于内置 `node:sqlite` 引擎，原生支持 `.xlsx/.csv` 双向流转。
2. **披露受控 `schema_only` 隐私边界与独立患者单元护栏**：受保护数据表将患者姓名、住院号与逐行原始记录严格留在本机，仅向大模型返回字段结构与经小样本抑制、分位裁剪的汇总特征，并在统计推断前强制核查与归并同一患者的重复就诊/多张切片记录。
3. **三档人机协同自主度与认知锚点把关**：支持随时切换 **`引导自动 Guided`**、**`写前把关 Co-Pilot`**（在修改纳排、去重归并或方法学分支前由医生通过乐观锁确认，并沉淀 `Why-Not` 临床裁量理由）与 **`纯手动台 Manual`**（不连接任何大模型 API 亦可完整使用）。
4. **1:1 主副文稿平权双语同构与 `HTTP 409` 交付新鲜度门控**：左右对称铺开格式一致的主文稿与副文稿，兼具段落级 SHA-256 增量缓存、单段精准重译与学术分句阅读对齐，自动保护引文角标与 R 统计血缘快照；当上游队列筛选修订导致下游统计过期时，`server/freshness.mjs` 默认以 `HTTP 409 STALE_DELIVERY` 拦截过期 Word / PPT / 邮件导出，直至显式重算同步。
5. **模型无关的 62 项 ACRI / MCP 工具契约与多专科指南规则包**：内置神经外科与神经病理、实体瘤疗效与标志物、心血管与药物基因组、急危重症四套声明式 JSON 指南规则包（`packs/*.json`），通过 62 项强类型工具同时支持内置对话与外部智能体客户端（`server/mcp.mjs`、OpenAI Codex、Claude Code、Google Gemini / Antigravity、Cursor 以及院内离线单卡 Ollama / vLLM）。

---

## 开发者构建与命令行接口

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

```powershell
# 命令行调用示例
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs ingest --project "HF-Followup" --file "followup.xlsx" --name "cohort"
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs clean --project "HF-Followup" --table "cohort" --unit "patient_id"
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs stats --project "HF-Followup" --table "<患者级表 ID>" --type table1_sci --group "treatment_arm"

# 自动化软件回归测试套件
$env:PATH = "$PWD\.runtime\node;$env:PATH"
.\.runtime\node\node.exe .\node_modules\typescript\bin\tsc --noEmit
.\.runtime\node\node.exe .\node_modules\vite\bin\vite.js build
.\.runtime\node\node.exe --test --test-concurrency=1 tests/*.test.mjs
```

---

## 软件引用（BibTeX）

```bibtex
@software{clinsaber2026,
  title   = {ClinSaber: Local-First AI-Native Clinical Research Workstation and Agent-Clinician Research Interface (ACRI)},
  author  = {Song, Sida and Liu, Xiaojia and Xu, Yueran and Chen, Zecheng and Wu, Jinsong and Chen, Hong and Jin, Lei},
  version = {1.0.1},
  year    = {2026},
  note    = {PandaMed Team, Wu Lab, Huashan Hospital, Fudan University; Shanghai Key Laboratory of Clinical and Translational Brain-Computer Interface Research}
}
```
