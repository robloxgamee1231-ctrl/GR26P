// Pure-JS IL2CPP global-metadata.dat parser (magic 0xFAB11BAF).
// Reads real identifier strings and string literals from the user's dropped APK/PC zip.
// Never invents struct offsets: validates header section bounds & reports unknown layouts clearly.

const utf8 = new TextDecoder("utf-8", { fatal: false });
const IL2CPP_META_MAGIC = 0xfab11baf;

function readCStringAt(bytes, base, offset) {
  const start = base + offset;
  if (start < base || start >= bytes.length) return "";
  let end = start;
  while (end < bytes.length && bytes[end] !== 0) end++;
  return utf8.decode(bytes.subarray(start, end));
}

export function parseIl2CppMetadata(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (bytes.length < 256) {
    return { valid: false, encrypted: false, error: "File shorter than 256-byte metadata header." };
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const magic = dv.getUint32(0, true);
  if (magic !== IL2CPP_META_MAGIC) {
    return {
      valid: false,
      encrypted: true,
      magicHex: `0x${magic.toString(16).padStart(8, "0")}`,
      error: "global-metadata.dat magic != 0xFAB11BAF (encrypted, obfuscated, or custom header).",
    };
  }
  const version = dv.getInt32(4, true);

  // Standard IL2CPP header layout (v24–v31+): pairs of (int32 offset, int32 size) starting at byte 8:
  //   0: stringLiteral       (offset 8)
  //   1: stringLiteralData   (offset 16)
  //   2: string              (offset 24)
  //   3: events              (offset 32)
  //   ...
  // Note: Exact section ordering matches Unity IL2CPP Metadata GlobalMetadataHeader v24–v31.
  const sec = (idx) => ({
    offset: dv.getUint32(8 + idx * 8, true),
    size: dv.getUint32(12 + idx * 8, true),
  });

  const strLit = sec(0);
  const strLitData = sec(1);
  const stringsSec = sec(2);

  const boundsOk = (s) => s.offset + s.size <= bytes.length;
  if (!boundsOk(strLit) || !boundsOk(strLitData) || !boundsOk(stringsSec)) {
    return {
      valid: true,
      encrypted: false,
      version,
      warning: "Header section offsets exceed file length — unsupported metadata version layout.",
      identifiers: [],
      literals: [],
    };
  }

  // Extract string literals (each entry in stringLiteral is 8 bytes: uint32 length, int32 dataIndex)
  const literals = [];
  if (strLit.size % 8 === 0) {
    const litCount = Math.min(strLit.size / 8, 25000);
    for (let i = 0; i < litCount; i++) {
      const len = dv.getUint32(strLit.offset + i * 8, true);
      const dataIdx = dv.getUint32(strLit.offset + i * 8 + 4, true);
      if (len > 0 && len < 256 && strLitData.offset + dataIdx + len <= bytes.length) {
        literals.push(utf8.decode(bytes.subarray(strLitData.offset + dataIdx, strLitData.offset + dataIdx + len)));
      }
    }
  }

  // Extract identifier strings (null-terminated table: namespaces, class names, methods, fields)
  const identifiers = [];
  let cursor = stringsSec.offset;
  const end = stringsSec.offset + stringsSec.size;
  while (cursor < end && identifiers.length < 60000) {
    let z = cursor;
    while (z < end && bytes[z] !== 0) z++;
    if (z > cursor) {
      const s = utf8.decode(bytes.subarray(cursor, z));
      if (s.length >= 2 && s.length <= 120) identifiers.push(s);
    }
    cursor = z + 1;
  }

  // Curated gameplay keyword matches (real identifiers found in the dropped binary only)
  const interestRe = /(player|granny|enemy|door|padlock|hammer|plier|wrench|key|safe|trap|crouch|hide|bed|closet|lantern|flash|mic|audio|escape|button|touch|joystick|canvas|camera|pause|menu)/i;
  const gameplayHits = [...new Set(identifiers.filter((s) => interestRe.test(s)))].slice(0, 250);

  return {
    valid: true,
    encrypted: false,
    version,
    sizeBytes: bytes.length,
    totalIdentifiers: identifiers.length,
    totalLiterals: literals.length,
    identifiers,
    literals,
    gameplayHits,
    layoutNote: "String & literal tables parsed directly from verified header offsets 8..32 (no guessed TypeDefinition struct stride).",
    readStringAt: (off) => readCStringAt(bytes, stringsSec.offset, off),
  };
}
