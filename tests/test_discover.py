"""Unit tests for auto-discovery of downloaded Granny Remake 2026 archives."""

from __future__ import annotations

from pathlib import Path
import tempfile
import unittest

from gr26p.discover import discover_game_files
from gr26p.gamejolt_refs import MOBILE_BUILD, PC_BUILD


class TestDiscover(unittest.TestCase):
    def test_finds_pc_and_mobile_and_ignores_unrelated_or_patched(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            tmp = Path(td)
            (tmp / "random-app.apk").write_bytes(b"x")
            (tmp / "granny-remake-2026-chromebook.apk").write_bytes(b"patched")
            (tmp / "other.zip").write_bytes(b"z")
            pc_fuzzy = tmp / "granny_remake_2026_backup.zip"
            pc_fuzzy.write_bytes(b"zip1")
            pc_exact_name = tmp / str(PC_BUILD["filename"])
            pc_exact_name.write_bytes(b"zip2")
            mob_exact_name = tmp / str(MOBILE_BUILD["filename"])
            mob_exact_name.write_bytes(b"apk1")

            found = discover_game_files([tmp])
            self.assertEqual(found.pc_zip, str(pc_exact_name))
            self.assertFalse(found.pc_exact_match)  # dummy bytes != 594077947
            self.assertEqual(found.mobile_apk, str(mob_exact_name))
            self.assertFalse(found.mobile_exact_match)  # dummy bytes != 249021593

    def test_empty_dir_returns_none(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            found = discover_game_files([Path(td)])
            self.assertIsNone(found.pc_zip)
            self.assertIsNone(found.mobile_apk)


if __name__ == "__main__":
    unittest.main()
