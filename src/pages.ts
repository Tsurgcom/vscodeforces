import { readFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import { UNREACHABLE } from './api';
import { type Account, arrive, HOME, NeedsCheck, type OnCheck, PageError, type PageForm, type PageState, isFormAt, leave, orFailure, send, SETTLE_MS, signInUrl } from './session';
import { readFailedTest } from './failed';
import type { JudgedTest } from './protocol';
import { settings } from './settings';
import { type Opening, type Places, type Tab, TabClosed, TabError, Tabs } from './tab';

export { NeedsPerson, PageError, type PageForm, type PageState } from './session';

export class PageClosed extends PageError {
  constructor() {
    super('The Codeforces tab was closed before it had loaded.');
  }
}

const POLL_MS = 200;
const LOAD_MS = 30_000;
/** Checks usually pass by themselves. After this long, one may need a click. */
const CHECK_MS = 6_000;
/** Some checks only pass on a page in view, so that is where it goes after this long. */
const HIDDEN_CHECK_MS = 10_000;
const PERSON_MS = 10 * 60_000;

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Codeforces pages in VS Code's own browser tabs. The API of Codeforces has no
 * statements or samples and takes no submissions, so these come from the pages.
 */
export class Pages implements vscode.Disposable {
  private readonly tabs: Tabs;
  private readonly reading = new Map<string, Promise<PageState>>();
  private script?: Promise<string>;

  constructor(
    private readonly scriptPath: string,
    places: Places,
  ) {
    this.tabs = new Tabs(places);
  }

  dispose() {
    this.tabs.dispose();
  }

  /** Opens a page for the user to look at. `here` is for those that are about being signed in, which is up to each browser. */
  async show(url: string, here = false) {
    if (!here && settings().get('openPagesIn') === 'external') await vscode.env.openExternal(vscode.Uri.parse(url));
    else await friendly(this.tabs.show(url));
  }

  /** Loads a page in the background and returns what is on it. */
  read(url: string): Promise<PageState> {
    let reading = this.reading.get(url);
    if (!reading) {
      reading = this.load(url).finally(() => this.reading.delete(url));
      this.reading.set(url, reading);
    }
    return reading;
  }

  private async load(url: string): Promise<PageState> {
    const page = await this.open(url);
    try {
      const started = Date.now();
      let deadline = started + LOAD_MS;
      let readySince: number | undefined;
      let shown = false;
      while (Date.now() < deadline) {
        const state = await page.state();
        if (state?.cut) throw new PageError('The page did not load completely. Try again.');
        if (state?.problems.length) return { ...state, shown };
        if (state?.ready) {
          readySince ??= Date.now();
          if (Date.now() - readySince > SETTLE_MS) throw new PageError(explain(state));
        } else {
          readySince = undefined;
        }
        if (state?.checking && !shown && Date.now() - started > CHECK_MS) {
          shown = true;
          deadline = Date.now() + PERSON_MS;
          await page.reveal();
          void vscode.window.showInformationMessage('Codeforces wants to check that you are a person. Finish the check in its tab.');
        }
        await pause(POLL_MS);
      }
      throw new PageError('Codeforces took too long to answer.');
    } finally {
      await page.close();
    }
  }

  /** Signs in without showing Codeforces. */
  async signIn(account: Account): Promise<void> {
    const page = await this.open(HOME, { isForm: true });
    try {
      await arrive(page, HOME, account, false, undefined, true);
    } finally {
      await page.close();
    }
  }

  /** Signs an account out without showing Codeforces. False if it may still be signed in. */
  async signOut(handle: string): Promise<boolean> {
    const page = await this.open(HOME, { isForm: true });
    try {
      return await leave(page, handle);
    } finally {
      await page.close();
    }
  }

  /**
   * Submits without showing Codeforces, unless it has to be in view to check for a person. Then it is
   * sent and gone again once the check has passed. `beforeSending` runs once the form is there and
   * nothing has been sent. Throws `NeedsPerson`, also before that, if it takes the user to send it.
   */
  async submitDirectly(url: string, form: PageForm, account: Account, beforeSending: () => Promise<void>): Promise<{ id?: number } | undefined> {
    const page = await this.open(url, { isForm: true });
    let shownAt: number | undefined;
    let told = false;
    const onCheck: OnCheck = async ms => {
      if (ms < HIDDEN_CHECK_MS) return;
      if (ms > PERSON_MS) throw new NeedsCheck();
      if (shownAt === undefined) {
        await page.reveal();
        shownAt = Date.now();
      } else if (!told && Date.now() - shownAt > CHECK_MS) {
        told = true;
        void vscode.window.showInformationMessage('Codeforces is checking that you are a person. If its page asks for a click, click there. Your solution is submitted right after.');
      }
    };
    try {
      await arrive(page, url, account, true, undefined, false, onCheck);
      await beforeSending();
      return await send(page, form, undefined, onCheck);
    } catch (error) {
      if (error instanceof NeedsCheck) throw new PageError('The check of Codeforces did not pass, so nothing was submitted.');
      throw error;
    } finally {
      await page.close();
    }
  }

  /** The test a submission failed, from its page. Never comes to the front, and gives up instead. */
  async failedTest(url: string, submissionId: number, number: number, account: Account): Promise<JudgedTest | undefined> {
    const page = await this.open(url, { isForm: true });
    try {
      return await readFailedTest(page, url, submissionId, number, account);
    } finally {
      await page.close();
    }
  }

  /**
   * Opens the submit page, waits for the user to sign in if needed, and fills in
   * the form. `beforeFilling` runs while nothing can have been submitted yet.
   */
  async submit(
    url: string,
    form: PageForm,
    beforeFilling: (handle: string | undefined) => Promise<void>,
    onSignIn: () => void,
    focus: boolean,
  ): Promise<{ language?: string; close(): Promise<void> }> {
    const page = await this.open(url, focus ? { isFront: true, focus } : { isForm: true });
    try {
      if (!focus) {
        for (const opened = Date.now(); Date.now() - opened < HIDDEN_CHECK_MS && !(await page.state())?.ready; ) await pause(POLL_MS);
        await page.reveal();
      }
      return await this.fillWhenThere(page, url, form, beforeFilling, onSignIn);
    } catch (error) {
      // The page stays, in case it says more than we understand.
      await page.detach().catch(() => {});
      throw error;
    }
  }

  private async fillWhenThere(
    page: Page,
    url: string,
    form: PageForm,
    beforeFilling: (handle: string | undefined) => Promise<void>,
    onSignIn: () => void,
  ): Promise<{ language?: string; close(): Promise<void> }> {
    const deadline = Date.now() + PERSON_MS;
    let signingIn = false;
    let checkedAccount = false;
    let lostSince: number | undefined;
    while (Date.now() < deadline) {
      const state = await page.state();
      if (state?.hasForm && isFormAt(state.path, url)) {
        await beforeFilling(state.handle);
        const result = await page.run<{ language?: string }>(`CodeforcesPage.fill(${JSON.stringify(form)})`);
        await page.detach();
        return { ...result, close: () => page.close() };
      }
      if (state?.signedOut) {
        lostSince = undefined;
        if (!signingIn) {
          signingIn = true;
          onSignIn();
          if (!state.path.startsWith('/enter')) await page.go(signInUrl(url));
        }
      } else if (state?.ready && !state.path.startsWith('/enter')) {
        // Instead of the form, Codeforces may answer with the page looked at before.
        lostSince ??= Date.now();
        if (Date.now() - lostSince > SETTLE_MS) {
          lostSince = undefined;
          if (signingIn) {
            // Signing in led somewhere else, so go back to the form.
            signingIn = false;
            checkedAccount = true;
            await page.go(url);
          } else if (!state.handle && !checkedAccount) {
            // Some pages do not say who is signed in. The sign-in page does.
            checkedAccount = true;
            await page.go(signInUrl(url));
          } else {
            throw new PageError(orFailure(state, 'Codeforces shows no submit form for this problem.'));
          }
        }
      } else {
        lostSince = undefined;
      }
      await pause(POLL_MS * 2);
    }
    throw new PageError('Stopped waiting for the submit form.');
  }

  private async open(url: string, opening: Opening = {}): Promise<Page> {
    this.script ??= readFile(this.scriptPath, 'utf8');
    const script = await this.script;
    return new Page(await friendly(this.tabs.open(url, opening)), script);
  }
}

/** Why a page has no problem to show. */
export function explain(state: PageState): string {
  const { path, signedOut } = state;
  if (path.startsWith('/enter')) return 'You need to sign in to Codeforces to see this.';
  // Where Codeforces leads for rounds whose statements are also in a file.
  if (path.endsWith('/attachments')) return 'Codeforces has no page with all problems of this round. Open them one at a time.';
  const reason = 'Codeforces showed no problem here. It may not exist, or the round may not have started.';
  return orFailure(state, signedOut ? `${reason} Some problems also need you to sign in.` : reason);
}

/** Turns trouble with the tab into words for the user. */
async function friendly<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof TabClosed) throw new PageClosed();
    if (error instanceof TabError) throw new PageError(error.message);
    throw error;
  }
}

/** A tab with a Codeforces page in it. */
class Page {
  constructor(
    private readonly tab: Tab,
    private readonly script: string,
  ) {}

  /** Runs an expression that uses our page script. */
  async run<T>(expression: string): Promise<T> {
    return JSON.parse((await friendly(this.tab.evaluate(`(() => { ${this.script}\nreturn JSON.stringify(${expression}); })()`))) as string) as T;
  }

  /** What the page shows, or nothing while it moves from one address to the next. */
  async state(): Promise<PageState | undefined> {
    try {
      const state = await this.run<PageState>('CodeforcesPage.read()');
      if (state.offline) throw new PageError(UNREACHABLE);
      return state;
    } catch (error) {
      if (error instanceof PageError) throw error;
      return undefined;
    }
  }

  go = (url: string) => friendly(this.tab.go(url));
  reveal = () => friendly(this.tab.reveal());
  detach = () => this.tab.detach();
  close = () => this.tab.close();
}
