import { Fragment, type ReactNode } from 'react';

const LATEX_SYMBOLS: [RegExp, string][] = [
  [/\\times\b/g, '×'],
  [/\\cdot\b/g, '·'],
  [/\\pm\b/g, '±'],
  [/\\leq?\b/g, '≤'],
  [/\\geq?\b/g, '≥'],
  [/\\neq\b/g, '≠'],
  [/\\approx\b/g, '≈'],
  [/\\sim\b/g, '~'],
  [/\\infty\b/g, '∞'],
  [/\\alpha\b/g, 'α'],
  [/\\beta\b/g, 'β'],
  [/\\gamma\b/g, 'γ'],
  [/\\delta\b/g, 'δ'],
  [/\\kappa\b/g, 'κ'],
  [/\\lambda\b/g, 'λ'],
  [/\\mu\b/g, 'μ'],
  [/\\rho\b/g, 'ρ'],
  [/\\sigma\b/g, 'σ'],
  [/\\tau\b/g, 'τ'],
  [/\\chi\b/g, 'χ'],
  [/\\omega\b/g, 'ω'],
  [/\\Delta\b/g, 'Δ']
];

function renderMathInline(expr: string, baseKey: number): ReactNode {
  let normalized = expr.trim();
  for (const [pat, rep] of LATEX_SYMBOLS) {
    normalized = normalized.replace(pat, rep);
  }
  normalized = normalized.replace(/\\text\{([^}]*)\}/g, '$1').replace(/\\,/g, ' ');
  const tokens: ReactNode[] = [];
  const supSubRe = /(\^\{([^}]+)\}|\^([+-]?\d+|[A-Za-z])|_\{([^}]+)\}|_([A-Za-z0-9]+))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let subKey = 0;
  while ((m = supSubRe.exec(normalized)) !== null) {
    if (m.index > last) tokens.push(normalized.slice(last, m.index));
    const supVal = m[2] ?? m[3];
    const subVal = m[4] ?? m[5];
    if (supVal !== undefined) {
      tokens.push(<sup key={subKey++}>{supVal.replace(/^-/, '−')}</sup>);
    } else if (subVal !== undefined) {
      tokens.push(<sub key={subKey++}>{subVal}</sub>);
    }
    last = m.index + m[0].length;
  }
  if (last < normalized.length) tokens.push(normalized.slice(last));
  return <span key={baseKey} className="md-math">{tokens}</span>;
}

const INLINE_TOKEN_RE =
  /(`([^`]+)`|<br\s*\/?>|(?<!\\|\$)\$(?=[A-Za-z\\])([^$\n]+?)(?<!\s)\$(?!\d)|\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|~~(.+?)~~|\*([^*\n]+?)\*)/gi;

function renderInline(text: string, depth = 0): ReactNode[] {
  const parts: ReactNode[] = [];
  const regex = new RegExp(INLINE_TOKEN_RE.source, 'gi');
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = regex.exec(text)) !== null) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    if (m[2] !== undefined) {
      parts.push(<code key={key++} className="md-inline-code">{m[2]}</code>);
    } else if (/^<br\s*\/?>$/i.test(m[1])) {
      parts.push(<br key={key++} />);
    } else if (m[3] !== undefined) {
      parts.push(renderMathInline(m[3], key++));
    } else if (m[4] !== undefined && m[5] !== undefined) {
      parts.push(
        <a key={key++} href={m[5]} target="_blank" rel="noreferrer" className="md-link">
          {depth < 3 ? renderInline(m[4], depth + 1) : m[4]}
        </a>
      );
    } else if (m[6] !== undefined) {
      parts.push(
        <strong key={key++}>
          <em>{depth < 3 ? renderInline(m[6], depth + 1) : m[6]}</em>
        </strong>
      );
    } else if (m[7] !== undefined) {
      parts.push(<strong key={key++}>{depth < 3 ? renderInline(m[7], depth + 1) : m[7]}</strong>);
    } else if (m[8] !== undefined) {
      parts.push(<del key={key++}>{depth < 3 ? renderInline(m[8], depth + 1) : m[8]}</del>);
    } else if (m[9] !== undefined) {
      parts.push(<em key={key++}>{depth < 3 ? renderInline(m[9], depth + 1) : m[9]}</em>);
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

function splitPipeRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  return s.split(/(?<!\\)\|/).map(c => c.replace(/\\\|/g, '|').trim());
}

function isSeparatorRow(line: string): boolean {
  const cells = splitPipeRow(line);
  return cells.length >= 2 && cells.every(c => /^:?-{2,}:?$/.test(c));
}

type StructuredListItem = {
  lead: string;
  continuations: string[];
  subBullets: string[];
};

export default function MarkdownView({ text }: { text: string }) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();
    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push(<pre key={k++} className="md-code-block">{codeLines.join('\n')}</pre>);
      continue;
    }

    if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push(<hr key={k++} className="md-hr" />);
      i++;
      continue;
    }

    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push(
        <blockquote key={k++} className="md-blockquote">
          {quoteLines.map((ql, idx) => (
            <Fragment key={idx}>
              {idx > 0 && <br />}
              {renderInline(ql)}
            </Fragment>
          ))}
        </blockquote>
      );
      continue;
    }

    const hm = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (hm) {
      const level = hm[1].length;
      const Tag = (level === 1 ? 'h2' : level === 2 ? 'h3' : level === 3 ? 'h4' : level === 4 ? 'h5' : 'h6') as
        'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      blocks.push(<Tag key={k++} className={`md-heading md-h${level}`}>{renderInline(hm[2])}</Tag>);
      i++;
      continue;
    }

    if (trimmed.includes('|') && i + 1 < lines.length && isSeparatorRow(lines[i + 1])) {
      const headers = splitPipeRow(trimmed);
      const bodyRows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        if (!isSeparatorRow(lines[i])) bodyRows.push(splitPipeRow(lines[i]));
        i++;
      }
      blocks.push(
        <div key={k++} className="md-table-wrap">
          <table className="md-table">
            <thead>
              <tr>{headers.map((h, idx) => <th key={idx}>{renderInline(h)}</th>)}</tr>
            </thead>
            <tbody>
              {bodyRows.map((r, rIdx) => (
                <tr key={rIdx}>
                  {headers.map((_, cIdx) => <td key={cIdx}>{renderInline(r[cIdx] ?? '')}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (/^[-*+]\s+/.test(trimmed)) {
      const items: StructuredListItem[] = [];
      while (i < lines.length) {
        const curTrim = lines[i].trim();
        if (!curTrim) {
          const nextTrim = lines[i + 1]?.trim() || '';
          if (/^[-*+]\s+/.test(nextTrim)) {
            i++;
            continue;
          }
          break;
        }
        if (/^[-*+]\s+/.test(curTrim) && !/^(?: {2,}|\t)/.test(lines[i])) {
          items.push({ lead: curTrim.replace(/^[-*+]\s+/, ''), continuations: [], subBullets: [] });
          i++;
          while (i < lines.length && /^(?: {2,}|\t)\S/.test(lines[i])) {
            const sub = lines[i].trim();
            if (/^[-*+]\s+/.test(sub)) {
              items[items.length - 1].subBullets.push(sub.replace(/^[-*+]\s+/, ''));
            } else {
              items[items.length - 1].continuations.push(sub);
            }
            i++;
          }
          continue;
        }
        break;
      }
      blocks.push(
        <ul key={k++} className="md-list">
          {items.map((item, idx) => (
            <li key={idx}>
              {renderInline(item.lead)}
              {item.continuations.map((cont, ci) => (
                <div key={ci} className="md-li-cont">{renderInline(cont)}</div>
              ))}
              {item.subBullets.length > 0 && (
                <ul className="md-list md-sublist">
                  {item.subBullets.map((sb, si) => <li key={si}>{renderInline(sb)}</li>)}
                </ul>
              )}
            </li>
          ))}
        </ul>
      );
      continue;
    }

    if (/^\d+[.)]\s+/.test(trimmed)) {
      const items: StructuredListItem[] = [];
      while (i < lines.length) {
        const curTrim = lines[i].trim();
        if (!curTrim) {
          const nextRaw = lines[i + 1] || '';
          const nextTrim = nextRaw.trim();
          if (/^\d+[.)]\s+/.test(nextTrim) || (items.length > 0 && /^(?: {2,}|\t)\S/.test(nextRaw))) {
            i++;
            continue;
          }
          break;
        }
        if (/^\d+[.)]\s+/.test(curTrim) && !/^(?: {2,}|\t)/.test(lines[i])) {
          items.push({ lead: curTrim.replace(/^\d+[.)]\s+/, ''), continuations: [], subBullets: [] });
          i++;
          while (i < lines.length && /^(?: {2,}|\t)\S/.test(lines[i])) {
            const sub = lines[i].trim();
            if (/^[-*+]\s+/.test(sub)) {
              items[items.length - 1].subBullets.push(sub.replace(/^[-*+]\s+/, ''));
            } else {
              items[items.length - 1].continuations.push(sub);
            }
            i++;
          }
          continue;
        }
        break;
      }
      blocks.push(
        <ol key={k++} className="md-list">
          {items.map((item, idx) => (
            <li key={idx}>
              {renderInline(item.lead)}
              {item.continuations.map((cont, ci) => (
                <div key={ci} className="md-li-cont">{renderInline(cont)}</div>
              ))}
              {item.subBullets.length > 0 && (
                <ul className="md-list md-sublist">
                  {item.subBullets.map((sb, si) => <li key={si}>{renderInline(sb)}</li>)}
                </ul>
              )}
            </li>
          ))}
        </ol>
      );
      continue;
    }

    const paraLines: string[] = [raw];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !lines[i].trim().startsWith('>') &&
      !/^(?:-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim()) &&
      !/^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+)/.test(lines[i].trim()) &&
      !(lines[i].includes('|') && i + 1 < lines.length && isSeparatorRow(lines[i + 1]))
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={k++} className="md-para">
        {paraLines.map((pl, idx) => (
          <Fragment key={idx}>
            {idx > 0 && <br />}
            {renderInline(pl)}
          </Fragment>
        ))}
      </p>
    );
  }

  return <div className="md-content">{blocks}</div>;
}
