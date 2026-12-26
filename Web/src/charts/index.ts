import { parseOptions, type Options, type Sheet } from "./data";
import { resolve, type Result } from "./source";
import { plot, type Plot } from "./model";
import { configFor } from "./formats";
import { axis } from "./scale";
import type { ChartSources } from "./bridge";
import { cartesian, legend } from "./cartesian";
import { parts } from "./parts";
import { html, inspection, svg } from "./marks";
import { prepareTable } from "../prose";
import { researchTable } from "./researchTable";
import { alignScatter } from "./symbols";
import "./style.css";
import "./researchTable.css";

type Panel = {o:Options; sheet:Sheet; model?:Plot};
type Extension = typeof import("./extensions").extension;
const extras = new Set(["heatmap","confusion","histogram","box","paired","timeline"]);
const sector = (p:Panel) => p.o.type==="pie" || p.o.type==="donut";

function drawPanel(container:HTMLElement, p:Panel, width:number, pdf:boolean, shared:boolean, extra?:Extension, peer?:Plot) {
  const {o,model}=p;
  if (!model) {
    if (!extra) throw Error("扩展图形模块未载入。");
    extra(container,o,p.sheet,width,pdf);
  } else {
    const host=html("div","sp-plot");
    const canvas=svg("svg",{role:"img","aria-label":o.title ?? model.series.map(s=>s.name).join("、")});
    host.append(canvas);
    container.append(host);
    const locator=sector(p) ? parts(host,canvas,model,width) : cartesian(container,canvas,model,width,pdf,shared,peer);
    if (!pdf) inspection(host,canvas,model,locator);
  }
  if (o.title) container.prepend(html("div","sp-chart-title",o.title));
  if (o.caption) container.append(html("figcaption","",o.caption));
}

function shareLegend(o:Options, panels:Panel[]) {
  if (!o.panels || o.sharedLegend===false) return false;
  function signature(p:Panel) {
    return JSON.stringify([p.o.type,p.o.interval?.label,p.o.size,p.o.size && p.o.names?.[p.o.size],
      p.model?.series.map(s=>[s.name,s.color,p.o.type==="scatter"?null:s.line])]);
  }
  const first=signature(panels[0]);
  const ok=panels.every(p=>p.model && !sector(p) && signature(p)===first);
  if (o.sharedLegend && !ok) throw Error("共享图例需要相同的图形、系列、顺序及线型。可设置 sharedLegend: false。");
  return ok;
}

// Compare like-for-like measures on a common scale. A range supplied on
// the parent or any one child is an explicit author choice and takes priority.
function alignScales(panels:Panel[]) {
  if (panels.length < 2 || panels.some(p=>!p.model || sector(p))) return;
  const models=panels.map(p=>p.model!);
  const signature=(m:Plot)=>{
    const o=m.options;
    return JSON.stringify([o.type,o.y,o.scale,o.stacked,o.y?.map(k=>{
      const c=configFor(o,k);
      return [c.unit,c.format];
    })]);
  };
  const first=signature(models[0]);
  if (models.every(m=>!m.options.range && signature(m)===first)) {
    const lo=Math.min(...models.map(m=>m.min)), hi=Math.max(...models.map(m=>m.max));
    if (lo < hi) {
      const ticks=axis(lo,hi,5,false,models[0].options.scale==="log").ticks;
      for (const m of models) m.options={...m.options,range:[Math.min(lo,...ticks),Math.max(hi,...ticks)]};
    }
  }
  const x=models[0].options;
  if (models.every(m=>!!m.xs && !m.options.xRange && m.options.x===x.x &&
      m.options.xScale===x.xScale && m.options.xFormat===x.xFormat)) {
    const lo=Math.min(...models.map(m=>Math.min(...m.xs!))),hi=Math.max(...models.map(m=>Math.max(...m.xs!)));
    if (lo<hi) for (const m of models) m.options={...m.options,xRange:[lo,hi]};
  }
}

function draw(figure:HTMLElement, panels:Panel[], o:Options, width:number, pdf:boolean, shared:boolean, extra?:Extension) {
  figure.replaceChildren();
  if (!o.panels) drawPanel(figure,panels[0],width,pdf,false,extra);
  else {
    if (o.title) figure.append(html("div","sp-chart-title",o.title));
    if (shared) {
      const keys=legend(panels[0].model!);
      if (keys.childElementCount) figure.append(keys);
    }
    const grid=html("div","sp-panels");
    const paired=width>=580 && panels.length>1;
    grid.classList.toggle("sp-pair",paired);
    figure.append(grid);
    const trace = (p?:Panel)=>p?.model && ["line","area","scatter"].includes(p.o.type);
    for (const [i,panel] of panels.entries()) {
      const part=html("div","sp-panel");
      grid.append(part);
      const peer = panels[i ^ 1];
      const other = paired && trace(panel) && trace(peer) ? peer.model : undefined;
      drawPanel(part,panel,part.clientWidth,pdf,shared,extra,other);
    }
    // Align adjacent plots below any wrapping titles, units and legends.
    if (paired) {
      const plots = [...grid.children].map(p=>p.querySelector<HTMLElement>(":scope > .sp-plot"));
      const tops = plots.map(p=>p?.getBoundingClientRect().top ?? 0);
      for (const [i,plot] of plots.entries()) {
        if (plot && tops[i ^ 1]>tops[i]) plot.style.marginTop=(tops[i ^ 1]-tops[i])+"px";
      }
    }
    if (o.caption) figure.append(html("figcaption","",o.caption));
  }
}

function problem(el:HTMLElement,error:unknown) {
  const text=error instanceof Error ? error.message : "请检查图表数据。";
  const note = html("div","sp-chart-error",text);
  el.replaceChildren(note);
  if (el.closest("#reader") && !el.closest("[data-mode=pdf]")) {
    const edit = html("button","sp-fix-chart","检查源码");
    edit.type = "button";
    edit.onclick = () => window.dispatchEvent(new CustomEvent("sunpigEditChart",{detail:el.dataset.line}));
    note.append(edit);
  }
}

function paint(figure:HTMLElement, panels:Panel[], o:Options, pdf:boolean, shared:boolean,
               extra?:Extension, changed?:()=>void) {
  let last=-1;
  const resize=()=>{
    const width=figure.clientWidth;
    if (!width) {
      if (pdf) throw Error("无法测量图表宽度。");
      return;
    }
    if (width===last) return;
    last=width;
    // Captions can be numbered and linked after hydration. Resizing only
    // changes the plot geometry. Keep the same label and target elements.
    const captions = [...figure.querySelectorAll("figcaption")];
    try {
      draw(figure,panels,o,width,pdf,shared,extra);
      if (captions.length) figure.querySelectorAll("figcaption").forEach((el,i)=>{
        if (captions[i]) el.replaceWith(captions[i]);
      });
    }
    catch (e) { if (pdf) throw e; problem(figure,e); }
    changed?.();
  };
  resize();
  if (pdf) return;
  let frame=0;
  const observer=new ResizeObserver(()=>{
    if (last!==figure.clientWidth && !frame)
      frame=requestAnimationFrame(()=>{frame=0;resize();});
  });
  observer.observe(figure);
  figure.addEventListener("dispose",()=>{observer.disconnect();cancelAnimationFrame(frame);},{once:true});
}

function printable(figure:HTMLElement, result:Result, panels:Panel[], shared:boolean, extra?:Extension) {
  // Give the existing paginator ordinary figure siblings. A tall grid can
  // break between rows and never through a plot, just like separate figures.
  const parts:HTMLElement[]=[];
  const maxHeight = Number(figure.closest<HTMLElement>("article")?.dataset.graphHeight) || 880;
  const perRow=figure.clientWidth>=580 ? 2 : 1;
  if (panels.length > perRow && panels.length <= perRow * 2) {
    // If both rows fit together keep their single shared key. Taller grids
    // use independent PDF blocks, with context repeated after a page break.
    paint(figure,panels,result.o,true,shared,extra);
    if (figure.offsetHeight <= maxHeight) return;
  }
  for (let i=0; i<panels.length; i+=perRow) {
    const group=panels.slice(i,i+perRow);
    const element=i ? html("figure","sp-chart") : figure;
    if (i) { element.dataset.line=figure.dataset.line; parts.at(-1)!.after(element); }
    parts.push(element);
    const o={...result.o};
    if (o.panels) {
      if (i) delete o.title;
      if (i+perRow<panels.length) delete o.caption;
    }
    try {
      paint(element,group,o,true,shared,extra);
      if (element.offsetHeight>maxHeight) {
        const scale = (maxHeight-3)/element.offsetHeight;
        if (scale < 0.7) throw Error("图表高度超出单页范围，请改为纵向、减少分类或缩短标签。");
        element.style.width = element.clientWidth+"px";
        element.style.zoom = String(scale);
        element.style.marginInline = "auto";
      }
    } catch (e) { problem(element,e); }
  }
}

export async function mount(slots:HTMLTemplateElement[],pdf:boolean,scope:ChartSources,changed?:()=>void) {
  await Promise.all(slots.map(async slot=>{
    if (!slot.isConnected || scope.closed) return;
    const line=slot.dataset.line;
    const figure=html("figure","sp-chart");
    figure.dataset.line=line;
    const live=!!slot.closest("#editor");
    const staticPage=!!slot.closest("[data-static-export]");
    let target:HTMLElement=slot;
    try {
      const spec=parseOptions(slot.dataset.kind ?? "",slot.content.textContent ?? "");
      const result=await resolve(spec,scope);
      if (!slot.isConnected || scope.closed) return;
      const {o,sheet}=result;
      const graph=o.type!=="table" && o.view!=="table";
      const table=!graph || o.view==="both";
      const panels:Panel[]=graph ? result.panels.map(({o,sheet})=>({
        o,sheet,model:extras.has(o.type) ? undefined : plot(o,sheet)
      })) : [];
      if (pdf && slot.closest("[data-pdf=academic]")) {
        for (const panel of panels) if (panel.model) panel.model.academic = true;
      }
      alignScatter(panels.flatMap(p=>p.model && p.o.type==="scatter" ? [p.model] : []));
      alignScales(panels);
      const shared=graph && shareLegend(o,panels);
      const [extra,controls]=await Promise.all([
        panels.some(p=>!p.model) ? import("./extensions").then(m=>m.extension) : undefined,
        !pdf && !live && !staticPage ? import("./controls") : undefined
      ]);
      if (!slot.isConnected || scope.closed) return;
      const options=graph ? {...o,title:undefined,caption:undefined} : o;
      // PDF tables must be direct article children for repeated headers.
      if (controls) {
        const container=html("section","sp-result");
        if (graph) container.append(figure);
        slot.replaceWith(container);
        target=container;
        if (graph) paint(figure,panels,o,false,shared,extra);
        controls.attach(container,result,options,graph?figure:undefined,table,line ?? "1");
      } else {
        const data=table ? researchTable(options,sheet) : undefined;
        if (data) {
          data.dataset.line=line;
          if (live) prepareTable(data);
        }
        slot.replaceWith(...(graph?[figure]:[]),...(data?[data]:[]));
        target=figure;
        if (graph && pdf) printable(figure,result,panels,shared,extra);
        else if(graph && staticPage) paint(figure,panels,o,true,shared,extra);
        else if (graph) paint(figure,panels,o,false,shared,extra,changed);
      }
    } catch (e) {
      if (scope.closed || !target.isConnected) return;
      if (target!==figure) {
        figure.dispatchEvent(new Event("dispose"));
        target.replaceWith(figure);
      }
      problem(figure,e);
    }
  }));
  if (!scope.closed) changed?.();
}
