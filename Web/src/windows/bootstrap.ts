import { clipboard, connect, editor, frame, insertImages, invoke, view, type Mode, type Theme } from "./bridge";
import type { Attachment } from "../attachments";
import logo from "../../../Windows/icons/icon.png?url";
import { Documents } from "./documents";
import { Panes } from "./panes";
import type { Report } from "./report";
import { Toolbar } from "./toolbar";

const toast = document.getElementById("win-toast")!;
const importNotice = document.getElementById("win-import")!;
let importTimer = 0;
let timer = 0;
function message(text: string) {
  clearTimeout(timer);
  toast.textContent = text;
  toast.hidden = false;
  timer = window.setTimeout(() => toast.hidden = true, 5200);
}
const failure = (error: unknown) => message(String(error));
const exporting = () => document.body.classList.contains("win-exporting");

function noticeAction(title: string, action: () => void) {
  const button = document.createElement("button");
  button.className = "sp-action";
  button.textContent = title;
  button.onclick = () => { toast.hidden = true; action(); };
  toast.append(button);
}

function about() {
  if (document.querySelector("dialog:modal")) return;
  const dialog = document.createElement("dialog");
  dialog.className = "win-confirm win-about";
  dialog.ariaLabel = "关于 SunPig Markdown";
  const icon = document.createElement("img"), title = document.createElement("h2");
  icon.src = logo;
  icon.alt = "";
  title.textContent = "SunPig Markdown";
  const tag = document.createElement("p"), done = document.createElement("button");
  tag.textContent = "Windows · " + import.meta.env.SUNPIG_RELEASE_CODE;
  done.textContent = "好";
  done.className = "sp-action primary";
  done.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.append(icon, title, tag, done);
  document.body.append(dialog);
  dialog.showModal();
}

let mode: Mode = "live", beforePDF: Mode = "live";
let paper = localStorage.getItem("win.paper") !== "false";
const preference = localStorage.getItem("win.appearance");
let theme: Theme = preference === "dark" || preference === "light" ? preference : "system";
let line = 1, importing = false, block = false, composing = false;
let auxiliary = false, previewEditing = false;
let afterImport: string | undefined;
const history: number[] = [];

const bar = new Toolbar({
  run: id => void perform(id).catch(failure),
  drafts: () => docs.drafts(),
  recent: () => docs.recent(),
  error: message
});
const panes = new Panes({
  chooseFolder: () => invoke("open_project"),
  listFolder: folder => invoke("list_project", {folder: folder || null}),
  openFile: path => docs.open("project", path),
  jump, zoom: (factor, at) => editor().zoomPreview(factor, at),
  changed: update, error: message
});
let report: Report;
function makeReport(Inspector: typeof Report) {
  return new Inspector({
    toolbar: update, changed: layout, preview: () => switchMode("pdf"),
    position: current => panes.receive("position", current),
    exit: () => switchMode(beforePDF),
    refreshCharts: () => void perform("refresh").catch(failure),
    resume: to => { switchMode(beforePDF); jump(to, false); },
    edit: editLine, error: message
  });
}
const docs = new Documents({
  title: update, message,
  canSwitch: () => !importing && !block && !composing && !exporting() && !document.querySelector("dialog:modal"),
  draftSettings: () => report.draftSettings(),
  loaded(doc, project) {
    history.length = 0;
    line = 1;
    if (mode === "pdf") report.leave();
    mode = project && (mode === "split" || mode === "source") ? mode : "live";
    beforePDF = mode;
    auxiliary = previewEditing = false;
    panes.setMode(mode);
    panes.setDocument(doc.path);
    report.openDocument(doc.path, doc.settings, project ? report.facing : undefined);
    editor().switchMode(mode,paper,report.layout(),panes.zoom);
    editor().load(doc.text);
  },
  renamed(path) { panes.setPath(path); report.renameDocument(path); }
});
function update() {
  bar.update({
    name: docs.name, dirty: docs.dirty, auto: docs.auto, paper, mode, theme,
    sidebar: panes.visible, back: !!history.length, facing: report.facing,
    style: report.style, settings: report.visible, hints: paper && report.hints
  });
}
function layout() {
  if (mode === "pdf") switchMode("pdf");
  else { editor().updateLayout(paper, report.layout()); update(); }
}
function switchMode(next: Mode) {
  if (block || composing || (importing && (next === "pdf" || next === "read"))) {
    message("请先完成当前编辑或图片导入。");
    return;
  }
  if (mode === "pdf" && next !== "pdf") report.leave();
  if (next === "pdf") {
    if (mode !== "pdf" && mode !== "read") beforePDF = mode;
    report.begin(mode === "pdf" ? undefined : line);
  }
  if (next !== "pdf" && next !== "read") beforePDF = next;
  mode = next;
  panes.setMode(mode);
  editor().switchMode(mode, paper, report.layout(), panes.zoom);
  update();
}
function jump(to: number, remember = true) {
  if (mode === "pdf") { report.go(to); return; }
  if (remember && line !== to) {
    history.push(line);
    if (history.length > 100) history.shift();
  }
  editor().go(to);
  update();
}
function editLine(to: number) {
  switchMode("source");
  jump(to);
}

function receive(kind: string, payload: unknown) {
  switch (kind) {
    case "changes": docs.change(); break;
    case "imageImport":
      importing = !!payload;
      clearTimeout(importTimer);
      importNotice.hidden = true;
      if (importing) importTimer = window.setTimeout(() => importNotice.hidden = false, 350);
      if (!importing && afterImport) {
        const pending = afterImport;
        afterImport = undefined;
        queueMicrotask(() => void perform(pending).catch(failure));
      }
      break;
    case "editorContext": if (payload) auxiliary = false; break;
    case "auxiliaryFocus": auxiliary = !!payload; break;
    case "previewEditing": previewEditing = !!payload; break;
    case "blockEditing": block = !!payload; break;
    case "position": line = Number(payload); break;
    case "editChart": editLine(Number(payload)); break;
    case "failure": {
      if (importing) afterImport = undefined;
      if (mode === "pdf") report.failed(String(payload));
      failure(payload);
      const target = /第\s*([1-9]\d*)\s*行/.exec(String(payload));
      if (target && !block) {
        const doc = view().state.doc;
        const to = Number(target[1]);
        if (to <= doc.lines) noticeAction("查看第 " + to + " 行", () => {
          if (doc === view().state.doc && !docs.busy && !exporting()) editLine(to);
        });
      }
      break;
    }
    case "printReady":
      if (mode === "pdf") report.ready(payload as Parameters<Report["ready"]>[0]);
      break;
  }
  panes.receive(kind,payload);
}

async function appearance(next: Theme) {
  await frame.setTheme(next === "system" ? null : next);
  theme = next;
  localStorage.setItem("win.appearance",next);
  update();
}

async function perform(id: string) {
  if (id === "minimize") return frame.minimize();
  if (id === "maximize") return frame.toggleMaximize();
  if (id === "close" && block) {
    window.dispatchEvent(new Event("dismissBlockEditor"));
    return;
  }
  if (docs.busy || exporting() || document.querySelector("dialog:modal") || block || composing) return;
  if (importing && ["save","saveAs","close","mode.pdf","mode.read","pdf","project","html"].includes(id)) {
    afterImport = id;
    message("图片导入完成后会继续操作。");
    return;
  }
  if (id.startsWith("mode.")) {
    const next = id.slice(5) as Mode;
    if (next === "pdf" || next === "read") {
      return docs.exclusive(async () => switchMode(next));
    }
    if (next === "split") panes.sidebar(false);
    return switchMode(next);
  }
  if (id.startsWith("draft.")) return docs.open("draft",id.slice(6));
  if (id.startsWith("recent.")) return docs.open("recent",id.slice(7));
  switch (id) {
    case "new": return docs.open("new");
    case "newWindow": return invoke("new_window");
    case "open": return docs.open();
    case "clearRecent": return invoke("clear_recent");
    case "folder": return panes.openFolder();
    case "save": case "saveAs": return docs.save(id === "saveAs");
    case "auto":
      localStorage.setItem("win.autosave", String(!docs.auto));
      window.dispatchEvent(new Event("winOptionsChanged"));
      return;
    case "close": return docs.close();
    case "about": return about();
    case "codex": return (await import("./integration")).showIntegration();
    case "fullscreen": return frame.setFullscreen(!await frame.isFullscreen());
    case "sidebar": return panes.sidebar();
    case "outline": return panes.outline();
    case "stats": return panes.stats();
    case "back": if (history.length) jump(history.pop()!, false); return;
    case "workspace": panes.sidebar(true); return switchMode("split");
    case "layout": return perform(mode === "split" || panes.visible ? "preview" : "workspace");
    case "preview": return switchMode(mode === "split" ? "live" : "split");
    case "settings": return report.toggle();
    case "paper":
      if (mode === "pdf" || mode === "split") return;
      paper = !paper;
      localStorage.setItem("win.paper",String(paper));
      return layout();
    case "hints":
      if (!report.hints || !paper) {
        if (!paper) { paper = true; localStorage.setItem("win.paper", "true"); }
        if (mode === "read" || mode === "pdf") switchMode("live");
        return report.setHints(true);
      }
      return report.setHints(false);
    case "original": case "academic": return report.setStyle(id);
    case "continuous": case "facing":
      if (mode !== "split") switchMode("split");
      return report.setFacing(id === "facing");
    case "dark": case "light": case "system": return appearance(id);
    case "pdf": return docs.exclusive(async () => report.exportPDF());
    case "html": return docs.html();
    case "project": return docs.project();
    case "refresh": return docs.exclusive(async () => {
      await invoke("local_files", {action:"refresh"});
      editor().refreshResources();
      if (mode === "pdf") switchMode("pdf");
      message("已重新载入图表数据。");
    });
    case "grow": case "shrink": case "reset": {
      const step = id === "reset" ? 0 : id === "grow" ? 1 : -1;
      if (mode === "split") panes.zoomBy(step);
      else report.zoomBy(step);
      return;
    }
  }
  const reading = mode === "read" || mode === "pdf";
  if (["find","replace","next","previous"].includes(id)) {
    if (reading) switchMode("source");
    return editor().command(id);
  }
  if ((id === "undo" || id === "redo") && previewEditing) return editor().command(id);
  if (reading || auxiliary || document.activeElement?.closest("input,textarea,select")) {
    // A selection in the reader or a settings field must never send an edit
    // to the old CodeMirror cursor behind it.
    if (id === "copy") document.execCommand("copy");
    if (id === "selectAll") {
      if (mode === "read") {
        const article = document.querySelector("#reader .prose");
        if (article) document.getSelection()?.selectAllChildren(article);
      } else if (!reading) document.execCommand("selectAll");
    }
    return;
  }
  if (id === "fold" && mode !== "source") switchMode("source");
  if (id === "cut" || id === "copy" || id === "paste" || id === "selectAll") return clipboard(id);
  if (id === "images" || id === "links" || id.startsWith("data.")) {
    return docs.exclusive(async () => {
      if (id.startsWith("data.")) {
        const path = await invoke<string | null>("choose_data");
        if (path) editor().command("chart." + id.slice(5),path);
      } else {
        const entries = await invoke<Attachment[]>(id === "images" ? "choose_images" : "choose_attachments");
        if (!entries.length) return;
        if (id === "images") await insertImages(entries);
        else await editor().addLinks(entries);
      }
    });
  }
  editor().command(id);
}

const shortcuts: Record<string,string> = {
  "n":"new", "shift+n":"newWindow", "o":"open", "shift+o":"folder", "s":"save", "shift+s":"saveAs", "w":"close",
  "1":"mode.live", "2":"mode.source", "3":"mode.split", "4":"mode.read", "5":"mode.pdf","6":"workspace",
  "shift+l":"sidebar", "shift+h":"outline", "shift+i":"stats", "alt+p":"preview", ",":"settings",
  "p":"pdf", "shift+e":"pdf", "shift+p":"paper", "[":"back", "alt+o":"folder", "m":"minimize",
  "f":"find", "h":"replace", "g":"next", "shift+g":"previous", "alt+f":"replace",
  "alt+1":"heading1", "alt+2":"heading2", "alt+3":"heading3", "alt+7":"number", "alt+8":"bullet",
  "alt+9":"task", "alt+q":"quote", "alt+l":"fold", "alt+.":"complete", "alt+n":"footnote","alt+c":"fenced",
  "=":"grow", "+":"grow", "shift++":"grow","-":"shrink", "0":"reset"
};
function keyboard(e: KeyboardEvent) {
  if (e.isComposing || e.defaultPrevented) return;
  const key = e.key.toLowerCase();
  const consume = () => { e.preventDefault(); e.stopPropagation(); };
  if (key === "f5" || key === "f11" || (e.ctrlKey && key === "r")) {
    consume();
    if (!e.repeat) void perform(key === "f11" ? "fullscreen" : "refresh").catch(failure);
    return;
  }
  if (exporting()) return consume();
  if (document.querySelector("dialog:modal") || block) return;
  if (bar.key(e)) return consume();
  if (key === "escape") {
    if (panes.dismiss()) return consume();
    if (report.visible) { report.toggle(); return consume(); }
    if (mode === "pdf") { switchMode(beforePDF); return consume(); }
    return;
  }
  const shortcut = e.ctrlKey && !e.getModifierState("AltGraph")
    ? shortcuts[(e.altKey ? "alt+" : "") + (e.shiftKey ? "shift+" : "") + key]
    : e.altKey && key === "arrowleft" ? "back" : undefined;
  if (!shortcut) return;
  if ((e.target as Element)?.closest("input,textarea,select") && !["save","saveAs","close","open","new","find","replace","outline"].includes(shortcut)) return;
  consume();
  if (!e.repeat || ["grow","shrink","next","previous"].includes(shortcut)) void perform(shortcut).catch(failure);
}

async function start() {
  // Pagination captures its bridge during module initialization.
  connect(receive,path => docs.open("link",path));
  report = makeReport((await import("./report")).Report);
  update();
  await appearance(theme).catch(failure);
  await import("../main");
  window.addEventListener("keydown",keyboard,true);
  const syncOptions = () => { docs.syncOptions(); update(); };
  window.addEventListener("winOptionsChanged", syncOptions);
  window.addEventListener("storage", event => {
    if (event.key === "win.autosave" || event.key === "win.rememberExport")
      window.dispatchEvent(new Event("winOptionsChanged"));
    if (event.key === "win.appearance") {
      const next = event.newValue;
      const value = next === "light" || next === "dark" ? next : "system";
      if (value !== theme) void appearance(value).catch(failure);
    }
  });
  document.addEventListener("contextmenu", event => {
    if (event.defaultPrevented || docs.busy || block || composing || mode === "read" || mode === "pdf") return;
    if (!(event.target as Element).closest("#editor .cm-content") ||
        (event.target as Element).closest("input,textarea,select,button,[contenteditable=false]")) return;
    event.preventDefault();
    bar.context(event, view().contentDOM);
  });
  document.addEventListener("drop", event => {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.length || !(event.target as Element).closest("#editor .cm-scroller")) return;
    // Image-only drops use the shared editor's queued image importer.
    if (files.every(f => /\.(?:png|jpe?g|gif|webp|heic|avif|tiff?)$/i.test(f.name))) return;
    event.preventDefault();
    event.stopPropagation();
    if (!docs.busy && mode !== "read" && mode !== "pdf")
      void docs.drop(files, event.clientX, event.clientY);
  }, true);
  document.addEventListener("compositionstart",() => composing = true,true);
  document.addEventListener("compositionend",() => composing = false,true);
  window.addEventListener("wheel",event => {
    if (event.ctrlKey) event.preventDefault();
  }, {passive:false});
  await frame.onCloseRequested(event => {
    event.preventDefault();
    void perform("close").catch(failure);
  });
  await docs.start();
}

void start().catch(error => {
  failure(error);
  clearTimeout(timer);
  noticeAction("重新载入", () => location.reload());
  const close = document.querySelector<HTMLButtonElement>('#win-titlebar [data-action="close"]');
  if (close) close.onclick = () => void frame.destroy();
});
