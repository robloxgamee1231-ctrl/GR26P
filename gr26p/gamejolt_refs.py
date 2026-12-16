"""Measured Game Jolt metadata for Granny Remake 2026 (game_id=1071536).

Source: https://gamejolt.com/site-api/web/discover/games/packages/1071536
Note: GR26P never downloads or redistributes proprietary game binaries. These constants
are used only to identify and sanity-check user-supplied archives/APKs locally.
"""

from __future__ import annotations

GAME_JOLT_URL = "https://gamejolt.com/games/grannyremake2026/1071536"
GAME_ID = 1071536
DEVELOPER = "Candy (@Candy522)"
ENGINE = "Unity"

PC_BUILD = {
    "package_id": 1093162,
    "release_id": 1484691,
    "build_id": 1974621,
    "version": "1.7.7",
    "filename": "granny-remake-2026-pc-v.1.77.zip",
    "filesize_bytes": 594077947,
    "executable_path": "Granny Remake 2026 PC V.1.77/Granny_Remake_2026.exe",
    "os": "windows_64",
    "notes": 'Adds "Restart" and "Restart when die" buttons; fixes issues.',
}

MOBILE_BUILD = {
    "package_id": 1093721,
    "release_id": 1491120,
    "build_id": 1984063,
    "version": "1.8.53",
    "filename": "granny-rmake-2026-mobile-1.853.apk",
    "filesize_bytes": 249021593,
    "os": "android",
    "notes": "V1.8.53 adds Microphone Option and Lantern Mode (single APK, not split).",
}
