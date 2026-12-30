import { basename, dirname, join } from 'node:path';
import { isC } from './bundle';
import { type Language, isInstalled } from './languages';

/*
 * How each debugger is told to run a solution on one test. They all differ in how
 * they take the input: some have a setting for it, the others get a small helper
 * from `media/debug` that puts the file in place and then starts the solution.
 */

/** Settings for a debug session, as they would be in a launch.json. */
export type DebugSettings = Record<string, unknown> & { type: string };

export interface Target {
  file: string;
  /** What `run` and `compile` came to. For a compiled language, `out` is the program. */
  command: string[];
  out: string;
  outDir: string;
  mainClass: string;
  /** The file with the input. */
  input: string;
  /** The folder of the helpers. */
  helpers: string;
  /** Nothing else would stop it, so stop where the solution begins. */
  pause: boolean;
}

export interface Debugger {
  /** The extension it comes with, and what that is called in the Extensions view. */
  extension: string;
  name: string;
  /** A program it needs besides. */
  tool?: string;
  settings(target: Target): DebugSettings;
}

const mac = process.platform === 'darwin';
const inputVariable = (input: string) => ({ CODEFORCES_INPUT: input });

/** The arguments that `run` has before the file, such as `-O` in `python3 -O a.py`. */
const before = ({ command, file }: Target) => command.slice(1, Math.max(1, command.indexOf(file)));

const python: Debugger = {
  extension: 'ms-python.debugpy',
  name: 'Python Debugger',
  settings: target => ({
    type: 'debugpy',
    program: join(target.helpers, 'stdin.py'),
    args: [target.file],
    env: inputVariable(target.input),
    // Something like `uv run` is not an interpreter. The extension knows of one in that case.
    ...(/^(python|pypy)[\d.]*(\.exe)?$/i.test(basename(target.command[0])) && { python: target.command[0], pythonArgs: before(target) }),
    rules: [{ path: join(target.helpers, '**'), include: false }],
    console: 'internalConsole',
    stopOnEntry: target.pause,
  }),
};

const node: Debugger = {
  extension: 'ms-vscode.js-debug',
  name: 'JavaScript Debugger',
  settings: target => ({
    type: 'node',
    program: target.file,
    runtimeExecutable: target.command[0],
    runtimeArgs: [...before(target), '--require', join(target.helpers, 'stdin.cjs')],
    env: inputVariable(target.input),
    console: 'internalConsole',
    outputCapture: 'std',
    skipFiles: ['<node_internals>/**', join(target.helpers, '**')],
    stopOnEntry: target.pause,
  }),
};

const cpptools: Debugger = {
  extension: 'ms-vscode.cpptools',
  name: 'C/C++',
  tool: mac ? undefined : 'gdb',
  settings: target => ({
    type: 'cppdbg',
    program: target.out,
    MIMode: mac ? 'lldb' : 'gdb',
    args: mac ? [] : ['<', target.input],
    setupCommands: mac
      ? [{ text: `settings set target.input-path "${target.input}"` }]
      : [{ text: '-enable-pretty-printing', ignoreFailures: true }],
    stopAtEntry: target.pause,
  }),
};

const codelldb: Debugger = {
  extension: 'vadimcn.vscode-lldb',
  name: 'CodeLLDB',
  settings: target => ({
    type: 'lldb',
    program: target.out,
    stdio: [target.input, null, null],
    terminal: 'console',
  }),
};

const go: Debugger = {
  extension: 'golang.go',
  name: 'Go',
  settings: target => ({ type: 'go', mode: 'exec', program: target.out, stdinFrom: target.input }),
};

const java: Debugger = {
  extension: 'vscjava.vscode-java-debug',
  name: 'Debugger for Java',
  settings: target => ({
    type: 'java',
    mainClass: 'CodeforcesInput',
    args: [target.mainClass],
    classPaths: [target.outDir],
    sourcePaths: [dirname(target.file)],
    vmArgs: target.command.filter(arg => arg.startsWith('-X')),
    env: inputVariable(target.input),
    console: 'internalConsole',
  }),
};

/** The debuggers that can take a language, best first. */
export function debuggersFor(file: string): Debugger[] {
  if (isC(file)) return mac ? [codelldb, cpptools] : [cpptools, codelldb];
  if (/\.rs$/i.test(file)) return [codelldb, cpptools];
  if (/\.py$/i.test(file)) return [python];
  if (/\.[cm]?js$/i.test(file)) return [node];
  if (/\.go$/i.test(file)) return [go];
  if (/\.java$/i.test(file)) return [java];
  return [];
}

export const canDebug = (file: string, language: Language) => Boolean(language.debug) || debuggersFor(file).length > 0;

/** The first debugger that is there with everything it needs. */
export async function pickDebugger(file: string, hasExtension: (id: string) => boolean): Promise<Debugger | undefined> {
  const present = debuggersFor(file).filter(({ extension }) => hasExtension(extension));
  for (const one of present) if (!one.tool || (await isInstalled(one.tool))) return one;
  if (present.length) throw new Error(`The debugger needs ${present[0].tool}, which is not installed or not on your PATH.`);
  return undefined;
}

/** The compile command for a program that a debugger can follow line by line. */
export function debugCompile(file: string, compile: string[], helpers: string, source: string): string[] {
  if (isC(file)) return [...compile.filter(arg => !/^-(O.*|s|flto.*)$/.test(arg)), '-g', '-O0'];
  if (/\.rs$/i.test(file)) {
    const joined = compile.flatMap((arg, i) => (compile[i - 1] === '-C' ? [] : arg === '-C' ? [`-C${compile[i + 1]}`] : [arg]));
    return [...joined.filter(arg => !/^-(O|C(opt-level|strip|lto|debuginfo).*)$/.test(arg)), '-g'];
  }
  if (/\.go$/i.test(file)) return compile.flatMap(arg => (arg === 'build' ? [arg, '-gcflags=all=-N -l'] : [arg]));
  if (/\.java$/i.test(file)) {
    // Compiled from the file itself, if it may be, so that the debugger finds your source and not a copy.
    const own = compile.map(arg => (arg === '${classFile}' && !/\bpublic\s+(\w+\s+)*(class|record|enum|interface)\b/.test(source) ? '${file}' : arg));
    return [own[0], '-g', ...own.slice(1), join(helpers, 'CodeforcesInput.java')];
  }
  return compile;
}

/** The user's own settings on top of ours, or instead of them for another debugger. */
export function withOverride(ours: DebugSettings | undefined, language: Language, target: Target): DebugSettings {
  const fill = (value: unknown): unknown => {
    if (typeof value === 'string') {
      const { file, out, outDir, input } = target;
      return value.replaceAll('${file}', file).replaceAll('${outDir}', outDir).replaceAll('${out}', out).replaceAll('${input}', input);
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, fill(inner)]));
    return value;
  };
  const theirs = fill(language.debug ?? {}) as Partial<DebugSettings>;
  if (ours && (!theirs.type || theirs.type === ours.type)) return { ...ours, ...theirs };
  return theirs as DebugSettings;
}
