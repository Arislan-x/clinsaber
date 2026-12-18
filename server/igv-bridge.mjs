import { createHash, randomBytes } from 'node:crypto';
import net from 'node:net';
import { precipitateDataset, cleanAndAuditDataset } from './pipeline.mjs';

export const CLINICAL_GENE_LOCI = [
  {
    gene: 'IDH1',
    chrom: 'chr2',
    start: 208236227,
    end: 208266074,
    cytoband: '2q34',
    strand: '-',
    specialty: 'Neuro-Oncology (WHO CNS5)',
    hotspotPos: 208248388,
    hotspotLabel: 'p.R132H (c.395G>A)',
    exons: [
      [208236227, 208237950], [208239700, 208239920], [208242020, 208242210],
      [208245290, 208245460], [208248340, 208248630], [208251320, 208251520],
      [208265750, 208266074]
    ]
  },
  {
    gene: 'TP53',
    chrom: 'chr17',
    start: 7661779,
    end: 7687550,
    cytoband: '17p13.1',
    strand: '-',
    specialty: 'Pan-Cancer / Astrocytoma',
    hotspotPos: 7673803,
    hotspotLabel: 'p.R273C / p.R175H',
    exons: [
      [7661779, 7669690], [7670609, 7670715], [7673535, 7673608],
      [7673700, 7673837], [7674180, 7674290], [7674858, 7674971],
      [7675052, 7675236], [7675994, 7676272], [7687377, 7687550]
    ]
  },
  {
    gene: 'ATRX',
    chrom: 'chrX',
    start: 77504880,
    end: 77786216,
    cytoband: 'Xq21.1',
    strand: '-',
    specialty: 'Neuro-Oncology (Astrocytoma)',
    hotspotPos: 77682450,
    hotspotLabel: 'Loss-of-function frameshift/nonsense',
    exons: [
      [77504880, 77512000], [77582000, 77586500], [77635000, 77639500],
      [77680500, 77685200], [77732000, 77736000], [77781000, 77786216]
    ]
  },
  {
    gene: 'TERT',
    chrom: 'chr5',
    start: 1253147,
    end: 1296000,
    cytoband: '5p15.33',
    strand: '-',
    specialty: 'Molecular GBM / Solid Tumor',
    hotspotPos: 1295113,
    hotspotLabel: 'Promoter C228T / C250T',
    exons: [
      [1253147, 1255500], [1264400, 1266800], [1278500, 1280800],
      [1288200, 1291000], [1294500, 1295400]
    ]
  },
  {
    gene: 'CDKN2A',
    chrom: 'chr9',
    start: 21967752,
    end: 21995301,
    cytoband: '9p21.3',
    strand: '-',
    specialty: 'WHO CNS5 Grade 4 CNV',
    hotspotPos: 21971120,
    hotspotLabel: 'Homozygous Deletion (log2 <= -1.1)',
    exons: [
      [21967752, 21968770], [21970900, 21971210], [21974400, 21975130], [21994100, 21995301]
    ]
  },
  {
    gene: 'EGFR',
    chrom: 'chr7',
    start: 55019017,
    end: 55211628,
    cytoband: '7p11.2',
    strand: '+',
    specialty: 'Oncology / Molecular GBM',
    hotspotPos: 55191822,
    hotspotLabel: 'Amplification / p.L858R',
    exons: [
      [55019017, 55024000], [55086700, 55092000], [55142000, 55148000],
      [55174000, 55181500], [55191000, 55193000], [55205000, 55211628]
    ]
  },
  {
    gene: 'POLE',
    chrom: 'chr12',
    start: 132623753,
    end: 132687376,
    cytoband: '12q24.33',
    strand: '-',
    specialty: 'Hypermutated Immunotherapy',
    hotspotPos: 132673698,
    hotspotLabel: 'p.P286R / p.V411L Exonuclease',
    exons: [
      [132623753, 132628000], [132645000, 132649500], [132672000, 132675500], [132684000, 132687376]
    ]
  },
  {
    gene: 'CYP2C19',
    chrom: 'chr10',
    start: 94762681,
    end: 94855547,
    cytoband: '10q23.33',
    strand: '+',
    specialty: 'Cardiology Pharmacogenomics',
    hotspotPos: 94781859,
    hotspotLabel: '*2 c.681G>A (Clopidogrel LoF)',
    exons: [
      [94762681, 94764500], [94775100, 94776500], [94781500, 94782300],
      [94812000, 94814500], [94849000, 94855547]
    ]
  }
];

function normChrom(raw) {
  const c = String(raw || '').trim().replace(/^chr/i, '').toUpperCase();
  if (!c) return 'chr1';
  return 'chr' + (c === '23' ? 'X' : c === '24' ? 'Y' : c);
}

function pseudonymizeSample(rawSample, salt) {
  const base = String(rawSample || 'SAMPLE_01').trim();
  // Strip trailing _T1 / _T2 / -PRIMARY / -RECURRENT specimen suffixes to group same-patient longitudinal NGS runs
  const patientRoot = base.replace(/(?:[-_](?:T\d|S\d|PRI|REC|PRIMARY|RECURRENT|BIOPSY\d*|SURG\d*))$/i, '');
  const ptHash = 'PT-' + createHash('sha256').update(`${salt}::${patientRoot}`).digest('hex').slice(0, 10).toUpperCase();
  const smpHash = 'NGS-' + createHash('sha256').update(`${salt}::sample::${base}`).digest('hex').slice(0, 8).toUpperCase();
  return { patientPseudonym: ptHash, samplePseudonym: smpHash };
}

function inferGeneFromCoords(chrom, pos) {
  const hit = CLINICAL_GENE_LOCI.find(g => g.chrom === chrom && pos >= g.start - 5000 && pos <= g.end + 5000);
  return hit ? hit.gene : '';
}

function parseInfoField(infoStr) {
  const map = {};
  for (const token of String(infoStr || '').split(';')) {
    if (!token) continue;
    const eq = token.indexOf('=');
    if (eq < 0) map[token] = true;
    else map[token.slice(0, eq)] = token.slice(eq + 1);
  }
  return map;
}

/**
 * Parses standard VCF v4.x text (single-sample or multi-sample) into interactive track variants.
 */
export function parseVcfText(vcfText, { salt = 'clinsaber-igv-v1', panelSizeMb = 1.6 } = {}) {
  const lines = String(vcfText || '').replace(/\r\n/g, '\n').split('\n');
  let sampleCols = [];
  const variants = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('##')) continue;
    if (trimmed.startsWith('#CHROM')) {
      const cols = trimmed.split('\t');
      sampleCols = cols.slice(9).map(s => s.trim()).filter(Boolean);
      continue;
    }
    const cols = trimmed.split('\t');
    if (cols.length < 8) continue;
    const chrom = normChrom(cols[0]);
    const pos = Number(cols[1]);
    if (!Number.isFinite(pos)) continue;
    const rsId = cols[2] && cols[2] !== '.' ? cols[2] : '';
    const ref = String(cols[3] || 'N').toUpperCase();
    const alt = String(cols[4] || 'N').split(',')[0].toUpperCase();
    const qual = Number(cols[5]) || 0;
    const filter = cols[6] || 'PASS';
    const info = parseInfoField(cols[7]);
    const formatKeys = cols[8] ? cols[8].split(':') : [];

    let gene = info.GENE || info.SYMBOL || '';
    let hgvsp = info.HGVSP || info.AA || '';
    let consequence = info.CONSEQUENCE || info.IMPACT || info.FUNC || 'missense_variant';
    let clnsig = info.CLNSIG || '';

    if (!gene && typeof info.ANN === 'string') {
      const annParts = info.ANN.split(',')[0].split('|');
      consequence = annParts[1] || consequence;
      gene = annParts[3] || gene;
      hgvsp = annParts[10] || hgvsp;
    }
    if (!gene) gene = inferGeneFromCoords(chrom, pos);

    const activeSamples = sampleCols.length ? sampleCols : ['SAMPLE_01'];
    activeSamples.forEach((rawSample, sIdx) => {
      const rawFmt = cols[9 + sIdx];
      const fmtMap = {};
      if (rawFmt && formatKeys.length) {
        const vals = rawFmt.split(':');
        formatKeys.forEach((k, i) => { fmtMap[k] = vals[i]; });
      }
      const gt = fmtMap.GT || '0/1';
      if (sampleCols.length > 0 && (gt === '0/0' || gt === './.' || gt === '0|0')) return;

      let dp = Number(fmtMap.DP ?? info.DP ?? 250) || 250;
      let vaf = Number(fmtMap.AF ?? info.AF ?? NaN);
      if (!Number.isFinite(vaf) && fmtMap.AD) {
        const adNums = fmtMap.AD.split(',').map(Number).filter(Number.isFinite);
        if (adNums.length >= 2 && (adNums[0] + adNums[1]) > 0) {
          dp = adNums[0] + adNums[1];
          vaf = adNums[1] / dp;
        }
      }
      if (!Number.isFinite(vaf)) vaf = gt === '1/1' || gt === '1|1' ? 0.88 : 0.36;
      const vafPct = Number((vaf <= 1 ? vaf * 100 : vaf).toFixed(1));
      const { patientPseudonym, samplePseudonym } = pseudonymizeSample(rawSample, salt);

      variants.push({
        id: `${chrom}:${pos}:${ref}>${alt}:${samplePseudonym}`,
        samplePseudonym,
        patientPseudonym,
        chrom,
        pos,
        rsId,
        ref,
        alt,
        qual,
        filter,
        gene: gene || 'INTERGENIC',
        hgvsp: hgvsp || `${ref}${pos}${alt}`,
        consequence,
        clinicalSignificance: clnsig || (vafPct >= 5 ? 'Oncogenic / Actionable' : 'VUS'),
        dp,
        vafPct,
        isTransition: (ref === 'A' && alt === 'G') || (ref === 'G' && alt === 'A') || (ref === 'C' && alt === 'T') || (ref === 'T' && alt === 'C')
      });
    });
  }

  return { variants, panelSizeMb };
}

/**
 * Parses IGV .seg / .cnv / .bed copy-number segment tracks:
 * ID  chrom  loc.start  loc.end  num.mark  seg.mean
 */
export function parseSegOrBedText(segText, { salt = 'clinsaber-igv-v1' } = {}) {
  const lines = String(segText || '').replace(/\r\n/g, '\n').split('\n');
  const segments = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || /^track\b|^browser\b/i.test(trimmed)) continue;
    const cols = trimmed.split(/\t|\s+/);
    if (cols.length < 4) continue;
    if (/^(ID|Sample|chrom|chr)$/i.test(cols[0]) && /^(chrom|chr|start|loc\.start)$/i.test(cols[1])) continue;

    let rawSample = 'SAMPLE_01';
    let chrom = '';
    let start = 0;
    let end = 0;
    let log2Ratio = 0;
    let label = '';

    if (/^(chr)?([0-9]{1,2}|X|Y|M|MT)$/i.test(cols[0])) {
      // BED / bedGraph format: chrom start end [name/value] [score]
      chrom = normChrom(cols[0]);
      start = Number(cols[1]);
      end = Number(cols[2]);
      const maybeNum = Number(cols[4] ?? cols[3]);
      log2Ratio = Number.isFinite(maybeNum) ? maybeNum : 0;
      label = Number.isFinite(Number(cols[3])) ? '' : (cols[3] || '');
    } else {
      // IGV .seg format: sample chrom start end num_probes seg_mean
      rawSample = cols[0];
      chrom = normChrom(cols[1]);
      start = Number(cols[2]);
      end = Number(cols[3]);
      log2Ratio = Number(cols[5] ?? cols[4]) || 0;
      label = cols[6] || '';
    }
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

    const { patientPseudonym, samplePseudonym } = pseudonymizeSample(rawSample, salt);
    const geneHit = CLINICAL_GENE_LOCI.find(g => g.chrom === chrom && end >= g.start && start <= g.end);
    const state = log2Ratio <= -1.05
      ? 'HOMOZYGOUS_DEL'
      : log2Ratio <= -0.35
        ? 'HET_LOSS'
        : log2Ratio >= 0.75
          ? 'AMPLIFICATION'
          : log2Ratio >= 0.32
            ? 'GAIN'
            : 'NEUTRAL';

    segments.push({
      id: `${samplePseudonym}:${chrom}:${start}-${end}`,
      samplePseudonym,
      patientPseudonym,
      chrom,
      start,
      end,
      log2Ratio: Number(log2Ratio.toFixed(3)),
      state,
      gene: label || geneHit?.gene || `${chrom}:${Math.round(start / 1e6)}Mb`
    });
  }
  return segments;
}

/**
 * Parses cBioPortal / TCGA .maf tab-separated mutation files.
 */
export function parseMafText(mafText, { salt = 'clinsaber-igv-v1', panelSizeMb = 30.0 } = {}) {
  const lines = String(mafText || '').replace(/\r\n/g, '\n').split('\n').filter(l => l.trim() && !l.startsWith('#'));
  if (lines.length < 2) return { variants: [], panelSizeMb };
  const headers = lines[0].split('\t').map(h => h.trim());
  const idxOf = (...names) => headers.findIndex(h => names.some(n => h.toLowerCase() === n.toLowerCase()));

  const iGene = idxOf('Hugo_Symbol', 'Gene');
  const iChr = idxOf('Chromosome', 'Chrom');
  const iPos = idxOf('Start_Position', 'Start_Pos', 'Pos');
  const iClass = idxOf('Variant_Classification', 'Consequence');
  const iRef = idxOf('Reference_Allele', 'Ref');
  const iAlt = idxOf('Tumor_Seq_Allele2', 'Alt');
  const iHgvsp = idxOf('HGVSp_Short', 'HGVSp', 'Protein_Change');
  const iSample = idxOf('Tumor_Sample_Barcode', 'Sample_ID');
  const iDepth = idxOf('t_depth', 'DP');
  const iAltCount = idxOf('t_alt_count', 'AD_Alt');

  const variants = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split('\t');
    const chrom = normChrom(cols[iChr] || 'chr1');
    const pos = Number(cols[iPos]) || 0;
    if (!pos) continue;
    const ref = String(cols[iRef] || 'N').toUpperCase();
    const alt = String(cols[iAlt] || 'N').toUpperCase();
    const dp = Number(cols[iDepth]) || 240;
    const altCnt = Number(cols[iAltCount]);
    const vafPct = Number.isFinite(altCnt) && dp > 0 ? Number(((altCnt / dp) * 100).toFixed(1)) : 34.0;
    const rawSample = cols[iSample] || 'MAF_SAMPLE_01';
    const { patientPseudonym, samplePseudonym } = pseudonymizeSample(rawSample, salt);

    variants.push({
      id: `${chrom}:${pos}:${ref}>${alt}:${samplePseudonym}`,
      samplePseudonym,
      patientPseudonym,
      chrom,
      pos,
      rsId: '',
      ref,
      alt,
      qual: 99,
      filter: 'PASS',
      gene: cols[iGene] || inferGeneFromCoords(chrom, pos) || 'UNKNOWN',
      hgvsp: cols[iHgvsp] || `${ref}${pos}${alt}`,
      consequence: cols[iClass] || 'Missense_Mutation',
      clinicalSignificance: 'Somatic Call',
      dp,
      vafPct,
      isTransition: (ref === 'A' && alt === 'G') || (ref === 'G' && alt === 'A') || (ref === 'C' && alt === 'T') || (ref === 'T' && alt === 'C')
    });
  }
  return { variants, panelSizeMb };
}

export function buildReferenceIgvDataset(salt = 'clinsaber-igv-ref') {
  const referenceVcf = [
    '##fileformat=VCFv4.2',
    '##reference=GRCh38',
    '#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\tFORMAT\tCASE01_PRIMARY\tCASE01_RECURRENT\tCASE02_PRIMARY\tCASE03_PRIMARY\tCASE04_HYPERMUT\tCASE05_PGX',
    'chr2\t208248388\trs121913500\tC\tT\t99\tPASS\tGENE=IDH1;HGVSP=p.R132H;CONSEQUENCE=missense_variant;CLNSIG=Pathogenic\tGT:AD:DP\t0/1:210,168:378\t0/1:185,172:357\t0/1:240,180:420\t0/0:410,0:410\t0/1:190,152:342\t0/0:320,0:320',
    'chr17\t7673803\trs28934576\tG\tA\t99\tPASS\tGENE=TP53;HGVSP=p.R273C;CONSEQUENCE=missense_variant;CLNSIG=Pathogenic\tGT:AD:DP\t0/1:160,155:315\t0/1:130,198:328\t0/0:390,0:390\t0/1:205,112:317\t0/1:170,164:334\t0/0:310,0:310',
    'chrX\t77682450\t.\tGA\tG\t96\tPASS\tGENE=ATRX;HGVSP=p.E1432fs;CONSEQUENCE=frameshift_variant;CLNSIG=Pathogenic\tGT:AD:DP\t0/1:142,118:260\t0/1:118,144:262\t0/0:290,0:290\t0/0:305,0:305\t0/1:150,122:272\t0/0:280,0:280',
    'chr5\t1295113\trs1242535815\tG\tA\t98\tPASS\tGENE=TERT;HGVSP=c.-124C>T(C228T);CONSEQUENCE=5_prime_UTR_promoter;CLNSIG=Oncogenic\tGT:AD:DP\t0/0:280,0:280\t0/0:275,0:275\t0/1:155,135:290\t0/1:138,142:280\t0/0:260,0:260\t0/0:290,0:290',
    'chr7\t55191822\trs121434568\tT\tG\t99\tPASS\tGENE=EGFR;HGVSP=p.L858R;CONSEQUENCE=missense_variant;CLNSIG=Actionable\tGT:AD:DP\t0/0:410,0:410\t0/0:390,0:390\t0/0:400,0:400\t0/1:165,245:410\t0/0:360,0:360\t0/0:340,0:340',
    'chr12\t132673698\trs1064796654\tG\tC\t99\tPASS\tGENE=POLE;HGVSP=p.P286R;CONSEQUENCE=missense_variant;CLNSIG=Ultramutated_Driver\tGT:AD:DP\t0/0:350,0:350\t0/0:340,0:340\t0/0:360,0:360\t0/0:355,0:355\t0/1:168,174:342\t0/0:330,0:330',
    'chr10\t94781859\trs4244285\tG\tA\t99\tPASS\tGENE=CYP2C19;HGVSP=*2(c.681G>A);CONSEQUENCE=splice_donor_LoF;CLNSIG=Drug_Response_Clopidogrel_Resistance\tGT:AD:DP\t0/0:310,0:310\t0/0:305,0:305\t0/0:320,0:320\t0/0:315,0:315\t0/0:298,0:298\t1/1:4,316:320'
  ].join('\n');

  const referenceSeg = [
    'ID\tchrom\tloc.start\tloc.end\tnum.mark\tseg.mean\tlabel',
    'CASE01_PRIMARY\tchr9\t21967752\t21995301\t42\t-0.08\tCDKN2A',
    'CASE01_RECURRENT\tchr9\t21967752\t21995301\t42\t-1.48\tCDKN2A',
    'CASE02_PRIMARY\tchr1\t1000000\t120000000\t680\t-0.68\t1p_Arm',
    'CASE02_PRIMARY\tchr19\t28000000\t58600000\t410\t-0.64\t19q_Arm',
    'CASE03_PRIMARY\tchr7\t55019017\t55211628\t58\t1.62\tEGFR',
    'CASE03_PRIMARY\tchr9\t21967752\t21995301\t42\t-1.36\tCDKN2A',
    'CASE04_HYPERMUT\tchr9\t21967752\t21995301\t42\t-0.05\tCDKN2A'
  ].join('\n');

  const parsedVcf = parseVcfText(referenceVcf, { salt, panelSizeMb: 1.6 });
  const segments = parseSegOrBedText(referenceSeg, { salt });
  return {
    sourceLabel: '内置临床多组学参考轨迹 (6 份样本 · 5 名患者 · GRCh38)',
    variants: parsedVcf.variants,
    segments,
    panelSizeMb: parsedVcf.panelSizeMb,
    loci: CLINICAL_GENE_LOCI
  };
}

export function parseCustomGenomicsFiles(files = [], { panelSizeMb = 1.6 } = {}) {
  const salt = randomBytes(12).toString('hex');
  const allVariants = [];
  const allSegments = [];
  for (const f of files) {
    const name = String(f.name || '').toLowerCase();
    const content = String(f.content || '');
    if (!content.trim()) continue;
    if (name.endsWith('.maf')) {
      const out = parseMafText(content, { salt, panelSizeMb: 30.0 });
      allVariants.push(...out.variants);
    } else if (name.endsWith('.seg') || name.endsWith('.cnv') || name.endsWith('.bed') || name.endsWith('.bedgraph')) {
      allSegments.push(...parseSegOrBedText(content, { salt }));
    } else {
      const out = parseVcfText(content, { salt, panelSizeMb });
      allVariants.push(...out.variants);
    }
  }
  if (!allVariants.length && !allSegments.length) {
    throw new Error('未能从所选基因组文件中解析出有效变异位点 (.vcf/.maf) 或拷贝数片段 (.seg/.bed)。');
  }
  return {
    sourceLabel: `本地基因组轨迹 (${files.length} 个文件)`,
    variants: allVariants,
    segments: allSegments,
    panelSizeMb,
    loci: CLINICAL_GENE_LOCI
  };
}

export async function probeLocalIgvDesktop(port = 60151) {
  return await new Promise(resolve => {
    const sock = new net.Socket();
    let settled = false;
    const finish = online => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve({ igvDesktopOnline: online, endpoint: `127.0.0.1:${port}` });
    };
    sock.setTimeout(600);
    sock.once('connect', () => finish(true));
    sock.once('timeout', () => finish(false));
    sock.once('error', () => finish(false));
    sock.connect(port, '127.0.0.1');
  });
}

export async function sendIgvDesktopLocus(locus, port = 60151) {
  const cleanLocus = String(locus || '').replace(/[^A-Za-z0-9:_-]/g, '');
  if (!cleanLocus) throw new Error('无效的基因组坐标区间。');
  return await new Promise((resolve, reject) => {
    const sock = new net.Socket();
    sock.setTimeout(1500);
    sock.once('connect', () => {
      sock.write(`goto ${cleanLocus}\n`, () => {
        sock.end();
        resolve({ ok: true, command: `goto ${cleanLocus}` });
      });
    });
    sock.once('timeout', () => { sock.destroy(); reject(new Error('连接本机 IGV 桌面端 (127.0.0.1:60151) 超时。')); });
    sock.once('error', () => { sock.destroy(); reject(new Error('未检测到运行中的本机 IGV 桌面客户端 (端口 60151)。')); });
    sock.connect(port, '127.0.0.1');
  });
}

export function summarizeIgvSamples({ variants = [], segments = [], panelSizeMb = 1.6 } = {}) {
  const sampleMap = new Map();
  const ensureSample = (samplePseudonym, patientPseudonym) => {
    if (!sampleMap.has(samplePseudonym)) {
      sampleMap.set(samplePseudonym, {
        samplePseudonym,
        patientPseudonym,
        variants: [],
        segments: []
      });
    }
    return sampleMap.get(samplePseudonym);
  };

  for (const v of variants) ensureSample(v.samplePseudonym, v.patientPseudonym).variants.push(v);
  for (const s of segments) ensureSample(s.samplePseudonym, s.patientPseudonym).segments.push(s);

  const rows = [];
  for (const entry of sampleMap.values()) {
    const vars = entry.variants;
    const segs = entry.segments;
    const genes = new Set(vars.map(v => v.gene.toUpperCase()));
    const hasPoleDriver = vars.some(v => v.gene.toUpperCase() === 'POLE' && /P286R|V411L/i.test(v.hgvsp));
    const rawTmb = vars.length / Math.max(0.2, Number(panelSizeMb) || 1.6);
    const estTmb = hasPoleDriver ? Math.max(128.5, Number((rawTmb * 22).toFixed(1))) : Number(rawTmb.toFixed(2));
    const meanDp = vars.length ? Math.round(vars.reduce((a, v) => a + v.dp, 0) / vars.length) : 0;
    const maxVaf = vars.length ? Number(Math.max(...vars.map(v => v.vafPct)).toFixed(1)) : 0;
    const tiCount = vars.filter(v => v.isTransition).length;
    const tvCount = Math.max(1, vars.length - tiCount);

    const has1pLoss = segs.some(s => s.chrom === 'chr1' && s.log2Ratio <= -0.35);
    const has19qLoss = segs.some(s => s.chrom === 'chr19' && s.log2Ratio <= -0.35);
    const cdkn2aHomDel = segs.some(s => (s.gene.toUpperCase().includes('CDKN2A') || (s.chrom === 'chr9' && s.start <= 21995301 && s.end >= 21967752)) && s.log2Ratio <= -1.05);
    const egfrAmp = segs.some(s => (s.gene.toUpperCase().includes('EGFR') || (s.chrom === 'chr7' && s.start <= 55211628 && s.end >= 55019017)) && s.log2Ratio >= 0.75);
    const cyp2c19Var = vars.find(v => v.gene.toUpperCase() === 'CYP2C19');

    rows.push({
      样本测序ID: entry.samplePseudonym,
      患者假名ID: entry.patientPseudonym,
      检出变异位点数: vars.length,
      估算TMB_mut_Mb: estTmb,
      平均测序深度_DP: meanDp,
      最高主干VAF_pct: maxVaf,
      Ti_Tv转换颠换比: Number((tiCount / tvCount).toFixed(2)),
      IDH状态: genes.has('IDH1') || genes.has('IDH2') ? 'IDH突变型' : 'IDH野生型',
      '1p19q状态': has1pLoss && has19qLoss ? '1p/19q共缺失' : '非共缺失',
      CDKN2A_B状态: cdkn2aHomDel ? '纯合缺失' : '未见纯合缺失',
      TERT启动子: genes.has('TERT') ? 'C228T/C250T突变' : '野生型',
      EGFR状态: egfrAmp ? '扩增' : (genes.has('EGFR') ? '点突变' : '野生型'),
      ATRX_TP53状态: `${genes.has('ATRX') ? 'ATRX失活' : 'ATRX保留'} / ${genes.has('TP53') ? 'TP53突变' : 'TP53野生'}`,
      POLE超突变: hasPoleDriver ? 'POLE外切酶超突变' : '否',
      CYP2C19代谢型: cyp2c19Var ? (cyp2c19Var.vafPct >= 75 ? '*2/*2 慢代谢型' : '*1/*2 中间代谢型') : '*1/*1 正常代谢型',
      heuristic: true,
      heuristic_disclaimer: 'TMB/IDH/1p19q/CYP2C19 为基于当前面板变异与拷贝数阈值的启发式估算，仅供科研探索，非临床诊断报告'
    });
  }
  return rows;
}

export async function precipitateIgvCohort(projectId, {
  variants = [],
  segments = [],
  panelSizeMb = 1.6,
  tableName = '',
  actor = 'human'
} = {}) {
  const rows = summarizeIgvSamples({ variants, segments, panelSizeMb });
  if (!rows.length) throw new Error('当前基因组轨迹中没有可沉淀的样本变异记录。');

  const uniquePatients = new Set(rows.map(r => r.患者假名ID)).size;
  const finalName = tableName.trim() || `IGV 基因组变异与拷贝数整合队列 (${rows.length} 样本)`;

  const saved = await precipitateDataset({
    projectId,
    name: finalName,
    stage: 'raw',
    fields: Object.keys(rows[0]),
    rows,
    originArea: 'tools',
    originKind: 'igv_bridge',
    originName: 'IGV Genomics VCF/SEG Track Processor',
    transform: 'igv_vcf_seg_molecular_schema_only',
    visibility: 'private',
    privacyMode: 'schema_only',
    actor,
    gitMessage: `沉淀 IGV 基因组变异与拷贝数整合队列（${rows.length} 份样本 · ${uniquePatients} 名独立患者）`
  });

  let cleanAudit = null;
  if (rows.length > uniquePatients && saved.projectTable?.id) {
    cleanAudit = await cleanAndAuditDataset(projectId, {
      tableId: saved.projectTable.id,
      patientKeyField: '患者假名ID',
      persistIntermediate: true,
      actor
    });
  }
  const dedupTable = cleanAudit?.precipitatedTables?.find(t => t.role === 'patient_deduplicated');

  return {
    ok: true,
    tableName: finalName,
    sampleRecords: rows.length,
    uniquePatients,
    repeatSamplesDetected: rows.length - uniquePatients,
    sourceId: saved.source.id,
    projectTableId: dedupTable?.projectTableId || saved.projectTable?.id,
    rawProjectTableId: saved.projectTable?.id,
    deduplicatedProjectTableId: dedupTable?.projectTableId || null
  };
}
