"""Prepare platform-specific files for the updates branch. No checkout or upload."""

import argparse
import json
import os
from pathlib import Path
import tempfile

import package_codex
import release_code


RELEASES = package_codex.SITE + "/releases"
CHANNELS = package_codex.SITE.replace("github.com/", "raw.githubusercontent.com/") + "/updates"
MAC_CHANNEL = CHANNELS + "/macos"
WINDOWS_FEED = CHANNELS + "/windows/latest.json"
ROOT = Path(__file__).resolve().parents[1]


def build_number(data, platform):
    if not isinstance(data, dict):
        raise ValueError("版本信息应为 JSON 对象")
    # The original Windows manifest predates the explicit build field.
    if (platform == "windows" and "build" not in data and data.get("version") == "26.5.0"
            and data.get("releaseCode", release_code.LEGACY_WINDOWS) == release_code.LEGACY_WINDOWS):
        return 5
    build = data.get("build")
    if type(build) is not int or build <= 0:
        raise ValueError("更新清单缺少有效的构建序号")
    return build


def stage(output, platform, metadata, *payload):
    """Replace only the selected platform and architecture. Never reserialize signatures."""
    destination = output / platform
    if output.is_symlink() or destination.is_symlink():
        raise ValueError("更新目录不能是符号链接")
    destination.mkdir(parents=True, exist_ok=True)
    files = (*payload, metadata)
    for file in files:
        target = destination / file.name
        if (file.is_symlink() or not file.is_file() or target.is_symlink()
                or (target.exists() and not target.is_file())):
            raise ValueError(f"更新清单路径异常 {file.name}")
    incoming = {file.name: file.read_bytes() for file in files}
    build = build_number(json.loads(incoming[metadata.name]), platform)
    current = destination / metadata.name
    if current.exists():
        previous = build_number(json.loads(current.read_bytes()), platform)
        if previous > build:
            raise ValueError("已有更高版本的更新清单，已保留")
        if previous == build:
            if all((destination / f.name).is_file() and
                   (destination / f.name).read_bytes() == incoming[f.name] for f in files):
                return
            raise ValueError("同一构建号已对应其他文件，请先核对发行包")
    elif any((destination / file.name).exists() for file in payload):
        raise ValueError("现有更新清单不完整，请先核对原始分发目录")

    # Keep the previous pair until the feed and manual-check JSON are both in place.
    with tempfile.TemporaryDirectory(dir=destination) as folder:
        temp = Path(folder)
        replaced = []
        for name, content in incoming.items():
            (temp / name).write_bytes(content)
        try:
            for name in incoming:
                target = destination / name
                backup = temp / (name + ".previous")
                if target.exists():
                    backup.write_bytes(target.read_bytes())
                os.replace(temp / name, target)
                replaced.append((target, backup))
        except OSError:
            for target, backup in reversed(replaced):
                if backup.exists():
                    os.replace(backup, target)
                else:
                    target.unlink()
            raise
    print("已准备本地更新清单", destination, "·", ", ".join(f.name for f in files))


def stage_windows(directory, output):
    """The signed installer and the legacy GitHub Latest asset share one manifest."""
    _, package = release_code.read_windows(release_code.read_history())
    config = json.loads((ROOT / "Windows/tauri.conf.json").read_bytes())["plugins"]["updater"]
    if (config["endpoints"] != [WINDOWS_FEED] or not config["pubkey"]
            or config["requireSignedVersion"] is not True):
        raise ValueError("Windows 更新源或签名配置错误")
    manifest = directory / "latest.json"
    filename = f"SunPig-Markdown-{package['label']}-windows-x64-setup.exe"
    installer, signature = directory / filename, directory / (filename + ".sig")
    if any(f.is_symlink() or not f.is_file() for f in (manifest, installer, signature)):
        raise ValueError("Windows 分发目录缺少正式文件或含符号链接")
    data = json.loads(manifest.read_bytes())
    if (package["build"] == 5 or build_number(data, "windows") != package["build"]
            or type(data.get("revision")) is not int
            or any(data.get(k) != package[k] for k in ("version", "releaseCode", "revision"))
            or not isinstance(data.get("platforms"), dict) or set(data["platforms"]) != {"windows-x86_64"}):
        raise ValueError("Windows 清单与当前发布记录不匹配")
    asset = data["platforms"]["windows-x86_64"]
    if (not isinstance(asset, dict) or asset["url"] != f"{RELEASES}/download/{package['tag']}/{filename}"
            or type(asset["size"]) is not int
            or not 0 < asset["size"] == installer.stat().st_size <= 128 * 1024 * 1024
            or not asset["signature"] or asset["signature"] != signature.read_text(encoding="ascii").strip()):
        raise ValueError("Windows 安装包、签名或下载地址与清单不匹配")
    stage(output, "windows", manifest)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--windows", type=Path, required=True, help="已签名的 Windows 分发目录")
    parser.add_argument("--output", type=Path, default=ROOT / "build/updates")
    args = parser.parse_args()
    try:
        stage_windows(args.windows, args.output)
    except (KeyError, ValueError, TypeError, OSError) as error:
        raise SystemExit(f"无法准备更新清单。{error}")
