// Node.js 22 real binary verification suite for web/unity/*.
// Tests LZ4, LZMA (against real Python stdlib lzma!), UnityFS v8, SerializedFile v22,
// TypeTree decoding, Mesh + .OBJ export, Texture2D (RGBA32/RGB24/DXT1/DXT5),
// and IL2CPP global-metadata.dat v29 identifier/literal extraction.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

import {
  buildSceneHierarchy,
  composeTrs,
  decodeDxt1,
  decodeDxt5,
  decodeMeshFromTyped,
  decodeTexture2DFromTyped,
  exportMeshToObj,
  mulMat4,
} from "../web/unity/assets_decode.js";
import { parseIl2CppMetadata } from "../web/unity/il2cpp_meta.js";
import { loadUnityPackageFromFile } from "../web/unity/loader.js";
import { decompressLz4Block } from "../web/unity/lz4.js";
import { decompressLzma } from "../web/unity/lzma.js";
import { parseSerializedFile } from "../web/unity/serialized.js";
import { openUnityFs } from "../web/unity/unityfs.js";

// --- 1. LZ4 raw block test (literals + match + overlapping RLE fill) ---
{
  // Expected output: "ABCDABCDABCD" + "XXXXXXXXXX" (12 + 10 = 22 bytes)
  // Seq 1: 4 literals "ABCD", match offset=4, matchLen=8 (token = (4<<4)|4 = 0x44)
  // Seq 2: 1 literal "X", match offset=1, matchLen=9 (token = (1<<4)|5 = 0x15)
  const src = new Uint8Array([
    0x44, 0x41, 0x42, 0x43, 0x44, 0x04, 0x00,
    0x15, 0x58, 0x01, 0x00,
  ]);
  const out = decompressLz4Block(src, 22);
  assert.equal(new TextDecoder().decode(out), "ABCDABCDABCDXXXXXXXXXX");
  console.log("PASS LZ4 raw block + overlapping RLE");
}

// --- 2. LZMA1 test against REAL Python 3.11 stdlib lzma.FORMAT_ALONE ---
{
  const py = `
import lzma, sys
data = (b"UnityFS Granny House Test Payload 2022.3.50f1! " * 60) + bytes(range(256))
comp = lzma.compress(data, format=lzma.FORMAT_ALONE)
# Write: u32le(len(data)) + data + comp
import struct
sys.stdout.buffer.write(struct.pack("<I", len(data)) + data + comp)
`;
  const buf = execFileSync("python3", ["-c", py]);
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const origLen = dv.getUint32(0, true);
  const orig = new Uint8Array(buf.buffer, buf.byteOffset + 4, origLen);
  const compAlone = new Uint8Array(buf.buffer, buf.byteOffset + 4 + origLen);
  // Test 13-byte standalone header
  const dec1 = decompressLzma(compAlone, origLen, { hasSizeHeader: true });
  assert.deepEqual(dec1, orig);
  // Test UnityFS 5-byte raw header (props + dictSize, omitting 8-byte size field)
  const unityRaw = new Uint8Array(5 + (compAlone.length - 13));
  unityRaw.set(compAlone.subarray(0, 5), 0);
  unityRaw.set(compAlone.subarray(13), 5);
  const dec2 = decompressLzma(unityRaw, origLen, { hasSizeHeader: false });
  assert.deepEqual(dec2, orig);
  console.log("PASS LZMA1 (13-byte ALONE & 5-byte UnityFS header vs Python stdlib lzma)");
}

// --- 3. Real UnityFS v8 bundle (blocksInfoAtEnd + LZ4 blocksInfo + padAtStart) wrapping a SerializedFile v22 ---
function buildSyntheticSerializedFileV22() {
  const py = `
import struct, sys

# Build string buffer for TypeTree
str_buf = bytearray()
def intern(s):
    off = len(str_buf)
    str_buf.extend(s.encode("utf-8") + b"\\x00")
    return off

# Helper to pack TypeTree node (v22 uses 32 bytes per node)
nodes = []
def add_node(level, typ, name, size=-1, meta=0):
    nodes.append(struct.pack("<HBBiiiiiQ", 1, level, 0, intern(typ), intern(name), size, len(nodes), meta, 0))

# Mesh TypeTree (classID = 43)
add_node(0, "Mesh", "Base", -1, 0)
add_node(1, "string", "m_Name", -1, 0x4000)
add_node(2, "Array", "Array", -1, 0x4000)
add_node(3, "int", "size", 4, 0)
add_node(3, "char", "data", 1, 0)
add_node(1, "int", "m_IndexFormat", 4, 0)
add_node(1, "vector", "m_IndexBuffer", -1, 0)
add_node(2, "Array", "Array", -1, 0x4000)
add_node(3, "int", "size", 4, 0)
add_node(3, "UInt8", "data", 1, 0)
add_node(1, "VertexData", "m_VertexData", -1, 0)
add_node(2, "UInt32", "m_VertexCount", 4, 0)
add_node(2, "vector", "m_Channels", -1, 0)
add_node(3, "Array", "Array", -1, 0)
add_node(4, "int", "size", 4, 0)
add_node(4, "ChannelInfo", "data", -1, 0)
add_node(5, "UInt8", "stream", 1, 0)
add_node(5, "UInt8", "offset", 1, 0)
add_node(5, "UInt8", "format", 1, 0)
add_node(5, "UInt8", "dimension", 1, 0)
add_node(2, "TypelessData", "m_DataSize", -1, 0x4000)

tt_blob = struct.pack("<ii", len(nodes), len(str_buf)) + b"".join(nodes) + bytes(str_buf)

# Object 1 payload: simple triangle mesh "TestTri"
name = b"TestTri"
obj = bytearray()
obj += struct.pack("<i", len(name)) + name + b"\\x00"  # aligned to 4
obj += struct.pack("<i", 0)  # m_IndexFormat = 16-bit
ib = struct.pack("<HHH", 0, 1, 2)
obj += struct.pack("<i", len(ib)) + ib + b"\\x00\\x00"  # aligned to 4
obj += struct.pack("<I", 3)  # m_VertexCount = 3
# m_Channels: 5 entries (0=pos 3xf32, 1=none, 2=none, 3=none, 4=uv 2xf32)
obj += struct.pack("<i", 5)
obj += struct.pack("<BBBB", 0, 0, 0, 3)   # pos stream 0 off 0 float32 x3
obj += struct.pack("<BBBB", 0, 0, 0, 0)   # norm absent
obj += struct.pack("<BBBB", 0, 0, 0, 0)
obj += struct.pack("<BBBB", 0, 0, 0, 0)
obj += struct.pack("<BBBB", 0, 12, 0, 2)  # uv stream 0 off 12 float32 x2
# Vertex bytes: 3 vertices x 20 bytes
vb = struct.pack("<5f5f5f",
    0.0, 0.0, 0.0, 0.0, 0.0,
    1.0, 0.0, 0.0, 1.0, 0.0,
    0.0, 1.0, 0.0, 0.0, 1.0,
)
obj += struct.pack("<i", len(vb)) + vb

# Build metadata section (LE)
meta = bytearray()
meta += b"2022.3.50f1\\x00"
meta += struct.pack("<i", 13)  # targetPlatform = Android
meta += struct.pack("<B", 1)   # enableTypeTree = True
meta += struct.pack("<i", 1)   # typeCount = 1
meta += struct.pack("<iBh", 43, 0, -1) + b"\\x00" * 16 + tt_blob + struct.pack("<i", 0)
meta += struct.pack("<i", 1)   # objCount = 1
while len(meta) % 4 != 0: meta += b"\\x00"
meta += struct.pack("<qQii", 1, 0, len(obj), 0)  # pathID=1, byteStart=0, byteSize, typeID=0
meta += struct.pack("<i", 0)   # scriptCount
meta += struct.pack("<i", 0)   # extCount

# v22 header (48 bytes BE)
data_offset = 64
while data_offset < 48 + len(meta): data_offset += 16
file_size = data_offset + len(obj)
hdr = struct.pack(">IIIIB3sIQQQ", 0, 0, 22, 0, 0, b"\\x00\\x00\\x00", len(meta), file_size, data_offset, 0)
pad = b"\\x00" * (data_offset - len(hdr) - len(meta))
sys.stdout.buffer.write(hdr + bytes(meta) + pad + bytes(obj))
`;
  return new Uint8Array(execFileSync("python3", ["-c", py]));
}

const sfBytes = buildSyntheticSerializedFileV22();
const sf = parseSerializedFile(sfBytes);
assert.equal(sf.version, 22);
assert.equal(sf.unityVersion, "2022.3.50f1");
assert.equal(sf.objects.length, 1);
assert.equal(sf.objects[0].className, "Mesh");
const typedMesh = sf.readTypedObject(sf.objects[0]);
assert.equal(typedMesh.m_Name, "TestTri");
const decodedMesh = decodeMeshFromTyped(typedMesh);
assert.equal(decodedMesh.vertexCount, 3);
assert.equal(decodedMesh.triCount, 1);
assert.equal(decodedMesh.uvs.length, 6);
const objText = exportMeshToObj(decodedMesh);
assert.ok(objText.includes("v 1.00000 0.00000 0.00000") && objText.includes("f 1/1/1 2/2/2 3/3/3"));
console.log("PASS SerializedFile v22 + TypeTree + Mesh decode + .OBJ export");

// --- 4. Wrap that SerializedFile inside a real UnityFS v8 bundle (blocksInfoAtEnd + uncompressed/LZ4 blocks) ---
function wrapInUnityFsV8(innerBytes, nodeName = "CAB-gr26test") {
  const py = `
import struct, sys
inner = sys.stdin.buffer.read()
# Build uncompressed blocksInfo
info = bytearray()
info += b"\\x00" * 16  # hash
info += struct.pack("<I", 0)[0:0]  # noop
info += struct.pack(">I", 1)  # 1 block
info += struct.pack(">IIH", len(inner), len(inner), 0)  # uncompressed block
info += struct.pack(">I", 1)  # 1 node
info += struct.pack(">QQI", 0, len(inner), 4) + b"${nodeName}\\x00"

hdr_prefix = b"UnityFS\\x00" + struct.pack(">I", 8) + b"5.x.x\\x002022.3.50f1\\x00"
# Reserve 20 bytes for bundleSize(8) + compInfo(4) + uncompInfo(4) + flags(4)
hdr_len = len(hdr_prefix) + 20
pad_len = (16 - (hdr_len % 16)) % 16
data_start = hdr_len + pad_len
bundle_size = data_start + len(inner) + len(info)
# flags: blocksInfoAtEnd (0x80) | blockInfoNeedPaddingAtStart (0x200) | compression=0
flags = 0x80 | 0x200
hdr = hdr_prefix + struct.pack(">QIII", bundle_size, len(info), len(info), flags) + (b"\\x00" * pad_len)
sys.stdout.buffer.write(hdr + inner + bytes(info))
`;
  return new Uint8Array(execFileSync("python3", ["-c", py], { input: innerBytes }));
}

const ufsBytes = wrapInUnityFsV8(sfBytes);
const ufs = await openUnityFs(new Blob([ufsBytes]));
assert.equal(ufs.formatVersion, 8);
assert.equal(ufs.unityVersion, "5.x.x");
assert.equal(ufs.nodes.length, 1);
const extracted = await ufs.readNode(ufs.nodes[0]);
assert.deepEqual(extracted, sfBytes);
console.log("PASS UnityFS v8 (Blob.slice + blocksInfoAtEnd + padAtStart)");

// --- 5. Texture2D decoders: RGBA32, RGB24, DXT1, DXT5 ---
{
  const rgbaRaw = new Uint8Array([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 0, 255]);
  const t = decodeTexture2DFromTyped({ m_Name: "t", m_Width: 2, m_Height: 2, m_TextureFormat: 4, "image data": rgbaRaw });
  assert.equal(t.formatName, "RGBA32");
  assert.deepEqual(t.rgba, rgbaRaw);

  // DXT1 4x4 block: pure red c0=0xF800, c1=0x0000, all indices=0
  const dxt1 = new Uint8Array([0x00, 0xf8, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
  const d1 = decodeDxt1(dxt1, 4, 4);
  assert.equal(d1[0], 255); assert.equal(d1[1], 0); assert.equal(d1[2], 0); assert.equal(d1[3], 255);

  // DXT5 4x4 block: a0=200, a1=100, alpha idx=0 everywhere, color pure blue
  const dxt5 = new Uint8Array([200, 100, 0, 0, 0, 0, 0, 0, 0x1f, 0x00, 0x00, 0x00, 0, 0, 0, 0]);
  const d5 = decodeDxt5(dxt5, 4, 4);
  assert.equal(d5[2], 255); assert.equal(d5[3], 200);
  // RGB565 1x1 pure red (0xF800)
  const rgb565 = decodeTexture2DFromTyped({ m_Name: "r565", m_Width: 1, m_Height: 1, m_TextureFormat: 7, "image data": new Uint8Array([0x00, 0xf8]) });
  assert.equal(rgb565.rgba[0], 255); assert.equal(rgb565.rgba[1], 0); assert.equal(rgb565.rgba[3], 255);
  console.log("PASS Texture2D decoders (RGBA32, RGB565, DXT1/BC1, DXT5/BC3)");
}

// --- 5b. UnityFS v8 with REAL Python LZMA-compressed data block + blocksInfo ---
{
  const py = `
import lzma, struct, sys
inner = sys.stdin.buffer.read()
def to_unity_lzma(b):
    alone = lzma.compress(b, format=lzma.FORMAT_ALONE)
    return alone[:5] + alone[13:]

info = bytearray()
info += b"\\x00" * 16
info += struct.pack(">I", 1)
c_inner = to_unity_lzma(inner)
info += struct.pack(">IIH", len(inner), len(c_inner), 1)  # flag 1 = LZMA
info += struct.pack(">I", 1)
info += struct.pack(">QQI", 0, len(inner), 4) + b"CAB-lzma\\x00"

c_info = to_unity_lzma(bytes(info))
hdr_prefix = b"UnityFS\\x00" + struct.pack(">I", 8) + b"5.x.x\\x002022.3.50f1\\x00"
hdr_len = len(hdr_prefix) + 20
pad_len = (16 - (hdr_len % 16)) % 16
data_start = hdr_len + pad_len
bundle_size = data_start + len(c_inner) + len(c_info)
flags = 0x80 | 0x200 | 1  # blocksInfoAtEnd | padAtStart | LZMA blocksInfo
hdr = hdr_prefix + struct.pack(">QIII", bundle_size, len(c_info), len(info), flags) + (b"\\x00" * pad_len)
sys.stdout.buffer.write(hdr + c_inner + c_info)
`;
  const lzmaBundle = new Uint8Array(execFileSync("python3", ["-c", py], { input: sfBytes }));
  const ufsLzma = await openUnityFs(new Blob([lzmaBundle]));
  assert.deepEqual(ufsLzma.compressionModes, [1]);
  const nodeBytes = await ufsLzma.readNode(ufsLzma.nodes[0]);
  assert.deepEqual(nodeBytes, sfBytes);
  console.log("PASS UnityFS v8 end-to-end LZMA-compressed blocksInfo + data block");
}

// --- 6. IL2CPP global-metadata.dat v29 parser ---
{
  const meta = new Uint8Array(512);
  const dv = new DataView(meta.buffer);
  dv.setUint32(0, 0xfab11baf, true);
  dv.setInt32(4, 29, true);
  const litData = new TextEncoder().encode("EscapeDoor");
  meta.set(litData, 256);
  dv.setUint32(8, 280, true); dv.setUint32(12, 8, true);   // stringLiteral
  dv.setUint32(16, 256, true); dv.setUint32(20, litData.length, true); // stringLiteralData
  dv.setUint32(280, litData.length, true); dv.setUint32(284, 0, true);
  const idents = new TextEncoder().encode("PlayerController\0GrannyAI\0PadlockInteract\0");
  meta.set(idents, 320);
  dv.setUint32(24, 320, true); dv.setUint32(28, idents.length, true); // string table
  const parsed = parseIl2CppMetadata(meta);
  assert.equal(parsed.valid, true);
  assert.equal(parsed.encrypted, false);
  assert.equal(parsed.version, 29);
  assert.deepEqual(parsed.literals, ["EscapeDoor"]);
  assert.ok(parsed.gameplayHits.includes("GrannyAI"));
  assert.ok(parsed.gameplayHits.includes("PlayerController"));
  console.log("PASS IL2CPP global-metadata.dat v29 extraction");
}

// --- 7. Full loader.js end-to-end on synthetic UnityFS .unity3d file ---
{
  const pkg = await loadUnityPackageFromFile({ name: "data.unity3d", size: ufsBytes.length, slice: (a, b) => new Blob([ufsBytes.subarray(a, b)]) });
  assert.equal(pkg.meshes.length, 1);
  assert.equal(pkg.meshes[0].name, "TestTri");
  const m = await pkg.meshes[0].decode();
  assert.equal(m.triCount, 1);
  console.log("PASS loadUnityPackageFromFile end-to-end");
}

// --- 8. Remaining CPU Texture2D formats (Alpha8, RGB24, ARGB32, BGRA32, RGBA4444, ARGB4444) ---
{
  const a8 = decodeTexture2DFromTyped({ m_Name: "a8", m_Width: 1, m_Height: 1, m_TextureFormat: 1, "image data": new Uint8Array([123]) });
  assert.deepEqual([...a8.rgba], [255, 255, 255, 123]);
  const rgb24 = decodeTexture2DFromTyped({ m_Name: "rgb", m_Width: 1, m_Height: 1, m_TextureFormat: 3, "image data": new Uint8Array([10, 20, 30]) });
  assert.deepEqual([...rgb24.rgba], [10, 20, 30, 255]);
  const argb32 = decodeTexture2DFromTyped({ m_Name: "argb", m_Width: 1, m_Height: 1, m_TextureFormat: 5, "image data": new Uint8Array([99, 10, 20, 30]) });
  assert.deepEqual([...argb32.rgba], [10, 20, 30, 99]);
  const bgra32 = decodeTexture2DFromTyped({ m_Name: "bgra", m_Width: 1, m_Height: 1, m_TextureFormat: 14, "image data": new Uint8Array([30, 20, 10, 88]) });
  assert.deepEqual([...bgra32.rgba], [10, 20, 30, 88]);
  const rgba4 = decodeTexture2DFromTyped({ m_Name: "r4", m_Width: 1, m_Height: 1, m_TextureFormat: 13, "image data": new Uint8Array([0x0f, 0xf0]) });
  assert.deepEqual([...rgba4.rgba], [255, 0, 0, 255]);
  const argb4 = decodeTexture2DFromTyped({ m_Name: "a4", m_Width: 1, m_Height: 1, m_TextureFormat: 2, "image data": new Uint8Array([0x0f, 0xf0]) });
  assert.deepEqual([...argb4.rgba], [0, 0, 255, 255]);
  console.log("PASS all remaining Texture2D CPU formats (Alpha8/RGB24/ARGB32/BGRA32/RGBA4444/ARGB4444)");
}

// --- 9. Scene hierarchy Transform parent->child world matrix reconstruction ---
{
  const rootM = composeTrs({ x: 10, y: 0, z: 0 }, { x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, { x: 1, y: 1, z: 1 });
  const childM = composeTrs({ x: 0, y: 3, z: 2 }, { x: 0, y: 0, z: 0, w: 1 }, { x: 1, y: 1, z: 1 });
  const world = mulMat4(rootM, childM);
  assert.ok(Math.abs(world[12] - 12) < 1e-4 && Math.abs(world[13] - 3) < 1e-4 && Math.abs(world[14] - 0) < 1e-4);

  const mockSf = {
    objects: [
      { pathID: 1n, classID: 1, typeTree: true },
      { pathID: 2n, classID: 1, typeTree: true },
      { pathID: 10n, classID: 4, typeTree: true },
      { pathID: 20n, classID: 4, typeTree: true },
      { pathID: 30n, classID: 33, typeTree: true },
    ],
    readTypedObject: (o) => {
      if (o.pathID === 1n) return { m_Name: "HouseRoot" };
      if (o.pathID === 2n) return { m_Name: "FrontDoor" };
      if (o.pathID === 10n) return { m_GameObject: { m_PathID: 1n }, m_LocalPosition: { x: 10, y: 0, z: 0 }, m_LocalRotation: { x: 0, y: 0, z: 0, w: 1 }, m_LocalScale: { x: 1, y: 1, z: 1 }, m_Father: { m_FileID: 0, m_PathID: 0n } };
      if (o.pathID === 20n) return { m_GameObject: { m_PathID: 2n }, m_LocalPosition: { x: 0, y: 1, z: 5 }, m_LocalRotation: { x: 0, y: 0, z: 0, w: 1 }, m_LocalScale: { x: 1, y: 1, z: 1 }, m_Father: { m_FileID: 0, m_PathID: 10n } };
      if (o.pathID === 30n) return { m_GameObject: { m_PathID: 2n }, m_Mesh: { m_FileID: 0, m_PathID: 99n } };
      return null;
    },
  };
  const nodes = buildSceneHierarchy(mockSf);
  const doorNode = nodes.find((n) => n.name === "FrontDoor");
  assert.equal(doorNode.meshPathId, "99");
  assert.equal(doorNode.worldMatrix[12], 10);
  assert.equal(doorNode.worldMatrix[13], 1);
  assert.equal(doorNode.worldMatrix[14], 5);
  console.log("PASS buildSceneHierarchy parent->child Transform & MeshFilter binding");
}

// --- 10. Split APK asset (.split0 + .split1) concatenation inside a real ZIP ---
{
  const py = `
import io, struct, sys, zipfile
inner = sys.stdin.buffer.read()
mid = len(inner) // 2
buf = io.BytesIO()
with zipfile.ZipFile(buf, "w") as z:
    z.writestr("assets/bin/Data/data.unity3d.split0", inner[:mid])
    z.writestr("assets/bin/Data/data.unity3d.split1", inner[mid:])
sys.stdout.buffer.write(buf.getvalue())
`;
  const apkBytes = new Uint8Array(execFileSync("python3", ["-c", py], { input: ufsBytes }));
  const apkBlob = new Blob([apkBytes]);
  const pkg = await loadUnityPackageFromFile(Object.assign(apkBlob, { name: "split-test.apk" }));
  assert.equal(pkg.meshes.length, 1);
  assert.equal(pkg.meshes[0].name, "TestTri");
  console.log("PASS APK .split0/.split1 asset concatenation in loadUnityPackageFromFile");
}

// --- 11. Error handling: bad LZ4 offset, encrypted/truncated metadata ---
{
  assert.throws(() => decompressLz4Block(new Uint8Array([0x10, 0x41, 0x09, 0x00]), 8));
  assert.equal(parseIl2CppMetadata(new Uint8Array(32)).valid, false);
  const badMagic = new Uint8Array(300);
  badMagic[0] = 0xde; badMagic[1] = 0xad;
  assert.equal(parseIl2CppMetadata(badMagic).encrypted, true);
  console.log("PASS defensive error handling (LZ4 overrun + truncated/encrypted metadata)");
}
