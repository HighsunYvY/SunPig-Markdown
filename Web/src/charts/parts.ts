import { compute } from "../layoutBridge";
import { type Plot, rename } from "./model";
import { color, html, svg, swatch, type Locator } from "./marks";
import { formatter } from "./scale";
import { configFor, formatCell } from "./formats";

export async function parts(host: HTMLElement, canvas: SVGSVGElement, model: Plot, width: number): Promise<Locator> {
  const {labels, series, options: o} = model;
  const key=series[0].key;
  const config=configFor(o,key);
  const format = config.format === "number" && !config.unit && config.digits === undefined
    ? await formatter(o,series) : undefined;
  const fractions = model.fractions!;
  type Sector = {path?:string;anchor:[number,number];label:string};
  type Layout = {seam:number;size:number;inner:number;stacked:boolean;sectors:Sector[]};
  const {seam,size,inner,stacked,sectors} = await compute<Layout>("sectors",{
    fractions,width,pie:o.type==="pie",digits:config.digits
  });
  const center = size / 2, radius = center - 2;
  const shapes:(SVGPathElement|SVGCircleElement|undefined)[]=[];
  const legend = html("div", "sp-parts-legend");
  canvas.setAttribute("viewBox", `0 0 ${size} ${size}`);
  host.style.width = size + "px";
  const group = html("div", "sp-parts" + (stacked ? " stacked" : ""));
  host.replaceWith(group);
  group.append(host, legend);
  sectors.forEach(({path,label},i)=>{
    const mark=path ? svg("path",{class:"sp-sector",d:path,fill:color(i),stroke:"var(--surface)",
      "stroke-width":seam,"stroke-linejoin":"round"}) :
      fractions[i]===1 ? svg("circle",{cx:center,cy:center,r:(radius+inner)/2,
        fill:"none",stroke:color(i),"stroke-width":radius-inner}) : undefined;
    shapes.push(mark);
    if (mark) canvas.append(mark);
    const row = html("div", "sp-part");
    row.append(swatch(i), html("span", "", rename(o, labels[i])));
    if (o.values !== false) {
      const text = format ? format(series[0].values[i]!)
        : config.format && config.format !== "percent" ?
          formatCell(o,key,series[0].raw[i],series[0].rows[i])
        : label;
      row.append(html("span", "sp-part-value", text));
    }
    legend.append(row);
  });
  return {
    pick(x,y) {
      const point=new DOMPoint(x,y);
      return shapes.findIndex(mark=>mark instanceof SVGCircleElement ?
        mark.isPointInStroke(point) : !!mark?.isPointInFill(point));
    },
    position:i=>sectors[i].anchor
  };
}
