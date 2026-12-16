"""Pure-Python ELF32/ELF64 dynamic symbol and DT_NEEDED inspector.

Used to check exported il2cpp_* APIs and library dependencies in libil2cpp.so,
libunity.so, and libmain.so without requiring readelf or nm.
"""

from __future__ import annotations

from dataclasses import dataclass
import struct
from typing import Optional

ELF_MAGIC = b"\x7fELF"
ELFCLASS32 = 1
ELFCLASS64 = 2
ELFDATA2LSB = 1

SHT_SYMTAB = 2
SHT_STRTAB = 3
SHT_DYNAMIC = 6
SHT_DYNSYM = 11

DT_NULL = 0
DT_NEEDED = 1
DT_STRTAB = 5

EM_NAMES: dict[int, str] = {
    3: "x86",
    40: "arm",
    62: "x86_64",
    183: "aarch64",
}

KEY_IL2CPP_EXPORTS: tuple[str, ...] = (
    "il2cpp_init",
    "il2cpp_domain_get",
    "il2cpp_domain_get_assemblies",
    "il2cpp_class_from_name",
    "il2cpp_class_get_method_from_name",
    "il2cpp_class_get_field_from_name",
    "il2cpp_class_get_fields",
    "il2cpp_runtime_invoke",
    "il2cpp_field_get_value",
    "il2cpp_field_set_value",
    "il2cpp_field_static_set_value",
    "il2cpp_string_new",
    "il2cpp_delegate_create",
    "il2cpp_thread_attach",
)


class ElfParseError(ValueError):
    """Raised when an ELF file is truncated or malformed."""


@dataclass
class ElfReport:
    bits: int
    machine: str
    needed: list[str]
    dynsym_count: int
    il2cpp_export_count: int
    key_il2cpp_exports: dict[str, bool]
    imports_dlsym: bool


def _read_cstr(blob: bytes, offset: int) -> Optional[str]:
    if offset < 0 or offset >= len(blob):
        return None
    end = blob.find(b"\x00", offset)
    if end == -1:
        end = len(blob)
    return blob[offset:end].decode("utf-8", errors="replace")


def parse_elf(data: bytes) -> ElfReport:
    """Parse an ELF32/ELF64 little-endian shared object for dynsym and DT_NEEDED."""
    if len(data) < 52 or data[:4] != ELF_MAGIC:
        raise ElfParseError("Not a valid ELF binary")
    ei_class = data[4]
    ei_data = data[5]
    if ei_data != ELFDATA2LSB:
        raise ElfParseError(f"Unsupported ELF endianness: {ei_data}")

    if ei_class == ELFCLASS64:
        if len(data) < 64:
            raise ElfParseError("Truncated ELF64 header")
        (
            _e_type,
            e_machine,
            _e_version,
            _e_entry,
            _e_phoff,
            e_shoff,
            _e_flags,
            _e_ehsize,
            _e_phentsize,
            _e_phnum,
            e_shentsize,
            e_shnum,
            _e_shstrndx,
        ) = struct.unpack_from("<HHIQQQIHHHHHH", data, 16)
        bits = 64
        sh_fmt = "<IIQQQQIIQQ"
        sh_min = 64
        sym_fmt = "<IBBHQQ"
        sym_min = 24
        dyn_fmt = "<qQ"
        dyn_min = 16
    elif ei_class == ELFCLASS32:
        (
            _e_type,
            e_machine,
            _e_version,
            _e_entry,
            _e_phoff,
            e_shoff,
            _e_flags,
            _e_ehsize,
            _e_phentsize,
            _e_phnum,
            e_shentsize,
            e_shnum,
            _e_shstrndx,
        ) = struct.unpack_from("<HHIIIIIHHHHHH", data, 16)
        bits = 32
        sh_fmt = "<IIIIIIIIII"
        sh_min = 40
        sym_fmt = "<IIIBBH"
        sym_min = 16
        dyn_fmt = "<iI"
        dyn_min = 8
    else:
        raise ElfParseError(f"Unsupported ELF class: {ei_class}")

    sections: list[tuple[int, int, int, int, int, int, int, int]] = []
    if e_shoff and e_shnum and e_shentsize >= sh_min:
        if e_shoff + e_shnum * e_shentsize > len(data):
            raise ElfParseError("ELF section header table exceeds file size")
        for i in range(e_shnum):
            soff = e_shoff + i * e_shentsize
            fields = struct.unpack_from(sh_fmt, data, soff)
            sh_type = fields[1]
            sh_offset = fields[4]
            sh_size = fields[5]
            sh_link = fields[6]
            sh_entsize = fields[9]
            if sh_type != 0 and sh_offset + sh_size > len(data):
                # Some stripped/packed ELFs carry weird NOBITS-like offsets; guard safely.
                continue
            sections.append((i, sh_type, sh_offset, sh_size, sh_link, sh_entsize, 0, 0))

    sec_by_idx = {s[0]: s for s in sections}
    needed: list[str] = []
    dynsym_count = 0
    il2cpp_exports: set[str] = set()
    imports_dlsym = False

    for _idx, sh_type, sh_offset, sh_size, sh_link, sh_entsize, _, _ in sections:
        if sh_type == SHT_DYNSYM:
            str_sec = sec_by_idx.get(sh_link)
            if str_sec is None or str_sec[1] != SHT_STRTAB:
                continue
            dynstr = data[str_sec[2] : str_sec[2] + str_sec[3]]
            entry_size = sh_entsize if sh_entsize >= sym_min else sym_min
            count = sh_size // entry_size
            for si in range(count):
                s_off = sh_offset + si * entry_size
                if ei_class == ELFCLASS64:
                    st_name, _st_info, _st_other, st_shndx, _st_val, _st_sz = struct.unpack_from(
                        sym_fmt, data, s_off
                    )
                else:
                    st_name, _st_val, _st_sz, _st_info, _st_other, st_shndx = struct.unpack_from(
                        sym_fmt, data, s_off
                    )
                if st_name == 0:
                    continue
                name = _read_cstr(dynstr, st_name)
                if not name:
                    continue
                dynsym_count += 1
                if st_shndx == 0:
                    if name == "dlsym":
                        imports_dlsym = True
                else:
                    if name.startswith("il2cpp_"):
                        il2cpp_exports.add(name)
        elif sh_type == SHT_DYNAMIC:
            str_sec = sec_by_idx.get(sh_link)
            if str_sec is None or str_sec[1] != SHT_STRTAB:
                continue
            dynstr = data[str_sec[2] : str_sec[2] + str_sec[3]]
            entry_size = sh_entsize if sh_entsize >= dyn_min else dyn_min
            count = sh_size // entry_size
            for di in range(count):
                d_off = sh_offset + di * entry_size
                d_tag, d_val = struct.unpack_from(dyn_fmt, data, d_off)
                if d_tag == DT_NULL:
                    break
                if d_tag == DT_NEEDED:
                    lib = _read_cstr(dynstr, d_val)
                    if lib:
                        needed.append(lib)

    return ElfReport(
        bits=bits,
        machine=EM_NAMES.get(e_machine, f"unknown({e_machine})"),
        needed=needed,
        dynsym_count=dynsym_count,
        il2cpp_export_count=len(il2cpp_exports),
        key_il2cpp_exports={sym: (sym in il2cpp_exports) for sym in KEY_IL2CPP_EXPORTS},
        imports_dlsym=imports_dlsym,
    )
