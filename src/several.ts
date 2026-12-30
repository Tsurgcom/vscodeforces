/** What is the same for all actions on several problems at once. Nothing in here needs VS Code. */

/** From more problems than this on, an action that opens or creates something asks first. */
export const ASK_ABOVE = 10;
/** Every one of them may be a page of Codeforces. */
export const AT_MOST = 100;

/** Puts the problems of a contest together, because one page has all of them. Contests stay in the order they came in. */
export function byContest<T extends { contestId: number }>(problems: T[]): T[][] {
  const groups = new Map<number, T[]>();
  for (const problem of problems) groups.set(problem.contestId, [...(groups.get(problem.contestId) ?? []), problem]);
  return [...groups.values()];
}

/** Names some things in a sentence, or only says how many there are when that would get long. */
export const named = (names: string[], things: string, most = 5) => (names.length > most ? `${names.length} ${things}` : new Intl.ListFormat('en').format(names));

/** One name on each line, as far as a dialog has room for them. */
export function lines(names: string[], most = 10): string {
  const rest = names.length - most;
  return rest < 2 ? names.join('\n') : [...names.slice(0, most), `and ${rest} more`].join('\n');
}
