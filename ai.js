// ai.js - asks an AI model (via OpenRouter) to turn a bug report into a test.
// The AI sees the real page structure, then returns steps in a fixed JSON format.

const fs = require("fs");
const path = require("path");
const { ACTIONS } = require("./runner");

const MODEL = process.env.OPENROUTER_MODEL || "openrouter/auto";
const MAX_STEPS = 25;

function loadKey() {
    let key = (process.env.OPENROUTER_API_KEY || "").trim();
    const file = path.join(__dirname, "key.txt");
    if (!key && fs.existsSync(file)) key = fs.readFileSync(file, "utf8").replace(/^﻿/, "").trim();
    return key.replace(/^["']|["']$/g, "");
}
const API_KEY = loadKey();

function buildPrompt(bug, page) {
    return `You are a QA automation engineer. Turn this bug report into an automated browser test.

The test must check the EXPECTED (correct) behaviour, so it FAILS while the bug exists
and PASSES once the bug is fixed.

Bug report
- Page URL: ${bug.url}
- What goes wrong: ${bug.description}
- What should happen: ${bug.expected}

The page currently looks like this (title "${page.title}", HTTP ${page.status}).
Accessibility snapshot - use these exact roles, names and texts for targets:
${page.snapshot}

Reply with ONLY a JSON object, no other text:
{
  "title": "short test name, max 10 words",
  "steps": [ ... ]
}
The first step must be {"action":"goto","url":"${bug.url}"}.
Allowed actions (use nothing else):
- {"action":"goto","url":"..."}
- {"action":"click","target":T}
- {"action":"fill","target":T,"value":"..."}
- {"action":"press","key":"Enter"}
- {"action":"expectVisible","target":T}
- {"action":"expectHidden","target":T}
- {"action":"expectText","text":"...","target":T}   (target optional = whole page)
- {"action":"expectUrlContains","text":"..."}
- {"action":"expectTitleContains","text":"..."}
- {"action":"expectNoConsoleErrors"}
- {"action":"expectStatusOk"}
T is one of:
- {"by":"role","value":"button","name":"Add to cart"}   (prefer this)
- {"by":"label","value":"Password"}
- {"by":"placeholder","value":"Search"}
- {"by":"text","value":"Welcome"}
- {"by":"testid","value":"cart-count"}
- {"by":"css","value":"#cart-count"}   (last resort)
Use at most ${MAX_STEPS} steps and end with at least one expect step.`;
}

// Check every step the AI returned. Anything unexpected is rejected, never executed.
function validateTest(data, bugUrl) {
    if (!data || !Array.isArray(data.steps) || !data.steps.length) throw new Error("AI returned no steps");
    const steps = data.steps.slice(0, MAX_STEPS).map((s, i) => {
        if (!s || !ACTIONS.includes(s.action)) throw new Error(`Step ${i + 1}: action not allowed (${s && s.action})`);
        const clean = { action: s.action };
        if (s.action === "goto") {
            const u = new URL(String(s.url || bugUrl));
            if (!/^https?:$/.test(u.protocol)) throw new Error(`Step ${i + 1}: only http/https pages`);
            clean.url = u.href;
        }
        if (s.target) {
            const by = String(s.target.by || "");
            if (!["role", "text", "label", "placeholder", "testid", "css"].includes(by)) {
                throw new Error(`Step ${i + 1}: bad target type ${by}`);
            }
            clean.target = { by, value: String(s.target.value || "").slice(0, 200) };
            if (s.target.name) clean.target.name = String(s.target.name).slice(0, 200);
        }
        if (["click", "fill", "expectVisible", "expectHidden"].includes(s.action) && !clean.target) {
            throw new Error(`Step ${i + 1}: ${s.action} needs a target`);
        }
        if (s.value !== undefined) clean.value = String(s.value).slice(0, 500);
        if (s.text !== undefined) clean.text = String(s.text).slice(0, 300);
        if (s.key !== undefined) clean.key = String(s.key).slice(0, 30);
        return clean;
    });
    if (steps[0].action !== "goto") steps.unshift({ action: "goto", url: bugUrl });
    return { title: String(data.title || "Bug regression test").slice(0, 120), steps };
}

function parseAiJson(text) {
    const cleaned = String(text).replace(/^```(?:json)?|```$/gm, "").trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error("AI reply had no JSON");
    return JSON.parse(match[0]);
}

async function generateTest(bug, page) {
    if (!API_KEY) throw new Error("No OpenRouter key (put it in key.txt)");
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: { Authorization: "Bearer " + API_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
            model: MODEL,
            messages: [{ role: "user", content: buildPrompt(bug, page) }],
            temperature: 0
        }),
        signal: AbortSignal.timeout(60000)
    });
    if (!res.ok) throw new Error("AI service error " + res.status);
    const reply = await res.json();
    const test = validateTest(parseAiJson(reply.choices[0].message.content), bug.url);
    test.model = reply.model || MODEL;
    return test;
}

// Write the same test as real Playwright Test code - students can copy it into a .spec.js file.
function toPlaywrightCode(test) {
    const q = s => JSON.stringify(String(s));
    const loc = t => {
        switch (t.by) {
            case "role": return `page.getByRole(${q(t.value)}${t.name ? `, { name: ${q(t.name)} }` : ""})`;
            case "text": return `page.getByText(${q(t.value)})`;
            case "label": return `page.getByLabel(${q(t.value)})`;
            case "placeholder": return `page.getByPlaceholder(${q(t.value)})`;
            case "testid": return `page.getByTestId(${q(t.value)})`;
            default: return `page.locator(${q(t.value)})`;
        }
    };
    const lines = test.steps.map(s => {
        switch (s.action) {
            case "goto": return `  const response = await page.goto(${q(s.url)});`;
            case "click": return `  await ${loc(s.target)}.first().click();`;
            case "fill": return `  await ${loc(s.target)}.first().fill(${q(s.value)});`;
            case "press": return `  await page.keyboard.press(${q(s.key)});`;
            case "expectVisible": return `  await expect(${loc(s.target)}.first()).toBeVisible();`;
            case "expectHidden": return `  await expect(${loc(s.target)}.first()).toBeHidden();`;
            case "expectText": return `  await expect(${s.target ? loc(s.target) + ".first()" : 'page.locator("body")'}).toContainText(${q(s.text)});`;
            case "expectUrlContains": return `  await expect(page).toHaveURL(new RegExp(${q(s.text)}));`;
            case "expectTitleContains": return `  await expect(page).toHaveTitle(new RegExp(${q(s.text)}));`;
            case "expectNoConsoleErrors": return `  expect(consoleErrors).toEqual([]);`;
            case "expectStatusOk": return `  expect(response.status()).toBeLessThan(300);`;
            default: return `  // ${s.action}`;
        }
    });
    const needsConsole = test.steps.some(s => s.action === "expectNoConsoleErrors");
    return `const { test, expect } = require("@playwright/test");

test(${q(test.title)}, async ({ page }) => {
${needsConsole ? '  const consoleErrors = [];\n  page.on("console", m => { if (m.type() === "error") consoleErrors.push(m.text()); });\n' : ""}${lines.join("\n")}
});
`;
}

module.exports = { generateTest, validateTest, parseAiJson, toPlaywrightCode, buildPrompt, API_KEY, MODEL };
