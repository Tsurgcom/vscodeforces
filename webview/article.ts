import DOMPurify from 'dompurify';
import katex from 'katex';
import { type Limit, type Token, findLimits, htmlToTex, variableOf } from './limits';
import { attachPopover } from './popover';

/** Turns the HTML from Codeforces into something pleasant to read. */

export interface Sample {
  element: HTMLElement;
  input: string;
}

export interface Article {
  body: HTMLElement;
  limits: Limit[];
  samples: Sample[];
}

export function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

DOMPurify.addHook('afterSanitizeAttributes', node => {
  // Inline colours assume a white page. Sizes on figures are worth keeping.
  if (node.tagName !== 'IMG') node.removeAttribute('style');
  for (const name of ['src', 'href']) {
    const value = node.getAttribute(name);
    if (!value || /^data:image\//i.test(value)) continue;
    const url = URL.parse(value, 'https://codeforces.com');
    if (!url) {
      node.removeAttribute(name);
      continue;
    }
    // Old statements use plain http, which VS Code blocks.
    if (/(^|\.)codeforces\.(com|ru)$/.test(url.hostname)) url.protocol = 'https:';
    node.setAttribute(name, url.href);
  }
});

/** Codeforces uses MathJax, which accepts a few things that KaTeX does not. */
export const forKatex = (tex: string) =>
  tex
    .replace(/\\(text(?:tt|bf|it|rm|sf)?|mbox)\s*\{((?:[^{}\\]|\\.)*)\}/g, (_, name, inner: string) => {
      // Inside text these are ordinary characters.
      const plain = inner.replace(/\\.|[#%&_]|\^/g, char => (char === '^' ? '\\textasciicircum{}' : char.length > 1 ? char : `\\${char}`));
      return `\\${name}{${plain}}`;
    })
    .replace(/\\(begin|end)\{(align|eqnarray)(\*?)\}/g, (_, edge, name) =>
      name === 'align' ? `\\${edge}{aligned}` : edge === 'begin' ? '\\begin{array}{rcl}' : '\\end{array}',
    );

export function formula(tex: string, displayMode = false): HTMLElement {
  const span = element('span', 'formula');
  span.dataset.tex = tex;
  katex.render(forKatex(tex), span, { displayMode, throwOnError: false, strict: false, colorIsTextColor: true });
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

export function copyButton(text: string, copy: (text: string) => void) {
  const button = element('button', 'icon-button', element('i', 'codicon codicon-copy'));
  button.title = 'Copy';
  button.setAttribute('aria-label', 'Copy');
  button.onclick = () => {
    copy(text);
    button.firstElementChild!.className = 'codicon codicon-check';
    setTimeout(() => (button.firstElementChild!.className = 'codicon codicon-copy'), 1200);
  };
  return button;
}

/** Sample lines carry the number of the test case they belong to; hovering one lights up both sides. */
function samplePane(label: string, source: Element, copy: (text: string) => void) {
  const lines = [...source.querySelectorAll('.test-example-line')];
  const pre = element('pre');
  let text: string;
  if (lines.length) {
    for (const line of lines) {
      const row = element('div', 'line', line.textContent || '\u200b');
      const group = /test-example-line-(\d+)/.exec(line.className)?.[1];
      if (group && group !== '0') row.dataset.group = group;
      pre.append(row);
    }
    text = lines.map(line => line.textContent).join('\n');
  } else {
    for (const br of source.querySelectorAll('br')) br.replaceWith('\n');
    // Leading spaces matter in samples that draw a picture.
    text = pre.textContent = source.textContent!.replace(/\r/g, '').replace(/^\n+|\s+$/g, '');
  }
  const pane = element('div', 'pane', element('div', 'pane-label', label, copyButton(`${text.replace(/^\n+|\s+$/g, '')}\n`, copy)), pre);
  return { pane, text };
}

function rebuildSamples(container: HTMLElement, copy: (text: string) => void): Sample[] {
  const samples: Sample[] = [];
  for (const old of container.querySelectorAll('.sample-test')) {
    const inputs = [...old.querySelectorAll('.input pre')];
    const outputs = [...old.querySelectorAll('.output pre')];
    old.replaceWith(
      ...inputs.map((source, i) => {
        const input = samplePane('Input', source, copy);
        const box = element('div', 'sample', input.pane);
        if (outputs[i]) box.append(samplePane('Output', outputs[i], copy).pane);
        box.addEventListener('mouseover', event => {
          const group = (event.target as Element).closest<HTMLElement>('.line')?.dataset.group;
          for (const line of box.querySelectorAll<HTMLElement>('.line')) {
            line.classList.toggle('hover', group !== undefined && line.dataset.group === group);
          }
        });
        box.addEventListener('mouseleave', () => box.querySelectorAll('.hover').forEach(line => line.classList.remove('hover')));
        samples.push({ element: box, input: input.text });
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

/** Hovering a variable anywhere shows what is known about its size. */
function linkVariables(container: HTMLElement, limits: Limit[]) {
  for (const node of container.querySelectorAll<HTMLElement>('.formula')) {
    const name = variableOf(node.dataset.tex!);
    const matches = name ? limits.filter(limit => limit.about.includes(name)) : [];
    if (!matches.length) continue;
    attachPopover(node, () => element('div', 'popover-limits', ...matches.map(limitElement)), false);
  }
}

export function limitElement({ tex, total }: Limit): HTMLElement {
  const node = formula(tex);
  if (total) node.title = 'Over all test cases';
  return node;
}

export function buildArticle(html: string, copy: (text: string) => void): Article {
  const body = element('div', 'text');
  body.innerHTML = DOMPurify.sanitize(html, { FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe'] });
  body.querySelector('.header')?.remove();
  const samples = rebuildSamples(body, copy);
  renderMath(body);
  const limits = findLimits([...body.querySelectorAll('.input-specification > :not(.section-title)')].map(tokensOf));
  gluePunctuation(body);
  linkFootnotes(body);
  linkVariables(body, limits);
  return { body, limits, samples };
}
