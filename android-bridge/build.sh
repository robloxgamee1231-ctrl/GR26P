#!/usr/bin/env bash
set -euo pipefail

# Builds android-bridge/build/gr26p-bridge.dex using javac + d8 against android.jar.
# Requires: JDK 8+ (javac, jar) and Android SDK (platforms/android-34/android.jar, build-tools/*/d8).

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${ROOT_DIR}/build"
CLS_DIR="${OUT_DIR}/classes"

SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-${HOME}/Android/Sdk}}"
ANDROID_JAR="${ANDROID_JAR:-}"

if [[ -z "${ANDROID_JAR}" ]]; then
  for api in 35 34 33 32 31 30; do
    cand="${SDK_ROOT}/platforms/android-${api}/android.jar"
    if [[ -f "${cand}" ]]; then
      ANDROID_JAR="${cand}"
      break
    fi
  done
fi

if [[ -z "${ANDROID_JAR}" || ! -f "${ANDROID_JAR}" ]]; then
  echo "ERROR: android.jar not found. Set ANDROID_HOME or ANDROID_JAR." >&2
  exit 1
fi

D8_BIN="${D8_BIN:-$(command -v d8 || true)}"
if [[ -z "${D8_BIN}" && -d "${SDK_ROOT}/build-tools" ]]; then
  D8_BIN="$(find "${SDK_ROOT}/build-tools" -maxdepth 2 -name d8 | sort -V | tail -n 1 || true)"
fi
if [[ -z "${D8_BIN}" || ! -x "${D8_BIN}" ]]; then
  echo "ERROR: d8 not found. Install Android build-tools or set D8_BIN." >&2
  exit 1
fi

rm -rf "${CLS_DIR}"
mkdir -p "${CLS_DIR}"

mapfile -t SOURCES < <(find "${ROOT_DIR}/src" -name '*.java' | sort)
if [[ "${#SOURCES[@]}" -eq 0 ]]; then
  echo "ERROR: No Java sources found under ${ROOT_DIR}/src" >&2
  exit 1
fi

echo "Compiling ${#SOURCES[@]} Java files against ${ANDROID_JAR}..."
javac -source 1.8 -target 1.8 -Xlint:deprecation -classpath "${ANDROID_JAR}" -d "${CLS_DIR}" "${SOURCES[@]}"

JAR_PATH="${OUT_DIR}/gr26p-bridge.jar"
jar cf "${JAR_PATH}" -C "${CLS_DIR}" .

echo "Dexing with ${D8_BIN} (min-api 21)..."
"${D8_BIN}" --min-api 21 --lib "${ANDROID_JAR}" --output "${OUT_DIR}" "${JAR_PATH}"
mv -f "${OUT_DIR}/classes.dex" "${OUT_DIR}/gr26p-bridge.dex"

echo "Built: ${OUT_DIR}/gr26p-bridge.dex"
ls -lh "${OUT_DIR}/gr26p-bridge.dex"
