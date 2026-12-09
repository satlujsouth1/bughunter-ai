# BugHunter AI

Report a bug in plain English. AI turns it into a Playwright test, the test runs automatically,
and it is saved to a regression suite you can re-run after every fix.

## Setup (once)

```
npm install
npx playwright install chromium
```

Put your OpenRouter API key alone in a file called `key.txt` in this folder.

## Run

```
node server.js
```

Open http://localhost:8000. A practice shop with 3 deliberate bugs is at http://localhost:8000/demo/.

Re-run every saved test from the command line (exit code 1 if any fail, ready for CI):

```
node run-all.js
```

## How it works

1. **Report** - page URL, what goes wrong, what should happen.
2. **Read the page** - Playwright opens the page and reads its accessibility tree (real buttons, fields, text).
3. **AI writes the test** - the AI gets the bug and the page structure and returns test steps as JSON.
   It checks the *correct* behaviour, so the test fails while the bug exists.
4. **Validate** - every step is checked against a fixed list of allowed actions. AI-written code is never executed.
5. **Run** - Playwright runs the steps in Chromium, stops at the first failure and takes a screenshot.
   FAIL = bug confirmed. PASS = behaves as expected.
6. **Regression suite** - the test is saved in `data/tests.json`. "Run all" re-checks every bug; after a fix it turns PASS,
   and if the bug comes back it turns FAIL again.

Each test can also be viewed as standard Playwright Test code (`@playwright/test`) to copy into a `.spec.js` file.

## Files

| File | Purpose |
| --- | --- |
| `server.js` | Web server and API |
| `ai.js` | Prompt, AI call, step validation, Playwright code export |
| `runner.js` | Runs steps in Chromium with Playwright, screenshots |
| `run-all.js` | Command-line regression run |
| `public/` | BugHunter web page |
| `demo/` | DemoMart practice shop (bugs can be "fixed" from the BugHunter page) |
| `data/`, `results/` | Saved tests and screenshots (created automatically, not committed) |
| `docs/AI_Bug_Reporter_Full_Flow.pptx` | Project presentation |

## Presentation

See [`docs/AI_Bug_Reporter_Full_Flow.pptx`](docs/AI_Bug_Reporter_Full_Flow.pptx).

## Author

Shailender Kumar

