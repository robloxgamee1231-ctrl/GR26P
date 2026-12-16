#!/usr/bin/env bash
set -euo pipefail

# Turnkey Chromebook porting runner for Granny Remake 2026 (gamejolt.com/games/grannyremake2026/1071536).
# 1. Auto-discovers downloaded PC V.1.7.7 zip or Mobile V.1.8.53 APK across ./, ~/Downloads, and ChromeOS Files.
# 2. Tries PC V.1.7.7 first (Wine/Box64 inside Crostini Linux + ChromeOS launcher entry + native PC controls).
# 3. If PC zip is missing or PC setup fails, falls back automatically to Mobile V.1.8.53 APK port
#    (auto-fetches our compiled gr26p-bridge.dex with SHA-256 verification, patches, aligns, signs, verifies,
#    and installs via adb if a Chromebook/Android device is connected).

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BRIDGE_DEX="${REPO_ROOT}/android-bridge/build/gr26p-bridge.dex"
RELEASE_BASE="https://github.com/robloxgamee1231-ctrl/GR26P/releases/download/bridge-latest"

export PYTHONPATH="${REPO_ROOT}${PYTHONPATH:+:${PYTHONPATH}}"

PC_ZIP="${1:-}"
MOBILE_APK="${2:-}"

if [[ -z "${PC_ZIP}" || -z "${MOBILE_APK}" ]]; then
  DISCOVER_JSON="$(python3 -m gr26p discover --json 2>/dev/null || true)"
  if [[ -n "${DISCOVER_JSON}" ]]; then
    if [[ -z "${PC_ZIP}" ]]; then
      PC_ZIP="$(python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); print(d.get("pc_zip") or "")' <<< "${DISCOVER_JSON}")"
    fi
    if [[ -z "${MOBILE_APK}" ]]; then
      MOBILE_APK="$(python3 -c 'import json,sys; d=json.loads(sys.stdin.read()); print(d.get("mobile_apk") or "")' <<< "${DISCOVER_JSON}")"
    fi
  fi
fi

try_pc_port() {
  local pc_src="$1"
  local out_pc="${REPO_ROOT}/dist/gr26p-pc-chromebook"
  echo "=== [PC] Inspecting ${pc_src} ==="
  python3 -m gr26p pc-inspect "${pc_src}"
  echo "=== [PC] Extracting & generating Wine/Box64 Chromebook launcher bundle ==="
  python3 -m gr26p pc-port --source "${pc_src}" --extract -o "${out_pc}"

  # Register inside ChromeOS Linux Apps launcher menu.
  local apps_dir="${HOME}/.local/share/applications"
  mkdir -p "${apps_dir}"
  cp -f "${out_pc}/gr26p-pc.desktop" "${apps_dir}/gr26p-pc.desktop"
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "${apps_dir}" || true

  echo "=== [PC] Checking/installing Wine or Box64 runtime ==="
  bash "${out_pc}/setup_chromebook_wine.sh"

  if ! command -v wine64 >/dev/null 2>&1 && ! command -v wine >/dev/null 2>&1; then
    echo "WARN: Wine is unavailable on this Chromebook; falling back if Mobile APK is present." >&2
    return 1
  fi
  echo "PC V.1.7.7 ready: ${out_pc}/launch_gr26p_pc.sh (also added to ChromeOS Linux Apps launcher)."
  echo "Troubleshooting flags: GR26P_SOFTWARE_GL=1 GR26P_FORCE_GLCORE=1 bash ${out_pc}/launch_gr26p_pc.sh"
  return 0
}

fetch_bridge_dex() {
  if [[ -f "${BRIDGE_DEX}" ]]; then
    return 0
  fi
  mkdir -p "$(dirname "${BRIDGE_DEX}")"
  if command -v curl >/dev/null 2>&1; then
    echo "=== [Mobile] Downloading compiled gr26p-bridge.dex from GitHub release bridge-latest ==="
    if curl -fSL "${RELEASE_BASE}/gr26p-bridge.dex" -o "${BRIDGE_DEX}.tmp"; then
      if curl -fSL "${RELEASE_BASE}/gr26p-bridge.dex.sha256" -o "${BRIDGE_DEX}.sha256.tmp"; then
        local expected actual
        expected="$(awk '{print $1}' "${BRIDGE_DEX}.sha256.tmp")"
        actual="$(sha256sum "${BRIDGE_DEX}.tmp" | awk '{print $1}')"
        rm -f "${BRIDGE_DEX}.sha256.tmp"
        if [[ -n "${expected}" && "${expected}" != "${actual}" ]]; then
          rm -f "${BRIDGE_DEX}.tmp"
          echo "ERROR: SHA-256 mismatch on downloaded gr26p-bridge.dex (expected ${expected}, got ${actual})" >&2
          return 1
        fi
      fi
      mv -f "${BRIDGE_DEX}.tmp" "${BRIDGE_DEX}"
      return 0
    fi
    rm -f "${BRIDGE_DEX}.tmp" "${BRIDGE_DEX}.sha256.tmp"
  fi
  echo "=== [Mobile] Prebuilt DEX unavailable; compiling locally via android-bridge/build.sh ==="
  bash "${REPO_ROOT}/android-bridge/build.sh"
}

ensure_apk_tools() {
  if command -v apksigner >/dev/null 2>&1 && command -v keytool >/dev/null 2>&1; then
    return 0
  fi
  if command -v apt-get >/dev/null 2>&1; then
    echo "=== [Mobile] Installing apksigner, default-jre-headless, and adb via apt ==="
    sudo apt-get update && sudo apt-get install -y apksigner default-jre-headless adb || true
  fi
}

run_mobile_port() {
  local apk_src="$1"
  local out_apk="${REPO_ROOT}/dist/granny-remake-2026-chromebook.apk"
  echo "=== [Mobile] Inspecting ${apk_src} ==="
  python3 -m gr26p inspect "${apk_src}"
  fetch_bridge_dex
  ensure_apk_tools

  echo "=== [Mobile] Patching, page-aligning, and signing APK ==="
  python3 -m gr26p patch "${apk_src}" \
    -o "${out_apk}" \
    --bridge-dex "${BRIDGE_DEX}" \
    --include-default-keymap \
    --sign

  echo "=== [Mobile] Verifying patched APK ==="
  python3 -m gr26p verify-apk "${out_apk}" --require-bridge
  echo "Patched APK ready: ${out_apk}"

  if command -v adb >/dev/null 2>&1; then
    local dev_count
    dev_count="$(adb devices | awk 'NR>1 && $2=="device"{c++} END{print c+0}')"
    if [[ "${dev_count}" -ge 1 ]]; then
      echo "=== [Mobile] Installing onto connected Chromebook/Android device via adb ==="
      adb install -r "${out_apk}"
      echo "Installed! Open the game, press F2 to calibrate HUD dots + SAVE, then Tab/F1 to lock mouse."
      return 0
    fi
  fi
  echo "Install when ready: adb install -r ${out_apk}"
  echo "In-game controls: F2 = calibrate HUD dots + SAVE, Tab/F1 = lock/unlock mouse, Esc = pause/cursor."
}

if [[ -n "${PC_ZIP}" && -f "${PC_ZIP}" ]]; then
  if try_pc_port "${PC_ZIP}"; then
    exit 0
  fi
fi

if [[ -n "${MOBILE_APK}" && -f "${MOBILE_APK}" ]]; then
  run_mobile_port "${MOBILE_APK}"
  exit 0
fi

echo "No Granny Remake 2026 PC zip or Mobile APK found in ./, ~/Downloads, or /mnt/chromeos/MyFiles/Downloads." >&2
echo "Download one from https://gamejolt.com/games/grannyremake2026/1071536 :" >&2
echo "  PC V.1.7.7:      granny-remake-2026-pc-v.1.77.zip   (594077947 bytes)" >&2
echo "  Mobile V.1.8.53: granny-rmake-2026-mobile-1.853.apk (249021593 bytes)" >&2
echo "Then re-run: bash scripts/port_on_chromebook.sh" >&2
exit 1
