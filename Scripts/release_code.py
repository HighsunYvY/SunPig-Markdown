"""Stamp the current release or prepare the next local release for signing."""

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


def checked_history(entries):
    history = dict(entries)
    if not history or len(entries) != len(history):
        raise ValueError("发布记录为空或编码重复")
    for code, build in entries:
        if not re.fullmatch(r"[0-9]{2}[A-Z][0-9A-F]{3}", code):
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
    return history


def system_version(code, build):
    return f"{int(code[:2])}.{build}.0"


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
    modes.add_argument("--windows", type=Path, metavar="JSON", help="生成 Tauri 数字版本并输出当前公开编码")
    parser.add_argument("--next", action="store_true", help="为新版本生成编码")
    args = parser.parse_args()
    if args.next and not args.bundle:
        parser.error("--next 只能用于 --bundle")

    # Windows reads one complete snapshot of the atomically replaced ledger.
    if args.windows:
        history = read_history()
        code = max(history, key=history.get)
        fields = {"version": system_version(code, history[code]), "releaseCode": code}
        args.windows.parent.mkdir(parents=True, exist_ok=True)
        args.windows.write_text(json.dumps(fields) + "\n", encoding="utf-8")
        print(code)
        return

    if not (args.bundle or args.record):
        history = read_history()
        print("SunPig Markdown ·", max(history, key=history.get))
        return

    # Only macOS packaging needs a lock on the stable template.
    import fcntl
    with INFO.open("rb") as template:
        fcntl.flock(template, fcntl.LOCK_EX if args.record else fcntl.LOCK_SH)
        history = read_history()
        code = max(history, key=history.get)
        build = history[code]
        if args.next or args.record:
            year = datetime.now(timezone(timedelta(hours=8))).year
            code = next_code(history, code, year)
            build += 1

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
            with tempfile.TemporaryDirectory(dir=HISTORY.parent) as folder:
                updated = Path(folder) / HISTORY.name
                updated.write_text(json.dumps(history, indent=2) + "\n", encoding="utf-8")
                os.replace(updated, HISTORY)
        else:
            print("SunPig Markdown ·", code)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, plistlib.InvalidFileException) as error:
        raise SystemExit(f"无法确定 SunPig 发布编码。{error}")
