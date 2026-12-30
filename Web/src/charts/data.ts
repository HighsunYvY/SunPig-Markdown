import { compute } from "../layoutBridge.ts";
import { parseDocument } from "yaml";
import type { Palette } from "./palettes.ts";

// Keep labels, IDs and displayed table values as text. Only columns actually
// used for geometry are converted to numbers, after validating the whole cell.
// A JSON event may omit a metric that was not measured at this step.
// An explicit null (or empty CSV field) is a reported gap in that metric.
export type Cell = string | null | undefined;
// Record which cells contained objects without retaining their subtrees.
// The same parsed file can supply charts with different rows and columns.
type Nested = Map<number, Set<Cell[]>>;
export type Sheet = {
  keys: string[]; rows: Cell[][]; nested?: Nested;
  invalid?:Set<string>; imprecise?:Set<string>;
};
type Kind = "line" | "scatter" | "column" | "bar" | "pie" | "donut" | "table" | "interval" |
  "area" | "heatmap" | "confusion" | "histogram" | "box" | "paired" | "timeline";
type Dict = Record<string, unknown>;

const maxBytes = 4 * 1024 * 1024;
function dict(value: unknown): value is Dict {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

type Parsed = {keys:string[];rows:Cell[][];absent:number[][];nested:number[][];invalid:string[];imprecise:string[]};
async function decode(input:unknown):Promise<Sheet> {
  const {keys,rows,absent,nested,invalid,imprecise} = await compute<Parsed>("chartSheet",input);
  for (const [i,k] of absent) rows[i][k] = undefined;
  const sheet:Sheet={keys,rows};
  if (invalid.length) sheet.invalid=new Set(invalid);
  if (imprecise.length) sheet.imprecise=new Set(imprecise);
  if (!nested.length) return sheet;
  const objects:Nested = new Map();
  for (const [i,k] of nested) {
    if (!objects.has(k)) objects.set(k,new Set());
    objects.get(k)!.add(rows[i]);
  }
  return {...sheet,nested:objects};
}

export type ColumnFormat = {
  format?: "number" | "percent" | "pp" | "fraction"; digits?: number; unit?: string;
  numerator?: string; denominator?: string; best?: "max" | "min"; undefinedWhenZero?: string;
};
export type LineStyle = "solid" | "dashed" | "dotted" | "faint";
type Interval = {
  low: string; high: string; kind: "ci" | "sd" | "range" | "bounds" | "se";
  label?: string; unit?: string; style?: "band" | "bars";
};
type Marker = {x?: number; y?: number; label?: string};
type Phase = {from: number; to: number; label?: string};
export type Options = {
  tableKeys?:string[];
  labels?:Map<string,Map<Cell[],string>>;
  bindings?: Record<string,ColumnFormat & {measure:boolean}>;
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
  panels?: Options[]; sharedLegend?: boolean; palette?: Palette;
};

export function number(value:string,field:string,sheet:Sheet) {
  const n=Number(value);
  if (!Number.isFinite(n) || sheet.invalid?.has(value))
    throw Error(field+"需要有限数值，收到「"+value.slice(0,48)+"」。");
  if (sheet.imprecise?.has(value))
    throw Error(field+"的「"+value.slice(0,48)+"」转为绘图数值会丢失精度。请调整单位，或将编号用作分类标签。");
  return n;
}

// The colour picker edits the original scalar ranges from this same parser.
// Re-serializing YAML would alter comments, decimal precision and identifiers.
export async function chartConfig(source: string) {
  const {text:input,yaml}=await compute<{text:string;yaml:boolean}>("chartInput",source);
  if (!yaml) return {input, doc:undefined, spec:{data:input} as Dict};
  // Keep IDs such as 01 and quoted "null" literal. Only unquoted YAML
  // nulls use a typed scalar, matching the behavior of JSON input.
  const doc = parseDocument(input, {schema: "failsafe", customTags: ["null"], prettyErrors: false});
  const error = doc.errors[0] ?? doc.warnings[0];
  if (error) throw Error(`请检查图表配置第 ${input.slice(0, error.pos[0]).split("\n").length} 行。`);
  let spec: unknown;
  try { spec = doc.toJS({maxAliasCount: 0}); }
  catch { throw Error("图表配置不支持 YAML 别名。"); }
  if (!dict(spec)) throw Error("请提供图表配置或数据。");
  return {input,doc,spec};
}

export async function parseOptions(kind: string, source: string): Promise<Options> {
  const {spec}=await chartConfig(source);
  const {data,...options} = spec;
  const plan = await compute<Options>("chartOptions",{kind,options,
    hasData:data!=null,structured:Array.isArray(data)||dict(data)});
  if (data != null) plan.data = data;
  return plan;
}

export function column(keys: string[], name: string): number {
  const i = keys.indexOf(name);
  if (i === -1) throw Error(`找不到列「${name}」。可用列为 ${keys.join("、").slice(0, 160)}。`);
  return i;
}

export async function readSheet(o: Options, file?: string): Promise<Sheet> {
  if (o.source && file == null) throw Error("缺少数据文件。");
  const structured=!o.source && typeof o.data!=="string";
  const text=o.source ? file : structured ? JSON.stringify(o.data) : o.data;
  return decode({text,source:o.source,path:o.path,structured});
}

export function filterSheet(result: Sheet, o: Options, fields: string[], indices?:number[]): Sheet {
  const {keys, nested} = result;
  const rows = indices ? indices.map(i=>result.rows[i]) : result.rows;
  if (!rows.length) throw Error("没有符合 where 条件的数据。");
  if (nested) {
    for (const [i, objects] of nested) {
      if (!fields.includes(keys[i])) continue;
      if (rows.some(row => objects.has(row))) {
        const option = o.type === "table" ? "columns" : "x、y";
        throw Error(`列「${keys[i]}」包含对象或数组，请用 ${option} 选择普通列，或先展开嵌套字段。`);
      }
    }
  }
  return {...result, rows};
}

export async function fetchData(path: string, signal?: AbortSignal) {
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
