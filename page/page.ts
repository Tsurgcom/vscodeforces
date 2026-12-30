/**
 * Runs inside a Codeforces page that is open in a VS Code tab. Reads problems
 * and fills in the submit form. Everything returned must survive JSON.
 */
import type { PageForm, PageState } from '../src/session';
import type { ImportedProblem } from '../src/model';
import { isSubmitPathOf, pictureSource } from '../src/address';
import { pickEditorial } from '../src/editorial';
import { type JudgedAnswer, type JudgedQuestion, type JudgedTest, testsFrom } from '../src/protocol';

/** Marks a page whose form was sent. The next page starts without it. */
const SENT = '__codeforcesStudioSent';
const markSent = () => Object.assign(window, { [SENT]: true });

/** What the page is showing right now. Safe to call at any moment while it loads. */
export function read(): PageState {
  const { body, readyState, title } = document;
  const checking =
    '_cf_chl_opt' in window || /^Just a moment/i.test(title) || /browser is being checked/i.test(body?.innerText.slice(0, 300) ?? '');
  // What the service worker of Codeforces answers with, at any address, while it can't be reached.
  const offline = /^\s*Oops! Probably Codeforces can't be reached/i.test(body?.innerText.slice(0, 300) ?? '');
  // Signing in can pass through other sites, which are none of our business.
  const here = /(^|\.)codeforces\.com$/.test(location.hostname);
  const ready = here && readyState !== 'loading' && !checking;
  return {
    ready,
    loaded: here && readyState === 'complete',
    offline,
    failure: ready ? failure() : undefined,
    cut: ready && isCut(),
    checking,
    path: location.pathname,
    handle: ready ? signedInHandle() : undefined,
    problems: ready ? problems() : [],
    hasForm: ready && submitForm() !== undefined,
    signedOut: ready && document.querySelector('.lang-chooser a[href^="/enter"], form#enterForm') !== null,
    signInForm: ready && document.querySelector('form#enterForm input[type="password"]') !== null,
    error: ready ? formError() : undefined,
    sent: SENT in window,
    proof: ready ? proof() : 'none',
    proofRefused: ready && refusals().some(text => PROOF_REFUSED.test(text)),
    submissionId: ready ? newestSubmission() : undefined,
  };
}

const isPending = (proof: PageState['proof']) => proof === 'waiting' || proof === 'loading';
const PROOF_REFUSED = /anti-?bot verification/i;

/**
 * How the check in the form is going. Codeforces puts Cloudflare's widget in some forms and
 * not in others, and gives its field a name of its own. The field only exists once
 * Cloudflare's script has run, so it is the widget that says whether there is a check.
 */
function proof(): PageState['proof'] {
  const form = document.querySelector('#sourceCodeTextarea')?.closest('form') ?? document.querySelector('form#enterForm');
  if (!form) return 'none';
  const widget = form.querySelector('.cf-turnstile, [data-sitekey]');
  const made = form.querySelector<HTMLInputElement>('input[id^="cf-chl-widget-"][id$="_response"]');
  const name = widget?.getAttribute('data-response-field-name') || 'cf-turnstile-response';
  const named = form.querySelector<HTMLInputElement>(`input[name="${CSS.escape(name)}"], input[name="turnstileToken"]`);
  const field = made ?? named;
  if (!widget && !made) {
    // A field without a widget is there on pages that turn out to have no check, too.
    const mayCome = named || document.querySelector('script[src*="challenges.cloudflare.com/turnstile"]');
    return mayCome && !named?.value ? 'unclear' : 'none';
  }
  if (!field) return 'loading';
  if (!field.value) return 'waiting';
  try {
    const { turnstile } = window as { turnstile?: { isExpired?(widget: Element | string): boolean } };
    if (turnstile?.isExpired?.(widget ?? made!.id.replace(/_response$/, ''))) return 'waiting';
  } catch {
    // It does not know this widget. The field has a value, which is what gets sent.
  }
  return 'passed';
}

function failure(): number | undefined {
  const status = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.responseStatus ?? 0;
  return status >= 400 ? status : undefined;
}

/** Whether the page ends inside a problem. A whole one has more to show below. */
function isCut(): boolean {
  const last = [...document.querySelectorAll('.problemindexholder')].at(-1);
  return last !== undefined && last.contains([...document.querySelectorAll('*')].at(-1)!);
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
    for (const image of copy.querySelectorAll('img')) {
      const source = pictureSource(image.getAttribute('src'), image.getAttribute('srcset'));
      const url = source && URL.parse(source, location.href);
      if (url) image.setAttribute('src', url.href);
      image.removeAttribute('srcset');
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
        editorial: editorial(),
        tests: [...copy.querySelectorAll('.sample-test .input pre')].map((input, i) => ({
          input: sampleText(input),
          expected: outputs[i] ? sampleText(outputs[i]) : '',
        })),
      },
    ];
  });
}

/** The round's editorial, from the box of contest materials. */
function editorial(): string | undefined {
  const links = [...document.querySelectorAll<HTMLAnchorElement>('.sidebar-menu li a[href]')];
  return pickEditorial(links.map(link => ({ url: link.href, text: link.textContent!.trim(), title: link.title })));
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
  return visibleTexts('form#enterForm .error, form.submit-form .error').join(' ') || undefined;
}

/** The same, and what pops up on the page that Codeforces leads to instead. */
const refusals = () => visibleTexts('form#enterForm .error, form.submit-form .error, .jGrowl-notification');

function visibleTexts(selector: string): string[] {
  return [...document.querySelectorAll(selector)]
    .filter(element => getComputedStyle(element).display !== 'none')
    .map(element => element.textContent!.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

function newestSubmission(): number | undefined {
  const me = signedInHandle()?.toLowerCase();
  // The list may hold submissions of others, if Codeforces leads somewhere unexpected.
  const row = [...document.querySelectorAll('tr[data-submission-id]')].find(row => {
    const authors = [...row.querySelectorAll('a[href*="/profile/"]')].map(link => link.getAttribute('href')!.split('/profile/')[1].toLowerCase());
    return !authors.length || !me || authors.includes(me);
  });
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

/** Sends the form that `fill` filled in. Not if it would be refused: the check may have expired just now. */
export function press(): boolean {
  const button = submitButton();
  if (!button || (button as HTMLInputElement).disabled || isPending(proof())) return false;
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
  // It was sent before and came back without a new page.
  Reflect.deleteProperty(window, SENT);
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
  const isAbout = () => {
    // The menu only has letters, which every contest has.
    if (indexMenu) return indexMenu.value === index && location.pathname.split('/')[2] === String(contestId);
    if (problemCode) return problemCode.value === `${contestId}${index}`;
    // The form of a single problem only names it.
    return isSubmitPathOf(location.pathname, contestId, index);
  };
  const exact =
    lines(form.code.value) === lines(code) &&
    isAbout() &&
    (!option || form.language.value === option.value);
  return { language: option?.text.trim(), exact };
}

/** How asking about a submission is going. Kept on the page between calls. */
const ASKED = '__codeforcesStudioTests';
type Asked = { answer?: unknown; failed?: boolean; clicked?: number };
const CLICK_MS = 8_000;

/**
 * The tests of a submission, on its page. Asks Codeforces for them the way the page
 * does when one clicks to see test details. Call until it stops waiting.
 */
export function judged({ submissionId, number, compiler }: JudgedQuestion): JudgedAnswer {
  const store = window as { [ASKED]?: Asked };
  const asked = store[ASKED];
  if (!asked) {
    store[ASKED] = {};
    void ask(compiler ? '/data/judgeProtocol' : '/data/submitSource', submissionId).then(answer => (store[ASKED] = answer));
    return { waiting: true };
  }
  if (compiler) return { waiting: !asked.failed && asked.answer === undefined, compiler: typeof asked.answer === 'string' ? asked.answer : undefined };
  if (asked.answer && typeof asked.answer === 'object') return { waiting: false, tests: testsFrom(asked.answer as Record<string, unknown>) };
  if (!asked.failed) return { waiting: asked.answer === undefined };
  // Codeforces may have changed how that works. Its own link would still do it.
  const tests = shownTests(number);
  if (number ? tests.some(test => test.number === number) : tests.length) return { waiting: false, tests };
  if (!asked.clicked) {
    const link = document.querySelector<HTMLElement>('.click-to-view-tests');
    if (!link) return { waiting: false };
    asked.clicked = Date.now();
    link.click();
  }
  return { waiting: Date.now() - asked.clicked < CLICK_MS };
}

async function ask(path: string, submissionId: number): Promise<Asked> {
  const token =
    document.querySelector('meta[name="X-Csrf-Token"]')?.getAttribute('content') ||
    document.querySelector('.csrf-token[data-csrf]')?.getAttribute('data-csrf') ||
    document.querySelector<HTMLInputElement>('input[name="csrf_token"]')?.value;
  try {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest', ...(token && { 'X-Csrf-Token': token }) },
      body: new URLSearchParams({ submissionId: String(submissionId), ...(token && { csrf_token: token }) }),
    });
    const answer = (await response.json()) as unknown;
    if (response.ok && answer) return { answer };
  } catch {
    // Not reached, or an answer that is not data.
  }
  return { failed: true };
}

/** Tests whose details are on the page already. Parts that Codeforces left out are hidden, not absent. */
function shownTests(failed: number | undefined): JudgedTest[] {
  const visible = (element: Element) => getComputedStyle(element).display !== 'none';
  return [...document.querySelectorAll('.tests-placeholder .roundbox')].filter(visible).flatMap(box => {
    const number = Number(/\d+/.exec(box.querySelector('.test')?.textContent ?? '')?.[0]);
    if (!number) return [];
    const part = (name: string) => {
      const text = box.querySelector(`pre.${name}`);
      return text && visible(text.closest('.file') ?? text) ? text.textContent! : undefined;
    };
    return { number, passed: number !== failed, input: part('input'), answer: part('answer'), output: part('output'), comment: part('checkerComment') };
  });
}
