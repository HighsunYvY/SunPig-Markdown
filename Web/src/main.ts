import { prepareProse } from "./prose";
import { createEditor } from "./editor";
import { imageInput } from "./imageInput";
import { renderBlock, renderDocument, extractHeadings, warmCode, writingStats, plainStats } from "./render";
import { insertTable } from "./table";
import { disposeCharts, showCharts, checkCharts, resetCharts, chartSources } from "./charts/bridge";
import { insertChart } from "./charts/insert";
import { insertFormula, formulaPreview } from "./formula";
import { formatting, formatText } from "./format";
import { documentSearch, showSearch, stepSearch } from "./search";
import { EditorView } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { closeSearchPanel, searchPanelOpen } from "@codemirror/search";
import type { PDFLayout } from "./pagination";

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
let selectionTimer = 0;
let layout: PDFLayout;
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
}, fragment, [
  imageInput(failure, active => send("imageImport", active)),
  documentSearch, formatting, formulaPreview,
  EditorView.updateListener.of(update => {
    if (update.selectionSet || update.docChanged) scheduleSelection();
    if (searchPanelOpen(update.startState) !== searchPanelOpen(update.state)) {
      // Search includes links, hidden delimiters and the contents of widgets.
      queueMicrotask(() => syncLiveMode(false));
    }
  })
]);
const view = ed.view;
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
appearance.addEventListener("change", event => ed.setDark(event.matches));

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
  if (mode === "split") void drawReader(ed.firstLine()).catch(failure);
}
function measure() {
  if (!showReader() || mode === "pdf") return;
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
async function drawReader(line:number) {
  const token = ++stamp;
  const doc = view.state.doc;
  if (mode === "pdf" || doc !== renderedDoc) {
    const html = await renderDocument(doc.toString());
    if (token !== stamp) return;
    disposeCharts(article);
    article.innerHTML = html;
    if (article.querySelector(".sp-chart-source")) {
      renderedDoc = null;
      await showCharts(article, mode === "pdf");
      if (token !== stamp) return;
      if (mode === "pdf") checkCharts(article);
    }
    prepareProse(article);
    // The PDF pass can add captions, split formulas and fit figures.
    // Never reuse that DOM for reading, editing or a second export.
    renderedDoc = mode === "pdf" ? null : doc;
    if (mode === "live") ed.refresh();
  }
  if (mode === "pdf") {
    reader.scrollTop = 0;
    // Load layout code only for PDF. Wait for the actual glyphs and image
    // sizes before making any page decisions, even when switching rapidly.
    const pdf = await import("./pagination");
    if (token !== stamp) return;
    if (layout.style === "academic") pdf.prepareAcademic(article);
    await Promise.all([...article.querySelectorAll("img")].map(img => img.decode().catch(() => null)));
    if (token !== stamp) return;
    // Trigger font selection explicitly. Background windows can throttle
    // animation frames even though WebKit can already lay out the article.
    void article.offsetHeight;
    await document.fonts.ready;
    if (token === stamp) send("printReady", pdf.pages(article, layout, extractHeadings(doc.toString())));
  } else {
    measure();
    moveReader(line);
    void import("./readerActions").then(actions => {
      if (token === stamp) actions.installReaderActions(article);
    }).catch(failure);
  }
}
function go(line:number) {
  if(mode !== "read" && mode !== "pdf") ed.jumpToLine(line);
  if(showReader()) moveReader(line);
  lastLine=line;
  send("position",line);
}
function switchMode(to: Mode, paper: boolean, options: PDFLayout) {
  const line = mode === "pdf" ? lastLine : visibleLine();
  if (positionFrame) cancelAnimationFrame(positionFrame);
  positionFrame = 0;
  if (to === "pdf") lastLine = line;
  ++stamp;
  mode = to;
  layout = options;
  const root = document.documentElement;
  root.style.setProperty("--paper-width", layout.widthMM + "mm");
  root.style.setProperty("--paper-height", layout.heightMM + "mm");
  if (to === "pdf") root.dataset.pdf = layout.style;
  else delete root.dataset.pdf;
  if ((to === "read" || to === "pdf") && searchPanelOpen(view.state)) closeSearchPanel(view);
  document.documentElement.dataset.mode=to;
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
  if (showReader()) void drawReader(line).catch(error => {
    if (options.request === layout.request) failure(error);
  });
  else if (article.hasChildNodes()) {
    disposeCharts(article);
    article.replaceChildren();
    renderedDoc = null;
    anchors=[];
  }
}
function load(text:string) {
  resetCharts();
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
  resetCharts();
  ++stamp;
  renderedDoc = null;
  ed.refresh();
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
  if (action === "chartFreeze") {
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
  if (href.startsWith("#")){
    e.preventDefault();
    let id: string;
    try { id=decodeURIComponent(href.slice(1)); } catch { return; }
    if (!id) return;
    const node=article.querySelector<HTMLElement>("#"+CSS.escape(id));
    if(node?.dataset.line) go(Number(node.dataset.line));
  }
});
window.addEventListener("pagehide", resetCharts);
window.addEventListener("sunpigEditChart", event => {
  if (mode !== "read" && mode !== "split") return;
  const line = Number((event as CustomEvent).detail);
  if (Number.isSafeInteger(line) && line > 0 && line <= view.state.doc.lines) send("editChart", line);
});
Object.assign(window,{sunpig:{load,switchMode,go,command,refreshResources}});
send("ready");
