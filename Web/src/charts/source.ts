import { column, fetchData, filterSheet, readSheet, type Options, type Sheet } from "./data";
import { yFields } from "./model";
import { formatCell } from "./formats";
import type { ChartSources } from "./bridge";

export type Result = { o: Options; sheet: Sheet; fields: string[]; panels: {o: Options; sheet:Sheet}[] };

export function childOptions(o: Options): Options[] {
  if (!o.panels) return [o];
  return o.panels.map(p => {
    for (const [k,v] of Object.entries(p.where ?? {}))
      if (o.where && Object.hasOwn(o.where,k) && o.where[k] !== v)
        throw Error(`子图筛选条件与上级 where.${k} 冲突。`);
    if (p.type === "table") throw Error("子图请指定图形类型，完整表格可用 view: both。");
    return {...o, panels:undefined, sharedLegend:undefined, title:undefined, caption:undefined, ...p,
      where:{...o.where,...p.where}, names:{...o.names,...p.names}};
  });
}
function select(o: Options, keys: string[]) {
  const fields = new Set<string>();
  const add = (k?:string) => { if (k) {column(keys,k); fields.add(k);} };
  if (o.type === "table") (o.columns ?? keys).forEach(add);
  else {
    add(o.x ?? keys[0]); add(o.series); add(o.size);
    yFields(o,keys).forEach(add);
    add(o.interval?.low); add(o.interval?.high);
    o.details?.forEach(add);
    o.columns?.forEach(add);
  }
  Object.keys(o.where ?? {}).forEach(add);
  for (const [key,f] of Object.entries(o.formats ?? {})) {
    column(keys,key);
    if (fields.has(key)) { add(f.numerator); add(f.denominator); add(f.undefinedWhenZero); }
  }
  return [...fields];
}

// Keep row identity when several panels select different subsets. In particular,
// selecting two views of the same event must not duplicate it in a table.
export function prepare(o: Options, raw: Sheet): Result {
  const {keys} = raw;
  if (o.type === "table" && (o.range || o.xScale || o.scale || o.interval || o.markers || o.lines || o.stacked || o.order))
    throw Error("数据表不使用图形坐标轴、参考线或区间标记。");
  const fields = new Set<string>();
  const panels = childOptions(o).map(p => {
    if (p.size && p.type!=="scatter") throw Error("size 适用于散点图。");
    if (p.phases && !["line","area","scatter"].includes(p.type))
      throw Error("phases 适用于折线、面积和散点图的数值横轴。");
    const chosen = select(p,keys);
    chosen.forEach(k => fields.add(k));
    const sheet = filterSheet(raw,p,chosen);
    if (p.type === "table") return {o:p,sheet};
    const spec = {...p, x:p.x ?? keys[0], y:yFields(p,keys)};
    if ((spec.xFormat || spec.xRange || spec.xDigits !== undefined) && !["line","area","scatter"].includes(spec.type))
      throw Error("xRange、xDigits 和 xFormat 只能应用于折线、散点或面积图的数值横轴。");
    // Catch bad auxiliary fields before the first hover, including in PDF.
    for (const k of new Set([spec.x, spec.size, ...(spec.details ?? []), spec.interval?.low, spec.interval?.high])) {
      if (!k || !spec.formats || !Object.hasOwn(spec.formats,k)) continue;
      const index = column(keys,k);
      for (const row of sheet.rows) formatCell(spec,k,row[index],sheet,row);
    }
    return {o:spec, sheet};
  });
  let sheet = panels[0].sheet;
  const normalized: Options = o.panels ? {...o} : panels[0].o;
  if (o.panels) {
    const used = new Set(panels.flatMap(p => p.sheet.rows));
    sheet = {...raw, rows:raw.rows.filter(r=>used.has(r))};
    normalized.columns ??= keys.filter(k => fields.has(k));
  }
  return {o:normalized, sheet, fields:keys.filter(k=>fields.has(k)), panels};
}

export async function resolve(o: Options, scope: ChartSources) {
  const raw = o.source
    ? await scope.read(o.source,o.path,fetchData,text=>readSheet(o,text)) : readSheet(o);
  return prepare(o,raw);
}
