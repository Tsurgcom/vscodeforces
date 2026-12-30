# Codeforces for Visual Studio Code

Find [Codeforces](https://codeforces.com) problems, test your solutions and submit them from VS Code. Unofficial, and not endorsed by Codeforces.

![A statement beside its solution](docs/solve.png)

- Search the problemset, or pick from suggestions based on what you have solved
- Run the samples and your own tests with `Ctrl+Alt+T`
- Submit with `Ctrl+Alt+S`, follow the verdict live and see the test that failed
- See what you have solved in a contest, and load its problems as it starts
- Debug a test, stress test, or write a checker or judge

On Windows, submit with `Ctrl+Alt+Enter`: `Ctrl+Alt+S` types a letter on some keyboards. On a Mac, `Alt` is the Option key.

## Install

Search for “Codeforces for Visual Studio Code” in the Extensions view, or run:

```sh
code --install-extension tsurg.codeforces
```

You need:

- VS Code 1.151 or newer, with its built-in JavaScript Debugger left on. Codeforces pages are loaded through it.
- The compiler or interpreter of your language on your `PATH`. C++, C, Python, Java, Kotlin, Rust, Go and JavaScript are set up already.

Click Codeforces in the activity bar, open a problem and press **Start solving**.

## Your files

```
2262 Codeforces Round 1120 (Div. 1)/
  F.py                      your solution
  F. Rank Removal.problem   the question, with your notes
  .contest                  what you have solved in this contest
.codeforces/
  cache/                    statements and pictures, downloaded again when missing
  tests/                    your own tests
```

`codeforces.filePattern`, `codeforces.questionFile` and `codeforces.contestFile` name new files. Existing files can have any name: the address in them counts.

A `.problem` file holds the address and your notes. `codeforces.saveQuestionText` adds the question as Markdown. That text belongs to Codeforces and the authors, so think before you publish it.

**Codeforces: Open Settings** shows all settings.

## Account and privacy

An account is optional. With your handle, the extension loads your public submissions and rating, also in the background. When you submit, your code goes to Codeforces.

If you give your password, it is kept in VS Code's secret storage until you remove it, and only entered on codeforces.com. Without it, you press Submit on the Codeforces page yourself.

There is no telemetry. Codeforces pages and pictures can load from other sites, as in a browser. Codeforces belongs to a company in the United Arab Emirates and has its own [privacy policy](https://codeforces.com/privacy).

## Other languages and helpers

A language is a few commands in `codeforces.languages`:

```json
"codeforces.languages": {
  "ruby": { "name": "Ruby", "extension": ".rb", "run": ["ruby", "${file}"], "submitAs": ["Ruby"] }
}
```

The `…` menu of the Solve view creates checkers, judges and generators beside your solution. Checkers follow testlib. **Stress Test** compares your solution with a slow one on random tests and keeps the first one that fails. Your own C and C++ headers and Python modules are merged into what is submitted.

## Development

See [CONTRIBUTING](CONTRIBUTING.md) to build from source. [MIT](LICENSE)
