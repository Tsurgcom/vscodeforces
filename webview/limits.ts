/** Finds the limits a statement states, so they can be shown in one place. */

export type Token = { text: string } | { tex: string };

export interface Limit {
  tex: string;
  /** Variables it bounds, without subscripts. */
  about: string[];
  /** A limit on a sum over all test cases. */
  total: boolean;
}

const RELATION = /\\(?:leqslant|geqslant|leq?|geq?|lt|gt)(?![a-zA-Z])|[<>]/;

/** `a_{i,j}` and `a_1` are both about `a`. Anything but a single variable has no name. */
export function variableOf(tex: string): string | undefined {
  const match = /^\s*(\\?[a-zA-Z]|\\[a-zA-Z]+)\s*(?:_\s*(?:\{(?:[^{}]|\{[^{}]*\})*\}|\\[a-zA-Z]+|[^\s{\\]))?\s*'*\s*$/.exec(tex);
  return match && !/^\\(?:ldots|dots|cdots|min|max|infty)$/.test(match[1]) ? match[1] : undefined;
}

/** Splits at commas that are not inside braces or parentheses. */
function splitList(tex: string): string[] {
  const parts = [''];
  let depth = 0;
  for (const char of tex) {
    if ('{('.includes(char)) depth++;
    else if ('})'.includes(char)) depth--;
    if (char === ',' && depth === 0) parts.push('');
    else parts[parts.length - 1] += char;
  }
  return parts;
}

const WORDS = /\\(?:text(?:tt|bf|it|rm|sf)?|mbox|operatorname\*?|math(?:rm|tt|bf|sf))\s*\{[^{}]*\}/g;
/** Without those in subscripts and in the brackets of `a[i]`. */
const allVariables = (tex: string) => {
  const bare = tex.replace(WORDS, ' ').replace(/\\[a-zA-Z]+|_\s*\{(?:[^{}]|\{[^{}]*\})*\}|_\s*./g, ' ');
  return [...new Set(bare.replace(/([a-zA-Z])(?:\s*\[[^\]]*\])+/g, '$1').match(/[a-zA-Z]/g) ?? [])];
};

function fromFormula(tex: string): Limit | undefined {
  const parts = tex.split(new RegExp(RELATION.source, 'g'));
  if (parts.length < 2) return undefined;
  // In "1 ≤ x ≤ n" the limit is about x. n is only the bound.
  const subjects = parts.length > 2 ? parts.slice(1, -1) : parts;
  const about = subjects.flatMap(part => splitList(part).flatMap(item => variableOf(item) ?? allVariables(item)));
  return about.length ? { tex, about: [...new Set(about)], total: false } : undefined;
}

/** Reads one paragraph. Handles "the sum of n and the sum of m over all test cases do not exceed 10^5". */
function fromParagraph(tokens: Token[]): Limit[] {
  const limits: Limit[] = [];
  let sums: string[] = [];
  let before = '';
  const sentence = tokens.map(token => ('text' in token ? token.text : ' ')).join('');
  const total = /test ?cases?|\btests\b|datasets?/i.test(sentence);
  for (const token of tokens) {
    if ('text' in token) {
      if (/[.;]\s/.test(token.text)) sums = [];
      before = token.text;
      continue;
    }
    if (/\bsums? of (?:all |the |values? of |values )*$/i.test(before)) {
      sums.push(token.tex);
    } else if (sums.length && /^ ?(,|and|,? and) ?$/i.test(before) && !RELATION.test(token.tex)) {
      // "The sum of n and m" is about each of them.
      sums.push(token.tex);
    } else if (sums.length && /\b(exceeds?|at most|(greater|more|larger) than|bounded by)( the value)? $/i.test(before)) {
      limits.push(...sums.map(sum => ({ tex: `\\textstyle\\sum ${sum} \\le ${token.tex}`, about: allVariables(sum), total })));
      sums = [];
    } else if (!/\b(if|when|where|whenever|unless|such that|means that) $/i.test(before)) {
      const limit = fromFormula(token.tex);
      if (limit) limits.push(limit);
    }
    before = '';
  }
  return limits;
}

/** What is known about the variables in a formula, apart from what it says itself. */
export function limitsFor(tex: string, limits: Limit[]): Limit[] {
  const name = variableOf(tex);
  const names = name ? [name] : allVariables(tex);
  const key = (tex: string) => tex.replace(/\s/g, '');
  return limits.filter(limit => limit.about.some(variable => names.includes(variable)) && key(limit.tex) !== key(tex));
}

export function findLimits(paragraphs: Token[][]): Limit[] {
  const seen = new Set<string>();
  return paragraphs.flatMap(fromParagraph).filter(({ tex }) => {
    const key = tex.replace(/\s/g, '');
    return !seen.has(key) && seen.add(key);
  });
}

const SYMBOLS: Record<string, string> = {
  '≤': '\\le ', '≥': '\\ge ', '≠': '\\ne ', '·': '\\cdot ', '×': '\\times ', '…': '\\ldots ', '∞': '\\infty ',
  '−': '-', '–': '-', '\u00a0': ' ', '\u2009': ' ', '\u2002': ' ', '\u2003': ' ',
};

/** Whether the space at a run separates two words or two numbers. */
function touchesWord(node: Node, child: Node, text: string, run: number): boolean {
  const runs = text.match(/[a-zA-Z]+|[^a-zA-Z]/g)!;
  const last = (other: Node | null) => (other && other.nodeName !== 'SUP' && other.nodeName !== 'SUB' ? other.textContent!.slice(-1) : '');
  const first = (other: Node | null) => (other && other.nodeName !== 'SUP' && other.nodeName !== 'SUB' ? other.textContent!.slice(0, 1) : '');
  const outer = node.nodeName === 'I' || node.nodeName === 'SPAN' ? node : child;
  const before = runs[run - 1] ?? (last(child.previousSibling) || last(outer.previousSibling));
  const after = runs[run + 1] ?? (first(child.nextSibling) || first(outer.nextSibling));
  return /[a-zA-Z\d]$/.test(before) && /^[a-zA-Z\d]/.test(after);
}

/**
 * Problems from before 2018 spell formulas in HTML. Turns those into TeX, or
 * returns nothing if there is anything in them that might not survive.
 */
export function htmlToTex(node: Node): string | undefined {
  let tex = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      // Words and lists live on their spaces, which TeX drops. Sums and the like look right without.
      const spaced = child.textContent!.replace(/\s+/g, ' ');
      for (const [i, run] of (spaced.match(/[a-zA-Z]+|[^a-zA-Z]/g) ?? []).entries()) {
        if (/[a-zA-Z]/.test(run)) tex += node.nodeName === 'I' ? run : `\\text{${run}}`;
        else if (run === ' ' && touchesWord(node, child, spaced, i)) tex += '\\ ';
        else if (SYMBOLS[run]) tex += SYMBOLS[run];
        else if (/[\d\s.,;:()[\]+\-*/=<>|!']/.test(run)) tex += run;
        else return undefined;
      }
      continue;
    }
    const inner = htmlToTex(child);
    if (inner === undefined) return undefined;
    if (child.nodeName === 'SUP') tex += `^{${inner}}`;
    else if (child.nodeName === 'SUB') tex += `_{${inner}}`;
    else if (child.nodeName === 'I' || child.nodeName === 'SPAN') tex += inner;
    else return undefined;
  }
  return tex;
}
