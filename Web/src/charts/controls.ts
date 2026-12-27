import { html, svg } from "./marks";
import type { Result } from "./source";
import type { Options } from "./data";
import { researchTable, tsv } from "./researchTable";
import { prepareTable } from "../prose";
import "./controls.css";

const icons={
  table:"M3 4h14v12H3z M3 8h14 M3 12h14 M8 8v8",
  graph:"M3 3v14h14 M6 12l3-4 3 2 5-6",
  copy:"M7 7h10v10H7z M4 13H3V3h10v1",
  raw:"M6 5l-4 5 4 5 M14 5l4 5-4 5 M12 3L8 17",
  png:"M3 3h14v14H3z M3 15l5-5 3 3 2-2 4 4 M12 7h.5",
  edit:"M4 12l9-9 4 4-9 9-5 1z M11 5l4 4",
  ok:"M3 10l4 4L17 4"
};
type Symbol = keyof typeof icons;
function icon(button:HTMLButtonElement,name:Symbol,title:string) {
  const image=svg("svg",{width:16,height:16,viewBox:"0 0 20 20","aria-hidden":"true"});
  image.append(svg("path",{d:icons[name],fill:"none",stroke:"currentColor","stroke-width":1.55,
    "stroke-linecap":"round","stroke-linejoin":"round"}));
  button.replaceChildren(image);
  button.title=title;
  button.setAttribute("aria-label",title);
}

type ChartBridge = {postMessage:(msg:{kind:string;data:string})=>Promise<boolean>};
async function send(kind:"tsv"|"png",data:string) {
  const bridge=(window as typeof window & {webkit?:{messageHandlers?:{chartBridge?:ChartBridge}}})
    .webkit?.messageHandlers?.chartBridge;
  if (!bridge || !await bridge.postMessage({kind,data})) throw Error("本机剪贴板暂不可用。");
}

export function attach(section:HTMLElement, result:Result, options:Options, figure:HTMLElement|undefined,
                       initialTable:boolean, line:string) {
  section.dataset.line=line;
  const bar=html("div","sp-plot-tools");
  bar.setAttribute("role","group");
  bar.setAttribute("aria-label","图表操作");
  const status=html("span","sp-plot-status");
  status.setAttribute("role","status");
  section.prepend(bar,status);
  const {sheet}=result;
  let page=0, timer=0;
  const size=100;
  const holder=html("div","sp-rows");
  function renderTable() {
    const multi=sheet.rows.length>size;
    const table=researchTable(options,sheet,multi ? {start:page*size,size} : undefined);
    table.dataset.line=section.dataset.line;
    const previous = holder.querySelector("caption");
    if (previous && table.caption) table.caption.replaceWith(previous);
    void prepareTable(table).catch(error=>{ if (table.isConnected) status.textContent=String(error); });
    holder.replaceChildren(table);
    if (multi) {
      const pager=html("div","sp-pages");
      const pageButton=(text:string,step:number,disabled:boolean)=>{
        const b=html("button","",text);
        b.type="button";
        b.disabled=disabled;
        b.onclick=()=>{
          page+=step;
          renderTable();
          holder.scrollIntoView({block:"start"});
          holder.querySelector<HTMLButtonElement>(step>0?".sp-pages button:last-child":".sp-pages button")?.focus({preventScroll:true});
        };
        return b;
      };
      const end=Math.min((page+1)*size,sheet.rows.length);
      pager.append(pageButton("上一页",-1,!page),html("span","",`${page*size+1}–${end} / ${sheet.rows.length}`),
        pageButton("下一页",1,end===sheet.rows.length));
      holder.prepend(pager);
    }
    if (!holder.isConnected) section.append(holder);
  }
  if (initialTable) renderTable();

  function action(name:Symbol,title:string,run:(b:HTMLButtonElement)=>Promise<void>|void) {
    const b=html("button","sp-tool");
    b.type="button";
    icon(b,name,title);
    b.onclick=async e=>{
      e.preventDefault(); e.stopPropagation();
      if (b.getAttribute("aria-busy")==="true") return;
      clearTimeout(timer);
      status.textContent="";
      b.setAttribute("aria-busy","true");
      try {
        // Switching the inline view is synchronous. Do not leave a busy
        // button behind until the next microtask when no copy is pending.
        const pending=run(b);
        if (pending) await pending;
        if (name==="copy" || name==="raw" || name==="png") {
          icon(b,"ok","已复制");
          setTimeout(()=>icon(b,name,title),1200);
        }
      } catch(e) {
        status.textContent=e instanceof Error ? e.message : String(e);
        timer=window.setTimeout(()=>status.textContent="",4500);
      } finally { b.removeAttribute("aria-busy"); }
    };
    bar.append(b);
    return b;
  }

  let showData=false;
  let copyGraphic:HTMLButtonElement|undefined;
  if (figure) action("table","查看数据",b=>{
    if (!showData && !holder.isConnected) renderTable();
    showData=!showData;
    figure.hidden=showData;
    holder.hidden=!showData && !initialTable;
    if (copyGraphic) copyGraphic.disabled=showData;
    b.setAttribute("aria-pressed",String(showData));
    icon(b,showData?"graph":"table",showData?"返回图形":"查看数据");
  }).setAttribute("aria-pressed","false");
  action("copy","复制表格到 WPS",async()=>send("tsv",await tsv(options,sheet,false)));
  action("raw","复制原始数据（TSV）",async()=>send("tsv",await tsv(options,sheet,true)));
  if (figure) copyGraphic=action("png","复制图形",async()=>{
    const {picture}=await import("./picture");
    const data=await picture(figure);
    if (figure.isConnected && !figure.hidden) await send("png",data);
  });
  action("edit","编辑源码",()=>{window.dispatchEvent(new CustomEvent("sunpigEditChart",{detail:section.dataset.line}));});
}
