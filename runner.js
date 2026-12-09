// runner.js - runs a test (a list of safe steps) in a real browser with Playwright.
// The AI never writes code that we execute: it only picks steps from the list below,
// and this file decides what each step does.

const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const RESULTS_DIR = path.join(__dirname, "results");
const STEP_TIMEOUT = 5000;

const ACTIONS = [
    "goto", "click", "fill", "press",
    "expectVisible", "expectHidden", "expectText", "expectUrlContains",
    "expectTitleContains", "expectNoConsoleErrors", "expectStatusOk"
];

// Turn a target description into a Playwright locator.
function locate(page, t) {
    if (!t || typeof t !== "object") throw new Error("Step has no target");
    const v = String(t.value || "");
    switch (t.by) {
        case "role": return page.getByRole(v, t.name ? { name: String(t.name) } : {}).first();
        case "text": return page.getByText(v).first();
        case "label": return page.getByLabel(v).first();
        case "placeholder": return page.getByPlaceholder(v).first();
        case "testid": return page.getByTestId(v).first();
        case "css": return page.locator(v).first();
        default: throw new Error("Unknown target type: " + t.by);
    }
}

function describeTarget(t) {
    if (!t) return "";
    return t.by === "role" ? `${t.value}${t.name ? ' "' + t.name + '"' : ""}` : `${t.by} "${t.value}"`;
}

// Human-readable line for a step (shown in the UI and the report).
function describeStep(s) {
    switch (s.action) {
        case "goto": return `Open ${s.url}`;
        case "click": return `Click ${describeTarget(s.target)}`;
        case "fill": return `Type "${s.value}" into ${describeTarget(s.target)}`;
        case "press": return `Press ${s.key}`;
        case "expectVisible": return `Check ${describeTarget(s.target)} is visible`;
        case "expectHidden": return `Check ${describeTarget(s.target)} is not visible`;
        case "expectText": return `Check ${s.target ? describeTarget(s.target) : "page"} contains "${s.text}"`;
        case "expectUrlContains": return `Check URL contains "${s.text}"`;
        case "expectTitleContains": return `Check title contains "${s.text}"`;
        case "expectNoConsoleErrors": return "Check there are no console errors";
        case "expectStatusOk": return "Check the page loaded with HTTP 2xx";
        default: return s.action;
    }
}

async function runStep(page, s, ctx) {
    const { expect } = require("playwright/test");
    switch (s.action) {
        case "goto": {
            const res = await page.goto(s.url, { timeout: 15000, waitUntil: "load" });
            ctx.lastStatus = res ? res.status() : 0;
            return;
        }
        case "click": return locate(page, s.target).click({ timeout: STEP_TIMEOUT });
        case "fill": return locate(page, s.target).fill(String(s.value ?? ""), { timeout: STEP_TIMEOUT });
        case "press": return page.keyboard.press(String(s.key));
        case "expectVisible": return expect(locate(page, s.target)).toBeVisible({ timeout: STEP_TIMEOUT });
        case "expectHidden": return expect(locate(page, s.target)).toBeHidden({ timeout: STEP_TIMEOUT });
        case "expectText": {
            const where = s.target ? locate(page, s.target) : page.locator("body");
            return expect(where).toContainText(String(s.text), { timeout: STEP_TIMEOUT });
        }
        case "expectUrlContains":
            return expect(page).toHaveURL(new RegExp(escapeRegex(String(s.text))), { timeout: STEP_TIMEOUT });
        case "expectTitleContains":
            return expect(page).toHaveTitle(new RegExp(escapeRegex(String(s.text))), { timeout: STEP_TIMEOUT });
        case "expectNoConsoleErrors":
            if (ctx.consoleErrors.length) throw new Error("Console errors: " + ctx.consoleErrors.slice(0, 3).join(" | "));
            return;
        case "expectStatusOk":
            if (!(ctx.lastStatus >= 200 && ctx.lastStatus < 300)) throw new Error("Page returned HTTP " + ctx.lastStatus);
            return;
        default:
            throw new Error("Action not allowed: " + s.action);
    }
}

function escapeRegex(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Shorten Playwright's long error messages to the useful first lines.
function shortError(err) {
    return String(err && err.message || err)
        .replace(/\u001b\[[0-9;]*m/g, "")
        .split("\n").filter(l => l.trim()).slice(0, 3).join(" — ")
        .slice(0, 400);
}

async function runTest(test) {
    fs.mkdirSync(RESULTS_DIR, { recursive: true });
    const started = Date.now();
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const ctx = { consoleErrors: [], lastStatus: 0 };
    page.on("console", m => { if (m.type() === "error") ctx.consoleErrors.push(m.text()); });
    page.on("pageerror", e => ctx.consoleErrors.push(e.message));

    const steps = [];
    let passed = true;
    for (const s of test.steps) {
        const t0 = Date.now();
        try {
            await runStep(page, s, ctx);
            steps.push({ text: describeStep(s), ok: true, ms: Date.now() - t0 });
        } catch (err) {
            steps.push({ text: describeStep(s), ok: false, ms: Date.now() - t0, error: shortError(err) });
            passed = false;
            break; // stop at the first failing step, like Playwright does
        }
    }

    const shot = `${test.id}-${Date.now()}.png`;
    try { await page.screenshot({ path: path.join(RESULTS_DIR, shot) }); } catch { /* page may be gone */ }
    await browser.close();

    return {
        passed,
        steps,
        screenshot: fs.existsSync(path.join(RESULTS_DIR, shot)) ? "/results/" + shot : null,
        durationMs: Date.now() - started,
        ranAt: new Date().toISOString()
    };
}

// Read the page's structure (accessibility tree) so the AI can see real buttons, fields and text.
async function snapshotPage(url) {
    const browser = await chromium.launch();
    try {
        const page = await browser.newPage();
        const res = await page.goto(url, { timeout: 15000, waitUntil: "load" });
        const snap = await page.locator("body").ariaSnapshot();
        return {
            status: res ? res.status() : 0,
            title: await page.title(),
            snapshot: snap.slice(0, 8000)
        };
    } finally {
        await browser.close();
    }
}

module.exports = { runTest, snapshotPage, describeStep, ACTIONS };
