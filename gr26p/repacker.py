"""APK repacker: Chromebook AXML patching, split merging, bridge DEX injection, page-aligned ZIP writer, and apksigner wrapper."""

from __future__ import annotations

from dataclasses import dataclass, field
import json
from pathlib import Path
import re
import shutil
import struct
import subprocess
from typing import Optional
import zipfile
import zlib

from gr26p.axml import apply_chromebook_patches, encode_axml, parse_axml
from gr26p.inspector import _is_v1_sig_entry
from gr26p.keymap import load_keymap

DEX_RE = re.compile(r"^classes(\d*)\.dex$")
# Entries that Android/Unity expect to remain uncompressed inside APKs for mmap loading & fast startup.
ALWAYS_STORE_SUFFIXES = (".arsc", ".so")
UNITY_DATA_STORE_PREFIXES = ("assets/bin/Data/",)


@dataclass
class PatchOptions:
    output_apk: Path
    split_apks: list[Path] = field(default_factory=list)
    bridge_dex: Optional[Path] = None
    keymap_path: Optional[Path] = None
    orientation: str = "sensorLandscape"
    so_align: int = 16384
    strip_split_attrs: bool = True
    relax_features: bool = True
    enable_resizeable: bool = True
    mark_as_game: bool = True
    patch_config_changes: bool = True
    force_extract_native_libs: Optional[bool] = None
    package_suffix: Optional[str] = None
    package_name: Optional[str] = None
    sign: bool = False
    keystore: Optional[Path] = None
    keystore_pass: str = "android"
    key_alias: str = "androiddebugkey"
    key_pass: str = "android"
    dry_run: bool = False


@dataclass
class PatchResult:
    output_apk: Optional[str]
    manifest_changes: list[str]
    injected_dex_entry: Optional[str]
    injected_keymap_entry: Optional[str]
    merged_split_entries: int
    dropped_signature_entries: list[str]
    preserved_service_entries: list[str]
    warnings: list[str]
    signed: bool
    signing_note: str


class _AlignedZipWriter:
    """Deterministic APK ZIP writer guaranteeing exact alignment of stored entries.

    Supports files up to 4 GiB (standard APK format without ZIP64).
    """

    def __init__(self, path: Path, *, so_align: int = 16384) -> None:
        self._path = path
        self._so_align = so_align
        self._fh = path.open("wb")
        self._cd_entries: list[bytes] = []
        self._offset = 0
        self._count = 0

    def __enter__(self) -> _AlignedZipWriter:
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        if exc_type is None:
            self.finish()
        else:
            self._fh.close()

    def _alignment_for(self, name: str, stored: bool) -> int:
        if not stored:
            return 1
        if name.startswith("lib/") and name.endswith(".so"):
            return self._so_align
        return 4

    def add_bytes(self, name: str, data: bytes, *, store: bool) -> None:
        fname = name.encode("utf-8")
        crc = zlib.crc32(data) & 0xFFFFFFFF
        uncomp_size = len(data)
        if store:
            method = zipfile.ZIP_STORED
            payload = data
        else:
            comp_obj = zlib.compressobj(level=6, method=zlib.DEFLATED, wbits=-15)
            payload = comp_obj.compress(data) + comp_obj.flush()
            if len(payload) >= uncomp_size:
                method = zipfile.ZIP_STORED
                payload = data
            else:
                method = zipfile.ZIP_DEFLATED
        comp_size = len(payload)

        align = self._alignment_for(name, method == zipfile.ZIP_STORED)
        local_offset = self._offset
        extra = b""
        if align > 1:
            base = local_offset + 30 + len(fname)
            pad = (align - (base % align)) % align
            if pad:
                extra = b"\x00" * pad

        # Fixed DOS timestamp (1980-01-01 00:00:00) for reproducible output.
        mod_time = 0
        mod_date = 0x0021
        flags = 0x0800  # UTF-8 filename flag
        ver_needed = 20

        local_hdr = struct.pack(
            "<IHHHHHIIIHH",
            0x04034B50,
            ver_needed,
            flags,
            method,
            mod_time,
            mod_date,
            crc,
            comp_size,
            uncomp_size,
            len(fname),
            len(extra),
        )
        self._fh.write(local_hdr)
        self._fh.write(fname)
        self._fh.write(extra)
        self._fh.write(payload)
        self._offset += len(local_hdr) + len(fname) + len(extra) + len(payload)

        cd_hdr = struct.pack(
            "<IHHHHHHIIIHHHHHII",
            0x02014B50,
            (3 << 8) | 20,  # Unix / PKZIP 2.0
            ver_needed,
            flags,
            method,
            mod_time,
            mod_date,
            crc,
            comp_size,
            uncomp_size,
            len(fname),
            0,  # extra length in central dir
            0,  # comment length
            0,  # disk start
            0,  # internal attrs
            0,  # external attrs
            local_offset,
        )
        self._cd_entries.append(cd_hdr + fname)
        self._count += 1

    def finish(self) -> None:
        cd_offset = self._offset
        cd_blob = b"".join(self._cd_entries)
        self._fh.write(cd_blob)
        eocd = struct.pack(
            "<IHHHHIIH",
            0x06054B50,
            0,
            0,
            self._count,
            self._count,
            len(cd_blob),
            cd_offset,
            0,
        )
        self._fh.write(eocd)
        self._fh.close()


def _should_store_entry(name: str, orig_compress_type: int) -> bool:
    if name == "resources.arsc" or name.endswith(ALWAYS_STORE_SUFFIXES):
        return True
    if orig_compress_type == zipfile.ZIP_STORED:
        return True
    if name.startswith(UNITY_DATA_STORE_PREFIXES) and orig_compress_type == zipfile.ZIP_STORED:
        return True
    return False


def _next_dex_name(existing_names: set[str]) -> str:
    used: set[int] = set()
    for name in existing_names:
        m = DEX_RE.match(name)
        if m:
            used.add(int(m.group(1) or "1"))
    if not used:
        return "classes.dex"
    nxt = max(used) + 1
    return f"classes{nxt}.dex"


def _find_tool(name: str) -> Optional[str]:
    import os

    direct = shutil.which(name)
    if direct:
        return direct
    sdk_root: Optional[Path] = None
    for env_key in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        raw = os.environ.get(env_key)
        if raw:
            cand = Path(raw)
            if cand.exists():
                sdk_root = cand
                break
    if sdk_root is None:
        default_sdk = Path.home() / "Android" / "Sdk"
        if default_sdk.exists():
            sdk_root = default_sdk
    if sdk_root and (sdk_root / "build-tools").is_dir():
        for ver_dir in sorted((sdk_root / "build-tools").iterdir(), reverse=True):
            cand = ver_dir / name
            if cand.is_file():
                return str(cand)
    return None


def _ensure_debug_keystore(ks_path: Path, ks_pass: str, alias: str, key_pass: str) -> tuple[bool, str]:
    if ks_path.is_file():
        return True, f"Using existing keystore {ks_path}"
    keytool = shutil.which("keytool")
    if not keytool:
        return False, "keytool not found; install JDK or pass an existing --keystore."
    ks_path.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        keytool,
        "-genkeypair",
        "-v",
        "-keystore",
        str(ks_path),
        "-storepass",
        ks_pass,
        "-alias",
        alias,
        "-keypass",
        key_pass,
        "-keyalg",
        "RSA",
        "-keysize",
        "2048",
        "-validity",
        "10000",
        "-dname",
        "CN=GR26P Local Debug,O=GR26P,C=US",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        return False, f"keytool failed (exit {proc.returncode}): {proc.stderr.strip()}"
    return True, f"Generated debug keystore at {ks_path}"


def _sign_apk(apk_path: Path, opts: PatchOptions) -> tuple[bool, str]:
    apksigner = _find_tool("apksigner")
    if not apksigner:
        return (
            False,
            f"apksigner not found on PATH or in ANDROID_HOME/build-tools. "
            f"Aligned unsigned APK saved to {apk_path}. Sign with:\n"
            f"  apksigner sign --ks debug.jks --ks-pass pass:android {apk_path}",
        )
    ks_path = opts.keystore or (Path.home() / ".gr26p" / "debug.keystore")
    ok, ks_msg = _ensure_debug_keystore(ks_path, opts.keystore_pass, opts.key_alias, opts.key_pass)
    if not ok:
        return False, ks_msg
    cmd = [
        apksigner,
        "sign",
        "--ks",
        str(ks_path),
        "--ks-pass",
        f"pass:{opts.keystore_pass}",
        "--ks-key-alias",
        opts.key_alias,
        "--key-pass",
        f"pass:{opts.key_pass}",
        "--v1-signing-enabled",
        "true",
        "--v2-signing-enabled",
        "true",
        "--v3-signing-enabled",
        "true",
        str(apk_path),
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        return False, f"apksigner failed (exit {proc.returncode}): {proc.stderr.strip()}"
    return True, f"Signed APK with apksigner ({ks_msg})"


def patch_apk(base_apk: Path, opts: PatchOptions) -> PatchResult:
    """Repackage base_apk (+ optional splits) for Chromebook with optional GR26P input bridge."""
    if opts.so_align not in (4096, 16384):
        raise ValueError(f"so_align must be 4096 or 16384, got {opts.so_align}")

    warnings: list[str] = []
    dropped_sigs: list[str] = []
    preserved_services: list[str] = []
    merged_split_entries = 0
    injected_dex_entry: Optional[str] = None
    injected_keymap_entry: Optional[str] = None

    keymap_bytes: Optional[bytes] = None
    if opts.keymap_path is not None:
        km_data, km_warns = load_keymap(opts.keymap_path)
        warnings.extend(km_warns)
        keymap_bytes = json.dumps(km_data, indent=2).encode("utf-8")

    bridge_dex_bytes: Optional[bytes] = None
    if opts.bridge_dex is not None:
        bridge_dex_bytes = opts.bridge_dex.read_bytes()
        if not bridge_dex_bytes.startswith(b"dex\n") or len(bridge_dex_bytes) < 112:
            raise ValueError(f"{opts.bridge_dex} does not have a valid Dalvik DEX header")

    with zipfile.ZipFile(base_apk, "r") as base_zf:
        if "AndroidManifest.xml" not in base_zf.namelist():
            raise ValueError("Base APK is missing AndroidManifest.xml")
        orig_manifest_bytes = base_zf.read("AndroidManifest.xml")
        doc = parse_axml(orig_manifest_bytes)

        orig_pkg_attr = doc.root.get_attr("package", ns_uri=None)
        orig_pkg = orig_pkg_attr.as_str() if orig_pkg_attr else None
        pkg_override: Optional[str] = None
        if opts.package_name:
            pkg_override = opts.package_name
        elif opts.package_suffix and orig_pkg:
            pkg_override = f"{orig_pkg}{opts.package_suffix}"

        if pkg_override and pkg_override != orig_pkg:
            warnings.append(
                f"Package renamed from {orig_pkg!r} to {pkg_override!r}. "
                "Some Unity builds hardcode or mirror the package name inside resources.arsc or Java/native code "
                "(install-alongside may fail until verified on device)."
            )

        manifest_changes = apply_chromebook_patches(
            doc,
            orientation=opts.orientation,
            strip_split_attrs=opts.strip_split_attrs,
            relax_features=opts.relax_features,
            enable_resizeable=opts.enable_resizeable,
            mark_as_game=opts.mark_as_game,
            patch_config_changes=opts.patch_config_changes,
            force_extract_native_libs=opts.force_extract_native_libs,
            package_name_override=pkg_override,
            inject_bridge_provider=(bridge_dex_bytes is not None),
        )
        new_manifest_bytes = encode_axml(doc)

        if opts.dry_run:
            return PatchResult(
                output_apk=None,
                manifest_changes=manifest_changes,
                injected_dex_entry=_next_dex_name(set(base_zf.namelist())) if bridge_dex_bytes else None,
                injected_keymap_entry="assets/gr26p_keymap.json" if keymap_bytes else None,
                merged_split_entries=0,
                dropped_signature_entries=[],
                preserved_service_entries=[
                    n for n in base_zf.namelist() if n.startswith("META-INF/services/") and not n.endswith("/")
                ],
                warnings=warnings,
                signed=False,
                signing_note="Dry run; no output APK written.",
            )

        opts.output_apk.parent.mkdir(parents=True, exist_ok=True)
        written_names: set[str] = set()
        tmp_out = opts.output_apk.with_suffix(opts.output_apk.suffix + ".tmp")

        with _AlignedZipWriter(tmp_out, so_align=opts.so_align) as writer:
            # 1. Patched AndroidManifest.xml first (standard APK convention).
            writer.add_bytes("AndroidManifest.xml", new_manifest_bytes, store=False)
            written_names.add("AndroidManifest.xml")

            # 2. Base APK entries.
            for info in base_zf.infolist():
                name = info.filename
                if name == "AndroidManifest.xml" or name.endswith("/"):
                    continue
                if _is_v1_sig_entry(name) or name == "stamp-cert-sha256":
                    dropped_sigs.append(name)
                    continue
                if name == "assets/gr26p_keymap.json" and keymap_bytes is not None:
                    continue
                if name.startswith("META-INF/services/"):
                    preserved_services.append(name)
                data = base_zf.read(info)
                store = _should_store_entry(name, info.compress_type)
                writer.add_bytes(name, data, store=store)
                written_names.add(name)

            # 3. Merge optional split APKs (ABI/density/language splits).
            for split_path in opts.split_apks:
                with zipfile.ZipFile(split_path, "r") as sp_zf:
                    for info in sp_zf.infolist():
                        name = info.filename
                        if name.endswith("/") or name in ("AndroidManifest.xml", "resources.arsc"):
                            continue
                        if _is_v1_sig_entry(name) or name == "stamp-cert-sha256":
                            dropped_sigs.append(f"{split_path.name}:{name}")
                            continue
                        if name in written_names:
                            continue
                        if name.startswith("META-INF/services/"):
                            preserved_services.append(name)
                        data = sp_zf.read(info)
                        store = _should_store_entry(name, info.compress_type)
                        writer.add_bytes(name, data, store=store)
                        written_names.add(name)
                        merged_split_entries += 1

            # 4. Inject compiled Android input-bridge DEX as next classesN.dex.
            if bridge_dex_bytes is not None:
                injected_dex_entry = _next_dex_name(written_names)
                writer.add_bytes(injected_dex_entry, bridge_dex_bytes, store=True)
                written_names.add(injected_dex_entry)

            # 5. Inject keymap preset JSON for runtime loading.
            if keymap_bytes is not None:
                injected_keymap_entry = "assets/gr26p_keymap.json"
                writer.add_bytes(injected_keymap_entry, keymap_bytes, store=False)
                written_names.add(injected_keymap_entry)

        tmp_out.replace(opts.output_apk)

    signed = False
    signing_note = "Unsigned aligned APK written (pass --sign to sign with apksigner)."
    if opts.sign:
        signed, signing_note = _sign_apk(opts.output_apk, opts)

    return PatchResult(
        output_apk=str(opts.output_apk),
        manifest_changes=manifest_changes,
        injected_dex_entry=injected_dex_entry,
        injected_keymap_entry=injected_keymap_entry,
        merged_split_entries=merged_split_entries,
        dropped_signature_entries=dropped_sigs,
        preserved_service_entries=sorted(set(preserved_services)),
        warnings=warnings,
        signed=signed,
        signing_note=signing_note,
    )
