import { Fragment, memo, type ReactNode } from 'react';

const INLINE_SRC =
  '(`[^`\\n]+`|\\*\\*[^*\\n]+?\\*\\*|~~[^~\\n]+?~~|\\*[^*\\n]+?\\*|\\[[^\\]]+\\]\\((https?:\\/\\/[^\\s)]+)\\))';

function renderInline(text: string, depth = 0): ReactNode[] {
  if (!text || depth > 4) return [text];
  const out: ReactNode[] = [];
  let last = 0;
  let k = 0;
  const re = new RegExp(INLINE_SRC, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith('`')) {
      out.push(<code key={k++} className="iw-md-code">{tok.slice(1, -1)}</code>);
    } else if (tok.startsWith('**')) {
      out.push(<strong key={k++}>{renderInline(tok.slice(2, -2), depth + 1)}</strong>);
    } else if (tok.startsWith('~~')) {
      out.push(<del key={k++}>{renderInline(tok.slice(2, -2), depth + 1)}</del>);
    } else if (tok.startsWith('*')) {
      out.push(<em key={k++}>{renderInline(tok.slice(1, -1), depth + 1)}</em>);
    } else if (tok.startsWith('[') && m[2]) {
      const label = tok.slice(1, tok.indexOf(']('));
      out.push(
        <a key={k++} href={m[2]} target="_blank" rel="noopener noreferrer" className="iw-md-link">
          {label}
        </a>,
      );
    } else {
      out.push(tok);
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const isTableRow = (line: string) => /^\s*\|.+\|\s*$/.test(line);
const isTableSep = (line: string) => /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(line);
const splitTableRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());

export const SimpleMarkdown = memo(function SimpleMarkdown({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0;
  let bk = 0;

  while (i < lines.length) {
    const startI = i;
    const raw = lines[i]!;
    const trimmed = raw.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    const fence = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (fence) {
      const mark = fence[1]![0]!;
      const len = fence[1]!.length;
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length) {
        const cur = lines[i]!.trim();
        if (cur.startsWith(mark.repeat(len)) && cur.replaceAll(mark, '').trim() === '') {
          i += 1;
          break;
        }
        codeLines.push(lines[i]!);
        i += 1;
      }
      blocks.push(
        <pre key={bk++} className="iw-md-pre">
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^(?:[-*_]\s*){3,}$/.test(trimmed)) {
      blocks.push(<hr key={bk++} className="iw-md-hr" />);
      i += 1;
      continue;
    }

    // Heading
    const hMatch = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hMatch) {
      const lvl = hMatch[1]!.length;
      const Tag = `h${Math.min(6, Math.max(1, lvl))}` as 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
      blocks.push(
        <Tag key={bk++} className={`iw-md-h iw-md-h${lvl}`}>
          {renderInline(hMatch[2]!)}
        </Tag>,
      );
      i += 1;
      continue;
    }

    // GFM Table
    if (isTableRow(trimmed) && i + 1 < lines.length && isTableSep(lines[i + 1]!)) {
      const headers = splitTableRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i]!)) {
        rows.push(splitTableRow(lines[i]!));
        i += 1;
      }
      blocks.push(
        <div key={bk++} className="iw-md-table-wrap">
          <table className="iw-md-table">
            <thead>
              <tr>
                {headers.map((h, ci) => (
                  <th key={ci}>{renderInline(h)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri}>
                  {headers.map((_, ci) => (
                    <td key={ci}>{renderInline(r[ci] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const qLines: string[] = [];
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        qLines.push(lines[i]!.trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <blockquote key={bk++} className="iw-md-quote">
          {qLines.map((ql, qi) => (
            <Fragment key={qi}>
              {qi > 0 && <br />}
              {renderInline(ql)}
            </Fragment>
          ))}
        </blockquote>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(raw)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={bk++} className="iw-md-ul">
          {items.map((it, li) => (
            <li key={li}>{renderInline(it)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(raw)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={bk++} className="iw-md-ol">
          {items.map((it, li) => (
            <li key={li}>{renderInline(it)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (always consumes at least 1 line to guarantee termination)
    const pLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i]!;
      const t = cur.trim();
      if (
        pLines.length > 0 &&
        (!t ||
          /^(`{3,}|~{3,})/.test(t) ||
          /^(#{1,6})\s+\S/.test(t) ||
          /^(?:[-*_]\s*){3,}$/.test(t) ||
          t.startsWith('>') ||
          /^\s*[-*•]\s+/.test(cur) ||
          /^\s*\d+\.\s+/.test(cur) ||
          (isTableRow(t) && i + 1 < lines.length && isTableSep(lines[i + 1]!)))
      ) {
        break;
      }
      pLines.push(cur);
      i += 1;
    }
    if (i === startI) i += 1;
    blocks.push(
      <p key={bk++} className="iw-md-p">
        {pLines.map((pl, pi) => (
          <Fragment key={pi}>
            {pi > 0 && <br />}
            {renderInline(pl)}
          </Fragment>
        ))}
      </p>,
    );
  }

  return <div className="iw-md">{blocks}</div>;
});
