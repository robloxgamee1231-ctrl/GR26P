# Direct Unity Hook Recipe (When You Have the Granny Remake 2026 APK)

This guide explains how to go beyond the offset-free `gr26p` input bridge and add native/managed hooks directly against the actual **Granny Remake 2026 Mobile V.1.8.53** binary from `https://gamejolt.com/games/grannyremake2026/1071536`.

> Status: No APK bytes were available in the build environment, so **no** offsets, class names, method signatures, or HUD coordinates from V.1.8.53 are hardcoded anywhere in this repository.

## 1. Inspect and extract the Unity artifacts

```bash
python3 -m gr26p inspect granny-remake-2026.apk
python3 -m gr26p extract-unity-info granny-remake-2026.apk --out-dir ./re_work
```

Check these outputs before picking a hook path:

1. **Package name & splits:** confirm the real `package` attribute (third-party sites report `com.CandyGame2.Granny_Remake_2026`, unverified against Game Jolt's binary) and check `requiredSplitTypes`.
2. **ABIs:** check whether `x86_64` is shipped or only `arm64-v8a` / `armeabi-v7a`. On Intel/AMD Chromebooks, ARM-only APKs rely on ChromeOS ARCVM binary translation (`libhoudini` / `libndk`).
3. **Unity backend:** `il2cpp` vs `mono`, plus `unity_version`.
4. **If IL2CPP:** check `global-metadata.dat` magic (`0xfab11baf`), version number, and `likely_encrypted`, and check `libil2cpp.so` `key_il2cpp_exports` (`il2cpp_init`, `il2cpp_domain_get`, `il2cpp_class_from_name`, `il2cpp_runtime_invoke`, `il2cpp_delegate_create`).

## 2. If backend is Unity Mono

1. Open `re_work/Assembly-CSharp.dll` in `ILSpy` / `dnSpyEx` / `ilspycmd`.
2. Search for player movement and interaction classes (look for strings matched by `gr26p inspect` or references to `UnityEngine.Input.GetAxis`, `CrossPlatformInputManager`, `SimpleTouchController`, `FixedJoystick`, or UI `Button.onClick`).
3. Locate the camera look component and confirm its coordinate axes (pitch/yaw order, clamping, degrees vs radians, sensitivity multiplier).
4. Optional direct patch: inject `UnityEngine.Input.GetKey` / `GetKeyDown` / `GetAxis("Mouse X")` calls or keep using the `gr26p` input bridge without modifying `Assembly-CSharp.dll`.

## 3. If backend is Unity IL2CPP

1. If `global-metadata.dat` has valid magic (`0xfab11baf`), run `Il2CppDumper`:
   ```bash
   Il2CppDumper re_work/libil2cpp_arm64-v8a.so re_work/global-metadata.dat re_work/dump
   ```
   If magic does not match, the metadata is scrambled/encrypted and must be dumped dynamically from memory after the app initializes.
2. Search `re_work/dump/dump.cs` for `Joystick`, `Look`, `PickUp`, `Drop`, `Crouch`, `Hide`, `Trap`, `Shoot`, `Lantern`, `Mic`, `Pause`.
3. Confirm whether `libil2cpp.so` exports `il2cpp_init` and `il2cpp_runtime_invoke` (reported directly by `gr26p inspect`).
4. Note from shipped Unity APKs: `libunity.so` and `libmain.so` often load `libil2cpp.so` via `dlopen`/`dlsym` rather than `DT_NEEDED`. Calling `il2cpp_domain_get()` before `il2cpp_init` returns will fault; hook `dlsym` or wait until `il2cpp_init` finishes on the Unity main thread.
5. Also note: if `il2cpp_delegate_create` is not exported, UI button clicks cannot easily construct new `UnityEvent` delegates directly; hooking `UnityEngine.UI.Button.OnPointerClick` or dispatching touch events (as `gr26p` already does) avoids that requirement.

## 4. Calibrating the GR26P input bridge without native hooks

1. Install the patched & signed APK on Chromebook (Developer Mode or ADB debugging over Crostini).
2. Enter gameplay so the touch HUD is visible.
3. Press **`F2`** to open the live calibration overlay:
   - Drag the green **WASD** dot onto the movement joystick center, and drag its right-edge handle to match the joystick radius.
   - Drag/resize the blue **MOUSE LOOK ZONE** over the empty right-hand look area (avoid overlapping HUD buttons).
   - Drag each amber button dot (`E`, `SPC`, `F`, `C`, `R`, `LMB`, `ESC`, `L`, `M`) onto its matching mobile HUD icon.
   - Adjust sensitivity (`SENS -` / `SENS +`) and `INV Y`, optionally enable `HINTS` briefly while learning the layout.
   - Press **`SAVE`** to write `/sdcard/Android/data/<package>/files/gr26p_keymap.json` (marks `calibrated: true`).
4. Pull the saved JSON back to your PC if you want to embed it permanently via `gr26p patch --keymap ...`, or push edits back with:
   ```bash
   python3 -m gr26p adb-push-keymap my_keymap.json --package <real.package.name>
   ```

## 5. Checking for package-rename mismatches

If you pass `--package-suffix .cb` to install alongside the original app, verify on device whether the game crashes at startup. Some Unity Android builds duplicate the package name inside `resources.arsc` or Unity Java wrappers; if that happens, patch without `--package-suffix` or also update the matching string inside `resources.arsc`.
