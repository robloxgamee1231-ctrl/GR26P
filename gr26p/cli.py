"""Command-line interface for GR26P."""

from __future__ import annotations

import argparse
from dataclasses import asdict
import json
from pathlib import Path
import shutil
import sys
import zipfile

from gr26p import __version__
from gr26p.adb_bridge import check_adb_devices, pull_screenshot, push_keymap
from gr26p.axml import AxmlError, parse_axml, render_xml_preview
from gr26p.discover import discover_game_files
from gr26p.gamejolt_refs import DEVELOPER, ENGINE, GAME_ID, GAME_JOLT_URL, MOBILE_BUILD, PC_BUILD
from gr26p.inspector import check_apk_alignment, inspect_apk
from gr26p.keymap import KeymapError, default_preset_path, load_keymap
from gr26p.pc_port import (
    PcPortError,
    breakdown_pc_build,
    extract_portable_assets,
    generate_pc_port_bundle,
    inspect_pc_build,
)
from gr26p.repacker import PatchOptions, patch_apk


def _print_inspection_text(rep) -> None:
    print(f"APK: {rep.path} ({rep.size_bytes / (1024 * 1024):.2f} MiB, {rep.entry_count} entries)")
    if rep.split_paths:
        print(f"Splits: {', '.join(rep.split_paths)}")
    if rep.manifest_error:
        print(f"Manifest ERROR: {rep.manifest_error}")
    else:
        m = rep.manifest
        print(f"Package: {m.get('package')}  version={m.get('versionName')} ({m.get('versionCode')})")
        print(f"SDK: min={m.get('minSdkVersion')} target={m.get('targetSdkVersion')}")
        if m.get("requiredSplitTypes"):
            print(f"requiredSplitTypes: {m.get('requiredSplitTypes')}")
        launcher = m.get("launcher")
        if launcher:
            print(
                f"Launcher: {launcher.get('name')}  orientation={launcher.get('screenOrientation')} "
                f"resizeable={launcher.get('resizeableActivity')} configChanges={launcher.get('configChanges')}"
            )
    print(f"ABIs: {rep.abis or 'none'} (x86_64={rep.has_x86_64}, arm64={rep.has_arm64}, armeabi-v7a={rep.has_armeabi_v7a})")
    print(f"DEX files ({len(rep.dex_files)}): {', '.join(rep.dex_files) if rep.dex_files else 'none'}")
    print(f"Unity: detected={rep.unity_detected} version={rep.unity_version} backend={rep.unity_backend}")
    if rep.il2cpp_metadata:
        md = rep.il2cpp_metadata
        print(
            f"  global-metadata.dat: magic={md['magic_hex']} version={md['version']} "
            f"encrypted={md['likely_encrypted']} size={md['size_bytes']}B "
            f"strLiterals={md['string_literal_count']} typeDefs={md['type_definition_count']}"
        )
        if md["matched_keywords"]:
            print(f"  matched input keywords: {', '.join(md['matched_keywords'])}")
    if rep.il2cpp_elf:
        el = rep.il2cpp_elf
        if "error" in el:
            print(f"  libil2cpp.so parse error: {el['error']}")
        else:
            avail = [k for k, v in el["key_il2cpp_exports"].items() if v]
            print(
                f"  {el['source_entry']}: ELF{el['bits']} {el['machine']} "
                f"il2cpp_exports={el['il2cpp_export_count']} key_found={len(avail)}/{len(el['key_il2cpp_exports'])}"
            )
    if rep.mono_assemblies:
        print(f"  Mono DLLs ({len(rep.mono_assemblies)}): {', '.join(rep.mono_assemblies[:8])}")
    print(f"META-INF/services preserved count: {len(rep.meta_inf_services)}")
    print(f"GR26P bridge present: {rep.gr26p_bridge_detected}")
    print(f"Alignment issues: {len(rep.alignment_issues)}")
    if rep.chromebook_notes:
        print("Chromebook notes:")
        for note in rep.chromebook_notes:
            print(f"  - {note}")


def _cmd_inspect(args: argparse.Namespace) -> int:
    apk = Path(args.apk)
    splits = [Path(s) for s in (args.splits or [])]
    rep = inspect_apk(apk, splits, so_align=args.so_align)
    if args.json:
        print(json.dumps(rep.to_dict(), indent=2))
    else:
        _print_inspection_text(rep)
    return 0


def _cmd_patch(args: argparse.Namespace) -> int:
    keymap_path = Path(args.keymap) if args.keymap else (default_preset_path() if args.include_default_keymap else None)
    opts = PatchOptions(
        output_apk=Path(args.output),
        split_apks=[Path(s) for s in (args.splits or [])],
        bridge_dex=Path(args.bridge_dex) if args.bridge_dex else None,
        keymap_path=keymap_path,
        orientation=args.orientation,
        so_align=args.so_align,
        strip_split_attrs=not args.keep_split_attrs,
        relax_features=not args.keep_features,
        enable_resizeable=not args.keep_resizeable,
        mark_as_game=not args.no_game_flag,
        patch_config_changes=not args.keep_config_changes,
        force_extract_native_libs=True if args.extract_native_libs == "true" else (False if args.extract_native_libs == "false" else None),
        package_suffix=args.package_suffix,
        package_name=args.package_name,
        sign=args.sign,
        keystore=Path(args.keystore) if args.keystore else None,
        keystore_pass=args.keystore_pass,
        key_alias=args.key_alias,
        key_pass=args.key_pass,
        dry_run=args.dry_run,
    )
    res = patch_apk(Path(args.apk), opts)
    if args.json:
        print(json.dumps(asdict(res), indent=2))
    else:
        print(f"Output: {res.output_apk or '(dry-run)'}")
        print(f"Manifest changes ({len(res.manifest_changes)}):")
        for c in res.manifest_changes:
            print(f"  - {c}")
        if res.injected_dex_entry:
            print(f"Injected DEX: {res.injected_dex_entry}")
        if res.injected_keymap_entry:
            print(f"Injected keymap: {res.injected_keymap_entry}")
        if res.merged_split_entries:
            print(f"Merged split entries: {res.merged_split_entries}")
        print(f"Dropped signature entries: {len(res.dropped_signature_entries)}")
        print(f"Preserved META-INF/services entries: {len(res.preserved_service_entries)}")
        print(f"Signing: {res.signing_note}")
        if res.warnings:
            print("Warnings:")
            for w in res.warnings:
                print(f"  ! {w}")
    return 0


def _cmd_verify(args: argparse.Namespace) -> int:
    apk = Path(args.apk)
    errors: list[str] = []
    with zipfile.ZipFile(apk, "r") as zf:
        if "AndroidManifest.xml" not in zf.namelist():
            errors.append("Missing AndroidManifest.xml")
        else:
            try:
                doc = parse_axml(zf.read("AndroidManifest.xml"))
                if not doc.root.find_first_child("application"):
                    errors.append("Manifest missing <application>")
            except AxmlError as exc:
                errors.append(f"Invalid AXML manifest: {exc}")
        align_issues = check_apk_alignment(zf, so_align=args.so_align)
        for iss in align_issues:
            errors.append(iss.reason)
        if args.require_bridge:
            rep = inspect_apk(apk, so_align=args.so_align)
            if not rep.gr26p_bridge_detected:
                errors.append("GR26P ContentProvider not declared in AndroidManifest.xml")
    if errors:
        print("VERIFY FAILED:")
        for e in errors:
            print(f"  - {e}")
        return 1
    print(f"VERIFY OK: {apk} (so_align={args.so_align})")
    return 0


def _cmd_extract_unity(args: argparse.Namespace) -> int:
    apk = Path(args.apk)
    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    extracted: list[str] = []
    with zipfile.ZipFile(apk, "r") as zf:
        names = set(zf.namelist())
        if "AndroidManifest.xml" in names:
            raw_manifest = zf.read("AndroidManifest.xml")
            (out / "AndroidManifest.bin.xml").write_bytes(raw_manifest)
            try:
                doc = parse_axml(raw_manifest)
                (out / "AndroidManifest.preview.xml").write_text(render_xml_preview(doc.root) + "\n", encoding="utf-8")
                extracted.append("AndroidManifest.preview.xml")
            except AxmlError as exc:
                print(f"Warning: could not render manifest preview: {exc}", file=sys.stderr)
        targets = [
            "assets/bin/Data/Managed/Metadata/global-metadata.dat",
            "assets/bin/Data/Managed/Assembly-CSharp.dll",
            "assets/bin/Data/Managed/Assembly-CSharp-firstpass.dll",
        ]
        for t in targets:
            if t in names:
                dst = out / Path(t).name
                dst.write_bytes(zf.read(t))
                extracted.append(dst.name)
        for name in sorted(names):
            if name.startswith("lib/") and name.endswith("/libil2cpp.so"):
                abi = name.split("/")[1]
                dst = out / f"libil2cpp_{abi}.so"
                dst.write_bytes(zf.read(name))
                extracted.append(dst.name)
    print(f"Extracted {len(extracted)} artifact(s) to {out}: {', '.join(extracted) or 'none found'}")
    return 0


def _cmd_validate_keymap(args: argparse.Namespace) -> int:
    try:
        _data, warns = load_keymap(Path(args.keymap))
    except (OSError, json.JSONDecodeError, KeymapError) as exc:
        print(f"INVALID KEYMAP: {exc}", file=sys.stderr)
        return 1
    print(f"KEYMAP OK: {args.keymap}")
    for w in warns:
        print(f"  ! {w}")
    return 0


def _cmd_generate_keymap(args: argparse.Namespace) -> int:
    src = default_preset_path()
    dst = Path(args.output)
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)
    print(f"Wrote default Granny PC keymap preset to {dst}")
    return 0


def _cmd_adb_status(_args: argparse.Namespace) -> int:
    st = check_adb_devices()
    print(json.dumps(asdict(st), indent=2))
    return 0 if st.adb_found and not st.error else 1


def _cmd_adb_screenshot(args: argparse.Namespace) -> int:
    ok, msg = pull_screenshot(Path(args.output), serial=args.serial)
    print(msg, file=sys.stdout if ok else sys.stderr)
    return 0 if ok else 1


def _cmd_adb_push_keymap(args: argparse.Namespace) -> int:
    _data, _warns = load_keymap(Path(args.keymap))
    ok, msg = push_keymap(Path(args.keymap), args.package, serial=args.serial)
    print(msg, file=sys.stdout if ok else sys.stderr)
    return 0 if ok else 1


def _cmd_game_info(args: argparse.Namespace) -> int:
    payload = {
        "url": GAME_JOLT_URL,
        "game_id": GAME_ID,
        "developer": DEVELOPER,
        "engine": ENGINE,
        "pc_build": PC_BUILD,
        "mobile_build": MOBILE_BUILD,
    }
    if args.json:
        print(json.dumps(payload, indent=2))
    else:
        print(f"Granny Remake 2026 ({GAME_JOLT_URL}) by {DEVELOPER} [{ENGINE}]")
        print(f"  PC V.{PC_BUILD['version']}: {PC_BUILD['filename']} ({PC_BUILD['filesize_bytes']} B) -> {PC_BUILD['executable_path']}")
        print(f"  Mobile V.{MOBILE_BUILD['version']}: {MOBILE_BUILD['filename']} ({MOBILE_BUILD['filesize_bytes']} B)")
    return 0


def _cmd_pc_inspect(args: argparse.Namespace) -> int:
    rep = inspect_pc_build(Path(args.source))
    if args.json:
        print(json.dumps(rep.to_dict(), indent=2))
    else:
        print(f"PC Source: {rep.source} ({rep.size_bytes} B, zip={rep.is_zip}, matches_v1.7.7={rep.matches_known_pc_size})")
        print(f"Executable: {rep.executable}  PE={rep.pe}")
        print(f"Unity: version={rep.unity_version} backend={rep.unity_backend} data_dir={rep.data_dir}")
        if rep.il2cpp_metadata:
            md = rep.il2cpp_metadata
            print(f"  global-metadata.dat: magic={md['magic_hex']} version={md['version']} encrypted={md['likely_encrypted']}")
        for note in rep.notes:
            print(f"  - {note}")
    return 0


def _cmd_pc_breakdown(args: argparse.Namespace) -> int:
    source = Path(args.source)
    report = breakdown_pc_build(source)
    if args.extract_portable:
        report["portable_extract"] = extract_portable_assets(source, Path(args.extract_portable))
    if args.json:
        print(json.dumps(report, indent=2))
    else:
        ins = report["inspection"]
        print(f"PC Breakdown: {ins['source']} ({report['total_entries']} files, {report['total_uncompressed_bytes'] / (1024 * 1024):.2f} MiB uncompressed)")
        print(f"Executable: {ins['executable']}  PE={ins['pe']}  Unity={ins['unity_version']} ({ins['unity_backend']})")
        if report["app_info"]:
            print(f"App Info: {report['app_info'].get('company')} / {report['app_info'].get('product')}")
        if report["boot_config"]:
            print(f"boot.config keys ({len(report['boot_config'])}): {', '.join(list(report['boot_config'])[:10])}")
        if report["scripting_assemblies"]:
            print(f"ScriptingAssemblies ({len(report['scripting_assemblies'])}): {', '.join(report['scripting_assemblies'][:12])}")
        print("\nCategories:")
        for cat, data in report["categories"].items():
            if data["count"] == 0:
                continue
            print(f"  - {cat:16s} {data['count']:4d} file(s), {data['bytes'] / (1024 * 1024):7.2f} MiB  | {data['portability']}")
        print("\nLargest files:")
        for item in report["largest_files"][:8]:
            print(f"  - {item['bytes'] / (1024 * 1024):7.2f} MiB [{item['category']}] {item['path']}")
        if "portable_extract" in report:
            ex = report["portable_extract"]
            print(f"\nPortable extract -> {ex['out_dir']}: {ex['extracted_count']} file(s) ({ex['extracted_bytes'] / (1024 * 1024):.2f} MiB), skipped {ex['skipped_windows_binaries']} Windows binary file(s).")
    return 0


def _cmd_pc_port(args: argparse.Namespace) -> int:
    res = generate_pc_port_bundle(
        Path(args.output),
        pc_source=Path(args.source) if args.source else None,
        extract_zip=args.extract,
        width=args.width,
        height=args.height,
    )
    if args.json:
        print(json.dumps(res, indent=2))
    else:
        print(f"PC Chromebook launcher bundle written to {res['out_dir']}")
        print(f"Target exe: {res['executable_rel']} (extracted={res['extracted']})")
        for f in res["files"]:
            print(f"  - {f}")
    return 0


def _cmd_discover(args: argparse.Namespace) -> int:
    extras = [Path(p) for p in (args.dirs or [])]
    found = discover_game_files(extras)
    if args.json:
        print(json.dumps(found.to_dict(), indent=2))
    else:
        print(f"Searched: {', '.join(found.searched_dirs) or '(none)'}")
        print(f"PC V.1.7.7 zip:     {found.pc_zip or 'not found'} (exact_size={found.pc_exact_match})")
        print(f"Mobile V.1.8.53 APK: {found.mobile_apk or 'not found'} (exact_size={found.mobile_exact_match})")
    return 0 if (found.pc_zip or found.mobile_apk) else 1


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="gr26p",
        description="Chromebook APK compatibility patcher & Granny PC-controls input-bridge toolkit.",
    )
    parser.add_argument("--version", action="version", version=f"gr26p {__version__}")
    sub = parser.add_subparsers(dest="command", required=True)

    p_ins = sub.add_parser("inspect", help="Inspect an APK (and optional split APKs).")
    p_ins.add_argument("apk")
    p_ins.add_argument("--splits", nargs="*", help="Optional split APKs to inspect alongside base.")
    p_ins.add_argument("--so-align", type=int, default=4096, choices=(4096, 16384))
    p_ins.add_argument("--json", action="store_true")
    p_ins.set_defaults(func=_cmd_inspect)

    p_pat = sub.add_parser("patch", help="Patch APK for Chromebook and optionally inject the PC-controls bridge.")
    p_pat.add_argument("apk")
    p_pat.add_argument("-o", "--output", required=True)
    p_pat.add_argument("--splits", nargs="*", help="Optional split APKs to merge.")
    p_pat.add_argument("--bridge-dex", help="Path to compiled gr26p-bridge.dex.")
    p_pat.add_argument("--keymap", help="Path to custom gr26p_keymap.json to embed in assets/.")
    p_pat.add_argument("--include-default-keymap", action="store_true", help="Embed presets/granny_pc_default.json.")
    p_pat.add_argument("--orientation", default="sensorLandscape", help="Launcher screenOrientation (default: sensorLandscape).")
    p_pat.add_argument("--so-align", type=int, default=16384, choices=(4096, 16384), help="Page alignment for uncompressed .so files.")
    p_pat.add_argument("--keep-split-attrs", action="store_true")
    p_pat.add_argument("--keep-features", action="store_true")
    p_pat.add_argument("--keep-resizeable", action="store_true")
    p_pat.add_argument("--no-game-flag", action="store_true")
    p_pat.add_argument("--keep-config-changes", action="store_true")
    p_pat.add_argument("--extract-native-libs", choices=("true", "false"), help="Explicitly override android:extractNativeLibs.")
    p_pat.add_argument("--package-suffix", help="Append suffix to manifest package name (warned: Unity dual check).")
    p_pat.add_argument("--package-name", help="Override manifest package name.")
    p_pat.add_argument("--sign", action="store_true", help="Sign output APK with apksigner.")
    p_pat.add_argument("--keystore")
    p_pat.add_argument("--keystore-pass", default="android")
    p_pat.add_argument("--key-alias", default="androiddebugkey")
    p_pat.add_argument("--key-pass", default="android")
    p_pat.add_argument("--dry-run", action="store_true")
    p_pat.add_argument("--json", action="store_true")
    p_pat.set_defaults(func=_cmd_patch)

    p_ver = sub.add_parser("verify-apk", help="Verify AXML validity and ZIP page alignment of an APK.")
    p_ver.add_argument("apk")
    p_ver.add_argument("--so-align", type=int, default=16384, choices=(4096, 16384))
    p_ver.add_argument("--require-bridge", action="store_true")
    p_ver.set_defaults(func=_cmd_verify)

    p_ext = sub.add_parser("extract-unity-info", help="Extract manifest preview and Unity IL2CPP/Mono artifacts for RE.")
    p_ext.add_argument("apk")
    p_ext.add_argument("--out-dir", required=True)
    p_ext.set_defaults(func=_cmd_extract_unity)

    p_vk = sub.add_parser("validate-keymap", help="Validate a gr26p_keymap.json file.")
    p_vk.add_argument("keymap")
    p_vk.set_defaults(func=_cmd_validate_keymap)

    p_gk = sub.add_parser("generate-keymap", help="Write the default Granny PC keymap preset.")
    p_gk.add_argument("-o", "--output", required=True)
    p_gk.set_defaults(func=_cmd_generate_keymap)

    p_adbs = sub.add_parser("adb-status", help="Check connected Chromebook/Android ADB devices.")
    p_adbs.set_defaults(func=_cmd_adb_status)

    p_shot = sub.add_parser("adb-screenshot", help="Capture a screenshot from a connected device for HUD calibration.")
    p_shot.add_argument("-o", "--output", required=True)
    p_shot.add_argument("--serial")
    p_shot.set_defaults(func=_cmd_adb_screenshot)

    p_push = sub.add_parser("adb-push-keymap", help="Push a validated gr26p_keymap.json directly to device storage.")
    p_push.add_argument("keymap")
    p_push.add_argument("--package", required=True)
    p_push.add_argument("--serial")
    p_push.set_defaults(func=_cmd_adb_push_keymap)

    p_gi = sub.add_parser("game-info", help="Show measured Game Jolt build metadata for Granny Remake 2026.")
    p_gi.add_argument("--json", action="store_true")
    p_gi.set_defaults(func=_cmd_game_info)

    p_pci = sub.add_parser("pc-inspect", help="Inspect Windows PC Unity build (.zip or folder).")
    p_pci.add_argument("source")
    p_pci.add_argument("--json", action="store_true")
    p_pci.set_defaults(func=_cmd_pc_inspect)

    p_pcb = sub.add_parser("pc-breakdown", help="Classify every file in a PC Unity build and optionally extract portable assets.")
    p_pcb.add_argument("source")
    p_pcb.add_argument("--extract-portable", help="Extract only portable Unity assets/metadata/streams (skips .exe/.dll).")
    p_pcb.add_argument("--json", action="store_true")
    p_pcb.set_defaults(func=_cmd_pc_breakdown)

    p_pcp = sub.add_parser("pc-port", help="Generate Chromebook Crostini Wine/Box64 launcher bundle for PC V.1.7.7.")
    p_pcp.add_argument("-o", "--output", required=True)
    p_pcp.add_argument("--source", help="Optional PC .zip or extracted folder to inspect/extract.")
    p_pcp.add_argument("--extract", action="store_true", help="Extract --source zip into <output>/game.")
    p_pcp.add_argument("--width", type=int, default=1280)
    p_pcp.add_argument("--height", type=int, default=720)
    p_pcp.add_argument("--json", action="store_true")
    p_pcp.set_defaults(func=_cmd_pc_port)

    p_dis = sub.add_parser("discover", help="Locate downloaded Granny Remake 2026 PC zip or Mobile APK.")
    p_dis.add_argument("dirs", nargs="*", help="Optional extra directories to scan.")
    p_dis.add_argument("--json", action="store_true")
    p_dis.set_defaults(func=_cmd_discover)

    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    try:
        return int(args.func(args))
    except (ValueError, OSError, KeymapError, AxmlError, PcPortError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
