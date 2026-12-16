// Random-access Blob/Uint8Array ZIP reader and page-aligned APK ZIP writer (zero deps).
// Uses Blob.slice so a 250-600 MB APK/zip can be inspected & repacked with low memory overhead.

const utf8Enc = new TextEncoder();
const utf8Dec = new TextDecoder("utf-8");

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function readRange(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

async function inflateRaw(bytes) {
  const ds = new DecompressionStream("deflate-raw");
  const resp = new Response(ds.readable).arrayBuffer();
  const writer = ds.writable.getWriter();
  await writer.write(bytes);
  await writer.close();
  return new Uint8Array(await resp);
}

async function deflateRaw(bytes) {
  const cs = new CompressionStream("deflate-raw");
  const resp = new Response(cs.readable).arrayBuffer();
  const writer = cs.writable.getWriter();
  await writer.write(bytes);
  await writer.close();
  return new Uint8Array(await resp);
}

export async function openZipBlob(blob) {
  const size = blob.size;
  const tailLen = Math.min(size, 65557);
  const tailStart = size - tailLen;
  const tail = await readRange(blob, tailStart, size);
  const dv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let eocdPos = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error("ZIP End of Central Directory not found");

  const entryCount = dv.getUint16(eocdPos + 10, true);
  const cdSize = dv.getUint32(eocdPos + 12, true);
  const cdOffset = dv.getUint32(eocdPos + 16, true);
  if (cdOffset + cdSize > size) throw new Error("ZIP Central Directory exceeds file bounds");

  const cdBytes = await readRange(blob, cdOffset, cdOffset + cdSize);
  const cdDv = new DataView(cdBytes.buffer, cdBytes.byteOffset, cdBytes.byteLength);

  const entries = [];
  const byName = new Map();
  let pos = 0;
  for (let i = 0; i < entryCount; i++) {
    if (pos + 46 > cdBytes.length || cdDv.getUint32(pos, true) !== 0x02014b50) {
      throw new Error(`Corrupt Central Directory entry at ${pos}`);
    }
    const flags = cdDv.getUint16(pos + 8, true);
    const method = cdDv.getUint16(pos + 10, true);
    const crc = cdDv.getUint32(pos + 16, true);
    const compSize = cdDv.getUint32(pos + 20, true);
    const uncompSize = cdDv.getUint32(pos + 24, true);
    const nameLen = cdDv.getUint16(pos + 28, true);
    const extraLen = cdDv.getUint16(pos + 30, true);
    const commentLen = cdDv.getUint16(pos + 32, true);
    const localHeaderOffset = cdDv.getUint32(pos + 42, true);
    const name = utf8Dec.decode(cdBytes.subarray(pos + 46, pos + 46 + nameLen));
    const entry = { name, flags, method, crc, compSize, uncompSize, localHeaderOffset };
    entries.push(entry);
    byName.set(name, entry);
    pos += 46 + nameLen + extraLen + commentLen;
  }

  async function getDataOffset(entry) {
    const lhdr = await readRange(blob, entry.localHeaderOffset, entry.localHeaderOffset + 30);
    const ldv = new DataView(lhdr.buffer, lhdr.byteOffset, lhdr.byteLength);
    if (ldv.getUint32(0, true) !== 0x04034b50) throw new Error(`Invalid local header for ${entry.name}`);
    const fnameLen = ldv.getUint16(26, true);
    const extraLen = ldv.getUint16(28, true);
    return entry.localHeaderOffset + 30 + fnameLen + extraLen;
  }

  async function readRawCompressedSlice(entry) {
    const dataOff = await getDataOffset(entry);
    return blob.slice(dataOff, dataOff + entry.compSize);
  }

  async function readEntryBytes(entry, maxBytes = null) {
    const dataOff = await getDataOffset(entry);
    if (entry.method === 0) {
      const end = maxBytes !== null ? dataOff + Math.min(entry.compSize, maxBytes) : dataOff + entry.compSize;
      return readRange(blob, dataOff, end);
    }
    if (entry.method === 8) {
      const comp = await readRange(blob, dataOff, dataOff + entry.compSize);
      const out = await inflateRaw(comp);
      return maxBytes !== null && out.length > maxBytes ? out.subarray(0, maxBytes) : out;
    }
    throw new Error(`Unsupported ZIP compression method ${entry.method} on ${entry.name}`);
  }

  return { size, entries, byName, getDataOffset, readRawCompressedSlice, readEntryBytes };
}

export function isV1SignatureEntry(name) {
  if (!name.startsWith("META-INF/")) return false;
  const upper = name.toUpperCase();
  if (upper === "META-INF/MANIFEST.MF") return true;
  const base = upper.slice("META-INF/".length);
  if (base.includes("/")) return false;
  return base.endsWith(".SF") || base.endsWith(".RSA") || base.endsWith(".DSA") || base.endsWith(".EC") || base.startsWith("SIG-");
}

export class AlignedApkBuilder {
  constructor(soAlign = 16384) {
    this.soAlign = soAlign;
    this.parts = [];
    this.cdEntries = [];
    this.offset = 0;
    this.count = 0;
  }

  _alignFor(name, method) {
    if (method !== 0) return 1;
    if (name.startsWith("lib/") && name.endsWith(".so")) return this.soAlign;
    return 4;
  }

  _pushEntry(name, method, crc, compSize, uncompSize, payloadPart) {
    const fname = utf8Enc.encode(name);
    const align = this._alignFor(name, method);
    const localOffset = this.offset;
    let extraLen = 0;
    if (align > 1) {
      const base = localOffset + 30 + fname.length;
      const rem = base % align;
      extraLen = rem === 0 ? 0 : align - rem;
    }

    const lhdr = new Uint8Array(30 + fname.length + extraLen);
    const ldv = new DataView(lhdr.buffer);
    ldv.setUint32(0, 0x04034b50, true);
    ldv.setUint16(4, 20, true);
    ldv.setUint16(6, 0x0800, true); // UTF-8 flag
    ldv.setUint16(8, method, true);
    ldv.setUint16(10, 0, true);
    ldv.setUint16(12, 0x0021, true);
    ldv.setUint32(14, crc >>> 0, true);
    ldv.setUint32(18, compSize >>> 0, true);
    ldv.setUint32(22, uncompSize >>> 0, true);
    ldv.setUint16(26, fname.length, true);
    ldv.setUint16(28, extraLen, true);
    lhdr.set(fname, 30);

    this.parts.push(lhdr);
    this.parts.push(payloadPart);
    this.offset += lhdr.length + compSize;

    const cd = new Uint8Array(46 + fname.length);
    const cdv = new DataView(cd.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, (3 << 8) | 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0x0800, true);
    cdv.setUint16(10, method, true);
    cdv.setUint16(12, 0, true);
    cdv.setUint16(14, 0x0021, true);
    cdv.setUint32(16, crc >>> 0, true);
    cdv.setUint32(20, compSize >>> 0, true);
    cdv.setUint32(24, uncompSize >>> 0, true);
    cdv.setUint16(28, fname.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, localOffset >>> 0, true);
    cd.set(fname, 46);
    this.cdEntries.push(cd);
    this.count++;
  }

  async addBytes(name, data, { store = false } = {}) {
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const crc = crc32(bytes);
    if (store) {
      this._pushEntry(name, 0, crc, bytes.length, bytes.length, bytes);
      return;
    }
    const comp = await deflateRaw(bytes);
    if (comp.length >= bytes.length) {
      this._pushEntry(name, 0, crc, bytes.length, bytes.length, bytes);
    } else {
      this._pushEntry(name, 8, crc, comp.length, bytes.length, comp);
    }
  }

  // Zero-recompression passthrough preserving low RAM usage for large Unity assets/OBBs/SOs!
  addRawBlobEntry(name, method, crc, compSize, uncompSize, rawSliceBlob) {
    this._pushEntry(name, method, crc, compSize, uncompSize, rawSliceBlob);
  }

  finishParts() {
    const cdOffset = this.offset;
    let cdSize = 0;
    for (const c of this.cdEntries) cdSize += c.length;
    const eocd = new Uint8Array(22);
    const edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true);
    edv.setUint16(4, 0, true);
    edv.setUint16(6, 0, true);
    edv.setUint16(8, this.count, true);
    edv.setUint16(10, this.count, true);
    edv.setUint32(12, cdSize, true);
    edv.setUint32(16, cdOffset, true);
    edv.setUint16(20, 0, true);

    return {
      beforeCdBlob: new Blob(this.parts),
      cdBlob: new Blob(this.cdEntries),
      eocdBytes: eocd,
      cdOffset,
      cdSize,
    };
  }
}
