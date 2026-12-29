<p align="center">
  <img src="./docs/brand/clinsaber-pandamed-emblems.svg" height="104" alt="ClinSaber 与 PandaMed 官方双徽标" />
</p>

<h1 align="center">ACRI &amp; ClinSaber</h1>

<p align="center">
  <strong>临床研究人机接口（ACRI）与医生的 AI 原生临床科研工作站</strong><br />
  <em>本地优先 · 资产第一性 · 模型无关 · 源于一线临床与病理实践，服务医院里的每一个科室</em>
</p>

<p align="center">
  <a href="./README.md">English</a> · <strong>简体中文</strong> &nbsp;|&nbsp;
  <a href="https://arislan-x.github.io/clinsaber/"><strong>交互式学术官网</strong></a> &nbsp;|&nbsp;
  <a href="./docs/USER_GUIDE.zh-CN.md">使用教程</a> &nbsp;|&nbsp;
  <a href="https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.3">桌面下载 · v1.1.3</a> &nbsp;|&nbsp;
  <a href="./docs/RELEASE_NOTES.zh-CN.md">版本发行说明</a>
</p>

**[ClinSaber v1.1.3 · Windows / macOS / Linux](https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.3)** 修复 Windows 全屏顶栏右侧底线断边与深色色差块；窄栏 Word「大纲」抽屉支持 Esc 或点击空白收起且不误退全屏；顶栏右上角单一入口一键切换主题与语言；补齐 macOS `.icns` 图标与 Linux `.deb` `/usr/bin/clinsaber` 及 Ubuntu 24.04 AppArmor 配置。升级前请备份数据，参阅[启动与迁移说明](./docs/RELEASE_NOTES.zh-CN.md)。

---

## 一、 什么是 ACRI 与 ClinSaber

绝大多数真实的临床医学发现，起点并不是整洁的代码仓库，而是科室积攒多年的随访登记表、数字病理切片、CT/MRI 影像序列与病程记录。然而，今天的临床研究者长期被困在两种彼此割裂的工具形态之间：

- **传统桌面五软件孤岛（`HCI`）** —— 为发表一项队列研究，医生不得不在 Excel（洗表）、SPSS / R（统计）、Zotero（文献）、Word（写稿）和翻译工具之间反复复制粘贴。人工掌控感虽强，却毫无跨工具数据血缘：只要审稿人要求调整一条纳入排除标准，整套基线表、生存曲线和正文数字就必须推倒手工重抄。
- **无状态公网聊天框与程序员代码终端（`ACI`）** —— 将患者原始表格直接上传至公有云聊天窗口触碰医院伦理与数据安全红线；而缺乏临床方法学约束的裸脚本智能体又极易将同一名患者的多次复诊、多块活检或多张染色切片误作独立个体（伪重复），在黑箱中算出失真的统计显著性。

为此，我们提出专门面向临床队列科研的第三种接口范式 —— **ACRI（*Agent–Clinician Research Interface*，临床研究人机接口）**，由理念、架构与协议三层构成：

1. **理念层（Paradigm）** —— 摒弃将患者表格当作一次性聊天附件的无状态交互，确立**“多维表格即一等公民活数据库”**，将大模型的推理规划与患者逐行原始明细做物理分离（`127.0.0.1` 本机 `schema_only` 披露受控边界）。
2. **架构层（Stateful Architecture）** —— 在医生本机将六个常驻工作空间连入同一张血缘依赖图，在底层统一施加单元格级 Git 版本控制、推断前独立患者单元去重护栏、多专科显式指南核验与交付新鲜度门控。
3. **协议层（Protocol & Local Bridge）** —— 将同一套强类型六库工具契约同时暴露为内置流式智能体、标准 **Model Context Protocol（`MCP stdio`）** 与本机 **ACRI HTTP 自发现桥接协议**，使云端旗舰模型、外部编程智能体（OpenAI Codex、Claude Code、Google Gemini / Antigravity、Cursor）与医院内网单卡开源模型共享同一套临床科研纪律。

**ClinSaber**（**Clin**ician-centered **S**tateful **A**gent for **B**ilingual, **E**vidence-verified **R**esearch）由复旦大学附属华山医院吴劲松实验室（**Wu Lab**）组内学术团队 **PandaMed Team** 研发，是基于 ACRI 构建的开源学术参考工作站——在医生自己的电脑上重新拼合那张完整的临床科研书桌，让研究者得以委托繁琐科研劳动，而始终掌握科学决策主导权。

<p align="center">
  <img src="./website/assets/plates/app-data-workspace.png" width="100%" alt="ClinSaber 工作站：同屏融合分层队列数据库、本地 Git 血缘、明细不出域隐私锁与 ACRI 研究智能体" />
</p>

---

## 二、 我们的期望与学术初心

围绕 ACRI 与 ClinSaber，我们怀有两项核心期许：

- **加速、引导并赋能每一位临床研究者，而不让渡科研主导权** —— 真正面向临床专业人群的 AI 原生工作站，可用性应当达到一线专业开发工具的水准，同时尊重不同研究者的认知阶段与信任边界：面对科研新手，能主动提示下一节点、边做边教；面对想法丰富的临床学者，能在关键写操作前停靠核验、高频共创；面对不信任 AI 的严谨专家或局部单点需求，即便完全关闭大模型、不填任何 API 密钥，它依然是一座高效专业的本地数据库、一键 R 科研绘图仪、Zotero 证据中心与 `1:1` 双语写稿台。诸如防伪重复核查、中间数据落库、版本留痕与隐私脱敏等科研规范，应成为系统底座无需额外提示词即可自动恪守的专业本能。
- **不仅提供一款开箱即用的软件，更输出一套开放的科研范式与 Harness 框架** —— 我们不期待所有研究者只使用单一前端，而是希望把临床队列科研的完整纪律沉淀为人人可检验、可接入、可扩展的公共底座：习惯外部智能体的学者可通过 MCP / ACRI 一键接管本地六库；各专科团队只需按统一窄腰契约编写一个专有格式解析包（`tool-pack.json`）或一份科室疾病指南规则包（`packs/*.json`），即可零代码继承整座工作站的隐私隔离、患者去重、R 生物统计与双语文稿血缘能力。

---

## 三、 核心理念与理论体系

### 1. 科学发现的认识论：从“工作的协同”走向“发现的协同”（灵感 × 数据的非对称共振）

科学问题的发现，究竟源于灵光一现，还是源于数据的积累？在真实的临床研究中，两者缺一不可——而源于查房、手术、阅片第一现场惊奇感的**“灵光一现”**，恰恰是大模型自身无法凭空拥有的具身能力。ACRI 拒绝“AI 取代人类科学家”的虚妄叙事，确立严格的非对称发现协同：

- **灵光一现，由临床医生输出** —— 医生在审视异常病例、质疑复发规律或驳回自动化筛选时的随口反问，往往在本人尚未意识到那是一束科学火花时，便已孕育出新发现的种子。
- **灵感收集，由 AI 无感辅助捕获** —— 需要用户刻意打断心流去点“记录灵感”的设计注定难以持久。ClinSaber 在日常交互中静默将前沿探索性假说（`Exploratory Claims`）与在用指南分层存档，并在医生每一次驳回 AI 建议时沉淀 `Why-Not` 临床裁量记忆。
- **数据积累与跨时间唤醒，由 AI 持续守望** —— 临床上太多好想法之所以熄灭，是因为灵感冒出当天科室表里只有寥寥数例同类患者，算不出显著差异便在忙碌临床中被遗忘。ClinSaber 在日常持续从多模态报告中抽取定量特征、按独立患者去重入库，并将因样本不足而暂时沉睡的早期线索静默挂载于共享主数据库——待数月、数年后新随访病例不断入库且独立患者样本跨过门槛时，由本地 R 引擎自动执行跨时间复核并温柔提醒研究者。

### 2. 动态临床队列中智能体自主性的三层解耦理论

当临床专病队列在院内隐私保护下持续发生病历纠错、同患者归并与纳排修订，而下游统计图表与研究手稿已然存在时，表面吻合的汇总数字不再足以证明一份研究报告仍然有效。我们在理论上将临床科研智能体的治理严格拆解为三个正交层次：

1. **计算依赖层（*重算什么？*）** —— 通过队列 `SHA-256` 指纹与类型化血缘有向边追踪数据表、R 分析及绑定文稿块之间的依赖传播，在受限调用预算内精准定位过期产物，并通过 `HTTP 409` 门控硬拦截过期交付。
2. **方案与科学有效层（*直接重算在科学上还成立吗？*）** —— 相同的计算依赖图在不同研究方案约束下可能要求截然相反的处置：常规病例增补可安全重算同步；但一旦触及预设终点时间窗分叉、亚组定义歧义或量纲/标本腔室冲突，仅靠结构化血缘无法替代医学判断，系统必须拒绝机械混算。
3. **执行权限层（*谁有权动手与签发？*）** —— 区分“更强的工具执行力”与“更安全的科学克制”：放宽重试预算并不自动带来边界感，工作站通过 Co-Pilot 写前审批锁与交付门控将方案解释权与终稿签发权始终留给临床医生。

### 3. 七大第一性原理（Seven First Principles）

| 公理 | 核心设计内涵 |
| :--- | :--- |
| **公理 1 · 表格即活数据库** | 多维表格即带单元格级 Git 历史与 `expected_version` 乐观并发锁的关系型状态库（`raw → intermediate → derived`）；核验表、R 图表与双语手稿皆为其响应式衍生视图，人类 GUI 与 AI 工具同权读写。 |
| **公理 2 · 六库固定认知锚点** | 围绕六个常驻空间构建的节点一石三鸟：对 AI 是防止长链条跳步的推理骨架，对医生是随时可接管纠偏的干预阀门，对团队是跨课题复用的标准化资产枢纽。 |
| **公理 3 · 零提示词临床严谨本能** | 推断前“标本行数 vs 独立患者数”防伪重复核查、清洗与统计派生表自动落库入 Git、参数/非参数双轨检验配齐效应量与 95% CI、`schema_only` 明细不出本机，全部硬编码为底座本能。 |
| **公理 4 · 全光谱自适应自主度** | 顶栏/输入框一键切换 **`引导自动 Guided`**、**`写前核验 Co-Pilot`** 与 **`纯手动台 Manual`**，支持全流程委托、节点级人机接力或零 AI 独立单库调用。 |
| **公理 5 · 保血缘原生双语同构** | `1:1` 主文稿 ↔ 副文稿平权同格式并排编辑，打通母语临床思考与国际期刊发表语体，零损保留 `[1]` 引文角标与绑定 R 统计血缘快照，绝不静默篡改手写自由正文。 |
| **公理 6 · 经审计自举锻造与站内交付** | 面对预设之外的专科分析，AI 合成 R 脚本并在经词法静态审计与全通道 PHI 筛查的隔离沙箱干跑验证后固化为永久 `Skill` / `Plugin`；内置带隐私门神的 SMTP / `.eml` 站内邮件直发。 |
| **公理 7 · 画布优先与单一入口美学** | 严守“同一功能绝不出现两个按钮”的极简秩序，原生支持简体中文 / 英文与浅色学术 / 深色工作站双主题切换，将视口空间最大限度让给数据表、统计图与论文手稿。 |

---

## 四、 我们的核心优势：为临床科研解决什么真问题

| 核心维度 | 传统五软件手工孤岛 | 公网聊天框与通用代码智能体 | ACRI & ClinSaber 科研工作站 |
| :--- | :--- | :--- | :--- |
| **患者病历隐私安全** | 文件留本地，但无法借力大模型推理 | 需上传原始患者表格至外部服务器 | **`127.0.0.1` `schema_only` 披露受控**：姓名、病案号与逐行记录留本机，AI 仅读表结构与 `< 5` 稀疏抑制脱敏摘要 |
| **独立患者实验单元** | 易因手工疏忽重复计入多次复诊 | 常将多条标本行直接当独立样本算假阳性 *P* 值 | **推断前 `M → N` 单元门控**：横断面推断强制聚合为独立患者中间表，纵向重复测量引导采用混合效应模型（`LMM`） |
| **纳排修订与图表保鲜** | 改一条纳排标准需手工重算重誊整篇论文 | 对话散落无状态，旧图表与新队列静默脱节 | **SHA-256 指纹 + `HTTP 409` 保鲜锁**：上游改表下游即刻标脏拦截旧稿导出，一键重算同步且保护手写讨论区 |
| **专科指南逐例核验** | 依赖人工翻阅指南逐行比对电子表格 | 自由文本问答易将“未检测”静默当“阴性”处理 | **声明式 JSON 指南规则包**：逐例输出四态裁定（符合 / 冲突 / 质控临界 / 待补测）并绑定 DOI 文献证据链 |
| **中英双语学术写作** | 外部翻译丢失引文编号、三线表与统计溯源 | 整篇重写覆盖人工精修段落 | **1:1 主副双语同构台**：段落 SHA-256 缓存、单段精准同步、免疫医学缩写误切分的跨语种分句高亮对齐 |
| **人机权限与模型自由** | 仅纯手工点击 | 绑定单一商业云或纯黑底命令行终端 | **引导 / 核验 / 纯手动三档同台**，通吃云端旗舰模型、Codex/Claude/Gemini 外部智能体与院内单卡 Ollama/vLLM |

---

## 五、 我们能做什么：六大常驻联动工作空间与开放生态

| **01 · 数据工作空间**（跨课题共享主库与项目 Git 衍生表） | **02 · 文献与 Zotero**（零锁本机直连与显式证据图谱） |
| :---: | :---: |
| <img src="./website/assets/plates/app-data-workspace.png" width="100%" alt="01 数据工作空间" /> | <img src="./website/assets/plates/app-literature-zotero.png" width="100%" alt="02 文献与 Zotero 工作空间" /> |
| **03 · R 4.6.2 生物统计**（双轨严谨推断与画布交互矢量图） | **04 · 双语文稿工作台**（1:1 主副平权同构与 HTTP 409 门控） |
| <img src="./website/assets/plates/app-r-statistics.png" width="100%" alt="03 R 4.6.2 统计工作空间" /> | <img src="./website/assets/plates/app-bilingual-manuscript.png" width="100%" alt="04 双语文稿工作空间" /> |
| **05 · 循证研究浏览器**（医学标识符直达与临床试验网页提表） | **06 · 专科多模态工具空间**（病理 WSI、DICOM、IGV、RStudio 与核验器） |
| <img src="./website/assets/plates/app-evidence-browser.png" width="100%" alt="05 循证浏览器工作空间" /> | <img src="./website/assets/plates/app-clinical-tools.png" width="100%" alt="06 专科工具工作空间" /> |

- **01 · 数据工作空间（Data Workspace）** —— 上下分层管理跨课题复用的干净**共享多维主数据库**与当前课题专属的**项目表格集**（筛选子集、独立患者清洗`中间表`、统计反向沉淀`派生表`）；支持多工作表 `.xlsx/.csv/.tsv` 导入导出、自由文本定量指标抽取、多条件纳排构建器以及支持分支、标签、单元格级可视化 Diff 与安全回滚的内置 Git。
- **02 · 文献与 Zotero 工作空间（Literature & Zotero）** —— 实时检索 PubMed 与 Crossref 元数据，免关软件零锁只读同步本机 Zotero 7 客户端馆藏并支持经 `127.0.0.1:23119` 反向推回题录，兼容 `.bib/.ris` 往返；将静态文献提炼为区分“指南在用标准（`In-Use`）”与“前沿探索证据（`Exploratory`）”的**显式医学证据主张**与交互式关系网络图。
- **03 · R 4.6.2 生物统计工作空间（R 4.6.2 Statistics）** —— 本机真实运行 20 种临床生物统计预设（SCI 全分层三线表 Table 1、Welch/Mann–Whitney 与 ANOVA/Kruskal–Wallis 双轨检验配 Hedges' *g* 及 95% CI、Fisher 精确 OR、Kaplan–Meier 生存曲线、多因素 Cox 与 Logistic 森林图、ROC 诊断曲线、BH-FDR 多重校正相关性热图、CONSORT 入排流程图、线性混合效应模型 LMM 等）；支持直接在图上点击热区改字调色、展开编辑完整 `.R` 源码并一键将汇总表反向落回数据库。
- **04 · 原生双语文稿与多格式工作台（Manuscript Studio）** —— 提供左右平权的 `1:1` 主文稿 ↔ 副文稿所见即所得双语并排编辑、自动重排文末 Vancouver/Nature 参考文献、带溯源芯片的 R 统计血缘虚线保护区、核查手写正文数值漂移的 **AI 正文血缘核验**；同时支持 `.docx` 高保真转为原生研究文稿、`.docx/.pptx` 跨 XML Run 原包无损编辑、`16:9` 原生 PPTX 幻灯片舞台及 HTML/Markdown 双栏实时编译预览。
- **05 · 循证研究浏览器（Evidence Browser）** —— 站内直达 PubMed、`DOI`、ClinicalTrials.gov（`NCT` 注册号）与 GEO（`GSE` 组学编号），自动侦测网页中的临床试验结构化表格并一键落入数据库，联网核实网页 DOI 真伪后归档入文献库（对无法核实的条目显式标注未核实，杜绝静默编造题录）。
- **06 · 专科多模态仪器台与开放 `tool-packs/` 生态（Specialist Tools）** —— 本机免解包流式浏览千兆像素数字病理全切片 WSI（`.svs/.ndpi/.tif/.tar`、苏木素/DAB 光密度反卷积、局部 ROI `0–300` 数字 H-Score 定量）、原生解析 DICOM Part 10 CT/MRI 影像序列（多档临床窗位、单径 RECIST 与正交双径 RANO 卡尺、ROI HU 直方图）、浏览 IGV 多轨基因组变异（`.vcf/.maf/.seg/.bed`、队列 OncoPrint 矩阵与 TMB 估算），并集成多专科显式证据核验器、交互式 RStudio 4.6.2 编程台、经词法与隐私审计的 AI 技能锻造炉以及零改核心的 `tool-pack.json` 插件扩展架。

---

## 六、 我们做了什么 · 产出了什么

### 我们做了什么（已完成的核心工程与开放科研建设）

- **形式化定义并落地 ACRI 协议与双模智能体桥接架构** —— 构建统一的强类型六库工具契约，同步驱动内置流式研究助手、标准 `stdio` MCP Server（`server/mcp.mjs`）与本机 HTTP 自发现接口（`GET /api/tools`、`POST /api/tools/run`），打通云端大模型、外部编程智能体与医院内网离线显卡。
- **研发免安装、免 Docker 的本地优先全栈工作站底座** —— 实现开箱即用的 `node:sqlite` 双层关系型表引擎（可选对接 Baserow）、内置 SHA-1 Git 版本对象库、便携版 Node.js 与 R 4.6.2 本地运行时、多通道 `schema_only` 隐私脱敏筛查以及 `HTTP 409` 交付新鲜度拦截体系。
- **构建跨四大临床专科的声明式规则包与多模态工具样板包** —— 编写并开源神经外科与 WHO CNS5 神经病理（`neuro-oncology-cns5`）、实体瘤 RECIST 1.1 与生物标志物（`oncology-recist-biomarker`）、心血管与 CYP2C19 药物基因组（`cardiology-hf-echo-pgx`）、急危重症 Sepsis-3 与器官功能（`critical-care-sepsis-organ`）四套透明 JSON 规则包，以及病理 WSI、QuPath/CellProfiler 单细胞形态学、DICOM 影像组学与基因组变异 `tool-packs/`。
- **建立五维架构验证治理体系与七章双语交互式学术官网** —— 围绕计算依赖修复、研究方案科学有效边界、执业临床医生交叉工作流与盲态审阅、院内伦理框架下的临床表与数字病理原位结构审计、以及确定性端到端自动化回归测试构建完整验证体系，并发布配套交互式双语学术专章官网（https://arislan-x.github.io/clinsaber/）与零隐私纯合成教学队列。

### ClinSaber 为每项研究产出什么（四大类可溯源科研交付物）

1. **三阶可回溯临床队列数据库（`raw` → `intermediate` → `derived`）** —— 干净的跨课题共享原始主表、按独立患者归并去重的分析中间表、带四态指南核验裁定的质控表以及随时可导出的标准 `.xlsx` / `.csv` 数据集，全程附带单元格级 Git 提交树。
2. **五格式出版级矢量统计图与完整可复现 R 脚本** —— 每次分析均可一键导出 **`.svg` 纯矢量图**、**`.png` 高清位图**、**`.pptx` 原生可解组编辑矢量图形**、**`.ai` Adobe Illustrator 矢量稿** 以及 **内嵌原始分组数据的 `.pzfx` GraphPad Prism 工程文件**，并完整保存底层 `.R` 源代码。
3. **保血缘双语学术论文手稿与汇报演示文稿** —— 通过新鲜度核验的主/副语种 `.docx` 投稿手稿（自动维护引文列表与 R 统计真值快照）、`16:9` `.pptx` 学术汇报幻灯片、`.html` / `.md` 专题报告与标准 `.bib` 参考文献库。
4. **可持续沉淀的科室临床科研记忆与可复用工具资产** —— 记录医生纠偏依据的 `Why-Not` 审计账本、随新病例入库持续守望复核的临床灵感火花（`Research Sparks`）、经静态安全审计固化的科室专属 R `Skill`、跨六库自动化 `Plugin` 以及经 PHI 隐私门神核验的 `.eml` / SMTP 成果投递包。

---

## 七、 文档导航、软件获取、开发者构建与学术引用

| 资源类别 | 入口链接与说明 |
| :--- | :--- |
| **交互式双语学术官网** | **[https://arislan-x.github.io/clinsaber/](https://arislan-x.github.io/clinsaber/)** —— 涵盖工作站演进、ACRI 理念、六大工作空间、工具生态、验证体系、在线使用教程与研发团队七大专章 |
| **完整图文教程与全按钮规范** | **[中文完整手册 (`docs/USER_GUIDE.zh-CN.md`)](./docs/USER_GUIDE.zh-CN.md)** · **[English Manual (`docs/USER_GUIDE.md`)](./docs/USER_GUIDE.md)** · **[纯合成练习队列 CSV](./examples/synthetic_demo_cohort.csv)**（`54` 条模拟标本 → `42` 名虚拟患者） |
| **免安装软件包与版本发行说明** | **[GitHub Releases（桌面版安装包下载）](https://github.com/Arislan-x/clinsaber/releases/tag/v1.1.3)** · **[版本发行说明与启动指南 (`docs/RELEASE_NOTES.zh-CN.md`)](./docs/RELEASE_NOTES.zh-CN.md)** |

### 开发者源码构建、命令行与自动化回归测试

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm start
```

```powershell
# 无头命令行（CLI）队列流水线示例
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs ingest --project "HF-Followup" --file "followup.xlsx" --name "cohort"
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs clean --project "HF-Followup" --table "cohort" --unit "patient_id"
.\.runtime\node\node.exe scripts/clinsaber-cli.mjs stats --project "HF-Followup" --table "<患者级表 ID>" --type table1_sci --group "treatment_arm"

# 类型检查、前端生产构建与端到端自动化回归测试套件
$env:PATH = "$PWD\.runtime\node;$env:PATH"
.\.runtime\node\node.exe .\node_modules\typescript\bin\tsc --noEmit
.\.runtime\node\node.exe .\node_modules\vite\bin\vite.js build
.\.runtime\node\node.exe --test --test-concurrency=1 tests/*.test.mjs
```

### 学术范围与源码可用许可声明

> ClinSaber 由复旦大学附属华山医院 **Wu Lab**（上海市脑机接口临床试验与转化重点实验室）组内学术团队 **PandaMed Team** 研发（学术协作、专科规则包共建与商业授权联系邮箱：**`pandamed@126.com`**）。本系统仅供非商业学术科研与医学教学使用（非临床诊断医疗器械），依据 [LICENSE](./LICENSE)（*ClinSaber Academic & Non-Commercial Research License*，基于 *PolyForm Noncommercial License 1.0.0* 的非商业学术源码可用协议）开放源码。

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
