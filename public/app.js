// app.js - BugHunter AI page logic.

const $ = id => document.getElementById(id);

const EXAMPLES = [
    { description: "Clicking 'Add to cart' on Laptop does not change the cart count in the header",
      expected: "The cart count should show 1 after adding one item" },
    { description: "Login works with username demo and an empty password",
      expected: "An error 'Username and password are required' should appear and the user should not be logged in" },
    { description: "Searching for 'laptop' in lowercase finds no products",
      expected: "Search should not be case-sensitive; 'laptop' should find Laptop" }
];

function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

async function call(method, url, body) {
    const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
}

// ---------- 1. Report a bug ----------

async function reportBug() {
    const bug = { url: $("url").value.trim(), description: $("description").value.trim(), expected: $("expected").value.trim() };
    if (!bug.url || !bug.description || !bug.expected) {
        alert("Please fill in the page URL, what goes wrong and what should happen.");
        return;
    }
    const btn = $("report-btn");
    btn.disabled = true;
    const progress = $("progress");
    progress.classList.remove("hidden");
    const stages = ["🌐 Opening the page with Playwright…", "🤖 AI is writing the test…", "▶ Running the test in Chromium…"];
    let i = 0;
    progress.textContent = stages[0];
    const timer = setInterval(() => { if (i < stages.length - 1) progress.textContent = stages[++i]; }, 4000);

    try {
        const test = await call("POST", "/api/report", bug);
        showResult(test);
        $("description").value = "";
        $("expected").value = "";
        loadSuite();
    } catch (err) {
        $("result-card").classList.remove("hidden");
        $("result").innerHTML = `<div class="banner fail">Could not create the test<small>${esc(err.message)}</small></div>`;
    } finally {
        clearInterval(timer);
        progress.classList.add("hidden");
        btn.disabled = false;
    }
}

function stepsHtml(test) {
    const run = test.lastRun;
    return test.stepsText.map((text, i) => {
        const r = run.steps[i];
        if (!r) return `<li class="skip">${esc(text)} <em>(not run)</em></li>`;
        return r.ok
            ? `<li class="ok">✅ ${esc(text)}</li>`
            : `<li class="fail">❌ ${esc(text)}<span class="err">${esc(r.error)}</span></li>`;
    }).join("");
}

function showResult(test) {
    const r = test.lastRun;
    const banner = r.passed
        ? `<div class="banner pass">✅ PASS — the page behaves as expected<small>The bug could not be reproduced (or it has been fixed). ${test.id} is saved as a regression test.</small></div>`
        : `<div class="banner fail">❌ FAIL — bug confirmed by automated test<small>${test.id} reproduces the bug and is saved in the regression suite. Re-run it after the fix.</small></div>`;
    $("result-card").classList.remove("hidden");
    $("result").innerHTML = `
        ${banner}
        <p><b>${esc(test.id)}: ${esc(test.title)}</b> · ran in ${(r.durationMs / 1000).toFixed(1)} s · AI: ${esc(test.model || "")}</p>
        <div class="grid">
            <div>
                <h3>Steps the AI planned</h3>
                <ol class="steps">${stepsHtml(test)}</ol>
                <details><summary>Show as Playwright code</summary><pre>${esc(test.code)}</pre></details>
            </div>
            <div>
                <h3>Screenshot at the end</h3>
                ${r.screenshot ? `<img class="shot" src="${esc(r.screenshot)}" alt="Screenshot of the page after the test">` : "<p>No screenshot</p>"}
            </div>
        </div>`;
    $("result-card").scrollIntoView({ behavior: "smooth" });
}

// ---------- 3. Regression suite ----------

function renderSuite(tests) {
    const passed = tests.filter(t => t.lastRun && t.lastRun.passed).length;
    $("suite-summary").innerHTML = tests.length
        ? `<b>${passed} / ${tests.length}</b> tests passing · <span class="fail-t">${tests.length - passed} open bug(s)</span>`
        : "No tests yet. Report a bug above and its test will appear here.";
    $("suite").innerHTML = tests.map(t => `
        <tr>
            <td>${esc(t.id)}</td>
            <td>${esc(t.title)}<br><small style="color:#94a3b8">${esc(t.description)}</small></td>
            <td class="${t.lastRun.passed ? "pass-t" : "fail-t"}">${t.lastRun.passed ? "PASS" : "FAIL"}<br><small style="color:#94a3b8;font-weight:normal">${esc(new Date(t.lastRun.ranAt).toLocaleString())}</small></td>
            <td class="dots">${(t.history || []).slice(0, 10).reverse().map(h => `<span class="${h.passed ? "p" : "f"}" title="${esc(new Date(h.ranAt).toLocaleString())}"></span>`).join("")}</td>
            <td>
                <button class="small" data-run="${esc(t.id)}">Run</button>
                <button class="small" data-view="${esc(t.id)}">View</button>
                <button class="small danger" data-del="${esc(t.id)}">✕</button>
            </td>
        </tr>`).join("");
    window.__tests = tests;
}

async function loadSuite() {
    renderSuite(await call("GET", "/api/tests"));
}

async function runAll() {
    const btn = $("run-all-btn");
    btn.disabled = true;
    btn.textContent = "Running…";
    try {
        const r = await call("POST", "/api/run-all");
        renderSuite(r.tests);
    } catch (err) {
        alert(err.message);
    } finally {
        btn.disabled = false;
        btn.textContent = "▶ Run all tests";
    }
}

$("suite").addEventListener("click", async e => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.view) return showResult(window.__tests.find(t => t.id === b.dataset.view));
    if (b.dataset.del) {
        if (!confirm("Delete " + b.dataset.del + " from the suite?")) return;
        await call("DELETE", "/api/tests/" + b.dataset.del);
        return loadSuite();
    }
    if (b.dataset.run) {
        b.disabled = true;
        b.textContent = "…";
        try {
            const t = await call("POST", `/api/tests/${b.dataset.run}/run`);
            showResult(t);
        } catch (err) { alert(err.message); }
        loadSuite();
    }
});

// ---------- Setup ----------

$("report-btn").onclick = reportBug;
$("run-all-btn").onclick = runAll;
document.querySelectorAll("[data-ex]").forEach(a => a.onclick = e => {
    e.preventDefault();
    const ex = EXAMPLES[a.dataset.ex];
    $("url").value = location.origin + "/demo/";
    $("description").value = ex.description;
    $("expected").value = ex.expected;
});
$("demo-fixed").onchange = e => call("POST", "/api/demo", { fixed: e.target.checked });

call("GET", "/api/status").then(s => {
    $("status").textContent = s.aiKey ? "AI ready · " + s.model : "No AI key (add key.txt)";
    $("status").className = "chip " + (s.aiKey ? "ok" : "bad");
});
call("GET", "/api/demo").then(s => { $("demo-fixed").checked = s.fixed; });
loadSuite();
