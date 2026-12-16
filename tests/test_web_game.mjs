// Node.js 22 headless simulation tests for web/play/world.js + web/play/engine.js.
import assert from "node:assert/strict";

import { GameEngine } from "../web/play/engine.js";
import {
  CELL,
  createDoors,
  createItems,
  createProps,
  findPath,
  FLOOR_H,
  getCell,
  PATROL_POINTS,
  PLAYER_SPAWN,
  worldToCell,
} from "../web/play/world.js";

// 1. Every door must sit on a walkable '.' cell
for (const d of createDoors()) {
  const ch = getCell(d.floor, d.gx, d.gz);
  assert.equal(ch, ".", `Door ${d.id} at (${d.floor},${d.gx},${d.gz}) sits on '${ch}' instead of '.'`);
}
console.log("PASS all doors sit on open doorway cells");

// 2. Every prop & item spawn & patrol point sits on a non-wall cell and is BFS-reachable from PLAYER_SPAWN
const items = createItems(1071536);
assert.equal(items.length, 5);
for (const it of items) {
  const { gx, gz } = worldToCell(it.x, it.z);
  const ch = getCell(it.floor, gx, gz);
  assert.notEqual(ch, "#", `Item ${it.kind} spawned inside wall at (${it.floor},${gx},${gz})`);
  const p = findPath(PLAYER_SPAWN.floor, PLAYER_SPAWN.x, PLAYER_SPAWN.z, it.floor, it.x, it.z);
  assert.ok(p.length > 0, `Item ${it.kind} at (${it.floor},${it.x},${it.z}) unreachable from PLAYER_SPAWN`);
}
for (const pt of PATROL_POINTS) {
  const p = findPath(PLAYER_SPAWN.floor, PLAYER_SPAWN.x, PLAYER_SPAWN.z, pt.floor, pt.x, pt.z);
  assert.ok(p.length > 0, `Patrol point (${pt.floor},${pt.x},${pt.z}) unreachable from PLAYER_SPAWN`);
}
const frontPath = findPath(PLAYER_SPAWN.floor, PLAYER_SPAWN.x, PLAYER_SPAWN.z, 0, 11.0, 17.0);
assert.ok(frontPath.length > 4, "Front door foyer must be reachable from upstairs bedroom via stairs");
console.log("PASS multi-floor BFS reachability (items, patrol points, stairs, front door)");

// 3. Verify Granny can pathfind from Floor 0 foyer UP stairs to Floor 1 bedroom
const grannyUp = findPath(0, 11.0, 15.8, 1, PLAYER_SPAWN.x, PLAYER_SPAWN.z);
assert.ok(grannyUp.length > 5 && grannyUp.some((n) => n.floor === 1), "Granny must pathfind up stairs");
console.log("PASS Granny multi-floor stair pathfinding");

// 4. Simulation: startGame -> day_card -> playing -> crouch & movement & trap
const eng = new GameEngine(1071536);
eng.startGame();
assert.equal(eng.mode, "day_card");
for (let i = 0; i < 60; i++) eng.step(0.05);
assert.equal(eng.mode, "playing");

eng.toggleCrouch();
assert.equal(eng.player.crouching, true);
const z0 = eng.player.z;
eng.step(0.05, { forward: true });
assert.ok(eng.player.z < z0, "Player facing yaw=0 moves north (-Z)");

// 5. Verify noise-alerting Drop lures Granny into 'investigate'
eng.granny.state = "patrol";
eng.granny.floor = 0;
eng.granny.x = 11.0;
eng.granny.y = 0;
eng.granny.z = 15.8;
const hammer = eng.items.find((it) => it.kind === "hammer");
hammer.held = true;
eng.player.heldItemId = hammer.id;
eng.player.floor = 0;
eng.player.x = 11.0;
eng.player.y = 0;
eng.player.z = 12.0;
assert.equal(eng.dropItem(), true);
assert.equal(eng.granny.state, "investigate");
console.log("PASS drop item clatter alerts Granny");

// 6. Verify hiding under bed masks player from Granny
eng.granny.x = 15.0;
eng.granny.y = 0;
eng.granny.z = 5.0;
eng.player.floor = 1;
eng.player.x = 15.6;
eng.player.y = FLOOR_H;
eng.player.z = 16.4;
eng.player.yaw = 0;
eng.player.pitch = -0.35;
assert.equal(eng.toggleHide(), true);
assert.equal(eng.player.hiddenIn, "bed_start");
assert.equal(eng.toggleHide(), true);
assert.equal(eng.player.hiddenIn, null);
console.log("PASS bed hiding & exit");

// 7. Verify bear trap snap & disarm
eng.player.floor = 0;
eng.player.x = 11.0;
eng.player.y = 0;
eng.player.z = 13.0;
eng.step(0.05, { forward: true });
assert.ok(eng.player.trappedTimer > 0, "Walking into armed trap freezes player");
const trap2 = eng.traps.find((t) => t.id === "trap_2");
eng.player.floor = 1;
eng.player.x = trap2.x;
eng.player.y = FLOOR_H;
eng.player.z = trap2.z + 1.4;
eng.player.yaw = 0;
eng.player.pitch = -0.7;
assert.equal(eng.useHeldItem(), true);
assert.equal(trap2.armed, false);
console.log("PASS bear trap snap & disarm");

// 8. Verify complete escape progression (Workshop Safe -> 2 Planks -> Wire -> Padlock -> Master Key -> Exit)
eng.player.trappedTimer = 0;
eng.player.floor = 0;
eng.player.x = 2.8;
eng.player.y = 0;
eng.player.z = 8.1;
eng.player.yaw = 0;
eng.player.pitch = -0.35;
const safeKey = eng.items.find((it) => it.kind === "safe_key");
safeKey.held = true;
eng.player.heldItemId = safeKey.id;
assert.equal(eng.useHeldItem(), true);
const master = eng.items.find((it) => it.kind === "master_key");
assert.equal(master.inSafe, false);

eng.player.x = 11.0;
eng.player.y = 0;
eng.player.z = 16.5;
eng.player.yaw = Math.PI; // face south toward front door (z=18.0)
eng.player.pitch = -0.15;
const give = (k) => {
  const it = eng.items.find((x) => x.kind === k);
  it.held = true;
  it.inSafe = false;
  eng.player.heldItemId = it.id;
};
give("hammer");
assert.equal(eng.useHeldItem(), true);
assert.equal(eng.useHeldItem(), true);
give("pliers");
assert.equal(eng.useHeldItem(), true);
give("padlock_key");
assert.equal(eng.useHeldItem(), true);
give("master_key");
assert.equal(eng.useHeldItem(), true);
assert.equal(eng.isEscapeUnlocked(), true);
// Keep Granny far away while stepping outside
eng.granny.x = 3.0;
eng.granny.z = 3.0;
for (let i = 0; i < 40 && eng.mode === "playing"; i++) {
  eng.step(0.05, { forward: true });
}
assert.equal(eng.mode, "escaped");
console.log("PASS full escape sequence (Safe -> Planks -> Wire -> Padlock -> Master Key -> Exit)");

// 9. Verify Day 1 -> Day 5 -> Game Over progression preserves door progress
const eng2 = new GameEngine(42);
eng2.startGame();
eng2.mode = "playing";
eng2.locks.planks = 0;
for (let d = 1; d < 5; d++) {
  eng2.catchPlayer();
  assert.equal(eng2.day, d + 1);
  assert.equal(eng2.mode, "day_card");
  assert.equal(eng2.locks.planks, 0, "Front door progress persists across days");
  eng2.mode = "playing";
}
eng2.catchPlayer();
assert.equal(eng2.mode, "gameover");
console.log("PASS Day 1 -> Day 5 -> Game Over loop");
