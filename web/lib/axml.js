// Pure-JS Android Binary XML (AXML) parser, AST Chromebook patcher, and serializer.
// Matches gr26p/axml.py byte-level invariants (sorted ResourceMap and ascending res_id attributes).

const RES_XML_TYPE = 0x0003;
const RES_STRING_POOL_TYPE = 0x0001;
const RES_XML_START_NAMESPACE_TYPE = 0x0100;
const RES_XML_END_NAMESPACE_TYPE = 0x0101;
const RES_XML_START_ELEMENT_TYPE = 0x0102;
const RES_XML_END_ELEMENT_TYPE = 0x0103;
const RES_XML_CDATA_TYPE = 0x0104;
const RES_XML_RESOURCE_MAP_TYPE = 0x0180;

const UTF8_FLAG = 0x00000100;
const NO_INDEX = 0xffffffff;

export const TYPE_STRING = 0x03;
export const TYPE_INT_DEC = 0x10;
export const TYPE_INT_HEX = 0x11;
export const TYPE_INT_BOOLEAN = 0x12;

export const ANDROID_NS = "http://schemas.android.com/apk/res/android";

// Verified android.R.attr resource IDs from AOSP public.xml / aapt output.
export const ANDROID_ATTR_IDS = {
  name: 0x01010003,
  exported: 0x01010010,
  authorities: 0x01010018,
  initOrder: 0x0101001a,
  screenOrientation: 0x0101001e,
  configChanges: 0x0101001f,
  value: 0x01010024,
  minSdkVersion: 0x0101020c,
  versionCode: 0x0101021b,
  versionName: 0x0101021c,
  targetSdkVersion: 0x01010270,
  glEsVersion: 0x01010281,
  required: 0x0101028e,
  isGame: 0x010103f4,
  extractNativeLibs: 0x010104ea,
  resizeableActivity: 0x010104f6,
  appCategory: 0x01010545,
  compileSdkVersion: 0x01010572,
  compileSdkVersionCodename: 0x01010573,
  appComponentFactory: 0x0101057a,
};

export const SCREEN_ORIENTATION_VALUES = {
  unspecified: -1,
  landscape: 0,
  portrait: 1,
  sensorLandscape: 6,
  userLandscape: 11,
};

const CHROMEBOOK_CONFIG_CHANGES_MASK = 0x0010 | 0x0020 | 0x0080 | 0x0100 | 0x0400 | 0x0800; // 0x0db0

const OPTIONAL_CHROMEBOOK_FEATURES = new Set([
  "android.hardware.touchscreen",
  "android.hardware.touchscreen.multitouch",
  "android.hardware.touchscreen.multitouch.distinct",
  "android.hardware.touchscreen.multitouch.jazzhand",
  "android.hardware.faketouch",
  "android.hardware.microphone",
  "android.hardware.camera",
  "android.hardware.camera.any",
  "android.hardware.camera.autofocus",
  "android.hardware.camera.flash",
  "android.hardware.camera.front",
  "android.hardware.sensor.accelerometer",
  "android.hardware.sensor.gyroscope",
  "android.hardware.sensor.compass",
  "android.hardware.sensor.proximity",
  "android.hardware.sensor.light",
  "android.hardware.location",
  "android.hardware.location.gps",
  "android.hardware.location.network",
  "android.hardware.telephony",
  "android.hardware.bluetooth",
  "android.hardware.nfc",
  "android.hardware.vibrator",
]);

const textEncoder = new TextEncoder();
const textDecoderUtf8 = new TextDecoder("utf-8");

function readUtf8Len(bytes, pos) {
  if (pos >= bytes.length) throw new Error("Truncated UTF-8 length in AXML string pool");
  const b0 = bytes[pos++];
  if (b0 & 0x80) {
    if (pos >= bytes.length) throw new Error("Truncated 2-byte UTF-8 length");
    const b1 = bytes[pos++];
    return [((b0 & 0x7f) << 8) | b1, pos];
  }
  return [b0, pos];
}

function writeUtf8Len(out, len) {
  if (len >= 0x80) {
    out.push(0x80 | ((len >> 8) & 0x7f), len & 0xff);
  } else {
    out.push(len & 0x7f);
  }
}

function readUtf16Len(dv, pos, end) {
  if (pos + 2 > end) throw new Error("Truncated UTF-16 length");
  const w0 = dv.getUint16(pos, true);
  pos += 2;
  if (w0 & 0x8000) {
    if (pos + 2 > end) throw new Error("Truncated 2-word UTF-16 length");
    const w1 = dv.getUint16(pos, true);
    pos += 2;
    return [((w0 & 0x7fff) << 16) | w1, pos];
  }
  return [w0, pos];
}

function writeUtf16Len(out, len) {
  if (len >= 0x8000) {
    const hi = 0x8000 | ((len >> 16) & 0x7fff);
    const lo = len & 0xffff;
    out.push(hi & 0xff, (hi >> 8) & 0xff, lo & 0xff, (lo >> 8) & 0xff);
  } else {
    out.push(len & 0xff, (len >> 8) & 0xff);
  }
}

function decodeUtf16Le(bytes, start, byteLen) {
  let s = "";
  for (let i = 0; i < byteLen; i += 2) {
    s += String.fromCharCode(bytes[start + i] | (bytes[start + i + 1] << 8));
  }
  return s;
}

function parseStringPool(bytes, dv, offset, chunkSize) {
  if (chunkSize < 28 || offset + chunkSize > bytes.length) {
    throw new Error("Invalid AXML StringPool bounds");
  }
  const headerSize = dv.getUint16(offset + 2, true);
  const stringCount = dv.getUint32(offset + 8, true);
  const styleCount = dv.getUint32(offset + 12, true);
  const flags = dv.getUint32(offset + 16, true);
  const stringsStart = dv.getUint32(offset + 20, true);
  if (styleCount !== 0) {
    throw new Error(`Styled StringPools (styleCount=${styleCount}) are not supported`);
  }
  const isUtf8 = (flags & UTF8_FLAG) !== 0;
  const offsetsBase = offset + headerSize;
  const stringsBase = offset + stringsStart;
  const chunkEnd = offset + chunkSize;

  const strings = [];
  for (let i = 0; i < stringCount; i++) {
    const rel = dv.getUint32(offsetsBase + i * 4, true);
    let pos = stringsBase + rel;
    if (isUtf8) {
      [, pos] = readUtf8Len(bytes, pos);
      let byteLen;
      [byteLen, pos] = readUtf8Len(bytes, pos);
      strings.push(textDecoderUtf8.decode(bytes.subarray(pos, pos + byteLen)));
    } else {
      let u16Len;
      [u16Len, pos] = readUtf16Len(dv, pos, chunkEnd);
      strings.push(decodeUtf16Le(bytes, pos, u16Len * 2));
    }
  }
  return { strings, utf8: isUtf8 };
}

function strOrNull(strings, idx) {
  if (idx === NO_INDEX) return null;
  if (idx >= strings.length) throw new Error(`AXML string index ${idx} out of bounds`);
  return strings[idx];
}

export function getAttr(elem, name, nsUri = ANDROID_NS) {
  return elem.attributes.find((a) => a.name === name && a.nsUri === nsUri) || null;
}

export function setAttr(elem, name, valueType, value, opts = {}) {
  const nsUri = opts.nsUri === undefined ? ANDROID_NS : opts.nsUri;
  let resId = opts.resId === undefined ? null : opts.resId;
  if (resId === null && nsUri === ANDROID_NS && Object.prototype.hasOwnProperty.call(ANDROID_ATTR_IDS, name)) {
    resId = ANDROID_ATTR_IDS[name];
  }
  let storedValue = value;
  let rawValue = opts.rawValue === undefined ? null : opts.rawValue;
  if (valueType === TYPE_STRING && rawValue === null) {
    rawValue = String(value);
  }
  if (valueType === TYPE_INT_BOOLEAN) {
    storedValue = value ? 0xffffffff : 0;
    rawValue = null;
  }
  const existing = getAttr(elem, name, nsUri);
  if (existing) {
    existing.valueType = valueType;
    existing.value = storedValue;
    existing.rawValue = rawValue;
    if (resId !== null) existing.resId = resId;
    return existing;
  }
  const attr = { nsUri, name, valueType, value: storedValue, rawValue, resId };
  elem.attributes.push(attr);
  return attr;
}

export function removeAttr(elem, name, nsUri = ANDROID_NS) {
  const before = elem.attributes.length;
  elem.attributes = elem.attributes.filter((a) => !(a.name === name && a.nsUri === nsUri));
  return elem.attributes.length !== before;
}

function attrAsBool(attr) {
  return attr && attr.valueType === TYPE_INT_BOOLEAN ? (attr.value >>> 0) !== 0 : null;
}

function attrAsStr(attr) {
  if (!attr) return null;
  if (attr.valueType === TYPE_STRING && typeof attr.value === "string") return attr.value;
  return attr.rawValue !== null ? attr.rawValue : null;
}

function attrAsSignedInt(attr) {
  if (!attr || (attr.valueType !== TYPE_INT_DEC && attr.valueType !== TYPE_INT_HEX)) return null;
  return attr.value | 0;
}

function findChildren(elem, tag) {
  return elem.children.filter((c) => c.kind === "element" && c.tag === tag);
}

function findFirstChild(elem, tag) {
  return elem.children.find((c) => c.kind === "element" && c.tag === tag) || null;
}

export function parseAxml(inputBytes) {
  const bytes = inputBytes instanceof Uint8Array ? inputBytes : new Uint8Array(inputBytes);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8) throw new Error("AXML buffer shorter than 8 bytes");
  const rootType = dv.getUint16(0, true);
  const headerSize = dv.getUint16(2, true);
  const fileSize = dv.getUint32(4, true);
  if (rootType !== RES_XML_TYPE) throw new Error(`Unexpected AXML root chunk 0x${rootType.toString(16)}`);
  if (fileSize > bytes.length || headerSize < 8) throw new Error("Invalid AXML header bounds");

  let pos = headerSize;
  let strings = [];
  let utf8 = true;
  let resourceMap = [];
  let pendingNs = [];
  let leadingNs = [];
  const stack = [];
  let root = null;

  while (pos < fileSize) {
    if (pos + 8 > fileSize) throw new Error(`Truncated AXML chunk at ${pos}`);
    const ctype = dv.getUint16(pos, true);
    const chdrSize = dv.getUint16(pos + 2, true);
    const csize = dv.getUint32(pos + 4, true);
    if (csize < 8 || pos + csize > fileSize) throw new Error(`Invalid AXML chunk 0x${ctype.toString(16)} size ${csize}`);

    if (ctype === RES_STRING_POOL_TYPE) {
      const pool = parseStringPool(bytes, dv, pos, csize);
      strings = pool.strings;
      utf8 = pool.utf8;
    } else if (ctype === RES_XML_RESOURCE_MAP_TYPE) {
      resourceMap = [];
      const count = (csize - chdrSize) / 4;
      for (let i = 0; i < count; i++) {
        resourceMap.push(dv.getUint32(pos + chdrSize + i * 4, true));
      }
    } else if (ctype === RES_XML_START_NAMESPACE_TYPE) {
      pendingNs.push({
        lineNumber: dv.getUint32(pos + 8, true),
        prefix: strOrNull(strings, dv.getUint32(pos + 16, true)) || "",
        uri: strOrNull(strings, dv.getUint32(pos + 20, true)) || "",
      });
    } else if (ctype === RES_XML_START_ELEMENT_TYPE) {
      const lineNumber = dv.getUint32(pos + 8, true);
      const comment = strOrNull(strings, dv.getUint32(pos + 12, true));
      const nsUri = strOrNull(strings, dv.getUint32(pos + 16, true));
      const tag = strOrNull(strings, dv.getUint32(pos + 20, true));
      const attrStart = dv.getUint16(pos + 24, true);
      const attrSize = dv.getUint16(pos + 26, true);
      const attrCount = dv.getUint16(pos + 28, true);
      const idIdx = dv.getUint16(pos + 30, true);
      const clsIdx = dv.getUint16(pos + 32, true);
      const styIdx = dv.getUint16(pos + 34, true);

      const attributes = [];
      const attrsBase = pos + 16 + attrStart;
      for (let ai = 0; ai < attrCount; ai++) {
        const apos = attrsBase + ai * attrSize;
        const aNsIdx = dv.getUint32(apos, true);
        const aNameIdx = dv.getUint32(apos + 4, true);
        const aRawIdx = dv.getUint32(apos + 8, true);
        const aType = bytes[apos + 15];
        const aData = dv.getUint32(apos + 16, true);
        attributes.push({
          nsUri: strOrNull(strings, aNsIdx),
          name: strOrNull(strings, aNameIdx),
          rawValue: strOrNull(strings, aRawIdx),
          resId: aNameIdx < resourceMap.length ? resourceMap[aNameIdx] : null,
          valueType: aType,
          value: aType === TYPE_STRING ? strOrNull(strings, aData) : aData,
        });
      }

      const elem = {
        kind: "element",
        tag,
        nsUri,
        attributes,
        children: [],
        startNamespaces: pendingNs,
        lineNumber,
        endLineNumber: lineNumber,
        comment,
        idAttrKey: idIdx >= 1 && idIdx <= attributes.length ? [attributes[idIdx - 1].nsUri, attributes[idIdx - 1].name] : null,
        classAttrKey: clsIdx >= 1 && clsIdx <= attributes.length ? [attributes[clsIdx - 1].nsUri, attributes[clsIdx - 1].name] : null,
        styleAttrKey: styIdx >= 1 && styIdx <= attributes.length ? [attributes[styIdx - 1].nsUri, attributes[styIdx - 1].name] : null,
      };
      pendingNs = [];
      if (stack.length === 0) {
        root = elem;
        leadingNs = elem.startNamespaces;
        elem.startNamespaces = [];
      } else {
        stack[stack.length - 1].children.push(elem);
      }
      stack.push(elem);
    } else if (ctype === RES_XML_END_ELEMENT_TYPE) {
      if (stack.length === 0) throw new Error("Unmatched END_ELEMENT in AXML");
      stack.pop().endLineNumber = dv.getUint32(pos + 8, true);
    } else if (ctype === RES_XML_CDATA_TYPE) {
      if (stack.length > 0) {
        stack[stack.length - 1].children.push({
          kind: "cdata",
          lineNumber: dv.getUint32(pos + 8, true),
          text: strOrNull(strings, dv.getUint32(pos + 16, true)) || "",
          typedSize: dv.getUint16(pos + 20, true),
          typedRes0: bytes[pos + 22],
          typedType: bytes[pos + 23],
          typedData: dv.getUint32(pos + 24, true),
        });
      }
    }
    pos += csize;
  }

  if (!root) throw new Error("AXML contains no root element");
  return { root, utf8, leadingNamespaces: leadingNs };
}

class StringTable {
  constructor() {
    this.resEntries = new Map();
    this.plainSet = new Set();
    this.strings = [];
    this.resourceMap = [];
    this.resIndex = new Map();
    this.plainIndex = new Map();
  }
  regRes(name, resId) {
    const rid = resId >>> 0;
    this.resEntries.set(`${rid}:${name}`, { name, resId: rid });
  }
  regPlain(text) {
    if (text !== null && text !== undefined) this.plainSet.add(text);
  }
  collect(elem) {
    for (const ns of elem.startNamespaces || []) {
      this.regPlain(ns.prefix);
      this.regPlain(ns.uri);
    }
    this.regPlain(elem.nsUri);
    this.regPlain(elem.tag);
    this.regPlain(elem.comment);
    for (const a of elem.attributes) {
      this.regPlain(a.nsUri);
      if (a.resId !== null && a.resId !== undefined) this.regRes(a.name, a.resId);
      else this.regPlain(a.name);
      if (a.rawValue !== null && a.rawValue !== undefined) this.regPlain(a.rawValue);
      if (a.valueType === TYPE_STRING && typeof a.value === "string") this.regPlain(a.value);
    }
    for (const c of elem.children) {
      if (c.kind === "element") this.collect(c);
      else this.regPlain(c.text);
    }
  }
  finalize() {
    const resList = Array.from(this.resEntries.values()).sort(
      (a, b) => a.resId - b.resId || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
    );
    for (let i = 0; i < resList.length; i++) {
      this.strings.push(resList[i].name);
      this.resourceMap.push(resList[i].resId);
      this.resIndex.set(`${resList[i].resId}:${resList[i].name}`, i);
    }
    const plains = Array.from(this.plainSet).sort();
    const base = this.strings.length;
    for (let i = 0; i < plains.length; i++) {
      this.plainIndex.set(plains[i], base + i);
      this.strings.push(plains[i]);
    }
  }
  idxRes(name, resId) {
    return this.resIndex.get(`${resId >>> 0}:${name}`);
  }
  idxPlain(text) {
    return text === null || text === undefined ? NO_INDEX : this.plainIndex.get(text);
  }
}

function encodeStringPool(strings, utf8) {
  const offsets = [];
  const blob = [];
  for (const s of strings) {
    offsets.push(blob.length);
    if (utf8) {
      const encoded = textEncoder.encode(s);
      writeUtf8Len(blob, s.length); // JS string.length is UTF-16 code units!
      writeUtf8Len(blob, encoded.length);
      for (let i = 0; i < encoded.length; i++) blob.push(encoded[i]);
      blob.push(0);
    } else {
      writeUtf16Len(blob, s.length);
      for (let i = 0; i < s.length; i++) {
        const cu = s.charCodeAt(i);
        blob.push(cu & 0xff, (cu >> 8) & 0xff);
      }
      blob.push(0, 0);
    }
  }
  while (blob.length % 4 !== 0) blob.push(0);

  const headerSize = 28;
  const stringsStart = headerSize + offsets.length * 4;
  const chunkSize = stringsStart + blob.length;
  const buf = new Uint8Array(chunkSize);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, RES_STRING_POOL_TYPE, true);
  dv.setUint16(2, headerSize, true);
  dv.setUint32(4, chunkSize, true);
  dv.setUint32(8, strings.length, true);
  dv.setUint32(12, 0, true);
  dv.setUint32(16, utf8 ? UTF8_FLAG : 0, true);
  dv.setUint32(20, strings.length ? stringsStart : 0, true);
  dv.setUint32(24, 0, true);
  for (let i = 0; i < offsets.length; i++) dv.setUint32(headerSize + i * 4, offsets[i], true);
  buf.set(blob, stringsStart);
  return buf;
}

function encodeNs(type, ns, tbl) {
  const buf = new Uint8Array(24);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, type, true);
  dv.setUint16(2, 16, true);
  dv.setUint32(4, 24, true);
  dv.setUint32(8, ns.lineNumber || 1, true);
  dv.setUint32(12, NO_INDEX, true);
  dv.setUint32(16, tbl.idxPlain(ns.prefix), true);
  dv.setUint32(20, tbl.idxPlain(ns.uri), true);
  return buf;
}

function keyMatches(key, attr) {
  return key && key[0] === attr.nsUri && key[1] === attr.name;
}

function encodeElement(elem, tbl, chunks) {
  for (const ns of elem.startNamespaces || []) chunks.push(encodeNs(RES_XML_START_NAMESPACE_TYPE, ns, tbl));

  const attrs = [...elem.attributes].sort((a, b) => {
    const aHas = a.resId !== null && a.resId !== undefined;
    const bHas = b.resId !== null && b.resId !== undefined;
    if (aHas && !bHas) return -1;
    if (!aHas && bHas) return 1;
    if (aHas && bHas && a.resId !== b.resId) return (a.resId >>> 0) - (b.resId >>> 0);
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  let idIdx = 0;
  let clsIdx = 0;
  let styIdx = 0;
  for (let i = 0; i < attrs.length; i++) {
    if (keyMatches(elem.idAttrKey, attrs[i])) idIdx = i + 1;
    if (keyMatches(elem.classAttrKey, attrs[i])) clsIdx = i + 1;
    if (keyMatches(elem.styleAttrKey, attrs[i])) styIdx = i + 1;
  }

  const chunkSize = 36 + attrs.length * 20;
  const startBuf = new Uint8Array(chunkSize);
  const dv = new DataView(startBuf.buffer);
  dv.setUint16(0, RES_XML_START_ELEMENT_TYPE, true);
  dv.setUint16(2, 16, true);
  dv.setUint32(4, chunkSize, true);
  dv.setUint32(8, elem.lineNumber || 1, true);
  dv.setUint32(12, tbl.idxPlain(elem.comment), true);
  dv.setUint32(16, tbl.idxPlain(elem.nsUri), true);
  dv.setUint32(20, tbl.idxPlain(elem.tag), true);
  dv.setUint16(24, 20, true);
  dv.setUint16(26, 20, true);
  dv.setUint16(28, attrs.length, true);
  dv.setUint16(30, idIdx, true);
  dv.setUint16(32, clsIdx, true);
  dv.setUint16(34, styIdx, true);

  for (let i = 0; i < attrs.length; i++) {
    const a = attrs[i];
    const off = 36 + i * 20;
    dv.setUint32(off, tbl.idxPlain(a.nsUri), true);
    dv.setUint32(off + 4, a.resId !== null && a.resId !== undefined ? tbl.idxRes(a.name, a.resId) : tbl.idxPlain(a.name), true);
    dv.setUint32(off + 8, tbl.idxPlain(a.rawValue), true);
    dv.setUint16(off + 12, 8, true);
    startBuf[off + 14] = 0;
    startBuf[off + 15] = a.valueType;
    const dataVal = a.valueType === TYPE_STRING ? tbl.idxPlain(String(a.value)) : (a.value >>> 0);
    dv.setUint32(off + 16, dataVal, true);
  }
  chunks.push(startBuf);

  for (const c of elem.children) {
    if (c.kind === "element") {
      encodeElement(c, tbl, chunks);
    } else {
      const cb = new Uint8Array(28);
      const cdv = new DataView(cb.buffer);
      cdv.setUint16(0, RES_XML_CDATA_TYPE, true);
      cdv.setUint16(2, 16, true);
      cdv.setUint32(4, 28, true);
      cdv.setUint32(8, c.lineNumber || 1, true);
      cdv.setUint32(12, NO_INDEX, true);
      cdv.setUint32(16, tbl.idxPlain(c.text), true);
      cdv.setUint16(20, c.typedSize || 8, true);
      cb[22] = c.typedRes0 || 0;
      cb[23] = c.typedType || 0;
      cdv.setUint32(24, (c.typedData || 0) >>> 0, true);
      chunks.push(cb);
    }
  }

  const endBuf = new Uint8Array(24);
  const edv = new DataView(endBuf.buffer);
  edv.setUint16(0, RES_XML_END_ELEMENT_TYPE, true);
  edv.setUint16(2, 16, true);
  edv.setUint32(4, 24, true);
  edv.setUint32(8, elem.endLineNumber || 1, true);
  edv.setUint32(12, NO_INDEX, true);
  edv.setUint32(16, tbl.idxPlain(elem.nsUri), true);
  edv.setUint32(20, tbl.idxPlain(elem.tag), true);
  chunks.push(endBuf);

  for (let i = (elem.startNamespaces || []).length - 1; i >= 0; i--) {
    chunks.push(encodeNs(RES_XML_END_NAMESPACE_TYPE, elem.startNamespaces[i], tbl));
  }
}

export function encodeAxml(doc) {
  const tbl = new StringTable();
  const leading = doc.leadingNamespaces && doc.leadingNamespaces.length
    ? doc.leadingNamespaces
    : [{ prefix: "android", uri: ANDROID_NS, lineNumber: 1 }];
  for (const ns of leading) {
    tbl.regPlain(ns.prefix);
    tbl.regPlain(ns.uri);
  }
  tbl.collect(doc.root);
  tbl.finalize();

  const chunks = [];
  chunks.push(encodeStringPool(tbl.strings, doc.utf8));
  if (tbl.resourceMap.length) {
    const rbuf = new Uint8Array(8 + tbl.resourceMap.length * 4);
    const rdv = new DataView(rbuf.buffer);
    rdv.setUint16(0, RES_XML_RESOURCE_MAP_TYPE, true);
    rdv.setUint16(2, 8, true);
    rdv.setUint32(4, rbuf.length, true);
    for (let i = 0; i < tbl.resourceMap.length; i++) rdv.setUint32(8 + i * 4, tbl.resourceMap[i], true);
    chunks.push(rbuf);
  }
  for (const ns of leading) chunks.push(encodeNs(RES_XML_START_NAMESPACE_TYPE, ns, tbl));
  encodeElement(doc.root, tbl, chunks);
  for (let i = leading.length - 1; i >= 0; i--) chunks.push(encodeNs(RES_XML_END_NAMESPACE_TYPE, leading[i], tbl));

  let bodyLen = 0;
  for (const c of chunks) bodyLen += c.length;
  const out = new Uint8Array(8 + bodyLen);
  const odv = new DataView(out.buffer);
  odv.setUint16(0, RES_XML_TYPE, true);
  odv.setUint16(2, 8, true);
  odv.setUint32(4, out.length, true);
  let cursor = 8;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  return out;
}

export function findLauncherActivity(doc) {
  const app = findFirstChild(doc.root, "application");
  if (!app) return null;
  for (const child of app.children) {
    if (child.kind !== "element" || (child.tag !== "activity" && child.tag !== "activity-alias")) continue;
    for (const flt of findChildren(child, "intent-filter")) {
      const hasMain = findChildren(flt, "action").some((a) => attrAsStr(getAttr(a, "name")) === "android.intent.action.MAIN");
      const hasLauncher = findChildren(flt, "category").some((c) => attrAsStr(getAttr(c, "name")) === "android.intent.category.LAUNCHER");
      if (hasMain && hasLauncher) return child;
    }
  }
  return null;
}

export function summarizeManifest(doc) {
  const root = doc.root;
  const sdk = findFirstChild(root, "uses-sdk");
  const app = findFirstChild(root, "application");
  const launcher = findLauncherActivity(doc);
  const features = findChildren(root, "uses-feature").map((f) => ({
    name: attrAsStr(getAttr(f, "name")),
    glEsVersion: getAttr(f, "glEsVersion") ? `0x${(getAttr(f, "glEsVersion").value >>> 0).toString(16)}` : null,
    required: getAttr(f, "required") ? attrAsBool(getAttr(f, "required")) : true,
  }));
  const providers = app
    ? findChildren(app, "provider").map((p) => ({
        name: attrAsStr(getAttr(p, "name")),
        authorities: attrAsStr(getAttr(p, "authorities")),
        exported: attrAsBool(getAttr(p, "exported")),
      }))
    : [];
  return {
    package: attrAsStr(getAttr(root, "package", null)),
    versionCode: attrAsSignedInt(getAttr(root, "versionCode")),
    versionName: attrAsStr(getAttr(root, "versionName")),
    minSdkVersion: sdk ? attrAsSignedInt(getAttr(sdk, "minSdkVersion")) : null,
    targetSdkVersion: sdk ? attrAsSignedInt(getAttr(sdk, "targetSdkVersion")) : null,
    requiredSplitTypes: attrAsStr(getAttr(root, "requiredSplitTypes")),
    launcher: launcher
      ? {
          name: attrAsStr(getAttr(launcher, "name")),
          screenOrientation: attrAsSignedInt(getAttr(launcher, "screenOrientation")),
          resizeableActivity: attrAsBool(getAttr(launcher, "resizeableActivity")),
          configChanges: getAttr(launcher, "configChanges")
            ? `0x${(getAttr(launcher, "configChanges").value >>> 0).toString(16)}`
            : null,
        }
      : null,
    usesFeatures: features,
    providers,
  };
}

export function applyChromebookPatches(doc, opts = {}) {
  const orientation = opts.orientation || "sensorLandscape";
  const injectBridgeProvider = Boolean(opts.injectBridgeProvider);
  const bridgeClass = opts.bridgeProviderClass || "com.gr26p.inputbridge.Gr26pInitProvider";
  const changes = [];
  const root = doc.root;

  for (const attr of ["requiredSplitTypes", "splitTypes"]) {
    if (removeAttr(root, attr, ANDROID_NS)) changes.push(`Removed manifest/@android:${attr}`);
    if (removeAttr(root, attr, null)) changes.push(`Removed manifest/@${attr}`);
  }

  for (const feat of findChildren(root, "uses-feature")) {
    const fn = attrAsStr(getAttr(feat, "name"));
    if (fn && OPTIONAL_CHROMEBOOK_FEATURES.has(fn)) {
      const req = getAttr(feat, "required");
      if (!req || attrAsBool(req) !== false) {
        setAttr(feat, "required", TYPE_INT_BOOLEAN, false);
        changes.push(`Set uses-feature[${fn}] required=false`);
      }
    }
  }
  const hasTouch = findChildren(root, "uses-feature").some(
    (f) => attrAsStr(getAttr(f, "name")) === "android.hardware.touchscreen"
  );
  if (!hasTouch) {
    const ts = { kind: "element", tag: "uses-feature", nsUri: null, attributes: [], children: [], startNamespaces: [], lineNumber: 1, endLineNumber: 1, comment: null };
    setAttr(ts, "name", TYPE_STRING, "android.hardware.touchscreen");
    setAttr(ts, "required", TYPE_INT_BOOLEAN, false);
    root.children.push(ts);
    changes.push("Added uses-feature[android.hardware.touchscreen] required=false");
  }

  const app = findFirstChild(root, "application");
  if (!app) throw new Error("AndroidManifest.xml is missing <application>");
  setAttr(app, "resizeableActivity", TYPE_INT_BOOLEAN, true);
  setAttr(app, "isGame", TYPE_INT_BOOLEAN, true);
  setAttr(app, "appCategory", TYPE_INT_DEC, 0);
  changes.push("Set application resizeableActivity=true, isGame=true, appCategory=0 (game)");

  const launcher = findLauncherActivity(doc);
  if (launcher) {
    const lname = attrAsStr(getAttr(launcher, "name")) || "<unnamed>";
    const oriVal = SCREEN_ORIENTATION_VALUES[orientation] ?? 6;
    setAttr(launcher, "screenOrientation", TYPE_INT_DEC, oriVal);
    setAttr(launcher, "resizeableActivity", TYPE_INT_BOOLEAN, true);
    const cfgAttr = getAttr(launcher, "configChanges");
    const oldCfg = cfgAttr ? (cfgAttr.value >>> 0) : 0;
    const newCfg = (oldCfg | CHROMEBOOK_CONFIG_CHANGES_MASK) >>> 0;
    if (newCfg !== oldCfg) {
      setAttr(launcher, "configChanges", TYPE_INT_HEX, newCfg);
    }
    changes.push(`Updated ${lname}: screenOrientation=${orientation}, resizeableActivity=true, configChanges=0x${newCfg.toString(16)}`);
  }

  if (injectBridgeProvider) {
    const pkg = attrAsStr(getAttr(root, "package", null));
    if (!pkg) throw new Error("Cannot inject ContentProvider without package name");
    const authority = `${pkg}.gr26p.init`;
    const existing = findChildren(app, "provider").find((p) => attrAsStr(getAttr(p, "name")) === bridgeClass);
    if (existing) {
      setAttr(existing, "authorities", TYPE_STRING, authority);
      setAttr(existing, "exported", TYPE_INT_BOOLEAN, false);
      setAttr(existing, "initOrder", TYPE_INT_DEC, 100);
      changes.push(`Updated provider[${bridgeClass}] authorities=${authority}`);
    } else {
      const prov = { kind: "element", tag: "provider", nsUri: null, attributes: [], children: [], startNamespaces: [], lineNumber: 1, endLineNumber: 1, comment: null };
      setAttr(prov, "name", TYPE_STRING, bridgeClass);
      setAttr(prov, "authorities", TYPE_STRING, authority);
      setAttr(prov, "exported", TYPE_INT_BOOLEAN, false);
      setAttr(prov, "initOrder", TYPE_INT_DEC, 100);
      app.children.push(prov);
      changes.push(`Added provider[${bridgeClass}] authorities=${authority} exported=false`);
    }
  }

  return changes;
}
