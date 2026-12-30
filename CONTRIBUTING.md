# Contributing

You need Node.js 22 or newer and VS Code 1.151 or newer.

```sh
npm install
npm run watch      # builds into dist/ and again on every change
```

Press `F5` in VS Code to start a second window with the extension in it. After a change, run **Developer: Reload Window** there.

```sh
npm run check      # types
npm test           # tests
npm run package    # makes the .vsix
npm run smoke      # downloads VS Code and starts the .vsix in it, needs Node.js 24
code --install-extension codeforces-*.vsix
```

Tests of a language are skipped if its compiler is not installed.

## Never test against a real account

Tests must not sign in, submit or load pages from Codeforces. `test/session.test.ts` has a small stand-in for the site, so use that. If you try something by hand, use your own account, and go easy on the site: its API allows one call every two seconds.

## Where things are

| | |
| --- | --- |
| `src/studio.ts` | Ties everything together: commands, views and the active problem |
| `src/store.ts` | Files in the solutions folder |
| `src/question.ts`, `markdown.ts`, `pictures.ts` | What is in a `.problem` file, and the pictures of statements |
| `src/api.ts`, `catalog.ts`, `contests.ts` | The public API, the problem list and the contests |
| `src/tab.ts`, `pages.ts`, `session.ts` | Codeforces pages in VS Code's browser: loading, signing in, submitting |
| `page/page.ts` | Runs inside those pages, reads them and fills in the forms |
| `src/languages.ts`, `runner.ts`, `debuggers.ts` | Compiling, running and debugging |
| `src/judging.ts`, `stress.ts`, `helpers.ts` | Checkers, judges, generators and stress tests |
| `src/includes.ts`, `modules.ts` | Merging your own headers and modules into what is submitted |
| `webview/` | The sidebar views and the statement and contest pages |

Releases are described in [docs/PUBLISHING.md](docs/PUBLISHING.md).
