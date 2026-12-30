import { createHash } from 'node:crypto';
import { escapeMarkdown, filesOf, toMarkdown } from './markdown';
import { type Problem, type ProblemRef, parseProblemRef, problemHeading } from './model';

/*
 * The `.problem` file:
 *
 *     ---
 *     url: https://codeforces.com/contest/2301/problem/C
 *     ---
 *
 *     The user's notes
 *
 * With the question's text in it, there is more at the top, and the notes have a heading:
 *
 *     ---
 *     url: https://codeforces.com/contest/2301/problem/C
 *     name: Big XOR
 *     checksum: 0c1d6bb0f9a2
 *     ---
 *
 *     # C. Big XOR
 *
 *     …
 *
 *     ## Notes
 *
 *     The user's notes
 *
 * The text ends where the checksum fits, so neither a heading in the notes nor one in the text can
 * move the border. If it fits nowhere, someone has edited the text. It is theirs then, and stays.
 */

const FENCE = '---';
const NOTES = '## Notes';
const CHECKSUM = 'checksum';

export interface QuestionFile {
  address?: string;
  ref?: ProblemRef;
  notes?: string;
  /** The lines between the fences. */
  front?: string[];
  /** What stands between that and the heading of the notes, for files that have a text or once had one. */
  text?: string;
  /** The text is not, or not only, what we have written. */
  isEdited?: boolean;
}

/** The part of a question that comes from Codeforces. */
export interface QuestionText {
  facts: Record<string, string | undefined>;
  text: string;
}

/** What goes above the notes for people who want to have it there. Nothing if the statement can't be read. */
export function describe(problem: Problem, html: string): QuestionText | undefined {
  const { name, contestName, rating, timeLimitMs, memoryLimitMb } = problem;
  try {
    const { input, output } = filesOf(html);
    return {
      facts: {
        name,
        contest: contestName,
        rating: rating ? String(rating) : undefined,
        'time limit': timeLimitMs ? `${timeLimitMs / 1000} ${timeLimitMs === 1000 ? 'second' : 'seconds'}` : undefined,
        'memory limit': memoryLimitMb ? `${memoryLimitMb} MB` : undefined,
        'input file': input,
        'output file': output,
      },
      text: `# ${escapeMarkdown(problemHeading(problem))}\n\n${toMarkdown(html).trim()}\n`,
    };
  } catch (error) {
    console.error(error);
    return undefined;
  }
}

/** Takes a `.problem` file apart. Whatever is not clearly something else is notes. */
export function parseQuestion(content: string): QuestionFile {
  const lines = content.replaceAll('\r\n', '\n').trimStart().split('\n');
  const end = lines[0].trimEnd() === FENCE ? lines.findIndex((line, i) => i > 0 && line.trimEnd() === FENCE) : -1;
  const front = lines.slice(1, end);
  const address = end > 0 ? valueOf(front, 'url') : undefined;
  const ref = address ? parseProblemRef(address) : undefined;
  if (!ref) {
    // Files used to begin with the address, and some people write them by hand.
    const ref = parseProblemRef(lines[0]);
    return { ...(ref && { address: lines[0].trim(), ref }), notes: tidy((ref ? lines.slice(1) : lines).join('\n')) };
  }
  const file = { address, ref, front };
  const body = lines.slice(end + 1);
  const checksum = valueOf(front, CHECKSUM);
  if (!checksum) return { ...file, notes: tidy(body.join('\n')) };

  const own = endOf(body, checksum);
  if (own !== undefined) {
    const rest = body.slice(own).join('\n').trim().split('\n');
    if (rest[0].trimEnd() === NOTES) rest.shift();
    return { ...file, text: tidy(body.slice(0, own).join('\n')), notes: tidy(rest.join('\n')) };
  }
  const heading = headingIn(body);
  const text = heading < 0 ? '' : (tidy(body.slice(0, heading).join('\n')) ?? '');
  return { ...file, text, isEdited: true, notes: tidy(body.slice(heading + 1).join('\n')) };
}

/**
 * Writes a `.problem` file. The text above the notes becomes `question`, unless someone has
 * edited it. Without that, everything above the notes stays as it is.
 */
export function questionText(old: QuestionFile | undefined, address: string, notes: string | undefined, question?: QuestionText): string {
  let { front = [`url: ${quoted(address)}`], text } = old ?? {};
  // Two versions that Git could not bring together are for the user to sort out.
  if (question && !old?.isEdited && !front.some(line => /^(<{7}|={7}|>{7})/.test(line))) {
    text = question.text;
    front = withValues(front, { ...question.facts, [CHECKSUM]: checksumOf(text) });
  }
  const parts = [[FENCE, ...front, FENCE].join('\n'), ...(text === undefined ? [] : [text.trimEnd(), NOTES]), notes?.trim()];
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}

const tidy = (text: string) => (text.trim() ? `${text.trim()}\n` : undefined);

/** Adds lines to a checksum that does not mind blank lines around them or spaces at their ends, which editors remove. */
function* checksums(lines: string[]): Generator<[string, number]> {
  const hash = createHash('sha256');
  let blank = '';
  let isEmpty = true;
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) {
      blank += '\n';
      continue;
    }
    hash.update(`${isEmpty ? '' : blank}${line.trimEnd()}\n`);
    blank = '';
    isEmpty = false;
    yield [hash.copy().digest('hex').slice(0, 12), i + 1];
  }
}

const checksumOf = (text: string) => [...checksums(text.split('\n'))].at(-1)?.[0] ?? '';

/** After which line the text with this checksum ends. */
function endOf(lines: string[], checksum: string): number | undefined {
  for (const [sum, end] of checksums(lines)) if (sum === checksum) return end;
  return undefined;
}

/** Whether a file is waiting for the text of its question. */
export const isWithoutText = ({ text }: QuestionFile) => text === undefined;

/** The heading of the notes, and not a line of a sample that looks the same. */
function headingIn(lines: string[]): number {
  const isHeading = (line: string) => line.trimEnd() === NOTES;
  let isCode = false;
  const found = lines.findIndex(line => {
    if (/^\s*```/.test(line)) isCode = !isCode;
    return !isCode && isHeading(line);
  });
  return found < 0 ? lines.findIndex(isHeading) : found;
}

const isKey = (line: string, key: string) => line.startsWith(`${key}:`) && /^(\s|$)/.test(line.slice(key.length + 1));

function valueOf(front: string[], key: string): string | undefined {
  const value = front.find(line => isKey(line, key))?.slice(key.length + 1).trim();
  if (!value) return undefined;
  const quoted = /^("(?:[^"\\]|\\.)*")|^'((?:[^']|'')*)'/.exec(value);
  if (!quoted) return value.replace(/\s+#.*$/, '');
  if (quoted[2] !== undefined) return quoted[2].replaceAll("''", "'");
  try {
    return JSON.parse(quoted[1]) as string;
  } catch {
    return undefined;
  }
}

/** Sets values where their keys are, or at the end. Everything else is the user's. */
function withValues(front: string[], values: QuestionText['facts']): string[] {
  const lines = [...front];
  for (const [key, value] of Object.entries(values)) {
    const at = lines.findIndex(line => isKey(line, key));
    if (value === undefined) continue;
    const line = `${key}: ${quoted(value)}`;
    if (at < 0) {
      lines.push(line);
      continue;
    }
    // A value may go on in the lines below it.
    let end = at + 1;
    while (end < lines.length && /^\s+\S/.test(lines[end])) end++;
    lines.splice(at, end - at, line);
  }
  return lines;
}

/** Quotes what YAML would take for something else. A plain number may stay one. */
function quoted(value: string): string {
  const isWord = /^\p{L}/u.test(value) && !/^(true|false|yes|no|on|off|null|y|n)$/i.test(value);
  const isNumber = /^\d+(\.\d+)?( [a-z]+)?$/i.test(value);
  return (isWord || isNumber) && !/: |:$|\s#|\s$|[\x00-\x1f]/.test(value) ? value : JSON.stringify(value);
}
