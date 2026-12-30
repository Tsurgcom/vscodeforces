# VSCodeforces

Solve [Codeforces](https://codeforces.com) problems in VS Code: find one, test your solution and submit it without leaving the editor. Unofficial, not affiliated with Codeforces.

- Search the whole problemset, or pick from suggestions based on what you have solved
- Read statements beside your code
- Run the samples and your own tests with `Ctrl+Alt+T`
- Submit with `Ctrl+Alt+S` and see the verdict in the sidebar
- Get the test you failed added to your tests, when Codeforces shows it in full
- See what you have solved in each contest, and load a contest's problems as it starts
- Stress test, debug, and write checkers or interactive judges

C++, C, Python, Java, Kotlin, Rust, Go and JavaScript work if their compiler or interpreter is installed. Others can be added in the settings.

## Install

```sh
npm install
npm run package
code --install-extension vscodeforces-*.vsix
```

Click the Codeforces icon in the activity bar, open a problem and press **Start solving**. The first time, you choose a folder and a language.

## Your files

```
2262 Codeforces Round 1120 (Div. 1)/
  F.py                      your solution
  F. Rank Removal.problem   the question, with your notes below it
  All problems.contest      what you have solved in this contest
.codeforces/
  cache/                    downloaded again when missing
  tests/                    your own tests
```

## Your account

Add your handle with the person icon to see your progress. If you also save your password, submitting happens in the background. The password is kept in VS Code's secret storage and only entered on codeforces.com.

If Codeforces wants to check that you are a person, its form opens with everything filled in, and you press Submit there.

## Your own languages and helpers

A language is a few commands in `codeforces.languages`:

```json
"codeforces.languages": {
  "ruby": { "name": "Ruby", "extension": ".rb", "run": ["ruby", "${file}"], "submitAs": ["Ruby"] }
}
```

Generators, slow solutions, checkers and judges are programs beside your solution, such as `F.gen.py`, `F.brute.py`, `F.checker.cpp` and `F.judge.py`. The `…` menu of the Solve view creates them. Checkers follow the conventions of testlib.

Your own C and C++ headers and Python modules are merged into the file that is submitted. **Show Code to Submit** shows the result.

## Development

Run `npm run watch`, then press `F5` in VS Code. `npm test` runs the tests.

[MIT](LICENSE)
