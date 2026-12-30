# Codeforces Studio

Browse, solve, test and submit Codeforces problems without leaving VS Code. Made by a user, not affiliated with Codeforces.

- **Problemset**: one list with what you have in progress, suggestions, saved and solved problems, and everything else. Search by name, number or your own notes, and filter by rating, tag and status. Arrow keys move and fold, `Enter` opens, `S` saves.
- **Suggestions** come from your own history: the next problem from each round you took part in, topics you have solved less than usual at your rating, something harder, and problems that took you many tries or the editorial, a week or more later. Hover one to see why it is there. They change daily; the icons beside the heading set the rating or pick others.
- **Statements** open next to your code and follow the file you are editing. All limits are gathered at the top; hover a variable to see its own, or a footnote mark to read the note. Hover a sample line to see which output belongs to it. After a run, verdicts and wrong output appear right in the samples.
- **Tests**: samples arrive on their own. Add your own, run everything with `Ctrl+Alt+T`, and see exactly which values differ.
- **Stress Test**, in the `…` menu of the Solve view, runs random tests until your solution fails one, and adds that one to your tests. You write two small programs beside your solution: a generator, `C.gen.py`, and a slow solution that is sure to be right, `C.brute.py`.
- **Checkers and judges**: for problems with several right answers, **Create Checker** makes the program that decides. For interactive ones, **Create Judge** makes the program your solution talks to, and each test shows who said what.
- **Contests**: live and upcoming rounds with countdowns. A running round shows how many have solved each problem and how you are doing. Load a whole round at once and switch between its problems with one press, or have an upcoming one loaded the moment it starts: hover it and press the cloud. VS Code has to be open then.
- **Submit** with `Ctrl+Alt+S`. It happens in the background, and the verdict appears beside your tests. Tests that have not run since your last change run first, and you are asked before anything goes out that has not passed them all.
- **Failed tests come back**: after a verdict such as “Wrong answer on test 7”, that test is added to yours, so the next run shows the failure. Codeforces shortens long tests and hides them during a round; those are not added.
- **Editorial and accepted solutions** are in the `…` menu of the Solve view and of the statement once the round is over. If you haven't solved the problem yet, you are asked before the editorial opens.
- **Your own library**: headers you `#include` in C and C++ and modules you `import` in Python are merged into the one file Codeforces takes. Your files stay as they are.
- **Debug** a single test with the bug icon beside it. The test's input is fed in for you.
- **A file for the question**: `2301/C.problem` sits beside `2301/C.cpp`. Click it to read the question. Your notes go below the statement and are kept in that file.
- **Accounts**: keep several and switch between them. With a saved password, submitting signs in to the right one by itself.

## Set up

1. Install the extension:

   ```sh
   npm install
   npm run package
   code --install-extension codeforces-studio-0.9.0.vsix
   ```

2. Click the Codeforces icon in the activity bar and open any problem.
3. Press **Start solving**. The first time, you choose a folder for all your solutions and a language.

Your solutions go to that one folder whatever project is open, so they never end up in other work. **Change Solutions Folder…** and **Change Language…** are in the `…` menu of the Problemset view.

To see your progress, add your account with the person icon. The password is optional: without it, you sign in on the Codeforces page when needed.

### Your password

It is kept in VS Code's secret storage, which your system's keychain encrypts, and never in the settings or in your solutions folder. It is only typed into the sign-in form on `https://codeforces.com`. To remove it, open the account list and press the lock beside the account.

### When the Codeforces form still opens

Codeforces sometimes wants to check that you are a person, or has no match for your language. Then its form opens, filled in, and you press Submit. Turn off `codeforces.submitDirectly` if you always want that.

### How pages load

The Codeforces API has no statements or samples and takes no submissions, so these come from its pages. The extension opens them in a background tab of VS Code's own browser, reads them through the built-in JavaScript Debugger, and closes them again. That extension must be turned on, which it is unless you disabled it. For a moment you may see a tab, and a number on the Run and Debug icon.

## Settings

| Setting | What it does |
| --- | --- |
| `codeforces.handle` | The handle in use. **Switch Account…** changes it for you |
| `codeforces.folder` | The folder for all solutions |
| `codeforces.language` | Language for new solutions: `cpp`, `c`, `python`, `java`, `kotlin`, `rust`, `go`, `javascript` |
| `codeforces.filePattern` | Where solutions go. Default `${contest}/${index}`, inside that folder |
| `codeforces.templates` | Your own starter file per language |
| `codeforces.languages` | Change compiler commands or add languages |
| `codeforces.runTestsOnSave` | Run the tests on every save |
| `codeforces.submitDirectly` | Submit in the background. On unless you turn it off |

Ruby, for example:

```json
"codeforces.languages": {
  "ruby": {
    "name": "Ruby",
    "extension": ".rb",
    "run": ["ruby", "${file}"],
    "submitAs": ["Ruby"]
  }
}
```

### Your own library

`#include "segtree.h"` is looked for beside the file and in the `-I` folders of your compile command, so `<atcoder/dsu>` works too. Code that is only for your machine, such as `#include "debug.h"` under `#ifdef LOCAL`, stays out. Python modules may be beside the solution, in `PYTHONPATH` or in a folder added with `sys.path.append("…")`.

What was merged is compiled on its own before it is sent. **Show Code to Submit** in the `…` menu of the Solve view shows it. Other languages are not merged. If a solution needs another of your files, you are told before it is submitted.

### Debugging

The debugger comes from the extension for your language: Python Debugger, C/C++ (with gdb) or CodeLLDB for C, C++ and Rust, Go, or Debugger for Java. The one for JavaScript is part of VS Code. In Python, JavaScript, C and C++, a solution without breakpoints stops where it starts.

To change its settings, or to set one up for another language, add `debug` to the language. It takes what a `launch.json` takes, and `${file}`, `${out}`, `${outDir}` and `${input}`, the file with the input:

```json
"codeforces.languages": {
  "cpp": { "debug": { "type": "lldb", "program": "${out}", "stdio": ["${input}", null, null] } }
}
```

## Good to know

- Output is compared token by token: spacing is ignored, `YES`/`NO` may be in any case, and decimals may differ by 1e-6. If a problem accepts several answers, a correct one can show as wrong until you write a checker.
- Times are measured on your machine, which is not the Codeforces judge. Memory is not measured.
- Without a judge, tests of interactive problems feed the whole input at once.
- Generators, slow solutions, checkers and judges are named after the solution (`C.gen`, `C.brute`, `C.checker`, `C.judge`) and may be in any configured language.
- A generator gets the number of the test, from 1 up, as its argument. Use it as the random seed, so a failing test can be made again.
- Checkers and judges work as with testlib. The arguments are the paths of the input, the output and the answer; exit code 0 accepts, 1 or 2 rejects, 3 means that it failed itself. For `testlib.h`, put the header beside your solution. The number a judge hides goes in the input of the test.
- `.codeforces/cache` in your solutions folder holds the statements and samples you have opened. Delete it whenever you like: what is missing is downloaded again. It stays out of Git, because statements belong to Codeforces and the authors. `.codeforces/tests` holds your own tests, which only you have.

## Privacy and security

The extension talks to codeforces.com and nothing else. If you save your password, it is kept encrypted and used only to sign in there; see [Your password](#your-password). Your code is sent only when you submit. Tests, checkers and other helpers run on your computer with your own rights, just as if you had started them yourself.

## Development

`npm run watch`, then press `F5` in VS Code. `npm test` runs the tests and `npm run check` checks types.
