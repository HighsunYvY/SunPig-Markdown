#!/usr/bin/env python3
"""Build an offline two-skill bundle or a local Codex marketplace (Python 3.9+)."""

import argparse
import json
import os
from pathlib import Path
import re
import sys
import tempfile
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
VERSION = "1.1.0"  # Version of the skills, independent of the macOS bundle.
NAME = "sunpig"
MARKET = "sunpig-local"
SOURCES = {
    "sunpig-markdown": ("references/syntax.md", "scripts/sunpig_markdown.py"),
    "sunpig-graphics": ("references/recipe.md", "scripts/sunpig_graphics.py"),
}
SITE = "https://github.com/HighsunYvY/SunPig-Markdown"
DESCRIPTION = "撰写 SunPig Markdown 文稿，用已有实验数据生成科学图表，核对图表数值和正文引用。"
INTERFACE = {
    "displayName": "SunPig Markdown",
    "shortDescription": DESCRIPTION,
    "developerName": "SunPig Markdown contributors",
    "category": "Productivity",
    "websiteURL": SITE,
    "defaultPrompt": [
        "用 SunPig Markdown 整理这份实验报告，检查图表和公式引用。",
        "用已有实验记录生成可复核的 SunPig 图表，保留原始精度。",
    ],
}


def encoded(data):
    return (json.dumps(data, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def resources():
    manifest = {
        "$schema": "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json",
        "name": NAME, "version": VERSION, "description": DESCRIPTION,
        "author": {"name": INTERFACE["developerName"]},
        "repository": SITE, "license": "Apache-2.0",
        "keywords": ["markdown", "sunpig", "charts"],
        "extensions": {"com.openai": {"interface": INTERFACE}},
    }
    files = {"plugin.json": encoded(manifest)}
    # Do not enumerate development directories. Editors, caches and user data
    # cannot implicitly become application resources or plugin contents.
    for name, extras in SOURCES.items():
        prefix = "skills/" + name + "/"
        for part in ("SKILL.md", "agents/openai.yaml", *extras):
            key = prefix + part
            path = ROOT / key
            if path.resolve(strict=True) != path or not path.is_file():
                raise ValueError("技能资源应为普通文件：" + key)
            data = path.read_bytes().replace(b"\r\n", b"\n")
            text = data.decode("utf-8")
            if not text.strip() or "\0" in text or "[TODO" in text:
                raise ValueError("技能内容不完整：" + key)
            if part.endswith(".py"):
                compile(text, key, "exec")
            files[key] = data
        skill = files[prefix + "SKILL.md"].decode()
        header, sep, body = skill.removeprefix("---\n").partition("\n---\n")
        if (not sep or not skill.startswith("---\n") or "name: " + name not in header.splitlines()
                or not re.search(r"(?m)^description: \S", header) or not all(p in body for p in extras)
                or "$" + name not in files[prefix + "agents/openai.yaml"].decode()):
            raise ValueError("请检查技能名称、简介、入口与引用：" + name)
    return files


def bundle(destination, files):
    """Replace only build output from this packager. Leave unknown files alone."""
    dest = destination.absolute()
    if dest.is_symlink() or (dest.exists() and not dest.is_dir()):
        raise ValueError("资源输出位置应为普通目录。")
    if dest.exists():
        dirs = {p for key in files for p in (dest / key).parents}
        for path in dest.rglob("*"):
            if path.is_symlink() or not (path in dirs if path.is_dir()
                                         else path.is_file() and path.relative_to(dest).as_posix() in files):
                raise ValueError("已有输出包含未知文件，请使用独立的构建目录。")
        if any(dest.iterdir()):
            previous = dest / "plugin.json"
            if not previous.is_file() or json.loads(previous.read_text(encoding="utf-8")).get("name") != NAME:
                raise ValueError("已有资源目录不属于 SunPig。")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent, prefix=".sunpig-codex-") as temp:
        stage, old = Path(temp) / "new", Path(temp) / "old"
        for key, data in files.items():
            path = stage / key
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_bytes(data)
        if dest.exists():
            dest.rename(old)
        try:
            stage.rename(dest)
        except OSError:
            if old.exists():
                old.rename(dest)
            raise


def archive(destination, files):
    """The ZIP unpacks into one self-contained local marketplace directory."""
    plugin = "plugins/" + NAME
    marketplace = {
        "name": MARKET,
        "interface": {"displayName": "SunPig Markdown"},
        "plugins": [{
            "name": NAME,
            "source": {"source": "local", "path": "./" + plugin},
            "policy": {"installation": "AVAILABLE", "authentication": "ON_INSTALL"},
            "category": "Productivity",
        }],
    }
    entries = {plugin + "/" + key: value for key, value in files.items()}
    entries[plugin + "/LICENSE"] = (ROOT / "LICENSE").read_bytes()
    entries[".agents/plugins/marketplace.json"] = encoded(marketplace)
    if destination.suffix.lower() != ".zip" or destination.is_symlink():
        raise ValueError("请给独立插件指定新的 .zip 文件。")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".sunpig-zip-") as temp:
        zipfile = Path(temp) / "SunPig-Codex.zip"
        with ZipFile(zipfile, "x") as out:
            for key, data in sorted(entries.items()):
                info = ZipInfo("SunPig-Codex/" + key)
                info.create_system = 3
                info.external_attr = 0o100644 << 16
                out.writestr(info, data, compress_type=ZIP_DEFLATED)
        if destination.exists():
            if not destination.is_file() or destination.read_bytes() != zipfile.read_bytes():
                raise ValueError("目标压缩包已存在且内容不同，请另选文件名。")
            return
        os.link(zipfile, destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="应用资源目录，例如 build/SunPigCodex")
    parser.add_argument("--archive", type=Path, help="独立插件目录压缩包，例如 build/SunPig-Codex.zip")
    options = parser.parse_args()
    try:
        files = resources()
        if options.output and options.archive and options.output.resolve() in options.archive.resolve().parents:
            raise ValueError("独立插件包需保存在应用资源目录以外。")
        if options.output:
            bundle(options.output, files)
        if options.archive:
            archive(options.archive, files)
        print("SunPig Codex", VERSION, "·", len(SOURCES), "项技能 ·", len(files), "份资源")
    except (OSError, ValueError, SyntaxError, AttributeError) as error:
        sys.exit("SunPig Codex 打包失败。" + str(error))


if __name__ == "__main__":
    main()
