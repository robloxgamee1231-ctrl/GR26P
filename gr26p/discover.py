"""Auto-discovery of user-downloaded Granny Remake 2026 PC zips and Mobile APKs."""

from __future__ import annotations

from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Optional

from gr26p.gamejolt_refs import MOBILE_BUILD, PC_BUILD


@dataclass
class DiscoveredBuilds:
    searched_dirs: list[str]
    pc_zip: Optional[str]
    pc_exact_match: bool
    mobile_apk: Optional[str]
    mobile_exact_match: bool

    def to_dict(self) -> dict[str, object]:
        return asdict(self)


def default_search_dirs(extra_dirs: Optional[list[Path]] = None) -> list[Path]:
    candidates: list[Path] = []
    if extra_dirs:
        candidates.extend(extra_dirs)
    candidates.extend(
        [
            Path.cwd(),
            Path.home() / "Downloads",
            Path("/mnt/chromeos/MyFiles/Downloads"),
            Path("/mnt/chromeos/MyFiles"),
        ]
    )
    seen: set[Path] = set()
    result: list[Path] = []
    for c in candidates:
        resolved = c.resolve() if c.exists() else c
        if resolved in seen:
            continue
        seen.add(resolved)
        if c.is_dir():
            result.append(c)
    return result


def _is_candidate_name(name: str, suffix: str) -> bool:
    low = name.lower()
    if not low.endswith(suffix):
        return False
    # Exclude our own outputs.
    if "chromebook" in low or "patched" in low or "ci-test" in low:
        return False
    return "granny" in low and ("2026" in low or "rmake" in low or "remake" in low)


def discover_game_files(extra_dirs: Optional[list[Path]] = None) -> DiscoveredBuilds:
    """Locate Granny Remake 2026 PC V.1.7.7 zip and/or Mobile V.1.8.53 APK on disk."""
    dirs = default_search_dirs(extra_dirs)
    pc_name = str(PC_BUILD["filename"]).lower()
    pc_size = int(PC_BUILD["filesize_bytes"])
    mob_name = str(MOBILE_BUILD["filename"]).lower()
    mob_size = int(MOBILE_BUILD["filesize_bytes"])

    pc_candidates: list[tuple[int, Path]] = []
    mob_candidates: list[tuple[int, Path]] = []

    for d in dirs:
        try:
            entries = sorted(d.iterdir())
        except OSError:
            continue
        for entry in entries:
            if not entry.is_file():
                continue
            low = entry.name.lower()
            try:
                sz = entry.stat().st_size
            except OSError:
                continue

            if low == pc_name or _is_candidate_name(entry.name, ".zip"):
                score = 0
                if low == pc_name:
                    score += 10
                if sz == pc_size:
                    score += 20
                pc_candidates.append((score, entry))
            elif low == mob_name or _is_candidate_name(entry.name, ".apk"):
                score = 0
                if low == mob_name:
                    score += 10
                if sz == mob_size:
                    score += 20
                mob_candidates.append((score, entry))

    pc_candidates.sort(key=lambda pair: (-pair[0], pair[1].name))
    mob_candidates.sort(key=lambda pair: (-pair[0], pair[1].name))

    pc_best = pc_candidates[0] if pc_candidates else None
    mob_best = mob_candidates[0] if mob_candidates else None

    return DiscoveredBuilds(
        searched_dirs=[str(d) for d in dirs],
        pc_zip=str(pc_best[1]) if pc_best else None,
        pc_exact_match=bool(pc_best and pc_best[1].stat().st_size == pc_size),
        mobile_apk=str(mob_best[1]) if mob_best else None,
        mobile_exact_match=bool(mob_best and mob_best[1].stat().st_size == mob_size),
    )
