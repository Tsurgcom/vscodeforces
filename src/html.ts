/**
 * Reads the HTML of a statement where there is no browser to do it. A browser has written
 * that HTML, so it is always in good order. Nodes have just what `htmlToTex` asks of a real one.
 */
export class HtmlNode {
  readonly childNodes: HtmlNode[] = [];
  parent?: HtmlNode;
  readonly nodeType: 1 | 3;

  constructor(
    /** In capitals, as in a browser. */
    readonly nodeName: string,
    readonly attributes: Record<string, string> = {},
    readonly text = '',
  ) {
    this.nodeType = nodeName === '#text' ? 3 : 1;
  }

  get textContent(): string {
    return this.text + this.childNodes.map(child => child.textContent).join('');
  }

  get previousSibling() {
    return this.sibling(-1);
  }

  get nextSibling() {
    return this.sibling(1);
  }

  private sibling(step: number): HtmlNode | null {
    const all = this.parent?.childNodes ?? [];
    return all[all.indexOf(this) + step] ?? null;
  }

  is(name: string) {
    return this.attributes.class?.split(/\s+/).includes(name) ?? false;
  }

  /** The elements inside that fit, from top to bottom. */
  all(fits: (node: HtmlNode) => boolean): HtmlNode[] {
    return this.childNodes.flatMap(child => (child.nodeType === 3 ? [] : [...(fits(child) ? [child] : []), ...child.all(fits)]));
  }

  append(child: HtmlNode) {
    child.parent = this;
    this.childNodes.push(child);
  }
}

const EMPTY = /^(area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/;
const PART = /<!--[\s\S]*?-->|<!\w[^>]*>|<\/([a-z][\w:-]*)[^>]*>|<([a-z][\w:-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
const ATTRIBUTE = /([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g;

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', times: '×', le: '≤', ge: '≥', ne: '≠', ndash: '–', mdash: '—', hellip: '…', minus: '−', middot: '·' };
const decoded = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, decimal, hex, name) => {
    if (name) return NAMED[name] ?? all;
    const code = decimal ? Number(decimal) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

export function parseHtml(html: string): HtmlNode {
  const root = new HtmlNode('#ROOT');
  let open = root;
  let position = 0;
  const addText = (end: number) => {
    if (end > position) open.append(new HtmlNode('#text', {}, decoded(html.slice(position, end))));
  };
  PART.lastIndex = 0;
  for (let part = PART.exec(html); part; part = PART.exec(html)) {
    const [all, closed, opened, rest] = part;
    addText(part.index);
    position = part.index + all.length;
    if (closed) {
      let node: HtmlNode | undefined = open;
      while (node && node.nodeName !== closed.toUpperCase()) node = node.parent;
      if (node?.parent) open = node.parent;
    } else if (opened) {
      const attributes = [...rest.matchAll(ATTRIBUTE)].map(([, name, ...values]) => [name.toLowerCase(), decoded(values.find(value => value !== undefined) ?? '')]);
      const node = new HtmlNode(opened.toUpperCase(), Object.fromEntries(attributes));
      open.append(node);
      if (/^(script|style)$/i.test(opened)) {
        const end = html.slice(position).search(new RegExp(`</${opened}`, 'i'));
        PART.lastIndex = position = end < 0 ? html.length : position + end;
      }
      if (!EMPTY.test(opened.toLowerCase()) && !rest.endsWith('/')) open = node;
    }
  }
  addText(html.length);
  return root;
}
