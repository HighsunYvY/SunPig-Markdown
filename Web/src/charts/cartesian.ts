import { compute } from "../layoutBridge";
import { axis, formatter, ticks, type Axis } from "./scale";
import { color, lineColor, html, label, measureText, wrapLabels, pointKey, px, svg, swatch, type Locator } from "./marks";
import { rename, type Plot, type Series } from "./model";
import { configFor, formatCell } from "./formats";
import { nearest } from "./nearest";
import type { Options } from "./data";
import { shape, radius } from "./symbols";
import { phaseLayout } from "./phases";

function guides(canvas: SVGSVGElement, scale: Axis, names: string[], pos: (v: number) => number,
                start: number, end: number, horizontal: boolean) {
  scale.ticks.forEach((v, i) => {
    const p = px(pos(v));
    const line = horizontal ? {x1: p, y1: start, x2: p, y2: end} : {x1: start, y1: p, x2: end, y2: p};
    canvas.append(svg("line", {...line, class: v === 0 ? "sp-zero" : "sp-grid"}),
      horizontal ? label(p, end + 20, names[i]) : label(start - 11, p + 4, names[i], "end"));
  });
}

function metric(model: Plot) {
  return configFor(model.options, model.series[0].key);
}

// On paper a hue can disappear entirely. Use the same dash sequence for
// the key and the plotted line. Respect explicit styles (including raw runs).
function linePattern(model: Plot, index: number) {
  const s = model.series[index];
  if (model.academic && !model.options.lines && model.series.length > 2) {
    return ["none", "7 4", "1 4", "8 3 1 3", "3 3", "11 3 3 3",
      "2 3 2 6", "8 3 1 3 1 3", "12 5"][index % 9];
  }
  return s.line === "dashed" ? "6 5" : s.line === "dotted" ? "1 4.5" : "none";
}

// Authors may deliberately ask for several identical solid trend lines.
// Distinguish those printed series with sparse symbols on measured points.
function printSymbol(model: Plot, i: number) {
  const s = model.series[i];
  if (!model.academic || model.options.type !== "line" || s.line === "faint") return false;
  return model.series.some((other,j) => j !== i && other.line !== "faint" &&
    linePattern(model,j) === linePattern(model,i));
}

function printKey(model: Plot, i: number) {
  const series = model.series[i];
  const key = svg("svg", {class: "sp-stroke-key", viewBox: "0 0 28 12", "aria-hidden": "true"});
  key.append(svg("path", {d:"M1 6H27", stroke: lineColor(series.color), "stroke-linecap":"round",
    "stroke-width": series.line === "faint" ? 1.25 : 2, "stroke-dasharray":linePattern(model, i),
    opacity: series.line === "faint" ? .34 : 1}));
  if (printSymbol(model,i)) {
    key.append(svg("path", {d:shape(series.color%9,14,6,3.3), fill:lineColor(series.color),
      stroke:"var(--surface)", "stroke-width":.6}));
  }
  return key;
}

export function legend(model: Plot) {
  const {series, options: o} = model;
  const keys = html("div","sp-legend");
  if (o.type==="scatter" && series.length===9) keys.classList.add("sp-legend-nine");
  if (series.length > 1) series.forEach((s,i) => {
    const item = html("span","sp-legend-item");
    const isLine = o.type === "line" || o.type === "area";
    const symbol = o.type === "scatter" ? pointKey(s.color)
      : isLine && model.academic ? printKey(model,i) : swatch(s.color, isLine ? s.line : undefined);
    item.append(symbol,html("span","",s.name));
    keys.append(item);
  });
  if (o.size && model.sizes) {
    const key=html("span","sp-size-legend",rename(o,o.size));
    const {min,max}=model.sizes;
    for (const item of min.value===max.value?[min]:[min,max]) {
      const icon=svg("svg",{class:"sp-size-key",viewBox:"0 0 20 20","aria-hidden":"true"});
      icon.append(svg("circle",{cx:10,cy:10,r:radius(item.value,max.value),fill:item.value?"currentColor":"none",
        stroke:item.value?"none":"currentColor"}));
      key.append(icon,html("span","",item.text));
    }
    keys.append(key);
  }
  if (o.interval?.label) keys.append(html("span","sp-axis-name",o.interval.label));
  return keys;
}

function header(model: Plot, shared: boolean) {
  const o = model.options;
  const top = html("div","sp-chart-head");
  const unit = metric(model).unit;
  const y = o.yLabel ?? (o.type !== "bar" && o.type !== "interval" ? unit : undefined);
  if (y) top.append(html("span","sp-axis-name",y));
  if (!shared) {
    const keys = legend(model);
    if (keys.childElementCount) top.append(keys);
  }
  return top;
}

async function labelText(model: Plot) {
  const o = model.options;
  const auto = await formatter({...o,format:metric(model).format},model.series);
  return (s: Series, i:number) => {
    const key = s.key, config = configFor(o,key);
    if (config.unit || config.digits !== undefined || config.format && config.format !== "number")
      return formatCell(o,key,s.raw[i],s.rows[i]).replace(/^-/, "−");
    return auto(s.values[i]!);
  };
}

function whisker(low:number, high:number, at:number, cap:number, horizontal:boolean) {
  const pair = (a:number,b:number) => horizontal ? px(a) + " " + px(b) : px(b) + " " + px(a);
  return "M"+pair(low,at)+"L"+pair(high,at)+"M"+pair(low,at-cap)+"L"+pair(low,at+cap)+
    "M"+pair(high,at-cap)+"L"+pair(high,at+cap);
}

// Reference lines are drawn at authored coordinates. Labels occupy distinct
// lanes outside the plotting rectangle, so adjacent stage markers remain clear.
function references(canvas:SVGSVGElement, model:Plot, left:number, right:number, top:number, bottom:number,
                    val:(n:number)=>number, across:boolean, step?: (n:number)=>number) {
  const measure = measureText(canvas);
  const lanes:number[] = [];
  for (const m of model.options.markers ?? []) {
    const vertical = m.x !== undefined || across;
    const p = m.x !== undefined ? step!(m.x) : val(m.y!);
    const line = vertical ? {x1:p,x2:p,y1:top,y2:bottom} : {x1:left,x2:right,y1:p,y2:p};
    canvas.append(svg("line",{...line,class:"sp-reference"}));
    if (!m.label) continue;
    const width = measure(m.label);
    if (width > right-left) throw Error("参考线标签超出绘图区，请缩短 label。");
    const center = vertical ? Math.min(right-width/2, Math.max(left+width/2,p)) : right-width/2;
    let y = p-4;
    if (vertical) {
      let lane=0;
      while (lane<lanes.length && center-width/2 < lanes[lane]+6) lane++;
      lanes[lane] = center+width/2;
      y = top-8-16*lane;
    }
    if (y < 11) y = p+14;
    canvas.append(svg("rect",{x:center-width/2,y:y-11,width,height:14,fill:"var(--surface)"}),
      label(center,y,m.label));
  }
}

// Category labels stay whole. If the horizontal axis is crowded, distribute
// ticks rather than squeezing characters or moving the plotted observations.
async function horizontalTicks(canvas: SVGSVGElement, items: [number, string][], width: number, y: number,
                         measure: (s: string) => number) {
  const plan = await compute<{items:{index:number;x:number}[]}>("chartLabels",{
    kind:"ticks",left:0,right:width,items:items.map(([x,name])=>({x,width:measure(name)}))
  });
  for (const {index,x} of plan.items) canvas.append(label(x,y,items[index][1]));
}

function barPath(x: number, y: number, length: number, thickness: number, horizontal: boolean) {
  // Round only the outside edge. The baseline is always square, even when
  // positive and negative bars meet on the same zero line.
  const r = Math.min(3, Math.abs(length), thickness / 3), d = Math.sign(length) * r;
  const p = (a: number, b: number) => horizontal ? `${px(x + a)},${px(y + b)}` : `${px(x + b)},${px(y + a)}`;
  const t = thickness;
  return `M${p(0, 0)} L${p(length - d, 0)} Q${p(length, 0)} ${p(length, r)}` +
    ` L${p(length, t - r)} Q${p(length, t)} ${p(length - d, t)} L${p(0, t)}Z`;
}


async function bars(canvas: SVGSVGElement, model: Plot, width: number, scale: Axis, names: string[],
              measure: (s:string)=>number, pdf: boolean): Promise<Locator> {
  const {series, options:o} = model;
  const labels = model.labels.map(name=>rename(o,name));
  const dots = o.type === "interval", horizontal = dots || o.type === "bar";
  const n = labels.length, stacked = !!o.stacked, k = stacked ? 1 : series.length;
  const labelWidth = Math.max(...labels.map(measure));
  const numberWidth = Math.max(...names.map(measure));
  const show = o.values ?? (o.type === "bar" && !stacked);
  const format = show ? await labelText(model) : undefined;
  const valueWidth = show ? Math.max(...series.flatMap(s=>
    s.values.map((v,i)=> v == null ? 0 : measure(format!(s,i)))))+3 : 0;
  const metrics={width,label:labelWidth,tick:numberWidth,value:valueWidth,minimum:model.min,maximum:model.max,
    series:k,count:n,markers:o.markers?.filter(m=>m.label).length??0,horizontal,dots,interval:!!o.interval,stacked,show,pdf};
  const frame=await compute<{width:number;minimum?:number;wrap:number}>("bars",metrics);
  if (frame.minimum) canvas.parentElement!.style.minWidth=frame.minimum+"px";
  width=frame.width;
  const groups=await wrapLabels(labels,frame.wrap,measure);
  const lines=Math.max(...groups.map(g=>g.length));
  const {top,bottom,left,right,pitch,gap,thickness}=await compute<Record<string,number>>("bars",{...metrics,lines});
  const middle = (i:number) => (horizontal?top:left) + pitch*(i+.5);
  const pos = (v:number) => horizontal ? left+(right-left)*scale.at(v) : bottom-(bottom-top)*scale.at(v);
  const zero = dots ? left : pos(0);
  const foot = bottom+(show && !horizontal && model.min<0 ? 15 : 0);
  canvas.setAttribute("viewBox",`0 0 ${width} ${foot+28+(horizontal?0:(lines-1)*15)}`);
  // Thin *tick labels* if required, never observations.
  if (horizontal) {
    const room = (right-left)/Math.max(1,names.length-1);
    const step = Math.max(1,Math.ceil((numberWidth+6)/room));
    const chosen = scale.ticks.map((_,i)=>i).filter(i => i%step===0);
    if (chosen.length<2 && names.length>1 && right-left>numberWidth+5) chosen.push(names.length-1);
    if (chosen.length<2) throw Error("横轴刻度过密，请调整单位或扩大横向空间。");
    guides(canvas,{...scale,ticks:chosen.map(i=>scale.ticks[i])},chosen.map(i=>names[i]),pos,top,bottom,true);
  } else guides(canvas,scale,names,pos,left,right,false);
  groups.forEach((group,i)=>{
    const m = middle(i);
    group.forEach((name,r)=>canvas.append(horizontal
      ? label(labelWidth,m+4+(r-(group.length-1)/2)*15,name,"end","sp-category")
      : label(m,foot+20+r*15,name)));
    series.forEach((s,j)=>{
      const v = s.values[i], bound = s.intervals?.[i];
      const b = stacked ? m : m+(j-(k-1)/2)*(thickness+gap);
      const swatchIndex = !dots && series.length===1 ? i : s.color;
      const ink = color(swatchIndex);
      if (v == null) {
        const mark = formatCell(o,s.key,s.raw[i],s.rows[i]);
        if (mark) canvas.append(horizontal ? label(left,b+4,mark,"start") : label(b,zero-6,mark));
        return;
      }
      const a = b-thickness/2, end = pos(s.ends?.[i] ?? v), base= stacked ? pos(s.bases![i]) : zero;
      if (!dots && v!==0) {
        if (stacked) {
          const r = horizontal ? {x:Math.min(base,end),y:a,width:Math.abs(end-base),height:thickness}
            : {x:a,y:Math.min(base,end),width:thickness,height:Math.abs(end-base)};
          canvas.append(svg("rect",{class:"sp-bar-mark",...r,fill:ink}));
        } else canvas.append(svg("path",{class:"sp-bar-mark",d:barPath(horizontal?base:a,horizontal?a:base,
          end-base,thickness,horizontal),fill:ink}));
      }
      if (bound) canvas.append(svg("path",{d:whisker(pos(bound.low),pos(bound.high),b,
        Math.min(5,thickness*.35),horizontal),stroke:dots?ink:"var(--ink)","stroke-width":1.5,fill:"none"}));
      if (dots) canvas.append(svg("circle",{cx:end,cy:b,r:4.4,fill:ink,stroke:"var(--surface)","stroke-width":1.3}));
      if (!format) return;
      const text = format(s,i), w=measure(text);
      if (stacked) {
        if (!v) return;
        if (Math.abs(end-base)<(horizontal?w+4:17) || thickness<(horizontal?15:w+3))
          throw Error("堆叠区块内放不下数值，请关闭 values 并使用数据表。");
        const mid = (end+base)/2;
        const value = label(horizontal?mid:m,horizontal?m+4:mid+4,text,"middle","sp-inverse");
        value.style.fill = `var(--on-series-${swatchIndex})`;
        canvas.append(value);
        return;
      }
      const center = m+(j-(k-1)/2)*Math.max(thickness+gap,valueWidth);
      const negative = !dots && v<0;
      const edge = bound ? pos(negative?bound.low:bound.high) : end;
      const x = horizontal ? edge+(negative?-7:7) : center;
      const y = horizontal ? b+4 : edge+(negative?15:-7);
      const start = horizontal ? x-(negative?w:0) : x-w/2;
      canvas.append(svg("rect",{x:start-1,y:y-11,width:w+2,height:14,fill:"var(--surface)"}),
        label(x,y,text,horizontal?(negative?"end":"start"):"middle","sp-value"));
    });
  });
  references(canvas,model,left,right,top,bottom,pos,horizontal);
  return {
    pick:(x,y)=>x<0 || x>width || y<top || y>bottom ? -1 : Math.floor((horizontal?y-top:x-left)/pitch),
    position:i=>horizontal?[(left+right)/2,middle(i)]:[middle(i),(bottom+top)/2]
  };
}

// Construct a separate closed polygon for every run with known bounds.
// An omitted event for another series is skipped, an explicit null is a break.
function envelope(canvas:SVGSVGElement, s:Series, color:string, xs:number[], y:(v:number)=>number, area:boolean, bands:number[][]) {
  let d = "", single = "";
  for (const band of bands) {
    const upper = [], lower = [];
    for (const i of band) {
      const bounds = s.intervals?.[i];
      const high = area ? s.ends?.[i] ?? s.values[i]! : bounds!.high;
      const low = area ? s.bases?.[i] ?? 0 : bounds!.low;
      upper.push(px(xs[i])+" "+px(y(high)));
      lower.push(px(xs[i])+" "+px(y(low)));
    }
    if (upper.length>1) d+="M"+upper.join("L")+"L"+lower.reverse().join("L")+"Z";
    else single+="M"+upper[0]+"L"+lower[0];
  }
  if (d) canvas.append(svg("path",{d, fill:color,opacity:area?(s.ends?.length ? .68 : .22):.15,stroke:"none"}));
  if (single) canvas.append(svg("path",{d:single,stroke:color,"stroke-width":1.5}));
}

function traceTop(o: Options) {
  const stages = o.markers?.filter(m=>m.x!=null && m.label).length ?? 0;
  return (o.values ? 24 : 12) + stages*16;
}

async function xScale(model:Plot, width:number) {
  const {xs,options:o}=model;
  return xs && axis(o.xRange?.[0] ?? Math.min(...xs),o.xRange?.[1] ?? Math.max(...xs),
    Math.max(2,Math.floor(width/66)),true,o.xScale==="log");
}

async function trace(canvas:SVGSVGElement, model:Plot, width:number, scale:Axis, names:string[],
               measure:(s:string)=>number, peer?: Plot):Promise<Locator> {
  const {series,labels,xs,options:o} = model;
  const points=o.type==="scatter", area=o.type==="area", n=labels.length;
  // Reserve the same plotting rectangle for adjacent traces. Their x ticks
  // stay aligned even if one has wider value labels or more stage markers.
  const other = peer ? (await valueAxis(peer,width)).names : [];
  const {left,right,pad,height}=await compute<Record<string,number>>("frame",{
    width,tick:Math.max(...names.concat(other).map(measure)),bubble:!!(o.size||peer?.sizes)
  });
  const xAxis = await xScale(model,right-left);
  const phases=await phaseLayout(o,xAxis,left,right,measure);
  const peerPhases=peer?.options.phases && await phaseLayout(peer.options,await xScale(peer,right-left),left,right,measure);
  const top = Math.max(traceTop(o)+(phases?.height ?? 0),
    peer ? traceTop(peer.options)+(peerPhases?.height ?? 0) : 0, pad);
  const bottom = top+height;
  const y = (v:number)=>bottom-scale.at(v)*(bottom-top);
  const x = (ratio:number)=>left+ratio*(right-left);
  const positions = labels.map((_,i)=>x(xAxis ? xAxis.at(xs![i]) : n===1 ? .5 : i/(n-1)));
  canvas.setAttribute("viewBox",`0 0 ${width} ${bottom+29}`);
  phases?.draw(canvas,top,bottom);
  guides(canvas,scale,names,y,left,right,false);
  const increasing = positions.every((p,i)=>!i || p>positions[i-1]);
  if (xAxis && (n>12 || points && n>2 || !increasing || o.xScale === "log" || o.xRange || o.xFormat || o.xDigits!==undefined)) {
    const percent=o.xFormat==="percent", pp=o.xFormat==="pp";
    const xt=await ticks(xAxis,percent,pp,o.xDigits);
    const items:[number,string][] = xAxis.ticks.map((v,i)=>[x(xAxis.at(v)),xt[i]]);
    if (!points && increasing && n>1 && !o.xRange) {
      const formatX=o.xFormat || o.xDigits!==undefined ? await formatter({format:o.xFormat,digits:o.xDigits},[{values:[xs![0],xs![n-1]]}]):undefined;
      const endpoint=(i:number)=>formatX ? formatX(xs![i]) : labels[i];
      if (items[0][0]>left+1) items.unshift([left,endpoint(0)]);
      if (items.at(-1)![0]<right-1) items.push([right,endpoint(n-1)]);
    }
    await horizontalTicks(canvas,items,width,bottom+20,measure);
  } else {
    const step = Math.max(1,Math.ceil(n/40));
    const items:[number,string][] = [];
    const name = (i:number)=>xs?labels[i]:rename(o,labels[i]);
    for(let i=0;i<n-1;i+=step) items.push([positions[i],name(i)]);
    items.push([positions[n-1],name(n-1)]);
    await horizontalTicks(canvas,items,width,bottom+20,measure);
  }
  type Trace = {runs:number[][];bands:number[][];marks:number[];dots:number[]};
  const traces = await compute<Trace[]>("traces",{area,scatter:points,series:series.map(s=>({
    color:s.color, states:Array.from(s.values,(v,i)=>v===undefined ? -1 : v===null ? 0 : s.intervals?.[i] ? 2 : 1)
  }))});
  if (area || o.interval && !points && o.interval.style !== "bars")
    series.forEach((s,i)=>envelope(canvas,s,color(s.color),positions,y,area,traces[i].bands));
  references(canvas,model,left,right,top,bottom,y,false,xAxis ? v=>x(xAxis.at(v)) : undefined);

  // All points participate. Batch the geometry instead of creating one node
  // per step. Draw raw faint trajectories before the reported means.
  const layers=series.map((s,i)=>({s,i})).sort((a,b)=>Number(b.s.line==="faint")-Number(a.s.line==="faint"));
  const symbols=points && (series.length>1 || !!model.sizes);
  const front: SVGElement[]=[], zeros: SVGElement[]=[];
  const markRadius=(i:number)=>model.sizes ? radius(model.sizes.values[i]!,model.sizes.max.value)
    : n>200 ? 2.2 : 4.2;
  layers.forEach(({s,i:j})=>{
    const trace = traces[j];
    const point = (i:number)=>[px(positions[i]),px(y(s.ends?.[i] ?? s.values[i]!))] as const;
    const d = trace.runs.map(run=>"M"+run.map(i=>point(i).join(" ")).join("L")).join("");
    let dots = symbols ? "" : trace.dots.map(i=>"M"+point(i).join(" ")+"h0").join("");
    const printMarks = printSymbol(model,j) ? trace.marks.map(i=>shape(s.color%9,...point(i),3.3)).join("") : "";
    let hollow="", errors="";
    s.values.forEach((v,i)=>{
      if (v==null) return;
      const [p,q]=point(i);
      if (symbols) {
        const path=shape(s.color,p,q,markRadius(i));
        if (model.sizes?.values[i]===0) hollow+=path;
        else dots+=path;
      }
      const bounds=s.intervals?.[i];
      if (bounds && (points || o.interval?.style==="bars"))
        errors+=whisker(y(bounds.low),y(bounds.high),p,Math.min(4,(right-left)/(n*2)),false);
    });
    const stroke=lineColor(s.color),faint=s.line==="faint";
    const dash = linePattern(model, j);
    if (errors) canvas.append(svg("path",{d:errors,fill:"none",stroke,"stroke-width":1.3,opacity:.85}));
    if (d) canvas.append(svg("path",{d,fill:"none",stroke,"stroke-width":faint?1.15:area?1.6:2.3,
      "stroke-linecap":"round","stroke-linejoin":"round","stroke-dasharray":dash,opacity:faint ? (model.academic ? .34 : .27) : 1}));
    if (printMarks) front.push(svg("path",{d:printMarks, fill:stroke, stroke:"var(--surface)",
      "stroke-width":.6, class:"sp-print-marks"}));
    if (symbols) {
      const attrs={class:"sp-points","data-symbol":s.color,"stroke-linejoin":"round"};
      if (dots) front.push(svg("path",{...attrs,d:dots,fill:color(s.color),opacity:.92,
        stroke:"var(--surface)","stroke-width":.65}));
      if (hollow) zeros.push(svg("path",{...attrs,d:hollow,fill:"var(--surface)",stroke,"stroke-width":1.2}));
    } else if (dots) canvas.append(svg("path",{d:dots,fill:"none",stroke,"stroke-linecap":"round",
      "stroke-width":n>200?3.5:6,opacity:points?.8:faint?.35:1}));
  });
  canvas.append(...front,...zeros);
  if (o.values) {
    const format=await labelText(model);
    const values = series.flatMap(s=>s.values.flatMap((v,i)=>{
      if (v==null) return [];
      const text=format(s,i);
      return [{text,ink:lineColor(s.color),width:measure(text),x:positions[i],y:y(s.intervals?.[i]?.high ?? s.ends?.[i] ?? v)-10}];
    }));
    const plan = await compute<{items:{index:number;x:number}[]}>("chartLabels",{kind:"values",left,right,
      items:values.map(({x,y,width})=>({x,y,width}))});
    for (const {index,x} of plan.items) {
      const {text,ink,y} = values[index];
      const mark=label(x,y,text,"middle","sp-value");
      mark.style.fill=ink;
      canvas.append(mark);
    }
  }
  const locate=nearest(positions,i=>series.flatMap(s=>{
    const v=s.ends?.[i] ?? s.values[i];
    return v==null ? [] : [y(v)];
  }),points,model.sizes ? markRadius : undefined);
  return {
    pick(x,py) {
      const margin=points?pad:6;
      if (x<left-margin || x>right+margin || py<top-margin || py>bottom+margin) return -1;
      return locate(x,py);
    },
    position:i=>[positions[i],(top+bottom)/2],
    highlight(i) {
      const g=svg("g",{}),cx=positions[i];
      if (!points) g.append(svg("line",{x1:cx,x2:cx,y1:top,y2:bottom,class:"sp-guide"}));
      series.forEach(s=>{
        const v=s.ends?.[i] ?? s.values[i];
        if (v==null) return;
        if (symbols) {
          g.append(svg("circle",{cx,cy:y(v),r:markRadius(i)*1.55+2,fill:"none",
            stroke:lineColor(s.color),"stroke-width":1.5}));
        } else g.append(svg("circle",{cx,cy:y(v),r:4.3,fill:lineColor(s.color),
          stroke:"var(--surface)","stroke-width":1.6}));
      });
      return g;
    }
  };
}

async function valueAxis(model: Plot, width: number) {
  const {min,max,options:o}=model;
  const isBar=o.type==="bar" || o.type==="column", horizontal=o.type==="bar" || o.type==="interval";
  const [lo,hi]=o.range ?? ((isBar || o.type==="area") && min===max?[0,1]:[min,max]);
  const count=horizontal?Math.max(2,Math.floor(width/110)):5;
  const scale=await axis(lo,hi,count,!!o.range,o.scale==="log");
  const config=metric(model);
  const names=await ticks(scale,config.format==="percent",config.format==="pp");
  return {isBar,horizontal,scale,config,names};
}

export async function cartesian(figure: HTMLElement, canvas: SVGSVGElement, model:Plot, width:number,
                          pdf:boolean, shared:boolean, peer?: Plot) {
  const o=model.options;
  const head=header(model,shared);
  if (head.childElementCount) figure.prepend(head);
  const measure = measureText(figure);
  const {isBar,horizontal,scale,config,names}=await valueAxis(model,width);
  const result=isBar || horizontal ? await bars(canvas,model,width,scale,names,measure,pdf)
    : await trace(canvas,model,width,scale,names,measure,peer);
  const xLabel=o.xLabel ?? (horizontal ? config.unit : undefined);
  if (xLabel) figure.append(html("div","sp-x-name",xLabel));
  return result;
}
