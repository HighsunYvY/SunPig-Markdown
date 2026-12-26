import type { Plot } from "./model";
import { rename } from "./model";
import { formatCell } from "./formats";
import { shape } from "./symbols";

export function html<K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text?: string) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined) el.textContent = text;
  return el;
}

export function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}

export const color = (s: number) => `var(--series-${s})`;
export const px = (v: number) => Math.round(v * 100) / 100;
export function label(x: number, y: number, text: string, anchor = "middle", cls = "") {
  const el = svg("text", {x: px(x), y: px(y), "text-anchor": anchor, class: cls});
  el.textContent = text;
  return el;
}

export function swatch(i: number, line = false) {
  const mark = html("span", line ? "sp-key line" : "sp-key");
  mark.style.color = color(i);
  if (line && i % 2) mark.classList.add("dashed");
  return mark;
}

export function pointKey(i:number) {
  const key=svg("svg",{class:"sp-point-key",viewBox:"0 0 16 16","aria-hidden":"true"});
  key.append(svg("path",{d:shape(i,8,8,4.5),fill:color(i)}));
  return key;
}

export function measureText(el: Element) {
  // Text metrics only. All visible marks, including the text, are vectors.
  const context = document.createElement("canvas").getContext("2d")!;
  context.font = "12px " + getComputedStyle(el).fontFamily;
  return (text: string) => Math.ceil(context.measureText(text).width * 1.05) + 2;
}

export type Locator = {
  pick: (x: number, y: number) => number;
  position: (i: number) => [number, number];
  highlight?: (i: number) => SVGElement;
  nearby?: (i: number) => number[];
};

export function inspection(host: HTMLElement, canvas: SVGSVGElement, model: Plot, locator: Locator) {
  const {options: o, labels, series} = model;
  const layer = svg("g", {"pointer-events": "none",class:"sp-inspection"});
  const popup = html("div", "sp-chart-tip");
  popup.hidden = true;
  popup.setAttribute("role", "status");
  host.append(popup);
  canvas.append(layer);
  let current = -1, pointer = false;
  const clear = () => { current = -1; popup.hidden = true; layer.replaceChildren(); };
  const xText = (i:number) => {
    const raw=labels[i], source=series.find(s=>s.rows?.[i])?.rows?.[i];
    const text=model.xs && o.x ? formatCell(o,o.x,raw,model.sheet,source) : rename(o,raw);
    return text===raw ? raw : text + " (" + raw + ")";
  };
  function show(i: number, mouse = false) {
    if (i === current && mouse===pointer) return;
    if (i < 0 || i >= labels.length) return clear();
    current = i; pointer=mouse;
    const [vx, vy] = locator.position(i);
    const x = vx * host.clientWidth / canvas.viewBox.baseVal.width;
    const y = vy * host.clientHeight / canvas.viewBox.baseVal.height;
    const round = o.type === "pie" || o.type === "donut";
    const horizontal = o.type === "bar" || o.type === "interval";
    const heading = html("div", "sp-tip-x", o.type==="scatter" ? model.xName : (horizontal ? o.yLabel : o.xLabel) ?? model.xName);
    heading.append(" ",xText(i));
    popup.replaceChildren(heading);
    const details = new Set(o.details);
    if (o.size) details.add(o.size);
    const seen = new Set<string>();
    series.forEach(({name, raw, key, color, intervals, rows}, s) => {
      const source = rows?.[i];
      if (raw[i] === undefined && !source &&
          !(o.type==="line" && o.order!=="input" && series.some(a=>a.group===series[s].group && a.rows?.[i]))) return;
      const row = html("div", "sp-tip-line");
      const value = raw[i];
      const formatted = key ? formatCell(o,key,value,model.sheet,source) : value;
      const text = value === undefined ? "未记录" : value === null ? (formatted === "N/A" ? "N/A (null)" : "—") : value === "N/A" ? "N/A" :
        formatted && formatted !== value ? formatted + "  (" + value + ")" : value;
      row.append(o.type==="scatter" ? pointKey(color ?? s) : swatch(round ? i : color ?? s),
        html("span", "", name), html("b", "", text));
      popup.append(row);
      const bounds = intervals?.[i];
      if (bounds && o.interval) {
        const low = formatCell(o,o.interval.low,bounds.labelLow,model.sheet,source);
        const high = formatCell(o,o.interval.high,bounds.labelHigh,model.sheet,source);
        const original = bounds.labelLow + ", " + bounds.labelHigh;
        const display = low + ", " + high;
        popup.append(html("div","sp-tip-more",(o.interval.label ?? "") + " [" + display + "]" +
          (display !== original ? " ([" + original + "])" : "")));
      }
      if (source && model.sheet) for (const k of details) {
        const raw = source[model.sheet.keys.indexOf(k)];
        const shown = formatCell(o,k,raw,model.sheet,source);
        const text = rename(o,k) + "  " + (raw === undefined ? "未记录" : shown) +
          (raw != null && raw !== shown ? " (" + raw + ")" : "");
        if (!seen.has(text)) popup.append(html("div","sp-tip-more",text));
        seen.add(text);
      }
    });
    // No jitter: retain the exact coordinates, and expose nearby observations
    // which share pixels. Keyboard navigation visits every complete source row.
    const close=mouse ? locator.nearby?.(i) ?? [] : [];
    for (const j of close.slice(0,2)) {
      const another=html("div","sp-nearby");
      another.append(html("div","sp-tip-x",model.xName+" "+xText(j)));
      series.forEach((s,k)=>{
        if (s.values[j]==null) return;
        const line=html("div","sp-tip-line");
        const shown=formatCell(o,s.key!,s.raw[j],model.sheet,s.rows?.[j]);
        line.append(pointKey(s.color ?? k),html("span","",s.name),
          html("b","",shown+(shown===s.raw[j]?"":" ("+s.raw[j]+")")));
        another.append(line);
        const b=s.intervals?.[j];
        if (b && o.interval) {
          const low=formatCell(o,o.interval.low,b.labelLow,model.sheet,s.rows?.[j]);
          const high=formatCell(o,o.interval.high,b.labelHigh,model.sheet,s.rows?.[j]);
          another.append(html("div","sp-tip-more",(o.interval.label ?? "")+" ["+low+", "+high+"]"));
        }
      });
      if (o.size && model.sizes) another.append(html("div","sp-tip-more",rename(o,o.size)+"  "+model.sizes.values[j]));
      popup.append(another);
    }
    if (close.length>2) popup.append(html("div","sp-tip-more","还有重叠的点，可聚焦图形后按左右键逐条查看。"));
    layer.replaceChildren();
    if (locator.highlight) layer.append(locator.highlight(i));
    popup.hidden = false;
    const left = x + 14 + popup.offsetWidth <= host.clientWidth ? x + 14 : x - 14 - popup.offsetWidth;
    popup.style.left = Math.max(0, left) + "px";
    popup.style.top = Math.max(0, Math.min(host.clientHeight - popup.offsetHeight, y - popup.offsetHeight / 2)) + "px";
  }
  canvas.addEventListener("pointermove", e => {
    const box = canvas.getBoundingClientRect();
    const x = (e.clientX - box.left) * canvas.viewBox.baseVal.width / box.width;
    const y = (e.clientY - box.top) * canvas.viewBox.baseVal.height / box.height;
    show(locator.pick(x, y),true);
  });
  canvas.addEventListener("pointerleave", clear);
  if (!host.closest("#editor")) {
    host.tabIndex = 0;
    host.setAttribute("role", "group");
    host.setAttribute("aria-label", o.title ?? series.map(s => s.name).join("、"));
    host.setAttribute("aria-description", "按左右方向键查看原始数据，按 Esc 隐藏。");
    host.onblur = clear;
    host.onkeydown = event => {
      if (event.key === "Escape") return clear();
      if (event.key === "ArrowRight") show(Math.min(labels.length - 1, current + 1));
      else if (event.key === "ArrowLeft") show(Math.max(0, current - 1));
      else if (event.key === "Home") show(0);
      else if (event.key === "End") show(labels.length - 1);
      else return;
      event.preventDefault();
    };
  }
}
