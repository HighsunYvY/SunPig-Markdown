#!/usr/bin/env python3
"""Build small, source-checked SunPig chart snapshots with the Python standard library."""

import argparse
import csv
import json
import math
import re
import sys
from collections import Counter, deque
from datetime import datetime
from decimal import ROUND_HALF_UP, Decimal, DecimalException, localcontext
from pathlib import Path


class Issue(Exception):
    """Diagnostics never interpolate raw records or local paths."""


def require(ok, message):
    if not ok:
        raise Issue(message)


def checked_keys(obj, allowed, required=""):
    require(isinstance(obj, dict) and not obj.keys() - set(allowed.split())
            and set(required.split()) <= obj.keys(),
            "请核对配置，支持的字段为 " + "、".join(allowed.split()) + "。")


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "JSON 含重复键，请明确应保留的记录。")
    return result


def invalid_number(_):
    raise Issue("JSON 含非有限值，请核对原始缺失或无定义的含义。")


def parse(text):
    return json.loads(text, object_pairs_hook=unique, parse_float=Decimal, parse_constant=invalid_number)


def decimal_json(value):
    # Preserve exact source decimals which can only be shown as text.
    f = float(value)
    return f if math.isfinite(f) and Decimal(str(f)) == value else str(value)


def dump(data):
    return json.dumps(data, ensure_ascii=False, separators=(",", ":"), allow_nan=False, default=decimal_json)


def records(path, key=""):
    suffix = path.suffix.lower()
    require(not key or suffix == ".json", "仅 JSON 文件支持 path。")
    with path.open(encoding="utf-8-sig", newline="") as stream:
        if suffix in {".csv", ".tsv"}:
            reader = csv.reader(stream, delimiter="," if suffix == ".csv" else "\t", strict=True)
            data = [[s.strip() or None for s in row] for row in reader if row]
        elif suffix == ".jsonl":
            data = [parse(line) for line in stream if line.strip()]
        else:
            require(suffix == ".json", "支持 CSV、TSV、JSON 和 JSONL。")
            data = parse(stream.read())
            if key:
                for part in key.split("."):
                    require(isinstance(data, dict) and part in data, "找不到指定的 JSON 数据路径。")
                    data = data[part]
            if isinstance(data, dict):
                data = [data]
    require(isinstance(data, list) and data, "数据须为非空记录数组、单条汇总或带表头的二维数组。")
    if isinstance(data[0], list):
        fields = names(data[0], "表头")
        require(len(data) > 1 and all(isinstance(r, list) and len(r) == len(fields) for r in data[1:]),
                "表头与数据列数不一致，或只有表头。")
        data = [dict(zip(fields, row)) for row in data[1:]]
    require(all(isinstance(r, dict) for r in data), "每条记录都需要字段名。")
    return data


# Explicit field selection and review are primary. Catch common mistakes without
# including rejected names, source rows or paths in diagnostics.
PRIVATE = re.compile(r"(?:^|[._/-])(?:text|prompt|response|question|answer|completion|transcript|"
                     r"message|messages|content|context|email|phone|username|address|path|filename|url|uri|"
                     r"password|api[_-]?key|access[_-]?token|secret|原文|原始文本|姓名|电话|邮箱|地址)$", re.I)
FREE_TEXT = re.compile(r"(?:^|[._/-])(?:raw|description|comment|instruction|body|transcription)$", re.I)
LEAK = re.compile(r"[\x00-\x1f\x7f]|(?:^|[\s=:])(?:~?/[^ ]|[A-Za-z]:[\\/]|\\\\)|://|"
                  r"\S+@\S+|(?:sk-|gh[pousr]_)[A-Za-z0-9_-]{12,}|-----BEGIN .*KEY")


def label(s):
    return (isinstance(s, str) and 0 < len(s.encode("utf-16-le")) <= 512
            and s == s.strip() and not LEAK.search(s))


def names(fields, role):
    require(isinstance(fields, list) and fields and all(label(k) for k in fields)
            and len(set(fields)) == len(fields), role + " 需要非空、不重复的字段名列表。")
    return fields


def inspect(rows):
    counts = {}
    for row in rows:
        for k, value in row.items():
            if not label(k) or PRIVATE.search(k):
                continue
            item = counts.setdefault(k, {"present": 0, "null": 0, "na": 0, "nested": 0})
            item["present"] += 1
            item["null"] += value in (None, "")
            item["na"] += value == "N/A"
            item["nested"] += isinstance(value, (dict, list))
            if len(rows) == 1 and isinstance(value, list):
                item["length"] = len(value)
    return {"rows": len(rows), "fields": counts}


DECIMAL = re.compile(r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[Ee][+-]?[0-9]+)?")


def number(value):
    s = str(value)
    require(len(s) <= 128 and DECIMAL.fullmatch(s), "计算字段包含非数值，需先明确指标与缺失口径。")
    v = Decimal(s)
    require(v.is_finite() and (not v or -324 <= v.adjusted() <= 308), "数值超出绘图范围。")
    return v


def derived(v):
    # Round only computed results to the finite double used by WebKit.
    f = float(v)
    require(math.isfinite(f) and (f or not v), "计算结果超出绘图范围，请调整单位。")
    return f


def gap(v):
    return v in (None, "", "N/A")


def key_of(row, by):
    require(all(not gap(row.get(k)) and not isinstance(row[k], (list, dict)) for k in by),
            "分组或配对键缺失，请补充 run、划分、种子或样本身份。")
    return tuple(row[k] for k in by)


def check_identity(row, known, fields):
    for key in fields:
        if key in row and not gap(row[key]):
            require(known.setdefault(key, row[key]) == row[key],
                    "同组记录混用了不同的 " + key + "，请补充分组、筛选或配对条件。")


def difference(left, right):
    if gap(left) or gap(right):
        return "N/A" if "N/A" in (left, right) else None
    return derived(number(left) - number(right))


def summarize(rows, by, rule):
    groups = {}
    for row in rows:
        groups.setdefault(key_of(row, by), []).append(row)
    output = []
    for key, batch in groups.items():
        out = dict(zip(by, key))
        if rule["op"] == "paired_difference":
            checked_keys(rule, "op arm left right column as", "arm left right column as")
            arm, col, name = rule["arm"], rule["column"], rule["as"]
            left, right = str(rule["left"]), str(rule["right"])
            require(by and arm not in by and len(batch) == 2 and left != right,
                    "配对差需要完整匹配键，每组恰有两条不同组别的记录。")
            for k in ("seed", "split", "fold", "dataset"):
                require(k == arm or batch[0].get(k) == batch[1].get(k),
                        "配对两侧的 " + k + " 不一致，请核对匹配键。")
            pair = {str(r[arm]): r[col] for r in batch if arm in r and col in r}
            require(pair.keys() == {left, right}, "存在缺对、重复组、缺失字段或额外组别，无法确定配对差。")
            require(not {name, name + "_left", name + "_right"} & out.keys(), "配对差列与匹配键重名。")
            out.update({name + "_left": pair[left], name + "_right": pair[right],
                        name: difference(pair[left], pair[right])})
        else:
            checked_keys(rule, "op metrics", "metrics")
            metrics = rule["metrics"]
            require(isinstance(metrics, dict) and metrics and not metrics.keys() & out.keys(),
                    "aggregate 需要与分组键不同的 metrics。")
            for name, stat in metrics.items():
                method = stat["op"]
                if method == "count":
                    checked_keys(stat, "op")
                    out[name] = len(batch)
                else:
                    checked_keys(stat, "op column", "column")
                    col = stat["column"]
                    require(method in {"mean", "sum"} and all(not gap(r.get(col)) for r in batch),
                            "汇总需要明确的 mean 或 sum，且每条记录都有可用数值。")
                    total = sum(number(r[col]) for r in batch)
                    out[name] = derived(total / len(batch)) if method == "mean" else total
        output.append(out)
    return output


def transform(rows, by, rule):
    op = rule["op"]
    if op in {"paired_difference", "aggregate"}:
        return summarize(rows, by, rule)
    inputs = {"rolling_mean": ["column"], "sd_bounds": ["mean", "sd"], "unpack_interval": ["column"],
              "ratio": ["numerator", "denominator"], "difference": ["left", "right"]}
    require(op in inputs, "未知的 derive 运算。")
    fields = inputs[op]
    outputs = ["low", "high"] if op in {"sd_bounds", "unpack_interval"} else ["as"]
    expected = " ".join(["op", *fields, *outputs] + (["window"] if op == "rolling_mean" else []))
    checked_keys(rule, expected, expected)
    cols = names([rule[k] for k in fields], op)
    target = names([rule[k] for k in outputs], op)
    require(all(not row.keys() & set(target) for row in rows), "派生字段不能覆盖已有列。")
    require(all(any(k in r for r in rows) for k in cols), "找不到派生字段的输入列。")
    windows, identities = {}, {}
    if op == "rolling_mean":
        size = rule["window"]
        require(type(size) is int and size > 0, "窗口长度须为正整数。")
    for row in rows:
        if not any(k in row for k in cols):
            continue  # An unrelated event does not consume a window position.
        require(all(k in row for k in cols), "同一记录中缺少计算所需的另一列。")
        raw = [row[k] for k in cols]
        if any(gap(v) for v in raw):
            for key in target:
                row[key] = "N/A" if "N/A" in raw else None
            if op == "rolling_mean":
                windows.pop(key_of(row, by), None)
            continue
        if op == "unpack_interval":
            # Only the declared two scalar endpoints cross into the snapshot.
            # Never project the original arrays or estimate any interval.
            pair = raw[0]
            require(isinstance(pair, list) and len(pair) == 2,
                    "unpack_interval 需要已有的 [下界, 上界] 二元数组。")
            require(all(gap(v) for v in pair) or not any(gap(v) for v in pair)
                    and numeric(pair[0]) <= numeric(pair[1]), "请核对区间端点，两端应成对出现且按下界、上界排列。")
            row[target[0]], row[target[1]] = pair
            continue
        values = [number(v) for v in raw]
        if op == "rolling_mean":
            k = key_of(row, by)
            check_identity(row, identities.setdefault(k, {}),
                           ("run", "run_id", "seed", "split", "fold", "arm", "dataset", "group"))
            buf, total = windows[k] if k in windows else (deque(), Decimal(0))
            buf.append(values[0])
            total += values[0]
            if len(buf) > size:
                total -= buf.popleft()
            windows[k] = (buf, total)
            if len(buf) == size:
                row[target[0]] = derived(total / size)
        elif op == "sd_bounds":
            center, sd = values
            require(sd >= 0, "标准差不能为负。")
            row[target[0]], row[target[1]] = derived(center - sd), derived(center + sd)
        elif op == "ratio":
            num, den = values
            require(0 <= num <= den and all(v == v.to_integral_value() for v in values),
                    "计数分数要求分子、分母为非负整数且分子不超过分母。")
            row[target[0]] = derived(num / den) if den else "N/A"
        else:
            row[target[0]] = difference(*values)
    return rows


def readings(rows, where):
    require(isinstance(where, dict) and all(not isinstance(v, (list, dict)) for v in where.values()),
            "where 需要字段与标量的精确对应。")
    for key in where:
        require(not PRIVATE.search(key) and not FREE_TEXT.search(key) and any(key in r for r in rows),
                "where 使用了未知或敏感字段。")
    def matches(a, b):
        if a is None or b is None:
            return a is b
        if isinstance(a, (str, bool)) or isinstance(b, (str, bool)):
            return chart_text(a) == chart_text(b)
        return a == b
    result = [r for r in rows if all(k in r and matches(r[k], v) for k, v in where.items())]
    require(result, "没有符合 where 条件的数据。")
    return result


def projection(rows, spec):
    fields = names(spec["select"], "select")
    require(not any(PRIVATE.search(k) for k in fields), "请移除文本、隐私、路径或密钥字段，仅选择非敏感指标。")
    by = names(spec["groupBy"], "groupBy") if spec.get("groupBy", []) != [] else []
    constants = spec.get("constants", {})
    require(isinstance(constants, dict) and constants.keys() <= set(fields)
            and all(not isinstance(x, (dict, list)) for x in constants.values()),
            "constants 只能注入 select 指定的标量。")
    row_id = spec.get("rowId")
    require(row_id is None or row_id in fields and row_id not in constants, "请将独立行号列纳入 select。")
    for i, row in enumerate(rows, 1):
        require(not row.keys() & constants.keys() and row_id not in row, "常量或行号会覆盖已有记录。")
        row.update(constants)
        if row_id:
            row[row_id] = i
    rows = readings(rows, spec.get("where", {}))
    matched = len(rows)
    require(all(any(k in r for r in rows) for k in by), "groupBy 的字段没有记录。")
    for rule in spec.get("derive", []):
        rows = transform(rows, by, rule)
    result = []
    used = set()
    for row in rows:
        selected = {k: row[k] if row[k] != "" else None for k in fields if k in row}
        if not selected:
            continue
        for k, v in selected.items():
            require(not isinstance(v, (dict, list)) and (not isinstance(v, str) or label(v)),
                    "快照仅接受数值、空值和简短的安全标签，请检查嵌套字段、路径或原始文本。")
            if FREE_TEXT.search(k) and not gap(v):
                require(DECIMAL.fullmatch(str(v)), "请移除原始文本，只保留非敏感指标和匿名标签。")
        used.update(selected)
        result.append(selected)
    require(used == set(fields), "select 中有未记录的列。请检查列名、过滤条件与完整窗口数量。")
    require(len(fields) <= 256 and len(result) <= 50000 and len(result) * len(fields) <= 250000,
            "快照超过图表行列限制，请筛选目标数据或分图。")
    return result, matched


def numeric(v):
    n = number(v)
    require(Decimal(str(derived(n))) == n, "绘图数值会丢失精度，请核对原值或将数字编号指定为分类。")
    return n


def formats(config, rows, fields):
    for col, fmt in config.items():
        checked_keys(fmt, "format digits unit numerator denominator best undefinedWhenZero")
        zero = fmt.get("undefinedWhenZero")
        if "undefinedWhenZero" in fmt:
            require(zero in fields and zero != col, "undefinedWhenZero 需指定另一个已选数值列。")
        mode = fmt.get("format", "number")
        require(fmt and col in fields and mode in {"number", "percent", "pp", "fraction"}
                and ("unit" not in fmt or label(fmt["unit"]))
                and fmt.get("best", "max") in {"max", "min"}, "请核对 formats 的列名、格式和最优方向。")
        digits = fmt.get("digits", 0)
        require(type(digits) is int and 0 <= digits <= 9, "digits 应为 0 到 9 的整数。")
        check = mode == "fraction" or "numerator" in fmt or "denominator" in fmt
        a, b = fmt.get("numerator"), fmt.get("denominator")
        require(not check or a != b and {a, b} <= fields, "分数需要 select 中两个不同的分子、分母列。")
        for row in rows:
            if zero and not gap(row.get(zero)) and numeric(row[zero]) == 0:
                require(gap(row.get(col)), "无定义条件与已有数值冲突，请核对指标。")
            if gap(row.get(col)):
                continue
            v = numeric(row[col])
            if check:
                denominator = numeric(row[b])
                require(denominator != 0, "分母为零时，指标无定义，应保留 N/A。")
                ratio = numeric(row[a]) / denominator
                require(abs(v - ratio) <= Decimal("1e-12") * max(abs(v), abs(ratio)),
                        "正式分数与分子、分母不一致，请核对统计口径与精度。")


EXTENDED = set("heatmap confusion histogram box paired timeline".split())


def instant(v):
    require(isinstance(v, str) and re.fullmatch(
        r"\d{4}-\d\d-\d\d(?:T\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-3]):[0-5]\d|[+-]14:00))?", v),
        "日期需为 YYYY-MM-DD，时间还需带 Z 或 ±HH:mm 时区。")
    return datetime.fromisoformat(v.replace("Z", "+00:00") if len(v) > 10 else v + "T00:00+00:00")


def extended(o, rows, x, ys, group):
    kind = o["type"]
    matrix = kind in {"heatmap", "confusion"}
    timeline, histogram = kind == "timeline", kind == "histogram"
    require(len(ys) == (5 if kind == "box" else 2) and (not group or timeline),
            "请核对固定图形的 y 字段数量。泳道分组只适用于时间线。")
    require(not o.keys() & {"order", "interval", "stacked", "markers", "lines"}
            and ("xScale" not in o or o["xScale"] == ("linear" if timeline or histogram else "category"))
            and (o.get("scale") != "log" or kind in {"box", "paired"}), "此图形的选项与坐标轴不兼容。")
    require(len(rows) <= (576 if matrix else 512 if histogram else 32)
            and all(not gap(r.get(x)) and (not group or not gap(r.get(group))) for r in rows),
            "分类或泳道有空值，或图形超出行数限制。")
    ids = {str(r[x]) for r in rows}
    values = []
    if matrix:
        vertical = {str(r[ys[0]]) for r in rows if not gap(r.get(ys[0]))}
        cells = {(str(r[x]), str(r[ys[0]])) for r in rows if not gap(r.get(ys[0]))}
        size = len(ids | vertical) if kind == "confusion" else max(len(ids), len(vertical))
        require(len(cells) == len(rows) and size <= 24, "请检查空行标签、重复格和矩阵维度，单边最多 24 类。")
        values = [numeric(r[ys[1]]) for r in rows if not gap(r.get(ys[1]))]
        if kind == "confusion":
            require(all(v >= 0 for v in values) and ("range" not in o or numeric(o["range"][0]) >= 0),
                    "混淆矩阵的数值与色标应非负。")
    elif histogram:
        bins = sorted((numeric(r[x]), numeric(r[ys[0]]), numeric(r[ys[1]])) for r in rows)
        require(all(a < b and v >= 0 and (not i or bins[i-1][1] <= a) for i, (a, b, v) in enumerate(bins)),
                "直方图需要互不重叠的正宽分箱和非负高度。")
        values = [Decimal(0), *(v for _, _, v in bins)]
    elif timeline:
        dated = not DECIMAL.fullmatch(str(rows[0][ys[0]]))
        require(not group or len({r[group] for r in rows}) <= 8, "时间线最多支持 8 条泳道。")
        if dated:
            require(not o.keys() & {"range", "format", "digits", "unit"} and not set(ys) & o.get("formats", {}).keys(),
                    "日期时间线保留 UTC，请移除数值格式、单位和范围。")
        for r in rows:
            a, b = [(instant if dated else numeric)(r[k]) for k in ys]
            require(a <= b, "时间线终点早于起点。")
            values.extend([a, b])
    else:
        require(len(ids) == len(rows), "箱线图类别和配对图 ID 需要唯一。")
        for row in rows:
            data = [numeric(row[k]) for k in ys if not gap(row.get(k))]
            require(kind != "box" or len(data) == 5 and data == sorted(data),
                    "箱线图需要完整的下须 ≤ Q1 ≤ 中位数 ≤ Q3 ≤ 上须。")
            values.extend(data)
    check_range(o, values)


def check_range(o, values):
    require(values, "所选图形没有可绘制的数值。")
    if "range" in o:
        require(isinstance(o["range"], list) and len(o["range"]) == 2, "range 需要上下界。")
        low, high = map(numeric, o["range"])
        require(low < high and low <= min(values) and high >= max(values), "range 会截断数据、区间或零基线。")
        values.append(low)
    require(o.get("scale") != "log" or min(values) > 0, "对数纵轴要求正数。")


X_OPTIONS = {"xRange", "xFormat", "xDigits"}


def x_domain(o, coords):
    # Limits and reference positions use original data units, even with percent labels.
    lo, hi = min(coords), max(coords)
    if "xRange" in o:
        limits = o["xRange"]
        require(isinstance(limits, list) and len(limits) == 2, "xRange 需要两个数值界限。")
        left, right = map(numeric, limits)
        require(left < right and left <= lo and hi <= right, "xRange 应递增且不能截断横轴观测。")
        lo, hi = left, right
    require(o.get("xScale") != "log" or lo > 0, "对数横轴要求正数观测和正数下限。")
    mode, digits = o.get("xFormat", "number"), o.get("xDigits", 0)
    require(mode in {"number", "percent", "pp"} and type(digits) is int and 0 <= digits <= 9,
            "xFormat 支持 number、percent 或 pp，xDigits 为 0 到 9 的整数。")
    require(math.isfinite(float(hi) - float(lo)), "横轴跨度超出绘图范围。")
    bounds = [float(x) * (100 if mode != "number" else 1) for x in (lo, hi)]
    require(all(map(math.isfinite, bounds)), "横轴比例数值超出显示范围。")
    if "xDigits" in o and lo != hi:
        # Match Intl.NumberFormat: shift the decimal before rounding, without
        # introducing a binary multiplication error at e.g. 0.145.
        quantum = Decimal(1).scaleb(-digits)
        labels = {(x * (100 if mode != "number" else 1)).quantize(quantum, rounding=ROUND_HALF_UP)
                  for x in (lo, hi)}
        require(len(labels) == 2, "xDigits 会让横轴两端显示相同数值，请增加位数或省去 xDigits。")
    return lo, hi


def dimensions(o, rows, fields):
    kind, x, ys, group = o["type"], o["x"], o["y"], o.get("series")
    ys = names([ys] if isinstance(ys, str) else ys, "y")
    require({x, *ys} <= fields and x not in ys and (not group or group in fields - {x, *ys}),
            "请在 select 内为 x、y 和 series 指定不同的列。")
    if "size" in o:
        size = o["size"]
        require(kind == "scatter" and size in fields - {x, group, *ys}, "size 需要独立的散点面积字段。")
        sizes = [numeric(r[size]) for r in rows if any(not gap(r.get(k)) for k in ys)]
        require(sizes and min(sizes) >= 0, "散点面积需要非负数值。")
    require("phases" not in o or kind in {"line", "area", "scatter"}, "phases 需要连续数值横轴。")
    if "details" in o:
        require(set(names(o["details"], "details")) <= fields, "details 需要 select 中的字段。")
    require(o.get("xScale", "category") in {"log", "linear", "category"} and o.get("scale", "linear") in {"log", "linear"},
            "请核对 xScale 与 scale。")
    if kind in EXTENDED:
        return extended(o, rows, x, ys, group)
    pie, bars = kind in {"pie", "donut"}, kind in {"column", "bar"}
    line, area, dot = kind in {"line", "area"}, kind == "area", kind == "interval"
    band = o.get("interval")
    stacked = o.get("stacked", area)
    require(not stacked or (bars or area) and not band, "堆叠只适用于无区间的面积图或柱形图。")
    require(not (bars and o.get("xScale", "category") != "category" or (bars or area) and o.get("scale") == "log"
                 or kind == "scatter" and o.get("xScale") == "category"), "图形与指定坐标轴不兼容。")
    require(not pie or len(ys) == 1 and not o.keys() & set("scale range xScale series xLabel yLabel interval markers".split()),
            "饼图与环形图仅使用一列分类和一列非负数值。")
    require(not dot or band and "xScale" not in o, "点区间图需提供 interval 并使用分类标签。")
    if "interval" in o:
        checked_keys(band, "low high kind label unit style", "low high kind")
        lo, hi = band["low"], band["high"]
        require({lo, hi} <= fields and len({lo, hi, *ys}) == 3 and len(ys) == 1 and not area
                and all(label(band[k]) for k in {"label", "unit"} & band.keys())
                and band["kind"] in {"ci", "sd", "se", "range", "bounds"}
                and band.get("style", "bars") in ({"bars", "band"} if kind == "line" else {"bars"}),
                "区间需要单个 y、不重复的上下界、明确类型和合适的样式。")
    order = o.get("order")
    require("order" not in o or (line or kind == "scatter") and order in {"input", "x"}, "请核对 order。")
    if "lines" in o:
        require(line and o["lines"] and set(o["lines"].values()) <= {"faint", "solid", "dashed", "dotted"},
                "线型只用于折线与面积图。")
    active = [r for r in rows if not line or any(k in r for k in ys) or
              band and any(not gap(r.get(k)) for k in [lo, hi])]
    require(active and all(not gap(r.get(x)) and (not group or not gap(r.get(group))) for r in active),
            "观测缺少横坐标或分组。")
    linear = kind == "scatter" or line and (o.get("xScale") in {"linear", "log"} or "xScale" not in o
             and all(DECIMAL.fullmatch(str(r[x])) and not re.match(r"[-+]?0\d", str(r[x])) for r in active))
    require(linear or not X_OPTIONS.intersection(o) and "phases" not in o,
            "xRange、xFormat、xDigits 和 phases 需要数值横轴。")
    require(order != "x" or linear, "order: x 需要数值横轴。")
    coords = [numeric(r[x]) if linear else chart_text(r[x]) for r in active]
    if linear:
        x_min, x_max = x_domain(o, coords)
        if "phases" in o:
            spans = o["phases"]
            require(isinstance(spans, list) and 1 <= len(spans) <= 12, "phases 需要 1 至 12 个阶段。")
            last = x_min
            for span in spans:
                checked_keys(span, "from to label", "from to")
                require("label" not in span or label(span["label"]) and len(span["label"].encode("utf-16-le")) <= 160,
                        "阶段标签需要 1 至 80 个字符。")
                start, end = numeric(span["from"]), numeric(span["to"])
                require(last <= start < end <= x_max, "阶段需有序、互不重叠且位于横轴范围内。")
                last = end
    if line and linear and order != "input":
        require(len(set(coords)) == len({str(r[x]) for r in active}), "同一数值横坐标有多种写法，请核实身份或使用 order: input。")
    if linear and order == "input" and (area or band and band.get("style") != "bars"):
        require(all(a < b for a, b in zip(coords, coords[1:])), "面积图和连续区间带需要递增的横坐标。")
    seen, series, present, totals = set(), set(), set(), {}
    values = [Decimal(0)] if bars or area else []
    for row, pos in zip(active, coords):
        if band:
            a, b, c = row.get(lo), row.get(hi), row.get(ys[0])
            if not gap(a) or not gap(b):
                require(not any(gap(z) for z in [a, b, c]) and numeric(a) <= numeric(c) <= numeric(b),
                        "请检查区间，确保上下界成对且包含观测值。")
                values.extend([numeric(a), numeric(b)])
        for y in ys:
            if line and y not in row and not band:
                continue
            key = (chart_text(row[group]) if group else None, y)
            series.add(key)
            require(kind == "scatter" or line and order == "input" or (pos, key) not in seen,
                    "同组同指标的横坐标重复。请明确分组，逐行折线轨迹请指定 order: input。")
            seen.add((pos, key))
            if gap(row.get(y)):
                require(not pie and not stacked, "扇区或堆叠分量存在空值。")
                continue
            v = numeric(row[y])
            require(not (pie or stacked and area) or v >= 0, "扇区及堆叠面积图需要非负值。")
            values.append(v)
            present.add(key)
            if stacked:
                k = (pos, v >= 0)
                totals[k] = totals.get(k, 0) + v
    limit = 9 if kind == "scatter" else 8
    require(0 < len(series) <= limit and present == series and set(ys) == {y for _, y in present},
            f"请检查指标列和分组。当前图形需要 1 到 {limit} 条有实际观测的系列。")
    n = len(set(coords))
    rename = o.get("names", {})
    legend = {tuple(rename.get(k, k) for k in [g, y if not g or len(ys) > 1 else None] if k)
              for g, y in series}
    require(len({" · ".join(parts) for parts in legend}) == len(series), "图例名称重复，请核对 names 和分组。")
    if bars or dot or pie:
        require(len({rename.get(k, k) for k in coords}) == n, "分类名称重复，请核对 names。")
    require(not stacked or len(seen) == n * len(series), "堆叠图缺少分量。")
    require(not pie or n <= 8 and max(values) > 0, "扇区超过八个或总量为零。")
    require(not (bars or dot) or n <= (80 if kind == "column" else 24) and n * len(series) <= 120,
            "分类或系列过多，请分图展示。")
    if "markers" in o:
        require(isinstance(o["markers"], list) and 1 <= len(o["markers"]) <= 12, "markers 需要 1 到 12 条参考线。")
        for mark in o["markers"]:
            checked_keys(mark, "x y label")
            require("label" not in mark or label(mark["label"]) and len(mark["label"].encode("utf-16-le")) <= 160,
                    "参考线标签需要 1 至 80 个字符。")
            require(("x" in mark) != ("y" in mark), "每条参考线仅允许 x 或 y。")
            if "x" in mark:
                require(linear and x_min <= numeric(mark["x"]) <= x_max, "参考线超出横轴范围。")
            else:
                values.append(numeric(mark["y"]))
    for total in totals.values():
        derived(total)
        values.append(total)
    check_range(o, values)
    return (kind, (band or {}).get("label"), o.get("size"), frozenset(legend))


BASE_CHART = ("type title x y series where names xLabel yLabel xScale xRange xFormat xDigits "
              "scale range format digits unit values order details interval markers lines stacked size phases")
CHART = BASE_CHART + " caption view columns formats groups panels sharedLegend palette"
PALETTES = ("sea-salt-coral", "blue-pink")
RETIRED_PALETTES = ("auto", "morandi", "morandi-vivid", "google", "original", "academic")
KINDS = EXTENDED | set("line area scatter pie donut column bar interval table".split())


def check_axis(o, units):
    ys = o["y"] if isinstance(o["y"], list) else [o["y"]]
    if o["type"] in {"heatmap", "confusion", "histogram"}:
        ys = ys[1:]
    fmt = o.get("formats", {})
    interval = o.get("interval", {})
    keys = ys + [interval.get("low"), interval.get("high")]
    display_units = {o.get("unit"), interval.get("unit"), *(fmt.get(k, {}).get("unit") for k in keys)}
    modes = {fmt.get(k, {}).get("format", o.get("format", "number")) for k in ys}
    modes.update(fmt[k]["format"] for k in (interval.get("low"), interval.get("high"))
                 if k in fmt and "format" in fmt[k])
    require(len({units[k] for k in keys if k in units}) <= 1 and len(display_units - {None}) <= 1
            and len({"number" if m == "fraction" else m for m in modes}) <= 1,
            "同轴数据与区间应有相同单位和可比显示格式，请分别使用子图。")


def chart_text(v):
    # The renderer compares unformatted cells as strings, including "01".
    if isinstance(v, Decimal):
        v = decimal_json(v)
    return v if isinstance(v, str) else dump(v)


def visible(rows, criteria, fields):
    require(isinstance(criteria, dict) and criteria.keys() <= fields
            and all(v is not None and not isinstance(v, (list, dict)) for v in criteria.values()),
            "chart.where 与子图 where 需要 select 中的字段和确切的非空值。")
    if not criteria:
        return rows
    conditions = {k: chart_text(v) for k, v in criteria.items()}
    result = [r for r in rows if all(r.get(k) is not None and chart_text(r[k]) == v for k, v in conditions.items())]
    require(result, "图形或子图的 where 未匹配任何观测，请检查组名与筛选值。")
    return result


def chart(o, rows, selected, ref, units):
    checked_keys(o, CHART, "type")
    kind = o["type"]
    view = o.get("view", "table" if kind == "table" else "chart")
    require(kind in KINDS and view in {"table", "chart", "both"} and (kind != "table" or view == "table"),
            "请核对图形类型与 view。")
    if "palette" in o:
        require(kind != "table" and o["palette"] in PALETTES,
                "palette 只用于图形，可选 " + "、".join(PALETTES) + "。")
    # Only the parent block can carry a caption. A combined chart and table
    # has one figure caption; a separately referenced table needs its own block.
    if "caption" in o:
        caption = o["caption"]
        require(label(caption), "caption 需要一行简短的图注或表题。")
        if "{#" in caption:
            prefix, key = ("表|table", "tbl") if view == "table" else (r"图|figure|fig\.?", "fig")
            require(caption.count("{#") == 1 and
                    re.match(r"(?i)^(?:" + prefix + r")\s*(?:[：:]|[0-9]+(?:[.-][0-9]+)*\b)", caption) and
                    re.search(r"\{#" + key + r":[\w.-]{1,112}\}$", caption),
                    "编号图注请写作 图：说明 {#fig:id}，独立表题请写作 表：说明 {#tbl:id}。")
    require(kind != "table" or not o.keys() & set("range xScale scale interval markers lines stacked order panels phases size".split()),
            "独立表格不使用坐标、分面、参考线、堆叠或区间。")
    for key in {"formats", "groups"} & o.keys():
        require(isinstance(o[key], dict) and o[key], "formats 和 groups 需要非空对象。")
    fields = set(selected)
    columns = names(o.get("columns", selected), "columns")
    require(set(columns) <= fields, "columns 只能包含 select 中的字段。")
    rows = visible(rows, o.get("where", {}), fields)
    used = set()
    for seq in o.get("groups", {}).values():
        names(seq, "groups")
        require(seq[0] in columns and not used.intersection(seq)
                and columns[columns.index(seq[0]):][:len(seq)] == seq, "表头分组需要连续且互不重叠的显示列。")
        used.update(seq)
    if "panels" in o:
        require(isinstance(o["panels"], list) and 2 <= len(o["panels"]) <= 8 and kind != "table"
                and all(o["panels"]), "每组 panels 需要 2 到 8 个非空子图。")
    else:
        require("sharedLegend" not in o, "sharedLegend 仅适用于 panels。")
    included, legends = set(), set()
    column_modes = {}
    plotted = {}
    for panel in o.get("panels", [{}]):
        require(not isinstance(panel, dict) or "palette" not in panel,
                "子图共用配色，请将 palette 写在父图顶层。")
        checked_keys(panel, BASE_CHART)
        child = {**o, **panel}
        child["names"] = {**o.get("names", {}), **panel.get("names", {})}
        criteria = panel.get("where", {})
        for k, v in criteria.items():
            require(k not in o.get("where", {}) or chart_text(v) == chart_text(o["where"][k]),
                    "子图 where 与上级图形的同一字段条件冲突。")
        points = visible(rows, criteria, fields)
        included.update(map(id, points))
        require(child["type"] in KINDS and ("panels" not in o or child["type"] != "table"), "图形类型有误。")
        require(all(label(child[k]) for k in {"x", "series", "title", "caption", "xLabel", "yLabel", "unit"} & child.keys())
                and all(label(s) for s in child.get("names", {}).values()), "请为列名、标题和标签提供有效文本。")
        require(all(type(child[k]) is bool for k in {"sharedLegend", "values", "stacked"} & child.keys()),
                "sharedLegend、values、stacked 需要 true 或 false。")
        require(child.get("format", "number") in {"number", "percent", "pp"}
                and type(child.get("digits", 0)) is int and 0 <= child.get("digits", 0) <= 9,
                "请核对数值格式与位数。分数用 formats 指定分子和分母。")
        x_options = X_OPTIONS.intersection(child)
        require(not x_options or child["type"] in {"line", "area", "scatter"},
                "xRange、xFormat 和 xDigits 仅适用于折线图、面积图和散点图的数值横轴。")
        require("size" not in child or child["type"] == "scatter", "size 适用于散点图。")
        if view != "table" or x_options or "phases" in child or "size" in child:
            require("x" in child and "y" in child, "请给每张图明确指定 x 和 y。")
            signature = dimensions(child, points, fields)
            if o.get("sharedLegend"):
                require(signature and child["type"] not in {"pie", "donut"}, "此图形不支持共享图例。")
                legends.add(signature)
                require(len(legends) == 1, "共享图例需使用相同的图形、标记和系列。")
            check_axis(child, units)
            if "size" in child:
                key = child["size"]
                ys = child["y"] if isinstance(child["y"], list) else [child["y"]]
                plotted.setdefault(key, []).extend(numeric(r[key]) for r in points if any(not gap(r.get(y)) for y in ys))
            if "panels" in o and view != "chart":
                ys = child["y"] if isinstance(child["y"], list) else [child["y"]]
                for key in [child["x"], *ys]:
                    if key not in columns:
                        continue
                    fmt = child.get("formats", {}).get(key, {})
                    x_axis = key == child["x"]
                    mode = (fmt.get("format", child.get("xFormat" if x_axis else "format", "number")),
                            fmt.get("digits", child.get("xDigits" if x_axis else "digits")),
                            fmt.get("unit", None if x_axis else child.get("unit")))
                    require(column_modes.setdefault(key, mode) == mode, "共用表格同一列的格式、精度和单位须一致。")
    for sizes in plotted.values():
        maximum = max(sizes)
        require(all(not s or s * 289 >= maximum for s in sizes), "跨子图的散点面积相差过大，请单独绘制。")
    # Overlapping panels share a source row only once in the companion table.
    shown = [r for r in rows if id(r) in included]
    if view in {"table", "both"}:
        require(len(columns) <= 32 and len(columns) * len(shown) <= 20000, "数据表超出行列限制，请筛选。")
    formats(o.get("formats", {}), shown, fields)
    cfg = {"source": ref, "path": "rows", **{k: v for k, v in o.items() if k != "type"}}
    if "groups" in o:
        cfg.setdefault("columns", columns)
    body = "\n".join(f"{key}: {dump(value)}" for key, value in cfg.items())
    require(len(body.encode()) <= 524288, "图表配置超过 512 KiB。")
    fence = chr(96) * 3
    return f"{fence}chart {kind}\n{body}\n{fence}"


def safe_options(value):
    if isinstance(value, dict):
        return all(label(k) and safe_options(v) for k, v in value.items())
    if isinstance(value, list):
        return all(safe_options(v) for v in value)
    return not isinstance(value, str) or label(value)


def fenced_blocks(text):
    # Check the exact standalone fences we emit, skipping longer example fences.
    lines = text.split("\n")
    close = None
    for i, line in enumerate(lines):
        if close:
            if close.fullmatch(line):
                yield "\n".join(lines[start:i + 1])
                close = None
            continue
        opening = re.fullmatch(r" {0,3}(\x60{3,}|~{3,})(.*)", line)
        if opening:
            fence, info = opening.groups()
            if fence[0] == chr(96) and chr(96) in info:
                continue
            close = re.compile(r" {0,3}" + fence[0] + "{" + str(len(fence)) + r",}[ \t]*")
            start = i


def block_signature(block):
    # The editor inserts a plain palette at the top. The generator emits a
    # quoted scalar in plan order. Compare its ID and keep every other byte.
    lines = block.split("\n")
    indices = [i for i, line in enumerate(lines) if line.startswith("palette: ")]
    if len(indices) == 1 and not lines[0].endswith("chart table"):
        match = re.fullmatch(r"""palette: (["']?)([a-z-]+)\1""", lines[indices[0]])
        if match and match[2] in PALETTES + RETIRED_PALETTES:
            lines.pop(indices[0])
            # Legacy IDs are read-only aliases in existing Markdown, never plan choices.
            return "\n".join(lines), match[2] if match[2] in PALETTES else PALETTES[0]
    return block, PALETTES[0]


def prepare(args):
    spec = parse(args.spec.read_text(encoding="utf-8-sig"))
    checked_keys(spec, "source path select where constants rowId groupBy units derive chart charts", "source select")
    require(safe_options(spec) and label(spec["source"]) and "/" not in spec["source"] and "\\" not in spec["source"],
            "请提供安全、简短的配置与来源代号，避免包含原文、路径或凭证。")
    require(("chart" in spec) != ("charts" in spec), "请指定 chart 或 charts 其中一项。")
    charts = [spec["chart"]] if "chart" in spec else spec["charts"]
    require(isinstance(charts, list) and charts, "请提供至少一个图形。")
    units = spec.get("units", {})
    require(units.keys() <= set(spec["select"]) and all(label(v) for v in units.values()),
            "units 需为 select 中的字段指定明确单位。")
    raw = records(args.input, spec.get("path", ""))
    rows, matched = projection(raw, spec)
    out = args.output
    base = args.base or (args.markdown.parent if args.markdown else out.parent)
    require(out.suffix.lower() == ".json" and not out.is_symlink() and base.is_dir()
            and out.resolve() not in {args.input.resolve(), args.spec.resolve()}, "请指定独立的 JSON 快照和有效的报告目录。")
    if args.markdown:
        require(base.resolve() == args.markdown.parent.resolve(), "核对围栏时 --base 必须是该 Markdown 所在目录。")
    ref = out.absolute().relative_to(base.absolute())
    require(label(ref.as_posix()) and all(not p.startswith(".") and not re.search(r"[:\\]", p) for p in ref.parts)
            and not any((base / p).is_symlink() for p in ref.parents),
            "快照须位于报告目录或其普通子目录内。")
    blocks = [chart(o, rows, spec["select"], ref.as_posix(), units) for o in charts]
    labels = [match[1] for item in charts
              if (match := re.search(r"\{#((?:fig|tbl):[\w.-]{1,112})\}$", item.get("caption", "")))]
    require(len(labels) == len(set(labels)), "同一计划中的图表引用标签重复，请为各图和表指定独立标签。")
    provenance = {k: v for k, v in spec.items() if k not in {"chart", "charts"}}
    provenance.update(records=len(raw), matched=matched, rows=len(rows))
    for o in charts:
        for panel in o.get("panels", [{}]):
            c = {**o, **panel}
            if "interval" in c:
                for rule in spec.get("derive", []):
                    if rule["op"] == "sd_bounds" and {rule["low"], rule["high"]} & {
                            c["interval"]["low"], c["interval"]["high"]}:
                        require(c["interval"]["kind"] == "sd" and c["interval"]["low"] == rule["low"]
                                and c["interval"]["high"] == rule["high"] and c["y"] in (rule["mean"], [rule["mean"]]),
                                "由均值 ± SD 推得的上下界须与同一均值配套并标为 kind: sd。")
                provenance.setdefault("intervals", []).append({"y": c["y"], **c["interval"]})
    snapshot = {"provenance": provenance, "rows": rows}
    payload = (dump(snapshot) + "\n").encode()
    require(len(payload) <= 4 * 1024 * 1024, "快照超过 4 MiB，请筛选目标字段或拆分。")
    if args.action == "build" and not out.exists():
        with out.open("xb") as f:
            f.write(payload)
    # Never overwrite a previous experiment. Verify canonical bytes and decoded shape.
    actual = out.read_bytes()
    require(actual == payload and len(parse(actual)["rows"]) == len(rows),
            "回读结果与源数据或处理口径不符。已保留原文件，请检查差异或另选快照名称。")
    if args.markdown:
        text = args.markdown.read_text(encoding="utf-8-sig")
        expected = Counter(map(block_signature, blocks))
        present = Counter(map(block_signature, fenced_blocks(text)))
        if expected - present:
            def without_palette(counts):
                return Counter(body for body, _ in counts.elements())
            if not (without_palette(expected) - without_palette(present)):
                raise Issue("快照与数据配置一致，图表配色与计划不同。请将计划中的 palette 与文稿对齐后再核验。")
            raise Issue("Markdown 中缺少对应的完整 chart 块，或配置已变化。")
    return "\n\n".join(blocks) if args.action == "build" else dump(
        {"verified": True, "records": len(raw), "matched": matched, "rows": len(rows), "charts": len(charts)})


def main():
    cli = argparse.ArgumentParser(description="从已保存的实验输出生成 SunPig 图表与可回验快照。")
    subs = cli.add_subparsers(dest="action", required=True)
    for command in ("inspect", "build", "verify"):
        parser = subs.add_parser(command)
        parser.add_argument("input", type=Path)
        if command == "inspect":
            parser.add_argument("--path", default="")
        else:
            parser.add_argument("--spec", type=Path, required=True)
            parser.add_argument("--output", type=Path, required=True)
            parser.add_argument("--base", type=Path, help="Markdown 所在目录，默认与快照同目录")
            parser.set_defaults(markdown=None)
            if command == "verify":
                parser.add_argument("--markdown", type=Path, help="检查已写入的图块")
    args = cli.parse_args()
    with localcontext() as context:
        # Keep small observations when a very large value leaves a window.
        context.prec = 800
        print(dump(inspect(records(args.input, args.path))) if args.action == "inspect" else prepare(args))


if __name__ == "__main__":
    try:
        main()
    except Issue as e:
        sys.exit(str(e))
    except (OSError, UnicodeError, RuntimeError):
        sys.exit("无法读取或保存 UTF-8 文件，请核对输入、配置和输出目录。")
    except (ValueError, TypeError, AttributeError, LookupError, DecimalException, OverflowError, csv.Error, RecursionError):
        sys.exit("请核对文件格式、字段名、配置类型及相对路径，当前数据无法安全处理。")
