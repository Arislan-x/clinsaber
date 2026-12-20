export function parseInlineMarks(raw) {
  const text = String(raw ?? '').replace(/<br\s*\/?>/gi, '\n');
  if (!text) return [];
  const lines = text.split('\n');
  const out = [];

  lines.forEach((line, lineIdx) => {
    if (lineIdx > 0) out.push({ type: 'hardBreak' });
    const tokenRegex = /(\*\*([^\n]+?)\*\*|`([^`\n]+)`|\*([^*\n]+)\*)/g;
    let last = 0;
    let m;
    while ((m = tokenRegex.exec(line)) !== null) {
      if (m.index > last) {
        out.push({ type: 'text', text: line.slice(last, m.index) });
      }
      if (m[2] !== undefined) {
        out.push({ type: 'text', text: m[2], marks: [{ type: 'bold' }] });
      } else if (m[3] !== undefined) {
        out.push({ type: 'text', text: m[3], marks: [{ type: 'code' }] });
      } else if (m[4] !== undefined) {
        out.push({ type: 'text', text: m[4], marks: [{ type: 'italic' }] });
      }
      last = m.index + m[0].length;
    }
    if (last < line.length) {
      out.push({ type: 'text', text: line.slice(last) });
    }
  });
  return out;
}

export function isTableSeparatorLine(line) {
  const s = String(line ?? '').trim();
  if (!s.includes('|') && !s.includes('-')) return false;
  const cells = splitMarkdownRow(s);
  return cells.length >= 2 && cells.every(c => /^:?-{2,}:?$/.test(c.trim()));
}

export function splitMarkdownRow(line) {
  let s = String(line ?? '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let buf = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      buf += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(buf.trim());
      buf = '';
    } else {
      buf += s[i];
    }
  }
  cells.push(buf.trim());
  return cells;
}

function paragraphNode(text) {
  const content = parseInlineMarks(text);
  return content.length ? { type: 'paragraph', content } : { type: 'paragraph' };
}

export function markdownToTiptapNodes(markdown) {
  const src = String(markdown ?? '').replace(/\r\n/g, '\n');
  if (!src.trim()) return [{ type: 'paragraph' }];

  const lines = src.split('\n');
  const nodes = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      nodes.push({
        type: 'codeBlock',
        content: codeLines.length ? [{ type: 'text', text: codeLines.join('\n') }] : []
      });
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1].length);
      nodes.push({
        type: 'heading',
        attrs: { level },
        content: parseInlineMarks(headingMatch[2].trim())
      });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      nodes.push({ type: 'horizontalRule' });
      i++;
      continue;
    }

    // GFM Pipe Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparatorLine(lines[i + 1])) {
      const headerCells = splitMarkdownRow(trimmed);
      const colCount = Math.max(1, headerCells.length);
      const tableRows = [
        {
          type: 'tableRow',
          content: Array.from({ length: colCount }, (_, idx) => ({
            type: 'tableHeader',
            content: [paragraphNode(headerCells[idx] ?? '')]
          }))
        }
      ];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (isTableSeparatorLine(lines[i])) {
          i++;
          continue;
        }
        const cells = splitMarkdownRow(lines[i]);
        tableRows.push({
          type: 'tableRow',
          content: Array.from({ length: colCount }, (_, idx) => ({
            type: 'tableCell',
            content: [paragraphNode(cells[idx] ?? '')]
          }))
        });
        i++;
      }
      nodes.push({ type: 'table', content: tableRows });
      continue;
    }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      nodes.push({
        type: 'blockquote',
        content: quoteLines.filter(Boolean).length ? quoteLines.filter(Boolean).map(paragraphNode) : [{ type: 'paragraph' }]
      });
      continue;
    }

    // Bullet list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
        items.push({
          type: 'listItem',
          content: [paragraphNode(lines[i].trim().replace(/^[-*+]\s+/, ''))]
        });
        i++;
      }
      nodes.push({ type: 'bulletList', content: items });
      continue;
    }

    // Ordered list
    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^\d+[.)]\s+/.test(lines[i].trim())) {
        items.push({
          type: 'listItem',
          content: [paragraphNode(lines[i].trim().replace(/^\d+[.)]\s+/, ''))]
        });
        i++;
      }
      nodes.push({ type: 'orderedList', content: items });
      continue;
    }

    // Regular paragraph
    nodes.push(paragraphNode(trimmed));
    i++;
  }

  return nodes.length ? nodes : [{ type: 'paragraph' }];
}

export function markdownToTiptapDoc(markdown) {
  return { type: 'doc', content: markdownToTiptapNodes(markdown) };
}

function plainTextOfNode(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text || '';
  if (node.type === 'hardBreak') return '\n';
  return (node.content || []).map(plainTextOfNode).join('');
}

export function looksLikeRawMarkdownBlock(text) {
  if (!text || typeof text !== 'string') return false;
  const lines = text.split(/\r?\n/);
  if (lines.length >= 2) {
    for (let i = 0; i < lines.length - 1; i++) {
      if (lines[i].includes('|') && isTableSeparatorLine(lines[i + 1])) return true;
    }
    if (lines.some(l => /^#{1,4}\s+\S/.test(l.trim()))) return true;
  }
  return false;
}

export function upgradeLegacyMarkdownDoc(docContent) {
  if (!docContent || !Array.isArray(docContent.content)) return docContent;
  let changed = false;
  const nextContent = [];
  for (const node of docContent.content) {
    if (node.type === 'paragraph' && Array.isArray(node.content) && node.content.every(c => !c.marks?.length)) {
      const raw = plainTextOfNode(node);
      if (looksLikeRawMarkdownBlock(raw)) {
        nextContent.push(...markdownToTiptapNodes(raw));
        changed = true;
        continue;
      }
    }
    nextContent.push(node);
  }
  return changed ? { ...docContent, content: nextContent } : docContent;
}

export function extractTablesFromTiptapDoc(docContent) {
  const upgraded = upgradeLegacyMarkdownDoc(docContent);
  const tables = [];
  for (const node of upgraded?.content || []) {
    if (node.type !== 'table' || !Array.isArray(node.content) || node.content.length < 2) continue;
    const rawRows = node.content.map(tr =>
      (tr.content || []).map(cell => plainTextOfNode(cell).trim())
    );
    const headerRow = rawRows[0] || [];
    const seen = new Set();
    const fields = headerRow.map((h, idx) => {
      let base = (h || `列_${idx + 1}`).replace(/[\r\n]+/g, ' ').trim().slice(0, 110) || `列_${idx + 1}`;
      if (base.toLowerCase() === 'id') base = '原始ID';
      if (base.toLowerCase() === 'order') base = '原始排序';
      let cand = base, n = 2;
      while (seen.has(cand.toLowerCase())) cand = `${base}_${n++}`;
      seen.add(cand.toLowerCase());
      return cand;
    });
    const rows = rawRows.slice(1)
      .filter(r => r.some(cell => cell !== ''))
      .map(r => Object.fromEntries(fields.map((f, idx) => [f, r[idx] === '' || r[idx] === undefined ? null : r[idx]])));
    if (fields.length && rows.length) {
      tables.push({ fields, rows });
    }
  }
  return tables;
}

export function inlineNodeToMarkdown(node) {
  if (!node) return '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'text') {
    let t = node.text || '';
    const marks = (node.marks || []).map(m => m.type);
    if (marks.includes('code')) t = `\`${t}\``;
    if (marks.includes('bold')) t = `**${t}**`;
    if (marks.includes('italic')) t = `*${t}*`;
    return t;
  }
  return (node.content || []).map(inlineNodeToMarkdown).join('');
}

export function tiptapDocToMarkdown(docContent) {
  const normalized = upgradeLegacyMarkdownDoc(docContent);
  const out = [];
  for (const node of normalized?.content || []) {
    if (node.type === 'heading') {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 2));
      out.push(`${'#'.repeat(level)} ${inlineNodeToMarkdown(node).trim()}`);
    } else if (node.type === 'paragraph') {
      out.push(inlineNodeToMarkdown(node));
    } else if (node.type === 'bulletList') {
      const items = (node.content || []).map(li => `- ${inlineNodeToMarkdown(li).replace(/\n+/g, ' ').trim()}`);
      out.push(items.join('\n'));
    } else if (node.type === 'orderedList') {
      const items = (node.content || []).map((li, idx) => `${idx + 1}. ${inlineNodeToMarkdown(li).replace(/\n+/g, ' ').trim()}`);
      out.push(items.join('\n'));
    } else if (node.type === 'blockquote') {
      const lines = (node.content || []).map(p => `> ${inlineNodeToMarkdown(p)}`);
      out.push(lines.join('\n'));
    } else if (node.type === 'codeBlock') {
      out.push('```\n' + plainTextOfNode(node) + '\n```');
    } else if (node.type === 'horizontalRule') {
      out.push('---');
    } else if (node.type === 'table' && Array.isArray(node.content) && node.content.length) {
      const rows = node.content.map(tr =>
        (tr.content || []).map(cell => inlineNodeToMarkdown(cell).replace(/\n+/g, '<br/>').replace(/\|/g, '\\|').trim())
      );
      const colCount = Math.max(1, ...rows.map(r => r.length));
      const pad = r => Array.from({ length: colCount }, (_, i) => r[i] ?? '');
      const header = `| ${pad(rows[0]).join(' | ')} |`;
      const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
      const body = rows.slice(1).map(r => `| ${pad(r).join(' | ')} |`);
      out.push([header, sep, ...body].join('\n'));
    } else {
      out.push(plainTextOfNode(node));
    }
  }
  return out.join('\n\n').trim() + '\n';
}
