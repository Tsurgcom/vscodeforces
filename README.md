# Codeforces Studio

Browse, solve, test and submit Codeforces problems without leaving VS Code.

- **Problemset**: one list with what you have in progress, suggestions, saved and solved problems, and everything else. Search by name, number or your own notes, and filter by rating, tag and status. Arrow keys move and fold, `Enter` opens, `S` saves.
- **Suggestions** come from your own history: the next problem from each round you took part in, topics you have solved less than usual at your rating, and something harder. Hover one to see why it is there. They change daily; the icons beside the heading set the rating or pick others.
- **Statements** open next to your code and follow the file you are editing. All limits are gathered at the top; hover a variable to see its own, or a footnote mark to read the note. Hover a sample line to see which output belongs to it. After a run, verdicts and wrong output appear right in the samples.
- **Tests**: samples arrive on their own. Add your own, run everything with `Ctrl+Alt+T`, and see exactly which values differ.
- **Contests**: live and upcoming rounds with countdowns. Load a whole round at once and switch between its problems with one press.
- **Submit** with `Ctrl+Alt+S`. It happens in the background, and the verdict appears beside your tests. If your tests fail, you are asked first.
- **Failed tests come back**: after a verdict such as “Wrong answer on test 7”, that test is added to yours, so the next run shows the failure. Codeforces shortens long tests and hides them during a round; those are not added.
- **Editorial and accepted solutions** are in the `…` menu of the Solve view and of the statement once the round is over. If you haven't solved the problem yet, you are asked before the editorial opens.
- **Notes** are Markdown files next to your solutions: `2301/C.md` beside `2301/C.cpp`. Edit them in the Solve view or as files.
- **Accounts**: keep several and switch between them. With a saved password, submitting signs in to the right one by itself.

## Set up

1. Install the extension:

   ```sh
   npm install
   npm run package
   code --install-extension codeforces-studio-0.7.0.vsix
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

## Good to know

- Output is compared token by token: spacing is ignored, `YES`/`NO` may be in any case, and decimals may differ by 1e-6. If a problem accepts several answers, a correct one can show as wrong.
- Times are measured on your machine, which is not the Codeforces judge. Memory is not measured.
- Interactive problems open and submit normally, but tests feed the whole input at once.
- Tests and statements live in `.codeforces/` in your solutions folder. Statements belong to Codeforces and the authors, so think before publishing that folder.

## Privacy and security

The extension talks to codeforces.com and nothing else. You sign in on the Codeforces page itself, and the extension never handles your password. It never presses Submit for you.

## Development

`npm run watch`, then press `F5` in VS Code. `npm test` runs the tests and `npm run check` checks types.
