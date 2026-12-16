// Custom WebGL1 3D renderer for GR26P Web House (zero external libs).
// Features dynamic flickering oil-lantern point light, dim moonlight, exponential fog,
// two-floor house with stairwell cutout & wooden treads, swinging doors, interactive props,
// animated Granny figure, live front-door locks, and held-item viewmodel.

import { createTextures } from "./textures.js";
import { CELL, FLOOR_H, getCell, GRID_D, GRID_W, ITEM_DEFS, STAIR_COL, WALL_H } from "./world.js";

const VS_SRC = `
attribute vec3 aPos;
attribute vec3 aNorm;
attribute vec2 aUv;
uniform mat4 uProj;
uniform mat4 uView;
varying vec3 vPos;
varying vec3 vNorm;
varying vec2 vUv;
void main() {
  vPos = aPos;
  vNorm = aNorm;
  vUv = aUv;
  gl_Position = uProj * uView * vec4(aPos, 1.0);
}
`;

const FS_SRC = `
precision mediump float;
varying vec3 vPos;
varying vec3 vNorm;
varying vec2 vUv;

uniform sampler2D uTex;
uniform vec3 uTint;
uniform vec3 uEmissive;
uniform vec3 uCamPos;
uniform vec3 uLanternPos;
uniform float uLanternStrength;
uniform float uTime;

vec3 pointLight(vec3 lp, vec3 col, float power) {
  vec3 d = lp - vPos;
  float dist2 = dot(d, d) + 0.35;
  float atten = power / dist2;
  vec3 L = normalize(d);
  float ndl = max(dot(normalize(vNorm), L), 0.12);
  return col * (ndl * atten);
}

void main() {
  vec3 tex = texture2D(uTex, vUv).rgb * uTint;
  // Subtle eerie moonlight base so silhouettes remain readable even with lantern off
  vec3 light = vec3(0.085, 0.105, 0.145);
  // Carried oil lantern (warm flickering amber)
  if (uLanternStrength > 0.01) {
    light += pointLight(uLanternPos, vec3(1.18, 0.78, 0.42), uLanternStrength);
  }
  // Two faint dim wall sconces (foyer & upper stair landing) to guide navigation
  light += pointLight(vec3(11.0, 2.5, 16.5), vec3(0.95, 0.52, 0.25), 5.0);
  light += pointLight(vec3(9.0, 5.9, 5.2), vec3(0.55, 0.62, 0.92), 4.5);

  vec3 col = tex * light + uEmissive;
  float dist = length(vPos - uCamPos);
  float fog = 1.0 - exp(-pow(dist * 0.072, 1.75));
  vec3 fogCol = vec3(0.032, 0.036, 0.05);
  col = mix(col, fogCol, clamp(fog, 0.0, 1.0));
  gl_FragColor = vec4(col, 1.0);
}
`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(s) || "Shader compile error");
  }
  return s;
}

function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, 2 * far * near * nf, 0,
  ]);
}

function lookMatrix(px, py, pz, yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  // Rotate by -yaw around Y then -pitch around X, then translate by -pos
  const r00 = cy, r01 = 0, r02 = -sy;
  const r10 = sy * sp, r11 = cp, r12 = cy * sp;
  const r20 = sy * cp, r21 = -sp, r22 = cy * cp;
  const tx = -(r00 * px + r01 * py + r02 * pz);
  const ty = -(r10 * px + r11 * py + r12 * pz);
  const tz = -(r20 * px + r21 * py + r22 * pz);
  return new Float32Array([
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    tx, ty, tz, 1,
  ]);
}

// Builds vertex arrays: [x, y, z, nx, ny, nz, u, v]
class MeshBuilder {
  constructor() {
    this.data = [];
  }

  quad(p0, p1, p2, p3, n, u1 = 1, v1 = 1) {
    const push = (p, u, v) => this.data.push(p[0], p[1], p[2], n[0], n[1], n[2], u, v);
    push(p0, 0, 0); push(p1, u1, 0); push(p2, u1, v1);
    push(p0, 0, 0); push(p2, u1, v1); push(p3, 0, v1);
  }

  box(cx, cy, cz, w, h, d, tileScale = 1, yaw = 0, pivotX = cx, pivotZ = cz) {
    const hw = w * 0.5, hh = h * 0.5, hd = d * 0.5;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const xf = (x, y, z) => {
      if (yaw === 0) return [x, y, z];
      const dx = x - pivotX, dz = z - pivotZ;
      return [pivotX + dx * c + dz * s, y, pivotZ - dx * s + dz * c];
    };
    const rn = (nx, ny, nz) => yaw === 0 ? [nx, ny, nz] : [nx * c + nz * s, ny, -nx * s + nz * c];
    const x0 = cx - hw, x1 = cx + hw, y0 = cy - hh, y1 = cy + hh, z0 = cz - hd, z1 = cz + hd;
    const uw = w * tileScale, vh = h * tileScale, ud = d * tileScale;
    this.quad(xf(x0, y0, z1), xf(x1, y0, z1), xf(x1, y1, z1), xf(x0, y1, z1), rn(0, 0, 1), uw, vh);
    this.quad(xf(x1, y0, z0), xf(x0, y0, z0), xf(x0, y1, z0), xf(x1, y1, z0), rn(0, 0, -1), uw, vh);
    this.quad(xf(x0, y0, z0), xf(x0, y0, z1), xf(x0, y1, z1), xf(x0, y1, z0), rn(-1, 0, 0), ud, vh);
    this.quad(xf(x1, y0, z1), xf(x1, y0, z0), xf(x1, y1, z0), xf(x1, y1, z1), rn(1, 0, 0), ud, vh);
    this.quad(xf(x0, y1, z1), xf(x1, y1, z1), xf(x1, y1, z0), xf(x0, y1, z0), rn(0, 1, 0), uw, ud);
    this.quad(xf(x0, y0, z0), xf(x1, y0, z0), xf(x1, y0, z1), xf(x0, y0, z1), rn(0, -1, 0), uw, ud);
  }

  finish() {
    return new Float32Array(this.data);
  }
}

export class HouseRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl", { antialias: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL is not supported on this browser.");
    this.gl = gl;

    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VS_SRC));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FS_SRC));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(prog) || "Shader link error");
    }
    gl.useProgram(prog);
    this.prog = prog;

    this.loc = {
      aPos: gl.getAttribLocation(prog, "aPos"),
      aNorm: gl.getAttribLocation(prog, "aNorm"),
      aUv: gl.getAttribLocation(prog, "aUv"),
      uProj: gl.getUniformLocation(prog, "uProj"),
      uView: gl.getUniformLocation(prog, "uView"),
      uTex: gl.getUniformLocation(prog, "uTex"),
      uTint: gl.getUniformLocation(prog, "uTint"),
      uEmissive: gl.getUniformLocation(prog, "uEmissive"),
      uCamPos: gl.getUniformLocation(prog, "uCamPos"),
      uLanternPos: gl.getUniformLocation(prog, "uLanternPos"),
      uLanternStrength: gl.getUniformLocation(prog, "uLanternStrength"),
      uTime: gl.getUniformLocation(prog, "uTime"),
    };

    gl.enableVertexAttribArray(this.loc.aPos);
    gl.enableVertexAttribArray(this.loc.aNorm);
    gl.enableVertexAttribArray(this.loc.aUv);
    gl.enable(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE);

    this.textures = createTextures(gl);
    this.staticBatches = this._buildStaticHouse();
    this.dynBuf = gl.createBuffer();
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.gl.viewport(0, 0, w, h);
    this.aspect = w / h;
  }

  _upload(verts) {
    const gl = this.gl;
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    return { buf, count: verts.length / 8 };
  }

  _buildStaticHouse() {
    const wood = new MeshBuilder();
    const creak = new MeshBuilder();
    const wall = new MeshBuilder();
    const concrete = new MeshBuilder();
    const tile = new MeshBuilder();
    const ceil = new MeshBuilder();

    for (let floor = 0; floor <= 1; floor++) {
      const yBase = floor * FLOOR_H;
      for (let gz = 0; gz < GRID_D; gz++) {
        for (let gx = 0; gx < GRID_W; gx++) {
          const ch = getCell(floor, gx, gz);
          const x0 = gx * CELL, x1 = x0 + CELL;
          const z0 = gz * CELL, z1 = z0 + CELL;
          if (ch === "#") {
            // Skip front exit slot on floor 0 (it has the interactive door)
            wall.box(x0 + CELL * 0.5, yBase + FLOOR_H * 0.5, z0 + CELL * 0.5, CELL, FLOOR_H, CELL, 0.5);
          } else {
            // Floor slab (omit on floor 1 over stairwell shaft 'S')
            if (!(floor === 1 && ch === "S")) {
              const tgt = ch === "C" ? creak : ch === "T" ? concrete : ch === "B" ? tile : wood;
              tgt.quad([x0, yBase, z1], [x1, yBase, z1], [x1, yBase, z0], [x0, yBase, z0], [0, 1, 0], 1, 1);
            }
            // Underside ceiling for ground floor (omit at stairwell opening)
            if (floor === 0 && ch !== "S") {
              ceil.quad([x0, FLOOR_H - 0.02, z0], [x1, FLOOR_H - 0.02, z0], [x1, FLOOR_H - 0.02, z1], [x0, FLOOR_H - 0.02, z1], [0, -1, 0], 1, 1);
            }
            if (floor === 1) {
              ceil.quad([x0, FLOOR_H + WALL_H, z0], [x1, FLOOR_H + WALL_H, z0], [x1, FLOOR_H + WALL_H, z1], [x0, FLOOR_H + WALL_H, z1], [0, -1, 0], 1, 1);
            }
          }
        }
      }
    }

    // Wooden staircase steps in column STAIR_COL (z=14 -> z=6, rising y=0 -> y=FLOOR_H)
    const steps = 16;
    const stepD = 8.0 / steps;
    const stepH = FLOOR_H / steps;
    const sx = (STAIR_COL + 0.5) * CELL;
    for (let i = 0; i < steps; i++) {
      const z = 14.0 - (i + 0.5) * stepD;
      const topY = (i + 1) * stepH;
      wood.box(sx, topY * 0.5, z, CELL - 0.06, topY, stepD + 0.02, 0.7);
    }

    // Outside dark porch beyond the exit door (cell 5,9)
    concrete.quad([10.0, 0, 22.0], [12.0, 0, 22.0], [12.0, 0, 18.0], [10.0, 0, 18.0], [0, 1, 0], 2, 2);

    return [
      { ...this._upload(wood.finish()), tex: this.textures.wood, tint: [1, 1, 1] },
      { ...this._upload(creak.finish()), tex: this.textures.creak, tint: [1, 0.92, 0.85] },
      { ...this._upload(wall.finish()), tex: this.textures.wall, tint: [1, 1, 1] },
      { ...this._upload(concrete.finish()), tex: this.textures.concrete, tint: [1, 1, 1] },
      { ...this._upload(tile.finish()), tex: this.textures.tile, tint: [1, 1, 1] },
      { ...this._upload(ceil.finish()), tex: this.textures.ceil, tint: [1, 1, 1] },
    ];
  }

  _drawBuffer(buf, count, tex, tint, emissive = [0, 0, 0]) {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.vertexAttribPointer(this.loc.aPos, 3, gl.FLOAT, false, 32, 0);
    gl.vertexAttribPointer(this.loc.aNorm, 3, gl.FLOAT, false, 32, 12);
    gl.vertexAttribPointer(this.loc.aUv, 2, gl.FLOAT, false, 32, 24);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(this.loc.uTex, 0);
    gl.uniform3fv(this.loc.uTint, tint);
    gl.uniform3fv(this.loc.uEmissive, emissive);
    gl.drawArrays(gl.TRIANGLES, 0, count);
  }

  _drawDyn(mb, tex, tint = [1, 1, 1], emissive = [0, 0, 0]) {
    const arr = mb.finish();
    if (arr.length === 0) return;
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dynBuf);
    gl.bufferData(gl.ARRAY_BUFFER, arr, gl.DYNAMIC_DRAW);
    this._drawBuffer(this.dynBuf, arr.length / 8, tex, tint, emissive);
  }

  render(eng, nowSec) {
    this.resize();
    const gl = this.gl;
    gl.clearColor(0.025, 0.03, 0.045, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // Camera position (gentle title pan or live first-person player eye)
    let cx, cy, cz, yaw, pitch;
    if (eng.mode === "title") {
      yaw = Math.sin(nowSec * 0.25) * 0.35 + Math.PI;
      pitch = -0.06;
      cx = 11.0 + Math.sin(nowSec * 0.18) * 0.6;
      cy = 1.75;
      cz = 14.0;
    } else {
      const bob = eng.player.hiddenIn ? 0 : Math.sin(eng.player.bobPhase) * (eng.player.crouching ? 0.025 : 0.05);
      const sx = eng.player.shake > 0 ? (Math.random() - 0.5) * 0.14 * eng.player.shake : 0;
      const sy = eng.player.shake > 0 ? (Math.random() - 0.5) * 0.12 * eng.player.shake : 0;
      cx = eng.player.x + sx;
      cy = eng.player.y + eng.player.eyeHeight + bob + sy;
      cz = eng.player.z;
      yaw = eng.player.yaw;
      pitch = eng.player.pitch;
    }

    const proj = perspective(Math.PI * 0.39, this.aspect, 0.08, 60.0);
    const view = lookMatrix(cx, cy, cz, yaw, pitch);
    gl.uniformMatrix4fv(this.loc.uProj, false, proj);
    gl.uniformMatrix4fv(this.loc.uView, false, view);
    gl.uniform3f(this.loc.uCamPos, cx, cy, cz);

    const flicker = 1.0 + Math.sin(nowSec * 11.3) * 0.06 + Math.sin(nowSec * 23.7) * 0.035;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    gl.uniform3f(this.loc.uLanternPos, cx + fx * 0.4, cy - 0.15, cz + fz * 0.4);
    gl.uniform1f(this.loc.uLanternStrength, eng.mode === "title" ? 11.5 * flicker : eng.player.lanternOn ? 18.0 * flicker : 0.0);
    gl.uniform1f(this.loc.uTime, nowSec);

    // 1. Static house geometry
    for (const b of this.staticBatches) {
      this._drawBuffer(b.buf, b.count, b.tex, b.tint);
    }

    // 2. Swinging doors
    const doorsMb = new MeshBuilder();
    for (const d of eng.doors) {
      const baseX = (d.gx + 0.5) * CELL;
      const baseZ = (d.gz + 0.5) * CELL;
      const y = d.floor * FLOOR_H;
      if (d.axis === "x") {
        doorsMb.box(baseX, y + 1.25, baseZ, CELL - 0.08, 2.5, 0.12, 0.5, d.angle, baseX - (CELL * 0.5 - 0.04), baseZ);
      } else {
        doorsMb.box(baseX, y + 1.25, baseZ, 0.12, 2.5, CELL - 0.08, 0.5, d.angle, baseX, baseZ - (CELL * 0.5 - 0.04));
      }
    }
    this._drawDyn(doorsMb, this.textures.door, [0.95, 0.9, 0.85]);

    // 3. Furniture & interactive props
    const woodProps = new MeshBuilder();
    const metalProps = new MeshBuilder();
    const redProps = new MeshBuilder();
    const brassProps = new MeshBuilder();
    const greenGlow = new MeshBuilder();

    for (const p of eng.props) {
      const py = p.floor * FLOOR_H;
      if (p.type === "table") {
        woodProps.box(p.x, py + p.h - 0.05, p.z, p.w, 0.1, p.d, 1.0);
        const lx = p.w * 0.42, lz = p.d * 0.38;
        for (const ox of [-lx, lx]) for (const oz of [-lz, lz]) {
          woodProps.box(p.x + ox, py + (p.h - 0.1) * 0.5, p.z + oz, 0.1, p.h - 0.1, 0.1, 1.0);
        }
      } else if (p.type === "bed") {
        // Bed frame with clear space underneath for hiding visual
        woodProps.box(p.x, py + 0.54, p.z, p.w, 0.14, p.d, 0.9);
        woodProps.box(p.x - p.w * 0.47, py + 0.48, p.z, 0.12, 0.96, p.d, 0.9);
        redProps.box(p.x + 0.1, py + 0.65, p.z, p.w - 0.25, 0.12, p.d - 0.1, 1.0);
        for (const ox of [-p.w * 0.45, p.w * 0.45]) for (const oz of [-p.d * 0.42, p.d * 0.42]) {
          woodProps.box(p.x + ox, py + 0.25, p.z + oz, 0.12, 0.5, 0.12, 1.0);
        }
      } else if (p.type === "closet") {
        woodProps.box(p.x, py + p.h * 0.5, p.z, p.w, p.h, p.d, 0.7);
        brassProps.box(p.x + 0.18, py + 1.05, p.z - p.d * 0.52, 0.08, 0.2, 0.05, 1.0);
        brassProps.box(p.x + 0.18, py + 1.05, p.z + p.d * 0.52, 0.08, 0.2, 0.05, 1.0);
      } else if (p.type === "safe") {
        metalProps.box(p.x, py + p.h * 0.5, p.z, p.w, p.h, p.d, 0.8);
        if (p.locked) brassProps.box(p.x, py + 0.68, p.z + p.d * 0.52, 0.24, 0.24, 0.08, 1.0);
        else greenGlow.box(p.x, py + 0.9, p.z + p.d * 0.52, 0.16, 0.08, 0.05, 1.0);
      } else if (p.type === "front_door") {
        if (!eng.isEscapeUnlocked()) {
          // Solid door + dynamic live lock indicators
          const dm = new MeshBuilder();
          dm.box(p.x, 1.35, p.z, 1.9, 2.7, 0.16, 0.6);
          this._drawDyn(dm, this.textures.door, [0.9, 0.82, 0.75]);
          if (eng.locks.planks >= 1) woodProps.box(p.x, 1.55, p.z - 0.12, 1.75, 0.22, 0.08, 1.0);
          if (eng.locks.planks >= 2) woodProps.box(p.x, 0.95, p.z - 0.12, 1.75, 0.22, 0.08, 1.0);
          if (eng.locks.wire) redProps.box(p.x, 1.25, p.z - 0.13, 1.65, 0.05, 0.05, 1.0);
          if (eng.locks.padlock) brassProps.box(p.x - 0.52, 1.25, p.z - 0.16, 0.22, 0.28, 0.1, 1.0);
          if (eng.locks.masterKey) metalProps.box(p.x + 0.52, 1.25, p.z - 0.15, 0.2, 0.14, 0.09, 1.0);
        } else {
          // Unlocked exit doorway glows softly pale green/moonlight to invite escape!
          greenGlow.box(p.x, 1.4, p.z + 2.8, 1.6, 2.6, 0.15, 1.0);
        }
      }
    }

    this._drawDyn(woodProps, this.textures.wood, [0.92, 0.82, 0.7]);
    this._drawDyn(metalProps, this.textures.concrete, [0.7, 0.74, 0.8]);
    this._drawDyn(redProps, this.textures.white, [0.68, 0.18, 0.15], [0.06, 0.01, 0.01]);
    this._drawDyn(brassProps, this.textures.white, [0.9, 0.72, 0.26], [0.08, 0.05, 0.01]);
    this._drawDyn(greenGlow, this.textures.white, [0.3, 0.9, 0.5], [0.18, 0.55, 0.28]);

    // 4. Bear traps
    const trapMb = new MeshBuilder();
    for (const t of eng.traps) {
      const spread = t.armed ? 0.34 : 0.1;
      trapMb.box(t.x, t.y + 0.04, t.z, 0.22, 0.05, 0.22, 1.0);
      trapMb.box(t.x - spread, t.y + 0.08, t.z, 0.08, 0.11, 0.65, 1.0);
      trapMb.box(t.x + spread, t.y + 0.08, t.z, 0.08, 0.11, 0.65, 1.0);
    }
    this._drawDyn(trapMb, this.textures.concrete, [0.55, 0.58, 0.62]);

    // 5. Collectible 3D items (subtle glint so players spot them in lantern light)
    for (const it of eng.items) {
      if (it.held || it.inSafe) continue;
      const im = new MeshBuilder();
      const def = ITEM_DEFS[it.kind];
      const bobY = it.y + Math.sin(nowSec * 2.8 + it.x) * 0.035;
      if (it.kind === "hammer") {
        im.box(it.x, bobY, it.z, 0.07, 0.07, 0.48, 1.0, nowSec * 0.8);
        im.box(it.x, bobY + 0.02, it.z + 0.18, 0.24, 0.1, 0.09, 1.0, nowSec * 0.8, it.x, it.z);
      } else if (it.kind === "pliers") {
        im.box(it.x - 0.05, bobY, it.z, 0.06, 0.05, 0.4, 1.0, nowSec * 0.7, it.x, it.z);
        im.box(it.x + 0.05, bobY, it.z, 0.06, 0.05, 0.4, 1.0, nowSec * 0.7, it.x, it.z);
      } else {
        im.box(it.x, bobY, it.z, 0.09, 0.06, 0.34, 1.0, nowSec * 1.1);
        im.box(it.x, bobY, it.z - 0.16, 0.16, 0.07, 0.12, 1.0, nowSec * 1.1, it.x, it.z);
      }
      this._drawDyn(im, this.textures.white, def.color, [def.color[0] * 0.22, def.color[1] * 0.22, def.color[2] * 0.22]);
    }

    // 6. Animated Granny figure (lurching dress, pale hunched head, glowing eerie eyes, bat)
    const g = eng.granny;
    const dress = new MeshBuilder();
    const skin = new MeshBuilder();
    const eyes = new MeshBuilder();
    const lurch = Math.sin(g.stride) * 0.08;
    const lean = g.state === "chase" ? 0.15 : 0.04;
    dress.box(g.x, g.y + 0.65, g.z, 0.56, 1.3, 0.44, 1.0, g.yaw);
    dress.box(g.x, g.y + 1.24 + lurch * 0.4, g.z, 0.62, 0.28, 0.46, 1.0, g.yaw);
    // Outstretched arm & wooden bat
    dress.box(g.x + 0.34, g.y + 1.18 + (g.state === "chase" ? 0.28 : 0), g.z - 0.22, 0.14, 0.14, 0.58, 1.0, g.yaw, g.x, g.z);
    skin.box(g.x + 0.36, g.y + 1.48 + (g.state === "chase" ? 0.28 : 0), g.z - 0.48, 0.09, 0.72, 0.09, 1.0, g.yaw, g.x, g.z);
    // Head + pale bun + glowing eyes facing forward along yaw
    skin.box(g.x, g.y + 1.56 + lurch * 0.5, g.z - lean, 0.34, 0.38, 0.34, 1.0, g.yaw, g.x, g.z);
    eyes.box(g.x - 0.08, g.y + 1.6 + lurch * 0.5, g.z - lean - 0.175, 0.06, 0.05, 0.04, 1.0, g.yaw, g.x, g.z);
    eyes.box(g.x + 0.08, g.y + 1.6 + lurch * 0.5, g.z - lean - 0.175, 0.06, 0.05, 0.04, 1.0, g.yaw, g.x, g.z);

    this._drawDyn(dress, this.textures.white, [0.24, 0.22, 0.24]);
    this._drawDyn(skin, this.textures.white, [0.76, 0.72, 0.66], [0.06, 0.05, 0.05]);
    this._drawDyn(eyes, this.textures.white, [1, 0.92, 0.78], [0.95, 0.85, 0.6]);

    // 7. First-person viewmodel (held lantern + item silhouette in screen bottom corners)
    if (eng.mode === "playing" && !eng.player.hiddenIn) {
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.uniformMatrix4fv(this.loc.uView, false, new Float32Array([
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
      ]));
      gl.uniform3f(this.loc.uCamPos, 0, 0, 0);
      gl.uniform3f(this.loc.uLanternPos, -0.35, -0.15, -0.55);
      gl.uniform1f(this.loc.uLanternStrength, eng.player.lanternOn ? 4.0 : 0.4);
      const bob = Math.sin(eng.player.bobPhase) * 0.018;

      if (eng.player.lanternOn) {
        const lan = new MeshBuilder();
        const lanGlass = new MeshBuilder();
        lan.box(-0.46, -0.34 + bob, -0.78, 0.12, 0.22, 0.12, 1.0);
        lanGlass.box(-0.46, -0.33 + bob, -0.78, 0.09, 0.12, 0.09, 1.0);
        this._drawDyn(lan, this.textures.concrete, [0.25, 0.2, 0.18]);
        this._drawDyn(lanGlass, this.textures.white, [1.0, 0.72, 0.3], [1.0, 0.65, 0.25]);
      }

      const held = eng.getHeldItem();
      if (held) {
        const hm = new MeshBuilder();
        const def = ITEM_DEFS[held.kind];
        hm.box(0.42, -0.32 + bob, -0.78, 0.09, 0.09, 0.38, 1.0);
        hm.box(0.42, -0.25 + bob, -0.92, 0.18, 0.1, 0.1, 1.0);
        this._drawDyn(hm, this.textures.white, def.color, [def.color[0] * 0.2, def.color[1] * 0.2, def.color[2] * 0.2]);
      }
    }
  }
}
