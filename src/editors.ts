import * as vscode from 'vscode';
import { type EditorLayout, type Group, type Side, codeColumn, columnAfter, contestColumn, dragged, isApart, nextMove, opposite, places, questionColumn, rearranged, sideOf } from './layout';
import { settings } from './settings';
import { type Places, isLoading, isOurBrowserTab, isPassing } from './tab';

/** The types of our tabs: the question and the contest, each as a page of its own and as the editor of a file. */
export const STATEMENT_PANEL = 'codeforces.statement';
export const QUESTION_EDITOR = 'codeforces.question';
export const CONTEST_EDITOR = 'codeforces.contest';

const OPEN_FILES = 'openFiles';
/** An empty text that makes a group the active one until there is something to show in it. */
const BLANK = vscode.Uri.parse('codeforces-blank:/Codeforces');
/** How long columns wait for what they were made for. */
const RESERVED_MS = 2_000;
const COLUMNS = ['First', 'Second', 'Third', 'Fourth', 'Fifth', 'Sixth', 'Seventh', 'Eighth'];

const run = <T = unknown>(command: string, ...args: unknown[]) => vscode.commands.executeCommand<T>(command, ...args);
const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
/** VS Code tells what it did a moment after it was asked to. */
export async function until(done: () => boolean, ms = 1_000) {
  for (const end = Date.now() + ms; !done() && Date.now() < end; ) await pause(5);
}

const viewType = ({ input }: vscode.Tab) =>
  input instanceof vscode.TabInputWebview ? input.viewType.replace(/^mainThreadWebview-/, '') : input instanceof vscode.TabInputCustom ? input.viewType : undefined;
export const isQuestion = (tab: vscode.Tab) => [STATEMENT_PANEL, QUESTION_EDITOR].includes(viewType(tab) ?? '');
export const isContest = (tab: vscode.Tab) => viewType(tab) === CONTEST_EDITOR;
const isOurs = (tab: vscode.Tab) => isQuestion(tab) || isContest(tab);
/** A page, and not the editor of a file. */
const isPage = ({ input }: vscode.Tab) => input instanceof vscode.TabInputWebview;
const isOurPage = (tab: vscode.Tab) => isOurs(tab) && isPage(tab);
const isContestPage = (tab: vscode.Tab) => isContest(tab) && isPage(tab);
const fileOf = ({ input }: vscode.Tab) => (input instanceof vscode.TabInputText && input.uri.scheme === 'file' ? input.uri.fsPath : undefined);
/** Whether a file is open as a tab of its own, and not only as one half of a comparison. */
export const isFileOpen = (uri: vscode.Uri) => allTabs().some(({ input }) => input instanceof vscode.TabInputCustom && input.uri.toString() === uri.toString());
const isBlank = ({ input }: vscode.Tab) => input instanceof vscode.TabInputText && input.uri.scheme === BLANK.scheme;
const activeFile = () => vscode.window.activeTextEditor?.document.uri.fsPath;

/** All groups by column, which is not the order VS Code has them in. */
export const allGroups = () => [...vscode.window.tabGroups.all].sort((a, b) => a.viewColumn - b.viewColumn);
export const allTabs = () => allGroups().flatMap(({ tabs }) => tabs);
/** Titles of our pages outside of a group. The `viewColumn` of a page is of no use here: it stays the same when groups before it go. */
export const titlesOutside = (column: number, isOurs: (tab: vscode.Tab) => boolean) =>
  allGroups().flatMap(({ tabs, viewColumn }) => (viewColumn === column ? [] : tabs.filter(tab => isOurs(tab) && isPage(tab)).map(({ label }) => label)));

/** Tabs from before a restart that VS Code has not handed over yet, because nobody has looked at them: those that are none of our `panels`. */
export function sleepingTabs(isKind: (tab: vscode.Tab) => boolean, panels: Iterable<vscode.WebviewPanel>) {
  const tabs = allTabs().filter(tab => isKind(tab) && isPage(tab));
  for (const { title } of panels) {
    const index = tabs.findIndex(({ label }) => label === title);
    if (index >= 0) tabs.splice(index, 1);
  }
  return tabs;
}

/** Closes pages, with the tabs of those that are asleep. */
export async function closePages(panels: vscode.WebviewPanel[], asleep: vscode.Tab[]) {
  const count = allTabs().length - panels.length;
  for (const panel of panels) panel.dispose();
  await until(() => allTabs().length <= count);
  if (asleep.length) await vscode.window.tabGroups.close(asleep, true);
}

/** A tab that goes behind a new question. */
export interface Companion {
  create(column: vscode.ViewColumn): void;
  /** Whether it should be pinned. */
  pin: boolean;
  /** It is there, and pinned if that was possible. */
  done(pinned: boolean): void;
}

/** Pins the active tab, which is the only one that VS Code lets us pin. */
export const pinActive = () => run('workbench.action.pinEditor');

export const questionSide = (): Side => (settings().get('questionSide') === 'right' ? 'right' : 'left');
/** Whether questions only open when the user asks for one, which then goes to the left. */
export const isHidden = () => settings().get('questionSide') === 'hide';

/** Whether the contest has a column of its own, and is not behind the question. */
export const isContestApart = () => settings().get('separateContest', false);

const editorSettings = () => vscode.workspace.getConfiguration('workbench.editor');

interface Host {
  isSolution(file: string): boolean;
  /** Another text editor is active, or a file was opened. */
  onEditor(): void;
  /** The user dragged a question to the other side of the code. */
  onDragged(side: Side): void;
  /** The user dragged the question and the contest apart, or together again. */
  onRearranged(apart: boolean): void;
  /** The last question or solution was closed. */
  onProblemsClosed(): void;
}

/** Keeps the questions on their side of the code. */
export class Editors implements Places, vscode.Disposable {
  /** Set while tabs come and go through us, which says nothing about what the user wants. */
  busy = false;
  private queue: Promise<unknown> = Promise.resolve();
  /** How things were when the user could last have changed them, and before a question went halfway. */
  private last: Group[] = [];
  private before: Group[] = [];
  private looking?: NodeJS.Timeout;
  private waiting?: () => void;
  private emptied?: NodeJS.Timeout;
  private reserved?: NodeJS.Timeout;
  /** Files that are open, and those of them that were just opened. */
  private open: Set<string>;
  private readonly opened = new Set<string>();
  /** The preview that VS Code closed last, and whether that was to show one of our files in its place. */
  private preview?: { uri: vscode.Uri; at: number; replaced: boolean };
  private readonly disposables: vscode.Disposable[];

  constructor(
    private readonly memento: vscode.Memento,
    private readonly host: Host,
  ) {
    const now = this.files();
    // A file that VS Code was started with is open by now, but was not when it was closed.
    this.open = new Set(memento.get<string[]>(OPEN_FILES, now));
    for (const file of now) if (!this.open.has(file)) this.opened.add(file);
    this.remember(now);
    this.disposables = [
      vscode.workspace.registerTextDocumentContentProvider(BLANK.scheme, { provideTextDocumentContent: () => '' }),
      vscode.window.tabGroups.onDidChangeTabs(event => this.onTabs(event)),
      vscode.window.tabGroups.onDidChangeTabGroups(() => this.look()),
    ];
    void this.groups().then(groups => (this.last = this.before = groups));
  }

  dispose() {
    clearTimeout(this.looking);
    clearTimeout(this.emptied);
    clearTimeout(this.reserved);
    for (const disposable of this.disposables) disposable.dispose();
  }

  private files() {
    return allTabs().flatMap(tab => fileOf(tab) ?? []);
  }

  private remember(files: string[]) {
    this.open = new Set(files);
    void this.memento.update(OPEN_FILES, files);
  }

  private onTabs({ opened, closed }: vscode.TabChangeEvent) {
    const news = opened.flatMap(tab => fileOf(tab) ?? []).filter(file => !this.open.has(file));
    for (const file of news) this.opened.add(file);
    for (const { isPreview, input } of closed) if (isPreview && input instanceof vscode.TabInputText) this.preview = { uri: input.uri, at: Date.now(), replaced: false };
    if (this.preview && opened.some(({ input }) => input instanceof vscode.TabInputCustom)) this.preview.replaced = Date.now() - this.preview.at < 100;
    if (opened.length || closed.length) this.remember(this.files());
    if (closed.some(tab => this.isProblem(tab)) && !this.hasProblems()) this.onEmptied();
    // The last group stays when it is empty. If it was locked for our sake, code would open beside it.
    const isEmpty = () => !vscode.window.tabGroups.activeTabGroup.tabs.length;
    if (closed.some(tab => isOurs(tab) || isOurBrowserTab(tab) || isPassing(tab)) && isEmpty()) void this.arrange(async () => isEmpty() && run('workbench.action.unlockEditorGroup'));
    this.look();
    if (!this.busy && news.includes(activeFile() ?? '')) this.host.onEditor();
  }

  /** Whether a file has been opened since this was last asked about it. */
  isNew(file: string) {
    return this.opened.delete(file) && this.open.has(file);
  }

  private isProblem(tab: vscode.Tab) {
    const file = fileOf(tab);
    return isQuestion(tab) || (file !== undefined && this.host.isSolution(file));
  }

  /** Whether any question or solution is open, not counting one file. */
  hasProblems(except?: vscode.Uri) {
    const isOther = ({ input }: vscode.Tab) => !(input instanceof vscode.TabInputCustom) || input.uri.toString() !== except?.toString();
    return allTabs().some(tab => this.isProblem(tab) && isOther(tab));
  }

  /** The solutions that are open. */
  solutions() {
    return this.files().filter(file => this.host.isSolution(file));
  }

  hasSolutions() {
    return allTabs().some(tab => !isQuestion(tab) && this.isProblem(tab));
  }

  /** The next problem may be on its way already. */
  private onEmptied() {
    clearTimeout(this.emptied);
    this.emptied = setTimeout(() => void this.arrange(async () => this.hasProblems() || this.host.onProblemsClosed()), 400);
  }

  /** Does something once the groups can be moved. They can't while the user is in the settings, which VS Code opens above them. */
  whenInFront(work: () => void) {
    this.waiting = work;
    this.look();
  }

  /** Notices when the user drags a question. */
  private look() {
    clearTimeout(this.looking);
    this.looking = setTimeout(async () => {
      const isInFront = (await this.layout()).length > 0;
      const groups = await this.groups();
      if (this.busy) return;
      const { side, halfway } = dragged(this.before, groups);
      if (!halfway) this.before = groups;
      const apart = rearranged(this.last, groups);
      this.last = groups;
      if (side && side !== questionSide() && !isHidden()) this.host.onDragged(side);
      else if (apart !== undefined) this.host.onRearranged(apart);
      if (!isInFront || !this.waiting) return;
      this.waiting();
      this.waiting = undefined;
    }, 150);
  }

  /** The places of the groups by column. With floating windows, only of those in the main window, while it is the active one. */
  private async layout() {
    const all = places(await run<EditorLayout>('vscode.getEditorLayout'));
    const { all: groups, activeTabGroup } = vscode.window.tabGroups;
    return activeTabGroup.viewColumn <= all.length && all.length <= groups.length ? all : [];
  }

  private async groups(): Promise<Group[]> {
    const all = await this.layout();
    return allGroups().map(({ tabs, isActive }, i) => {
      const files = tabs.flatMap(tab => fileOf(tab) ?? []);
      return {
        active: isActive,
        questions: tabs.filter(isQuestion).map(({ label }) => label),
        contests: tabs.filter(isContest).length,
        pages: tabs.filter(tab => isOurBrowserTab(tab) && !isPassing(tab)).length,
        files,
        solutions: files.filter(file => this.host.isSolution(file)),
        tabs: tabs.filter(tab => !isPassing(tab)).length,
        place: all[i],
      };
    });
  }

  /** Opens and moves tabs, one job after the other. Jobs must not wait for each other or for Codeforces. */
  arrange<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.then(async () => {
      const file = activeFile();
      this.busy = true;
      try {
        return await work();
      } finally {
        this.last = this.before = await this.groups();
        this.busy = false;
        if (this.waiting) this.look();
        const now = activeFile();
        if (now && (now !== file || this.opened.has(now))) this.host.onEditor();
      }
    });
    this.queue = result.catch(() => {});
    return result;
  }

  /** Opens a document where the code is, and never over a question. */
  showCode(document: vscode.TextDocument, options: Omit<vscode.TextDocumentShowOptions, 'viewColumn'>) {
    return this.arrange(() => this.placeCode(document, options));
  }

  private async placeCode(document: vscode.TextDocument, options: Omit<vscode.TextDocumentShowOptions, 'viewColumn'>) {
    const groups = await this.groups();
    const isReserved = this.reserved !== undefined && groups.length > 1 && groups.every(({ tabs }) => !tabs);
    const column = isReserved ? (questionSide() === 'left' ? groups.length : 1) : codeColumn(groups, document.uri.fsPath);
    const editor = await vscode.window.showTextDocument(document, { ...options, viewColumn: column ?? groups.length + 1 });
    const question = questionColumn(groups);
    if (!column && question) await this.moveBeside(editor.viewColumn ?? groups.length + 1, question, opposite(questionSide()), true);
    return editor;
  }

  /** Brings up the solution of a problem if it is open somewhere. */
  async reveal(belongs: (file: string) => boolean) {
    for (const { tabs, viewColumn } of allGroups()) {
      const tab = tabs.find(tab => belongs(fileOf(tab) ?? ''));
      if (!tab) continue;
      if (!tab.isActive) await vscode.window.showTextDocument((tab.input as vscode.TabInputText).uri, { viewColumn, preserveFocus: true });
      return;
    }
  }

  openBehind(create: (column: vscode.ViewColumn) => Promise<void>, cover: (column: vscode.ViewColumn) => void) {
    return this.arrange(async () => {
      const questions = await this.questions();
      const groups = allGroups();
      const { viewColumn } = vscode.window.tabGroups.activeTabGroup;
      const isShowing = (column: number | undefined) => {
        const activeTab = column && groups[column - 1]?.activeTab;
        return activeTab && !isLoading(activeTab);
      };
      const column = [questions, viewColumn, ...groups.map(({ viewColumn }) => viewColumn)].find(isShowing);
      if (!column) {
        cover(viewColumn);
        await until(() => vscode.window.tabGroups.activeTabGroup.activeTab !== undefined);
      }
      await create(column ?? viewColumn);
    });
  }

  openBeside(create: (column: vscode.ViewColumn) => Promise<void>) {
    return this.arrange(async () => {
      const groups = await this.groups();
      const column = questionColumn(groups);
      if (column) return create(column);
      // Another one may be open among the code.
      const before = new Set(allTabs());
      await this.addPage(create, undefined, tab => isOurBrowserTab(tab) && !before.has(tab));
    });
  }

  // What follows is for use inside `arrange`.

  /**
   * Makes the columns for a question and its code at once, before anything opens in them. One after
   * the other, everything that is there already would jump about.
   */
  async reserve(withContest: boolean) {
    const { all, activeTabGroup } = vscode.window.tabGroups;
    if (all.length !== 1 || (await this.layout()).length !== 1 || activeTabGroup.tabs.some(tab => isOurPage(tab) || isOurBrowserTab(tab) || isPassing(tab))) return;
    const count = withContest && isContestApart() ? 3 : 2;
    await run('vscode.setEditorLayout', { orientation: 0, groups: Array.from({ length: count }, () => ({})) });
    if (activeTabGroup.tabs.length && questionSide() === 'left') for (let i = 1; i < count; i++) await run('workbench.action.moveActiveEditorGroupRight');
    await until(() => vscode.window.tabGroups.all.length === count);
    clearTimeout(this.reserved);
    this.reserved = setTimeout(() => {
      this.reserved = undefined;
      // Whatever kept the question from opening, nobody wants an empty column.
      void this.arrange(async () => {
        for (const group of allGroups()) if (!group.tabs.length && vscode.window.tabGroups.all.length > 1) await vscode.window.tabGroups.close(group, true);
      });
    }, RESERVED_MS);
  }

  /** Opens the code of a question in the place that VS Code gave to the question's file. */
  async replace(uri: vscode.Uri, document: vscode.TextDocument) {
    const { fsPath } = document.uri;
    const isIt = ({ input }: vscode.Tab) => input instanceof vscode.TabInputCustom && input.uri.toString() === uri.toString();
    const group = allGroups().find(({ tabs }) => tabs.some(isIt));
    const isFree = group?.tabs.every(tab => isIt(tab) || !(isOurs(tab) || isOurBrowserTab(tab)));
    const isElsewhere = allGroups().some(other => other !== group && other.tabs.some(tab => fileOf(tab) === fsPath));
    const options = { preview: group?.tabs.find(isIt)?.isPreview ?? false, preserveFocus: true };
    if (group && isFree && !isElsewhere) await vscode.window.showTextDocument(document, { ...options, viewColumn: group.viewColumn });
    else await this.placeCode(document, options);
    // The question is on its way already.
    await until(() => this.open.has(fsPath));
    this.opened.delete(fsPath);
  }

  /** Moves a group to a side of another one, and returns its new column. It is the active group from then on. */
  private async moveBeside(moving: number, other: number, side: Side, isNew = false): Promise<number> {
    // Every step gets it past one group.
    for (let steps = 2 * vscode.window.tabGroups.all.length; steps > 0; steps--) {
      await this.activate(moving);
      const step = nextMove(await this.layout(), moving, other, side, isNew);
      if (!step || vscode.window.tabGroups.activeTabGroup.viewColumn !== moving) break;
      await run(`workbench.action.moveActiveEditorGroup${step === 'left' ? 'Left' : 'Right'}`);
      const now = vscode.window.tabGroups.activeTabGroup.viewColumn;
      other = columnAfter(other, moving, now);
      moving = now;
    }
    return moving;
  }

  /**
   * Makes a group the active one. The keyboard stays where it is, because the user may be typing or
   * looking through files, as long as the group shows something that can be opened by its address.
   */
  private async activate(column: number) {
    const group = allGroups()[column - 1];
    if (!group || group.isActive) return;
    const input = group.activeTab?.input;
    const options = { viewColumn: column, preserveFocus: true };
    if (input instanceof vscode.TabInputText) await run('vscode.open', input.uri, options);
    else if (input instanceof vscode.TabInputCustom || input instanceof vscode.TabInputNotebook) {
      await run('vscode.openWith', input.uri, input instanceof vscode.TabInputCustom ? input.viewType : input.notebookType, options);
    } else if (COLUMNS[column - 1]) await run(`workbench.action.focus${COLUMNS[column - 1]}EditorGroup`);
  }

  /** Gets the active solution to its side of the question. VS Code opens it with or to the right of a question that is on its own. */
  async separate() {
    const { tabs, activeTab, viewColumn } = vscode.window.tabGroups.activeTabGroup;
    if (!activeTab || !this.host.isSolution(fileOf(activeTab) ?? '')) return;
    // It opened with a contest that was on its own.
    const isIntruder = tabs.length > 1 && tabs.every(tab => tab === activeTab || isContest(tab));
    if (!tabs.some(isQuestion) && !isIntruder) {
      const question = questionColumn(await this.groups());
      if (question && tabs.length === 1) await this.moveBeside(viewColumn, question, opposite(questionSide()));
      return;
    }
    await run('moveActiveEditor', { to: opposite(questionSide()), by: 'group' });
    await until(() => !vscode.window.tabGroups.activeTabGroup.tabs.some(isOurs));
  }

  /**
   * Opens a page with `create`, on the questions' side of the code. Only the active tab can be pinned and only the
   * active group can be moved, so that group is made active first by opening an empty text in it.
   */
  async addPage(create: (column: vscode.ViewColumn) => void, behind?: Companion, isKind = isOurPage, onTop?: () => Promise<unknown>) {
    const code = this.files().includes(activeFile() ?? '') && vscode.window.activeTextEditor!.document;
    await this.placePage(create, behind, isKind, onTop);
    // With a low `workbench.editor.limit`, VS Code has just closed the code to make room.
    if (code && editorSettings().get('limit.enabled') && !this.files().includes(code.uri.fsPath)) {
      await this.placeCode(code, { preview: false });
      await this.reopened(code.uri);
    }
  }

  private async placePage(create: (column: vscode.ViewColumn) => void, behind: Companion | undefined, isKind: (tab: vscode.Tab) => boolean, onTop?: () => Promise<unknown>) {
    const groups = await this.groups();
    const stay = groups.findIndex(({ active }) => active) + 1;
    const code = codeColumn(groups);
    const isEmpty = code !== undefined && !groups[code - 1].tabs;
    const isContestOnly = isKind === isContestPage && isContestApart();
    const column = (isContestOnly ? contestColumn(groups) : questionColumn(groups, isKind === isOurPage && isContestApart())) ?? (isEmpty ? code : undefined);
    // What a new group goes beside: the code, or for a contest the question that is there already.
    const other = (isContestOnly ? questionColumn(groups, true) : undefined) ?? code;
    const empties = groups.flatMap(({ tabs }, i) => (tabs ? [] : i + 1));
    // The contest goes to the far end, and the question beside the code.
    const empty = (isContestOnly === (questionSide() === 'left') ? empties[0] : empties.at(-1)) ?? 0;
    /** Returns whether the page is in the active group, and on top there. */
    const open = async (create: (column: vscode.ViewColumn) => void, column: vscode.ViewColumn, isKind: (tab: vscode.Tab) => boolean) => {
      const count = allTabs().length;
      create(column);
      const isShown = () => {
        const { activeTab } = vscode.window.tabGroups.activeTabGroup;
        return allTabs().length > count && activeTab !== undefined && isKind(activeTab);
      };
      await until(isShown);
      return isShown();
    };
    const add = async (target: vscode.ViewColumn) => {
      if (behind) {
        const pinned = behind.pin && (await open(behind.create, target, tab => isContest(tab) && isPage(tab)));
        if (pinned) await pinActive();
        else if (!behind.pin) behind.create(target);
        behind.done(pinned);
      }
      if (!(await open(create, target, isKind))) return;
      await onTop?.();
      if (column === undefined || isEmpty) await this.lock();
    };
    if (column === stay) return add(column);
    if (column && !behind?.pin) {
      behind?.create(column);
      behind?.done(false);
      return create(column);
    }
    // Without code, the keyboard would not come back from the other group.
    if (!this.files().length) {
      const target = column || empty || groups.length + 1;
      const count = allTabs().length;
      behind?.create(target);
      behind?.done(false);
      create(target);
      await until(() => allTabs().length > count);
      if (column) return;
      // The new group can't be moved, but the others can.
      const contest = isContestApart() && !isContestOnly ? contestColumn(groups) : undefined;
      if (other) await this.moveBeside(other, target, opposite(questionSide()));
      else if (contest === stay) await this.moveBeside(contest, target, questionSide());
      return;
    }
    // A new group is put at the very end, which would be in a floating window if there is one.
    const isFloating = !column && !empty && (await this.layout()).length < groups.length;
    if (isFloating) await this.activate(code!);
    await run('vscode.open', BLANK, { viewColumn: column || empty || (isFloating ? vscode.ViewColumn.Beside : groups.length + 1), preserveFocus: true });
    const opened = column ?? vscode.window.tabGroups.activeTabGroup.viewColumn;
    const isNew = vscode.window.tabGroups.all.length > groups.length;
    let viewColumn = opened;
    let back = isNew && stay >= opened ? stay + 1 : stay;
    if (isNew && other === code && editorSettings().get('openSideBySideDirection') === 'down') {
      // Out of a column of groups, only the one that moves keeps the keyboard, so that has to be the code.
      const moved = await this.moveBeside(code!, opened, opposite(questionSide()));
      viewColumn = columnAfter(opened, code!, moved);
      back = columnAfter(back, code!, moved);
      await this.activate(viewColumn);
    } else if (!column && (isNew || empty)) {
      viewColumn = await this.moveBeside(opened, other!, questionSide(), isNew);
      back = columnAfter(back, opened, viewColumn);
    }
    await add(viewColumn);
    await vscode.window.tabGroups.close(allTabs().filter(isBlank), true);
    await this.activate(back);
  }

  /** Opens a contest with `create`: with the questions, or beside the code. With neither of them open, right here. */
  async addContest(create: (column: vscode.ViewColumn) => void) {
    if (this.hasProblems()) await this.addPage(create, undefined, isContestPage);
    else create(vscode.window.tabGroups.activeTabGroup.viewColumn);
  }

  /** Opens a contest in a column of its own, on the far side of the question. */
  async addContestApart({ create, pin, done }: Companion) {
    let pinned = false;
    await this.addPage(create, undefined, isContestPage, async () => {
      if (!pin) return;
      await pinActive();
      pinned = true;
    });
    done(pinned);
  }

  /** Whether the contest is where the settings want it, as far as it is open along with a question. */
  async isContestInPlace() {
    return [undefined, isContestApart()].includes(isApart(await this.groups()));
  }

  /** Keeps other files out of a group that the user has just made for one of our tabs. */
  async lockOurs() {
    if (vscode.window.tabGroups.activeTabGroup.tabs.every(isOurs)) await this.lock();
  }

  /** Keeps other files out of the group, unless the user has turned that off. */
  private async lock() {
    const locks = editorSettings().get<Record<string, boolean>>('autoLockGroups');
    if (locks?.[`mainThreadWebview-${STATEMENT_PANEL}`] !== false) await run('workbench.action.lockEditorGroup');
  }

  /** The group of the questions. */
  async questions() {
    return questionColumn(await this.groups());
  }

  /** Moves the questions to the side they belong on. Returns the column that all of them go to. */
  async changeSide(): Promise<number | undefined> {
    const groups = await this.groups();
    const code = codeColumn(groups);
    const isDone = ({ questions, place }: Group) => questions.length > 0 && code !== undefined && sideOf(place, groups[code - 1].place) === questionSide();
    const done = groups.findIndex(isDone) + 1;
    const question = questionColumn(groups);
    if (done || !question || !code || question === code) return done || undefined;
    const stay = groups.findIndex(({ active }) => active) + 1;
    // The code can be made active without a trace, and the question only if it is that already.
    const [moving, other, side] = stay === question ? [question, code, questionSide()] : [code, question, opposite(questionSide())];
    const now = await this.moveBeside(moving, other, side);
    if (stay !== moving) await this.activate(columnAfter(stay, moving, now));
    return columnAfter(question, moving, now);
  }

  /** Closes the tab that VS Code opened for a file, and brings back the preview that had to go for it. */
  async withdraw(uri: vscode.Uri, panel: vscode.WebviewPanel) {
    const isIt = ({ input }: vscode.Tab) => input instanceof vscode.TabInputCustom && input.uri.toString() === uri.toString();
    const viewColumn = allGroups().find(({ activeTab }) => activeTab && isIt(activeTab))?.viewColumn;
    const { preview } = this;
    if (viewColumn && preview?.replaced) {
      preview.replaced = false;
      // First, because the group may close with its last tab.
      await vscode.window.showTextDocument(preview.uri, { viewColumn, preserveFocus: true, preview: true });
      await this.reopened(preview.uri);
    }
    panel.dispose();
    await until(() => !allTabs().some(isIt));
  }

  /** A file that we closed and opened was open all along, as far as the user can tell. */
  private async reopened({ fsPath }: vscode.Uri) {
    await until(() => this.open.has(fsPath));
    this.opened.delete(fsPath);
  }
}
