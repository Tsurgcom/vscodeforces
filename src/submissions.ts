import { type Api, type ApiSubmission, describeVerdict } from './api';
import type { Problem, SubmissionState } from './model';

/** Nobody waits longer than this for the API before submitting. */
const BASELINE_MS = 10_000;
/** Longer than any round of asking takes, so the computer was asleep. */
const ASLEEP_MS = 5 * 60_000;

/** Follows submissions from before Submit is pressed to their final verdict, one for each problem. */
export class SubmissionTracker {
  private readonly following = new Map<string, AbortController>();
  private latest?: { handle: string; at: number; answer: Promise<ApiSubmission[]> };

  constructor(
    private readonly api: Pick<Api, 'submissions'>,
    private readonly onUpdate: (state: SubmissionState, submission?: ApiSubmission, handle?: string) => void,
    private readonly pollMs = 3000,
    /** How long someone may look at the filled form before pressing Submit. */
    private readonly patienceMs = 2 * 3600_000,
    private readonly judgingMs = 30 * 60_000,
  ) {}

  /** Id of the newest submission so far; anything above it is the new one. */
  async baseline(handle: string): Promise<number> {
    const late = new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Codeforces took too long to answer.')), BASELINE_MS).unref());
    return (await Promise.race([this.api.submissions(handle, 1), late]))[0]?.id ?? 0;
  }

  /** Whether something newer than the baseline has been submitted for a problem. */
  async find(problem: Problem, handle: string, baseline: number): Promise<number | undefined> {
    return newer(problem, baseline, await this.api.submissions(handle, 10))?.id;
  }

  /** One answer does for all that are followed, because the API takes only one call every two seconds. */
  private recent(handle: string): Promise<ApiSubmission[]> {
    const { latest } = this;
    if (this.following.size > 1 && latest?.handle === handle && Date.now() - latest.at < this.pollMs) return latest.answer;
    const answer = this.api.submissions(handle, 10 + 2 * (this.following.size - 1));
    this.latest = { handle, at: Date.now(), answer };
    return answer;
  }

  /** `sent` says that the submission is known to exist already. */
  async follow(problem: Problem, handle: string, baseline: number, sent = false) {
    this.stop(problem.id);
    const controller = new AbortController();
    this.following.set(problem.id, controller);
    const { signal } = controller;
    const started = Date.now();
    let deadline = started + (sent ? this.judgingMs : this.patienceMs);
    let seen = false;
    const detail = `as ${handle}`;
    this.onUpdate(
      sent
        ? { problemId: problem.id, phase: 'judging', text: 'Submitted', detail }
        : { problemId: problem.id, phase: 'waiting', text: 'Press Submit on the Codeforces page', detail },
    );

    let last = started;
    const isLate = () => {
      const now = Date.now();
      if (now - last > ASLEEP_MS) deadline += now - last;
      last = now;
      return now >= deadline;
    };
    while (!signal.aborted && !isLate()) {
      // Ask less often when nothing has been sent for a while.
      const idle = !seen && Date.now() - started > 100 * this.pollMs;
      await new Promise(resolve => setTimeout(resolve, idle ? 5 * this.pollMs : this.pollMs));
      if (signal.aborted) return;
      const recent = await this.recent(handle).catch(() => undefined);
      if (signal.aborted) return;
      const submission = recent && newer(problem, baseline, recent);
      if (!submission) continue;
      if (!seen) deadline = Date.now() + this.judgingMs;
      seen = true;
      const { final, accepted, text } = describeVerdict(submission);
      const phase = final ? (accepted ? 'accepted' : 'rejected') : 'judging';
      const memory = `${Math.round(submission.memoryConsumedBytes / 1048576)} MB`;
      const detail = accepted ? `ran for ${submission.timeConsumedMillis} ms, used ${memory}` : undefined;
      this.onUpdate({ problemId: problem.id, phase, text, detail, submissionId: submission.id }, submission, handle);
      if (final) return this.stop(problem.id);
    }
    if (!signal.aborted) {
      const text = seen || sent ? 'Still being judged. See Codeforces for the verdict.' : 'No submission seen';
      this.onUpdate({ problemId: problem.id, phase: 'gave-up', text });
    }
  }

  stop(problemId: string) {
    this.following.get(problemId)?.abort();
    this.following.delete(problemId);
  }

  dispose() {
    for (const id of [...this.following.keys()]) this.stop(id);
  }
}

const newer = (problem: Problem, baseline: number, recent: ApiSubmission[]) =>
  recent.find(s => s.id > baseline && s.problem.contestId === problem.contestId && s.problem.index === problem.index);
