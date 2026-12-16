// Pure-JS APK Signature Scheme v2 signer using standard WebCrypto (RSASSA-PKCS1-v1_5 + SHA-256).
// Zero external dependencies; works identically in Chromium/Chromebook browsers and Node.js 22.

const CHUNK_SIZE = 1024 * 1024; // 1 MiB
const SIG_ALG_RSA_PKCS1_V15_SHA256 = 0x0103;
const APK_SIG_SCHEME_V2_BLOCK_ID = 0x7109871a;
const APK_SIG_BLOCK_MAGIC = new Uint8Array([
  0x41, 0x50, 0x4b, 0x20, 0x53, 0x69, 0x67, 0x20,
  0x42, 0x6c, 0x6f, 0x63, 0x6b, 0x20, 0x34, 0x32,
]); // "APK Sig Block 42"

function subtle() {
  if (!globalThis.crypto || !globalThis.crypto.subtle) {
    throw new Error("WebCrypto (crypto.subtle) is required for APK v2 signing (use HTTPS or localhost).");
  }
  return globalThis.crypto.subtle;
}

function concatBytes(arrays) {
  let len = 0;
  for (const a of arrays) len += a.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function u32le(v) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v >>> 0, true);
  return b;
}

function u64le(v) {
  const b = new Uint8Array(8);
  const dv = new DataView(b.buffer);
  dv.setUint32(0, v >>> 0, true);
  dv.setUint32(4, Math.floor(v / 0x100000000) >>> 0, true);
  return b;
}

function lenPrefixed(bytes) {
  return concatBytes([u32le(bytes.length), bytes]);
}

// --- Minimal ASN.1 DER encoder for self-signed X.509 v3 certificate ---
function derLen(len) {
  if (len < 0x80) return new Uint8Array([len]);
  const parts = [];
  let n = len;
  while (n > 0) {
    parts.unshift(n & 0xff);
    n >>>= 8;
  }
  return new Uint8Array([0x80 | parts.length, ...parts]);
}

function derTag(tag, content) {
  return concatBytes([new Uint8Array([tag]), derLen(content.length), content]);
}

function derSeq(items) {
  return derTag(0x30, concatBytes(items));
}

function derSet(items) {
  return derTag(0x31, concatBytes(items));
}

function derOid(bytes) {
  return derTag(0x06, new Uint8Array(bytes));
}

function derNull() {
  return new Uint8Array([0x05, 0x00]);
}

function derIntBytes(raw) {
  let start = 0;
  while (start < raw.length - 1 && raw[start] === 0 && (raw[start + 1] & 0x80) === 0) start++;
  let slice = raw.subarray(start);
  if (slice[0] & 0x80) slice = concatBytes([new Uint8Array([0x00]), slice]);
  return derTag(0x02, slice);
}

function derUtf8(text) {
  return derTag(0x0c, new TextEncoder().encode(text));
}

function derUtcTime(str) {
  return derTag(0x17, new TextEncoder().encode(str));
}

function derBitString(bytes) {
  return derTag(0x03, concatBytes([new Uint8Array([0x00]), bytes]));
}

function buildName(cn, org) {
  const oidCN = [0x55, 0x04, 0x03];
  const oidO = [0x55, 0x04, 0x0a];
  return derSeq([
    derSet([derSeq([derOid(oidCN), derUtf8(cn)])]),
    derSet([derSeq([derOid(oidO), derUtf8(org)])]),
  ]);
}

export async function generateSigningIdentity() {
  const s = subtle();
  const keyPair = await s.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"]
  );
  const spki = new Uint8Array(await s.exportKey("spki", keyPair.publicKey));

  // OID 1.2.840.113549.1.1.11 = sha256WithRSAEncryption
  const sigAlg = derSeq([
    derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    derNull(),
  ]);
  const serial = new Uint8Array(16);
  globalThis.crypto.getRandomValues(serial);
  serial[0] = (serial[0] & 0x7f) | 0x01;

  const name = buildName("GR26P Browser Signer", "GR26P");
  const validity = derSeq([derUtcTime("250101000000Z"), derUtcTime("491231235959Z")]);
  const version = derTag(0xa0, derIntBytes(new Uint8Array([0x02]))); // v3

  const tbsCert = derSeq([version, derIntBytes(serial), sigAlg, name, validity, name, spki]);
  const certSig = new Uint8Array(
    await s.sign({ name: "RSASSA-PKCS1-v1_5" }, keyPair.privateKey, tbsCert)
  );
  const certDer = derSeq([tbsCert, sigAlg, derBitString(certSig)]);
  return { keyPair, spki, certDer };
}

async function sha256(bytes) {
  return new Uint8Array(await subtle().digest("SHA-256", bytes));
}

async function computeChunkedSha256(blobs) {
  const chunkDigests = [];
  for (const blob of blobs) {
    const total = blob.size;
    let offset = 0;
    while (offset < total) {
      const end = Math.min(total, offset + CHUNK_SIZE);
      const chunk = new Uint8Array(await blob.slice(offset, end).arrayBuffer());
      const prefixed = concatBytes([new Uint8Array([0xa5]), u32le(chunk.length), chunk]);
      chunkDigests.push(await sha256(prefixed));
      offset = end;
    }
  }
  const topInput = concatBytes([
    new Uint8Array([0x5a]),
    u32le(chunkDigests.length),
    ...chunkDigests,
  ]);
  return sha256(topInput);
}

/**
 * Signs an aligned APK split into { beforeCdBlob, cdBlob, eocdBytes, cdOffset }
 * with APK Signature Scheme v2, returning a downloadable Blob.
 */
export async function signApkV2(apkParts, identity = null) {
  const id = identity || (await generateSigningIdentity());
  const { beforeCdBlob, cdBlob, eocdBytes, cdOffset } = apkParts;

  // Per APK v2 spec, the EOCD digested has cdOffset set to the start of the APK Signing Block (= original cdOffset).
  const digestEocd = new Uint8Array(eocdBytes);
  new DataView(digestEocd.buffer).setUint32(16, cdOffset >>> 0, true);

  const contentDigest = await computeChunkedSha256([
    beforeCdBlob,
    cdBlob,
    new Blob([digestEocd]),
  ]);

  const digestEntry = lenPrefixed(concatBytes([u32le(SIG_ALG_RSA_PKCS1_V15_SHA256), lenPrefixed(contentDigest)]));
  const digestsSeq = lenPrefixed(digestEntry);
  const certsSeq = lenPrefixed(lenPrefixed(id.certDer));
  const attrsSeq = lenPrefixed(new Uint8Array(0));
  const signedData = concatBytes([digestsSeq, certsSeq, attrsSeq]);

  const sigBytes = new Uint8Array(
    await subtle().sign({ name: "RSASSA-PKCS1-v1_5" }, id.keyPair.privateKey, signedData)
  );
  const sigEntry = lenPrefixed(concatBytes([u32le(SIG_ALG_RSA_PKCS1_V15_SHA256), lenPrefixed(sigBytes)]));
  const signer = lenPrefixed(
    concatBytes([lenPrefixed(signedData), lenPrefixed(sigEntry), lenPrefixed(id.spki)])
  );
  const v2Value = lenPrefixed(signer);

  // Pair: uint64LE(4 + v2Value.length) + uint32LE(ID) + v2Value
  const pairPayloadLen = 4 + v2Value.length;
  const pairs = concatBytes([u64le(pairPayloadLen), u32le(APK_SIG_SCHEME_V2_BLOCK_ID), v2Value]);
  const sizeOfBlock = pairs.length + 8 + 16; // pairs + footer uint64 + magic
  const sigBlock = concatBytes([u64le(sizeOfBlock), pairs, u64le(sizeOfBlock), APK_SIG_BLOCK_MAGIC]);

  // Final EOCD shifts Central Directory offset past the inserted APK Signing Block.
  const finalEocd = new Uint8Array(eocdBytes);
  new DataView(finalEocd.buffer).setUint32(16, (cdOffset + sigBlock.length) >>> 0, true);

  return new Blob([beforeCdBlob, sigBlock, cdBlob, finalEocd], {
    type: "application/vnd.android.package-archive",
  });
}
