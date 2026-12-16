"""Unit tests for GR26P keymap validation and preset integrity."""

from __future__ import annotations

import copy
import unittest

from gr26p.keymap import KeymapError, default_preset_path, load_keymap, validate_keymap


class TestKeymap(unittest.TestCase):
    def test_default_preset_is_valid_and_warns_uncalibrated(self) -> None:
        data, warns = load_keymap(default_preset_path())
        self.assertEqual(data["schema_version"], 1)
        self.assertFalse(data["calibrated"])
        self.assertTrue(any("calibrated=false" in w for w in warns))

    def test_rejects_out_of_range_coords(self) -> None:
        data, _ = load_keymap(default_preset_path())
        bad = copy.deepcopy(data)
        bad["buttons"][0]["x"] = 1.25
        with self.assertRaises(KeymapError):
            validate_keymap(bad)

    def test_rejects_duplicate_key_bindings(self) -> None:
        data, _ = load_keymap(default_preset_path())
        bad = copy.deepcopy(data)
        bad["buttons"][1]["keys"] = ["E"]
        with self.assertRaises(KeymapError):
            validate_keymap(bad)

    def test_rejects_overlay_key_conflict(self) -> None:
        data, _ = load_keymap(default_preset_path())
        bad = copy.deepcopy(data)
        bad["overlay"]["calibrate_key"] = "E"
        with self.assertRaises(KeymapError):
            validate_keymap(bad)

    def test_rejects_nan_sensitivity(self) -> None:
        data, _ = load_keymap(default_preset_path())
        bad = copy.deepcopy(data)
        bad["mouse"]["sensitivity_x"] = float("nan")
        with self.assertRaises(KeymapError):
            validate_keymap(bad)


if __name__ == "__main__":
    unittest.main()
