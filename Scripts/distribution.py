"""Prepare a local macOS release directory. No GitHub credentials or upload."""

import argparse
from datetime import datetime, timezone
from email.utils import format_datetime
import hashlib
from html import escape
import json
import os
from pathlib import Path
import plistlib
import re
import stat
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as xml

import package_codex
import release_code
from macos_bundle import APP, BUNDLE_ID, KEY_ACCOUNT, ROOT, arch, public_key, read_plist, run, sparkle
from update_channels import MAC_CHANNEL, RELEASES, stage


NS = "http://www.andymatuschak.org/xml-namespaces/sparkle"


def initialize(tools, key):
    generate = tools / "bin/generate_keys"
    if key.exists() or key.is_symlink():
        raise ValueError("已有更新公钥，已保留。请使用与它配对的原始签名密钥。")
    run(generate, "--account", KEY_ACCOUNT)
    value = subprocess.check_output([generate, "--account", KEY_ACCOUNT, "-p"], text=True).strip()
    with key.open("x", encoding="ascii") as output:
        output.write(value + "\n")
    public_key(key)
    print("已写入更新公钥", key, "。请备份钥匙串中的更新签名密钥。")


def signer(tools, key):
    # Use only a named account. Tests and offline signing machines may opt into
    # Sparkle's file interface. Never pass a secret value on the command line.
    signing = tools / "bin/sign_update"
    external = os.environ.get("SUNPIG_ED_KEY_FILE")
    if external:
        path = Path(external).resolve(strict=True)
        access = path.stat()
        if (ROOT in path.parents or not stat.S_ISREG(access.st_mode)
                or access.st_uid != os.getuid() or access.st_mode & 0o077):
            raise ValueError("请在仓库外使用仅限当前用户读写的私钥文件。")
        return [signing, "--ed-key-file", path]
    account = ["--account", KEY_ACCOUNT]
    actual = subprocess.check_output([tools / "bin/generate_keys", *account, "-p"], text=True)
    if actual.strip() != public_key(key):
        raise ValueError("钥匙串里的签名密钥与应用公钥不匹配。")
    return [signing, *account]


def sign_file(command, file, signature):
    signed = subprocess.check_output([*command, "-p", file], text=True).strip()
    signature.write_text(signed + "\n", encoding="ascii")
    return signed


def release_notes(code):
    # Publish only the matching reviewed section. Never leak work-in-progress commits.
    text = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    sections = re.split(r"(?m)^##[ \t]+", text)
    matches = [body.strip() for heading, _, body in (s.partition("\n") for s in sections[1:])
               if heading.strip() == code]
    if len(matches) != 1 or not matches[0]:
        raise ValueError(f"请在 CHANGELOG.md 中保留唯一且非空的 ## {code} 版本说明。")
    return matches[0]


def update_description(notes):
    """Only the changelog's headings, paragraphs and bullets. No remote content."""
    parts = [
        '<meta name="color-scheme" content="light dark"><style>'
        'body{font:13px/1.6 -apple-system,sans-serif;margin:12px 15px}'
        'h3{font-size:14px;margin:16px 0 6px}p,ul{margin:0 0 9px}'
        'ul{padding-left:19px}li{margin:0 0 6px}body>:first-child{margin-top:0}</style>'
    ]
    in_list = False
    for line in notes.splitlines():
        line = line.strip()
        bullet = line.startswith("- ")
        if in_list != bullet:
            parts.append("<ul>" if bullet else "</ul>")
            in_list = bullet
        if not line:
            continue
        tag = "li" if bullet else "h3" if line.startswith("### ") else "p"
        plain = re.sub(r"^(?:### |- )", "", line)
        plain = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", plain).replace("**", "").replace("`", "")
        parts.append(f"<{tag}>{escape(plain)}</{tag}>")
    if in_list:
        parts.append("</ul>")
    return "".join(parts)


def appcast(destination, info, archive, signature, notes, command):
    xml.register_namespace("sparkle", NS)
    rss = xml.Element("rss", version="2.0")
    channel = xml.SubElement(rss, "channel")
    xml.SubElement(channel, "title").text = "SunPig Markdown"
    xml.SubElement(channel, f"{{{NS}}}bundleIdentifier").text = info["CFBundleIdentifier"]
    xml.SubElement(channel, "link").text = RELEASES
    item = xml.SubElement(channel, "item")
    code = info["SunPigReleaseCode"]
    xml.SubElement(item, "title").text = f"SunPig Markdown {code}"
    xml.SubElement(item, "pubDate").text = format_datetime(datetime.now(timezone.utc))
    xml.SubElement(item, f"{{{NS}}}version").text = info["CFBundleVersion"]
    xml.SubElement(item, f"{{{NS}}}shortVersionString").text = code
    xml.SubElement(item, f"{{{NS}}}minimumSystemVersion").text = info["LSMinimumSystemVersion"]
    xml.SubElement(item, "description", {f"{{{NS}}}descriptionFormat": "html"}).text = update_description(notes)
    xml.SubElement(item, "enclosure", {
        "url": f"{RELEASES}/download/{code}/{archive.name}",
        "type": "application/octet-stream", "length": str(archive.stat().st_size),
        f"{{{NS}}}edSignature": signature,
    })
    xml.indent(rss)
    xml.ElementTree(rss).write(destination, encoding="utf-8", xml_declaration=True)
    run(*command, destination)
    run(*command, "--verify", destination)


def disk_image(app, destination, temp):
    from dmgbuild import build_dmg
    run("swift", ROOT / "Scripts/InstallerBackground.swift", temp)
    build_dmg(str(destination), "SunPig Markdown", settings={
        "format": "UDZO", "filesystem": "HFS+",
        "files": [str(app)], "symlinks": {"Applications": "/Applications"},
        "icon": str(app / "Contents/Resources/AppIcon.icns"),
        "window_rect": ((180, 140), (640, 388)),
        "background": str(temp / "Install.png"),
        "icon_locations": {APP: (166, 184), "Applications": (474, 184)},
        # Hiding the extension writes FinderInfo to the signed app itself.
        "icon_size": 108, "text_size": 13,
        "grid_spacing": 162, "default_view": "icon-view",
    })
    run("hdiutil", "verify", "-quiet", destination)
    image = plistlib.loads(subprocess.check_output([
        "diskutil", "image", "attach", "--plist", "--nobrowse", "--readOnly", destination
    ]))
    devices = image["system-entities"]
    try:
        volumes = [Path(d["mount-point"]) for d in devices if d.get("mount-point")]
        if len(volumes) != 1 or os.readlink(volumes[0] / "Applications") != "/Applications":
            raise ValueError("镜像中的应用程序快捷方式无效。")
        run("codesign", "--verify", "--deep", "--strict", volumes[0] / APP)
    finally:
        run("diskutil", "eject", devices[0]["dev-entry"])


def checksum(file):
    if not file.is_file() or file.is_symlink():
        raise ValueError(f"缺少常规文件 {file.name}。")
    digest = hashlib.sha256()
    with file.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return f"{digest.hexdigest()}  {file.name}\n"


def verify(directory, key, code, cpu):
    """Verify from a trusted checkout. Never use input filenames from a download."""
    public_key(key)
    manifest = directory / f"SHA256SUMS-{cpu}"
    signature = manifest.with_suffix(".sig")
    if any(not f.is_file() or f.is_symlink() for f in (manifest, signature)):
        raise ValueError("缺少校验清单或签名。")
    run("swift", ROOT / "Scripts/VerifySignature.swift", key, manifest, signature)
    base = f"SunPig-Markdown-{code}-{cpu}"
    assets = [base + ".dmg", base + ".zip", f"SunPig-Codex-{package_codex.VERSION}.zip",
              f"SunPig-macOS-{cpu}.json", f"appcast-{cpu}.xml", "ReleaseNotes.md"]
    allowed = set(assets) | {manifest.name, signature.name, ".DS_Store"}
    if any(entry.name not in allowed for entry in directory.iterdir()):
        raise ValueError("目录中有未列入签名清单的其他文件。请单独核对本架构的八个发行文件。")
    expected = "".join(checksum(directory / name) for name in sorted(assets))
    if expected.encode("ascii") != manifest.read_bytes():
        raise ValueError("分发文件与签名清单不一致。请核对版本、架构和下载内容。")
    print(f"签名有效，已核对 {len(assets)} 个分发文件 · {code} · {cpu}")


def package(options, tools):
    app = options.app.resolve(strict=True)
    info = read_plist(app)
    history = release_code.read_history()
    code = release_code.mac_release(history)
    cpu = arch(app)
    feed = f"appcast-{cpu}.xml"
    if (app.name != APP or info["CFBundleIdentifier"] != BUNDLE_ID
            or info["SunPigReleaseCode"] != code or info["CFBundleVersion"] != str(history[code])
            or info.get("SUFeedURL") != f"{MAC_CHANNEL}/{feed}"
            or info.get("SUPublicEDKey") != public_key(options.key)
            or not all(info.get(k) is True for k in
                       ("SURequireSignedFeed", "SURequireFeedBundleIdentifier", "SUVerifyUpdateBeforeExtraction"))):
        raise ValueError("请使用当前版本和公钥重新打包正式应用。")
    run("codesign", "--verify", "--deep", "--strict", app)
    notes = release_notes(code)
    plugin = package_codex.resources()
    resources = app / "Contents/Resources/SunPigCodex"
    if (info.get("SunPigCodexVersion") != package_codex.VERSION or
            any((resources / name).read_bytes() != data for name, data in plugin.items())):
        raise ValueError("独立插件与随附技能不一致。")
    target = options.output.resolve() / code / cpu
    if target.exists() or target.is_symlink():
        raise ValueError(f"已保留现有分发目录 {target}。如需重建，请指定新的 DIST_DIR。")
    command = signer(tools, options.key)
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as scratch, tempfile.TemporaryDirectory() as work:
        out = Path(scratch) / "assets"
        out.mkdir()
        temp = Path(work)
        base = f"SunPig-Markdown-{code}-{cpu}"
        archive = out / (base + ".zip")
        run("ditto", "-c", "-k", "--keepParent", "--norsrc", "--noextattr", app, archive)
        # Validate the exact archive Sparkle will expand, including nested helpers.
        run("ditto", "-x", "-k", archive, temp / "unpacked")
        run("codesign", "--verify", "--deep", "--strict", temp / "unpacked" / APP)
        signature = sign_file(command, archive, temp / "update.sig")
        run("swift", ROOT / "Scripts/VerifySignature.swift", options.key, archive, temp / "update.sig")
        appcast(out / feed, info, archive, signature, notes, command)
        package_codex.archive(out / f"SunPig-Codex-{package_codex.VERSION}.zip", plugin)
        disk_image(app, out / (base + ".dmg"), temp)
        metadata = dict(bundleIdentifier=BUNDLE_ID, architecture=cpu, code=code, build=history[code],
                        codex=package_codex.VERSION)
        (out / f"SunPig-macOS-{cpu}.json").write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8")
        (out / "ReleaseNotes.md").write_text(f"# SunPig Markdown {code}\n\n{notes}\n", encoding="utf-8")
        manifest = out / f"SHA256SUMS-{cpu}"
        manifest.write_text("".join(checksum(file) for file in sorted(out.iterdir())), encoding="ascii")
        sign_file(command, manifest, manifest.with_suffix(".sig"))
        verify(out, options.key, code, cpu)
        out.rename(target)
    stage(options.channels, "macos", target / f"SunPig-macOS-{cpu}.json", target / feed)
    print(f"本地发行文件已就绪 {target}\n应用 {code} · 构建 {history[code]} · 技能 {package_codex.VERSION}")
    print(f"发布 macOS 标签 {code} 时请指定 --latest=false，保留 Windows 旧版更新入口。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("init", "package", "verify"))
    parser.add_argument("--artifacts", type=Path)
    parser.add_argument("--key", type=Path, required=True)
    parser.add_argument("--app", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--channels", type=Path, default=ROOT / "build/updates")
    parser.add_argument("--cpu", choices=("arm64", "x86_64"))
    args = parser.parse_args()
    if args.action == "verify":
        if not args.output or not args.cpu:
            parser.error("verify 需要分发目录与架构")
        history = release_code.read_history()
        code = release_code.mac_release(history)
        verify(args.output / code / args.cpu, args.key, code, args.cpu)
        return
    if not args.artifacts:
        parser.error("init 和 package 需要 Sparkle 工具目录")
    tools = sparkle(args.artifacts)
    if args.action == "init":
        initialize(tools, args.key)
    else:
        if not args.app or not args.output:
            parser.error("package 需要应用路径和输出路径")
        package(args, tools)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as exc:
        sys.exit(f"分发准备失败。{exc}")
