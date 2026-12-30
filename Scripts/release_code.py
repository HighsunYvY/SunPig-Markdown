"""Maintain macOS feature codes and explicitly selected Windows builds."""

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import plistlib
import random
import re
import tempfile


ROOT = Path(__file__).resolve().parents[1]
INFO = ROOT / "Resources/Info.plist"
HISTORY = ROOT / "Resources/ReleaseCodes.json"
WINDOWS = ROOT / "Windows/ReleaseBuilds.json"
CODE = r"[0-9]{2}[A-Z][0-9A-F]{3}"
# Before the channels split Windows shipped 26K7EA as 26.5.0. Reserve its
# place in the common history without advancing the shipping Mac version.
LEGACY_WINDOWS = "26K7EA"


def checked_history(entries):
    history = dict(entries)
    if not history or len(entries) != len(history):
        raise ValueError("发布记录为空或编码重复")
    for code, build in entries:
        if not re.fullmatch(CODE, code):
            raise ValueError(f"发布编码格式错误 {code!r}")
        if type(build) is not int or build < 1:
            raise ValueError(f"{code} 的构建序号无效")
    if len(set(history.values())) != len(history):
        raise ValueError("构建序号重复")
    return history


def read_history():
    history = json.loads(HISTORY.read_text(encoding="utf-8"), object_pairs_hook=checked_history)
    if not isinstance(history, dict):
        raise ValueError("发布记录应为编码与构建序号的映射")
    if history.get(LEGACY_WINDOWS) != 5:
        raise ValueError("请保留 Windows 已发布的 26K7EA（构建 5）")
    return history


def mac_release(history):
    if len(history) < 2:
        raise ValueError("缺少 macOS 功能版本")
    return max((code for code in history if code != LEGACY_WINDOWS), key=history.get)


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as folder:
        updated = Path(folder) / path.name
        updated.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
        os.replace(updated, path)


def system_version(code, build):
    return f"{int(code[:2])}.{build}.0"


def windows_package(history, entries):
    """Validate every transition, including the original updater's version floor."""
    if not entries or entries[0] != (LEGACY_WINDOWS, 5):
        raise ValueError("请保留 Windows 首发记录 26K7EA（构建 5）")
    last_code, last_revision, last_build = None, 0, 0
    for label, build in entries:
        match = re.fullmatch(f"({CODE})(?:-r([1-9][0-9]*))?", label)
        if not match or match[1] not in history:
            raise ValueError(f"Windows 目标 {label!r} 缺少对应的功能版本")
        code, revision = match[1], int(match[2] or 0)
        if type(build) is not int or not last_build < build <= 65535:
            raise ValueError("Windows 构建序号必须单独递增且不超过 65535")
        if code == last_code:
            if revision != last_revision + 1:
                raise ValueError("同一功能版本请按顺序增加 Windows 修订号")
        elif revision or (last_code and (
                history[code] <= history[last_code] or code[:2] < last_code[:2])):
            raise ValueError("Windows 只能跟进较新的功能版本，首次跟进不带修订号")
        last_code, last_revision, last_build = code, revision, build
    return dict(version=system_version(code, build), releaseCode=code,
                revision=revision, build=build, label=label, tag=f"windows-{label}")


def read_windows(history):
    entries = json.loads(WINDOWS.read_text(encoding="utf-8"), object_pairs_hook=list)
    if not isinstance(entries, list):
        raise ValueError("Windows 发布记录应为版本与构建序号的映射")
    return entries, windows_package(history, entries)


def advance_windows(follow):
    # Lock an ignored file, not the ledger or Tauri configuration. Windows
    # byte-range locks would deny concurrent access by a read-only build.
    lock_path = WINDOWS.parent / "gen/release.lock"
    lock_path.parent.mkdir(exist_ok=True)
    with lock_path.open("a+b") as lock:
        if os.name == "nt":
            import msvcrt
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(lock, fcntl.LOCK_EX)
        history = read_history()
        entries, current = read_windows(history)
        label = follow if follow is not None else f"{current['releaseCode']}-r{current['revision'] + 1}"
        if follow is not None and not re.fullmatch(CODE, follow):
            raise ValueError("跟进版本需要六位功能编码")
        entries.append((label, current["build"] + 1))
        new = windows_package(history, entries)
        write_json(WINDOWS, dict(entries))
        print(f"Windows · {new['tag']} · {new['version']}")


def next_code(history, current, year):
    # Keep the series letter until all suffixes for that year have been used.
    for offset in range(26):
        letter = chr(65 + (ord(current[2]) - 65 + offset) % 26)
        prefix = f"{year % 100:02d}{letter}"
        free = [i for i in range(4096) if f"{prefix}{i:03X}" not in history]
        if free:
            # A retry from the same release history should get the same code.
            rng = random.Random(f"SunPig/{current}/{prefix}")
            return f"{prefix}{rng.choice(free):03X}"
    raise ValueError(f"{year} 年的发布编码已用完")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--bundle", type=Path, metavar="PLIST", help="写入应用的版本信息")
    modes.add_argument("--record", type=Path, metavar="PLIST", help="核对并保存签名后的新版本")
    modes.add_argument("--windows", type=Path, metavar="JSON", help="按 Windows 已选版本生成 Tauri 元数据")
    modes.add_argument("--windows-follow", metavar="CODE", help="Windows 跟进指定的已登记功能版本")
    modes.add_argument("--windows-revision", action="store_true", help="仅增加当前 Windows 版本的修订号")
    modes.add_argument("--check-windows", type=Path, metavar="JSON", help="签名前核对 Windows 构建")
    parser.add_argument("--next", action="store_true", help="为新版本生成编码")
    args = parser.parse_args()
    if args.next and not args.bundle:
        parser.error("--next 只能用于 --bundle")

    if args.windows_follow is not None or args.windows_revision:
        advance_windows(args.windows_follow)
        return

    if args.windows or args.check_windows:
        _, fields = read_windows(read_history())
        if args.windows:
            write_json(args.windows, fields)
            print(fields["label"])
        elif fields["build"] == 5:
            raise ValueError("Windows 26K7EA 已发布，请先选择跟进版本或增加修订号")
        elif json.loads(args.check_windows.read_text(encoding="utf-8")) != fields:
            raise ValueError("Windows 安装包与已选版本不一致，请重新构建")
        return

    if not (args.bundle or args.record):
        history = read_history()
        mac = mac_release(history)
        _, windows = read_windows(history)
        print(f"macOS · {mac} · 构建 {history[mac]}")
        print(f"Windows · {windows['tag']} · {windows['version']} · 构建 {windows['build']}")
        return

    # Only macOS packaging needs a lock on the stable template.
    import fcntl
    with INFO.open("rb") as template:
        fcntl.flock(template, fcntl.LOCK_EX if args.record else fcntl.LOCK_SH)
        history = read_history()
        code = mac_release(history)
        build = history[code]
        if args.next or args.record:
            year = datetime.now(timezone(timedelta(hours=8))).year
            code = next_code(history, code, year)
            build = max(history.values()) + 1

        fields = {
            "SunPigReleaseCode": code,
            "CFBundleVersion": str(build),
            "CFBundleShortVersionString": system_version(code, build),
        }
        info = plistlib.load(template)
        if args.bundle:
            info.update(fields)
            args.bundle.write_bytes(plistlib.dumps(info, sort_keys=False))
        if args.record:
            bundle = plistlib.loads(args.record.read_bytes())
            if (bundle["CFBundleIdentifier"] != info["CFBundleIdentifier"]
                    or any(bundle[k] != v for k, v in fields.items())):
                raise ValueError("应用和待记录的发布编码不匹配，请重新打包")
            history[code] = build
            write_json(HISTORY, history)
        else:
            print("SunPig Markdown ·", code)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, plistlib.InvalidFileException) as error:
        raise SystemExit(f"无法确定 SunPig 发布编码。{error}")
