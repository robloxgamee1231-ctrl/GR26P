#!/usr/bin/env bash
set -euo pipefail

# Turnkey Chromebook porting driver for Granny Remake 2026 (gamejolt.com/games/grannyremake2026/1071536).
# Tries the PC V.1.7.7 build first (Wine/Box64 inside Crostini Linux with native PC controls),
# and falls back to the Mobile V.1.8.53 APK port (Chromebook manifest patches + GR26P input bridge).

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PC_ZIP="${1:-${REPO_ROOT}/granny-remake-2026-pc-v.1.77.zip}"
MOBILE_APK="${2:-${REPO_ROOT}/granny-rmake-2026-mobile-1.853.apk}"
BRIDGE_DEX="${REPO_ROOT}/android-bridge/build/gr26p-bridge.dex"

export PYTHONPATH="${REPO_ROOT}${PYTHONPATH:+:${PYTHONPATH}}"

if [[ -f "${PC_ZIP}" ]]; then
  echo "=== [1/2] Found PC build: ${PC_ZIP} ==="
  python3 -m gr26p pc-inspect "${PC_ZIP}"
  OUT_PC="${REPO_ROOT}/dist/gr26p-pc-chromebook"
  echo "=== [2/2] Generating & extracting Chromebook Wine/Box64 bundle ==="
  python3 -m gr26p pc-port --source "${PC_ZIP}" --extract -o "${OUT_PC}"
  echo "PC bundle ready at ${OUT_PC}"
  echo "Run: bash ${OUT_PC}/setup_chromebook_wine.sh && bash ${OUT_PC}/launch_gr26p_pc.sh"
  exit 0
fi

if [[ -f "${MOBILE_APK}" ]]; then
  echo "=== [1/3] PC zip not found; using Mobile APK: ${MOBILE_APK} ==="
  python3 -m gr26p inspect "${MOBILE_APK}"
  if [[ ! -f "${BRIDGE_DEX}" ]]; then
    echo "=== Building gr26p-bridge.dex ==="
    bash "${REPO_ROOT}/android-bridge/build.sh"
  fi
  OUT_APK="${REPO_ROOT}/dist/granny-remake-2026-chromebook.apk"
  echo "=== [2/3] Patching, aligning, and signing APK ==="
  python3 -m gr26p patch "${MOBILE_APK}" \
    -o "${OUT_APK}" \
    --bridge-dex "${BRIDGE_DEX}" \
    --include-default-keymap \
    --sign
  echo "=== [3/3] Verifying patched APK ==="
  python3 -m gr26p verify-apk "${OUT_APK}" --require-bridge
  echo "Patched APK ready at ${OUT_APK}"
  echo "Install on Chromebook: adb install -r ${OUT_APK}"
  exit 0
fi

echo "Neither PC zip nor Mobile APK found in ${REPO_ROOT}."
echo "Download one from https://gamejolt.com/games/grannyremake2026/1071536 :"
echo "  PC V.1.7.7:     granny-remake-2026-pc-v.1.77.zip   (594077947 bytes)"
echo "  Mobile V.1.8.53: granny-rmake-2026-mobile-1.853.apk (249021593 bytes)"
echo "Then re-run: bash scripts/port_on_chromebook.sh [path-to-pc.zip] [path-to-mobile.apk]"
exit 1
