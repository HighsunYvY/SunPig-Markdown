import { column, decimal, number, type Cell, type Options, type Sheet, type LineStyle } from "./data";
import { configFor, formatCell } from "./formats";

export type PointRange = { low: number; high: number; labelLow: string; labelHigh: string };
export type SizeKey = {value: number; text: string};
export type Sizes = {values: (number|undefined)[]; min: SizeKey; max: SizeKey};
export type Series = {
  name: string; raw: Cell[]; values: (number | null | undefined)[];
  key?: string; group?: string; color?: number; line?: LineStyle;
  rows?: (Cell[] | undefined)[]; intervals?: (PointRange | undefined)[];
  bases?: number[]; ends?: number[];
};
export type Plot = {
  options: Options; xName: string; labels: string[]; xs?: number[];
  series: Series[]; min: number; max: number; sheet?: Sheet;
  sizes?: Sizes;
  academic?: boolean;
};

export function rename(o: Options, key: string) {
  return o.names && Object.hasOwn(o.names, key) ? o.names[key] : key;
}

export function yFields(o: Options, keys: string[]): string[] {
  if (o.y) return o.y;
  const skip = new Set([o.x ?? keys[0], o.series, o.size, o.interval?.low, o.interval?.high, ...(o.details ?? [])]);
  for (const config of Object.values(o.formats ?? {})) {
    if (config.numerator) skip.add(config.numerator);
    if (config.denominator) skip.add(config.denominator);
    if (config.undefinedWhenZero) skip.add(config.undefinedWhenZero);
  }
  return keys.filter(k => !skip.has(k));
}

// Raw projection for data interchange. A formatted table never mutates cells.
export function tableData(o: Options, sheet: Sheet) {
  const columns = o.columns ?? sheet.keys;
  const indices = columns.map(name => column(sheet.keys, name));
  if (columns.length > 32 || indices.length * sheet.rows.length > 20_000)
    throw Error("数据表最多显示 32 列、2 万个单元格，请先筛选行或列。");
  return {keys: columns.map(k => rename(o, k)), rows: sheet.rows.map(row => indices.map(i => row[i]))};
}

function required(label: Cell, i: number, key: string) {
  if (!label?.trim()) throw Error(`第 ${i + 1} 行的「${key}」为空。`);
  return label;
}
function unavailable(x: Cell) { return x == null || x === "N/A"; }

function checkUnits(o: Options, ys: string[]) {
  const units = new Set(ys.map(k => configFor(o,k).unit).filter(Boolean));
  if (o.interval) {
    if (o.interval.unit) units.add(o.interval.unit);
    for (const k of [o.interval.low, o.interval.high]) {
      const unit = o.formats?.[k]?.unit;
      if (unit) units.add(unit);
    }
  }
  if (o.unit) units.add(o.unit);
  if (units.size > 1) throw Error("同一坐标轴的数值及区间需要相同单位。请先换算，或分别使用子图。");
  const fields = o.interval ? [...ys, o.interval.low, o.interval.high] : ys;
  const formats = new Set(fields.map(k => {
    const f = configFor(o,k).format;
    return f === "percent" || f === "pp" ? f : "number";
  }));
  if (formats.size > 1) throw Error("同一数值轴及区间请统一比例、百分点或数值格式。");
}

function stack(series: Series[], area: boolean) {
  let min = 0, max = 0;
  for (const s of series) { s.bases = []; s.ends = []; }
  for (let i = 0; i < series[0].values.length; i++) {
    let positive = 0, negative = 0;
    for (const s of series) {
      const v = s.values[i];
      if (v == null) throw Error("堆叠数据缺少分量，无法确定合计。请补充原始记录或使用分组图形。");
      if (area && v < 0) throw Error("堆叠面积图需要非负分量。");
      s.bases![i] = v >= 0 ? positive : negative;
      const end = v >= 0 ? positive += v : negative += v;
      if (!Number.isFinite(end)) throw Error("堆叠总值超出有效范围。");
      s.ends![i] = end;
    }
    min = Math.min(min, negative);
    max = Math.max(max, positive);
  }
  return {min, max};
}

export function plot(o: Options, sheet: Sheet): Plot {
  const {keys, rows} = sheet;
  const round = o.type === "pie" || o.type === "donut";
  const bars = o.type === "bar" || o.type === "column";
  const dot = o.type === "interval", area = o.type === "area";
  const line = o.type === "line" || area;
  if (round && (o.scale || o.range || o.xScale || o.series || o.xLabel || o.yLabel || o.interval || o.markers))
    throw Error("饼图与环形图使用一列分类和一列数值，请移除坐标轴和分组选项。");
  if (bars && (o.scale === "log" || o.xScale && o.xScale !== "category"))
    throw Error("柱形图与条形图按分类排列，数值轴需使用包含零的线性刻度。");
  if (o.type === "scatter" && o.xScale === "category") throw Error("散点图需要数值横轴。");
  if (dot && (!o.interval || o.xScale || o.interval.style === "band"))
    throw Error("点区间图请用 interval 指定上下界，数值轴由 scale 和 range 控制。");
  if (o.interval?.style === "band" && o.type !== "line") throw Error("连续区间带适用于折线图。");
  if (o.stacked && !bars && !area) throw Error("stacked 适用于柱状、条形或面积图。");
  if (o.interval && (o.stacked || area)) throw Error("请在非堆叠图上标记区间。");
  if (area && o.scale === "log") throw Error("面积图需要零基线，请使用线性轴。");
  if (o.lines && !line) throw Error("lines 只用于折线和面积图。");
  if (o.order && !line && o.type !== "scatter") throw Error("order 适用于轨迹或散点的横轴，分类轴沿用输入顺序。");
  const xKey = o.x ?? keys[0], ix = column(keys, xKey);
  const ys = yFields(o, keys);
  const limit = o.type === "scatter" ? 9 : 8;
  if (!ys.length || ys.length > limit) throw Error(`请用 y 指定 1 至 ${limit} 个数值列。`);
  if (o.size && (o.type!=="scatter" || [xKey,o.series,...ys].includes(o.size)))
    throw Error("请用独立的数值列指定散点面积 size。");
  if ((round || o.interval) && ys.length !== 1) throw Error("扇区和区间图只使用一个数值字段，多个组请用 series。");
  if (o.interval && (o.interval.low === ys[0] || o.interval.high === ys[0]))
    throw Error("区间的上下界与中心值需要三个不同的字段。");
  if (ys.includes(xKey) || o.series && (ys.includes(o.series) || xKey === o.series))
    throw Error("x、y 和 series 应分别使用不同的列。");
  for (const key of o.details ?? []) column(keys, key);
  checkUnits(o,ys);
  const limits = o.interval && [column(keys, o.interval.low), column(keys, o.interval.high)];
  const group = o.series ? column(keys, o.series) : -1;
  const measures = ys.map(y => column(keys, y));
  const labels: string[] = [], sets = new Map<string, {key:string; group?:string; color:number; rows:Cell[][]}>();
  const groups = new Map<string, number>();
  const addSeries = (key:string, group?:string) => {
    const id = JSON.stringify([key,group]);
    let s = sets.get(id);
    if (!s) {
      if (sets.size === limit) throw Error(`数值系列超过 ${limit} 组，请用 where 筛选或拆成子图。`);
      if (group && !groups.has(group)) groups.set(group,groups.size);
      s = {key, group, color: group && o.type!=="scatter" ? groups.get(group)! : sets.size, rows:[]};
      sets.set(id,s);
    }
    return s;
  };
  if (!o.series) for (const y of ys) addSeries(y);
  // Repeated measurements for the same series are distinct observations.
  // Explicit input order keeps them distinct even at an identical x coordinate.
  // Otherwise merge only disjoint train/evaluation fields from the same step.
  const indices = (line && o.order !== "input") || o.series && (bars || dot) ? new Map<string, number>() : undefined;
  rows.forEach((row, i) => {
    if (line && measures.every(j => row[j] === undefined) && !limits?.some(j => !unavailable(row[j]))) return;
    const key = required(row[ix], i, xKey);
    const category = o.series ? required(row[group], i, o.series) : undefined;
    const j = indices?.get(key) ?? labels.length;
    if (j === labels.length) { indices?.set(key, j); labels.push(key); }
    for (let k = 0; k < ys.length; k++) {
      const v = row[measures[k]];
      if (line && v === undefined && !limits) continue;
      const s = addSeries(ys[k], category);
      if (Object.hasOwn(s.rows,j))
        throw Error(`第 ${i + 1} 行重复出现「${key} / ${category ?? ys[k]}」。请用 series 区分，或用 order: input 保留逐行轨迹。`);
      s.rows[j] = row;
    }
  });
  if (!labels.length) throw Error("筛选后的记录没有所选指标。");
  if (round && labels.length > 8) throw Error("扇区超过 8 个，请改用条形图或先分组。");
  if ((bars || dot) && (labels.length > (o.type === "column" ? 80 : 24) || labels.length * sets.size > 120))
    throw Error("分类或系列过多，请用 where 筛选数据或改用折线图。");
  if ((bars || dot || round) && new Set(labels.map(name => rename(o, name))).size !== labels.length)
    throw Error("分类有重复，请用 series 区分不同组或用 where 筛选条件。");

  const linear = o.type === "scatter" || (line && (o.xScale === "linear" || o.xScale === "log" ||
    (!o.xScale && labels.every(s => decimal.test(s.trim()) && !/^[-+]?0\d/.test(s.trim())))));
  const coords = linear ? labels.map((label, i) => number(label, `第 ${i + 1} 行「${xKey}」`)) : undefined;
  if (o.xScale === "log" && coords?.some(x => x <= 0)) throw Error("对数横轴只接受正数。");
  if (o.phases) {
    if (!coords) throw Error("标记阶段需要数值横轴。");
    const [a,b] = o.xRange ?? [Math.min(...coords),Math.max(...coords)];
    if (o.phases.some(p=>p.from<a || p.to>b)) throw Error("阶段超出横轴范围，请核对起止位置或指定 xRange。");
  }
  if ((o.xRange || o.xFormat || o.xDigits !== undefined) && !coords)
    throw Error("请为 xRange、xFormat 或 xDigits 选择数值横轴。");
  if (o.xRange && coords) {
    const [lo,hi] = o.xRange;
    if (o.xScale === "log" && lo <= 0) throw Error("对数横轴的范围必须为正数。");
    if (coords.some(x=>x<lo || x>hi)) throw Error("指定的 xRange 会截断数据，请扩大横轴范围。");
  }
  if (o.order === "x" && !coords) throw Error("order: x 需要数值横轴。");
  const order = labels.map((_, i) => i);
  if (coords && (line && o.order !== "input" || o.order === "x")) {
    order.sort((a,b) => coords[a] - coords[b]);
    if (line && order.some((i,j) => j > 0 && coords[i] === coords[order[j-1]]))
      throw Error("折线图横坐标重复。请用 order: input 保留顺序或改用散点图。");
  }
  if (coords && area && order.some((i,j) => j > 0 && coords[i] <= coords[order[j-1]]))
    throw Error("面积图需要严格递增的横坐标。");
  if (o.interval && o.type === "line" && o.interval.style !== "bars" && coords &&
      order.some((i,j) => j > 0 && coords[i] <= coords[order[j-1]]))
    throw Error("连续区间带需要递增的横坐标。逐行轨迹可选 style: bars。");

  let min = Infinity, max = -Infinity;
  const include = (n: number) => {
    if (o.scale === "log" && n <= 0) throw Error("对数轴只能表示大于零的数值和区间。");
    if (round && n < 0) throw Error("扇区数值不能为负。");
    min = Math.min(min,n);
    max = Math.max(max,n);
  };
  const series: Series[] = Array.from(sets.values(), ({key,group,color,rows: source}, j) => {
    const name = [group && rename(o,group), (!group || ys.length > 1) && rename(o,key)].filter(Boolean).join(" · ");
    const rows = order.map(i => source[i]);
    const iy = column(keys,key);
    const raw = rows.map(row => row?.[iy]);
    const intervals: (PointRange|undefined)[] | undefined = limits ? [] : undefined;
    const format = configFor(o,key);
    const values = raw.map((v,i) => {
      const row = rows[i];
      if (!row) return undefined;
      const field = `「${labels[order[i]]} / ${name}」`;
      const n = unavailable(v) ? null : number(v!,field);
      if (format.format === "fraction" || format.numerator || format.undefinedWhenZero) formatCell(o,key,v,sheet,row);
      if (limits) {
        const a = row[limits[0]], b = row[limits[1]];
        if (unavailable(a) !== unavailable(b)) throw Error(field + "的上下界需要成对提供。");
        if (!unavailable(a)) {
          const low = number(a!,field), high = number(b!,field);
          if (n === null || low > n || n > high) throw Error(field + "需要满足下界 ≤ 观测值 ≤ 上界。");
          include(low); include(high);
          intervals![i] = {low,high,labelLow:a!,labelHigh:b!};
        }
      }
      if (n === null) {
        if (round) throw Error("扇区数据不能有空值。");
        return v === undefined ? undefined : null;
      }
      include(n);
      return n;
    });
    if (values.every(v => v == null)) throw Error(`「${name}」没有可绘制的数值。`);
    const style = [name,key,group].find(k => !!k && o.lines && Object.hasOwn(o.lines,k));
    const line:LineStyle = style ? o.lines![style] : j % 2 ? "dashed" : "solid";
    return {key, name, group, color, line, values, raw, rows, intervals};
  });
  if (round && !max) throw Error("扇区数值总和须大于零。");
  if (bars || area) { min = Math.min(min,0); max = Math.max(max,0); }
  if (o.stacked || area && o.stacked !== false) ({min,max} = stack(series,area));
  for (const marker of o.markers ?? []) {
    if (marker.x != null) {
      if (!coords || marker.x < (o.xRange?.[0] ?? Math.min(...coords)) ||
          marker.x > (o.xRange?.[1] ?? Math.max(...coords)))
        throw Error("阶段线 x 需要位于数值横轴范围内。");
    } else include(marker.y!);
  }
  if (o.range && (min < o.range[0] || max > o.range[1]))
    throw Error("指定的 range 会截断观测值、区间、参考线或零基线，请扩大范围。");
  if (o.scale === "log" && o.range && o.range[0] <= 0) throw Error("对数轴的下限须大于零。");
  if (new Set(series.map(s=>s.name)).size !== series.length) throw Error("图例名称重复，请检查 names。");
  let sizes: Sizes | undefined;
  if (o.size) {
    const key = o.size, columnIndex = column(keys,key);
    let small:SizeKey|undefined, large:SizeKey|undefined;
    const values = order.map((rowIndex,i)=>{
      if (!series.some(s=>s.values[i]!=null)) return undefined;
      const row=rows[rowIndex], raw=row[columnIndex];
      if (unavailable(raw)) throw Error(`第 ${rowIndex+1} 行的散点缺少 size。`);
      const value=number(raw!,`第 ${rowIndex+1} 行「${key}」`);
      if (value<0) throw Error("散点面积需要非负数值。");
      if (!small || !large || value<small.value || value>large.value) {
        const item={value,text:formatCell(o,key,raw,sheet,row)};
        if (!small || value<small.value) small=item;
        if (!large || value>large.value) large=item;
      }
      return value;
    });
    sizes={values,min:small!,max:large!};
  }
  return {options:o, xName:rename(o,xKey), labels:order.map(i=>labels[i]),
    xs:coords && order.map(i=>coords[i]), series,min,max,sheet,sizes};
}
