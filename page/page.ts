/**
 * Runs inside a Codeforces page that is open in a VS Code tab. Reads problems
 * and fills in the submit form. Everything returned must survive JSON.
 */
import type { PageForm, PageState } from '../src/session';
import type { ImportedProblem } from '../src/model';

/** Marks a page whose form was sent. The next page starts without it. */
const SENT = '__codeforcesStudioSent';
const markSent = () => Object.assign(window, { [SENT]: true });

/** What the page is showing right now. Safe to call at any moment while it loads. */
export function read(): PageState {
  const { body, readyState, title } = document;
  const checking =
    '_cf_chl_opt' in window || /^Just a moment/i.test(title) || /browser is being checked/i.test(body?.innerText.slice(0, 300) ?? '');
  // Signing in can pass through other sites, which are none of our business.
  const here = /(^|\.)codeforces\.com$/.test(location.hostname);
  const ready = here && readyState !== 'loading' && !checking;
  return {
    ready,
    loaded: here && readyState === 'complete',
    checking,
    path: location.pathname,
    handle: ready ? signedInHandle() : undefined,
    problems: ready ? problems() : [],
    hasForm: ready && submitForm() !== undefined,
    signedOut: ready && document.querySelector('.lang-chooser a[href^="/enter"], form#enterForm') !== null,
    signInForm: ready && document.querySelector('form#enterForm input[type="password"]') !== null,
    error: ready ? formError() : undefined,
    sent: SENT in window,
    unproven: ready && [...document.querySelectorAll<HTMLInputElement>('form [name="cf-turnstile-response"]')].some(field => !field.value),
    submissionId: ready ? newestSubmission() : undefined,
  };
}

function problems(): ImportedProblem[] {
  const contest = /\/(contest|gym)\/(\d+)/.exec(location.pathname);
  const single = /\/problem\/|\/gymProblem\//.test(location.pathname);
  if (!single && !contest) return [];
  const contestLink = document.querySelector('.rtable th.left a[href*="/contest/"], .rtable th.left a[href*="/gym/"]');
  const caption = document.querySelector('.caption, .contest-name');

  return [...document.querySelectorAll('.problemindexholder')].flatMap(holder => {
    const statement = holder.querySelector('.problem-statement');
    if (!statement) return [];
    const index = holder.getAttribute('problemindex') ?? '';
    const copy = statement.cloneNode(true) as Element;
    restoreTex(copy);
    for (const image of copy.querySelectorAll('img[src]')) {
      image.setAttribute('src', new URL(image.getAttribute('src')!, location.href).href);
    }
    for (const extra of copy.querySelectorAll('script, style, .input-output-copier')) extra.remove();

    const limit = (name: string) => copy.querySelector(`.header .${name}`)?.lastChild?.textContent ?? '';
    const seconds = parseFloat(limit('time-limit').replace(',', '.'));
    const megabytes = parseFloat(limit('memory-limit'));
    const outputs = [...copy.querySelectorAll('.sample-test .output pre')];
    return [
      {
        url: single ? location.origin + location.pathname : `${location.origin}/${contest![1]}/${contest![2]}/problem/${index}`,
        name: copy.querySelector('.header .title')?.textContent?.trim() ?? index,
        contestName: contestLink?.textContent?.trim() || caption?.textContent?.trim() || undefined,
        timeLimitMs: seconds ? Math.round(seconds * 1000) : undefined,
        memoryLimitMb: megabytes || undefined,
        interactive: [...copy.querySelectorAll('.section-title')].some(title =>
          /^(interaction|протокол взаимодействия)$/i.test(title.textContent!.trim()),
        ),
        statement: copy.outerHTML,
        tests: [...copy.querySelectorAll('.sample-test .input pre')].map((input, i) => ({
          input: sampleText(input),
          expected: outputs[i] ? sampleText(outputs[i]) : '',
        })),
      },
    ];
  });
}

/** Puts back the TeX that MathJax replaced. It keeps the source in a script next to each formula. */
function restoreTex(root: Element) {
  for (const script of root.querySelectorAll<HTMLScriptElement>('script[type^="math/tex"]')) {
    const fence = script.type.includes('display') ? '$$$$$$' : '$$$';
    // As a node, not a string: "$$" has a special meaning in some replace calls.
    script.replaceWith(document.createTextNode(fence + script.textContent + fence));
  }
  for (const rendered of root.querySelectorAll('.MathJax_Preview, .MathJax, .MathJax_Display, .MathJax_SVG')) rendered.remove();
}

function sampleText(pre: Element): string {
  const lines = [...pre.querySelectorAll('.test-example-line')];
  let text: string;
  if (lines.length) {
    text = lines.map(line => line.textContent!.replace(/\n$/, '')).join('\n');
  } else {
    const copy = pre.cloneNode(true) as Element;
    for (const br of copy.querySelectorAll('br')) br.replaceWith('\n');
    text = copy.textContent!;
  }
  return `${text.replace(/\r/g, '').replace(/^\n+|\s+$/g, '')}\n`;
}

/** Who is signed in, from the corner of the page. */
function signedInHandle(): string | undefined {
  const link = document.querySelector('.lang-chooser a[href^="/profile/"]');
  const handle = link && decodeURIComponent(link.getAttribute('href')!.split('/')[2]);
  return handle && /^[\w.-]{1,64}$/.test(handle) ? handle : undefined;
}

/** What Codeforces says is wrong with a form, in its own words. */
function formError(): string | undefined {
  const errors = [...document.querySelectorAll('form#enterForm .error, form.submit-form .error')]
    .filter(error => getComputedStyle(error).display !== 'none')
    .map(error => error.textContent!.replace(/\s+/g, ' ').trim());
  return errors.filter(Boolean).join(' ') || undefined;
}

function newestSubmission(): number | undefined {
  const row = document.querySelector('tr[data-submission-id]');
  return row ? Number(row.getAttribute('data-submission-id')) || undefined : undefined;
}

/** Signs in. The password goes nowhere but the sign-in form of Codeforces itself. */
export function signIn({ handle, password }: { handle: string; password: string }): boolean {
  if (location.origin !== 'https://codeforces.com' || !location.pathname.startsWith('/enter')) return false;
  const form = document.querySelector<HTMLFormElement>('form#enterForm');
  const name = form?.querySelector<HTMLInputElement>('[name="handleOrEmail"]');
  const secret = form?.querySelector<HTMLInputElement>('[name="password"]');
  const button = form?.querySelector<HTMLElement>('input[type="submit"], button[type="submit"]');
  if (!form || !name || !secret || !button) return false;
  // Not `form.action`: the form has a field of that name, which is what one would get.
  if (new URL(form.getAttribute('action') ?? '', location.href).origin !== location.origin) return false;
  name.value = handle;
  secret.value = password;
  const remember = form.querySelector<HTMLInputElement>('[name="remember"]');
  if (remember) remember.checked = true;
  markSent();
  button.click();
  return true;
}

export function signOut(): boolean {
  const link = document.querySelector<HTMLElement>('.lang-chooser a[href$="/logout"]');
  if (!link) return false;
  markSent();
  link.click();
  return true;
}

/** Sends the form that `fill` filled in. */
export function press(): boolean {
  const button = submitButton();
  if (!button) return false;
  markSent();
  button.click();
  return true;
}

const submitButton = () => document.querySelector<HTMLElement>('form.submit-form input[type="submit"], input.submit');

function submitForm() {
  const code = document.querySelector<HTMLTextAreaElement>('#sourceCodeTextarea');
  const language = document.querySelector<HTMLSelectElement>('select[name="programTypeId"]');
  return code && language ? { code, language } : undefined;
}

/**
 * Fills in the form and stops there. Returns the language it chose, if the menu
 * had a match, and whether the form now holds exactly what was asked.
 */
export function fill({ contestId, index, code, submitAs }: PageForm): { language?: string; exact?: boolean } {
  const form = submitForm();
  if (!form) return {};
  const set = (field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) => {
    field.value = value;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const indexMenu = document.querySelector<HTMLSelectElement>('select[name="submittedProblemIndex"]');
  const problemCode = document.querySelector<HTMLInputElement>('input[name="submittedProblemCode"]');
  if (indexMenu) set(indexMenu, index);
  if (problemCode) set(problemCode, `${contestId}${index}`);

  const options = [...form.language.options];
  const option = submitAs.map(pattern => options.find(({ text }) => new RegExp(pattern, 'i').test(text))).find(Boolean);
  if (option) set(form.language, option.value);

  // The plain text box is what gets sent. Show it, so what you see is what you submit.
  const plain = document.querySelector<HTMLInputElement>('#toggleEditorCheckbox');
  if (plain && !plain.checked) plain.click();
  // The editor on the page has its own copy, which must not win over the text box.
  const editor = document.querySelector('.ace_editor');
  if (editor) (window as { ace?: { edit(element: Element): { setValue(text: string): void } } }).ace?.edit(editor).setValue(code);
  set(form.code, code);

  const button = submitButton();
  button?.scrollIntoView({ block: 'center' });
  button?.focus();
  const lines = (text: string) => text.replace(/\r\n?/g, '\n');
  const exact =
    lines(form.code.value) === lines(code) &&
    (indexMenu ? indexMenu.value === index : problemCode?.value === `${contestId}${index}`) &&
    (!option || form.language.value === option.value);
  return { language: option?.text.trim(), exact };
}
