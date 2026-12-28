import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import path from 'node:path';
import Papa from 'papaparse';
import { dataDir, get, put, audit } from './store.mjs';
import { projectOf, owned, projectDataset, sourceDataset, sourceLineage, sourceProtection, sourceOf, safeSummaryRows, shareableSummaryRows, tables, screenTextForSensitiveValues } from './projects.mjs';
import { analyses, analysisSummaryForExport } from './analysis.mjs';
import { exportManuscriptByFormat, exportManuscriptMarkdown } from './documents-suite.mjs';
import { resolveAnalysisDiskDir, resolveProjectFileDiskPath } from './project-fs.mjs';
import { extractFileText } from './checkpoints.mjs';
import { buildXlsxBuffer } from './spreadsheet.mjs';
import { enforceDeliveryFreshness } from './freshness.mjs';

const STRICT_EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const ALLOWED_ATTACHMENT_KINDS = new Set(['table', 'analysis', 'source', 'document', 'file']);

export function validateEmailAddress(raw, label = '邮箱地址') {
  const s = String(raw ?? '');
  if (/[\r\n\0<>]/.test(s) || /\s/.test(s.trim())) {
    throw Object.assign(new Error(`非法${label}：不得包含换行、尖括号或空白字符。`), { status: 400 });
  }
  const clean = s.trim();
  if (!clean || clean.length > 254 || clean.includes(',') || clean.includes(';') || !STRICT_EMAIL_RE.test(clean)) {
    throw Object.assign(new Error(`无效的${label}格式：${clean.slice(0, 60)}`), { status: 400 });
  }
  return clean;
}

function parseValidatedRecipientList(raw, label = '收件人邮箱地址') {
  const str = String(raw ?? '');
  if (!str.trim()) return [];
  if (/[\r\n\0<>]/.test(str)) {
    throw Object.assign(new Error(`非法${label}：不得包含换行或尖括号字符。`), { status: 400 });
  }
  return str.split(/[,;]+/).map(x => x.trim()).filter(Boolean).map(addr => validateEmailAddress(addr, label));
}

const outboxDir = path.join(dataDir, 'outbox');
const blobDir = path.join(dataDir, 'documents');

export function publicMailSettings() {
  const s = get('settings', 'mail') || {};
  return {
    host: s.host || '',
    port: Number(s.port || 465),
    secure: s.secure !== false,
    user: s.user || '',
    fromEmail: s.fromEmail || s.user || '',
    fromName: s.fromName || 'ClinSaber 临床科研工作站',
    hasPassword: Boolean(s.pass),
    configured: Boolean(s.host && s.user && s.pass)
  };
}

export function saveMailSettings(input = {}) {
  const old = get('settings', 'mail') || {};
  const host = String(input.host ?? old.host ?? '').trim();
  const port = Math.min(65535, Math.max(1, Number(input.port ?? old.port ?? 465) || 465));
  const secure = input.secure !== undefined ? Boolean(input.secure) : (old.secure ?? port === 465);
  const user = String(input.user ?? old.user ?? '').trim();
  const pass = input.pass ? String(input.pass) : (old.pass || '');
  const fromEmail = String(input.fromEmail ?? old.fromEmail ?? user).trim();
  if (fromEmail) validateEmailAddress(fromEmail, '发件人邮箱地址');
  const fromName = String(input.fromName ?? old.fromName ?? 'ClinSaber 临床科研工作站').trim().slice(0, 80);
  put('settings', 'mail', { host, port, secure, user, pass, fromEmail, fromName });
  return publicMailSettings();
}

async function protectedDatasetsForMailProject(projectId) {
  const out = [];
  const seen = new Set();
  for (const t of tables(projectId)) {
    if (!t.sourceId) continue;
    try {
      const prot = sourceProtection(t.sourceId);
      if (prot.privacyMode === 'schema_only') {
        const rootId = prot.rootId || sourceLineage(t.sourceId).at(-1)?.id || t.sourceId;
        if (!seen.has(rootId)) {
          seen.add(rootId);
          out.push(await sourceDataset(rootId));
        }
        if (t.sourceId !== rootId && !seen.has(t.sourceId)) {
          seen.add(t.sourceId);
          out.push(await sourceDataset(t.sourceId));
        }
      }
    } catch { /* ignore unreadable source */ }
  }
  return out;
}

async function inspectAttachments(projectId, attachments, { subject = '', bodyText = '' } = {}) {
  projectOf(projectId);
  const warnings = [];
  const projectAnalyses = analyses(projectId);
  const datasets = new Map();
  let protectedDatasetsPromise = null;
  const getProtectedDatasets = () => (protectedDatasetsPromise ||= protectedDatasetsForMailProject(projectId));

  const combinedMailText = [subject, bodyText].filter(Boolean).join('\n');
  if (combinedMailText) {
    const protectedDatasets = await getProtectedDatasets();
    if (protectedDatasets.length > 0) {
      const screenedBody = screenTextForSensitiveValues(combinedMailText, protectedDatasets);
      if (screenedBody.redacted > 0) {
        warnings.push({
          kind: 'mail_body',
          id: 'subject_or_body',
          name: '邮件主题与正文',
          severity: 'high',
          reason: `邮件主题或正文命中受保护队列的原始敏感值（${screenedBody.redacted} 处），默认禁止随邮件直接外发。`
        });
      }
    }
  }

  for (const item of attachments || []) {
    if (!item || !ALLOWED_ATTACHMENT_KINDS.has(item.kind)) {
      throw Object.assign(new Error(`不支持的附件类型：${String(item?.kind ?? 'unknown')}`), { status: 400 });
    }
    if (item.kind === 'table') {
      const ds = datasets.get(item.id) || await projectDataset(projectId, item.id);
      datasets.set(item.id, ds);
      const prot = sourceProtection(ds.sourceId);
      const stage = ds.stage || ds.table?.stage || 'raw';
      const lineage = ds.lineageMeta;
      const columnNames = ds.fields.map(field => field.name);
      const plainRows = ds.rows.map(row => Object.fromEntries(columnNames.map(name => [name, row[name]])));
      const lineageParentIds = [
        ...(lineage?.parentSourceId ? [lineage.parentSourceId] : []),
        ...(Array.isArray(lineage?.parentSourceIds) ? lineage.parentSourceIds : [])
      ].filter(Boolean);
      const hasProtectedRows = lineage?.originArea === 'analysis'
        && (lineageParentIds.length ? lineageParentIds : [null]).some(pid => shareableSummaryRows(plainRows, pid).length < ds.rows.length);
      if (hasProtectedRows || (prot.visibility === 'private' && (stage === 'raw' || prot.privacyMode === 'schema_only'))) {
        warnings.push({
          kind: 'table',
          id: item.id,
          name: ds.table?.name || item.id,
          severity: 'high',
          reason: `数据表「${ds.table?.name || item.id}」属于院内私有原始/受保护队列（共 ${ds.count} 行），外发附件可能泄露逐行患者受保护健康信息（PHI）。建议改发统计派生汇总表（derived）或研究文稿。`
        });
      }
    } else if (item.kind === 'analysis') {
      const a = projectAnalyses.find(analysis => analysis.id === item.id);
      if (a) {
        let flagged = !analysisSummaryForExport(a).includeFigure;
        let hitCount = 0;
        const protectedDatasets = await getProtectedDatasets();
        if (protectedDatasets.length > 0) {
          if (Array.isArray(a.rows) && safeSummaryRows(a.rows).length < a.rows.length) flagged = true;
          const runDir = resolveAnalysisDiskDir(a, projectId);
          const isProtectedSource = Boolean(a.sourceId && (() => { try { return sourceProtection(a.sourceId).privacyMode === 'schema_only'; } catch { return false; } })());
          const attachedTextFiles = isProtectedSource ? ['summary.csv', 'figure.svg'] : ['summary.csv', 'figure.svg', 'analysis.R'];
          for (const fname of attachedTextFiles) {
            const fp = path.join(runDir, fname);
            if (!existsSync(fp)) continue;
            const screened = screenTextForSensitiveValues(readFileSync(fp, 'utf8'), protectedDatasets);
            if (screened.redacted > 0) {
              flagged = true;
              hitCount += screened.redacted;
            }
          }
        }
        if (flagged) {
          warnings.push({
            kind: 'analysis',
            id: a.id,
            name: a.name,
            severity: 'high',
            reason: `统计结果「${a.name}」含受保护队列的敏感字段或原始敏感值${hitCount ? `（命中 ${hitCount} 处）` : ''}。请先重算生成脱敏统计汇总表。`
          });
        }
      }
    } else if (item.kind === 'source') {
      const src = sourceOf(item.id);
      const prot = sourceProtection(src.id);
      if (prot.visibility === 'private' && ((src.stage || 'raw') === 'raw' || prot.privacyMode === 'schema_only')) {
        warnings.push({
          kind: 'source',
          id: item.id,
          name: src.name,
          severity: 'high',
          reason: `数据库「${src.name}」标记为私有原始库或受保护队列，默认禁止随邮件直接外发。`
        });
      }
    } else if (item.kind === 'document') {
      const doc = owned('document', item.id, projectId);
      const protectedDatasets = await getProtectedDatasets();
      if (protectedDatasets.length > 0) {
        const md = exportManuscriptMarkdown(doc.id);
        const screened = screenTextForSensitiveValues(md, protectedDatasets);
        if (screened.redacted > 0) {
          warnings.push({
            kind: 'document',
            id: doc.id,
            name: doc.title,
            severity: 'high',
            reason: `研究文稿「${doc.title}」内容命中受保护队列的原始敏感值（${screened.redacted} 处），默认禁止随邮件直接外发。`
          });
        }
      }
    } else if (item.kind === 'file') {
      const f = owned('document_file', item.id, projectId);
      const sourceProt = f.sourceId ? (() => { try { return sourceProtection(f.sourceId); } catch { return null; } })() : null;
      if (f.privacyMode === 'schema_only' || sourceProt?.privacyMode === 'schema_only') {
        warnings.push({
          kind: 'file',
          id: f.id,
          name: f.title,
          severity: 'high',
          reason: `附件文件「${f.title}」关联受保护（schema_only）数据源，默认禁止随邮件直接外发。`
        });
        continue;
      }
      const protectedDatasets = await getProtectedDatasets();
      if (protectedDatasets.length > 0) {
        let extractedText = '';
        const fp = resolveProjectFileDiskPath(f, projectId);
        const textFormats = new Set(['txt', 'md', 'html', 'htm', 'csv', 'tsv', 'json', 'svg']);
        if (textFormats.has(String(f.format || '').toLowerCase()) && existsSync(fp)) {
          extractedText = readFileSync(fp, 'utf8');
        } else if (existsSync(fp)) {
          try {
            const out = await extractFileText(projectId, f.id);
            extractedText = out?.text || out?.htmlSource || '';
          } catch { /* binary format without extractable text */ }
        }
        if (extractedText) {
          const screened = screenTextForSensitiveValues(extractedText, protectedDatasets);
          if (screened.redacted > 0) {
            warnings.push({
              kind: 'file',
              id: f.id,
              name: f.title,
              severity: 'high',
              reason: `项目附件「${f.title}」命中受保护队列的原始敏感值（${screened.redacted} 处），默认禁止随邮件直接外发。`
            });
          }
        }
      }
    }
  }
  return { privacy: { safe: warnings.length === 0, warnings }, datasets, projectAnalyses };
}

export async function inspectOutboundPrivacy(projectId, attachments = [], opts = {}) {
  return (await inspectAttachments(projectId, attachments, opts)).privacy;
}

async function resolveAttachmentFiles(projectId, specs, { datasets, projectAnalyses, freshnessOverrideReason = '', allowPhiOverride = false }) {
  const resolved = [];

  for (const item of specs) {
    if (item.kind === 'document') {
      const doc = owned('document', item.id, projectId);
      const fmt = item.format || 'docx';
      const { buffer, mime, ext } = await exportManuscriptByFormat(doc.id, fmt, {
        skipFreshnessCheck: true,
        _freshnessOverrideReason: freshnessOverrideReason
      });
      resolved.push({
        filename: `${doc.title.replace(/[\\/:*?"<>|]/g, '_')}.${ext}`,
        mime,
        buffer
      });
    } else if (item.kind === 'file') {
      const f = owned('document_file', item.id, projectId);
      const filePath = resolveProjectFileDiskPath(f, projectId);
      if (!filePath || !existsSync(filePath)) continue;
      resolved.push({
        filename: f.title.replace(/[\\/:*?"<>|]/g, '_'),
        mime: 'application/octet-stream',
        buffer: readFileSync(filePath)
      });
    } else if (item.kind === 'analysis') {
      const a = projectAnalyses.find(x => x.id === item.id);
      if (!a) continue;
      const runDir = resolveAnalysisDiskDir(a, projectId);
      const base = a.name.replace(/[\\/:*?"<>|]/g, '_');
      const isProtectedSource = Boolean(a.sourceId && (() => { try { return sourceProtection(a.sourceId).privacyMode === 'schema_only'; } catch { return false; } })());
      const fileSpecs = isProtectedSource && !allowPhiOverride
        ? [['figure.svg', 'image/svg+xml'], ['figure.png', 'image/png'], ['summary.csv', 'text/csv; charset=utf-8']]
        : [['figure.svg', 'image/svg+xml'], ['figure.png', 'image/png'], ['summary.csv', 'text/csv; charset=utf-8'], ['analysis.R', 'text/plain; charset=utf-8']];
      for (const [fname, mime] of fileSpecs) {
        const fp = path.join(runDir, fname);
        if (existsSync(fp)) {
          resolved.push({ filename: `${base}_${fname}`, mime, buffer: readFileSync(fp) });
        }
      }
    } else if (item.kind === 'table') {
      const ds = datasets.get(item.id);
      const fmt = item.format || 'xlsx';
      const base = (ds.table?.name || 'cohort').replace(/[\\/:*?"<>|]/g, '_');
      if (fmt === 'csv') {
        const colNames = ds.fields.map(f => f.name);
        const csvRows = ds.rows.map(r => Object.fromEntries(colNames.map(k => [k, r[k] ?? ''])));
        resolved.push({
          filename: `${base}.csv`,
          mime: 'text/csv; charset=utf-8',
          buffer: Buffer.from('\ufeff' + Papa.unparse({ fields: colNames, data: csvRows }), 'utf8')
        });
      } else {
        const xlsx = await buildXlsxBuffer(base, ds.fields, ds.rows);
        resolved.push({
          filename: `${base}.xlsx`,
          mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          buffer: xlsx
        });
      }
    }
  }
  return resolved;
}

function encodeMimeWord(str) {
  const s = String(str || '').replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(s)) return s;
  return `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`;
}

function wrapBase64(buf) {
  return buf.toString('base64').replace(/(.{76})/g, '$1\r\n');
}

export function buildRfc822Message({ fromName, fromEmail, to, cc = '', subject, bodyText, attachments = [] }) {
  const boundary = `----=_ClinSaber_Part_${randomUUID().replace(/-/g, '')}`;
  const safeFrom = fromEmail ? `${encodeMimeWord(fromName)} <${fromEmail}>` : 'ClinSaber <noreply@clinsaber.local>';
  const headers = [
    `From: ${safeFrom}`,
    `To: ${String(to).replace(/[\r\n]+/g, '')}`,
    ...(cc ? [`Cc: ${String(cc).replace(/[\r\n]+/g, '')}`] : []),
    `Subject: ${encodeMimeWord(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${randomUUID()}@clinsaber.local>`,
    `MIME-Version: 1.0`,
    `Content-Type: multipart/mixed; boundary="${boundary}"`
  ];

  const parts = [
    `--${boundary}\r\nContent-Type: text/plain; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrapBase64(Buffer.from(String(bodyText || ''), 'utf8'))}`
  ];

  for (const att of attachments) {
    const encodedName = encodeMimeWord(att.filename);
    parts.push(
      `--${boundary}\r\n` +
      `Content-Type: ${att.mime}; name="${encodedName}"\r\n` +
      `Content-Disposition: attachment; filename="${encodedName}"\r\n` +
      `Content-Transfer-Encoding: base64\r\n\r\n` +
      wrapBase64(att.buffer)
    );
  }

  parts.push(`--${boundary}--\r\n`);
  return Buffer.from(headers.join('\r\n') + '\r\n\r\n' + parts.join('\r\n'), 'utf8');
}

function sendViaSmtpSocket(smtpConfig, { fromEmail, recipients, rawMessage }) {
  return new Promise((resolve, reject) => {
    let socket = null;
    let buffer = '';
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket?.destroy(); } catch { }
      if (err) reject(err); else resolve(val);
    };
    const timer = setTimeout(() => finish(new Error('SMTP 连接超时（30秒），请检查邮件服务器地址与端口。')), 30000);

    let waiter = null;
    function onData(chunk) {
      buffer += chunk.toString('utf8');
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (/^\d{3}\s/.test(line) && waiter) {
          const cb = waiter;
          waiter = null;
          cb(Number(line.slice(0, 3)), line);
        }
      }
    }

    function cmd(command, expectedCodes = [250]) {
      return new Promise((resCmd, rejCmd) => {
        waiter = (code, line) => {
          if (expectedCodes.includes(code)) resCmd({ code, line });
          else rejCmd(new Error(`SMTP 响应异常 (${code})：${line}`));
        };
        if (command !== null) socket.write(command + '\r\n');
      });
    }

    async function runSequence() {
      try {
        await cmd(null, [220]);
        await cmd(`EHLO clinsaber.local`, [250]);
        if (!smtpConfig.secure && smtpConfig.port === 587) {
          await cmd('STARTTLS', [220]);
          socket.removeAllListeners('data');
          socket = tls.connect({ socket, servername: smtpConfig.host });
          socket.on('data', onData);
          socket.on('error', e => finish(e));
          await new Promise((r, j) => { socket.once('secureConnect', r); socket.once('error', j); });
          await cmd(`EHLO clinsaber.local`, [250]);
        }
        await cmd('AUTH LOGIN', [334]);
        await cmd(Buffer.from(smtpConfig.user, 'utf8').toString('base64'), [334]);
        await cmd(Buffer.from(smtpConfig.pass, 'utf8').toString('base64'), [235]);
        await cmd(`MAIL FROM:<${fromEmail}>`, [250]);
        for (const rcpt of recipients) {
          await cmd(`RCPT TO:<${rcpt}>`, [250, 251]);
        }
        await cmd('DATA', [354]);
        const dotStuffed = rawMessage.toString('utf8').replace(/(^|\r\n)\./g, '$1..');
        await cmd(dotStuffed + '\r\n.', [250]);
        await cmd('QUIT', [221, 250]).catch(() => { });
        finish(null, { delivered: true });
      } catch (e) {
        finish(e);
      }
    }

    if (smtpConfig.secure) {
      socket = tls.connect({ host: smtpConfig.host, port: smtpConfig.port, servername: smtpConfig.host });
    } else {
      socket = net.connect({ host: smtpConfig.host, port: smtpConfig.port });
    }
    socket.on('data', onData);
    socket.on('error', e => finish(new Error(`无法连接邮件服务器：${e.message}`)));
    void runSequence();
  });
}

export async function dispatchResearchMail(projectId, {
  to,
  cc = '',
  subject,
  bodyText = '',
  attachments = [],
  mode = 'auto',
  allowPhiOverride = false,
  phiOverrideReason = '',
  allowStale = false,
  staleReason = ''
} = {}, actor = 'human') {
  const proj = projectOf(projectId);
  const validatedTo = parseValidatedRecipientList(to, '收件人邮箱地址');
  const validatedCc = parseValidatedRecipientList(cc, '抄送邮箱地址');
  if (!validatedTo.length && mode !== 'eml') throw new Error('请填写收件人邮箱地址。');
  const cleanTo = validatedTo.join(', ');
  const cleanCc = validatedCc.join(', ');
  const cleanSubject = String(subject || `【ClinSaber 研究交付】${proj.name}`).trim();

  const freshnessCheck = await enforceDeliveryFreshness(
    projectId,
    { attachments },
    { allowStale: Boolean(allowStale), staleReason, actor, action: 'station_mail_send' }
  );

  const snapshot = await inspectAttachments(projectId, attachments, { subject: cleanSubject, bodyText });
  const { privacy } = snapshot;
  if (!privacy.safe && !allowPhiOverride) {
    return {
      ok: false,
      blockedByPrivacyGate: true,
      privacy,
      message: privacy.warnings.map(w => w.reason).join(' ')
    };
  }

  let cleanPhiReason = '';
  if (!privacy.safe && allowPhiOverride) {
    cleanPhiReason = String(phiOverrideReason || '').trim().slice(0, 300);
    if (!cleanPhiReason) {
      throw Object.assign(new Error('强制覆盖 PHI 隐私门控必须填写非空审批原因（phiOverrideReason）。'), { status: 400 });
    }
    audit(
      'mail_phi_override',
      `mail:${projectId}`,
      actor,
      `覆盖邮件 PHI 隐私门控：${cleanPhiReason}`,
      null,
      { to: cleanTo, subject: cleanSubject, phiOverrideReason: cleanPhiReason, warnings: privacy.warnings },
      projectId
    );
  }

  const resolvedFiles = await resolveAttachmentFiles(projectId, attachments, {
    ...snapshot,
    freshnessOverrideReason: freshnessCheck.overridden ? freshnessCheck.staleReason : '',
    allowPhiOverride: Boolean(allowPhiOverride)
  });
  const smtp = get('settings', 'mail') || {};
  const smtpReady = Boolean(smtp.host && smtp.user && smtp.pass);
  const senderEmail = smtp.fromEmail || smtp.user || 'researcher@clinsaber.local';
  if (smtp.fromEmail || smtp.user) validateEmailAddress(senderEmail, '发件人邮箱地址');

  const emlBuffer = buildRfc822Message({
    fromName: smtp.fromName || 'ClinSaber 临床科研工作站',
    fromEmail: senderEmail,
    to: cleanTo || 'collaborator@hospital.edu.cn',
    cc: cleanCc,
    subject: cleanSubject,
    bodyText,
    attachments: resolvedFiles
  });

  const mailId = randomUUID();
  mkdirSync(outboxDir, { recursive: true });
  writeFileSync(path.join(outboxDir, `${mailId}.eml`), emlBuffer);

  let deliveryMode = 'eml_package';
  if ((mode === 'smtp' || (mode === 'auto' && smtpReady)) && validatedTo.length) {
    if (!smtpReady) throw new Error('尚未配置站内 SMTP 发信账号；请先在邮件面板填写发件服务器或使用「生成标准 .eml 邮件包」一键唤起本地邮箱发送。');
    const rcpts = [...validatedTo, ...validatedCc];
    await sendViaSmtpSocket(smtp, {
      fromEmail: validateEmailAddress(smtp.fromEmail || smtp.user, '发件人邮箱地址'),
      recipients: rcpts,
      rawMessage: emlBuffer
    });
    deliveryMode = 'smtp_sent';
  }

  const record = put('mail_log', mailId, {
    projectId,
    to: cleanTo,
    cc: cleanCc,
    subject: cleanSubject,
    attachmentNames: resolvedFiles.map(f => f.filename),
    deliveryMode,
    privacyOverride: !privacy.safe && allowPhiOverride,
    ...(cleanPhiReason ? { phiOverrideReason: cleanPhiReason } : {}),
    ...(freshnessCheck.overridden ? { staleOverrideReason: freshnessCheck.staleReason } : {}),
    created: new Date().toISOString()
  }, {
    actor,
    summary: `${deliveryMode === 'smtp_sent' ? '站内直发学术协作邮件' : '打包站内邮件交付包 (.eml)'}：「${cleanSubject}」（含 ${resolvedFiles.length} 个附件）`,
    projectId
  });

  audit('mail', mailId, actor, `邮件交付：${cleanSubject} → ${cleanTo || '本地邮件包'}`, null, { attachments: resolvedFiles.map(f => f.filename), deliveryMode }, projectId);

  return {
    ok: true,
    mailId: record.id,
    deliveryMode,
    attachmentNames: resolvedFiles.map(f => f.filename),
    emlDownloadUrl: `/api/workspace/${projectId}/mail/${mailId}/eml`,
    privacy,
    ...(freshnessCheck.mode === 'warn' && freshnessCheck.warnings?.length ? { freshnessWarnings: freshnessCheck.warnings } : {})
  };
}

export function readOutboxEml(projectId, mailId) {
  projectOf(projectId);
  const log = get('mail_log', mailId);
  if (!log || log.projectId !== projectId) throw Object.assign(new Error('找不到该邮件记录。'), { status: 404 });
  const fp = path.join(outboxDir, `${mailId}.eml`);
  if (!existsSync(fp)) throw Object.assign(new Error('邮件归档文件不存在。'), { status: 404 });
  return { buffer: readFileSync(fp), subject: log.subject || 'clinsaber-mail' };
}
