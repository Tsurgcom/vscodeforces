# Changelog

## 0.16.1

- The extension is now called Codeforces++, and has a bolder icon to go with it.

## 0.16.0

- Once a problem is accepted, its question and the sidebar say so in place of the buttons, and the message about it leads to the next problem.
- Every question has a menu, behind the three dots or a right-click: the next unsolved problem, running, debugging and submitting, the editorial, solutions of others and your submissions, copying the link, the statement or the code, starting over, and more.
- The test that Codeforces rejected you for can be run again right where it is shown.
- Contests that are coming up show when they start first, so that it fits in a narrow sidebar.
- What you have solved is up to date without opening the Codeforces sidebar.

## 0.15.2

- Says so when the Cloudflare check does not load, instead of waiting for it.

## 0.15.1

- Waits for the check that Codeforces really puts in its forms before it submits, and for the one on its sign-in page. If Codeforces still refuses it, nothing was submitted, so it waits for a new check and submits again.

## 0.15.0

- The question and the contest show how your submission is going while it is judged.
- After a rejection, the question shows the test it failed: its input, the expected output, yours, and what the checker or the compiler said.
- All tests that Codeforces shows after a contest become yours, those you passed included. `codeforces.addJudgeTests` replaces `codeforces.addFailedTests` and says which.
- What you have solved shows without opening the Codeforces sidebar first.
- Submits by itself again: the form for a single problem was left for you to send.
- Waits for the Cloudflare check of Codeforces and submits once it has passed. If that needs the page in view, it closes again by itself, and you can go on typing.

## 0.14.0

First public release.
