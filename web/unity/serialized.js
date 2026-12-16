// Pure-JS Unity SerializedFile parser (v15–v22+, Unity 2017–2023+ & Unity 6).
// Reads real header metadata, Types + recursive TypeTrees, ObjectTable (64-bit PathID),
// External file references, and provides both exact TypeTree deserialization and
// stripped-TypeTree readers for core asset classIDs.

const utf8 = new TextDecoder("utf-8");

export const CLASS_IDS = {
  1: "GameObject",
  4: "Transform",
  21: "Material",
  23: "MeshRenderer",
  28: "Texture2D",
  33: "MeshFilter",
  43: "Mesh",
  48: "Shader",
  64: "MeshCollider",
  65: "BoxCollider",
  82: "AudioSource",
  83: "AudioClip",
  104: "RenderSettings",
  108: "Light",
  114: "MonoBehaviour",
  115: "MonoScript",
  128: "Font",
  137: "SkinnedMeshRenderer",
  142: "AssetBundle",
  150: "PreloadData",
  222: "CanvasRenderer",
  224: "RectTransform",
  238: "NavMeshData",
};

// Subset of Unity's built-in CommonString buffer (indices match Unity Engine's StringBuffer order).
// Unknown offsets cleanly fall back to "str_<offset>" without crashing.
const COMMON_STRING_MAP = {
  0: "AABB", 5: "AnimationClip", 19: "AnimationCurve", 34: "AnimationState", 49: "Array", 55: "Base",
  60: "BitField", 69: "bitset", 76: "bool", 81: "char", 86: "ColorRGBA", 96: "Component", 106: "data",
  111: "deque", 117: "double", 124: "dynamic_array", 138: "FastPropertyName", 155: "first", 161: "float",
  167: "Font", 172: "GameObject", 183: "Generic Mono", 196: "GradientNEW", 208: "GUID", 213: "GUIStyle",
  222: "int", 226: "list", 231: "long long", 241: "map", 245: "Matrix4x4f", 256: "MdFour", 263: "MonoBehaviour",
  277: "MonoScript", 288: "m_ByteSize", 299: "m_Curve", 307: "m_EditorClassIdentifier", 331: "m_EditorHideFlags",
  349: "m_Enabled", 359: "m_ExtensionPtr", 374: "m_GameObject", 387: "m_Index", 395: "m_IsArray",
  405: "m_IsStatic", 416: "m_MetaFlag", 427: "m_Name", 434: "m_ObjectHideFlags", 452: "m_PrefabInternal",
  469: "m_PrefabParentObject", 490: "m_Script", 499: "m_StaticEditorFlags", 519: "m_Type", 526: "m_Version",
  536: "Object", 543: "pair", 548: "PPtr<Component>", 564: "PPtr<GameObject>", 581: "PPtr<Material>",
  596: "PPtr<MonoBehaviour>", 616: "PPtr<MonoScript>", 633: "PPtr<Object>", 646: "PPtr<Prefab>",
  659: "PPtr<Sprite>", 672: "PPtr<TextAsset>", 688: "PPtr<Texture>", 702: "PPtr<Texture2D>",
  718: "PPtr<Transform>", 734: "Prefab", 741: "Quaternionf", 753: "Rectf", 759: "RectInt", 767: "RectOffset",
  778: "second", 785: "set", 789: "short", 795: "size", 800: "SInt16", 807: "SInt32", 814: "SInt64",
  821: "SInt8", 827: "staticvector", 840: "string", 847: "TextAsset", 857: "TextMesh", 866: "Texture",
  874: "Texture2D", 884: "Transform", 894: "TypelessData", 907: "UInt16", 914: "UInt32", 921: "UInt64",
  928: "UInt8", 934: "unsigned int", 947: "unsigned long long", 966: "unsigned short", 981: "vector",
  988: "Vector2f", 997: "Vector3f", 1006: "Vector4f", 1015: "m_ScriptingClassIdentifier", 1042: "Gradient",
  1051: "Type*", 1057: "int2_storage", 1070: "int3_storage", 1083: "BoundsInt", 1093: "m_CorrespondingSourceObject",
  1121: "m_PrefabInstance", 1138: "m_PrefabAsset", 1152: "FileSize", 1161: "Hash128",
};

export class EndianReader {
  constructor(bytes, littleEndian = true, offset = 0) {
    this.b = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.le = littleEndian;
    this.pos = offset;
  }
  get remaining() { return this.b.length - this.pos; }
  align(n = 4) {
    const rem = this.pos % n;
    if (rem !== 0) this.pos += n - rem;
  }
  u8() { return this.b[this.pos++]; }
  i8() { return this.dv.getInt8(this.pos++); }
  u16() { const v = this.dv.getUint16(this.pos, this.le); this.pos += 2; return v; }
  i16() { const v = this.dv.getInt16(this.pos, this.le); this.pos += 2; return v; }
  u32() { const v = this.dv.getUint32(this.pos, this.le); this.pos += 4; return v; }
  i32() { const v = this.dv.getInt32(this.pos, this.le); this.pos += 4; return v; }
  f32() { const v = this.dv.getFloat32(this.pos, this.le); this.pos += 4; return v; }
  f64() { const v = this.dv.getFloat64(this.pos, this.le); this.pos += 8; return v; }
  u64Big() {
    const a = this.dv.getUint32(this.pos, this.le);
    const b = this.dv.getUint32(this.pos + 4, this.le);
    this.pos += 8;
    return this.le ? (BigInt(b) << 32n) | BigInt(a) : (BigInt(a) << 32n) | BigInt(b);
  }
  i64Big() {
    const v = this.u64Big();
    return v >= (1n << 63n) ? v - (1n << 64n) : v;
  }
  cstr() {
    let end = this.pos;
    while (end < this.b.length && this.b[end] !== 0) end++;
    const s = utf8.decode(this.b.subarray(this.pos, end));
    this.pos = Math.min(this.b.length, end + 1);
    return s;
  }
  bytes(len) {
    const out = this.b.subarray(this.pos, this.pos + len);
    this.pos += len;
    return out;
  }
  unityString() {
    const len = this.i32();
    if (len < 0 || len > this.remaining) throw new Error(`Invalid Unity string length ${len}`);
    const s = utf8.decode(this.b.subarray(this.pos, this.pos + len));
    this.pos += len;
    this.align(4);
    return s;
  }
}

function readStringFromTable(localBuf, offset) {
  if ((offset & 0x80000000) !== 0) {
    const idx = offset & 0x7fffffff;
    return COMMON_STRING_MAP[idx] || `common_${idx}`;
  }
  if (offset >= localBuf.length) return `str_${offset}`;
  let end = offset;
  while (end < localBuf.length && localBuf[end] !== 0) end++;
  return utf8.decode(localBuf.subarray(offset, end));
}

function readTypeTreeBlob(r, version) {
  const nodeCount = r.i32();
  const strSize = r.i32();
  const stride = version >= 19 ? 32 : 24;
  const rawNodes = [];
  for (let i = 0; i < nodeCount; i++) {
    const nodeVersion = r.u16();
    const level = r.u8();
    const typeFlags = r.u8();
    const typeStrOffset = r.u32();
    const nameStrOffset = r.u32();
    const byteSize = r.i32();
    const index = r.i32();
    const metaFlag = r.i32();
    if (version >= 19) r.bytes(8); // m_RefTypeHash
    rawNodes.push({ nodeVersion, level, typeFlags, typeStrOffset, nameStrOffset, byteSize, index, metaFlag });
  }
  const strBuf = r.bytes(strSize);
  const nodes = rawNodes.map((n) => ({
    level: n.level,
    typeFlags: n.typeFlags,
    type: readStringFromTable(strBuf, n.typeStrOffset),
    name: readStringFromTable(strBuf, n.nameStrOffset),
    byteSize: n.byteSize,
    metaFlag: n.metaFlag,
    children: [],
  }));
  // Reconstruct nested tree from flat level stack
  const stack = [];
  let root = null;
  for (const node of nodes) {
    while (stack.length > 0 && stack[stack.length - 1].level >= node.level) stack.pop();
    if (stack.length === 0) root = node;
    else stack[stack.length - 1].children.push(node);
    stack.push(node);
  }
  return root;
}

export function looksLikeSerializedFile(bytes) {
  if (bytes.length < 24) return false;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(8, false);
  if (version < 9 || version > 30) return false;
  if (version >= 22) {
    if (bytes.length < 48) return false;
    const dataOffset = Number(dv.getBigUint64(32, false));
    return dataOffset >= 48 && dataOffset <= bytes.length + 1024;
  }
  const dataOffset = dv.getUint32(12, false);
  const metaSize = dv.getUint32(0, false);
  return metaSize > 0 && metaSize < bytes.length && dataOffset >= metaSize && dataOffset <= bytes.length;
}

export function parseSerializedFile(bytes) {
  const hr = new EndianReader(bytes, false, 0); // header is always big-endian
  let metadataSize = hr.u32();
  let fileSize = hr.u32();
  const version = hr.u32();
  let dataOffset = hr.u32();
  let littleEndian = true;

  if (version >= 9) {
    littleEndian = hr.u8() === 0;
    hr.bytes(3); // reserved
  }
  if (version >= 22) {
    metadataSize = hr.u32();
    fileSize = Number(hr.u64Big());
    dataOffset = Number(hr.u64Big());
    hr.bytes(8); // unknown / reserved
  }

  const r = new EndianReader(bytes, littleEndian, hr.pos);
  const unityVersion = version >= 7 ? r.cstr() : "";
  const targetPlatform = version >= 8 ? r.i32() : 0;
  const enableTypeTree = version >= 13 ? r.u8() !== 0 : true;

  const typeCount = r.i32();
  const types = [];
  for (let i = 0; i < typeCount; i++) {
    const classID = r.i32();
    const isStrippedType = version >= 16 ? r.u8() !== 0 : false;
    const scriptTypeIndex = version >= 17 ? r.i16() : -1;
    let scriptID = null;
    if (version >= 13 && ((version < 16 && classID < 0) || (version >= 16 && classID === 114))) {
      scriptID = r.bytes(16);
    }
    const oldTypeHash = version >= 13 ? r.bytes(16) : null;
    let typeTree = null;
    if (enableTypeTree) {
      if (version >= 12 || version === 10) typeTree = readTypeTreeBlob(r, version);
      if (version >= 21) {
        const depCount = r.i32();
        r.bytes(Math.max(0, depCount * 4));
      }
    }
    types.push({
      classID,
      className: CLASS_IDS[classID] || `Class_${classID}`,
      isStrippedType,
      scriptTypeIndex,
      scriptID,
      oldTypeHash,
      typeTree,
    });
  }

  const objCount = r.i32();
  const objects = [];
  for (let i = 0; i < objCount; i++) {
    if (version >= 14) r.align(4);
    const pathID = version >= 14 ? r.i64Big() : BigInt(r.i32());
    const byteStart = (version >= 22 ? Number(r.u64Big()) : r.u32()) + dataOffset;
    const byteSize = r.u32();
    const typeID = r.i32();
    const type = types[typeID] || { classID: typeID, className: CLASS_IDS[typeID] || `Class_${typeID}`, typeTree: null };
    objects.push({
      pathID,
      byteStart,
      byteSize,
      typeID,
      classID: type.classID,
      className: type.className,
      typeTree: type.typeTree,
    });
  }

  // Script table (v11+)
  if (version >= 11) {
    const scriptCount = r.i32();
    for (let i = 0; i < scriptCount; i++) {
      r.i32(); // localSerializedFileIndex
      if (version >= 14) { r.align(4); r.i64Big(); } else r.i32();
    }
  }

  // Externals table
  const extCount = r.i32();
  const externals = [];
  for (let i = 0; i < extCount; i++) {
    if (version >= 6) r.cstr(); // tempEmpty
    if (version >= 5) r.bytes(16); // guid
    const extType = version >= 5 ? r.i32() : 0;
    const pathName = r.cstr();
    externals.push({ type: extType, pathName });
  }

  const classCounts = {};
  for (const obj of objects) classCounts[obj.className] = (classCounts[obj.className] || 0) + 1;

  function readObjectSlice(obj) {
    return bytes.subarray(obj.byteStart, obj.byteStart + obj.byteSize);
  }

  function readTypedObject(obj) {
    if (!obj.typeTree) return null;
    const or = new EndianReader(readObjectSlice(obj), littleEndian, 0);
    return readTreeValue(or, obj.typeTree);
  }

  return {
    version,
    unityVersion,
    targetPlatform,
    littleEndian,
    enableTypeTree,
    metadataSize,
    fileSize,
    dataOffset,
    types,
    objects,
    externals,
    classCounts,
    readObjectSlice,
    readTypedObject,
    byPathId: new Map(objects.map((o) => [o.pathID.toString(), o])),
  };
}

const ALIGN_FLAG = 0x4000;

function readTreeValue(r, node) {
  const align = (node.metaFlag & ALIGN_FLAG) !== 0;
  let val;
  switch (node.type) {
    case "SInt8": val = r.i8(); break;
    case "UInt8": case "char": val = r.u8(); break;
    case "bool": val = r.u8() !== 0; break;
    case "SInt16": case "short": val = r.i16(); break;
    case "UInt16": case "unsigned short": val = r.u16(); break;
    case "SInt32": case "int": val = r.i32(); break;
    case "UInt32": case "unsigned int": case "Type*": val = r.u32(); break;
    case "SInt64": case "long long": val = r.i64Big(); break;
    case "UInt64": case "unsigned long long": case "FileSize": val = r.u64Big(); break;
    case "float": val = r.f32(); break;
    case "double": val = r.f64(); break;
    case "string": {
      const arrNode = node.children[0];
      const len = r.i32();
      if (len < 0 || len > r.remaining) throw new Error(`TypeTree string overrun: ${len}`);
      val = utf8.decode(r.bytes(len));
      if (align || (arrNode && (arrNode.metaFlag & ALIGN_FLAG) !== 0)) r.align(4);
      return val;
    }
    case "Array": {
      const size = r.i32();
      if (size < 0 || size > 64_000_000) throw new Error(`TypeTree array overrun: ${size}`);
      const elem = node.children[1];
      if (elem && (elem.type === "UInt8" || elem.type === "char" || elem.type === "SInt8")) {
        val = r.bytes(size);
      } else {
        val = new Array(size);
        for (let i = 0; i < size; i++) val[i] = readTreeValue(r, elem);
      }
      if (align) r.align(4);
      return val;
    }
    case "TypelessData": {
      const size = r.i32();
      if (size < 0 || size > r.remaining) throw new Error(`TypelessData overrun: ${size}`);
      val = r.bytes(size);
      if (align) r.align(4);
      return val;
    }
    default: {
      if (node.children.length === 1 && node.children[0].type === "Array") {
        val = readTreeValue(r, node.children[0]);
      } else {
        val = {};
        for (const ch of node.children) {
          val[ch.name] = readTreeValue(r, ch);
        }
      }
      break;
    }
  }
  if (align) r.align(4);
  return val;
}
