import type { Role } from './helpers';

/**
 * Starting points for helpers, by file extension. Each one runs as it is: the
 * generator prints a small array, the checker wants the expected output, and
 * the judge has the solution guess the number in the test.
 */
const TEMPLATES: Record<string, Record<Exclude<Role, 'brute'>, string>> = {
  '.py': {
    gen: `import random
import sys

seed = int(sys.argv[1])
random.seed(seed)

n = random.randint(1, min(seed, 8))
print(n)
print(*[random.randint(1, 10) for _ in range(n)])
`,
    checker: `import sys

test, output, answer = (open(path).read().split() for path in sys.argv[1:4])

if output != answer:
    sys.exit("Not the expected output")
`,
    judge: `import sys

secret = int(open(sys.argv[1]).read().split()[0])

for line in sys.stdin:
    kind, _, x = line.strip().partition(" ")
    if kind not in ("?", "!") or not x.isdigit():
        sys.exit(f"Not a query: {line}")
    if kind == "!":
        sys.exit(None if int(x) == secret else f"It was {secret}, not {x}")
    print("<" if secret < int(x) else ">=", flush=True)

sys.exit("No answer")
`,
  },
  '.cpp': {
    gen: `#include <bits/stdc++.h>
using namespace std;

int main(int argc, char** argv) {
    int seed = atoi(argv[1]);
    mt19937 rng(seed);
    auto random = [&](int from, int to) { return uniform_int_distribution<int>(from, to)(rng); };

    int n = random(1, min(seed, 8));
    cout << n << '\\n';
    for (int i = 0; i < n; i++) cout << random(1, 10) << ' ';
    cout << '\\n';
}
`,
    checker: `#include <bits/stdc++.h>
using namespace std;

int main(int argc, char** argv) {
    ifstream test(argv[1]), output(argv[2]), answer(argv[3]);

    string got, expected;
    while (answer >> expected) {
        if (!(output >> got) || got != expected) {
            cerr << "Expected " << expected << '\\n';
            return 1;
        }
    }
    if (output >> got) {
        cerr << "Extra output: " << got << '\\n';
        return 1;
    }
}
`,
    judge: `#include <bits/stdc++.h>
using namespace std;

int main(int argc, char** argv) {
    ifstream test(argv[1]);
    int secret;
    test >> secret;

    char kind;
    int x;
    while (cin >> kind >> x) {
        if (kind == '!') {
            if (x == secret) return 0;
            cerr << "It was " << secret << ", not " << x << '\\n';
            return 1;
        }
        cout << (secret < x ? "<" : ">=") << endl;
    }
    cerr << "No answer\\n";
    return 1;
}
`,
  },
  '.c': {
    gen: `#include <stdio.h>
#include <stdlib.h>

int between(int from, int to) {
    return from + rand() % (to - from + 1);
}

int main(int argc, char** argv) {
    int seed = atoi(argv[1]);
    srand(seed);

    int n = between(1, seed < 8 ? seed : 8);
    printf("%d\\n", n);
    for (int i = 0; i < n; i++) printf("%d ", between(1, 10));
    printf("\\n");
    return 0;
}
`,
    checker: `#include <stdio.h>
#include <string.h>

int main(int argc, char** argv) {
    FILE* output = fopen(argv[2], "r");
    FILE* answer = fopen(argv[3], "r");

    static char got[1000001], expected[1000001];
    while (fscanf(answer, "%1000000s", expected) == 1) {
        if (fscanf(output, "%1000000s", got) != 1 || strcmp(got, expected) != 0) {
            fprintf(stderr, "Expected %s\\n", expected);
            return 1;
        }
    }
    if (fscanf(output, "%1000000s", got) == 1) {
        fprintf(stderr, "Extra output: %s\\n", got);
        return 1;
    }
    return 0;
}
`,
    judge: `#include <stdio.h>

int main(int argc, char** argv) {
    FILE* test = fopen(argv[1], "r");
    int secret;
    if (fscanf(test, "%d", &secret) != 1) return 3;

    char kind;
    int x;
    while (scanf(" %c %d", &kind, &x) == 2) {
        if (kind == '!') {
            if (x == secret) return 0;
            fprintf(stderr, "It was %d, not %d\\n", secret, x);
            return 1;
        }
        puts(secret < x ? "<" : ">=");
        fflush(stdout);
    }
    fprintf(stderr, "No answer\\n");
    return 1;
}
`,
  },
  '.java': {
    gen: `import java.util.*;

class Main {
    public static void main(String[] args) {
        int seed = Integer.parseInt(args[0]);
        Random random = new Random(seed * 1000003L);

        int n = 1 + random.nextInt(Math.min(seed, 8));
        System.out.println(n);
        for (int i = 0; i < n; i++) System.out.print(1 + random.nextInt(10) + " ");
        System.out.println();
    }
}
`,
    checker: `import java.nio.file.*;

class Main {
    public static void main(String[] args) throws Exception {
        String test = Files.readString(Path.of(args[0]));
        String[] output = Files.readString(Path.of(args[1])).trim().split("\\\\s+");
        String[] answer = Files.readString(Path.of(args[2])).trim().split("\\\\s+");

        if (!java.util.Arrays.equals(output, answer)) {
            System.err.println("Not the expected output");
            System.exit(1);
        }
    }
}
`,
    judge: `import java.nio.file.*;
import java.util.*;

class Main {
    public static void main(String[] args) throws Exception {
        int secret = new Scanner(Path.of(args[0])).nextInt();

        Scanner in = new Scanner(System.in);
        while (in.hasNext()) {
            String kind = in.next();
            if (!in.hasNextInt()) break;
            int x = in.nextInt();
            if (kind.equals("!")) {
                if (x == secret) return;
                System.err.println("It was " + secret + ", not " + x);
                System.exit(1);
            }
            System.out.println(secret < x ? "<" : ">=");
        }
        System.err.println("No answer");
        System.exit(1);
    }
}
`,
  },
  '.kt': {
    gen: `import kotlin.random.Random

fun main(args: Array<String>) {
    val seed = args[0].toInt()
    val random = Random(seed)

    val n = random.nextInt(1, minOf(seed, 8) + 1)
    println(n)
    println(List(n) { random.nextInt(1, 11) }.joinToString(" "))
}
`,
    checker: `import java.io.File
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    val (test, output, answer) = args.take(3).map { File(it).readText().trim().split(Regex("\\\\s+")) }

    if (output != answer) {
        System.err.println("Not the expected output")
        exitProcess(1)
    }
}
`,
    judge: `import java.io.File
import kotlin.system.exitProcess

fun reject(message: String): Nothing {
    System.err.println(message)
    exitProcess(1)
}

fun main(args: Array<String>) {
    val secret = File(args[0]).readText().trim().split(Regex("\\\\s+"))[0].toInt()

    while (true) {
        val line = readLine() ?: reject("No answer")
        val kind = line.substringBefore(' ')
        val x = line.substringAfter(' ').trim().toIntOrNull() ?: reject("Not a query: $line")
        if (kind == "!") {
            if (x == secret) return
            reject("It was $secret, not $x")
        }
        println(if (secret < x) "<" else ">=")
        System.out.flush()
    }
}
`,
  },
  '.rs': {
    gen: `fn main() {
    let seed: u64 = std::env::args().nth(1).unwrap().parse().unwrap();
    let mut state = seed.wrapping_mul(0x9E3779B97F4A7C15);
    let mut random = |from: u64, to: u64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        from + state % (to - from + 1)
    };

    let n = random(1, seed.min(8));
    println!("{}", n);
    for _ in 0..n {
        print!("{} ", random(1, 10));
    }
    println!();
}
`,
    checker: `use std::fs::read_to_string;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let _test = read_to_string(&args[1]).unwrap();
    let output = read_to_string(&args[2]).unwrap();
    let answer = read_to_string(&args[3]).unwrap();

    if !output.split_whitespace().eq(answer.split_whitespace()) {
        eprintln!("Not the expected output");
        std::process::exit(1);
    }
}
`,
    judge: `use std::io::{self, BufRead, Write};

fn reject(message: String) -> ! {
    eprintln!("{}", message);
    std::process::exit(1);
}

fn main() {
    let path = std::env::args().nth(1).unwrap();
    let test = std::fs::read_to_string(path).unwrap();
    let secret: i64 = test.split_whitespace().next().unwrap().parse().unwrap();

    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let mut words = line.split_whitespace();
        let kind = words.next();
        let x: i64 = match words.next().and_then(|word| word.parse().ok()) {
            Some(x) => x,
            None => reject(format!("Not a query: {}", line)),
        };
        if kind == Some("!") {
            if x == secret {
                return;
            }
            reject(format!("It was {}, not {}", secret, x));
        }
        println!("{}", if secret < x { "<" } else { ">=" });
        io::stdout().flush().unwrap();
    }
    reject("No answer".to_string());
}
`,
  },
  '.js': {
    gen: `const seed = Number(process.argv[2]);
let state = seed;
const random = (from, to) => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), state | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return from + (((t ^ (t >>> 14)) >>> 0) % (to - from + 1));
};

const n = random(1, Math.min(seed, 8));
console.log(n);
console.log(Array.from({ length: n }, () => random(1, 10)).join(' '));
`,
    checker: `const { readFileSync } = require('fs');
const [test, output, answer] = process.argv.slice(2, 5).map(path => readFileSync(path, 'utf8').trim().split(/\\s+/));

if (output.join(' ') !== answer.join(' ')) {
  console.error('Not the expected output');
  process.exit(1);
}
`,
    judge: `const secret = parseInt(require('fs').readFileSync(process.argv[2], 'utf8'));

const end = message => {
  if (message) console.error(message);
  process.exit(message ? 1 : 0);
};

require('readline')
  .createInterface({ input: process.stdin })
  .on('line', line => {
    const [kind, x] = line.split(' ');
    if (kind === '!') end(Number(x) === secret ? '' : \`It was \${secret}, not \${x}\`);
    console.log(secret < Number(x) ? '<' : '>=');
  })
  .on('close', () => end('No answer'));
`,
  },
  '.go': {
    gen: `package main

import (
	"fmt"
	"math/rand"
	"os"
	"strconv"
)

func main() {
	seed, _ := strconv.Atoi(os.Args[1])
	random := rand.New(rand.NewSource(int64(seed)))

	n := 1 + random.Intn(min(seed, 8))
	fmt.Println(n)
	for i := 0; i < n; i++ {
		fmt.Print(1+random.Intn(10), " ")
	}
	fmt.Println()
}
`,
    checker: `package main

import (
	"fmt"
	"os"
	"slices"
	"strings"
)

func read(path string) []string {
	text, _ := os.ReadFile(path)
	return strings.Fields(string(text))
}

func main() {
	output, answer := read(os.Args[2]), read(os.Args[3])

	if !slices.Equal(output, answer) {
		fmt.Fprintln(os.Stderr, "Not the expected output")
		os.Exit(1)
	}
}
`,
    judge: `package main

import (
	"fmt"
	"os"
)

func main() {
	test, _ := os.Open(os.Args[1])
	var secret int
	fmt.Fscan(test, &secret)

	var kind string
	var x int
	for {
		if _, err := fmt.Scan(&kind, &x); err != nil {
			fmt.Fprintln(os.Stderr, "No answer")
			os.Exit(1)
		}
		if kind == "!" {
			if x == secret {
				return
			}
			fmt.Fprintf(os.Stderr, "It was %d, not %d\\n", secret, x)
			os.Exit(1)
		}
		if secret < x {
			fmt.Println("<")
		} else {
			fmt.Println(">=")
		}
	}
}
`,
  },
};

/** Nothing for languages the user added, whose files start out empty. */
export const helperTemplate = (role: Exclude<Role, 'brute'>, extension: string): string =>
  TEMPLATES[extension.slice(extension.lastIndexOf('.'))]?.[role] ?? '';
