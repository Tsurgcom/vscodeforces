import type { Bound, Shape, Step, Variable } from './shape';

/**
 * Writes the first version of a generator: for the input of the problem if its shape is known,
 * and otherwise an example. The first tests are the smallest, because those are the easiest to read.
 */

const NUMBERS = 10;
const COUNT = 8;
const TESTS = 3;

/** What a line of code needs from each language. Values are numbers or code. */
interface Writer {
  /** Code before and after the test itself, `body` being the marker for it. */
  frame: string;
  indent: string;
  choose(name: string, low: Bound, high: Bound): string;
  /** The smaller one of the seed plus something and a number. */
  growing(plus: number, most: number): string;
  line(names: string[]): string;
  array(count: string, low: Bound, high: Bound, i: string): string[];
  text(length: string, letters: string, i: string): string[];
  /** Opens a loop. */
  loop(count: string, i: string): string;
  end?: string;
}

const seed = (plus: number, seed = 'seed') => (plus ? `${seed} + ${plus}` : seed);

const WRITERS: Record<string, Writer> = {
  '.py': {
    frame: `import random
import sys

seed = int(sys.argv[1]) if len(sys.argv) > 1 else random.randint(1, 1000000)
random.seed(seed)

body
`,
    indent: '    ',
    choose: (name, low, high) => `${name} = random.randint(${low}, ${high})`,
    growing: (plus, most) => `min(${seed(plus)}, ${most})`,
    line: names => `print(${names.join(', ')})`,
    array: (count, low, high) => [`print(*[random.randint(${low}, ${high}) for _ in range(${count})])`],
    text: (length, letters) => [`print("".join(random.choice("${letters}") for _ in range(${length})))`],
    loop: count => `for _ in range(${count}):`,
  },
  '.cpp': {
    frame: `#include <bits/stdc++.h>
using namespace std;

int main(int argc, char** argv) {
    int seed = argc > 1 ? atoi(argv[1]) : random_device{}() % 1000000 + 1;
    mt19937 rng(seed);
    auto random = [&](int from, int to) { return uniform_int_distribution<int>(from, to)(rng); };

    body
}
`,
    indent: '    ',
    choose: (name, low, high) => `int ${name} = random(${low}, ${high});`,
    growing: (plus, most) => `min(${seed(plus)}, ${most})`,
    line: names => `cout << ${names.join(` << ' ' << `)} << '\\n';`,
    array: (count, low, high, i) => [`for (int ${i} = 0; ${i} < ${count}; ${i}++) cout << random(${low}, ${high}) << ' ';`, `cout << '\\n';`],
    text: (length, letters, i) => [`for (int ${i} = 0; ${i} < ${length}; ${i}++) cout << "${letters}"[random(0, ${letters.length - 1})];`, `cout << '\\n';`],
    loop: (count, i) => `for (int ${i} = 0; ${i} < ${count}; ${i}++) {`,
    end: '}',
  },
  '.c': {
    frame: `#include <stdio.h>
#include <stdlib.h>
#include <time.h>

int between(int from, int to) {
    return from + rand() % (to - from + 1);
}

int main(int argc, char** argv) {
    int seed = argc > 1 ? atoi(argv[1]) : time(NULL) % 1000000 + 1;
    srand(seed);

    body
    return 0;
}
`,
    indent: '    ',
    choose: (name, low, high) => `int ${name} = between(${low}, ${high});`,
    growing: (plus, most) => `${seed(plus)} < ${most} ? ${seed(plus)} : ${most}`,
    line: names => `printf("${names.map(() => '%d').join(' ')}\\n", ${names.join(', ')});`,
    array: (count, low, high, i) => [`for (int ${i} = 0; ${i} < ${count}; ${i}++) printf("%d ", between(${low}, ${high}));`, `printf("\\n");`],
    text: (length, letters, i) => [`for (int ${i} = 0; ${i} < ${length}; ${i}++) putchar("${letters}"[between(0, ${letters.length - 1})]);`, `printf("\\n");`],
    loop: (count, i) => `for (int ${i} = 0; ${i} < ${count}; ${i}++) {`,
    end: '}',
  },
  '.java': {
    frame: `import java.util.*;

class Main {
    static Random random = new Random();

    static int between(int from, int to) {
        return from + random.nextInt(to - from + 1);
    }

    public static void main(String[] args) {
        int seed = args.length > 0 ? Integer.parseInt(args[0]) : between(1, 1000000);
        random.setSeed(seed * 1000003L);

        body
    }
}
`,
    indent: '    ',
    choose: (name, low, high) => `int ${name} = between(${low}, ${high});`,
    growing: (plus, most) => `Math.min(${seed(plus)}, ${most})`,
    line: names => `System.out.println(${names.join(' + " " + ')});`,
    array: (count, low, high, i) => [`for (int ${i} = 0; ${i} < ${count}; ${i}++) System.out.print(between(${low}, ${high}) + " ");`, 'System.out.println();'],
    text: (length, letters, i) => [`for (int ${i} = 0; ${i} < ${length}; ${i}++) System.out.print("${letters}".charAt(between(0, ${letters.length - 1})));`, 'System.out.println();'],
    loop: (count, i) => `for (int ${i} = 0; ${i} < ${count}; ${i}++) {`,
    end: '}',
  },
  '.kt': {
    frame: `import kotlin.random.Random

fun main(args: Array<String>) {
    val seed = if (args.isNotEmpty()) args[0].toInt() else Random.nextInt(1, 1000001)
    val random = Random(seed)
    fun between(from: Int, to: Int) = random.nextInt(from, to + 1)

    body
}
`,
    indent: '    ',
    choose: (name, low, high) => `val ${name} = between(${low}, ${high})`,
    growing: (plus, most) => `minOf(${seed(plus)}, ${most})`,
    line: names => (names.length > 1 ? `println("${names.map(name => `$${name}`).join(' ')}")` : `println(${names[0]})`),
    array: (count, low, high) => [`println(List(${count}) { between(${low}, ${high}) }.joinToString(" "))`],
    text: (length, letters) => [`println(List(${length}) { "${letters}"[between(0, ${letters.length - 1})] }.joinToString(""))`],
    loop: count => `repeat(${count}) {`,
    end: '}',
  },
  '.rs': {
    frame: `use std::time::{SystemTime, UNIX_EPOCH};

fn main() {
    let seed: i64 = match std::env::args().nth(1) {
        Some(seed) => seed.parse().unwrap(),
        None => SystemTime::now().duration_since(UNIX_EPOCH).unwrap().subsec_micros() as i64 + 1,
    };
    let mut state = (seed as u64).wrapping_mul(0x9E3779B97F4A7C15);
    let mut random = |from: i64, to: i64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        from + (state % (to - from + 1) as u64) as i64
    };

    body
}
`,
    indent: '    ',
    choose: (name, low, high) => `let ${name} = random(${low}, ${high});`,
    growing: (plus, most) => (plus ? `(${seed(plus)}).min(${most})` : `seed.min(${most})`),
    line: names => `println!("${names.map(() => '{}').join(' ')}", ${names.join(', ')});`,
    array: (count, low, high) => [`for _ in 0..${count} {`, `    print!("{} ", random(${low}, ${high}));`, '}', 'println!();'],
    text: (length, letters) => [`for _ in 0..${length} {`, `    print!("{}", b"${letters}"[random(0, ${letters.length - 1}) as usize] as char);`, '}', 'println!();'],
    loop: count => `for _ in 0..${count} {`,
    end: '}',
  },
  '.js': {
    frame: `const seed = Number(process.argv[2] ?? Math.floor(Math.random() * 1000000) + 1);
let state = seed;
const random = (from, to) => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return from + (((t ^ (t >>> 14)) >>> 0) % (to - from + 1));
};

body
`,
    indent: '  ',
    choose: (name, low, high) => `const ${name} = random(${low}, ${high});`,
    growing: (plus, most) => `Math.min(${seed(plus)}, ${most})`,
    line: names => `console.log(${names.join(', ')});`,
    array: (count, low, high) => [`console.log(Array.from({ length: ${count} }, () => random(${low}, ${high})).join(' '));`],
    text: (length, letters) => [`console.log(Array.from({ length: ${length} }, () => '${letters}'[random(0, ${letters.length - 1})]).join(''));`],
    loop: (count, i) => `for (let ${i} = 0; ${i} < ${count}; ${i}++) {`,
    end: '}',
  },
  '.go': {
    frame: `package main

import (
	"fmt"
	"math/rand"
	"os"
	"strconv"
)

func main() {
	seed := rand.Intn(1000000) + 1
	if len(os.Args) > 1 {
		seed, _ = strconv.Atoi(os.Args[1])
	}
	rng := rand.New(rand.NewSource(int64(seed)))
	random := func(from, to int) int { return from + rng.Intn(to-from+1) }

	body
}
`,
    indent: '\t',
    choose: (name, low, high) => `${name} := random(${low}, ${high})`,
    growing: (plus, most) => `min(${plus ? `seed+${plus}` : 'seed'}, ${most})`,
    line: names => `fmt.Println(${names.join(', ')})`,
    array: (count, low, high, i) => [`for ${i} := 0; ${i} < ${count}; ${i}++ {`, `	fmt.Print(random(${low}, ${high}), " ")`, '}', 'fmt.Println()'],
    text: (length, letters, i) => [`for ${i} := 0; ${i} < ${length}; ${i}++ {`, `	fmt.Print(string("${letters}"[random(0, ${letters.length - 1})]))`, '}', 'fmt.Println()'],
    loop: (count, i) => `for ${i} := 0; ${i} < ${count}; ${i}++ {`,
    end: '}',
  },
};

const n = { name: 'n', low: 1, high: 100 };
const EXAMPLE: Step[] = [{ kind: 'line', variables: [n] }, { kind: 'array', name: 'a', count: 'n', low: 1, high: NUMBERS }];

/** The code for one test. */
function body(steps: Step[], writer: Writer): string[] {
  const counts = new Set<string>();
  const tests = new Set<string>();
  const look = (list: Step[]) => {
    for (const step of list) {
      if (step.kind === 'array') counts.add(step.count);
      if (step.kind === 'text' && typeof step.high === 'string') counts.add(step.high);
      if (step.kind !== 'repeat') continue;
      (step.tests ? tests : counts).add(step.count);
      look(step.steps);
    }
  };
  look(steps);

  const small = ({ low, high }: Variable): [Bound, Bound] => {
    if (typeof high === 'string') return [low, high];
    const from = Math.max(low, Math.min(high, -NUMBERS));
    return [from, Math.min(high, Math.max(NUMBERS, from + NUMBERS - 1))];
  };
  /** Grows with the seed from the smallest possible number on. */
  const growing = ({ low, high }: Variable, most: number): Bound => {
    if (typeof high === 'string') return high;
    const top = Math.min(high, Math.max(most, low + 2));
    return top <= low ? low : writer.growing(low - 1, top);
  };
  const choose = (variable: Variable) => {
    const { name, low } = variable;
    if (tests.has(name) || counts.has(name)) return writer.choose(name, low, growing(variable, tests.has(name) ? TESTS : COUNT));
    return writer.choose(name, ...small(variable));
  };
  let texts = 0;
  const write = (list: Step[], depth: number): string[] => {
    const i = 'ij'[depth];
    return list.flatMap((step): string[] => {
      if (step.kind === 'repeat') {
        return [writer.loop(step.count, i), ...write(step.steps, depth + 1).map(line => writer.indent + line), ...(writer.end ? [writer.end] : [])];
      }
      if (step.kind === 'line') {
        // Whatever limits another number has to be there first.
        const left = [...step.variables];
        const ordered: Variable[] = [];
        while (left.length) {
          const next = left.findIndex(({ high }) => !left.some(({ name }) => name === high));
          ordered.push(...left.splice(Math.max(next, 0), 1));
        }
        return [...ordered.map(choose), writer.line(step.variables.map(({ name }) => name))];
      }
      if (step.kind === 'array') return writer.array(step.count, ...small(step), i);
      const letters = step.letters.replace('a-z', 'abc').replace('A-Z', 'ABC');
      if (typeof step.high === 'string') return writer.text(step.high, letters, i);
      const size = `size${++texts > 1 ? texts : ''}`;
      return [writer.choose(size, step.low, growing(step, COUNT)), ...writer.text(size, letters, i)];
    });
  };
  return write(steps, 0);
}

const isGiven = (rule: string) => /\bguaranteed\b/i.test(rule);

/** Java looks for escapes even in comments, and C goes on behind a backslash. */
const quote = (rule: string) => {
  const text = rule.replaceAll('\\', '');
  return text.length > 110 ? `${text.slice(0, 109).trimEnd()}…` : text;
};

export function generatorTemplate(extension: string, comment: string, shape?: Shape, reader = 'this problem'): string {
  const writer = WRITERS[extension];
  if (!writer) return '';
  const notes = ['Stress Test runs this with 1, 2, 3 and so on, and expects another random test each time.'];
  if (!shape) notes.push(`This is only an example: change it to print the input of ${reader}, with small numbers.`);
  else if (!shape.rules.length) notes.push('It prints what the statement says about the input, with small numbers. Change it as you like.');
  else notes.push('It has the right lines, but you may have to add a rule from the statement:', ...[...shape.rules].sort((a, b) => Number(isGiven(b)) - Number(isGiven(a))).slice(0, 2).map(quote));
  const [, before, indent] = /^([^]*?)([ \t]*)body$/m.exec(writer.frame)!;
  const code = body(shape?.steps ?? EXAMPLE, writer).map(line => indent + line).join('\n');
  return `${notes.map(note => `${comment} ${note}\n`).join('')}${before}${indent}\${cursor}${code.trimStart()}${writer.frame.slice(before.length + indent.length + 'body'.length)}`;
}
