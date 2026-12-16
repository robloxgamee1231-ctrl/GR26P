"""Windows PC Unity build inspector & Chromebook (Crostini Wine / Box64) port generator.

Parses PE32/PE32+ headers purely in Python to verify architecture (x86 vs x86_64) and
detects Unity version and Mono vs IL2CPP backend from either a .zip archive or extracted folder.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import struct
from typing import Any, Optional
import zipfile

from gr26p.gamejolt_refs import PC_BUILD
from gr26p.unity_probe import parse_global_metadata, parse_unity_version_from_bytes

PE_MACHINES: dict[int, str] = {
    0x014C: "x86",
    0x8664: "x86_64",
    0xAA64: "arm64",
    0x01C4: "arm",
}


class PcPortError(ValueError):
    """Raised when a PC Unity archive/directory or PE header is invalid."""


@dataclass
class PeInfo:
    machine: str
    bits: int
    subsystem: int
    is_dll: bool


@dataclass
class PcInspection:
    source: str
    is_zip: bool
    size_bytes: int
    matches_known_pc_size: bool
    executable: Optional[str]
    pe: Optional[dict[str, Any]]
    data_dir: Optional[str]
    unity_version: Optional[str]
    unity_backend: str  # "il2cpp" | "mono" | "unknown" | "not_unity"
    il2cpp_metadata: Optional[dict[str, Any]]
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def parse_pe_header(data: bytes) -> PeInfo:
    """Parse minimal COFF/Optional header fields from a Windows PE32/PE32+ binary."""
    if len(data) < 64 or data[:2] != b"MZ":
        raise PcPortError("Missing MZ DOS header")
    (pe_off,) = struct.unpack_from("<I", data, 0x3C)
    if pe_off + 24 > len(data) or data[pe_off : pe_off + 4] != b"PE\x00\x00":
        raise PcPortError("Invalid PE signature")
    machine_raw, _num_sec, _ts, _sym_ptr, _num_sym, opt_sz, chars = struct.unpack_from(
        "<HHIIIHH", data, pe_off + 4
    )
    opt_off = pe_off + 24
    if opt_sz < 2 or opt_off + opt_sz > len(data):
        raise PcPortError("Truncated PE optional header")
    (magic,) = struct.unpack_from("<H", data, opt_off)
    if magic == 0x20B:
        bits = 64
    elif magic == 0x10B:
        bits = 32
    else:
        raise PcPortError(f"Unsupported PE optional magic: 0x{magic:04x}")
    subsystem = 0
    if opt_sz >= 70:
        (subsystem,) = struct.unpack_from("<H", data, opt_off + 68)
    is_dll = bool(chars & 0x2000)
    return PeInfo(
        machine=PE_MACHINES.get(machine_raw, f"unknown(0x{machine_raw:04x})"),
        bits=bits,
        subsystem=subsystem,
        is_dll=is_dll,
    )


def _select_exe(names: list[str]) -> Optional[str]:
    lower_map = {n.lower(): n for n in names}
    preferred = PC_BUILD["executable_path"].lower()
    if preferred in lower_map:
        return lower_map[preferred]
    candidates = [
        n
        for n in names
        if n.lower().endswith(".exe")
        and "unitycrashhandler" not in n.lower()
        and "unins" not in n.lower()
    ]
    if not candidates:
        return None
    candidates.sort(key=lambda n: (n.count("/"), len(n)))
    return candidates[0]


def inspect_pc_build(source: Path) -> PcInspection:
    """Inspect a Windows PC Unity build (.zip archive or extracted directory)."""
    if not source.exists():
        raise PcPortError(f"Path does not exist: {source}")

    notes: list[str] = []
    if source.is_file():
        if source.suffix.lower() != ".zip":
            raise PcPortError(f"Expected a .zip archive or extracted directory, got {source}")
        size_bytes = source.stat().st_size
        with zipfile.ZipFile(source, "r") as zf:
            names = [i.filename.replace("\\", "/") for i in zf.infolist() if not i.is_dir()]
            exe = _select_exe(names)
            pe_info = None
            if exe:
                with zf.open(exe) as fh:
                    pe_head = fh.read(4096)
                try:
                    pe_info = asdict(parse_pe_header(pe_head))
                except PcPortError as exc:
                    notes.append(f"Could not parse PE header for {exe}: {exc}")

            def _read_head(name: str, limit: int = 65536) -> bytes:
                with zf.open(name) as fh:
                    return fh.read(limit)

            def _read_all(name: str) -> bytes:
                return zf.read(name)

            return _build_inspection(
                str(source), True, size_bytes, names, exe, pe_info, _read_head, _read_all, notes
            )

    # Directory mode
    files = sorted(
        str(p.relative_to(source)).replace("\\", "/") for p in source.rglob("*") if p.is_file()
    )
    size_bytes = sum((source / f).stat().st_size for f in files)
    exe = _select_exe(files)
    pe_info = None
    if exe:
        with (source / exe).open("rb") as fh:
            pe_head = fh.read(4096)
        try:
            pe_info = asdict(parse_pe_header(pe_head))
        except PcPortError as exc:
            notes.append(f"Could not parse PE header for {exe}: {exc}")

    return _build_inspection(
        str(source),
        False,
        size_bytes,
        files,
        exe,
        pe_info,
        lambda n, limit=65536: (source / n).open("rb").read(limit),
        lambda n: (source / n).read_bytes(),
        notes,
    )


def _build_inspection(
    source_str: str,
    is_zip: bool,
    size_bytes: int,
    names: list[str],
    exe: Optional[str],
    pe_info: Optional[dict[str, Any]],
    read_head,
    read_all,
    notes: list[str],
) -> PcInspection:
    name_set_lower = {n.lower(): n for n in names}

    data_dir: Optional[str] = None
    if exe:
        p = PurePosixPath(exe)
        expected_data = str(p.parent / f"{p.stem}_Data").lstrip("./")
        prefix = expected_data.lower() + "/"
        if any(n.lower().startswith(prefix) for n in names):
            data_dir = expected_data
    if data_dir is None:
        for n in names:
            parts = PurePosixPath(n).parts
            for idx, part in enumerate(parts):
                if part.endswith("_Data"):
                    data_dir = "/".join(parts[: idx + 1])
                    break
            if data_dir:
                break

    has_unity_player = any(PurePosixPath(n).name.lower() == "unityplayer.dll" for n in names)
    has_game_assembly = any(PurePosixPath(n).name.lower() == "gameassembly.dll" for n in names)
    meta_entry = next(
        (n for n in names if n.lower().endswith("/il2cpp_data/metadata/global-metadata.dat")),
        None,
    )
    has_mono_asm = any(n.lower().endswith("/managed/assembly-csharp.dll") for n in names)

    unity_version: Optional[str] = None
    if data_dir:
        for marker in ("data.unity3d", "globalgamemanagers", "level0"):
            key = f"{data_dir}/{marker}".lower()
            real = name_set_lower.get(key)
            if real:
                unity_version = parse_unity_version_from_bytes(read_head(real, 65536))
                if unity_version:
                    break

    il2cpp_meta = None
    if meta_entry:
        il2cpp_meta = asdict(parse_global_metadata(read_all(meta_entry)))

    saw_unity = bool(data_dir or has_unity_player or has_game_assembly or meta_entry or has_mono_asm)
    if not saw_unity:
        backend = "not_unity"
    elif has_game_assembly or meta_entry:
        backend = "il2cpp"
    elif has_mono_asm:
        backend = "mono"
    else:
        backend = "unknown"

    matches_size = is_zip and size_bytes == int(PC_BUILD["filesize_bytes"])
    if is_zip and not matches_size:
        notes.append(
            f"Archive size ({size_bytes} B) differs from Game Jolt PC V.1.7.7 "
            f"({PC_BUILD['filesize_bytes']} B); confirm build version."
        )
    if pe_info and pe_info["machine"] == "x86_64":
        notes.append("x86_64 Windows Unity build: runs via Wine64 on x86_64 Chromebooks or Box64+Wine64 on ARM64 Chromebooks.")
    elif pe_info and pe_info["machine"] == "x86":
        notes.append("32-bit x86 Windows build: requires multilib wine32 (x86_64) or Box86+Wine (ARM).")
    if backend == "il2cpp" and il2cpp_meta and il2cpp_meta.get("likely_encrypted"):
        notes.append("global-metadata.dat appears encrypted or non-standard.")

    return PcInspection(
        source=source_str,
        is_zip=is_zip,
        size_bytes=size_bytes,
        matches_known_pc_size=matches_size,
        executable=exe,
        pe=pe_info,
        data_dir=data_dir,
        unity_version=unity_version,
        unity_backend=backend,
        il2cpp_metadata=il2cpp_meta,
        notes=notes,
    )


def _render_setup_script() -> str:
    return """#!/usr/bin/env bash
set -euo pipefail

# Installs Wine (x86_64) or checks Box64+Wine (aarch64) inside Chromebook Linux (Crostini),
# initializes a 64-bit WINEPREFIX, and applies Crostini FPS mouse-look + graphics tweaks.
ARCH="$(uname -m)"
WINEPREFIX="${WINEPREFIX:-${HOME}/.local/share/gr26p-wine}"
echo "Detected Chromebook Linux architecture: ${ARCH}"

if [[ "${ARCH}" == "x86_64" ]]; then
  if command -v apt-get >/dev/null 2>&1; then
    echo "Installing Wine64 and Vulkan/GL helpers via apt..."
    sudo dpkg --add-architecture i386 || true
    sudo apt-get update
    sudo apt-get install -y wine wine64 mesa-vulkan-drivers libgl1-mesa-dri xdotool || true
    if [[ "${GR26P_INSTALL_DXVK:-0}" == "1" ]]; then
      sudo apt-get install -y dxvk winetricks || true
    fi
  else
    echo "Install wine64 + mesa-vulkan-drivers with your distro package manager."
  fi
elif [[ "${ARCH}" == "aarch64" ]]; then
  echo "ARM64 Chromebook detected."
  if ! command -v box64 >/dev/null 2>&1; then
    echo "Install Box64 + Wine64 (e.g., via Pi-Apps or ptitSeb/box64 from GitHub) to run x86_64 Windows builds."
  else
    echo "box64 found: $(command -v box64)"
  fi
  if ! command -v wine64 >/dev/null 2>&1 && ! command -v wine >/dev/null 2>&1; then
    echo "Wine64 is not installed yet; install x86_64 Wine64 alongside Box64."
  fi
else
  echo "Unsupported architecture ${ARCH}; consider the Mobile APK V.1.8.53 port path instead."
  exit 1
fi

WINE_BIN="$(command -v wine64 || command -v wine || true)"
if [[ -n "${WINE_BIN}" && "${ARCH}" == "x86_64" ]]; then
  echo "Configuring 64-bit WINEPREFIX at ${WINEPREFIX} (FPS MouseWarpOverride=force for Crostini)..."
  mkdir -p "${WINEPREFIX}"
  WINEPREFIX="${WINEPREFIX}" WINEARCH=win64 WINEDEBUG=-all "${WINE_BIN}" reg add \
    "HKCU\\Software\\Wine\\DirectInput" /v MouseWarpOverride /t REG_SZ /d force /f >/dev/null 2>&1 || true
  WINEPREFIX="${WINEPREFIX}" WINEARCH=win64 WINEDEBUG=-all "${WINE_BIN}" reg add \
    "HKCU\\Software\\Wine\\Direct3D" /v csmt /t REG_DWORD /d 1 /f >/dev/null 2>&1 || true
fi
"""


def _render_launch_script(exe_rel: str, width: int, height: int) -> str:
    safe_exe = exe_rel.replace("\\", "\\\\").replace('"', '\\"').replace("$", "\\$").replace("`", "\\`")
    return f"""#!/usr/bin/env bash
set -euo pipefail

# Launches Granny Remake 2026 PC V.1.7.7 inside Chromebook Crostini Linux via Wine/Box64.
# Native PC Granny controls (WASD, Mouse look, E, Space, F, C, R, LMB, Esc) work directly.

BUNDLE_DIR="$(cd "$(dirname "${{BASH_SOURCE[0]}}")" && pwd)"
GAME_DIR="${{GR26P_GAME_DIR:-${{BUNDLE_DIR}}/game}}"
EXE_PATH="${{GAME_DIR}}/{safe_exe}"

if [[ ! -f "${{EXE_PATH}}" ]]; then
  echo "ERROR: Executable not found at ${{EXE_PATH}}" >&2
  echo "Extract granny-remake-2026-pc-v.1.77.zip into ${{GAME_DIR}} (or set GR26P_GAME_DIR)." >&2
  exit 1
fi

export WINEPREFIX="${{WINEPREFIX:-${{HOME}}/.local/share/gr26p-wine}}"
export WINEARCH="${{WINEARCH:-win64}}"
export WINEDEBUG="${{WINEDEBUG:--all}}"
export STAGING_SHARED_MEMORY=1

# Crostini graphics fallback: set GR26P_SOFTWARE_GL=1 if VirGL shows black textures or crashes.
if [[ "${{GR26P_SOFTWARE_GL:-0}}" == "1" ]]; then
  export LIBGL_ALWAYS_SOFTWARE=1
fi

# Optional Wine virtual desktop helps if Crostini Sommelier loses cursor capture on fullscreen toggle.
VIRTUAL_DESKTOP=()
if [[ "${{GR26P_VIRTUAL_DESKTOP:-0}}" == "1" ]]; then
  VIRTUAL_DESKTOP=(explorer "/desktop=GR26P,${{GR26P_WIDTH:-{width}}}x${{GR26P_HEIGHT:-{height}}}")
fi

WINE_BIN="$(command -v wine64 || command -v wine || true)"
if [[ -z "${{WINE_BIN}}" ]]; then
  echo "ERROR: wine64/wine not found. Run ./setup_chromebook_wine.sh first." >&2
  exit 1
fi

UNITY_ARGS=(
  -screen-fullscreen "${{GR26P_FULLSCREEN:-0}}"
  -screen-width "${{GR26P_WIDTH:-{width}}}"
  -screen-height "${{GR26P_HEIGHT:-{height}}}"
)
if [[ "${{GR26P_FORCE_GLCORE:-0}}" == "1" ]]; then
  UNITY_ARGS+=(-force-glcore)
else
  UNITY_ARGS+=(-force-d3d11)
fi

cd "$(dirname "${{EXE_PATH}}")"
if [[ "$(uname -m)" == "aarch64" ]] && command -v box64 >/dev/null 2>&1; then
  exec box64 "${{WINE_BIN}}" "${{VIRTUAL_DESKTOP[@]}}" "${{EXE_PATH}}" "${{UNITY_ARGS[@]}}"
else
  exec "${{WINE_BIN}}" "${{VIRTUAL_DESKTOP[@]}}" "${{EXE_PATH}}" "${{UNITY_ARGS[@]}}"
fi
"""


def _render_desktop_entry(out_dir: Path) -> str:
    launcher = str((out_dir / "launch_gr26p_pc.sh").resolve()).replace('"', '\\"')
    return f"""[Desktop Entry]
Type=Application
Name=Granny Remake 2026 (PC on Chromebook)
Comment=Launch Granny Remake 2026 PC V.1.7.7 via Wine/Box64 in Crostini
Exec="{launcher}"
Terminal=false
Categories=Game;ActionGame;
"""


def generate_pc_port_bundle(
    out_dir: Path,
    *,
    pc_source: Optional[Path] = None,
    extract_zip: bool = False,
    width: int = 1280,
    height: int = 720,
) -> dict[str, Any]:
    """Create Chromebook Wine/Box64 launcher bundle for Granny Remake 2026 PC V.1.7.7."""
    out_dir.mkdir(parents=True, exist_ok=True)
    exe_rel = str(PC_BUILD["executable_path"])
    inspection: Optional[PcInspection] = None

    if pc_source is not None:
        inspection = inspect_pc_build(pc_source)
        if inspection.executable:
            exe_rel = inspection.executable
        if extract_zip and inspection.is_zip:
            game_dir = out_dir / "game"
            game_dir.mkdir(parents=True, exist_ok=True)
            with zipfile.ZipFile(pc_source, "r") as zf:
                root_resolved = game_dir.resolve()
                for info in zf.infolist():
                    target = (game_dir / info.filename).resolve()
                    if not target.is_relative_to(root_resolved):
                        raise PcPortError(f"Unsafe zip member path rejected: {info.filename}")
                zf.extractall(game_dir)

    setup_path = out_dir / "setup_chromebook_wine.sh"
    launch_path = out_dir / "launch_gr26p_pc.sh"
    desktop_path = out_dir / "gr26p-pc.desktop"

    setup_path.write_text(_render_setup_script(), encoding="utf-8")
    launch_path.write_text(_render_launch_script(exe_rel, width, height), encoding="utf-8")
    desktop_path.write_text(_render_desktop_entry(out_dir), encoding="utf-8")

    for p in (setup_path, launch_path):
        mode = p.stat().st_mode
        p.chmod(mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)

    return {
        "out_dir": str(out_dir),
        "executable_rel": exe_rel,
        "files": [str(setup_path), str(launch_path), str(desktop_path)],
        "extracted": bool(extract_zip and inspection and inspection.is_zip),
        "inspection": inspection.to_dict() if inspection else None,
    }


PORTABLE_CATEGORIES = ("metadata", "unity_assets", "streaming_data", "config_and_misc")

CATEGORY_PORTABILITY: dict[str, str] = {
    "executable": "Requires Wine64 (x86_64) or Box64+Wine64 (ARM64) — cannot run natively in WebGL.",
    "native_runtime": "Windows native runtime/plugins — requires Wine64/Box64 (or source rebuild for WebGL).",
    "metadata": "Inspectable in browser & Python (IL2CPP global-metadata.dat / Mono Managed DLLs).",
    "unity_assets": "Portable via Unity Port Lab (/unity/) — extract meshes (.obj), textures, and scene nodes.",
    "streaming_data": "Portable raw audio/video/texture stream data (used by .assets/.resS decoders).",
    "config_and_misc": "Readable Unity config/manifest files (boot.config, app.info, ScriptingAssemblies.json).",
}

_LEVEL_RE = re.compile(r"^level\d+$")


def classify_pc_entry(rel_path: str) -> str:
    """Classify a single file path from a Windows Unity PC build into a porting bucket."""
    norm = rel_path.replace("\\", "/")
    low = norm.lower()
    bn = PurePosixPath(low).name

    if "/streamingassets/" in f"/{low}" or bn.endswith(".ress") or bn.endswith(".resource"):
        return "streaming_data"
    if bn == "global-metadata.dat" or ("/managed/" in f"/{low}" and bn.endswith(".dll")):
        return "metadata"
    if (
        bn == "data.unity3d"
        or bn in ("globalgamemanagers", "globalgamemanagers.assets", "unity default resources", "unity_builtin_extra")
        or bn.endswith((".assets", ".bundle", ".unity3d"))
        or bool(_LEVEL_RE.match(bn))
    ):
        return "unity_assets"
    if bn.endswith(".exe") and "unitycrashhandler" not in bn:
        return "executable"
    if (
        bn.endswith(".dll")
        or "unitycrashhandler" in bn
        or "/monobleedingedge/" in f"/{low}"
        or "/d3d12/" in f"/{low}"
        or "/nvunityplugin" in low
    ):
        return "native_runtime"
    return "config_and_misc"


def parse_boot_config(raw: bytes) -> dict[str, str]:
    """Parse Unity *_Data/boot.config key=value lines."""
    out: dict[str, str] = {}
    for line in raw.decode("utf-8", errors="replace").splitlines():
        s = line.strip()
        if not s or s.startswith("#") or "=" not in s:
            continue
        k, v = s.split("=", 1)
        out[k.strip()] = v.strip()
    return out


def parse_app_info(raw: bytes) -> dict[str, str]:
    """Parse Unity *_Data/app.info (line 1 company, line 2 product)."""
    lines = [ln.strip() for ln in raw.decode("utf-8", errors="replace").splitlines() if ln.strip()]
    return {
        "company": lines[0] if len(lines) >= 1 else "",
        "product": lines[1] if len(lines) >= 2 else "",
    }


def breakdown_pc_build(source: Path, *, max_largest: int = 12, max_samples: int = 6) -> dict[str, Any]:
    """Break down every file in a Windows Unity PC build (.zip or folder) by porting category."""
    inspection = inspect_pc_build(source)
    is_zip = source.is_file()
    entries: list[tuple[str, int]] = []
    boot_config: dict[str, str] = {}
    app_info: dict[str, str] = {}
    scripting_assemblies: list[str] = []
    streaming_assets: list[str] = []

    def _inspect_small_configs(reader) -> None:
        nonlocal boot_config, app_info, scripting_assemblies
        for path, size in entries:
            low = path.lower()
            bn = PurePosixPath(low).name
            if size > 2_000_000:
                continue
            try:
                if bn == "boot.config" and not boot_config:
                    boot_config = parse_boot_config(reader(path))
                elif bn == "app.info" and not app_info:
                    app_info = parse_app_info(reader(path))
                elif bn == "scriptingassemblies.json" and not scripting_assemblies:
                    doc = json.loads(reader(path).decode("utf-8", errors="replace"))
                    if isinstance(doc, dict) and isinstance(doc.get("names"), list):
                        scripting_assemblies = [str(x) for x in doc["names"]]
            except (KeyError, OSError, json.JSONDecodeError, zipfile.BadZipFile):
                continue

    if is_zip:
        with zipfile.ZipFile(source, "r") as zf:
            info_map = {i.filename.replace("\\", "/"): i for i in zf.infolist() if not i.is_dir()}
            entries = [(name, int(info.file_size)) for name, info in info_map.items()]
            _inspect_small_configs(lambda p: zf.read(info_map[p]))
    else:
        for p in sorted(source.rglob("*")):
            if p.is_file():
                entries.append((p.relative_to(source).as_posix(), int(p.stat().st_size)))
        _inspect_small_configs(lambda p: (source / p).read_bytes())

    categories: dict[str, dict[str, Any]] = {
        k: {"count": 0, "bytes": 0, "portability": v, "samples": []}
        for k, v in CATEGORY_PORTABILITY.items()
    }
    total_bytes = 0
    for path, size in entries:
        cat = classify_pc_entry(path)
        bucket = categories[cat]
        bucket["count"] += 1
        bucket["bytes"] += size
        total_bytes += size
        if len(bucket["samples"]) < max_samples:
            bucket["samples"].append(path)
        if "/streamingassets/" in f"/{path.lower()}" and len(streaming_assets) < 40:
            streaming_assets.append(path)

    largest = [
        {"path": path, "bytes": size, "category": classify_pc_entry(path)}
        for path, size in sorted(entries, key=lambda kv: kv[1], reverse=True)[:max_largest]
    ]

    portable_bytes = sum(categories[c]["bytes"] for c in PORTABLE_CATEGORIES)
    wine_only_bytes = categories["executable"]["bytes"] + categories["native_runtime"]["bytes"]
    port_plan = {
        "chromebook_runnable_via_wine": bool(inspection.executable and inspection.pe and inspection.pe.get("machine") == "x86_64"),
        "portable_asset_bytes": portable_bytes,
        "wine_only_binary_bytes": wine_only_bytes,
        "unity_lab_compatible": categories["unity_assets"]["count"] > 0 or categories["metadata"]["count"] > 0,
        "actions": [
            "Play full game on Chromebook Linux (Crostini): run scripts/port_on_chromebook.sh or browser-generated port_gr26p_pc_v177.sh (Wine64 x86_64 / Box64+Wine64 ARM64).",
            "Extract portable Unity assets & metadata only (no .exe/.dll): gr26p pc-breakdown <zip> --extract-portable <out_dir>.",
            "Inspect meshes (.obj), textures, AudioClip names, scene nodes, and IL2CPP strings in browser: open /unity/.",
        ],
    }

    return {
        "inspection": inspection.to_dict(),
        "total_entries": len(entries),
        "total_uncompressed_bytes": total_bytes,
        "categories": categories,
        "largest_files": largest,
        "boot_config": boot_config,
        "app_info": app_info,
        "scripting_assemblies": scripting_assemblies,
        "streaming_assets": streaming_assets,
        "port_plan": port_plan,
    }


def extract_portable_assets(source: Path, out_dir: Path) -> dict[str, Any]:
    """Safely extract only browser-inspectable/portable Unity data (skips Windows .exe/.dll binaries)."""
    if not source.exists():
        raise PcPortError(f"Path does not exist: {source}")
    out_dir.mkdir(parents=True, exist_ok=True)
    root_resolved = out_dir.resolve()
    extracted: list[str] = []
    skipped = 0
    total_bytes = 0

    if source.is_file():
        if source.suffix.lower() != ".zip":
            raise PcPortError(f"Expected a .zip archive or extracted directory, got {source}")
        with zipfile.ZipFile(source, "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                norm = info.filename.replace("\\", "/")
                if classify_pc_entry(norm) not in PORTABLE_CATEGORIES:
                    skipped += 1
                    continue
                target = (out_dir / norm).resolve()
                if not target.is_relative_to(root_resolved):
                    raise PcPortError(f"Unsafe zip member path rejected: {info.filename}")
                target.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info, "r") as src_f, target.open("wb") as dst_f:
                    shutil.copyfileobj(src_f, dst_f)
                extracted.append(norm)
                total_bytes += int(info.file_size)
    else:
        for p in sorted(source.rglob("*")):
            if not p.is_file():
                continue
            rel = p.relative_to(source).as_posix()
            if classify_pc_entry(rel) not in PORTABLE_CATEGORIES:
                skipped += 1
                continue
            target = (out_dir / rel).resolve()
            if not target.is_relative_to(root_resolved):
                raise PcPortError(f"Unsafe relative path rejected: {rel}")
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, target)
            extracted.append(rel)
            total_bytes += int(p.stat().st_size)

    return {
        "out_dir": str(out_dir),
        "extracted_count": len(extracted),
        "extracted_bytes": total_bytes,
        "skipped_windows_binaries": skipped,
        "sample_files": extracted[:25],
    }
