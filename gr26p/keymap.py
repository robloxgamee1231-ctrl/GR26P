"""Shared keymap schema, preset loader, and strict validator for GR26P."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

SUPPORTED_SCHEMA_VERSION = 1

VALID_KEY_NAMES: frozenset[str] = frozenset(
    {
        *(chr(c) for c in range(ord("A"), ord("Z") + 1)),
        *(chr(c) for c in range(ord("0"), ord("9") + 1)),
        *(f"F{i}" for i in range(1, 13)),
        "SPACE",
        "ESCAPE",
        "TAB",
        "ENTER",
        "BACKSPACE",
        "SHIFT_LEFT",
        "SHIFT_RIGHT",
        "CTRL_LEFT",
        "CTRL_RIGHT",
        "ALT_LEFT",
        "ALT_RIGHT",
        "UP",
        "DOWN",
        "LEFT",
        "RIGHT",
        "MOUSE_LEFT",
        "MOUSE_RIGHT",
        "MOUSE_MIDDLE",
    }
)


class KeymapError(ValueError):
    """Raised when a keymap JSON fails schema or bounds validation."""


def _is_finite_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def _check_unit_float(value: Any, label: str, *, allow_zero: bool = True, allow_one: bool = True) -> None:
    if not _is_finite_number(value):
        raise KeymapError(f"{label} must be a finite number")
    lo_ok = value >= 0.0 if allow_zero else value > 0.0
    hi_ok = value <= 1.0 if allow_one else value < 1.0
    if not (lo_ok and hi_ok):
        raise KeymapError(f"{label} ({value}) must be within [0.0, 1.0]")


def validate_keymap(data: dict[str, Any]) -> list[str]:
    """Validate a keymap dict and return a list of warnings (raises KeymapError on errors)."""
    if not isinstance(data, dict):
        raise KeymapError("Keymap root must be a JSON object")
    warnings: list[str] = []

    sv = data.get("schema_version")
    if sv != SUPPORTED_SCHEMA_VERSION:
        raise KeymapError(f"Unsupported schema_version: {sv!r} (expected {SUPPORTED_SCHEMA_VERSION})")

    if not isinstance(data.get("profile_name"), str) or not data["profile_name"].strip():
        raise KeymapError("profile_name must be a non-empty string")

    if not data.get("calibrated", False):
        warnings.append("Keymap is marked calibrated=false; calibrate button positions in-game with F2.")

    mouse = data.get("mouse")
    if not isinstance(mouse, dict):
        raise KeymapError("mouse section is required")
    for k in ("sensitivity_x", "sensitivity_y"):
        v = mouse.get(k)
        if not _is_finite_number(v) or not (0.05 <= float(v) <= 20.0):
            raise KeymapError(f"mouse.{k} must be a finite number in [0.05, 20.0]")
    lz = mouse.get("look_zone")
    if not isinstance(lz, dict):
        raise KeymapError("mouse.look_zone must be an object")
    for edge in ("left", "top", "right", "bottom"):
        _check_unit_float(lz.get(edge), f"mouse.look_zone.{edge}")
    if lz["left"] >= lz["right"] or lz["top"] >= lz["bottom"]:
        raise KeymapError("mouse.look_zone must satisfy left < right and top < bottom")
    margin = mouse.get("recenter_margin", 0.04)
    _check_unit_float(margin, "mouse.recenter_margin")
    if float(margin) * 2 >= min(lz["right"] - lz["left"], lz["bottom"] - lz["top"]):
        raise KeymapError("mouse.recenter_margin is too large for the look_zone dimensions")

    joy = data.get("joystick")
    if not isinstance(joy, dict):
        raise KeymapError("joystick section is required")
    _check_unit_float(joy.get("center_x"), "joystick.center_x")
    _check_unit_float(joy.get("center_y"), "joystick.center_y")
    radius = joy.get("radius")
    if not _is_finite_number(radius) or not (0.02 <= float(radius) <= 0.45):
        raise KeymapError("joystick.radius must be in [0.02, 0.45]")
    dz = joy.get("deadzone", 0.08)
    if not _is_finite_number(dz) or not (0.0 <= float(dz) <= 0.5):
        raise KeymapError("joystick.deadzone must be in [0.0, 0.5]")

    buttons = data.get("buttons")
    if not isinstance(buttons, list) or not buttons:
        raise KeymapError("buttons must be a non-empty array")
    if len(buttons) > 14:
        # Leave pointer slots for joystick (0) and look (1) inside Android's practical multi-touch budget.
        raise KeymapError(f"Too many buttons ({len(buttons)}); maximum is 14")

    seen_ids: set[str] = set()
    seen_keys: dict[str, str] = {}
    for idx, btn in enumerate(buttons):
        if not isinstance(btn, dict):
            raise KeymapError(f"buttons[{idx}] must be an object")
        bid = btn.get("id")
        if not isinstance(bid, str) or not bid.strip():
            raise KeymapError(f"buttons[{idx}].id must be a non-empty string")
        if bid in seen_ids:
            raise KeymapError(f"Duplicate button id: {bid!r}")
        seen_ids.add(bid)

        _check_unit_float(btn.get("x"), f"buttons[{bid}].x")
        _check_unit_float(btn.get("y"), f"buttons[{bid}].y")

        keys = btn.get("keys")
        if not isinstance(keys, list) or not keys:
            raise KeymapError(f"buttons[{bid}].keys must be a non-empty array")
        for key in keys:
            if not isinstance(key, str) or key.upper() not in VALID_KEY_NAMES:
                raise KeymapError(f"buttons[{bid}] has unknown key name: {key!r}")
            ku = key.upper()
            if ku in seen_keys:
                raise KeymapError(f"Key {ku} is bound to both {seen_keys[ku]!r} and {bid!r}")
            seen_keys[ku] = bid
        if not btn.get("verified_position", False):
            warnings.append(f"Button {bid!r} position is unverified (calibrate with F2).")

    overlay = data.get("overlay")
    if not isinstance(overlay, dict):
        raise KeymapError("overlay section is required")
    for k in ("toggle_cursor_key", "toggle_cursor_alt_key", "calibrate_key", "toggle_hud_key"):
        val = overlay.get(k)
        if not isinstance(val, str) or val.upper() not in VALID_KEY_NAMES:
            raise KeymapError(f"overlay.{k} has unknown key name: {val!r}")
        if val.upper() in seen_keys:
            raise KeymapError(f"overlay.{k} ({val.upper()}) conflicts with button {seen_keys[val.upper()]!r}")

    return warnings


def default_preset_path() -> Path:
    return Path(__file__).resolve().parent.parent / "presets" / "granny_pc_default.json"


def load_keymap(path: Path) -> tuple[dict[str, Any], list[str]]:
    raw = json.loads(path.read_text(encoding="utf-8"))
    warnings = validate_keymap(raw)
    return raw, warnings
