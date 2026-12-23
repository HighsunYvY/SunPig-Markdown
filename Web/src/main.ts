import { createEditor } from "./editor";
import { renderBlock, renderDocument, extractHeadings, warmCode } from "./render";
import { undo, redo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { pages } from "./pagination";

type Mode = "live" | "source" | "split" | "read" | "pdf";
type Bridge = {postMessage: (body: unknown) => void};
const bridge = (window as any).webkit?.messageHandlers?.documentBridge as Bridge | undefined;
const send = (kind: string, payload?: unknown) => bridge?.postMessage({kind, payload: payload ?? null});
const failure = (e: unknown) => send("failure", String(e));
window.addEventListener("error", ev => { if (ev.message) failure(ev.message); });
window.addEventListener("unhandledrejection", ev => failure(ev.reason));
const parent = document.getElementById("editor")!;
const reader = document.getElementById("reader")!;
const article = reader.querySelector("article")!;
let mode: Mode = "live", stamp = 0, refreshFrame = 0, scanTimer = 0, positionFrame = 0;
let lastLine = 1, lastIndex = "", renderedDoc: unknown = null;
let anchors: {line:number; top:number}[] = [];
const showReader = () => mode === "read" || mode === "split" || mode === "pdf";

function fragment(source: string) {
  if (/^(?:\x60{3,}|~{3,})/.test(source)) {
    warmCode(source).then(changed => {
      if (changed && !refreshFrame) refreshFrame = requestAnimationFrame(() => {
        refreshFrame = 0;
        ed.refresh();
      });
    });
  }
  return renderBlock(source);
}
const ed = createEditor(parent, "", changes => {
  send("changes", changes);
  ++stamp;
  clearTimeout(scanTimer);
  scanTimer = window.setTimeout(indexAndRefresh, 300);
}, fragment);
const view = ed.view;
// WebKit receives the effective appearance of the native document window.
const appearance = window.matchMedia("(prefers-color-scheme: dark)");
ed.setDark(appearance.matches);
appearance.addEventListener("change", event => ed.setDark(event.matches));

function indexAndRefresh() {
  if (view.compositionStarted) {
    scanTimer = window.setTimeout(indexAndRefresh, 150);
    return;
  }
  const headings = extractHeadings(view.state.doc.toString());
  const index = JSON.stringify(headings);
  if (lastIndex !== index) {
    lastIndex = index;
    send("index", headings);
  }
  if (mode === "split") void drawReader(ed.firstLine()).catch(failure);
}
function measure() {
  if (!showReader()) return;
  const origin = reader.getBoundingClientRect().top - reader.scrollTop + 28;
  anchors = Array.from(article.querySelectorAll<HTMLElement>("[data-line]"), item => ({
    line: Number(item.dataset.line), top: Math.max(0, item.getBoundingClientRect().top - origin)
  })).sort((a,b)=>a.line-b.line);
}
new ResizeObserver(measure).observe(article);
function previousIndex(value: number, key: "line" | "top") {
  let lo = 0, hi = anchors.length;
  while (lo + 1 < hi) {
    const i = (lo + hi) >> 1;
    if (anchors[i][key] <= value) lo = i;
    else hi = i;
  }
  return lo;
}
function visibleLine() {
  if (mode === "read" || mode === "pdf") return anchors[previousIndex(reader.scrollTop + 3, "top")]?.line ?? 1;
  return ed.firstLine();
}
function moveReader(line:number) {
  reader.scrollTop = line === 1 ? 0 : anchors[previousIndex(line, "line")]?.top ?? 0;
}
function reportPosition() {
  if (positionFrame || mode === "pdf") return;
  positionFrame = requestAnimationFrame(()=>{
    positionFrame = 0;
    const line = visibleLine();
    if (line !== lastLine) {
      lastLine = line;
      send("position", line);
    }
    if (mode === "split") moveReader(line);
  });
}
view.scrollDOM.addEventListener("scroll", reportPosition, {passive:true});
reader.addEventListener("scroll", ()=>{if(mode==="read")reportPosition()}, {passive:true});
const nextFrame = () => new Promise<void>(done => requestAnimationFrame(()=>done()));
async function drawReader(line:number) {
  const token = ++stamp;
  const doc = view.state.doc;
  if (doc !== renderedDoc) {
    const html = await renderDocument(doc.toString());
    if (token !== stamp) return;
    article.innerHTML = html;
    renderedDoc = doc;
    if (mode === "live") ed.refresh();
  }
  measure();
  moveReader(line);
  if (mode === "pdf") {
    await Promise.all([...article.querySelectorAll("img")].map(img=>img.decode().catch(()=>null)));
    await document.fonts.ready;
    await nextFrame();
    if (token === stamp) send("printReady",pages(article));
  }
}
function go(line:number) {
  if(mode !== "read" && mode !== "pdf") ed.goToLine(line);
  if(showReader()) moveReader(line);
  lastLine=line;
  send("position",line);
}
function switchMode(to:Mode, paper:boolean) {
  const line = mode==="pdf" ? lastLine : visibleLine();
  ++stamp;
  mode = to;
  document.documentElement.dataset.mode=to;
  window.scrollTo(0,0);
  document.body.classList.toggle("paper",paper);
  ed.setLive(to !== "source" && to !== "split");
  view.requestMeasure();
  if (to === "live" || to === "source" || to === "split") {
    view.focus();
    if (line <= 1) view.scrollDOM.scrollTop = 0;
    else ed.goToLine(line);
  } else view.contentDOM.blur();
  if (showReader()) void drawReader(line).catch(failure);
  else if(renderedDoc) {
    article.replaceChildren();
    renderedDoc = null;
    anchors=[];
  }
}
function load(text:string) {
  ++stamp;
  lastLine=1;
  renderedDoc=null;
  ed.replace(text);
  if (mode === "live" || mode === "source" || mode === "split") view.focus();
  clearTimeout(scanTimer);
  indexAndRefresh();
  if (mode==="read"||mode==="pdf") void drawReader(1).catch(failure);
}
function command(action:string) {
  if (mode === "read" || mode === "pdf") return;
  if(action==="find") openSearchPanel(view);
  else if (action==="undo") undo(view);
  else if (action==="redo") redo(view);
}
document.addEventListener("click",e=>{
  const link=(e.target as HTMLElement)?.closest("a[href]");
  if(!link)return;
  const href=link.getAttribute("href")!;
  if (href.startsWith("#")){
    e.preventDefault();
    let id: string;
    try { id=decodeURIComponent(href.slice(1)); } catch { return; }
    if (!id) return;
    const node=article.querySelector<HTMLElement>("#"+CSS.escape(id));
    if(node?.dataset.line) go(Number(node.dataset.line));
  }
});
Object.assign(window,{sunpig:{load,switchMode,go,command}});
send("ready");
