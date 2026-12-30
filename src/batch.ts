import { lines } from './several';

/** Submitting several solutions at once. Nothing in here needs VS Code. */

/** Codeforces takes only so many in a few minutes. */
export const SUBMIT_AT_MOST = 20;

/** What the user agrees to before anything is sent. */
export function agreement(ready: string[], leftOut: string[], handle?: string): string {
  const parts = [`${handle ? `As ${handle}:\n` : ''}${lines(ready, SUBMIT_AT_MOST)}`];
  if (leftOut.length) parts.push(`Not submitted:\n${lines(leftOut)}`);
  return parts.join('\n\n');
}

interface Outcome {
  accepted: boolean;
  /** Without the problem, as in `Wrong answer on test 2`. */
  text: string;
}

/** Collects the verdicts, so that they come as one message and not as one for each problem. */
export class Batch {
  private readonly outcomes = new Map<string, Outcome | undefined>();

  constructor(ids: string[]) {
    for (const id of ids) this.outcomes.set(id, undefined);
  }

  /** Whether the outcome of a problem is still to come. */
  awaits(id: string): boolean {
    return this.outcomes.has(id) && !this.outcomes.get(id);
  }

  settle(id: string, accepted: boolean, text: string) {
    if (this.awaits(id)) this.outcomes.set(id, { accepted, text });
  }

  /** For problems that have a form or a message of their own by now. */
  drop(id: string) {
    this.outcomes.delete(id);
  }

  get isDone(): boolean {
    return [...this.outcomes.values()].every(Boolean);
  }

  /** Nothing if no problem is left to speak of. */
  summary(): { good: boolean; text: string } | undefined {
    const all = [...this.outcomes].map(([id, outcome]) => ({ id, ...outcome! }));
    if (!all.length) return undefined;
    const rest = all.filter(({ accepted }) => !accepted);
    if (!rest.length) return { good: true, text: all.length === 1 ? `${all[0].id} was accepted.` : `All ${all.length} solutions were accepted.` };
    const good = all.length - rest.length;
    const details = rest.map(({ id, text }) => `${id}: ${text.replace(/\.$/, '')}.`).join(' ');
    return { good: false, text: all.length === 1 ? details : `${good} of ${all.length} solutions ${good === 1 ? 'was' : 'were'} accepted. ${details}` };
  }
}
