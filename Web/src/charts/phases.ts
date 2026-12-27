import { compute } from "../layoutBridge";
import { color, label, svg } from "./marks";
import type { Options } from "./data";
import type { Axis } from "./scale";

// The x projection is shared with the observations and reference lines.
// Labels can occupy different rows, but the boundaries always stay exact.
export async function phaseLayout(o:Options, axis:Axis|undefined, left:number, right:number,
                            measure:(value:string)=>number) {
  if (!o.phases || !axis) return;
  const x=(value:number)=>left+axis.at(value)*(right-left);
  const items = o.phases.map(({from,to,label})=>({x:x(from),end:x(to),width:label?measure(label):0}));
  const plan = await compute<{height:number;items:{x:number;lane?:number}[]}>("chartLabels",{kind:"phases",left,right,items});
  const spans = plan.items.map(({x:center,lane},i)=>({
    center,lane:lane ?? 0,start:items[i].x,end:items[i].end,ink:color(i%2),text:o.phases![i].label
  }));
  return {
    height:plan.height,
    draw(canvas:SVGSVGElement, top:number, bottom:number) {
      for (const s of spans) {
        canvas.append(svg("rect",{class:"sp-phase",x:s.start,y:top,width:s.end-s.start,height:bottom-top,
          fill:s.ink,opacity:.069}));
        if (!s.text) continue;
        const y=12+s.lane*17;
        canvas.append(label(s.center,y,s.text,"middle","sp-category"),
          svg("line",{x1:s.start,x2:s.end,y1:y+4,y2:y+4,stroke:s.ink,"stroke-width":1.5,opacity:.6}));
      }
    }
  };
}
