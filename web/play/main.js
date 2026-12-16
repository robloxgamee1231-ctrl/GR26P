import { HorrorAudio } from "./audio.js";
import { GameEngine } from "./engine.js";
import { HouseRenderer } from "./renderer.js";

const $ = (id) => document.getElementById(id);

const canvas = $("gl-canvas");
const eng = new GameEngine(Math.floor(Date.now() % 10000000));
const audio = new HorrorAudio();
let renderer = null;

try {
  renderer = new HouseRenderer(canvas);
} catch (err) {
  document.body.innerHTML = `<div style="padding:32px;font-family:sans-serif;color:#fff"><h1>WebGL Error</h1><p>${err.message}</p><a href="../" style="color:#38bdf8">Return to GR26P Studio</a></div>`;
  throw err;
}

const keys = new Set();
let pointerLocked = false;
let dragLooking = false;
let lastPointer = null;
let micStream = null;
let micAnalyser = null;
let micBuf = null;
let micCooldown = 0;

function lockPointer() {
  if (canvas.requestPointerLock) {
    try { canvas.requestPointerLock(); } catch {}
  }
}

document.addEventListener("pointerlockchange", () => {
  pointerLocked = document.pointerLockElement === canvas;
  if (!pointerLocked && eng.mode === "playing") {
    eng.mode = "paused";
    syncOverlays();
  }
});

canvas.addEventListener("mousedown", () => {
  audio.unlock();
  if (eng.mode === "playing" && !pointerLocked) {
    lockPointer();
    dragLooking = true;
  }
});
window.addEventListener("mouseup", () => { dragLooking = false; lastPointer = null; });
window.addEventListener("mousemove", (e) => {
  if (eng.mode !== "playing") return;
  if (pointerLocked) {
    eng.applyLook(e.movementX || 0, e.movementY || 0);
  } else if (dragLooking) {
    if (lastPointer) eng.applyLook(e.clientX - lastPointer.x, e.clientY - lastPointer.y, 0.0045);
    lastPointer = { x: e.clientX, y: e.clientY };
  }
});

async function toggleMic() {
  if (eng.micActive) {
    eng.micActive = false;
    if (micStream) micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
    micAnalyser = null;
    eng.showToast("Microphone alert OFF.");
    return;
  }
  try {
    micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    audio.unlock();
    const src = audio.ctx.createMediaStreamSource(micStream);
    micAnalyser = audio.ctx.createAnalyser();
    micAnalyser.fftSize = 256;
    micBuf = new Uint8Array(micAnalyser.frequencyBinCount);
    src.connect(micAnalyser);
    eng.micActive = true;
    eng.showToast("Microphone alert ON — loud noises attract her!");
  } catch {
    eng.showToast("Microphone unavailable or denied.");
  }
}

window.addEventListener("keydown", (e) => {
  const code = e.code;
  if (["Space", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(code)) {
    e.preventDefault();
  }
  keys.add(code);
  audio.unlock();
  if (e.repeat) return;

  if (code === "Escape") {
    if (eng.mode === "playing" || eng.mode === "paused") {
      eng.togglePause();
      if (eng.mode === "paused" && document.pointerLockElement) document.exitPointerLock();
      syncOverlays();
    }
    return;
  }
  if (code === "Tab" && eng.mode === "playing") {
    if (pointerLocked) document.exitPointerLock();
    else lockPointer();
    return;
  }
  if (code === "F3") {
    e.preventDefault();
    eng.toggleHud();
    return;
  }
  if (eng.mode !== "playing") return;

  if (code === "KeyE") eng.interact();
  else if (code === "KeyF") eng.useHeldItem();
  else if (code === "Space") eng.dropItem();
  else if (code === "KeyC" || code === "ControlLeft") eng.toggleCrouch();
  else if (code === "KeyR") eng.toggleHide();
  else if (code === "KeyL") eng.toggleLantern();
  else if (code === "KeyM") toggleMic();
});

window.addEventListener("keyup", (e) => keys.delete(e.code));

function syncOverlays() {
  $("overlay-title").classList.toggle("hidden", eng.mode !== "title");
  $("overlay-pause").classList.toggle("hidden", eng.mode !== "paused");
  $("overlay-day").classList.toggle("hidden", eng.mode !== "day_card");
  $("overlay-end").classList.toggle("hidden", eng.mode !== "escaped" && eng.mode !== "gameover");
  $("hud").classList.toggle("hidden", eng.mode !== "playing" || !eng.showHud);

  if (eng.mode === "day_card") {
    $("day-card-title").textContent = `Day ${eng.day}`;
    $("day-card-sub").textContent =
      eng.day === 1
        ? "Find Hammer, Pliers, Padlock Key & Safe Key to escape."
        : `${eng.maxDays - eng.day + 1} day(s) left. Door locks stay open.`;
  }
  if (eng.mode === "escaped" || eng.mode === "gameover") {
    if (document.pointerLockElement) document.exitPointerLock();
    $("end-title").textContent = eng.mode === "escaped" ? "You Escaped!" : "Game Over";
    const mins = Math.floor(eng.elapsed / 60);
    const secs = Math.floor(eng.elapsed % 60).toString().padStart(2, "0");
    $("end-sub").textContent =
      eng.mode === "escaped"
        ? `Escaped on Day ${eng.day} in ${mins}:${secs}.`
        : `All ${eng.maxDays} days elapsed after ${mins}:${secs}.`;
  }
}

function updateHud() {
  if (eng.mode !== "playing" || !eng.showHud) return;
  $("hud-day").textContent = `DAY ${eng.day} / ${eng.maxDays}`;
  $("hud-lantern").textContent = `L Lantern: ${eng.player.lanternOn ? "ON" : "OFF"}`;
  $("hud-lantern").className = `pill small ${eng.player.lanternOn ? "active" : ""}`;
  $("hud-crouch").textContent = eng.player.hiddenIn ? "R Hidden" : eng.player.crouching ? "C Crouch" : "C Stand";
  $("hud-crouch").className = `pill small ${eng.player.hiddenIn ? "active" : eng.player.crouching ? "active" : ""}`;
  $("hud-mic").textContent = `M Mic: ${eng.micActive ? "ON" : "OFF"}`;
  $("hud-mic").className = `pill small ${eng.micActive ? "alert" : ""}`;

  const held = eng.getHeldItem();
  $("hud-held").textContent = held ? `Hands: ${held.name}` : "Hands: Empty";

  $("hud-locks").innerHTML = [
    `<span class="lock-chip ${eng.locks.planks === 0 ? "done" : ""}">Planks ${2 - eng.locks.planks}/2</span>`,
    `<span class="lock-chip ${!eng.locks.wire ? "done" : ""}">Wire</span>`,
    `<span class="lock-chip ${!eng.locks.padlock ? "done" : ""}">Padlock</span>`,
    `<span class="lock-chip ${!eng.locks.masterKey ? "done" : ""}">Master Key</span>`,
  ].join("");

  const p = eng.prompt;
  $("crosshair").classList.toggle("hot", Boolean(p));
  $("prompt").classList.toggle("hidden", !p);
  if (p) $("prompt").textContent = `[${p.key}] ${p.text}`;

  $("toast").classList.toggle("hidden", !eng.toast);
  if (eng.toast) $("toast").textContent = eng.toast.text;

  const dist = eng.getGrannyDistance();
  const prox = Math.max(0, 1 - dist / 11.0);
  $("blood").style.opacity = String(Math.min(0.85, Math.max(eng.bloodAlpha, prox * prox * 0.45)));
}

function startFresh() {
  audio.unlock();
  eng.reset(Math.floor(Date.now() % 10000000));
  eng.startGame();
  syncOverlays();
  lockPointer();
}

$("btn-play").addEventListener("click", startFresh);
$("btn-restart-pause").addEventListener("click", startFresh);
$("btn-restart-end").addEventListener("click", startFresh);
$("btn-resume").addEventListener("click", () => {
  audio.unlock();
  eng.mode = "playing";
  syncOverlays();
  lockPointer();
});
$("btn-mute").addEventListener("click", () => {
  audio.muted = !audio.muted;
  $("btn-mute").textContent = `Mute Audio: ${audio.muted ? "ON" : "OFF"}`;
});

let lastTs = performance.now();
function loop(ts) {
  const dt = Math.min(0.05, (ts - lastTs) / 1000);
  lastTs = ts;

  const input = {
    forward: keys.has("KeyW") || keys.has("ArrowUp"),
    back: keys.has("KeyS") || keys.has("ArrowDown"),
    left: keys.has("KeyA") || keys.has("ArrowLeft"),
    right: keys.has("KeyD") || keys.has("ArrowRight"),
  };

  if (eng.micActive && micAnalyser && eng.mode === "playing") {
    micCooldown -= dt;
    micAnalyser.getByteTimeDomainData(micBuf);
    let peak = 0;
    for (let i = 0; i < micBuf.length; i++) peak = Math.max(peak, Math.abs(micBuf[i] - 128));
    if (peak > 36 && micCooldown <= 0) {
      micCooldown = 2.0;
      eng.alertGranny(eng.player.floor, eng.player.x, eng.player.z, 17.0, "mic");
      eng.showToast("She heard you through your mic!");
    }
  }

  const prevMode = eng.mode;
  eng.step(dt, input);
  for (const ev of eng.drainEvents()) audio.playEvent(ev);
  if (eng.mode === "playing") {
    audio.updateHeartbeat(dt, eng.getGrannyDistance(), eng.granny.state === "chase");
  }
  if (prevMode !== eng.mode) syncOverlays();
  updateHud();
  renderer.render(eng, ts / 1000);
  requestAnimationFrame(loop);
}

syncOverlays();
requestAnimationFrame(loop);
