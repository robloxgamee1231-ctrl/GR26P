// Zero-dep headless Chrome smoke test (runs on GitHub Actions ubuntu-latest via built-in Node 22 WebSocket + CDP).
// Verifies /, /play/, and /unity/ load cleanly with zero console/page errors, DEX fetched, and real WebGL initialized.
// Usage: node tests/ci_chrome_smoke.mjs pages-dist

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { resolve } from "node:path";

const distDir = resolve(process.argv[2] || "pages-dist");
const port = 18123;
const cdpPort = 19222;

const server = spawn("python3", ["-m", "http.server", String(port), "--bind", "127.0.0.1", "-d", distDir], {
  stdio: "ignore",
});
const chromeBin = process.env.CHROME_BIN || "google-chrome";
const chrome = spawn(chromeBin, [
  "--headless=new",
  "--no-sandbox",
  "--disable-dev-shm-usage",
  "--use-gl=angle",
  "--use-angle=swiftshader",
  "--enable-unsafe-swiftshader",
  `--remote-debugging-port=${cdpPort}`,
  "about:blank",
], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForCdp() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${cdpPort}/json/version`);
      if (r.ok) return;
    } catch {}
    await sleep(250);
  }
  throw new Error("Timed out waiting for Chrome CDP");
}

async function openTab(url) {
  const r = await fetch(`http://127.0.0.1:${cdpPort}/json/new?${encodeURIComponent(url)}`, { method: "PUT" });
  return r.json();
}

async function evalInTab(wsUrl, expr) {
  return new Promise((resolveFn, rejectFn) => {
    const ws = new WebSocket(wsUrl);
    const errors = [];
    let msgId = 1;
    const send = (method, params = {}) => {
      const id = msgId++;
      ws.send(JSON.stringify({ id, method, params }));
      return id;
    };
    let evalId = -1;
    ws.addEventListener("open", () => {
      send("Runtime.enable");
      send("Log.enable");
      setTimeout(() => {
        evalId = send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
      }, 1600);
    });
    ws.addEventListener("message", (ev) => {
      const data = JSON.parse(ev.data);
      if (data.method === "Runtime.exceptionThrown") {
        errors.push(data.params.exceptionDetails?.text || "exception");
      } else if (data.method === "Log.entryAdded" && data.params.entry?.level === "error") {
        const text = data.params.entry.text || "";
        const url = data.params.entry.url || "";
        errors.push(url ? `${text} (${url})` : text);
      } else if (data.id === evalId) {
        ws.close();
        if (data.error) rejectFn(new Error(JSON.stringify(data.error)));
        else resolveFn({ value: data.result?.result?.value, errors });
      }
    });
    ws.addEventListener("error", rejectFn);
  });
}

try {
  await waitForCdp();
  const base = `http://127.0.0.1:${port}`;

  // 1. Studio page (/)
  const t1 = await openTab(`${base}/`);
  const r1 = await evalInTab(t1.webSocketDebuggerUrl, `document.getElementById("bridge-status")?.textContent || ""`);
  assert.deepEqual(r1.errors, [], `Console errors on /: ${r1.errors.join("; ")}`);
  assert.ok(r1.value.includes("DEX ready"), `Expected DEX ready badge on /, got: ${r1.value}`);
  console.log("PASS Chrome / :", r1.value);

  // 2. Playable WebGL House (/play/)
  const t2 = await openTab(`${base}/play/`);
  const r2 = await evalInTab(t2.webSocketDebuggerUrl, `(() => {
    const c = document.getElementById("gl-canvas");
    const glOk = Boolean(c && (c.getContext("webgl") || c.getContext("experimental-webgl")));
    document.getElementById("btn-play")?.click();
    return { glOk, dayHidden: document.getElementById("overlay-day")?.classList.contains("hidden") };
  })()`);
  assert.deepEqual(r2.errors, [], `Console errors on /play/: ${r2.errors.join("; ")}`);
  assert.equal(r2.value.glOk, true, "WebGL context failed on /play/");
  assert.equal(r2.value.dayHidden, false, "Day card should appear after clicking Play");
  console.log("PASS Chrome /play/ :", JSON.stringify(r2.value));

  // 3. Unity Port Lab (/unity/)
  const t3 = await openTab(`${base}/unity/`);
  const r3 = await evalInTab(t3.webSocketDebuggerUrl, `(() => {
    const c = document.getElementById("vp-canvas");
    return { glOk: Boolean(c && c.getContext("webgl")), hasLoadScene: Boolean(document.getElementById("btn-load-scene")) };
  })()`);
  assert.deepEqual(r3.errors, [], `Console errors on /unity/: ${r3.errors.join("; ")}`);
  assert.equal(r3.value.glOk, true, "WebGL context failed on /unity/");
  assert.equal(r3.value.hasLoadScene, true);
  console.log("PASS Chrome /unity/ :", JSON.stringify(r3.value));
} finally {
  chrome.kill("SIGTERM");
  server.kill("SIGTERM");
  chrome.unref();
  server.unref();
}
