/**
 * Compares output the way most Codeforces checkers do: whitespace is ignored,
 * YES/NO may be in any case, and decimals may differ by 1e-6.
 */

const TOLERANCE = 1e-6;
const DECIMAL = /^[+-]?(\d+\.\d*|\.\d+|\d+(?=e))(e[+-]?\d+)?$/i;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const YES_NO = /^(yes|no)$/i;

export const tokens = (text: string) => text.split(/\s+/).filter(Boolean);

/** With `real`, whole numbers get a tolerance too: the answer may be 5 or 5.0000001. */
export function sameToken(expected: string, actual: string | undefined, real = false): boolean {
  if (actual === undefined) return false;
  if (expected === actual) return true;
  if (YES_NO.test(expected)) return expected.toLowerCase() === actual.toLowerCase();
  if ((real ? NUMBER : DECIMAL).test(expected) && NUMBER.test(actual)) {
    const want = Number(expected);
    return Math.abs(want - Number(actual)) <= TOLERANCE * Math.max(1, Math.abs(want));
  }
  return false;
}

export function sameOutput(expected: string, actual: string, real = false): boolean {
  const want = tokens(expected);
  const got = tokens(actual);
  return want.length === got.length && want.every((token, i) => sameToken(token, got[i], real));
}

export interface DiffPiece {
  text: string;
  wrong: boolean;
}

/**
 * Splits `actual` into lines of pieces and marks the tokens that do not match
 * `expected`. Line breaks do not count, just as they don't for the verdict.
 */
export function markOutput(expected: string, actual: string, real = false): DiffPiece[][] {
  const want = tokens(expected);
  let position = 0;
  return actual
    .trimEnd()
    .split('\n')
    .map(line =>
      line
        .split(/(\s+)/)
        .filter(Boolean)
        .map(text => {
          if (!text.trim()) return { text, wrong: false };
          const target = want[position++];
          return { text, wrong: target === undefined || !sameToken(target, text, real) };
        }),
    );
}

/** Whether a statement asks for real numbers, judged by their error. */
export const asksForReals = (statement: string) => /(absolute|relative)\s+(or\s+(absolute|relative)\s+)?error/i.test(statement);
