# ClinSaber 版本发行说明与 Windows 免安装运行指南

**文档语言**：[English](./RELEASE_NOTES.md) | **简体中文**  
**返回仓库首页**：[README.zh-CN.md](../README.zh-CN.md) · **完整按钮操作手册**：[docs/USER_GUIDE.zh-CN.md](./USER_GUIDE.zh-CN.md) · **项目学术官网**：[https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)

---

## Windows 免安装下载与快速启动（`v1.0.1`）

1. 从 [GitHub Releases (`v1.0.1`)](https://github.com/Arislan-x/clinsaber/releases/tag/v1.0.1) 下载 **[`ClinSaber-v1.0.1-Windows-x64.zip`](https://github.com/Arislan-x/clinsaber/releases/download/v1.0.1/ClinSaber-v1.0.1-Windows-x64.zip)**，完整解压缩到本地磁盘目录（如 `D:\ClinSaber`，请勿在压缩软件临时预览窗口内直接运行）。
2. 双击 **`Start-ClinSaber.cmd`** 启动本机服务（默认监听 `127.0.0.1:4311`，已内置便携版 Node.js 24 与 R 4.6.2 统计引擎）并以**独立桌面应用窗口**打开 ClinSaber——无需另装 Node.js、Python、R、Docker，不配置任何大模型 API 密钥亦可完整离线运行。启动后除独立桌面窗口外，您也可随时在任意浏览器（Edge / Chrome / Firefox）访问 **`http://127.0.0.1:4311`** 双端同步操作同一套本机工作区状态。
3. 配合随包附带的纯合成练习队列 **`examples/synthetic_demo_cohort.csv`**（`54` 条模拟标本记录 → `42` 名虚拟患者，零真实患者信息），对照 **[`docs/USER_GUIDE.zh-CN.md`](./docs/USER_GUIDE.zh-CN.md)**（或解压目录内的离线版 `User-Guide.html`）可在 10 分钟内走完从患者级去重到 `HTTP 409` 保鲜导出的完整闭环。需停止后台服务时双击 **`Stop-ClinSaber.cmd`**。

---

## 版本演进记录

### `ClinSaber v1.0.1`

- **原生研究文稿（`原生`）体系与 Office 原包无损编辑（扩展至 `62` 项强类型 ACRI/MCP 工具）**：清晰区分站内活文稿（`原生研究文稿`，原生承载 `1:1` 双语同构、引文管理、Git 历史与 R 统计血缘区块）与 `.docx`/`.pptx` 归档文件——新增 **`转为原生研究文稿`**（`file_convert_to_document`，自动剥离 Word 修订删除痕迹与 Zotero 域代码噪声，完整保留标题、格式、列表与可入库表格），以及支持跨 XML Run 原地无损替换与追加的 **`office_file_edit`**（完整保留页眉样式与指定幻灯片页码范围）。
- **主文稿 ↔ 副文稿平权实时流式双语与学术跨语种分句对齐**：支持按主稿语种自动配对副稿（`中 ↔ 英`、`日 ↔ 中` 等）、一键互换主副文稿、主稿或副稿独立按需导出（`DOCX / HTML / MD`）、基于段落 SHA-256 块缓存的渐进式 SSE 波次流式同步（未改动段落 `0 ms` 复用缓存）、保护邻段人工精修译文的**单段精准同步**（`blockScope`），以及免疫 `Dr.`、`et al.`、`Fig.`、`R 4.6.2`、`P = 0.003` 等学术缩写误切分的 `1:1 / 1:2` 跨语种分句高亮与 **`⇄ 对侧跳至此处`** 视线对齐辅助。
- **快慢双模型解耦路由与本机轻量翻译模型一键预检部署**：在“设置 → 模型与连接”中将文稿高频快译路由与开启深度思考链的科研主模型解耦，内置显存 / 内存 / 磁盘环境预检与本地 Ollama 开源轻量翻译模型一键拉取、冒烟自检及零思考链开销激活（`server/local-mt.mjs`）。

### `ClinSaber v1.0.0`

- 首次公开基于 **临床研究人机接口（ACRI）** 构建的六大常驻联动工作空间架构（**01 数据库**、**02 文献与 Zotero**、**03 R 4.6.2 生物统计**、**04 双语文稿工作台**、**05 循证浏览器**、**06 专科多模态工具与插件库**），集成免 Docker 的 `node:sqlite` + 单元格级 SHA-1 Git 存储引擎、`schema_only` 披露受控隐私边界、推断前患者级实验单元去重护栏、`HTTP 409` 过期交付门控、四大临床专科声明式 JSON 指南规则包（`packs/*.json`）以及统一接入契约 `tool-packs/`。
