// run-all.js - run the whole regression suite from the command line (no browser UI).
// Usage: node run-all.js        (exit code 1 if any test fails - ready for CI)

const fs = require("fs");
const path = require("path");
const { runTest } = require("./runner");

const DATA_FILE = path.join(__dirname, "data", "tests.json");

(async () => {
    let tests = [];
    try { tests = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); } catch { /* none yet */ }
    if (!tests.length) {
        console.log("No saved tests yet. Report a bug in the web app first.");
        return;
    }
    let passed = 0;
    for (const t of tests) {
        const r = await runTest(t);
        t.lastRun = r;
        t.history = [{ passed: r.passed, ranAt: r.ranAt }, ...(t.history || [])].slice(0, 20);
        if (r.passed) passed++;
        const failed = r.steps.find(s => !s.ok);
        console.log(`${r.passed ? "PASS" : "FAIL"}  ${t.id}  ${t.title}${failed ? "\n      ↳ " + failed.text + ": " + failed.error : ""}`);
    }
    fs.writeFileSync(DATA_FILE, JSON.stringify(tests, null, 2));
    console.log(`\n${passed}/${tests.length} passed`);
    process.exitCode = passed === tests.length ? 0 : 1;
})();
