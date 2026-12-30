# Changelog

## 0.9.0

- Submitting runs your tests first if the code has changed, and asks before sending anything that has not passed them all.
- Every problem you start gets a file beside the solution, such as `2301/C.problem`. Click it to read the question.
- Notes are below the question and are kept in that same file. Separate `.md` note files move in by themselves.
- `.codeforces` is tidier: `cache` holds statements and samples, sorted by contest, and `tests` holds your own tests. Anything missing from the cache is downloaded again. Old files move by themselves.
- The statement labels its limits, and has Open on Codeforces next to Start solving. The Solve view no longer repeats the limits, and only one of its buttons is filled.
- The statement's editor group is locked, so other files open beside it and not over it.
- No more white flash while submitting with a blank browser tab open. Codeforces pages that need you are dark in dark themes.

## 0.8.0

- After a verdict such as "Wrong answer on test 7", that test is added to your own, with the checker's comment beside the verdict. Codeforces cuts long tests short, and those are not added
- Stress Test runs random tests until your solution fails one, and adds it to your tests
- Create Checker: your own program decides what is right when a problem has several answers. Works with testlib
- Create Judge: test interactive problems against your own judge, and see who said what
- Your own headers in C and C++ and modules in Python are merged into the code that is submitted. Show Code to Submit shows the result
- You are told before submitting if a solution needs files that Codeforces won't get, or is over 64 KB
- Debug a single test with the bug icon beside it
- Open Editorial and Show Accepted Solutions, once a round is over
- A running round shows how many have solved each problem and how you are doing. The clock in the status bar stays when you open another problem, and leads back to the round
- Upcoming rounds can load their problems the moment they start
- Problems that took many tries or the editorial come back in Suggested after a week, then after longer breaks
- A problem in progress is no longer suggested as well
- Fixed: Rust solutions with a dot in the file name did not compile; changing a header in an `-I` folder did not rebuild the solution; a slow answer from Codeforces held up a submission

## 0.7.1

- Links inside formulas work instead of showing a red `\href`
- The Python starter no longer replaces `input`, which left a line break at the end of every string

## 0.7.0

- Submitting happens in the background, with no page to visit. If your tests fail, you are asked first
- Sign in with your password, which is kept encrypted. An expired session or another account is taken care of when you submit
- The Codeforces form opens only when it has to, or always if you turn off `codeforces.submitDirectly`

## 0.6.0

- No permission and no restart: pages load right after installing
- Ratings from 3000 up are one colour
- Fixed, could lose work: notes beside a solution were overwritten when its problem was started; notes edited as a file could be overwritten from the Solve view; a second window could wipe tests; two problems could share one file
- Fixed, wrong results: false "Didn't compile" when running twice quickly; changed headers were ignored; deep recursion crashed; Java solutions with `public class Main` did not compile; hacked solutions stayed solved, and some accepted ones never counted; "Accepted" was shown for pretests
- Fixed: verdicts were lost when submitting two problems in a row; contests did not update by themselves; shortcuts did nothing until the view had been opened; the selection in the Problemset jumped to another problem; `4A` in the search did not find 4A first; formulas with `#`, `%` or colours, and old formulas with words in them
- Undo after deleting a test or accepting an output
- Old builds are cleaned up

## 0.5.0

- No browser needed: problems load straight from Codeforces inside VS Code, and so does the submit form. The browser companion is gone
- Clicking a problem only shows it. Files are created when you press Start solving
- Solutions always go to one folder, which you choose once. Folders that hold other work are not offered
- No language is assumed: you are asked the first time. Kotlin and JavaScript were added
- Opening the same problem's file in another language makes that file the one to run and submit
- Notes are Markdown files beside each solution. Older notes are moved there
- Work done in another VS Code window shows up here too
- Needs VS Code 1.151 or newer

## 0.4.0

- The problemset is one list that looks and behaves like VS Code's own trees, in place of three tabs
- One search covers every problem and your notes, with filters behind the funnel
- Problems you tried and did not solve are listed under In Progress
- Hover a suggestion to see why it was picked
- Account, statement, browser and save buttons moved to the title bars; text size moved to the statement's menu
- Removed the rating histogram, the account banner and most explanations

## 0.3.0

- Statements list every limit at the top, and hovering a variable shows its limits
- After a run, each sample in the statement shows its verdict and your output if it differs
- A bar that stays in view, with run, submit, star, text size and the other problems of the round
- Footnotes open where they are mentioned
- Formulas in old problems look like those in new ones
- Looking through a round no longer creates a solution file for every problem
- Topics can be revealed at the end of a statement
- Fixed: the statement kept showing the previous problem when the current one had none
- Fixed: brackets and full stops could wrap onto a line of their own after a formula

## 0.2.0

- Suggested problems, based on your submissions and rating
- Mine: started, starred and solved problems in one place, with notes and removal
- Several accounts, checked when added, with quick switching
- Notices when the browser is signed in as a different account, and follows the verdict of the one that submits
- Buttons to switch between the problems of a round, and a clock while it runs
- Solve only appears once a problem is open, which leaves more room for the problemset
- Fixed: contests did not open in the Contests view
- Fixed: solutions that read `/dev/stdin` crashed
- Fixed: the problem list jumped back to the top on every update
- Fixed: more than 200 submissions between two visits could go uncounted
- Fixed: problems shared between divisions were not marked solved in the contest list

## 0.1.0

First version.
