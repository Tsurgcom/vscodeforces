import { mkdir, readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import * as vscode from 'vscode';
import { Accounts } from './accounts';
import { Api, type ApiContest, type RoundProblem, type ApiSubmission, UNREACHABLE, failedTest } from './api';
import { filesOf, merge } from './bundle';
import { Catalog } from './catalog';
import { ContestPages } from './contestPages';
import { ContestTree, contestIdOf, duration, isOver, dateOf } from './contests';
import { CONTEST_EDITOR, Editors, QUESTION_EDITOR, STATEMENT_PANEL, isFileOpen, isHidden, isContestApart } from './editors';
import { chooseFolder } from './folder';
import { asksForReals } from './checker';
import { helperTemplate } from './helper-templates';
import { HelperError, type Helpers, ROLES, type Role, findHelpers, helperPath, parseHelper } from './helpers';
import { type Program, check, interact } from './judging';
import type { Merged } from './includes';
import { TestDebugger } from './debug';
import { canDebug } from './debuggers';
import { create } from './files';
import { type Language, fillTemplate, isInstalled, languageForFile, resolveLanguages, toolOf } from './languages';
import { Library } from './library';
import type { PageLoad, PickedProblems, ProblemsAction, ProblemsMessage, ProblemsState, QuestionMenu, SolveMessage, SolveRequest, SolveState, StatementContext, StatementMessage, ContestMessage, ContestState, StressPart } from './messages';
import {
  type Problem,
  type ProblemRef,
  type RunState,
  type SubmissionState,
  type TestCase,
  type TestResult,
  contestUrl,
  isGym,
  isRejected,
  parseContestId,
  plain,
  parseProblemRef,
  problemHeading,
  problemId,
  problemUrl,
  moveTests,
  renameTest,
  stepTests,
  testNames,
} from './model';
import { Outgoing } from './outgoing';
import { describe } from './question';
import { NeedsPerson, PageClosed, PageError, type PageState, Pages, explain } from './pages';
import { ReviewList } from './review';
import { describeProblem } from './rounds';
import { type Brought, type JudgeTests, bringBack } from './protocol';
import { CompileError, build, runAll, runTest } from './runner';
import { changeSetting, settings } from './settings';
import { resized, within } from './values';
import { testVerdict } from './verdict';
import { RoundStarter } from './starter';
import { expandHome, inspectFolder } from './paths';
import { Statements, isSingle } from './statement';
import { type ContestRecord, QUESTION, Store, isByContest, newTestId, parseQuestion, writeNotes } from './store';
import { type Account, HOME, type PageForm } from './session';
import { Batch, SUBMIT_AT_MOST, agreement } from './batch';
import { ASK_ABOVE, AT_MOST, byContest, lines, named } from './several';
import { findShape, misfit } from './shape';
import { checkBrute, stress } from './stress';
import { SubmissionTracker } from './submissions';
import { SidebarView } from './webview';

const DEFAULT_TIME_LIMIT = 2000;
const OUTPUT_SCHEME = 'codeforces-output';
/** Someone who has done nothing in VS Code for this long is not in the middle of something. */
const IDLE_MS = 10 * 60_000;

/** Submissions without a verdict yet, so that a restart does not lose it. */
const JUDGING = 'codeforces.judging';
const FILTER_TAGS = 'filterTags';
/** After this long, a verdict is no news. */
const NEWS_MS = 3600_000;

interface Judging {
  handle: string;
  /** The submission is newer than this one. */
  baseline: number;
  at: number;
}

/** What VS Code passes on from the row of the list that a menu was opened on. */
interface TestRow {
  tests?: string[];
}

/** What to show when a helper failed. */
function failure({ message, output, input, file, advice, wantsChecker }: HelperError): RunState {
  const role = file && parseHelper(file)?.role;
  return { phase: 'helper-error', title: message, output, input, advice, wantsChecker, ...(role && { file: { role, name: basename(file) } }) };
}

/** Whether two texts only differ in what an editor may change on its own when it saves. */
const isSameCode = (a: string, b: string) => a.replace(/\s+/g, ' ').trim() === b.replace(/\s+/g, ' ').trim();

/** Says so where it does not get in the way. */
async function copy(text: string, what: string) {
  await vscode.env.clipboard.writeText(text);
  vscode.window.setStatusBarMessage(`$(check) Copied the ${what}`, 2_000);
}

const setContext = (key: string, value: unknown) =>
  void vscode.commands.executeCommand('setContext', `codeforces.${key}`, value);

/** Whether a question brings its solution along. */
const withSolution = () => settings().get('openSolutionWithQuestion', true);

export class Studio implements vscode.Disposable {
  /** The solutions folder, once there is one. */
  private store?: Store;
  /** Problems that were looked at but not started. */
  private cache!: Store;
  private notesWatcher?: vscode.Disposable;
  private active?: Problem;
  /** Another problem has become the active one since the start. */
  private switched = false;
  private started = false;
  private run: RunState = { phase: 'idle' };
  private runner?: AbortController;
  /** Tests changed since the run began, whose results no longer say anything. */
  private outdated = new Set<string>();
  private readonly submissions = new Map<string, SubmissionState>();
  /** Submit forms that are open, by problem. */
  private readonly forms = new Map<string, { close?: () => Promise<void> }>();
  /** Problems being submitted in the background right now. */
  private readonly sending = new Set<string>();
  /** Problems whose tests are being checked before they are submitted. */
  private readonly checking = new Set<string>();
  /** The code that the shown test results belong to. */
  private tested?: { id: string; code: string };
  /** Programs for testing that stand beside the active solution. */
  private helpers: Helpers = {};
  /** What the shown results depend on besides the code: the checker or judge with what was in it, and the time limit. */
  private judgedBy = '';
  /** Files that a stress test is running. Editing one ends it. */
  private stressing = new Set<string>();
  /** The one of them that was saved meanwhile. */
  private interrupted?: string;
  /** What a stress test of the active problem is waiting for. */
  private stressParts?: StressPart[];
  /** The tests that the keyboard is on in the Solve view. */
  private focusedTests: string[] = [];
  /** Counts requests to open a problem. Only the latest one gets to finish. */
  private request = 0;
  /** The problem asked for last. */
  private wanted?: string;
  private starting?: Promise<void>;
  private submittingAll?: Promise<void>;
  /** Solutions that were submitted together and have no verdict yet. */
  private batches: Batch[] = [];
  private syncing: Promise<unknown> = Promise.resolve();
  private opening: Promise<void> = Promise.resolve();
  /** The file being saved in order to run it, which must not start a second run. */
  private saving?: string;
  /** Moving a problem between folders and adding what a page shows must not overlap. */
  private storing: Promise<unknown> = Promise.resolve();
  /** Handles already offered this session. */
  private readonly offered = new Set<string>();
  /** How loading is going, by problem. */
  private readonly loads = new Map<string, PageLoad>();
  private readonly disposables: vscode.Disposable[] = [];
  /** When the user last wrote, moved the cursor or opened a problem here. */
  private lastBusy = 0;

  private readonly api = new Api();
  private readonly accounts: Accounts;
  private readonly catalog: Catalog;
  private readonly contests: ContestTree;
  private readonly contestPages: ContestPages;
  /** What the open contest pages list. */
  private readonly records = new Map<number, ContestRecord>();
  private readonly recordLoads = new Map<number, PageLoad>();
  private readonly library: Library;
  private readonly reviews: ReviewList;
  private readonly starter: RoundStarter;
  private readonly clock = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  private readonly editors: Editors;
  /** Settings about the tabs that have changed and are not applied yet. */
  private readonly layoutChanges = new Set<string>();
  /** Whether questions were hidden when settings were last applied. */
  private wasHidden = isHidden();
  private wasSingle = isSingle();
  private readonly statement: Statements;
  private readonly tracker: SubmissionTracker;
  private readonly pages: Pages;
  private readonly outgoing = new Outgoing((document, options) => this.editors.showCode(document, options));
  private readonly debug: TestDebugger;
  private readonly solveView: SidebarView<SolveState, SolveMessage>;
  private readonly problemsView: SidebarView<ProblemsState, ProblemsMessage>;

  constructor(private readonly context: vscode.ExtensionContext) {
    const { extensionUri, globalStorageUri } = context;
    this.accounts = new Accounts(
      context.globalState,
      context.secrets,
      this.api,
      handle => this.forget(handle),
      url => this.showPage(url),
      handle => this.signIn(handle),
    );
    this.pages = new Pages(vscode.Uri.joinPath(extensionUri, 'dist', 'page.js').fsPath, {
      openBehind: (create, cover) => this.editors.openBehind(create, cover),
      openBeside: create => this.editors.openBeside(create),
    });
    this.debug = new TestDebugger(vscode.Uri.joinPath(extensionUri, 'media', 'debug').fsPath, join(globalStorageUri.fsPath, 'debug'));
    this.catalog = new Catalog(
      this.api,
      globalStorageUri.fsPath,
      () => this.accounts.active,
      {
        onProblems: () => {
          this.library.invalidate();
          this.problemsView.post(this.catalog.data);
          this.problemsView.update();
          if (this.active) this.addListing(this.active);
          this.refresh();
        },
        onUser: user => this.accounts.remember(user),
        onChange: () => {
          this.library.invalidate();
          this.problemsView.update();
          this.contests.repaint();
          this.refresh();
        },
      },
    );
    this.contests = new ContestTree(this.api, this.catalog, {
      onNames: () => {
        this.library.invalidate();
        this.problemsView.update();
      },
      onRound: () => {
        this.refresh();
        void this.catalog.loadLatest().then(() => this.updateClock());
      },
      isMine: id => this.starter.has(id) || id in this.catalog.progress.contests || this.round(id).length > 0,
      loaded: id => this.round(id),
      isWaiting: id => this.starter.has(id),
    });
    this.starter = new RoundStarter(context.globalState, join(globalStorageUri.fsPath, 'rounds'), {
      find: async (id, soon) => (soon ? this.contests.find(id) : this.contests.known(id)),
      load: id => this.loadStarted(id),
      onGaveUp: (name, error) =>
        void vscode.window.showWarningMessage(plain(`Couldn't load the problems of ${name}. ${error instanceof Error ? error.message : String(error)}`)),
      onChange: () => this.contests.repaint(),
      isInFront: () => vscode.window.state.focused,
    });
    this.reviews = new ReviewList(
      context.globalState,
      id => {
        const problem = this.find(id) ?? this.catalog.get(id);
        return problem ? this.catalog.idOf(problem) : id;
      },
      () => {
        this.library.invalidate();
        this.problemsView.update();
      },
      () => settings().get('reviewAfterDays', 7),
    );
    this.library = new Library(
      context.globalState,
      this.catalog,
      () => this.store,
      () => this.accounts.active?.rating,
      id => this.contests.nameOf(id),
      this.reviews,
    );
    this.editors = new Editors(context.workspaceState, {
      isSolution: file => this.isSolution(file),
      onEditor: () => this.onEditor(vscode.window.activeTextEditor),
      onDragged: side => void this.guard(() => changeSetting('questionSide', side)),
      onRearranged: apart =>
        void this.guard(async () => {
          await this.editors.arrange(() => this.editors.lockOurs());
          if (apart !== isContestApart()) await changeSetting('separateContest', apart);
        }),
      onProblemsClosed: () => this.onProblemsClosed(),
    });
    this.statement = new Statements(
      {
        extensionUri,
        memento: context.workspaceState,
        storeOf: problem => this.storeOf(problem),
        pictureFolders: () => [this.store, this.cache].flatMap(store => store?.pictures ?? []),
        context: problem => this.statementContext(problem),
        onMessage: (message, problem, file) => void this.guard(() => this.onStatement(message, problem, file)),
        onFocus: problem => void this.guard(() => this.onQuestion(problem)),
      },
      this.editors,
    );
    this.contestPages = new ContestPages({
      extensionUri,
      memento: context.workspaceState,
      state: id => this.contestState(id),
      load: id => void this.guard(() => this.loadRecord(id)),
      onMessage: (message, id) => void this.guard(() => this.onContest(message, id)),
      hasProblems: () => this.editors.hasProblems(),
      isBusy: () => this.editors.busy,
    });
    this.tracker = new SubmissionTracker(this.api, (...update) => this.onSubmission(...update));
    this.solveView = new SidebarView(extensionUri, 'solve', () => this.solveState(), m => void this.guard(() => this.onSolve(m)));
    this.problemsView = new SidebarView(
      extensionUri,
      'problems',
      () => ({ type: 'state', ...this.catalog.state(), ...this.library.state() }),
      m => void this.guard(() => this.onProblems(m)),
      () => this.catalog.data,
    );
  }

  async start() {
    const storage = this.context.globalStorageUri.fsPath;
    this.cache = await Store.open(join(storage, 'read'));
    // Without the folder, there is still a way to choose another.
    await this.guard(() => this.openStore());
    const command = (name: string, action: (...args: any[]) => unknown) =>
      vscode.commands.registerCommand(`codeforces.${name}`, (...args) =>
        this.guard(async () => {
          await this.onMenu(args[0]);
          return action(...args);
        }),
      );
    /** An action in the context menu of the lists of problems. */
    const picked = (name: string, action: (ids: string[]) => unknown) => command(`problems.${name}`, (context?: Partial<PickedProblems>) => context?.problems?.length && action(context.problems));
    // Together with one that says so, for the menu of a whole contest.
    const pickedOrAll = (name: string, action: (ids: string[]) => unknown) => [picked(name, action), picked(`${name}All`, action)];
    const contestTimer = setInterval(() => {
      if (contestView.visible) this.contests.repaint();
      if (this.solveView.visible && this.active && this.contests.running(this.active.contestId)) this.solveView.update();
      this.contestPages.update();
      void this.contests.update().then(() => this.updateClock());
      void this.guard(() => this.starter.check());
    }, 30_000);
    const contestView = vscode.window.createTreeView('codeforces.contests', { treeDataProvider: this.contests });

    this.disposables.push(
      contestView,
      this.editors,
      this.clock,
      { dispose: () => clearInterval(contestTimer) },
      this.starter,
      vscode.window.onDidChangeTextEditorSelection(({ kind, textEditor }) => {
        // Moved by the user, not by a program such as an output channel.
        if (kind === undefined) return;
        this.lastBusy = Date.now();
        this.returnToCode(textEditor);
      }),
      vscode.window.registerCustomEditorProvider(
        QUESTION_EDITOR,
        {
          openCustomDocument: uri => ({ uri, dispose() {} }),
          resolveCustomEditor: ({ uri }, panel) => void this.guard(() => this.openQuestion(uri, panel)),
        },
        { supportsMultipleEditorsPerDocument: true, webviewOptions: { enableFindWidget: true, retainContextWhenHidden: true } },
      ),
      vscode.window.registerCustomEditorProvider(
        CONTEST_EDITOR,
        {
          openCustomDocument: uri => ({ uri, dispose() {} }),
          resolveCustomEditor: ({ uri }, panel) => void this.guard(() => this.openContestFile(uri, panel)),
        },
        { webviewOptions: { enableFindWidget: true } },
      ),
      // Without these, a restart leaves an empty group where the page was.
      vscode.window.registerWebviewPanelSerializer(STATEMENT_PANEL, {
        deserializeWebviewPanel: async (panel, ref?: ProblemRef & { file?: string }) => void this.guard(() => this.restoreStatement(panel, ref)),
      }),
      vscode.window.registerWebviewPanelSerializer(CONTEST_EDITOR, {
        deserializeWebviewPanel: async (panel, state?: { contestId: number }) => void this.guard(() => this.restoreContest(panel, state?.contestId)),
      }),
      vscode.window.registerWebviewViewProvider('codeforces.solve', this.solveView),
      vscode.window.registerWebviewViewProvider('codeforces.problems', this.problemsView, {
        webviewOptions: { retainContextWhenHidden: true },
      }),
      vscode.workspace.registerTextDocumentContentProvider(OUTPUT_SCHEME, {
        provideTextDocumentContent: uri => this.outputDocument(uri),
      }),
      vscode.window.onDidChangeActiveTextEditor(editor => this.onEditor(editor)),
      vscode.window.onDidChangeWindowState(({ focused }) => {
        if (!focused) return;
        this.syncing = this.guard(() => this.syncFolder());
        if (this.problemsView.visible) void this.catalog.loadProgress();
      }),
      vscode.workspace.onDidSaveTextDocument(document => {
        const { fsPath } = document.uri;
        if (this.stressing.has(fsPath)) {
          this.interrupted = basename(fsPath);
          this.runner?.abort();
        }
        void this.noteMerging();
        void this.noteChanges();
        if (!settings().get('runTestsOnSave') || fsPath === this.saving) return;
        const problem = this.store?.findByFile(fsPath);
        if (problem && problem.source === this.store?.relative(fsPath) && problem.id === this.active?.id) void this.guard(() => this.runTests());
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => void this.guard(() => this.openStore())),
      vscode.workspace.onDidChangeConfiguration(event => {
        const changed = (name: string) => event.affectsConfiguration(`codeforces.${name}`);
        if (changed('folder')) void this.guard(() => this.openStore());
        this.onLayoutChange(changed);
        if (changed('textSize')) this.statement.update();
        if (changed('saveQuestionText') && this.active) void this.guard(() => this.store?.ensureQuestion(this.active!));
        if (changed('timeLimitFactor')) void this.guard(() => this.syncHelpers());
        if (changed('reviewAfterDays')) {
          this.library.invalidate();
          this.problemsView.update();
        }
        if (!changed('handle')) return;
        this.showAccount();
        void this.catalog.loadProgress(true);
      }),
      command('open', (id?: string) => this.openCommand(id)),
      command('start', () => this.active && this.startSolving(this.active)),
      command('run', from => this.inFront(from).then(() => this.runTests())),
      command('stop', () => this.runner?.abort()),
      command('submit', from => this.inFront(from).then(() => this.submit())),
      command('showStatement', from => this.inFront(from).then(() => this.showStatement())),
      command('openSite', () => this.showPage(HOME)),
      command('openPage', () => this.active && this.showPage(problemUrl(this.active))),
      command('openEditorial', () => this.active && this.openEditorial(this.active)),
      command('showAccepted', () => this.active && this.showAccepted(this.active)),
      // VS Code passes the selected round to the button in the title too, which is there to ask for another.
      command('importContest', () => this.importContest()),
      command('importRound', (node: unknown) => this.importContest(contestIdOf(node))),
      command('showContest', (node: unknown) => this.showContest(contestIdOf(node))),
      command('contestPage', (node: { contest: { id: number } }) => this.showPage(contestUrl(node.contest.id))),
      command('accounts', () => this.accounts.manage()),
      command('addAccount', () => this.accounts.manage()),
      command('signIn', () => (this.accounts.handle ? this.signIn(this.accounts.handle) : this.accounts.addAndSignIn())),
      command('save', () => this.active && this.toggleSaved([this.active.id])),
      command('unsave', () => this.active && this.toggleSaved([this.active.id])),
      picked('open', ([id]) => this.openCommand(id)),
      ...['start', 'startAll'].map(name => command(`problems.${name}`, (context?: Partial<PickedProblems>) => context?.toStart?.length && this.startAll(context.toStart))),
      ...pickedOrAll('browse', ids => this.browse(ids)),
      ...pickedOrAll('load', ids => this.loadMissing(ids)),
      ...pickedOrAll('submit', ids => this.submitAll(ids)),
      ...pickedOrAll('save', ids => this.toggleSaved(ids)),
      ...pickedOrAll('unsave', ids => this.toggleSaved(ids)),
      ...pickedOrAll('abandon', ids => this.abandon(ids)),
      command('abandon', () => this.active && this.abandon([this.active.id])),
      picked('dismiss', ids => this.dismiss(ids)),
      ...pickedOrAll('copyLink', ids => vscode.env.clipboard.writeText(this.refsOf(ids).map(problemUrl).join('\n'))),
      ...pickedOrAll('remove', ids => this.remove(ids)),
      command('nextUnsolved', () => {
        const next = this.active && this.nextUnsolved(this.active);
        return next ? this.openProblem(next) : void vscode.window.showInformationMessage('No other problem of this contest is left to solve.');
      }),
      command('showMine', () => this.active && this.showMine(this.active)),
      command('copyLink', () => this.active && copy(problemUrl(this.active), 'link')),
      command('copyStatement', () => this.active && this.copyStatement(this.active)),
      command('copyCode', async () => {
        const { file, language } = await this.solution();
        await copy((await merge(file, language)).code, 'code');
      }),
      command('goToCode', () => this.active?.source && this.openSolution(this.active)),
      command('showInExplorer', () => {
        const file = this.active && this.store?.sourcePath(this.active);
        if (!file) return;
        const uri = vscode.Uri.file(file);
        return vscode.commands.executeCommand(vscode.workspace.getWorkspaceFolder(uri) ? 'revealInExplorer' : 'revealFileInOS', uri);
      }),
      command('startOver', () => this.startOver()),
      command('reloadStatement', () => {
        const { active } = this;
        return active && vscode.window.withProgress({ location: { viewId: 'codeforces.solve' } }, () => this.load(active));
      }),
      command('remove', () => this.active && this.remove([this.active.id])),
      command('largerText', () => this.resizeText(true)),
      command('smallerText', () => this.resizeText(false)),
      command('refresh', () => {
        this.contests.refresh();
        return vscode.window.withProgress({ location: { viewId: 'codeforces.problems' } }, () => this.catalog.load(true));
      }),
      command('openSettings', () => vscode.commands.executeCommand('workbench.action.openSettings', `@ext:${this.context.extension.id}`)),
      command('changeLanguage', () => this.changeLanguage()),
      command('changeFolder', () => this.changeFolder()),
      command('stressTest', () => this.stressTest()),
      command('createChecker', () => this.openHelper('checker')),
      command('createJudge', () => this.openHelper('judge')),
      command('openChecker', () => this.openHelper('checker')),
      command('openJudge', () => this.openHelper('judge')),
      command('openGenerator', () => this.openHelper('gen')),
      command('openBrute', () => this.openHelper('brute')),
      command('showSubmission', () => this.showSubmission()),
      this.outgoing,
      command('debug', () => this.debugTest()),
      command('runTest', (row?: TestRow) => this.runTests(this.testsOf(row))),
      command('runSelectedTests', (row?: TestRow) => this.runTests(this.testsOf(row))),
      command('debugTest', (row?: TestRow) => this.debugTest(this.testsOf(row)[0])),
      command('renameTest', (row?: TestRow) => this.askForName(this.testsOf(row))),
      command('moveTestsUp', (row?: TestRow) => this.stepTests(this.testsOf(row), -1)),
      command('moveTestsDown', (row?: TestRow) => this.stepTests(this.testsOf(row), 1)),
      command('deleteTests', (row?: TestRow) => this.deleteTests(this.testsOf(row))),
      command('selectAllTests', () => this.solveView.post({ type: 'select-tests' } satisfies SolveRequest)),
      this.debug,
      command('loadAtStart', (node: { contest: ApiContest }) => this.starter.add(node.contest)),
      command('cancelLoadAtStart', (node: { contest: ApiContest }) => this.starter.cancel(node.contest.id)),
    );
    this.clock.command = 'codeforces.contests.focus';
    void this.guard(() => this.starter.check());
    this.showAccount();
    this.onEditor(vscode.window.activeTextEditor);
    this.followAgain();
    this.started = true;
  }

  dispose() {
    this.runner?.abort();
    this.tracker.dispose();
    this.pages.dispose();
    this.notesWatcher?.dispose();
    this.statement.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }

  /** Resolves when notes and tests are in their files. */
  async finish() {
    await Promise.all([this.store?.idle(), this.cache?.idle()]);
  }

  /** Runs a user action and shows its error, if any, instead of losing it. */
  private async guard(action: () => unknown) {
    try {
      return await action();
    } catch (error) {
      if (error instanceof vscode.CancellationError) return;
      void vscode.window.showErrorMessage(plain(error instanceof Error ? error.message : String(error)));
    }
  }

  /** Opens the solutions folder: the one from the settings, or else an open folder that already has solutions. */
  private openStore(): Promise<void> {
    // Changing the setting announces itself while we are at it. Twice at once would make two stores.
    const opening = this.opening.then(() => this.openStoreNow());
    this.opening = opening.catch(() => {});
    return opening;
  }

  private async openStoreNow() {
    const chosen = settings().get('folder', '').trim();
    const open = vscode.workspace.workspaceFolders?.filter(folder => folder.uri.scheme === 'file').map(folder => folder.uri.fsPath) ?? [];
    // Through a Uri, because VS Code writes Windows drive letters its own way.
    let root = chosen ? vscode.Uri.file(expandHome(chosen)).fsPath : undefined;
    for (const path of open) {
      if (!root && (await inspectFolder(path)) === 'codeforces') root = path;
    }
    if (root === this.store?.root) return;
    this.store = root ? await Store.open(root, () => ({ question: settings().get('questionFile', ''), contest: settings().get('contestFile', ''), withText: settings().get('saveQuestionText', false) })) : undefined;
    this.watchNotes();
    const { store } = this;
    if (store) {
      await this.exclusively(async () => {
        for (const problem of this.cache.all()) {
          const known = store.get(problem.id);
          if (!known) {
            await store.adopt(problem, this.cache);
            continue;
          }
          const added = problem.tests.filter(test => !test.sample && !known.tests.some(({ id }) => id === test.id));
          known.tests.push(...added);
          if (added.length) await store.save(known);
          await this.cache.remove(problem.id);
        }
      });
    }
    // A problem that is only being read stays open. One from the old folder does not.
    this.activate(this.active && this.find(this.active.id));
    this.problemsView.update();
    this.onEditor(vscode.window.activeTextEditor);
  }

  /** Brings in notes that changed in their file. */
  private watchNotes() {
    this.notesWatcher?.dispose();
    const { store } = this;
    if (!store) return;
    const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(store.root), `**/*${QUESTION}`));
    const read = async ({ fsPath }: vscode.Uri) => {
      if (!(await store.refreshNotes(dirname(fsPath)))) return;
      this.refresh();
      this.problemsView.update();
    };
    const helpers = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(vscode.Uri.file(store.root), `**/*.{${ROLES.join(',')}}.*`));
    const look = ({ fsPath }: vscode.Uri) => {
      if (this.active && store.findByFile(fsPath)?.id === this.active.id) void this.guard(() => this.syncHelpers());
    };
    this.notesWatcher = vscode.Disposable.from(helpers, helpers.onDidChange(look), helpers.onDidCreate(look), helpers.onDidDelete(look), watcher, watcher.onDidChange(read), watcher.onDidCreate(read), watcher.onDidDelete(read));
  }

  /** Another window may have worked in the same folder. */
  private async syncFolder() {
    if (!this.store) return;
    await this.store.reload();
    // It may have been started or removed there, so this may be another object now.
    const current = this.active && this.find(this.active.id);
    if (current !== this.active) this.activate(current);
    this.refresh();
    this.problemsView.update();
    if (current) void this.guard(() => this.complete(current));
  }

  /** The folder solutions go to. Asks once, so an unrelated project is never used by accident. */
  private async needStore(): Promise<Store> {
    if (!settings().get('folder', '').trim() || !this.store) await this.changeFolder();
    if (!this.store) throw new vscode.CancellationError();
    return this.store;
  }

  private async changeFolder() {
    const folder = await chooseFolder();
    if (!folder) throw new vscode.CancellationError();
    await settings().update('folder', folder, vscode.ConfigurationTarget.Global);
    await this.openStore();
  }

  private find(id: string) {
    return this.store?.get(id) ?? this.cache.get(id);
  }

  /** Where a problem is, or else where it should go. */
  private storeOf({ id }: { id: string }): Store {
    return !this.store || (!this.store.get(id) && this.cache.get(id)) ? this.cache : this.store;
  }

  /** The known problems of a round, started or not. */
  private round(contestId: number): Problem[] {
    const early = this.cache.round(contestId).filter(problem => !this.store?.get(problem.id));
    return [...(this.store?.round(contestId) ?? []), ...early].sort((a, b) => a.index.localeCompare(b.index, 'en', { numeric: true }));
  }

  // Active problem

  private onEditor(editor: vscode.TextEditor | undefined) {
    // Side panels and output have no editor. The problem stays active.
    if (!editor || this.editors.busy) return;
    const { fsPath } = editor.document.uri;
    const problem = this.store?.findByFile(fsPath);
    if (!problem && this.store?.relative(fsPath) && this.languageOf(fsPath)) void this.guard(() => this.recover(fsPath));
    // A generator or a checker keeps its problem active, but is not what gets run and submitted.
    const isSolution = this.isSolution(fsPath);
    setContext('solutionActive', isSolution);
    if (!problem) return;
    // The same problem in another language: the file being edited is the one to run and submit.
    const source = this.store!.relative(fsPath);
    if (isSolution && problem.source !== source) {
      problem.source = source;
      void this.guard(() => this.store!.save(problem));
      if (problem.id === this.active?.id) {
        this.runner?.abort();
        this.runner = undefined;
        this.run = { phase: 'idle' };
      }
      this.refresh();
      void this.noteMerging();
    }
    if (problem.id !== this.active?.id) {
      const isFirst = this.started && !this.active;
      this.activate(problem);
      if (isFirst) this.followTabs(problem);
      void this.guard(() => this.complete(problem));
    }
    if (isHidden()) return;
    // Only when it is opened. A question that was closed since then stays closed.
    if (isSolution && this.editors.isNew(fsPath) && settings().get('openQuestionWithSolution', true)) void this.guard(() => this.showQuestion(problem, true));
    else if (isSolution && this.statement.isCrowdedOut(problem)) void this.guard(() => this.showQuestion(problem, true));
  }

  /** The user is in the code again after opening another problem from a list, which leaves this editor the active one. */
  private returnToCode(editor = vscode.window.activeTextEditor) {
    const problem = editor && this.store?.findByFile(editor.document.uri.fsPath);
    if (problem && problem.id !== this.active?.id && editor === vscode.window.activeTextEditor) this.onEditor(editor);
  }

  /** The menu of a question is about that one, whatever was active before. */
  private async onMenu(from?: { question?: unknown }) {
    if (typeof from?.question !== 'string') return;
    await this.syncing;
    const problem = this.find(from.question);
    if (problem) await this.onQuestion(problem);
  }

  /** A button above the code and a key pressed in it, which both say so, are about that code. */
  private async inFront(from: unknown) {
    if (from !== 'code' && !(from instanceof vscode.Uri)) return;
    await this.editors.arrange(async () => {});
    this.returnToCode();
  }

  private isSolution(file: string) {
    return this.store?.findByFile(file) !== undefined && this.languageOf(file) !== undefined && !this.store.roleOf(file);
  }

  /** The user went to a question. */
  private async onQuestion({ id }: Problem) {
    const problem = this.find(id);
    if (!problem || id === this.active?.id) return;
    this.activate(problem);
    await this.revealSolution(problem);
    await this.complete(problem);
  }

  private revealSolution({ id }: Problem) {
    return this.editors.reveal(file => this.isSolution(file) && this.store!.findByFile(file)!.id === id);
  }

  /** Shows the question of the active problem, with the contest behind it. */
  private showQuestion({ id }: Problem, hasSolution = false) {
    return this.editors.arrange(async () => {
      // Someone going through files quickly is somewhere else by now, or has closed them all.
      if (this.active?.id !== id || (hasSolution && !this.editors.hasSolutions())) return;
      const { contestId } = this.active;
      // It can't get behind the open question, so there is a new one.
      if (this.editors.hasSolutions() && !this.statement.isOpen) await this.editors.reserve(this.withContest());
      if (!isContestApart() && isSingle() && this.statement.isOpen && this.withContest() && this.contestPages.isMissing(contestId)) await this.statement.close();
      await this.placeQuestion(this.active, this.withContest());
    });
  }

  /** For use inside `arrange`. */
  private async placeQuestion(problem: Problem, withContest: boolean) {
    const contest = withContest ? this.contestPages.behind(problem.contestId) : undefined;
    if (!contest || !isContestApart()) return this.statement.show(problem, false, contest);
    await this.editors.separate();
    await this.editors.addContestApart(contest);
    await this.statement.show(problem);
  }

  private readonly withContest = () => !isHidden() && settings().get('openContestWithSolution', true);

  /** Applies settings about the tabs to those that are open. */
  private onLayoutChange(affects: (name: string) => boolean) {
    if (affects('questionTitle')) this.statement.update();
    if (affects('contestTitle')) this.contestPages.update();
    for (const name of ['contestTitle', 'questionSide', 'separateContest', 'maxQuestions', 'pinContest']) if (affects(name)) this.layoutChanges.add(name);
    if (this.layoutChanges.size) this.editors.whenInFront(() => void this.guard(() => this.applyLayout()));
  }

  private async applyLayout() {
    const changes = new Set(this.layoutChanges);
    this.layoutChanges.clear();
    if (changes.has('contestTitle') && this.contestPages.isAsleep) await this.wakeContests();
    if (changes.has('questionSide')) await this.changeSide();
    if (changes.has('separateContest')) await this.editors.arrange(() => this.placeContest());
    const { wasSingle } = this;
    this.wasSingle = isSingle();
    // One tab did for all of them so far.
    if (wasSingle && !isSingle() && this.statement.isOpen) this.statement.expect(this.editors.solutions().map(file => this.store!.findByFile(file)!.id));
    if (wasSingle !== isSingle() || (changes.has('pinContest') && isSingle())) await this.editors.arrange(() => this.renewTabs());
    else if (changes.has('pinContest') && !settings().get('pinContest', true)) {
      await this.editors.arrange(async () => {
        this.contestPages.unpin();
        if (this.active) this.statement.uncover(this.active);
      });
    }
    if (changes.has('maxQuestions')) await this.editors.arrange(() => this.statement.makeRoom());
  }

  /** Moves the contest behind the question or into a column of its own. For use inside `arrange`. */
  private async placeContest() {
    if (await this.editors.isContestInPlace()) return;
    if (!isContestApart()) {
      const column = await this.editors.questions();
      if (column) await this.gather(column);
    } else if (this.active) {
      await this.contestPages.close();
      const contest = this.contestPages.behind(this.active.contestId);
      if (contest) await this.editors.addContestApart(contest);
    }
  }

  private async changeSide() {
    const { wasHidden } = this;
    this.wasHidden = isHidden();
    await this.editors.arrange(async () => {
      if (!isHidden()) {
        const column = await this.editors.changeSide();
        if (column) await this.gather(column, await this.statement.gather(column));
      } else if (!wasHidden && this.statement.isOpen) {
        await this.statement.putAway();
        await this.contestPages.close();
      }
    });
    if (wasHidden && !isHidden() && this.active) await this.showQuestion(this.active);
  }

  /** Opens the question and the contest anew. For use inside `arrange`. */
  private async renewTabs() {
    if (!this.statement.isOpen) return;
    const withContest = this.contestPages.isOpen;
    await this.statement.close();
    await this.contestPages.close();
    if (this.active) await this.placeQuestion(this.active, withContest);
  }

  /** Contest tabs from before a restart can't be changed until someone looks at them, so others take their place. */
  private wakeContests(contests?: number[]) {
    return this.editors.arrange(async () => {
      if (isSingle() && this.active && this.statement.isOpen) return this.renewTabs();
      this.contestPages.wake(contests);
      if (this.active) this.statement.uncover(this.active);
    });
  }

  /** Brings the contests to the questions. For use inside `arrange`. */
  private async gather(column: number, areCovered = false) {
    if (((!isContestApart() && (await this.contestPages.gather(column))) || areCovered) && this.active) this.statement.uncover(this.active);
  }

  /** The last question or solution was closed. */
  private async onProblemsClosed() {
    const what = settings().get('contestWithoutProblems');
    if (what === 'unpin') this.contestPages.unpin();
    else if (what === 'close') await this.contestPages.close();
  }

  /** A solution that is not known, for instance because `.codeforces` was deleted. The question beside it tells. */
  private async recover(file: string) {
    // Those beside it have moved along.
    const recovered = await this.recoverAll(dirname(file));
    if (!recovered.length) return;
    for (const problem of recovered) this.addListing(problem);
    this.problemsView.update();
    const { activeTextEditor } = vscode.window;
    if (activeTextEditor?.document.uri.fsPath === file) this.onEditor(activeTextEditor);
  }

  private readonly nameOf = (id: string) => this.catalog.get(id)?.name;

  /** Downloads what is missing. After a failure, only the user starts it again. */
  private async complete(problem: Problem) {
    if (this.loads.has(problem.id) || !(await this.isIncomplete(problem))) return;
    await this.load(problem);
  }

  private activate(problem: Problem | undefined) {
    if (problem?.id !== this.active?.id) {
      this.runner?.abort();
      this.run = { phase: 'idle' };
      this.stressParts = undefined;
    }
    const before = this.active;
    this.active = problem;
    setContext('hasProblem', Boolean(problem));
    this.showRun();
    void this.updateClock();
    void this.noteMerging();
    void this.statement.follow(problem);
    if (before && problem && before.id !== problem.id) this.followTabs(problem, before);
    // The page says whether it is solved, also to people who never open the list.
    if (problem && this.accounts.handle) void this.guard(() => this.catalog.restore().then(() => this.catalog.loadProgress()));
    void this.syncHelpers();
  }

  /** Changes the tabs that go along with the active problem. */
  private followTabs(problem: Problem, before?: Problem) {
    this.switched = true;
    if (problem.contestId !== before?.contestId) {
      this.contestPages.follow(problem.contestId);
      if (this.contestPages.isStale(problem.contestId)) void this.guard(() => this.wakeContests([problem.contestId]));
    }
    if (this.statement.isStale(problem)) void this.guard(() => this.showQuestion(problem));
  }

  private showAccount() {
    const handle = this.accounts.active?.handle;
    this.problemsView.description = handle;
    setContext('hasAccount', Boolean(handle));
  }

  /** Of questions, in percent. */
  private get textSize() {
    return within(settings().get('textSize', 112), 80, 200);
  }

  private async resizeText(larger: boolean) {
    await changeSetting('textSize', resized(this.textSize, larger));
  }

  /** Repaints everything that shows the active problem. */
  private refresh() {
    setContext('saved', this.active !== undefined && this.library.isSaved(this.active.id));
    setContext('started', Boolean(this.active?.source));
    setContext('abandonable', this.active !== undefined && this.isAbandonable(this.active));
    setContext('interactive', Boolean(this.active?.interactive));
    this.solveView.update();
    this.statement.update();
    this.contestPages.update();
  }

  private statementContext(problem: Problem): StatementContext {
    const round = this.round(problem.contestId);
    const position = round.findIndex(other => other.id === problem.id);
    const neighbour = (step: number) => {
      const other = round[position + step];
      return other && { id: other.id, name: problemHeading(other) };
    };
    return {
      // Results belong to the active problem, which is not always the one on show.
      run: problem.id === this.active?.id ? this.run : { phase: 'idle' },
      page: this.loads.get(problem.id),
      status: this.catalog.status(problem),
      saved: this.library.isSaved(problem.id),
      previous: neighbour(-1),
      next: neighbour(1),
      textSize: this.textSize / 100,
      filterTags: this.filterTags,
      submission: this.submissions.get(problem.id),
      menu: this.menuOf(problem),
    };
  }

  private menuOf(problem: Problem): QuestionMenu {
    const { id, source, tests, again, contestId } = problem;
    const submission = this.submissions.get(id);
    return {
      webviewSection: 'question',
      question: id,
      started: Boolean(source),
      // From now or from an earlier session. A later submission counts for more.
      done: Boolean(source) && !again && (submission ? submission.phase === 'accepted' : this.catalog.status(problem) === 'solved'),
      running: id === this.active?.id && (this.run.phase === 'compiling' || this.run.phase === 'running'),
      readable: problem.contestName !== undefined || problem.timeLimitMs !== undefined,
      saved: this.library.isSaved(id),
      next: this.nextUnsolved(problem) !== undefined,
      mine: Boolean(this.accounts.handle),
      abandon: this.isAbandonable(problem),
      debug: Boolean(source && tests.length && canDebug(source, this.languageFor(source))),
      over: !this.contests.running(contestId),
    };
  }

  private async celebrate(id: string, message: string) {
    const problem = this.find(id);
    const go = 'Next Problem';
    if ((await vscode.window.showInformationMessage(message, ...(problem && this.nextUnsolved(problem) ? [go] : []))) !== go) return;
    // Some others may be solved by now.
    const next = this.nextUnsolved(problem!);
    if (next) await this.openProblem(next);
  }

  /** The problem of the same contest to go on with: the first unsolved one after this, or else from the start. */
  private nextUnsolved({ id, contestId }: Problem): ProblemRef | undefined {
    const listed = this.contests.running(contestId) ?? this.records.get(contestId)?.problems ?? this.round(contestId);
    const refs = listed.map(({ index, name }) => ({ contestId, index, name }));
    const at = refs.findIndex(ref => problemId(ref) === id);
    return [...refs.slice(at + 1), ...refs.slice(0, Math.max(at, 0))].find(ref => this.catalog.status(ref) !== 'solved' && !this.find(problemId(ref))?.abandoned);
  }

  /** `file` is the question's own file, if the page was opened from one. */
  private async onStatement(message: StatementMessage, problem: Problem, file?: string) {
    switch (message.type) {
      case 'copy':
        return vscode.env.clipboard.writeText(message.text);
      case 'link':
        return this.followLink(message.url);
      case 'open':
        return this.openCommand(message.id);
      case 'start':
        return this.startSolving(problem);
      case 'contest':
        return this.showContest(problem.contestId);
      case 'save':
        return this.toggleSaved([problem.id]);
      case 'run':
        await this.syncing;
        // With a tab for each problem, the button may be pressed before its question is known to be in front.
        await this.onQuestion(problem);
        return this.runTests(message.id === undefined ? undefined : [message.id]);
      case 'submit':
        await this.syncing;
        await this.onQuestion(problem);
        return this.submit();
      case 'filter':
        await vscode.commands.executeCommand('codeforces.problems.focus', { preserveFocus: true });
        return this.problemsView.send({ type: 'filter', tag: message.tag, on: message.on });
      case 'hide-failure': {
        const state = this.submissions.get(problem.id);
        if (state) this.submissions.set(problem.id, { ...state, failure: undefined });
        return this.refresh();
      }
      case 'notes': {
        // Sent after a pause, when another problem may already be on show.
        const target = this.store?.get(message.id);
        if (file && (!target || (await this.store!.findQuestion(target))?.path !== file)) return writeNotes(file, problem, message.text, message.base);
        if (!target) return;
        await this.store!.saveNotes(target, message.text, message.base);
        this.statement.update();
        return this.problemsView.update();
      }
      case 'command':
        return vscode.commands.executeCommand(message.command);
    }
  }

  /** Adds rating and tags from the problemset, which problem pages may not show. Returns whether anything changed. */
  private addListing(problem: Problem): boolean {
    const listed = this.catalog.get(problem.id);
    if (!listed || (problem.rating === listed.rating && problem.name !== problem.id)) return false;
    if (problem.name === problem.id) problem.name = listed.name;
    problem.rating = listed.rating;
    problem.tags = listed.tags;
    return true;
  }

  private solveState(): SolveState {
    const source = this.active?.source;
    const language = source && this.languageOf(source)?.language;
    return {
      // With a judge, the input is for the judge and not for the solution.
      debug: Boolean(language && canDebug(source, language) && !this.helpers.judge),
      problem: this.active,
      page: this.active && this.loads.get(this.active.id),
      run: this.run,
      submission: this.active && this.submissions.get(this.active.id),
      menu: this.active && this.menuOf(this.active),
      judged: Boolean(this.helpers.judge),
      stress: this.stressParts,
      round: this.active ? this.roundState(this.active.contestId) : [],
    };
  }

  private roundState(contestId: number): SolveState['round'] {
    const running = this.contests.running(contestId);
    return (running ?? this.round(contestId)).map(problem => {
      const ref = { contestId, index: problem.index, name: problem.name };
      const status = this.catalog.status(ref);
      return { id: problemId(ref), index: ref.index, status, tooltip: describeProblem(problem, status, this.catalog.tries(ref)).tooltip };
    });
  }

  // Opening and importing

  private async openCommand(id?: string) {
    const text =
      id ??
      (await vscode.window.showInputBox({
        title: 'Open problem',
        placeHolder: '4A or https://codeforces.com/contest/4/problem/A',
        validateInput: value =>
          !value.trim() || parseProblemRef(value) ? undefined : 'Enter a problem such as 4A, or paste its address.',
      }));
    if (!text) return;
    await this.catalog.restore();
    const ref = id ? this.refOf(id) : parseProblemRef(text);
    if (!ref) throw new Error(`Couldn't open ${text}.`);
    await this.syncing;
    await this.openProblem({ contestId: ref.contestId, index: ref.index });
  }

  /** Splits an id. In some contests the problems have numbers, so `1005002` alone does not tell. */
  private refOf(id: string): ProblemRef | undefined {
    const listed = [...this.records].flatMap(([contestId, { problems }]) => problems.map(({ index }) => ({ contestId, index })));
    return this.find(id) ?? this.catalog.get(id) ?? listed.find(ref => problemId(ref) === id) ?? this.catalog.refOf(id);
  }

  /** Shows a problem. Nothing is written to the solutions folder until the user starts solving. */
  private async openProblem(ref: ProblemRef) {
    const request = ++this.request;
    const current = () => request === this.request;
    this.lastBusy = Date.now();
    await this.catalog.restore();
    this.wanted = problemId(ref);
    const problem = await this.known(ref);
    if (!current()) return;
    const withCode = problem.source !== undefined && (isHidden() || withSolution());
    const withQuestion = !isHidden() && (!withCode || this.statement.isOpen || settings().get('openQuestionWithSolution', true));
    if (withCode && withQuestion) await this.editors.arrange(async () => current() && this.editors.reserve(this.withContest()));
    if (withCode) await this.openSolution(problem, current);
    else if (current()) this.activate(problem);
    if (!current()) return;
    void vscode.commands.executeCommand('codeforces.solve.focus', { preserveFocus: true });
    if (withQuestion) await this.showQuestion(problem);
    if (problem.source && !withCode) await this.revealSolution(problem);
    if (await this.isIncomplete(problem)) await this.load(problem);
  }

  /** The problem as far as it is known. */
  private async known(ref: ProblemRef): Promise<Problem> {
    const id = problemId(ref);
    return this.exclusively(async () => {
      // Another window may have just stored it.
      const known = this.find(id) ?? (await this.store?.readProblem(ref)) ?? (await this.cache.readProblem(ref));
      if (known) return known;
      // The problemset gets new problems some time after their contest.
      const listed = (this.contests.running(ref.contestId) ?? this.records.get(ref.contestId)?.problems)?.find(({ index }) => index === ref.index);
      const problem: Problem = { ...ref, id, name: this.catalog.get(id)?.name ?? listed?.name ?? id, tests: [] };
      this.addListing(problem);
      await this.storeOf(problem).save(problem);
      return problem;
    });
  }

  /** Shows the statement for a `.problem` file. */
  private async openQuestion(uri: vscode.Uri, panel: vscode.WebviewPanel) {
    const { ref, notes } = parseQuestion(await readFile(uri.fsPath, 'utf8'));
    if (!ref) {
      panel.webview.html = '<p>This file has no address of a Codeforces problem in it.</p>';
      return;
    }
    await this.catalog.restore();
    const { store } = this;
    await this.syncing;
    const started = store?.get(problemId(ref));
    if (!started || !(await store!.hasSolution(started))) await this.recoverAll(dirname(uri.fsPath));
    const problem = await this.known({ contestId: ref.contestId, index: ref.index });
    const activate = () => {
      const now = this.find(problem.id);
      if (now && now.id !== this.active?.id) this.activate(now);
    };
    const isKnown = (await this.store?.findQuestion(problem))?.path === uri.fsPath;
    if (isFileOpen(uri) && (isKnown || (!problem.source && this.editors.hasProblems(uri)))) {
      // Its place is beside the code, and not over it.
      activate();
      const file = withSolution() && (await this.store?.hasSolution(problem)) ? this.store!.sourcePath(problem) : undefined;
      // It may be too big, or no text after all.
      const code = file && (await vscode.workspace.openTextDocument(file).then(undefined, () => undefined));
      await this.editors.arrange(async () => {
        if (code && this.active?.id === problem.id) {
          if (!this.statement.isOpen) await this.editors.reserve(this.withContest());
          await this.editors.replace(uri, code);
        }
        await this.editors.withdraw(uri, panel);
        if (this.active?.id !== problem.id) return;
        if (!isKnown) this.statement.keepNotes(problem, { path: uri.fsPath, notes: notes ?? '' });
        if (code && !this.statement.isOpen) await this.placeQuestion(this.active, this.withContest());
        await this.statement.show(this.active, true);
        await this.revealSolution(problem);
      });
      await this.completeFile(problem, uri);
      return;
    }
    panel.onDidChangeViewState(() => panel.active && activate());
    activate();
    await this.statement.open(problem, panel, uri.fsPath, notes);
    await this.completeFile(problem, uri);
  }

  /** Gets what is missing of a question whose file was opened, for the page and for the file. */
  private async completeFile(problem: Problem, { scheme, fsPath }: vscode.Uri) {
    // After opening, so that there is something to see meanwhile. Pressing the file is a wish to try again.
    if (this.loads.get(problem.id)?.phase !== 'loading' && (await this.isIncomplete(problem))) await this.load(problem);
    const known = this.find(problem.id);
    // An old version from Git is no file to write to.
    if (known && scheme === 'file') await this.store?.saveText(known, await this.storeOf(known).statement(known.id), false, fsPath);
  }

  /** Shows the problem again that was being read before a restart. */
  private async restoreStatement(panel: vscode.WebviewPanel, ref?: ProblemRef & { file?: string }) {
    if (!ref?.contestId || !ref.index) return panel.dispose();
    await this.catalog.restore();
    await this.syncing;
    // The only tab there is follows the active problem, even if nobody looked at it for a while.
    const problem = this.switched && isSingle() && this.active ? this.active : await this.known({ contestId: ref.contestId, index: ref.index });
    if (problem.id !== this.active?.id) this.activate(problem);
    const { file } = ref;
    const question = file && parseQuestion(await readFile(file, 'utf8').catch(() => ''));
    if (question && question.ref && problemId(question.ref) === problem.id) this.statement.keepNotes(problem, { path: file, notes: question.notes ?? '' });
    await this.statement.restore(problem, panel);
    if (panel.active && !isSingle()) await this.revealSolution(problem);
    await this.complete(problem);
  }

  /** Recognises the solutions in a folder that was moved here, or whose `.codeforces` is gone. */
  private async recoverAll(folder: string): Promise<Problem[]> {
    const { store } = this;
    const recovered: Problem[] = [];
    for (const name of store ? await readdir(folder).catch(() => []) : []) {
      const file = join(folder, name);
      const problem = this.languageOf(file) && (await this.exclusively(() => store!.recover(file, this.nameOf)));
      if (problem) recovered.push(problem);
    }
    return recovered;
  }

  /** Shows the page for a `.contest` file. */
  private async openContestFile(uri: vscode.Uri, panel: vscode.WebviewPanel) {
    const id = parseContestId(await readFile(uri.fsPath, 'utf8'));
    if (!id) {
      panel.webview.html = '<p>This file has no address of a Codeforces contest in it.</p>';
      return;
    }
    await this.recoverAll(dirname(uri.fsPath));
    if (!isFileOpen(uri)) return this.contestPages.open(id, panel);
    await this.editors.arrange(async () => {
      await this.editors.withdraw(uri, panel);
      await this.contestPages.show(id, create => this.editors.addContest(create));
    });
  }

  /** Shows all problems of a contest and what is done of them. */
  private async showContest(id = this.active?.contestId) {
    if (!id) return;
    await this.editors.arrange(() => this.contestPages.show(id, create => this.editors.addContest(create)));
  }

  private async restoreContest(panel: vscode.WebviewPanel, id = this.active?.contestId) {
    if (!id) return panel.dispose();
    this.contestPages.restore(id, panel);
    // The only tab there is goes with the active problem, even if nobody looked at it for a while.
    if (this.switched && this.active) this.contestPages.follow(this.active.contestId);
  }

  /** Gets the list of problems, unless it is here and final. */
  private async loadRecord(id: number) {
    await this.catalog.restore();
    const store = this.store ?? this.cache;
    const saved = this.records.get(id) ?? (await store.readContest(id));
    if (saved) this.records.set(id, saved);
    this.contestPages.update();
    if (saved?.over || this.recordLoads.get(id)?.phase === 'loading') return;
    this.recordLoads.set(id, { phase: 'loading' });
    this.contestPages.update();
    try {
      const problems = await this.contests.problems(id);
      const contest = this.contests.known(id);
      const record = { name: contest?.name, startTimeSeconds: contest?.startTimeSeconds, over: contest?.phase === 'FINISHED', problems };
      this.records.set(id, record);
      this.recordLoads.delete(id);
      await store.writeContest(id, record);
    } catch (error) {
      this.recordLoads.set(id, { phase: 'failed', text: error instanceof Error ? error.message : String(error) });
    }
    this.contestPages.update();
  }

  private contestState(id: number): ContestState {
    const record = this.records.get(id);
    const known = this.round(id);
    const problems: RoundProblem[] = this.contests.running(id) ?? record?.problems ?? known.map(problem => ({ ...problem, tags: [] }));
    const start = record?.startTimeSeconds;
    return {
      id,
      complete: record !== undefined,
      name: record?.name ?? this.contests.nameOf(id) ?? known.find(problem => problem.contestName)?.contestName ?? `Contest ${id}`,
      time: record?.over && start ? dateOf(start) : this.contests.timeOf(id),
      page: this.recordLoads.get(id),
      problems: problems.map(({ index, name, rating, solvedCount }) => {
        const ref = { contestId: id, index, name };
        return {
          id: problemId(ref),
          index,
          name,
          // Ratings come some days after the contest.
          rating: this.catalog.get(this.catalog.idOf(ref))?.rating ?? rating,
          solvedCount: record?.over ? undefined : solvedCount,
          status: this.catalog.status(ref),
          tries: this.catalog.tries(ref),
          started: Boolean(this.store?.get(problemId(ref))?.source),
          abandoned: Boolean(this.store?.get(problemId(ref))?.abandoned),
          submission: this.submissions.get(problemId(ref)),
          saved: this.library.isSaved(problemId(ref)),
        };
      }),
    };
  }

  private async onContest(message: ContestMessage, id: number) {
    switch (message.type) {
      case 'open':
        return this.openCommand(message.id);
      case 'browse-contest':
        return this.showPage(contestUrl(id));
      case 'reload':
        return this.loadRecord(id);
      case 'ready':
        return;
      default:
        return this.onAction(message);
    }
  }

  private async onAction({ type, ids }: ProblemsAction) {
    switch (type) {
      case 'start':
        return this.startAll(ids);
      case 'load':
        return this.loadMissing(ids);
      case 'browse':
        return this.browse(ids);
      case 'submit':
        return this.submitAll(ids);
      case 'save':
        return this.toggleSaved(ids);
      case 'remove':
        return this.remove(ids);
    }
  }

  /** Whether the statement or what came with it is missing. */
  private async isIncomplete(problem: Problem): Promise<boolean> {
    const came = problem.contestName !== undefined || problem.timeLimitMs !== undefined;
    return !came || !(await this.storeOf(problem).statement(problem.id));
  }

  /** Creates the solution file and opens it. Pressing the button twice does it once. */
  private startSolving(problem: Problem): Promise<void> {
    this.starting ??= this.startNow(problem).finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async startNow(shown: Problem) {
    const { id } = shown;
    await this.syncing;
    const from = this.storeOf({ id });
    const store = await this.needStore();
    await this.language();
    const request = ++this.request;
    this.wanted = id;
    const started = await this.exclusively(async () => {
      // One that could not be loaded is only on screen.
      return store.get(id) ?? store.adopt(from.get(id) ?? shown, from);
    });
    delete started.abandoned;
    await this.openSolution(started, () => request === this.request);
    if (!isHidden()) await this.showQuestion(started);
  }

  // Several problems at once

  private refsOf(ids: string[]): ProblemRef[] {
    return ids.flatMap(id => this.refOf(id) ?? []).map(({ contestId, index }) => ({ contestId, index }));
  }

  /** Asks before something is done to a lot of problems, and refuses if there are far too many. */
  private async confirmMany(count: number, question: string, detail: string, confirm: string) {
    if (count > AT_MOST) throw new Error(`Select at most ${AT_MOST} problems for this.`);
    if (count <= ASK_ABOVE) return;
    if ((await vscode.window.showWarningMessage(question, { modal: true, detail }, confirm)) !== confirm) throw new vscode.CancellationError();
  }

  private async browse(ids: string[]) {
    await this.confirmMany(ids.length, `Open ${ids.length} problems in Codeforces?`, 'Each one opens in a tab of its own.', 'Open');
    for (const ref of this.refsOf(ids)) await this.showPage(problemUrl(ref));
  }

  private startAll(ids: string[]): Promise<void> {
    this.starting ??= this.startAllNow(ids).finally(() => (this.starting = undefined));
    return this.starting;
  }

  /** Creates solutions for problems that have none, and opens the first. The statements come after that, because the files are there at once. */
  private async startAllNow(ids: string[]) {
    await this.syncing;
    const refs = this.refsOf(ids).filter(ref => {
      const known = this.store?.get(problemId(ref));
      return !known?.source || known.abandoned;
    });
    if (!refs.length) return;
    await this.confirmMany(refs.length, `Start solving ${refs.length} problems?`, 'This creates a solution file for each of them.', 'Start Solving');
    const store = await this.needStore();
    await this.language();
    const request = ++this.request;
    const current = () => request === this.request;
    await this.catalog.restore();
    // Names of contests may be part of the file names.
    await this.contests.find(refs[0].contestId);
    const nameless: ProblemRef[] = [];
    for (const ref of refs) if ((await this.known(ref)).name === problemId(ref)) nameless.push(ref);
    if (nameless.length && !(await this.loadAll(nameless))) return;

    const now = Date.now();
    const started: Problem[] = [];
    for (const ref of refs) {
      const problem = await this.exclusively(async () => {
        const known = this.find(problemId(ref));
        return known && (store.get(known.id) ?? store.adopt(known, this.cache));
      });
      if (!problem) continue;
      // The one opened last is the first in the list, and these keep their order.
      delete problem.abandoned;
      await this.createSolution(problem, now - started.length);
      started.push(problem);
    }
    const [first] = started;
    if (!first) return;
    if (current()) {
      this.wanted = first.id;
      await this.openSolution(first, current);
      if (!isHidden()) await this.showQuestion(first);
    }
    this.problemsView.update();
    this.refresh();
    // Not part of starting, which would block the button of another problem meanwhile.
    void this.guard(async () => {
      const missing = await this.missing(refs);
      if (missing.length > 1) await this.loadAll(missing);
      else if (missing.length) await this.complete(this.find(problemId(missing[0]))!);
    });
  }

  /** Those whose statement or samples are not here. */
  private async missing(refs: ProblemRef[]): Promise<ProblemRef[]> {
    const missing: ProblemRef[] = [];
    for (const ref of refs) {
      const problem = this.find(problemId(ref));
      if (!problem || (await this.isIncomplete(problem))) missing.push(ref);
    }
    return missing;
  }

  private async loadMissing(ids: string[]) {
    if (ids.length > AT_MOST) throw new Error(`Select at most ${AT_MOST} problems for this.`);
    const refs = this.refsOf(ids);
    const missing = await this.missing(refs);
    if (missing.length) return this.loadAll(missing);
    void vscode.window.showInformationMessage(refs.length === 1 ? 'The statement and samples are here already.' : 'All statements and samples are here already.');
  }

  /** Gets statements and samples from Codeforces, one page after the other, and says what could not be loaded. Returns whether the user let it finish. */
  private async loadAll(refs: ProblemRef[]): Promise<boolean> {
    const failed: ProblemRef[] = [];
    let reason: string | undefined;
    const finished = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: refs.length === 1 ? 'Loading problem' : `Loading ${refs.length} problems`, cancellable: true },
      async (progress, token) => {
        const work = async () => {
          for (const round of byContest(refs)) {
            if (token.isCancellationRequested) return;
            progress.report({ message: this.contests.nameOf(round[0].contestId) });
            if (round.length > 1 && reason !== UNREACHABLE) reason = (await this.loadTogether(round)) ?? reason;
            for (const ref of await this.missing(round)) {
              if (token.isCancellationRequested) return;
              // Without a connection, the others would only take long to fail.
              if (reason !== UNREACHABLE) {
                const problem = await this.known(ref);
                progress.report({ message: problemHeading(problem) });
                await this.load(problem);
                const load = this.loads.get(problem.id);
                if (load?.phase !== 'failed') continue;
                reason = load.text;
              }
              failed.push(ref);
            }
            progress.report({ increment: (100 * round.length) / refs.length });
          }
        };
        // The page that is on its way still arrives, but nobody has to wait for it.
        await Promise.race([work(), new Promise(resolve => token.onCancellationRequested(resolve))]);
        return !token.isCancellationRequested;
      },
    );
    this.problemsView.update();
    if (finished && failed.length) {
      void this.guard(async () => {
        const again = 'Try Again';
        const message = `Couldn't load ${named(failed.map(problemId), 'problems')}. ${reason}`;
        if ((await vscode.window.showWarningMessage(plain(message), again)) === again) await this.loadAll(failed);
      });
    }
    return finished;
  }

  /** Loads problems of one contest from the page that has all of them. Returns why that did not work, which it does not for every contest. */
  private async loadTogether(refs: ProblemRef[]): Promise<string | undefined> {
    const ids = new Set(refs.map(problemId));
    for (const id of ids) this.loads.set(id, { phase: 'loading' });
    this.refresh();
    try {
      const page = await this.pages.read(`${contestUrl(refs[0].contestId)}/problems`);
      const isWanted = (ref: ProblemRef | undefined) => ref !== undefined && ids.has(problemId(ref));
      await this.receive({ ...page, problems: page.problems.filter(({ url }) => isWanted(parseProblemRef(url))) });
      return undefined;
    } catch (error) {
      if (!(error instanceof PageError)) console.error(error);
      return error instanceof Error ? error.message : String(error);
    } finally {
      for (const id of ids) this.loads.delete(id);
      this.refresh();
    }
  }

  private exclusively<T>(work: () => Promise<T>): Promise<T> {
    const result = this.storing.then(work);
    this.storing = result.catch(() => {});
    return result;
  }

  /** Gets the statement and samples from Codeforces. */
  private async load(problem: Problem) {
    this.setLoad(problem.id, { phase: 'loading' });
    try {
      const page = await this.pages.read(problemUrl(problem));
      const received = await this.receive(page);
      // Closing a tab in front uncovers some solution, which is not a wish to work on that one.
      if (page.shown && this.active?.id !== problem.id) this.activate(this.find(problem.id));
      // For a problem that does not exist, Codeforces shows the one looked at before.
      if (!received.some(({ id }) => id === problem.id)) throw new PageError(explain(page));
      this.setLoad(problem.id, undefined);
    } catch (error) {
      if (!(error instanceof PageError)) console.error(error);
      // A mistyped number must not stay around as a problem of its round.
      if (!problem.source && !problem.tests.length && !this.catalog.get(problem.id)) await this.storeOf(problem).remove(problem.id);
      this.setLoad(problem.id, { phase: 'failed', text: error instanceof Error ? error.message : String(error) });
    }
  }

  private setLoad(id: string, load: PageLoad | undefined) {
    if (load) this.loads.set(id, load);
    else this.loads.delete(id);
    this.refresh();
  }

  /** Stores what a page showed, and returns its problems. */
  private async receive({ problems, handle }: PageState): Promise<Problem[]> {
    await this.catalog.restore();
    const received: Problem[] = [];
    for (const item of problems) {
      const ref = parseProblemRef(item.url);
      if (!ref) continue;
      const problem = await this.exclusively(async () => {
        const store = this.storeOf({ id: problemId(ref) });
        const merged = await store.merge(ref, item);
        if (this.addListing(merged)) await store.save(merged);
        return merged;
      });
      this.loads.delete(problem.id);
      void this.storeOf(problem).savePictures(problem.id);
      received.push(problem);
    }
    const active = received.find(problem => problem.id === this.active?.id);
    if (active) {
      this.active = active;
      this.run = { phase: 'idle' };
      await this.statement.follow(active);
    }
    this.refresh();
    void this.guard(() => this.onSignedIn(handle));
    return received;
  }

  /** Creates the files of a solution, as far as they are missing. Returns where the cursor goes in a new one. */
  private async createSolution(problem: Problem, openedAt = Date.now()): Promise<number | undefined> {
    const store = this.store!;
    let cursor: number | undefined;
    if (problem.source && !(await store.hasSolution(problem))) {
      // The user may have moved it, and the question along with it.
      const question = await store.searchQuestion(problem.id);
      if (question) await this.recoverAll(dirname(question));
    }
    if (!(await store.hasSolution(problem))) {
      // A solution that was deleted comes back in the language it had.
      const known = problem.source && this.languageOf(problem.source);
      const { key, language } = known || (await this.language());
      const { text, cursor: position } = fillTemplate(await this.template(key, language));
      if (!problem.source) {
        const contestName = this.contests.nameOf(problem.contestId) ?? problem.contestName ?? this.records.get(problem.contestId)?.name;
        await store.start(problem, await store.newSource(settings().get('filePattern', ''), { ...problem, contestName }, language.extension, this.nameOf));
      }
      const path = store.sourcePath(problem)!;
      await mkdir(dirname(path), { recursive: true });
      try {
        await create(path, text);
        cursor = position;
      } catch (error) {
        // There is a solution already. Never write over it.
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
    }
    problem.openedAt = openedAt;
    await store.save(problem);
    await store.ensureQuestion(problem);
    if (isByContest(settings().get('filePattern', ''))) await store.saveContest(problem, this.contests.nameOf(problem.contestId));
    return cursor;
  }

  /** Opens the solution file, creating it from the template the first time. */
  private async openSolution(problem: Problem, current = () => true) {
    const store = this.store!;
    const cursor = await this.createSolution(problem);
    if (!current()) return;
    this.activate(problem);
    this.problemsView.update();
    const document = await vscode.workspace.openTextDocument(store.sourcePath(problem)!);
    if (!current()) return;
    await this.showAt(document, cursor);
    setContext('solutionActive', true);
    // Another problem was opened while this file was on its way.
    if (!current()) this.activate(this.wanted ? this.find(this.wanted) : undefined);
  }

  /** Opens a document with the cursor in place from the start, because the user may type at once. */
  private showAt(document: vscode.TextDocument, cursor = -1) {
    const start = document.positionAt(cursor);
    return this.editors.showCode(document, { preview: false, selection: cursor < 0 ? undefined : new vscode.Range(start, start) });
  }

  private async template(key: string, language: Language): Promise<string> {
    const path = settings().get<Record<string, string>>('templates', {})[key];
    if (!path || typeof path !== 'string') return language.template;
    const file = isAbsolute(path) || path.startsWith('~') ? expandHome(path) : join(this.store!.root, path);
    return readFile(file, 'utf8').catch(() => {
      throw new Error(`Couldn't read the template ${file}. Check codeforces.templates in your settings.`);
    });
  }

  private async importContest(id?: number) {
    if (!id) {
      const text = await vscode.window.showInputBox({
        title: 'Import contest',
        placeHolder: '2301 or https://codeforces.com/contest/2301',
        validateInput: value =>
          !value.trim() || parseContestId(value) ? undefined : 'Enter a contest number, or paste its address.',
      });
      id = text ? parseContestId(text) : undefined;
    }
    if (!id) return;
    const round = id;
    await vscode.window.withProgress({ location: { viewId: 'codeforces.contests' } }, async () => {
      await this.openProblem(await this.loadContest(round));
    });
  }

  /** Loads every problem of a round and returns the first. */
  private async loadContest(id: number): Promise<Problem> {
    const page = await this.pages.read(`${contestUrl(id)}/problems`);
    const first = (await this.receive(page)).find(problem => problem.contestId === id);
    if (!first) throw new PageError(explain(page));
    return first;
  }

  /** Loads a round the user has been waiting for, and gets out of the way if they are doing something else. */
  private async loadStarted(id: number) {
    const first = await vscode.window.withProgress({ location: { viewId: 'codeforces.contests' } }, () => this.loadContest(id));
    this.contests.repaint();
    void this.guard(async () => {
      if (Date.now() - this.lastBusy > IDLE_MS) return this.openProblem(first);
      const open = `Open Problem ${first.index}`;
      const message = `${this.contests.nameOf(id) ?? first.contestName ?? `Contest ${id}`} has started.`;
      if ((await vscode.window.showInformationMessage(plain(message), open)) === open) await this.openProblem(first);
    });
  }

  private async showStatement() {
    const { active } = this;
    if (!active) return;
    await this.showQuestion(active);
    // Also from behind a maximised group.
    this.statement.uncover(active);
    if (await this.isIncomplete(active)) await this.load(active);
  }

  private async showPage(url: string, here = false) {
    await this.pages.show(url, here);
  }

  /** Opens what the authors wrote about the round, which gives the problem away. */
  private async openEditorial(problem: Problem) {
    if (!isOver(await this.contests.find(problem.contestId))) throw new Error('The editorial comes after the round.');
    if (this.catalog.status(problem) !== 'solved' && settings().get('confirmEditorial', true)) {
      const open = 'Open Editorial';
      const detail = 'The editorial explains the solution.';
      const choice = await vscode.window.showWarningMessage(`You haven't solved ${problem.id} yet.`, { modal: true, detail }, open);
      if (choice !== open) return;
    }
    const url = problem.editorial ?? (await this.findEditorial(problem));
    if (!url) return void vscode.window.showInformationMessage('Codeforces has no editorial for this round.');
    await this.showPage(url);
    await this.reviews.editorialOpened(problem.id);
  }

  private async findEditorial({ id, contestId, index }: Problem): Promise<string | undefined> {
    const page = await vscode.window.withProgress({ location: { viewId: 'codeforces.solve' } }, () =>
      this.pages.read(problemUrl({ contestId, index })),
    );
    const shown = page.problems.find(({ url }) => {
      const ref = parseProblemRef(url);
      return ref && problemId(ref) === id;
    });
    if (!shown) throw new PageError(explain(page));
    await this.exclusively(async () => {
      const problem = this.find(id);
      if (!problem || !shown.editorial) return;
      problem.editorial = shown.editorial;
      await this.storeOf(problem).save(problem);
    });
    return shown.editorial;
  }

  /** Codeforces lists only accepted solutions on the status page of a single problem. */
  private async showAccepted({ contestId, index }: Problem) {
    if (!isOver(await this.contests.find(contestId))) throw new Error('Solutions of others can be seen after the round.');
    await this.showPage(`${contestUrl(contestId)}/status/${index}`);
  }

  private async showMine({ contestId }: Problem) {
    const { handle } = this.accounts;
    if (handle) await this.showPage(`${HOME}submissions/${encodeURIComponent(handle)}/contest/${contestId}`);
  }

  private async copyStatement(problem: Problem) {
    const html = await this.storeOf(problem).statement(problem.id);
    const text = html && describe(problem, html)?.text;
    if (!text) throw new Error('This problem has no statement yet.');
    await copy(text, 'statement');
  }

  /** Puts the starting code back. That is not saved, so the file has the old one until the user goes on. */
  private async startOver() {
    const { problem, file } = await this.solution();
    const { key, language } = this.languageOf(file) ?? (await this.language());
    const { text, cursor } = fillTemplate(await this.template(key, language));
    const document = await vscode.workspace.openTextDocument(file);
    const old = document.getText();
    const replace = async (code: string) => {
      const edit = new vscode.WorkspaceEdit();
      edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), code);
      await vscode.workspace.applyEdit(edit);
    };
    const mark = async (again: boolean) => {
      const now = this.store?.get(problem.id);
      if (!now) return;
      if (again) now.again = true;
      else delete now.again;
      await this.store!.save(now);
      this.refresh();
    };
    const { again = false } = problem;
    await this.showAt(document);
    await replace(text);
    await this.showAt(document, cursor);
    // So that it can be tested and submitted like a new one.
    if (this.submissions.get(problem.id)?.phase !== 'judging') this.submissions.delete(problem.id);
    await mark(this.catalog.status(problem) === 'solved');
    if ((await vscode.window.showInformationMessage(plain(`Started ${problemHeading(problem)} over.`), 'Undo')) !== 'Undo') return;
    await replace(old);
    await mark(again);
  }

  /** Links to problems open as problems. Everything else on Codeforces opens as a page. */
  private async followLink(url: string) {
    const ref = parseProblemRef(url);
    if (ref) return this.openProblem(ref);
    if (/^https?:\/\/([\w-]+\.)*codeforces\.com\//i.test(url)) await this.showPage(url.replace(/^http:/i, 'https:'));
  }

  // Running tests

  private languages() {
    return resolveLanguages(settings().get<Record<string, Partial<Language>>>('languages', {}));
  }

  /** The language a file is written in. */
  private languageOf(file: string): { key: string; language: Language } | undefined {
    const languages = this.languages();
    const language = languageForFile(languages, file, settings().get('language', ''));
    const key = Object.keys(languages).find(key => languages[key] === language);
    return language && key ? { key, language } : undefined;
  }

  /** The language for new solutions. Asks the first time. */
  private async language(): Promise<{ key: string; language: Language }> {
    const key = settings().get('language', '') || (await this.pickLanguage());
    const language = this.languages()[key];
    if (!language) throw new Error(`There is no language "${key}". Check codeforces.language in your settings.`);
    return { key, language };
  }

  private async pickLanguage(): Promise<string> {
    const current = settings().get('language', '');
    const items = await Promise.all(
      Object.entries(this.languages()).map(async ([key, language]) => {
        const tool = toolOf(language);
        const missing = tool && !(await isInstalled(tool)) ? `${tool} is not installed` : '';
        return { key, label: language.name, description: [key === current && 'current', missing].filter(Boolean).join(', '), missing };
      }),
    );
    items.sort((a, b) => Number(Boolean(a.missing)) - Number(Boolean(b.missing)) || a.label.localeCompare(b.label));
    const choice = await vscode.window.showQuickPick(items, { title: 'Which language do you solve in?', placeHolder: 'You can change this at any time' });
    if (!choice) throw new vscode.CancellationError();
    await changeSetting('language', choice.key);
    return choice.key;
  }

  /** Changes the language for new solutions, and for the open problem. Its old file stays. */
  private async changeLanguage() {
    await this.pickLanguage();
    const { active, store } = this;
    if (!active?.source || !store) return;
    const { language } = await this.language();
    if (active.source.endsWith(language.extension)) return;
    this.runner?.abort();
    this.run = { phase: 'idle' };
    active.source = active.source.replace(/\.[^./]*$/, language.extension);
    await this.openSolution(active);
  }

  private async solution() {
    const { active: problem, store } = this;
    const file = problem && store?.sourcePath(problem);
    if (!problem || !file) throw new Error('Open a problem first.');
    await this.saveOpen(file);
    // Whoever runs it is working on it.
    if (problem.abandoned) await this.setAbandoned([problem.id], false);
    const language = this.languageFor(file);
    await this.saveIncluded(file, language);
    return { problem, file, language };
  }

  /** Saves a file that is about to run, if it has changes. */
  private async saveOpen(file: string) {
    // Through a Uri, because VS Code writes Windows drive letters its own way.
    const { fsPath } = vscode.Uri.file(file);
    const unsaved = vscode.workspace.textDocuments.find(document => document.uri.fsPath === fsPath && document.isDirty);
    this.saving = fsPath;
    try {
      if (unsaved && !(await unsaved.save())) throw new Error(`Couldn't save ${basename(file)}.`);
    } finally {
      this.saving = undefined;
    }
  }

  /** The user's own headers and modules run and get submitted as well. A saved one may turn out to need more of them. */
  private async saveIncluded(file: string, language: Language) {
    const saved = new Set<string>();
    for (;;) {
      const unsaved = vscode.workspace.textDocuments.filter(({ isDirty, uri }) => isDirty && uri.scheme === 'file').map(({ uri }) => uri.fsPath);
      const next = unsaved.length && (await filesOf(file, language)).find(path => !saved.has(path) && unsaved.includes(vscode.Uri.file(path).fsPath));
      if (!next) return;
      saved.add(next);
      await this.saveOpen(next);
    }
  }

  private languageFor(file: string): Language {
    const language = this.languageOf(file)?.language;
    if (!language) throw new Error(`No language is set up for ${basename(file)}. Add one in codeforces.languages.`);
    return language;
  }

  private showRun() {
    setContext('running', this.run.phase === 'compiling' || this.run.phase === 'running');
    const results = this.run.phase === 'done' ? Object.values(this.run.results) : [];
    const failed = results.filter(r => isRejected(r) || r.outcome === 'stopped').length;
    this.solveView.badge = failed ? { value: failed, tooltip: `${failed} failing` } : undefined;
    this.refresh();
  }

  /** Runs all tests, or `only` some of them. */
  private async runTests(only?: string[]) {
    if (this.active && !this.active.source) return this.startSolving(this.active);
    const { problem, file, language } = await this.solution();
    const tests = only ? problem.tests.filter(test => only.includes(test.id)) : problem.tests;
    await vscode.commands.executeCommand('codeforces.solve.focus', { preserveFocus: true });
    if (!tests.length) return;

    void this.noteMerging();
    const store = this.storeOf(problem);
    const helpers = await this.readyHelpers(file);
    const code = await this.outgoingCode(file, language);
    this.runner?.abort();
    const runner = (this.runner = new AbortController());
    const outdated = (this.outdated = new Set());
    // Results of the other tests only stay if they are about the same code.
    const isSame = code !== '' && this.tested?.id === problem.id && this.tested.code === code && this.judgedBy === helpers.stamp;
    const kept = only && isSame && this.run.phase === 'done' ? this.run.results : {};
    const tested = (this.tested = { id: problem.id, code });
    this.judgedBy = helpers.stamp;
    const real = asksForReals((await store.statement(problem.id)) ?? '');
    /** If it was saved meanwhile, there is no telling which code the results are about. */
    const checkCode = async () => {
      if ((await this.outgoingCode(file, language)) !== code) tested.code = '';
    };
    const update = (run: RunState) => {
      if (this.runner !== runner || this.active?.id !== problem.id) return;
      this.run = run;
      this.showRun();
    };

    update({ phase: 'compiling', pending: tests.map(({ id }) => id) });
    try {
      const { command, warnings } = await build(language, file, this.buildRoot, runner.signal);
      await checkCode();
      const solve = await this.solver(problem, command, file, helpers, real, runner.signal);
      if (runner.signal.aborted) return update({ phase: 'idle' });
      const results: Record<string, TestResult> = { ...kept };
      for (const test of tests) delete results[test.id];
      const pending = new Set(tests.map(test => test.id));
      const publish = (phase: 'running' | 'done') =>
        update({
          phase,
          results: Object.fromEntries(Object.entries(results).filter(([id]) => !outdated.has(id))),
          pending: [...pending],
          warnings: warnings || undefined,
        });
      publish('running');
      await runAll(tests, async test => {
        results[test.id] = runner.signal.aborted
          ? { outcome: 'stopped', ms: 0, stdout: '', stderr: '' }
          : await solve(test, runner.signal);
        pending.delete(test.id);
        publish('running');
      });
      // A script is read again for every test.
      if (!language.compile?.length) await checkCode();
      publish('done');
      void this.noteChanges();
    } catch (error) {
      if (runner.signal.aborted) return update({ phase: 'idle' });
      if (error instanceof CompileError) return update({ phase: 'compile-error', output: error.message });
      if (error instanceof HelperError) return update(failure(error));
      update({ phase: 'idle' });
      throw error;
    }
  }

  private get buildRoot() {
    return join(this.context.globalStorageUri.fsPath, 'build');
  }

  /** The way tests of a problem are run and judged: by its judge, its checker, or a comparison. */
  private async solver(problem: Problem, command: string[], file: string, helpers: Helpers, real: number | undefined, signal: AbortSignal) {
    const cwd = dirname(file);
    const limit = Math.round((problem.timeLimitMs ?? DEFAULT_TIME_LIMIT) * this.timeLimitFactor);
    const judge = helpers.judge && (await this.buildHelper(helpers.judge, signal));
    const checker = !judge && helpers.checker ? await this.buildHelper(helpers.checker, signal) : undefined;
    return async (test: Pick<TestCase, 'input' | 'expected'>, stop: AbortSignal): Promise<TestResult> => ({
      ...(await (judge
        ? interact(command, judge, test, cwd, limit, stop)
        : runTest(command, test, cwd, limit, stop, real, checker && (output => check(checker, test, output, cwd, stop))))),
      limitMs: limit,
    });
  }

  private get timeLimitFactor() {
    return within(settings().get('timeLimitFactor', 1), 0.1, 10);
  }

  private async buildHelper(file: string, signal: AbortSignal): Promise<Program> {
    try {
      return { file, command: (await build(this.languageFor(file), file, this.buildRoot, signal)).command };
    } catch (error) {
      if (error instanceof CompileError) throw new HelperError(`${basename(file)} didn't compile`, error.message, undefined, file);
      throw error;
    }
  }

  /** The helpers of a solution, saved, with a mark that changes when the checker, the judge or the time limit does. */
  private async readyHelpers(file: string): Promise<Helpers & { stamp: string }> {
    const helpers = await findHelpers(file, Object.values(this.languages()));
    for (const helper of Object.values(helpers)) await this.saveOpen(helper);
    return { ...helpers, stamp: await this.stamp(helpers) };
  }

  private async stamp({ judge, checker }: Helpers): Promise<string> {
    const file = judge ?? checker;
    const judging = file ? `${file}\n${await readFile(file, 'utf8').catch(() => '')}` : '';
    return `${this.timeLimitFactor}\n${judging}`;
  }

  /** Notices helpers that came, went or changed. Results from an older checker, judge or time limit no longer count. */
  private async syncHelpers() {
    const { active } = this;
    const file = active && this.store?.sourcePath(active);
    const helpers = file ? await findHelpers(file, Object.values(this.languages())) : {};
    const stamp = await this.stamp(helpers);
    if (active !== this.active) return;
    this.helpers = helpers;
    if (this.stressParts && file) {
      const parts = await this.partsOf(active, file, helpers);
      if (active === this.active && this.stressParts) this.stressParts = parts;
    }
    for (const role of ROLES) setContext(`has${role[0].toUpperCase()}${role.slice(1)}`, Boolean(helpers[role]));
    if (this.run.phase === 'idle' || stamp === this.judgedBy) return this.refresh();
    this.runner?.abort();
    this.run = { phase: 'idle' };
    this.showRun();
  }

  /** Opens a helper of the active solution, creating it the first time. */
  private async openHelper(role: Role) {
    if (!this.active) return;
    if (!this.active.source) return this.startSolving(this.active);
    const source = this.store!.sourcePath(this.active)!;
    const path = (await findHelpers(source, Object.values(this.languages())))[role] ?? (await this.createHelper(this.active, source, role));
    const { text, cursor } = await this.starterFor(this.active, path, role);
    const document = await vscode.workspace.openTextDocument(path);
    // As long as it is as we made it, the cursor goes where the work begins.
    await this.showAt(document, isSameCode(document.getText(), text) ? cursor : -1);
  }

  private async createHelper(problem: Problem, source: string, role: Role): Promise<string> {
    const { language } = this.languageOf(source) ?? (await this.language());
    const path = helperPath(source, role, language.extension);
    await create(path, (await this.starterFor(problem, path, role)).text);
    await this.syncHelpers();
    return path;
  }

  /** What a new helper of a problem has in it. */
  private async starterFor(problem: Problem, path: string, role: Role) {
    const { key, language } = this.languageOf(path) ?? (await this.language());
    const solution = role === 'brute' ? await this.template(key, language) : undefined;
    const shape = role === 'gen' ? await this.shapeOf(problem) : undefined;
    const interactive = problem.interactive || Boolean(this.helpers.judge);
    return { ...fillTemplate(helperTemplate(role, language.extension, { solution, shape, interactive })), isExample: !shape || shape.rules.length > 0 };
  }

  /** What the input of a problem looks like, if the statement tells. A judge reads whatever its author likes. */
  private async shapeOf(problem: Problem) {
    if (problem.interactive || this.helpers.judge) return undefined;
    const samples = problem.tests.filter(({ sample }) => sample).map(({ input }) => input);
    return findShape((await this.storeOf(problem).statement(problem.id)) ?? '', samples);
  }

  /** The files a stress test needs, and which of them still have to be written. */
  private async partsOf(problem: Problem, source: string, helpers: Helpers): Promise<StressPart[]> {
    // A judge knows by itself whether an answer is right.
    const roles: Role[] = helpers.judge || problem.interactive ? ['judge', 'gen'] : ['gen', 'brute'];
    return Promise.all(
      roles.map(async (role): Promise<StressPart> => {
        const path = helpers[role];
        if (!path) return { role, file: basename(helperPath(source, role, this.languageFor(source).extension)), state: 'missing' };
        const text = await readFile(path, 'utf8').catch(() => '');
        const starters = [await this.starterFor(problem, path, role)];
        // It may have been made before the statement was there.
        if (role === 'gen') starters.push({ ...fillTemplate(helperTemplate(role, path)), isExample: true });
        const isExample = !text.trim() || starters.some(starter => starter.isExample && isSameCode(text, starter.text));
        return { role, file: basename(path), state: isExample ? 'example' : 'ready' };
      }),
    );
  }

  /** Runs random tests until the solution fails one, which then joins the tests of the problem. */
  private async stressTest() {
    if (this.active && !this.active.source) return this.startSolving(this.active);
    const { problem, file, language } = await this.solution();
    let helpers = await this.readyHelpers(file);
    let parts = await this.partsOf(problem, file, helpers);
    const missing = parts.filter(({ state }) => state === 'missing');
    for (const { role } of missing) await this.createHelper(problem, file, role);
    if (missing.length) {
      helpers = await this.readyHelpers(file);
      parts = await this.partsOf(problem, file, helpers);
    }
    if (this.active !== problem) return;
    await vscode.commands.executeCommand('codeforces.solve.focus', { preserveFocus: true });
    const next = parts.find(({ state }) => state !== 'ready');
    this.stressParts = next && parts;
    this.refresh();
    // One file at a time. The view lists the others.
    if (next) return this.openHelper(next.role);

    const store = this.storeOf(problem);
    const real = asksForReals((await store.statement(problem.id)) ?? '');
    const files = [file, helpers.gen!, helpers.judge ?? helpers.brute!, ...(!helpers.judge && helpers.checker ? [helpers.checker] : [])];
    const read = async () => JSON.stringify(await Promise.all(files.map(path => readFile(path, 'utf8').catch(() => ''))));
    const before = await read();
    const code = await this.outgoingCode(file, language);
    this.runner?.abort();
    const runner = (this.runner = new AbortController());
    this.outdated = new Set();
    this.judgedBy = helpers.stamp;
    this.stressing = new Set(files.map(path => vscode.Uri.file(path).fsPath));
    this.interrupted = undefined;
    this.tested = { id: problem.id, code };
    const update = (run: RunState) => {
      if (this.runner !== runner || this.active?.id !== problem.id) return;
      this.run = run;
      this.showRun();
    };

    update({ phase: 'compiling' });
    let passed = 0;
    let warnings: string | undefined;
    const publish = (phase: 'running' | 'done') => update({ phase, results: {}, pending: [], warnings, stress: { passed, ...(phase === 'done' && { changed: this.interrupted }) } });
    try {
      const built = await build(language, file, this.buildRoot, runner.signal);
      warnings = built.warnings || undefined;
      const solve = await this.solver(problem, built.command, file, helpers, real, runner.signal);
      const generator = await this.buildHelper(helpers.gen!, runner.signal);
      const brute = helpers.judge ? undefined : await this.buildHelper(helpers.brute!, runner.signal);
      if (runner.signal.aborted) return update({ phase: 'idle' });
      publish('running');
      if (brute) {
        const names = testNames(problem.tests);
        const samples = problem.tests.filter(({ sample, expected }) => sample && expected.trim()).map(test => ({ ...test, name: names.get(test.id)! }));
        const checker = helpers.checker ? await this.buildHelper(helpers.checker, runner.signal) : undefined;
        await checkBrute(brute, samples, { checker, real, cwd: dirname(file), signal: runner.signal });
      }
      const shape = await this.shapeOf(problem);
      let shown = Date.now();
      const find = await stress({
        generator,
        brute,
        complain: shape && (input => misfit(shape.steps, input)),
        solve,
        cwd: dirname(file),
        signal: runner.signal,
        onCount: count => {
          passed = count;
          if (Date.now() - shown < 250 || runner.signal.aborted) return;
          shown = Date.now();
          publish('running');
        },
      });
      // Saved while it ran, so the failure may come from a half-written program.
      if (!find || runner.signal.aborted || (await read()) !== before) return publish('done');
      const { seed, input, expected, result } = find;
      const known = problem.tests.find(test => test.input === input);
      const test = known ?? { id: newTestId(), input, expected, sample: false };
      if (!known) problem.tests.push(test);
      else if (!known.expected.trim()) known.expected = expected;
      await store.save(problem);
      update({ phase: 'done', results: { [test.id]: result }, pending: [], warnings, stress: { passed, found: { seed, test: test.id } } });
    } catch (error) {
      if (runner.signal.aborted || (await read()) !== before) return passed || this.interrupted ? publish('done') : update({ phase: 'idle' });
      if (error instanceof CompileError) return update({ phase: 'compile-error', output: error.message });
      if (error instanceof HelperError) return update(failure(error));
      update({ phase: 'idle' });
      throw error;
    } finally {
      if (this.runner === runner) this.stressing = new Set();
      void this.noteChanges();
    }
  }

  /** The solution with your headers in it, so that a change in one of those counts as well. */
  private async outgoingCode(file: string, language: Language): Promise<string> {
    return (await merge(file, language).catch(() => undefined))?.code ?? '';
  }

  /** Runs the solution on one test in the debugger. */
  private async debugTest(only?: string) {
    if (this.active && !this.active.source) return this.startSolving(this.active);
    const { problem, file, language } = await this.solution();
    const test = await this.pickTest(problem, only);
    if (!test) return;
    try {
      await vscode.window.withProgress({ location: { viewId: 'codeforces.solve' } }, () =>
        this.debug.start(testNames(problem.tests).get(test.id)!, file, language, test.input),
      );
    } catch (error) {
      if (!(error instanceof CompileError)) throw error;
      if (this.active !== problem) return;
      this.runner?.abort();
      this.runner = undefined;
      this.run = { phase: 'compile-error', output: error.message };
      this.showRun();
      void vscode.commands.executeCommand('codeforces.solve.focus', { preserveFocus: true });
    }
  }

  private async pickTest({ tests }: Problem, id?: string): Promise<TestCase | undefined> {
    if (id) return tests.find(test => test.id === id);
    if (!tests.length) throw new Error('Add a test first.');
    if (tests.length === 1) return tests[0];
    const names = testNames(tests);
    const results = this.run.phase === 'done' ? this.run.results : {};
    const failed = ({ id }: TestCase) => id in results && isRejected(results[id]);
    const items = tests.map(test => ({ label: names.get(test.id)!, description: failed(test) ? 'failed' : '', detail: test.input.split('\n').slice(0, 3).join(' '), test }));
    items.sort((a, b) => Number(failed(b.test)) - Number(failed(a.test)));
    return (await vscode.window.showQuickPick(items, { title: 'Which test do you want to debug?' }))?.test;
  }

  private async onSolve(message: SolveMessage) {
    if (message.type === 'ready') return;
    if (message.type === 'focus-tests') {
      this.focusedTests = message.ids;
      return setContext('testFocused', message.ids.length > 0);
    }
    // Coming back to the window reads the folder again. Changes made here go on top of that.
    await this.syncing;
    const problem = this.active;
    if (message.type === 'command') return vscode.commands.executeCommand(message.command);
    if (message.type === 'edit-test') {
      // Sent after a pause, when another problem may already be open.
      const target = this.find(message.problem);
      const test = target?.tests.find(t => t.id === message.id);
      if (!target || !test) return;
      if (test.input === message.input && test.expected === message.expected) return;
      test.input = message.input;
      test.expected = message.expected;
      // Samples can be downloaded again. What the user wrote can't.
      test.sample = false;
      this.forgetResult(test.id);
      return this.storeOf(target).save(target);
    }
    if (message.type === 'delete-tests') return this.deleteTests(message.ids);
    if (message.type === 'rename-test') {
      const target = this.find(message.problem);
      if (!target || !renameTest(target.tests, message.id, message.name)) return;
      this.refresh();
      return this.storeOf(target).save(target);
    }
    if (message.type === 'move-tests') {
      const target = this.find(message.problem);
      return target && this.reorder(target, moveTests(target.tests, message.ids, message.before));
    }
    if (!problem) return;
    const store = this.storeOf(problem);
    switch (message.type) {
      case 'run-tests':
        return this.runTests(message.ids);
      case 'debug-test':
        return this.debugTest(message.id);
      case 'add-test':
        problem.tests.push({ id: newTestId(), input: '', expected: '', sample: false });
        await store.save(problem);
        return this.refresh();
      case 'open':
        return this.openCommand(message.id);
      case 'start':
        return this.startSolving(problem);
      case 'open-helper':
        return this.openHelper(message.role);
      case 'close-stress':
        this.stressParts = undefined;
        return this.refresh();
      case 'accept-output': {
        const test = problem.tests.find(t => t.id === message.id);
        const result = this.run.phase === 'done' ? this.run.results[message.id] : undefined;
        if (!test || !result) return;
        const { expected, sample } = test;
        test.expected = result.stdout;
        test.sample = false;
        result.outcome = 'passed';
        this.showRun();
        await store.save(problem);
        return this.offerUndo('Expected output replaced.', problem.id, tests => {
          const changed = tests.find(t => t.id === test.id);
          if (changed) Object.assign(changed, { expected, sample });
          this.forgetResult(test.id);
        });
      }
      case 'diff': {
        const side = (name: string) => vscode.Uri.from({ scheme: OUTPUT_SCHEME, path: `/${name}`, query: `${message.id}&${Date.now()}` });
        return vscode.commands.executeCommand('vscode.diff', side('Expected'), side('Output'), `${testNames(problem.tests).get(message.id)}: expected and output`);
      }
    }
  }

  /** The tests that a menu was opened on, or a key was pressed on. */
  private testsOf(row?: TestRow): string[] {
    const ids = row?.tests ?? this.focusedTests;
    return this.active?.tests.map(({ id }) => id).filter(id => ids.includes(id)) ?? [];
  }

  /** Lets the user type a new name right in the list. */
  private async askForName([id, ...others]: string[]) {
    const test = this.active?.tests.find(test => test.id === id);
    if (!test || others.length) return;
    if (test.sample) return void vscode.window.setStatusBarMessage('Samples keep their names.', 4000);
    // A menu has the keyboard until now.
    await vscode.commands.executeCommand('codeforces.solve.focus');
    this.solveView.post({ type: 'rename-test', id } satisfies SolveRequest);
  }

  private async reorder(problem: Problem, tests: TestCase[] | undefined) {
    if (!tests) return;
    problem.tests = tests;
    this.refresh();
    await this.storeOf(problem).save(problem);
  }

  private stepTests(ids: string[], by: 1 | -1) {
    return this.active && this.reorder(this.active, stepTests(this.active.tests, ids, by));
  }

  /** Deletes tests in one step, which can be undone. Samples belong to the problem and stay. */
  private async deleteTests(ids: string[]) {
    const problem = this.active;
    if (!problem || !ids.length) return;
    const names = testNames(problem.tests);
    const deleted = problem.tests.flatMap((test, position) => (ids.includes(test.id) && !test.sample ? [{ test, position }] : []));
    if (!deleted.length) return void vscode.window.setStatusBarMessage("Samples belong to the problem and can't be deleted.", 4000);
    problem.tests = problem.tests.filter(test => !deleted.some(({ test: { id } }) => id === test.id));
    for (const { test } of deleted) this.forgetResult(test.id);
    this.refresh();
    await this.storeOf(problem).save(problem);
    if (deleted.every(({ test }) => !test.input.trim() && !test.expected.trim())) return;
    const what = deleted.length > 1 ? `${deleted.length} tests` : names.get(deleted[0].test.id)!;
    return this.offerUndo(plain(`Deleted ${what}.`), problem.id, tests => {
      for (const { test, position } of deleted) tests.splice(position, 0, test);
    });
  }

  /** Drops the result of a test that has changed since. */
  private forgetResult(id: string) {
    this.outdated.add(id);
    if (this.run.phase !== 'done' && this.run.phase !== 'running') return;
    const { [id]: _, ...results } = this.run.results;
    this.run = { ...this.run, results };
    this.showRun();
  }

  private async offerUndo(message: string, id: string, undo: (tests: TestCase[]) => void) {
    if ((await vscode.window.showInformationMessage(message, 'Undo')) !== 'Undo') return;
    const problem = this.find(id);
    if (!problem) return;
    undo(problem.tests);
    await this.storeOf(problem).save(problem);
    this.refresh();
  }

  private outputDocument(uri: vscode.Uri): string {
    const id = uri.query.split('&')[0];
    if (uri.path === '/Expected') return this.active?.tests.find(test => test.id === id)?.expected ?? '';
    return this.run.phase === 'done' ? (this.run.results[id]?.stdout ?? '') : '';
  }

  private async onProblems(message: ProblemsMessage) {
    switch (message.type) {
      case 'ready':
        // Names the rounds in the suggestions. They work without it, so a failure can stay quiet.
        void this.contests.find(0);
        return this.catalog.load();
      case 'open':
        return this.openCommand(message.id);
      case 'dismiss':
        return this.dismiss(message.ids);
      case 'pick-level':
        return this.pickLevel();
      case 'shuffle':
        this.library.shuffle();
        return this.problemsView.update();
      case 'tags':
        if (message.tags.join() === this.filterTags.join()) return;
        await this.context.workspaceState.update(FILTER_TAGS, message.tags);
        return this.statement.update();
      default:
        return this.onAction(message);
    }
  }

  /** The tags that the problem list is filtered by, which it may keep from before a restart. */
  private get filterTags() {
    return this.context.workspaceState.get<string[]>(FILTER_TAGS, []);
  }

  private async pickLevel() {
    const { chosen, estimated } = this.library.levels;
    const ratings = Array.from({ length: 28 }, (_, i) => 800 + i * 100);
    const items = [
      { label: this.accounts.active?.rating ? 'My rating' : 'Automatic', level: 0, description: String(estimated) },
      ...ratings.map(level => ({ label: String(level), level, description: '' })),
    ];
    for (const item of items) if (item.level === chosen) item.description = `${item.description} (current)`.trim();
    const choice = await vscode.window.showQuickPick(items, { title: 'Rating of suggested problems' });
    if (!choice) return;
    await this.library.setLevel(choice.level);
    this.problemsView.update();
  }

  private async toggleSaved(ids: string[]) {
    await this.library.toggleSaved(ids);
    this.problemsView.update();
    this.refresh();
  }

  private async dismiss(ids: string[]) {
    await this.library.dismiss(ids);
    this.problemsView.update();
  }

  private isAbandonable(problem: Problem) {
    return Boolean(problem.source) && !problem.abandoned && this.catalog.status(problem) !== 'solved';
  }

  private async setAbandoned(ids: string[], isAbandoned: boolean) {
    for (const problem of ids.flatMap(id => this.store?.get(id) ?? [])) {
      if (isAbandoned) problem.abandoned = true;
      else delete problem.abandoned;
      await this.store!.save(problem);
    }
    this.problemsView.update();
    this.refresh();
  }

  /** Gives up on problems: they leave the list of those in progress and their tabs close. No file is touched. */
  private async abandon(ids: string[]) {
    await this.syncing;
    const problems = ids.flatMap(id => this.store?.get(id) ?? []).filter(problem => this.isAbandonable(problem));
    if (!problems.length) return;
    const abandoned = problems.map(({ id }) => id);
    const active = this.active && abandoned.includes(this.active.id) ? this.active.id : undefined;
    for (const problem of problems) await this.closeFiles(problem);
    await this.setAbandoned(abandoned, true);
    // On to the solution that is in front now, whose question can take over the tab.
    if (this.active && abandoned.includes(this.active.id)) this.activate(this.solutionInFront());
    for (const problem of problems) this.statement.drop(problem);
    this.refresh();
    const what = problems.length === 1 ? problemHeading(problems[0]) : `${problems.length} problems`;
    if ((await vscode.window.showInformationMessage(plain(`Abandoned ${what}. The files are still there.`), 'Undo')) !== 'Undo') return;
    await this.setAbandoned(abandoned, false);
    if (active) await this.openCommand(active);
  }

  /** VS Code tells late which editor is the active one after another has closed, but its tabs are up to date. */
  private solutionInFront(): Problem | undefined {
    const files = vscode.window.tabGroups.all.flatMap(({ activeTab }) => (activeTab?.input instanceof vscode.TabInputText ? [activeTab.input.uri.fsPath] : []));
    const file = files.find(path => this.isSolution(path));
    return file === undefined ? undefined : this.store!.findByFile(file);
  }

  /** Closes the files of a problem, once they are saved. */
  private async closeFiles(problem: Problem) {
    const source = this.store!.sourcePath(problem)!;
    const helpers = Object.values(await findHelpers(source, Object.values(this.languages())));
    const files = [source, (await this.store!.findQuestion(problem))?.path, ...helpers].flatMap(path => (path ? [vscode.Uri.file(path).fsPath] : []));
    for (const file of files) await this.saveOpen(file);
    const isIts = ({ input, isDirty }: vscode.Tab) => !isDirty && (input instanceof vscode.TabInputText || input instanceof vscode.TabInputCustom) && files.includes(input.uri.fsPath);
    await vscode.window.tabGroups.close(vscode.window.tabGroups.all.flatMap(({ tabs }) => tabs.filter(isIts)), true);
  }

  /** Takes problems out of the folder. Their solutions go to the trash, not away for good. */
  private async remove(ids: string[]) {
    const { store } = this;
    const problems = ids.flatMap(id => store?.get(id) ?? []).filter(({ source }) => source);
    if (!store || !problems.length) return;
    const files = new Map<string, Problem>();
    for (const problem of problems) {
      const source = store.sourcePath(problem)!;
      const helpers = Object.values(await findHelpers(source, Object.values(this.languages())));
      for (const path of [source, (await store.findQuestion(problem))?.path, ...helpers]) {
        if (path && (await stat(path).catch(() => undefined))) files.set(path, problem);
      }
    }
    const names = [...files.keys()].map(file => store.relative(file) ?? file);
    const [{ id, name }] = problems;
    const confirm = 'Remove';
    const choice = await vscode.window.showWarningMessage(
      `Remove ${problems.length === 1 ? `${id}. ${name}` : `${problems.length} problems`} from this folder?`,
      {
        modal: true,
        detail:
          problems.length === 1
            ? `${names.length ? `${new Intl.ListFormat('en').format(names)} will move to the trash. ` : ''}Its tests are deleted.`
            : `${names.length ? `These files will move to the trash:\n${lines(names)}\n\n` : ''}Their tests are deleted.`,
      },
      confirm,
    );
    if (choice !== confirm) return;
    const kept = new Set((await this.discard([...files.keys()])).map(file => files.get(file)));
    for (const problem of problems) if (!kept.has(problem)) await store.remove(problem.id);
    if (this.active && !this.find(this.active.id)) this.activate(undefined);
    else this.refresh();
    this.problemsView.update();
  }

  /** Moves files to the trash. Some drives have none, and there the user decides. Returns those that are still there. */
  private async discard(files: string[]): Promise<string[]> {
    const left: string[] = [];
    for (const file of files) await vscode.workspace.fs.delete(vscode.Uri.file(file), { useTrash: true }).then(undefined, () => left.push(file));
    if (!left.length) return left;
    const confirm = 'Delete Permanently';
    const them = left.length === 1 ? 'it' : 'them';
    const choice = await vscode.window.showWarningMessage(
      `${left.length === 1 ? basename(left[0]) : `${left.length} files`} can't be moved to the trash.`,
      { modal: true, detail: `Delete ${them} permanently instead? This cannot be undone.` },
      confirm,
    );
    if (choice !== confirm) return left;
    for (const file of left) await vscode.workspace.fs.delete(vscode.Uri.file(file));
    return [];
  }

  /** Shows the time left in the round of the active problem, or in another one the user takes part in. */
  private async updateClock() {
    const { active } = this;
    const round = active && (await this.contests.find(active.contestId));
    if (active !== this.active) return;
    setContext('roundOver', isOver(round));
    const contest = this.contests.counting(active?.contestId);
    if (!contest) return this.clock.hide();
    this.clock.text = `$(clock) ${duration((contest.startTimeSeconds ?? 0) + contest.durationSeconds - Date.now() / 1000)} left`;
    this.clock.tooltip = contest.name;
    this.clock.show();
  }

  // Submitting

  /** Whether other files go into the solution, and so whether there is something to look at. */
  private async noteMerging() {
    const { active } = this;
    const file = active && this.store?.sourcePath(active);
    const language = file && this.languageOf(file)?.language;
    const merged = language ? await merge(file, language).catch(() => undefined) : undefined;
    if (active === this.active) setContext('merges', merged !== undefined && merged.code !== merged.source);
  }

  /** Results stay on screen for reading when the code changes, but no longer speak for it. */
  private async noteChanges() {
    const { active, run } = this;
    const file = active && this.store?.sourcePath(active);
    const language = file && this.languageOf(file)?.language;
    if (!language || run.phase !== 'done' || this.tested?.id !== active.id) return;
    const stale = (await this.outgoingCode(file, language)) !== this.tested.code;
    if (this.run !== run || Boolean(run.stale) === stale) return;
    this.run = { ...run, stale };
    this.showRun();
  }

  private async showSubmission() {
    const { file, language } = await this.solution();
    await this.outgoing.showMerged(file, language);
  }

  /** Makes sure the code can do without the files that stay here. */
  private async canStandAlone({ id }: Problem, file: string, language: Language, merged: Merged): Promise<boolean> {
    if (this.sending.has(id)) return false;
    this.sending.add(id);
    let restore: (() => void) | undefined;
    try {
      return await this.outgoing.check(file, language, merged, () => {
        restore = this.showMeanwhile({ problemId: id, phase: 'judging', text: 'Checking the code' });
      });
    } finally {
      this.sending.delete(id);
      restore?.();
    }
  }

  /** Shows how it is going with a problem, until that is taken back. News about an earlier submission stays. */
  private showMeanwhile(state: SubmissionState): () => void {
    const { problemId } = state;
    const before = this.submissions.get(problemId);
    this.onSubmission(state);
    return () => {
      if (this.submissions.get(problemId) !== state) return;
      if (before) this.submissions.set(problemId, before);
      else this.submissions.delete(problemId);
      this.refresh();
    };
  }

  private async submit() {
    if (this.active && !this.active.source) return this.startSolving(this.active);
    const { problem, file, language } = await this.solution();
    const merged = await merge(file, language);
    const values = { contestId: problem.contestId, index: problem.index, code: merged.code, submitAs: language.submitAs };
    const { id } = problem;
    if (this.sending.has(id) || this.checking.has(id)) return;
    this.checking.add(id);
    try {
      const doubt = settings().get('testBeforeSubmitting', true) ? await this.doubt(problem, values.code) : undefined;
      const submit = 'Submit Anyway';
      if (doubt && (await vscode.window.showWarningMessage(doubt, { modal: true }, submit)) !== submit) return;
    } finally {
      this.checking.delete(id);
    }
    if (!(await this.canStandAlone(problem, file, language, merged))) return;
    if (settings().get('submitDirectly', true) && (await this.submitDirectly(problem, values)) !== 'by-hand') return;
    await this.fillForm(problem, language, values);
  }

  private async submitUrl({ contestId, index }: ProblemRef): Promise<string> {
    const contest = await this.contests.find(contestId);
    return contest?.phase === 'FINISHED' && !isGym(contestId)
      ? `https://codeforces.com/problemset/submit/${contestId}/${index}`
      : `${contestUrl(contestId)}/submit/${index}`;
  }

  /** Opens the form on Codeforces with everything in it, for the user to press Submit. */
  private async fillForm(problem: Problem, language: Language, values: PageForm) {
    const { id } = problem;
    // Whoever submits by hand goes on there. Anyone else did not ask for this page.
    const focus = !settings().get('submitDirectly', true) || !this.accounts.handle;
    const url = await this.submitUrl(problem);
    // A second press replaces the form of the first. Other problems keep theirs.
    void this.forms.get(id)?.close?.();
    const form: { close?: () => Promise<void> } = {};
    this.forms.set(id, form);
    this.tracker.stop(id);
    const waiting = (text: string) => {
      if (this.forms.get(id) === form) this.onSubmission({ problemId: id, phase: 'waiting', text });
    };
    waiting('Opening the submit form');
    let follow: (() => Promise<void>) | undefined;
    try {
      const page = await this.pages.submit(
        url,
        values,
        async handle => {
          void this.guard(() => this.onSignedIn(handle));
          if (!handle) return;
          // Taken before the form is filled in, so the new submission is sure to come after it.
          const baseline = await this.tracker.baseline(handle).catch(() => undefined);
          if (baseline !== undefined) follow = () => this.tracker.follow(problem, handle, baseline);
        },
        () => waiting('Sign in on the Codeforces page to submit'),
        focus,
      );
      if (this.forms.get(id) !== form) return void (await page.close());
      form.close = page.close;
      if (follow) void follow();
      else waiting('Press Submit on the Codeforces page');
      if (!page.language) {
        void vscode.window.showWarningMessage(`Codeforces has no match for ${language.name} in its language menu. Choose one before you submit.`);
      }
    } catch (error) {
      if (this.forms.get(id) !== form) return;
      this.forms.delete(id);
      this.submissions.delete(id);
      this.refresh();
      // Closing the tab is how to change your mind.
      if (!(error instanceof PageClosed)) throw error;
    }
  }

  /** What speaks against submitting this code, if anything. Runs the tests first unless their results are in. */
  private async doubt(problem: Problem, code: string): Promise<string | undefined> {
    const { id, tests } = problem;
    const verdict = () => {
      const isCurrent = this.active?.id === id && this.tested?.id === id && this.tested.code === code;
      return testVerdict(id, tests, isCurrent ? this.run : { phase: 'idle' });
    };
    const now = verdict();
    // Without a judge, an interactive solution fails here even if it is right.
    if (now.sure || (problem.interactive && !this.helpers.judge)) return now.sure ? now.doubt : undefined;
    try {
      await this.runTests();
    } catch (error) {
      return `The tests of ${id} couldn't run. ${error instanceof Error ? error.message : String(error)}`;
    }
    if (this.tested?.id !== id || this.tested.code !== code) throw new Error(`${id} changed while its tests ran. Submit it again.`);
    return verdict().doubt;
  }

  /** Submits without showing Codeforces. `by-hand` says that it takes the form after all, and `dropped` that nothing was sent. */
  private async submitDirectly(problem: Problem, values: PageForm): Promise<'sent' | 'dropped' | 'by-hand'> {
    const { id } = problem;
    if (this.sending.has(id)) return 'dropped';
    this.sending.add(id);
    let restore: (() => void) | undefined;
    try {
      const handle = this.accounts.handle || (this.accounts.optedOut ? undefined : await this.accounts.askToAdd());
      if (!handle) return 'by-hand';
      const url = await this.submitUrl(problem);
      const form = this.forms.get(id);
      if (form) {
        void form.close?.();
        this.forms.delete(id);
        this.submissions.delete(id);
        this.tracker.stop(id);
      }
      // An earlier submission is followed until this one is sent: Codeforces may refuse this one.
      restore = this.showMeanwhile({ problemId: id, phase: 'judging', text: 'Submitting', detail: `as ${handle}` });
      const { account, keep } = this.credentials(handle);
      let baseline: number | undefined;
      const sent = await this.pages.submitDirectly(url, values, account, async () => {
        await keep();
        // The API may be down in a busy round. That is no reason not to submit.
        baseline = await this.tracker.baseline(handle).catch(() => undefined);
      });
      // An older submission on top of the list means that this one did not arrive.
      const arrived = sent !== undefined && !(sent.id && baseline !== undefined && sent.id <= baseline);
      const before = arrived && sent.id ? sent.id - 1 : baseline;
      if (!arrived) {
        const found = before !== undefined && (await this.tracker.find(problem, handle, before).catch(() => undefined));
        if (!found) throw new NeedsPerson('Codeforces did not confirm the submission. Check your submissions before you press Submit.');
      }
      if (before === undefined) this.onSubmission({ problemId: id, phase: 'gave-up', text: 'Submitted. See Codeforces for the verdict.' });
      else {
        this.noteJudging(id, { handle, baseline: before, at: Date.now() });
        void this.tracker.follow(problem, handle, before, true);
      }
      return 'sent';
    } catch (error) {
      restore?.();
      if (error instanceof PageClosed) return 'dropped';
      if (!(error instanceof NeedsPerson)) throw error;
      if (error.message) void vscode.window.showInformationMessage(plain(error.message));
      return 'by-hand';
    } finally {
      this.sending.delete(id);
    }
  }

  // Submitting several at once

  private judgingText(id: string): string | undefined {
    const state = this.submissions.get(id);
    return state?.phase === 'judging' ? state.text : undefined;
  }

  private submitAll(ids: string[]): Promise<void> {
    this.submittingAll ??= this.submitAllNow(ids).finally(() => (this.submittingAll = undefined));
    return this.submittingAll;
  }

  /** Tests the solutions, asks once, and submits those that nothing speaks against, one after the other. */
  private async submitAllNow(ids: string[]) {
    await this.syncing;
    const started = ids.flatMap(id => this.store?.get(id) ?? []).filter(({ source, abandoned }) => source && (!abandoned || ids.length === 1));
    if (!started.length) throw new Error('Start solving first. There is nothing to submit yet.');
    const problems = started.filter(problem => this.catalog.status(problem) !== 'solved' && this.submissions.get(problem.id)?.phase !== 'accepted');
    if (!problems.length) return void vscode.window.showInformationMessage(started.length === 1 ? `${started[0].id} is solved already.` : 'All of these are solved already.');
    if (problems.length > SUBMIT_AT_MOST) throw new Error(`Select at most ${SUBMIT_AT_MOST} solutions to submit at once.`);

    const checked = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: problems.length === 1 ? 'Checking solution' : `Checking ${problems.length} solutions`, cancellable: true },
      async (progress, token) => {
        const stop = new AbortController();
        token.onCancellationRequested(() => stop.abort());
        const checked: { problem: Problem; language?: Language; code: string; doubt?: string; untested?: boolean }[] = [];
        for (const problem of problems) {
          progress.report({ message: problemHeading(problem) });
          const result = await this.readyToSubmit(problem, stop.signal).catch(error => ({ code: '', doubt: `${problem.id}: ${error instanceof Error ? error.message : String(error)}` }));
          if (stop.signal.aborted) return undefined;
          checked.push({ problem, ...result });
          progress.report({ increment: 100 / problems.length });
        }
        return checked;
      },
    );
    if (!checked) return;
    const leftOut = checked.flatMap(({ doubt }) => doubt ?? []);
    const ready = checked.filter(({ doubt }) => !doubt);
    if (!ready.length) {
      return void vscode.window.showWarningMessage(problems.length === 1 ? 'The solution is not ready to submit.' : 'None of the solutions are ready to submit.', { modal: true, detail: lines(leftOut) });
    }

    const direct = settings().get('submitDirectly', true);
    const handle = direct ? this.accounts.handle || (this.accounts.optedOut ? undefined : await this.accounts.askToAdd()) : undefined;
    const submit = 'Submit';
    const names = ready.map(({ problem, untested }) => `${problem.id}. ${problem.name}${untested ? ' (not tested)' : ''}`);
    const question = ready.length === 1 ? `Submit ${ready[0].problem.id} to Codeforces?` : `Submit ${ready.length} solutions to Codeforces?`;
    if ((await vscode.window.showWarningMessage(question, { modal: true, detail: agreement(names, leftOut, handle) }, submit)) !== submit) return;

    await this.setAbandoned(ready.flatMap(({ problem }) => (problem.abandoned ? [problem.id] : [])), false);
    const batch = new Batch(ready.map(({ problem }) => problem.id));
    this.batches.push(batch);
    await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: ready.length === 1 ? 'Submitting' : `Submitting ${ready.length} solutions`, cancellable: true },
      async (progress, token) => {
        let stopped: string | undefined;
        for (const { problem, language, code } of ready) {
          const { id } = problem;
          if (token.isCancellationRequested) stopped ??= 'not sent';
          if (stopped) {
            batch.settle(id, false, stopped);
            continue;
          }
          progress.report({ message: problemHeading(problem) });
          const values = { contestId: problem.contestId, index: problem.index, code, submitAs: language!.submitAs };
          try {
            const how = handle ? await this.submitDirectly(problem, values) : 'by-hand';
            if (how === 'dropped') batch.settle(id, false, 'not sent');
            if (how === 'by-hand') {
              // From here on it is up to the user, who gets to see the verdict on its own.
              batch.drop(id);
              await this.fillForm(problem, language!, values);
              // A check that this one ran into would come up for the others as well.
              if (handle) stopped = 'not sent. Submit it again once Codeforces is done with its check';
            }
          } catch (error) {
            batch.settle(id, false, error instanceof Error ? error.message : String(error));
          }
          progress.report({ increment: 100 / ready.length });
        }
      },
    );
    this.reportBatches();
  }

  /** What would be sent for a problem, and what speaks against it. */
  private async readyToSubmit(problem: Problem, signal: AbortSignal): Promise<{ language?: Language; code: string; doubt?: string; untested?: boolean }> {
    const { id, tests } = problem;
    const no = (doubt: string) => ({ code: '', doubt });
    if (this.sending.has(id) || this.checking.has(id) || this.judgingText(id)) return no(`${id} is being judged.`);
    const file = this.store!.sourcePath(problem)!;
    if (!(await stat(file).catch(() => undefined))) return no(`${id} has no solution file any more.`);
    await this.saveOpen(file);
    const { key, language } = this.languageOf(file) ?? {};
    if (!key || !language) return no(`${id} is in a language that is not set up.`);
    await this.saveIncluded(file, language);
    const merged = await merge(file, language);
    if (!merged.source.trim() || merged.source.trim() === fillTemplate(await this.template(key, language)).text.trim()) return no(`${id} has only its starting code.`);
    const { code } = merged;
    const canTest = tests.length > 0 && (!problem.interactive || Boolean((await findHelpers(file, Object.values(this.languages()))).judge));
    const isTested = canTest && settings().get('testBeforeSubmitting', true);
    if (isTested) {
      const { doubt } = testVerdict(id, tests, await this.testQuietly(problem, file, language, signal));
      if (doubt) return no(doubt);
      if ((await this.outgoingCode(file, language)) !== code) return no(`${id} changed while its tests ran.`);
    }
    const trouble = await this.outgoing.trouble(file, language, merged);
    return trouble ? no(trouble.text) : { language, code, untested: !isTested };
  }

  /** Runs all tests of a problem that need not be the one on screen. */
  private async testQuietly(problem: Problem, file: string, language: Language, signal: AbortSignal): Promise<RunState> {
    try {
      const helpers = await this.readyHelpers(file);
      const real = asksForReals((await this.storeOf(problem).statement(problem.id)) ?? '');
      const { command } = await build(language, file, this.buildRoot, signal);
      const solve = await this.solver(problem, command, file, helpers, real, signal);
      const results: Record<string, TestResult> = {};
      await runAll(problem.tests, async test => {
        results[test.id] = signal.aborted ? { outcome: 'stopped', ms: 0, stdout: '', stderr: '' } : await solve(test, signal);
      });
      return { phase: 'done', results, pending: [] };
    } catch (error) {
      if (error instanceof CompileError) return { phase: 'compile-error', output: error.message };
      throw error;
    }
  }

  /** Says how it went once the last verdict of a batch is in. */
  private reportBatches() {
    if (this.submittingAll && !this.batches.every(({ isDone }) => isDone)) return;
    for (const batch of this.batches.filter(({ isDone }) => isDone)) {
      this.batches = this.batches.filter(other => other !== batch);
      const summary = batch.summary();
      if (!summary) continue;
      if (summary.good) void vscode.window.showInformationMessage(summary.text);
      else void vscode.window.showWarningMessage(plain(summary.text));
    }
  }

  private get judging() {
    return this.context.workspaceState.get<Record<string, Judging>>(JUDGING, {});
  }

  private noteJudging(id: string, judging?: Judging) {
    const { [id]: known, ...others } = this.judging;
    if (known || judging) void this.context.workspaceState.update(JUDGING, judging ? { ...others, [id]: judging } : others);
  }

  /** Picks up the submissions that were still being judged when VS Code closed. */
  private followAgain() {
    for (const [id, { handle, baseline, at }] of Object.entries(this.judging)) {
      const problem = this.find(id);
      if (problem && Date.now() - at < NEWS_MS) void this.tracker.follow(problem, handle, baseline, true);
      else this.noteJudging(id);
    }
  }

  /** The saved password, or else one that is asked for and kept once Codeforces has accepted it. */
  private credentials(handle: string) {
    let typed: string | undefined;
    const account: Account = {
      handle,
      password: async refusal => {
        const saved = refusal === undefined ? await this.accounts.password(handle) : undefined;
        return saved ?? (typed = await this.accounts.askPassword(handle, refusal));
      },
    };
    const keep = async () => {
      if (typed) await this.accounts.savePassword(handle, typed);
    };
    return { account, keep };
  }

  /** Signs in ahead of time, so a wrong password shows now and not on the first submission. */
  private async signIn(handle: string): Promise<boolean> {
    const typed = await this.accounts.askPassword(handle);
    if (!typed) return false;
    let password = typed;
    const account: Account = {
      handle,
      password: async refusal => {
        if (refusal === undefined) return password;
        const next = await this.accounts.askPassword(handle, refusal);
        if (next) password = next;
        return next;
      },
    };
    try {
      await vscode.window.withProgress({ location: { viewId: 'codeforces.problems' } }, () => this.pages.signIn(account));
    } catch (error) {
      if (error instanceof PageClosed || (error instanceof NeedsPerson && !error.message)) return false;
      throw error;
    }
    await this.accounts.savePassword(handle, password);
    void vscode.window.showInformationMessage(`Signed in to Codeforces as ${handle}.`);
    return true;
  }

  /** Removes what is left of an account, which includes being signed in: VS Code's browser would remember that. */
  private async forget(handle: string) {
    await this.catalog.forget(handle);
    // Not waited for, or the list of accounts would seem stuck.
    void this.guard(async () => {
      if (await this.pages.signOut(handle).catch(() => false)) return;
      const open = 'Open Codeforces';
      const message = `VS Code's browser may still be signed in to Codeforces as ${handle}. You can sign out there.`;
      if ((await vscode.window.showWarningMessage(message, open)) === open) await this.showPage(HOME, true);
    });
  }

  /** Signing in to Codeforces in VS Code also says whose progress to show. */
  private async onSignedIn(handle: string | undefined) {
    if (!handle || this.accounts.isActive(handle) || this.offered.has(handle)) return;
    this.offered.add(handle);
    const { active } = this.accounts;
    if (!active && !this.accounts.optedOut) return void (await this.accounts.add(handle));
    const use = `Use ${handle}`;
    const shown = active ? `but progress is shown for ${active.handle}` : 'but no account is in use here';
    const message = `You are signed in to Codeforces as ${handle}, ${shown}.`;
    if ((await vscode.window.showInformationMessage(message, use)) === use) await this.accounts.add(handle);
  }

  private onSubmission(state: SubmissionState, submission?: ApiSubmission, handle?: string) {
    this.submissions.set(state.problemId, state);
    if (submission) {
      // It went through, so the form has done its job.
      void this.forms.get(state.problemId)?.close?.();
      this.forms.delete(state.problemId);
    }
    const solved = state.phase === 'accepted' ? this.store?.get(state.problemId) : undefined;
    if (solved?.again) {
      delete solved.again;
      void this.guard(() => this.store!.save(solved));
    }
    // Before anything is drawn again, since the pages show it.
    if (submission && state.phase !== 'judging' && state.phase !== 'waiting' && handle && this.accounts.isActive(handle)) this.catalog.add(submission);
    this.refresh();
    if (state.phase === 'judging') {
      if (submission && handle && !this.judging[state.problemId]) this.noteJudging(state.problemId, { handle, baseline: submission.id - 1, at: Date.now() });
      return;
    }
    if (state.phase !== 'waiting') this.noteJudging(state.problemId);
    const batch = this.batches.find(batch => batch.awaits(state.problemId));
    if (batch && state.phase !== 'waiting') {
      batch.settle(state.problemId, state.phase === 'accepted', state.text);
      this.reportBatches();
    }
    if (!submission) return;
    this.contests.repaint();
    const name = `${state.problemId} ${submission.problem.name}`;
    // Those of a batch are reported together.
    if (!batch) {
      if (state.phase === 'accepted') void this.guard(() => this.celebrate(state.problemId, plain(`${state.text}: ${name}`)));
      else void vscode.window.showWarningMessage(plain(`${state.text}: ${name}`));
    }
    if (handle) void this.fetchTests(state.problemId, submission, handle);
  }

  /**
   * Gets what Codeforces tells about a submission: what went wrong, to show it, and its tests, to
   * add them. The verdict is out already, so when this does not work out there is nothing to report.
   */
  private async fetchTests(id: string, submission: ApiSubmission, handle: string) {
    const which = settings().get<JudgeTests>('addJudgeTests', 'all');
    const number = failedTest(submission);
    const compiler = submission.verdict === 'COMPILATION_ERROR';
    if (!number && !compiler && !(submission.verdict === 'OK' && which === 'all')) return;
    const account: Account = {
      handle,
      // Only what is saved, and only for the account in use: this is no reason to ask, or to switch.
      password: async refusal => (refusal === undefined && this.accounts.isActive(handle) ? this.accounts.password(handle) : undefined),
    };
    try {
      const contestId = this.find(id)?.contestId;
      if (!contestId) return;
      // Codeforces shows no tests before the end of a round.
      if (!compiler && !isGym(contestId) && !isOver(await this.contests.find(contestId))) return;
      const answer = await this.pages.judged(`${contestUrl(contestId)}/submission/${submission.id}`, { submissionId: submission.id, number, compiler }, account);
      if (!answer) return;
      const { note, failure } = await this.exclusively(async (): Promise<Partial<Brought>> => {
        if (answer.compiler?.trim()) return { failure: { comment: answer.compiler.trim() } };
        const problem = this.find(id);
        if (!problem) return {};
        const brought = bringBack(problem.tests, answer.tests ?? [], { failed: number, which, interactive: problem.interactive });
        if (brought.tests.length) {
          problem.tests.push(...brought.tests.map(test => ({ id: newTestId(), ...test })));
          await this.storeOf(problem).save(problem);
        }
        return brought;
      });
      const state = this.submissions.get(id);
      if (state?.submissionId === submission.id) this.submissions.set(id, { ...state, note, failure });
      this.refresh();
    } catch (error) {
      if (!(error instanceof PageError)) console.error(error);
    }
  }
}
