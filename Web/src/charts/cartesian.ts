import { axis, display, formatter, ticks, type Axis } from "./scale";
import { color, html, label, measureText, pointKey, px, svg, swatch, type Locator } from "./marks";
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
  const o = model.options;
  return configFor(o,model.series[0].key ?? "");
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
  key.append(svg("path", {d:"M1 6H27", stroke: color(series.color ?? i), "stroke-linecap":"round",
    "stroke-width": series.line === "faint" ? 1.25 : 2, "stroke-dasharray":linePattern(model, i),
    opacity: series.line === "faint" ? .34 : 1}));
  if (printSymbol(model,i)) {
    key.append(svg("path", {d:shape((series.color ?? i)%9,14,6,3.3), fill:color(series.color ?? i),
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
    const symbol = o.type==="scatter" ? pointKey(s.color ?? i) : swatch(s.color ?? i,isLine);
    if (isLine) {
      symbol.classList.remove("dashed");
      symbol.classList.add(s.line ?? "solid");
    }
    item.append(isLine && model.academic ? printKey(model,i) : symbol,html("span","",s.name));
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
  const keys = legend(model);
  if (!shared && keys.childElementCount) top.append(keys);
  return top;
}

function labelText(model: Plot) {
  const o = model.options;
  const auto = formatter({...o,format:metric(model).format},model.series);
  return (s: Series, i:number) => {
    const key = s.key!, config = configFor(o,key);
    if (config.unit || config.digits !== undefined || config.format && config.format !== "number")
      return formatCell(o,key,s.raw[i],model.sheet,s.rows?.[i]).replace(/^-/, "−");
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
function horizontalTicks(canvas: SVGSVGElement, items: [number, string][], width: number, y: number,
                         measure: (s: string) => number) {
  const positions = items.map(([p, name]) => {
    const w = measure(name);
    const x = Math.max(w / 2, Math.min(width - w / 2, p));
    return {x, name, left: x - w / 2, right: x + w / 2};
  });
  if (positions.some(t => t.right > width + 1)) throw Error("横轴标签过长，请使用短名称或条形图。");
  let last = -Infinity;
  const end = positions.at(-1);
  for (const item of positions) {
    if (item.left < last + 10 || item !== end && item.right > end!.left - 10) continue;
    canvas.append(label(item.x, y, item.name));
    last = item.right;
  }
}

// Wrap the actual category text inside its own band. Numerical axes can
// skip ticks, but every column of a categorical plot must be identifiable.
function wrap(text: string, room: number, measure: (s: string) => number): string[] {
  if (text.length > 256) throw Error("分类名过长，请用 names 设置简短的显示名称。");
  if (measure(text) <= room) return [text];
  const rows: string[] = [];
  let line = "";
  for (const char of text) {
    if (line && measure(line + char) > room) {
      rows.push(line);
      line = "";
    }
    line += char;
  }
  if (line) rows.push(line);
  if (rows.length > 4 || rows.some(s => measure(s) > room))
    throw Error("分类名过长，请用 names 缩短显示名称或改用条形图。");
  return rows;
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


function bars(canvas: SVGSVGElement, model: Plot, width: number, scale: Axis, names: string[],
              measure: (s:string)=>number, pdf: boolean): Locator {
  const {series, options:o} = model;
  const labels = model.labels.map(name=>rename(o,name));
  const dots = o.type === "interval", horizontal = dots || o.type === "bar";
  const n = labels.length, stacked = !!o.stacked, k = stacked ? 1 : series.length;
  const labelWidth = Math.min(Math.ceil(width*.34),Math.max(...labels.map(measure)));
  const numberWidth = Math.max(...names.map(measure));
  const show = o.values ?? (o.type === "bar" && !stacked);
  const format = show ? labelText(model) : undefined;
  const valueWidth = show ? Math.max(...series.flatMap(s=>
    s.values.map((v,i)=> v == null ? 0 : measure(format!(s,i)))))+3 : 0;
  const minBand = Math.max(18,k*Math.max(5,valueWidth),Math.min(48,labelWidth+5));
  // On the horizontal axis make room for the first and last tick as well
  // as the outside value. Both have independent alignment on negative data.
  const pad = Math.max(numberWidth/2, dots ? 7 : 0);
  const before = Math.max(pad,model.min < 0 && !dots && !stacked ? valueWidth+6 : 0);
  const after = Math.max(pad,model.max >= 0 || dots ? valueWidth+6 : 0);
  const required = horizontal ? labelWidth+before+after+115 : numberWidth+17+n*minBand;
  if (required > width) {
    if (pdf && required > width*1.14) throw Error("标签超出页宽，请减少分类、改用条形图或关闭 values。");
    if (!pdf && required > width*1.2) canvas.parentElement!.style.minWidth = Math.ceil(required/1.2)+"px";
    width=required;
  }
  const groups = labels.map(name=>wrap(name,horizontal?labelWidth:(width-numberWidth-17)/n-4,measure));
  const lines = Math.max(...groups.map(g=>g.length));
  const extra = horizontal ? (o.markers?.filter(m=>m.label).length ?? 0)*16 : 0;
  const top = extra + (horizontal ? 4 : show || o.interval ? 24 : 14);
  const bottom = horizontal ? top+Math.min(704,n*Math.max(lines*15+10,(dots?18:24)+k*18))
    : top+Math.round(Math.max(152,Math.min(254,width*.36)));
  const left = horizontal ? labelWidth+14+before : numberWidth+13;
  const right = width-(horizontal ? after+3 : 4);
  const pitch = (horizontal ? bottom-top : right-left)/n;
  const gap = k===1 ? 0 : Math.min(4,pitch/k*.15);
  const thickness = Math.min(horizontal?23:56,(pitch*.72-(k-1)*gap)/k);
  if (right-left<70 || thickness<1.2 || horizontal && (lines*15>pitch ||
      (show || dots || o.interval) && k>1 && thickness+gap<12))
    throw Error("标签或柱形放不下，请增大窗口、减少分类或关闭 values。");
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
      const ink = color(s.color ?? j);
      if (v == null) {
        const mark = formatCell(o,s.key!,s.raw[i],model.sheet,s.rows?.[i]);
        if (mark) canvas.append(horizontal ? label(left,b+4,mark,"start") : label(b,zero-6,mark));
        return;
      }
      const a = b-thickness/2, end = pos(s.ends?.[i] ?? v), base= stacked ? pos(s.bases![i]) : zero;
      if (!dots && v!==0) {
        if (stacked) {
          const r = horizontal ? {x:Math.min(base,end),y:a,width:Math.abs(end-base),height:thickness}
            : {x:a,y:Math.min(base,end),width:thickness,height:Math.abs(end-base)};
          canvas.append(svg("rect",{...r,fill:ink}));
        } else canvas.append(svg("path",{d:barPath(horizontal?base:a,horizontal?a:base,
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
function envelope(canvas:SVGSVGElement, s:Series, color:string, xs:number[], y:(v:number)=>number, area:boolean) {
  let d = "", single = "";
  const upper:string[] = [], lower:string[] = [];
  const flush = () => {
    if (upper.length>1) d+="M"+upper.join("L")+"L"+lower.reverse().join("L")+"Z";
    else if (upper.length===1 && !area) single+="M"+upper[0]+"L"+lower[0];
    upper.length=lower.length=0;
  };
  s.values.forEach((v,i)=>{
    if (v===undefined) return;
    const bounds = s.intervals?.[i];
    if (v===null || !area && !bounds) return flush();
    const high=area ? s.ends?.[i] ?? v : bounds!.high;
    const low=area ? s.bases?.[i] ?? 0 : bounds!.low;
    upper.push(px(xs[i])+" "+px(y(high)));
    lower.push(px(xs[i])+" "+px(y(low)));
  });
  flush();
  if (d) canvas.append(svg("path",{d, fill:color,opacity:area?(s.ends?.length ? .68 : .22):.15,stroke:"none"}));
  if (single) canvas.append(svg("path",{d:single,stroke:color,"stroke-width":1.5}));
}

function traceTop(o: Options) {
  const stages = o.markers?.filter(m=>m.x!=null && m.label).length ?? 0;
  return (o.values ? 24 : 12) + stages*16;
}

function xScale(model:Plot, width:number) {
  const {xs,options:o}=model;
  return xs && axis(o.xRange?.[0] ?? Math.min(...xs),o.xRange?.[1] ?? Math.max(...xs),
    Math.max(2,Math.floor(width/66)),true,o.xScale==="log");
}

function trace(canvas:SVGSVGElement, model:Plot, width:number, scale:Axis, names:string[],
               measure:(s:string)=>number, peer?: Plot):Locator {
  const {series,labels,xs,options:o} = model;
  const points=o.type==="scatter", area=o.type==="area", n=labels.length;
  // Reserve the same plotting rectangle for adjacent traces. Their x ticks
  // stay aligned even if one has wider value labels or more stage markers.
  const other = peer ? valueAxis(peer,width).names : [];
  const pad=o.size || peer?.sizes ? 15 : 8;
  const left = Math.max(...names.concat(other).map(measure))+5+pad, right=width-pad;
  if (right-left<72) throw Error("绘图区太窄，请增大窗口或换用较短的刻度单位。");
  const xAxis = xScale(model,right-left);
  const phases=phaseLayout(o,xAxis,left,right,measure);
  const peerPhases=peer?.options.phases && phaseLayout(peer.options,xScale(peer,right-left),left,right,measure);
  const top = Math.max(traceTop(o)+(phases?.height ?? 0),
    peer ? traceTop(peer.options)+(peerPhases?.height ?? 0) : 0, pad);
  const bottom = top+Math.round(Math.max(154,Math.min(250,width*.35)));
  const y = (v:number)=>bottom-scale.at(v)*(bottom-top);
  const x = (ratio:number)=>left+ratio*(right-left);
  const positions = labels.map((_,i)=>x(xAxis ? xAxis.at(xs![i]) : n===1 ? .5 : i/(n-1)));
  canvas.setAttribute("viewBox",`0 0 ${width} ${bottom+29}`);
  phases?.draw(canvas,top,bottom);
  guides(canvas,scale,names,y,left,right,false);
  const increasing = positions.every((p,i)=>!i || p>positions[i-1]);
  if (xAxis && (n>12 || points && n>2 || !increasing || o.xScale === "log" || o.xRange || o.xFormat || o.xDigits!==undefined)) {
    const percent=o.xFormat==="percent", pp=o.xFormat==="pp";
    const formatX=(v:number)=>display(v,percent || pp,o.xDigits).replace(/%$/,pp?" pp":"%");
    const xt = o.xDigits===undefined ? ticks(xAxis,percent,pp) : xAxis.ticks.map(formatX);
    if (new Set(xt).size!==xt.length) throw Error("xDigits 会使横轴刻度重复，请增加小数位。");
    const items:[number,string][] = xAxis.ticks.map((v,i)=>[x(xAxis.at(v)),xt[i]]);
    if (!points && increasing && n>1 && !o.xRange) {
      const endpoint=(i:number)=>o.xFormat || o.xDigits!==undefined ? formatX(xs![i]) : labels[i];
      if (items[0][0]>left+1) items.unshift([left,endpoint(0)]);
      if (items.at(-1)![0]<right-1) items.push([right,endpoint(n-1)]);
    }
    horizontalTicks(canvas,items,width,bottom+20,measure);
  } else {
    const step = Math.max(1,Math.ceil(n/40));
    const items:[number,string][] = [];
    const name = (i:number)=>xs?labels[i]:rename(o,labels[i]);
    for(let i=0;i<n-1;i+=step) items.push([positions[i],name(i)]);
    items.push([positions[n-1],name(n-1)]);
    horizontalTicks(canvas,items,width,bottom+20,measure);
  }
  if (area || o.interval && !points && o.interval.style !== "bars")
    series.forEach((s,i)=>envelope(canvas,s,color(s.color ?? i),positions,y,area));
  references(canvas,model,left,right,top,bottom,y,false,xAxis ? v=>x(xAxis.at(v)) : undefined);

  // All points participate. Batch the geometry instead of creating one node
  // per step. Draw raw faint trajectories before the reported means.
  const layers=series.map((s,i)=>({s,i})).sort((a,b)=>Number(b.s.line==="faint")-Number(a.s.line==="faint"));
  const symbols=points && (series.length>1 || !!model.sizes);
  const front: SVGElement[]=[], zeros: SVGElement[]=[];
  const markRadius=(i:number)=>model.sizes ? radius(model.sizes.values[i]!,model.sizes.max.value)
    : n>200 ? 2.2 : 4.2;
  layers.forEach(({s,i:j})=>{
    let d="", dots="", hollow="", previous="", errors="", length=0;
    const addSymbol = printSymbol(model,j);
    const interval = Math.max(1,Math.ceil(n/6));
    const phase = Math.floor(((s.color ?? j)*.382 % 1) * interval);
    let printMarks = "";
    const endRun=()=>{
      if (!points && n>28 && length===1) dots+="M"+previous+"h0";
      length=0;
    };
    s.values.forEach((v,i)=>{
      if (v===undefined) return;
      if (v===null) return endRun();
      const p=px(positions[i]),q=px(y(s.ends?.[i] ?? v));
      previous=p+" "+q;
      if(addSymbol && i % interval === phase) printMarks+=shape((s.color ?? j)%9,p,q,3.3);
      if (!points) d+=(length++?"L":"M")+previous;
      if (symbols) {
        const path=shape(s.color ?? j,p,q,markRadius(i));
        if (model.sizes?.values[i]===0) hollow+=path;
        else dots+=path;
      } else if (points || n<=28) dots+="M"+previous+"h0";
      const bounds=s.intervals?.[i];
      if (bounds && (points || o.interval?.style==="bars"))
        errors+=whisker(y(bounds.low),y(bounds.high),p,Math.min(4,(right-left)/(n*2)),false);
    });
    endRun();
    const stroke=color(s.color ?? j),faint=s.line==="faint";
    const dash = linePattern(model, j);
    if (errors) canvas.append(svg("path",{d:errors,fill:"none",stroke,"stroke-width":1.3,opacity:.85}));
    if (d) canvas.append(svg("path",{d,fill:"none",stroke,"stroke-width":faint?1.15:area?1.6:2.3,
      "stroke-linecap":"round","stroke-linejoin":"round","stroke-dasharray":dash,opacity:faint ? (model.academic ? .34 : .27) : 1}));
    if (printMarks) front.push(svg("path",{d:printMarks, fill:stroke, stroke:"var(--surface)",
      "stroke-width":.6, class:"sp-print-marks"}));
    if (symbols) {
      const attrs={class:"sp-points","data-symbol":s.color ?? j,"stroke-linejoin":"round"};
      if (dots) front.push(svg("path",{...attrs,d:dots,fill:stroke,opacity:.92,
        stroke:"var(--surface)","stroke-width":.65}));
      if (hollow) zeros.push(svg("path",{...attrs,d:hollow,fill:"var(--surface)",stroke,"stroke-width":1.2}));
    } else if (dots) canvas.append(svg("path",{d:dots,fill:"none",stroke,"stroke-linecap":"round",
      "stroke-width":n>200?3.5:6,opacity:points?.8:faint?.35:1}));
  });
  canvas.append(...front,...zeros);
  if (o.values) {
    const format=labelText(model);
    const occupied:[number,number,number][]=[];
    series.forEach((s,j)=>s.values.forEach((v,i)=>{
      if (v==null) return;
      const text=format(s,i), w=measure(text);
      if (w>right-left) throw Error("数值过长，请用 digits 指定显示的小数位数。");
      const cx=Math.min(right-w/2,Math.max(left+w/2,positions[i]));
      const cy=y(s.intervals?.[i]?.high ?? s.ends?.[i] ?? v)-10;
      if (occupied.length>100 || occupied.some(([l,r,b])=>Math.abs(cy-b)<16 && cx+w/2+4>l && cx-w/2<r))
        throw Error("数值标签会重叠，请关闭 values 或减少数据点。");
      occupied.push([cx-w/2,cx+w/2,cy]);
      const mark=label(cx,cy,text,"middle","sp-value");
      mark.style.fill=color(s.color ?? j);
      canvas.append(mark);
    }));
  }
  const locate=nearest(positions,i=>series.flatMap(s=>{
    const v=s.ends?.[i] ?? s.values[i];
    return v==null ? [] : [y(v)];
  }),points);
  return {
    nearby:points ? i=>locate.nearby(i,model.sizes ? markRadius(i)+9 : 9) : undefined,
    pick(x,py) {
      const margin=points?pad:6;
      if (x<left-margin || x>right+margin || py<top-margin || py>bottom+margin) return -1;
      return locate(x,py);
    },
    position:i=>[positions[i],(top+bottom)/2],
    highlight(i) {
      const g=svg("g",{}),cx=positions[i];
      if (!points) g.append(svg("line",{x1:cx,x2:cx,y1:top,y2:bottom,class:"sp-guide"}));
      series.forEach((s,j)=>{
        const v=s.ends?.[i] ?? s.values[i];
        if (v==null) return;
        if (symbols) {
          g.append(svg("circle",{cx,cy:y(v),r:markRadius(i)*1.55+2,fill:"none",
            stroke:color(s.color ?? j),"stroke-width":1.5}));
        } else g.append(svg("circle",{cx,cy:y(v),r:4.3,fill:color(s.color ?? j),
          stroke:"var(--surface)","stroke-width":1.6}));
      });
      return g;
    }
  };
}

function valueAxis(model: Plot, width: number) {
  const {min,max,options:o}=model;
  const isBar=o.type==="bar" || o.type==="column", horizontal=o.type==="bar" || o.type==="interval";
  const [lo,hi]=o.range ?? ((isBar || o.type==="area") && min===max?[0,1]:[min,max]);
  const count=horizontal?Math.max(2,Math.floor(width/110)):5;
  const scale=axis(lo,hi,count,!!o.range,o.scale==="log");
  const config=metric(model);
  const names=ticks(scale,config.format==="percent",config.format==="pp");
  return {isBar,horizontal,scale,config,names};
}

export function cartesian(figure: HTMLElement, canvas: SVGSVGElement, model:Plot, width:number,
                          pdf:boolean, shared = false, peer?: Plot) {
  const o=model.options;
  const head=header(model,shared);
  if (head.childElementCount) figure.prepend(head);
  const measure = measureText(figure);
  const {isBar,horizontal,scale,config,names}=valueAxis(model,width);
  const result=isBar || horizontal ? bars(canvas,model,width,scale,names,measure,pdf)
    : trace(canvas,model,width,scale,names,measure,peer);
  const xLabel=o.xLabel ?? (horizontal ? config.unit : undefined);
  if (xLabel) figure.append(html("div","sp-x-name",xLabel));
  return result;
}
