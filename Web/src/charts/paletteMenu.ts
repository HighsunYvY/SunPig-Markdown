import { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { blockParts, oversizedBlock } from "../blockSource";
import { trackEdit } from "../format";
import { notice } from "../table";
import { applyPalette, defaultPalette, paletteColors, palettes, type Palette } from "./palettes";
import { withPalette } from "./paletteEdit";
import "./paletteMenu.css";

async function commit(view: EditorView, from: number, source: string, prefix: string, palette: Palette) {
  const {doc,selection} = view.state;
  const kind = "FencedCode";
  const original = await blockParts(source,kind,prefix);
  const body = await withPalette(original.body,palette);
  if (body === original.body) return;
  const {insert} = await blockParts(source,kind,prefix,{body,adjacent:false,midLine:false});
  if (!insert || (await blockParts(insert,kind,prefix)).body !== body)
    throw Error("无法保留代码块缩进，请在“编辑代码”中设置 palette。");
  if (oversizedBlock(insert.length,insert.split("\n").length))
    throw Error("加入配色后将超出即时编辑的大小限制，请精简内嵌数据或使用 source。");
  const state = view.state;
  if (!view.dom.isConnected || state.doc !== doc || !state.selection.eq(selection) ||
      state.readOnly || !state.facet(EditorView.editable) || view.compositionStarted ||
      state.sliceDoc(from,from+source.length) !== source || document.querySelector("dialog:modal") ||
      !["live","split"].includes(document.documentElement.dataset.mode ?? ""))
    throw Error("编辑位置已变化，请重新选择图表配色。");
  view.dispatch({changes:{from,to:from+source.length,insert},selection:{anchor:from},
    annotations:isolateHistory.of("full"),userEvent:"input.format"});
}

// Outside the editable DOM, like the object toolbar. Preview changes only
// this figure's CSS variables. The reader and exports still use the document.
export function openPalette(view: EditorView, trigger: HTMLButtonElement, figure: HTMLElement,
    from: number, source: string, prefix: string, closed: () => void) {
  const original = (figure.dataset.palette ?? defaultPalette) as Palette;
  const menu = document.createElement("div");
  menu.className = "sp-glass sp-palette-menu";
  menu.setAttribute("role","menu");
  menu.setAttribute("aria-label","图表配色");
  menu.onmousedown = event => event.preventDefault();
  const events = new AbortController();
  const {signal} = events;
  const bounds = view.scrollDOM.getBoundingClientRect();
  const resized = new ResizeObserver(() => {
    const box = view.scrollDOM.getBoundingClientRect();
    if (box.width !== bounds.width || box.height !== bounds.height) close();
  });
  function close() {
    if (signal.aborted) return;
    events.abort();
    resized.disconnect();
    applyPalette(figure,original);
    trigger.setAttribute("aria-expanded","false");
    menu.remove();
    closed();
  }
  const count = figure.querySelector(".sp-legend-nine, [data-symbol='8']") ? 9 : 8;
  const buttons = palettes.map(({id,name}) => {
    const row = document.createElement("button");
    row.type = "button";
    row.tabIndex = -1;
    row.value = id;
    row.setAttribute("role","menuitemradio");
    row.setAttribute("aria-checked",String(id === original));
    const colors = document.createElement("span");
    colors.className = "sp-palette-samples";
    colors.setAttribute("aria-hidden","true");
    for (const ink of paletteColors(id,count)) {
      const sample = document.createElement("i");
      sample.style.backgroundColor = ink;
      colors.append(sample);
    }
    row.append(name,colors);
    row.onpointerenter = () => row.focus({preventScroll:true});
    row.onfocus = () => applyPalette(figure,id);
    row.onclick = () => {
      if (signal.aborted) return;
      close();
      view.focus();
      void trackEdit(view,commit(view,from,source,prefix,id).catch(error=>{
        notice(view,error instanceof Error ? error.message : "图表配色未保存，请重试。");
      }));
    };
    menu.append(row);
    return row;
  });
  const active = buttons.find(b=>b.value===original)!;
  menu.onpointerleave = () => active.focus({preventScroll:true});
  menu.onkeydown = event => {
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const n = buttons.length;
    const next = event.key === "ArrowDown" ? (i+1)%n : event.key === "ArrowUp" ? (i+n-1)%n :
      event.key === "Home" ? 0 : event.key === "End" ? n-1 : -1;
    if (next >= 0) buttons[next].focus();
    else if (event.key === "Escape" || event.key === "Tab") { close(); view.focus(); }
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  document.addEventListener("pointerdown",event=>{
    if (!menu.contains(event.target as Node) && !trigger.contains(event.target as Node)) close();
  },{capture:true,signal});
  document.addEventListener("focusin",event=>{
    if (!menu.contains(event.target as Node)) close();
  },{signal});
  window.addEventListener("blur",close,{signal});
  window.addEventListener("resize",close,{signal});
  view.scrollDOM.addEventListener("scroll",close,{signal});
  figure.addEventListener("dispose",close,{signal});
  trigger.setAttribute("aria-expanded","true");
  view.dom.append(menu);
  const anchor = trigger.getBoundingClientRect();
  menu.style.maxWidth = Math.max(0,bounds.width-16)+"px";
  const above = anchor.top-bounds.top-16, below = bounds.bottom-anchor.bottom-16;
  const preferAbove = anchor.bottom <= figure.getBoundingClientRect().top;
  // Prefer scrolling a few choices over covering the chart being previewed.
  const up = (preferAbove ? above : below) >= Math.min(120,menu.offsetHeight) ? preferAbove : above > below;
  menu.style.maxHeight = Math.max(0,up ? above : below)+"px";
  menu.style.left = Math.round(Math.max(bounds.left+8, Math.min(bounds.right-8-menu.offsetWidth,
    (anchor.left+anchor.right-menu.offsetWidth)/2)))+"px";
  menu.style.top = Math.round(up ? anchor.top-10-menu.offsetHeight : anchor.bottom+10)+"px";
  resized.observe(view.scrollDOM);
  active.focus({preventScroll:true});
  menu.scrollTop = active.offsetTop - (menu.clientHeight-active.offsetHeight)/2;
  return close;
}
