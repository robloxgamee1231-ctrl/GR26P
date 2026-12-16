import { buildPcLauncherScript, inspectApkBlob, inspectPcZipBlob } from "./lib/inspect.js";
import { patchAndSignApkBlob } from "./lib/patcher.js";
import { createDefaultKeymap, GAME_JOLT_META } from "./lib/presets.js";

const $ = (id) => document.getElementById(id);

let currentApkFile = null;
let bridgeDexBytes = null;
let bridgeDexReady = false;
let keymap = createDefaultKeymap();
let bgImage = null;
let lastPcExe = GAME_JOLT_META.pc.executablePath;
let lastPcReport = null;

// --- Tabs ---
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    $(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

// --- Load same-origin compiled gr26p-bridge.dex ---
async function loadBridgeDex() {
  const pill = $("bridge-status");
  try {
    const resp = await fetch("./gr26p-bridge.dex", { cache: "no-cache" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const bytes = new Uint8Array(await resp.arrayBuffer());
    if (bytes.length < 112 || new TextDecoder("ascii").decode(bytes.subarray(0, 4)) !== "dex\n") {
      throw new Error("Invalid DEX magic");
    }
    bridgeDexBytes = bytes;
    bridgeDexReady = true;
    pill.textContent = `DEX ready (${(bytes.length / 1024).toFixed(1)} KB)`;
    pill.className = "pill ok";
  } catch (e) {
    bridgeDexReady = false;
    pill.textContent = "DEX missing (manifest patch still works)";
    pill.className = "pill err";
    console.warn("Could not load ./gr26p-bridge.dex:", e);
  }
  updatePatchButton();
}

function updatePatchButton() {
  const wantBridge = $("opt-inject-bridge").checked;
  $("btn-patch").disabled = !currentApkFile || (wantBridge && !bridgeDexReady);
}

// --- Drag & drop helper ---
function bindDropzone(zoneEl, inputEl, onFile) {
  ["dragenter", "dragover"].forEach((ev) =>
    zoneEl.addEventListener(ev, (e) => {
      e.preventDefault();
      zoneEl.classList.add("dragover");
    })
  );
  ["dragleave", "drop"].forEach((ev) =>
    zoneEl.addEventListener(ev, (e) => {
      e.preventDefault();
      zoneEl.classList.remove("dragover");
    })
  );
  zoneEl.addEventListener("drop", (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) onFile(file);
  });
  inputEl.addEventListener("change", () => {
    const file = inputEl.files?.[0];
    if (file) onFile(file);
  });
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// --- Mobile APK handling ---
async function handleApkFile(file) {
  currentApkFile = file;
  const repEl = $("apk-report");
  repEl.className = "report";
  repEl.textContent = `Inspecting ${file.name} (${(file.size / 1048576).toFixed(1)} MiB)...`;
  try {
    const info = await inspectApkBlob(file);
    const m = info.manifest || {};
    const lines = [
      `File: ${file.name} (${info.sizeBytes.toLocaleString()} B) ${info.matchesMobileV1853Size ? "[matches Game Jolt V.1.8.53 size]" : ""}`,
      `Package: ${m.package || "?"}  version=${m.versionName || "?"} (${m.versionCode ?? "?"})`,
      `SDK: min=${m.minSdkVersion ?? "?"}  target=${m.targetSdkVersion ?? "?"}`,
      `Launcher: ${m.launcher ? `${m.launcher.name} (ori=${m.launcher.screenOrientation}, resizeable=${m.launcher.resizeableActivity})` : "not found"}`,
      `ABIs: ${JSON.stringify(info.abis)} (x86_64=${info.hasX86_64})`,
      `Unity: version=${info.unityVersion || "?"}  backend=${info.backend}  DEX=${info.dexCount}  services=${info.servicesCount}`,
      info.metaInfo ? `global-metadata.dat: magic=${info.metaInfo.magicHex} v=${info.metaInfo.version ?? "?"} encrypted=${info.metaInfo.encrypted}` : "global-metadata.dat: none",
      `Alignment issues to fix: ${info.alignmentIssues}  |  GR26P already present: ${info.bridgePresent}`,
    ];
    if (info.manifestError) lines.push(`Manifest ERROR: ${info.manifestError}`);
    if (!info.hasX86_64 && Object.keys(info.abis).length > 0) {
      lines.push("Note: ARM-only native libs; Intel/AMD Chromebooks use ARCVM ARM translation.");
    }
    if (m.minSdkVersion !== null && m.minSdkVersion < 24) {
      lines.push("Note: Signed with APK Signature Scheme v2 (supported on Android 7.0+ / all ChromeOS ARCVM builds).");
    }
    repEl.textContent = lines.join("\n");
  } catch (e) {
    repEl.textContent = `Inspection error: ${e.message || e}`;
  }
  updatePatchButton();
}

bindDropzone($("apk-drop"), $("apk-input"), handleApkFile);
$("opt-inject-bridge").addEventListener("change", updatePatchButton);

$("btn-patch").addEventListener("click", async () => {
  if (!currentApkFile) return;
  const statusEl = $("patch-status");
  const btn = $("btn-patch");
  btn.disabled = true;
  statusEl.className = "status muted";
  try {
    const injectBridge = $("opt-inject-bridge").checked;
    const res = await patchAndSignApkBlob({
      apkBlob: currentApkFile,
      bridgeDexBytes: injectBridge ? bridgeDexBytes : null,
      keymap: injectBridge ? keymap : null,
      orientation: $("opt-orientation").value,
      soAlign: parseInt($("opt-align").value, 10),
      onProgress: (msg) => {
        statusEl.textContent = msg;
      },
    });
    const outName = currentApkFile.name.replace(/\.apk$/i, "") + "-chromebook.apk";
    triggerDownload(res.blob, outName);
    statusEl.className = "status ok";
    statusEl.textContent =
      `Downloaded ${outName} (${(res.blob.size / 1048576).toFixed(1)} MiB) — ` +
      `${res.manifestChanges.length} manifest edits, DEX=${res.injectedDex || "none"}, ` +
      `stripped ${res.droppedSigsCount} old sig(s), kept ${res.preservedServicesCount} service file(s).`;
  } catch (e) {
    statusEl.className = "status err";
    statusEl.textContent = `Failed: ${e.message || e}`;
    console.error(e);
  } finally {
    updatePatchButton();
  }
});

// --- PC V.1.7.7 Inspector & File Breakdown ---
function fmtMiB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

async function handlePcFile(file) {
  const repEl = $("pc-report");
  repEl.className = "report";
  repEl.textContent = `Inspecting ${file.name} directory & headers (low-memory slice read)...`;
  lastPcReport = null;
  $("btn-dl-pc-json").disabled = true;
  try {
    const info = await inspectPcZipBlob(file);
    lastPcReport = { fileName: file.name, ...info };
    if (info.executable) lastPcExe = info.executable;
    $("btn-dl-pc-json").disabled = false;

    const lines = [
      `File: ${file.name} (${info.sizeBytes.toLocaleString()} B, ${fmtMiB(info.totalUncompressedBytes)} uncompressed) ${info.matchesPcV177Size ? "[matches Game Jolt PC V.1.7.7 size]" : ""}`,
      `Entries: ${info.entryCount}   Executable: ${info.executable || "not found"}   PE: ${info.pe ? `${info.pe.machine} (${info.pe.bits}-bit)` : "unavailable"}`,
      `Unity: version=${info.unityVersion || "?"}   backend=${info.backend}${info.metaInfo ? `   metadata=${info.metaInfo.magicHex} v${info.metaInfo.version ?? "?"} (encrypted=${info.metaInfo.encrypted})` : ""}`,
    ];
    if (info.appInfo && (info.appInfo.company || info.appInfo.product)) {
      lines.push(`App Info: ${info.appInfo.company} / ${info.appInfo.product}`);
    }
    if (info.bootConfig && Object.keys(info.bootConfig).length > 0) {
      lines.push(`boot.config: ${Object.entries(info.bootConfig).slice(0, 8).map(([k, v]) => `${k}=${v}`).join(", ")}`);
    }
    if (info.scriptingAssemblies.length > 0) {
      lines.push(`ScriptingAssemblies (${info.scriptingAssemblies.length}): ${info.scriptingAssemblies.slice(0, 12).join(", ")}${info.scriptingAssemblies.length > 12 ? " ..." : ""}`);
    }
    lines.push("", "Breakdown (what ports vs. what needs Wine64/Box64):");
    for (const [cat, bucket] of Object.entries(info.categories)) {
      if (bucket.count === 0) continue;
      lines.push(`  - ${cat.padEnd(16)} ${String(bucket.count).padStart(4)} file(s)  ${fmtMiB(bucket.bytes).padStart(10)}  | ${bucket.portability}`);
    }
    if (info.largestFiles.length > 0) {
      lines.push("", "Largest files:");
      for (const f of info.largestFiles.slice(0, 8)) {
        lines.push(`  - ${fmtMiB(f.bytes).padStart(10)} [${f.category}] ${f.path}`);
      }
    }
    lines.push(
      "",
      `Port Plan: portable data=${fmtMiB(info.portPlan.portableAssetBytes)} | Windows-only binaries=${fmtMiB(info.portPlan.wineOnlyBinaryBytes)} | Wine64/Box64 ready=${info.portPlan.chromebookRunnableViaWine ? "YES" : "CHECK"} | /unity/ compatible=${info.portPlan.unityLabCompatible ? "YES" : "NO"}`
    );
    repEl.textContent = lines.join("\n");
  } catch (e) {
    repEl.textContent = `Inspection error: ${e.message || e}`;
  }
}

bindDropzone($("pc-drop"), $("pc-input"), handlePcFile);
$("btn-dl-pc-launcher").addEventListener("click", () => {
  const sh = buildPcLauncherScript(lastPcExe);
  triggerDownload(new Blob([sh], { type: "text/x-shellscript" }), "port_gr26p_pc_v177.sh");
});
$("btn-dl-pc-json").addEventListener("click", () => {
  if (!lastPcReport) return;
  triggerDownload(new Blob([JSON.stringify(lastPcReport, null, 2)], { type: "application/json" }), "gr26p_pc_breakdown.json");
});

// --- Visual Drag-and-Drop HUD Calibrator ---
const canvas = $("map-canvas");
const ctx = canvas.getContext("2d");
let dragTarget = null;
let dragLast = null;

function keyLabel(btn) {
  const k = btn.keys[0] || "?";
  if (k === "SPACE") return "SPC";
  if (k === "ESCAPE") return "ESC";
  if (k === "MOUSE_LEFT") return "LMB";
  return k;
}

function drawCanvas() {
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);

  if (bgImage) {
    ctx.drawImage(bgImage, 0, 0, w, h);
    ctx.fillStyle = "rgba(0,0,0,0.32)";
    ctx.fillRect(0, 0, w, h);
  } else {
    ctx.fillStyle = "#0a0f16";
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = "rgba(148,163,184,0.12)";
    ctx.lineWidth = 1;
    for (let x = 0; x < w; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke(); }
    for (let y = 0; y < h; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke(); }
  }

  // Look zone
  const lz = keymap.mouse.look_zone;
  const lx = lz.left * w, ly = lz.top * h, lw = (lz.right - lz.left) * w, lh = (lz.bottom - lz.top) * h;
  ctx.fillStyle = "rgba(56,189,248,0.14)";
  ctx.fillRect(lx, ly, lw, lh);
  ctx.save();
  ctx.setLineDash([8, 6]);
  ctx.strokeStyle = "#38bdf8";
  ctx.lineWidth = 2;
  ctx.strokeRect(lx, ly, lw, lh);
  ctx.restore();
  ctx.fillStyle = "#bae6fd";
  ctx.font = "600 13px system-ui, sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("MOUSE LOOK ZONE", lx + lw / 2, ly + 20);
  ctx.fillStyle = "#38bdf8";
  ctx.beginPath(); ctx.arc(lx + lw, ly + lh, 10, 0, Math.PI * 2); ctx.fill();

  // Joystick
  const jx = keymap.joystick.center_x * w;
  const jy = keymap.joystick.center_y * h;
  const jr = keymap.joystick.radius * Math.min(w, h);
  ctx.fillStyle = "rgba(74,222,128,0.16)";
  ctx.beginPath(); ctx.arc(jx, jy, jr, 0, Math.PI * 2); ctx.fill();
  ctx.save();
  ctx.setLineDash([7, 5]);
  ctx.strokeStyle = "#4ade80";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.restore();
  ctx.fillStyle = "#16a34a";
  ctx.beginPath(); ctx.arc(jx, jy, 18, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = "#fff";
  ctx.font = "700 11px system-ui, sans-serif";
  ctx.fillText("WASD", jx, jy + 4);
  ctx.fillStyle = "#86efac";
  ctx.beginPath(); ctx.arc(jx + jr, jy, 8, 0, Math.PI * 2); ctx.fill();

  // Buttons
  const br = 20;
  for (const b of keymap.buttons) {
    const bx = b.x * w, by = b.y * h;
    ctx.fillStyle = b.verified_position ? "rgba(245,158,11,0.9)" : "rgba(245,158,11,0.72)";
    ctx.beginPath(); ctx.arc(bx, by, br, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#fff";
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = "#0b111b";
    ctx.font = "700 11px system-ui, sans-serif";
    ctx.fillText(keyLabel(b), bx, by + 4);
    ctx.fillStyle = "#e2e8f0";
    ctx.font = "600 10px system-ui, sans-serif";
    ctx.fillText(b.id, bx, by + br + 12);
  }
}

function canvasPos(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) / r.width) * canvas.width,
    y: ((e.clientY - r.top) / r.height) * canvas.height,
  };
}

function dist(x1, y1, x2, y2) {
  return Math.hypot(x1 - x2, y1 - y2);
}

canvas.addEventListener("pointerdown", (e) => {
  const p = canvasPos(e);
  const w = canvas.width, h = canvas.height;
  dragTarget = null;
  for (let i = keymap.buttons.length - 1; i >= 0; i--) {
    if (dist(p.x, p.y, keymap.buttons[i].x * w, keymap.buttons[i].y * h) <= 24) {
      dragTarget = { type: "btn", idx: i };
      break;
    }
  }
  if (!dragTarget) {
    const jx = keymap.joystick.center_x * w, jy = keymap.joystick.center_y * h;
    const jr = keymap.joystick.radius * Math.min(w, h);
    if (dist(p.x, p.y, jx + jr, jy) <= 16) dragTarget = { type: "joy_r" };
    else if (dist(p.x, p.y, jx, jy) <= 24) dragTarget = { type: "joy_c" };
  }
  if (!dragTarget) {
    const lz = keymap.mouse.look_zone;
    if (dist(p.x, p.y, lz.right * w, lz.bottom * h) <= 18) dragTarget = { type: "look_r" };
    else if (p.x >= lz.left * w && p.x <= lz.right * w && p.y >= lz.top * h && p.y <= lz.bottom * h) {
      dragTarget = { type: "look_m" };
    }
  }
  dragLast = p;
  if (dragTarget) canvas.setPointerCapture(e.pointerId);
});

canvas.addEventListener("pointermove", (e) => {
  if (!dragTarget) return;
  const p = canvasPos(e);
  const w = canvas.width, h = canvas.height;
  const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
  if (dragTarget.type === "btn") {
    const b = keymap.buttons[dragTarget.idx];
    b.x = Number(clamp(p.x / w).toFixed(3));
    b.y = Number(clamp(p.y / h).toFixed(3));
    b.verified_position = true;
    keymap.calibrated = true;
  } else if (dragTarget.type === "joy_c") {
    keymap.joystick.center_x = Number(clamp(p.x / w).toFixed(3));
    keymap.joystick.center_y = Number(clamp(p.y / h).toFixed(3));
    keymap.calibrated = true;
  } else if (dragTarget.type === "joy_r") {
    const r = dist(p.x, p.y, keymap.joystick.center_x * w, keymap.joystick.center_y * h);
    keymap.joystick.radius = Number(clamp(r / Math.min(w, h), 0.03, 0.45).toFixed(3));
  } else if (dragTarget.type === "look_r") {
    const lz = keymap.mouse.look_zone;
    lz.right = Number(clamp(p.x / w, lz.left + 0.12, 1).toFixed(3));
    lz.bottom = Number(clamp(p.y / h, lz.top + 0.12, 1).toFixed(3));
  } else if (dragTarget.type === "look_m") {
    const lz = keymap.mouse.look_zone;
    const lw = lz.right - lz.left, lh = lz.bottom - lz.top;
    const dx = (p.x - dragLast.x) / w, dy = (p.y - dragLast.y) / h;
    lz.left = Number(clamp(lz.left + dx, 0, 1 - lw).toFixed(3));
    lz.top = Number(clamp(lz.top + dy, 0, 1 - lh).toFixed(3));
    lz.right = Number((lz.left + lw).toFixed(3));
    lz.bottom = Number((lz.top + lh).toFixed(3));
  }
  dragLast = p;
  drawCanvas();
});

["pointerup", "pointercancel"].forEach((ev) => canvas.addEventListener(ev, () => { dragTarget = null; }));

$("shot-input").addEventListener("change", (e) => {
  const f = e.target.files?.[0];
  if (!f) return;
  const img = new Image();
  img.onload = () => { bgImage = img; drawCanvas(); };
  img.src = URL.createObjectURL(f);
});

$("btn-reset-map").addEventListener("click", () => {
  keymap = createDefaultKeymap();
  $("opt-sx").value = String(keymap.mouse.sensitivity_x);
  $("opt-sy").value = String(keymap.mouse.sensitivity_y);
  $("val-sx").textContent = keymap.mouse.sensitivity_x.toFixed(1);
  $("val-sy").textContent = keymap.mouse.sensitivity_y.toFixed(1);
  $("opt-invert-y").checked = keymap.mouse.invert_y;
  $("opt-hints").checked = keymap.overlay.show_key_hints;
  drawCanvas();
});

$("opt-sx").addEventListener("input", (e) => {
  keymap.mouse.sensitivity_x = parseFloat(e.target.value);
  $("val-sx").textContent = keymap.mouse.sensitivity_x.toFixed(1);
});
$("opt-sy").addEventListener("input", (e) => {
  keymap.mouse.sensitivity_y = parseFloat(e.target.value);
  $("val-sy").textContent = keymap.mouse.sensitivity_y.toFixed(1);
});
$("opt-invert-y").addEventListener("change", (e) => { keymap.mouse.invert_y = e.target.checked; });
$("opt-hints").addEventListener("change", (e) => { keymap.overlay.show_key_hints = e.target.checked; });
$("btn-dl-keymap").addEventListener("click", () => {
  triggerDownload(new Blob([JSON.stringify(keymap, null, 2)], { type: "application/json" }), "gr26p_keymap.json");
});

drawCanvas();
loadBridgeDex();
