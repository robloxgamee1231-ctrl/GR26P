"""Inspect Android APKs (and split bundles) for Unity backend, ABIs, manifest, and alignment."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from pathlib import Path
import re
import struct
from typing import Any, Optional
import zipfile

from gr26p.axml import AxmlError, parse_axml, summarize_manifest
from gr26p.elf_probe import ElfParseError, parse_elf
from gr26p.unity_probe import parse_global_metadata, parse_unity_version_from_bytes

DEX_RE = re.compile(r"^classes(\d*)\.dex$")
NATIVE_LIB_RE = re.compile(r"^lib/([^/]+)/([^/]+\.so)$")


@dataclass
class AlignmentIssue:
    entry: str
    data_offset: int
    required_alignment: int
    compressed: bool
    reason: str


@dataclass
class ApkInspection:
    path: str
    split_paths: list[str]
    size_bytes: int
    entry_count: int
    manifest: dict[str, Any]
    manifest_error: Optional[str]
    abis: dict[str, int]
    has_x86_64: bool
    has_arm64: bool
    has_armeabi_v7a: bool
    dex_files: list[str]
    meta_inf_services: list[str]
    has_v1_signatures: bool
    has_stamp_cert: bool
    unity_detected: bool
    unity_version: Optional[str]
    unity_backend: str  # "il2cpp" | "mono" | "unknown" | "not_unity"
    il2cpp_metadata: Optional[dict[str, Any]]
    il2cpp_elf: Optional[dict[str, Any]]
    mono_assemblies: list[str]
    gr26p_bridge_detected: bool
    alignment_issues: list[dict[str, Any]] = field(default_factory=list)
    chromebook_notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def entry_data_offset(zf: zipfile.ZipFile, info: zipfile.ZipInfo) -> int:
    """Compute exact payload byte offset for a ZIP entry from its local file header."""
    fp = zf.fp
    if fp is None:
        raise ValueError("ZipFile stream is closed")
    cur = fp.tell()
    try:
        fp.seek(info.header_offset)
        hdr = fp.read(30)
        if len(hdr) < 30 or hdr[:4] != b"PK\x03\x04":
            raise ValueError(f"Invalid local file header for {info.filename}")
        fname_len, extra_len = struct.unpack_from("<HH", hdr, 26)
        return info.header_offset + 30 + fname_len + extra_len
    finally:
        fp.seek(cur)


def check_apk_alignment(zf: zipfile.ZipFile, so_align: int = 4096) -> list[AlignmentIssue]:
    """Check Android alignment rules for resources.arsc and native .so entries."""
    issues: list[AlignmentIssue] = []
    for info in zf.infolist():
        if info.filename == "resources.arsc":
            if info.compress_type != zipfile.ZIP_STORED:
                issues.append(
                    AlignmentIssue(
                        entry=info.filename,
                        data_offset=entry_data_offset(zf, info),
                        required_alignment=4,
                        compressed=True,
                        reason="resources.arsc must be stored uncompressed (Android 11+ / ARCVM).",
                    )
                )
            else:
                off = entry_data_offset(zf, info)
                if off % 4 != 0:
                    issues.append(
                        AlignmentIssue(
                            entry=info.filename,
                            data_offset=off,
                            required_alignment=4,
                            compressed=False,
                            reason=f"resources.arsc offset {off} is not 4-byte aligned.",
                        )
                    )
        elif info.filename.startswith("lib/") and info.filename.endswith(".so"):
            if info.compress_type == zipfile.ZIP_STORED:
                off = entry_data_offset(zf, info)
                if off % so_align != 0:
                    issues.append(
                        AlignmentIssue(
                            entry=info.filename,
                            data_offset=off,
                            required_alignment=so_align,
                            compressed=False,
                            reason=f"Uncompressed .so offset {off} is not {so_align}-byte page aligned.",
                        )
                    )
    return issues


def _is_v1_sig_entry(name: str) -> bool:
    if not name.startswith("META-INF/"):
        return False
    upper = name.upper()
    if upper == "META-INF/MANIFEST.MF":
        return True
    base = upper[len("META-INF/") :]
    if "/" in base:
        return False
    return base.endswith((".SF", ".RSA", ".DSA", ".EC")) or base.startswith("SIG-")


def inspect_apk(apk_path: Path, split_paths: Optional[list[Path]] = None, *, so_align: int = 4096) -> ApkInspection:
    """Inspect a base APK and optional split APKs without extracting everything to disk."""
    splits = list(split_paths or [])
    all_paths = [apk_path, *splits]
    size_bytes = sum(p.stat().st_size for p in all_paths)

    manifest_data: dict[str, Any] = {}
    manifest_error: Optional[str] = None
    abis: dict[str, int] = {}
    dex_files: list[str] = []
    services: list[str] = []
    has_v1_sig = False
    has_stamp = False
    unity_version: Optional[str] = None
    has_global_metadata = False
    has_libil2cpp = False
    has_libmono = False
    mono_assemblies: list[str] = []
    il2cpp_meta_report: Optional[dict[str, Any]] = None
    il2cpp_elf_report: Optional[dict[str, Any]] = None
    bridge_detected = False
    alignment_issues: list[dict[str, Any]] = []
    entry_count = 0
    saw_unity_markers = False

    il2cpp_so_candidate: Optional[tuple[Path, str]] = None

    for idx, p in enumerate(all_paths):
        with zipfile.ZipFile(p, "r") as zf:
            names = zf.namelist()
            entry_count += len(names)
            if idx == 0:
                if "AndroidManifest.xml" in names:
                    try:
                        doc = parse_axml(zf.read("AndroidManifest.xml"))
                        manifest_data = summarize_manifest(doc)
                        for prov in manifest_data.get("providers", []):
                            if prov.get("name") == "com.gr26p.inputbridge.Gr26pInitProvider":
                                bridge_detected = True
                    except AxmlError as exc:
                        manifest_error = str(exc)
                else:
                    manifest_error = "AndroidManifest.xml not found in base APK"
                alignment_issues = [asdict(i) for i in check_apk_alignment(zf, so_align=so_align)]

            for name in names:
                if _is_v1_sig_entry(name):
                    has_v1_sig = True
                if name == "stamp-cert-sha256":
                    has_stamp = True
                if name.startswith("META-INF/services/") and not name.endswith("/"):
                    services.append(name)
                if DEX_RE.match(name):
                    if name not in dex_files:
                        dex_files.append(name)
                m = NATIVE_LIB_RE.match(name)
                if m:
                    abi, so_name = m.group(1), m.group(2)
                    abis[abi] = abis.get(abi, 0) + 1
                    if so_name == "libunity.so":
                        saw_unity_markers = True
                    elif so_name == "libil2cpp.so":
                        has_libil2cpp = True
                        saw_unity_markers = True
                        if il2cpp_so_candidate is None or abi == "arm64-v8a":
                            il2cpp_so_candidate = (p, name)
                    elif so_name.startswith("libmono"):
                        has_libmono = True
                        saw_unity_markers = True

                if name.startswith("assets/bin/Data/"):
                    saw_unity_markers = True
                if name == "assets/bin/Data/Managed/Metadata/global-metadata.dat":
                    has_global_metadata = True
                    meta = parse_global_metadata(zf.read(name))
                    il2cpp_meta_report = asdict(meta)
                elif name.startswith("assets/bin/Data/Managed/") and name.endswith(".dll"):
                    mono_assemblies.append(name)

                if unity_version is None and name in (
                    "assets/bin/Data/data.unity3d",
                    "assets/bin/Data/globalgamemanagers",
                    "assets/bin/Data/level0",
                    "assets/bin/Data/unity default resources",
                ):
                    with zf.open(name) as fh:
                        head = fh.read(65536)
                    unity_version = parse_unity_version_from_bytes(head)

    if il2cpp_so_candidate is not None:
        so_apk, so_entry = il2cpp_so_candidate
        with zipfile.ZipFile(so_apk, "r") as zf:
            try:
                rep = parse_elf(zf.read(so_entry))
                il2cpp_elf_report = {
                    "source_entry": so_entry,
                    "bits": rep.bits,
                    "machine": rep.machine,
                    "needed": rep.needed,
                    "dynsym_count": rep.dynsym_count,
                    "il2cpp_export_count": rep.il2cpp_export_count,
                    "key_il2cpp_exports": rep.key_il2cpp_exports,
                    "imports_dlsym": rep.imports_dlsym,
                }
            except ElfParseError as exc:
                il2cpp_elf_report = {"source_entry": so_entry, "error": str(exc)}

    if not saw_unity_markers:
        backend = "not_unity"
    elif has_global_metadata or has_libil2cpp:
        backend = "il2cpp"
    elif has_libmono or any(a.endswith("Assembly-CSharp.dll") for a in mono_assemblies):
        backend = "mono"
    else:
        backend = "unknown"

    has_x86_64 = "x86_64" in abis
    has_arm64 = "arm64-v8a" in abis
    has_armeabi_v7a = "armeabi-v7a" in abis

    notes: list[str] = []
    if manifest_data.get("requiredSplitTypes") and not splits:
        notes.append(
            f"Manifest declares requiredSplitTypes={manifest_data['requiredSplitTypes']!r}. "
            "If you have split APKs, pass them with --splits so gr26p merges them and strips split locks."
        )
    if not has_x86_64 and (has_arm64 or has_armeabi_v7a):
        notes.append(
            "APK has ARM native libraries only (no x86_64). Intel/AMD Chromebooks rely on ChromeOS ARCVM "
            "ARM translation (libhoudini/libndk) or FydeOS/Waydroid translation."
        )
    if manifest_data.get("minSdkVersion") is not None and manifest_data["minSdkVersion"] < 21:
        notes.append(
            f"minSdkVersion={manifest_data['minSdkVersion']} < 21: ART native multi-dex requires API 21+; "
            "verify secondary classes*.dex loading if targeting very old Android."
        )
    launcher = manifest_data.get("launcher") or {}
    if launcher.get("resizeableActivity") is False:
        notes.append("Launcher activity sets resizeableActivity=false; gr26p will enable resizable windowed mode.")
    if launcher.get("screenOrientation") in (1, 7, 9, 12):
        notes.append("Launcher activity requests portrait orientation; gr26p will switch to sensorLandscape.")
    for feat in manifest_data.get("uses_features", []):
        if feat.get("name") and feat.get("required", True) and feat["name"].startswith("android.hardware."):
            if feat["name"] not in ("android.hardware.opengles.aep",):
                notes.append(f"Required hardware feature {feat['name']} may block Chromebook install.")
    if alignment_issues:
        notes.append(f"Detected {len(alignment_issues)} ZIP alignment issue(s) (fixed by gr26p patch).")
    if services:
        notes.append(f"Found {len(services)} META-INF/services/* file(s); gr26p preserves them during re-signing.")
    if backend == "il2cpp" and il2cpp_meta_report and il2cpp_meta_report.get("likely_encrypted"):
        notes.append("global-metadata.dat appears encrypted or non-standard; the injected Java input bridge still works without metadata.")

    dex_files.sort(key=lambda d: int(DEX_RE.match(d).group(1) or "1"))  # type: ignore[union-attr]

    return ApkInspection(
        path=str(apk_path),
        split_paths=[str(s) for s in splits],
        size_bytes=size_bytes,
        entry_count=entry_count,
        manifest=manifest_data,
        manifest_error=manifest_error,
        abis=dict(sorted(abis.items())),
        has_x86_64=has_x86_64,
        has_arm64=has_arm64,
        has_armeabi_v7a=has_armeabi_v7a,
        dex_files=dex_files,
        meta_inf_services=sorted(set(services)),
        has_v1_signatures=has_v1_sig,
        has_stamp_cert=has_stamp,
        unity_detected=saw_unity_markers,
        unity_version=unity_version,
        unity_backend=backend,
        il2cpp_metadata=il2cpp_meta_report,
        il2cpp_elf=il2cpp_elf_report,
        mono_assemblies=sorted(mono_assemblies),
        gr26p_bridge_detected=bridge_detected,
        alignment_issues=alignment_issues,
        chromebook_notes=notes,
    )
