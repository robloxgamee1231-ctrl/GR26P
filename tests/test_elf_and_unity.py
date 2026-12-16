"""Unit tests for pure-Python ELF32/ELF64 dynsym parsing and Unity metadata probing."""

from __future__ import annotations

import struct
import unittest

from gr26p.elf_probe import ELFCLASS32, ELFCLASS64, SHT_DYNAMIC, SHT_DYNSYM, SHT_STRTAB, ElfParseError, parse_elf
from gr26p.unity_probe import IL2CPP_METADATA_MAGIC, parse_global_metadata, parse_unity_version_from_bytes


def build_synthetic_elf64(
    exports: list[str],
    imports: list[str],
    needed: list[str],
    machine: int = 183,
) -> bytes:
    dynstr = bytearray(b"\x00")
    str_offs: dict[str, int] = {}
    for s in [*exports, *imports, *needed]:
        if s not in str_offs:
            str_offs[s] = len(dynstr)
            dynstr.extend(s.encode("utf-8") + b"\x00")

    dynsym = bytearray(struct.pack("<IBBHQQ", 0, 0, 0, 0, 0, 0))  # STN_UNDEF
    for name in imports:
        dynsym.extend(struct.pack("<IBBHQQ", str_offs[name], 0x12, 0, 0, 0, 0))
    for name in exports:
        dynsym.extend(struct.pack("<IBBHQQ", str_offs[name], 0x12, 0, 1, 0x1000, 16))

    dynamic = bytearray()
    for lib in needed:
        dynamic.extend(struct.pack("<qQ", 1, str_offs[lib]))  # DT_NEEDED
    dynamic.extend(struct.pack("<qQ", 0, 0))  # DT_NULL

    ehdr_size = 64
    dynstr_off = ehdr_size
    dynsym_off = dynstr_off + len(dynstr)
    dynamic_off = dynsym_off + len(dynsym)
    shoff = dynamic_off + len(dynamic)

    sh_null = struct.pack("<IIQQQQIIQQ", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
    sh_str = struct.pack("<IIQQQQIIQQ", 0, SHT_STRTAB, 0, 0, dynstr_off, len(dynstr), 0, 0, 1, 0)
    sh_sym = struct.pack("<IIQQQQIIQQ", 0, SHT_DYNSYM, 0, 0, dynsym_off, len(dynsym), 1, 1, 8, 24)
    sh_dyn = struct.pack("<IIQQQQIIQQ", 0, SHT_DYNAMIC, 0, 0, dynamic_off, len(dynamic), 1, 0, 8, 16)

    ehdr = struct.pack(
        "<16sHHIQQQIHHHHHH",
        b"\x7fELF" + bytes([ELFCLASS64, 1, 1, 0]) + b"\x00" * 8,
        3,  # ET_DYN
        machine,
        1,
        0,
        0,
        shoff,
        0,
        ehdr_size,
        0,
        0,
        64,
        4,
        0,
    )
    return ehdr + bytes(dynstr) + bytes(dynsym) + bytes(dynamic) + sh_null + sh_str + sh_sym + sh_dyn


def build_synthetic_elf32(exports: list[str], needed: list[str], machine: int = 40) -> bytes:
    dynstr = bytearray(b"\x00")
    str_offs: dict[str, int] = {}
    for s in [*exports, *needed]:
        if s not in str_offs:
            str_offs[s] = len(dynstr)
            dynstr.extend(s.encode("utf-8") + b"\x00")

    dynsym = bytearray(struct.pack("<IIIBBH", 0, 0, 0, 0, 0, 0))
    for name in exports:
        dynsym.extend(struct.pack("<IIIBBH", str_offs[name], 0x1000, 8, 0x12, 0, 1))

    dynamic = bytearray()
    for lib in needed:
        dynamic.extend(struct.pack("<iI", 1, str_offs[lib]))
    dynamic.extend(struct.pack("<iI", 0, 0))

    ehdr_size = 52
    dynstr_off = ehdr_size
    dynsym_off = dynstr_off + len(dynstr)
    dynamic_off = dynsym_off + len(dynsym)
    shoff = dynamic_off + len(dynamic)

    sh_null = struct.pack("<IIIIIIIIII", 0, 0, 0, 0, 0, 0, 0, 0, 0, 0)
    sh_str = struct.pack("<IIIIIIIIII", 0, SHT_STRTAB, 0, 0, dynstr_off, len(dynstr), 0, 0, 1, 0)
    sh_sym = struct.pack("<IIIIIIIIII", 0, SHT_DYNSYM, 0, 0, dynsym_off, len(dynsym), 1, 1, 4, 16)
    sh_dyn = struct.pack("<IIIIIIIIII", 0, SHT_DYNAMIC, 0, 0, dynamic_off, len(dynamic), 1, 0, 4, 8)

    ehdr = struct.pack(
        "<16sHHIIIIIHHHHHH",
        b"\x7fELF" + bytes([ELFCLASS32, 1, 1, 0]) + b"\x00" * 8,
        3,
        machine,
        1,
        0,
        0,
        shoff,
        0,
        ehdr_size,
        0,
        0,
        40,
        4,
        0,
    )
    return ehdr + bytes(dynstr) + bytes(dynsym) + bytes(dynamic) + sh_null + sh_str + sh_sym + sh_dyn


def build_synthetic_metadata(version: int = 31, string_bytes: bytes = b"Joystick\x00PickUp\x00Lantern\x00") -> bytes:
    header = bytearray(256)
    lit_off = 256
    lit_sz = 16  # 2 string literals (8 bytes each)
    lit_data_off = lit_off + lit_sz
    lit_data_sz = len(string_bytes)
    str_off = lit_data_off + lit_data_sz
    str_sz = len(b"Crouch\x00")
    td_off = str_off + str_sz
    td_sz = 88 * 3  # 3 type defs for v31

    struct.pack_into("<II", header, 0, IL2CPP_METADATA_MAGIC, version)
    struct.pack_into("<II", header, 8, lit_off, lit_sz)
    struct.pack_into("<II", header, 16, lit_data_off, lit_data_sz)
    struct.pack_into("<II", header, 24, str_off, str_sz)
    struct.pack_into("<II", header, 160, td_off, td_sz)

    return bytes(header) + b"\x00" * lit_sz + string_bytes + b"Crouch\x00" + b"\x00" * td_sz


class TestElfAndUnityProbe(unittest.TestCase):
    def test_elf64_exports_and_needed(self) -> None:
        raw = build_synthetic_elf64(
            exports=["il2cpp_init", "il2cpp_runtime_invoke", "custom_sym"],
            imports=["dlsym"],
            needed=["libc.so", "liblog.so"],
        )
        rep = parse_elf(raw)
        self.assertEqual(rep.bits, 64)
        self.assertEqual(rep.machine, "aarch64")
        self.assertEqual(rep.needed, ["libc.so", "liblog.so"])
        self.assertEqual(rep.il2cpp_export_count, 2)
        self.assertTrue(rep.key_il2cpp_exports["il2cpp_init"])
        self.assertTrue(rep.key_il2cpp_exports["il2cpp_runtime_invoke"])
        self.assertFalse(rep.key_il2cpp_exports["il2cpp_delegate_create"])
        self.assertTrue(rep.imports_dlsym)

    def test_elf32_arm(self) -> None:
        raw = build_synthetic_elf32(exports=["il2cpp_domain_get"], needed=["libm.so"])
        rep = parse_elf(raw)
        self.assertEqual(rep.bits, 32)
        self.assertEqual(rep.machine, "arm")
        self.assertTrue(rep.key_il2cpp_exports["il2cpp_domain_get"])
        self.assertEqual(rep.needed, ["libm.so"])

    def test_elf_rejects_garbage(self) -> None:
        with self.assertRaises(ElfParseError):
            parse_elf(b"not an elf")

    def test_unity_version_detection(self) -> None:
        unityfs = b"UnityFS\x00" + struct.pack(">I", 8) + b"5.x.x\x002022.3.42f1\x00"
        self.assertEqual(parse_unity_version_from_bytes(unityfs), "2022.3.42f1")
        ggm = b"\x00\x00\x00\x006000.0.12f1\x00binary"
        self.assertEqual(parse_unity_version_from_bytes(ggm), "6000.0.12f1")
        self.assertIsNone(parse_unity_version_from_bytes(b"random bytes"))

    def test_global_metadata_valid_and_encrypted(self) -> None:
        rep = parse_global_metadata(build_synthetic_metadata())
        self.assertTrue(rep.valid_magic)
        self.assertFalse(rep.likely_encrypted)
        self.assertEqual(rep.version, 31)
        self.assertEqual(rep.string_literal_count, 2)
        self.assertEqual(rep.type_definition_count, 3)
        self.assertIn("Joystick", rep.matched_keywords)
        self.assertIn("PickUp", rep.matched_keywords)
        self.assertIn("Crouch", rep.matched_keywords)
        self.assertIn("Lantern", rep.matched_keywords)

        enc = parse_global_metadata(b"\xDE\xAD\xBE\xEF" + b"\x00" * 64)
        self.assertFalse(enc.valid_magic)
        self.assertTrue(enc.likely_encrypted)


if __name__ == "__main__":
    unittest.main()
