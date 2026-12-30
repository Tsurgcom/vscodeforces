import type { Role } from './helpers';
import type { Problem, RunState, SubmissionState } from './model';
import type { Suggestion } from './suggest';

export type ProgressStatus = 'solved' | 'tried';

/** How getting a problem from Codeforces is going. Absent once it is there. */
export type PageLoad = { phase: 'loading' } | { phase: 'failed'; text: string };

/** A program that a stress test needs. */
export interface StressPart {
  role: Role;
  /** Its name, or the one it will have. */
  file: string;
  /** `example` is one of ours that still has to be changed. */
  state: 'missing' | 'example' | 'ready';
}

export interface SolveState {
  problem?: Problem;
  page?: PageLoad;
  run: RunState;
  submission?: SubmissionState;
  menu?: QuestionMenu;
  /** The problem has a judge that its solution can talk to. */
  judged: boolean;
  /** There is a debugger for the language of the solution. */
  debug?: boolean;
  /** What a stress test is still waiting for, after the user asked for one. */
  stress?: StressPart[];
  /** Imported problems of the same round, this one included. All of its problems while it is running. */
  round: { id: string; index: string; status?: ProgressStatus; tooltip: string }[];
}

export type SolveMessage =
  | { type: 'ready' }
  | { type: 'command'; command: string }
  | { type: 'run-tests'; ids: string[] }
  | { type: 'debug-test'; id: string }
  /** An empty name brings the usual one back. */
  | { type: 'rename-test'; problem: string; id: string; name: string }
  /** In front of another test, or to the end. */
  | { type: 'move-tests'; problem: string; ids: string[]; before?: string }
  | { type: 'delete-tests'; ids: string[] }
  /** The tests that a key pressed now is about. None while the keyboard is elsewhere. */
  | { type: 'focus-tests'; ids: string[] }
  | { type: 'open-helper'; role: Role }
  | { type: 'close-stress' }
  | { type: 'edit-test'; problem: string; id: string; input: string; expected: string }
  | { type: 'add-test' }
  | { type: 'accept-output'; id: string }
  | { type: 'diff'; id: string }
  | { type: 'open'; id: string }
  | { type: 'start' };

/** What a menu or a key asks the list of tests to do. */
export type SolveRequest = { type: 'rename-test'; id: string } | { type: 'select-tests' };

/** id, name, rating (0 when unrated), tag positions, number of people who solved it */
export type CatalogRow = [string, string, number, number[], number];

/** Large and rarely new, so it travels apart from the rest. */
export interface CatalogData {
  type: 'catalog';
  rows: CatalogRow[];
  tags: string[];
}

export interface CatalogState {
  progress: Record<string, ProgressStatus>;
  loading: boolean;
  error?: string;
}

export interface LibraryItem {
  id: string;
  name: string;
  rating?: number;
  group: 'started' | 'saved' | 'abandoned' | 'solved';
  /** Opened, saved or solved, in milliseconds. 0 when unknown. */
  at: number;
  notes?: string;
  reason?: string;
  /** Has files in the open folder. */
  local: boolean;
}

export interface LibraryState {
  saved: string[];
  mine: LibraryItem[];
  /** The rating suggestions are picked around. */
  level: number;
  suggested: Suggestion[];
}

export type ProblemsState = CatalogState & LibraryState & { type: 'state' };

/** What the lists of problems can do with several at once. */
export type ProblemsAction = { type: 'start' | 'load' | 'browse' | 'submit' | 'save' | 'remove'; ids: string[] };

export type ProblemsMessage =
  | ProblemsAction
  | { type: 'ready' }
  | { type: 'open'; id: string }
  | { type: 'dismiss'; ids: string[] }
  | { type: 'pick-level' }
  | { type: 'shuffle' }
  /** The tags that the list is filtered by. */
  | { type: 'tags'; tags: string[] };

/** What the context menu of problems is about. The rest decides which actions there are. */
export interface PickedProblems {
  problems: string[];
  several: boolean;
  /** These are all problems of a contest, because none are selected. */
  all: boolean;
  /** Those with no solution yet, and those that were given up. */
  toStart: string[];
  startable: boolean;
  /** Some have been started and are still to do. */
  abandonable: boolean;
  /** Some have one. */
  removable: boolean;
  /** Those with a solution that has not been accepted yet. */
  submittable: string[];
  /** All are saved. */
  saved: boolean;
  /** All are there because of something that can be dismissed. */
  dismissable: boolean;
}

/** Adds a tag to the filters of the list, or takes it out. */
export interface FilterChange {
  type: 'filter';
  tag: string;
  on: boolean;
}

/** What the menu of a question goes by, in the conditions of package.json. */
export interface QuestionMenu {
  webviewSection: 'question';
  question: string;
  started: boolean;
  /** Accepted, and not started over since. */
  done: boolean;
  running: boolean;
  readable: boolean;
  saved: boolean;
  /** Another problem of the contest is left. */
  next: boolean;
  /** There is an account with submissions. */
  mine: boolean;
  abandon: boolean;
  debug: boolean;
  /** The round has ended. */
  over: boolean;
}

export interface StatementContext {
  page?: PageLoad;
  run: RunState;
  status?: ProgressStatus;
  saved: boolean;
  /** Neighbours among the imported problems of the round. */
  previous?: { id: string; name: string };
  next?: { id: string; name: string };
  textSize: number;
  /** The tags that the problem list is filtered by. */
  filterTags: string[];
  submission?: SubmissionState;
  menu: QuestionMenu;
}

export interface StatementState extends StatementContext {
  problem: Problem;
  /** Empty when the statement has not been imported. */
  html: string;
  /** Where the pictures in it are that have been saved, by their address on the web. */
  pictures: Record<string, string>;
  /** The user's notes, once there is a file to keep them in. */
  notes?: string;
  /** That file, if the problem has no solution yet. */
  file?: string;
}

export type StatementMessage =
  | { type: 'ready' }
  | { type: 'copy'; text: string }
  | { type: 'link'; url: string }
  | { type: 'command'; command: string }
  | { type: 'open'; id: string }
  | { type: 'start' }
  | { type: 'contest' }
  | { type: 'save' }
  /** Runs one test, or all of them. */
  | { type: 'run'; id?: string }
  | { type: 'submit' }
  | { type: 'hide-failure' }
  | FilterChange
  /** `base` is what the notes were before, as far as the page knows. */
  | { type: 'notes'; id: string; text: string; base: string };

export interface ContestRow {
  id: string;
  index: string;
  name: string;
  rating?: number;
  /** Participants who solved it, while the contest is running. */
  solvedCount?: number;
  status?: ProgressStatus;
  /** Rejected submissions before the first accepted one. */
  tries: number;
  /** There is a solution file. */
  started: boolean;
  abandoned: boolean;
  /** How the last submission since VS Code started is going, or went. */
  submission?: SubmissionState;
  saved: boolean;
}

export interface ContestState {
  id: number;
  name: string;
  /** When it was, or how long it still goes on. */
  time?: string;
  problems: ContestRow[];
  /** All problems of the contest are listed, and not only those that were opened. */
  complete: boolean;
  page?: PageLoad;
}

export type ContestMessage =
  | ProblemsAction
  | { type: 'ready' }
  | { type: 'open'; id: string }
  | { type: 'browse-contest' }
  | { type: 'reload' };
