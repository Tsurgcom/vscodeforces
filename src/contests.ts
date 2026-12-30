import * as vscode from 'vscode';
import { type Api, type ApiContest, type RoundProblem, isStale } from './api';
import type { Catalog } from './catalog';
import type { Problem } from './model';
import { clockRound, describeProblem, isRunning, openRounds } from './rounds';
import { shortName } from './titles';
import { isRecent } from './values';

const RECENT = 40;
/** How old the counts of a round may get while someone looks at them. */
const LIVE_AGE = 2 * 60_000;
const OVER_AGE = 30 * 60_000;
const RETRY_AGE = 25_000;

type Node =
  | { kind: 'group'; label: string; contests: ApiContest[]; open: boolean }
  | { kind: 'contest'; contest: ApiContest }
  | { kind: 'problem'; contestId: number; problem: RoundProblem }
  | { kind: 'note'; text: string };

export interface ContestTreeEvents {
  onNames(): void;
  /** Someone is looking at the rounds, so the user's submissions should be up to date. */
  onRound(): void;
  /** Whether the user takes part in a round, as far as we can tell. */
  isMine(contestId: number): boolean;
  /** Problems that were loaded from the pages of a round. */
  loaded(contestId: number): Problem[];
  /** Whether a round will be loaded when it starts. */
  isWaiting(contestId: number): boolean;
}

interface Round {
  /** When Codeforces was last asked. */
  at: number;
  problems: Promise<RoundProblem[]>;
  latest?: RoundProblem[];
  failed?: boolean;
}

/** Live, upcoming and recent rounds. Open a round to see its problems. */
export class ContestTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private contests?: Promise<ApiContest[]>;
  private fetchedAt = 0;
  private latest: ApiContest[] = [];
  private readonly rounds = new Map<number, Round>();
  private names = new Map<number, string>();
  private asked = false;

  constructor(
    private readonly api: Api,
    private readonly catalog: Catalog,
    private readonly events: ContestTreeEvents,
  ) {}

  nameOf(contestId: number) {
    return this.names.get(contestId);
  }

  refresh() {
    this.contests = undefined;
    this.rounds.clear();
    this.emitter.fire(undefined);
  }

  /** Repaints countdowns and check marks without fetching anything. */
  repaint() {
    this.emitter.fire(undefined);
  }

  async find(contestId: number): Promise<ApiContest | undefined> {
    return (await this.list().catch(() => [])).find(contest => contest.id === contestId);
  }

  /** What is known about a round without asking. */
  known(contestId: number): ApiContest | undefined {
    return this.latest.find(contest => contest.id === contestId);
  }

  /** The round to count down in the status bar. */
  counting(active: number | undefined): ApiContest | undefined {
    return clockRound(this.latest, active, this.events.isMine, Date.now() / 1000);
  }

  /** The problems of a running round, with counts that keep up as long as this gets called. */
  running(contestId: number): RoundProblem[] | undefined {
    const contest = this.known(contestId);
    if (!contest || !isRunning(contest, Date.now() / 1000)) return undefined;
    this.problemsOf(contest).catch(() => {});
    return this.rounds.get(contestId)?.latest;
  }

  /** The problems of any contest, in the list or not. */
  async problems(contestId: number): Promise<RoundProblem[]> {
    const contest = await this.find(contestId);
    return contest ? this.problemsOf(contest) : this.api.contestProblems(contestId);
  }

  /** When a contest was, or how long it still goes on. */
  timeOf(contestId: number): string | undefined {
    const contest = this.known(contestId);
    return contest && timeText(contest);
  }

  private problemsOf(contest: ApiContest): Promise<RoundProblem[]> {
    const { id } = contest;
    const running = isRunning(contest, Date.now() / 1000);
    const old = this.rounds.get(id);
    if (old && isRecent(old.at, old.failed ? RETRY_AGE : running ? LIVE_AGE : OVER_AGE)) return old.problems;
    const problems = this.api.contestProblems(id).catch(error => {
      if (old?.latest) return old.latest;
      throw error;
    });
    const round: Round = { at: Date.now(), problems, latest: old?.latest };
    this.rounds.set(id, round);
    problems.then(
      latest => {
        round.latest = latest;
        this.emitter.fire(undefined);
        if (running) this.events.onRound();
      },
      () => {
        round.failed = true;
        if (running) this.events.onRound();
      },
    );
    // The old counts stay until the new ones are in.
    return old?.latest ? Promise.resolve(old.latest) : problems;
  }

  private list() {
    if (this.contests) return this.contests;
    this.fetchedAt = Date.now();
    const contests = this.api.contests().then(list => {
      this.latest = list;
      this.names = new Map(list.map(contest => [contest.id, contest.name]));
      this.events.onNames();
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
      if (!node) {
        const contests = await this.list();
        if (!this.asked) {
          // The check marks, and which round is the user's own, come from their submissions.
          this.asked = true;
          this.events.onRound();
        }
        return this.groups(contests);
      }
      if (node.kind === 'group') return node.contests.map(contest => ({ kind: 'contest', contest }));
      if (node.kind === 'contest') {
        const { id } = node.contest;
        const problems = await this.problemsOf(node.contest).catch(error => {
          // In the first minutes the API can lag behind the pages.
          const loaded = this.events.loaded(id);
          if (loaded.length) return loaded.map(({ index, name, tags = [] }): RoundProblem => ({ index, name, tags }));
          throw /has not started/.test(String(error)) ? new Error('Not open yet') : error;
        });
        return problems.map(problem => ({ kind: 'problem', contestId: id, problem }));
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
      const ref = { contestId, index: problem.index, name: problem.name };
      const status = this.catalog.status(ref);
      const { description, tooltip } = describeProblem(problem, status, this.catalog.tries(ref));
      const item = new vscode.TreeItem(`${problem.index}. ${problem.name}`, None);
      item.id = `problem:${id}`;
      item.description = description;
      item.tooltip = tooltip;
      item.iconPath =
        status === 'solved'
          ? new vscode.ThemeIcon('pass-filled', new vscode.ThemeColor('testing.iconPassed'))
          : new vscode.ThemeIcon(status === 'tried' ? 'circle-large-filled' : 'circle-large-outline');
      item.command = { command: 'codeforces.open', title: 'Open Problem', arguments: [id] };
      return item;
    }
    const { contest } = node;
    const { id, name } = contest;
    const now = Date.now() / 1000;
    const started = (contest.startTimeSeconds ?? 0) <= now;
    const open = openRounds(this.latest, this.events.isMine, now).has(id);
    const waiting = this.events.isWaiting(id);
    const time = describeTime(contest);
    // In a narrow sidebar there is only room for what comes first. Before the end of a round, that is the time.
    const isTimed = contest.phase !== 'FINISHED';
    const item = new vscode.TreeItem(isTimed ? time : shortName(name), open ? Expanded : started ? Collapsed : None);
    // VS Code only unfolds an item it has not seen before.
    item.id = `${open ? 'round' : 'contest'}:${id}`;
    item.contextValue = `contest.${started ? 'open' : 'upcoming'}${waiting ? '.waiting' : ''}`;
    item.description = isTimed ? shortName(name) : time;
    if (waiting) item.iconPath = new vscode.ThemeIcon('cloud-download');
    const times = `${new Date((contest.startTimeSeconds ?? 0) * 1000).toLocaleString()}, ${duration(contest.durationSeconds)}`;
    item.tooltip = [name, contest.phase === 'FINISHED' ? undefined : time, times, waiting && (started ? 'Loading problems' : 'Problems load at the start')].filter(Boolean).join('\n');
    return item;
  }
}

/** Whether a round has ended. Rounds that are not in the list, such as those in the gym, never count as over. */
export function isOver(contest: ApiContest | undefined, now = Date.now()): boolean {
  return contest !== undefined && (contest.phase === 'FINISHED' || ((contest.startTimeSeconds ?? Infinity) + contest.durationSeconds) * 1000 <= now);
}

export const contestIdOf = (node: unknown): number | undefined => (node as { contest?: ApiContest })?.contest?.id;

/** The same where it stands on its own. */
function timeText(contest: ApiContest): string {
  const start = contest.startTimeSeconds ?? 0;
  const now = Date.now() / 1000;
  if (start > now) return `Starts ${describeTime(contest)}`;
  if (start + contest.durationSeconds > now) return describeTime(contest);
  return contest.phase === 'FINISHED' ? dateOf(start) : 'System testing';
}

export const dateOf = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(undefined, { dateStyle: 'medium' });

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
