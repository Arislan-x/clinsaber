import { randomUUID } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { dataDir, get, list, put, addMessage, updateMessage, events } from './store.mjs';
import { owned, projectOf } from './projects.mjs';
import { captureWhyNotSpark } from './sparks.mjs';
import { isEditableTextFormat, resolveProjectFileDiskPath } from './project-fs.mjs';

function extractXmlText(xml) {
  const paragraphs = [];
  const pRegex = /<(?:\w+:)?p\b[^>]*>([\s\S]*?)<\/(?:\w+:)?p>/g;
  let pMatch;
  while ((pMatch = pRegex.exec(xml)) !== null) {
    const inner = pMatch[1];
    const tRegex = /<(?:\w+:)?t\b[^>]*>([\s\S]*?)<\/(?:\w+:)?t>/g;
    let tMatch;
    let line = '';
    while ((tMatch = tRegex.exec(inner)) !== null) {
      line += tMatch[1]
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');
    }
    if (line.trim()) paragraphs.push(line.trim());
  }
  return paragraphs.join('\n');
}

export async function extractFileText(projectId, fileId) {
  const file = owned('document_file', fileId, projectId);
  const filePath = resolveProjectFileDiskPath(file, projectId);
  if (!filePath || !existsSync(filePath)) throw new Error('文件原件不存在。');
  const buf = readFileSync(filePath);
  const fmt = String(file.format || '').toLowerCase();
  if (fmt === 'txt' || fmt === 'md' || (isEditableTextFormat(fmt) && fmt !== 'html' && fmt !== 'htm')) {
    return { id: file.id, title: file.title, format: file.format, text: buf.toString('utf8').slice(0, 40000) };
  }
  if (file.format === 'docx') {
    const zip = await JSZip.loadAsync(buf);
    const docXml = zip.file('word/document.xml');
    if (!docXml) throw new Error('无效的 DOCX 文档结构。');
    const text = extractXmlText(await docXml.async('string')).slice(0, 40000);
    return { id: file.id, title: file.title, format: file.format, text };
  }
  if (file.format === 'pptx') {
    const zip = await JSZip.loadAsync(buf);
    const slides = Object.keys(zip.files)
      .filter(n => /^ppt\/slides\/slide\d+\.xml$/.test(n))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    const parts = [];
    for (const [idx, slideName] of slides.slice(0, 80).entries()) {
      const text = extractXmlText(await zip.file(slideName).async('string'));
      if (text) parts.push(`--- Slide ${idx + 1} ---\n${text}`);
    }
    return { id: file.id, title: file.title, format: file.format, slideCount: slides.length, text: parts.join('\n\n').slice(0, 40000) };
  }
  if (file.format === 'pdf') {
    const raw = buf.toString('latin1');
    const asciiSnippets = (raw.match(/\(([^()\\]{4,120})\)/g) || [])
      .map(s => s.slice(1, -1))
      .filter(s => /[A-Za-z0-9]/.test(s))
      .slice(0, 200)
      .join(' ');
    return {
      id: file.id,
      title: file.title,
      format: 'pdf',
      size: file.size,
      note: 'PDF 原件已保存在项目中，可在文稿区直接内嵌预览。',
      extractedPreview: asciiSnippets.slice(0, 8000) || '（扫描件或压缩字体流 PDF，请在右侧文稿预览窗查看原文）'
    };
  }
  if (file.format === 'html' || file.format === 'htm') {
    const html = buf.toString('utf8').slice(0, 60000);
    const plain = html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 30000);
    return { id: file.id, title: file.title, format: file.format, size: file.size, text: plain, htmlSource: html };
  }
  return {
    id: file.id,
    title: file.title,
    format: file.format,
    size: file.size,
    note: `该文件（.${file.format || 'bin'}）已按显式目录保存在项目文件夹中，暂不支持在站内直接解析文本正文。`
  };
}

export function projectPolicy(projectId) {
  const p = get('project_policy', projectId) || {};
  const checkpointMode = p.checkpointMode === true;
  const autonomyMode = ['guided', 'copilot', 'manual'].includes(p.autonomyMode)
    ? p.autonomyMode
    : (checkpointMode ? 'copilot' : 'guided');
  return {
    checkpointMode,
    autonomyMode,
    sourceLang: p.sourceLang || 'zh-CN',
    targetLang: p.targetLang || 'en-US'
  };
}

export function saveProjectPolicy(projectId, patch) {
  projectOf(projectId);
  const prev = projectPolicy(projectId);
  let nextAutonomy = prev.autonomyMode;
  let nextCheckpoint = prev.checkpointMode;
  if (patch.autonomyMode !== undefined && ['guided', 'copilot', 'manual'].includes(patch.autonomyMode)) {
    nextAutonomy = patch.autonomyMode;
    if (patch.checkpointMode === undefined) {
      nextCheckpoint = patch.autonomyMode === 'copilot';
    }
  }
  if (patch.checkpointMode !== undefined) {
    nextCheckpoint = Boolean(patch.checkpointMode);
    if (patch.autonomyMode === undefined) {
      nextAutonomy = nextCheckpoint ? 'copilot' : (prev.autonomyMode === 'copilot' ? 'guided' : prev.autonomyMode);
    }
  }
  const next = {
    ...prev,
    checkpointMode: nextCheckpoint,
    autonomyMode: nextAutonomy,
    sourceLang: typeof patch.sourceLang === 'string' && patch.sourceLang.trim() ? patch.sourceLang.trim() : prev.sourceLang,
    targetLang: typeof patch.targetLang === 'string' && patch.targetLang.trim() ? patch.targetLang.trim() : prev.targetLang,
    projectId
  };
  const modeLabel = nextAutonomy === 'guided' ? '引导教学自动驾驶模式' : nextAutonomy === 'copilot' ? '锚点协同核验模式' : '纯手动专业工作台模式';
  put('project_policy', projectId, next, { summary: `更新工作站运行策略：${modeLabel}${nextCheckpoint ? '（开启写前核验）' : ''}`, projectId });
  return next;
}

export function checkpoints(projectId) {
  return list('checkpoint').filter(c => c.projectId === projectId);
}

export function feedbackLogs(projectId) {
  return list('expert_feedback').filter(f => f.projectId === projectId);
}

export function createCheckpoint({ projectId, sessionId, toolName, args, title, summary, assetArea = 'data' }) {
  const id = randomUUID();
  let messageId = null;
  const record = {
    projectId,
    sessionId: sessionId || null,
    toolName,
    args,
    title,
    summary,
    assetArea,
    status: 'pending',
    decisionNote: '',
    created: new Date().toISOString()
  };
  if (sessionId) {
    const msg = addMessage(sessionId, 'assistant', {
      text: `【待医生核验 · Checkpoint】${title}\n${summary}`,
      checkpoint: { id, title, summary, toolName, assetArea, status: 'pending' }
    }, projectId);
    messageId = msg.id;
  }
  const saved = put('checkpoint', id, { ...record, messageId }, { actor: 'ai', summary: `生成核验检查点：${title}`, projectId });
  return {
    checkpointPending: true,
    checkpointId: saved.id,
    status: 'pending_clinician_verification',
    title,
    summary,
    instruction: '此修改需要医生在界面上点击「批准执行」后才会真正写入数据库/文稿。请向医生简要汇报修改方案与理由。'
  };
}

export async function resolveCheckpoint(projectId, checkpointId, { decision, reason = '' }, executeToolFn) {
  const cp = owned('checkpoint', checkpointId, projectId);
  if (cp.status !== 'pending') {
    throw Object.assign(new Error('该检查点正在处理或已处理。'), { status: 409 });
  }
  const cleanReason = String(reason || '').trim().slice(0, 500);

  if (decision === 'approve') {
    // Atomically claim the checkpoint with optimistic version lock BEFORE executing the tool so
    // concurrent approvals cannot double-execute and crashes never leave an executed checkpoint pending.
    let claimed;
    try {
      claimed = put('checkpoint', checkpointId, {
        ...cp,
        status: 'resolving',
        decisionNote: cleanReason,
        resolvingAt: new Date().toISOString()
      }, {
        expectedVersion: cp.version,
        actor: 'human',
        summary: `认领并执行检查点：${cp.title}`,
        projectId
      });
    } catch (claimErr) {
      if (claimErr?.status === 409) {
        throw Object.assign(new Error('该检查点正在被其他请求处理或已处理，请勿重复批准。'), { status: 409 });
      }
      throw claimErr;
    }

    try {
      const result = await executeToolFn(cp.toolName, cp.args, projectId, { bypassCheckpoint: true, actor: 'ai-verified' });
      const updated = put('checkpoint', checkpointId, {
        ...claimed,
        status: 'approved',
        decisionNote: cleanReason,
        resolvedAt: new Date().toISOString()
      }, {
        expectedVersion: claimed.version,
        actor: 'human',
        summary: `批准检查点：${cp.title}`,
        projectId
      });
      put('expert_feedback', randomUUID(), {
        projectId,
        checkpointId,
        toolName: cp.toolName,
        title: cp.title,
        summary: cp.summary,
        decision: 'approved',
        reason: cleanReason || '医生核验通过并执行',
        created: new Date().toISOString()
      }, { actor: 'human', summary: `沉淀核验通过记录：${cp.title}`, projectId });
      if (cp.messageId) {
        updateMessage(cp.messageId, {
          checkpoint: { id: checkpointId, title: cp.title, summary: cp.summary, toolName: cp.toolName, assetArea: cp.assetArea, status: 'approved', reason: cleanReason }
        });
      }
      events.emit('change', { kind: 'checkpoint', id: checkpointId });
      return { ok: true, status: 'approved', checkpoint: updated, result };
    } catch (execErr) {
      const rawMsg = String(execErr?.message || '检查点执行失败');
      const isVersionConflict = execErr?.status === 409 || /版本|已更新|已修改|冲突|409/.test(rawMsg);
      const failureReason = isVersionConflict
        ? '数据已在提案后被修改，请重新生成提案'
        : rawMsg;
      try {
        put('checkpoint', checkpointId, {
          ...claimed,
          status: 'failed',
          errorReason: failureReason,
          resolvedAt: new Date().toISOString()
        }, {
          expectedVersion: claimed.version,
          actor: 'human',
          summary: `检查点执行失败：${cp.title}`,
          projectId
        });
      } catch (persistErr) {
        console.warn('[checkpoints] Failed to persist terminal failed state:', { checkpointId, projectId }, persistErr?.message || persistErr);
      }
      if (cp.messageId) {
        updateMessage(cp.messageId, {
          checkpoint: { id: checkpointId, title: cp.title, summary: cp.summary, toolName: cp.toolName, assetArea: cp.assetArea, status: 'failed', reason: failureReason }
        });
      }
      events.emit('change', { kind: 'checkpoint', id: checkpointId });
      throw Object.assign(new Error(failureReason), { status: execErr?.status || (isVersionConflict ? 409 : 400) });
    }
  }

  let updated;
  try {
    updated = put('checkpoint', checkpointId, {
      ...cp,
      status: 'rejected',
      decisionNote: cleanReason,
      resolvedAt: new Date().toISOString()
    }, {
      expectedVersion: cp.version,
      actor: 'human',
      summary: `驳回检查点（Why-Not）：${cp.title}`,
      projectId
    });
  } catch (rejectErr) {
    if (rejectErr?.status === 409) {
      throw Object.assign(new Error('该检查点正在处理或已处理。'), { status: 409 });
    }
    throw rejectErr;
  }
  put('expert_feedback', randomUUID(), {
    projectId,
    checkpointId,
    toolName: cp.toolName,
    title: cp.title,
    summary: cp.summary,
    decision: 'rejected',
    reason: cleanReason || '医生驳回此项 AI 操作建议',
    created: new Date().toISOString()
  }, { actor: 'human', summary: `沉淀专家纠偏（Why-Not）：${cp.title}`, projectId });
  if (cleanReason) {
    try {
      captureWhyNotSpark({
        projectId,
        checkpointId,
        toolName: cp.toolName,
        title: cp.title,
        summary: cp.summary,
        reason: cleanReason
      }, 'human');
    } catch (err) {
      console.warn('[checkpoints] captureWhyNotSpark failed:', { checkpointId, projectId }, err?.message || err);
    }
  }
  if (cp.messageId) {
    updateMessage(cp.messageId, {
      checkpoint: { id: checkpointId, title: cp.title, summary: cp.summary, toolName: cp.toolName, assetArea: cp.assetArea, status: 'rejected', reason: cleanReason }
    });
  }
  events.emit('change', { kind: 'checkpoint', id: checkpointId });
  return { ok: true, status: 'rejected', checkpoint: updated };
}
