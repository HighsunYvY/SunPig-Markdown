import { compute } from "../layoutBridge";
import { column, number, type Cell, type Options, type Sheet, type LineStyle } from "./data";
import { configFor, formatCell } from "./formats";

type PointRange = { low: number; high: number; labelLow: string; labelHigh: string };
type SizeKey = {value: number; text: string};
type Sizes = {values: (number|undefined)[]; min: SizeKey; max: SizeKey};
type SeriesPlan = {
  field: number; rows: (number | null)[];
  name: string; group?: string; color: number; line: LineStyle;
  bases?: number[]; ends?: number[];
};
export type Series = Omit<SeriesPlan, "field" | "rows"> & {
  key: string; raw: Cell[]; values: (number | null | undefined)[];
  rows: (Cell[] | undefined)[]; intervals?: (PointRange | undefined)[];
};
export type Plot = {
  options: Options; xName: string; labels: string[]; xs?: number[];
  series: Series[]; min: number; max: number; sheet: Sheet;
  sizes?: Sizes; fractions?: number[];
  academic?: boolean;
};

export function rename(o: Options, key: string) {
  return o.names && Object.hasOwn(o.names, key) ? o.names[key] : key;
}

function unavailable(x: Cell) { return x == null || x === "N/A"; }

type PlotPlan = {labels:string[];xs?:number[];series:SeriesPlan[];min:number;max:number;fractions?:number[];sizes?:{values:(number|null)[];minimum:number;maximum:number}};

export async function plot(o: Options, sheet: Sheet): Promise<Plot> {
  const {keys, rows} = sheet;
  const xKey = o.x ?? keys[0], ix = column(keys, xKey);
  const ys = o.y!;
  for (const key of o.details ?? []) column(keys, key);
  const metrics = (o.interval ? [...ys,o.interval.low,o.interval.high] : ys).map(k=>configFor(o,k));
  const limits = o.interval && [column(keys, o.interval.low), column(keys, o.interval.high)];
  const group = o.series ? column(keys, o.series) : -1;
  const measures = ys.map(y => column(keys, y));
  // Preserve absent JSON keys separately from explicit gaps. Only selected
  // cells cross the bridge. Source rows stay available for hover and copy.
  const observations=rows.map((row,i)=>{
    function read(j:number) {
      return unavailable(row[j]) ? null : number(row[j]!, "第 "+(i+1)+" 行「"+keys[j]+"」",sheet);
    }
    return {x:row[ix], group:row[group], values:measures.map(read),
      absent:measures.flatMap((j,k)=>row[j]===undefined?[k]:[]),
      low:limits?read(limits[0]):undefined,high:limits?read(limits[1]):undefined};
  });
  const size=o.size?column(keys,o.size):-1;
  const plan=await compute<PlotPlan>("plot",{
    sizeKey:o.size,sizeValues:o.size?rows.map(r=>r[size]):undefined,
    type:o.type,xKey,fields:ys,rows:observations,groupKey:o.series,order:o.order,xScale:o.xScale,scale:o.scale,
    names:o.names,lines:o.lines,xRange:o.xRange,phases:o.phases,formattedX:!!o.xFormat || o.xDigits!==undefined,
    units:[o.unit,o.interval?.unit,...metrics.map(m=>m.unit)].filter(Boolean),
    formats:metrics.map(m=>m.format ?? "number"),xMarkers:(o.markers??[]).flatMap(m=>m.x==null?[]:[m.x]),
    interval:!!limits,band:o.type==="line" && !!limits && o.interval?.style!=="bars",
    stacked:o.stacked,markers:(o.markers??[]).flatMap(m=>m.y==null?[]:[m.y]),range:o.range
  });
  const {labels,xs:coords,min,max,fractions}=plan;
  if (coords) labels.forEach((x,i)=>number(x,"第 "+(i+1)+" 行「"+xKey+"」",sheet));

  const series:Series[]=plan.series.map(({field,rows:indices,...metadata})=>{
    const key=ys[field], iy=measures[field];
    const source=indices.map(i=>i==null?undefined:rows[i]);
    const raw=source.map(row=>row?.[iy]);
    const values=indices.map(i=>i==null || rows[i][iy]===undefined ? undefined : observations[i].values[field]);
    const intervals=limits ? indices.map(i=>{
      if (i==null || observations[i].low==null) return;
      return {low:observations[i].low!,high:observations[i].high!,labelLow:rows[i][limits[0]]!,labelHigh:rows[i][limits[1]]!};
    }) : undefined;
    return {...metadata,key,values,raw,rows:source,intervals};
  });
  let sizes: Sizes | undefined;
  if (o.size && plan.sizes) {
    const item=(i:number)=>({value:Number(rows[i][size]),text:formatCell(o,o.size!,rows[i][size],rows[i])});
    sizes={values:plan.sizes.values.map(v=>v??undefined),min:item(plan.sizes.minimum),max:item(plan.sizes.maximum)};
  }
  return {options:o,xName:rename(o,xKey),labels,xs:coords,series,min,max,sheet,sizes,fractions};
}
