import * as vscode from 'vscode';
import { type Editors, STATEMENT_PANEL, allTabs, isPage, isQuestion, titlesOutside, until } from './editors';
import type { StatementContext, StatementMessage, StatementState } from './messages';
import type { Problem } from './model';
import { settings } from './settings';
import type { Store } from './store';
import { QUESTION_TITLE, questionTitle } from './titles';
import { setUpWebview } from './webview';

/** One tab that shows the active problem, and not a tab for each. */
export const isSingle = () => settings().get('questionTabs') !== 'perProblem';
const isPinned = () => isSingle() && settings().get('pinQuestion', true);
const titleOf = (problem: Problem) => questionTitle(settings().get('questionTitle', QUESTION_TITLE), problem);

interface Host {
  readonly extensionUri: vscode.Uri;
  storeOf(problem: Problem): Store;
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
  /** Whether it has been pinned, whatever the user made of that. */
  pinned = true;
  private html = '';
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
    setUpWebview(panel.webview, host.extensionUri, 'statement');
  }

  async load(problem: Problem) {
    this.problem = problem;
    this.retitle();
    const html = (await this.host.storeOf(problem).statement(problem.id)) ?? '';
    if (this.problem !== problem) return;
    this.html = html;
    this.update();
  }

  private retitle() {
    const title = titleOf(this.problem!);
    if (this.panel.title !== title) this.panel.title = title;
  }

  /** Sends the latest state. The page only rebuilds what changed. */
  update() {
    const { panel, problem, html } = this;
    if (!problem) return;
    this.retitle();
    if (!this.ready) return;
    // The file of a problem that has no solution here only has its own notes.
    const notes = problem.source ? (problem.notes ?? '') : this.fileOf(problem.id)?.notes;
    const state: StatementState = { problem, html, notes, ...this.host.context(problem) };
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
  private readonly tabs = new Set<StatementView>();
  private readonly files = new Set<StatementView>();
  /** Files that were opened as one of the tabs, by problem. */
  private readonly loose = new Map<string, QuestionFile>();
  /** Tabs from before a restart that VS Code has not handed over yet, because nobody has looked at them. */
  private asleep = allTabs().filter(tab => isQuestion(tab) && isPage(tab)).length;

  constructor(
    private readonly host: Host,
    private readonly editors: Editors,
  ) {}

  /** Shows the active problem where it is open, without opening it or moving focus. */
  async follow(problem: Problem | undefined) {
    if (!problem) return this.dispose();
    const views = isSingle() ? [...this.tabs] : [...this.tabs].filter(view => view.problem?.id === problem.id);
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

  private sleeping() {
    const tabs = this.asleep ? allTabs().filter(tab => isQuestion(tab) && isPage(tab)) : [];
    for (const { panel } of this.tabs) {
      const index = tabs.findIndex(({ label }) => label === panel.title);
      if (index >= 0) tabs.splice(index, 1);
    }
    return tabs;
  }

  /** Brings up a question, or opens it on its side of the code. `beforehand` may put something behind it. For use inside `arrange`. */
  async show(problem: Problem, focus = false, beforehand = (_column: vscode.ViewColumn) => false) {
    await this.editors.separate();
    const open = this.find(problem);
    if (open) {
      if (beforehand((await this.editors.questions()) ?? vscode.ViewColumn.Active)) {
        this.uncover(problem);
        if (!focus) await this.editors.refocus(() => open.panel.visible);
      }
      open.reveal(focus);
      return open.load(problem);
    }
    const old = isSingle() ? this.sleeping() : this.sleeping().filter(({ label }) => label === titleOf(problem)).slice(0, 1);
    let view: StatementView | undefined;
    const pinned = await this.editors.addQuestion(viewColumn => {
      beforehand(viewColumn);
      view = this.create(problem, viewColumn);
    }, isPinned());
    if (old.length) await vscode.window.tabGroups.close(old, true);
    if (!view) return;
    view.pinned = pinned;
    if (focus) view.reveal(true);
    await view.load(problem);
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
      if (!view.pinned && isPinned()) void vscode.commands.executeCommand('workbench.action.pinEditor');
      view.pinned = true;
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

  /** Pins the question again after a drag, which takes the pin off. */
  async repin() {
    const { activeTab } = vscode.window.tabGroups.activeTabGroup;
    if (isPinned() && activeTab && isQuestion(activeTab) && !activeTab.isPinned) await vscode.commands.executeCommand('workbench.action.pinEditor');
  }

  /** Closes all questions, but not those that belong to a file. */
  async close() {
    const old = this.sleeping();
    const count = allTabs().length - this.tabs.size;
    this.dispose();
    await until(() => allTabs().length <= count);
    if (old.length) await vscode.window.tabGroups.close(old, true);
    this.asleep = 0;
  }

  /** Shows the notes of a file with the question of a problem that has no solution. */
  keepNotes({ id }: Problem, file: QuestionFile) {
    this.loose.set(id, file);
  }

  /** Brings the questions together in one group, with new tabs because moved ones would lose their pin. Returns whether there were others. */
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
