import { exportMeshToObj } from "./assets_decode.js";
import { loadUnityPackageFromFile } from "./loader.js";

const $ = (id) => document.getElementById(id);

let pkg = null;
let activeTab = "meshes";
let activeMesh = null;
let wireframe = false;

// --- Minimal WebGL Mesh Viewer (WASD + drag-look + wheel zoom) ---
const canvas = $("vp-canvas");
const gl = canvas.getContext("webgl", { antialias: true });
let prog = null, loc = null, vboPos = null, vboNorm = null, ibo = null, idxCount = 0;
let cam = { x: 0, y: 1.5, z: 5, yaw: 0, pitch: -0.2 };
const keys = new Set();
let drag = null;

if (gl) {
  const vs = `
    attribute vec3 aPos; attribute vec3 aNorm;
    uniform mat4 uProj; uniform mat4 uView;
    varying vec3 vN;
    void main() { vN = aNorm; gl_Position = uProj * uView * vec4(aPos, 1.0); }`;
  const fs = `
    precision mediump float; varying vec3 vN;
    void main() {
      vec3 L = normalize(vec3(0.4, 0.8, 0.6));
      float d = abs(dot(normalize(vN), L)) * 0.78 + 0.22;
      gl_FragColor = vec4(vec3(0.76, 0.82, 0.88) * d, 1.0);
    }`;
  const compile = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  prog = gl.createProgram();
  gl.attachShader(prog, compile(gl.VERTEX_SHADER, vs));
  gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  loc = {
    aPos: gl.getAttribLocation(prog, "aPos"),
    aNorm: gl.getAttribLocation(prog, "aNorm"),
    uProj: gl.getUniformLocation(prog, "uProj"),
    uView: gl.getUniformLocation(prog, "uView"),
  };
  gl.enableVertexAttribArray(loc.aPos);
  gl.enableVertexAttribArray(loc.aNorm);
  gl.enable(gl.DEPTH_TEST);
  gl.getExtension("OES_element_index_uint");
  vboPos = gl.createBuffer();
  vboNorm = gl.createBuffer();
  ibo = gl.createBuffer();
}

function perspective(fov, aspect, near, far) {
  const f = 1 / Math.tan(fov / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

function lookMatrix(px, py, pz, yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const r00 = cy, r01 = 0, r02 = -sy;
  const r10 = sy * sp, r11 = cp, r12 = cy * sp;
  const r20 = sy * cp, r21 = -sp, r22 = cy * cp;
  return new Float32Array([
    r00, r10, r20, 0, r01, r11, r21, 0, r02, r12, r22, 0,
    -(r00 * px + r01 * py + r02 * pz), -(r10 * px + r11 * py + r12 * pz), -(r20 * px + r21 * py + r22 * pz), 1,
  ]);
}

function frameMesh(mesh) {
  if (!mesh || !mesh.positions.length) return;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    minX = Math.min(minX, mesh.positions[i]); maxX = Math.max(maxX, mesh.positions[i]);
    minY = Math.min(minY, mesh.positions[i + 1]); maxY = Math.max(maxY, mesh.positions[i + 1]);
    minZ = Math.min(minZ, mesh.positions[i + 2]); maxZ = Math.max(maxZ, mesh.positions[i + 2]);
  }
  const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
  const radius = Math.max(0.5, Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) * 0.5);
  cam = { x: cx, y: cy + radius * 0.4, z: cz + radius * 2.2, yaw: 0, pitch: -0.18 };
}

function uploadMesh(mesh) {
  if (!gl || !mesh) return;
  gl.bindBuffer(gl.ARRAY_BUFFER, vboPos);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.positions, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ARRAY_BUFFER, vboNorm);
  gl.bufferData(gl.ARRAY_BUFFER, mesh.normals, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
  idxCount = mesh.indices.length;
  activeMesh = mesh;
  $("btn-export-obj").disabled = false;
  $("vp-title").textContent = `${mesh.name} — ${mesh.vertexCount} verts, ${mesh.triCount} tris (${mesh.source})`;
  frameMesh(mesh);
}

canvas.addEventListener("mousedown", (e) => { drag = { x: e.clientX, y: e.clientY }; });
window.addEventListener("mouseup", () => { drag = null; });
window.addEventListener("mousemove", (e) => {
  if (!drag) return;
  cam.yaw -= (e.clientX - drag.x) * 0.006;
  cam.pitch = Math.max(-1.4, Math.min(1.4, cam.pitch - (e.clientY - drag.y) * 0.006));
  drag = { x: e.clientX, y: e.clientY };
});
window.addEventListener("keydown", (e) => { if (document.activeElement?.tagName !== "INPUT") keys.add(e.code); });
window.addEventListener("keyup", (e) => keys.delete(e.code));

let lastTs = performance.now();
function render(ts) {
  const dt = Math.min(0.05, (ts - lastTs) / 1000);
  lastTs = ts;
  if (gl) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr));
    const h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.clearColor(0.035, 0.045, 0.065, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const speed = (keys.has("ShiftLeft") ? 14 : 5) * dt;
    const fx = -Math.sin(cam.yaw), fz = -Math.cos(cam.yaw);
    const rx = Math.cos(cam.yaw), rz = -Math.sin(cam.yaw);
    if (keys.has("KeyW")) { cam.x += fx * speed; cam.z += fz * speed; }
    if (keys.has("KeyS")) { cam.x -= fx * speed; cam.z -= fz * speed; }
    if (keys.has("KeyD")) { cam.x += rx * speed; cam.z += rz * speed; }
    if (keys.has("KeyA")) { cam.x -= rx * speed; cam.z -= rz * speed; }
    if (keys.has("Space")) cam.y += speed;
    if (keys.has("KeyC")) cam.y -= speed;

    if (idxCount > 0) {
      gl.uniformMatrix4fv(loc.uProj, false, perspective(Math.PI * 0.35, w / h, 0.05, 500));
      gl.uniformMatrix4fv(loc.uView, false, lookMatrix(cam.x, cam.y, cam.z, cam.yaw, cam.pitch));
      gl.bindBuffer(gl.ARRAY_BUFFER, vboPos);
      gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, vboNorm);
      gl.vertexAttribPointer(loc.aNorm, 3, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo);
      gl.drawElements(wireframe ? gl.LINES : gl.TRIANGLES, idxCount, gl.UNSIGNED_INT, 0);
    }
  }
  requestAnimationFrame(render);
}
requestAnimationFrame(render);

// Attempt hardware GPU decode for Android ETC2 / ASTC / BC7 compressed textures
function tryGpuCompressedToDataUrl(dec) {
  if (!dec?.rawCompressed) return null;
  const off = document.createElement("canvas");
  off.width = dec.width; off.height = dec.height;
  const c = off.getContext("webgl2") || off.getContext("webgl");
  if (!c) return null;
  const etc = c.getExtension("WEBGL_compressed_texture_etc");
  const etc1 = c.getExtension("WEBGL_compressed_texture_etc1");
  const astc = c.getExtension("WEBGL_compressed_texture_astc");
  const s3tc = c.getExtension("WEBGL_compressed_texture_s3tc");
  const fmtMap = {
    34: etc1?.COMPRESSED_RGB_ETC1_WEBGL,
    45: etc?.COMPRESSED_RGB8_ETC2,
    46: etc?.COMPRESSED_RGB8_PUNCHTHROUGH_ALPHA1_ETC2,
    47: etc?.COMPRESSED_RGBA8_ETC2_EAC,
    48: astc?.COMPRESSED_RGBA_ASTC_4x4_KHR,
    49: astc?.COMPRESSED_RGBA_ASTC_5x5_KHR,
    50: astc?.COMPRESSED_RGBA_ASTC_6x6_KHR,
    51: astc?.COMPRESSED_RGBA_ASTC_8x8_KHR,
    52: astc?.COMPRESSED_RGBA_ASTC_10x10_KHR,
    53: astc?.COMPRESSED_RGBA_ASTC_12x12_KHR,
    10: s3tc?.COMPRESSED_RGB_S3TC_DXT1_EXT,
    12: s3tc?.COMPRESSED_RGBA_S3TC_DXT5_EXT,
  };
  const glFmt = fmtMap[dec.format];
  if (!glFmt) return null;
  // Slice strictly to mip level 0 size (Unity stores full mip chains in image data)
  const astcBlock = { 48: [4, 4], 49: [5, 5], 50: [6, 6], 51: [8, 8], 52: [10, 10], 53: [12, 12] }[dec.format];
  let level0Bytes;
  if (astcBlock) {
    level0Bytes = Math.ceil(dec.width / astcBlock[0]) * Math.ceil(dec.height / astcBlock[1]) * 16;
  } else {
    const bpb = (dec.format === 47 || dec.format === 12) ? 16 : 8;
    level0Bytes = Math.ceil(dec.width / 4) * Math.ceil(dec.height / 4) * bpb;
  }
  if (dec.rawCompressed.length < level0Bytes) return null;
  const mip0 = dec.rawCompressed.subarray(0, level0Bytes);
  const tex = c.createTexture();
  c.bindTexture(c.TEXTURE_2D, tex);
  c.texParameteri(c.TEXTURE_2D, c.TEXTURE_MIN_FILTER, c.NEAREST);
  c.texParameteri(c.TEXTURE_2D, c.TEXTURE_MAG_FILTER, c.NEAREST);
  c.texParameteri(c.TEXTURE_2D, c.TEXTURE_WRAP_S, c.CLAMP_TO_EDGE);
  c.texParameteri(c.TEXTURE_2D, c.TEXTURE_WRAP_T, c.CLAMP_TO_EDGE);
  c.compressedTexImage2D(c.TEXTURE_2D, 0, glFmt, dec.width, dec.height, 0, mip0);
  if (c.getError() !== c.NO_ERROR) return null;
  const vs = c.createShader(c.VERTEX_SHADER);
  c.shaderSource(vs, "attribute vec2 p; varying vec2 v; void main(){ v=p*0.5+0.5; gl_Position=vec4(p,0.0,1.0); }");
  c.compileShader(vs);
  const fs = c.createShader(c.FRAGMENT_SHADER);
  c.shaderSource(fs, "precision mediump float; varying vec2 v; uniform sampler2D t; void main(){ gl_FragColor=texture2D(t, vec2(v.x, 1.0-v.y)); }");
  c.compileShader(fs);
  const pr = c.createProgram();
  c.attachShader(pr, vs); c.attachShader(pr, fs); c.linkProgram(pr); c.useProgram(pr);
  const b = c.createBuffer();
  c.bindBuffer(c.ARRAY_BUFFER, b);
  c.bufferData(c.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), c.STATIC_DRAW);
  const ap = c.getAttribLocation(pr, "p");
  c.enableVertexAttribArray(ap);
  c.vertexAttribPointer(ap, 2, c.FLOAT, false, 0, 0);
  c.viewport(0, 0, dec.width, dec.height);
  c.drawArrays(c.TRIANGLE_STRIP, 0, 4);
  return off.toDataURL("image/png");
}

// --- UI wiring ---
function renderList() {
  const el = $("list");
  el.innerHTML = "";
  if (!pkg) return;
  const q = $("filter").value.trim().toLowerCase();
  const addRow = (label, meta, onClick) => {
    const d = document.createElement("div");
    d.className = "item";
    d.innerHTML = `<span></span><small></small>`;
    d.children[0].textContent = label;
    d.children[1].textContent = meta;
    if (onClick) d.addEventListener("click", onClick);
    el.appendChild(d);
  };

  if (activeTab === "meshes") {
    const rows = pkg.meshes.filter((m) => !q || m.name.toLowerCase().includes(q)).slice(0, 400);
    if (!rows.length) addRow("No matching meshes", "");
    for (const m of rows) {
      addRow(m.name, m.hasTypeTree ? `${m.byteSize} B` : "no TypeTree", async () => {
        $("tex-preview").classList.add("hidden");
        const decoded = await m.decode();
        if (!decoded) {
          $("vp-title").textContent = `${m.name}: TypeTree stripped (cannot safely decode without guessing layout)`;
          return;
        }
        uploadMesh(decoded);
      });
    }
  } else if (activeTab === "textures") {
    const rows = pkg.textures.filter((t) => !q || t.name.toLowerCase().includes(q)).slice(0, 400);
    if (!rows.length) addRow("No matching textures", "");
    for (const t of rows) {
      addRow(t.name, t.hasTypeTree ? `${t.byteSize} B` : "no TypeTree", async () => {
        const dec = await t.decode();
        if (!dec) {
          $("vp-title").textContent = `${t.name}: TypeTree stripped`;
          return;
        }
        let url = null;
        if (dec.rgba) {
          const c = document.createElement("canvas");
          c.width = dec.width; c.height = dec.height;
          const ctx = c.getContext("2d");
          const id = ctx.createImageData(dec.width, dec.height);
          id.data.set(dec.rgba);
          ctx.putImageData(id, 0, 0);
          url = c.toDataURL("image/png");
        } else {
          url = tryGpuCompressedToDataUrl(dec);
        }
        if (!url) {
          $("vp-title").textContent = `${t.name}: ${dec.width}x${dec.height} ${dec.formatName} (browser GPU lacks extension to decode)`;
          return;
        }
        $("tex-img").src = url;
        $("tex-dl").href = url;
        $("tex-dl").download = `${dec.name}.png`;
        $("tex-meta").textContent = `${dec.name} · ${dec.width}×${dec.height} · ${dec.formatName}${dec.rgba ? " (CPU)" : " (GPU)"}`;
        $("tex-preview").classList.remove("hidden");
      });
    }
  } else if (activeTab === "audio") {
    const rows = pkg.audioClips.filter((a) => !q || a.name.toLowerCase().includes(q)).slice(0, 400);
    if (!rows.length) addRow("No matching AudioClips", "");
    for (const a of rows) addRow(a.name, `${a.magic || "external .resource"} · ${a.byteSize} B`);
  } else if (activeTab === "metadata") {
    const md = pkg.metadata;
    if (!md) addRow("No global-metadata.dat found", "");
    else if (md.encrypted) addRow(md.error, md.magicHex || "encrypted");
    else {
      const pool = q ? md.identifiers.filter((s) => s.toLowerCase().includes(q)) : md.gameplayHits;
      for (const s of pool.slice(0, 400)) addRow(s, q ? "identifier" : "gameplay hit");
    }
  } else if (activeTab === "classes") {
    const entries = Object.entries(pkg.classSummary).sort((a, b) => b[1] - a[1]);
    for (const [cls, cnt] of entries) {
      if (!q || cls.toLowerCase().includes(q)) addRow(cls, `${cnt}`);
    }
  }
}

async function handleFile(file) {
  $("status").textContent = `Opening ${file.name}...`;
  $("summary").classList.add("hidden");
  try {
    pkg = await loadUnityPackageFromFile(file, (msg) => { $("status").textContent = msg; });
    const lines = [
      `File: ${pkg.fileName} (${(pkg.sizeBytes / 1048576).toFixed(1)} MiB, ${pkg.sourceKind})`,
      `Unity: ${pkg.unityVersion || "?"}  TypeTrees: ${pkg.hasTypeTrees}`,
      `Bundles: ${pkg.bundles.length}  SerializedFiles: ${pkg.serializedFileCount}  Streams: ${pkg.streamCount}`,
      `Meshes: ${pkg.meshes.length}  Textures: ${pkg.textures.length}  AudioClips: ${pkg.audioClips.length}  SceneNodes: ${pkg.sceneNodes.length}`,
      pkg.metadata
        ? (pkg.metadata.encrypted
            ? `IL2CPP metadata: ENCRYPTED (${pkg.metadata.magicHex})`
            : `IL2CPP metadata v${pkg.metadata.version}: ${pkg.metadata.totalIdentifiers} identifiers, ${pkg.metadata.gameplayHits.length} gameplay hits`)
        : "IL2CPP metadata: none",
    ];
    $("summary").textContent = lines.join("\n");
    $("summary").classList.remove("hidden");
    const hasLinkedScene = pkg.sceneNodes.some((n) => n.meshPathId);
    $("btn-load-scene").disabled = !hasLinkedScene;
    $("status").textContent = hasLinkedScene
      ? "Loaded locally. Click Load Scene or any asset on the left."
      : "Loaded locally. Click any Mesh or Texture on the left.";
    renderList();
  } catch (e) {
    $("status").textContent = `Error: ${e.message || e}`;
    console.error(e);
  }
}

const drop = $("drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("dragover"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("dragover"); }));
drop.addEventListener("drop", (e) => { const f = e.dataTransfer?.files?.[0]; if (f) handleFile(f); });
$("file-input").addEventListener("change", (e) => { const f = e.target.files?.[0]; if (f) handleFile(f); });

document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    activeTab = btn.dataset.tab;
    renderList();
  });
});
$("filter").addEventListener("input", renderList);
$("tex-close").addEventListener("click", () => $("tex-preview").classList.add("hidden"));
$("btn-reset-cam").addEventListener("click", () => frameMesh(activeMesh));
$("btn-wire").addEventListener("click", () => {
  wireframe = !wireframe;
  $("btn-wire").textContent = `Wireframe: ${wireframe ? "ON" : "OFF"}`;
});
$("btn-load-scene").addEventListener("click", async () => {
  if (!pkg) return;
  const linked = pkg.sceneNodes.filter((n) => n.meshPathId).slice(0, 200);
  if (!linked.length) return;
  const meshByKey = new Map(pkg.meshes.map((m) => [`${m.file}#${m.pathId}`, m]));
  const decodedCache = new Map();
  const posArr = [], normArr = [], idxArr = [];
  let vOffset = 0;
  for (const node of linked) {
    const key = `${node.file}#${node.meshPathId}`;
    const entry = meshByKey.get(key);
    if (!entry) continue;
    let mesh = decodedCache.get(key);
    if (mesh === undefined) {
      mesh = await entry.decode();
      decodedCache.set(key, mesh);
    }
    if (!mesh) continue;
    const m = node.worldMatrix;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      const x = mesh.positions[i], y = mesh.positions[i + 1], z = mesh.positions[i + 2];
      posArr.push(
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
      );
      const nx = mesh.normals[i], ny = mesh.normals[i + 1], nz = mesh.normals[i + 2];
      const tx = m[0] * nx + m[4] * ny + m[8] * nz;
      const ty = m[1] * nx + m[5] * ny + m[9] * nz;
      const tz = m[2] * nx + m[6] * ny + m[10] * nz;
      const nl = Math.hypot(tx, ty, tz) || 1;
      normArr.push(tx / nl, ty / nl, tz / nl);
    }
    for (let i = 0; i < mesh.indices.length; i++) idxArr.push(mesh.indices[i] + vOffset);
    vOffset += mesh.vertexCount;
  }
  if (!vOffset) return;
  $("tex-preview").classList.add("hidden");
  uploadMesh({
    name: `${pkg.fileName}_scene`,
    positions: new Float32Array(posArr),
    normals: new Float32Array(normArr),
    uvs: null,
    indices: new Uint32Array(idxArr),
    vertexCount: vOffset,
    triCount: Math.floor(idxArr.length / 3),
    source: `scene (${linked.length} nodes)`,
  });
});

$("btn-export-obj").addEventListener("click", () => {
  if (!activeMesh) return;
  const blob = new Blob([exportMeshToObj(activeMesh)], { type: "text/plain" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${activeMesh.name.replace(/[^\w-]+/g, "_")}.obj`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
});
