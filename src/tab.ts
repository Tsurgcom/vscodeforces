import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as vscode from 'vscode';
import { UNREACHABLE } from './api';

/*
 * Drives one of VS Code's own browser tabs. The tab opens in the background, and
 * VS Code's built-in JavaScript debugger attaches to it and shares its connection
 * (see CDP_SHARE.md in vscode-js-debug). All of this is open to any extension, so
 * it needs no permission and no restart.
 */

const DEBUGGER = 'ms-vscode.js-debug';
/** Marks the debug sessions that belong to us. */
const MARK = '__codeforcesTab';

/** Keeps the debug toolbar, the coloured status bar and the debug view out of sight. */
const QUIET = {
  noDebug: true,
  suppressDebugToolbar: true,
  suppressDebugStatusbar: true,
  suppressDebugView: true,
  suppressSaveBeforeStart: true,
} satisfies vscode.DebugSessionOptions;

const pause = (ms: number) => new Promise<undefined>(resolve => setTimeout(resolve, ms));

/** Codeforces has no dark version, and a white page in a dark editor hurts the eyes. */
const DARK = `if (window === top) {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync('html { background: #fff; filter: invert(.9) hue-rotate(180deg); } img, video, iframe { filter: invert(1) hue-rotate(180deg); }');
  document.adoptedStyleSheets = [sheet];
}`;
const isDark = () => [vscode.ColorThemeKind.Dark, vscode.ColorThemeKind.HighContrast].includes(vscode.window.activeColorTheme.kind);
/** Blank, and not white in a dark editor either. */
const emptyPage = () => (isDark() ? 'data:text/html,<title>Codeforces</title><html style="background:%23181818">' : 'about:blank');

export class TabError extends Error {}
export class TabClosed extends TabError {}

interface Reply {
  id?: number;
  result?: any;
  error?: { message: string };
}

export class Tabs implements vscode.Disposable {
  /** Our debug sessions, and those started by the page: its frames and workers. */
  private readonly sessions = new Map<string, vscode.DebugSession>();
  private readonly pages = new Map<string, (session: vscode.DebugSession) => void>();
  private readonly disposables: vscode.Disposable[];
  private queue: Promise<unknown> = Promise.resolve();

  constructor() {
    this.disposables = [
      vscode.debug.registerDebugConfigurationProvider('pwa-editor-browser', {
        resolveDebugConfiguration: (folder, config) => {
          // The debugger starts a session of its own for everything in the tab, without
          // our options. Start it again with them.
          const parent = this.sessions.get(config.__parentId);
          if (!parent || config[MARK]) return config;
          setTimeout(() => {
            const options = { ...QUIET, parentSession: parent, consoleMode: vscode.DebugConsoleMode.MergeWithParent, lifecycleManagedByParent: true };
            const mine = { ...config, [MARK]: parent.configuration[MARK], suppressMultipleSessionWarning: true };
            vscode.debug.startDebugging(folder, mine, options).then(undefined, () => {});
          });
          return undefined;
        },
      }),
      vscode.debug.registerDebugAdapterTrackerFactory('pwa-editor-browser', {
        createDebugAdapterTracker: session => {
          const mark = session.configuration[MARK];
          if (!mark) return undefined;
          this.sessions.set(session.id, session);
          if (session.configuration.__browserTargetType === 'page') this.pages.get(mark)?.(session);
          return undefined;
        },
      }),
      vscode.debug.onDidTerminateDebugSession(session => this.sessions.delete(session.id)),
    ];
  }

  dispose() {
    for (const session of this.sessions.values()) if (!session.parentSession) void vscode.debug.stopDebugging(session);
    for (const disposable of this.disposables) disposable.dispose();
  }

  /**
   * Opens an address. `account` says that it matters who is signed in, which now and then
   * takes a tab in front; `quiet` would rather fail. One at a time, because a new tab is told apart by being blank.
   */
  open(url: string, background: boolean, account = !background, quiet = false): Promise<Tab> {
    const opening = this.queue.then(() => this.openNow(url, background, account, quiet));
    this.queue = opening.catch(() => {});
    return opening;
  }

  private async openNow(url: string, background: boolean, account: boolean, quiet: boolean): Promise<Tab> {
    if (!vscode.extensions.getExtension(DEBUGGER)) {
      throw new TabError('Turn on the built-in extension “JavaScript Debugger” to load Codeforces pages.');
    }
    const before = browserTabs();
    let tab: vscode.Tab | undefined;
    const watcher = vscode.window.tabGroups.onDidChangeTabs(({ opened }) => (tab ??= opened.find(isBrowserTab)));
    const mark = randomUUID();
    const page = new Promise<vscode.DebugSession>(resolve => this.pages.set(mark, resolve));
    let file: string | undefined;
    const options = { background, preserveFocus: background, preview: false };
    const opened = async () => {
      for (let i = 0; i < 40 && !tab; i++) await pause(25);
      if (!tab) throw new TabError('VS Code did not open a browser tab.');
      return tab;
    };
    try {
      const resource = vscode.Uri.from({ scheme: 'vscode-browser', path: `/${randomUUID()}` });
      await vscode.commands.executeCommand('vscode.open', resource, options);
      const blank = await opened();
      let target: { request: string; url?: string; urlFilter?: string } = { request: 'attach', urlFilter: 'about:blank' };
      if (before.some(({ label }) => label === blank.label || label === 'about:blank')) {
        // With another blank tab around, the debugger would ask which one is meant.
        await closeTab(blank);
        tab = undefined;
        if (!account) {
          // A page of our own has an address like no other.
          file = join(tmpdir(), `codeforces-${mark}.html`);
          await writeFile(file, '<!doctype html><title>Codeforces</title>');
          const uri = vscode.Uri.file(file);
          await vscode.commands.executeCommand('vscode.openWith', uri, 'workbench.editor.browser', options);
          await opened();
          target = { request: 'attach', urlFilter: uri.toString() };
        } else {
          // Tabs that show a file forget who is signed in, so this one has to be a new one.
          // The debugger can only open those in front.
          if (quiet) throw new TabError('Another blank browser tab is open.');
          target = { request: 'launch', url: emptyPage() };
        }
      }
      const starting = vscode.debug.startDebugging(
        undefined,
        {
          type: 'editor-browser',
          ...target,
          name: 'Codeforces',
          sourceMaps: false,
          skipFiles: ['**'],
          internalConsoleOptions: 'neverOpen',
          suppressMultipleSessionWarning: true,
          [MARK]: mark,
        },
        QUIET,
      );
      // It waits for as long as the debugger has a question, and every other page waits with it.
      const started = await Promise.race([starting, pause(20_000)]);
      const session = started && (await Promise.race([page, pause(10_000)]));
      if (!session || !tab) throw new TabError('VS Code could not connect to its browser tab.');
      const connected = await Tab.connect(tab, session);
      if (!background) {
        if (isDark()) await connected.darken();
      } else if (target.request === 'launch' && tab.isActive && tab.group.isActive) {
        // Out of sight again, before there is anything to see.
        await vscode.commands.executeCommand('workbench.action.openPreviousRecentlyUsedEditorInGroup');
      }
      await connected.go(url);
      return connected;
    } catch (error) {
      if (tab) await closeTab(tab);
      for (const session of this.sessions.values()) {
        if (session.configuration[MARK] === mark && !session.parentSession) void vscode.debug.stopDebugging(session);
      }
      throw error;
    } finally {
      watcher.dispose();
      this.pages.delete(mark);
      if (file) await rm(file, { force: true });
    }
  }
}

/** Browser tabs are the only ones VS Code gives no details about, next to a few of its own. */
const isBrowserTab = (tab: vscode.Tab) => tab.input === undefined;
const browserTabs = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(isBrowserTab);

async function closeTab(tab: vscode.Tab) {
  // Closing a tab that is already gone is not a problem worth reporting.
  await Promise.resolve(vscode.window.tabGroups.close(tab, true)).catch(() => {});
}

/** One open tab, spoken to over the Chrome DevTools Protocol. */
export class Tab {
  private nextId = 0;
  private readonly waiting = new Map<number, (reply: Reply) => void>();
  private closed = false;

  private constructor(
    private readonly tab: vscode.Tab,
    private readonly session: vscode.DebugSession,
    private readonly socket: WebSocket,
  ) {
    socket.onmessage = ({ data }) => {
      const reply = JSON.parse(String(data)) as Reply;
      if (reply.id !== undefined) this.waiting.get(reply.id)?.(reply);
    };
    socket.onclose = () => {
      this.closed = true;
      watcher.dispose();
      for (const answer of this.waiting.values()) answer({});
    };
    // The debugger keeps this connection when its tab is gone, and answers everything with an error.
    const watcher = vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
      if (closed.some(isBrowserTab)) void this.checkClosed();
    });
  }

  /** Asks the page itself: a tab that moves to another group is closed there and opened here. */
  private async checkClosed() {
    const { message } = await this.send('Runtime.evaluate', { expression: '1' }).catch((error: Error) => error);
    if (/connection is closed|no answer/i.test(message ?? '')) this.socket.close();
  }

  static async connect(tab: vscode.Tab, session: vscode.DebugSession): Promise<Tab> {
    // The session answers once it has finished starting.
    for (let i = 0; i < 40; i++) {
      const asked = vscode.commands.executeCommand<{ host: string; port: number; path?: string }>('extension.js-debug.requestCDPProxy', session.id);
      const proxy = await Promise.race([Promise.resolve(asked).catch(() => undefined), pause(1_000)]);
      if (proxy) {
        const socket = new WebSocket(`ws://${proxy.host}:${proxy.port}${proxy.path ?? ''}`);
        await new Promise<void>((resolve, reject) => {
          socket.onopen = () => resolve();
          socket.onerror = () => reject(new TabError('VS Code could not connect to its browser tab.'));
        });
        return new Tab(tab, session, socket);
      }
      await pause(50);
    }
    throw new TabError('VS Code could not connect to its browser tab.');
  }

  private async send(method: string, params: object = {}): Promise<any> {
    if (this.closed) throw new TabClosed();
    const id = ++this.nextId;
    const reply = await new Promise<Reply>(resolve => {
      const timer = setTimeout(() => resolve({ error: { message: `${method} got no answer` } }), 10_000);
      this.waiting.set(id, value => {
        clearTimeout(timer);
        resolve(value);
      });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
    this.waiting.delete(id);
    if (this.closed) throw new TabClosed();
    if (reply.error) throw new Error(reply.error.message);
    return reply.result;
  }

  async go(url: string) {
    const { errorText } = await this.send('Page.navigate', { url });
    // Moving on to another address before this one has loaded also ends up here.
    if (errorText && errorText !== 'net::ERR_ABORTED') throw new TabError(UNREACHABLE);
  }

  /** Shows every page from here on in dark colours. */
  async darken() {
    // A tab that has never had a page does not answer.
    await this.go(emptyPage());
    await this.send('Page.addScriptToEvaluateOnNewDocument', { source: DARK });
  }

  /** Runs an expression in the page and returns its value. */
  async evaluate(expression: string): Promise<unknown> {
    const { result, exceptionDetails } = await this.send('Runtime.evaluate', { expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  /** Lets go of the page and leaves the tab open. */
  async detach() {
    this.socket.close();
    await vscode.debug.stopDebugging(this.session.parentSession ?? this.session);
  }

  async close() {
    this.socket.close();
    await closeTab(this.tab);
  }
}
