import { accessSync, constants, readlinkSync } from 'node:fs';
import { access } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';

export interface Language {
  name: string;
  extension: string;
  /** Argument list. Leave out for interpreted languages. */
  compile?: string[];
  run: string[];
  /** Regular expressions tried in order against the language menu on Codeforces. */
  submitAs: string[];
  /** Settings for the debugger, as in a launch.json. */
  debug?: Record<string, unknown>;
  template: string;
}

const windows = process.platform === 'win32';
const mac = process.platform === 'darwin';

/** Codeforces gives solutions 256 MB of stack. Windows and macOS want that in the program. See `withLimits` for the rest. */
const bigStack = windows ? ['-Wl,--stack,268435456'] : mac ? ['-Wl,-stack_size,0x10000000'] : [];
/** What macOS calls g++ is Clang. It has no `bits/stdc++.h`, and older ones know C++23 by its first name only. */
const cppFlags = mac ? ['-std=c++2b', '-idirafter', join(__dirname, '..', 'media', 'include')] : ['-std=c++23'];

/** Every place where a program may be that is started by its name alone. */
function placesOf(program: string): string[] {
  const endings = windows ? ['.exe', '.cmd', '.bat', ''] : [''];
  const folders = isAbsolute(program) ? [''] : (process.env.PATH ?? '').split(delimiter);
  return folders.flatMap(folder => endings.map(ending => join(folder, program + ending)));
}

/** Windows comes with a `python` that only opens the Microsoft Store. */
function isPlaceholder(path: string): boolean {
  if (!windows || !/python3?\.exe$/i.test(path)) return false;
  try {
    return /PythonRedirector/i.test(readlinkSync(path));
  } catch {
    return false;
  }
}

/** Where a program is that can be started by its name alone. */
export const findProgram = (program: string): string | undefined =>
  placesOf(program).find(path => {
    try {
      accessSync(path, constants.X_OK);
      return !isPlaceholder(path);
    } catch {
      return false;
    }
  });

// On Windows, the installer always adds `py`, but `python` only if asked to.
const python = windows ? (['python', 'py'].find(findProgram) ?? 'python') : 'python3';

export const builtinLanguages: Record<string, Language> = {
  cpp: {
    name: 'C++',
    extension: '.cpp',
    compile: ['g++', ...cppFlags, '-O2', '-Wall', '-Wextra', '-DLOCAL', ...bigStack, '-o', '${out}', '${file}'],
    run: ['${out}'],
    // The menu says "G++", other pages say "C++". "Clang++ Diagnostics" is neither.
    submitAs: ['\\b[CG]\\+\\+23', '\\b[CG]\\+\\+20', '\\b[CG]\\+\\+17'],
    template: `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    \${cursor}
}
`,
  },
  c: {
    name: 'C',
    extension: '.c',
    compile: ['gcc', '-std=c11', '-O2', '-Wall', '-Wextra', '-DLOCAL', ...bigStack, '-o', '${out}', '${file}', '-lm'],
    run: ['${out}'],
    submitAs: ['GNU C11', 'GNU GCC C'],
    template: `#include <stdio.h>

int main(void) {
    \${cursor}
    return 0;
}
`,
  },
  python: {
    name: 'Python',
    extension: '.py',
    run: [python, '${file}'],
    submitAs: ['PyPy 3.*64', 'PyPy 3', 'Python 3'],
    template: `def main():
    \${cursor}pass


main()
`,
  },
  rust: {
    name: 'Rust',
    extension: '.rs',
    // Named, because it would refuse the name of a file such as C.gen.rs.
    compile: ['rustc', '--crate-name', 'main', '--edition', '2021', '-O', '-o', '${out}', '${file}'],
    run: ['${out}'],
    submitAs: ['Rust.*2021', 'Rust'],
    template: `use std::io::{self, Read};

fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    let mut tokens = input.split_ascii_whitespace();
    \${cursor}
}
`,
  },
  java: {
    name: 'Java',
    extension: '.java',
    compile: ['javac', '-d', '${outDir}', '${classFile}'],
    run: ['java', '-Xss256m', '-cp', '${outDir}', '${mainClass}'],
    submitAs: ['Java 21', 'Java 17', 'Java'],
    template: `import java.util.*;
import java.io.*;

class Main {
    public static void main(String[] args) throws IOException {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        \${cursor}
    }
}
`,
  },
  kotlin: {
    name: 'Kotlin',
    extension: '.kt',
    compile: ['kotlinc', '${file}', '-include-runtime', '-d', '${outDir}/main.jar'],
    run: ['java', '-Xss256m', '-jar', '${outDir}/main.jar'],
    submitAs: ['Kotlin 2', 'Kotlin'],
    template: `fun main() {
    \${cursor}
}
`,
  },
  javascript: {
    name: 'JavaScript',
    extension: '.js',
    run: ['node', '${file}'],
    submitAs: ['Node\\.js'],
    template: `const lines = require('fs').readFileSync(0, 'utf8').split('\\n');

\${cursor}
`,
  },
  go: {
    name: 'Go',
    extension: '.go',
    compile: ['go', 'build', '-o', '${out}', '${file}'],
    run: ['${out}'],
    submitAs: ['^Go '],
    template: `package main

import (
	"bufio"
	"fmt"
	"os"
)

func main() {
	in := bufio.NewReader(os.Stdin)
	var n int
	fmt.Fscan(in, &n)
	\${cursor}
}
`,
  },
};

const isText = (value: unknown) => typeof value === 'string';
const isList = (value: unknown) => Array.isArray(value) && value.every(isText);
const FIELDS: Record<keyof Language, (value: unknown) => boolean> = {
  name: isText,
  extension: value => typeof value === 'string' && /[^.\s]/.test(value),
  compile: isList,
  run: isList,
  submitAs: isList,
  debug: value => typeof value === 'object',
  template: isText,
};

/** Built-in languages with the user's overrides laid on top. What is not of the right type is left out. */
export function resolveLanguages(overrides: Record<string, Partial<Language>>): Record<string, Language> {
  const result: Record<string, Language> = { ...builtinLanguages };
  for (const [key, override] of Object.entries(overrides)) {
    const base = result[key] ?? { name: key, extension: `.${key}`, run: [], submitAs: [], template: '${cursor}' };
    const usable = Object.entries(override ?? {}).filter(([field, value]) => FIELDS[field as keyof Language]?.(value));
    const language = { ...base, ...Object.fromEntries(usable) };
    result[key] = { ...language, extension: `.${language.extension.trim().replace(/^\.+/, '')}` };
  }
  return result;
}

/** The program a language needs before anything else can happen. */
export const toolOf = (language: Language): string | undefined => (language.compile?.length ? language.compile : language.run)[0];

/** Whether a program can be started by its name alone. */
export async function isInstalled(program: string): Promise<boolean> {
  const found = await Promise.all(placesOf(program).map(path => access(path, constants.X_OK).then(() => !isPlaceholder(path), () => false)));
  return found.includes(true);
}

/** Two languages may share an extension, such as two versions of C++. The preferred one wins. */
export const languageForFile = (languages: Record<string, Language>, file: string, preferred = '') =>
  [...Object.values(languages), ...(languages[preferred] ? [languages[preferred]] : [])].findLast(language =>
    file.endsWith(language.extension),
  );

/** The text of a new file, and where the cursor goes in it, or -1. */
export function fillTemplate(template: string): { text: string; cursor: number } {
  // Some editors on Windows begin every file with this mark. VS Code does not count it.
  const clean = template.replace(/^\ufeff/, '');
  return { text: clean.replaceAll('${cursor}', ''), cursor: clean.indexOf('${cursor}') };
}
