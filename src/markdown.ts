import { htmlToTex } from '../webview/limits';
import { forKatex } from '../webview/tex';
import { pictureSource, webAddress } from './address';
import { HtmlNode, parseHtml } from './html';

/** Turns the HTML of a statement into Markdown, for people who read the file of a question as text. */

const BLOCKS = /^(P|DIV|CENTER|UL|OL|LI|TABLE|PRE|H[1-6]|BLOCKQUOTE|HR|DL|DT|DD|SECTION|FIGURE|FIGCAPTION)$/;
const HIDDEN = /^(SCRIPT|STYLE|BUTTON|FORM|INPUT|IFRAME|SVG|MATH|NOSCRIPT)$/;
/** Codeforces wraps formulas in $$$ and displayed formulas in $$$$$$. */
const FORMULAS = /(\${6}[^$][\s\S]*?\${6}|\${3}[^$][\s\S]*?\${3})/;
/** Next to a letter, or to each other, dollars would not count as the ends of a formula. */
const GAP = '\u200b';

/** `flat` is for places that have no room for a block, such as the cell of a table. */
interface Place {
  flat?: boolean;
  code?: boolean;
}

export function toMarkdown(html: string): string {
  const root = parseHtml(html);
  const statement = root.all(node => node.is('problem-statement'))[0] ?? root;
  return `${blocksOf(statement).join('\n\n')}\n`;
}

/** The names of the files that a solution has to read and write, for problems that do not use the standard streams. */
export function filesOf(html: string): { input?: string; output?: string } {
  const root = parseHtml(html);
  const nameOf = (side: string) => {
    const name = root.all(node => node.is(`${side}-file`))[0]?.childNodes.at(-1)?.textContent.trim();
    return name && !/^(standard\s|стандартный\s|std(in|out)$)/i.test(name) ? name : undefined;
  };
  return { input: nameOf('input'), output: nameOf('output') };
}

/** Everything that a browser would load for the pictures of a statement. */
export function picturesOf(html: string): string[] {
  const sources = parseHtml(html).all(({ nodeName }) => nodeName === 'IMG').map(({ attributes: { src, srcset } }) => pictureSource(src, srcset));
  const addresses = sources.flatMap(source => (source && !/^data:/i.test(source) ? (webAddress(source) ?? []) : []));
  return [...new Set(addresses)].filter(address => address.startsWith('https:'));
}

function blocksOf({ childNodes }: HtmlNode): string[] {
  const blocks: string[] = [];
  let run: HtmlNode[] = [];
  const flush = () => {
    blocks.push(...paragraphs(inline(run)));
    run = [];
  };
  for (const child of childNodes) {
    if (child.nodeType === 1 && holdsBlocks(child)) {
      flush();
      blocks.push(...block(child));
    } else run.push(child);
  }
  flush();
  return blocks;
}

const holdsBlocks = (node: HtmlNode): boolean => BLOCKS.test(node.nodeName) || (!HIDDEN.test(node.nodeName) && node.childNodes.some(holdsBlocks));

function block(node: HtmlNode): string[] {
  if (node.is('header') || node.is('diff-notifier')) return [];
  // Below this heading are the user's notes, and not those of the authors.
  if (node.is('section-title')) return heading(2, node).map(text => (text === '## Notes' ? '## Note' : text));
  if (node.is('sample-test')) return samples(node);
  if (node.is('statement-footnote')) return ['---', ...blocksOf(node)];
  switch (node.nodeName) {
    case 'HR':
      return ['---'];
    case 'PRE':
      return node.textContent.trim() ? [fenced(verbatim(node))] : [];
    case 'UL':
    case 'OL':
      return list(node);
    case 'TABLE':
      return table(node);
    case 'BLOCKQUOTE':
      return [prefixed(blocksOf(node).join('\n\n'), '> ')].filter(text => text.trim() !== '>');
    default: {
      const level = /^H([1-6])$/.exec(node.nodeName)?.[1];
      return level ? heading(Math.max(3, Number(level)), node) : blocksOf(node);
    }
  }
}

const prefixed = (text: string, first: string, others = first) =>
  text
    .split('\n')
    .map((line, i) => (i ? others : first) + line)
    .join('\n')
    .replace(/[ \t]+$/gm, '');

function heading(level: number, node: HtmlNode): string[] {
  const text = inline(node.childNodes, { flat: true }).trim();
  return text ? [`${'#'.repeat(level)} ${text}`] : [];
}

function samples(node: HtmlNode): string[] {
  const panes = (side: string) => node.all(pane => pane.is(side)).flatMap(pane => pane.all(({ nodeName }) => nodeName === 'PRE'));
  const outputs = panes('output');
  const pane = (label: string, pre?: HtmlNode) => (pre ? [label, fenced(verbatim(pre))] : []);
  return panes('input').flatMap((input, i) => [...pane('Input', input), ...pane('Output', outputs[i])]);
}

/** What a `pre` shows. Codeforces puts the lines of newer samples into elements of their own. */
function verbatim(pre: HtmlNode): string {
  const textOf = (node: HtmlNode): string => {
    if (node.nodeName === 'BR') return '\n';
    const text = node.text + node.childNodes.map(textOf).join('');
    return /^(DIV|P)$/.test(node.nodeName) ? `${text.replace(/\n$/, '')}\n` : text;
  };
  return textOf(pre).replace(/\r/g, '').replaceAll('\u00a0', ' ').replace(/^\n+|\s+$/g, '');
}

function fenced(text: string): string {
  const fence = '`'.repeat(Math.max(3, longest(text) + 1));
  return `${fence}\n${text}\n${fence}`;
}

const longest = (text: string) => Math.max(0, ...(text.match(/`+/g) ?? []).map(run => run.length));

function list(node: HtmlNode): string[] {
  const start = Number(node.attributes.start ?? 1) || 1;
  const items = node.childNodes.filter(({ nodeName }) => nodeName === 'LI').map((item, i) => {
    const marker = node.nodeName === 'OL' ? `${start + i}. ` : '- ';
    const [first = '', ...rest] = blocksOf(item);
    // A list goes right below its item, and everything else is a paragraph of its own.
    const text = rest.reduce((all, part) => `${all}${/^(- |\d+\. )/.test(part) ? '\n' : '\n\n'}${part}`, first);
    return prefixed(text, marker, ' '.repeat(marker.length));
  });
  const isLoose = items.some(item => item.includes('\n\n'));
  return items.length ? [items.join(isLoose ? '\n\n' : '\n')] : [];
}

function table(node: HtmlNode): string[] {
  const rows = node
    .all(({ nodeName }) => nodeName === 'TR')
    .map(row => row.childNodes.filter(({ nodeName }) => /^T[HD]$/.test(nodeName)).map(cell => inline(cell.childNodes, { flat: true }).trim().replace(/(?<!\\)\|/g, '\\|')));
  const width = Math.max(0, ...rows.map(row => row.length));
  if (!width) return [];
  const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  return [[line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n')];
}

/** Splits what stood between two blocks at its displayed formulas. */
function paragraphs(text: string): string[] {
  return text.split(/\n{2,}/).flatMap(part => {
    if (part.startsWith('$$\n')) return [part];
    const lines = part.replace(/^(\s|\\\n)+|(\s|\\\n)+$/g, '').split('\n').map(line => atStart(line.trim()));
    return lines.some(Boolean) ? [lines.join('\n')] : [];
  });
}

/** Keeps the start of a line from looking like a heading, a list or a quote. */
const atStart = (line: string) =>
  line
    .replace(/^(?=#{1,6}(\s|$)|[-+*](\s|$)|>|=+\s*$|-{2,}\s*$|\[[ xX]\]\s)/, '\\')
    .replace(/^(\d{1,9})(?=[.)](\s|$))/, '$1\\');

/** One thing after another inside a line. Marks such as `**` are added at the end, when it is known what they touch. */
interface Piece {
  text: string;
  mark?: '**' | '*' | '~~';
  tag?: string;
  isFormula?: boolean;
}

function inline(nodes: HtmlNode[], place: Place = {}): string {
  const pieces = nodes.flatMap(node => piecesOf(node, place)).filter(({ text }) => text);
  let result = '';
  pieces.forEach(({ text, mark, tag, isFormula }, i) => {
    if (mark) {
      const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
      if (!inner) return void (result += text && ' ');
      const [previous, next] = [before || result.slice(-1), after || (pieces[i + 1]?.text[0] ?? '')];
      // Beside a letter, Markdown takes no mark that has punctuation on its inner side.
      const isClear = (outer: string, touching: string) => !/[\p{L}\p{N}]/u.test(outer) || /[\p{L}\p{N}]/u.test(touching);
      const works = isClear(previous.slice(-1), inner[0]) && isClear(next[0] ?? '', inner.at(-1)!) && !/[*~]/.test(previous.slice(-1) + (next[0] ?? ''));
      result += before + (works ? mark + inner + mark : `<${tag}>${inner}</${tag}>`) + after;
      return;
    }
    if (isFormula && /[\w$]$/.test(result)) result += GAP;
    else if (pieces[i - 1]?.isFormula && /^\w/.test(text)) result += GAP;
    result += text;
  });
  return result.replace(/ {2,}/g, ' ').replace(/ ?(\n+) ?/g, '$1');
}

function piecesOf(node: HtmlNode, place: Place): Piece[] {
  if (node.nodeType === 3) return textPieces(node.text, place);
  const { nodeName, attributes, childNodes } = node;
  if (HIDDEN.test(nodeName)) return [];
  const inner = (extra: Place = {}) => inline(childNodes, { ...place, ...extra });
  const marked = (mark: Piece['mark'], tag: string): Piece[] => [{ text: inner({ flat: true }), mark, tag }];
  const className = /^tex-font-style-(\w+)$/m.exec((attributes.class ?? '').replace(/\s+/g, '\n'))?.[1];
  if (node.is('tex-span')) {
    const tex = htmlToTex(node as unknown as Node);
    if (tex) return [formula(tex, false, place)];
  }
  if (nodeName === 'BR') return [{ text: place.flat ? ' ' : '\\\n' }];
  if (nodeName === 'IMG') return picture(attributes);
  if (nodeName === 'A') return link(attributes.href, inner({ flat: true }));
  if (/^(B|STRONG)$/.test(nodeName) || className === 'bf') return marked('**', 'b');
  if (/^(I|EM)$/.test(nodeName) || className === 'it') return marked('*', 'i');
  if (/^(S|DEL|STRIKE)$/.test(nodeName) || className === 'striked') return marked('~~', 's');
  if (/^(TT|CODE|KBD|SAMP)$/.test(nodeName) || className === 'tt') return childNodes.flatMap(child => piecesOf(child, { ...place, code: true }));
  if (/^SU[BP]$/.test(nodeName)) {
    const text = inner({ flat: true });
    return text.trim() ? [{ text: `<${nodeName.toLowerCase()}>${text}</${nodeName.toLowerCase()}>` }] : [];
  }
  return childNodes.flatMap(child => piecesOf(child, place));
}

function textPieces(text: string, place: Place): Piece[] {
  return text.split(FORMULAS).flatMap((part): Piece[] => {
    const fence = part.startsWith('$$$$$$') ? 6 : 3;
    if (part.startsWith('$$$') && part.length > fence * 2) return linkedFormula(part.slice(fence, -fence), fence === 6, place);
    const plain = part.replace(/\s+/g, ' ');
    if (!plain) return [];
    return [{ text: place.code ? code(plain) : escaped(plain) }];
  });
}

function code(text: string): string {
  const inner = text.trim();
  if (!inner) return text;
  const fence = '`'.repeat(longest(inner) + 1);
  const space = /^`|`$/.test(inner) ? ' ' : '';
  return text.replace(inner, () => fence + space + inner + space + fence);
}

/** Only escapes what would mean something, because people read this as it is. */
const escaped = (text: string) =>
  text
    .replace(/\\(?=[!-/:-@[-`{-~]|$)/g, '\\\\')
    .replace(/[`$~]/g, '\\$&')
    .replace(/(?<! )\*|\*(?! )/g, '\\*')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/](?=[([:])/g, '\\]')
    .replace(/<(?=[a-z/!?])/gi, '\\<')
    .replace(/&(?=#?\w+;)/g, '&amp;');

/** The preview of VS Code shows no links in formulas, so one around all of it goes outside. */
function linkedFormula(source: string, isDisplayed: boolean, place: Place): Piece[] {
  const [, address, tex] = /^\s*\\href\s*\{([^{}]*)\}\s*\{((?:[^{}]|\{[^{}]*\})*)\}\s*$/.exec(source) ?? [];
  if (address === undefined) return [formula(source.replace(/\\href\s*\{[^{}]*\}/g, ''), isDisplayed, place)];
  const words = /^\s*\\text\s*\{([^{}\\$]*)\}\s*$/.exec(tex)?.[1];
  return link(address.replace(/\\(?=[%#_&~])/g, ''), words === undefined ? formula(tex, false, { flat: true }).text : escaped(words));
}

function formula(source: string, isDisplayed: boolean, { flat }: Place): Piece {
  let tex = forKatex(source)
    // Inside words, a formula has dollars of its own.
    .replace(/(?<!\\)\$([^$]*)\$/g, '\\($1\\)')
    .trim()
    .replace(/\s*\n\s*/g, isDisplayed && !flat ? '\n' : ' ');
  if (!tex) return { text: '' };
  // The last one would escape the dollar.
  if (/(?<!\\)(\\\\)*\\$/.test(tex)) tex += ' {}';
  if (!isDisplayed || flat) {
    // A cell of a table ends at a bar, wherever that is.
    if (flat) tex = tex.replaceAll('\\|', '\\Vert ').replaceAll('|', '\\vert ');
    return { text: `$${isDisplayed ? '\\displaystyle ' : ''}${tex.trim()}$`, isFormula: true };
  }
  return { text: `\n\n$$\n${tex}\n$$\n\n` };
}

function picture({ src, srcset, alt = '' }: Record<string, string>): Piece[] {
  const source = pictureSource(src, srcset);
  const address = source && (/^data:image\//i.test(source) ? source : webAddress(source));
  return address ? [{ text: `![${escaped(alt).replace(/[[\]]/g, '\\$&')}](${target(address)})` }] : [];
}

function link(href: string | undefined, text: string): Piece[] {
  const address = href === undefined ? undefined : webAddress(href);
  if (!text.trim() || !address || !/^(https?|mailto):/.test(address)) return [{ text }];
  const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text)!;
  return [{ text: `${before}[${inner}](${target(address)})${after}` }];
}

const target = (address: string) => (/[()\s<>]/.test(address) ? `<${address.replace(/\s/g, '%20').replace(/</g, '%3C').replace(/>/g, '%3E')}>` : address);

/** Text of others in a heading that we write. */
export const escapeMarkdown = (text: string) => escaped(text.replace(/\s+/g, ' ').trim());
