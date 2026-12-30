import { readFile, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, join, resolve } from 'node:path';
import type { Merged } from './includes';

/*
 * Puts the user's own Python modules into the one file Codeforces takes. Their text
 * travels along unchanged and Python's import system hands it out, so that
 * `import`, `from … import`, `as` and modules that import each other all work as before.
 */

/** Comments, strings of both kinds, continued lines, and the rest one by one. */
const TOKEN = /(#[^\n]*)|('''|""")(?:\\[^]|[^\\])*?\2|('(?:\\(?:\r\n|[^])|[^'\\\n])*'?|"(?:\\(?:\r\n|[^])|[^"\\\n])*"?)|(\\\r?\n)|[\p{L}\p{N}_]+|[^]/uy;

interface Line {
  /** Where it begins in the source. */
  start: number;
  indent: number;
  /** Without comments and line breaks, and with every string emptied. */
  code: string;
}

/** The lines as Python sees them: one inside brackets or with a backslash goes on. */
export function logicalLines(source: string): Line[] {
  const lines: Line[] = [];
  let depth = 0;
  let start = 0;
  let code = '';
  const end = (next: number) => {
    lines.push({ start, indent: /^[ \t\f]*/.exec(code)![0].replaceAll('\t', '        ').length, code: code.trim() });
    start = next;
    code = '';
  };
  TOKEN.lastIndex = 0;
  for (let match = TOKEN.exec(source); match; match = TOKEN.exec(source)) {
    const [token, comment, long, short, continued] = match;
    if (comment) continue;
    if (long || short) code += '""';
    else if (token === '\n' && !depth) end(TOKEN.lastIndex);
    else if (token === '\n' || continued) code += ' ';
    else {
      if ('([{'.includes(token)) depth++;
      else if (')]}'.includes(token)) depth = Math.max(0, depth - 1);
      code += token;
    }
  }
  if (code) end(source.length);
  return lines.filter(line => line.code);
}

interface Import {
  /** `..a.b` has two leading dots. */
  module: string;
  /** What is taken from it. These may be modules too. */
  names: string[];
}

const unnamed = (list: string) => list.split(',').map(item => item.trim().split(/\s+as\s+/)[0]);

/** The imports of a file, except those whose failure it deals with itself. */
export function importsOf(source: string): Import[] {
  const lines = logicalLines(source);
  const found: Import[] = [];
  lines.forEach((line, i) => {
    const matches = [...line.code.matchAll(/(?:^|[;:])\s*(?:from\s*(\.*)\s*([\p{L}\p{N}_.]*)\s*import\b([^;]*)|import\s+([^;]+))/gu)];
    if (!matches.length || copes(lines, i)) return;
    for (const [, dots, from, names, modules] of matches) {
      if (modules) found.push(...unnamed(modules).map(module => ({ module, names: [] })));
      else found.push({ module: dots + from, names: unnamed(names.replace(/[()]/g, '')).filter(Boolean) });
    }
  });
  return found;
}

/** Whether the line is in a `try` that catches a missing module. */
function copes(lines: Line[], at: number): boolean {
  let { indent } = lines[at];
  for (let i = at; i >= 0; i--) {
    const outer = lines[i];
    if (i !== at && outer.indent >= indent) continue;
    indent = Math.min(indent, outer.indent);
    if (!/^try\s*:/.test(outer.code)) continue;
    const handler = lines.slice(at + 1).find(line => line.indent <= outer.indent);
    if (handler && /^except\s*(:|.*\b(ImportError|ModuleNotFoundError|Exception|BaseException)\b)/.test(handler.code)) return true;
  }
  return false;
}

interface Module {
  /** Where it is, unless it is a plain folder. */
  path?: string;
  source: string;
  package: boolean;
}

class Modules {
  readonly found = new Map<string, Module>();

  constructor(private readonly roots: string[]) {}

  /** Finds a module and the packages it is in. */
  private async find(name: string): Promise<(Module & { name: string })[] | undefined> {
    const chain: (Module & { name: string })[] = [];
    let folders = this.roots;
    let real = false;
    const parts = name.split('.');
    for (const [i, part] of parts.entries()) {
      const full = parts.slice(0, i + 1).join('.');
      const candidates = folders.flatMap(folder => [
        { path: join(folder, part, '__init__.py'), inside: join(folder, part) },
        { path: join(folder, `${part}.py`), inside: undefined },
      ]);
      let module: Module | undefined;
      let next: string[] = [];
      for (const { path, inside } of candidates) {
        const source = await readFile(path, 'utf8').catch(() => undefined);
        if (source === undefined) continue;
        module = { path, source: source.replace(/^\uFEFF/, ''), package: inside !== undefined };
        next = inside ? [inside] : [];
        break;
      }
      real = module !== undefined;
      if (!module) {
        // A plain folder is a package as well, if there is a module in it.
        for (const folder of folders) {
          if (await stat(join(folder, part)).then(info => info.isDirectory(), () => false)) next.push(join(folder, part));
        }
        if (!next.length) return undefined;
        module = { source: '', package: true };
      }
      chain.push({ name: full, ...module });
      folders = next;
    }
    return real ? chain : undefined;
  }

  private async add(name: string): Promise<void> {
    if (this.found.has(name)) return;
    for (const { name: full, ...module } of (await this.find(name)) ?? []) {
      if (this.found.has(full)) continue;
      this.found.set(full, module);
      await this.follow(module.source, module.package ? full : full.split('.').slice(0, -1).join('.'));
    }
  }

  /** Adds everything a file imports. `home` is the package it is in. */
  async follow(source: string, home: string): Promise<void> {
    for (const { module, names } of importsOf(source)) {
      const [, dots, rest] = /^(\.*)(.*)$/.exec(module)!;
      let base = rest;
      if (dots) {
        if (!home) continue;
        const parts = home.split('.');
        base = [...parts.slice(0, parts.length - dots.length + 1), rest].filter(Boolean).join('.');
      }
      if (!base) continue;
      await this.add(base);
      for (const name of names) if (name !== '*') await this.add(`${base}.${name}`);
    }
  }
}

/** Readable if at all possible, because people read submissions. */
function literal(text: string): string {
  if (!text.includes("'''")) return `r'''${text}'''`;
  if (!text.includes('"""')) return `r"""${text}"""`;
  return `'''${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'''`;
}

const loader = (modules: Map<string, Module>) => `import sys as _sys


class _Modules:
    sources = {
${[...modules].map(([name, module]) => `        '${name}': (${module.package ? 'True' : 'False'}, ${literal(module.source.replace(/\r?\n?$/, '\n'))}),`).join('\n')}
    }

    def find_spec(self, name, path=None, target=None):
        if name in self.sources:
            from importlib.machinery import ModuleSpec
            return ModuleSpec(name, self, is_package=self.sources[name][0])

    def create_module(self, spec):
        return None

    def exec_module(self, module):
        name = module.__name__
        module.__file__ = __file__
        exec(compile(self.sources[name][1], name + '.py', 'exec', dont_inherit=True), module.__dict__)


# Behind the modules that are part of Python itself, ahead of the folders.
_sys.meta_path.insert(2, _Modules())

`;

/** Where code may go: after the docstring and what must stay at the top. */
function firstStatement(source: string): number {
  const lines = logicalLines(source);
  let i = 0;
  if (/^[a-z]*""$/i.test(lines[0]?.code ?? '')) i++;
  while (/^from\s+__future__\s+import\b/.test(lines[i]?.code ?? '')) i++;
  return lines[i]?.start ?? source.length;
}

async function findModules(file: string, source: string, env: NodeJS.ProcessEnv): Promise<Map<string, Module>> {
  const shared = (env.PYTHONPATH ?? '').split(delimiter).filter(path => path && !/[\\/](site|dist)-packages\b/.test(path));
  const added = [...source.matchAll(/^[^#\n]*\bsys\.path\.(?:append\(|insert\(\s*\d+\s*,)\s*r?(['"])(.+?)\1\s*\)/gm)].map(match => match[2]);
  // A path that is worked out, from `__file__` for instance, nearly always leads to a folder above.
  const worked = [...source.matchAll(/^[^#\n]*\bsys\.path\s*(?:\.(?:append|insert|extend)\b|\+?=)/gm)].length > added.length;
  if (worked) added.push('..', join('..', '..'));
  const modules = new Modules([dirname(file), ...[...shared, ...added].map(path => resolve(dirname(file), path))]);
  await modules.follow(source, '');
  return modules.found;
}

/** The files of the user's own modules that a solution loads. */
export const modulesOf = async (file: string, env: NodeJS.ProcessEnv = process.env): Promise<string[]> =>
  [...(await findModules(file, await readFile(file, 'utf8'), env)).values()].flatMap(({ path }) => path ?? []);

export async function mergeModules(file: string, env: NodeJS.ProcessEnv = process.env): Promise<Merged> {
  const source = await readFile(file, 'utf8');
  const modules = await findModules(file, source, env);
  if (!modules.size) return { source, code: source };
  // A byte order mark may only stand at the very beginning, and is not needed there.
  const text = source.replace(/^\uFEFF/, '');
  const at = firstStatement(text);
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const head = loader(modules).replace(/\r?\n/g, newline);
  return { source, code: text.slice(0, at) + head + text.slice(at) };
}

/** Checks the grammar, which is all there is to compile. */
export const SYNTAX_CHECK = `import sys
path = sys.argv[1]
try:
    compile(open(path, encoding='utf-8-sig').read(), path, 'exec', dont_inherit=True)
except SyntaxError as error:
    sys.exit('line %s: %s' % (error.lineno, error.msg))
`;

export const isPython = (file: string) => /\.py$/i.test(basename(file));
