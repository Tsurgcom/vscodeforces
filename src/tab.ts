import { randomUUID } from 'node:crypto';
import * as vscode from 'vscode';
import { filterFor, isSamePage } from './addresses';
import { UNREACHABLE } from './api';

/*
 * Drives VS Code's own browser tabs. A tab that loads something opens behind others,
 * and VS Code's built-in JavaScript debugger attaches to it and shares its connection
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
/** What a new tab is called until it has a page. */
const TITLE = 'Codeforces';
/** Not white in a dark editor either. With the id of its tab in the address, the debugger can tell which one is meant. */
const emptyPage = (id = '') => `data:text/html,<title>${TITLE}</title><html style="background:%23${isDark() ? '181818' : 'fff'}"><!--${id}-->`;

const COVER = 'codeforces.loading';

const COLUMNS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth'];
/** Gives a group the keyboard. */
export const focusGroup = async (column: vscode.ViewColumn) => {
  if (COLUMNS[column - 1]) await vscode.commands.executeCommand(`workbench.action.focus${COLUMNS[column - 1]}EditorGroup`);
};

/** Tabs that load something out of sight, with the address they were opened for. */
const loading = new Map<vscode.Tab, string>();
const ours = new WeakSet<vscode.Tab>();
const isCover = ({ input }: vscode.Tab) => input instanceof vscode.TabInputWebview && input.viewType.endsWith(COVER);
export const isLoading = (tab: vscode.Tab) => loading.has(tab);
/** A tab that is gone in a moment, and that the user need not know of. */
export const isPassing = (tab: vscode.Tab) => loading.has(tab) || isCover(tab);
/** Whether we opened a browser tab. After a restart, nobody knows. */
export const isOurBrowserTab = (tab: vscode.Tab) => ours.has(tab);

export interface Opening {
  /** With the questions, and not behind other tabs. */
  isFront?: boolean;
  /** Gives it the keyboard as well. */
  focus?: boolean;
  /** It is about to fill in a form, so out of sight the page stays exactly as Codeforces made it. */
  isForm?: boolean;
}

type Create = (column: vscode.ViewColumn) => Promise<void>;

/** Where tabs go. */
export interface Places {
  /** Opens a tab out of sight. The only tab of a group is always in view, so if there is no other, `cover` opens one first. */
  openBehind(create: Create, cover: (column: vscode.ViewColumn) => void): Promise<void>;
  /** Opens a tab with the questions. */
  openBeside(create: Create): Promise<void>;
}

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
  private readonly covers = new Set<vscode.WebviewPanel>();

  constructor(private readonly places: Places) {
    this.disposables = [
      vscode.window.tabGroups.onDidChangeTabs(({ closed }) => {
        if (!closed.length) return;
        closed.forEach(tab => loading.delete(tab));
        // The user closed what was in front of them.
        for (const tab of loading.keys()) if (tab.isActive) this.cover(tab.group.viewColumn);
        this.uncover();
      }),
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
    for (const disposable of [...this.disposables, ...this.covers]) disposable.dispose();
  }

  /** Puts a page of our own in a group, so that VS Code does not show the one that is loading. */
  private cover(column: vscode.ViewColumn) {
    const panel = vscode.window.createWebviewPanel(COVER, TITLE, { viewColumn: column, preserveFocus: true });
    panel.webview.html = '<p role="status">Loading from Codeforces…</p>';
    this.covers.add(panel);
    panel.onDidDispose(() => this.covers.delete(panel));
  }

  private uncover() {
    if (!loading.size) for (const panel of this.covers) panel.dispose();
  }

  /** Opens a tab for `url`, behind the others or with the questions. There, it only gets in front if there is no other tab or if it `isFront`. */
  private async create(id: string, url: string, address: string, place: 'openBehind' | 'openBeside', isFront = false): Promise<vscode.Tab> {
    let tab: vscode.Tab | undefined;
    let opening: Promise<void> | undefined;
    // One at a time, or they could be mixed up.
    const open = async (column: vscode.ViewColumn) => {
      const watcher = vscode.window.tabGroups.onDidChangeTabs(({ opened }) => {
        const found = tab ? undefined : opened.find(tab => isBrowserTab(tab) && tab.label === TITLE);
        if (!found) return;
        tab = found;
        ours.add(tab);
        if (place === 'openBehind') loading.set(tab, address);
      });
      try {
        await openBrowser(id, column, { inactive: !isFront, preserveFocus: true }, url);
        for (let i = 0; i < 40 && !tab; i++) await pause(25);
      } finally {
        watcher.dispose();
      }
    };
    await this.places[place](column => (opening = open(column)), column => this.cover(column));
    await opening;
    if (!tab) throw new TabError('VS Code did not open a browser tab.');
    if (loading.has(tab) && tab.isActive) this.cover(tab.group.viewColumn);
    return tab;
  }

  /** Brings a tab from behind the others to where the questions are, and returns the tab it is then. */
  private async bringUp(id: string, from: vscode.Tab): Promise<vscode.Tab> {
    let tab = from;
    loading.delete(from);
    const watcher = vscode.window.tabGroups.onDidChangeTabs(({ opened }) => {
      for (const found of opened) if (isBrowserTab(found)) ours.add((tab = found));
    });
    try {
      await this.places.openBeside(column => openBrowser(id, column, { preserveFocus: true }));
    } finally {
      watcher.dispose();
    }
    if (tab !== from) await closeTab(from);
    this.uncover();
    return tab;
  }

  /** Shows a page to the user: in the tab that has it open, or else in a new one. */
  async show(url: string) {
    const id = randomUUID();
    const filter = filterFor(url);
    const mayBeOpen = browserTabs().some(tab => !loading.has(tab)) && ![...loading.values()].some(address => isSamePage(address, url));
    if (!filter || !mayBeOpen) {
      const tab = await this.create(id, url, url, 'openBeside', true);
      return openBrowser(id, tab.group.viewColumn);
    }
    // Only VS Code knows the addresses. It brings the first tab with this one to the front, and
    // opens one in a place of its own if there is none. So the new one is there before it looks.
    const tab = await this.create(id, url, url, 'openBeside');
    // With an address, it loads the page once more, which only helps to get to a certain place on it.
    await vscode.commands.executeCommand('workbench.action.browser.open', { reuseUrlFilter: filter, url: url.includes('#') ? url : undefined });
    // The only tab of a group is always on top there, so the group counts as well.
    const isIt = () => tab.isActive && tab.group.isActive;
    for (let i = 0; i < 6 && !isIt(); i++) await pause(25);
    if (isIt()) return;
    const { activeTab } = vscode.window.tabGroups.activeTabGroup;
    if (activeTab && isBrowserTab(activeTab)) ours.add(activeTab);
    await closeTab(tab);
  }

  /** Opens an address in a tab that we can talk to. */
  async open(url: string, { isFront = false, focus = false, isForm = false }: Opening): Promise<Tab> {
    if (!vscode.extensions.getExtension(DEBUGGER)) {
      throw new TabError('Turn on the built-in extension “JavaScript Debugger” to load Codeforces pages.');
    }
    const id = randomUUID();
    const page = new Promise<vscode.DebugSession>(resolve => this.pages.set(id, resolve));
    let tab: vscode.Tab | undefined;
    try {
      tab = await this.create(id, emptyPage(id), url, isFront ? 'openBeside' : 'openBehind', isFront);
      if (focus) await openBrowser(id, tab.group.viewColumn);
      const starting = vscode.debug.startDebugging(
        undefined,
        {
          type: 'editor-browser',
          request: 'attach',
          urlFilter: `*${id}*`,
          name: 'Codeforces',
          sourceMaps: false,
          skipFiles: ['**'],
          internalConsoleOptions: 'neverOpen',
          suppressMultipleSessionWarning: true,
          [MARK]: id,
        },
        QUIET,
      );
      // It waits for as long as the debugger has a question.
      const started = await Promise.race([starting, pause(20_000)]);
      const session = started && (await Promise.race([page, pause(10_000)]));
      if (!session) throw new TabError('VS Code could not connect to its browser tab.');
      const connected = await Tab.connect(tab, session, from => this.bringUp(id, from));
      if (isDark() && (isFront || !isForm)) await connected.darken();
      await connected.go(url);
      return connected;
    } catch (error) {
      if (tab) await closeTab(tab);
      for (const session of this.sessions.values()) {
        if (session.configuration[MARK] === id && !session.parentSession) void vscode.debug.stopDebugging(session);
      }
      throw error;
    } finally {
      this.pages.delete(id);
    }
  }
}

/**
 * Opens a browser tab, or brings up the one with that id. The API for this is not open to extensions
 * yet, and `vscode.open` takes no address, so this uses the command behind that one.
 */
async function openBrowser(id: string, column: vscode.ViewColumn, options: { inactive?: boolean; preserveFocus?: boolean } = {}, url?: string) {
  const resource = vscode.Uri.from({ scheme: 'vscode-browser', path: `/${id}` });
  // The command counts columns from 0.
  await vscode.commands.executeCommand('_workbench.open', resource, [column - 1, { ...options, pinned: true, ...(url && { viewState: { url, title: TITLE } }) }]);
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
  /** Where the user was before the page came into view, for as long as we use it. */
  private home?: vscode.TabGroup;
  private guard?: vscode.Disposable;

  private constructor(
    private tab: vscode.Tab,
    private readonly session: vscode.DebugSession,
    private readonly socket: WebSocket,
    private readonly bringUp: (tab: vscode.Tab) => Promise<vscode.Tab>,
  ) {
    socket.onmessage = ({ data }) => {
      const reply = JSON.parse(String(data)) as Reply;
      if (reply.id !== undefined) this.waiting.get(reply.id)?.(reply);
    };
    socket.onclose = () => {
      this.closed = true;
      watcher.dispose();
      this.guard?.dispose();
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

  static async connect(tab: vscode.Tab, session: vscode.DebugSession, bringUp: (tab: vscode.Tab) => Promise<vscode.Tab>): Promise<Tab> {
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
        return new Tab(tab, session, socket, bringUp);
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

  /** Shows the page and leaves the keyboard where it is. */
  async reveal() {
    if (isDark()) {
      await this.send('Page.addScriptToEvaluateOnNewDocument', { source: DARK });
      await this.evaluate(`{ ${DARK} }`);
    }
    this.home = vscode.window.tabGroups.activeTabGroup;
    this.tab = await this.bringUp(this.tab);
    this.guard ??= vscode.window.tabGroups.onDidChangeTabGroups(() => void this.handBack());
    await this.handBack();
  }

  /** VS Code gives a page the keyboard when it comes into view and whenever it loads. Only a click in it should do that. */
  private async handBack() {
    const { activeTabGroup } = vscode.window.tabGroups;
    if (activeTabGroup !== this.tab.group) this.home = activeTabGroup;
    else if (this.home !== activeTabGroup && !(await this.evaluate('navigator.userActivation.isActive').catch(() => false))) await this.goHome();
  }

  private async goHome() {
    const { all, activeTabGroup } = vscode.window.tabGroups;
    if (this.home && this.home !== activeTabGroup && all.includes(this.home)) await focusGroup(this.home.viewColumn);
  }

  /** Lets go of the page and leaves the tab open. */
  async detach() {
    this.guard?.dispose();
    this.socket.close();
    await vscode.debug.stopDebugging(this.session.parentSession ?? this.session);
  }

  async close() {
    const hasKeyboard = this.home !== undefined && this.tab.isActive && this.tab.group.isActive;
    this.guard?.dispose();
    this.socket.close();
    await closeTab(this.tab);
    if (hasKeyboard) await this.goHome();
  }
}
