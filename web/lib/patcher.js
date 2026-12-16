// End-to-end client-side APK patcher + page-aligner + WebCrypto APK v2 signer.

import { signApkV2 } from "./apk_v2.js";
import { applyChromebookPatches, encodeAxml, parseAxml } from "./axml.js";
import { AlignedApkBuilder, isV1SignatureEntry, openZipBlob } from "./zip.js";

const DEX_RE = /^classes(\d*)\.dex$/;

function nextDexName(existingNames) {
  let maxNum = 0;
  for (const name of existingNames) {
    const m = name.match(DEX_RE);
    if (m) {
      const n = m[1] ? parseInt(m[1], 10) : 1;
      if (n > maxNum) maxNum = n;
    }
  }
  return maxNum === 0 ? "classes.dex" : `classes${maxNum + 1}.dex`;
}

export async function patchAndSignApkBlob({
  apkBlob,
  bridgeDexBytes = null,
  keymap = null,
  orientation = "sensorLandscape",
  soAlign = 16384,
  identity = null,
  onProgress = () => {},
}) {
  onProgress("Reading APK structure...");
  const zip = await openZipBlob(apkBlob);
  const manifestEntry = zip.byName.get("AndroidManifest.xml");
  if (!manifestEntry) throw new Error("APK is missing AndroidManifest.xml");

  onProgress("Patching AndroidManifest.xml for Chromebook...");
  const origManifest = await zip.readEntryBytes(manifestEntry);
  const doc = parseAxml(origManifest);
  const hasBridge = bridgeDexBytes !== null && bridgeDexBytes.length >= 112;
  if (hasBridge) {
    const hdr = new TextDecoder("ascii").decode(bridgeDexBytes.subarray(0, 4));
    if (hdr !== "dex\n") throw new Error("gr26p-bridge.dex has invalid Dalvik DEX header");
  }

  const manifestChanges = applyChromebookPatches(doc, {
    orientation,
    injectBridgeProvider: hasBridge,
  });
  const patchedManifest = encodeAxml(doc);

  const builder = new AlignedApkBuilder(soAlign);
  await builder.addBytes("AndroidManifest.xml", patchedManifest, { store: false });

  const written = new Set(["AndroidManifest.xml"]);
  const droppedSigs = [];
  const preservedServices = [];
  const entriesToCopy = zip.entries.filter((e) => e.name !== "AndroidManifest.xml" && !e.name.endsWith("/"));

  for (let i = 0; i < entriesToCopy.length; i++) {
    const e = entriesToCopy[i];
    if (isV1SignatureEntry(e.name) || e.name === "stamp-cert-sha256") {
      droppedSigs.push(e.name);
      continue;
    }
    if (keymap && e.name === "assets/gr26p_keymap.json") continue;
    if (e.name.startsWith("META-INF/services/")) preservedServices.push(e.name);

    if (i % 50 === 0) {
      onProgress(`Repacking entries (${i + 1}/${entriesToCopy.length})...`);
    }

    const mustStore = e.name === "resources.arsc" || e.name.endsWith(".so");
    if (mustStore && e.method !== 0) {
      // Inflate once so resources.arsc / .so is guaranteed uncompressed & aligned.
      const inflated = await zip.readEntryBytes(e);
      await builder.addBytes(e.name, inflated, { store: true });
    } else {
      const slice = await zip.readRawCompressedSlice(e);
      builder.addRawBlobEntry(e.name, e.method, e.crc, e.compSize, e.uncompSize, slice);
    }
    written.add(e.name);
  }

  let injectedDex = null;
  if (hasBridge) {
    injectedDex = nextDexName(written);
    onProgress(`Injecting ${injectedDex}...`);
    await builder.addBytes(injectedDex, bridgeDexBytes, { store: true });
    written.add(injectedDex);
  }

  let injectedKeymap = null;
  if (keymap) {
    injectedKeymap = "assets/gr26p_keymap.json";
    const kmBytes = new TextEncoder().encode(JSON.stringify(keymap, null, 2));
    await builder.addBytes(injectedKeymap, kmBytes, { store: false });
  }

  onProgress("Signing APK (APK Signature Scheme v2 via WebCrypto)...");
  const parts = builder.finishParts();
  const signedBlob = await signApkV2(parts, identity);
  onProgress("Done.");

  return {
    blob: signedBlob,
    manifestChanges,
    injectedDex,
    injectedKeymap,
    droppedSigsCount: droppedSigs.length,
    preservedServicesCount: preservedServices.length,
  };
}
