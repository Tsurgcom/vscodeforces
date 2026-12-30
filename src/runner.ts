import { type ChildProcess, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import { sameOutput } from './checker';
import { discard, move } from './files';
import { sourcesOf } from './includes';
import { javaClasses } from './java';
import { type Language, findProgram, isInstalled } from './languages';
import type { TestCase, TestResult } from './model';
import { mayNeedOthers } from './others';

const OUTPUT_LIMIT = 8 * 1024 * 1024;
const COMPILE_TIMEOUT = 60_000;
/** Two parallel runs at most, so tests do not slow each other into a false time limit. */
const PARALLEL = availableParallelism() >= 4 ? 2 : 1;
const windows = process.platform === 'win32';

export interface Finished {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  ms: number;
  ended: 'exit' | 'timeout' | 'overflow' | 'aborted';
}

interface ExecOptions {
  cwd: string;
  input?: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

/** Runs a program without a shell, and takes its whole process tree down when it must stop. */
export async function exec(command: string[], options: ExecOptions): Promise<Finished> {
  // Input comes from a real file, the way the judge does it. Node connects its own
  // pipes through sockets, and programs that open /dev/stdin fail on those.
  const folder = await mkdtemp(join(tmpdir(), 'vscodeforces-'));
  try {
    const file = join(folder, 'input');
    await writeFile(file, options.input ?? '');
    const input = await open(file, 'r');
    try {
      return await run(command, options, input.fd);
    } finally {
      await input.close();
    }
  } finally {
    await discard(folder);
  }
}

/** What the names of programs stand for on Windows. */
const places = new Map<string, string>();

/** Windows does not start scripts such as `kotlinc.bat` like other programs. They go through its shell, with every special character escaped. */
function viaShell(command: string[]): string[] | undefined {
  const [program, ...args] = command;
  if (!windows || extname(program).toLowerCase() === '.exe') return undefined;
  const path = places.get(program) ?? findProgram(program);
  if (path) places.set(program, path);
  if (!path || !/\.(cmd|bat)$/i.test(path)) return undefined;
  const quoted = [path, ...args].map(arg => `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, '$&$&')}"`);
  const line = quoted.map(arg => arg.replace(/[()\][%!^"`<>&|;, *?]/g, '^$&')).join(' ');
  return [process.env.ComSpec ?? 'cmd.exe', '/d', '/s', '/c', `"${line}"`];
}

function run(command: string[], options: ExecOptions, stdin: number | 'pipe', onStart?: (child: ChildProcess) => void): Promise<Finished> {
  return new Promise((resolve, reject) => {
    const script = viaShell(command);
    const [program, ...args] = script ?? command;
    const started = performance.now();
    const child = spawn(program, args, {
      cwd: options.cwd,
      detached: !windows,
      windowsHide: true,
      windowsVerbatimArguments: script !== undefined,
      stdio: [stdin, 'pipe', 'pipe'],
    });
    let ended: Finished['ended'] = 'exit';
    let size = 0;
    let ms: number | undefined;
    let release: NodeJS.Timeout | undefined;
    const out: Buffer[] = [];
    const err: Buffer[] = [];

    const killGroup = () => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        child.kill('SIGKILL');
      }
    };
    const kill = (reason: Finished['ended']) => {
      if (ended !== 'exit' || child.pid === undefined) return;
      ended = reason;
      if (windows) {
        spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
          .on('error', () => child.kill())
          .on('exit', code => code && child.kill());
      } else killGroup();
    };
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > OUTPUT_LIMIT) kill('overflow');
      else into.push(chunk);
    };
    const abort = () => kill('aborted');
    const timer = setTimeout(() => kill('timeout'), options.timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      clearTimeout(release);
      options.signal?.removeEventListener('abort', abort);
    };

    options.signal?.addEventListener('abort', abort);
    if (options.signal?.aborted) abort();
    child.stdout!.on('data', collect(out));
    child.stderr!.on('data', collect(err));
    onStart?.(child);
    child.on('error', (error: NodeJS.ErrnoException) => {
      cleanup();
      reject(error.code === 'ENOENT' ? notInstalled(command[0]) : error);
    });
    child.on('exit', () => {
      ms = Math.round(performance.now() - started);
      clearTimeout(timer);
      // A process it left behind may hold the pipes open for as long as it likes.
      release = setTimeout(
        () => {
          if (!windows) killGroup();
          for (const pipe of [child.stdout, child.stderr]) pipe!.destroy();
        },
        ended === 'exit' ? 1_000 : 0,
      );
    });
    child.on('close', (code, signal) => {
      cleanup();
      // It may have left something behind that does not even hold the pipes.
      if (!windows) killGroup();
      resolve({
        code,
        signal,
        ended,
        stdout: text(out),
        stderr: text(err),
        ms: ms ?? Math.round(performance.now() - started),
      });
    });
  });
}

/** Programs on Windows end their lines with two characters, which matters to nobody here. */
const text = (chunks: Buffer[]) => {
  const all = Buffer.concat(chunks).toString('utf8');
  return windows ? all.replaceAll('\r\n', '\n') : all;
};

const notInstalled = (program: string) => new Error(`"${program}" is not installed or not on your PATH.`);

export interface Built {
  command: string[];
  warnings: string;
}

export class CompileError extends Error {}

/** Compiles a solution, or reuses the last build when neither the sources nor the command changed. */
export async function build(language: Language, file: string, buildRoot: string, signal?: AbortSignal): Promise<Built> {
  if (!language.run.length) throw new Error('This language has no "run" command. Add one in codeforces.languages.');
  const sources = await sourcesOf(file, language.compile);
  const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
  const owner = hash(file);
  // Other files may have changed as well, and there is no telling which ones count.
  const always = language.compile?.length && (await mayNeedOthers(file, sources[0])) ? randomUUID() : undefined;
  let outDir = join(buildRoot, `${owner}-${hash([language.compile, sources, always])}`);
  const classes = javaClasses(sources[0]);
  // Many compilers on Windows only find files whose path fits the language of the system. They run in its folder.
  const toCompile = windows && /[^\x00-\x7f]/.test(dirname(file)) ? basename(file) : file;
  const fill = (dir: string) => (arg: string) =>
    arg
      .replaceAll('${file}', dir === outDir ? file : toCompile)
      .replaceAll('${classFile}', join(dir, `${classes.file}.java`))
      .replaceAll('${mainClass}', classes.main)
      .replaceAll('${outDir}', dir)
      .replaceAll('${out}', join(dir, windows ? 'main.exe' : 'main'));
  const command = () => language.run.map(fill(outDir));
  if (!language.compile?.length) {
    const [program] = command();
    if (!(await isInstalled(program))) throw notInstalled(program);
    return { command: command(), warnings: '' };
  }

  const log = () => join(outDir, 'compiler.log');
  if (await stat(log()).catch(() => undefined)) {
    // Builds nobody uses are removed by their date.
    await utimes(outDir, new Date(), new Date()).catch(() => {});
    return { command: command(), warnings: await readFile(log(), 'utf8') };
  }

  // Build next door and move into place, so an interrupted build is never mistaken for a good one.
  // Every build has a folder of its own: another one of the same file may be running.
  await mkdir(buildRoot, { recursive: true });
  const temporary = await mkdtemp(join(buildRoot, 'new-'));
  try {
    // Java wants a file named after its public class, whatever yours is called.
    if (language.compile.some(arg => arg.includes('${classFile}'))) await writeFile(fill(temporary)('${classFile}'), sources[0]);
    const result = await exec(language.compile.map(fill(temporary)), { cwd: dirname(file), timeoutMs: COMPILE_TIMEOUT, signal });
    const output = (result.stderr + result.stdout)
      .trim()
      .replaceAll(file, basename(file))
      .replaceAll(fill(temporary)('${classFile}'), basename(file));
    if (result.ended === 'timeout') throw new CompileError(`The compiler was stopped after ${COMPILE_TIMEOUT / 1000} s.`);
    if (result.ended !== 'exit' || result.code !== 0) throw new CompileError(output || `The compiler exited with code ${result.code}.`);
    await writeFile(join(temporary, 'compiler.log'), output);
    // Saved while it was compiled, so there is no telling which code this is. Nobody may find it again.
    const after = await sourcesOf(file, language.compile).catch(() => []);
    if (hash(after) !== hash(sources)) outDir = join(buildRoot, `${owner}-${hash(randomUUID())}`);
    // Another run of the same source may have got there first. Its build is as good.
    await move(temporary, outDir, () => stat(log()).then(() => true, () => false));
    await removeOldBuilds(buildRoot, owner, basename(outDir));
    return { command: command(), warnings: output };
  } finally {
    await discard(temporary);
  }
}

/** Keeps one build per solution, and clears what interrupted builds left behind. */
async function removeOldBuilds(buildRoot: string, owner: string, current: string) {
  const day = 24 * 3600_000;
  for (const name of await readdir(buildRoot)) {
    const folder = join(buildRoot, name);
    const age = Date.now() - ((await stat(folder).catch(() => undefined))?.mtimeMs ?? Date.now());
    const replaced = name.startsWith(`${owner}-`) && name !== current;
    const abandoned = !/^[0-9a-f]{16}-/.test(name) && age > day;
    if (replaced || abandoned || age > 30 * day) await discard(folder);
  }
}

/** Codeforces gives solutions 256 MB of stack. Most systems give 8, too little for deep recursion. */
const BIG_STACK = 'ulimit -s 262144 2>/dev/null || ulimit -s "$(ulimit -H -s)" 2>/dev/null';
/**
 * A solution that crashes is no news to the desktop. Linux hands a crash to a crash reporter whatever
 * the limit on core dumps is, except when that is 1 byte, which `ulimit` cannot set.
 */
const NO_CORE_DUMP = 'prlimit --core=1 --pid $$ 2>/dev/null || ulimit -c 0';

const withLimits = (command: string[]) => (windows ? command : ['/bin/sh', '-c', `${NO_CORE_DUMP}; ${BIG_STACK}; exec "$@"`, 'sh', ...command]);

/** The shell that starts a program reports a missing one with this exit code. On Windows, it is what stands in for Python that does. */
async function orMissing(command: string[], running: Promise<Finished>): Promise<Finished> {
  const result = await running;
  if (result.code === (windows ? 9009 : 127) && !(await isInstalled(command[0]))) throw notInstalled(command[0]);
  return result;
}

/** Runs a program the way solutions run. */
export const execute = (command: string[], options: ExecOptions) => orMissing(command, exec(withLimits(command), options));

/** The same for a program that gets its input piece by piece, from what `onStart` connects it to. */
export const converse = (command: string[], options: Omit<ExecOptions, 'input'>, onStart: (child: ChildProcess) => void) =>
  orMissing(command, run(withLimits(command), options, 'pipe', onStart));

/** How Windows says that a program died. */
const DEATHS: Record<number, string> = {
  0xc0000005: 'access violation',
  0xc0000094: 'division by zero',
  0xc00000fd: 'stack overflow',
  0xc0000135: 'a DLL was not found',
  0xc0000139: 'a DLL does not fit',
  0xc0000409: 'aborted',
};

/** Why a program did not end well, in few words. */
export const exitOf = ({ code, signal }: Pick<Finished, 'code' | 'signal'>): string => signal ?? DEATHS[code ?? 0] ?? `exit code ${code}`;

/** Slow solutions may run past the limit: "1.3 s of 1 s" says more than "too slow". */
export const killAfter = (timeLimitMs: number) => timeLimitMs * 2 + 500;

export async function runTest(
  command: string[],
  test: Pick<TestCase, 'input' | 'expected'>,
  cwd: string,
  timeLimitMs: number,
  signal?: AbortSignal,
  real?: number,
  check?: (output: string) => Promise<Partial<TestResult> & Pick<TestResult, 'outcome'>>,
): Promise<TestResult> {
  const result = await execute(command, { cwd, input: test.input, timeoutMs: killAfter(timeLimitMs), signal });
  const base = { ms: result.ms, stdout: result.stdout, stderr: result.stderr };
  if (result.ended === 'aborted') return { ...base, outcome: 'stopped' };
  if (result.ended === 'overflow') return { ...base, outcome: 'too-much-output' };
  if (result.ended === 'timeout') return { ...base, outcome: 'timeout' };
  if (result.code !== 0) {
    return { ...base, outcome: 'crashed', exit: exitOf(result) };
  }
  if (result.ms > timeLimitMs) return { ...base, outcome: 'timeout' };
  if (check) return { ...base, ...(await check(result.stdout)) };
  if (!test.expected.trim()) return { ...base, outcome: 'finished' };
  return { ...base, real, outcome: sameOutput(test.expected, result.stdout, real) ? 'passed' : 'wrong' };
}

export async function runAll<T extends TestCase>(tests: T[], each: (test: T) => Promise<void>): Promise<void> {
  const queue = [...tests];
  const worker = async () => {
    for (let test = queue.shift(); test; test = queue.shift()) await each(test);
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
}
