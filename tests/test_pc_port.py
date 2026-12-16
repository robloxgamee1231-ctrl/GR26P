"""Unit tests for Windows PE32/PE32+ parsing and PC-to-Chromebook Wine/Box64 bundling."""

from __future__ import annotations

from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
import zipfile

from gr26p.gamejolt_refs import PC_BUILD
from gr26p.pc_port import (
    PcPortError,
    breakdown_pc_build,
    classify_pc_entry,
    extract_portable_assets,
    generate_pc_port_bundle,
    inspect_pc_build,
    parse_pe_header,
)
from tests.test_elf_and_unity import build_synthetic_metadata


def _make_pe(machine: int = 0x8664, pe32_plus: bool = True, is_dll: bool = False) -> bytes:
    buf = bytearray(512)
    buf[0:2] = b"MZ"
    struct.pack_into("<I", buf, 0x3C, 0x80)
    buf[0x80:0x84] = b"PE\x00\x00"
    opt_sz = 112 if pe32_plus else 96
    chars = 0x2000 if is_dll else 0x0022
    struct.pack_into("<HHIIIHH", buf, 0x84, machine, 1, 0, 0, 0, opt_sz, chars)
    magic = 0x20B if pe32_plus else 0x10B
    struct.pack_into("<H", buf, 0x98, magic)
    struct.pack_into("<H", buf, 0x98 + 68, 2)  # IMAGE_SUBSYSTEM_WINDOWS_GUI
    return bytes(buf)


class TestPcPort(unittest.TestCase):
    def test_parse_pe64_and_pe32(self) -> None:
        pe64 = parse_pe_header(_make_pe(0x8664, True, False))
        self.assertEqual(pe64.machine, "x86_64")
        self.assertEqual(pe64.bits, 64)
        self.assertFalse(pe64.is_dll)
        self.assertEqual(pe64.subsystem, 2)

        pe32 = parse_pe_header(_make_pe(0x014C, False, True))
        self.assertEqual(pe32.machine, "x86")
        self.assertEqual(pe32.bits, 32)
        self.assertTrue(pe32.is_dll)

        with self.assertRaises(PcPortError):
            parse_pe_header(b"not a PE file")

    def test_inspect_and_bundle_synthetic_pc_zip(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            zip_path = tmp / "pc.zip"
            exe_rel = str(PC_BUILD["executable_path"])
            root_prefix = exe_rel.split("/")[0]
            data_prefix = f"{root_prefix}/Granny_Remake_2026_Data"

            with zipfile.ZipFile(zip_path, "w") as zf:
                zf.writestr(exe_rel, _make_pe(0x8664, True, False))
                zf.writestr(f"{root_prefix}/UnityPlayer.dll", _make_pe(0x8664, True, True))
                zf.writestr(f"{root_prefix}/GameAssembly.dll", _make_pe(0x8664, True, True))
                zf.writestr(f"{data_prefix}/globalgamemanagers", b"\x00\x002022.3.50f1\x00")
                zf.writestr(f"{data_prefix}/level0", b"\x00" * 128)
                zf.writestr(f"{data_prefix}/sharedassets0.assets.resS", b"\x11" * 256)
                zf.writestr(f"{data_prefix}/boot.config", b"gfx-enable-gfx-jobs=1\nwait-for-native-debugger=0\n")
                zf.writestr(f"{data_prefix}/app.info", b"Candy522\nGranny Remake 2026\n")
                zf.writestr(
                    f"{data_prefix}/ScriptingAssemblies.json",
                    b'{"names":["Assembly-CSharp.dll","Unity.TextMeshPro.dll"]}',
                )
                zf.writestr(f"{data_prefix}/StreamingAssets/intro.ogg", b"OggS" + b"\x00" * 32)
                zf.writestr(f"{data_prefix}/il2cpp_data/Metadata/global-metadata.dat", build_synthetic_metadata())

            rep = inspect_pc_build(zip_path)
            self.assertEqual(rep.executable, exe_rel)
            self.assertEqual(rep.pe["machine"], "x86_64")
            self.assertEqual(rep.unity_backend, "il2cpp")
            self.assertEqual(rep.unity_version, "2022.3.50f1")
            self.assertEqual(rep.data_dir, data_prefix)
            self.assertFalse(rep.il2cpp_metadata["likely_encrypted"])

            out_dir = tmp / "bundle"
            res = generate_pc_port_bundle(out_dir, pc_source=zip_path, extract_zip=True)
            self.assertTrue(res["extracted"])
            self.assertTrue((out_dir / "game" / exe_rel).is_file())
            self.assertTrue((out_dir / "gr26p-pc.desktop").is_file())

            for script in ("setup_chromebook_wine.sh", "launch_gr26p_pc.sh"):
                proc = subprocess.run(["bash", "-n", str(out_dir / script)], capture_output=True, text=True, check=False)
                self.assertEqual(proc.returncode, 0, proc.stderr)
            self.assertIn("MouseWarpOverride", (out_dir / "setup_chromebook_wine.sh").read_text(encoding="utf-8"))
            self.assertIn("GR26P_VIRTUAL_DESKTOP", (out_dir / "launch_gr26p_pc.sh").read_text(encoding="utf-8"))

            bd = breakdown_pc_build(zip_path)
            self.assertEqual(bd["categories"]["executable"]["count"], 1)
            self.assertEqual(bd["categories"]["native_runtime"]["count"], 2)
            self.assertEqual(bd["categories"]["metadata"]["count"], 1)
            self.assertEqual(bd["categories"]["unity_assets"]["count"], 2)
            self.assertEqual(bd["categories"]["streaming_data"]["count"], 2)
            self.assertEqual(bd["categories"]["config_and_misc"]["count"], 3)
            self.assertEqual(bd["boot_config"]["gfx-enable-gfx-jobs"], "1")
            self.assertEqual(bd["app_info"]["company"], "Candy522")
            self.assertEqual(bd["scripting_assemblies"], ["Assembly-CSharp.dll", "Unity.TextMeshPro.dll"])
            self.assertTrue(bd["port_plan"]["chromebook_runnable_via_wine"])
            self.assertTrue(bd["port_plan"]["unity_lab_compatible"])

            portable_dir = tmp / "portable"
            ext = extract_portable_assets(zip_path, portable_dir)
            self.assertEqual(ext["skipped_windows_binaries"], 3)
            self.assertEqual(ext["extracted_count"], 8)
            self.assertFalse((portable_dir / exe_rel).exists())
            self.assertTrue((portable_dir / f"{data_prefix}/level0").is_file())
            self.assertTrue((portable_dir / f"{data_prefix}/StreamingAssets/intro.ogg").is_file())
            self.assertEqual(classify_pc_entry("Game/UnityCrashHandler64.exe"), "native_runtime")
            self.assertEqual(classify_pc_entry("Game/Game_Data/Managed/Assembly-CSharp.dll"), "metadata")

            # CLI pc-breakdown --json
            cli = subprocess.run(
                ["python3", "-m", "gr26p", "pc-breakdown", str(zip_path), "--json"],
                capture_output=True,
                text=True,
                check=True,
            )
            self.assertIn("Unity.TextMeshPro.dll", cli.stdout)

    def test_zip_slip_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            for payload in ("../escape.txt", "../game_evil/boom.txt"):
                evil = tmp / "evil.zip"
                with zipfile.ZipFile(evil, "w") as zf:
                    zf.writestr(payload, b"boom")
                with self.assertRaises(PcPortError):
                    generate_pc_port_bundle(tmp / "out", pc_source=evil, extract_zip=True)
                with self.assertRaises(PcPortError):
                    extract_portable_assets(evil, tmp / "portable_evil")


if __name__ == "__main__":
    unittest.main()
