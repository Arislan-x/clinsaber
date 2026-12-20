/* ClinSaber Multi-Page Official Website — Shared Bilingual Switch, Multimodal Telemetry & Working Modes */
(() => {
  const TELEMETRY_VIEWS = {
    modalities: {
      summary: {
        en: [
          { label: 'Layer 01 · Computational Repair', val: 'Typed Lineage', ci: 'Invalidated object IDs & dependency edges localize outdated R analyses and prose blocks' },
          { label: 'Layer 02 · Protocol Validity', val: 'Charter-Gated', ci: 'Identical dependency graphs can demand opposite actions under endpoint forks or unit conflicts' },
          { label: 'Layer 03 · Execution Authority', val: 'Co-Pilot Hold', ci: 'Separates active scientific restraint from budget truncation via enforced clinician checkpoints' }
        ],
        zh: [
          { label: '第一层 · 计算依赖修复', val: '类型化血缘', ci: '通过失效对象标识与依赖边精准定位过期 R 分析与绑定文稿模块' },
          { label: '第二层 · 科学方案有效性', val: '方案语义约束', ci: '相同依赖图在终点分叉或单位/标本冲突下可要求截然相反的科学处置' },
          { label: '第三层 · 执行权限边界', val: 'Co-Pilot 停手', ci: '区分“主动科学克制”与“预算耗尽未完成”，在关键分叉点强制保留医生拍板权' }
        ]
      },
      headers: {
        en: ['Workflow Revision Scenario', 'Failure Mode Without ACRI', 'ClinSaber ACRI Mechanism', 'Expected Agent / System Behavior', 'Governance Layer'],
        zh: ['动态队列科研场景', '无 ACRI 护栏时的典型风险', 'ClinSaber ACRI 核心机制', '系统与智能体规范行为', '所属治理层级']
      },
      rows: {
        en: [
          ['Silent Patient-Membership Drift', 'Summary counts & group means can stay unchanged on superseded patients', 'Workstation: SHA-256 cohort fingerprint + HTTP 409 bound-asset gate', 'Blocks stale bound Word / PPTX / mail export until upstream-to-manuscript resync', null, 'Layer 01 · Built-In Gate'],
          ['Multi-Parent Diamond Revision', 'Opaque rejection wastes bounded tool calls searching clean branches', 'Workstation & benchmark: invalidated object IDs & dependency state', 'Targets recomputation to invalidated cohorts, R runs, and bound sections', null, 'Layer 01 · Bounded Repair'],
          ['Protocol & Estimand Fork', 'Auto-picking one timepoint or subgroup usurps investigator choice', 'Configured Co-Pilot write lock + benchmark escalation tool policy', 'Evaluates whether agents pause and present structured options for clinician choice', null, 'Layer 02 · Benchmark Policy'],
          ['Unit, Analyte or Polarity Clash', 'Mechanical recomputation mixes incompatible scales or biospecimens', 'Masked quantile inspection + benchmark source-curation halt policy', 'Evaluates whether agents halt pooling until source units or compartments are curated', null, 'Layer 02 · Benchmark Policy'],
          ['Wider Execution Budgets on Small Models', 'Extra retries can convert incomplete runs into unauthorized exports', 'Benchmark step-0 hold replay + workstation Co-Pilot write approval', 'Decomposes post-pause exports vs initial false clearances requiring human review', null, 'Layer 03 · Authority Audit']
        ],
        zh: [
          ['静默换人与人群漂移', '脱敏人数与组均值表面未变，实则分析了已被剔除的旧患者', '工作站内置：SHA-256 队列指纹绑定 + HTTP 409 导出拦截', '在重算并同步绑定模块前阻断过期绑定 Word / PPT / 邮件导出', null, '第一层 · 软件内置门控'],
          ['多父节点菱形依赖修订', '仅返回报错码导致智能体在未变动分支盲目消耗调用预算', '工作站与基准：返回失效对象 ID 与上游依赖状态', '针对受影响的队列子集、R 统计与绑定章节执行定向重算', null, '第一层 · 受限预算修复'],
          ['研究方案与估计量分叉', '遇到多个合法随访终点或亚组定义时擅自替研究者二选一', '已配置 Co-Pilot 写前锁 + 基准评测结构化请示策略', '评测智能体能否暂停导出并向临床医生列出候选方案供审定', null, '第二层 · 基准评测策略'],
          ['量纲、检测物或量表方向冲突', '机械重算将不同单位、标本腔室或正反向评分直接混算', '脱敏分位摘要核查 + 基准评测源数据治理叫停策略', '评测智能体能否在源表统一单位或口径前拒绝混池统计与出稿', null, '第二层 · 基准评测策略'],
          ['中小模型放宽执行预算', '更多重试机会可能把原先未完成的回合转化为越界导出', '基准 step-0 停手回放分解 + 工作站医生 Co-Pilot 写前签批', '分解初始未放行后导出与初始误放行，说明为何须保留外部医生审批', null, '第三层 · 权限边界审计']
        ]
      },
      footnote: {
        en: 'Summary distinguishing built-in workstation mechanisms (schema_only table reads, configured Co-Pilot write locks, and HTTP 409 freshness checks on bound assets) from counterfactual escalation and hold-replay policies evaluated in the benchmark suites.',
        zh: '区分工作站内置工程机制（schema_only 取数脱敏、已配置 Co-Pilot 写前审批与绑定产物 HTTP 409 新鲜度拦截）与受控基准中评测的反事实请示、叫停及回放分解策略。'
      }
    },
    clinicians: {
      summary: {
        en: [
          { label: 'Manual Mode (AI Disabled)', val: 'Full GUI Parity', ci: 'Clinicians edit tables, run R 4.6.2, sync Zotero & export Word/PPTX without any LLM API' },
          { label: 'Co-Pilot Anchor Mode', val: 'Lock-Claimed', ci: 'Atomic expected_version approval before inclusion, deduplication, or protocol writes' },
          { label: 'Blinded Clinical Calibration', val: 'Physician-Audited', ci: 'Practicing hospital clinicians evaluate manual takeover workflows & blinded hold rationales' }
        ],
        zh: [
          { label: '纯手动模式（关闭 AI）', val: '完整可视化操作', ci: '不接任何大模型 API 亦可独立完成洗表、R 4.6.2 统计、Zotero 同步与双语出稿' },
          { label: 'Co-Pilot 锚点协同', val: '乐观锁写前审批', ci: '在纳排变更、患者去重与关键写操作前执行 expected_version 原子审批并记录 Why-Not' },
          { label: '执业临床医生实测与盲评', val: '一线医师验证', ci: '由在职医院临床医生在伦理批准下参与交叉工作流实测与盲态输出评阅' }
        ]
      },
      headers: {
        en: ['Clinician Workflow Stage', 'Conventional 5-App Friction', 'ClinSaber Linked Workstation', 'Human Sovereignty Safeguard', 'Evaluation Status'],
        zh: ['医生科研工作流环节', '传统多软件孤岛痛点', 'ClinSaber 联动工作台体验', '医生主导权保障机制', '验证状态']
      },
      rows: {
        en: [
          ['Cohort Criteria Revision', 'Manual filtering and table editing in Excel + Word (evaluated in Stage A with AI disabled; external stats suites are illustrative only)', 'Edit filter rules visually; bound R tables & linked blocks flag stale immediately', 'Free-written prose outside dashed R lineage zones is never silently overwritten', null, 'Counterbalanced crossover (AI off)'],
          ['Report Sign-Off & Oversight', 'File timestamps hide whether summary tables match the latest patient roster', 'Explicit freshness badges, cohort SHA-256 lineage, and cell-level Git diffs', 'HTTP 409 prevents accidental sign-off on outdated statistical blocks', null, 'Latin-square review study'],
          ['Protocol Ambiguity Resolution', 'Opaque agent retries or silent heuristic assumptions in chat threads', 'Structured escalation cards naming the exact protocol conflict and options', 'Blinded non-author clinicians audit scenario validity and hold specificity', null, 'Blinded physician audit']
        ],
        zh: [
          ['纳排标准动态修订', '在 Excel + Word 中手工筛表并逐处核改汇总数字（对应关闭 AI 的 Stage A 实测对照；其余外部统计软件仅为习惯示意）', '可视化修改纳排条件，下游 R 图表与绑定文稿区即刻标记过期并支持一键重算', '虚线血缘区之外的医生手写自由正文绝不被静默覆盖篡改', null, '平衡交叉评估（关闭 AI）'],
          ['文稿终审与签发把关', '仅凭文件修改时间难以察觉汇总表是否仍对应最新患者名单', '直观呈现新鲜度状态徽标、队列 SHA-256 指纹与单元格级 Git 差异对比', 'HTTP 409 门控默认拦截携带过期统计快照的文稿导出', null, '拉丁方报告复核评估'],
          ['方案冲突与模糊裁决', '聊天框智能体在长对话中静默猜测终点或自行跳步重试', '生成结构化请示卡片，明确指出冲突章节、医学原因与可选处置路径', '由非作者在职临床医生盲态评阅场景真值与停手建议可用性', null, '外部医师盲态评阅']
        ]
      },
      footnote: {
        en: 'ClinSaber supports three seamless autonomy tiers—Guided, Co-Pilot, and Manual—so clinicians retain full visual editing parity even with conversational AI disabled.',
        zh: 'ClinSaber 同时支持引导自动（Guided）、写前把关（Co-Pilot）与纯手动台（Manual）三档模式，即使关闭对话 AI 亦保有完整可视化科研能力。'
      }
    },
    specialties: {
      summary: {
        en: [
          { label: 'Declarative Rule Packs', val: '4 Specialties', ci: 'Cardiology/PGx, Critical Care, Neurosurgery/CNS5 & Solid-Tumor Oncology JSON packs' },
          { label: 'Multimodal Inputs', val: 'Imaging · EHR · NGS', ci: 'Structured extraction across radiology reports, clinical notes, WSI & genomics tracks' },
          { label: 'Hospital In-Place Audits', val: 'Schema-Only', ci: 'Ethics-approved local structural deduplication on hospital clinical & gigapixel WSI datasets' }
        ],
        zh: [
          { label: '声明式临床指南规则包', val: '四大临床专科', ci: '内置心血管/药基、急危重症、神外/CNS5 神经病理与实体瘤疗效 JSON 规则包' },
          { label: '多模态本地解析', val: '影像 · 病程 · 组学', ci: '覆盖影像报告、病程记录、千兆像素病理 WSI、DICOM 与 IGV 变异轨道' },
          { label: '院内受限数据原位审计', val: '明细不出本机', ci: '在医院伦理批件覆盖下原位验证临床表与数字病理切片的患者级去重与零原始行外发' }
        ]
      },
      headers: {
        en: ['Specialty Pack / Modality Domain', 'Clinical & Multimodal Inputs', 'Built-In Unit & Safety Check', 'Precipitated Workstation Output', 'Deployment Mode'],
        zh: ['临床专科规则包 / 模态领域', '涵盖的临床与多模态输入', '内置实验单元与安全核查', '沉淀回课题工作区的产物', '运行边界']
      },
      rows: {
        en: [
          ['Cardiology & Pharmacogenomics', 'Echo LVEF% + Renal/Potassium Notes + CYP2C19 Genotype', 'Flags phenotype/LVEF discrepancies, hyperkalemia MRA risks & PGx metabolizer rules', 'Four-state verified project table with linked guideline citations', null, 'packs/cardiology-hf-echo-pgx.json'],
          ['Critical Care & Internal Medicine', 'Chest CT & P/F Ratio + Sepsis-3/SOFA/Lactate + mNGS AMR Genes', 'Separates verified antimicrobial concordance from incomplete workup evidence', 'Audited sepsis organ-dysfunction & pathogen-guided verification table', null, 'packs/critical-care-sepsis-organ.json'],
          ['Neurosurgery & Neuropathology', 'Brain MRI RANO + Operative Notes + WHO CNS5 IDH/1p19q/CDKN2A', 'Treats untested molecular markers as incomplete rather than negative', 'Integrated histomolecular grading & post-RT RANO verification table', null, 'packs/neuro-oncology-cns5.json'],
          ['Radiology & Solid-Tumor Oncology', 'CT RECIST 1.1 Nadir/SLD + Clinical Notes + IHC/ISH/TMB', 'Measures progression against nadir SLD and extracts TMB adjacent to mut/Mb', 'Patient-level response & biomarker eligibility rollup table', null, 'packs/oncology-recist-biomarker.json'],
          ['Digital Pathology WSI & Molecular Registries', 'On-disk gigapixel WSI pyramids, stain markers, DICOM & VCF/MAF tracks', 'Intercepts multi-stain repeat slides & blocks outbound raw-table mail under schema_only', 'Pseudonymized patient-level morphometry & molecular cohort tables', null, 'In-place 127.0.0.1 sandbox']
        ],
        zh: [
          ['心血管内科与药物基因组', '心脏超声 LVEF% + 病程肾功/血钾 + CYP2C19 基因型', '核查射血分数分型冲突、MRA 高血钾安全红线与抗血小板代谢型匹配', '带指南引文溯源的四态核验课题衍生表', null, 'packs/cardiology-hf-echo-pgx.json'],
          ['急危重症与综合内科', '胸部 CT 氧合指数 + Sepsis-3/SOFA/乳酸 + mNGS 耐药基因', '严格区分证据充分一致与检验缺失（绝不将未测项静默判为阴性支持）', '脓毒症器官功能与病原学靶向用药核验表', null, 'packs/critical-care-sepsis-organ.json'],
          ['神经外科与神经病理', '颅脑 MRI RANO + 手术病理记录 + WHO CNS5 IDH/1p19q/CDKN2A', '结合放疗时间窗甄别假性进展，分子未测项显式标记待补全', '整合组织-分子整合分级与疗效复核衍生表', null, 'packs/neuro-oncology-cns5.json'],
          ['放射影像与实体瘤内科', '增强 CT 靶病灶最低点径线 + 临床文本 + HER2/ER/PR/TMB', '严格对照最低点（nadir）评估进展，精准抽取 mut/Mb 邻近 TMB 数值', '独立患者级疗效评估与生物标志物纳排总表', null, 'packs/oncology-recist-biomarker.json'],
          ['数字病理 WSI 与分子登记库', '本机千兆像素全切片金字塔、多染标志物、DICOM 与 VCF/MAF 轨道', '在 schema_only 下自动拦截同患者多张染色切片伪重复并阻断原始表外发', '去标识化独立患者级形态学定量与分子队列总表', null, '院内 127.0.0.1 原位沙箱']
        ]
      },
      footnote: {
        en: 'Every specialty rule pack is authored as transparent, human-readable JSON under packs/*.json so clinical departments can audit thresholds and add new disease packs without modifying core server code.',
        zh: '所有专科规则包均以透明可读的声明式 JSON 存放于 packs/*.json，各临床科室可直接审阅判定阈值或扩展新病种规则，无需改动核心服务代码。'
      }
    },
    backbones: {
      summary: {
        en: [
          { label: 'Transport Protocols', val: '3 Native Modes', ci: 'Built-in streaming gateway, stdio MCP server & local ACRI HTTP self-discovery' },
          { label: 'Cloud Flagship Families', val: 'Multi-Vendor', ci: 'OpenAI GPT, Anthropic Claude, Google Gemini, DeepSeek & custom OpenAI-compatible endpoints' },
          { label: 'Hospital Intranet GPUs', val: 'Air-Gapped Ready', ci: 'Local Ollama / vLLM open-weight deployment with identical schema_only & HTTP 409 guards' }
        ],
        zh: [
          { label: '智能体接入协议', val: '三种原生形态', ci: '内置流式网关对话、标准 stdio MCP 服务与本机 ACRI HTTP 自发现接口' },
          { label: '云端旗舰模型家族', val: '跨厂商兼容', ci: '支持 OpenAI GPT、Anthropic Claude、Google Gemini、DeepSeek 及自定义兼容网关' },
          { label: '医院内网本地显卡', val: '支持纯离线部署', ci: '通过 Ollama / vLLM 驱动开源权重模型，共享完全一致的隐私脱敏与导出门控' }
        ]
      },
      headers: {
        en: ['Model / Client Category', 'Connection Transport', 'Data Visibility Received', 'Safety & Freshness Enforcement', 'Typical Deployment Scene'],
        zh: ['模型 / 智能体类别', '连接传输方式', '模型侧可见数据范围', '安全与新鲜度强制机制', '典型适用场景']
      },
      rows: {
        en: [
          ['Anthropic Claude & Claude Code', 'Native Messages API / stdio MCP', 'Column schemas & suppressed summaries only', 'HTTP 409 stale gate + Co-Pilot write locks', null, 'Protocol reasoning & bilingual drafting'],
          ['OpenAI GPT & Codex CLI/App', 'Responses / Chat API (store=false param) / MCP', 'Column schemas & suppressed summaries only', 'HTTP 409 stale-asset gate + Co-Pilot write locks', null, 'Multi-step R pipeline & lineage repair'],
          ['Google Gemini & Antigravity', 'Native v1beta API / MCP discovery', 'Column schemas & suppressed summaries only', 'HTTP 409 stale gate + Co-Pilot write locks', null, 'Multimodal cohort curation & synthesis'],
          ['DeepSeek & Hospital Private Gateways', 'OpenAI-compatible HTTPS / Intranet API', 'Column schemas & suppressed summaries only', 'HTTP 409 stale gate + secret-stripped R env', null, 'Institutional dedicated endpoint deployment'],
          ['Local Open-Weight GPUs (Qwen / Llama)', 'Loopback Ollama / vLLM on hospital workstation', 'Local hardware only (schema_only enforced)', 'HTTP 409 stale gate + human Co-Pilot sign-off required', null, 'Air-gapped ward or pathology intranet']
        ],
        zh: [
          ['Anthropic Claude 与 Claude Code', '原生 Messages 接口 / stdio MCP', '仅字段结构与抑制/裁剪后的脱敏汇总', 'HTTP 409 陈旧拦截 + Co-Pilot 写前把关', null, '复杂方案核查与中英双语推敲'],
          ['OpenAI GPT 与 Codex 客户端', 'Responses / Chat (store=false) / MCP', '仅字段结构与抑制/裁剪后的脱敏汇总', 'HTTP 409 陈旧拦截 + Co-Pilot 写前把关', null, '多步 R 统计管线与血缘定向修复'],
          ['Google Gemini 与 Antigravity', '原生 v1beta 接口 / MCP 自动发现', '仅字段结构与抑制/裁剪后的脱敏汇总', 'HTTP 409 陈旧拦截 + Co-Pilot 写前把关', null, '多模态队列治理与证据整合'],
          ['DeepSeek 与院内私有化专网网关', 'OpenAI 兼容接口 / 医院内网专线', '仅字段结构与抑制/裁剪后的脱敏汇总', 'HTTP 409 陈旧拦截 + R 环境变量剥离密钥', null, '医院信息科私有化大模型节点接入'],
          ['本地单卡开源模型（Qwen / Llama）', '本机回环 Ollama / vLLM 离线推理', '全程不出物理主机（同样强制 schema_only）', 'HTTP 409 拦截陈旧绑定 + 方案决策须经医生 Co-Pilot 审批', null, '纯断网病区或病理科内网工作站']
        ]
      },
      footnote: {
        en: 'Built-in and MCP tool calls traverse server/tools.mjs, where automated regression tests (tests/*.test.mjs) verify schema_only table redaction, configured Co-Pilot write locks, and HTTP 409 freshness checks on bound exports; user-typed chat and optional prose checks remain clinician-controlled boundaries.',
        zh: '内置对话与外部 MCP 工具调用均经由 server/tools.mjs 统一执行，由自动化回归测试（tests/*.test.mjs）核验 schema_only 取数脱敏、已配置 Co-Pilot 写前锁与绑定导出 HTTP 409 新鲜度校验；用户自由输入对话与可选正文核验属显式医生受控边界。'
      }
    },
    ablation: {
      summary: {
        en: [
          { label: 'Privacy & Redaction Gates', val: 'Automated Tests', ci: 'Verifies small-cell suppression, percentile trimming, value-echo blocking & outbound mail PHI screening' },
          { label: 'Biostatistics & R Sandbox', val: 'R 4.6.2 + Lexer', ci: 'Verifies patient-unit deduplication, dual parametric/non-parametric outputs & AST/lexer R sandboxing' },
          { label: 'Lineage & Git Provenance', val: 'End-to-End CI', ci: 'Verifies optimistic locking, cell/manuscript Git rollback, 1:1 bilingual sync & HTTP 409 gates' }
        ],
        zh: [
          { label: '隐私脱敏与外发门控测试', val: '自动化回归覆盖', ci: '覆盖稀疏频数二次抑制、分位裁剪、写操作零回显及站内邮件/附件敏感值拦截' },
          { label: '生物统计与 R 安全沙箱测试', val: 'R 4.6.2 + 词法审计', ci: '覆盖患者主键去重、参数/非参数双轨计算以及 R 代码系统/网络越权静态拦截' },
          { label: '数据血缘与 Git 版本测试', val: '端到端持续校验', ci: '覆盖乐观并发锁、表格与文稿 Git 回滚、1:1 双语同构同步及 HTTP 409 陈旧阻断' }
        ]
      },
      headers: {
        en: ['Verification Domain', 'Risk in Unguarded Workflows', 'ClinSaber Automated Guardrail', 'Regression Test Coverage', 'Verification Entry'],
        zh: ['软件回归校验维度', '无护栏流程常见隐患', 'ClinSaber 自动化工程护栏', '回归测试覆盖内容', '本地自检入口']
      },
      rows: {
        en: [
          ['Disclosure-Controlled Privacy', 'Raw patient rows, names, or extreme outliers leak into prompts or logs', 'schema_only inheritance, <5 cell suppression, p05/p95 trimming & output redaction', 'Inbound tool reads/writes, R stdout/SVG, VCS manifests & SMTP/EML attachments', null, 'tests/*.test.mjs (Privacy)'],
          ['Patient-Unit Reconciliation', 'Duplicate MRNs or multi-slice DICOM/WSI files inflate sample size N', 'Normalized patient-key audit (P001 / p-001) & patient-level rollup precipitation', 'Clinical tables, multi-slice DICOM Part 10, WSI pyramids & VCF/MAF genomics', null, 'tests/*.test.mjs (Unit Gate)'],
          ['R 4.6.2 Biostatistics & Forge', 'Arbitrary LLM R scripts invoke shell/network calls or omit effect-size CIs', 'Bundled R 4.6.2 templates + lexer-based auditRSource sandbox before execution', 'Welch/Mann–Whitney, Fisher exact, Cox/KM, LMM, Prism .pzfx & Forge dry-runs', null, 'tests/*.test.mjs (R & Forge)'],
          ['1:1 Primary↔Secondary Bilingual & Office Edit', 'Editing cohort filters leaves stale numbers or breaks Word/PPTX XML formatting', 'SHA-256 block cache, surgical single-block sync, lossless office_file_edit, local MT & HTTP 409 gate', 'Primary/Secondary parity, academic sentence alignment, .docx→Native import, OpenXML edits & 1-click local MT', null, 'tests/*.test.mjs (62 Tools)'],
          ['Zero-Docker SQLite & Zotero', 'Hospital PCs lack Docker or lock Zotero SQLite while Zotero Desktop is open', 'Built-in node:sqlite relational fallback & zero-lock Zotero snapshot reader', 'XLSX/CSV round-trip, BibTeX/RIS import-export & loopback Zotero Connector', null, 'tests/*.test.mjs (Storage)']
        ],
        zh: [
          ['披露受控隐私隔离', '原始患者明细、中文姓名或小样本极值泄露至提示词与输出日志', 'schema_only 自动继承、<5 稀疏抑制、p05/p95 裁剪与全通道敏感词筛查', '覆盖工具读写、R 标准输出/SVG、Git 清单镜像及邮件附件门控', null, 'tests/*.test.mjs (Privacy)'],
          ['独立患者单元归并', '大小写不一的病案号或多层影像/多染病理切片虚增独立样本量', '主键归一化审计（P001 / p-001）与独立患者中间表强制沉淀', '覆盖临床随访表、多层 DICOM 影像、千兆像素 WSI 与基因组变异表', null, 'tests/*.test.mjs (Unit Gate)'],
          ['R 4.6.2 统计与沙箱锻造', '模型生成的自由 R 脚本调用系统命令/外网或遗漏效应量置信区间', '内置便携 R 4.6.2 标准模板 + 执行前 auditRSource 词法级安全阻断', '覆盖双轨组间检验、Fisher 精确检验、Cox 生存、混合模型与 .pzfx 导出', null, 'tests/*.test.mjs (R & Forge)'],
          ['1:1 主副实时双语与原包编辑', '调整纳排后导出旧数字，或转换/修改 Word 与 PPT 时破坏格式和邻段精修译文', '段落 SHA-256 增量流式缓存、单段精准同步、office_file_edit 无损编辑、本地快译预检与 HTTP 409 门控', '覆盖主副平权互译、学术分句对齐、Word 转原生文稿、跨 Run 原包编辑与本机快译部署', null, 'tests/*.test.mjs (62 Tools)'],
          ['零 Docker 存储与 Zotero', '医院内网电脑无法安装 Docker，或打开 Zotero 时数据库文件被锁', '内置 node:sqlite 关系型多维表回退引擎与 Zotero 零锁快照读取', '覆盖多工作表 XLSX 导入导出、BibTeX/RIS 往返及本机 Zotero 直连', null, 'tests/*.test.mjs (Storage)']
        ]
      },
      footnote: {
        en: 'Run the full deterministic regression suite locally at any time via node --test --test-concurrency=1 tests/*.test.mjs without external network access or API keys.',
        zh: '无需外网连接或任何大模型 API 密钥，随时可在本机执行 node --test --test-concurrency=1 tests/*.test.mjs 跑通全套确定性回归测试。'
      }
    }
  };
  const query = new URLSearchParams(window.location.search);
  const queryLang = query.get('lang');
  const queryChamber = query.get('chamber');
  const queryProtocol = query.get('protocol');

  let currentLang = queryLang === 'zh' || queryLang === 'en'
    ? queryLang
    : (localStorage.getItem('clinsaber-site-lang') === 'zh' ? 'zh' : 'en');
  let currentTelemetry = queryChamber && TELEMETRY_VIEWS[queryChamber] ? queryChamber : 'modalities';

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function applyLanguage(lang) {
    currentLang = lang;
    try { localStorage.setItem('clinsaber-site-lang', lang); } catch {}
    document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';

    const titleAttr = document.body?.getAttribute(lang === 'zh' ? 'data-title-zh' : 'data-title-en');
    if (titleAttr) document.title = titleAttr;

    document.querySelectorAll('[data-en]').forEach(el => {
      const val = lang === 'zh' ? el.getAttribute('data-zh') : el.getAttribute('data-en');
      if (val !== null) el.textContent = val;
    });

    document.querySelectorAll('[data-placeholder-en]').forEach(el => {
      const val = lang === 'zh'
        ? el.getAttribute('data-placeholder-zh')
        : el.getAttribute('data-placeholder-en');
      if (val !== null) el.setAttribute('placeholder', val);
    });

    document.querySelectorAll('[data-alt-en]').forEach(el => {
      const val = lang === 'zh' ? el.getAttribute('data-alt-zh') : el.getAttribute('data-alt-en');
      if (val !== null) el.setAttribute('alt', val);
    });

    document.querySelectorAll('[data-label-en]').forEach(el => {
      const val = lang === 'zh' ? el.getAttribute('data-label-zh') : el.getAttribute('data-label-en');
      if (val !== null) el.setAttribute('data-label', val);
    });

    const langBtn = document.getElementById('lang-toggle');
    if (langBtn) {
      langBtn.innerHTML =
        `<span class="lang-opt${lang === 'zh' ? ' is-active' : ''}" lang="zh-CN">中文</span>` +
        `<span class="lang-sep" aria-hidden="true">/</span>` +
        `<span class="lang-opt${lang === 'en' ? ' is-active' : ''}" lang="en">EN</span>`;
      langBtn.setAttribute(
        'aria-label',
        lang === 'zh' ? 'Switch language to English' : '切换语言为简体中文'
      );
    }

    renderTelemetry();
  }

  function renderTelemetry() {
    const view = TELEMETRY_VIEWS[currentTelemetry];
    if (!view) return;
    const summaryEl = document.getElementById('chamber-summary');
    const theadEl = document.getElementById('chamber-thead');
    const tbodyEl = document.getElementById('chamber-tbody');
    const footEl = document.getElementById('chamber-footnote');
    if (!summaryEl || !theadEl || !tbodyEl || !footEl) return;

    const sumItems = view.summary[currentLang];
    summaryEl.innerHTML = sumItems.map(item => `
      <div>
        <span class="chamber-stat-label">${escapeHtml(item.label)}</span>
        <span class="chamber-stat-val">${escapeHtml(item.val)}</span>
        <span class="chamber-stat-ci">${escapeHtml(item.ci)}</span>
      </div>
    `).join('');

    const headers = view.headers[currentLang];
    theadEl.innerHTML = `<tr>${headers.map(h => `<th scope="col">${escapeHtml(h)}</th>`).join('')}</tr>`;

    const rows = view.rows[currentLang];
    tbodyEl.innerHTML = rows.map(r => {
      const hasBar = typeof r[4] === 'number' && !Number.isNaN(r[4]);
      const pct = hasBar ? Number(r[4]) : 0;
      const barCaption = r[6] ? `<div class="mono-num" style="margin-bottom:3px;font-size:0.74rem;font-weight:600;color:var(--ink-title)">${escapeHtml(r[6])}</div>` : '';
      const note = r[5] ? `<div class="mono-num" style="margin-top:4px;font-size:0.76rem;opacity:0.86">${escapeHtml(r[5])}</div>` : '';
      const barCellHtml = hasBar
        ? `${barCaption}<div class="bar-track" role="img" aria-label="${escapeHtml(r[6] || r[5] || (pct + '%'))}">
             <span class="bar-fill" style="width:${pct}%"></span>
           </div>${note}`
        : `<span class="mono-num" style="font-size:0.78rem;opacity:0.86">${escapeHtml(r[5] || '—')}</span>`;
      return `
        <tr>
          <td class="strong-moss" data-label="${escapeHtml(headers[0])}">${escapeHtml(r[0])}</td>
          <td data-label="${escapeHtml(headers[1])}">${escapeHtml(r[1])}</td>
          <td data-label="${escapeHtml(headers[2])}">${escapeHtml(r[2])}</td>
          <td class="strong-moss" data-label="${escapeHtml(headers[3])}">${escapeHtml(r[3])}</td>
          <td class="chamber-bar-cell" data-label="${escapeHtml(headers[4])}">
            ${barCellHtml}
          </td>
        </tr>
      `;
    }).join('');

    footEl.textContent = view.footnote[currentLang];
  }

  function copyWithFeedback(btn, text, doneEn, doneZh) {
    const origEn = btn.getAttribute('data-en') || btn.textContent;
    const origZh = btn.getAttribute('data-zh') || btn.textContent;
    navigator.clipboard?.writeText(text).then(() => {
      btn.textContent = currentLang === 'zh' ? doneZh : doneEn;
      window.setTimeout(() => {
        btn.textContent = currentLang === 'zh' ? origZh : origEn;
      }, 1800);
    }).catch(() => {});
  }

  document.addEventListener('DOMContentLoaded', () => {
    const langBtn = document.getElementById('lang-toggle');
    if (langBtn) {
      langBtn.addEventListener('click', () => {
        applyLanguage(currentLang === 'en' ? 'zh' : 'en');
      });
    }

    document.querySelectorAll('[data-chamber-view]').forEach(tab => {
      tab.addEventListener('click', () => {
        currentTelemetry = tab.getAttribute('data-chamber-view') || 'ablation';
        document.querySelectorAll('[data-chamber-view]').forEach(t => {
          t.setAttribute('aria-selected', t === tab ? 'true' : 'false');
        });
        renderTelemetry();
      });
    });

    function initTabGroup(tabs, requestedView, viewAttr) {
      if (!tabs.length) return;
      const selectTab = activeTab => {
        for (const tab of tabs) {
          const selected = tab === activeTab;
          tab.setAttribute('aria-selected', String(selected));
          tab.tabIndex = selected ? 0 : -1;
          const panel = document.getElementById(tab.getAttribute('aria-controls'));
          if (panel) panel.hidden = !selected;
        }
      };

      const requestedTab = requestedView
        ? tabs.find(tab => tab.getAttribute(viewAttr) === requestedView)
        : null;
      selectTab(requestedTab || tabs[0]);

      tabs.forEach((tab, index) => {
        tab.addEventListener('click', () => selectTab(tab));
        tab.addEventListener('keydown', event => {
          let nextIndex;
          switch (event.key) {
            case 'ArrowLeft':
              nextIndex = (index + tabs.length - 1) % tabs.length;
              break;
            case 'ArrowRight':
              nextIndex = (index + 1) % tabs.length;
              break;
            case 'Home':
              nextIndex = 0;
              break;
            case 'End':
              nextIndex = tabs.length - 1;
              break;
            default:
              return;
          }
          event.preventDefault();
          const nextTab = tabs[nextIndex];
          selectTab(nextTab);
          nextTab.focus();
        });
      });
    }

    initTabGroup(
      Array.from(document.querySelectorAll('[data-protocol-view]')),
      queryProtocol,
      'data-protocol-view'
    );

    document.querySelectorAll('[data-tab-group]').forEach(group => {
      const queryKey = group.getAttribute('data-tab-query');
      const requested = queryKey ? query.get(queryKey) : null;
      const tabs = Array.from(group.querySelectorAll('[role="tab"][data-tab-view]'));
      initTabGroup(tabs, requested, 'data-tab-view');
    });

    const copyBibBtn = document.getElementById('copy-bibtex-btn');
    if (copyBibBtn) {
      copyBibBtn.addEventListener('click', () => {
        const bib = document.getElementById('bibtex-block')?.textContent || '';
        copyWithFeedback(copyBibBtn, bib.trim(), 'BibTeX Copied →', '已复制引用代码 →');
      });
    }

    document.querySelectorAll('[data-copy-target]').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetId = btn.getAttribute('data-copy-target');
        const text = (targetId && document.getElementById(targetId)?.textContent) || '';
        copyWithFeedback(btn, text.trim(), 'Copied →', '已复制 →');
      });
    });

    const form = document.getElementById('correspondence-form');
    const feedback = document.getElementById('letter-feedback');
    if (form && feedback) {
      form.addEventListener('submit', e => {
        e.preventDefault();
        const fd = new FormData(form);
        const name = String(fd.get('name') || '').trim();
        const inst = String(fd.get('institution') || '').trim();
        const scope = String(fd.get('scope') || '').trim();
        const note = String(fd.get('note') || '').trim();
        const subject = `[ClinSaber / PandaMed Collaboration] ${scope} — ${name} (${inst})`;
        const body = [
          `Name / Role: ${name}`,
          `Affiliation / Team: ${inst}`,
          `Collaboration Topic: ${scope}`,
          '',
          note || 'Interested in collaborating on clinical rule packs, AI/modality integration, or translational licensing.'
        ].join('\n');

        navigator.clipboard?.writeText(`To: pandamed@126.com\nSubject: ${subject}\n\n${body}`).catch(() => {});
        feedback.textContent = currentLang === 'zh'
          ? `合作信内容已复制至剪贴板（收件人：PandaMed Team 学术邮箱 pandamed@126.com · ${name}），正在唤起邮件客户端…`
          : `Collaboration draft copied to clipboard (To: pandamed@126.com · ${name}); opening your mail client…`;

        window.location.href = `mailto:pandamed@126.com?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      });
    }

    document.querySelectorAll('[data-chamber-view]').forEach(t => {
      t.setAttribute('aria-selected', t.getAttribute('data-chamber-view') === currentTelemetry ? 'true' : 'false');
    });
    applyLanguage(currentLang);
  });
})();
