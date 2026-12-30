import * as vscode from 'vscode';
import { type Api, type ApiContest, type ApiProblem, isStale } from './api';
import type { Catalog } from './catalog';

const RECENT = 40;

type Node =
  | { kind: 'group'; label: string; contests: ApiContest[]; open: boolean }
  | { kind: 'contest'; contest: ApiContest }
  | { kind: 'problem'; contestId: number; problem: ApiProblem }
  | { kind: 'note'; text: string };

/** Live, upcoming and recent rounds. Open a round to see its problems. */
export class ContestTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private contests?: Promise<ApiContest[]>;
  private fetchedAt = 0;
  private readonly problems = new Map<number, Promise<ApiProblem[]>>();
  private names = new Map<number, string>();

  constructor(
    private readonly api: Api,
    private readonly catalog: Catalog,
    private readonly onNames: () => void,
  ) {}

  nameOf(contestId: number) {
    return this.names.get(contestId);
  }

  refresh() {
    this.contests = undefined;
    this.problems.clear();
    this.emitter.fire(undefined);
  }

  /** Repaints countdowns and check marks without fetching anything. */
  repaint() {
    this.emitter.fire(undefined);
  }

  async find(contestId: number): Promise<ApiContest | undefined> {
    return (await this.list().catch(() => [])).find(contest => contest.id === contestId);
  }

  private list() {
    if (this.contests) return this.contests;
    this.fetchedAt = Date.now();
    const contests = this.api.contests().then(list => {
      this.names = new Map(list.map(contest => [contest.id, contest.name]));
      this.onNames();
      return list;
    });
    contests.catch(() => this.contests === contests && (this.contests = undefined));
    return (this.contests = contests);
  }

  /** Fetches the list again if a round has started or ended, or if it is old. Call every so often. */
  async update() {
    const old = this.contests;
    const list = await old?.catch(() => undefined);
    if (!list || this.contests !== old || !isStale(list, this.fetchedAt, Date.now())) return;
    this.contests = undefined;
    try {
      await this.list();
    } catch {
      // Keep what there is until Codeforces answers again.
      this.contests = old;
    }
    this.emitter.fire(undefined);
  }

  async getChildren(node?: Node): Promise<Node[]> {
    try {
      if (!node) return this.groups(await this.list());
      if (node.kind === 'group') return node.contests.map(contest => ({ kind: 'contest', contest }));
      if (node.kind === 'contest') {
        const { id } = node.contest;
        let problems = this.problems.get(id);
        if (!problems) this.problems.set(id, (problems = this.api.contestProblems(id)));
        problems.catch(() => this.problems.delete(id));
        return (await problems).map(problem => ({ kind: 'problem', contestId: id, problem }));
      }
      return [];
    } catch (error) {
      return [{ kind: 'note', text: error instanceof Error ? error.message : String(error) }];
    }
  }

  private groups(contests: ApiContest[]): Node[] {
    const now = Date.now() / 1000;
    const start = (contest: ApiContest) => contest.startTimeSeconds ?? 0;
    const live = contests.filter(c => c.phase !== 'FINISHED' && start(c) <= now);
    const upcoming = contests.filter(c => c.phase === 'BEFORE' && start(c) > now).sort((a, b) => start(a) - start(b));
    const recent = contests.filter(c => c.phase === 'FINISHED').slice(0, RECENT);
    const groups: Node[] = [
      { kind: 'group', label: 'Live', contests: live, open: true },
      { kind: 'group', label: 'Upcoming', contests: upcoming, open: true },
      { kind: 'group', label: 'Recent', contests: recent, open: false },
    ];
    return groups.filter(group => group.kind === 'group' && group.contests.length);
  }

  getTreeItem(node: Node): vscode.TreeItem {
    const { None, Collapsed, Expanded } = vscode.TreeItemCollapsibleState;
    if (node.kind === 'note') return new vscode.TreeItem(node.text, None);
    if (node.kind === 'group') {
      const item = new vscode.TreeItem(node.label, node.open ? Expanded : Collapsed);
      item.id = `group:${node.label}`;
      return item;
    }
    if (node.kind === 'problem') {
      const { problem, contestId } = node;
      const id = `${contestId}${problem.index}`;
      const status = this.catalog.status({ contestId, index: problem.index, name: problem.name });
      const item = new vscode.TreeItem(`${problem.index}. ${problem.name}`, None);
      item.id = `problem:${id}`;
      item.description = problem.rating ? String(problem.rating) : undefined;
      item.iconPath =
        status === 'solved'
          ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'))
          : new vscode.ThemeIcon(status === 'tried' ? 'circle-large-filled' : 'circle-large-outline');
      item.command = { command: 'codeforces.open', title: 'Open Problem', arguments: [id] };
      return item;
    }
    const { contest } = node;
    const started = (contest.startTimeSeconds ?? 0) * 1000 <= Date.now();
    const item = new vscode.TreeItem(contest.name, started ? Collapsed : None);
    item.id = `contest:${contest.id}`;
    item.contextValue = started ? 'contest.open' : 'contest.upcoming';
    item.description = describeTime(contest);
    item.tooltip = `${contest.name}\n${new Date((contest.startTimeSeconds ?? 0) * 1000).toLocaleString()}, ${duration(contest.durationSeconds)}`;
    return item;
  }
}

/** Whether a round has ended. Rounds that are not in the list, such as those in the gym, never count as over. */
export function isOver(contest: ApiContest | undefined, now = Date.now()): boolean {
  return contest !== undefined && (contest.phase === 'FINISHED' || ((contest.startTimeSeconds ?? Infinity) + contest.durationSeconds) * 1000 <= now);
}

export const contestIdOf = (node: unknown): number | undefined => (node as { contest?: ApiContest })?.contest?.id;

function describeTime(contest: ApiContest): string {
  const start = contest.startTimeSeconds ?? 0;
  const now = Date.now() / 1000;
  if (start > now) return `in ${duration(start - now)}`;
  const left = start + contest.durationSeconds - now;
  if (left > 0) return `${duration(left)} left`;
  if (contest.phase !== 'FINISHED') return 'system testing';
  return new Date(start * 1000).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function duration(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  if (days) return hours ? `${days}d ${hours}h` : `${days}d`;
  return hours ? `${hours}h ${minutes % 60}m` : `${minutes}m`;
}
