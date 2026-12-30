import { type Problem, problemHeading } from './model';

export const QUESTION_TITLE = '${index}. ${name}';
export const CONTEST_TITLE = 'Contest';

/** Fills in a title. Brackets around something unknown go with it. */
function fill(pattern: string, values: Record<string, string>): string {
  return pattern
    .replace(/\$\{(\w+)\}/g, (all, name) => values[name] ?? all)
    .replace(/\(\s*\)|\[\s*\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The title of a question's tab. While the problem's name is unknown, its number stands in for a title with the name. */
export function questionTitle(pattern: string, problem: Problem): string {
  const chosen = pattern.trim() || QUESTION_TITLE;
  if (problem.name === problem.id && chosen.includes('${name}')) return problemHeading(problem);
  const { index, name, contestId, contestName = '', rating } = problem;
  return fill(chosen, { index, name, contest: String(contestId), contestName, rating: String(rating ?? '') }) || problemHeading(problem);
}

/** The title of a contest's tab. */
export const contestTitle = (pattern: string, contestId: number, contestName: string) =>
  fill(pattern, { contest: String(contestId), contestName }) || CONTEST_TITLE;

/** The name of a contest without what most of them have in common, for places with little room. */
export const shortName = (name: string) => name.replace(/\bCodeforces (?=(\w+ )?Round\b)/, '').replace('(Rated for ', '(');
