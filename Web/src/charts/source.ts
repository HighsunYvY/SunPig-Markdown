import { compute } from "../layoutBridge";
import { column, fetchData, filterSheet, readSheet, type Cell, type Options, type Sheet } from "./data";
import type { ChartSources } from "./bridge";

export type Result = { o: Options; sheet: Sheet; fields: string[]; panels: {o: Options; sheet:Sheet}[] };

function childOptions(o: Options): Options[] {
  if (!o.panels) return [o];
  return o.panels.map(p=>({
    ...o, panels:undefined, sharedLegend:undefined, title:undefined, caption:undefined, ...p,
    where:{...o.where,...p.where}, names:{...o.names,...p.names}
  }));
}

// Fractions and declared N/A cells refer to source rows, even when chart
// series reorder them or multiple panels share just part of the data.
async function metrics(o:Options, sheet:Sheet, fields:Set<string>) {
  const rules = Object.entries(o.bindings ?? o.formats ?? {}).filter(([key,c])=>fields.has(key) && (c.numerator || c.undefinedWhenZero || c.format || c.digits!=null || c.unit));
  if (!rules.length) return;
  const keys = new Set(rules.flatMap(([key,c])=>[key,c.numerator,c.denominator,c.undefinedWhenZero]));
  const columns = Object.fromEntries([...keys].flatMap(key=>{
    if (!key) return [];
    const index = column(sheet.keys,key);
    return [[key,sheet.rows.map(row=>row[index])]];
  }));
  const labels = await compute<Record<string,(string|null)[]>>("chartMetrics",{formats:Object.fromEntries(rules),columns});
  return new Map(Object.entries(labels).map(([key,values])=>{
    const cells = new Map<Cell[],string>();
    values.forEach((label,i)=>{if (label!=null) cells.set(sheet.rows[i],label);});
    return [key,cells] as const;
  }));
}

// Keep row identity when several panels select different subsets. In particular,
// selecting two views of the same event must not duplicate it in a table.
export async function prepare(o: Options, raw: Sheet): Promise<Result> {
  const {keys} = raw;
  const fields = new Set<string>();
  const children=childOptions(o);
  const specs=children.map(p=>({
    type:p.type,x:p.x,y:p.y,columns:p.columns,series:p.series,details:p.details,size:p.size,order:p.order,stacked:p.stacked,
    scale:p.scale,xScale:p.xScale,interval:p.interval,formats:p.formats,filters:p.where??{},
    format:p.format,unit:p.unit,digits:p.digits,xFormat:p.xFormat,xDigits:p.xDigits,markers:!!p.markers,
    graph:o.type!=="table" && o.view!=="table",lines:!!p.lines,
    axes:!!(p.scale||p.range||p.xScale||p.series||p.xLabel||p.yLabel||p.interval||p.markers)
  }));
  const columns=Object.fromEntries([...new Set(specs.flatMap(p=>Object.keys(p.filters)))].map(k=>{
    const i=column(keys,k);
    if (raw.nested?.has(i)) throw Error("where 列「"+k+"」包含对象或数组，请选择文本或数值列。");
    return [k,raw.rows.map(r=>r[i])];
  }));
  const selection=await compute<{fields:string[];chosen:string[];tableKeys:string[];indices?:number[];bindings:Options["bindings"]}[]>("selection",{keys,specs,columns,rowCount:raw.rows.length});
  const panels = children.map((child,i) => {
    const p={...child,y:selection[i].fields,tableKeys:selection[i].tableKeys,bindings:selection[i].bindings};
    const chosen = selection[i].chosen;
    chosen.forEach(k => fields.add(k));
    const indices=selection[i].indices;
    const sheet = filterSheet(raw,p,chosen,indices);
    if (p.type === "table") return {o:p,sheet};
    return {o:{...p,x:p.x ?? keys[0]},sheet};
  });
  let sheet = panels[0].sheet;
  const normalized: Options = o.panels ? {...o,panels:panels.map(p=>p.o)} : panels[0].o;
  if (o.panels) {
    const used = new Set(panels.flatMap(p => p.sheet.rows));
    sheet = {...raw, rows:raw.rows.filter(r=>used.has(r))};
    normalized.columns ??= keys.filter(k => fields.has(k));
  }
  await Promise.all(panels.map(async (panel,i)=>{
    panel.o.labels=await metrics(panel.o,panel.sheet,new Set(selection[i].chosen));
  }));
  if (o.panels) normalized.labels=await metrics(normalized,sheet,fields);
  return {o:normalized, sheet, fields:keys.filter(k=>fields.has(k)), panels};
}

export async function resolve(o: Options, scope: ChartSources) {
  const raw = o.source
    ? await scope.read(o.source,o.path,fetchData,text=>readSheet(o,text)) : await readSheet(o);
  return prepare(o,raw);
}
