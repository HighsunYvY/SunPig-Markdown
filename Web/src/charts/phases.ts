import { color, label, svg } from "./marks";
import type { Options } from "./data";
import type { Axis } from "./scale";

// The x projection is shared with the observations and reference lines.
// Labels can occupy different rows, but the boundaries always stay exact.
export function phaseLayout(o:Options, axis:Axis|undefined, left:number, right:number,
                            measure:(value:string)=>number) {
  if (!o.phases || !axis) return;
  const x=(value:number)=>left+axis.at(value)*(right-left);
  const lanes:number[]=[];
  const spans=o.phases.map(({from,to,label},i)=>{
    const start=x(from), end=x(to);
    if (end-start<.5) throw Error("阶段在当前宽度下无法辨识，请按范围分图。");
    const ink=color(i%2 ? 1 : 0);
    const width=label ? measure(label) : 0;
    if (width>right-left) throw Error("阶段名称超出绘图区，请缩短 label。");
    const center=Math.max(left+width/2,Math.min(right-width/2,(start+end)/2));
    let lane=0;
    if (label) {
      while (lane<lanes.length && center-width/2<lanes[lane]+8) lane++;
      lanes[lane]=center+width/2;
    }
    return {start,end,ink,center,lane,text:label};
  });
  return {
    height:lanes.length*17,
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
