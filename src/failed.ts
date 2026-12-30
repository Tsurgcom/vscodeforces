import type { JudgedAnswer, JudgedTest } from './protocol';
import { type Account, arrive, PageError, SETTLE_MS, type Visit } from './session';

const ANSWER_MS = 30_000;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Gets to the page of a submission and reads the test it failed, or nothing if Codeforces does not show it. */
export async function readFailedTest(visit: Visit, url: string, submissionId: number, number: number, account: Account, pollMs = 150): Promise<JudgedTest | undefined> {
  await arrive(visit, url, account, false, pollMs);
  const { pathname } = new URL(url);
  const ask = `CodeforcesPage.judged(${JSON.stringify({ submissionId, number })})`;
  const deadline = Date.now() + ANSWER_MS;
  let wentBack = false;
  let lostSince: number | undefined;
  for (; Date.now() < deadline; await pause(pollMs)) {
    const state = await visit.state();
    if (!state?.ready || state.sent) {
      lostSince = undefined;
    } else if (state.path === pathname) {
      lostSince = undefined;
      const answer = await visit.run<JudgedAnswer>(ask).catch(error => {
        // The page may be on its way elsewhere. A closed tab is another matter.
        if (error instanceof PageError) throw error;
        return undefined;
      });
      if (answer && !answer.waiting) return answer.test;
    } else {
      // Signing in can lead somewhere else. So does a submission one may not look at, every time.
      lostSince ??= Date.now();
      if (Date.now() - lostSince < SETTLE_MS) continue;
      if (wentBack) return undefined;
      wentBack = true;
      lostSince = undefined;
      await visit.go(url);
    }
  }
  return undefined;
}
