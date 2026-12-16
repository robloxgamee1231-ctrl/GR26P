// Node.js 22 test suite for web/lib/* (AXML, ZIP aligner, inspector, WebCrypto APK v2 signer).
// Run: node tests/test_web_lib.mjs
// Optional: node tests/test_web_lib.mjs --emit-apk /tmp/web-signed.apk --dex path/to/gr26p-bridge.dex

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { parseAxml, encodeAxml, summarizeManifest, applyChromebookPatches } from "../web/lib/axml.js";
import { inspectApkBlob, inspectPcZipBlob, buildPcLauncherScript } from "../web/lib/inspect.js";
import { patchAndSignApkBlob } from "../web/lib/patcher.js";
import { createDefaultKeymap } from "../web/lib/presets.js";
import { openZipBlob } from "../web/lib/zip.js";

function getArg(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

// Reuse Python's synthetic APK & PC zip generators so Python and Web libs test identical fixtures.
function makeSyntheticApkBytes() {
  const py = `
import sys, zipfile
from pathlib import Path
import tempfile
from tests.test_apk_pipeline import _create_synthetic_bundle
with tempfile.TemporaryDirectory() as d:
    base, split = _create_synthetic_bundle(Path(d))
    merged = Path(d) / "single.apk"
    with zipfile.ZipFile(merged, "w") as out:
        with zipfile.ZipFile(base, "r") as zb:
            for info in zb.infolist():
                out.writestr(info, zb.read(info.filename))
        with zipfile.ZipFile(split, "r") as zs:
            for info in zs.infolist():
                if info.filename.startswith("lib/"):
                    out.writestr(info, zs.read(info.filename))
    sys.stdout.buffer.write(merged.read_bytes())
`;
  return new Uint8Array(execFileSync("python3", ["-c", py]));
}

function makeSyntheticPcZipBytes() {
  const py = `
import sys, io, struct, zipfile
buf = io.BytesIO()
pe = bytearray(512)
pe[0:2] = b"MZ"
struct.pack_into("<I", pe, 0x3C, 0x80)
pe[0x80:0x84] = b"PE\\x00\\x00"
struct.pack_into("<HH", pe, 0x84, 0x8664, 1)
struct.pack_into("<H", pe, 0x98, 0x020B)
with zipfile.ZipFile(buf, "w") as z:
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026.exe", bytes(pe))
    z.writestr("Granny Remake 2026 PC V.1.77/GameAssembly.dll", b"MZ" + b"\\x00" * 64)
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026_Data/globalgamemanagers", b"\\x00"*20 + b"2022.3.20f1\\x00")
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026_Data/level0", b"\\x00" * 128)
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026_Data/sharedassets0.assets.resS", b"\\x11" * 256)
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026_Data/boot.config", b"gfx-enable-gfx-jobs=1\\n")
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026_Data/app.info", b"Candy522\\nGranny Remake 2026\\n")
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026_Data/ScriptingAssemblies.json", b'{"names":["Assembly-CSharp.dll"]}')
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026_Data/StreamingAssets/intro.ogg", b"OggS" + b"\\x00" * 16)
    z.writestr("Granny Remake 2026 PC V.1.77/Granny_Remake_2026_Data/il2cpp_data/Metadata/global-metadata.dat", struct.pack("<II", 0xFAB11BAF, 29) + b"\\x00" * 64)
sys.stdout.buffer.write(buf.getvalue())
`;
  return new Uint8Array(execFileSync("python3", ["-c", py]));
}

function findApkSigBlockMagic(bytes) {
  const magic = new TextEncoder().encode("APK Sig Block 42");
  for (let i = bytes.length - magic.length; i >= 0; i--) {
    let ok = true;
    for (let j = 0; j < magic.length; j++) {
      if (bytes[i + j] !== magic[j]) { ok = false; break; }
    }
    if (ok) return i;
  }
  return -1;
}

function makeFakeDex() {
  const d = new Uint8Array(128);
  d.set(new TextEncoder().encode("dex\n035\0"), 0);
  return d;
}

async function run() {
  const apkBytes = makeSyntheticApkBytes();
  const apkBlob = new Blob([apkBytes]);

  // 1. Inspect APK
  const info = await inspectApkBlob(apkBlob);
  assert.equal(info.manifest.package, "com.candygame2.test");
  assert.equal(info.manifest.launcher.name, "com.unity3d.player.UnityPlayerActivity");
  assert.equal(info.backend, "il2cpp");
  assert.equal(info.abis["arm64-v8a"], 2);
  assert.equal(info.hasX86_64, false);
  assert.equal(info.servicesCount, 1);
  assert.equal(info.metaInfo.encrypted, false);
  console.log("PASS inspectApkBlob");

  // 2. AXML roundtrip + patch
  const origZip = await openZipBlob(apkBlob);
  const manifestBytes = await origZip.readEntryBytes(origZip.byName.get("AndroidManifest.xml"));
  const doc = parseAxml(manifestBytes);
  const reencoded = encodeAxml(doc);
  const doc2 = parseAxml(reencoded);
  assert.deepEqual(summarizeManifest(doc), summarizeManifest(doc2));
  const changes = applyChromebookPatches(doc2, { orientation: "sensorLandscape", injectBridgeProvider: true });
  assert.ok(changes.length >= 4);
  const doc3 = parseAxml(encodeAxml(doc2));
  const sum3 = summarizeManifest(doc3);
  assert.equal(sum3.launcher.screenOrientation, 6); // SCREEN_ORIENTATION_SENSOR_LANDSCAPE
  assert.equal(sum3.launcher.resizeableActivity, true);
  assert.ok(sum3.providers.some((p) => p.name === "com.gr26p.inputbridge.Gr26pInitProvider"));
  console.log("PASS axml roundtrip + patch");

  // 3. Full patch + WebCrypto APK Signature Scheme v2 sign
  const dexPath = getArg("--dex");
  const bridgeDex = dexPath ? new Uint8Array(readFileSync(dexPath)) : makeFakeDex();
  const keymap = createDefaultKeymap();
  const res = await patchAndSignApkBlob({
    apkBlob,
    bridgeDexBytes: bridgeDex,
    keymap,
    orientation: "sensorLandscape",
    soAlign: 16384,
  });

  const signedBytes = new Uint8Array(await res.blob.arrayBuffer());
  assert.ok(res.injectedDex === "classes2.dex", `expected classes2.dex, got ${res.injectedDex}`);
  assert.equal(res.injectedKeymap, "assets/gr26p_keymap.json");
  assert.equal(res.preservedServicesCount, 1);
  assert.ok(res.droppedSigsCount >= 2);
  assert.ok(findApkSigBlockMagic(signedBytes) > 0, "APK Sig Block 42 magic missing");

  // 4. Re-open signed APK as ZIP & verify alignment + entries
  const outZip = await openZipBlob(res.blob);
  assert.ok(outZip.byName.has("classes2.dex"));
  assert.ok(outZip.byName.has("assets/gr26p_keymap.json"));
  assert.ok(outZip.byName.has("META-INF/services/kotlinx.coroutines.CoroutineExceptionHandler"));
  assert.ok(!outZip.byName.has("META-INF/CERT.SF"));
  assert.ok(!outZip.byName.has("META-INF/CERT.RSA"));

  const arsc = outZip.byName.get("resources.arsc");
  assert.equal(arsc.method, 0);
  const arscDataOff = await outZip.getDataOffset(arsc);
  assert.equal(arscDataOff % 4, 0, `resources.arsc offset ${arscDataOff} not 4-byte aligned`);

  const so = outZip.byName.get("lib/arm64-v8a/libil2cpp.so");
  assert.equal(so.method, 0);
  const soDataOff = await outZip.getDataOffset(so);
  assert.equal(soDataOff % 16384, 0, `.so offset ${soDataOff} not 16384-byte aligned`);

  const outInfo = await inspectApkBlob(res.blob);
  assert.equal(outInfo.bridgePresent, true);
  assert.equal(outInfo.alignmentIssues, 0);
  console.log("PASS patchAndSignApkBlob (alignment + v2 block + re-inspect)");

  const emitPath = getArg("--emit-apk");
  if (emitPath) {
    writeFileSync(emitPath, signedBytes);
    console.log(`EMITTED ${emitPath} (${signedBytes.length} bytes)`);
  }

  // 5. Inspect PC zip + launcher script
  const pcBytes = makeSyntheticPcZipBytes();
  const pcInfo = await inspectPcZipBlob(new Blob([pcBytes]));
  assert.equal(pcInfo.pe.bits, 64);
  assert.equal(pcInfo.pe.machine, "x86_64");
  assert.equal(pcInfo.backend, "il2cpp");
  assert.equal(pcInfo.unityVersion, "2022.3.20f1");
  assert.equal(pcInfo.categories.executable.count, 1);
  assert.equal(pcInfo.categories.native_runtime.count, 1);
  assert.equal(pcInfo.categories.metadata.count, 1);
  assert.equal(pcInfo.categories.unity_assets.count, 2);
  assert.equal(pcInfo.categories.streaming_data.count, 2);
  assert.equal(pcInfo.categories.config_and_misc.count, 3);
  assert.equal(pcInfo.bootConfig["gfx-enable-gfx-jobs"], "1");
  assert.equal(pcInfo.appInfo.company, "Candy522");
  assert.deepEqual(pcInfo.scriptingAssemblies, ["Assembly-CSharp.dll"]);
  assert.equal(pcInfo.streamingAssets.length, 1);
  assert.equal(pcInfo.metaInfo.encrypted, false);
  assert.equal(pcInfo.metaInfo.version, 29);
  assert.equal(pcInfo.portPlan.chromebookRunnableViaWine, true);
  assert.equal(pcInfo.portPlan.unityLabCompatible, true);
  assert.ok(pcInfo.largestFiles.length >= 5);
  const sh = buildPcLauncherScript(pcInfo.executable);
  assert.ok(sh.includes("Granny_Remake_2026.exe"));
  assert.ok(sh.includes("box64"));
  assert.ok(sh.includes("MouseWarpOverride"));
  execFileSync("bash", ["-n"], { input: sh });
  console.log("PASS inspectPcZipBlob breakdown + buildPcLauncherScript (bash -n OK)");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
