"""Unit tests for binary AXML parsing, Chromebook manifest patching, and serialization."""

from __future__ import annotations

import struct
import unittest

from gr26p.axml import (
    ANDROID_ATTR_IDS,
    ANDROID_NS,
    CHROMEBOOK_CONFIG_CHANGES_MASK,
    RES_XML_RESOURCE_MAP_TYPE,
    RES_XML_START_ELEMENT_TYPE,
    TYPE_INT_BOOLEAN,
    TYPE_INT_DEC,
    TYPE_INT_HEX,
    TYPE_STRING,
    AxmlDocument,
    AxmlElement,
    AxmlError,
    AxmlNamespace,
    apply_chromebook_patches,
    encode_axml,
    parse_axml,
    summarize_manifest,
)


def make_sample_manifest(*, utf8: bool = True, package: str = "com.example.game") -> AxmlDocument:
    root = AxmlElement(tag="manifest")
    root.set_attr("package", TYPE_STRING, package, ns_uri=None)
    root.set_attr("versionCode", TYPE_INT_DEC, 1853)
    root.set_attr("versionName", TYPE_STRING, "1.8.53")
    root.set_attr("requiredSplitTypes", TYPE_STRING, "base__abi", res_id=0x0101064E)
    root.set_attr("splitTypes", TYPE_STRING, "", res_id=0x0101064F)

    uses_sdk = AxmlElement(tag="uses-sdk")
    uses_sdk.set_attr("minSdkVersion", TYPE_INT_DEC, 22)
    uses_sdk.set_attr("targetSdkVersion", TYPE_INT_DEC, 34)
    root.children.append(uses_sdk)

    feat_mic = AxmlElement(tag="uses-feature")
    feat_mic.set_attr("name", TYPE_STRING, "android.hardware.microphone")
    feat_mic.set_attr("required", TYPE_INT_BOOLEAN, True)
    root.children.append(feat_mic)

    feat_gl = AxmlElement(tag="uses-feature")
    feat_gl.set_attr("glEsVersion", TYPE_INT_HEX, 0x00030000)
    feat_gl.set_attr("required", TYPE_INT_BOOLEAN, True)
    root.children.append(feat_gl)

    app = AxmlElement(tag="application")
    app.set_attr("name", TYPE_STRING, "com.example.CustomApp")
    app.set_attr("resizeableActivity", TYPE_INT_BOOLEAN, False)

    act = AxmlElement(tag="activity")
    act.set_attr("name", TYPE_STRING, "com.unity3d.player.UnityPlayerActivity")
    act.set_attr("exported", TYPE_INT_BOOLEAN, True)
    act.set_attr("screenOrientation", TYPE_INT_DEC, 1)  # portrait
    act.set_attr("resizeableActivity", TYPE_INT_BOOLEAN, False)
    act.set_attr("configChanges", TYPE_INT_HEX, 0x0080)

    flt = AxmlElement(tag="intent-filter")
    action = AxmlElement(tag="action")
    action.set_attr("name", TYPE_STRING, "android.intent.action.MAIN")
    cat = AxmlElement(tag="category")
    cat.set_attr("name", TYPE_STRING, "android.intent.category.LAUNCHER")
    flt.children.extend([action, cat])
    act.children.append(flt)
    app.children.append(act)
    root.children.append(app)

    return AxmlDocument(
        root=root,
        utf8=utf8,
        leading_namespaces=[AxmlNamespace(prefix="android", uri=ANDROID_NS, line_number=1)],
    )


class TestAxml(unittest.TestCase):
    def test_roundtrip_utf8_and_utf16(self) -> None:
        for utf8 in (True, False):
            doc = make_sample_manifest(utf8=utf8, package="com.test.granny")
            blob = encode_axml(doc)
            parsed = parse_axml(blob)
            summary = summarize_manifest(parsed)
            self.assertEqual(parsed.utf8, utf8)
            self.assertEqual(summary["package"], "com.test.granny")
            self.assertEqual(summary["versionCode"], 1853)
            self.assertEqual(summary["versionName"], "1.8.53")
            self.assertEqual(summary["minSdkVersion"], 22)
            self.assertEqual(summary["targetSdkVersion"], 34)
            self.assertEqual(summary["requiredSplitTypes"], "base__abi")
            self.assertEqual(summary["launcher"]["name"], "com.unity3d.player.UnityPlayerActivity")
            self.assertEqual(summary["launcher"]["screenOrientation"], 1)
            self.assertFalse(summary["launcher"]["resizeableActivity"])

    def test_resource_map_and_attr_sorting_invariants(self) -> None:
        doc = make_sample_manifest(utf8=True)
        apply_chromebook_patches(doc, inject_bridge_provider=True)
        blob = encode_axml(doc)

        # Walk raw chunks directly to verify binary sorting expected by Android AssetManager.
        pos = 8
        res_map: list[int] = []
        while pos < len(blob):
            ctype, chdr, csize = struct.unpack_from("<HHI", blob, pos)
            if ctype == RES_XML_RESOURCE_MAP_TYPE:
                cnt = (csize - chdr) // 4
                res_map = list(struct.unpack_from(f"<{cnt}I", blob, pos + chdr))
                self.assertEqual(res_map, sorted(res_map))
            elif ctype == RES_XML_START_ELEMENT_TYPE:
                attr_start, attr_size, attr_count = struct.unpack_from("<HHH", blob, pos + 24)
                seen_plain = False
                prev_rid = -1
                for i in range(attr_count):
                    apos = pos + 16 + attr_start + i * attr_size
                    _ns, name_idx = struct.unpack_from("<II", blob, apos)
                    if name_idx < len(res_map):
                        self.assertFalse(seen_plain, "resource-ID attr appeared after non-resource attr")
                        rid = res_map[name_idx]
                        self.assertGreaterEqual(rid, prev_rid)
                        prev_rid = rid
                    else:
                        seen_plain = True
            pos += csize
        self.assertIn(ANDROID_ATTR_IDS["resizeableActivity"], res_map)
        self.assertIn(ANDROID_ATTR_IDS["appCategory"], res_map)
        self.assertIn(ANDROID_ATTR_IDS["authorities"], res_map)

    def test_chromebook_patches_and_idempotent_provider(self) -> None:
        doc = make_sample_manifest(utf8=True, package="com.candy.test")
        changes = apply_chromebook_patches(
            doc,
            orientation="sensorLandscape",
            strip_split_attrs=True,
            relax_features=True,
            enable_resizeable=True,
            mark_as_game=True,
            patch_config_changes=True,
            inject_bridge_provider=True,
            package_name_override="com.candy.test.cb",
        )
        self.assertTrue(changes)
        reparsed = parse_axml(encode_axml(doc))
        sm = summarize_manifest(reparsed)
        self.assertEqual(sm["package"], "com.candy.test.cb")
        self.assertIsNone(sm["requiredSplitTypes"])
        self.assertIsNone(sm["splitTypes"])
        self.assertEqual(sm["application"]["isGame"], True)
        self.assertEqual(sm["application"]["appCategory"], 0)
        self.assertEqual(sm["application"]["resizeableActivity"], True)
        self.assertEqual(sm["launcher"]["screenOrientation"], 6)
        self.assertEqual(sm["launcher"]["resizeableActivity"], True)
        cfg = int(sm["launcher"]["configChanges"], 16)
        self.assertEqual(cfg & CHROMEBOOK_CONFIG_CHANGES_MASK, CHROMEBOOK_CONFIG_CHANGES_MASK)

        feats = {f["name"]: f["required"] for f in sm["uses_features"] if f["name"]}
        self.assertFalse(feats["android.hardware.microphone"])
        self.assertFalse(feats["android.hardware.touchscreen"])
        # OpenGL ES feature without name must stay required.
        gl_feats = [f for f in sm["uses_features"] if f["glEsVersion"] is not None]
        self.assertTrue(gl_feats[0]["required"])

        # Provider injected cleanly and idempotent on re-run.
        self.assertEqual(len(sm["providers"]), 1)
        self.assertEqual(sm["providers"][0]["authorities"], "com.candy.test.cb.gr26p.init")
        self.assertFalse(sm["providers"][0]["exported"])
        apply_chromebook_patches(reparsed, inject_bridge_provider=True)
        sm2 = summarize_manifest(parse_axml(encode_axml(reparsed)))
        self.assertEqual(len(sm2["providers"]), 1)

    def test_unicode_utf8_len_uses_utf16_units(self) -> None:
        doc = make_sample_manifest(utf8=True, package="com.emoji.test")
        act = doc.root.find_first_child("application").find_first_child("activity")
        act.set_attr("label", TYPE_STRING, "Granny \U0001F475 2026", res_id=0x01010001)
        reparsed = parse_axml(encode_axml(doc))
        lbl = reparsed.root.find_first_child("application").find_first_child("activity").get_attr("label")
        self.assertEqual(lbl.as_str(), "Granny \U0001F475 2026")

    def test_rejects_invalid_axml(self) -> None:
        with self.assertRaises(AxmlError):
            parse_axml(b"not-axml")
        with self.assertRaises(AxmlError):
            parse_axml(struct.pack("<HHI", 0x0003, 8, 999))


if __name__ == "__main__":
    unittest.main()
