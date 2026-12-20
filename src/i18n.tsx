import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';

export type UILang = 'zh' | 'en';

export const followupStatuses = [
  ['待随访', 'Pending'],
  ['需补充', 'Needs info'],
  ['已完成', 'Complete'],
] as const;

interface I18nContextValue {
  lang: UILang;
  setLang: (next: UILang) => void;
  toggleLang: () => void;
  t: (zh: string, en: string) => string;
}

export function catalogTagLabel(tag: string | undefined, t: I18nContextValue['t']) {
  if (!tag) return tag;
  if (tag === '原生') return t('原生', 'Native');
  if (tag === '子集') return t('子集', 'Subset');
  if (tag === '中间表') return t('中间表', 'Cleaned');
  if (tag === '派生表') return t('派生表', 'Derived');
  if (tag === '内置') return t('内置', 'Built-in');
  return tag;
}

export function filterSummaryLabel(summary: string | undefined, lang: UILang) {
  if (!summary || lang !== 'en') return summary;
  if (summary === '全部记录（未设排除条件）') return 'All records (no exclusion rules)';
  return summary
    .replace(/仅纳入研究/g, 'Included only')
    .replace(/年龄 ≥ /g, 'Age ≥ ')
    .replace(/分组 = /g, 'Group = ')
    .replace(/ 包含 /g, ' contains ')
    .replace(/ 为真/g, ' is true')
    .replace(/ 为假\/空/g, ' is false/empty');
}

export function toolDisplayName(tool: { name: string; builtin?: boolean; toolKey?: string }, t: I18nContextValue['t']) {
  if (tool.builtin) {
    if (tool.toolKey === 'r') return t('RStudio 统计编程台', 'RStudio IDE');
    if (tool.toolKey === 'compiler') return t('源码与标记语言编译器', 'Source & Markup Compiler');
    if (tool.toolKey === 'verifier') return t('显式证据核验器', 'Evidence Verifier');
    if (tool.toolKey === 'dicom') return t('DICOM 医学影像 PACS 阅片与定量台', 'DICOM PACS Viewer & Radiomics');
    if (tool.toolKey === 'wsi') return t('数字病理 WSI 虚拟显微镜与形态学台', 'Digital Pathology WSI Virtual Microscope');
    if (tool.toolKey === 'igv') return t('IGV 多轨基因组浏览器与变异处理台', 'IGV Multi-Track Genome Browser');
  }
  return tool.name;
}

export function toolDisplayDescription(tool: { description: string; builtin?: boolean; toolKey?: string }, t: I18nContextValue['t']) {
  if (tool.builtin) {
    if (tool.toolKey === 'r') {
      return t(
        '内置便携 R 4.6.2 交互式脚本开发台：探查项目队列字段变量、实时试跑查看控制台输出与矢量图，并支持一键固化入统计库或沉淀为 Skill。',
        'Interactive R 4.6.2 Studio: inspect cohort schema variables, run scripts with live vector plots & console output, and save to Statistics or Skills.'
      );
    }
    if (tool.toolKey === 'compiler') {
      return t(
        '项目级 Markdown / HTML / TXT 源码编辑与实时双栏编译器：左栏行号编辑代码，右栏同步编译排版或安全沙盒预览网页。',
        'Split-pane source editor & live compiler for Markdown, HTML, and plain text files with instant document or sandboxed web preview.'
      );
    }
    if (tool.toolKey === 'verifier') {
      return t(
        '对照文献库中的显式医学主张（WHO CNS5 / cIMPACT-NOW / 甲基化质控准则），逐例核验队列诊断冲突并反向沉淀中间表。',
        'Verify cohort rows against explicit literature claims (WHO CNS5 / cIMPACT-NOW / methylation QC) and precipitate verified tables.'
      );
    }
    if (tool.toolKey === 'dicom') {
      return t(
        '原生解析本机 .dcm (DICOM Part 10) CT/MRI 序列，支持四角放射科 HUD、拖拽无级调窗、单径 RECIST / 正交双径 RANO 物理毫米卡尺、椭圆 ROI 直方图及影像组学落库。',
        'Native DICOM Part 10 (.dcm) PACS viewer with four-corner radiological HUD, drag Window/Level, 1D RECIST & 2D RANO mm calipers, ROI HU histograms, and radiomics precipitation.'
      );
    }
    if (tool.toolKey === 'wsi') {
      return t(
        '本机 127.0.0.1 免解包流式读取 .tar / .svs / .tif / .ndpi 千兆像素全切片，支持无极平移缩放虚拟显微镜、全景缩略导航、苏木素/DAB 光密度反卷积与局部 ROI 数字 H-Score (0–300) 定量落库。',
        'Local 127.0.0.1 virtual microscope for .tar / .svs / .tif / .ndpi gigapixel pyramids with PiP macro navigation, live Hematoxylin/DAB stain deconvolution, ROI H-Score (0–300), and schema_only cohort precipitation.'
      );
    }
    if (tool.toolKey === 'igv') {
      return t(
        '站内浏览 .vcf / .seg / .bed / .maf 染色体条带（Ideogram）、测序读段堆叠轨（Pileup）、RefSeq 外显子转录本与多样本拷贝数热图轨，一键生成患者级分子分型表。',
        'Interactive genome browser with chromosome ideogram, read-depth & sequencing pileup alignments, RefSeq transcripts, multi-sample CNV heatmaps, and patient-level molecular cohort precipitation.'
      );
    }
  }
  return tool.description;
}

const EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseValidDate(iso?: string | null): Date | null {
  if (!iso || typeof iso !== 'string') return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Exact local timestamp (`YYYY-MM-DD HH:mm:ss`) for audit hover tooltips. */
export function formatFullTimestamp(iso?: string | null): string {
  const d = parseValidDate(iso);
  if (!d) return '';
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Compact local timestamp (`今天 12:41` / `12-14 23:18` / `2025-11-03 09:20`) for workspace headers & overview rows. */
export function formatCompactTime(iso: string | null | undefined, lang: UILang): string {
  const d = parseValidDate(iso);
  if (!d) return '';
  const now = new Date();
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const sameYear = d.getFullYear() === now.getFullYear();
  const sameDay = sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return lang === 'en' ? `Today ${hm}` : `今天 ${hm}`;
  if (sameYear) {
    return lang === 'en'
      ? `${EN_MONTHS[d.getMonth()]} ${pad2(d.getDate())}, ${hm}`
      : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
  }
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
}

/** Ultra-compact tabular timestamp (`12:41` today, `12-14` same year, `2025-11` older) for narrow sidebar trees. */
export function formatDirectoryTime(iso?: string | null): string {
  const d = parseValidDate(iso);
  if (!d) return '';
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const sameDay = sameYear && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  if (sameDay) return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  if (sameYear) return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}

export function formatUpdatedLabel(iso: string | null | undefined, lang: UILang): string {
  const compact = formatCompactTime(iso, lang);
  if (!compact) return '';
  return lang === 'en' ? `Updated ${compact}` : `最后修改 ${compact}`;
}

export function formatCreatedLabel(iso: string | null | undefined, lang: UILang): string {
  const compact = formatCompactTime(iso, lang);
  if (!compact) return '';
  return lang === 'en' ? `Created ${compact}` : `创建于 ${compact}`;
}

export function formatTimeTooltip(
  meta: { updated?: string | null; created?: string | null } | null | undefined,
  lang: UILang
): string {
  if (!meta) return '';
  const updDate = parseValidDate(meta.updated);
  const crtDate = parseValidDate(meta.created);
  const parts: string[] = [];
  if (updDate) {
    const fullUpd = formatFullTimestamp(meta.updated);
    parts.push(lang === 'en' ? `Last modified: ${fullUpd}` : `最后修改：${fullUpd}`);
  }
  if (crtDate && (!updDate || Math.abs(updDate.getTime() - crtDate.getTime()) >= 1000)) {
    const fullCrt = formatFullTimestamp(meta.created);
    parts.push(lang === 'en' ? `Created: ${fullCrt}` : `创建于：${fullCrt}`);
  }
  return parts.join(' · ');
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'zh',
  setLang: () => { },
  toggleLang: () => { },
  t: zh => zh
});

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<UILang>(() => {
    const saved = localStorage.getItem('clinsaber-lang') || localStorage.getItem('medagi-lang');
    return saved === 'en' ? 'en' : 'zh';
  });

  useEffect(() => {
    localStorage.setItem('clinsaber-lang', lang);
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
    document.title = lang === 'en'
      ? 'ClinSaber · AI-Native Research Workstation for Clinicians'
      : 'ClinSaber · 临床医生的 AI 原生科研工作站';
  }, [lang]);

  const setLang = (next: UILang) => setLangState(next);
  const toggleLang = () => setLangState(prev => (prev === 'zh' ? 'en' : 'zh'));
  const t = (zh: string, en: string) => (lang === 'en' ? en : zh);

  return (
    <I18nContext.Provider value={{ lang, setLang, toggleLang, t }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n() {
  return useContext(I18nContext);
}
