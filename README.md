# GR26P — Granny Remake 2026 Chromebook Porting Toolkit

Toolkit to make the **Granny Remake 2026 Mobile V.1.8.53** APK (from `gamejolt.com/games/grannyremake2026/1071536`) run cleanly on a **Chromebook** with **official Granny PC keyboard + mouse controls**.

> **Note:** Game Jolt also ships an official **PC V.1.7.7** build, while **Mobile V.1.8.53** is newer (adds Microphone Option and Lantern Mode). Because this repository does not redistribute proprietary game binaries, you supply your own legally downloaded APK file and patch it locally.

## Browser Porting Studio (`web/` — GitHub Pages)

Target URL: **`https://robloxgamee1231-ctrl.github.io/GR26P/`**

Use the zero-install, 100% client-side browser studio to inspect, pre-calibrate controls on a gameplay screenshot, patch, page-align, and WebCrypto APK v2-sign **Mobile V.1.8.53** directly inside Chrome on a Chromebook (no Linux terminal, `git clone`, or `bash` required). It also breaks down **PC V.1.7.7** archives via `Blob.slice` (categories, largest files, `boot.config`, `app.info`, `ScriptingAssemblies.json`, `StreamingAssets`, `global-metadata.dat`, Port Plan), exports JSON reports, and downloads the turnkey Chromebook Wine64/Box64 installer (`port_gr26p_pc_v177.sh`).

- Everything stays inside your browser tab (no uploads, zero external dependencies).
- The compiled `gr26p-bridge.dex` is bundled into the GitHub Pages artifact by `.github/workflows/build.yml` and fetched same-origin.
- Also includes **`web/play/`** (`/GR26P/play/`): an **original** zero-dependency 3D WebGL two-floor house-escape game built from scratch with official Granny PC controls (`WASD`, mouse Pointer Lock, `E`, `Space`, `F`, `C`, `R`, `L`, `M`, `Esc`), lantern lighting, bear traps, creaky boards, safe/lock puzzle progression, procedural Web Audio SFX, and Day 1–5 AI. It is clearly labeled as an original WebGL build, **not** Candy's compiled Game Jolt APK/EXE.
- Also includes **`web/unity/`** (`/GR26P/unity/`): a **client-side Unity Port Lab** implementing pure-JS LZ4, LZMA1, `UnityFS` v6–v8 (`Blob.slice` lazy blocks), `SerializedFile` v15–v22+ with recursive `TypeTree` deserialization, `Mesh` WebGL viewer + `.obj` export, `Texture2D` decoders (`RGBA32`, `RGB24`, `ARGB32`, `BGRA32`, `Alpha8`, `RGB565`, `RGBA4444`, `ARGB4444`, `DXT1`, `DXT5` + WebGL GPU `ETC2`/`ASTC` mip-0 passthrough), `AudioClip` magic scanner, and unencrypted IL2CPP `global-metadata.dat` string/literal explorer — letting Chromebook users inspect/extract real assets from their own dropped APK/PC zip in Chrome while clearly reporting that compiled `libil2cpp.so` / `GameAssembly.dll` script bytecode cannot execute natively in WebGL without source.
- Note: GitHub's `github-pages` environment currently restricts deployment to `main`; merge the PR from `arena/a3229cba-gr26p` to `main` (or add the branch to the `github-pages` environment deployment policy) to publish updates live.


## Architecture

Instead of relying on fabricated `libil2cpp.so` offsets or fragile `apktool` resource rebuilds, `GR26P` uses:

1. **Pure-Python APK inspector & binary AXML repacker (`gr26p/`)** — zero external Python dependencies:
   - Reads and writes compiled Android binary `AndroidManifest.xml` directly (canonical `StringPool`, sorted `ResourceMap` and attribute order, UTF-8 and UTF-16LE support) so third-party SDK drawables never break builds.
   - Merges optional split APKs and strips `android:requiredSplitTypes` / `android:splitTypes`.
   - Applies Chromebook manifest fixes: `resizeableActivity="true"`, `screenOrientation="sensorLandscape"`, `isGame="true"`, `appCategory="0"` (game), relaxes blocking hardware `<uses-feature>` entries (`touchscreen`, `microphone`, `camera`, sensors, telephony, etc.) to `required="false"`, and ORs Chromebook resize/keyboard bits into `configChanges`.
   - Strips only v1 signature blocks (`MANIFEST.MF`, `*.SF`, `*.RSA`, `*.DSA`, `*.EC`, `SIG-*`, `stamp-cert-sha256`) while preserving `META-INF/services/*` (required by Kotlin coroutines / ServiceLoader).
   - Writes deterministic APKs with **4-byte aligned uncompressed `resources.arsc`** and **4096- or 16384-byte page-aligned uncompressed `.so` files** (compatible with ChromeOS ARCVM and Android 15+).
   - Inspects Unity version, Mono vs IL2CPP backend, `global-metadata.dat` header magic/version/encryption, and ELF32/ELF64 `.dynsym` exports (`il2cpp_*`) without external tools.
2. **Self-contained Android Java input bridge (`android-bridge/`)** — zero XML/resource IDs, zero smali edits:
   - Injected as `classes{N+1}.dex` and auto-initialized via a manifest `<provider android:name="com.gr26p.inputbridge.Gr26pInitProvider" android:exported="false" />`.
   - Wraps `Window.Callback` directly and synthesizes strict multi-touch `MotionEvent` streams onto `android.R.id.content` (avoiding recursion and preserving real multi-touch so WASD + mouse-look + action keys work simultaneously).
   - Uses Android API 26+ `View.requestPointerCapture()` inside an isolated helper class (`Gr26pPointerCaptureApi26`) for true relative FPS mouse-look with edge recentering, while remaining compatible down to API 21.
   - Includes a live drag-and-drop **`F2` HUD Calibration Overlay** drawn purely on `Canvas`, saving normalized coordinates to `gr26p_keymap.json` in external app files.

## Granny PC Controls Mapping

| Action | Key / Input | Notes |
| --- | --- | --- |
| Move | `W` `A` `S` `D` (or Arrow keys) | Analog virtual joystick drag (normalized diagonals) |
| Look around | Mouse / Trackpad (when locked) | Relative FPS mouse-look with automatic edge recentering |
| Pickup / Interact | `E` | Hold-capable touch slot |
| Drop item | `Space` | Timed tap (75 ms) |
| Use / Place / Disarm trap | `F` | Hold-capable touch slot |
| Crouch / Stand | `C` (alt: `Left Ctrl`) | Timed tap (75 ms) |
| Hide / Unhide | `R` | Timed tap (75 ms) |
| Shoot / Spray | `Left Mouse Button` (when locked) | Hold-capable touch slot |
| Pause / Release mouse | `Escape` | Releases pointer capture, clears held keys, taps Pause |
| Lantern toggle (V.1.8.53) | `L` | Optional extra slot — position calibrated with `F2` |
| Mic toggle (V.1.8.53) | `M` | Optional extra slot — position calibrated with `F2` |
| Lock / Unlock mouse | `Tab` or `F1` | Keeps main menus clickable until locked |
| Live HUD calibrator | `F2` | Drag dots onto real HUD buttons, adjust sensitivity, save |
| Hide / Show status pill | `F3` | Toggles top-left indicator pill |

Default normalized screen coordinates in `presets/granny_pc_default.json` are **unverified placeholders** — calibrate them once in-game using `F2`.

## Verified Game Jolt Builds (`game_id=1071536`, Engine: Unity)

- **PC V.1.7.7** (`granny-remake-2026-pc-v.1.77.zip`, `594,077,947` bytes) — executable `Granny Remake 2026 PC V.1.77/Granny_Remake_2026.exe` (Windows 64-bit). Runs on Chromebook Linux (Crostini) via Wine64 (x86_64) or Box64+Wine64 (ARM64) with native PC controls.
- **Mobile V.1.8.53** (`granny-rmake-2026-mobile-1.853.apk`, `249,021,593` bytes) — single APK (adds Microphone Option and Lantern Mode). Runs inside ChromeOS Android (ARCVM) with the injected `GR26P` PC-controls input bridge.

Use `bash scripts/port_on_chromebook.sh` to auto-discover downloaded files in `./`, `~/Downloads`, or `/mnt/chromeos/MyFiles/Downloads`, try PC V.1.7.7 first (Wine/Box64 + ChromeOS app launcher entry), or fall back automatically to Mobile V.1.8.53 (auto-downloads and SHA-256-verifies `gr26p-bridge.dex` from the `bridge-latest` prerelease, installs `apksigner`/`adb` on Crostini if missing, patches, aligns, signs, verifies, and installs via `adb` when connected).

## Quick Start

### 1. Run tests & inspect your APK (Python 3.10+, zero pip deps)

```bash
python3 -m unittest discover -s tests -v
python3 -m gr26p inspect /path/to/granny-remake-2026.apk
```

If you downloaded split APKs (e.g. `base.apk` + `split_config.arm64_v8a.apk`):

```bash
python3 -m gr26p inspect base.apk --splits split_config.arm64_v8a.apk
```

### 2. Build the Android input bridge DEX

Download `gr26p-bridge.dex` from the GitHub Actions `Build and Test GR26P` workflow artifact, **or** compile locally with JDK 8+ and Android SDK (platform 34 + build-tools 34.0.0):

```bash
ANDROID_HOME=/path/to/Android/Sdk bash android-bridge/build.sh
# outputs: android-bridge/build/gr26p-bridge.dex
```

### 3. Patch, align, and sign the APK

```bash
python3 -m gr26p patch /path/to/granny-remake-2026.apk \
  -o dist/granny-remake-2026-chromebook.apk \
  --bridge-dex android-bridge/build/gr26p-bridge.dex \
  --include-default-keymap \
  --sign
```

Add `--splits split_config.arm64_v8a.apk ...` if patching a split bundle, or `--so-align 4096` if needed for older devices (`16384` is default and satisfies both 4 KB and 16 KB page sizes). If `apksigner` is not installed locally, omit `--sign` and sign the aligned output APK with:

```bash
apksigner sign --ks debug.jks --ks-pass pass:android dist/granny-remake-2026-chromebook.apk
```

Verify the result:

```bash
python3 -m gr26p verify-apk dist/granny-remake-2026-chromebook.apk --require-bridge
```

### 4. Install on Chromebook and calibrate

On a Chromebook with Linux (Crostini) + ADB debugging enabled (or Developer Mode):

```bash
adb install -r dist/granny-remake-2026-chromebook.apk
```

Launch the game, start a run so the touch buttons are visible, press **`F2`**, drag each target onto its HUD button, tune sensitivity, tap **`SAVE`**, then **`DONE`**. Press **`Tab`** (or **`F1`**) to lock the mouse and play with PC controls.

For optional direct Unity IL2CPP/Mono hooking once you have the APK, see [`docs/RE_RECIPE.md`](docs/RE_RECIPE.md).

## CLI Commands

- `gr26p game-info [--json]`
- `gr26p discover [dirs ...] [--json]`
- `gr26p pc-inspect <pc.zip|dir> [--json]`
- `gr26p pc-breakdown <pc.zip|dir> [--extract-portable <dir>] [--json]`
- `gr26p pc-port -o <dir> [--source <pc.zip|dir>] [--extract] [--width 1280] [--height 720]`
- `gr26p inspect <apk> [--splits ...] [--json]`
- `gr26p patch <apk> -o <out.apk> [--splits ...] [--bridge-dex <dex>] [--keymap <json> | --include-default-keymap] [--sign] [--dry-run]`
- `gr26p verify-apk <apk> [--so-align 16384] [--require-bridge]`
- `gr26p extract-unity-info <apk> --out-dir <dir>`
- `gr26p validate-keymap <json>`
- `gr26p generate-keymap -o <json>`
- `gr26p adb-status` / `gr26p adb-screenshot -o shot.png` / `gr26p adb-push-keymap <json> --package <pkg>`
