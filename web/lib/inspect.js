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

const LEVEL_RE = /^level\d+$/;
const PORTABLE_CATS = ["metadata", "unity_assets", "streaming_data", "config_and_misc"];
const CATEGORY_PORTABILITY = {
  executable: "Requires Wine64 (x86_64) or Box64+Wine64 (ARM64) — cannot run natively in WebGL.",
  native_runtime: "Windows native runtime/plugins — requires Wine64/Box64 (or source rebuild for WebGL).",
  metadata: "Inspectable in browser & Python (IL2CPP global-metadata.dat / Mono Managed DLLs).",
  unity_assets: "Portable via Unity Port Lab (/unity/) — extract meshes (.obj), textures, and scene nodes.",
  streaming_data: "Portable raw audio/video/texture stream data (used by .assets/.resS decoders).",
  config_and_misc: "Readable Unity config/manifest files (boot.config, app.info, ScriptingAssemblies.json).",
};

export function classifyPcEntry(relPath) {
  const norm = relPath.replace(/\\/g, "/");
  const low = norm.toLowerCase();
  const slash = low.lastIndexOf("/");
  const bn = slash >= 0 ? low.slice(slash + 1) : low;

  if (low.includes("/streamingassets/") || low.startsWith("streamingassets/") || bn.endsWith(".ress") || bn.endsWith(".resource")) {
    return "streaming_data";
  }
  if (bn === "global-metadata.dat" || (low.includes("/managed/") && bn.endsWith(".dll"))) {
    return "metadata";
  }
  if (
    bn === "data.unity3d" ||
    bn === "globalgamemanagers" ||
    bn === "globalgamemanagers.assets" ||
    bn === "unity default resources" ||
    bn === "unity_builtin_extra" ||
    bn.endsWith(".assets") ||
    bn.endsWith(".bundle") ||
    bn.endsWith(".unity3d") ||
    LEVEL_RE.test(bn)
  ) {
    return "unity_assets";
  }
  if (bn.endsWith(".exe") && !bn.includes("unitycrashhandler")) return "executable";
  if (
    bn.endsWith(".dll") ||
    bn.includes("unitycrashhandler") ||
    low.includes("/monobleedingedge/") ||
    low.includes("/d3d12/") ||
    low.includes("/nvunityplugin")
  ) {
    return "native_runtime";
  }
  return "config_and_misc";
}

function parseBootConfigText(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const eq = s.indexOf("=");
    if (eq <= 0) continue;
    out[s.slice(0, eq).trim()] = s.slice(eq + 1).trim();
  }
  return out;
}

function parseAppInfoText(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return { company: lines[0] || "", product: lines[1] || "" };
}

export async function inspectPcZipBlob(blob) {
  const zip = await openZipBlob(blob);
  const files = zip.entries.filter((e) => !e.name.endsWith("/"));
  const exePref = GAME_JOLT_META.pc.executablePath.toLowerCase();
  let exeEntry = files.find((e) => e.name.replace(/\\/g, "/").toLowerCase() === exePref) || null;
  if (!exeEntry) {
    exeEntry = files.find(
      (e) =>
        e.name.toLowerCase().endsWith(".exe") &&
        !e.name.toLowerCase().includes("unitycrashhandler") &&
        !e.name.toLowerCase().includes("unins")
    ) || null;
  }
  const pe = exeEntry ? parsePeHeader(await zip.readEntryBytes(exeEntry, 4096)) : null;
  const hasGameAsm = files.some((e) => e.name.toLowerCase().endsWith("/gameassembly.dll") || e.name.toLowerCase() === "gameassembly.dll");
  const hasMono = files.some((e) => e.name.toLowerCase().endsWith("/managed/assembly-csharp.dll"));
  const verEntry = files.find((e) => {
    const low = e.name.replace(/\\/g, "/").toLowerCase();
    return low.endsWith("/globalgamemanagers") || low.endsWith("/data.unity3d") || low === "globalgamemanagers" || low === "data.unity3d";
  });
  const unityVersion = verEntry ? detectUnityVersion(await zip.readEntryBytes(verEntry, 65536)) : null;

  const categories = {};
  for (const [k, desc] of Object.entries(CATEGORY_PORTABILITY)) {
    categories[k] = { count: 0, bytes: 0, portability: desc, samples: [] };
  }
  let totalUncompressedBytes = 0;
  let bootConfig = null;
  let appInfo = null;
  let scriptingAssemblies = [];
  const streamingAssets = [];
  let metaInfo = null;
  const ranked = [];

  for (const e of files) {
    const norm = e.name.replace(/\\/g, "/");
    const low = norm.toLowerCase();
    const bn = low.slice(low.lastIndexOf("/") + 1);
    const cat = classifyPcEntry(norm);
    const sz = Number(e.uncompSize || 0);
    totalUncompressedBytes += sz;
    categories[cat].count += 1;
    categories[cat].bytes += sz;
    if (categories[cat].samples.length < 6) categories[cat].samples.push(norm);
    ranked.push({ path: norm, bytes: sz, category: cat });
    if ((low.includes("/streamingassets/") || low.startsWith("streamingassets/")) && streamingAssets.length < 40) {
      streamingAssets.push(norm);
    }

    if (sz > 0 && sz <= 2_000_000) {
      try {
        if (bn === "boot.config" && !bootConfig) {
          bootConfig = parseBootConfigText(new TextDecoder("utf-8", { fatal: false }).decode(await zip.readEntryBytes(e)));
        } else if (bn === "app.info" && !appInfo) {
          appInfo = parseAppInfoText(new TextDecoder("utf-8", { fatal: false }).decode(await zip.readEntryBytes(e)));
        } else if (bn === "scriptingassemblies.json" && scriptingAssemblies.length === 0) {
          const doc = JSON.parse(new TextDecoder("utf-8", { fatal: false }).decode(await zip.readEntryBytes(e)));
          if (doc && Array.isArray(doc.names)) scriptingAssemblies = doc.names.map(String);
        }
      } catch {
        // Ignore malformed optional metadata JSON/text entries.
      }
    }
    if (bn === "global-metadata.dat" && !metaInfo) {
      const head = await zip.readEntryBytes(e, 8);
      if (head.length >= 8) {
        const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
        const magic = dv.getUint32(0, true);
        metaInfo = {
          path: norm,
          sizeBytes: sz,
          magicHex: `0x${magic.toString(16).padStart(8, "0")}`,
          version: magic === 0xfab11baf ? dv.getUint32(4, true) : null,
          encrypted: magic !== 0xfab11baf,
        };
      }
    }
  }

  ranked.sort((a, b) => b.bytes - a.bytes);
  const largestFiles = ranked.slice(0, 12);
  const portableAssetBytes = PORTABLE_CATS.reduce((acc, c) => acc + categories[c].bytes, 0);
  const wineOnlyBinaryBytes = categories.executable.bytes + categories.native_runtime.bytes;

  return {
    sizeBytes: blob.size,
    totalUncompressedBytes,
    matchesPcV177Size: blob.size === GAME_JOLT_META.pc.filesizeBytes,
    executable: exeEntry ? exeEntry.name.replace(/\\/g, "/") : null,
    pe,
    backend: hasGameAsm ? "il2cpp" : hasMono ? "mono" : "unknown",
    unityVersion,
    entryCount: files.length,
    categories,
    largestFiles,
    bootConfig,
    appInfo,
    scriptingAssemblies,
    streamingAssets,
    metaInfo,
    portPlan: {
      chromebookRunnableViaWine: Boolean(exeEntry && pe && pe.machine === "x86_64"),
      portableAssetBytes,
      wineOnlyBinaryBytes,
      unityLabCompatible: categories.unity_assets.count > 0 || categories.metadata.count > 0,
    },
  };
}

export function buildPcLauncherScript(exeRel) {
  const safeExe = String(exeRel).replace(/([\\"$`])/g, "\\$1");
  return `#!/usr/bin/env bash
set -euo pipefail
# Turnkey Chromebook (Crostini) PC V.1.7.7 port script generated by GR26P Web Studio.
# Auto-finds granny-remake-2026-pc-v.1.77.zip, extracts it, installs Wine64 (or checks Box64 on ARM64),
# applies Crostini FPS MouseWarpOverride=force, registers a ChromeOS Linux App shortcut, and launches!
APP_DIR="\${GR26P_GAME_DIR:-\${HOME}/.local/share/gr26p-pc}"
EXE_PATH="\${APP_DIR}/game/${safeExe}"
WINEPREFIX="\${WINEPREFIX:-\${HOME}/.local/share/gr26p-wine}"
mkdir -p "\${APP_DIR}/game"

if [[ ! -f "\${EXE_PATH}" ]]; then
  ZIP_FILE="\${1:-}"
  if [[ -z "\${ZIP_FILE}" ]]; then
    for d in "." "\${HOME}/Downloads" "/mnt/chromeos/MyFiles/Downloads" "/mnt/chromeos/MyFiles"; do
      if [[ -f "\${d}/granny-remake-2026-pc-v.1.77.zip" ]]; then ZIP_FILE="\${d}/granny-remake-2026-pc-v.1.77.zip"; break; fi
    done
  fi
  if [[ -z "\${ZIP_FILE}" || ! -f "\${ZIP_FILE}" ]]; then
    echo "Download granny-remake-2026-pc-v.1.77.zip from https://gamejolt.com/games/grannyremake2026/1071536 first." >&2
    exit 1
  fi
  if ! command -v unzip >/dev/null 2>&1; then
    sudo apt-get update && sudo apt-get install -y unzip || true
  fi
  echo "Extracting \${ZIP_FILE} -> \${APP_DIR}/game ..."
  unzip -o -q "\${ZIP_FILE}" -d "\${APP_DIR}/game"
fi

ARCH="$(uname -m)"
if [[ "\${ARCH}" == "x86_64" ]] && ! command -v wine64 >/dev/null 2>&1 && ! command -v wine >/dev/null 2>&1; then
  sudo dpkg --add-architecture i386 || true
  sudo apt-get update && sudo apt-get install -y wine wine64 mesa-vulkan-drivers libgl1-mesa-dri xdotool || true
elif [[ "\${ARCH}" == "aarch64" ]] && ! command -v box64 >/dev/null 2>&1; then
  echo "ARM64 Chromebook detected: install Box64 + x86_64 Wine64 (e.g. via Pi-Apps or ptitSeb/box64) first." >&2
fi

WINE_BIN="$(command -v wine64 || command -v wine || true)"
if [[ -z "\${WINE_BIN}" ]]; then
  echo "ERROR: Wine64 is not installed yet." >&2
  exit 1
fi

if [[ "\${ARCH}" == "x86_64" ]]; then
  mkdir -p "\${WINEPREFIX}"
  WINEPREFIX="\${WINEPREFIX}" WINEARCH=win64 WINEDEBUG=-all "\${WINE_BIN}" reg add \\
    "HKCU\\\\Software\\\\Wine\\\\DirectInput" /v MouseWarpOverride /t REG_SZ /d force /f >/dev/null 2>&1 || true
  WINEPREFIX="\${WINEPREFIX}" WINEARCH=win64 WINEDEBUG=-all "\${WINE_BIN}" reg add \\
    "HKCU\\\\Software\\\\Wine\\\\Direct3D" /v csmt /t REG_DWORD /d 1 /f >/dev/null 2>&1 || true
fi

# Register in ChromeOS Linux Apps launcher menu
LAUNCHER="\${APP_DIR}/launch_gr26p_pc.sh"
cat > "\${LAUNCHER}" <<'EOFLAUNCH'
#!/usr/bin/env bash
set -euo pipefail
APP_DIR="\${GR26P_GAME_DIR:-\${HOME}/.local/share/gr26p-pc}"
EXE_PATH="\${APP_DIR}/game/${safeExe}"
export WINEPREFIX="\${WINEPREFIX:-\${HOME}/.local/share/gr26p-wine}"
export WINEARCH="\${WINEARCH:-win64}"
export WINEDEBUG="\${WINEDEBUG:--all}"
export STAGING_SHARED_MEMORY=1
[[ "\${GR26P_SOFTWARE_GL:-0}" == "1" ]] && export LIBGL_ALWAYS_SOFTWARE=1
VD=()
[[ "\${GR26P_VIRTUAL_DESKTOP:-0}" == "1" ]] && VD=(explorer "/desktop=GR26P,\${GR26P_WIDTH:-1280}x\${GR26P_HEIGHT:-720}")
WINE_BIN="$(command -v wine64 || command -v wine)"
ARGS=(-screen-fullscreen "\${GR26P_FULLSCREEN:-0}" -screen-width "\${GR26P_WIDTH:-1280}" -screen-height "\${GR26P_HEIGHT:-720}")
[[ "\${GR26P_FORCE_GLCORE:-0}" == "1" ]] && ARGS+=(-force-glcore) || ARGS+=(-force-d3d11)
cd "$(dirname "\${EXE_PATH}")"
if [[ "$(uname -m)" == "aarch64" ]] && command -v box64 >/dev/null 2>&1; then
  exec box64 "\${WINE_BIN}" "\${VD[@]}" "\${EXE_PATH}" "\${ARGS[@]}"
fi
exec "\${WINE_BIN}" "\${VD[@]}" "\${EXE_PATH}" "\${ARGS[@]}"
EOFLAUNCH
chmod +x "\${LAUNCHER}"
mkdir -p "\${HOME}/.local/share/applications"
cat > "\${HOME}/.local/share/applications/gr26p-pc.desktop" <<EOFDESK
[Desktop Entry]
Type=Application
Name=Granny Remake 2026 (PC on Chromebook)
Comment=Launch Granny Remake 2026 PC V.1.7.7 via Wine/Box64
Exec="\${LAUNCHER}"
Terminal=false
Categories=Game;ActionGame;
EOFDESK
command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "\${HOME}/.local/share/applications" || true
echo "Launcher installed to ChromeOS Linux Apps. Starting Granny Remake 2026 PC..."
exec "\${LAUNCHER}"
`;
}
