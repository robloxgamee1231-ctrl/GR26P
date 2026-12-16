// Headless 3D simulation engine for GR26P Web House (original WebGL horror escape game).
// Pure ES module (zero DOM/WebGL deps) so core physics, puzzles, AI, and controls are Node-testable.

import {
  CELL,
  createDoors,
  createInitialTraps,
  createItems,
  createProps,
  findPath,
  FLOOR_H,
  getCell,
  getFloorHeightAt,
  GRANNY_SPAWN,
  hasLineOfSight,
  isInStairShaft,
  isWallAt,
  ITEM_DEFS,
  PATROL_POINTS,
  PLAYER_SPAWN,
  STAIR_COL,
  worldToCell,
} from "./world.js";

const PLAYER_RADIUS = 0.34;
const GRANNY_RADIUS = 0.36;

export class GameEngine {
  constructor(seed = 1071536) {
    this.seed = seed;
    this.reset(seed);
  }

  reset(seed = this.seed) {
    this.seed = seed;
    this.mode = "title"; // "title" | "playing" | "paused" | "day_card" | "escaped" | "gameover"
    this.day = 1;
    this.maxDays = 5;
    this.dayCardTimer = 0;
    this.elapsed = 0;
    this.showHud = true;
    this.micActive = false;

    this.doors = createDoors();
    this.props = createProps();
    this.items = createItems(seed);
    this.traps = createInitialTraps();

    this.locks = {
      planks: 2,       // Hammer removes 1 per use (F)
      wire: true,      // Cutting Pliers removes (F)
      padlock: true,   // Padlock Key removes (F)
      masterKey: true, // Master Key removes (F)
    };

    this.player = {
      ...PLAYER_SPAWN,
      eyeHeight: 1.62,
      crouching: false,
      hiddenIn: null, // prop id when hiding
      preHidePos: null,
      heldItemId: null,
      lanternOn: true,
      trappedTimer: 0,
      stepDist: 0,
      creakCooldown: 0,
      bobPhase: 0,
      shake: 0,
    };

    this.granny = {
      ...GRANNY_SPAWN,
      state: "patrol", // "patrol" | "investigate" | "chase" | "search"
      path: [],
      repathTimer: 0,
      target: null,
      patrolIdx: 1,
      searchTimer: 0,
      doorWait: 0,
      stride: 0,
      seenHideSpot: null,
      dropTrapCooldown: 38,
      alertRadius: 0,
      lastNoiseAt: null,
    };

    this.events = []; // drained by audio/UI
    this.prompt = null; // { key, text }
    this.toast = null; // { text, timer }
    this.bloodAlpha = 0;
  }

  startGame() {
    this.mode = "day_card";
    this.dayCardTimer = 1.9;
    this.showToast("Day 1 — Find the tools and unlock the front door.");
  }

  isEscapeUnlocked() {
    return this.locks.planks === 0 && !this.locks.wire && !this.locks.padlock && !this.locks.masterKey;
  }

  getHeldItem() {
    if (!this.player.heldItemId) return null;
    return this.items.find((it) => it.id === this.player.heldItemId) || null;
  }

  emit(type, data = {}) {
    this.events.push({ type, ...data });
  }

  showToast(text, duration = 3.0) {
    this.toast = { text, timer: duration };
  }

  drainEvents() {
    const out = this.events;
    this.events = [];
    return out;
  }

  alertGranny(floor, x, z, radius = 13.0, source = "noise") {
    const g = this.granny;
    const dy = Math.abs((floor === 1 ? FLOOR_H : 0) - g.y);
    const d = Math.hypot(x - g.x, z - g.z) + dy * 1.4;
    if (d <= radius && g.state !== "chase") {
      g.state = "investigate";
      g.target = { floor, x, z };
      g.path = findPath(g.floor, g.x, g.z, floor, x, z);
      g.repathTimer = 1.0;
      g.searchTimer = 6.0;
      g.lastNoiseAt = { x, z, source };
    }
  }

  applyLook(dx, dy, sens = 0.0026) {
    if (this.mode !== "playing") return;
    this.player.yaw -= dx * sens;
    this.player.pitch = Math.max(-1.28, Math.min(1.28, this.player.pitch - dy * sens));
  }

  toggleCrouch() {
    if (this.mode !== "playing" || this.player.hiddenIn) return;
    this.player.crouching = !this.player.crouching;
    this.emit("crouch", { on: this.player.crouching });
  }

  toggleLantern() {
    if (this.mode !== "playing") return;
    this.player.lanternOn = !this.player.lanternOn;
    this.emit("lantern", { on: this.player.lanternOn });
  }

  toggleHud() {
    this.showHud = !this.showHud;
  }

  togglePause() {
    if (this.mode === "playing") this.mode = "paused";
    else if (this.mode === "paused") this.mode = "playing";
  }

  // Circle vs solid wall cells, closed doors, and solid furniture props.
  canOccupy(floor, x, z, y, radius, isGranny = false) {
    const escapeOpen = this.isEscapeUnlocked();
    const minGx = Math.floor((x - radius) / CELL);
    const maxGx = Math.floor((x + radius) / CELL);
    const minGz = Math.floor((z - radius) / CELL);
    const maxGz = Math.floor((z + radius) / CELL);
    for (let gz = minGz; gz <= maxGz; gz++) {
      for (let gx = minGx; gx <= maxGx; gx++) {
        if (isWallAt(floor, gx, gz, escapeOpen)) return false;
        // On Floor 1, prevent walking sideways off into the stairwell opening except at north lip (4,2)
        if (floor === 1 && getCell(1, gx, gz) === "S") {
          if (!isInStairShaft(x, z) && z >= 6.0 && z < 14.0) return false;
        }
        // On Floor 0 stairwell side walls (col 4, z 3..6), keep movement cleanly inside shaft
        if (floor === 0 && isInStairShaft(x, z) && (x - radius < STAIR_COL * CELL + 0.05 || x + radius > (STAIR_COL + 1) * CELL - 0.05)) {
          return false;
        }
      }
    }
    if (!isGranny) {
      for (const d of this.doors) {
        if (d.floor !== floor || d.open) continue;
        const cx = (d.gx + 0.5) * CELL;
        const cz = (d.gz + 0.5) * CELL;
        const halfX = d.axis === "x" ? CELL * 0.48 : 0.14;
        const halfZ = d.axis === "z" ? CELL * 0.48 : 0.14;
        if (Math.abs(x - cx) < halfX + radius && Math.abs(z - cz) < halfZ + radius) return false;
      }
    }
    for (const p of this.props) {
      if (p.floor !== floor || p.type === "front_door") continue;
      if (Math.abs(y - (p.floor === 1 ? FLOOR_H : 0)) > 1.8) continue;
      const hx = p.w * 0.5;
      const hz = p.d * 0.5;
      if (Math.abs(x - p.x) < hx + radius && Math.abs(z - p.z) < hz + radius) return false;
    }
    return true;
  }

  getForwardVector() {
    const cp = Math.cos(this.player.pitch);
    return {
      x: -Math.sin(this.player.yaw) * cp,
      y: Math.sin(this.player.pitch),
      z: -Math.cos(this.player.yaw) * cp,
    };
  }

  getEyePosition() {
    return {
      x: this.player.x,
      y: this.player.y + this.player.eyeHeight,
      z: this.player.z,
    };
  }

  // Finds the best interactive target directly in front of the player camera.
  findTarget() {
    if (this.player.hiddenIn) {
      return { kind: "unhide", key: "R", text: "Leave hiding spot", propId: this.player.hiddenIn };
    }
    const eye = this.getEyePosition();
    const fwd = this.getForwardVector();
    let best = null;
    let bestScore = 999;

    const consider = (kind, key, text, tx, ty, tz, maxDist, extra) => {
      const dx = tx - eye.x;
      const dy = ty - eye.y;
      const dz = tz - eye.z;
      const dist = Math.hypot(dx, dy, dz);
      if (dist > maxDist) return;
      const dot = (dx * fwd.x + dy * fwd.y + dz * fwd.z) / Math.max(0.001, dist);
      if (dot < 0.72) return;
      const score = dist - dot * 1.4;
      if (score < bestScore) {
        bestScore = score;
        best = { kind, key, text, dist, ...extra };
      }
    };

    const held = this.getHeldItem();

    // Pickable items
    for (const it of this.items) {
      if (it.held || it.inSafe) continue;
      consider("item", "E", `Pick up ${it.name}`, it.x, it.y, it.z, 2.7, { item: it });
    }

    // Doors
    for (const d of this.doors) {
      if (Math.abs(d.floor - this.player.floor) > 0) continue;
      const cx = (d.gx + 0.5) * CELL;
      const cz = (d.gz + 0.5) * CELL;
      consider("door", "E", d.open ? `Close ${d.label}` : `Open ${d.label}`, cx, d.floor * FLOOR_H + 1.2, cz, 2.9, { door: d });
    }

    // Props: hiding spots, workshop safe, front escape door
    for (const p of this.props) {
      const py = p.floor * FLOOR_H;
      if (p.hideable) {
        consider("hide", "R", `Hide in ${p.label}`, p.x, py + 0.9, p.z, 2.8, { prop: p });
      } else if (p.type === "safe" && p.locked) {
        const msg = held?.kind === "safe_key" ? "Unlock Workshop Safe" : "Workshop Safe (needs Safe Key)";
        consider("safe", "F", msg, p.x, py + 0.65, p.z, 2.8, { prop: p });
      } else if (p.type === "front_door") {
        let msg = "Front Door — Escaped! Walk through.";
        if (this.locks.planks > 0) msg = held?.kind === "hammer" ? `Remove plank (${this.locks.planks} left)` : `Front Door: ${this.locks.planks} plank(s) (needs Hammer)`;
        else if (this.locks.wire) msg = held?.kind === "pliers" ? "Cut alarm wire" : "Front Door: Alarm wire (needs Cutting Pliers)";
        else if (this.locks.padlock) msg = held?.kind === "padlock_key" ? "Unlock padlock" : "Front Door: Padlock (needs Padlock Key)";
        else if (this.locks.masterKey) msg = held?.kind === "master_key" ? "Unlock deadbolt" : "Front Door: Deadbolt (needs Master Key)";
        consider("front_door", "F", msg, p.x, 1.3, p.z, 3.2, { prop: p });
      }
    }

    // Armed bear traps (disarmable with F)
    for (const t of this.traps) {
      if (!t.armed) continue;
      consider("trap", "F", "Disarm bear trap", t.x, t.y + 0.12, t.z, 2.7, { trap: t });
    }

    return best;
  }

  // Official Granny PC key actions: E (interact/pickup), F (use/unlock/disarm), Space (drop), R (hide)
  interact() {
    if (this.mode !== "playing") return false;
    const t = this.findTarget();
    if (!t) return false;
    if (t.kind === "item") {
      // Swap out previous item smoothly
      const prev = this.getHeldItem();
      if (prev) {
        prev.held = false;
        prev.floor = this.player.floor;
        prev.x = t.item.x;
        prev.y = t.item.y;
        prev.z = t.item.z;
      }
      t.item.held = true;
      this.player.heldItemId = t.item.id;
      this.emit("pickup", { kind: t.item.kind });
      this.showToast(`${t.item.name} — ${ITEM_DEFS[t.item.kind].desc}`);
      return true;
    }
    if (t.kind === "door") {
      t.door.open = !t.door.open;
      t.door.target = t.door.open ? Math.PI * 0.52 : 0;
      this.emit("door", { open: t.door.open });
      if (!this.player.crouching) {
        this.alertGranny(t.door.floor, (t.door.gx + 0.5) * CELL, (t.door.gz + 0.5) * CELL, 10.0, "door");
      }
      return true;
    }
    if (t.kind === "safe") {
      return this.useHeldItem();
    }
    if (t.kind === "front_door") {
      return this.useHeldItem();
    }
    return false;
  }

  useHeldItem() {
    if (this.mode !== "playing") return false;
    const t = this.findTarget();
    if (!t) return false;
    const held = this.getHeldItem();
    if (t.kind === "trap") {
      t.trap.armed = false;
      this.emit("disarm");
      this.showToast("Bear trap disarmed.");
      this.alertGranny(t.trap.floor, t.trap.x, t.trap.z, 8.0, "trap");
      return true;
    }
    if (t.kind === "safe") {
      if (held?.kind !== "safe_key") {
        this.showToast("Find the Safe Key first.");
        return false;
      }
      t.prop.locked = false;
      const inside = this.items.find((it) => it.inSafe);
      if (inside) {
        inside.inSafe = false;
        inside.y = 1.24;
      }
      this.emit("unlock");
      this.showToast("Workshop Safe unlocked! Master Key inside.");
      this.alertGranny(0, t.prop.x, t.prop.z, 12.0, "safe");
      return true;
    }
    if (t.kind === "front_door") {
      if (this.locks.planks > 0) {
        if (held?.kind !== "hammer") {
          this.showToast("Need the Hammer to pry off the planks.");
          return false;
        }
        this.locks.planks--;
        this.emit("hammer");
        this.alertGranny(0, 11.0, 17.5, 16.0, "hammer");
        this.showToast(this.locks.planks > 0 ? "Plank ripped off! One left." : "Both planks removed!");
        return true;
      }
      if (this.locks.wire) {
        if (held?.kind !== "pliers") {
          this.showToast("Need the Cutting Pliers for the alarm wire.");
          return false;
        }
        this.locks.wire = false;
        this.emit("snip");
        this.alertGranny(0, 11.0, 17.5, 10.0, "wire");
        this.showToast("Alarm wire cut!");
        return true;
      }
      if (this.locks.padlock) {
        if (held?.kind !== "padlock_key") {
          this.showToast("Need the Padlock Key.");
          return false;
        }
        this.locks.padlock = false;
        this.emit("unlock");
        this.alertGranny(0, 11.0, 17.5, 11.0, "padlock");
        this.showToast("Padlock unlocked!");
        return true;
      }
      if (this.locks.masterKey) {
        if (held?.kind !== "master_key") {
          this.showToast("Need the Master Key (check the Workshop Safe).");
          return false;
        }
        this.locks.masterKey = false;
        this.emit("unlock");
        this.showToast("Front door unlocked! Run outside!");
        return true;
      }
      return true;
    }
    return false;
  }

  dropItem() {
    if (this.mode !== "playing") return false;
    const held = this.getHeldItem();
    if (!held) return false;
    const fwd = this.getForwardVector();
    let dx = this.player.x + fwd.x * 0.85;
    let dz = this.player.z + fwd.z * 0.85;
    if (!this.canOccupy(this.player.floor, dx, dz, this.player.y, 0.2)) {
      dx = this.player.x;
      dz = this.player.z;
    }
    held.held = false;
    held.floor = this.player.floor;
    held.x = dx;
    held.z = dz;
    held.y = getFloorHeightAt(dx, dz, this.player.y) + 0.14;
    this.player.heldItemId = null;
    this.emit("drop", { kind: held.kind });
    this.alertGranny(held.floor, held.x, held.z, 18.0, "drop");
    this.showToast(`Dropped ${held.name} — the clatter echoes!`);
    return true;
  }

  toggleHide() {
    if (this.mode !== "playing") return false;
    if (this.player.hiddenIn) {
      const pre = this.player.preHidePos;
      this.player.x = pre.x;
      this.player.y = pre.y;
      this.player.z = pre.z;
      this.player.floor = pre.floor;
      this.player.hiddenIn = null;
      this.player.eyeHeight = this.player.crouching ? 0.9 : 1.62;
      this.emit("hide", { entering: false });
      return true;
    }
    const t = this.findTarget();
    if (!t || t.kind !== "hide") return false;
    const p = t.prop;
    this.player.preHidePos = { x: this.player.x, y: this.player.y, z: this.player.z, floor: this.player.floor };
    this.player.hiddenIn = p.id;
    this.player.crouching = p.type === "bed";
    this.player.x = p.x;
    this.player.z = p.z;
    this.player.y = p.floor * FLOOR_H;
    this.player.floor = p.floor;
    this.player.eyeHeight = p.type === "bed" ? 0.42 : 1.48;
    // Check whether Granny directly witnessed you enter this hiding spot
    const seen = hasLineOfSight(
      { x: this.granny.x, y: this.granny.y + 1.5, z: this.granny.z },
      { x: this.player.preHidePos.x, y: this.player.preHidePos.y + 1.3, z: this.player.preHidePos.z },
      this.doors,
      this.isEscapeUnlocked()
    );
    this.granny.seenHideSpot = seen ? p.id : null;
    this.emit("hide", { entering: true });
    this.showToast("Hidden — press R to exit.");
    return true;
  }

  catchPlayer() {
    this.emit("caught");
    this.bloodAlpha = 1.0;
    if (this.day >= this.maxDays) {
      this.mode = "gameover";
      return;
    }
    this.day++;
    this.mode = "day_card";
    this.dayCardTimer = 2.3;
    // Respawn player upstairs with preserved front door progress
    this.player.x = PLAYER_SPAWN.x;
    this.player.y = PLAYER_SPAWN.y;
    this.player.z = PLAYER_SPAWN.z;
    this.player.floor = PLAYER_SPAWN.floor;
    this.player.yaw = PLAYER_SPAWN.yaw;
    this.player.pitch = PLAYER_SPAWN.pitch;
    this.player.crouching = false;
    this.player.hiddenIn = null;
    this.player.trappedTimer = 0;
    this.player.eyeHeight = 1.62;
    if (this.player.heldItemId) {
      const held = this.getHeldItem();
      if (held) {
        held.held = false;
        held.floor = 1;
        held.x = 17.0;
        held.y = FLOOR_H + 0.92;
        held.z = 13.0;
      }
      this.player.heldItemId = null;
    }
    // Reset Granny to ground foyer
    this.granny.floor = GRANNY_SPAWN.floor;
    this.granny.x = GRANNY_SPAWN.x;
    this.granny.y = GRANNY_SPAWN.y;
    this.granny.z = GRANNY_SPAWN.z;
    this.granny.state = "patrol";
    this.granny.path = [];
    this.granny.seenHideSpot = null;
    this.showToast(`Day ${this.day} — She remembers what you unlocked.`);
  }

  step(dt, input = {}) {
    dt = Math.min(0.05, Math.max(0, dt));
    if (this.toast) {
      this.toast.timer -= dt;
      if (this.toast.timer <= 0) this.toast = null;
    }
    this.bloodAlpha = Math.max(0, this.bloodAlpha - dt * 1.4);

    if (this.mode === "day_card") {
      this.dayCardTimer -= dt;
      if (this.dayCardTimer <= 0) this.mode = "playing";
      return;
    }
    if (this.mode !== "playing") return;

    this.elapsed += dt;
    this.updateDoors(dt);
    this.updatePlayer(dt, input);
    this.updateGranny(dt);
    this.prompt = this.findTarget();
  }

  updateDoors(dt) {
    for (const d of this.doors) {
      d.angle += (d.target - d.angle) * Math.min(1, dt * 8.0);
    }
  }

  updatePlayer(dt, input) {
    const p = this.player;
    p.shake = Math.max(0, p.shake - dt * 3.0);
    p.creakCooldown = Math.max(0, p.creakCooldown - dt);

    const targetEye = p.hiddenIn ? p.eyeHeight : p.crouching ? 0.9 : 1.62;
    if (!p.hiddenIn) p.eyeHeight += (targetEye - p.eyeHeight) * Math.min(1, dt * 10);

    if (p.trappedTimer > 0) {
      p.trappedTimer -= dt;
      return;
    }
    if (p.hiddenIn) return;

    let fwd = (input.forward ? 1 : 0) - (input.back ? 1 : 0);
    let strafe = (input.right ? 1 : 0) - (input.left ? 1 : 0);
    if (fwd !== 0 || strafe !== 0) {
      const len = Math.hypot(fwd, strafe);
      fwd /= len;
      strafe /= len;
      const speed = p.crouching ? 1.85 : 3.55;
      const sinY = Math.sin(p.yaw);
      const cosY = Math.cos(p.yaw);
      const vx = (-sinY * fwd + cosY * strafe) * speed * dt;
      const vz = (-cosY * fwd - sinY * strafe) * speed * dt;

      const oldX = p.x;
      const oldZ = p.z;
      if (this.canOccupy(p.floor, p.x + vx, p.z, p.y, PLAYER_RADIUS, false)) p.x += vx;
      if (this.canOccupy(p.floor, p.x, p.z + vz, p.y, PLAYER_RADIUS, false)) p.z += vz;

      const moved = Math.hypot(p.x - oldX, p.z - oldZ);
      p.bobPhase += moved * (p.crouching ? 3.5 : 4.6);
      p.stepDist += moved;
      if (p.stepDist >= (p.crouching ? 1.35 : 1.15)) {
        p.stepDist = 0;
        if (!p.crouching) this.emit("step", { floor: p.floor });
      }
      // Smooth stair elevation & floor transitions
      p.y = getFloorHeightAt(p.x, p.z, p.y);
      p.floor = p.y >= FLOOR_H * 0.55 ? 1 : 0;

      // Creaky floorboard check (only triggers when NOT crouching)
      const { gx, gz } = worldToCell(p.x, p.z);
      if (!p.crouching && p.creakCooldown <= 0 && getCell(p.floor, gx, gz) === "C") {
        p.creakCooldown = 2.6;
        this.emit("creak");
        this.alertGranny(p.floor, p.x, p.z, 15.0, "creak");
        this.showToast("Creak! (Hold C to crouch silently)");
      }
    }

    // Bear trap collision
    for (const t of this.traps) {
      if (!t.armed || t.floor !== p.floor) continue;
      if (Math.hypot(p.x - t.x, p.z - t.z) < 0.56) {
        t.armed = false;
        p.trappedTimer = 2.2;
        p.shake = 1.0;
        this.bloodAlpha = Math.max(this.bloodAlpha, 0.72);
        this.emit("trap_snap");
        this.alertGranny(t.floor, t.x, t.z, 22.0, "trap_snap");
        this.showToast("Caught in a bear trap!");
        break;
      }
    }

    // Escape victory check: walk into cell E (z >= 18.2) once unlocked
    if (this.isEscapeUnlocked() && p.floor === 0 && p.z >= 18.15 && Math.abs(p.x - 11.0) < 1.3) {
      this.mode = "escaped";
      this.emit("escaped");
    }
  }

  updateGranny(dt) {
    const g = this.granny;
    const p = this.player;
    g.repathTimer -= dt;
    g.dropTrapCooldown -= dt;

    // Granny can occasionally lay a bear trap on her patrol route (max 4 traps total)
    if (g.dropTrapCooldown <= 0 && this.traps.length < 4 && !isInStairShaft(g.x, g.z) && g.state === "patrol") {
      g.dropTrapCooldown = 55;
      this.traps.push({
        id: `trap_${this.traps.length + 1}`,
        floor: g.floor,
        x: g.x,
        y: g.floor * FLOOR_H + 0.02,
        z: g.z,
        armed: true,
      });
    }

    const canSeePlayer =
      (!p.hiddenIn || g.seenHideSpot === p.hiddenIn) &&
      hasLineOfSight(
        { x: g.x, y: g.y + 1.5, z: g.z },
        { x: p.x, y: p.y + (p.crouching ? 0.8 : 1.4), z: p.z },
        this.doors,
        this.isEscapeUnlocked()
      );

    if (canSeePlayer) {
      if (g.state !== "chase") this.emit("chase_start");
      g.state = "chase";
      g.target = { floor: p.floor, x: p.x, z: p.z };
      g.searchTimer = 4.5;
      if (g.repathTimer <= 0) {
        g.path = findPath(g.floor, g.x, g.z, p.floor, p.x, p.z);
        g.repathTimer = 0.45;
      }
    } else if (g.state === "chase") {
      g.state = "search";
      g.searchTimer = 5.0;
    }

    if (g.doorWait > 0) {
      g.doorWait -= dt;
      return;
    }

    if (g.state === "patrol" && g.path.length === 0) {
      g.patrolIdx = (g.patrolIdx + 1) % PATROL_POINTS.length;
      const pt = PATROL_POINTS[g.patrolIdx];
      g.target = pt;
      g.path = findPath(g.floor, g.x, g.z, pt.floor, pt.x, pt.z);
    }

    if (g.state === "investigate" || g.state === "search") {
      g.searchTimer -= dt;
      if (g.path.length === 0 && g.searchTimer <= 0) {
        g.state = "patrol";
        g.seenHideSpot = null;
      }
    }

    const speed = g.state === "chase" ? 2.55 + (this.day - 1) * 0.09 : g.state === "investigate" ? 1.95 : 1.45;
    if (g.path.length > 0) {
      const wp = g.path[0];
      // Open any closed door blocking the cell we're entering
      const nextDoor = this.doors.find((d) => !d.open && d.floor === wp.floor && d.gx === wp.gx && d.gz === wp.gz);
      if (nextDoor && Math.hypot((nextDoor.gx + 0.5) * CELL - g.x, (nextDoor.gz + 0.5) * CELL - g.z) < 1.35) {
        nextDoor.open = true;
        nextDoor.target = Math.PI * 0.52;
        g.doorWait = 0.55;
        this.emit("door", { open: true });
        return;
      }

      const dx = wp.x - g.x;
      const dz = wp.z - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.25) {
        g.path.shift();
      } else {
        g.x += (dx / dist) * Math.min(dist, speed * dt);
        g.z += (dz / dist) * Math.min(dist, speed * dt);
        g.yaw = Math.atan2(-dx, -dz);
        g.y = getFloorHeightAt(g.x, g.z, wp.y);
        g.floor = g.y >= FLOOR_H * 0.55 ? 1 : 0;
        g.stride += dt * speed * 3.1;
      }
    } else if (g.state === "chase" && canSeePlayer) {
      const dx = p.x - g.x;
      const dz = p.z - g.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05) {
        g.x += (dx / dist) * Math.min(dist, speed * dt);
        g.z += (dz / dist) * Math.min(dist, speed * dt);
        g.yaw = Math.atan2(-dx, -dz);
        g.y = getFloorHeightAt(g.x, g.z, p.y);
        g.floor = g.y >= FLOOR_H * 0.55 ? 1 : 0;
        g.stride += dt * speed * 3.1;
      }
    }

    // Distance to player for heartbeat proximity + catch check
    const dist3d = Math.hypot(g.x - p.x, g.y - p.y, g.z - p.z);
    if (dist3d < 1.12 && (!p.hiddenIn || g.seenHideSpot === p.hiddenIn)) {
      this.catchPlayer();
    }
  }

  getGrannyDistance() {
    return Math.hypot(this.granny.x - this.player.x, this.granny.y - this.player.y, this.granny.z - this.player.z);
  }
}
