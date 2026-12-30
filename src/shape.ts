/**
 * Reads the shape of a problem's input out of its statement: which numbers stand on which line, and their limits.
 * Every sentence about the input has to be understood and every sample has to fit, or there is no shape at all.
 */

/** A number, or the name of another variable. */
export type Bound = number | string;

export interface Variable {
  name: string;
  low: number;
  high: Bound;
}

export type Step =
  /** Numbers on one line. */
  | { kind: 'line'; variables: Variable[] }
  /** As many numbers as another variable says, on one line. */
  | (Variable & { kind: 'array'; count: string })
  /** `letters` as in the brackets of a regular expression, and limits for the length. */
  | (Variable & { kind: 'text'; letters: string })
  /** The steps again and again, as often as a variable says. */
  | { kind: 'repeat'; count: string; steps: Step[]; tests: boolean };

export interface Shape {
  steps: Step[];
  /** What else the statement asks of the input, in its words. */
  rules: string[];
}

const ENTITIES: Record<string, string> = { nbsp: ' ', lt: '<', gt: '>', amp: '&', quot: '"', le: '≤', ge: '≥', ne: '≠', mdash: '—', ndash: '—', hellip: '...', times: '*', middot: '*', minus: '-', thinsp: ' ' };
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'];

/** Words that say nothing but where something stands. A sentence with any other word may hold a rule. */
const PLAIN = new Set(
  `the a an of in on to and or with it is are be there which that following follow follows followed next then first second third fourth fifth sixth only single one two three four five six seven
  line lines input test tests case cases data set sets multiple several number numbers integer integers positive non-negative nonnegative natural space-separated separated by spaces space
  each every contain contains containing provided consist consists consisting given give gives describe describes described description descriptions format sequence array arrays string strings lowercase uppercase
  english latin letters letter characters character binary length exactly either query queries i-th j-th respectively per also as itself`.split(/\s+/),
);
const SUMS = new Set("it is also guaranteed that the total sum sums of all values value over across for test tests case cases in a input data sets set does do both not exceed exceeds doesn't don't and more than at most won't will".split(' '));

/** Rules that are often only mentioned in passing. */
const RULES =
  /\b(permutations?|distinct|different|unique|pairwise|no two|trees?|graphs?|edges?|vertex|vertices|roots?|rooted|cycles?|connected|connects?|roads?|primes?|coprime|palindrom\w*|sorted|(?:non-?)?(?:in|de)creasing|ascending|descending|strictly|even|odd|divisible|divisors?|multiples? of|powers? of|grids?|matrix|matrices|cells?|balanced|regular|valid|correct|bracket|parenthes[ei]s|leading|non-?empty|non-?zero|intersect\w*|disjoint|overlap\w*|segments?|intervals?|guaranteed|must|satisf\w*|at least|less|greater|larger|smaller|exists?|such that|always|both|neither|adjacent|consecutive)\b/i;
/** The same for the story above, which uses many of those words for other things. */
const STORY_RULES =
  /\b(?:given|have|has|had|is|are|with|gives?|gave|got|received?|consider|consists? of)\b[^.]{0,60}?\b(?:permutations?|distinct|different|unique|pairwise|trees?|graphs?|primes?|coprime|palindrom\w*|sorted|(?:non-?)?(?:in|de)creasing|ascending|descending|even|odd|power of|matrix|regular|valid|correct|bracket)\b/i;
/** `An array is called good if its numbers are distinct.` */
const DEFINITION = /\b(?:(?:is|are) called|for example)\b/i;

interface Limit {
  name: string;
  low?: number;
  high?: Bound;
  /** About the length of a string. */
  ofLength: boolean;
}
type Formula =
  | { kind: 'limits'; limits: Limit[] }
  | { kind: 'names'; names: string[]; indexed: boolean }
  | { kind: 'list'; name: string; count: string }
  | { kind: 'value'; value: number }
  | undefined;

/** One name for `n`, `l_1` and `a_i` alike that every language takes. */
function nameOf(tex: string): { name: string; indexed: boolean } | undefined {
  const match = /^([a-zA-Z])(?:_(?:(\d)|\{(\d)\}|([a-z])|\{([a-z])\}))?$/.exec(tex);
  return match ? { name: match[1] + (match[2] ?? match[3] ?? ''), indexed: Boolean(match[4] ?? match[5]) } : undefined;
}

/** `2*10^5`, `10^{18}`, `2^{30}-1`, `5000`. */
function valueOf(tex: string): number | undefined {
  const match = /^(-?)(?:(\d+)\*)?(\d+)(?:\^(?:(\d)|\{(\d+)\}))?([+-]\d+)?$/.exec(tex);
  if (!match) return undefined;
  const [, sign, factor = '1', base, short, long, rest = '0'] = match;
  return (sign ? -1 : 1) * Number(factor) * Number(base) ** Number(short ?? long ?? 1) + Number(rest);
}

const simplify = (tex: string) =>
  tex
    .replace(/\\(?:mathrm|mathtt|text|texttt|mathit)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\(?:leqslant|leq|le)(?![a-zA-Z])|≤/g, '<=')
    .replace(/\\(?:geqslant|geq|ge)(?![a-zA-Z])|≥/g, '>=')
    .replace(/\\(?:neq|ne)(?![a-zA-Z])|≠/g, '!=')
    .replace(/\\lt(?![a-zA-Z])/g, '<')
    .replace(/\\gt(?![a-zA-Z])/g, '>')
    .replace(/\\(?:cdot|times)(?![a-zA-Z])|[·×]/g, '*')
    .replace(/\\(?:ldots|dots|cdots|dotsc)(?![a-zA-Z])|…/g, '...')
    .replace(/[−–]/g, '-')
    .replace(/\\(?:left|right)(?![a-zA-Z])|\\[,;:!]|~|\s/g, '');

/** Reads `1<=k<=n<=9` and `1<=n<=9,1<=m,q<=9`. Nothing if a part of it is no limit of this kind. */
function limitsIn(tex: string): Limit[] | undefined {
  const signs = tex.match(/<=?/g);
  if (!signs || /[!>\\]/.test(tex)) return undefined;
  const chains: { terms: string[][]; signs: string[] }[] = [{ terms: [], signs: [] }];
  const terms = tex.split(/<=?/).map(term => term.split(','));
  for (const [i, items] of terms.entries()) {
    const chain = chains.at(-1)!;
    if (i) chain.signs.push(signs[i - 1]);
    // One chain ends and another one begins between the commas.
    const isBreak = i > 0 && i < terms.length - 1 && items.some(item => valueOf(item) !== undefined);
    if (isBreak && items.length !== 2) return undefined;
    chain.terms.push(isBreak ? [items[0]] : items);
    if (isBreak) chains.push({ terms: [[items[1]]], signs: [] });
  }
  const limits: Limit[] = [];
  for (const { terms, signs } of chains) {
    if (terms.length < 2 || terms.at(-1)!.length > 1) return undefined;
    const low = terms[0].length === 1 ? valueOf(terms[0][0]) : undefined;
    const end = valueOf(terms.at(-1)![0]);
    const seen = new Set<string>();
    for (let i = low === undefined ? 0 : 1; i < terms.length - (end === undefined ? 0 : 1); i++) {
      for (const item of terms[i]) {
        const ofLength = /^\|[a-zA-Z]\|$/.test(item);
        const name = ofLength ? item[1] : nameOf(item)?.name;
        if (!name || seen.has(name)) return undefined;
        seen.add(name);
        let high: Bound | undefined;
        if (i === terms.length - 2 && end !== undefined) high = signs[i] === '<' ? end - 1 : end;
        else if (i < terms.length - 1) {
          high = signs[i] === '<=' && terms[i + 1].length === 1 ? nameOf(terms[i + 1][0])?.name : undefined;
          if (high === undefined) return undefined;
        }
        const strict = signs.slice(0, i).filter(sign => sign === '<').length;
        limits.push({ name, ofLength, ...(low !== undefined && { low: low + strict }), ...(high !== undefined && { high }) });
      }
    }
  }
  return limits;
}

function read(formula: string): Formula {
  const tex = simplify(formula).replace(/^[([](.*)[)\]]$/, (all, inner: string) => (/[()[\]]/.test(inner) ? all : inner));
  if (/[<>=]/.test(tex)) {
    const parts = tex.split(';').map(limitsIn);
    return parts.every(part => part) ? { kind: 'limits', limits: parts.flat() as Limit[] } : undefined;
  }
  const value = valueOf(tex);
  if (value !== undefined) return { kind: 'value', value };
  const list = /^([a-zA-Z])_\{?1\}?,(?:\1_\{?2\}?,)?(?:\1_\{?3\}?,)?\.\.\.,\1_\{?([a-zA-Z])\}?$/.exec(tex);
  if (list) return { kind: 'list', name: list[1], count: list[2] };
  const names = tex.split(',').map(nameOf);
  return names.every(name => name) ? { kind: 'names', names: names.map(name => name!.name), indexed: names.some(name => name!.indexed) } : undefined;
}

/** The text of a page by paragraph, with `$$$formulas$$$`. Older pages have those as HTML. */
function paragraphs(html: string): string[] {
  const power = (inner: string) => inner.replace(/<sup[^>]*>(.*?)<\/sup>/g, '^{$1}').replace(/<sub[^>]*>(.*?)<\/sub>/g, '_{$1}').replace(/<[^>]+>/g, '');
  return html
    .replace(/<span class="tex-span">([^]*?)<\/span>/g, (_, inner: string) => ['', power(inner), ''].join('$$$'))
    .replace(/<\/p>|<br\s*\/?>|<\/div>|<\/li>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(?:#(\d+)|#x([\da-f]+)|(\w+));/gi, (all, decimal, hex, name) =>
      decimal || hex ? String.fromCodePoint(decimal ? Number(decimal) : parseInt(hex, 16)) : (ENTITIES[name] ?? all),
    )
    .split('\n')
    .map(text => text.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/** Finds the shape, or nothing if anything about it is in doubt. */
export function findShape(html: string, samples: string[]): Shape | undefined {
  const [, story, section] = /^([^]*?)<div class="input-specification">([^]*?)(?:<div class="(?:output-specification|interaction|sample-tests?)"|$)/.exec(html) ?? [];
  if (!section || !samples.length || /<(?:li|img|table|pre)\b/.test(section)) return undefined;
  const formulas: Formula[] = [];
  const sources: string[] = [];
  const mask = (text: string) => text.replace(/\$\$\$([^]*?)\$\$\$/g, (_, tex: string) => (sources.push(tex), `§${formulas.push(read(tex)) - 1}§`));
  const unmask = (text: string) =>
    text.replace(/§(\d+)§/g, (_, i) => simplify(sources[i]).replace(/([<>!]?=|[<>])/g, ' $1 ').replace(/,(?=\S)/g, ', ').replace(/_\{([^{}]*)\}/g, '_$1')).trim();
  const sentences = (html: string) => paragraphs(html).flatMap(paragraph => mask(paragraph).split(/(?<=[.!?])\s+(?=[A-Z§(])/));

  const reader = new Reader(formulas);
  const rules: string[] = [];
  for (const sentence of sentences(section.replace(/<div class="section-title">[^<]*<\/div>/, ''))) {
    const found = reader.take(sentence.toLowerCase().replace(/[.:]$/, '').trim());
    if (found === 'lost') return undefined;
    if (found === 'rule') rules.push(unmask(sentence));
  }
  const steps = reader.finish();
  if (!steps || samples.some(sample => misfit(steps, sample, true))) return undefined;
  if (!rules.length) rules.push(...sentences(story).filter(sentence => STORY_RULES.test(sentence) && !DEFINITION.test(sentence)).slice(0, 1).map(unmask));
  if (!rules.length) rules.push(...habits(steps, samples));
  return { steps, rules };
}

type Repeat = Extract<Step, { kind: 'repeat' }>;

class Reader {
  private readonly steps: Step[] = [];
  /** The test cases, once their description begins. */
  private tests?: Repeat;
  /** Lines that were announced with their number, and are described in the next sentence. */
  private pending?: string;
  private readonly limits: Limit[] = [];
  private readonly names = new Set<string>();

  constructor(private readonly formulas: Formula[]) {}

  /** Whether a sentence is understood, holds a rule for the input, or may say something else about its lines. */
  take(sentence: string): 'fine' | 'rule' | 'lost' {
    if (/^in hacks\b/.test(sentence)) return 'fine';
    const words = (text: string) => text.replace(/§\d+§(?:-th)?|["'“”„‘’`]\S["'“”„‘’`]|[(),;.:]/g, ' ').split(/\s+/).filter(Boolean);
    const ids = (text: string) => [...text.matchAll(/§(\d+)§/g)].map(match => Number(match[1]));
    if (/\bsums?\b/.test(sentence)) {
      const isTotal = words(sentence).every(word => SUMS.has(word)) && ids(sentence).every(id => this.isRoomy(this.formulas[id]));
      return isTotal ? 'fine' : 'rule';
    }
    if (/^(?:it is (?:also )?|it's )?guaranteed\b/.test(sentence)) return 'rule';

    // What comes after a dash or `where` only tells what the numbers mean, except for limits and rules.
    const [main] = /^[^]*?(?=\s*[—–]\s|\s-+\s|,? where\b|,? denoting\b|$)/.exec(sentence)!;
    const meaning = sentence.slice(main.length);
    let isRule = RULES.test(meaning) || RULES.test(main) || ids(meaning).some(id => !this.formulas[id]);
    let text = main;
    for (const id of ids(sentence)) {
      const formula = this.formulas[id];
      if (formula?.kind === 'limits') this.limits.push(...formula.limits);
      if (formula && formula.kind !== 'limits') continue;
      if (!formula) isRule = true;
      // An unknown formula in brackets is a rule. Anywhere else it may be something on the line.
      if (!formula && text.includes(`§${id}§`) && !new RegExp(`\\([^()]*§${id}§[^()]*\\)`).test(text)) return 'lost';
      text = text.replace(`§${id}§`, ' ');
    }
    text = text.replace(/\((?:[\s,;.]|and\b)*\)/g, ' ').replace(/§\d+§-th/g, 'i-th');
    if (words(text).some(word => !PLAIN.has(word) && !RULES.test(word))) return 'lost';
    if (!this.build(text, ids(text).map(id => this.formulas[id]!), ids(text))) return 'lost';
    return isRule ? 'rule' : 'fine';
  }

  /** Small tests never come near it. */
  private isRoomy(formula: Formula) {
    return formula?.kind === 'names' || (formula?.kind === 'value' && formula.value >= 100);
  }

  private build(text: string, about: NonNullable<Formula>[], ids: number[]): boolean {
    const isTests = /\b(?:cases?|tests?|data ?sets?)\b/.test(text);
    const isKnown = about.every(formula => formula.kind === 'names' && formula.names.every(name => this.names.has(name)));
    const repeated = /§(\d+)§ (?:following |next )?lines\b/.exec(text);
    // `Each test case consists of two lines.`, after which `the first line` is one of those.
    const isOutline = isKnown && /\beach (?:test )?case (?:consists of|is given (?:in|on)|is described by|contains) \S+ lines?$/.test(text);
    if (!this.tests && this.steps.length && isTests && (!isKnown || repeated || isOutline)) {
      const [first, ...others] = this.steps;
      if (others.length || first.kind !== 'line' || first.variables.length !== 1) return false;
      this.tests = { kind: 'repeat', count: first.variables[0].name, steps: [], tests: true };
      this.steps.push(this.tests);
    }
    // `Each test consists of several test cases.`, `Then t test cases follow.`
    if (isKnown && !repeated) return isTests || /\blines?\b/.test(text);

    const into = this.tests?.steps ?? this.steps;
    let count = this.pending;
    let described = about;
    if (repeated) {
      const at = ids.indexOf(Number(repeated[1]));
      const formula = about[at];
      // Only `the next q lines contain two integers l and r`. Rows of numbers are something else.
      if (count || at || formula.kind !== 'names' || formula.names.length !== 1 || !this.names.has(formula.names[0])) return false;
      count = formula.names[0];
      described = about.slice(1);
      if (!described.length) {
        this.pending = count;
        return true;
      }
    } else if (count && !/\b(?:each|i-th|j-th)\b/.test(text)) return false;
    this.pending = undefined;
    const step = this.line(text, described, count !== undefined);
    if (!step) return false;
    into.push(count ? { kind: 'repeat', count, steps: [step], tests: false } : step);
    return true;
  }

  private add(name: string) {
    // The generators have loops with these names.
    if (this.names.has(name) || name === 'i' || name === 'j') return false;
    this.names.add(name);
    return true;
  }

  private line(text: string, about: NonNullable<Formula>[], isRepeated: boolean): Step | undefined {
    const open = { low: NaN, high: NaN };
    const single = (formula?: Formula) => (formula?.kind === 'names' && formula.names.length === 1 ? formula.names[0] : undefined);
    const [first, second] = about;
    if (/\bstring\b/.test(text)) {
      const name = single(first);
      const digits = about.flatMap(formula => (formula.kind === 'value' ? formula.value : []));
      const length = single(second);
      if (isRepeated || !name || first.kind !== 'names' || first.indexed || !this.add(name)) return undefined;
      if (about.length - digits.length > 2 || (length && (!/\bof length (?:exactly )?§/.test(text) || !this.names.has(length)))) return undefined;
      const letters = digits.join('') === '01' ? '01' : digits.length ? undefined : lettersIn(text);
      return letters ? { kind: 'text', name, letters, low: 1, high: length ?? NaN } : undefined;
    }
    const last = about.at(-1);
    if (last?.kind === 'list' || (!isRepeated && about.length === 2 && last?.kind === 'names' && last.indexed)) {
      const name = last.kind === 'list' ? last.name : single(last);
      const count = about.length === 2 ? single(first) : last.kind === 'list' ? last.count : undefined;
      if (isRepeated || about.length > 2 || !name || !count || !this.names.has(count) || (last.kind === 'list' && last.count !== count)) return undefined;
      return this.add(name) ? { kind: 'array', name, count, ...open } : undefined;
    }
    const names = about.flatMap(formula => (formula.kind === 'names' && (isRepeated || !formula.indexed) ? formula.names : ['']));
    if (!names.length || !names.every(name => name && this.add(name))) return undefined;
    const said = NUMBER_WORDS.findIndex(word => new RegExp(`\\b${word} (?:\\S+ )?(?:integers|numbers)`).test(text));
    return said > 0 && said !== names.length ? undefined : { kind: 'line', variables: names.map(name => ({ name, ...open })) };
  }

  /** Puts the limits in. Everything needs one on both sides. */
  finish(): Step[] | undefined {
    if (this.pending || !this.steps.length || (this.tests && !this.tests.steps.length)) return undefined;
    const flat = (steps: Step[]): Variable[] => steps.flatMap(step => (step.kind === 'repeat' ? flat(step.steps) : step.kind === 'line' ? step.variables : [step]));
    const all = flat(this.steps);
    const texts = new Set<Variable>(all.filter(variable => 'letters' in variable));
    for (const variable of all) {
      if (texts.has(variable) && typeof variable.high === 'string') continue;
      const own = this.limits.filter(({ name, ofLength }) => name === variable.name && ofLength === texts.has(variable));
      const highs = [...new Set(own.flatMap(({ high }) => high ?? []))];
      const others = highs.filter(high => typeof high === 'string');
      const numbers = highs.filter(high => typeof high === 'number');
      const lows = own.flatMap(({ low }) => low ?? []);
      // Of two limits at once, small numbers must never reach the second.
      if (!lows.length || !highs.length || others.length > 1 || (others.length && numbers.some(number => number < 100))) return undefined;
      variable.low = Math.max(...lows);
      variable.high = others[0] ?? Math.min(...numbers);
    }
    // `2 <= k <= n` makes 1 too small for n.
    for (let rounds = 0; rounds < all.length; rounds++) {
      for (const { low, high } of all) {
        if (typeof high !== 'string') continue;
        const above = all.find(({ name }) => name === high);
        if (!above || texts.has(above) || 'kind' in above) return undefined;
        above.low = Math.max(above.low, low);
      }
    }
    return all.some(({ low, high }) => typeof high === 'number' && high < low) ? undefined : this.steps;
  }
}

function lettersIn(text: string): string | undefined {
  if (/\blowercase (?:english|latin) letters\b/.test(text)) return 'a-z';
  if (/\buppercase (?:english|latin) letters\b/.test(text)) return 'A-Z';
  return /\bbinary\b/.test(text) ? '01' : undefined;
}

/** What all samples have in common, although the statement does not say so as far as we can tell. */
function habits(steps: Step[], samples: string[]): string[] {
  const arrays: { values: number[]; isIndex: boolean }[] = [];
  for (const sample of samples) misfit(steps, sample, true, ({ high, count }, values) => values.length > 3 && arrays.push({ values, isIndex: high === count }));
  if (arrays.some(({ isIndex }) => isIndex) && arrays.every(({ values, isIndex }) => !isIndex || new Set(values).size === values.length)) return ['No number comes twice in the samples.'];
  if (arrays.length > 1 && arrays.every(({ values }) => values.every((value, i) => !i || value >= values[i - 1]))) return ['The numbers in the samples are sorted.'];
  return [];
}

/** Says where an input leaves the shape, if it does. With `byLine`, line breaks count as well. */
export function misfit(steps: Step[], input: string, byLine = false, onArray?: (step: Extract<Step, { kind: 'array' }>, values: number[]) => void): string | undefined {
  const rows = input.trimEnd().split('\n').map(line => line.trim().split(/\s+/).filter(Boolean));
  const known = new Map<string, number>();
  let tokens = byLine ? [] : rows.splice(0).flat();
  let position = 0;
  let where = '';

  const limit = (name: string, low: number, high: Bound) => `but the statement says ${low} ≤ ${name} ≤ ${high}`;
  const number = ({ name, low, high }: Variable, label = name): string | undefined => {
    const token = tokens[position++];
    if (token === undefined) return `${label} is missing`;
    if (!/^[+-]?\d+$/.test(token)) return `there is ${JSON.stringify(token.slice(0, 40))} where ${label} should be`;
    known.set(name, Number(token));
    if (Number(token) < low || (typeof high === 'number' && Number(token) > high)) return `${label} is ${token}, ${limit(label, low, high)}`;
    return undefined;
  };
  const above = ({ name, low, high }: Variable, value: number, label = name) =>
    typeof high === 'string' && value > known.get(high)! ? `${label} is ${value} and ${high} is ${known.get(high)}, ${limit(label, low, high)}` : undefined;

  const line = (step: Exclude<Step, Repeat>): string | undefined => {
    if (step.kind === 'line') {
      // Limits by each other come after, because `k` may stand before the `n` it depends on.
      return first(step.variables, variable => number(variable)) ?? first(step.variables, variable => above(variable, known.get(variable.name)!));
    }
    if (step.kind === 'array') {
      const count = known.get(step.count)!;
      const values = tokens.slice(position, position + count).map(Number);
      for (let i = 1; i <= count; i++) {
        const wrong = number(step, `${step.name}_${i}`) ?? above(step, known.get(step.name)!, `${step.name}_${i}`);
        if (wrong) return wrong;
      }
      onArray?.(step, values);
      return undefined;
    }
    const token = tokens[position++];
    if (token === undefined) return `${step.name} is missing`;
    const [low, high] = typeof step.high === 'string' ? [known.get(step.high)!, known.get(step.high)!] : [step.low, step.high];
    if (token.length < low || token.length > high) return `the length of ${step.name} is ${token.length}, but it should be ${low === high ? low : `${low} to ${high}`}`;
    return new RegExp(`^[${step.letters}]+$`).test(token) ? undefined : `${step.name} has other characters than ${step.letters}`;
  };
  const walk = (list: Step[]): string | undefined =>
    first(list, step => {
      if (step.kind === 'repeat') {
        const count = known.get(step.count)!;
        for (let i = 1; i <= count; i++) {
          if (step.tests) where = `In test case ${i}, `;
          const wrong = walk(step.steps);
          if (wrong) return wrong;
        }
        return undefined;
      }
      if (byLine) [tokens, position] = [rows.shift() ?? [], 0];
      return line(step) ?? (byLine && position < tokens.length ? 'there is more on a line' : undefined);
    });

  const wrong = walk(steps);
  if (wrong) return `${where ? where + wrong : wrong.replace(/^there/, 'There')}.`;
  const extra = tokens[position] ?? rows.flat()[0];
  return extra === undefined ? undefined : `There is more after the end, beginning with ${JSON.stringify(extra.slice(0, 40))}.`;
}

/** The first answer that is one. */
function first<T, R>(items: T[], ask: (item: T) => R | undefined): R | undefined {
  for (const item of items) {
    const answer = ask(item);
    if (answer !== undefined) return answer;
  }
  return undefined;
}
