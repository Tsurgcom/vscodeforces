import DOMPurify from 'dompurify';
import katex from 'katex';
import { pictureSource, webAddress } from '../src/address';
import { casesOfOutput } from './cases';
import { type Limit, type Token, findLimits, htmlToTex, limitsFor } from './limits';
import { attachPopover } from './popover';
import { KATEX, forKatex } from './tex';

/** Turns the HTML from Codeforces into something pleasant to read. */

export interface Sample {
  element: HTMLElement;
  /** Where its result goes. */
  head: HTMLElement;
  input: string;
}

export interface Article {
  body: HTMLElement;
  limits: Limit[];
  samples: Sample[];
  /** Beside the title of the samples. */
  tools: HTMLElement;
  /** Files to read and write, for problems that do not use the standard streams. */
  files: { input?: string; output?: string };
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

/** The pictures that have been saved, for the statement that is being cleaned. */
let saved: Record<string, string> = {};

DOMPurify.addHook('afterSanitizeAttributes', node => {
  // Inline colours assume a white page. Sizes on figures are worth keeping.
  if (node.tagName !== 'IMG') node.removeAttribute('style');
  else {
    const source = pictureSource(node.getAttribute('src'), node.getAttribute('srcset'));
    if (source) node.setAttribute('src', source);
    node.removeAttribute('srcset');
  }
  for (const name of ['src', 'href']) {
    const value = node.getAttribute(name);
    if (!value || /^data:image\//i.test(value)) continue;
    const address = webAddress(value);
    if (address) node.setAttribute(name, address);
    else node.removeAttribute(name);
  }
  if (node.tagName !== 'IMG') return;
  const web = node.getAttribute('src') ?? '';
  node.removeAttribute('data-web');
  if (!Object.hasOwn(saved, web)) return;
  node.setAttribute('src', saved[web]);
  node.setAttribute('data-web', web);
});

export function formula(tex: string, displayMode = false): HTMLElement {
  const span = element('span', 'formula');
  span.dataset.tex = tex;
  katex.render(forKatex(tex), span, { displayMode, ...KATEX });
  return span;
}

/** Codeforces wraps formulas in $$$ and displayed formulas in $$$$$$. */
function renderMath(container: HTMLElement) {
  for (const old of container.querySelectorAll('.tex-span')) {
    const tex = htmlToTex(old);
    if (tex) old.replaceWith(formula(tex));
  }
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    if (!text.data.includes('$$$') || text.parentElement?.closest('pre, .formula')) continue;
    const parts = text.data.split(/(\${6}[^$][\s\S]*?\${6}|\${3}[^$][\s\S]*?\${3})/);
    text.replaceWith(
      ...parts.filter(Boolean).map(part => {
        const fence = part.startsWith('$$$$$$') ? 6 : 3;
        if (!part.startsWith('$$$') || part.length <= fence * 2) return part;
        return formula(part.slice(fence, -fence), fence === 6);
      }),
    );
  }
}

/** Keeps brackets and punctuation on the same line as the formula they touch. */
function gluePunctuation(container: HTMLElement) {
  for (const node of container.querySelectorAll<HTMLElement>('.formula')) {
    const bases = node.querySelectorAll(':scope > .katex > .katex-html > .katex-base');
    if (!bases.length) continue;
    const { previousSibling: before, nextSibling: after } = node;
    const opening = before instanceof Text && /[([{"'“]+$/.exec(before.data)?.[0];
    if (opening) {
      before.data = before.data.slice(0, -opening.length);
      bases[0].prepend(element('span', 'glue', opening));
    }
    const closing = after instanceof Text && /^[)\]}.,;:!?"'”]+/.exec(after.data)?.[0];
    if (closing) {
      after.data = after.data.slice(closing.length);
      bases[bases.length - 1].append(element('span', 'glue', closing));
    }
  }
}

export function copyButton(text: string, copy: (text: string) => void, label: string) {
  const button = element('button', 'icon-button', element('i', 'codicon codicon-copy'));
  button.title = 'Copy';
  button.setAttribute('aria-label', label);
  button.onclick = event => {
    copy(text);
    // After a click with the mouse it goes out of sight again.
    if (event.detail) button.blur();
    button.firstElementChild!.className = 'codicon codicon-check';
    setTimeout(() => (button.firstElementChild!.className = 'codicon codicon-copy'), 1200);
  };
  return button;
}

function samplePane(label: string, source: Element, copy: (text: string) => void) {
  const lines = [...source.querySelectorAll('.test-example-line')];
  const pre = element('pre');
  let text: string;
  if (lines.length) {
    text = lines.map(line => line.textContent).join('\n');
    pre.append(...rowsOf(text));
  } else {
    for (const br of source.querySelectorAll('br')) br.replaceWith('\n');
    // Leading spaces matter in samples that draw a picture.
    text = pre.textContent = source.textContent!.replace(/\r/g, '').replace(/^\n+|\s+$/g, '');
  }
  const pane = element('div', `pane ${label.toLowerCase()}`, element('div', 'pane-label', label, copyButton(`${text.replace(/^\n+|\s+$/g, '')}\n`, copy, `Copy ${label.toLowerCase()}`)), pre);
  return { pane, pre, text, cases: lines.map(line => Number(/test-example-line-(\d+)/.exec(line.className)?.[1] ?? 0)) };
}

const rowsOf = (text: string) => text.split('\n').map(line => element('div', 'line', line || '\u200b'));

type Pane = ReturnType<typeof samplePane>;

/** Pointing at a line lights up its test case on both sides, where there are several. */
function linkCases(box: HTMLElement, input: Pane, output: Pane) {
  const cases = casesOfOutput(input.cases, output.cases, output.text);
  if (!cases) return;
  if (!output.cases.length) output.pre.replaceChildren(...rowsOf(output.text));
  const rows = [input, output].flatMap(({ pre }) => [...pre.children]);
  const numbers = [...input.cases, ...cases];
  const light = (event?: MouseEvent) => {
    // Not while selecting, where it would get in the way.
    const line = !event || event.buttons ? null : (event.target as Element).closest('.line');
    const number = line && numbers[rows.indexOf(line)];
    rows.forEach((row, i) => row.classList.toggle('hover', Boolean(number) && numbers[i] === number));
  };
  for (const name of ['mouseover', 'mousedown', 'mouseup'] as const) box.addEventListener(name, light);
  box.addEventListener('mouseleave', () => light());
}

/** Puts outputs below inputs where the longest lines of both do not fit side by side. */
function stackWhenNarrow(tests: HTMLElement) {
  let width = 0;
  new ResizeObserver(() => {
    if (tests.clientWidth === width) return;
    width = tests.clientWidth;
    tests.classList.remove('stacked');
    tests.classList.toggle('stacked', tests.scrollWidth > width);
  }).observe(tests);
}

function rebuildSamples(container: HTMLElement, copy: (text: string) => void): Sample[] {
  const samples: Sample[] = [];
  for (const old of container.querySelectorAll('.sample-test')) {
    const inputs = [...old.querySelectorAll('.input pre')];
    const outputs = [...old.querySelectorAll('.output pre')];
    old.replaceWith(
      ...inputs.map((source, i) => {
        const input = samplePane('Input', source, copy);
        const head = element('div', 'sample-head');
        const box = element('div', 'sample', head, input.pane);
        if (outputs[i]) {
          const output = samplePane('Output', outputs[i], copy);
          box.append(output.pane);
          linkCases(box, input, output);
        }
        samples.push({ element: box, head, input: input.text });
        return box;
      }),
    );
  }
  return samples;
}

function tokensOf(paragraph: Element): Token[] {
  const tokens: Token[] = [];
  const visit = (node: Node) => {
    if (node instanceof HTMLElement && node.dataset.tex !== undefined) tokens.push({ tex: node.dataset.tex });
    else if (node.nodeType === Node.TEXT_NODE) tokens.push({ text: node.textContent!.replace(/\s+/g, ' ') });
    else node.childNodes.forEach(visit);
  };
  visit(paragraph);
  return tokens;
}

const isMarker = (tex: string) => /^\s*\^\s*\{?\s*\\(?:text|dagger|ddagger|ast|star)/.test(tex);

/** Shows a footnote where its mark is, instead of at the end of the statement. */
function linkFootnotes(container: HTMLElement) {
  const notes = new Map<string, Node[]>();
  let current: Node[] | undefined;
  for (const paragraph of container.querySelectorAll('.statement-footnote > *')) {
    const mark = paragraph.querySelector<HTMLElement>('.formula')?.dataset.tex;
    // A footnote may run over several paragraphs. A new mark starts the next one.
    if (mark && isMarker(mark) && paragraph.firstElementChild === paragraph.querySelector('.formula')) {
      notes.set(mark, (current = []));
    }
    current?.push(paragraph);
  }
  for (const mark of container.querySelectorAll<HTMLElement>('.formula')) {
    const note = notes.get(mark.dataset.tex!);
    if (!note || mark.closest('.statement-footnote')) continue;
    mark.classList.add('footnote-mark');
    attachPopover(mark, () => cloneAll(note), true);
  }
}

function cloneAll(nodes: Node[]) {
  const fragment = document.createDocumentFragment();
  fragment.append(...nodes.map(node => node.cloneNode(true)));
  return fragment;
}

/** Hovering a formula anywhere shows what is known about the size of its variables. */
function linkVariables(container: HTMLElement, limits: Limit[]) {
  for (const node of container.querySelectorAll<HTMLElement>('.formula')) {
    const matches = limitsFor(node.dataset.tex!, limits);
    if (!matches.length) continue;
    attachPopover(node, () => element('div', 'popover-limits', ...matches.map(limitElement)), false);
  }
}

export function limitElement({ tex, total }: Limit): HTMLElement {
  const node = formula(tex);
  if (total) node.title = 'Over all test cases';
  return node;
}

function fileOf(body: HTMLElement, side: 'input' | 'output'): string | undefined {
  const name = body.querySelector(`.header .${side}-file`)?.lastChild?.textContent?.trim();
  return name && !/^(standard\s|стандартный\s|std(in|out)$)/i.test(name) ? name : undefined;
}

export function buildArticle(html: string, pictures: Record<string, string>, copy: (text: string) => void): Article {
  saved = pictures;
  const body = element('div', 'text');
  body.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'picture', 'source'] });
  for (const image of body.querySelectorAll<HTMLImageElement>('img[data-web]')) {
    // Someone may have emptied the cache.
    image.addEventListener('error', () => (image.src = image.dataset.web!), { once: true });
  }
  const files = { input: fileOf(body, 'input'), output: fileOf(body, 'output') };
  body.querySelector('.header')?.remove();
  const samples = rebuildSamples(body, copy);
  body.querySelectorAll<HTMLElement>('.sample-tests').forEach(stackWhenNarrow);
  const tools = element('div', 'samples-tools');
  body.querySelector('.sample-tests > .section-title')?.append(tools);
  renderMath(body);
  const limits = findLimits([...body.querySelectorAll('.input-specification > :not(.section-title)')].map(tokensOf));
  gluePunctuation(body);
  linkFootnotes(body);
  linkVariables(body, limits);
  return { body, limits, samples, tools, files };
}
