// Unified Unity Asset & Metadata loader for browser (zero uploads, Blob.slice).
// Accepts: Mobile APK, Windows PC zip, standalone UnityFS bundle (.unity3d/.bundle), or .assets file.

import { openZipBlob } from "../lib/zip.js";
import {
  buildSceneHierarchy,
  decodeMeshFromTyped,
  decodeTexture2DFromTyped,
  sniffAudioMagic,
  tryReadObjectName,
} from "./assets_decode.js";
import { parseIl2CppMetadata } from "./il2cpp_meta.js";
import { looksLikeSerializedFile, parseSerializedFile } from "./serialized.js";
import { isUnityFs, openUnityFs } from "./unityfs.js";

function baseName(path) {
  const norm = path.replace(/\\/g, "/");
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

function concatBytes(arrays) {
  let len = 0;
  for (const a of arrays) len += a.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const a of arrays) { out.set(a, off); off += a.length; }
  return out;
}

export async function loadUnityPackageFromFile(file, onProgress = () => {}) {
  const name = file.name.toLowerCase();
  const virtualFiles = new Map(); // normalized lower path -> { path, readBytes(max?) }
  const streams = new Map();      // lowercase basename -> readRange(offset, size)
  const bundles = [];
  let metadata = null;
  let sourceKind = "file";

  if (name.endsWith(".apk") || name.endsWith(".zip") || name.endsWith(".xapk") || name.endsWith(".apks")) {
    sourceKind = name.endsWith(".apk") ? "apk" : "pc_zip";
    onProgress(`Reading archive directory (${file.name})...`);
    const zip = await openZipBlob(file);

    // Group Android split files like assets/bin/Data/sharedassets0.assets.split0 + split1
    const splitGroups = new Map();
    for (const e of zip.entries) {
      if (e.name.endsWith("/")) continue;
      const norm = e.name.replace(/\\/g, "/");
      const sm = norm.match(/^(.*)\.split(\d+)$/);
      if (sm) {
        if (!splitGroups.has(sm[1])) splitGroups.set(sm[1], []);
        splitGroups.get(sm[1]).push({ idx: parseInt(sm[2], 10), entry: e });
      } else {
        virtualFiles.set(norm, {
          path: norm,
          size: e.uncompSize,
          readBytes: (max = null) => zip.readEntryBytes(e, max),
          readSlice: async (off, len) => {
            if (e.method === 0) {
              const dOff = await zip.getDataOffset(e);
              return new Uint8Array(await file.slice(dOff + off, dOff + off + len).arrayBuffer());
            }
            const full = await zip.readEntryBytes(e);
            return full.subarray(off, off + len);
          },
        });
      }
    }

    for (const [basePath, parts] of splitGroups.entries()) {
      parts.sort((a, b) => a.idx - b.idx);
      const totalSize = parts.reduce((acc, p) => acc + p.entry.uncompSize, 0);
      virtualFiles.set(basePath, {
        path: basePath,
        size: totalSize,
        readBytes: async (max = null) => {
          const chunks = [];
          let got = 0;
          for (const p of parts) {
            if (max !== null && got >= max) break;
            const take = max !== null ? max - got : null;
            const c = await zip.readEntryBytes(p.entry, take);
            chunks.push(c);
            got += c.length;
          }
          return concatBytes(chunks);
        },
        readSlice: async (off, len) => {
          const full = await Promise.all(parts.map((p) => zip.readEntryBytes(p.entry)));
          const joined = concatBytes(full);
          return joined.subarray(off, off + len);
        },
      });
    }
  } else {
    const norm = file.name.replace(/\\/g, "/");
    virtualFiles.set(norm, {
      path: norm,
      size: file.size,
      readBytes: async (max = null) => {
        const end = max !== null ? Math.min(file.size, max) : file.size;
        return new Uint8Array(await file.slice(0, end).arrayBuffer());
      },
      readSlice: async (off, len) => new Uint8Array(await file.slice(off, off + len).arrayBuffer()),
    });
  }

  // Locate streaming companions (*.resS, *.resource)
  for (const vf of virtualFiles.values()) {
    const bn = baseName(vf.path).toLowerCase();
    if (bn.endsWith(".ress") || bn.endsWith(".resource")) {
      streams.set(bn, vf.readSlice);
    }
  }

  // Parse IL2CPP global-metadata.dat if present
  const metaFile = [...virtualFiles.values()].find((v) => baseName(v.path).toLowerCase() === "global-metadata.dat");
  if (metaFile) {
    onProgress("Parsing IL2CPP global-metadata.dat...");
    metadata = parseIl2CppMetadata(await metaFile.readBytes());
  }

  // Inspect candidate UnityFS bundles & SerializedFiles
  const serializedFiles = [];
  const candidates = [...virtualFiles.values()].filter((v) => {
    const bn = baseName(v.path).toLowerCase();
    return (
      bn === "data.unity3d" ||
      bn === "globalgamemanagers" ||
      bn === "globalgamemanagers.assets" ||
      bn === "unity default resources" ||
      bn.endsWith(".assets") ||
      bn.endsWith(".bundle") ||
      bn.endsWith(".unity3d") ||
      /^level\d+$/.test(bn)
    );
  });

  // Sort smaller metadata/level files first, cap huge data.unity3d gracefully
  candidates.sort((a, b) => a.size - b.size);
  for (let i = 0; i < candidates.length; i++) {
    const vf = candidates[i];
    const bn = baseName(vf.path);
    onProgress(`Scanning ${bn} (${i + 1}/${candidates.length})...`);
    try {
      const head = await vf.readBytes(64);
      if (isUnityFs(head)) {
        if (vf.size > 200_000_000) {
          bundles.push({
            path: vf.path,
            error: `Skipped (${Math.round(vf.size / (1024 * 1024))} MiB exceeds 200 MiB browser RAM safety limit); extract with: gr26p pc-breakdown <zip> --extract-portable <dir>`,
          });
          continue;
        }
        const raw = await vf.readBytes();
        const ufs = await openUnityFs(raw);
        bundles.push({
          path: vf.path,
          unityVersion: ufs.unityVersion,
          formatVersion: ufs.formatVersion,
          compressionModes: ufs.compressionModes,
          nodeCount: ufs.nodes.length,
        });
        // Register bundle-internal .resS/.resource streams
        for (const n of ufs.nodes) {
          const nbn = baseName(n.path).toLowerCase();
          if (nbn.endsWith(".ress") || nbn.endsWith(".resource")) {
            streams.set(nbn, async (off, len) => {
              const b = await ufs.readNode(n);
              return b.subarray(off, off + len);
            });
          }
        }
        // Parse serialized nodes inside the UnityFS bundle
        for (const n of ufs.nodes) {
          const nbn = baseName(n.path).toLowerCase();
          if (nbn.endsWith(".ress") || nbn.endsWith(".resource") || n.size > 160_000_000) continue;
          const bytes = await ufs.readNode(n);
          if (looksLikeSerializedFile(bytes)) {
            const sf = parseSerializedFile(bytes);
            serializedFiles.push({ name: `${bn}::${n.path}`, sf });
          }
        }
      } else if (vf.size <= 160_000_000) {
        const bytes = await vf.readBytes();
        if (looksLikeSerializedFile(bytes)) {
          serializedFiles.push({ name: vf.path, sf: parseSerializedFile(bytes) });
        }
      }
    } catch (e) {
      bundles.push({ path: vf.path, error: String(e.message || e) });
    }
  }

  // Build stream resolver helper for Mesh/Texture m_StreamData
  const resolveStream = async (streamData) => {
    if (!streamData || !streamData.path || !streamData.size) return null;
    const bn = baseName(streamData.path).toLowerCase();
    const reader = streams.get(bn);
    if (!reader) return null;
    return reader(Number(streamData.offset || 0), Number(streamData.size));
  };

  // Index assets across all SerializedFiles
  const meshes = [];
  const textures = [];
  const audioClips = [];
  const sceneNodes = [];
  const classSummary = {};
  let unityVersion = bundles.find((b) => b.unityVersion)?.unityVersion ||
    serializedFiles.find((s) => s.sf.unityVersion)?.sf.unityVersion || null;
  let hasTypeTrees = false;

  for (const { name: sfName, sf } of serializedFiles) {
    if (sf.enableTypeTree) {
      hasTypeTrees = true;
      for (const sn of buildSceneHierarchy(sf)) {
        sceneNodes.push({ ...sn, file: sfName });
      }
    }
    for (const [cls, cnt] of Object.entries(sf.classCounts)) {
      classSummary[cls] = (classSummary[cls] || 0) + cnt;
    }
    for (const obj of sf.objects) {
      if (obj.classID === 43) { // Mesh
        const label = tryReadObjectName(sf.readObjectSlice(obj), sf.littleEndian) || `Mesh_${obj.pathID}`;
        meshes.push({
          id: `${sfName}#${obj.pathID}`,
          pathId: obj.pathID.toString(),
          name: label,
          file: sfName,
          byteSize: obj.byteSize,
          hasTypeTree: Boolean(obj.typeTree),
          decode: async () => {
            if (!obj.typeTree) return null;
            const typed = sf.readTypedObject(obj);
            let streamBytes = null;
            if (typed?.m_StreamData?.path && typed.m_StreamData.size > 0) {
              streamBytes = await resolveStream(typed.m_StreamData);
            }
            return decodeMeshFromTyped(typed, () => streamBytes);
          },
        });
      } else if (obj.classID === 28) { // Texture2D
        const label = tryReadObjectName(sf.readObjectSlice(obj), sf.littleEndian) || `Tex_${obj.pathID}`;
        textures.push({
          id: `${sfName}#${obj.pathID}`,
          name: label,
          file: sfName,
          byteSize: obj.byteSize,
          hasTypeTree: Boolean(obj.typeTree),
          decode: async () => {
            if (!obj.typeTree) return null;
            const typed = sf.readTypedObject(obj);
            let streamBytes = null;
            if (typed?.m_StreamData?.path && typed.m_StreamData.size > 0) {
              streamBytes = await resolveStream(typed.m_StreamData);
            }
            return decodeTexture2DFromTyped(typed, () => streamBytes);
          },
        });
      } else if (obj.classID === 83) { // AudioClip
        const rawSlice = sf.readObjectSlice(obj);
        const label = tryReadObjectName(rawSlice, sf.littleEndian) || `Audio_${obj.pathID}`;
        audioClips.push({
          id: `${sfName}#${obj.pathID}`,
          name: label,
          file: sfName,
          byteSize: obj.byteSize,
          magic: sniffAudioMagic(rawSlice),
        });
      }
    }
  }

  onProgress("Ready.");
  return {
    fileName: file.name,
    sizeBytes: file.size,
    sourceKind,
    unityVersion,
    hasTypeTrees,
    bundles,
    serializedFileCount: serializedFiles.length,
    streamCount: streams.size,
    classSummary,
    meshes,
    textures,
    audioClips,
    sceneNodes,
    metadata,
  };
}
