import { Fragment, memo, type ReactNode } from 'react';
import { CodeBlock, InlineMarkdown, previewUrls, SourceBlock } from './InlineMarkdown';
import { LinkPreview } from './LinkPreview';

/** A code block opens on three or more backticks or tildes and closes on a bare run at least as long. */
const FENCE = /^(([`~])\2{2,})(.*)$/;
const FENCED = /^\s*(([`~])\2{2,}).*$[\s\S]*?(?:^\s*\1\2*\s*$|(?![\s\S]))/gm;
const HEADING = /^(#{1,6})\s+(\S.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(\S.*)$/;
const QUOTE = /^>(?:\s(.*))?$/;
/** A name under a message, unless more lines make it a list. */
const SIGNED = /^- \S+\s*$/;
const ROW = /^\s*\|.*\|\s*$/;
const UNDER_HEADER = /^(?=.*\|)\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
/** The start of a line that may still become a mark, a list item or a row. */
const BEGUN = /^\s*(?:#{1,6}|[-*+_]{1,3}|>|\d{1,3}[.)]?|[`~]{1,2}|\|.*)\s*$/;

const depth = (line: string) => line.search(/\S/);   // -1: a blank line
const cells = (row: string) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));

/** While a message streams in: the words from here on cannot be told yet, so they wait for the next ones. */
const undecided = (lines: string[], i: number) => {
  const last = lines.length - 1;
  return (i === last && (BEGUN.test(lines[i]) || SIGNED.test(lines[i]))) || (i === last - 1 && /^\s*\|/.test(lines[i]) && /^[\s|:-]*$/.test(lines[last]));
};

/** The lines of the list that begins at `from`, by item and without the item's own indent, and where the list ends. */
function readList(lines: string[], from: number): { items: string[][]; end: number } {
  const [, indent, mark] = ITEM.exec(lines[from])!;
  const items: string[][] = [];
  const first = parseInt(mark, 10);
  let before = first;
  /** A number that does not go on ends the list, so each is drawn as it was said; a list of ones counts by itself. */
  const sibling = (line: string) => {
    const item = depth(line) < indent.length + 2 ? ITEM.exec(line) : null;
    if (!item) return null;
    const number = parseInt(item[2], 10);
    const goesOn = Number.isNaN(first) ? Number.isNaN(number) : number === first + items.length || (number === 1 && before === 1);
    if (goesOn) before = number;
    return goesOn ? item[3] : null;
  };
  let i = from;
  for (let blank = 0; i < lines.length; i++) {
    const next = sibling(lines[i]);
    if (depth(lines[i]) < 0) { blank++; continue; }
    if (next !== null) items.push([next]);
    else if (depth(lines[i]) > indent.length) items.at(-1)!.push(...Array<string>(blank).fill(''), lines[i]);
    else { i -= blank; break; }
    blank = 0;
  }
  return { end: i, items: items.map(([head, ...rest]) => {
    const inner = Math.max(0, depth(rest.find((l) => l) ?? ''));
    return [head, ...rest.map((l) => l.slice(Math.min(inner, Math.max(0, depth(l)))))];
  }) };
}

/** The one reader of markdown blocks. A `page` has paragraphs and large headings; elsewhere text keeps its own line
 *  breaks: in `talk`, and `inside` an item or a quote. */
function blocks(lines: string[], where: 'page' | 'talk' | 'inside', streaming: boolean): ReactNode[] {
  const page = where === 'page';
  const quoted = page ? /^>\s?(.*)$/ : QUOTE;
  const Text = where === 'talk' ? 'span' : Fragment;
  const out: ReactNode[] = [];
  let text: string[] = [];
  let spaced = false;   // a block that brings its own space stands above
  let counted = 0;      // where the last numbered list stopped
  const endText = (below: boolean) => {
    let words = text.join('\n');
    if (spaced) words = words.replace(/^(\s*\n)+/, '').replace(/^\s+$/, '');
    if (below) words = words.replace(/\s+$/, '');
    text = [];
    spaced = below;
    for (const part of page ? words.split(/\n\s*\n/).filter((p) => p.trim()) : words ? [words] : []) {
      const drawn = part.split('\n').map((line, n) => <Fragment key={n}>{n > 0 && '\n'}<InlineMarkdown text={line} /></Fragment>);
      out.push(page ? <p key={out.length} className="whitespace-pre-line">{drawn}</p> : <Text key={out.length}>{drawn}</Text>);
    }
  };

  let i = 0;
  while (i < lines.length && !(streaming && undecided(lines, i))) {
    const line = lines[i];
    const heading = HEADING.exec(line);
    const number = parseInt(ITEM.exec(line)?.[2] ?? '', 10);
    const fence = FENCE.exec(line);
    if (fence) {
      endText(false);
      const lang = fence[3].trim();
      const closes = new RegExp(`^${fence[1]}${fence[2]}*\\s*$`);
      const from = ++i;
      while (i < lines.length && !closes.test(lines[i])) i++;
      const code = lines.slice(from, i++).join('\n');
      const source = /^source(?:$|\/(.*))/i.exec(lang);
      out.push(source ? <SourceBlock key={out.length} body={code} label={source[1]} /> : <CodeBlock key={out.length} code={code} language={lang} />);
    } else if (heading) {
      endText(true);
      // A message is no page of its own: its headings stand below the room's.
      const Tag = `h${Math.min(6, heading[1].length + (page ? 0 : 2))}` as 'h1';
      out.push(<Tag key={out.length}><InlineMarkdown text={heading[2]} /></Tag>);
      i++;
    } else if (RULE.test(line)) {
      endText(true);
      out.push(<hr key={out.length} />);
      i++;
    } else if (ROW.test(line) && UNDER_HEADER.test(lines[i + 1] ?? '')) {
      endText(true);
      const rows: string[][] = [];
      // The row that is still being written waits.
      for (i += 2; i < lines.length - (streaming ? 1 : 0) && ROW.test(lines[i]); i++) rows.push(cells(lines[i]));
      out.push(
        <div key={out.length} className="md-table">
          <table>
            <thead><tr>{cells(line).map((c, n) => <th key={n}><InlineMarkdown text={c} /></th>)}</tr></thead>
            <tbody>{rows.map((r, n) => <tr key={n}>{r.map((c, m) => <td key={m}><InlineMarkdown text={c} /></td>)}</tr>)}</tbody>
          </table>
        </div>);
    } else if (quoted.test(line)) {
      endText(true);
      const quote: string[] = [];
      for (; i < lines.length && quoted.test(lines[i]); i++) quote.push(quoted.exec(lines[i])![1] ?? '');
      out.push(<blockquote key={out.length} className="whitespace-pre-line">{blocks(quote, 'inside', streaming && i === lines.length)}</blockquote>);
    } else if (ITEM.test(line) && (Number.isNaN(number) || number === 1 || number === counted + 1)
      && !(where === 'talk' && SIGNED.test(line) && text.some((l) => l.trim()) && !lines.slice(i + 1).some((l) => l.trim()))) {
      endText(true);
      const { items, end } = readList(lines, i);
      i = end;
      const List = Number.isNaN(number) ? 'ul' : 'ol';
      if (List === 'ol') counted = number + items.length - 1;
      out.push(
        <List key={out.length} start={List === 'ol' ? number : undefined}>
          {items.map((item, n) => <li key={n} className="whitespace-pre-line">{blocks(item, 'inside', streaming && end === lines.length && n === items.length - 1)}</li>)}
        </List>);
    } else {
      text.push(line);
      i++;
    }
  }
  endText(false);
  return out;
}

const read = (content: string, where: 'page' | 'talk', streaming = false) => blocks(content.replace(/\r\n/g, '\n').split('\n'), where, streaming);

/** A document: the canvas and the release notes. */
export const MarkdownPage = ({ content }: { content: string }) => <>{read(content, 'page')}</>;

/** What an agent says, with a card for each address outside its code. */
export const Markdown = memo(({ content, streaming }: { content: string; streaming?: boolean }) => (
  <div className="talk t-talk whitespace-pre-wrap break-words">
    {read(content, 'talk', streaming)}
    {/* A half-written address is another address, so the cards wait for the whole answer. */}
    {!streaming && previewUrls(content.replace(FENCED, '')).map((url) => <LinkPreview key={url} url={url} />)}
  </div>
));
