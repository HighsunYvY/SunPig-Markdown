"""Build a clean app bundle, optionally configured for signed Sparkle updates."""

import argparse
import base64
import ctypes
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile

import package_codex
from update_channels import MAC_CHANNEL


ROOT = Path(__file__).resolve().parents[1]
APP = "SunPig Markdown.app"
BUNDLE_ID = "app.sunpig.markdown"
KEY_ACCOUNT = BUNDLE_ID + ".updates"


def run(*args):
    subprocess.run(args, check=True)


def read_plist(app):
    return plistlib.loads((app / "Contents/Info.plist").read_bytes())


def arch(app):
    binary = app / "Contents/MacOS/SunPigMarkdown"
    value = subprocess.check_output(["lipo", "-archs", binary], text=True).strip()
    if value not in ("arm64", "x86_64"):
        raise ValueError("仅支持单一架构的 macOS 应用。")
    return value


def sparkle(artifacts):
    # SwiftPM derives the package identity from the checkout's directory name.
    matches = list(artifacts.glob("*/Sparkle/Sparkle.xcframework"))
    if len(matches) != 1:
        raise ValueError("找不到唯一的 Sparkle 框架，请重新解析 SwiftPM 依赖。")
    return matches[0].parent


def public_key(path):
    if not path.is_file() or path.is_symlink():
        raise ValueError("缺少更新公钥。首次发布由一位维护者执行 make update-key。")
    text = path.read_text(encoding="ascii").strip()
    data = base64.b64decode(text, validate=True)
    if len(data) != 32 or base64.b64encode(data).decode("ascii") != text:
        raise ValueError("Sparkle 公钥格式无效。")
    return text


def configure(app, info, tools, key):
    framework = tools / "Sparkle.xcframework/macos-arm64_x86_64/Sparkle.framework"
    destination = app / "Contents/Frameworks/Sparkle.framework"
    run("ditto", "--norsrc", "--noextattr", framework, destination)
    run("codesign", "--verify", "--deep", "--strict", destination)
    run("ditto", tools / "LICENSE", app / "Contents/Resources/Sparkle-LICENSE.txt")
    info.update(
        SUPublicEDKey=public_key(key),
        SUFeedURL=f"{MAC_CHANNEL}/appcast-{arch(app)}.xml",
        SUEnableAutomaticChecks=False, SUScheduledCheckInterval=86400,
        SUAllowsAutomaticUpdates=False, SUEnableSystemProfiling=False,
        SUVerifyUpdateBeforeExtraction=True, SURequireSignedFeed=True,
        SURequireFeedBundleIdentifier=True, SUSignedFeedFailureExpirationInterval=0,
        SUAllowsKeyRotationBeforeExtraction=False, SUAllowsPackageUpdates=False,
    )


def deliver(source, output):
    """Never merge old frameworks or resources into a new build."""
    if output.suffix != ".app" or output.is_symlink():
        raise ValueError("请指定独立的 .app 构建路径。")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".sunpig-bundle-") as temp:
        ready = Path(temp) / APP
        run("ditto", "--norsrc", "--noextattr", source, ready)
        run("codesign", "--verify", "--deep", "--strict", ready)
        if not output.exists():
            ready.rename(output)
            return
        if read_plist(output)["CFBundleIdentifier"] != read_plist(ready)["CFBundleIdentifier"]:
            raise ValueError("目标包含其他应用，请选择新的输出路径。")
        # Atomic directory exchange. The old app remains untouched if this fails.
        swap = ctypes.CDLL(None, use_errno=True).renamex_np
        swap.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint]
        swap.restype = ctypes.c_int
        if swap(os.fsencode(ready), os.fsencode(output), 2) != 0:  # RENAME_SWAP
            raise OSError(ctypes.get_errno(), "无法替换现有构建产物")


def build(options):
    if options.key and (options.preview or not options.artifacts):
        raise ValueError("签名更新仅用于带 Sparkle 的非预览构建。")
    with tempfile.TemporaryDirectory(prefix="sunpig-build-") as temp:
        app = Path(temp) / APP
        contents = app / "Contents"
        resources = contents / "Resources"
        resources.mkdir(parents=True)
        executable = contents / "MacOS/SunPigMarkdown"
        executable.parent.mkdir()
        run("ditto", "--norsrc", "--noextattr", options.binary, executable)
        linked = subprocess.check_output(["otool", "-L", executable], text=True)
        if ("@rpath/Sparkle.framework/" in linked) != bool(options.key):
            raise ValueError("应用与更新器配置不一致，请重新构建。")
        run("ditto", "--norsrc", "--noextattr", ROOT / "Web/dist", resources / "Web")
        run("ditto", ROOT / "LICENSE", resources / "LICENSE")
        run("ditto", ROOT / "Resources/AppIcon.icns", resources / "AppIcon.icns")
        with (resources / "ThirdPartyNotices.txt").open("wb") as out:
            subprocess.run(["node", ROOT / "Scripts/notices.mjs"], stdout=out, check=True)
        package_codex.bundle(resources / "SunPigCodex", package_codex.resources())
        plist = contents / "Info.plist"
        run(sys.executable, ROOT / "Scripts/release_code.py", "--bundle", plist,
            *(["--next"] if options.next else []))
        info = read_plist(app)
        info["SunPigCodexVersion"] = package_codex.VERSION
        if options.preview:
            info.update(CFBundleIdentifier=BUNDLE_ID + ".preview", CFBundleName="SunPig Markdown Preview",
                        CFBundleDisplayName="SunPig Markdown Preview")
        if options.key:
            configure(app, info, sparkle(options.artifacts), options.key)
        plist.write_bytes(plistlib.dumps(info, sort_keys=False))
        # Sign outside synced folders, and leave Sparkle's nested signatures intact.
        run("codesign", "--force", "--sign", "-", app)
        deliver(app, options.app)
        if options.next:
            run(sys.executable, ROOT / "Scripts/release_code.py", "--record", options.app / "Contents/Info.plist")
        print(f"已生成 {options.app} · Codex {package_codex.VERSION}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", type=Path, required=True)
    parser.add_argument("--binary", type=Path, required=True)
    parser.add_argument("--artifacts", type=Path)
    parser.add_argument("--key", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--preview", action="store_true")
    mode.add_argument("--next", action="store_true")
    try:
        build(parser.parse_args())
    except (ValueError, OSError, KeyError, subprocess.CalledProcessError, plistlib.InvalidFileException) as exc:
        sys.exit(f"无法打包应用。{exc}")
