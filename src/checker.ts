/**
 * Compares output the way most Codeforces checkers do: whitespace is ignored,
 * YES/NO may be in any case, and decimals may differ by 1e-6, or by what the statement allows.
 */

const TOLERANCE = 1e-6;
const DECIMAL = /^[+-]?(\d+\.\d*|\.\d+|\d+(?=e))(e[+-]?\d+)?$/i;
const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i;
const YES_NO = /^(yes|no)$/i;

export const tokens = (text: string) => text.split(/\s+/).filter(Boolean);

/** With `real`, the error a statement allows, whole numbers get a tolerance too: the answer may be 5 or 5.0000001. */
export function sameToken(expected: string, actual: string | undefined, real?: number): boolean {
  if (actual === undefined) return false;
  if (expected === actual) return true;
  if (YES_NO.test(expected)) return expected.toLowerCase() === actual.toLowerCase();
  if ((real ? NUMBER : DECIMAL).test(expected) && NUMBER.test(actual)) {
    const want = Number(expected);
    const size = Math.max(1, Math.abs(want));
    // Samples may show fewer digits than the statement asks for.
    const digits = /\.(\d+)$/.exec(expected)?.[1].length;
    const rounded = digits ? Math.min(TOLERANCE * size, 10 ** -digits) : 0;
    return Math.abs(want - Number(actual)) <= Math.max((real ?? TOLERANCE) * size, rounded);
  }
  return false;
}

export function sameOutput(expected: string, actual: string, real?: number): boolean {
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
export function markOutput(expected: string, actual: string, real?: number): DiffPiece[][] {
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

/** The error that a statement allows, if it asks for real numbers. */
export function asksForReals(statement: string): number | undefined {
  const text = statement.replace(/<[^>]*>/g, '');
  const match = /(?:absolute|relative)\s+(?:or\s+(?:absolute|relative)\s+)?error/i.exec(text);
  if (!match) return undefined;
  // `10^{-6}`, `10 - 6` once its tags are gone, or `1e-6`.
  const power = /^[^]{0,120}?\b(?:10\s*\^?\s*\{?\s*|\d(?:\.0*)?e)[-−–]\s*(\d{1,2})\b/.exec(text.slice(match.index))?.[1];
  return power ? 10 ** -Number(power) : TOLERANCE;
}
