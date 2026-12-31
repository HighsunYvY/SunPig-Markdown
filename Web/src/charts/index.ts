import { drawChart } from "../printFlow";
import { minimumChartScale } from "../layout";
import { compute } from "../layoutBridge";
import { parseOptions, type Options, type Sheet } from "./data";
import { resolve, type Result } from "./source";
import { plot, type Plot } from "./model";
import { configFor } from "./formats";
import type { ChartSources } from "./bridge";
import { cartesian, legend } from "./cartesian";
import { parts } from "./parts";
import { html, inspection, svg } from "./marks";
import { copyBlockInfo, prepareTable } from "../prose";
import { prepareTableData, researchTable } from "./researchTable";
import { colorScope, defaultPalette } from "./palettes";
import "./style.css";
import "./researchTable.css";

type Panel = {o:Options; sheet:Sheet; model?:Plot; colorCount?:number};
type Extension = typeof import("./extensions").extension;
const extras = new Set(["heatmap","confusion","histogram","box","paired","timeline"]);
const sector = (p:Panel) => p.o.type==="pie" || p.o.type==="donut";

function panelColors(container:HTMLElement, p:Panel) {
  const m = p.model;
  const byRow = !!m && m.series.length===1 && (p.o.type==="bar" || p.o.type==="column");
  const count = !m ? 2 : byRow || sector(p) ? m.labels.length :
    p.colorCount ?? Math.max(...m.series.map(s=>s.color+1));
  colorScope(container,count,byRow);
}

async function drawPanel(container:HTMLElement, p:Panel, width:number, pdf:boolean, shared:boolean, extra?:Extension, peer?:Plot) {
  const {o,model}=p;
  panelColors(container,p);
  if (!model) {
    if (!extra) throw Error("扩展图形模块未载入。");
    await extra(container,o,p.sheet,width,pdf);
  } else {
    const host=html("div","sp-plot");
    const canvas=svg("svg",{role:"img","aria-label":o.title ?? model.series.map(s=>s.name).join("、")});
    host.append(canvas);
    container.append(host);
    const locator=sector(p) ? await parts(host,canvas,model,width) : await cartesian(container,canvas,model,width,pdf,shared,peer);
    if (!pdf) inspection(host,canvas,model,locator);
  }
  if (o.title) container.prepend(html("div","sp-chart-title",o.title));
  if (o.caption) container.append(html("figcaption","",o.caption));
}

async function alignPanels(options:Options,panels:Panel[]) {
  if (panels.length<2) return false;
  type Range = [number,number];
  type Plan = {shared:boolean;range?:Range;xRange?:Range;colors:number[][];scales:number[][]};
  const plan = await compute<Plan>("panels",{shared:options.sharedLegend,panels:panels.map(({model:m,o})=>{
    const scatter = o.type==="scatter";
    const series = m?.series.map(s=>JSON.stringify([s.name,scatter ? null : s.color,scatter ? null : s.line]));
    return {type:o.type,x:o.x,y:o.y,xScale:o.xScale,scale:o.scale,xFormat:o.xFormat,stacked:o.stacked,
      range:!!o.range,xRange:!!o.xRange,min:m?.min,max:m?.max,xs:m?.xs,
      units:o.y?.map(k=>{const c=configFor(o,k);return [c.unit,c.format];}),
      legend:JSON.stringify([o.type,o.interval?.label,o.size,o.size && o.names?.[o.size],scatter?series?.sort():series]),
      identities:scatter ? m?.series.map(s=>JSON.stringify([s.group,s.group && o.y?.length===1 ? null : s.key])) : undefined,
      size:o.size,minimum:m?.sizes?.min.value,maximum:m?.sizes?.max.value};
  })});
  const sizes = panels.map(p=>p.model?.sizes && {...p.model.sizes});
  // A colour shared across scatter panels must be sampled at the same
  // position even when one panel omits a group or prints on another page.
  const scatterCount = Math.max(0,...plan.colors.flat()) + 1;
  for (const [i,a,b] of plan.scales) {
    const target = panels[i].model!.sizes!;
    target.min = sizes[a]!.min;
    target.max = sizes[b]!.max;
  }
  panels.forEach(({model:m},i)=>{
    if (!m) return;
    if (plan.colors[i]?.length) {
      panels[i].colorCount = scatterCount;
      m.series.forEach((s,j)=>s.color=plan.colors[i][j]);
      m.series.sort((a,b)=>a.color-b.color);
    }
    if (plan.range) m.options = {...m.options,range:plan.range};
    if (plan.xRange) m.options = {...m.options,xRange:plan.xRange};
  });
  return plan.shared;
}

async function draw(figure:HTMLElement, panels:Panel[], o:Options, width:number, pdf:boolean, shared:boolean, extra?:Extension) {
  figure.replaceChildren();
  if (!o.panels) await drawPanel(figure,panels[0],width,pdf,false,extra);
  else {
    if (o.title) figure.append(html("div","sp-chart-title",o.title));
    if (shared) {
      panelColors(figure,panels[0]);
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
      await drawPanel(part,panel,part.clientWidth,pdf,shared,extra,other);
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

async function paint(figure:HTMLElement, panels:Panel[], o:Options, pdf:boolean, shared:boolean,
               extra?:Extension, changed?:()=>void) {
  // Apply to every physical figure, including continuation rows on paper.
  figure.dataset.palette = o.palette ?? defaultPalette;
  let last=-1;
  const resize=async ()=>{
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
      const render=(w:number)=>draw(figure,panels,o,w,pdf,shared,extra);
      if (pdf) await drawChart(figure,render);
      else await render(width);
      if (captions.length) figure.querySelectorAll("figcaption").forEach((el,i)=>{
        if (captions[i]) el.replaceWith(captions[i]);
      });
    }
    catch (e) { if (pdf) throw e; problem(figure,e); }
    changed?.();
  };
  await resize();
  if (pdf || !figure.isConnected) return;
  let frame=0, busy=false, disposed=false;
  // A width change may arrive while Swift is computing an axis. Serialize
  // paints so an earlier response cannot append a second SVG or caption.
  const schedule=()=>{
    if (disposed || busy || frame || last===figure.clientWidth || !figure.clientWidth) return;
    frame=requestAnimationFrame(async ()=>{
      frame=0;
      busy=true;
      try { await resize(); } finally { busy=false; schedule(); }
    });
  };
  const observer=new ResizeObserver(schedule);
  observer.observe(figure);
  figure.addEventListener("dispose",()=>{disposed=true;observer.disconnect();cancelAnimationFrame(frame);},{once:true});
}

async function printable(figure:HTMLElement, result:Result, panels:Panel[], shared:boolean, extra?:Extension) {
  // Give the existing paginator ordinary figure siblings. A tall grid can
  // break between rows and never through a plot, just like separate figures.
  const parts:HTMLElement[]=[];
  const maxHeight = Number(figure.closest<HTMLElement>("article")?.dataset.graphHeight) || 880;
  const perRow=figure.clientWidth>=580 ? 2 : 1;
  if (panels.length > perRow && panels.length <= perRow * 2) {
    // If both rows fit together keep their single shared key. Taller grids
    // use independent PDF blocks, with context repeated after a page break.
    await paint(figure,panels,result.o,true,shared,extra);
    if (figure.offsetHeight <= maxHeight) return;
  }
  for (let i=0; i<panels.length; i+=perRow) {
    const group=panels.slice(i,i+perRow);
    const element=i ? html("figure","sp-chart") : figure;
    if (panels.length > perRow) element.dataset.chartPart = "true";
    if (i) { copyBlockInfo(figure, element); parts.at(-1)!.after(element); }
    parts.push(element);
    const o={...result.o};
    if (o.panels) {
      if (i) delete o.title;
      if (i+perRow<panels.length) delete o.caption;
    }
    try {
      await paint(element,group,o,true,shared,extra);
      if (element.offsetHeight>maxHeight) {
        const {zoom}=await compute<{zoom:number}>("frame",{
          width:element.clientWidth,height:element.offsetHeight,available:maxHeight
        });
        element.style.width = element.clientWidth+"px";
        const floor = minimumChartScale(element);
        element.style.zoom = String(Math.max(zoom,Math.min(floor,maxHeight/element.offsetHeight)));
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
    copyBlockInfo(slot, figure);
    const live=!!slot.closest("#editor");
    const staticPage=!!slot.closest("[data-static-export]");
    let target:HTMLElement=slot;
    try {
      const spec=await parseOptions(slot.dataset.kind ?? "",slot.content.textContent ?? "");
      const result=await resolve(spec,scope);
      if (!slot.isConnected || scope.closed) return;
      const {o,sheet}=result;
      const graph=o.type!=="table" && o.view!=="table";
      const table=!graph || o.view==="both";
      const panels:Panel[]=graph ? await Promise.all(result.panels.map(async ({o,sheet})=>({
        o,sheet,model:extras.has(o.type) ? undefined : await plot(o,sheet)
      }))) : [];
      if (slot.closest("[data-pdf=academic]")) {
        for (const panel of panels) if (panel.model) panel.model.academic = true;
      }
      const shared = graph && await alignPanels(o,panels);
      const [extra,controls]=await Promise.all([
        panels.some(p=>!p.model) ? import("./extensions").then(m=>m.extension) : undefined,
        !pdf && !live && !staticPage ? import("./controls") : undefined
      ]);
      if (!slot.isConnected || scope.closed) return;
      const options=graph ? {...o,title:undefined,caption:undefined} : o;
      // PDF tables must be direct article children for repeated headers.
      if (table || controls) await prepareTableData(options,sheet);
      if (!slot.isConnected || scope.closed) return;
      if (controls) {
        const container=html("section","sp-result");
        if (graph) container.append(figure);
        slot.replaceWith(container);
        target=container;
        if (graph) await paint(figure,panels,o,false,shared,extra);
        controls.attach(container,result,options,graph?figure:undefined,table,line ?? "1");
      } else {
        const data=table ? researchTable(options,sheet) : undefined;
        if (data) {
          copyBlockInfo(slot, data);
          if (live) await prepareTable(data);
        }
        slot.replaceWith(...(graph?[figure]:[]),...(data?[data]:[]));
        target=figure;
        if (graph && pdf) await printable(figure,result,panels,shared,extra);
        else if(graph && staticPage) await paint(figure,panels,o,true,shared,extra);
        else if (graph) await paint(figure,panels,o,false,shared,extra,changed);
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
