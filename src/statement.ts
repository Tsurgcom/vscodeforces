import * as vscode from 'vscode';
import { type Companion, type Editors, STATEMENT_PANEL, closePages, isQuestion, sleepingTabs, titlesOutside } from './editors';
import { beyond } from './layout';
import type { StatementContext, StatementMessage, StatementState } from './messages';
import type { Problem } from './model';
import { settings } from './settings';
import type { Store } from './store';
import { QUESTION_TITLE, questionTitle } from './titles';
import { allowFolders, setUpWebview } from './webview';

/** One tab that shows the active problem, and not a tab for each. */
export const isSingle = () => limit() === 1;
/** How many questions of a contest may be open. */
const limit = () => Math.floor(settings().get('maxQuestions', 1)) || Infinity;
const titleOf = (problem: Problem) => questionTitle(settings().get('questionTitle', QUESTION_TITLE), problem);

const OPEN_QUESTIONS = 'openQuestions';
interface OpenQuestion {
  id: string;
  contestId: number;
  /** What its tab says. */
  title: string;
}

interface Host {
  readonly extensionUri: vscode.Uri;
  readonly memento: vscode.Memento;
  storeOf(problem: Problem): Store;
  /** The folders that have the pictures of statements. */
  pictureFolders(): string[];
  context(problem: Problem): StatementContext;
  onMessage(message: StatementMessage, problem: Problem, file?: string): void;
  /** The user went to a question. */
  onFocus(problem: Problem): void;
}

/** The file of a question that no solution is known for, and the notes in it. */
interface QuestionFile {
  path: string;
  notes: string;
}

/** One page with a statement on it. */
class StatementView {
  problem?: Problem;
  private html = '';
  private pictures: Record<string, string> = {};
  private folders: string[];
  private ready = false;

  constructor(
    private readonly host: Host,
    readonly panel: vscode.WebviewPanel,
    private readonly fileOf: (problemId: string) => QuestionFile | undefined,
  ) {
    panel.webview.onDidReceiveMessage((message: StatementMessage) => {
      if (message.type === 'ready') {
        this.ready = true;
        this.update();
      } else if (this.problem) {
        const file = fileOf(message.type === 'notes' ? message.id : this.problem.id);
        if (message.type === 'notes' && file) file.notes = message.text;
        host.onMessage(message, this.problem, file?.path);
      }
    });
    panel.onDidDispose(() => (this.problem = undefined));
    this.folders = host.pictureFolders();
    setUpWebview(panel.webview, host.extensionUri, 'statement', this.folders);
  }

  async load(problem: Problem) {
    this.problem = problem;
    this.retitle();
    const store = this.host.storeOf(problem);
    const html = (await store.statement(problem.id)) ?? '';
    const files = await store.findPictures(problem, html);
    if (this.problem !== problem) return;
    this.html = html;
    this.allowPictures();
    this.pictures = Object.fromEntries([...files].map(([address, file]) => [address, this.panel.webview.asWebviewUri(vscode.Uri.file(file)).toString()]));
    this.update();
    // The page loads the others from the web meanwhile.
    void store.savePictures(problem.id);
    // Whoever turns that on has many files without a text. They get theirs when it is in front of the user.
    void store.saveText(problem, html).catch(() => {});
  }

  /** The user may have chosen another folder for the solutions. */
  private allowPictures() {
    const folders = this.host.pictureFolders();
    if (folders.join('\n') === this.folders.join('\n')) return;
    this.folders = folders;
    this.ready = false;
    allowFolders(this.panel.webview, this.host.extensionUri, folders);
  }

  private retitle() {
    const title = titleOf(this.problem!);
    if (this.panel.title !== title) this.panel.title = title;
  }

  /** Sends the latest state. The page only rebuilds what changed. */
  update() {
    const { panel, problem, html, pictures } = this;
    if (!problem) return;
    this.retitle();
    if (!this.ready) return;
    // The file of a problem that has no solution here only has its own notes.
    const file = problem.source ? undefined : this.fileOf(problem.id);
    const notes = problem.source ? (problem.notes ?? '') : file?.notes;
    const state: StatementState = { problem, html, pictures, notes, file: file?.path, ...this.host.context(problem) };
    void panel.webview.postMessage(state);
  }

  /** Brings the page to the front of its group. */
  reveal(focus = false) {
    if (focus || !this.panel.visible) this.panel.reveal(undefined, !focus);
  }
}

/**
 * The questions: one tab that follows the active problem, or one for every problem. Those
 * of `.problem` files that no solution is known for stay as they are.
 */
export class Statements {
  /** Ends with the one that was used last. */
  private readonly tabs = new Set<StatementView>();
  private readonly files = new Set<StatementView>();
  /** Files that were opened as one of the tabs, by problem. */
  private readonly loose = new Map<string, QuestionFile>();
  /** The open ones in the same order, as they were last remembered. */
  private recent: OpenQuestion[];
  /** Problems whose question had to make room for another one. */
  private readonly crowdedOut: Set<string>;
  /** How many tabs were there before a restart that nobody has looked at since. */
  private asleep = sleepingTabs(isQuestion, []).length;

  constructor(
    private readonly host: Host,
    private readonly editors: Editors,
  ) {
    const { recent = [], crowdedOut = [] } = host.memento.get<{ recent?: OpenQuestion[]; crowdedOut?: string[] }>(OPEN_QUESTIONS, {});
    this.recent = recent;
    this.crowdedOut = new Set(crowdedOut);
  }

  /** Shows the active problem where it is open, without opening it or moving focus. */
  async follow(problem: Problem | undefined) {
    if (!problem) return this.dispose();
    const views = isSingle() ? [...this.tabs] : [...this.tabs].filter(view => view.problem?.id === problem.id);
    views.forEach(view => this.use(view));
    // Even if it seems to be visible, because VS Code tells late when another one covers it. Only a question that the user went to is there for sure.
    if (!isSingle()) for (const { panel } of views) if (!panel.active) panel.reveal(undefined, true);
    const files = [...this.files].filter(view => view.problem?.id === problem.id);
    await Promise.all([...views, ...files].map(view => view.load(problem)));
  }

  /** Whether any question is open, apart from those that belong to a file. */
  get isOpen() {
    return this.tabs.size > 0 || this.sleeping().length > 0;
  }

  /** Whether the tab still has another problem from before a restart, behind the contest where nobody sees it. */
  isStale(problem: Problem) {
    return isSingle() && !this.tabs.size && this.sleeping().some(({ isActive, label }) => !isActive && label !== titleOf(problem));
  }

  private get panels() {
    return [...this.tabs].map(({ panel }) => panel);
  }

  private sleeping() {
    return this.asleep ? sleepingTabs(isQuestion, this.panels) : [];
  }

  /**
   * Brings up a question, or opens it on its side of the code. The contest can go `behind` a new one, but
   * not behind an open one: VS Code gives a question the keyboard when it gets covered. For use inside `arrange`.
   */
  async show(problem: Problem, focus = false, behind?: Companion) {
    await this.editors.separate();
    this.crowdedOut.delete(problem.id);
    const open = this.find(problem);
    if (open) {
      this.use(open);
      open.reveal(focus);
      return open.load(problem);
    }
    const old = isSingle() ? this.sleeping() : this.sleeping().filter(({ label }) => label === titleOf(problem)).slice(0, 1);
    let view: StatementView | undefined;
    await this.editors.addPage(viewColumn => (view = this.create(problem, viewColumn)), behind);
    if (old.length) await vscode.window.tabGroups.close(old, true);
    if (!view) return;
    if (focus) view.reveal(true);
    await this.makeRoom();
    await view.load(problem);
  }

  /** Whether the question of a problem was closed for others, and not by the user. */
  isCrowdedOut({ id }: Problem) {
    return this.crowdedOut.has(id);
  }

  /** Has questions open once the user goes to their solutions, which are open already. */
  expect(ids: string[]) {
    for (const id of ids) this.crowdedOut.add(id);
    this.remember();
  }

  private use(view: StatementView) {
    if (!this.tabs.delete(view)) return;
    this.tabs.add(view);
    this.remember();
  }

  /** Closes the questions that were not used for longest, where a contest has too many. For use inside `arrange`. */
  async makeRoom() {
    const views = [...this.tabs].flatMap(({ panel, problem }) => (problem ? { id: problem.id, contestId: problem.contestId, title: titleOf(problem), panel } : []));
    const asleep = this.sleeping().flatMap(tab => {
      const known = this.recent.find(({ title }) => title === tab.label);
      return known ? { ...known, tab } : [];
    });
    const position = ({ id }: OpenQuestion) => this.recent.findIndex(other => other.id === id);
    // The only tab there is changes with the problem and never has to make room.
    const extra = isSingle() ? [] : beyond([...asleep.sort((a, b) => position(a) - position(b)), ...views], limit());
    for (const { id } of extra) this.crowdedOut.add(id);
    await closePages(
      extra.flatMap(question => ('panel' in question ? question.panel : [])),
      extra.flatMap(question => ('tab' in question ? question.tab : [])),
    );
    this.remember();
  }

  /** VS Code only hands over tabs from before a restart when someone looks at them, and until then they have but a title. */
  private remember() {
    const open = [...this.tabs].flatMap(({ problem }) => (problem ? { id: problem.id, contestId: problem.contestId, title: titleOf(problem) } : []));
    const labels = this.sleeping().map(({ label }) => label);
    const asleep = this.recent.filter(({ id, title }) => labels.includes(title) && !open.some(other => other.id === id));
    this.recent = [...asleep, ...open];
    void this.host.memento.update(OPEN_QUESTIONS, { recent: this.recent, crowdedOut: [...this.crowdedOut] });
  }

  private find({ id }: Problem) {
    return [...this.tabs].find(view => isSingle() || view.problem?.id === id);
  }

  private create(problem: Problem, viewColumn: vscode.ViewColumn) {
    // A tab that can be searched and keeps its page takes the keyboard whenever another one covers it.
    // With a tab for each problem, that would be every time the user goes to another solution.
    const options = { enableFindWidget: isSingle(), retainContextWhenHidden: true };
    return this.add(problem, vscode.window.createWebviewPanel(STATEMENT_PANEL, titleOf(problem), { viewColumn, preserveFocus: true }, options));
  }

  private add(problem: Problem, panel: vscode.WebviewPanel) {
    panel.iconPath = vscode.Uri.joinPath(this.host.extensionUri, 'media', 'tab.svg');
    // Once there is a solution, the notes are with it.
    const view: StatementView = new StatementView(this.host, panel, id => (view.problem?.id === id && view.problem.source ? undefined : this.loose.get(id)));
    view.problem = problem;
    this.tabs.add(view);
    panel.onDidDispose(() => this.tabs.delete(view));
    panel.onDidChangeViewState(() => {
      if (!panel.active || this.editors.busy || !view.problem) return;
      this.use(view);
      this.host.onFocus(view.problem);
    });
    return view;
  }

  /** Takes over a panel that VS Code kept from before a restart. */
  async restore(problem: Problem, panel: vscode.WebviewPanel) {
    this.asleep--;
    const open = this.find(problem);
    if (!open) return this.add(problem, panel).load(problem);
    // Another one was opened before this one was looked at.
    panel.dispose();
    open.reveal();
    await open.load(problem);
  }

  /** Fills the tab of a `.problem` file. */
  async open(problem: Problem, panel: vscode.WebviewPanel, path: string, notes = '') {
    const file = { path, notes };
    const view = new StatementView(this.host, panel, () => file);
    this.files.add(view);
    panel.onDidDispose(() => this.files.delete(view));
    await view.load(problem);
  }

  /** Brings a question to the front, whatever is over it at the moment. */
  uncover(problem: Problem) {
    this.find(problem)?.panel.reveal(undefined, true);
  }

  /** Closes the question of one problem. */
  drop({ id }: Problem) {
    for (const { panel, problem } of [...this.tabs]) if (problem?.id === id) panel.dispose();
  }

  /** Closes all questions, but not those that belong to a file. */
  async close() {
    await closePages(this.panels, this.sleeping());
    this.asleep = 0;
  }

  /** Closes all questions like `close`. Each one comes back once questions open again and the user goes to its solution. */
  async putAway() {
    this.remember();
    if (!isSingle()) for (const { id } of this.recent) this.crowdedOut.add(id);
    await this.close();
    this.remember();
  }

  /** Shows the notes of a file with the question of a problem that has no solution. */
  keepNotes({ id }: Problem, file: QuestionFile) {
    this.loose.set(id, file);
  }

  /** Brings the questions together in one group, with new tabs because only the active one can be moved. Returns whether there were others. */
  async gather(column: number): Promise<boolean> {
    const titles = titlesOutside(column, isQuestion);
    const strays = [...this.tabs].filter(({ panel, problem }) => problem && titles.includes(panel.title));
    const loads = strays.map(({ problem }) => this.create(problem!, column).load(problem!));
    for (const { panel } of strays) panel.dispose();
    await Promise.all(loads);
    return strays.length > 0;
  }

  update() {
    for (const view of [...this.tabs, ...this.files]) view.update();
  }

  dispose() {
    for (const { panel } of this.tabs) panel.dispose();
  }
}
