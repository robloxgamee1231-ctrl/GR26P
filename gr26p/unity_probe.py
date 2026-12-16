"""Unity version, backend (Mono vs IL2CPP), and global-metadata.dat inspector."""

from __future__ import annotations

from dataclasses import dataclass
import re
import struct
from typing import Optional

IL2CPP_METADATA_MAGIC = 0xFAB11BAF
UNITY_VERSION_RE = re.compile(rb"(20\d{2}\.\d+\.\d+[abfp]\d+|6000\.\d+\.\d+[abfp]\d+)")

GRANNY_INPUT_KEYWORDS: tuple[str, ...] = (
    "Joystick",
    "LookPad",
    "TouchField",
    "CameraLook",
    "PickUp",
    "Pickup",
    "Interact",
    "Drop",
    "Crouch",
    "Stand",
    "Hide",
    "Trap",
    "BearTrap",
    "Shoot",
    "Spray",
    "Lantern",
    "Flashlight",
    "Mic",
    "Microphone",
    "Pause",
    "Restart",
    "Granny",
    "Grandpa",
    "Slendrina",
)


@dataclass
class GlobalMetadataReport:
    valid_magic: bool
    magic_hex: str
    version: Optional[int]
    size_bytes: int
    likely_encrypted: bool
    string_literal_count: Optional[int]
    type_definition_count: Optional[int]
    matched_keywords: list[str]
    notes: list[str]


def parse_unity_version_from_bytes(data: bytes) -> Optional[str]:
    """Detect a Unity engine version string from UnityFS or globalgamemanagers bytes."""
    # UnityFS header layout: signature\0, formatVersion(BE u32), unityVersion\0, unityRevision\0
    if data.startswith(b"UnityFS\x00"):
        pos = 8 + 4
        end1 = data.find(b"\x00", pos)
        if end1 != -1 and end1 + 1 < len(data):
            end2 = data.find(b"\x00", end1 + 1)
            if end2 != -1:
                rev = data[end1 + 1 : end2].decode("ascii", errors="ignore")
                if re.match(r"^(20\d{2}|6000)\.\d+\.\d+[abfp]\d+", rev):
                    return rev
    match = UNITY_VERSION_RE.search(data[:65536])
    if match:
        return match.group(1).decode("ascii", errors="ignore")
    return None


def _extract_ascii_keywords(blob: bytes, keywords: tuple[str, ...]) -> list[str]:
    lower_blob = blob.lower()
    hits: list[str] = []
    for kw in keywords:
        if kw.lower().encode("ascii") in lower_blob:
            hits.append(kw)
    return hits


def parse_global_metadata(data: bytes) -> GlobalMetadataReport:
    """Inspect global-metadata.dat header and scan unencrypted string table for input clues."""
    notes: list[str] = []
    size = len(data)
    if size < 8:
        return GlobalMetadataReport(
            valid_magic=False,
            magic_hex="0x0",
            version=None,
            size_bytes=size,
            likely_encrypted=True,
            string_literal_count=None,
            type_definition_count=None,
            matched_keywords=[],
            notes=["File is smaller than 8 bytes."],
        )

    magic, version = struct.unpack_from("<II", data, 0)
    magic_hex = f"0x{magic:08x}"
    if magic != IL2CPP_METADATA_MAGIC:
        return GlobalMetadataReport(
            valid_magic=False,
            magic_hex=magic_hex,
            version=None,
            size_bytes=size,
            likely_encrypted=True,
            string_literal_count=None,
            type_definition_count=None,
            matched_keywords=[],
            notes=[
                f"Expected magic 0x{IL2CPP_METADATA_MAGIC:08x}, got {magic_hex}. "
                "Metadata may be encrypted, obfuscated, or truncated."
            ],
        )

    # Header pairs (offset, size) begin right after magic + version.
    # Pair 0: stringLiteralOffset/Size (8B each in v24+)
    # Pair 2: stringOffset/Size
    # TypeDefinitions pair index varies slightly across versions; validate bounds before reporting.
    str_lit_count: Optional[int] = None
    type_def_count: Optional[int] = None
    search_slice = b""

    if size >= 256:
        lit_off, lit_sz = struct.unpack_from("<II", data, 8)
        if lit_sz % 8 == 0 and lit_off + lit_sz <= size:
            str_lit_count = lit_sz // 8
        str_data_off, str_data_sz = struct.unpack_from("<II", data, 16)
        str_off, str_sz = struct.unpack_from("<II", data, 24)
        slices: list[bytes] = []
        if str_data_sz > 0 and str_data_off + str_data_sz <= size:
            slices.append(data[str_data_off : min(str_data_off + str_data_sz, str_data_off + 16 * 1024 * 1024)])
        if str_sz > 0 and str_off + str_sz <= size:
            slices.append(data[str_off : min(str_off + str_sz, str_off + 16 * 1024 * 1024)])
        search_slice = b"\x00".join(slices)

        # In metadata v24-v31, typeDefinitions sits at header offset 160 (pair #19, entry size 88 or 92/100).
        if 24 <= version <= 31 and size >= 168:
            td_off, td_sz = struct.unpack_from("<II", data, 160)
            entry_sz = 88 if version in (27, 29, 31) else 92 if version == 24 else 0
            if entry_sz and td_sz > 0 and td_off + td_sz <= size and td_sz % entry_sz == 0:
                type_def_count = td_sz // entry_sz
            else:
                notes.append(f"TypeDefinition count not asserted for metadata v{version} (run Il2CppDumper to confirm).")
        else:
            notes.append(f"Metadata v{version} header table offsets vary; use Il2CppDumper/Cpp2IL for full symbol dump.")

    hits = _extract_ascii_keywords(search_slice, GRANNY_INPUT_KEYWORDS) if search_slice else []
    return GlobalMetadataReport(
        valid_magic=True,
        magic_hex=magic_hex,
        version=version,
        size_bytes=size,
        likely_encrypted=False,
        string_literal_count=str_lit_count,
        type_definition_count=type_def_count,
        matched_keywords=hits,
        notes=notes,
    )
