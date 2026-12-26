import { ReaderPreview, splitDivider } from "./preview";
import { completions, writingCommand, local } from "./writingTools";
import { createEditor } from "./editor";
import { imageInput } from "./imageInput";
import { renderBlock, renderDocument, extractHeadings, warmCode, writingStats, plainStats } from "./render";
import { insertTable } from "./table";
import { disposeCharts, resetCharts, chartSources } from "./charts/bridge";
import { insertChart } from "./charts/insert";
import { insertFormula, formulaPreview } from "./formula";
import { formatting, formatText } from "./format";
import { documentSearch, showSearch, stepSearch } from "./search";
import { EditorView } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { closeSearchPanel, searchPanelOpen } from "@codemirror/search";
import {screenLayout,styleArticle,type PDFLayout} from "./layout";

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
// Missing file buttons are reader-only. PDF keeps the original placeholder
// and reports its Markdown line, so neither source nor layout can be lost.
article.addEventListener("error",event=>{
  const img=event.target;
  if(!(img instanceof HTMLImageElement) || mode==="pdf" || !img.src.startsWith("sunpig-asset://local/") ||
      img.nextElementSibling?.classList.contains("sp-relink"))return;
  const button=document.createElement("button");
  button.type="button";button.textContent="重新定位图片…";button.className="sp-action sp-relink";
  button.addEventListener("click",async e=>{
    e.preventDefault();e.stopPropagation();
    try {
      if(await (await import("./files")).replaceImage(view,img)){
        renderedDoc=null;void drawReader(visibleLine()).catch(failure);
      }
    }catch(error){failure(error);}
  });
  const after=img.closest("a") || img;
  after.after(button);
},true);
let mode: Mode = "live", stamp = 0, refreshFrame = 0, scanTimer = 0, positionFrame = 0;
let lastLine = 1, lastIndex = "", renderedDoc: unknown = null;
let selectionTimer = 0;
let layout: PDFLayout;
let guardBand: ReturnType<typeof import("./print").captureGuard> | undefined;
function prepareCapture(request: number, top: number, bottom: number) {
  return mode === "pdf" && !!guardBand?.(request, top, bottom);
}
let proof:import("./proof").Proof|undefined;
let proofRevision=0,proofTimer=0;
const facing=()=>mode==="split" && !!layout?.facing;
const hints=()=>!!layout?.hints && document.body.classList.contains("paper") &&
  (mode==="live"||mode==="source"||mode==="split");
function stopProof() {
  ++proofRevision;
  clearTimeout(proofTimer);
  proof?.dispose();proof=undefined;
  reader.classList.remove("sp-facing");
}
function scheduleProof(delay=0) {
  const side=facing();
  if(!side && !hints()){ if(proof || proofTimer)stopProof();return; }
  if(proof && !proof.mode(side))stopProof();
  reader.classList.toggle("sp-facing",side);
  if(side && article.hasChildNodes()) {
    disposeCharts(article);article.replaceChildren();renderedDoc=null;preview.reset();anchors=[];
  }
  const rev=++proofRevision;
  proof?.invalidate();
  clearTimeout(proofTimer);
  proofTimer=window.setTimeout(async ()=>{
    if(rev!==proofRevision)return;
    if(view.compositionStarted){scheduleProof(300);return;}
    try {
      const {Proof}=await import("./proof");
      if(rev!==proofRevision)return;
      const line=side && owner==="reader" && proof ? proof.line() : ed.firstLine();
      proof??=new Proof(view,reader,go);
      await proof.update(layout,hints(),side,line);
    }catch(error){ if(rev===proofRevision)failure(error); }
  },delay);
}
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
const preview = new ReaderPreview();
const ed = createEditor(parent, "", changes => {
  send("changes", changes);
  ++stamp;
  if(proof || proofTimer) {
    proof?.invalidate();++proofRevision;clearTimeout(proofTimer);
  }
  clearTimeout(scanTimer);
  scanTimer = window.setTimeout(indexAndRefresh, 300);
}, fragment, [
  imageInput(failure, active => send("imageImport", active)),
  documentSearch, formatting, formulaPreview, completions,
  EditorView.updateListener.of(update => {
    if(update.docChanged) for (const t of update.transactions) preview.track(t);
    if (update.selectionSet || update.docChanged) scheduleSelection();
    if (searchPanelOpen(update.startState) !== searchPanelOpen(update.state)) {
      // Search includes links, hidden delimiters and the contents of widgets.
      queueMicrotask(() => syncLiveMode(false));
    }
  })
]);
const view = ed.view;
splitDivider(document.querySelector("#workspace")!,()=>view.requestMeasure());
window.addEventListener("tableEditing", e => send("tableEditing", (e as CustomEvent).detail));

function syncLiveMode(preserveScroll = true) {
  ed.setLive(mode !== "source" && mode !== "split" && !searchPanelOpen(view.state), preserveScroll);
}

let auxiliaryFocus = false;
function outsideEditor() {
  const selection = document.getSelection();
  return !!document.activeElement?.closest(".sp-search") ||
    mode === "split" && (reader.contains(document.activeElement) ||
      !!selection?.anchorNode && article.contains(selection.anchorNode) && !view.hasFocus);
}
function updateTarget() {
  const outside = outsideEditor();
  if (outside !== auxiliaryFocus) send("auxiliaryFocus", auxiliaryFocus = outside);
}
document.addEventListener("focusin", updateTarget);
document.addEventListener("focusout", () => queueMicrotask(updateTarget));
// WebKit can start opening the native menu before selectionchange runs.
document.addEventListener("contextmenu", event => {
  if (event.isTrusted) send("editorContext", view.contentDOM.contains(event.target as Node));
}, true);

function scheduleSelection() {
  clearTimeout(selectionTimer);
  selectionTimer = window.setTimeout(() => {
    const selection = document.getSelection();
    if (showReader() && selection?.rangeCount && article.contains(selection.anchorNode) &&
        article.contains(selection.focusNode)) {
      // Exclude the two alternative representations of each KaTeX formula.
      const range = selection.getRangeAt(0);
      const root = range.commonAncestorContainer;
      const ignore = "pre,.math-inline,.math-block,.image-placeholder,[data-autolink],.sp-chart,.sp-data-table";
      if (selection.isCollapsed) return send("selectionStats", null);
      if ((root instanceof Element ? root : root.parentElement)?.closest(ignore))
        return send("selectionStats", plainStats(""));
      const fragment = range.cloneContents();
      fragment.querySelectorAll(ignore + ",img").forEach(el => el.replaceWith(" "));
      fragment.querySelectorAll("p,br,td,th,li,h1,h2,h3,h4,h5,h6").forEach(el => el.after(" "));
      send("selectionStats", plainStats(fragment.textContent ?? ""));
      return;
    }
    const ranges = view.state.selection.ranges.filter(range => !range.empty);
    if (mode === "read" || mode === "pdf" || !ranges.length) send("selectionStats", null);
    else {
      const text = ranges.map(r => view.state.sliceDoc(r.from, r.to)).join("\n");
      send("selectionStats", writingStats(text, text.length !== view.state.doc.length));
    }
  }, 100);
}
document.addEventListener("selectionchange", () => {
  if (showReader()) { updateTarget(); scheduleSelection(); }
});
// WebKit receives the effective appearance of the native document window.
const appearance = window.matchMedia("(prefers-color-scheme: dark)");
ed.setDark(appearance.matches);
appearance.addEventListener("change", event => {
  ed.setDark(event.matches);
  if(article.querySelector(".sp-diagram") && (mode==="read"||mode==="split")) {
    renderedDoc=null;preview.reset();void drawReader(visibleLine()).catch(failure);
  }
});

function indexAndRefresh() {
  if (view.compositionStarted) {
    scanTimer = window.setTimeout(indexAndRefresh, 150);
    return;
  }
  const text = view.state.doc.toString();
  const headings = extractHeadings(text);
  send("stats", writingStats(text));
  const index = JSON.stringify(headings);
  if (lastIndex !== index) {
    lastIndex = index;
    send("index", headings);
  }
  if(hints()||facing())scheduleProof(230);
  if (mode === "split" && !facing()) void drawReader(owner==="reader"?lastLine:ed.firstLine()).catch(failure);
}
function measure() {
  if (!showReader() || mode === "pdf" || facing()) return;
  const origin = reader.getBoundingClientRect().top - reader.scrollTop + 28;
  const list:typeof anchors=[];
  // Keep both axes monotone. Endnotes can be defined before their reference,
  // and chart controls can toggle hidden tables with duplicate source lines.
  for (const el of article.querySelectorAll<HTMLElement>(":scope > [data-line],:scope > :is(ol,ul,blockquote) [data-line],:scope > table tr[data-line]")) {
    const line=Number(el.dataset.line);
    if(!line || line<=(list.at(-1)?.line ?? 0) || el.hidden)continue;
    const top=Math.max(0,el.getBoundingClientRect().top-origin);
    if(!list.length || top>list.at(-1)!.top)list.push({line,top});
  }
  anchors=list;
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
let owner:"editor"|"reader"="editor";
function moveReader(line:number) {
  if(facing()){proof?.move(line);return;}
  reader.scrollTop = line <= 1 ? 0 : anchors[previousIndex(line, "line")]?.top ?? 0;
}
function reportPosition() {
  if (positionFrame || mode === "pdf") return;
  positionFrame = requestAnimationFrame(()=>{
    positionFrame = 0;
    const reverse=mode==="split" && owner==="reader";
    const line = reverse ? (facing()?proof?.line():anchors[previousIndex(reader.scrollTop+3,"top")]?.line) ?? 1 : visibleLine();
    if (line !== lastLine) {
      lastLine = line;
      send("position", line);
    }
    if(mode!=="split" || (!anchors.length && !facing()))return;
    if(reverse) {
      if (!view.compositionStarted && line!==ed.firstLine()) ed.goToLine(line);
    } else moveReader(line);
  });
}
for(const target of [reader,view.scrollDOM]) {
  for(const kind of ["wheel","pointerdown","touchstart","keydown","beforeinput"])
    target.addEventListener(kind,()=>owner=target===reader?"reader":"editor",{capture:true,passive:true});
}
view.scrollDOM.addEventListener("scroll",()=>{if(owner==="editor"||mode!=="split")reportPosition();},{passive:true});
reader.addEventListener("scroll",()=>{if(mode==="read"||mode==="split" && owner==="reader")reportPosition()}, {passive:true});
async function drawReader(line:number) {
  if(facing()){scheduleProof();return;}
  const token = ++stamp;
  const doc = view.state.doc;
  if (mode === "pdf" || doc !== renderedDoc) {
    const html = await renderDocument(doc.toString());
    if (token !== stamp) return;
    renderedDoc=null;
    if(mode!=="pdf"){
      const oldTop=anchors[previousIndex(line,"line")]?.top ?? 0;
      const offset=reader.scrollTop-oldTop;
      await preview.apply(article,doc,html);
      if(token!==stamp)return;
      renderedDoc=doc;
      measure();
      if (mode==="split" && owner==="reader") {
        reader.scrollTop=(anchors[previousIndex(line,"line")]?.top ?? 0)+offset;
      }
    } else {
      reader.scrollTop=0;
      preview.reset();
      const pdf=await import("./print");
      if(token!==stamp)return;
      const plan=await pdf.renderPrint(article,doc.toString(),layout,()=>token===stamp,html);
      if(token===stamp && plan) {
        guardBand = pdf.captureGuard(article, plan);
        send("printReady", plan);
      }
      return;
    }
  }
  {
    measure();
    if(mode!=="split"||owner!=="reader")moveReader(line);
    void import("./readerActions").then(actions => {
      if (token === stamp) actions.installReaderActions(article);
    }).catch(failure);
  }
}
function go(line:number) {
  owner="editor";
  if(mode !== "read" && mode !== "pdf") ed.jumpToLine(line);
  if(showReader()) moveReader(line);
  lastLine=line;
  send("position",line);
}
function updateLayout(paper:boolean,options:PDFLayout) {
  if(mode==="pdf")return;
  const line=visibleLine(),wasFacing=facing();
  layout=options;
  document.body.classList.toggle("paper",paper);
  screenLayout(reader,layout);
  styleArticle(article,layout,false);
  view.requestMeasure();
  scheduleProof();
  if(wasFacing && !facing())void drawReader(line).catch(failure);
  if(showReader()&&!facing()) {
    measure();
    moveReader(line);
  }
}
function switchMode(to: Mode, paper: boolean, options: PDFLayout) {
  const line = mode === "pdf" ? lastLine : visibleLine();
  if (positionFrame) cancelAnimationFrame(positionFrame);
  positionFrame = 0;
  if (to === "pdf") lastLine = line;
  ++stamp;
  owner="editor";
  if(mode!==to)stopProof();
  guardBand = undefined;
  mode = to;
  layout = options;
  const root = document.documentElement;
  delete article.dataset.design;
  if (to === "pdf") root.dataset.pdf = layout.style;
  else delete root.dataset.pdf;
  if ((to === "read" || to === "pdf") && searchPanelOpen(view.state)) closeSearchPanel(view);
  document.documentElement.dataset.mode=to;
  screenLayout(reader,layout);
  if(to!=="pdf")styleArticle(article,layout,false);
  window.scrollTo(0,0);
  document.body.classList.toggle("paper",paper);
  syncLiveMode();
  view.requestMeasure();
  if (to === "live" || to === "source" || to === "split") {
    if (!document.activeElement?.closest(".sp-search")) view.focus();
    if (line <= 1) view.scrollDOM.scrollTop = 0;
    else ed.goToLine(line);
  } else view.contentDOM.blur();
  updateTarget();
  scheduleSelection();
  if(!facing())scheduleProof();
  if (showReader()) void drawReader(line).catch(error => {
    if (options.request === layout.request) failure(error);
  });
  else if (article.hasChildNodes()) {
    disposeCharts(article);
    article.replaceChildren();
    preview.reset();
    renderedDoc = null;
    anchors=[];
  }
}
function load(text:string) {
  stopProof();resetCharts();preview.reset();
  ++stamp;
  lastLine=1;
  lastIndex="";
  renderedDoc=null;
  ed.replace(text);
  syncLiveMode();
  scheduleSelection();
  if (mode === "live" || mode === "source" || mode === "split") view.focus();
  clearTimeout(scanTimer);
  indexAndRefresh();
  if (mode==="read"||mode==="pdf") void drawReader(1).catch(failure);
}
function refreshResources() {
  resetCharts();preview.reset();
  ++stamp;
  renderedDoc = null;
  ed.refresh();
  if(!facing())scheduleProof();
  if (mode === "read" || mode === "split") void drawReader(visibleLine()).catch(failure);
}
function command(action:string, path?:string) {
  if (mode === "read" || mode === "pdf" || document.querySelector("dialog:modal")) return;
  switch (action) {
    case "find": case "replace": return showSearch(view, action === "replace");
    case "next": case "previous": return stepSearch(view, action === "previous");
  }
  if (outsideEditor() || view.compositionStarted) return;
  if (action === "undo") { undo(view); return; }
  if (action === "redo") { redo(view); return; }
  if (searchPanelOpen(view.state)) closeSearchPanel(view);
  view.focus();
  if (["fold","footnote","complete","mermaid","fenced"].includes(action)) {
    writingCommand(view,action);
  } else if (action === "chartFreeze") {
    const {doc,selection} = view.state, scope = chartSources();
    void import("./charts/freeze").then(({freeze}) => {
      if (!scope.closed && view.state.doc === doc && view.state.selection.eq(selection)) return freeze(view, scope);
    }).catch(e => { if (!scope.closed) failure(e); });
  } else if (action === "table") insertTable(view);
  else if (action.startsWith("chart.")) {
    const error = insertChart(view, action.slice(6), path);
    if (error) failure(error);
  } else if (action === "formula" || action === "displayFormula") insertFormula(view, action === "displayFormula");
  else formatText(view, action);
}
document.addEventListener("click",e=>{
  const link=(e.target as HTMLElement)?.closest("a[href]");
  if(!link)return;
  const href=link.getAttribute("href")!;
  if (link.hasAttribute("data-local-link")) {
    e.preventDefault();
    void local({action:"open", path:link.getAttribute("data-local-link")}).catch(failure);
    return;
  }
  if (href.startsWith("#")){
    e.preventDefault();
    let id: string;
    try { id=decodeURIComponent(href.slice(1)); } catch { return; }
    if (!id) return;
    const node=article.querySelector<HTMLElement>("#"+CSS.escape(id));
    if(!node)return;
    if(node.matches("h1,h2,h3,h4,h5,h6") && node.dataset.line) go(Number(node.dataset.line));
    else {
      owner="reader";
      node.scrollIntoView({block:"center"});
      node.animate([{background:"color-mix(in srgb, var(--accent) 18%, transparent)"},{background:"transparent"}],{duration:950});
    }
  }
});
window.addEventListener("pagehide", resetCharts);
window.addEventListener("sunpigEditChart", event => {
  if (mode !== "read" && mode !== "split") return;
  const line = Number((event as CustomEvent).detail);
  if (Number.isSafeInteger(line) && line > 0 && line <= view.state.doc.lines) send("editChart", line);
});
async function files(kind:string) {
  const doc=view.state.doc;
  const io=await import("./files");
  const result=kind==="offline"?await io.offline(doc.toString(),layout,()=>doc===view.state.doc):
    await io.manifest(doc.toString());
  if(doc!==view.state.doc)throw Error("文稿已更改，请重试。");
  return result;
}
async function addLinks(entries:{name:string;path:string}[],x?:number,y?:number) {
  const io=await import("./files");
  if(mode==="pdf"||mode==="read"||view.compositionStarted)return;
  io.insertLinks(view,entries,x,y);
}
Object.assign(window,{sunpig:{load,prepareCapture,switchMode,go,command,refreshResources,updateLayout,files,addLinks}});
send("ready");
