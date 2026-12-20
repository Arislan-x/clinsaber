import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { get, put, addMessage, events } from './store.mjs';
import { publicSettings, recordProfileConnectionTest, systemContext } from './domain.mjs';
import { isProviderConfigured, providerHeaders, probeRequest, redactProviderError } from './provider.mjs';
import { tools, callTool } from './tools.mjs';
import { projectPolicy } from './checkpoints.mjs';

const active = new Set();
const maxToolRounds = 24;
let activeRun = { projectId: 'followup', sessionId: null, steps: [], thinking: '', streamingText: '' };
let currentAbort = null;

export function currentAgentRun() { return activeRun; }
export function recordAgentStep(step) {
  const idx = activeRun.steps.findIndex(s => s.id === step.id);
  if (idx >= 0) activeRun.steps[idx] = step;
  else activeRun.steps.push(step);
}

export function agentStatus() {
  return {
    configured: publicSettings().configured,
    running: active.size > 0,
    engine: 'ClinSaber Native Streaming Harness',
    available: true,
    activeProjectId: active.size > 0 ? activeRun.projectId : null,
    activeSessionId: active.size > 0 ? activeRun.sessionId : null,
    steps: active.size > 0 ? activeRun.steps : [],
    thinking: active.size > 0 ? activeRun.thinking : '',
    streamingText: active.size > 0 ? activeRun.streamingText : ''
  };
}

export function stopEngine() {
  if (currentAbort) {
    try { currentAbort.abort(); } catch { }
    currentAbort = null;
  }
}

export function cancelActiveRun(sessionId = null) {
  if (!currentAbort) return { stopped: false };
  if (sessionId && activeRun.sessionId && activeRun.sessionId !== sessionId) {
    return { stopped: false, mismatch: true };
  }
  try { currentAbort.abort(); } catch { }
  currentAbort = null;
  return { stopped: true };
}

function toolJsonSchema(tool) {
  try {
    const raw = z.toJSONSchema(tool.schema);
    const { $schema, ...rest } = raw || {};
    return {
      type: 'object',
      properties: rest.properties || {},
      ...(Array.isArray(rest.required) && rest.required.length ? { required: rest.required } : {}),
      additionalProperties: false
    };
  } catch {
    return { type: 'object', properties: {}, additionalProperties: true };
  }
}

function buildToolDefs(wireApi) {
  return tools.map(t => {
    const parameters = toolJsonSchema(t);
    if (wireApi === 'responses') {
      return { type: 'function', name: t.name, description: t.description, parameters };
    }
    return { type: 'function', function: { name: t.name, description: t.description, parameters } };
  });
}

export function normalizeToolName(rawName) {
  const str = String(rawName || '').trim();
  const exact = tools.find(t => t.name === str);
  if (exact) return exact.name;
  // Strip only known MCP / server namespace prefixes; never fuzzy-match arbitrary suffixes
  const stripped = str
    .replace(/^mcp__[a-zA-Z0-9_-]+__/, '')
    .replace(/^(?:clinsaber|medagi|server|tools?)[.:/]+/i, '');
  const matched = tools.find(t => t.name === stripped);
  return matched ? matched.name : str;
}

async function executeHarnessTool(rawName, rawArgs, projectId, sessionId, signal) {
  signal.throwIfAborted();
  const name = normalizeToolName(rawName);
  let parsedArgs = {};
  if (typeof rawArgs === 'string' && rawArgs.trim()) {
    try { parsedArgs = JSON.parse(rawArgs); } catch { parsedArgs = {}; }
  } else if (rawArgs && typeof rawArgs === 'object') {
    parsedArgs = rawArgs;
  }

  const externalApi = process.env.CLINSABER_API_URL || process.env.MEDAGI_API_URL;
  if (externalApi) {
    const step = {
      id: randomUUID(),
      tool: name,
      label: name,
      projectId,
      sessionId,
      status: 'running',
      at: new Date().toISOString()
    };
    recordAgentStep(step);
    events.emit('agent_step', step);
    try {
      const resp = await fetch(`${externalApi.replace(/\/+$/, '')}/api/tools/${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-clinsaber-project': projectId },
        body: JSON.stringify(parsedArgs),
        signal
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) throw new Error(data?.error || `工具调用返回 ${resp.status}`);
      const doneStep = { ...step, status: data?.checkpointPending ? 'checkpoint' : 'done', detail: String(data?.name || data?.title || '').slice(0, 80) };
      recordAgentStep(doneStep);
      events.emit('agent_step', doneStep);
      return data;
    } catch (e) {
      const errStep = { ...step, status: 'error', detail: e.message };
      recordAgentStep(errStep);
      events.emit('agent_step', errStep);
      return { error: e.message };
    }
  }

  try {
    return await callTool(name, parsedArgs, projectId, { sessionId, signal, onStep: recordAgentStep });
  } catch (e) {
    return { error: e.message };
  }
}

async function* parseSseEvents(response) {
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = 'message';
  let dataLines = [];

  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, '');
      buffer = buffer.slice(idx + 1);
      if (line === '') {
        if (dataLines.length) {
          yield { event: eventName, data: dataLines.join('\n') };
          dataLines = [];
        }
        eventName = 'message';
        continue;
      }
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
  if (dataLines.length) {
    yield { event: eventName, data: dataLines.join('\n') };
  }
}

function emitStreamProgress(sessionId, projectId) {
  events.emit('agent_stream', {
    sessionId,
    projectId,
    thinking: activeRun.thinking,
    text: activeRun.streamingText,
    steps: activeRun.steps
  });
}

function detectUnverifiedReceipt(userText, turnText, executedTools) {
  const txt = String(turnText || '');
  const req = String(userText || '');
  if (!txt) return null;
  const claimsMailReceipt = /\bmailId\b\s*[:|：=]?\s*[`"]?[0-9a-f]{8}-[0-9a-f-]{12,}/i.test(txt)
    || /\bdeliveryMode\b\s*[:|：=]?\s*[`"]?eml_package/i.test(txt)
    || /\bemlDownloadUrl\b/i.test(txt);
  if (claimsMailReceipt && !executedTools.has('station_mail_send')) {
    return {
      missingTool: 'station_mail_send',
      prompt: '【ClinSaber Harness 后验防幻觉拦截】检测到你在答复中汇报了邮件打包回执（如 mailId / eml_package），但本轮尚未实际调用 station_mail_send 工具。严禁凭记忆或口头编造 mailId！请立即实际调用 station_mail_send 获取真实落盘回执，或如实说明尚未执行。'
    };
  }
  const asksExport = /导出.{0,12}(?:pptx|幻灯片|word|docx)/i.test(req) || /document_export_asset/i.test(req);
  const claimsExportId = /(?:文件\s*ID|file\s*ID)\s*[:|：]?\s*[`"]?[0-9a-f]{8}-[0-9a-f-]{12,}/i.test(txt);
  if (asksExport && claimsExportId && !executedTools.has('document_export_asset')) {
    return {
      missingTool: 'document_export_asset',
      prompt: '【ClinSaber Harness 后验防幻觉拦截】检测到你在答复中汇报了新导出的文稿库文件 ID，但本轮尚未实际调用 document_export_asset 工具。请立即实际调用 document_export_asset 完成导出，或如实说明尚未执行。'
    };
  }
  return null;
}

async function runChatCompletionsLoop({ provider, systemPrompt, historyMessages, userText, projectId, sessionId, signal }) {
  const toolDefs = buildToolDefs('chat_completions');
  const msgs = [
    { role: 'system', content: systemPrompt },
    ...historyMessages,
    { role: 'user', content: userText }
  ];

  const executedTools = new Set();
  let nudgedReceipt = false;
  let unverifiedWarning = '';
  let finalAnswer = '';
  for (let turn = 0; turn <= maxToolRounds; turn++) {
    const bodyPayload = {
      model: provider.model,
      messages: msgs,
      ...(turn < maxToolRounds
        ? { tools: toolDefs }
        : { tool_choice: 'none' }),
      stream: true,
      ...(provider.reasoningEffort && provider.reasoningEffort !== 'default' && provider.reasoningEffort !== 'none'
        ? { reasoning_effort: provider.reasoningEffort }
        : {})
    };

    const res = await fetch(`${provider.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: providerHeaders(provider),
      body: JSON.stringify(bodyPayload),
      signal
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`模型接口返回 ${res.status}：${redactProviderError(errBody, provider).slice(0, 400)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    let turnText = '';
    const toolCallsByIndex = new Map();

    if (contentType.includes('text/event-stream')) {
      for await (const pkt of parseSseEvents(res)) {
        if (pkt.data === '[DONE]') break;
        let parsed;
        try { parsed = JSON.parse(pkt.data); } catch { continue; }
        const choice = parsed.choices?.[0];
        if (!choice) continue;
        const delta = choice.delta || choice.message || {};

        const reasoningDelta = delta.reasoning_content || delta.reasoning || '';
        if (reasoningDelta) {
          activeRun.thinking += reasoningDelta;
          emitStreamProgress(sessionId, projectId);
        }
        if (typeof delta.content === 'string' && delta.content) {
          turnText += delta.content;
          activeRun.streamingText = (finalAnswer ? finalAnswer + '\n' : '') + turnText;
          emitStreamProgress(sessionId, projectId);
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            const prev = toolCallsByIndex.get(idx) || { id: tc.id || `call_${turn}_${idx}`, type: 'function', function: { name: '', arguments: '' } };
            if (tc.id) prev.id = tc.id;
            if (tc.function?.name) prev.function.name += tc.function.name;
            if (typeof tc.function?.arguments === 'string') prev.function.arguments += tc.function.arguments;
            toolCallsByIndex.set(idx, prev);
          }
        }
      }
    } else {
      const json = await res.json();
      const msg = json.choices?.[0]?.message || {};
      if (msg.reasoning_content) activeRun.thinking += msg.reasoning_content;
      if (typeof msg.content === 'string') turnText = msg.content;
      if (Array.isArray(msg.tool_calls)) {
        msg.tool_calls.forEach((tc, i) => toolCallsByIndex.set(i, {
          id: tc.id || `call_${turn}_${i}`,
          type: 'function',
          function: { name: tc.function?.name || '', arguments: tc.function?.arguments || '{}' }
        }));
      }
      activeRun.streamingText = turnText;
      emitStreamProgress(sessionId, projectId);
    }

    const toolCalls = [...toolCallsByIndex.values()].filter(tc => tc.function?.name);
    if (turn === maxToolRounds && toolCalls.length) throw new Error('已达到工具轮次上限，未能取得最终答复。请继续核查已生成的资产。');
    if (!toolCalls.length) {
      const violation = detectUnverifiedReceipt(userText, turnText, executedTools);
      if (violation && !nudgedReceipt && turn < maxToolRounds) {
        nudgedReceipt = true;
        msgs.push({ role: 'assistant', content: turnText });
        msgs.push({ role: 'user', content: violation.prompt });
        activeRun.streamingText = '';
        emitStreamProgress(sessionId, projectId);
        continue;
      }
      if (violation) {
        unverifiedWarning = `\n\n> ⚠️ **系统后验核查提示**：本轮未检测到 \`${violation.missingTool}\` 实际工具调用，上方提及的回执 ID 未在数据库落盘，请重新发起执行。`;
      }
      finalAnswer = (turnText || finalAnswer) + unverifiedWarning;
      break;
    }

    if (turnText.trim()) {
      finalAnswer = finalAnswer ? `${finalAnswer}\n${turnText}` : turnText;
    }
    msgs.push({
      role: 'assistant',
      content: turnText || null,
      tool_calls: toolCalls
    });

    for (const tc of toolCalls) {
      const normalized = normalizeToolName(tc.function.name);
      const out = await executeHarnessTool(tc.function.name, tc.function.arguments, projectId, sessionId, signal);
      if (out && !out.error && !out.checkpointPending) executedTools.add(normalized);
      const serialized = JSON.stringify(out ?? { ok: true }).slice(0, 60000);
      msgs.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: serialized
      });
    }
  }

  return finalAnswer.trim();
}

async function runResponsesLoop({ provider, systemPrompt, historyMessages, userText, projectId, sessionId, signal }) {
  const toolDefs = buildToolDefs('responses');
  const inputItems = [
    { role: 'system', content: systemPrompt },
    ...historyMessages.map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content || '') })),
    { role: 'user', content: userText }
  ];

  const executedTools = new Set();
  let nudgedReceipt = false;
  let unverifiedWarning = '';
  let finalAnswer = '';
  for (let turn = 0; turn <= maxToolRounds; turn++) {
    const payload = {
      model: provider.model,
      input: inputItems,
      ...(turn < maxToolRounds
        ? { tools: toolDefs }
        : { tool_choice: 'none' }),
      stream: true,
      store: provider.storeResponses === true,
      ...(provider.reasoningEffort && provider.reasoningEffort !== 'default'
        ? { reasoning: { effort: provider.reasoningEffort } }
        : {})
    };

    const res = await fetch(`${provider.baseUrl}/responses`, {
      method: 'POST',
      headers: providerHeaders(provider),
      body: JSON.stringify(payload),
      signal
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => '');
      throw new Error(`Responses 接口返回 ${res.status}：${redactProviderError(errBody, provider).slice(0, 400)}`);
    }

    const contentType = res.headers.get('content-type') || '';
    let turnText = '';
    const fnCalls = new Map();

    if (contentType.includes('text/event-stream')) {
      for await (const pkt of parseSseEvents(res)) {
        if (pkt.data === '[DONE]') break;
        let ev;
        try { ev = JSON.parse(pkt.data); } catch { continue; }
        const evType = ev.type || pkt.event;

        if (evType === 'response.reasoning_summary_text.delta' || evType === 'response.reasoning_text.delta') {
          activeRun.thinking += ev.delta || '';
          emitStreamProgress(sessionId, projectId);
        } else if (evType === 'response.output_text.delta') {
          turnText += ev.delta || '';
          activeRun.streamingText = (finalAnswer ? finalAnswer + '\n' : '') + turnText;
          emitStreamProgress(sessionId, projectId);
        } else if (evType === 'response.output_text.done' && !turnText && ev.text) {
          turnText = ev.text;
          activeRun.streamingText = (finalAnswer ? finalAnswer + '\n' : '') + turnText;
          emitStreamProgress(sessionId, projectId);
        } else if (evType === 'response.output_item.added' && ev.item?.type === 'function_call') {
          const key = ev.item.id || `idx_${ev.output_index ?? 0}`;
          fnCalls.set(key, {
            id: ev.item.id,
            call_id: ev.item.call_id || ev.item.id,
            name: ev.item.name || '',
            arguments: ev.item.arguments || ''
          });
        } else if (evType === 'response.function_call_arguments.delta') {
          const key = ev.item_id || `idx_${ev.output_index ?? 0}`;
          const prev = fnCalls.get(key) || { id: key, call_id: key, name: '', arguments: '' };
          prev.arguments += ev.delta || '';
          fnCalls.set(key, prev);
        } else if (evType === 'response.output_item.done' && ev.item?.type === 'function_call') {
          const key = ev.item.id || `idx_${ev.output_index ?? 0}`;
          fnCalls.set(key, {
            id: ev.item.id || key,
            call_id: ev.item.call_id || ev.item.id || key,
            name: ev.item.name || fnCalls.get(key)?.name || '',
            arguments: ev.item.arguments || fnCalls.get(key)?.arguments || '{}'
          });
        } else if (evType === 'response.completed' && Array.isArray(ev.response?.output)) {
          for (const item of ev.response.output) {
            if (item.type === 'function_call') {
              const key = item.id || item.call_id;
              if (!fnCalls.has(key)) {
                fnCalls.set(key, { id: item.id, call_id: item.call_id || item.id, name: item.name, arguments: item.arguments || '{}' });
              }
            } else if (item.type === 'message' && !turnText && Array.isArray(item.content)) {
              turnText = item.content.filter(c => c.type === 'output_text').map(c => c.text).join('\n');
            }
          }
        }
      }
    } else {
      const json = await res.json();
      for (const item of json.output || []) {
        if (item.type === 'function_call') {
          fnCalls.set(item.id || item.call_id, { id: item.id, call_id: item.call_id || item.id, name: item.name, arguments: item.arguments || '{}' });
        } else if (item.type === 'message' && Array.isArray(item.content)) {
          turnText += item.content.filter(c => c.type === 'output_text').map(c => c.text).join('\n');
        }
      }
      activeRun.streamingText = turnText;
      emitStreamProgress(sessionId, projectId);
    }

    const calls = [...fnCalls.values()].filter(c => c.name);
    if (turn === maxToolRounds && calls.length) throw new Error('已达到工具轮次上限，未能取得最终答复。请继续核查已生成的资产。');
    if (!calls.length) {
      const violation = detectUnverifiedReceipt(userText, turnText, executedTools);
      if (violation && !nudgedReceipt && turn < maxToolRounds) {
        nudgedReceipt = true;
        inputItems.push({ role: 'assistant', content: turnText });
        inputItems.push({ role: 'user', content: violation.prompt });
        activeRun.streamingText = '';
        emitStreamProgress(sessionId, projectId);
        continue;
      }
      if (violation) {
        unverifiedWarning = `\n\n> ⚠️ **系统后验核查提示**：本轮未检测到 \`${violation.missingTool}\` 实际工具调用，上方提及的回执 ID 未在数据库落盘，请重新发起执行。`;
      }
      finalAnswer = (turnText || finalAnswer) + unverifiedWarning;
      break;
    }

    if (turnText.trim()) {
      finalAnswer = finalAnswer ? `${finalAnswer}\n${turnText}` : turnText;
      inputItems.push({ role: 'assistant', content: turnText });
    }

    for (const c of calls) {
      const normalized = normalizeToolName(c.name);
      inputItems.push({
        type: 'function_call',
        id: c.id || `fc_${randomUUID().slice(0, 8)}`,
        call_id: c.call_id,
        name: c.name,
        arguments: typeof c.arguments === 'string' ? c.arguments : JSON.stringify(c.arguments || {})
      });
      const out = await executeHarnessTool(c.name, c.arguments, projectId, sessionId, signal);
      if (out && !out.error && !out.checkpointPending) executedTools.add(normalized);
      inputItems.push({
        type: 'function_call_output',
        call_id: c.call_id,
        output: JSON.stringify(out ?? { ok: true }).slice(0, 60000)
      });
    }
  }

  return finalAnswer.trim();
}

export async function runAgent(sessionId, text, projectId = 'followup', rawRefs = []) {
  if (active.size) throw Object.assign(new Error('当前任务仍在执行，可以先在右侧检查或修改资产。'), { status: 409 });
  const provider = get('settings', 'provider');
  if (!isProviderConfigured(provider)) throw new Error('请先配置模型连接。');

  const cleanRefs = (Array.isArray(rawRefs) ? rawRefs : [])
    .filter(r => r && typeof r === 'object' && String(r.id || r.assetId || '').trim() && String(r.name || '').trim())
    .slice(0, 12)
    .map(r => ({
      id: String(r.id || r.assetId).trim(),
      assetId: String(r.assetId || r.id).trim(),
      name: String(r.name).trim().slice(0, 160),
      kind: String(r.kind || 'file').trim(),
      ...(r.area ? { area: String(r.area).trim() } : {}),
      ...(r.tag ? { tag: String(r.tag).trim().slice(0, 32) } : {})
    }));
  const trimmedText = String(text || '').trim();
  const modelPromptBase = trimmedText || (cleanRefs.length ? '请读取并结合所引用的工作区内部资产进行分析或汇报。' : '');
  const refPromptBlock = cleanRefs.length
    ? '\n\n【当前消息引用的工作区内部资产（请直接按以下精确 ID 调用对应工具，无需猜测文件名）】\n' +
      cleanRefs.map(r => `- [kind=${r.kind}${r.area ? `, area=${r.area}` : ''}${r.tag ? `, tag=${r.tag}` : ''}, id=${r.assetId || r.id}] ${r.name}`).join('\n')
    : '';
  const modelUserText = modelPromptBase + refPromptBlock;

  active.add(sessionId);
  const controller = new AbortController();
  currentAbort = controller;
  activeRun = { projectId, sessionId, steps: [], thinking: '', streamingText: '' };

  const priorRows = (get('session_history_cache', sessionId)?.items || []).slice(-10);
  addMessage(sessionId, 'user', {
    text: trimmedText,
    ...(cleanRefs.length ? { refs: cleanRefs } : {})
  }, projectId);
  events.emit('change', { kind: 'agent' });

  try {
    const policy = projectPolicy(projectId);
    const modeDirective = policy.autonomyMode === 'guided'
      ? '\n【当前人机协同档位：L4 引导教学自动驾驶模式（面向科研加速与教学）】请主动沿着五大认知锚点（①原始库核查→②实验单元去重与中间表沉淀→③文献检索与显式证据核验→④严谨统计与出版级绘图→⑤双语文稿与交付）执行，并用通俗专业的几句话解释每步临床统计理由，无需等待用户补充提示词即可主动完成必要的数据沉淀与Git版本保存。'
      : policy.autonomyMode === 'manual'
        ? '\n【当前人机协同档位：L0 模块化辅助咨询模式】用户倾向于精准掌控单点能力；请严格仅执行用户明确点名的单个节点（如仅查文献、仅翻译某段、或仅生成R代码），绝不擅自跨库批量改动其他资产。'
        : '\n【当前人机协同档位：L2 锚点协同核验模式】请在关键修改节点配合医生写前核验（Checkpoint），清晰说明数据血缘与修改影响。';

    const fullSystem = systemContext(projectId) + modeDirective + '\n请以 workspace_read 返回的当前项目资产 ID 为准。';

    const answer = provider.wireApi === 'responses'
      ? await runResponsesLoop({
          provider,
          systemPrompt: fullSystem,
          historyMessages: priorRows,
          userText: modelUserText,
          projectId,
          sessionId,
          signal: controller.signal
        })
      : await runChatCompletionsLoop({
          provider,
          systemPrompt: fullSystem,
          historyMessages: priorRows,
          userText: modelUserText,
          projectId,
          sessionId,
          signal: controller.signal
        });
    controller.signal.throwIfAborted();

    const resolvedAnswer = answer || (activeRun.steps.some(s => s.status === 'checkpoint')
      ? '已为您生成关键操作写前核验检查点（Checkpoint），请在上方卡片核对影响范围后点击「批准并执行」或填写纠偏理由。'
      : '模型未返回最终答复。请核对工具执行记录和已生成的资产。');

    put('session_history_cache', sessionId, {
      items: [...priorRows, { role: 'user', content: modelUserText }, { role: 'assistant', content: resolvedAnswer }].slice(-16)
    });

    addMessage(sessionId, 'assistant', {
      text: resolvedAnswer,
      ...(activeRun.thinking ? { thinking: activeRun.thinking.slice(0, 12000) } : {}),
      steps: [...activeRun.steps]
    }, projectId);
  } catch (e) {
    const aborted = controller.signal.aborted || e?.name === 'AbortError';
    const msg = aborted ? '已按您的指令中止当前任务（已沉淀的中间资产与 Git 快照不受影响）。' : redactProviderError(e.message, provider || {});
    addMessage(sessionId, aborted ? 'assistant' : 'error', {
      text: msg,
      ...(activeRun.thinking ? { thinking: activeRun.thinking.slice(0, 8000) } : {}),
      steps: [...activeRun.steps]
    }, projectId);
  } finally {
    if (currentAbort === controller) currentAbort = null;
    active.delete(sessionId);
    activeRun = { projectId: 'followup', sessionId: null, steps: [], thinking: '', streamingText: '' };
    events.emit('agent_stream', { sessionId, projectId, thinking: '', text: '', done: true });
    events.emit('change', { kind: 'agent' });
  }
}

export async function testProvider(target = 'agent') {
  const slotKey = target === 'translation' ? 'translation_provider' : 'provider';
  const s = get('settings', slotKey);
  if (!isProviderConfigured(s)) throw new Error('请先填写模型连接信息。');
  try {
    const request = probeRequest(s); const response = await fetch(request.url, request.options);
    if (!response.ok) { const detail = await response.text(); throw new Error(`模型接口返回 ${response.status}。${response.status === 401 ? '网关要求有效的 API Key，请在本地填写。 ' : ''}${redactProviderError(detail, s).slice(0, 350)}`); }
    const result = await response.json();
    const rawContent = s.wireApi === 'responses'
      ? (result.output_text || (result.output || []).flatMap(item => item.content || []).filter(part => part.type === 'output_text').map(part => part.text).join('\n'))
      : result.choices?.[0]?.message?.content;
    const joinedMsg = Array.isArray(rawContent)
      ? rawContent.map(p => (typeof p === 'string' ? p : p?.text || '')).join('')
      : rawContent;
    const message = typeof joinedMsg === 'string'
      ? (joinedMsg.replace(/<think>[\s\S]*?<\/think>/gi, '').trim() || joinedMsg.trim())
      : joinedMsg;
    if (!message) throw new Error('接口未返回可读文本。请检查协议和模型设置。');
    if (get('settings', slotKey)?.version === s.version) {
      const connectionTest = { ok: true, at: new Date().toISOString() };
      put('settings', slotKey, { ...s, connectionTest });
      recordProfileConnectionTest(s, connectionTest);
    }
    return { ok: true, message };
  } catch (e) {
    const error = redactProviderError(e.message, s);
    if (get('settings', slotKey)?.version === s.version) {
      const connectionTest = { ok: false, at: new Date().toISOString(), error };
      put('settings', slotKey, { ...s, connectionTest });
      recordProfileConnectionTest(s, connectionTest);
    }
    throw new Error(error);
  }
}
