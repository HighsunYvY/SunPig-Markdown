#!/usr/bin/env python3
"""Read-only SunPig source preflight and portable layout presets (Python 3.9+)."""

import argparse
import json
from pathlib import Path
import re
import stat
import sys
import unicodedata
from urllib.parse import unquote

KINDS = set("line scatter column bar pie donut table interval area heatmap confusion histogram box paired timeline".split())
KEYS = set(("type data source title caption xLabel yLabel x series path unit size columns y details names where "
            "digits xDigits xFormat values sharedLegend stacked xScale scale format view order interval phases "
            "formats groups lines markers panels range xRange palette").split())
PALETTES = ("sea-salt-coral", "blue-pink")
RETIRED_PALETTES = ("auto", "morandi", "morandi-vivid", "google", "original", "academic")
FENCE = re.compile(r"^ {0,3}(\x60{3,}|~{3,})(.*)$")
HEADING = re.compile(r"^ {0,3}(#{1,6})[ \t]+(.*)")
TAG = re.compile(r"\{#((?:fig|tbl|sec):[\w.-]{1,112})\}\s*$")
CAPTION = re.compile(r"^(图|表|figure|fig\.?|table)\s*(?:\d+(?:[.-]\d+)*\b|[:：])", re.I)
REFERENCE = re.compile(r"\[@(?:page:)?((?:sec|fig|tbl|eq):[\w.-]{1,112})\](?![\[(])")
NOTE = re.compile(r"\[\^([^\s\]]+)\](?![\[(])")
IMAGE = re.compile(r'!\[((?:\\.|[^\]\\])*)\]\(\s*(?:<([^>\n]+)>|((?:\\.|[^()\s\\]|\([^()]*\))+))'
                   r'''(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?\s*\)''')
TABLE_RULE = re.compile(r"\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?")
PAGE = "<!-- pagebreak -->"


def units(text):
    return len(text.encode("utf-16-le")) // 2


def prose(text):
    """Mask literal spans without hiding an unmatched backtick's following references."""
    ticks = list(re.finditer(r"\x60+", text))
    pieces, end, by_length, pairs = [], 0, {}, {}
    for match in reversed(ticks):
        pairs[match.start()] = by_length.get(len(match[0]))
        by_length[len(match[0])] = match
    for match in ticks:
        i = match.start()
        if i < end or (i and text[i - 1] == "\\"):
            continue
        close = pairs[i]
        if close:
            pieces.extend((text[end:i], " "))
            end = close.end()
    pieces.append(text[end:])
    visible = re.sub(r"\\(?:\\|\[|\{|!|\$)", " ", "".join(pieces))
    return re.sub(r"\\\(.*?\\\)|(?<!\$)\$(?=[^\s$])[^$\n]*?(?<!\s)\$(?![\d$])", " ", visible)


def unique_fields(pairs):
    fields = dict(pairs)
    if len(fields) != len(pairs):
        raise ValueError
    return fields


def panel_palette(panels):
    """Check only direct panel keys. A filter or column can also be called palette."""
    if isinstance(panels, list):
        return any(isinstance(p, dict) and "palette" in p for p in panels)
    if not isinstance(panels, str):
        return False

    def flow(text):
        # A compact array of maps or a single map after a list dash.
        # Skip quoted text, comments and nested where/names mappings.
        level = 0
        target = 2 if text.startswith("[") else 1
        tokens = (r'''(?<=[{,])\s*(?P<key>palette|"palette"|'palette')\s*:'''
                  r'''|"(?:\\.|[^"\\])*"|'(?:''|[^'])*'|#[^\n]*|[\[\]{}]''')
        for m in re.finditer(tokens, text):
            if m[0] in ("[", "{"):
                level += 1
            elif m[0] in ("]", "}"):
                level -= 1
            elif level == target and m["key"]:
                return True
        return False

    if panels.lstrip().startswith("["):
        return flow(panels.lstrip())
    # Only the first mapping level after each dash can set a panel option.
    dash = key = None
    for line in panels.splitlines():
        item = line.lstrip(" ")
        indent = len(line) - len(item)
        if not item or item.startswith("#"):
            continue
        if re.match(r"-(?:\s|$)", item) and dash in (None, indent):
            dash = indent
            item = item[1:].lstrip()
            key = None
            if not item or item.startswith("#"):
                continue
            indent = len(line) - len(item)
        if dash is not None and key is None:
            key = indent
        if key == indent and (re.match(r"""(?:palette|'palette'|"palette")\s*:""", item)
                              or (item.startswith("{") and flow(item))):
            return True
    return False


def simple_config(body):
    """Parse only the outer keys we need. Leave arbitrary YAML to SunPig."""
    text = body.lstrip()
    if text.startswith("{"):
        try:
            value = json.loads(text, object_pairs_hook=unique_fields, parse_int=str)
        except (json.JSONDecodeError, RecursionError):
            return None
        return value if isinstance(value, dict) else None
    if not re.match(r"[a-zA-Z]\w*:\s", text):
        return {"data": text}
    first = next(s for s in body.splitlines() if s.strip())
    indent = len(first) - len(first.lstrip(" "))
    values = {}
    in_panels, children = False, []
    for line in body.splitlines():
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line.startswith(" " * (indent + 1)) or (in_panels and re.match(r"-(?:\s|$)", line[indent:])):
            if in_panels:
                children.append(line[indent:])
            continue
        key = re.fullmatch(r"([a-zA-Z]\w*):(?:[ \t]+(.*))?", line[indent:])
        if not key:
            return None
        k, raw = key[1], (key[2] or "").strip()
        if k in values:
            raise ValueError
        in_panels = k == "panels"
        if k not in {"source", "type", "caption", "view", "palette"}:
            values[k] = raw
            continue
        if not raw or raw[0] in "|>&*![":
            return None
        if raw[0] == '"':
            try:
                value, pos = json.JSONDecoder().raw_decode(raw)
            except ValueError:
                return None
            if raw[pos:].strip() and not raw[pos:].lstrip().startswith("#"):
                return None
        elif raw[0] == "'":
            quoted = re.fullmatch(r"'((?:[^']|'')*)'\s*(?:#.*)?", raw)
            if not quoted:
                return None
            value = quoted[1].replace("''", "'")
        else:
            value = re.split(r"\s+#", raw, maxsplit=1)[0]
        values[k] = value
    if children:
        values["panels"] = "\n".join([values["panels"], *children])
    return values


class Preflight:
    def __init__(self, path, style):
        self.root = path.parent
        self.style = style
        self.labels, self.notes = {}, {}
        self.refs, self.footrefs = [], []
        self.issues = []
        self.headings = []
        self.charts = self.diagrams = self.images = self.source_references = 0
        self.sources = set()

    def report(self, n, code, text, warning=False):
        self.issues.append({"line": n, "code": code, "level": "warning" if warning else "error", "message": text})

    def define(self, n, target, note=False):
        table = self.notes if note else self.labels
        if target in table:
            self.report(n, "duplicate-note" if note else "duplicate-label",
                        "定义重复，首次定义在第 %d 行。" % table[target])
        else:
            table[target] = n

    def caption(self, n, text, kind):
        tag = TAG.search(text)
        if not tag:
            if re.search(r"\{#(?:fig|tbl):", text):
                self.report(n, "caption-id", "图注或表题的标签格式有误，请将唯一的标签放到末尾。")
            return
        prefix = CAPTION.match(text)
        if not (prefix and tag[1].startswith(kind + ":") and
                (prefix[1].lower() in ("表", "table")) == (kind == "tbl")):
            self.report(n, "caption-kind", "请核对图注或表题前缀，以及 fig 或 tbl 标签。")
        else:
            self.define(n, tag[1])

    def asset(self, n, raw, data=False):
        """Check file metadata only. Never follow a resource symlink or open a URL."""
        if data:
            self.source_references += 1
        else:
            self.images += 1
            if raw.lower().startswith("data:"):
                if len(raw) > 2_800_000 or not re.fullmatch(
                        r"data:image/(?:png|gif|jpe?g|webp);base64,[A-Za-z0-9+/]+={0,2}", raw, re.I):
                    self.report(n, "inline-image", "内嵌图片类型、长度或编码不受支持。")
                return
            try:
                raw = unquote(re.split(r"[?#]", raw, 1)[0], errors="strict")
            except UnicodeError:
                self.report(n, "encoding", "请检查图片路径的 UTF-8 转义。")
                return
        parts = [s for s in raw.split("/") if s != "."]
        if (not parts or any(not s or s.startswith(".") for s in parts)
                or re.search(r"[:\\\x00-\x1f\x7f-\x9f]", raw) or len(parts) > 64
                or len(raw.encode("utf-8")) >= 1024):
            self.report(n, "asset-path", "请使用文稿目录内的相对路径，避开隐藏项及上级目录。")
            return
        suffix = Path(parts[-1]).suffix.lower()
        allowed = (".csv", ".tsv", ".json", ".jsonl") if data else (
            ".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".heic")
        if suffix not in allowed:
            self.report(n, "asset-type", "该文件扩展名不受支持。")
            return
        if data:
            self.sources.add(unicodedata.normalize("NFC", "/".join(parts)))
        current = self.root
        try:
            for part in parts:
                current = current / part
                info = current.lstat()
                if stat.S_ISLNK(info.st_mode) or getattr(info, "st_flags", 0) & getattr(stat, "UF_HIDDEN", 0):
                    self.report(n, "asset-link", "资源路径包含符号链接或隐藏项。")
                    return
            if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= (4 if data else 24) * 1024**2:
                self.report(n, "asset-size", "应使用非空普通文件。数据上限 4 MiB，图片上限 24 MiB。")
        except OSError:
            self.report(n, "asset-missing", "找不到本地资源或无权访问，请检查相对路径。")

    def fence(self, n, info, body):
        if info.lower() == "mermaid":
            self.diagrams += 1
            start = re.sub(r"^\s*%%(?!\{).*?$", "", body, flags=re.M).strip()
            if not re.match(r"(?:graph|flowchart|sequenceDiagram|classDiagram(?:-v2)?)\b", start):
                self.report(n, "diagram-kind", "Mermaid 仅支持流程、时序和类图。")
            if units(body) > 16000 or body.count("\n") >= 350:
                self.report(n, "diagram-limit", "请将 Mermaid 拆成较小的图示。")
            if re.search(r"%%\s*\{|(?:^|[;\n])\s*(?:click|href|links?|classDef|style|linkStyle)\s|"
                         r"@import|url\s*\(|<\s*/?[a-z]", re.sub(r"<br\s*/?>", "", body, flags=re.I), re.I):
                self.report(n, "diagram-content", "请移除初始化指令、链接或自定义样式。")
            return
        if not re.match(r"(?:chart|mermaid)\b", info, re.I):
            return
        header = re.fullmatch(r"chart(?:\s+([a-z]+))?", info)
        if not header:
            self.report(n, "chart-header", "请用小写 chart 加图形类型，或在配置里写 type。")
            return
        self.charts += 1
        if len(body.encode()) > 524288:
            self.report(n, "chart-limit", "图表配置与内嵌数据合计超过 512 KiB。")
            return
        try:
            o = simple_config(body)
        except ValueError:
            self.report(n, "chart-key", "图表配置中有重复字段。")
            return
        if o is None:
            self.report(n, "chart-review", "复杂配置需在 SunPig 检查类型、路径及图注。", True)
            return
        kind = header[1] or o.get("type")
        if not isinstance(kind, str) or kind not in KINDS or (header[1] and "type" in o):
            self.report(n, "chart-type", "请仅指定一次有效图表类型。")
        if o.keys() - KEYS:
            self.report(n, "chart-key", "存在未识别的图表选项，请核对名称。")
        if not body.strip() or ("source" in o) == ("data" in o):
            self.report(n, "chart-data", "图表需要 data 或 source 其中一项。")
        if "source" in o:
            src = o["source"]
            if not isinstance(src, str) or not src:
                self.report(n, "chart-source", "请提供有效的相对文件名。")
            else:
                self.asset(n, src, data=True)
                if "path" in o and not src.lower().endswith(".json"):
                    self.report(n, "chart-path", "文件引用中的 path 只用于 JSON。")
        if o.get("view", "table" if kind == "table" else "chart") not in (
                ("table",) if kind == "table" else ("chart", "table", "both")):
            self.report(n, "chart-view", "请检查图表的 view 选项。")
        if panel_palette(o.get("panels")):
            self.report(n, "chart-palette", "子图共用配色，请将 palette 写在父图顶层。")
        if kind == "table" and "palette" in o:
            self.report(n, "chart-palette", "独立表格不使用配色，请移除 palette。")
        elif o.get("palette") in RETIRED_PALETTES:
            self.report(n, "chart-palette", "旧版配色已移除，此图将使用海盐珊瑚。", True)
        elif "palette" in o and o["palette"] not in PALETTES:
            self.report(n, "chart-palette", "palette 只用于图形，可选 " + "、".join(PALETTES) + "。")
        if isinstance(o.get("caption"), str):
            self.caption(n, o["caption"], "tbl" if kind == "table" or o.get("view") == "table" else "fig")

    def math(self, n, body):
        if not body.strip() or units(body) > 16384:
            self.report(n, "math-length", "独立公式为空或过长。")
        if r"\label" in body:
            label = re.search(r"\\label\{(eq:[\w.-]{1,112})\}\s*$", body)
            if not label or body.count(r"\label") != 1:
                self.report(n, "math-label", r"独立公式末尾使用一个 \label{eq:id}。")
            else:
                self.define(n, label[1])

    def scan(self, source):
        lines = source.split("\n")
        size = len(lines)
        i = 0
        if lines[0].rstrip() == "---":
            end = next((j for j in range(1, size) if lines[j].rstrip() in ("---", "...")), None)
            if end and re.search(r"^[^:#\s][^:\n]*:(?:\s|$)", "\n".join(lines[1:end]), re.M):
                i = end + 1
        image_before = False
        first = None
        while i < size:
            line, n = lines[i], i + 1
            i += 1
            if not line.strip():
                continue
            if line.strip() != PAGE and first is None:
                first = n
            previous, image_before = image_before, False
            match = FENCE.match(line)
            if match and not (match[1].startswith(chr(96)) and chr(96) in match[2]):
                token, info = match[1], match[2].strip()
                end = re.compile(r" {0,3}" + token[0] + "{" + str(len(token)) + r",}[ \t]*")
                while i < size and not end.fullmatch(lines[i]):
                    i += 1
                if i == size:
                    self.report(n, "open-fence", "代码或图表围栏未闭合，后文可能成为源码。")
                else:
                    self.fence(n, info, "\n".join(lines[n:i]))
                    i += 1
                continue
            if line.startswith(("    ", "\t", ">")):
                continue
            text = line.strip()
            if text.startswith(("$$", r"\[")):
                closer = "$$" if text.startswith("$$") else r"\]"
                if len(text) == 2:
                    end = next((j for j in range(i, size) if lines[j].strip() == closer), None)
                    if end is None:
                        self.report(n, "open-math", "独立公式缺少闭合行。")
                        continue
                    self.math(n, "\n".join(lines[i:end]))
                    i = end + 1
                    continue
                if len(text) > 4 and text.endswith(closer):
                    self.math(n, text[2:-2])
                    continue
                self.report(n, "math-delimiter", "跨行独立公式的起止定界符应各占一行。", True)
            text = prose(text)
            if PAGE in text and text != PAGE:
                self.report(n, "pagebreak", "分页符须在顶层单独成行。", True)
            atx = HEADING.fullmatch(text)
            if atx:
                level = len(atx[1])
                title = re.sub(r"\s+#+\s*$", "", atx[2])
                self.headings.append((n, level, title))
                if "{#sec:" in title:
                    key = re.search(r"\s+\{#(sec:[\w.-]{1,112})\}\s*$", title)
                    if key:
                        self.define(n, key[1])
                    else:
                        self.report(n, "section-id", "在标题末尾加空格和 {#sec:id}。")
            note = re.match(r"^\[\^([^\s\]]+)\]:\s*", text)
            if note:
                self.define(n, note[1], note=True)
                text = text[note.end():]
            pictures = list(IMAGE.finditer(text))
            if pictures:
                for picture in pictures:
                    self.asset(n, picture[2] or picture[3])
                if not IMAGE.sub("", text).strip():
                    alt = re.sub(r"(?:\|(?:left|right|center))?(?:\|[1-9]\d{0,3})?$", "", pictures[0][1])
                    image_before = not CAPTION.match(alt)
                    self.caption(n, alt, "fig")
                text = IMAGE.sub("", text)
            elif TAG.search(text) and not atx:
                if previous and CAPTION.match(text) and TAG.search(text)[1].startswith("fig:"):
                    self.caption(n, text, "fig")
                else:
                    j = i
                    while j < size and not lines[j].strip():
                        j += 1
                    if j + 1 < size and "|" in lines[j] and TABLE_RULE.fullmatch(lines[j+1].strip()):
                        self.caption(n, text, "tbl")
                    else:
                        self.report(n, "orphan-label", "请确认标签紧跟图片、位于表格前或附在标题末尾。", True)
            # Ordinary Markdown links win over report references.
            text = re.sub(r"\[[^\[\]\n]*\]\([^)\n]*\)", " ", text)
            self.refs.extend((n, key) for key in REFERENCE.findall(text))
            self.footrefs.extend((n, key) for key in NOTE.findall(text))

        for n, key in self.refs:
            if key not in self.labels:
                self.report(n, "unresolved-reference", "未找到交叉引用目标 " + key + "，请复核标签。")
        for n, key in self.footrefs:
            if key not in self.notes:
                self.report(n, "unresolved-note", "未找到脚注定义。")
        if self.style == "academic":
            titles = [n for n, level, _ in self.headings if level == 1]
            if titles != [first]:
                self.report(first or 1, "academic-title", "自动识别题名时，首个正文块应为全篇唯一的一级标题。", True)
            numbered = [bool(re.match(r"(?:\d+(?:[.．、\s]|$)|第.+?[节章篇]|[一二三四五六七八九十]+、)", title))
                        for _, level, title in self.headings if level >= 2]
            if any(numbered) and not all(numbered):
                self.report(first or 1, "mixed-numbering", "已有手工章节编号，可能停用其他章节的自动编号。", True)
        self.issues.sort(key=lambda row: row["line"])
        errors = sum(item["level"] == "error" for item in self.issues)
        return {"ok": not errors, "scope": "source", "style": self.style,
                "headings": len(self.headings), "charts": self.charts, "diagrams": self.diagrams,
                "images": self.images, "sources": len(self.sources), "sourceReferences": self.source_references,
                "labels": len(self.labels),
                "references": len(self.refs), "footnotes": len(self.notes),
                "errors": errors, "warnings": len(self.issues) - errors, "issues": self.issues}


def unique(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError("预设字段重复。")
    return value


def preset(style, name, options):
    """Match LayoutPreset.Exchange v1 and ReportFormat.valid, without user defaults."""
    academic = style == "academic"
    paper = {"A4": (210, 297), "A3": (297, 420), "Letter": (215.9, 279.4)}
    sides = ("top", "bottom", "left", "right")
    defaults = dict.fromkeys(sides, 30 if academic else 18)
    layout = dict(paper="A4", landscape=False, margins=defaults, pageNumber="automatic",
                  hideFirst=False, chapterLevel=0, contentsLevel=3 if academic else 0, cover=academic,
                  english="", chinese="", points=12 if academic else 10.5, leading=0, headingScale=1, paragraphBefore=0,
                  paragraphAfter=0 if academic else 10.5, indent=academic, justify=academic,
                  compactTable=False, compress=False)
    if not name.strip() or len(name) > 48 or any(not c.isprintable() for c in name):
        raise ValueError("请使用 1 至 48 个可见字符为预设命名。")
    fields = json.loads(options, object_pairs_hook=unique)
    switches = {"autoLandscape", "pageNotes", "floatFigures", "balancePages"}
    optional = switches | {"strategy", "minimumLines", "imagePPI"}
    if not isinstance(fields, dict) or fields.keys() - layout.keys() - optional:
        raise ValueError("设置中含有未知字段。版式由 --style 指定，预设只接受排版参数。")
    # Omit unspecified options so older readers and per-style defaults still work.
    for key in fields:
        if (key in switches or isinstance(layout.get(key), bool)) and type(fields[key]) is not bool:
            raise ValueError(key + " 应为 true 或 false。")
    if fields.get("strategy", "balanced") not in ("balanced", "compact", "strict", "publication"):
        raise ValueError("strategy 仅支持 balanced、compact、strict 或 publication。")
    if "minimumLines" in fields:
        lines = fields["minimumLines"]
        if type(lines) is not int or lines not in (0, 2, 3):
            raise ValueError("minimumLines 应为 0、2 或 3。")
        if lines == 0:
            del fields["minimumLines"]
    if "imagePPI" in fields:
        ppi = fields["imagePPI"]
        if type(ppi) is not int or ppi not in (0, 150, 192, 300):
            raise ValueError("imagePPI 应为 0、150、192 或 300。")
        if "compress" in fields and fields["compress"] != (ppi > 0):
            raise ValueError("compress 与 imagePPI 不一致。保留原图用 0，压缩时使用正数。")
        # ReportFormat.quality encodes 0 and 192 using just the original flag.
        fields["compress"] = ppi > 0
        if ppi in (0, 192):
            del fields["imagePPI"]
    layout.update(fields, style=style)
    if (not isinstance(layout["paper"], str) or layout["paper"] not in paper
            or layout["pageNumber"] not in ("automatic", "right", "center", "hidden")):
        raise ValueError("请核对纸张和页码位置。")
    margins = layout["margins"]
    if not isinstance(margins, dict) or margins.keys() - defaults.keys():
        raise ValueError("margins 只接受 top、bottom、left、right，单位为毫米。")
    margins = layout["margins"] = {**defaults, **margins}
    if not all(type(v) in (int, float) and 6 <= v <= 60 for v in margins.values()):
        raise ValueError("各边页边距须为 6 至 60 毫米。")
    w, h = paper[layout["paper"]]
    if layout["landscape"]:
        w, h = h, w
    if w - margins["left"] - margins["right"] < 90 or h - margins["top"] - margins["bottom"] < 90:
        raise ValueError("正文宽高至少各为 90 毫米。")
    for key, low, high in (("chapterLevel", 0, 2), ("contentsLevel", 0, 4),
                           ("points", 8, 18), ("leading", 1.2, 2.5), ("headingScale", .8, 1.5),
                           ("paragraphBefore", 0, 32), ("paragraphAfter", 0, 32)):
        value = layout[key]
        if (type(value) not in (float, int) or key.endswith("Level") and type(value) is not int
                or not (low <= value <= high or key == "leading" and value == 0)):
            raise ValueError(key + " 超出 SunPig 支持的取值范围。")
    for key in ("english", "chinese"):
        value = layout[key]
        if (not isinstance(value, str) or len(value.encode()) > 240
                or re.search(r'["\\{};<>\x00-\x1f\x7f-\x9f\u2028\u2029]', value)):
            raise ValueError("请使用有效的字体名称。")
    return {"version": 1, "name": name.strip(), "format": layout}


def main():
    parser = argparse.ArgumentParser(description="预检 SunPig Markdown，或生成独立的版式预设。")
    sub = parser.add_subparsers(dest="command", required=True)
    check = sub.add_parser("check", help="只读检查 Markdown")
    check.add_argument("document", type=Path)
    check.add_argument("--style", choices=["original", "academic"], default="original")
    check.add_argument("--json", action="store_true", help="输出结构化诊断")
    create = sub.add_parser("preset", help="生成 SunPig 版式预设，不访问应用或个人偏好")
    create.add_argument("--name", required=True)
    create.add_argument("--style", choices=["original", "academic"], required=True)
    create.add_argument("--settings", default="{}", help="显式覆盖默认值的 JSON 对象")
    create.add_argument("--output", type=Path, help="新建 JSON 文件，省略时输出到终端")
    args = parser.parse_args()
    if args.command == "preset":
        try:
            payload = preset(args.style, args.name, args.settings)
            text = json.dumps(payload, ensure_ascii=False, allow_nan=False, indent=2) + "\n"
            if args.output is None:
                sys.stdout.write(text)
            elif args.output.suffix.lower() != ".json":
                parser.error("预设扩展名应为 .json。")
            else:
                with args.output.open("xb") as stream:
                    stream.write(text.encode("utf-8"))
        except FileExistsError:
            parser.error("已有同名预设，已保留原文件。")
        except (OSError, UnicodeError, RecursionError, json.JSONDecodeError):
            parser.error("请检查设置 JSON 和预设保存位置。")
        except ValueError as exc:
            parser.error(str(exc))
        return 0
    try:
        if not args.document.is_file():
            raise ValueError
        source = args.document.read_text(encoding="utf-8-sig")
        result = Preflight(args.document, args.style).scan(source)
    except (OSError, ValueError, RecursionError):
        parser.error("无法预检文稿，请核对 UTF-8 编码和文件访问权限。")
    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    else:
        for issue in result["issues"]:
            print("第 {line} 行 [{level} · {code}] {message}".format(**issue))
        print("源码预检发现 {errors} 个错误、{warnings} 个警告。共 {charts} 个图表、{references} 处交叉引用。".format(**result))
    return int(not result["ok"])


if __name__ == "__main__":
    sys.exit(main())
