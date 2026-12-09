// server.js - BugHunter AI web server.
// Report a bug -> AI writes a Playwright test -> it runs automatically -> saved to the regression suite.
//
// Run:  npm install   (once)
//       npx playwright install chromium   (once)
//       node server.js
// Open: http://localhost:8000

const http = require("http");
const fs = require("fs");
const path = require("path");
const { runTest, snapshotPage, describeStep } = require("./runner");
const ai = require("./ai");

const PORT = Number(process.env.PORT || 8000);
const DATA_FILE = path.join(__dirname, "data", "tests.json");

// ---------- Saved tests (the regression suite) ----------

function loadTests() {
    try {
        const data = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
        return Array.isArray(data) ? data : [];
    } catch {
        return [];
    }
}

function saveTests(tests) {
    fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
    fs.writeFileSync(DATA_FILE, JSON.stringify(tests, null, 2));
}

function withExtras(t) {
    return { ...t, stepsText: t.steps.map(describeStep), code: ai.toPlaywrightCode(t) };
}

// ---------- Demo shop state (lets you "fix" the bugs live during a demo) ----------

let demoFixed = false;

// ---------- HTTP helpers ----------

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png" };

function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    res.end(body);
}

function readJson(req) {
    return new Promise((resolve, reject) => {
        let body = "";
        req.on("data", c => {
            body += c;
            if (body.length > 100000) { reject(new Error("too large")); req.destroy(); }
        });
        req.on("end", () => {
            try { resolve(JSON.parse(body || "{}")); } catch { reject(new Error("bad json")); }
        });
        req.on("error", reject);
    });
}

// Serve a file only from one of the allowed folders, never outside it.
function serveStatic(res, folder, rel) {
    const base = path.join(__dirname, folder);
    const file = path.normalize(path.join(base, rel || "index.html"));
    if (!file.startsWith(base + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        return res.end("Not found");
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
}

// One browser run at a time keeps a laptop responsive and results predictable.
let queue = Promise.resolve();
function exclusive(fn) {
    const run = queue.then(fn, fn);
    queue = run.catch(() => {});
    return run;
}

// ---------- API ----------

async function api(req, res, url) {
    // Report a bug: AI writes the test, then it runs straight away.
    if (req.method === "POST" && url === "/api/report") {
        const bug = await readJson(req);
        bug.url = String(bug.url || "").trim();
        bug.description = String(bug.description || "").trim().slice(0, 2000);
        bug.expected = String(bug.expected || "").trim().slice(0, 1000);
        let parsed;
        try { parsed = new URL(bug.url); } catch { return sendJson(res, 400, { error: "Enter a valid page URL" }); }
        if (!/^https?:$/.test(parsed.protocol)) return sendJson(res, 400, { error: "Only http/https pages" });
        if (!bug.description || !bug.expected) return sendJson(res, 400, { error: "Describe the bug and what should happen" });

        return exclusive(async () => {
            let page;
            try { page = await snapshotPage(bug.url); }
            catch (e) { return sendJson(res, 502, { error: "Could not open the page: " + e.message.split("\n")[0] }); }

            let generated;
            try { generated = await ai.generateTest(bug, page); }
            catch (e) { return sendJson(res, 502, { error: e.message }); }

            const test = {
                id: "BUG-" + String(Date.now()).slice(-6),
                title: generated.title,
                url: bug.url,
                description: bug.description,
                expected: bug.expected,
                steps: generated.steps,
                model: generated.model,
                createdAt: new Date().toISOString()
            };
            test.lastRun = await runTest(test);
            test.history = [{ passed: test.lastRun.passed, ranAt: test.lastRun.ranAt }];
            const tests = loadTests();
            tests.unshift(test);
            saveTests(tests);
            sendJson(res, 200, withExtras(test));
        });
    }

    if (req.method === "GET" && url === "/api/tests") {
        return sendJson(res, 200, loadTests().map(withExtras));
    }

    // Re-run one saved test.
    const one = url.match(/^\/api\/tests\/([\w-]+)\/run$/);
    if (req.method === "POST" && one) {
        return exclusive(async () => {
            const tests = loadTests();
            const t = tests.find(x => x.id === one[1]);
            if (!t) return sendJson(res, 404, { error: "Test not found" });
            await rerun(t);
            saveTests(tests);
            sendJson(res, 200, withExtras(t));
        });
    }

    // Re-run the whole regression suite.
    if (req.method === "POST" && url === "/api/run-all") {
        return exclusive(async () => {
            const tests = loadTests();
            for (const t of tests) await rerun(t);
            saveTests(tests);
            sendJson(res, 200, {
                total: tests.length,
                passed: tests.filter(t => t.lastRun.passed).length,
                tests: tests.map(withExtras)
            });
        });
    }

    const del = url.match(/^\/api\/tests\/([\w-]+)$/);
    if (req.method === "DELETE" && del) {
        saveTests(loadTests().filter(t => t.id !== del[1]));
        return sendJson(res, 200, { ok: true });
    }

    if (url === "/api/demo") {
        if (req.method === "POST") demoFixed = Boolean((await readJson(req)).fixed);
        return sendJson(res, 200, { fixed: demoFixed });
    }

    if (req.method === "GET" && url === "/api/status") {
        return sendJson(res, 200, { aiKey: Boolean(ai.API_KEY), model: ai.MODEL });
    }

    sendJson(res, 404, { error: "Not found" });
}

async function rerun(t) {
    t.lastRun = await runTest(t);
    t.history = [{ passed: t.lastRun.passed, ranAt: t.lastRun.ranAt }, ...(t.history || [])].slice(0, 20);
}

// ---------- Server ----------

const server = http.createServer(async (req, res) => {
    const url = decodeURIComponent(req.url.split("?")[0]);
    try {
        if (url.startsWith("/api/")) return await api(req, res, url);
        if (url.startsWith("/results/")) return serveStatic(res, "results", url.slice(9));
        if (url === "/demo") { res.writeHead(302, { Location: "/demo/" }); return res.end(); }
        if (url.startsWith("/demo/")) return serveStatic(res, "demo", url.slice(6));
        return serveStatic(res, "public", url.slice(1));
    } catch (e) {
        console.error(e);
        if (!res.headersSent) sendJson(res, 400, { error: e.message });
    }
});

if (require.main === module) {
    server.listen(PORT, "127.0.0.1", () => {
        console.log(`BugHunter AI running at http://localhost:${PORT}`);
        console.log(`Demo shop (with deliberate bugs): http://localhost:${PORT}/demo/`);
        console.log("AI key set:", Boolean(ai.API_KEY), "| model:", ai.MODEL);
    });
}

module.exports = { server };
