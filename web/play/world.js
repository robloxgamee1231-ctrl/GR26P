// Multi-floor house layout, collision geometry, stair elevation, hiding spots,
// doors, traps, creaky boards, escape locks, and BFS pathfinding grid.
// Pure ES module (zero DOM deps) — tested directly under Node.js 22.

export const CELL = 2.0;
export const GRID_W = 10;
export const GRID_D = 10;
export const FLOOR_H = 3.4;
export const WALL_H = 3.2;

// Grid characters:
//   '#' = solid wall (full height on that floor)
//   '.' = walkable floor
//   'C' = creaky floorboard (alerts Granny if walking without crouch)
//   'S' = stairwell opening / stairs shaft (solid slab omitted on floor 1)
//   'T' = concrete workshop / cellar tile
//   'B' = checkered bathroom tile
//   'E' = exit porch (outside front door, win zone when all locks opened)
//   ' ' = void outside house

// Row index z = 0 is NORTH (back of house), z = 9 is SOUTH (front porch).
// Staircase runs in column x = 4, ascending going NORTH from z = 6 (y = 0) to z = 3 (y = FLOOR_H).
export const STAIR_COL = 4;

// Floor 0 layout (full sneaking loop):
//   West: Workshop (x=1..2, z=1..3) <-> Kitchen (x=1..2, z=4..8)
//   North Hall: (x=4..6, z=1..2) connecting Workshop <-> Living Room
//   Center: Stairwell (x=4, z=3..6) entering from (4,7)
//   East: Living Room (x=7..8, z=1..3) <-> Dining (x=6..8, z=4..8)
//   South Foyer: (x=4..5, z=7..8) leading straight to Front Escape Door (5,9)
export const LAYOUT_0 = [
  "##########", // z=0
  "#TT#...CC#", // z=1
  "#TT..#...#", // z=2 (3,2) Workshop door; (4..6,1) open North Hall
  "#T.#S#...#", // z=3 (2,3) Workshop<->Kitchen passage; (4,3) stairs top
  "#..#S..#.#", // z=4 (5,4) (6,4) open corridor between stairwell and Dining
  "#..#S#...#", // z=5 (4,5) stairs mid
  "#..#S..C.#", // z=6 (4,6) stairs lower
  "#..#...C.#", // z=7 (4,7) stairs bottom entry; (5,7) foyer
  "#......#.#", // z=8 (3,8) Kitchen<->Foyer; (6,8) Foyer<->Dining
  "#####E####", // z=9 main front door at (5,9)
];

// Floor 1 layout (full sneaking loop around stairwell opening):
//   West: Bathroom (x=1..2, z=1..3) <-> Study (x=1..2, z=4..8)
//   North: Upper Landing (x=4..6, z=1..2) exiting directly north of stairs (4,2)
//   East: Attic (x=7..8, z=1..3) <-> Starting Bedroom (x=6..8, z=6..8)
//   South Hall: (x=3..8, z=8) connects Study <-> Starting Bedroom
export const LAYOUT_1 = [
  "##########", // z=0
  "#BB#...CC#", // z=1
  "#BB..#...#", // z=2 (3,2) Bath door; (4,2) top of stairs landing
  "#B.#S#...#", // z=3 (2,3) Bath<->Study passage; (4,3) stairs opening
  "#..#S..#.#", // z=4 (5,4) (6,4) corridor
  "#..#S#...#", // z=5
  "#..#S..C.#", // z=6
  "#..#..C..#", // z=7
  "#........#", // z=8 full south hallway
  "##########", // z=9
];

// Explicit cell accessibility check
export function getCell(floor, gx, gz) {
  if (gx < 0 || gz < 0 || gx >= GRID_W || gz >= GRID_D) return "#";
  const rows = floor === 1 ? LAYOUT_1 : LAYOUT_0;
  return rows[gz][gx];
}

export function cellToWorld(gx, gz) {
  return { x: (gx + 0.5) * CELL, z: (gz + 0.5) * CELL };
}

export function worldToCell(x, z) {
  return { gx: Math.floor(x / CELL), gz: Math.floor(z / CELL) };
}

// Doors placed at doorways between rooms (swinging around one hinge edge)
// axis: "x" means door spans along X (blocks Z movement); "z" means spans along Z (blocks X movement)
export function createDoors() {
  return [
    { id: "d_workshop", floor: 0, gx: 3, gz: 2, axis: "z", label: "Workshop door", open: false, angle: 0, target: 0 },
    { id: "d_kitchen", floor: 0, gx: 3, gz: 8, axis: "z", label: "Kitchen door", open: false, angle: 0, target: 0 },
    { id: "d_living", floor: 0, gx: 6, gz: 4, axis: "x", label: "Living Room door", open: false, angle: 0, target: 0 },
    { id: "d_dining", floor: 0, gx: 6, gz: 8, axis: "z", label: "Dining door", open: false, angle: 0, target: 0 },
    { id: "d_bath", floor: 1, gx: 3, gz: 2, axis: "z", label: "Bathroom door", open: false, angle: 0, target: 0 },
    { id: "d_study", floor: 1, gx: 3, gz: 8, axis: "z", label: "Study door", open: false, angle: 0, target: 0 },
    { id: "d_bedroom", floor: 1, gx: 6, gz: 5, axis: "x", label: "Bedroom door", open: false, angle: 0, target: 0 },
    { id: "d_attic", floor: 1, gx: 6, gz: 2, axis: "z", label: "Attic door", open: false, angle: 0, target: 0 },
  ];
}

// Solid furniture & hiding spots (beds & wardrobes)
export function createProps() {
  return [
    // Upper Floor Starting Bedroom
    { id: "bed_start", type: "bed", floor: 1, x: 15.6, z: 15.2, w: 2.2, d: 1.5, h: 0.72, hideable: true, label: "Bed" },
    { id: "table_start", type: "table", floor: 1, x: 17.0, z: 13.0, w: 1.2, d: 0.9, h: 0.85 },
    // Upper Floor Study
    { id: "closet_study", type: "closet", floor: 1, x: 2.75, z: 15.8, w: 1.2, d: 0.9, h: 2.2, hideable: true, label: "Wardrobe" },
    { id: "desk_study", type: "table", floor: 1, x: 4.9, z: 11.2, w: 1.4, d: 0.8, h: 0.85 },
    // Upper Floor Attic
    { id: "shelf_attic", type: "table", floor: 1, x: 16.5, z: 3.1, w: 1.6, d: 0.8, h: 0.95 },
    // Upper Floor Bathroom
    { id: "cab_bath", type: "table", floor: 1, x: 2.8, z: 3.1, w: 1.1, d: 0.7, h: 0.95 },
    // Ground Floor Workshop
    { id: "bench_ws", type: "table", floor: 0, x: 3.2, z: 3.0, w: 1.6, d: 0.8, h: 0.9 },
    { id: "safe_ws", type: "safe", floor: 0, x: 2.8, z: 6.8, w: 0.95, d: 0.9, h: 1.15, locked: true, label: "Workshop Safe" },
    // Ground Floor Kitchen
    { id: "closet_kitchen", type: "closet", floor: 0, x: 2.7, z: 15.5, w: 1.2, d: 0.9, h: 2.2, hideable: true, label: "Pantry" },
    { id: "counter_kitchen", type: "table", floor: 0, x: 5.0, z: 12.8, w: 1.3, d: 0.8, h: 0.88 },
    // Ground Floor Living Room
    { id: "bed_living", type: "closet", floor: 0, x: 17.1, z: 3.1, w: 1.2, d: 0.9, h: 2.2, hideable: true, label: "Armoire" },
    { id: "table_living", type: "table", floor: 0, x: 15.0, z: 5.5, w: 1.4, d: 0.9, h: 0.78 },
    // Ground Floor Dining
    { id: "table_dining", type: "table", floor: 0, x: 15.6, z: 13.6, w: 1.8, d: 1.0, h: 0.82 },
    // Escape Front Door (south wall of cell x=5, z=9)
    { id: "front_door", type: "front_door", floor: 0, x: 11.0, z: 18.0, w: 1.8, d: 0.25, h: 2.4 },
  ];
}

export const ITEM_DEFS = {
  hammer: { name: "Hammer", color: [0.65, 0.45, 0.28], metal: [0.7, 0.72, 0.76], desc: "Remove front door planks (F)" },
  pliers: { name: "Cutting Pliers", color: [0.78, 0.2, 0.16], metal: [0.68, 0.7, 0.74], desc: "Cut front door alarm wire (F)" },
  padlock_key: { name: "Padlock Key", color: [0.9, 0.74, 0.22], metal: [0.92, 0.78, 0.25], desc: "Unlock front door padlock (F)" },
  master_key: { name: "Master Key", color: [0.85, 0.88, 0.94], metal: [0.9, 0.92, 0.96], desc: "Unlock main door deadbolt (F)" },
  safe_key: { name: "Safe Key", color: [0.35, 0.78, 0.82], metal: [0.45, 0.85, 0.88], desc: "Open Workshop Safe (E/F)" },
};

// Deterministic PRNG (Mulberry32) so tests and replay seeds are reproducible.
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createItems(seed = 1071536) {
  const rng = mulberry32(seed);
  // Safe table/counter spawn positions (all strictly inside walkable cells).
  const spots = [
    { floor: 1, x: 17.0, y: FLOOR_H + 0.92, z: 13.0 }, // start nightstand
    { floor: 1, x: 4.9,  y: FLOOR_H + 0.92, z: 11.2 }, // study desk
    { floor: 1, x: 16.5, y: FLOOR_H + 1.02, z: 3.1 },  // attic shelf
    { floor: 1, x: 2.8,  y: FLOOR_H + 1.02, z: 3.1 },  // bathroom cabinet
    { floor: 0, x: 3.2,  y: 0.97, z: 3.0 },            // workshop bench
    { floor: 0, x: 5.0,  y: 0.95, z: 12.8 },           // kitchen counter
    { floor: 0, x: 15.0, y: 0.85, z: 5.5 },            // living room table
    { floor: 0, x: 15.6, y: 0.89, z: 13.6 },           // dining table
  ];
  for (let i = spots.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [spots[i], spots[j]] = [spots[j], spots[i]];
  }
  // Put Master Key inside the locked Workshop Safe for authentic progression tension.
  const order = ["hammer", "pliers", "padlock_key", "safe_key"];
  const items = order.map((kind, i) => ({
    id: `item_${kind}`,
    kind,
    name: ITEM_DEFS[kind].name,
    floor: spots[i].floor,
    x: spots[i].x,
    y: spots[i].y,
    z: spots[i].z,
    held: false,
    inSafe: false,
    vy: 0,
  }));
  items.push({
    id: "item_master_key",
    kind: "master_key",
    name: ITEM_DEFS.master_key.name,
    floor: 0,
    x: 2.8,
    y: 0.65,
    z: 6.8,
    held: false,
    inSafe: true,
    vy: 0,
  });
  return items;
}

export function createInitialTraps() {
  return [
    { id: "trap_1", floor: 0, x: 11.0, y: 0.02, z: 13.0, armed: true },
    { id: "trap_2", floor: 1, x: 13.0, y: FLOOR_H + 0.02, z: 9.0, armed: true },
  ];
}

// Continuous floor height considering the staircase ramp at column STAIR_COL (x in [8,10]).
// Ascending going NORTH (decreasing z): z=14 (cell 7 bottom edge) y=0 -> z=6 (cell 3 north edge) y=FLOOR_H.
export function isInStairShaft(x, z) {
  return x >= STAIR_COL * CELL && x < (STAIR_COL + 1) * CELL && z >= 6.0 && z < 14.0;
}

export function getStairHeight(z) {
  const t = (14.0 - z) / 8.0; // 0 at south (z=14), 1 at north (z=6)
  return Math.max(0, Math.min(1, t)) * FLOOR_H;
}

export function getFloorHeightAt(x, z, currentY) {
  if (isInStairShaft(x, z)) {
    return getStairHeight(z);
  }
  return currentY >= FLOOR_H * 0.55 ? FLOOR_H : 0;
}

export function isWallAt(floor, gx, gz, escapeUnlocked = false) {
  if (gx < 0 || gz < 0 || gx >= GRID_W || gz >= GRID_D) return true;
  const ch = getCell(floor, gx, gz);
  if (ch === "#") return true;
  if (ch === "E") return !escapeUnlocked;
  return false;
}

// Node key for multi-floor BFS pathfinding: (floor, gx, gz)
// Stairs allow transitioning smoothly between (0, 4, 7) <-> (0, 4, 6..3) <-> (1, 4, 2).
export function findPath(startFloor, sx, sz, goalFloor, gx, gz, ignoreDoors = true) {
  const sCell = worldToCell(sx, sz);
  const gCell = worldToCell(gx, gz);
  const key = (f, x, z) => `${f},${x},${z}`;
  const startKey = key(startFloor, sCell.gx, sCell.gz);
  const goalKey = key(goalFloor, gCell.gx, gCell.gz);
  if (startKey === goalKey) return [];

  const q = [{ f: startFloor, x: sCell.gx, z: sCell.gz }];
  const prev = new Map();
  prev.set(startKey, null);

  const neighbors = (f, x, z) => {
    const out = [];
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [dx, dz] of dirs) {
      const nx = x + dx;
      const nz = z + dz;
      const ch = getCell(f, nx, nz);
      if (ch === "#" || ch === " " || ch === "E") continue;
      // On floor 1, stairwell cells 'S' are open holes unless stepping directly onto top stairs entry from z=2
      if (f === 1 && ch === "S" && !(nx === STAIR_COL && nz === 3 && x === STAIR_COL && z === 2)) continue;
      // On floor 0, keep stairs walkable strictly along north-south column x=4 (no walking through side walls of stairs)
      if (f === 0 && ch === "S" && dx !== 0) continue;
      if (f === 0 && getCell(0, x, z) === "S" && dx !== 0) continue;
      // Transition top of stairs -> floor 1 landing
      if (f === 0 && x === STAIR_COL && z === 3 && nx === STAIR_COL && nz === 2) {
        out.push({ f: 1, x: STAIR_COL, z: 2 });
        continue;
      }
      // Transition floor 1 landing -> top of stairs (floor 0 coordinate space while descending)
      if (f === 1 && x === STAIR_COL && z === 2 && nx === STAIR_COL && nz === 3) {
        out.push({ f: 0, x: STAIR_COL, z: 3 });
        continue;
      }
      out.push({ f, x: nx, z: nz });
    }
    return out;
  };

  let found = null;
  let head = 0;
  while (head < q.length && head < 500) {
    const cur = q[head++];
    const ck = key(cur.f, cur.x, cur.z);
    if (ck === goalKey) {
      found = cur;
      break;
    }
    for (const nb of neighbors(cur.f, cur.x, cur.z)) {
      const nk = key(nb.f, nb.x, nb.z);
      if (!prev.has(nk)) {
        prev.set(nk, cur);
        q.push(nb);
      }
    }
  }
  if (!found) return [];
  const path = [];
  let cur = found;
  while (cur) {
    const wc = cellToWorld(cur.x, cur.z);
    const y = isInStairShaft(wc.x, wc.z) ? getStairHeight(wc.z) : cur.f === 1 ? FLOOR_H : 0;
    path.unshift({ floor: cur.f, gx: cur.x, gz: cur.z, x: wc.x, y, z: wc.z });
    cur = prev.get(key(cur.f, cur.x, cur.z));
  }
  return path.slice(1);
}

// Fast 2D/3D line-of-sight check between two positions on the same (or stair-linked) floor.
export function hasLineOfSight(a, b, doors, escapeUnlocked = false) {
  if (Math.abs(a.y - b.y) > 2.2) return false;
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const dist = Math.hypot(dx, dz);
  if (dist > 14.0) return false;
  const steps = Math.ceil(dist / 0.35);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const x = a.x + dx * t;
    const z = a.z + dz * t;
    const y = a.y + (b.y - a.y) * t;
    const floor = y >= FLOOR_H * 0.55 ? 1 : 0;
    const { gx, gz } = worldToCell(x, z);
    if (isWallAt(floor, gx, gz, escapeUnlocked)) return false;
    for (const d of doors) {
      if (d.floor !== floor || d.open) continue;
      if (gx === d.gx && gz === d.gz) return false;
    }
  }
  return true;
}

export const PATROL_POINTS = [
  { floor: 0, x: 11.0, z: 16.5 }, // foyer
  { floor: 0, x: 3.0, z: 3.0 },   // workshop
  { floor: 0, x: 3.0, z: 15.0 },  // kitchen
  { floor: 0, x: 16.0, z: 4.5 },  // living room
  { floor: 0, x: 16.0, z: 14.5 }, // dining
  { floor: 1, x: 9.0, z: 5.0 },   // upper landing (top of stairs)
  { floor: 1, x: 3.0, z: 11.5 },  // study
  { floor: 1, x: 16.5, z: 3.5 },  // attic
];

export const PLAYER_SPAWN = { floor: 1, x: 15.2, y: FLOOR_H, z: 16.8, yaw: 0, pitch: -0.05 };
export const GRANNY_SPAWN = { floor: 0, x: 11.0, y: 0, z: 15.8, yaw: 0 };
