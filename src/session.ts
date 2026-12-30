import type { ImportedProblem } from './model';

/** What a Codeforces page is showing, as read by `page/page.ts`. */
export interface PageState {
  ready: boolean;
  /** Everything on the page has loaded, its scripts included. */
  loaded: boolean;
  /** Not from Codeforces: its script shows this page of its own when there is no connection. */
  offline?: boolean;
  /** HTTP status of the page, if that says something went wrong. */
  failure?: number;
  /** The connection was lost in the middle of a problem. */
  cut?: boolean;
  /** Codeforces is still deciding whether a person is looking. */
  checking: boolean;
  path: string;
  /** Who is signed in. */
  handle?: string;
  problems: ImportedProblem[];
  hasForm: boolean;
  signedOut: boolean;
  signInForm: boolean;
  /** What Codeforces has against the form that was sent. */
  error?: string;
  /** A form on this very page was sent, so another page is on its way. */
  sent: boolean;
  /** The check in the form, if it has one. While that is unclear, one may still appear. It is loading until Cloudflare's script has run. */
  proof: 'none' | 'unclear' | 'loading' | 'waiting' | 'passed';
  /** Codeforces turned a form down because of that check, so it did not take anything. */
  proofRefused: boolean;
  /** Newest submission in a list of one's own. */
  submissionId?: number;
  /** The page had to come to the front. */
  shown?: boolean;
}

export interface PageForm {
  contestId: number;
  index: string;
  code: string;
  /** Regular expressions tried in order against the language menu. */
  submitAs: string[];
}

export interface Account {
  handle: string;
  /** The password, or nothing if the user would rather not give it. `refusal` says why the last one did not work. */
  password(refusal?: string): Promise<string | undefined>;
}

/** Something worth telling the user, in words meant for them. */
export class PageError extends Error {}

/** What to say about a page that is not the one that was asked for. */
export const orFailure = ({ failure }: PageState, otherwise: string) => (failure ? `Codeforces answered with an error (${failure}).` : otherwise);

/** This cannot go on in the background. Without a message, that was the user's own choice. */
export class NeedsPerson extends PageError {}

/** Codeforces is still checking for a person, and nothing has been sent. */
export class NeedsCheck extends NeedsPerson {
  constructor() {
    super('Codeforces wants to check that you are a person.');
  }
}

/** Called again and again while a check has not passed, with the time it has taken so far. Throws to give up. */
export type OnCheck = (ms: number) => void | Promise<void>;

const giveUpAfter = (patienceMs: number): OnCheck => ms => {
  if (ms > patienceMs) throw new NeedsCheck();
};

/** A tab, as far as this file cares. */
export interface Visit {
  state(): Promise<PageState | undefined>;
  run<T>(expression: string): Promise<T>;
  go(url: string): Promise<void>;
}

export const HOME = 'https://codeforces.com/';
export const signInUrl = (url: string) => `https://codeforces.com/enter?back=${encodeURIComponent(new URL(url).pathname)}`;

/** Whether a path is that of a submit form that takes the problem at `url`, and not of one for another contest. */
export function isFormAt(path: string, url: string): boolean {
  // This form takes the number of the contest along with the letter.
  if (/^\/problemset\/submit(\/|$)/.test(path)) return true;
  const contest = /\/(\d+)\//.exec(new URL(url).pathname)?.[1];
  return contest !== undefined && /^\/(?:contest|gym)\/(\d+)\/submit(\/|$)/.exec(path)?.[1] === contest;
}

/** A page that is not the expected one gets this long, in case it is about to redirect. */
export const SETTLE_MS = 1_500;
const ARRIVE_MS = 60_000;
/** Checks usually pass by themselves, though not always at once. */
const CHECK_MS = 25_000;
const SCRIPTS_MS = 3_000;
const PROOF_MS = 10_000;
/** How long a check may take to appear in a form that may have none. */
const APPEAR_MS = 5_000;
/** After this long, the script of the check is not going to load any more. */
const LOAD_MS = 30_000;
/** Codeforces keeps the button of its form disabled for a while. */
const BUTTON_MS = 15_000;
const TRIES = 4;
const ANSWER_MS = 25_000;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Gets to `url` signed in as the given account, with the password if it takes one.
 * Returns once the submit form is there or, without `form`, once signed in. With `fresh`,
 * being signed in already does not count, because that says nothing about the password.
 */
export async function arrive(visit: Visit, url: string, account: Account, form: boolean, pollMs = 150, fresh = false, onCheck = giveUpAfter(CHECK_MS)): Promise<PageState> {
  let deadline = Date.now() + ARRIVE_MS;
  let password: string | undefined;
  let tried = false;
  let signedOutOther = false;
  let sentToSignIn = false;
  let wentBack = false;
  let checkingSince: number | undefined;
  let lostSince: number | undefined;
  let refused = 0;

  const ask = async (refusal?: string) => {
    const asked = Date.now();
    password = await account.password(refusal);
    deadline += Date.now() - asked;
    if (password === undefined) throw new NeedsPerson();
  };

  for (; Date.now() < deadline; await pause(pollMs)) {
    const state = await visit.state();
    if (state?.checking) {
      checkingSince ??= Date.now();
      await onCheck(Date.now() - checkingSince);
      deadline = Date.now() + ARRIVE_MS;
    } else {
      checkingSince = undefined;
    }
    if (!state?.ready || state.sent) {
      lostSince = undefined;
      continue;
    }

    if (state.handle && (!same(state.handle, account.handle) || (fresh && !tried))) {
      if (signedOutOther) throw new NeedsPerson(`Codeforces keeps you signed in as ${state.handle}.`);
      // Ask before signing the other account out, so that saying no changes nothing.
      if (password === undefined) await ask();
      signedOutOther = true;
      sentToSignIn = false;
      lostSince = undefined;
      await visit.run('CodeforcesPage.signOut()');
      continue;
    }
    if (state.handle && (!form || (state.hasForm && isFormAt(state.path, url)))) return state;

    if (state.signInForm) {
      lostSince = undefined;
      if (tried && state.proofRefused && ++refused < TRIES) {
        // It was not about the password.
      } else if (tried) {
        if (!state.error) throw new NeedsPerson('Codeforces did not accept the sign-in in the background.');
        await ask(state.error);
      } else if (password === undefined) {
        await ask();
      }
      await scripts(visit, pollMs);
      const proving = Date.now();
      await proven(visit, pollMs, onCheck, state.proofRefused);
      deadline += Date.now() - proving;
      tried = await visit.run<boolean>(`CodeforcesPage.signIn(${JSON.stringify({ handle: account.handle, password })})`);
      if (!tried) throw new NeedsPerson('The Codeforces sign-in page has changed. Sign in there yourself.');
      continue;
    }
    if (state.signedOut && !sentToSignIn) {
      sentToSignIn = true;
      await visit.go(signInUrl(url));
      continue;
    }

    // Instead of the form, Codeforces may answer with the page looked at before.
    lostSince ??= Date.now();
    if (Date.now() - lostSince < SETTLE_MS) continue;
    lostSince = undefined;
    if (!state.handle && !sentToSignIn) {
      // Some pages do not say who is signed in. The sign-in page does.
      sentToSignIn = true;
      await visit.go(signInUrl(url));
    } else if (!wentBack) {
      wentBack = true;
      await visit.go(url);
    } else {
      throw new PageError(orFailure(state, form ? 'Codeforces shows no submit form for this problem.' : 'Codeforces did not sign you in.'));
    }
  }
  throw new PageError('Codeforces took too long to answer.');
}

/** Signs the given account out, from a page that says who is signed in. False if it is unclear whether that worked. */
export async function leave(visit: Visit, handle: string, pollMs = 150): Promise<boolean> {
  const deadline = Date.now() + ANSWER_MS;
  let pressed = false;
  for (; Date.now() < deadline; await pause(pollMs)) {
    const state = await visit.state();
    if (!state?.ready || state.sent) continue;
    // Someone else may stay signed in.
    if (state.signedOut || (state.handle && !same(state.handle, handle))) return true;
    if (!state.handle) continue;
    if (pressed || !(await visit.run<boolean>('CodeforcesPage.signOut()'))) return false;
    pressed = true;
  }
  return false;
}

/**
 * Fills in the submit form and sends it. Returns the id of the new submission, if the
 * page tells, or nothing if it is unclear whether Codeforces took it.
 */
export async function send(visit: Visit, form: PageForm, pollMs = 150, onCheck = giveUpAfter(PROOF_MS)): Promise<{ id?: number } | undefined> {
  const path = (await visit.state())?.path;
  for (let tries = 1; ; tries++) {
    const answer = await sendOnce(visit, form, pollMs, onCheck, tries > 1);
    if (answer !== REFUSED) return answer;
    // Nothing was taken, so sending it again cannot submit it twice.
    if (tries === TRIES) throw new PageError('Codeforces keeps refusing its own check, so nothing was submitted. Try again in a few minutes.');
    const state = await visit.state();
    // The form usually comes back with a new check.
    if (path && !(state?.hasForm && state.proof !== 'none')) await reopen(visit, new URL(path, HOME).href, pollMs);
  }
}

const REFUSED = Symbol('refused');

async function sendOnce(visit: Visit, form: PageForm, pollMs: number, onCheck: OnCheck, again: boolean): Promise<{ id?: number } | undefined | typeof REFUSED> {
  await scripts(visit, pollMs);
  const { language, exact } = await visit.run<{ language?: string; exact?: boolean }>(`CodeforcesPage.fill(${JSON.stringify(form)})`);
  if (!language) throw new NeedsPerson('Codeforces has no match for this language in its menu. Choose one and press Submit.');
  if (!exact) throw new NeedsPerson('The form could not be filled in completely. Check it and press Submit.');

  let before: string | undefined;
  for (let blocked: number | undefined; ; await pause(pollMs)) {
    await proven(visit, pollMs, onCheck, again);
    before = (await visit.state())?.error;
    // The page may be gone before it can answer. What comes next tells how it went.
    if ((await visit.run<boolean>('CodeforcesPage.press()').catch(() => true)) !== false) break;
    if (['waiting', 'loading'].includes((await visit.state())?.proof ?? '')) continue;
    blocked ??= Date.now();
    if (Date.now() - blocked > BUTTON_MS) throw new NeedsPerson('The Submit button of Codeforces is disabled. Check the form and press Submit.');
  }

  const pressed = Date.now();
  while (Date.now() - pressed < ANSWER_MS) {
    await pause(pollMs);
    let state: PageState | undefined;
    try {
      state = await visit.state();
    } catch {
      return undefined; // The tab was closed, after the fact.
    }
    if (!state?.ready) continue;
    // Until the next page comes, this one still shows what was wrong the last time.
    if (state.sent && state.error === before) continue;
    if (state.proofRefused) return REFUSED;
    if (state.error) throw new PageError(`Codeforces did not take it: ${state.error}`);
    if (state.sent) continue;
    if (state.failure) return undefined;
    if (/\/(my|status)\/?$/.test(state.path)) return { id: state.submissionId };
    if (state.hasForm) throw new NeedsPerson('Codeforces wants you to look at the form. Check it and press Submit.');
  }
  return undefined;
}

/** Waits until the check in the form has passed. With `expected`, Codeforces has already asked for one. */
export async function proven(visit: Visit, pollMs: number, onCheck: OnCheck, expected: boolean, loadMs = LOAD_MS) {
  const started = Date.now();
  for (; ; await pause(pollMs)) {
    const proof = (await visit.state())?.proof ?? 'unclear';
    if (proof === 'passed') return;
    const mayAppear = proof === 'unclear' || (proof === 'none' && expected);
    if (proof === 'loading' && Date.now() - started > loadMs) {
      throw new PageError('The Cloudflare check of Codeforces did not load, so nothing was submitted. Check your connection and try again.');
    }
    if (proof !== 'waiting' && proof !== 'loading' && !(mayAppear && Date.now() - started < APPEAR_MS)) return;
    await onCheck(Date.now() - started);
  }
}

/** Opens the form anew and waits for it. */
async function reopen(visit: Visit, url: string, pollMs: number) {
  await visit.go(url);
  const started = Date.now();
  while (Date.now() - started < ANSWER_MS) {
    const state = await visit.state();
    if (state?.ready && state.hasForm && !state.proofRefused) return;
    await pause(pollMs);
  }
  throw new PageError('Codeforces refused its own check, and its form did not open again. Nothing was submitted.');
}

/** Waits for the page's own scripts, which take part in sending its forms. A slow ad does not hold things up. */
async function scripts(visit: Visit, pollMs: number) {
  const started = Date.now();
  while (Date.now() - started < SCRIPTS_MS && !(await visit.state())?.loaded) await pause(pollMs);
}
