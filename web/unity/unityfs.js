// Pure-JS UnityFS AssetBundle reader (v6 / v7 / v8 used by Unity 2017–2023+ & Unity 6).
// Supports None (0), LZMA (1), LZ4 (2), and LZ4HC (3) block & header compression.
// Uses lazy per-block decompression on Blob or Uint8Array for low RAM usage on Chromebooks.

import { decompressLz4Block } from "./lz4.js";
import { decompressLzma } from "./lzma.js";

const dec = new TextDecoder("utf-8");

class BigEndianReader {
  constructor(bytes, offset = 0) {
    this.b = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.pos = offset;
  }
  u8() { return this.b[this.pos++]; }
  u16() { const v = this.dv.getUint16(this.pos, false); this.pos += 2; return v; }
  u32() { const v = this.dv.getUint32(this.pos, false); this.pos += 4; return v; }
  u64() {
    const hi = this.dv.getUint32(this.pos, false);
    const lo = this.dv.getUint32(this.pos + 4, false);
    this.pos += 8;
    return hi * 0x100000000 + lo;
  }
  cstr() {
    let end = this.pos;
    while (end < this.b.length && this.b[end] !== 0) end++;
    const s = dec.decode(this.b.subarray(this.pos, end));
    this.pos = Math.min(this.b.length, end + 1);
    return s;
  }
  align(n) {
    const rem = this.pos % n;
    if (rem !== 0) this.pos += n - rem;
  }
  bytes(len) {
    const out = this.b.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }
}

function decompressByFlag(compBytes, uncompSize, flags) {
  const mode = flags & 0x3f;
  if (mode === 0) {
    return compBytes.length === uncompSize ? compBytes : compBytes.subarray(0, uncompSize);
  }
  if (mode === 1) return decompressLzma(compBytes, uncompSize, { hasSizeHeader: false });
  if (mode === 2 || mode === 3) return decompressLz4Block(compBytes, uncompSize);
  throw new Error(`Unsupported UnityFS compression mode: ${mode}`);
}

export function isUnityFs(headBytes) {
  if (headBytes.length < 8) return false;
  return (
    headBytes[0] === 0x55 && headBytes[1] === 0x6e && headBytes[2] === 0x69 && headBytes[3] === 0x74 &&
    headBytes[4] === 0x79 && headBytes[5] === 0x46 && headBytes[6] === 0x53 && headBytes[7] === 0x00
  );
}

export async function openUnityFs(source) {
  // source can be Uint8Array or Blob
  const isBlob = typeof Blob !== "undefined" && source instanceof Blob;
  const totalSize = isBlob ? source.size : source.length;
  const readRange = async (start, end) => {
    if (isBlob) return new Uint8Array(await source.slice(start, end).arrayBuffer());
    return source.subarray(start, end);
  };

  const head = await readRange(0, Math.min(totalSize, 256));
  if (!isUnityFs(head)) throw new Error("Not a UnityFS bundle (bad magic)");

  const hr = new BigEndianReader(head, 0);
  const signature = hr.cstr();
  const formatVersion = hr.u32();
  const unityVersion = hr.cstr();
  const unityRevision = hr.cstr();
  const bundleSize = hr.u64();
  const compInfoSize = hr.u32();
  const uncompInfoSize = hr.u32();
  const archiveFlags = hr.u32();

  // UnityFS >= 7 aligns header to 16 bytes before blocksInfo/data
  if (formatVersion >= 7) {
    hr.align(16);
  }
  const afterHeaderPos = hr.pos;

  const blocksInfoAtEnd = (archiveFlags & 0x80) !== 0;
  const needPadAtStart = (archiveFlags & 0x200) !== 0;

  let compInfoBytes;
  let dataStart;
  if (blocksInfoAtEnd) {
    const infoStart = Math.max(afterHeaderPos, bundleSize - compInfoSize);
    compInfoBytes = await readRange(infoStart, infoStart + compInfoSize);
    dataStart = afterHeaderPos;
  } else {
    compInfoBytes = await readRange(afterHeaderPos, afterHeaderPos + compInfoSize);
    dataStart = afterHeaderPos + compInfoSize;
  }

  if (needPadAtStart) {
    const rem = dataStart % 16;
    if (rem !== 0) dataStart += 16 - rem;
  }

  const infoRaw = decompressByFlag(compInfoBytes, uncompInfoSize, archiveFlags);
  const ir = new BigEndianReader(infoRaw, 0);
  ir.bytes(16); // uncompressed data hash (MD4/MD5 placeholder)

  const blockCount = ir.u32();
  const blocks = [];
  let compCursor = dataStart;
  let uncompCursor = 0;
  for (let i = 0; i < blockCount; i++) {
    const uncompSize = ir.u32();
    const compSize = ir.u32();
    const flags = ir.u16();
    blocks.push({ index: i, uncompSize, compSize, flags, compOffset: compCursor, uncompOffset: uncompCursor });
    compCursor += compSize;
    uncompCursor += uncompSize;
  }

  const nodeCount = ir.u32();
  const nodes = [];
  for (let i = 0; i < nodeCount; i++) {
    const offset = ir.u64();
    const size = ir.u64();
    const flags = ir.u32();
    const path = ir.cstr();
    nodes.push({ path, offset, size, flags, isSerialized: (flags & 0x04) !== 0 });
  }

  // Tiny LRU cache (up to 6 decoded blocks) so sequential node reads don't re-inflate blocks.
  const blockCache = new Map();
  async function getBlock(blk) {
    if (blockCache.has(blk.index)) return blockCache.get(blk.index);
    const comp = await readRange(blk.compOffset, blk.compOffset + blk.compSize);
    const raw = decompressByFlag(comp, blk.uncompSize, blk.flags);
    if (blockCache.size >= 6) blockCache.delete(blockCache.keys().next().value);
    blockCache.set(blk.index, raw);
    return raw;
  }

  async function readNode(node, maxBytes = null) {
    const want = maxBytes !== null ? Math.min(node.size, maxBytes) : node.size;
    const out = new Uint8Array(want);
    const start = node.offset;
    const end = node.offset + want;
    let dp = 0;
    for (const blk of blocks) {
      const bStart = blk.uncompOffset;
      const bEnd = blk.uncompOffset + blk.uncompSize;
      if (bEnd <= start) continue;
      if (bStart >= end) break;
      const raw = await getBlock(blk);
      const copyStart = Math.max(start, bStart) - bStart;
      const copyEnd = Math.min(end, bEnd) - bStart;
      out.set(raw.subarray(copyStart, copyEnd), dp);
      dp += copyEnd - copyStart;
    }
    return out;
  }

  const compressionModes = [...new Set(blocks.map((b) => b.flags & 0x3f))];
  return {
    signature,
    formatVersion,
    unityVersion,
    unityRevision,
    bundleSize,
    archiveFlags,
    compressionModes,
    blockCount,
    nodes,
    readNode,
    findNode: (name) => nodes.find((n) => n.path === name || n.path.endsWith(`/${name}`)) || null,
  };
}
