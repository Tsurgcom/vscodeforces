import type { JudgedAnswer, JudgedQuestion } from './protocol';
import { type Account, arrive, PageError, SETTLE_MS, type Visit } from './session';

const ANSWER_MS = 30_000;
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Gets to the page of a submission and reads its tests, or nothing if Codeforces does not show them. */
export async function readJudged(visit: Visit, url: string, question: JudgedQuestion, account: Account, pollMs = 150): Promise<JudgedAnswer | undefined> {
  await arrive(visit, url, account, false, pollMs);
  const { pathname } = new URL(url);
  const ask = `CodeforcesPage.judged(${JSON.stringify(question)})`;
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
      if (answer && !answer.waiting) return answer;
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
