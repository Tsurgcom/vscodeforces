import { generatorTemplate } from './generators';
import type { Role } from './helpers';
import type { Shape } from './shape';

/**
 * Starting points for checkers and judges, by file extension. Each one runs as it is: the
 * checker wants the expected output, and the judge has the solution guess the number in the test.
 */
const TEMPLATES: Record<string, Record<'checker' | 'judge', string>> = {
  '.py': {
    checker: `import sys

if len(sys.argv) < 4:
    sys.exit("Your tests start this with three files: the input, your output and the expected output.")
test, output, answer = (open(path).read().split() for path in sys.argv[1:4])

if output != answer:
    sys.exit("Not the expected output")
`,
    judge: `import sys

if len(sys.argv) < 2:
    sys.exit("Your tests start this with a file that holds the test, and connect it with your solution.")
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
    checker: `#include <bits/stdc++.h>
using namespace std;

int main(int argc, char** argv) {
    if (argc < 4) {
        cerr << "Your tests start this with three files: the input, your output and the expected output.\\n";
        return 1;
    }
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
    if (argc < 2) {
        cerr << "Your tests start this with a file that holds the test, and connect it with your solution.\\n";
        return 1;
    }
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
    checker: `#include <stdio.h>
#include <string.h>

int main(int argc, char** argv) {
    if (argc < 4) {
        fprintf(stderr, "Your tests start this with three files: the input, your output and the expected output.\\n");
        return 1;
    }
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
    if (argc < 2) {
        fprintf(stderr, "Your tests start this with a file that holds the test, and connect it with your solution.\\n");
        return 1;
    }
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
    checker: `import java.nio.file.*;

class Main {
    public static void main(String[] args) throws Exception {
        if (args.length < 3) {
            System.err.println("Your tests start this with three files: the input, your output and the expected output.");
            System.exit(1);
        }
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
        if (args.length < 1) {
            System.err.println("Your tests start this with a file that holds the test, and connect it with your solution.");
            System.exit(1);
        }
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
    checker: `import java.io.File
import kotlin.system.exitProcess

fun main(args: Array<String>) {
    if (args.size < 3) {
        System.err.println("Your tests start this with three files: the input, your output and the expected output.")
        exitProcess(1)
    }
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
    if (args.isEmpty()) reject("Your tests start this with a file that holds the test, and connect it with your solution.")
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
    checker: `use std::fs::read_to_string;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 4 {
        eprintln!("Your tests start this with three files: the input, your output and the expected output.");
        std::process::exit(1);
    }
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
    let path = match std::env::args().nth(1) {
        Some(path) => path,
        None => reject("Your tests start this with a file that holds the test, and connect it with your solution.".to_string()),
    };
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
    checker: `const { readFileSync } = require('fs');

if (process.argv.length < 5) {
  console.error('Your tests start this with three files: the input, your output and the expected output.');
  process.exit(1);
}
const [test, output, answer] = process.argv.slice(2, 5).map(path => readFileSync(path, 'utf8').trim().split(/\\s+/));

if (output.join(' ') !== answer.join(' ')) {
  console.error('Not the expected output');
  process.exit(1);
}
`,
    judge: `const end = message => {
  if (message) console.error(message);
  process.exit(message ? 1 : 0);
};

if (process.argv.length < 3) end('Your tests start this with a file that holds the test, and connect it with your solution.');
const secret = parseInt(require('fs').readFileSync(process.argv[2], 'utf8'));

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
	if len(os.Args) < 4 {
		fmt.Fprintln(os.Stderr, "Your tests start this with three files: the input, your output and the expected output.")
		os.Exit(1)
	}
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
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "Your tests start this with a file that holds the test, and connect it with your solution.")
		os.Exit(1)
	}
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

const NOTES: Record<Exclude<Role, 'gen'>, string[]> = {
  brute: ['Stress Test compares your solution with this one on small random tests.', 'Write it as simply as you can. It may be slow, but it has to be right.'],
  checker: ['Your tests ask this whether an output is right. Exit code 0 accepts it.', 'It gets the names of three files: the input, your output and the expected output.'],
  judge: ['Your tests connect this with your solution: each one reads what the other prints. Exit code 0 accepts.', 'It gets the name of a file with the test. This example has your solution guess the number in it.'],
};

const notes = (role: Exclude<Role, 'gen'>, comment: string) => NOTES[role].map(note => `${comment} ${note}\n`).join('');

/** What a new helper begins with. Languages that the user added start out empty. `solution` is their template for solutions. */
export function helperTemplate(role: Role, extension: string, { shape, solution = '', interactive }: { shape?: Shape; solution?: string; interactive?: boolean } = {}): string {
  const language = extension.slice(extension.lastIndexOf('.'));
  const known = TEMPLATES[language];
  if (!known) return role === 'brute' ? solution : '';
  const comment = language === '.py' ? '#' : '//';
  if (role === 'gen') return generatorTemplate(language, comment, shape, interactive ? 'your judge' : undefined);
  return `${notes(role, comment)}${role === 'brute' ? solution.replace(/^\ufeff/, '') : known[role]}`;
}
