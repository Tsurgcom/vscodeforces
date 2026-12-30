/**
 * Finds the test case that each line of a sample output belongs to. Codeforces marks the lines of most
 * inputs with the number of their case (0 for lines before the first), but those of few outputs. Returns
 * nothing if there is only one case, or no telling which output belongs to which.
 */
export function casesOfOutput(input: number[], output: number[], text: string): number[] | undefined {
  const cases = [...new Set(input)].filter(Boolean);
  if (cases.length < 2) return undefined;
  if (output.some(Boolean)) return output;
  const lines = text.split('\n');
  return lines.length === cases.length && lines.every(line => line.trim()) ? cases : undefined;
}
