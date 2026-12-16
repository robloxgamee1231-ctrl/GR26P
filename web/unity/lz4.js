// Pure-JS raw LZ4 block decompressor (zero dependencies).
// Handles UnityFS LZ4 (flag 2) and LZ4HC (flag 3) blocks, including overlapping RLE matches.

export function decompressLz4Block(src, uncompressedSize) {
  if (!(src instanceof Uint8Array)) src = new Uint8Array(src);
  const dst = new Uint8Array(uncompressedSize);
  let sp = 0;
  let dp = 0;

  while (sp < src.length && dp < uncompressedSize) {
    const token = src[sp++];

    // 1. Literals
    let litLen = token >>> 4;
    if (litLen === 15) {
      let b;
      do {
        if (sp >= src.length) throw new Error("LZ4 truncated literal length");
        b = src[sp++];
        litLen += b;
      } while (b === 255);
    }
    if (sp + litLen > src.length) throw new Error(`LZ4 literal overrun (${sp}+${litLen} > ${src.length})`);
    if (dp + litLen > uncompressedSize) throw new Error(`LZ4 dst literal overflow (${dp}+${litLen} > ${uncompressedSize})`);
    dst.set(src.subarray(sp, sp + litLen), dp);
    sp += litLen;
    dp += litLen;

    // Last sequence has no match part
    if (dp >= uncompressedSize || sp >= src.length) break;

    // 2. Match offset (little-endian 16-bit)
    if (sp + 2 > src.length) throw new Error("LZ4 truncated match offset");
    const offset = src[sp] | (src[sp + 1] << 8);
    sp += 2;
    if (offset === 0 || offset > dp) throw new Error(`LZ4 invalid match offset ${offset} at dp=${dp}`);

    // 3. Match length (minmatch = 4)
    let matchLen = (token & 0x0f) + 4;
    if ((token & 0x0f) === 15) {
      let b;
      do {
        if (sp >= src.length) throw new Error("LZ4 truncated match length");
        b = src[sp++];
        matchLen += b;
      } while (b === 255);
    }
    if (dp + matchLen > uncompressedSize) {
      throw new Error(`LZ4 dst match overflow (${dp}+${matchLen} > ${uncompressedSize})`);
    }

    // Copy byte-by-byte when overlapping (e.g. offset=1 RLE fill)
    let mp = dp - offset;
    if (offset >= matchLen) {
      dst.set(dst.subarray(mp, mp + matchLen), dp);
      dp += matchLen;
    } else {
      for (let i = 0; i < matchLen; i++) {
        dst[dp++] = dst[mp++];
      }
    }
  }

  if (dp !== uncompressedSize) {
    throw new Error(`LZ4 size mismatch: decoded ${dp}, expected ${uncompressedSize}`);
  }
  return dst;
}
