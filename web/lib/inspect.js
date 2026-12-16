// Pure-JS APK and Windows PC Unity build inspector (zero uploads, Blob.slice streaming).

import { parseAxml, summarizeManifest } from "./axml.js";
import { GAME_JOLT_META } from "./presets.js";
import { openZipBlob } from "./zip.js";

const UNITY_VERSION_RE = /(20\d{2}\.\d+\.\d+[abfp]\d+|6000\.\d+\.\d+[abfp]\d+)/;
const NATIVE_LIB_RE = /^lib\/([^/]+)\/([^/]+\.so)$/;
const DEX_RE = /^classes(\d*)\.dex$/;

function detectUnityVersion(bytes) {
  const ascii = new TextDecoder("ascii", { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
  const m = ascii.match(UNITY_VERSION_RE);
  return m ? m[1] : null;
}

function parsePeHeader(bytes) {
  if (bytes.length < 64 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const peOff = dv.getUint32(0x3c, true);
  if (peOff + 24 > bytes.length || dv.getUint32(peOff, true) !== 0x00004550) return null;
  const machine = dv.getUint16(peOff + 4, true);
  const optMagic = peOff + 26 <= bytes.length ? dv.getUint16(peOff + 24, true) : 0;
  const map = { 0x014c: "x86", 0x8664: "x86_64", 0xaa64: "arm64" };
  return {
    machine: map[machine] || `0x${machine.toString(16)}`,
    bits: optMagic === 0x20b ? 64 : optMagic === 0x10b ? 32 : 0,
  };
}

export async function inspectApkBlob(blob) {
  const zip = await openZipBlob(blob);
  let manifest = null;
  let manifestError = null;
  const manifestEntry = zip.byName.get("AndroidManifest.xml");
  if (manifestEntry) {
    try {
      const mBytes = await zip.readEntryBytes(manifestEntry);
      manifest = summarizeManifest(parseAxml(mBytes));
    } catch (e) {
      manifestError = String(e.message || e);
    }
  } else {
    manifestError = "AndroidManifest.xml not found";
  }

  const abis = {};
  const dexFiles = [];
  let servicesCount = 0;
  let hasIl2cpp = false;
  let hasMono = false;
  let unityVersion = null;
  let bridgePresent = false;
  let alignmentIssues = 0;

  if (manifest && manifest.providers.some((p) => p.name === "com.gr26p.inputbridge.Gr26pInitProvider")) {
    bridgePresent = true;
  }

  for (const e of zip.entries) {
    if (e.name.startsWith("META-INF/services/") && !e.name.endsWith("/")) servicesCount++;
    if (DEX_RE.test(e.name)) dexFiles.push(e.name);
    const lm = e.name.match(NATIVE_LIB_RE);
    if (lm) {
      abis[lm[1]] = (abis[lm[1]] || 0) + 1;
      if (lm[2] === "libil2cpp.so") hasIl2cpp = true;
      if (lm[2].startsWith("libmono")) hasMono = true;
      if (e.method === 0) {
        const off = await zip.getDataOffset(e);
        if (off % 4096 !== 0) alignmentIssues++;
      }
    }
    if (e.name === "resources.arsc") {
      if (e.method !== 0) alignmentIssues++;
      else if ((await zip.getDataOffset(e)) % 4 !== 0) alignmentIssues++;
    }
    if (e.name === "assets/bin/Data/Managed/Metadata/global-metadata.dat") hasIl2cpp = true;
    if (e.name === "assets/bin/Data/Managed/Assembly-CSharp.dll") hasMono = true;
    if (!unityVersion && (e.name === "assets/bin/Data/data.unity3d" || e.name === "assets/bin/Data/globalgamemanagers" || e.name === "assets/bin/Data/level0")) {
      unityVersion = detectUnityVersion(await zip.readEntryBytes(e, 65536));
    }
  }

  let metaInfo = null;
  const metaEntry = zip.byName.get("assets/bin/Data/Managed/Metadata/global-metadata.dat");
  if (metaEntry) {
    const head = await zip.readEntryBytes(metaEntry, 8);
    if (head.length >= 8) {
      const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
      const magic = dv.getUint32(0, true);
      metaInfo = {
        magicHex: `0x${magic.toString(16).padStart(8, "0")}`,
        version: magic === 0xfab11baf ? dv.getUint32(4, true) : null,
        encrypted: magic !== 0xfab11baf,
      };
    }
  }

  const backend = hasIl2cpp ? "il2cpp" : hasMono ? "mono" : "unknown";
  return {
    sizeBytes: blob.size,
    matchesMobileV1853Size: blob.size === GAME_JOLT_META.mobile.filesizeBytes,
    entryCount: zip.entries.length,
    manifest,
    manifestError,
    abis,
    hasX86_64: Boolean(abis.x86_64),
    dexCount: dexFiles.length,
    servicesCount,
    unityVersion,
    backend,
    metaInfo,
    bridgePresent,
    alignmentIssues,
  };
}

export async function inspectPcZipBlob(blob) {
  const zip = await openZipBlob(blob);
  const exePref = GAME_JOLT_META.pc.executablePath.toLowerCase();
  let exeEntry = zip.entries.find((e) => e.name.replace(/\\/g, "/").toLowerCase() === exePref) || null;
  if (!exeEntry) {
    exeEntry = zip.entries.find(
      (e) =>
        e.name.toLowerCase().endsWith(".exe") &&
        !e.name.toLowerCase().includes("unitycrashhandler") &&
        !e.name.toLowerCase().includes("unins")
    ) || null;
  }
  const pe = exeEntry ? parsePeHeader(await zip.readEntryBytes(exeEntry, 4096)) : null;
  const hasGameAsm = zip.entries.some((e) => e.name.toLowerCase().endsWith("/gameassembly.dll"));
  const hasMono = zip.entries.some((e) => e.name.toLowerCase().endsWith("/managed/assembly-csharp.dll"));
  const verEntry = zip.entries.find((e) => {
    const low = e.name.toLowerCase();
    return low.endsWith("/globalgamemanagers") || low.endsWith("/data.unity3d");
  });
  const unityVersion = verEntry ? detectUnityVersion(await zip.readEntryBytes(verEntry, 65536)) : null;
  return {
    sizeBytes: blob.size,
    matchesPcV177Size: blob.size === GAME_JOLT_META.pc.filesizeBytes,
    executable: exeEntry ? exeEntry.name.replace(/\\/g, "/") : null,
    pe,
    backend: hasGameAsm ? "il2cpp" : hasMono ? "mono" : "unknown",
    unityVersion,
    entryCount: zip.entries.length,
  };
}

export function buildPcLauncherScript(exeRel) {
  const safeExe = String(exeRel).replace(/([\\"$`])/g, "\\$1");
  return `#!/usr/bin/env bash
set -euo pipefail
# Generated by GR26P Web Studio for Granny Remake 2026 PC V.1.7.7 on Chromebook (Crostini)
GAME_DIR="\${GR26P_GAME_DIR:-$(pwd)}"
EXE_PATH="\${GAME_DIR}/${safeExe}"
if [[ ! -f "\${EXE_PATH}" ]]; then
  echo "Extract granny-remake-2026-pc-v.1.77.zip into \${GAME_DIR} first." >&2
  exit 1
fi
export WINEPREFIX="\${WINEPREFIX:-\${HOME}/.local/share/gr26p-wine}"
export WINEDEBUG="\${WINEDEBUG:--all}"
[[ "\${GR26P_SOFTWARE_GL:-0}" == "1" ]] && export LIBGL_ALWAYS_SOFTWARE=1
WINE_BIN="$(command -v wine64 || command -v wine || true)"
if [[ -z "\${WINE_BIN}" ]]; then
  echo "Install Wine first (x86_64): sudo dpkg --add-architecture i386 && sudo apt-get update && sudo apt-get install -y wine wine64 mesa-vulkan-drivers libgl1-mesa-dri" >&2
  exit 1
fi
ARGS=(-screen-fullscreen "\${GR26P_FULLSCREEN:-0}" -screen-width "\${GR26P_WIDTH:-1280}" -screen-height "\${GR26P_HEIGHT:-720}")
[[ "\${GR26P_FORCE_GLCORE:-0}" == "1" ]] && ARGS+=(-force-glcore) || ARGS+=(-force-d3d11)
cd "$(dirname "\${EXE_PATH}")"
if [[ "$(uname -m)" == "aarch64" ]] && command -v box64 >/dev/null 2>&1; then
  exec box64 "\${WINE_BIN}" "\${EXE_PATH}" "\${ARGS[@]}"
fi
exec "\${WINE_BIN}" "\${EXE_PATH}" "\${ARGS[@]}"
`;
}
