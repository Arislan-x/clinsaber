# ClinSaber 版本发行说明与 Windows 免安装运行指南

**文档语言**：[English](./RELEASE_NOTES.md) | **简体中文**  
**返回仓库首页**：[README.zh-CN.md](../README.zh-CN.md) · **完整按钮操作手册**：[docs/USER_GUIDE.zh-CN.md](./USER_GUIDE.zh-CN.md) · **项目学术官网**：[https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)

---

## 桌面版快速启动（v1.1.3）

1. [GitHub Releases · v1.1.3](https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.3) · 下载 v1.1.3 安装包：Windows（x64 或 ARM64）、macOS（Apple 芯片或 Intel）、Debian/Ubuntu（amd64 或 arm64）。Windows x64 内置 R，其他平台运行统计分析需安装 R 并确保 Rscript 可用。启动 ClinSaber 后，网页和 MCP 可连接同一后台。
2. 关闭窗口默认收至托盘，电源按钮用于退出。升级前先备份数据和项目目录。由桌面端启动后台时，可在「设置 → 系统与关于」查看日志或选择已有资料目录，完全退出并重启后生效。环境变量 CLINSABER_DATA_DIR 优先；切换目录不会合并数据库。
3. 请核对 SHA256SUMS-1.1.3.txt。Windows 安装包未经发行者签名，macOS 安装包未经公证。

---

## 版本演进记录

### `ClinSaber v1.1.3`

- 修复 Windows 工作区全屏顶栏右侧 144px 底线断边与深色模式色差块；窄栏 Word 预览「大纲」抽屉支持按 Esc 或点击空白收起且不误退全屏。
- 遵循单一入口原则：深浅主题与中英语言一键切换统一置于顶栏右上角；补齐 macOS `.icns` 图标，Linux `.deb` 新增 `/usr/bin/clinsaber` 软链及 Ubuntu 24.04 AppArmor/沙箱配置。
- [Windows, macOS, Debian/Ubuntu · x64 & ARM64](https://github.com/Arislan-x/clinsaber/actions/runs/52498267556)

### `ClinSaber v1.1.2`

- 全屏时可点右上角按钮或按 Esc 退出。文件预览区变窄时，操作栏会换行，让长文件名保持横排。Word 章节导航在窄栏中默认收起，点「大纲」可跳转。
- [Windows, macOS, Debian/Ubuntu · x64 & ARM64](https://github.com/Arislan-x/clinsaber/actions/runs/52341221267)

### `ClinSaber v1.1.1`

- 支持 .csmd 文件只读预览、恢复上次工作区和检查新版本。更新需手动下载并安装。
- [Windows, macOS, Debian/Ubuntu · x64 & ARM64](https://github.com/Arislan-x/clinsaber/actions/runs/52261266129)

### `ClinSaber v1.1.0`

- 支持跨项目只读预览、项目归档和恢复；文稿全屏等比放大，不改变换行及保存的字号。
- 桌面端、网页与 MCP 接入同一后台时共享数据。语言和主题偏好分别保存在各端。
- SHA-256: `638d7ee59a1db416d5cc19e4f43891605ebe4053cf1de56de328ee05964685cd`

### `ClinSaber v1.0.1`

- **原生研究文稿（`原生`）体系与 Office 原包无损编辑（扩展至 `62` 项强类型 ACRI/MCP 工具）**：清晰区分站内活文稿（`原生研究文稿`，原生承载 `1:1` 双语同构、引文管理、Git 历史与 R 统计血缘区块）与 `.docx`/`.pptx` 归档文件——新增 **`转为原生研究文稿`**（`file_convert_to_document`，自动剥离 Word 修订删除痕迹与 Zotero 域代码噪声，完整保留标题、格式、列表与可入库表格），以及支持跨 XML Run 原地无损替换与追加的 **`office_file_edit`**（完整保留页眉样式与指定幻灯片页码范围）。
- **主文稿 ↔ 副文稿平权实时流式双语与学术跨语种分句对齐**：支持按主稿语种自动配对副稿（`中 ↔ 英`、`日 ↔ 中` 等）、一键互换主副文稿、主稿或副稿独立按需导出（`DOCX / HTML / MD`）、基于段落 SHA-256 块缓存的渐进式 SSE 波次流式同步（未改动段落 `0 ms` 复用缓存）、保护邻段人工精修译文的**单段精准同步**（`blockScope`），以及免疫 `Dr.`、`et al.`、`Fig.`、`R 4.6.2`、`P = 0.003` 等学术缩写误切分的 `1:1 / 1:2` 跨语种分句高亮与 **`⇄ 对侧跳至此处`** 视线对齐辅助。
- **快慢双模型解耦路由与本机轻量翻译模型一键预检部署**：在“设置 → 模型与连接”中将文稿高频快译路由与开启深度思考链的科研主模型解耦，内置显存 / 内存 / 磁盘环境预检与本地 Ollama 开源轻量翻译模型一键拉取、冒烟自检及零思考链开销激活（`server/local-mt.mjs`）。

### `ClinSaber v1.0.0`

- 首次公开基于 **临床研究人机接口（ACRI）** 构建的六大常驻联动工作空间架构（**01 数据库**、**02 文献与 Zotero**、**03 R 4.6.2 生物统计**、**04 双语文稿工作台**、**05 循证浏览器**、**06 专科多模态工具与插件库**），集成免 Docker 的 `node:sqlite` + 单元格级 SHA-1 Git 存储引擎、`schema_only` 披露受控隐私边界、推断前患者级实验单元去重护栏、`HTTP 409` 过期交付门控、四大临床专科声明式 JSON 指南规则包（`packs/*.json`）以及统一接入契约 `tool-packs/`。
