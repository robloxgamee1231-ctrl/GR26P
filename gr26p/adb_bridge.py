"""Optional ADB helper for Chromebook ARCVM calibration screenshots and device checks.

Does NOT replace the in-process Java input bridge for FPS mouse-look (adb shell input
cannot sustain low-latency relative mouse movement); use it to inspect the Chromebook,
capture a reference screenshot for offline keymap tuning, or install the patched APK.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import shutil
import subprocess
from typing import Optional


@dataclass
class AdbDeviceStatus:
    adb_found: bool
    devices: list[str]
    error: Optional[str] = None


def check_adb_devices() -> AdbDeviceStatus:
    adb = shutil.which("adb")
    if not adb:
        return AdbDeviceStatus(adb_found=False, devices=[], error="adb not found in PATH")
    proc = subprocess.run([adb, "devices"], capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        return AdbDeviceStatus(adb_found=True, devices=[], error=proc.stderr.strip() or "adb devices failed")
    devices: list[str] = []
    for line in proc.stdout.splitlines()[1:]:
        parts = line.strip().split()
        if len(parts) >= 2 and parts[1] == "device":
            devices.append(parts[0])
    return AdbDeviceStatus(adb_found=True, devices=devices)


def pull_screenshot(out_path: Path, serial: Optional[str] = None) -> tuple[bool, str]:
    adb = shutil.which("adb")
    if not adb:
        return False, "adb not found in PATH"
    cmd = [adb]
    if serial:
        cmd.extend(["-s", serial])
    cmd.extend(["exec-out", "screencap", "-p"])
    proc = subprocess.run(cmd, capture_output=True, check=False)
    if proc.returncode != 0 or not proc.stdout.startswith(b"\x89PNG"):
        return False, f"screencap failed (exit {proc.returncode}): {proc.stderr.decode('utf-8', errors='replace').strip()}"
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_bytes(proc.stdout)
    return True, f"Saved screenshot ({len(proc.stdout)} bytes) to {out_path}"


def push_keymap(keymap_path: Path, package_name: str, serial: Optional[str] = None) -> tuple[bool, str]:
    adb = shutil.which("adb")
    if not adb:
        return False, "adb not found in PATH"
    target = f"/sdcard/Android/data/{package_name}/files/gr26p_keymap.json"
    cmd = [adb]
    if serial:
        cmd.extend(["-s", serial])
    cmd.extend(["push", str(keymap_path), target])
    proc = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        return False, f"adb push failed (exit {proc.returncode}): {proc.stderr.strip()}"
    return True, f"Pushed keymap to {target}"
