import { execFile, spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync, statfsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { events, put } from './store.mjs';
import { publicSettings, recordProfileConnectionTest, saveSettings } from './domain.mjs';

const execFileAsync = promisify(execFile);

const OLLAMA_API_BASE = 'http://127.0.0.1:11434';
const OLLAMA_OPENAI_BASE = 'http://127.0.0.1:11434/v1';

/**
 * Curated open-source lightweight translation models verified on ModelScope GGUF & Ollama Hub.
 * Includes domestic high-speed ModelScope GGUF mirrors and international Ollama official tags.
 */
export const CURATED_LOCAL_MT_MODELS = [
  {
    id: 'qwen25-3b-ms',
    tag: 'modelscope.cn/Qwen/Qwen2.5-3B-Instruct-GGUF',
    nameZh: 'Qwen2.5-3B 极速指令版（魔搭国内高速源）',
    nameEn: 'Qwen2.5-3B Instruct (ModelScope Mirror)',
    paramsLabel: '3B · Q4_K_M',
    diskGB: 2.0,
    minVramGB: 3.0,
    minRamGB: 6.0,
    minFreeRamGB: 2.6,
    sourceLabelZh: 'ModelScope 国内直连',
    sourceLabelEn: 'ModelScope Fast Mirror',
    descZh: '零思维链延迟、体积仅 ~2GB，核显/轻薄本 CPU 与独显均可秒级逐段快译，格式占位符稳定。',
    descEn: 'Zero CoT overhead (~2 GB); runs fast on modest GPUs or CPU laptops with reliable placeholder fidelity.'
  },
  {
    id: 'translategemma-4b',
    tag: 'translategemma:4b',
    nameZh: 'TranslateGemma-4B（Google 开源专译模型）',
    nameEn: 'TranslateGemma-4B (Google Dedicated MT)',
    paramsLabel: '4B · Q4_K_M',
    diskGB: 3.3,
    minVramGB: 4.2,
    minRamGB: 8.0,
    minFreeRamGB: 3.8,
    sourceLabelZh: 'Ollama 官方库',
    sourceLabelEn: 'Ollama Official Library',
    descZh: 'Google 专为多语学术与专业翻译对齐的轻量开源模型，中英/日英医学语体自然。',
    descEn: 'Google open-weight model aligned specifically for high-quality multilingual translation.'
  },
  {
    id: 'qwen3-4b-ms',
    tag: 'modelscope.cn/Qwen/Qwen3-4B-GGUF',
    nameZh: 'Qwen3-4B 快译模式（魔搭国内高速源）',
    nameEn: 'Qwen3-4B Fast Non-CoT (ModelScope Mirror)',
    paramsLabel: '4B · Q4_K_M',
    diskGB: 2.6,
    minVramGB: 3.8,
    minRamGB: 8.0,
    minFreeRamGB: 3.4,
    sourceLabelZh: 'ModelScope 国内直连',
    sourceLabelEn: 'ModelScope Fast Mirror',
    descZh: '自动关闭思维链（/no_think），兼顾新一代中英双语词汇质量与亚秒级响应。',
    descEn: 'Runs with /no_think fast mode enabled automatically for sub-second bilingual prose.'
  },
  {
    id: 'qwen3-8b-ms',
    tag: 'modelscope.cn/Qwen/Qwen3-8B-GGUF',
    nameZh: 'Qwen3-8B 学术高质版（魔搭国内高速源）',
    nameEn: 'Qwen3-8B Academic Quality (ModelScope Mirror)',
    paramsLabel: '8B · Q4_K_M',
    diskGB: 5.0,
    minVramGB: 6.5,
    minRamGB: 14.0,
    minFreeRamGB: 6.2,
    sourceLabelZh: 'ModelScope 国内直连',
    sourceLabelEn: 'ModelScope Fast Mirror',
    descZh: '8GB+ 独显首选：在自动关闭思考开销后可实现高水准 Nature/NEJM 学术语体实时同步。',
    descEn: 'Ideal for GPUs with ≥8 GB VRAM; delivers strong academic phrasing with /no_think speed.'
  },
  {
    id: 'aya-expanse-8b',
    tag: 'aya-expanse:8b',
    nameZh: 'Aya-Expanse-8B（Cohere 多语翻译专家）',
    nameEn: 'Aya-Expanse-8B (Cohere Multilingual)',
    paramsLabel: '8B · Q4_0',
    diskGB: 5.1,
    minVramGB: 6.5,
    minRamGB: 14.0,
    minFreeRamGB: 6.2,
    sourceLabelZh: 'Ollama 官方库',
    sourceLabelEn: 'Ollama Official Library',
    descZh: '覆盖中、英、日、韩、德、法、西 23 语种的开源多语种标杆模型。',
    descEn: 'Strong open-weight multilingual specialist covering Chinese, English, Japanese, German, French, and Spanish.'
  }
];

let activeDeployment = null;

function round1(val) {
  return Math.round(Number(val || 0) * 10) / 10;
}

export function validateModelTag(rawTag) {
  const tag = String(rawTag || '').trim();
  if (!tag || tag.length > 140) {
    throw new Error('请输入有效的本地模型标签（长度 1–140 字符）。');
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(tag) || tag.includes('..') || tag.includes('//')) {
    throw new Error('模型标签包含非法字符，仅允许字母、数字及 . _ : / -');
  }
  return tag;
}

function normalizeModelTagKey(tag) {
  const t = String(tag || '').trim().toLowerCase();
  return t.endsWith(':latest') ? t.slice(0, -7) : t;
}

export async function resolveOllamaBinary() {
  const candidates = [];
  if (process.env.CLINSABER_OLLAMA_BIN) candidates.push(process.env.CLINSABER_OLLAMA_BIN);
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      candidates.push(path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe'));
    }
    if (process.env.ProgramFiles) {
      candidates.push(path.join(process.env.ProgramFiles, 'Ollama', 'ollama.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push(
      '/opt/homebrew/bin/ollama',
      '/usr/local/bin/ollama',
      '/Applications/Ollama.app/Contents/Resources/ollama'
    );
  } else {
    candidates.push('/usr/local/bin/ollama', '/usr/bin/ollama');
  }

  for (const cand of candidates) {
    if (cand && existsSync(cand)) {
      return cand;
    }
  }

  try {
    const locator = process.platform === 'win32' ? 'where.exe' : 'which';
    const { stdout } = await execFileAsync(locator, ['ollama'], { timeout: 2500, windowsHide: true });
    const first = String(stdout || '').split(/\r?\n/).map(s => s.trim()).find(Boolean);
    if (first && existsSync(first)) return first;
  } catch { /* not in PATH */ }

  return null;
}

async function detectOllamaVersion(binPath) {
  if (!binPath) return '';
  try {
    const { stdout, stderr } = await execFileAsync(binPath, ['--version'], { timeout: 2500, windowsHide: true });
    const combined = `${stdout || ''}\n${stderr || ''}`;
    const m = combined.match(/version is ([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i) || combined.match(/([0-9]+\.[0-9]+\.[0-9]+)/);
    return m ? m[1] : 'installed';
  } catch {
    return 'installed';
  }
}

export async function detectGpuHardware(totalRamGB) {
  // 1. NVIDIA GPU via nvidia-smi
  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.free,driver_version', '--format=csv,noheader,nounits'],
      { timeout: 2500, windowsHide: true }
    );
    const lines = String(stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (lines.length > 0) {
      const gpus = lines.map(line => {
        const [name, totalMiB, freeMiB, driver] = line.split(',').map(s => s.trim());
        return {
          vendor: 'nvidia',
          name: name || 'NVIDIA GPU',
          vramTotalGB: round1(Number(totalMiB || 0) / 1024),
          vramFreeGB: round1(Number(freeMiB || 0) / 1024),
          driver: driver || ''
        };
      });
      const best = gpus.sort((a, b) => b.vramTotalGB - a.vramTotalGB)[0];
      return {
        detected: true,
        accelerated: best.vramTotalGB >= 2,
        vendor: 'nvidia',
        name: best.name,
        vramTotalGB: best.vramTotalGB,
        vramFreeGB: best.vramFreeGB,
        driver: best.driver,
        unifiedMemory: false,
        count: gpus.length
      };
    }
  } catch { /* no nvidia-smi */ }

  // 2. Apple Silicon Unified Memory
  if (process.platform === 'darwin' && process.arch === 'arm64') {
    const cpuModel = os.cpus()?.[0]?.model || 'Apple Silicon';
    const usableUnifiedGB = round1(totalRamGB * 0.72);
    return {
      detected: true,
      accelerated: true,
      vendor: 'apple',
      name: `${cpuModel} (Unified Memory)`,
      vramTotalGB: usableUnifiedGB,
      vramFreeGB: usableUnifiedGB,
      driver: 'Metal',
      unifiedMemory: true,
      count: 1
    };
  }

  // 3. Windows WMI fallback (AMD / Intel GPU detection)
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          'Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress'
        ],
        { timeout: 3000, windowsHide: true }
      );
      const parsed = JSON.parse(String(stdout || 'null'));
      const items = Array.isArray(parsed) ? parsed : (parsed ? [parsed] : []);
      const nonVirtual = items.filter(it => it?.Name && !/microsoft basic|remote|virtual/i.test(it.Name));
      if (nonVirtual.length > 0) {
        const top = nonVirtual[0];
        const vramGB = round1(Number(top.AdapterRAM || 0) / (1024 ** 3));
        const isDedicated = /radeon rx|arc a|geforce|rtx|quadro/i.test(top.Name) || vramGB >= 4;
        return {
          detected: true,
          accelerated: isDedicated,
          vendor: /amd|radeon/i.test(top.Name) ? 'amd' : (/intel/i.test(top.Name) ? 'intel' : 'other'),
          name: String(top.Name).trim(),
          vramTotalGB: vramGB > 0 ? vramGB : 0,
          vramFreeGB: vramGB > 0 ? vramGB : 0,
          driver: '',
          unifiedMemory: false,
          count: nonVirtual.length
        };
      }
    } catch { /* ignore WMI error */ }
  }

  return {
    detected: false,
    accelerated: false,
    vendor: 'cpu_only',
    name: 'CPU Only',
    vramTotalGB: 0,
    vramFreeGB: 0,
    driver: '',
    unifiedMemory: false,
    count: 0
  };
}

function resolveModelsDir() {
  if (process.env.OLLAMA_MODELS) return process.env.OLLAMA_MODELS;
  return path.join(os.homedir(), '.ollama', 'models');
}

function inspectDiskSpaceGB(modelsDir) {
  let probePath = modelsDir;
  while (probePath && !existsSync(probePath)) {
    const parent = path.dirname(probePath);
    if (parent === probePath) break;
    probePath = parent;
  }
  if (!probePath || !existsSync(probePath)) probePath = os.homedir();
  try {
    const st = statfsSync(probePath);
    const freeBytes = Number(st.bavail) * Number(st.bsize);
    const totalBytes = Number(st.blocks) * Number(st.bsize);
    return {
      path: modelsDir,
      freeGB: round1(freeBytes / (1024 ** 3)),
      totalGB: round1(totalBytes / (1024 ** 3))
    };
  } catch {
    return { path: modelsDir, freeGB: 50, totalGB: 100 };
  }
}

function scanOfflineOllamaManifests(modelsDir) {
  const manifestRoot = path.join(modelsDir, 'manifests');
  if (!existsSync(manifestRoot)) return [];
  const discovered = [];
  const walk = (dir, relParts) => {
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, [...relParts, ent.name]);
      } else if (ent.isFile() && relParts.length >= 2) {
        // Examples:
        // registry.ollama.ai/library/translategemma/4b -> translategemma:4b
        // modelscope.cn/Qwen/Qwen3-8B-GGUF/latest -> modelscope.cn/Qwen/Qwen3-8B-GGUF:latest
        const tag = ent.name;
        let name;
        if (relParts[0] === 'registry.ollama.ai' && relParts[1] === 'library' && relParts.length === 3) {
          name = `${relParts[2]}:${tag}`;
        } else if (relParts[0] === 'registry.ollama.ai' && relParts.length === 3) {
          name = `${relParts[1]}/${relParts[2]}:${tag}`;
        } else {
          name = `${relParts.join('/')}:${tag}`;
        }
        let updatedAt = '';
        try { updatedAt = statSync(full).mtime.toISOString(); } catch { }
        discovered.push({ name, sizeGB: null, modifiedAt: updatedAt, source: 'disk_manifest' });
      }
    }
  };
  walk(manifestRoot, []);
  return discovered;
}

export async function queryOllamaServiceTags(baseUrl = OLLAMA_API_BASE) {
  try {
    const res = await fetch(`${baseUrl}/api/tags`, { signal: AbortSignal.timeout(1800) });
    if (!res.ok) return { online: false, models: [] };
    const json = await res.json();
    const models = (json?.models || []).map(m => ({
      name: String(m.name || m.model || ''),
      sizeGB: m.size ? round1(Number(m.size) / (1024 ** 3)) : null,
      modifiedAt: m.modified_at || '',
      source: 'live_api'
    })).filter(m => m.name);
    return { online: true, models };
  } catch {
    return { online: false, models: [] };
  }
}

export function evaluateModelCompatibility(spec, envSnapshot) {
  const { runtime, gpu, memory, disk, installedModels } = envSnapshot;
  const normKey = normalizeModelTagKey(spec.tag);
  const installedMatch = (installedModels || []).find(m => normalizeModelTagKey(m.name) === normKey);
  const alreadyInstalled = Boolean(installedMatch);
  const requiredDiskGB = alreadyInstalled ? 0.2 : round1(spec.diskGB * 1.1 + 0.8);

  if (!runtime.installed) {
    return {
      alreadyInstalled,
      installedTag: installedMatch?.name || null,
      canDeploy: false,
      tier: 'blocked',
      executionMode: 'none',
      reasonZh: '未检测到本地 Ollama 推理运行时，请先安装 Ollama 后再一键部署。',
      reasonEn: 'Local Ollama runtime not found. Install Ollama first before deploying.'
    };
  }

  if (!alreadyInstalled && disk.freeGB < requiredDiskGB) {
    return {
      alreadyInstalled,
      installedTag: null,
      canDeploy: false,
      tier: 'blocked',
      executionMode: 'none',
      reasonZh: `模型目录所在磁盘剩余空间不足（需 ≥ ${requiredDiskGB} GB，当前仅剩 ${disk.freeGB} GB）。`,
      reasonEn: `Insufficient free disk space (needs ≥ ${requiredDiskGB} GB, only ${disk.freeGB} GB free).`
    };
  }

  const hasEnoughGpu = gpu.accelerated && gpu.vramTotalGB >= spec.minVramGB;
  const hasEnoughRamForCpu = memory.totalGB >= spec.minRamGB && memory.freeGB >= Math.min(spec.minFreeRamGB, spec.diskGB * 0.85);

  if (hasEnoughGpu) {
    return {
      alreadyInstalled,
      installedTag: installedMatch?.name || null,
      canDeploy: true,
      tier: 'optimal_gpu',
      executionMode: gpu.unifiedMemory ? 'unified_gpu' : 'dedicated_gpu',
      reasonZh: alreadyInstalled
        ? `本地已下载就绪 · ${gpu.name} (${gpu.vramTotalGB} GB) 显存充裕，免下载一键秒启`
        : `硬件预检通过 · ${gpu.name} (${gpu.vramTotalGB} GB) 支持全量显存加速`,
      reasonEn: alreadyInstalled
        ? `Already downloaded · ${gpu.name} (${gpu.vramTotalGB} GB) ready for instant GPU activation`
        : `Pre-flight passed · Full GPU acceleration on ${gpu.name} (${gpu.vramTotalGB} GB)`
    };
  }

  if (hasEnoughRamForCpu) {
    return {
      alreadyInstalled,
      installedTag: installedMatch?.name || null,
      canDeploy: true,
      tier: 'compatible_cpu',
      executionMode: gpu.vramTotalGB > 0 ? 'hybrid_cpu_gpu' : 'cpu',
      reasonZh: `内存预检通过（可用 ${memory.freeGB}/${memory.totalGB} GB），将以 CPU/混合模式运行（更推荐 ≤4B 轻量模型）`,
      reasonEn: `RAM check passed (${memory.freeGB}/${memory.totalGB} GB free); runs in CPU/hybrid mode (≤4B recommended)`
    };
  }

  return {
    alreadyInstalled,
    installedTag: installedMatch?.name || null,
    canDeploy: false,
    tier: 'blocked',
    executionMode: 'none',
    reasonZh: `硬件资源不足：该模型需显存 ≥ ${spec.minVramGB} GB 或系统内存 ≥ ${spec.minRamGB} GB（当前显存 ${gpu.vramTotalGB} GB，可用内存 ${memory.freeGB}/${memory.totalGB} GB），已阻止部署以防系统卡死。`,
    reasonEn: `Hardware below threshold: requires ≥ ${spec.minVramGB} GB VRAM or ≥ ${spec.minRamGB} GB RAM (detected ${gpu.vramTotalGB} GB VRAM, ${memory.freeGB}/${memory.totalGB} GB RAM). Blocked to prevent system freeze.`
  };
}

export async function inspectLocalMtEnvironment(overrides = {}) {
  const cpus = os.cpus() || [];
  const totalRamGB = overrides.totalRamGB ?? round1(os.totalmem() / (1024 ** 3));
  const freeRamGB = overrides.freeRamGB ?? round1(os.freemem() / (1024 ** 3));
  const modelsDir = overrides.modelsDir ?? resolveModelsDir();
  const disk = overrides.disk ?? inspectDiskSpaceGB(modelsDir);

  const [ollamaBin, gpu, liveService] = await Promise.all([
    overrides.ollamaBin !== undefined ? Promise.resolve(overrides.ollamaBin) : resolveOllamaBinary(),
    overrides.gpu !== undefined ? Promise.resolve(overrides.gpu) : detectGpuHardware(totalRamGB),
    overrides.liveService !== undefined ? Promise.resolve(overrides.liveService) : queryOllamaServiceTags(overrides.ollamaApiBase || OLLAMA_API_BASE)
  ]);

  const ollamaVersion = overrides.ollamaVersion ?? (ollamaBin ? await detectOllamaVersion(ollamaBin) : '');
  const diskModels = liveService.online ? [] : (overrides.diskModels ?? scanOfflineOllamaManifests(modelsDir));
  const mergedMap = new Map();
  for (const m of [...liveService.models, ...diskModels]) {
    const k = normalizeModelTagKey(m.name);
    if (!mergedMap.has(k)) mergedMap.set(k, m);
  }
  const installedModels = [...mergedMap.values()];

  const baseSnapshot = {
    checkedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    cpu: {
      model: (cpus[0]?.model || 'Unknown CPU').trim(),
      cores: cpus.length
    },
    memory: {
      totalGB: totalRamGB,
      freeGB: freeRamGB
    },
    gpu,
    disk,
    runtime: {
      engine: 'ollama',
      installed: Boolean(ollamaBin || liveService.online),
      binaryPath: ollamaBin || '',
      version: ollamaVersion,
      serviceRunning: liveService.online,
      apiBaseUrl: OLLAMA_OPENAI_BASE,
      downloadUrl: 'https://ollama.com/download'
    },
    installedModels
  };

  const catalog = CURATED_LOCAL_MT_MODELS.map(spec => ({
    ...spec,
    compatibility: evaluateModelCompatibility(spec, baseSnapshot)
  }));

  // Pick smart recommended model: prefer already-installed compatible curated model, else best GPU/CPU fit
  const recommended =
    catalog.find(m => m.compatibility.canDeploy && m.compatibility.alreadyInstalled && m.compatibility.tier === 'optimal_gpu') ||
    catalog.find(m => m.compatibility.canDeploy && m.compatibility.tier === 'optimal_gpu' && m.diskGB <= (gpu.vramTotalGB >= 8 ? 5.5 : 3.5)) ||
    catalog.find(m => m.compatibility.canDeploy) ||
    null;

  const overallReady = baseSnapshot.runtime.installed && catalog.some(m => m.compatibility.canDeploy);

  return {
    ...baseSnapshot,
    overallReady,
    recommendedTag: recommended?.tag || null,
    catalog,
    activeDeployment: activeDeployment
      ? {
          tag: activeDeployment.tag,
          stage: activeDeployment.stage,
          percent: activeDeployment.percent,
          detailZh: activeDeployment.detailZh,
          detailEn: activeDeployment.detailEn
        }
      : null
  };
}

function emitDeployProgress(patch) {
  if (activeDeployment) {
    Object.assign(activeDeployment, patch);
  }
  events.emit('local_mt_deploy', {
    tag: patch.tag || activeDeployment?.tag || '',
    stage: patch.stage || activeDeployment?.stage || 'running',
    percent: patch.percent ?? activeDeployment?.percent ?? 0,
    detailZh: patch.detailZh || activeDeployment?.detailZh || '',
    detailEn: patch.detailEn || activeDeployment?.detailEn || '',
    done: Boolean(patch.done),
    error: patch.error || ''
  });
}

async function ensureOllamaServiceStarted(ollamaBin, apiBase = OLLAMA_API_BASE, signal) {
  const initial = await queryOllamaServiceTags(apiBase);
  if (initial.online) return initial;
  if (!ollamaBin) {
    throw new Error('未找到本地 Ollama 可执行程序，请先安装 Ollama 运行时。');
  }
  const child = spawn(ollamaBin, ['serve'], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  child.unref();

  const deadline = Date.now() + 16000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    await new Promise(r => setTimeout(r, 450));
    const probe = await queryOllamaServiceTags(apiBase);
    if (probe.online) return probe;
  }
  throw new Error('尝试自动拉起本地 Ollama 服务超时（端口 11434 未响应），请检查本机防火墙或手动启动 Ollama。');
}

export function cancelLocalMtDeployment() {
  if (!activeDeployment?.abortController) return { cancelled: false };
  const tag = activeDeployment.tag;
  try { activeDeployment.abortController.abort(); } catch { }
  activeDeployment = null;
  emitDeployProgress({
    tag,
    stage: 'cancelled',
    percent: 0,
    detailZh: '已取消本地模型部署。',
    detailEn: 'Local model deployment cancelled.',
    done: true
  });
  return { cancelled: true, tag };
}

export async function deployLocalMtModel(rawInput = {}, internalOverrides = {}) {
  if (activeDeployment) {
    throw new Error(`正在部署本地模型「${activeDeployment.tag}」，请等待完成或先取消当前任务。`);
  }
  const tag = validateModelTag(rawInput.model || rawInput.tag);
  const apiBase = internalOverrides.ollamaApiBase || OLLAMA_API_BASE;
  const openAiBase = `${apiBase.replace(/\/+$/, '')}/v1`;
  const ac = new AbortController();
  const signal = ac.signal;

  activeDeployment = {
    tag,
    stage: 'preflight',
    percent: 4,
    detailZh: '正在执行系统硬件与磁盘环境预检…',
    detailEn: 'Running system hardware & disk pre-flight check…',
    abortController: ac
  };
  emitDeployProgress(activeDeployment);

  try {
    // 1. Pre-flight check BEFORE deploying
    const envSnap = await inspectLocalMtEnvironment({
      ...(internalOverrides.envOverrides || {}),
      ollamaApiBase: apiBase
    });
    const knownSpec = CURATED_LOCAL_MT_MODELS.find(m => normalizeModelTagKey(m.tag) === normalizeModelTagKey(tag)) || {
      tag,
      diskGB: Number(rawInput.estimatedDiskGB) > 0 ? Number(rawInput.estimatedDiskGB) : 3.5,
      minVramGB: 3.5,
      minRamGB: 8.0,
      minFreeRamGB: 3.2
    };
    const compat = evaluateModelCompatibility(knownSpec, envSnap);
    if (!compat.canDeploy) {
      throw new Error(`环境预检未通过：${compat.reasonZh}`);
    }

    // 2. Auto-start local Ollama service if needed
    emitDeployProgress({
      tag,
      stage: 'starting_service',
      percent: 12,
      detailZh: envSnap.runtime.serviceRunning ? '本地 Ollama 服务在线，准备校验模型镜像…' : '正在后台自动启动本地 Ollama 推理服务 (127.0.0.1:11434)…',
      detailEn: envSnap.runtime.serviceRunning ? 'Local Ollama service online; checking model weights…' : 'Starting local Ollama daemon on 127.0.0.1:11434…'
    });
    const liveTags = await (internalOverrides.ensureService
      ? internalOverrides.ensureService(signal)
      : ensureOllamaServiceStarted(envSnap.runtime.binaryPath, apiBase, signal));

    const matchingLive = (liveTags.models || []).find(m => normalizeModelTagKey(m.name) === normalizeModelTagKey(tag));
    let resolvedModelTag = matchingLive?.name || tag;

    // 3. Stream pull if model is not yet registered in live Ollama tags
    if (!matchingLive) {
      emitDeployProgress({
        tag,
        stage: 'pulling',
        percent: 18,
        detailZh: `正在拉取本地快译模型 ${tag}（连接镜像源…）`,
        detailEn: `Pulling local translation model ${tag}…`
      });

      const pullRes = await fetch(`${apiBase}/api/pull`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: tag, stream: true }),
        signal
      });
      if (!pullRes.ok) {
        const errTxt = await pullRes.text().catch(() => '');
        throw new Error(`模型拉取接口返回 ${pullRes.status}：${errTxt.slice(0, 240)}`);
      }

      if (pullRes.body) {
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        let lastEmitAt = 0;
        const handlePullObj = pkt => {
          if (!pkt || typeof pkt !== 'object') return;
          if (pkt.error) throw new Error(`拉取模型失败：${pkt.error}`);
          const status = String(pkt.status || '');
          let pct = activeDeployment?.percent ?? 20;
          let sizeNoteZh = '';
          let sizeNoteEn = '';
          if (Number(pkt.total) > 0 && Number(pkt.completed) >= 0) {
            const ratio = Math.min(1, Number(pkt.completed) / Number(pkt.total));
            pct = Math.max(18, Math.min(86, Math.round(18 + ratio * 68)));
            const doneMB = (Number(pkt.completed) / (1024 ** 2)).toFixed(0);
            const totalMB = (Number(pkt.total) / (1024 ** 2)).toFixed(0);
            sizeNoteZh = ` (${doneMB} / ${totalMB} MB · ${Math.round(ratio * 100)}%)`;
            sizeNoteEn = ` (${doneMB} / ${totalMB} MB · ${Math.round(ratio * 100)}%)`;
          } else if (/verifying|writing|success/i.test(status)) {
            pct = 88;
          }
          const now = Date.now();
          if (now - lastEmitAt >= 200 || pct >= 86) {
            lastEmitAt = now;
            emitDeployProgress({
              tag,
              stage: 'pulling',
              percent: pct,
              detailZh: `正在部署 ${tag}：${status || '下载权重'}${sizeNoteZh}`,
              detailEn: `Deploying ${tag}: ${status || 'downloading'}${sizeNoteEn}`
            });
          }
        };

        for await (const chunk of pullRes.body) {
          signal.throwIfAborted();
          buf += decoder.decode(chunk, { stream: true });
          let nl;
          while ((nl = buf.indexOf('\n')) !== -1) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            let parsed;
            try { parsed = JSON.parse(line); } catch { continue; }
            handlePullObj(parsed);
          }
        }
        buf += decoder.decode();
        if (buf.trim()) {
          let parsed;
          try { parsed = JSON.parse(buf.trim()); } catch { parsed = null; }
          if (parsed) handlePullObj(parsed);
        }
      }

      const afterPullTags = await queryOllamaServiceTags(apiBase);
      const pulledEntry = (afterPullTags.models || []).find(m => normalizeModelTagKey(m.name) === normalizeModelTagKey(tag));
      if (pulledEntry?.name) resolvedModelTag = pulledEntry.name;
    } else {
      emitDeployProgress({
        tag: resolvedModelTag,
        stage: 'pulling',
        percent: 82,
        detailZh: `检测到本地已缓存 ${resolvedModelTag}，跳过重复下载…`,
        detailEn: `Local weights found for ${resolvedModelTag}; skipping download…`
      });
    }

    // 4. Real clinical translation warm-up & verification probe
    emitDeployProgress({
      tag: resolvedModelTag,
      stage: 'verifying',
      percent: 91,
      detailZh: `正在加载 ${resolvedModelTag} 至内存/显存并执行临床短句快译实测…`,
      detailEn: `Loading ${resolvedModelTag} and running clinical translation smoke test…`
    });

    const t0 = Date.now();
    const probeRes = await fetch(`${openAiBase}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: resolvedModelTag,
        reasoning_effort: 'none',
        messages: [
          {
            role: 'system',
            content: 'Translate Academic English clinical prose into concise Simplified Chinese. Preserve Arabic numerals verbatim. Output only the translation.'
          },
          {
            role: 'user',
            content: 'The cohort included 27 independent patients.'
          }
        ],
        temperature: 0.1,
        max_tokens: 256
      }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(90000)])
    });

    if (!probeRes.ok) {
      const detail = await probeRes.text().catch(() => '');
      throw new Error(`本地模型预热推理失败 (HTTP ${probeRes.status})：${detail.slice(0, 240)}`);
    }
    const probeJson = await probeRes.json();
    const rawMsg = String(probeJson?.choices?.[0]?.message?.content || '')
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .trim();
    if (!rawMsg) {
      throw new Error('本地模型已拉取，但实测翻译未返回有效文本，请检查显存/内存状态。');
    }
    const latencyMs = Date.now() - t0;

    // 5. Auto-bind as active Fast Translation Model & mark connection verified
    saveSettings({
      target: 'translation',
      enabled: true,
      baseUrl: openAiBase,
      model: resolvedModelTag,
      wireApi: 'chat_completions',
      reasoningEffort: 'none',
      requiresApiKey: false,
      allowInsecureHttp: true
    });
    const connectionTest = { ok: true, at: new Date().toISOString() };
    const savedTrans = {
      baseUrl: openAiBase,
      model: resolvedModelTag,
      apiKey: '',
      wireApi: 'chat_completions',
      reasoningEffort: 'none',
      storeResponses: false,
      requiresApiKey: false,
      headers: {},
      allowInsecureHttp: true,
      connectionTest
    };
    put('settings', 'translation_provider', { ...savedTrans, enabled: true });
    recordProfileConnectionTest(savedTrans, connectionTest);

    emitDeployProgress({
      tag: resolvedModelTag,
      stage: 'done',
      percent: 100,
      detailZh: `部署并实测通过（耗时 ${(latencyMs / 1000).toFixed(1)}s，试译：「${rawMsg.slice(0, 36)}」），已自动设为双语快译模型！`,
      detailEn: `Deployed & verified (${(latencyMs / 1000).toFixed(1)}s, sample: "${rawMsg.slice(0, 36)}"); activated as Fast Translation Model!`,
      done: true
    });

    return {
      ok: true,
      model: resolvedModelTag,
      executionMode: compat.executionMode,
      alreadyInstalled: compat.alreadyInstalled,
      latencyMs,
      sampleTranslation: rawMsg,
      settings: publicSettings()
    };
  } catch (err) {
    const isAborted = signal.aborted || err?.name === 'AbortError';
    const msg = isAborted ? '已取消本地模型部署。' : (err?.message || '本地模型部署失败。');
    emitDeployProgress({
      tag,
      stage: isAborted ? 'cancelled' : 'error',
      percent: 0,
      detailZh: msg,
      detailEn: msg,
      done: true,
      error: isAborted ? '' : msg
    });
    throw err;
  } finally {
    activeDeployment = null;
  }
}
