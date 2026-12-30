import { compute, resetLayout } from "./layoutBridge";
import { PreviewEdit } from "./previewEdit";
import { preceding, ReaderPreview, splitDivider } from "./preview";
import { completions, installFolds, writingCommand, local } from "./writingTools";
import { createEditor } from "./editor";
import { imageInput } from "./imageInput";
import type { Attachment } from "./attachments";
import { renderBlock, renderDocument, layoutBlocks, installGrammar, writingStats, plainStats } from "./render";
import { insertTable } from "./table";
import { disposeCharts, resetCharts, chartSources } from "./charts/bridge";
import { formulaPreview } from "./formula";
import { formatting, formatText, layoutCommand, writeSelection, trackEdit, waitForEdits } from "./format";
import { documentSearch, showSearch, stepSearch } from "./search";
import { EditorView } from "@codemirror/view";
import { EditorState } from "@codemirror/state";
import { undo, redo } from "@codemirror/commands";
import { closeSearchPanel, searchPanelOpen } from "@codemirror/search";
import { screenLayout, styleArticle, type PDFLayout } from "./layout";
import "./pdf.css";

export type Mode = "live" | "source" | "split" | "read" | "pdf";
type Bridge = {postMessage: (body: unknown) => void};
const bridge = (window as any).webkit?.messageHandlers?.documentBridge as Bridge | undefined;
const send = (kind: string, payload?: unknown) => bridge?.postMessage({kind, payload: payload ?? null});
const failure = (e: unknown) => send("failure", String(e));
window.addEventListener("error", ev => {
  // WebKit defers pending resize notifications to the next frame. It emits a
  // window event without an exception. Real script and export errors still
  // reach the document, and the browser keeps the diagnostic in its console.
  if (!ev.error && document.documentElement.dataset.mode === "pdf" &&
      ev.message === "ResizeObserver loop completed with undelivered notifications.") return;
  if (ev.message) failure(ev.message);
});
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
let mode: Mode = "live", stamp = 0, scanTimer = 0, positionFrame = 0;
let lastLine = 1, lastIndex = "";
let renderedDoc: EditorView["state"]["doc"] | null = null;
let selectionTimer = 0;
let layout: PDFLayout;
let guardBand: ReturnType<typeof import("./print").captureGuard> | undefined;
function prepareCapture(request: number, top: number, bottom: number) {
  return mode === "pdf" && !!guardBand?.(request, top, bottom);
}
let proof:import("./proof").Proof|undefined;
let proofRevision=0,proofTimer=0;
const preview = new ReaderPreview();
let anchors: {line: number; top: number}[] = [];
let owner: "editor" | "reader" = "editor";
let previewZoom = 1;
let zoomTop: number | undefined;
let flowPinch: { id: number; x: number; y: number } | undefined;
const interactiveReader = () => mode === "read" || mode === "split";
const showReader = () => interactiveReader() || mode === "pdf";
const showEditor = () => mode !== "read" && mode !== "pdf";
const readerLeads = () => mode === "split" && owner === "reader";
const facing = () => mode === "split" && !!layout?.facing;
const hints = () => !!layout?.hints && showEditor() && document.body.classList.contains("paper");

function clearArticle() {
  if (!article.hasChildNodes()) return;
  disposeCharts(article);
  article.replaceChildren();
  preview.reset();
  renderedDoc = null;
  anchors = [];
}
function stopProof() {
  ++proofRevision;
  clearTimeout(proofTimer);
  proofTimer = 0;
  proof?.dispose();
  proof = undefined;
  reader.classList.remove("sp-facing");
}
// Cancel the pending timer/import as well as any measurement in progress.
function invalidateProof() {
  proof?.invalidate();
  clearTimeout(proofTimer);
  return ++proofRevision;
}
function scheduleProof(delay = 0) {
  const side = facing();
  if (!side && !hints()) {
    if (proof || proofTimer) stopProof();
    return;
  }
  if (proof && !proof.mode(side)) stopProof();
  reader.classList.toggle("sp-facing", side);
  if (side) clearArticle();
  const rev = invalidateProof();
  proofTimer = window.setTimeout(async () => {
    if (rev !== proofRevision) return;
    if (view.compositionStarted) return scheduleProof(300);
    try {
      const {Proof} = await import("./proof");
      if (rev !== proofRevision) return;
      proof ??= new Proof(view, reader);
      if (side) proof.setZoom(previewZoom);
      await proof.update(layout, hints(), side, visibleLine);
    } catch (error) {
      if (rev === proofRevision) failure(error);
    }
  }, delay);
}

await installGrammar();
const ed = createEditor(parent, "", changes => {
  if (!editing.changing) {
    editing.finish();
    owner="editor";
  }
  zoomTop=undefined;
  send("changes", changes);
  ++stamp;
  if (proof || proofTimer) invalidateProof();
  clearTimeout(scanTimer);
  // Keep typing bursts together. A visible preview gets the shorter delay.
  scanTimer = window.setTimeout(indexAndRefresh, mode === "split" ? 80 : 300);
}, renderBlock, [
  imageInput(failure, active => send("imageImport", active)),
  documentSearch, formatting, formulaPreview, completions,
  EditorState.transactionFilter.of(tr => tr.docChanged ? editing.includePending(tr) : tr),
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
const editing = new PreviewEdit(view, reader,
  () => mode === "split" && (facing() ? !!proof?.current : renderedDoc === view.state.doc),
  go, active => {
    if (active) owner = "reader";
    send("previewEditing", active);
    if (!active) queueMicrotask(updateTarget);
  }, failure);
splitDivider(document.querySelector("#workspace")!,fraction=>{
  send("splitFraction", fraction);
  if(mode!=="split")return;
  zoomTop=undefined;
  view.requestMeasure();
  reportPosition();
});
window.addEventListener("blockEditing", e => send("blockEditing", (e as CustomEvent).detail));

function syncLiveMode(preserveScroll = true) {
  ed.setLive(mode !== "source" && !searchPanelOpen(view.state), preserveScroll);
}

let auxiliaryFocus = false;
function outsideEditor() {
  if (editing.active) return true;
  const selection = document.getSelection();
  return !!document.activeElement?.closest(".sp-search") ||
    mode === "split" && (reader.contains(document.activeElement) ||
      !!selection?.anchorNode && reader.contains(selection.anchorNode) && !view.hasFocus);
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
  const doc = view.state.doc;
  const report = async (value:ReturnType<typeof plainStats> | null) => {
    const counts = await value;
    if (ticket === selectionTimer && doc === view.state.doc) send("selectionStats",counts);
  };
  const ticket = selectionTimer = window.setTimeout(() => {
    const selection = document.getSelection();
    if (showReader() && selection?.rangeCount && reader.contains(selection.anchorNode) &&
        reader.contains(selection.focusNode)) {
      // Exclude the two alternative representations of each KaTeX formula.
      const range = selection.getRangeAt(0);
      const root = range.commonAncestorContainer;
      const ignore = "pre,.math-inline,.math-block,.image-placeholder,[data-autolink],.sp-chart,.sp-data-table";
      if (selection.isCollapsed) return report(null);
      if ((root instanceof Element ? root : root.parentElement)?.closest(ignore))
        return report(plainStats(""));
      const fragment = range.cloneContents();
      fragment.querySelectorAll(ignore + ",img").forEach(el => el.replaceWith(" "));
      fragment.querySelectorAll("p,br,td,th,li,h1,h2,h3,h4,h5,h6").forEach(el => el.after(" "));
      report(plainStats(fragment.textContent ?? ""));
      return;
    }
    const ranges = view.state.selection.ranges.filter(range => !range.empty);
    if (!showEditor() || !ranges.length) report(null);
    else {
      const text = ranges.map(r => view.state.sliceDoc(r.from, r.to)).join("\n");
      report(writingStats(text, text.length !== view.state.doc.length));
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
  if (interactiveReader() && article.querySelector(".sp-diagram")) {
    renderedDoc=null;preview.reset();void drawReader(visibleLine()).catch(failure);
  }
});

async function indexAndRefresh() {
  if (view.compositionStarted) {
    scanTimer = window.setTimeout(indexAndRefresh, 150);
    return;
  }
  const doc = view.state.doc;
  const {headings,stats} = await layoutBlocks(doc.toString());
  if (doc !== view.state.doc || view.compositionStarted) return;
  installFolds(view,headings);
  send("stats", stats);
  const index = JSON.stringify(headings);
  if (lastIndex !== index) {
    lastIndex = index;
    send("index", headings);
  }
  if(hints()||facing())scheduleProof(facing() ? 60 : 230);
  if (mode === "split" && !facing()) void drawReader(visibleLine()).catch(failure);
}
let measurement = 0;
function measure(restore?: () => void) {
  if (!interactiveReader() || facing()) return;
  const id = ++measurement, token = stamp;
  const origin = article.getBoundingClientRect().top;
  const scale = reader.getBoundingClientRect().width / reader.offsetWidth || 1;
  const points: typeof anchors = [];
  for (const el of article.querySelectorAll<HTMLElement>(":scope > [data-line],:scope > :is(ol,ul,blockquote) [data-line],:scope > table tr[data-line]")) {
    const line = Number(el.dataset.line);
    if (line && !el.hidden) points.push({line, top:(el.getBoundingClientRect().top-origin)/scale});
  }
  const top = reader.scrollTop;
  void compute<typeof anchors>("reading", points).then(list => {
    if (token !== stamp || id !== measurement || facing() || !showReader()) return;
    anchors = list;
    if (reader.scrollTop === top) restore?.();
  }).catch(failure);
}
// Keep one visible block stationary as the macOS sidebar changes the viewport.
// Rebuild the full line map just once after the slide.
let sidebarUntil = 0;
let readerPin: { block: HTMLElement; top: number; line: number } | undefined;
function setSidebar(visible: boolean, duration: number) {
  const body = document.body;
  if (body.classList.contains("sp-sidebar") === visible) return;
  sidebarUntil = performance.now() + duration;
  if (!readerPin && (mode === "read" || readerLeads()) && !facing() &&
      zoomTop === undefined && reader.scrollTop > 0) {
    const point = topAnchor();
    const block = point && article.querySelector<HTMLElement>(`[data-line="${point.line}"]`);
    if (block) {
      const pin = readerPin = {block, top: block.getBoundingClientRect().top, line: point.line};
      if (duration > 0) scheduleReaderMeasure();
      else {
        // With Reduce Motion the first animation frame can precede the native
        // resize. Let ResizeObserver restore the position and schedule measurement.
        // Release the pin even if a fixed-width article never changes size.
        window.setTimeout(() => {
          if (readerPin === pin) scheduleReaderMeasure();
        }, 250);
      }
    }
  }
  body.style.setProperty("--sp-sidebar-time", duration + "ms");
  body.classList.toggle("sp-sidebar", visible);
}

const readerSize = new ResizeObserver(() => {
  if (readerPin?.block.isConnected) {
    const delta = readerPin.block.getBoundingClientRect().top - readerPin.top;
    if (Math.abs(delta) >= 0.5) reader.scrollTop += delta;
  }
  scheduleReaderMeasure();
});

// CodeMirror may apply pending widget heights while reading the first line.
// Measure after WebKit finishes delivering the current resize notifications.
let readerFrame=0;
function scheduleReaderMeasure() {
  if (readerFrame || facing()) return;
  readerFrame=requestAnimationFrame(function afterResize(now) {
    if (now < sidebarUntil) {
      readerFrame = requestAnimationFrame(afterResize);
      return;
    }
    readerFrame=0;
    if (!readerPin && mode === "split" && !facing() && zoomTop === undefined) reflowReader(ed.firstLine());
    else measure();
    readerPin = undefined;
  });
}
function zoomPreview(factor: number, [x, y]: number[], id = 0) {
  if (mode !== "split" || factor === previewZoom || !Number.isFinite(factor) || factor <= 0) return;
  readerPin = undefined;
  editing.finish();
  const previous = previewZoom;
  previewZoom = factor;
  if (facing()) {
    proof?.setZoom(factor, x, y, id);
  } else {
    const panel = reader.getBoundingClientRect();
    const left = panel.left + (x ?? panel.width / 2);
    const top = panel.top + (y ?? panel.height / 2);
    if (!id || flowPinch?.id !== id) {
      const before = article.getBoundingClientRect();
      flowPinch = { id, x: (left - before.left) / previous, y: (top - before.top) / previous };
    }
    reader.style.setProperty("--preview-zoom", String(factor));
    const after = article.getBoundingClientRect();
    reader.scrollLeft = Math.round(reader.scrollLeft + after.left - left + flowPinch.x * factor);
    reader.scrollTop = Math.round(reader.scrollTop + after.top - top + flowPinch.y * factor);
    measure();
  }
  if (!id && factor === 1) moveReader(lastLine);
  // A magnification scroll preserves a point in the preview. It must not
  // scroll CodeMirror or get immediately undone by the resize observer.
  zoomTop = reader.scrollTop;
}
function anchorAt(value: number, key: "line" | "top") {
  return anchors[Math.max(0, preceding(anchors, a => a[key] <= value))];
}
const topAnchor = () => anchorAt(reader.scrollTop + 3, "top");
function visibleLine() {
  if (showEditor() && !readerLeads()) return ed.firstLine();
  if (readerPin) return readerPin.line;
  if (readerLeads() && zoomTop === reader.scrollTop) return lastLine;
  const line = facing() ? proof?.line() : topAnchor()?.line;
  return line ?? (mode === "split" ? ed.firstLine() : 1);
}
function moveReader(line:number) {
  zoomTop = undefined;
  if (facing()) proof?.move(line);
  else reader.scrollTop = line <= 1 ? 0 : anchorAt(line, "line")?.top ?? 0;
}
function reflowReader(line:number) {
  // Width changes and late image loads can rewrap content above either pane.
  const anchor = readerLeads() && topAnchor();
  const offset = anchor ? reader.scrollTop - anchor.top : 0;
  measure(() => {
    if (anchor) reader.scrollTop = (anchorAt(anchor.line, "line")?.top ?? 0) + offset;
    else moveReader(line);
  });
}
function reportPosition() {
  if (positionFrame || mode === "pdf") return;
  positionFrame = requestAnimationFrame(()=>{
    positionFrame = 0;
    if (editing.active) return;
    const reverse = readerLeads();
    const line = visibleLine();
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
    target.addEventListener(kind, () => {
      readerPin = undefined;
      owner = target === reader ? "reader" : "editor";
    }, {capture:true,passive:true});
}
view.scrollDOM.addEventListener("scroll", () => { if (!readerLeads()) reportPosition(); }, {passive:true});
reader.addEventListener("scroll",()=>{
  if (readerPin || zoomTop === reader.scrollTop) return;
  zoomTop = undefined;
  if (mode === "read" || readerLeads()) reportPosition();
}, {passive:true});
async function drawReader(line:number) {
  if(facing()){scheduleProof();return;}
  const token = ++stamp;
  const doc = view.state.doc;
  if (mode === "pdf" || doc !== renderedDoc) {
    const content = await renderDocument(doc.toString());
    if (token !== stamp) return;
    renderedDoc=null;
    if(mode!=="pdf"){
      await preview.apply(article, doc, content.html, reader.dataset.pdf === "academic" ? layout : undefined);
      if(token!==stamp)return;
      renderedDoc=doc;
      if (mode==="split" && owner !== "reader") line=ed.firstLine();
    } else {
      reader.scrollTop=0;
      preview.reset();
      const pdf=await import("./print");
      if(token!==stamp)return;
      const plan=await pdf.renderPrint(article,content,layout,()=>token===stamp);
      if(token===stamp && plan) {
        guardBand = pdf.captureGuard(article, plan);
        send("printReady", plan);
      }
      return;
    }
  }
  reflowReader(line);
  void import("./readerActions").then(actions => {
    if (token === stamp) actions.installReaderActions(article);
  }).catch(failure);
}
function go(line:number) {
  editing.finish();
  readerPin = undefined;
  owner="editor";
  if (showEditor()) ed.jumpToLine(line);
  if(showReader()) moveReader(line);
  lastLine=line;
  send("position",line);
}
function styleReader() {
  reader.style.setProperty("--preview-zoom", String(previewZoom));
  screenLayout(reader, layout);
  const academic = mode === "split" && !facing() && layout.style === "academic";
  if (academic !== (reader.dataset.pdf === "academic")) {
    if (academic) reader.dataset.pdf = "academic";
    else delete reader.dataset.pdf;
    renderedDoc = null;
  }
  if (mode !== "pdf") styleArticle(article,layout,mode === "split");
}
function updateLayout(paper:boolean,options:PDFLayout) {
  editing.finish();
  if(mode==="pdf")return;
  const line=visibleLine(),wasFacing=facing();
  zoomTop=undefined;
  layout=options;
  if(wasFacing!==facing()){
    ++stamp;
    if(owner==="reader" && line!==ed.firstLine())ed.goToLine(line);
    owner="editor";
  }
  document.body.classList.toggle("paper",paper);
  styleReader();
  view.requestMeasure();
  scheduleProof();
  if (!showReader() || facing()) return;
  if (wasFacing || !renderedDoc) void drawReader(line).catch(failure);
  else reflowReader(line);
}
function switchMode(to: Mode, paper: boolean, options: PDFLayout, zoom = 1) {
  editing.finish();
  const line = mode === "pdf" ? lastLine : visibleLine();
  readerPin = undefined;
  zoomTop=undefined;
  previewZoom=zoom;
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
  if (!showEditor() && searchPanelOpen(view.state)) closeSearchPanel(view);
  root.dataset.mode = to;
  // Print measures its own sheet after chart hydration. Stop tracking
  // transient heights while the chart engine is filling the print column.
  readerSize.disconnect();
  cancelAnimationFrame(readerFrame);
  readerFrame=0;
  if (interactiveReader()) readerSize.observe(article);
  styleReader();
  window.scrollTo(0,0);
  document.body.classList.toggle("paper",paper);
  syncLiveMode();
  view.requestMeasure();
  if (showEditor()) {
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
  else clearArticle();
}
function resetResources() {
  ++stamp;
  resetCharts();
  resetLayout();
  preview.reset();
  renderedDoc = null;
}
function load(text:string) {
  editing.finish();
  stopProof();
  resetResources();
  owner="editor";anchors=[];
  lastLine=1;
  lastIndex="";
  ed.replace(text);
  syncLiveMode();
  scheduleSelection();
  if (showEditor()) view.focus();
  clearTimeout(scanTimer);
  indexAndRefresh();
  if (!showEditor()) void drawReader(1).catch(failure);
}
function refreshResources() {
  resetResources();
  ed.refresh();
  if(!facing())scheduleProof();
  if (interactiveReader()) void drawReader(visibleLine()).catch(failure);
}
function command(action:string, path?:string) {
  if (editing.history(action)) return;
  if (!showEditor() || document.querySelector("dialog:modal")) return;
  switch (action) {
    case "find": case "replace": return showSearch(view, action === "replace");
    case "next": case "previous": return stepSearch(view, action === "previous");
  }
  if (outsideEditor() || view.compositionStarted) return;
  if (action === "undo") { undo(view); return; }
  if (action === "redo") { redo(view); return; }
  if (searchPanelOpen(view.state)) closeSearchPanel(view);
  view.focus();
  if (action.startsWith("layout.")) {
    void trackEdit(view, layoutCommand(view, action)).then(error => { if (error) failure(error); }).catch(failure);
  } else if (["fold","footnote","complete","mermaid","fenced","formula","displayFormula"].includes(action)) {
    void trackEdit(view,Promise.resolve(writingCommand(view,action))).catch(failure);
  } else if (action === "chartFreeze") {
    const {doc,selection} = view.state, scope = chartSources();
    void trackEdit(view, import("./charts/freeze").then(({freeze}) => {
      if (!scope.closed && view.state.doc === doc && view.state.selection.eq(selection)) return freeze(view, scope);
    })).catch(e => { if (!scope.closed) failure(e); });
  } else if (action === "table") insertTable(view);
  else if (action.startsWith("chart.")) {
    void trackEdit(view,writeSelection(view,action,path)).catch(failure);
  } else formatText(view, action);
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
  if (!interactiveReader()) return;
  const line = Number((event as CustomEvent).detail);
  if (Number.isSafeInteger(line) && line > 0 && line <= view.state.doc.lines) send("editChart", line);
});
function files(kind: "manifest"): ReturnType<typeof import("./files").manifest>;
function files(kind: "offline"): ReturnType<typeof import("./files").offline>;
async function files(kind: "manifest" | "offline") {
  const doc=view.state.doc;
  const io=await import("./files");
  const result=kind==="offline"?await io.offline(doc.toString(),layout,()=>doc===view.state.doc):
    await io.manifest(doc.toString());
  if(doc!==view.state.doc)throw Error("文稿已更改，请重试。");
  return result;
}
async function addLinks(entries: Attachment[], x?: number, y?: number) {
  const io=await import("./files");
  if (!showEditor() || view.compositionStarted) return;
  await trackEdit(view,io.insertLinks(view,entries,x,y));
}
async function finishEditing() {
  editing.finish();
  await waitForEdits(view);
}
const sunpig = {
  load, prepareCapture, switchMode, go, command, refreshResources,
  updateLayout, setSidebar, zoomPreview, files, addLinks, finishEditing
};
export type EditorAPI = typeof sunpig;
Object.assign(window, {sunpig});
send("ready");
