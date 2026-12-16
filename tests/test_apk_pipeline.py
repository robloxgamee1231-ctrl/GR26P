"""End-to-end synthetic Unity APK pipeline test: inspect -> patch (+ split merge) -> verify-apk -> extract."""

from __future__ import annotations

from pathlib import Path
import struct
import tempfile
import unittest
import zipfile

from gr26p.axml import encode_axml
from gr26p.cli import main as cli_main
from gr26p.inspector import check_apk_alignment, entry_data_offset, inspect_apk
from gr26p.keymap import default_preset_path
from gr26p.repacker import PatchOptions, patch_apk
from tests.test_axml import make_sample_manifest
from tests.test_elf_and_unity import build_synthetic_elf64, build_synthetic_metadata


def _fake_dex() -> bytes:
    header = bytearray(112)
    header[:8] = b"dex\n035\x00"
    struct.pack_into("<I", header, 32, len(header))
    return bytes(header)


def _create_synthetic_bundle(tmpdir: Path) -> tuple[Path, Path]:
    base = tmpdir / "base.apk"
    split = tmpdir / "split_arm64.apk"

    manifest = encode_axml(make_sample_manifest(utf8=True, package="com.candygame2.test"))
    unityfs = b"UnityFS\x00" + struct.pack(">I", 8) + b"5.x.x\x002022.3.50f1\x00"
    metadata = build_synthetic_metadata()
    elf_il2cpp = build_synthetic_elf64(
        exports=["il2cpp_init", "il2cpp_domain_get", "il2cpp_runtime_invoke"],
        imports=["dlsym"],
        needed=["libc.so", "liblog.so"],
    )

    with zipfile.ZipFile(base, "w") as zf:
        zf.writestr("AndroidManifest.xml", manifest, compress_type=zipfile.ZIP_DEFLATED)
        # Minimal valid RES_TABLE_TYPE (0x0002) with empty StringPool, intentionally deflated so repacker must store + 4B align it.
        empty_pool = struct.pack("<HHIIIIII", 0x0001, 28, 28, 0, 0, 0, 0, 0)
        valid_arsc = struct.pack("<HHI I", 0x0002, 12, 12 + len(empty_pool), 0) + empty_pool
        zf.writestr("resources.arsc", valid_arsc, compress_type=zipfile.ZIP_DEFLATED)
        zf.writestr("classes.dex", _fake_dex(), compress_type=zipfile.ZIP_STORED)
        zf.writestr("assets/bin/Data/data.unity3d", unityfs, compress_type=zipfile.ZIP_STORED)
        zf.writestr("assets/bin/Data/Managed/Metadata/global-metadata.dat", metadata, compress_type=zipfile.ZIP_DEFLATED)
        # v1 signature files + stamp cert (must be stripped)
        zf.writestr("META-INF/MANIFEST.MF", b"Manifest-Version: 1.0\r\n")
        zf.writestr("META-INF/CERT.SF", b"Signature-Version: 1.0\r\n")
        zf.writestr("META-INF/CERT.RSA", b"fake-rsa")
        zf.writestr("stamp-cert-sha256", b"fake-stamp")
        # ServiceLoader entry (MUST survive!)
        zf.writestr("META-INF/services/kotlinx.coroutines.CoroutineExceptionHandler", b"demo.Handler\n")

    with zipfile.ZipFile(split, "w") as zf:
        zf.writestr("AndroidManifest.xml", b"split-manifest")
        zf.writestr("lib/arm64-v8a/libil2cpp.so", elf_il2cpp, compress_type=zipfile.ZIP_STORED)
        zf.writestr("lib/arm64-v8a/libunity.so", b"\x7fELFdummy", compress_type=zipfile.ZIP_STORED)
        zf.writestr("META-INF/CERT.RSA", b"split-rsa")

    return base, split


class TestApkPipeline(unittest.TestCase):
    def test_full_inspect_patch_verify_and_extract(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            base, split = _create_synthetic_bundle(tmp)
            bridge_dex = tmp / "gr26p-bridge.dex"
            bridge_dex.write_bytes(_fake_dex())
            out_apk = tmp / "patched.apk"

            before = inspect_apk(base, [split], so_align=16384)
            self.assertEqual(before.unity_backend, "il2cpp")
            self.assertEqual(before.unity_version, "2022.3.50f1")
            self.assertTrue(before.has_arm64)
            self.assertFalse(before.has_x86_64)
            self.assertEqual(before.il2cpp_elf["il2cpp_export_count"], 3)
            self.assertTrue(before.alignment_issues)  # compressed resources.arsc
            self.assertFalse(before.gr26p_bridge_detected)

            res = patch_apk(
                base,
                PatchOptions(
                    output_apk=out_apk,
                    split_apks=[split],
                    bridge_dex=bridge_dex,
                    keymap_path=default_preset_path(),
                    so_align=16384,
                ),
            )
            self.assertEqual(res.injected_dex_entry, "classes2.dex")
            self.assertEqual(res.injected_keymap_entry, "assets/gr26p_keymap.json")
            self.assertEqual(res.merged_split_entries, 2)
            self.assertIn("META-INF/services/kotlinx.coroutines.CoroutineExceptionHandler", res.preserved_service_entries)

            with zipfile.ZipFile(out_apk, "r") as zf:
                names = set(zf.namelist())
                self.assertIn("classes.dex", names)
                self.assertIn("classes2.dex", names)
                self.assertIn("lib/arm64-v8a/libil2cpp.so", names)
                self.assertIn("assets/gr26p_keymap.json", names)
                self.assertIn("META-INF/services/kotlinx.coroutines.CoroutineExceptionHandler", names)
                self.assertNotIn("META-INF/CERT.RSA", names)
                self.assertNotIn("META-INF/CERT.SF", names)
                self.assertNotIn("META-INF/MANIFEST.MF", names)
                self.assertNotIn("stamp-cert-sha256", names)

                self.assertEqual(check_apk_alignment(zf, so_align=16384), [])
                arsc = zf.getinfo("resources.arsc")
                self.assertEqual(arsc.compress_type, zipfile.ZIP_STORED)
                self.assertEqual(entry_data_offset(zf, arsc) % 4, 0)
                so_info = zf.getinfo("lib/arm64-v8a/libil2cpp.so")
                self.assertEqual(so_info.compress_type, zipfile.ZIP_STORED)
                self.assertEqual(entry_data_offset(zf, so_info) % 16384, 0)

            after = inspect_apk(out_apk, so_align=16384)
            self.assertTrue(after.gr26p_bridge_detected)
            self.assertIsNone(after.manifest["requiredSplitTypes"])
            self.assertEqual(after.manifest["launcher"]["screenOrientation"], 6)
            self.assertTrue(after.manifest["launcher"]["resizeableActivity"])
            self.assertEqual(after.manifest["application"]["appCategory"], 0)
            self.assertEqual(after.alignment_issues, [])

            # Verify CLI commands exit 0
            self.assertEqual(cli_main(["verify-apk", str(out_apk), "--so-align", "16384", "--require-bridge"]), 0)
            ext_dir = tmp / "re_out"
            self.assertEqual(cli_main(["extract-unity-info", str(out_apk), "--out-dir", str(ext_dir)]), 0)
            self.assertTrue((ext_dir / "global-metadata.dat").is_file())
            self.assertTrue((ext_dir / "libil2cpp_arm64-v8a.so").is_file())
            self.assertTrue((ext_dir / "AndroidManifest.preview.xml").is_file())


if __name__ == "__main__":
    unittest.main()
