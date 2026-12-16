// Pure-JS LZMA1 decoder for UnityFS (compression mode 1) and Unity Web/Asset bundles.
// Supports both 5-byte raw UnityFS properties header and 13-byte LZMA-Alone (.lzma) header.

const NUM_STATES = 12;
const NUM_POS_STATES_MAX = 16;
const NUM_LEN_TO_POS_STATES = 4;
const NUM_ALIGN_BITS = 4;
const START_POS_MODEL_INDEX = 4;
const END_POS_MODEL_INDEX = 14;
const NUM_FULL_DISTANCES = 1 << (END_POS_MODEL_INDEX >>> 1); // 128
const NUM_LOW_LEN_BITS = 3;
const NUM_MID_LEN_BITS = 3;
const NUM_HIGH_LEN_BITS = 8;
const NUM_LOW_LEN_SYMBOLS = 1 << NUM_LOW_LEN_BITS;
const NUM_MID_LEN_SYMBOLS = 1 << NUM_MID_LEN_BITS;
const NUM_LEN_SYMBOLS = NUM_LOW_LEN_SYMBOLS + NUM_MID_LEN_SYMBOLS + (1 << NUM_HIGH_LEN_BITS);
const MATCH_MIN_LEN = 2;

function initProbs(n) {
  const p = new Int32Array(n);
  p.fill(1024); // 1 << 10 (kBitModelTotal/2)
  return p;
}

class RangeDecoder {
  constructor(src, offset) {
    this.src = src;
    this.pos = offset;
    this.range = 0xffffffff;
    this.code = 0;
    // Skip leading byte per LZMA spec
    this.pos++;
    for (let i = 0; i < 4; i++) {
      this.code = ((this.code << 8) | this._nextByte()) >>> 0;
    }
  }
  _nextByte() {
    return this.pos < this.src.length ? this.src[this.pos++] : 0;
  }
  normalize() {
    if ((this.range >>> 0) < 0x01000000) {
      this.range = (this.range << 8) >>> 0;
      this.code = ((this.code << 8) | this._nextByte()) >>> 0;
    }
  }
  decodeBit(probs, idx) {
    const prob = probs[idx];
    const bound = ((this.range >>> 11) * prob) >>> 0;
    let bit;
    if ((this.code >>> 0) < bound) {
      this.range = bound;
      probs[idx] = prob + ((2048 - prob) >>> 5);
      bit = 0;
    } else {
      this.range = (this.range - bound) >>> 0;
      this.code = (this.code - bound) >>> 0;
      probs[idx] = prob - (prob >>> 5);
      bit = 1;
    }
    this.normalize();
    return bit;
  }
  decodeDirectBits(count) {
    let res = 0;
    for (let i = 0; i < count; i++) {
      this.range >>>= 1;
      this.code = (this.code - this.range) >>> 0;
      const t = 0 - (this.code >>> 31);
      this.code = (this.code + (this.range & t)) >>> 0;
      res = ((res << 1) + (t + 1)) >>> 0;
      this.normalize();
    }
    return res >>> 0;
  }
}

function bitTreeDecode(rd, probs, startIdx, numBits) {
  let m = 1;
  for (let i = 0; i < numBits; i++) m = (m << 1) + rd.decodeBit(probs, startIdx + m);
  return m - (1 << numBits);
}

function bitTreeReverseDecode(rd, probs, startIdx, numBits) {
  let m = 1;
  let sym = 0;
  for (let i = 0; i < numBits; i++) {
    const bit = rd.decodeBit(probs, startIdx + m);
    m = (m << 1) + bit;
    sym |= bit << i;
  }
  return sym;
}

class LenDecoder {
  constructor() {
    this.choice = initProbs(2);
    this.low = [];
    this.mid = [];
    for (let i = 0; i < NUM_POS_STATES_MAX; i++) {
      this.low.push(initProbs(NUM_LOW_LEN_SYMBOLS));
      this.mid.push(initProbs(NUM_MID_LEN_SYMBOLS));
    }
    this.high = initProbs(1 << NUM_HIGH_LEN_BITS);
  }
  decode(rd, posState) {
    if (rd.decodeBit(this.choice, 0) === 0) return bitTreeDecode(rd, this.low[posState], 0, NUM_LOW_LEN_BITS);
    if (rd.decodeBit(this.choice, 1) === 0) return NUM_LOW_LEN_SYMBOLS + bitTreeDecode(rd, this.mid[posState], 0, NUM_MID_LEN_BITS);
    return NUM_LOW_LEN_SYMBOLS + NUM_MID_LEN_SYMBOLS + bitTreeDecode(rd, this.high, 0, NUM_HIGH_LEN_BITS);
  }
}

export function decompressLzma(src, uncompressedSize, { hasSizeHeader = false } = {}) {
  if (!(src instanceof Uint8Array)) src = new Uint8Array(src);
  const headerLen = hasSizeHeader ? 13 : 5;
  if (src.length < headerLen + 5) throw new Error("LZMA input too short");

  let prop = src[0];
  if (prop >= 9 * 5 * 5) throw new Error(`Invalid LZMA property byte: ${prop}`);
  const lc = prop % 9;
  prop = Math.floor(prop / 9);
  const lp = prop % 5;
  const pb = Math.floor(prop / 5);

  const dv = new DataView(src.buffer, src.byteOffset, src.byteLength);
  let dictSize = dv.getUint32(1, true);
  if (dictSize < 4096) dictSize = 4096;

  if (uncompressedSize === null || uncompressedSize === undefined) {
    if (!hasSizeHeader) throw new Error("LZMA output size required");
    const lo = dv.getUint32(5, true);
    const hi = dv.getUint32(9, true);
    uncompressedSize = hi * 0x100000000 + lo;
  }

  const out = new Uint8Array(uncompressedSize);
  const rd = new RangeDecoder(src, headerLen);

  const posStateMask = (1 << pb) - 1;
  const litPosMask = (1 << lp) - 1;

  const isMatch = initProbs(NUM_STATES * NUM_POS_STATES_MAX);
  const isRep = initProbs(NUM_STATES);
  const isRepG0 = initProbs(NUM_STATES);
  const isRepG1 = initProbs(NUM_STATES);
  const isRepG2 = initProbs(NUM_STATES);
  const isRep0Long = initProbs(NUM_STATES * NUM_POS_STATES_MAX);

  const posSlot = Array.from({ length: NUM_LEN_TO_POS_STATES }, () => initProbs(1 << 6));
  const posDecoders = initProbs(NUM_FULL_DISTANCES - END_POS_MODEL_INDEX);
  const alignDecoder = initProbs(1 << NUM_ALIGN_BITS);

  const lenDec = new LenDecoder();
  const repLenDec = new LenDecoder();

  const numLitProbs = (1 << (lc + lp)) * 0x300;
  const litProbs = initProbs(numLitProbs);

  let state = 0;
  let rep0 = 0, rep1 = 0, rep2 = 0, rep3 = 0;
  let outPos = 0;

  while (outPos < uncompressedSize) {
    const posState = outPos & posStateMask;
    if (rd.decodeBit(isMatch, (state << 4) + posState) === 0) {
      // Literal byte
      const prevByte = outPos > 0 ? out[outPos - 1] : 0;
      const litState = ((outPos & litPosMask) << lc) + (prevByte >>> (8 - lc));
      const base = litState * 0x300;
      let sym = 1;
      if (state >= 7) {
        let matchByte = outPos > rep0 ? out[outPos - rep0 - 1] : 0;
        do {
          const matchBit = (matchByte >>> 7) & 1;
          matchByte = (matchByte << 1) & 0xff;
          const bit = rd.decodeBit(litProbs, base + ((1 + matchBit) << 8) + sym);
          sym = (sym << 1) | bit;
          if (matchBit !== bit) break;
        } while (sym < 0x100);
      }
      while (sym < 0x100) {
        sym = (sym << 1) | rd.decodeBit(litProbs, base + sym);
      }
      out[outPos++] = sym & 0xff;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
    } else {
      let len;
      if (rd.decodeBit(isRep, state) === 1) {
        if (rd.decodeBit(isRepG0, state) === 0) {
          if (rd.decodeBit(isRep0Long, (state << 4) + posState) === 0) {
            state = state < 7 ? 9 : 11;
            out[outPos] = out[outPos - rep0 - 1];
            outPos++;
            continue;
          }
        } else {
          let dist;
          if (rd.decodeBit(isRepG1, state) === 0) dist = rep1;
          else {
            if (rd.decodeBit(isRepG2, state) === 0) dist = rep2;
            else { dist = rep3; rep3 = rep2; }
            rep2 = rep1;
          }
          rep1 = rep0;
          rep0 = dist;
        }
        len = repLenDec.decode(rd, posState) + MATCH_MIN_LEN;
        state = state < 7 ? 8 : 11;
      } else {
        rep3 = rep2;
        rep2 = rep1;
        rep1 = rep0;
        len = lenDec.decode(rd, posState) + MATCH_MIN_LEN;
        state = state < 7 ? 7 : 10;
        const lenToPos = Math.min(len - MATCH_MIN_LEN, NUM_LEN_TO_POS_STATES - 1);
        const slot = bitTreeDecode(rd, posSlot[lenToPos], 0, 6);
        if (slot >= START_POS_MODEL_INDEX) {
          const numDirect = (slot >>> 1) - 1;
          rep0 = (2 | (slot & 1)) << numDirect;
          if (slot < END_POS_MODEL_INDEX) {
            rep0 += bitTreeReverseDecode(rd, posDecoders, rep0 - slot - 1, numDirect);
          } else {
            rep0 += rd.decodeDirectBits(numDirect - NUM_ALIGN_BITS) << NUM_ALIGN_BITS;
            rep0 += bitTreeReverseDecode(rd, alignDecoder, 0, NUM_ALIGN_BITS);
          }
        } else {
          rep0 = slot;
        }
      }
      if (rep0 >= outPos) {
        if (rep0 === 0xffffffff) break; // end-of-stream marker
        throw new Error(`LZMA invalid distance ${rep0} at outPos=${outPos}`);
      }
      for (let i = 0; i < len && outPos < uncompressedSize; i++) {
        out[outPos] = out[outPos - rep0 - 1];
        outPos++;
      }
    }
  }
  return out;
}
