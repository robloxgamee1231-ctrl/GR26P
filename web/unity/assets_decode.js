// Real Unity Mesh, Texture2D, AudioClip, and Transform/SceneGraph decoders.
// Supports exact TypeTree objects (when embedded) and clearly labeled standard-layout fallbacks.

import { EndianReader } from "./serialized.js";

// Unity TextureFormat enum values (verified Unity 2019–2023+ & Unity 6)
export const TEX_FORMATS = {
  1: "Alpha8",
  2: "ARGB4444",
  3: "RGB24",
  4: "RGBA32",
  5: "ARGB32",
  7: "RGB565",
  10: "DXT1",
  12: "DXT5",
  13: "RGBA4444",
  14: "BGRA32",
  25: "BC7",
  28: "DXT1Crunched",
  29: "DXT5Crunched",
  34: "ETC_RGB4",
  45: "ETC2_RGB",
  46: "ETC2_RGBA1",
  47: "ETC2_RGBA8",
  48: "ASTC_4x4",
  49: "ASTC_5x5",
  50: "ASTC_6x6",
  51: "ASTC_8x8",
  52: "ASTC_10x10",
  53: "ASTC_12x12",
  64: "ETC_RGB4Crunched",
  65: "ETC2_RGBA8Crunched",
};

// Half-float (IEEE 754 binary16) to Float32
function f16ToF32(h) {
  const s = (h & 0x8000) >> 15;
  const e = (h & 0x7c00) >> 10;
  const f = h & 0x03ff;
  if (e === 0) return (s ? -1 : 1) * Math.pow(2, -14) * (f / 1024);
  if (e === 31) return f ? NaN : (s ? -Infinity : Infinity);
  return (s ? -1 : 1) * Math.pow(2, e - 15) * (1 + f / 1024);
}

function readAttr(dv, offset, format) {
  // Unity VertexAttributeFormat: 0=Float32, 1=Float16, 2=UNorm8, 3=SNorm8, 4=UNorm16, 5=SNorm16
  switch (format) {
    case 0: return dv.getFloat32(offset, true);
    case 1: return f16ToF32(dv.getUint16(offset, true));
    case 2: return dv.getUint8(offset) / 255;
    case 3: return Math.max(-1, dv.getInt8(offset) / 127);
    case 4: return dv.getUint16(offset, true) / 65535;
    case 5: return Math.max(-1, dv.getInt16(offset, true) / 32767);
    default: return dv.getFloat32(offset, true);
  }
}

function attrByteSize(format) {
  switch (format) {
    case 0: return 4;
    case 1: case 4: case 5: return 2;
    case 2: case 3: return 1;
    default: return 4;
  }
}

function computeSmoothNormals(positions, indices) {
  const norms = new Float32Array(positions.length);
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3;
    const ax = positions[b] - positions[a], ay = positions[b + 1] - positions[a + 1], az = positions[b + 2] - positions[a + 2];
    const bx = positions[c] - positions[a], by = positions[c + 1] - positions[a + 1], bz = positions[c + 2] - positions[a + 2];
    const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    norms[a] += nx; norms[a + 1] += ny; norms[a + 2] += nz;
    norms[b] += nx; norms[b + 1] += ny; norms[b + 2] += nz;
    norms[c] += nx; norms[c + 1] += ny; norms[c + 2] += nz;
  }
  for (let i = 0; i < norms.length; i += 3) {
    const l = Math.hypot(norms[i], norms[i + 1], norms[i + 2]);
    if (l > 1e-6) { norms[i] /= l; norms[i + 1] /= l; norms[i + 2] /= l; }
    else { norms[i + 1] = 1; }
  }
  return norms;
}

/**
 * Decodes a Unity Mesh TypeTree object into WebGL-ready typed arrays:
 * { name, positions: Float32Array, normals: Float32Array, uvs: Float32Array|null, indices: Uint32Array, vertexCount, triCount }
 */
export function decodeMeshFromTyped(obj, readStreamFn = null) {
  if (!obj) return null;
  const name = obj.m_Name || "Mesh";
  const vdata = obj.m_VertexData;
  if (!vdata) return null;

  const vertexCount = Number(vdata.m_VertexCount || 0);
  if (vertexCount <= 0 || vertexCount > 2_000_000) return null;

  let rawVerts = vdata.m_DataSize || vdata._typelessdata;
  if ((!rawVerts || rawVerts.length === 0) && obj.m_StreamData && readStreamFn) {
    rawVerts = readStreamFn(obj.m_StreamData);
  }
  if (!rawVerts || rawVerts.length === 0) return null;

  const channels = vdata.m_Channels || [];
  if (channels.length === 0) return null;

  // Compute stride per stream index
  const streamStrides = {};
  for (const ch of channels) {
    const dim = ch.dimension & 0x0f;
    if (dim === 0) continue;
    const end = ch.offset + dim * attrByteSize(ch.format);
    streamStrides[ch.stream] = Math.max(streamStrides[ch.stream] || 0, end);
  }
  const streamOffsets = {};
  let cursor = 0;
  const streamKeys = Object.keys(streamStrides).map(Number).sort((a, b) => a - b);
  for (const s of streamKeys) {
    streamOffsets[s] = cursor;
    cursor += streamStrides[s] * vertexCount;
    // Unity aligns vertex streams to 16 bytes
    const rem = cursor % 16;
    if (rem !== 0) cursor += 16 - rem;
  }

  const dv = new DataView(rawVerts.buffer, rawVerts.byteOffset, rawVerts.byteLength);
  const posCh = channels[0]; // channel 0 = Position
  const normCh = channels[1]; // channel 1 = Normal
  const uvCh = channels[4]; // channel 4 = TexCoord0 (Unity 2018+)
  if (!posCh || (posCh.dimension & 0x0f) < 3) return null;

  const positions = new Float32Array(vertexCount * 3);
  const hasNorm = normCh && (normCh.dimension & 0x0f) >= 3;
  const normals = hasNorm ? new Float32Array(vertexCount * 3) : null;
  const hasUv = uvCh && (uvCh.dimension & 0x0f) >= 2;
  const uvs = hasUv ? new Float32Array(vertexCount * 2) : null;

  const pStride = streamStrides[posCh.stream];
  const pBase = streamOffsets[posCh.stream] + posCh.offset;
  const pStep = attrByteSize(posCh.format);

  for (let i = 0; i < vertexCount; i++) {
    const o = pBase + i * pStride;
    if (o + pStep * 3 > rawVerts.length) break;
    // Flip X slightly? Keep right-handed Z or raw Unity coords cleanly.
    positions[i * 3] = readAttr(dv, o, posCh.format);
    positions[i * 3 + 1] = readAttr(dv, o + pStep, posCh.format);
    positions[i * 3 + 2] = readAttr(dv, o + pStep * 2, posCh.format);
  }
  if (hasNorm) {
    const nStride = streamStrides[normCh.stream];
    const nBase = streamOffsets[normCh.stream] + normCh.offset;
    const nStep = attrByteSize(normCh.format);
    for (let i = 0; i < vertexCount; i++) {
      const o = nBase + i * nStride;
      if (o + nStep * 3 > rawVerts.length) break;
      normals[i * 3] = readAttr(dv, o, normCh.format);
      normals[i * 3 + 1] = readAttr(dv, o + nStep, normCh.format);
      normals[i * 3 + 2] = readAttr(dv, o + nStep * 2, normCh.format);
    }
  }
  if (hasUv) {
    const uStride = streamStrides[uvCh.stream];
    const uBase = streamOffsets[uvCh.stream] + uvCh.offset;
    const uStep = attrByteSize(uvCh.format);
    for (let i = 0; i < vertexCount; i++) {
      const o = uBase + i * uStride;
      if (o + uStep * 2 > rawVerts.length) break;
      uvs[i * 2] = readAttr(dv, o, uvCh.format);
      uvs[i * 2 + 1] = readAttr(dv, o + uStep, uvCh.format);
    }
  }

  // Index buffer (16-bit if m_IndexFormat === 0, 32-bit if 1)
  const ibRaw = obj.m_IndexBuffer || new Uint8Array(0);
  const idx32 = obj.m_IndexFormat === 1;
  const idv = new DataView(ibRaw.buffer, ibRaw.byteOffset, ibRaw.byteLength);
  const idxCount = Math.floor(ibRaw.length / (idx32 ? 4 : 2));
  const indices = new Uint32Array(idxCount);
  for (let i = 0; i < idxCount; i++) {
    indices[i] = idx32 ? idv.getUint32(i * 4, true) : idv.getUint16(i * 2, true);
  }

  return {
    name,
    positions,
    normals: normals || computeSmoothNormals(positions, indices),
    uvs,
    indices,
    vertexCount,
    triCount: Math.floor(idxCount / 3),
    source: "typetree_exact",
  };
}

export function exportMeshToObj(mesh) {
  const lines = [`# Exported by GR26P Unity Port Lab — ${mesh.name}`, `o ${mesh.name.replace(/\s+/g, "_")}`];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    lines.push(`v ${mesh.positions[i].toFixed(5)} ${mesh.positions[i + 1].toFixed(5)} ${mesh.positions[i + 2].toFixed(5)}`);
  }
  if (mesh.uvs) {
    for (let i = 0; i < mesh.uvs.length; i += 2) {
      lines.push(`vt ${mesh.uvs[i].toFixed(5)} ${mesh.uvs[i + 1].toFixed(5)}`);
    }
  }
  for (let i = 0; i < mesh.normals.length; i += 3) {
    lines.push(`vn ${mesh.normals[i].toFixed(5)} ${mesh.normals[i + 1].toFixed(5)} ${mesh.normals[i + 2].toFixed(5)}`);
  }
  const hasUv = Boolean(mesh.uvs);
  for (let i = 0; i + 2 < mesh.indices.length; i += 3) {
    const a = mesh.indices[i] + 1, b = mesh.indices[i + 1] + 1, c = mesh.indices[i + 2] + 1;
    if (hasUv) lines.push(`f ${a}/${a}/${a} ${b}/${b}/${b} ${c}/${c}/${c}`);
    else lines.push(`f ${a}//${a} ${b}//${b} ${c}//${c}`);
  }
  return lines.join("\n") + "\n";
}

// --- Texture2D decoders (RGBA32, RGB24, ARGB32, BGRA32, Alpha8, DXT1/BC1, DXT5/BC3) ---
function rgb565ToRgb(v) {
  const r = (((v >> 11) & 31) * 255 + 15) / 31;
  const g = (((v >> 5) & 63) * 255 + 31) / 63;
  const b = ((v & 31) * 255 + 15) / 31;
  return [r | 0, g | 0, b | 0];
}

export function decodeDxt1(raw, w, h) {
  const rgba = new Uint8Array(w * h * 4);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const bw = Math.max(1, (w + 3) >> 2);
  const bh = Math.max(1, (h + 3) >> 2);
  let pos = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (pos + 8 > raw.length) return rgba;
      const c0v = dv.getUint16(pos, true);
      const c1v = dv.getUint16(pos + 2, true);
      const lut = dv.getUint32(pos + 4, true);
      pos += 8;
      const c0 = rgb565ToRgb(c0v);
      const c1 = rgb565ToRgb(c1v);
      const pal = [
        [c0[0], c0[1], c0[2], 255],
        [c1[0], c1[1], c1[2], 255],
        c0v > c1v
          ? [((2 * c0[0] + c1[0]) / 3) | 0, ((2 * c0[1] + c1[1]) / 3) | 0, ((2 * c0[2] + c1[2]) / 3) | 0, 255]
          : [((c0[0] + c1[0]) / 2) | 0, ((c0[1] + c1[1]) / 2) | 0, ((c0[2] + c1[2]) / 2) | 0, 255],
        c0v > c1v
          ? [((c0[0] + 2 * c1[0]) / 3) | 0, ((c0[1] + 2 * c1[1]) / 3) | 0, ((c0[2] + 2 * c1[2]) / 3) | 0, 255]
          : [0, 0, 0, 0],
      ];
      for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          const y = by * 4 + py;
          if (x >= w || y >= h) continue;
          const ci = (lut >>> ((py * 4 + px) * 2)) & 3;
          const dst = (y * w + x) * 4;
          rgba[dst] = pal[ci][0];
          rgba[dst + 1] = pal[ci][1];
          rgba[dst + 2] = pal[ci][2];
          rgba[dst + 3] = pal[ci][3];
        }
      }
    }
  }
  return rgba;
}

export function decodeDxt5(raw, w, h) {
  const rgba = new Uint8Array(w * h * 4);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const bw = Math.max(1, (w + 3) >> 2);
  const bh = Math.max(1, (h + 3) >> 2);
  let pos = 0;
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      if (pos + 16 > raw.length) return rgba;
      const a0 = raw[pos];
      const a1 = raw[pos + 1];
      const aPal = [a0, a1, 0, 0, 0, 0, 0, 0];
      if (a0 > a1) {
        for (let i = 1; i <= 6; i++) aPal[i + 1] = (((7 - i) * a0 + i * a1) / 7) | 0;
      } else {
        for (let i = 1; i <= 4; i++) aPal[i + 1] = (((5 - i) * a0 + i * a1) / 5) | 0;
        aPal[6] = 0;
        aPal[7] = 255;
      }
      const aLo = dv.getUint32(pos + 2, true);
      const aHi = dv.getUint16(pos + 6, true);
      const aBits = BigInt(aLo) | (BigInt(aHi) << 32n);

      const c0v = dv.getUint16(pos + 8, true);
      const c1v = dv.getUint16(pos + 10, true);
      const lut = dv.getUint32(pos + 12, true);
      pos += 16;

      const c0 = rgb565ToRgb(c0v);
      const c1 = rgb565ToRgb(c1v);
      const pal = [
        c0,
        c1,
        [((2 * c0[0] + c1[0]) / 3) | 0, ((2 * c0[1] + c1[1]) / 3) | 0, ((2 * c0[2] + c1[2]) / 3) | 0],
        [((c0[0] + 2 * c1[0]) / 3) | 0, ((c0[1] + 2 * c1[1]) / 3) | 0, ((c0[2] + 2 * c1[2]) / 3) | 0],
      ];
      for (let py = 0; py < 4; py++) {
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          const y = by * 4 + py;
          if (x >= w || y >= h) continue;
          const idx = py * 4 + px;
          const ci = (lut >>> (idx * 2)) & 3;
          const ai = Number((aBits >> BigInt(idx * 3)) & 7n);
          const dst = (y * w + x) * 4;
          rgba[dst] = pal[ci][0];
          rgba[dst + 1] = pal[ci][1];
          rgba[dst + 2] = pal[ci][2];
          rgba[dst + 3] = aPal[ai];
        }
      }
    }
  }
  return rgba;
}

export function decodeTexture2DFromTyped(obj, readStreamFn = null) {
  if (!obj) return null;
  const name = obj.m_Name || "Texture2D";
  const width = Number(obj.m_Width || 0);
  const height = Number(obj.m_Height || 0);
  const format = Number(obj.m_TextureFormat || 0);
  const formatName = TEX_FORMATS[format] || `Format_${format}`;
  if (width <= 0 || height <= 0 || width > 8192 || height > 8192) return null;

  let raw = obj["image data"];
  if ((!raw || raw.length === 0) && obj.m_StreamData && readStreamFn) {
    raw = readStreamFn(obj.m_StreamData);
  }
  if (!raw || raw.length === 0) {
    return { name, width, height, format, formatName, rgba: null, rawCompressed: null };
  }

  let rgba = null;
  if (format === 4) { // RGBA32
    rgba = raw.subarray(0, width * height * 4);
  } else if (format === 3) { // RGB24
    rgba = new Uint8Array(width * height * 4);
    for (let i = 0, s = 0; i < rgba.length && s + 2 < raw.length; i += 4, s += 3) {
      rgba[i] = raw[s]; rgba[i + 1] = raw[s + 1]; rgba[i + 2] = raw[s + 2]; rgba[i + 3] = 255;
    }
  } else if (format === 5) { // ARGB32
    rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i + 3 < rgba.length && i + 3 < raw.length; i += 4) {
      rgba[i] = raw[i + 1]; rgba[i + 1] = raw[i + 2]; rgba[i + 2] = raw[i + 3]; rgba[i + 3] = raw[i];
    }
  } else if (format === 14) { // BGRA32
    rgba = new Uint8Array(width * height * 4);
    for (let i = 0; i + 3 < rgba.length && i + 3 < raw.length; i += 4) {
      rgba[i] = raw[i + 2]; rgba[i + 1] = raw[i + 1]; rgba[i + 2] = raw[i]; rgba[i + 3] = raw[i + 3];
    }
  } else if (format === 1) { // Alpha8
    rgba = new Uint8Array(width * height * 4);
    for (let i = 0, s = 0; s < width * height && s < raw.length; i += 4, s++) {
      rgba[i] = 255; rgba[i + 1] = 255; rgba[i + 2] = 255; rgba[i + 3] = raw[s];
    }
  } else if (format === 7) { // RGB565
    rgba = new Uint8Array(width * height * 4);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let i = 0, s = 0; i + 3 < rgba.length && s + 1 < raw.length; i += 4, s += 2) {
      const [r, g, b] = rgb565ToRgb(dv.getUint16(s, true));
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = 255;
    }
  } else if (format === 13) { // RGBA4444
    rgba = new Uint8Array(width * height * 4);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let i = 0, s = 0; i + 3 < rgba.length && s + 1 < raw.length; i += 4, s += 2) {
      const v = dv.getUint16(s, true);
      rgba[i] = ((v >> 12) & 0xf) * 17;
      rgba[i + 1] = ((v >> 8) & 0xf) * 17;
      rgba[i + 2] = ((v >> 4) & 0xf) * 17;
      rgba[i + 3] = (v & 0xf) * 17;
    }
  } else if (format === 2) { // ARGB4444
    rgba = new Uint8Array(width * height * 4);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    for (let i = 0, s = 0; i + 3 < rgba.length && s + 1 < raw.length; i += 4, s += 2) {
      const v = dv.getUint16(s, true);
      rgba[i + 3] = ((v >> 12) & 0xf) * 17;
      rgba[i] = ((v >> 8) & 0xf) * 17;
      rgba[i + 1] = ((v >> 4) & 0xf) * 17;
      rgba[i + 2] = (v & 0xf) * 17;
    }
  } else if (format === 10) { // DXT1
    rgba = decodeDxt1(raw, width, height);
  } else if (format === 12) { // DXT5
    rgba = decodeDxt5(raw, width, height);
  }
  return { name, width, height, format, formatName, rgba, rawCompressed: rgba ? null : raw };
}

// --- Stripped-TypeTree fallback reader for object name only (verified Unity layout: int32 len + utf8) ---
export function tryReadObjectName(slice, littleEndian = true) {
  if (!slice || slice.length < 8) return null;
  try {
    const r = new EndianReader(slice, littleEndian, 0);
    const len = r.i32();
    if (len <= 0 || len > 128 || len > r.remaining) return null;
    const raw = r.bytes(len);
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] < 0x20 || raw[i] > 0x7e) return null;
    }
    return new TextDecoder("ascii").decode(raw);
  } catch {
    return null;
  }
}

// --- Transform local->world 4x4 matrix reconstruction (column-major WebGL order) ---
export function composeTrs(pos, rot, scale) {
  const x = rot.x || 0, y = rot.y || 0, z = rot.z || 0, w = rot.w ?? 1;
  const sx = scale.x ?? 1, sy = scale.y ?? 1, sz = scale.z ?? 1;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  return new Float32Array([
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    pos.x || 0, pos.y || 0, pos.z || 0, 1,
  ]);
}

export function mulMat4(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

// Reconstruct parent->child Transform world matrices and link MeshFilter -> Mesh pathIDs.
// Works strictly on SerializedFiles that embed TypeTrees (never guesses stripped offsets).
export function buildSceneHierarchy(sf) {
  const transforms = new Map();
  const gameObjects = new Map();
  const meshFilters = new Map(); // goPathId -> meshPathId (internal fileID=0)
  for (const obj of sf.objects) {
    if (!obj.typeTree) continue;
    if (obj.classID === 4 || obj.classID === 224) {
      const t = sf.readTypedObject(obj);
      if (t) transforms.set(obj.pathID.toString(), t);
    } else if (obj.classID === 1) {
      const g = sf.readTypedObject(obj);
      if (g) gameObjects.set(obj.pathID.toString(), g);
    } else if (obj.classID === 33) {
      const mf = sf.readTypedObject(obj);
      const goId = mf?.m_GameObject?.m_PathID;
      const meshId = mf?.m_Mesh?.m_FileID === 0 ? mf?.m_Mesh?.m_PathID : null;
      if (goId !== undefined && meshId !== null) {
        meshFilters.set(goId.toString(), meshId.toString());
      }
    }
  }

  const worldCache = new Map();
  const resolveWorld = (tid, visiting = new Set()) => {
    if (worldCache.has(tid)) return worldCache.get(tid);
    const t = transforms.get(tid);
    if (!t || visiting.has(tid)) return new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
    visiting.add(tid);
    const local = composeTrs(t.m_LocalPosition || {}, t.m_LocalRotation || {}, t.m_LocalScale || { x: 1, y: 1, z: 1 });
    const father = t.m_Father;
    const world = father && father.m_FileID === 0 && father.m_PathID && father.m_PathID !== 0n
      ? mulMat4(resolveWorld(father.m_PathID.toString(), visiting), local)
      : local;
    worldCache.set(tid, world);
    return world;
  };

  const nodes = [];
  for (const [tid, t] of transforms.entries()) {
    const goId = t.m_GameObject?.m_PathID?.toString() || "";
    const go = gameObjects.get(goId);
    const worldMatrix = resolveWorld(tid);
    nodes.push({
      transformId: tid,
      gameObjectId: goId,
      name: go?.m_Name || `Transform_${tid}`,
      meshPathId: meshFilters.get(goId) || null,
      worldMatrix,
    });
  }
  return nodes;
}

// Detect embedded audio format inside AudioClip bytes / .resource slices
export function sniffAudioMagic(bytes) {
  if (!bytes || bytes.length < 4) return null;
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return "ogg";
  if (bytes[0] === 0x46 && bytes[1] === 0x53 && bytes[2] === 0x42 && bytes[3] === 0x35) return "fsb5";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return "wav";
  return null;
}
