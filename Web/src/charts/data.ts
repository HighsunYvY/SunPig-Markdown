import { parseDocument } from "yaml";

// Keep labels, IDs and displayed table values as text. Only columns actually
// used for geometry are converted to numbers, after validating the whole cell.
// A JSON event may omit a metric that was not measured at this step.
// An explicit null (or empty CSV field) is a reported gap in that metric.
export type Cell = string | null | undefined;
// Record which cells contained objects without retaining their subtrees.
// The same parsed file can supply charts with different rows and columns.
type Nested = Map<number, Set<Cell[]>>;
export type Sheet = { keys: string[]; rows: Cell[][]; nested?: Nested };
export const kinds = ["line", "scatter", "column", "bar", "pie", "donut", "table", "interval",
  "area", "heatmap", "confusion", "histogram", "box", "paired", "timeline"] as const;
export type Kind = typeof kinds[number];
type Dict = Record<string, unknown>;

const maxRows = 50_000, maxCells = 250_000, maxBytes = 4 * 1024 * 1024;
function checkSize(rows: number, columns: number) {
  if (rows > maxRows || columns > 256 || rows * columns > maxCells)
    throw Error("数据超过 5 万行、256 列或 25 万个单元格，请先选取需要的列或分段绘制。");
}

function dict(value: unknown): value is Dict {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function cell(value: unknown): Cell {
  if (value === undefined) return undefined;
  if (value === null || value === "") return null;
  if (typeof value === "object") throw Error("单元格只接受文本和数值，请用 path 指定记录数组。");
  return String(value);
}

function sheet(fields: Cell[], rows: Cell[][], nested?: Nested): Sheet {
  if (!rows.length) throw Error("请在表头下至少提供一行数据。");
  const keys = fields.map(h => h?.trim() ?? "");
  if (!keys.length || keys.includes("") || new Set(keys).size !== keys.length)
    throw Error("列名需要非空且各不相同。");
  checkSize(rows.length, keys.length);
  const bad = rows.findIndex(r => r.length !== keys.length);
  if (bad !== -1) throw Error(`第 ${bad + 1} 行数据有 ${rows[bad].length} 列，表头有 ${keys.length} 列。`);
  return nested?.size ? {keys, rows, nested} : {keys, rows};
}

function records(value: unknown, path?: string): Sheet {
  if (path) for (const key of path.split(".")) {
    if (!dict(value) || !Object.hasOwn(value, key)) throw Error(`找不到数据路径「${path}」。`);
    value = value[key];
  }
  if (!Array.isArray(value) || !value.length) throw Error("需要非空的记录数组。嵌套 JSON 请用 path 指定数组。");
  const nested: Nested = new Map();
  function record(values: unknown[]) {
    const row: Cell[] = [];
    for (const v of values) {
      if (v !== null && typeof v === "object") {
        const i = row.length;
        if (!nested.has(i)) nested.set(i, new Set());
        nested.get(i)!.add(row);
        row.push(null);
      } else row.push(cell(v));
    }
    return row;
  }
  if (value.every(Array.isArray)) {
    checkSize(value.length - 1, value[0].length);
    return sheet(value[0].map(cell), value.slice(1).map(record), nested);
  }
  if (!value.every(dict)) throw Error("请使用对象数组，或以表头开头的二维数组。");
  // Sparse JSON records are common in training logs. Never infer the schema
  // from just the first step, or interpret an absent measurement as zero.
  const columns = new Set<string>();
  for (const record of value) {
    for (const name of Object.keys(record)) columns.add(name);
    checkSize(value.length, columns.size);
  }
  const keys = [...columns];
  return sheet(keys, value.map(r => record(keys.map(k => Object.hasOwn(r, k) ? r[k] : undefined))), nested);
}

function delimited(input: string, delimiter: string): Sheet {
  const rows: Cell[][] = [];
  let row: Cell[] = [], field = "", quoted = false, closed = false;
  // Quoted CSV supports embedded commas, doubled quotes and line endings.
  for (let i = 0; i <= input.length; i++) {
    const c = input[i] ?? "\n";
    if (quoted) {
      if (c !== '"') field += c;
      else if (input[i + 1] === '"') { field += '"'; i++; }
      else { quoted = false; closed = true; }
    } else if (c === delimiter || c === "\n") {
      if (c === "\n" && !row.length && !field.trim() && !closed) { field = ""; continue; }
      row.push(cell(closed ? field : field.trim()));
      checkSize(rows.length, row.length);
      closed = false;
      field = "";
      if (c === "\n") { rows.push(row); row = []; }
    } else if (closed && /[ \t]/.test(c)) continue;
    else if (c === '"' && !field && !closed) quoted = true;
    else if (c === '"' || closed) throw Error(`第 ${rows.length + 1} 条记录的引号格式有误。`);
    else field += c;
  }
  if (quoted) throw Error("最后一个引号没有闭合。");
  return sheet(rows.shift() ?? [], rows);
}

function readJSON(input: string, line?: number): unknown {
  try {
    // A JSON number can be a high precision metric or a long numeric ID.
    // WebKit provides its original token to the reviver.
    return JSON.parse(input, (_k, v, ctx?: {source?: string}) =>
      typeof v === "number" && ctx?.source ? ctx.source : v);
  } catch {
    throw Error(line ? `JSONL 第 ${line} 行格式有误。` : "JSON 格式有误。");
  }
}

function lines(text: string) {
  return text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

function inline(text: string): Sheet {
  const input = lines(text);
  if (input.trimStart().startsWith("[")) return records(readJSON(input));
  // Strip blank lines only for detecting the format. An edge tab in TSV
  // denotes an empty cell and must reach the delimiter parser unchanged.
  const rows = input.split("\n");
  const first = rows.findIndex(row => !/^ *$/.test(row));
  if (first < 0) throw Error("请提供表头和至少一行数据。");
  if (first) rows.splice(0, first);
  while (/^ *$/.test(rows.at(-1)!)) rows.pop();
  if (rows[1]?.includes("|") && /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?\s*$/.test(rows[1])) {
    const cells = (row: string) => row.trim().replace(/^\||(?<!\\)\|$/g, "")
      .split(/(?<!\\)\|/).map(x => cell(x.trim().replace(/\\\|/g, "|")));
    const keys = cells(rows[0]);
    if (cells(rows[1]).length !== keys.length) throw Error("表头与 Markdown 对齐行的列数不同。");
    return sheet(keys, rows.slice(2).map(cells));
  }
  return delimited(input, rows[0].includes("\t") ? "\t" : ",");
}

export type ColumnFormat = {
  format?: "number" | "percent" | "pp" | "fraction"; digits?: number; unit?: string;
  numerator?: string; denominator?: string; best?: "max" | "min"; undefinedWhenZero?: string;
};
export type LineStyle = "solid" | "dashed" | "dotted" | "faint";
export type Interval = {
  low: string; high: string; kind: "ci" | "sd" | "range" | "bounds" | "se";
  label?: string; unit?: string; style?: "band" | "bars";
};
export type Marker = {x?: number; y?: number; label?: string};
export type Phase = {from: number; to: number; label?: string};
export type Options = {
  type: Kind; source?: string; path?: string; data?: unknown;
  x?: string; y?: string[]; series?: string; where?: Record<string, string>; names?: Record<string, string>;
  columns?: string[]; title?: string; caption?: string; xLabel?: string; yLabel?: string;
  xScale?: "linear" | "category" | "log"; scale?: "linear" | "log"; range?: [number, number];
  xFormat?: "number" | "percent" | "pp"; xDigits?: number; xRange?: [number,number];
  format?: ColumnFormat["format"]; digits?: number; values?: boolean;
  unit?: string; formats?: Record<string, ColumnFormat>; groups?: Record<string, string[]>;
  order?: "x" | "input"; details?: string[]; view?: "chart" | "table" | "both";
  interval?: Interval; markers?: Marker[]; lines?: Record<string, LineStyle>; stacked?: boolean;
  phases?: Phase[]; size?: string;
  panels?: Options[]; sharedLegend?: boolean;
};

function expectString(x: unknown, key: string, limit = 256) {
  if (typeof x !== "string" || !x.trim() || x.length > limit)
    throw Error(`${key} 需要 1 至 ${limit} 个字符的文本。`);
  return x;
}
function fields(x: unknown, key: string) {
  const list = (Array.isArray(x) ? x : [x]).map(v => expectString(v, key));
  if (!list.length || new Set(list).size !== list.length) throw Error(`请检查 ${key} 的列名是否为空或重复。`);
  return list;
}

export const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/;
// Compare decimal values across notation changes, e.g. 001.200e+2 and 120.
// Converting the input to a second Number here would hide the same rounding.
function decimalKey(s: string) {
  const [mantissa, power] = s.split(/[eE]/);
  const dot = mantissa.indexOf(".");
  const places = dot < 0 ? 0 : mantissa.length - dot - 1;
  const digits = mantissa.replace(/^[+-]/, "").replace(".", "").replace(/^0+/, "");
  let end = digits.length;
  while (end && digits[end - 1] === "0") end--;
  return digits.slice(0, end) + "e" + (Number(power ?? 0) - places + digits.length - end);
}

export function number(value: string, field: string) {
  const s = value.trim(), n = Number(s);
  if (!decimal.test(s) || !Number.isFinite(n) || (n === 0 && /[1-9]/.test(s.split(/e/i)[0])))
    throw Error(`${field}需要有限数值，收到「${s.slice(0, 48)}」。`);
  const back = String(n);
  if (n !== 0 && s !== back && decimalKey(s) !== decimalKey(back))
    throw Error(`${field}的「${s.slice(0, 48)}」转为绘图数值会丢失精度。请调整单位，或将编号用作分类标签。`);
  return n;
}

function choice<const T extends string>(x: unknown, key: string, choices: readonly T[]): T {
  if (!choices.some(a => a === x)) throw Error(`${key} 可选 ${choices.join("、")}。`);
  return x as T;
}
function entries(x: unknown, key: string, allowed?: string[]) {
  if (!dict(x) || !Object.keys(x).length) throw Error(`${key} 需要非空键值对。`);
  for (const k of Object.keys(x)) {
    expectString(k, key);
    if (allowed && !allowed.includes(k)) throw Error(`未知选项 ${key}.${k}。`);
  }
  return Object.entries(x);
}
function digits(x: unknown) {
  if (!/^[0-9]$/.test(expectString(x, "digits"))) throw Error("digits 需要 0 至 9 的整数。");
  return Number(x);
}
function columnFormat(x: unknown): ColumnFormat {
  const config: ColumnFormat = {};
  for (const [key, v] of entries(x, "formats", ["unit","digits","format","best","numerator","denominator","undefinedWhenZero"])) {
    switch (key) {
      case "format": config.format = choice(v, key, ["number","percent","pp","fraction"]); break;
      case "digits": config.digits = digits(v); break;
      case "best": config.best = choice(v, key, ["min","max"]); break;
      case "unit": case "numerator": case "denominator": case "undefinedWhenZero":
        config[key] = expectString(v, key); break;
    }
  }
  if (!!config.numerator !== !!config.denominator || config.format === "fraction" && !config.numerator ||
      config.numerator && config.denominator === config.numerator)
    throw Error("分数需要两个不同的 numerator、denominator 字段。");
  return config;
}
function interval(x: unknown): Interval {
  const fields = Object.fromEntries(entries(x, "interval", ["low","high","kind","unit","label","style"]));
  const low = expectString(fields.low, "interval.low"), high = expectString(fields.high, "interval.high");
  if (low === high) throw Error("上下界需分别指定 low 和 high 列。");
  const result: Interval = {low, high, kind: choice(fields.kind, "interval.kind", ["ci","sd","range","bounds","se"])};
  if (fields.style !== undefined) result.style = choice(fields.style, "interval.style", ["bars","band"]);
  if (fields.label !== undefined) result.label = expectString(fields.label, "interval.label");
  if (fields.unit !== undefined) result.unit = expectString(fields.unit, "interval.unit");
  return result;
}
function marker(x: unknown): Marker {
  const fields = Object.fromEntries(entries(x, "markers", ["x","y","label"]));
  if (("x" in fields) === ("y" in fields)) throw Error("每条标记线只指定 x 或 y。");
  const key = "x" in fields ? "x" : "y";
  const result: Marker = {[key]: number(expectString(fields[key], key), key)};
  if (fields.label !== undefined) result.label = expectString(fields.label, "markers.label", 80);
  return result;
}

function phases(input: unknown): Phase[] {
  if (!Array.isArray(input) || !input.length || input.length>12) throw Error("phases 需要 1 至 12 个阶段。");
  const spans = input.map(item=>{
    const v=Object.fromEntries(entries(item,"phases",["from","to","label"]));
    const from=number(expectString(v.from,"phases.from"),"阶段起点");
    const to=number(expectString(v.to,"phases.to"),"阶段终点");
    if (from>=to) throw Error("每个阶段的起点须早于终点。");
    return {from,to,label:v.label===undefined?undefined:expectString(v.label,"phases.label",80)};
  });
  if (spans.some((p,i)=>i>0 && p.from<spans[i-1].to))
    throw Error("请按时间顺序提供阶段，阶段之间不能重叠。");
  return spans;
}
export function parseOptions(kind: string, source: string): Options {
  if (source.length > 524288 || new TextEncoder().encode(source).length > 524288)
    throw Error("内嵌数据超过 512 KiB，请改用 source 引用本地文件。");
  const input = lines(source);
  let spec: unknown;
  // The short form is just a header plus CSV, TSV or a Markdown pipe table.
  if (/^[a-zA-Z]\w*:\s|^\{/.test(input.trimStart())) {
    // Keep IDs such as 01 and quoted "null" literal. Only unquoted YAML
    // nulls use a typed scalar, matching the behavior of JSON input.
    const doc = parseDocument(input, {schema: "failsafe", customTags: ["null"], prettyErrors: false});
    const error = doc.errors[0] ?? doc.warnings[0];
    if (error) throw Error(`请检查图表配置第 ${input.slice(0, error.pos[0]).split("\n").length} 行。`);
    try { spec = doc.toJS({maxAliasCount: 0}); }
    catch { throw Error("图表配置不支持 YAML 别名。"); }
  } else {
    spec = {data: input};
  }
  return options(kind, spec);
}

function options(kind: string, spec: unknown, panel = false): Options {
  if (!dict(spec)) throw Error("请提供图表配置或数据。");
  if (kind && Object.hasOwn(spec, "type")) throw Error("请只在围栏或 type 中指定一次图表类型。");
  const type = kind || spec.type;
  if (typeof type !== "string" || !kinds.some(k => k === type)) throw Error(`可用图表类型为 ${kinds.join("、")}。`);
  const opts: Options = {type: type as Kind};
  for (const [key, v] of Object.entries(spec)) {
    switch (key) {
      case "type": break;
      case "data": opts.data = v; break;
      case "source": opts.source = expectString(v, key, 1024); break;
      case "title": case "caption": case "xLabel": case "yLabel": case "x": case "series": case "path": case "unit": case "size":
        opts[key] = expectString(v, key); break;
      case "columns": case "y": case "details": opts[key] = fields(v, key); break;
      case "names": case "where":
        if (!dict(v)) throw Error(`${key} 需要键值对。`);
        opts[key] = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, expectString(x, key)]));
        break;
      case "digits": case "xDigits": opts[key] = digits(v); break;
      case "xFormat": opts.xFormat = choice(v, key, ["number","percent","pp"]); break;
      case "values": case "sharedLegend": case "stacked":
        opts[key] = choice(v, key, ["true","false"]) === "true"; break;
      case "xScale":
        opts.xScale = choice(v, key, ["linear","category","log"]); break;
      case "scale":
        if (v !== "linear" && v !== "log") throw Error("scale 需要 linear 或 log。");
        opts.scale = v; break;
      case "format": opts.format = choice(v, key, ["number","percent","pp","fraction"]); break;
      case "view": opts.view = choice(v, key, ["chart","table","both"]); break;
      case "order": opts.order = choice(v, key, ["x","input"]); break;
      case "interval": opts.interval = interval(v); break;
      case "phases": opts.phases = phases(v); break;
      case "formats": opts.formats = Object.fromEntries(entries(v,key).map(([k,c]) => [k, columnFormat(c)])); break;
      case "groups": opts.groups = Object.fromEntries(entries(v,key).map(([k,c]) => [k, fields(c, key)])); break;
      case "lines":
        opts.lines = Object.fromEntries(entries(v,key).map(([k,c]) =>
          [k, choice(c,key,["faint","solid","dashed","dotted"] as const)])); break;
      case "markers":
        if (!Array.isArray(v) || !v.length || v.length > 12) throw Error("markers 需要 1 至 12 条参考线。");
        opts.markers = v.map(marker); break;
      case "panels": {
        if (panel || !Array.isArray(v) || v.length < 2 || v.length > 8) throw Error("panels 需要 2 至 8 个并列子图。");
        opts.panels = v.map(item => {
          const child = Object.fromEntries(entries(item,key,["type","title","x","y","series","where","range",
            "xScale","xRange","xFormat","xDigits","scale","order","xLabel","yLabel","names","unit","format","digits","lines","interval",
            "stacked","markers","details","values","size","phases"]));
          return options("", {type, ...child}, true);
        });
        break;
      }
      case "range": case "xRange":
        if (!Array.isArray(v) || v.length !== 2) throw Error(`请用 ${key}: [下限, 上限] 指定坐标范围。`);
        opts[key] = [number(expectString(v[0],key),key),number(expectString(v[1],key),key)];
        if (opts[key]![0] >= opts[key]![1]) throw Error(`${key} 下限须小于上限。`);
        break;
      default: throw Error(`未知图表选项「${key}」。`);
    }
  }
  if (!opts.panels && (opts.xFormat || opts.xDigits !== undefined || opts.xRange) &&
      !["line","scatter","area"].includes(opts.type))
    throw Error("xRange、xDigits 和 xFormat 只能应用于折线、散点或面积图的数值横轴。");
  if (!opts.panels && opts.size && type !== "scatter") throw Error("size 适用于散点图。");
  if (!opts.panels && opts.phases && !["line","area","scatter"].includes(type))
    throw Error("phases 适用于折线、面积和散点图的数值横轴。");
  if (panel) return opts;
  if (opts.sharedLegend !== undefined && !opts.panels) throw Error("sharedLegend 需要 panels。");
  if (opts.type === "table" && (opts.panels || opts.view && opts.view !== "table"))
    throw Error("请在具体图形的配置中使用 panels 或 view: both。");
  if (!!opts.source === (opts.data != null)) throw Error("请提供 data 或 source 中的一项。");
  if (opts.path && !opts.source?.toLowerCase().endsWith(".json") && !Array.isArray(opts.data) && !dict(opts.data))
    throw Error("path 适用于 JSON 对象。");
  return opts;
}

export function column(keys: string[], name: string): number {
  const i = keys.indexOf(name);
  if (i === -1) throw Error(`找不到列「${name}」。可用列为 ${keys.join("、").slice(0, 160)}。`);
  return i;
}

export function readSheet(o: Options, file?: string): Sheet {
  if (!o.source) return typeof o.data === "string" ? inline(o.data) : records(o.data, o.path);
  if (file == null) throw Error("缺少数据文件。");
  const text = lines(file);
  switch (o.source.split(".").at(-1)!.toLowerCase()) {
    case "csv": return delimited(text, ",");
    case "tsv": return delimited(text, "\t");
    case "json": return records(readJSON(text), o.path);
    case "jsonl": {
      const rows: unknown[] = [];
      text.split("\n").forEach((s, i) => { if (s.trim()) rows.push(readJSON(s, i + 1)); });
      return records(rows);
    }
    default: throw Error("支持 CSV、TSV、JSON 和 JSONL 文件。");
  }
}

export function filterSheet(result: Sheet, o: Options, fields?: string[]): Sheet {
  const {keys, nested} = result;
  const filter = Object.entries(o.where ?? {}).map(([k, v]) => {
    const i = column(keys, k);
    if (nested?.has(i)) throw Error(`where 列「${k}」包含对象或数组，请选择文本或数值列。`);
    return {i, v};
  });
  const rows = filter.length ? result.rows.filter(row => filter.every(({i, v}) => row[i] === v)) : result.rows;
  if (!rows.length) throw Error("没有符合 where 条件的数据。");
  if (nested) {
    // Omitting y or columns selects all remaining fields by default.
    const chosen = fields ?? (o.type === "table" ? o.columns : o.y && [o.x ?? keys[0], o.series, ...o.y]);
    for (const [i, objects] of nested) {
      if (chosen && !chosen.includes(keys[i])) continue;
      if (rows.some(row => objects.has(row))) {
        const option = o.type === "table" ? "columns" : "x、y";
        throw Error(`列「${keys[i]}」包含对象或数组，请用 ${option} 选择普通列，或先展开嵌套字段。`);
      }
    }
  }
  return {...result, rows};
}

export async function fetchData(path: string, signal?: AbortSignal) {
  if (!/\.(?:csv|tsv|json|jsonl)$/i.test(path) || /[:\\\x00-\x1f]/.test(path) ||
      path.split("/").some(part => !part || part !== "." && part.startsWith(".")))
    throw Error("请使用文档目录内的 CSV、TSV、JSON 或 JSONL 文件相对路径。");
  try {
    const timeout = AbortSignal.timeout(10000);
    const response = await fetch("sunpig-asset://data/" + encodeURIComponent(path),
      {cache: "no-store", signal: signal ? AbortSignal.any([signal, timeout]) : timeout});
    if (!response.ok) throw Error();
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength > maxBytes) throw Error();
    return new TextDecoder("utf-8", {fatal: true}).decode(bytes);
  } catch {
    throw Error(`未能读取「${path}」。请保存文档，检查相对路径、UTF-8 编码和 4 MiB 大小限制。`);
  }
}
