import type { EditorView } from "@codemirror/view";
import { isolateHistory, redo, undo } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import type { EditorState, Transaction } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { previewBlock } from "./render";
import { compute } from "./layoutBridge";
import { showFormula } from "./blockEdit";
import { openTableEditor } from "./table";
import { applyImageChange, imageParts } from "./imageSize";
import "./previewEdit.css";

type Span = { from: number; to: number };
type Field = Span & {
  line: number; block: HTMLElement; kind: "text" | "code" | "math" | "chart" | "table";
  offset?: number; row?: number; reference?: Span & {insert: string};
};
const ignore = "a,button,input,select,textarea,.sp-contents-entry,.sp-contents-title,.pdf-section-number," +
  ".pdf-equation-number,.sp-auto-label,.sp-sheet-label,.pdf-front-label,.sp-cover-art,.sp-target-page";
const prose = "p,h1,h2,h3,h4,h5,h6,li,dt,dd,figcaption,pre,.math-block";
const px = (value: number) => value + "px";

type Patch = {changes: (Span & {insert: string})[]; anchor: number; length: number};

// Give Swift the actual run under the mouse and its predecessors. Labels and
// KaTeX accessibility nodes are synthetic and have no literal source range.
function clickedRun(block: HTMLElement, event: MouseEvent) {
  const caret = document.caretRangeFromPoint(event.clientX, event.clientY);
  if (!caret || !(caret.startContainer instanceof Text) || !block.contains(caret.startContainer)) return;
  const runs: string[] = [];
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest(ignore + ",.math-inline")) continue;
    runs.push(node.data);
    if (node === caret.startContainer) return {runs, offset: caret.startOffset};
  }
}

async function fieldFor(state: EditorState, target: Element, event: MouseEvent): Promise<Field | undefined> {
  const {doc} = state;
  const block = target.closest<HTMLElement>(".sp-chart,.sp-diagram,table[data-line]") ?? target.closest<HTMLElement>(prose);
  if (!block || block.closest(".sp-cover") && !block.dataset.line) return;
  if (block.matches("figcaption:not([data-line])")) {
    const image = block.parentElement?.querySelector("img");
    const ref = image && await imageRange(state, image);
    if (ref) return { block, line: ref.line, ...ref.caption, reference: ref.reference, kind: "text" };
    return;
  }
  const line = Number(block.dataset.line);
  if (!Number.isSafeInteger(line) || line < 1 || line > doc.lines) return;
  const kind = block.matches(".sp-chart,.sp-diagram") ? "chart" : block.matches("pre[data-fence]") ? "code" :
    block.matches(".math-block") ? "math" : block.matches("table") ? "table" : "text";
  const token = await previewBlock(doc.toString(), line, kind === "math" ? "math_block" : kind === "table" ?
    "table_open" : kind === "text" ? "inline" : "fence");
  if (!token || token.last > doc.lines) return;
  let formula;
  const inline = kind === "text" && target.closest(".math-inline");
  if (inline) {
    const index = [...block.querySelectorAll(".math-inline")].indexOf(inline);
    const child = token.children?.filter(child => child.type === "math_inline")[index];
    if (typeof child?.meta?.begin !== "number") return;
    formula = {begin:child.meta.begin,content:child.content};
  }
  const start = doc.line(line).from;
  const result = await compute<Omit<Field,"line"|"block"> | null>("field", {
    kind, start, line, rowLine:Number(target.closest<HTMLElement>("tr")?.dataset.line) || undefined,
    raw:doc.sliceString(start, doc.line(token.last).to), formula,
    content:kind === "text" || kind === "math" ? token.content : undefined,
    heading:block.matches("h1,h2,h3,h4,h5,h6"), item:!!block.closest("li,dd"),
    task:!!block.closest(".task-list-item"),
    abstract:block.dataset.front === "abstract" && block.matches("p:not(.pdf-byline,.pdf-subtitle)"),
    caret:kind === "text" && !inline ? clickedRun(block, event) : undefined
  });
  if (result) return {...result, block, line};
}

async function imageRange(state: EditorState, image: HTMLImageElement) {
  const {doc} = state;
  const block = image.closest<HTMLElement>("figure[data-line],p[data-line],li[data-line]");
  const line = Number(block?.dataset.line);
  if (!block || !line || line > doc.lines) return;
  const src = doc.line(line);
  const images = [...block.querySelectorAll("img")];
  const matches: SyntaxNode[] = [];
  syntaxTree(state).iterate({
    from: src.from, to: src.to,
    enter(ref) {
      if (ref.name !== "Image") return;
      matches.push(ref.node);
      return false;
    }
  });
  if (images.length !== matches.length) return;
  const match = matches[images.indexOf(image)];
  if (!match) return;
  const parts = await imageParts(doc, match, image.alt);
  if (!parts) return;
  return {line, ...parts};
}

// All edits are transactions on the main CodeMirror document. A native
// text field stays outside the replaceable page clones, so relayout never
// interrupts an IME composition or invalidates the selection in that field.
export class PreviewEdit {
  private field?: HTMLTextAreaElement;
  private bounds?: DOMRect;
  private resizing?: HTMLButtonElement;
  private resetImage?: () => void;
  private hover = 0;
  private writing = false;
  private opening = 0;
  private flush?: () => void;
  private pending?: () => Patch["changes"] | undefined;
  get active() { return !!this.field; }
  get changing() { return this.writing; }

  constructor(
    private view: EditorView,
    private reader: HTMLElement,
    private current: () => boolean,
    private jump: (line: number) => void,
    private focus: (value: boolean) => void,
    private failure: (error: unknown) => void
  ) {
    reader.addEventListener("click", e => void this.click(e).catch(this.failure));
    document.addEventListener("pointerdown", e => {
      ++this.opening;
      if (this.field && !this.field.parentElement?.contains(e.target as Node)) this.flush?.();
    }, true);
    window.addEventListener("blur", () => { ++this.opening; this.flush?.(); });
    reader.addEventListener("dblclick", e => {
      if (!this.current() || !(e.target instanceof Element) || e.target.closest(ignore)) return;
      const line = Number(e.target.closest<HTMLElement>(".prose [data-line]")?.dataset.line);
      if (line) this.jump(line);
    });
    document.addEventListener("pointerover", e => {
      if (this.active || this.resizing && (e.target === this.resizing || this.resizing.matches(":active"))) return;
      this.clearHandle();
      if (e.target instanceof HTMLImageElement && reader.contains(e.target) && !e.target.closest(ignore) && this.current())
        void this.image(e.target).catch(this.failure);
    });
    reader.addEventListener("scroll", () => this.clearHandle(), {passive:true});
    reader.addEventListener("wheel", () => this.finish(), {passive:true});
    // A deferred observer notification can arrive just after opening a
    // field. Close only when the pane has actually moved or resized.
    new ResizeObserver(() => {
      const previous = this.bounds;
      if (!previous) return;
      const next = reader.getBoundingClientRect();
      if (next.left !== previous.left || next.width !== previous.width || next.height !== previous.height)
        this.finish();
    }).observe(reader);
  }

  private clearHandle() {
    ++this.hover;
    this.resetImage?.();
    this.resetImage = undefined;
    this.resizing?.remove();
    this.resizing = undefined;
    if (!this.field) this.bounds = undefined;
  }
  // A source command can dispatch in the same turn as a textarea input.
  // CodeMirror merges independent changes against the same starting document.
  // A newer replacement of the same range always supersedes a delayed reply.
  includePending(tr: Transaction) {
    if (!tr.docChanged || this.writing) return tr;
    const changes = this.pending?.();
    if (!changes || changes.some(c => tr.changes.touchesRange(c.from, c.to))) return tr;
    return [tr, {changes}];
  }
  finish() {
    ++this.opening;
    this.flush?.();
    this.flush = undefined;
    this.pending = undefined;
    this.clearHandle();
    const field = this.field;
    if (!field) return;
    this.field = undefined;
    this.bounds = undefined;
    field.parentElement?.remove();
    this.focus(false);
  }
  history(action: string) {
    if (!this.active || !["undo","redo"].includes(action)) return false;
    this.finish();
    // Keep the preview's reading position when the source pane is scrolled
    // differently, e.g. when the document fits on the left but not the right.
    this.writing = true;
    try { (action === "undo" ? undo : redo)(this.view); }
    finally { this.writing = false; }
    this.view.focus();
    return true;
  }
  private async click(e: MouseEvent) {
    if (e.defaultPrevented || e.detail > 1 || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey ||
        !this.current() || this.view.compositionStarted || this.view.state.readOnly) return;
    const target = e.target;
    if (!(target instanceof Element) || target.closest(ignore) || !window.getSelection()?.isCollapsed) return;
    const doc = this.view.state.doc;
    if (!doc.length) {
      this.start({line:1, block:this.reader, kind:"text", from:0, to:0}, e);
      return;
    }
    const id = ++this.opening;
    const field = await fieldFor(this.view.state, target, e);
    if (!field || id !== this.opening || !this.current() || doc !== this.view.state.doc ||
        !this.reader.contains(field.block) || this.view.compositionStarted || this.view.state.readOnly) return;
    if (field.kind === "table") {
      openTableEditor(this.view, field.from, doc.sliceString(field.from, field.to),
        target.closest<HTMLTableCellElement>("td,th") ?? undefined, "", field.row);
    } else this.start(field, e);
  }
  private start(edit: Field, event: MouseEvent) {
    this.finish();
    const { view, reader } = this;
    const { block, from, kind, line } = edit;
    let reference = edit.reference;
    let expected = view.state.doc;
    let value = expected.sliceString(from, edit.to);
    const area = document.createElement("textarea");
    const box = document.createElement("div");
    box.className = "sp-preview-edit sp-glass";
    const style = getComputedStyle(block);
    const bounds = reader.getBoundingClientRect();
    this.bounds = bounds;
    const rect = block.getBoundingClientRect();
    const scale = block.offsetWidth ? rect.width / block.offsetWidth : 1;
    if (kind === "text") {
      area.style.fontFamily = style.fontFamily;
      area.style.fontWeight = style.fontWeight;
      area.style.fontSize = px(Math.max(13, Math.min(36,parseFloat(style.fontSize) * scale)));
      area.style.textAlign = style.textAlign === "justify" ? "start" : style.textAlign;
      area.style.lineHeight = String(parseFloat(style.lineHeight) / parseFloat(style.fontSize) || 1.55);
    }
    const heading = block.matches("h1,h2,h3,h4,h5,h6");
    area.setAttribute("aria-label", kind === "math" ? "编辑公式" : kind === "chart" ? "编辑图表" :
      kind === "code" ? "编辑代码" : heading ? "编辑标题" : "编辑正文");
    area.spellcheck = false;
    area.value = value;
    box.append(area);
    const maxWidth = Math.max(40, bounds.width - 20);
    const width = Math.min(maxWidth,Math.max(220,rect.width + 42));
    box.style.width = px(width);
    box.style.left = px(Math.max(4, Math.min(bounds.right - width - 10, Math.max(bounds.left + 10, rect.left - 10))));
    const preview = document.createElement("div");
    if (kind === "math") box.append(preview);
    const done = document.createElement("button");
    done.type = "button";
    done.className = "sp-tool sp-edit-done";
    done.title = "完成编辑 (⌘↩)";
    done.setAttribute("aria-label", done.title);
    done.innerHTML = '<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">' +
      '<path d="M3 8.5l3.2 3.2L13 4.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    done.onpointerdown = e => e.preventDefault();
    const complete = () => {
      this.finish();
      view.focus();
    };
    done.onclick = complete;
    box.append(done);
    const fit = () => {
      if (kind === "math") {
        const {issue} = showFormula(preview, area.value, true);
        if (issue) preview.textContent = issue;
      }
      const scroll = area.scrollTop;
      area.style.height = "0";
      const bottom = bounds.bottom - 56;
      const above = rect.top - 16, below = bottom - rect.bottom - 8;
      const room = kind === "chart" ? Math.max(100, Math.max(above, below) - 16) : bounds.height;
      area.style.height = px(Math.min(area.scrollHeight + 2, bounds.height * 0.48, room));
      area.scrollTop = scroll;
      const height = box.offsetHeight;
      let start = rect.top - 7;
      if (kind === "chart") start = below >= above ? rect.bottom + 8 : rect.top - height - 8;
      box.style.top = px(Math.max(8, Math.min(start, bottom - height)));
    };
    document.body.append(box);
    this.field = area;
    fit();
    let generation = 0;
    const valid = () => area === this.field && view.state.doc === expected && !view.state.readOnly;
    const apply = (next: string, patch: Patch) => {
      if (!valid()) return;
      this.writing = true;
      try {
        view.dispatch({changes: patch.changes, selection:{anchor:patch.anchor}, scrollIntoView:true});
      } finally { this.writing = false; }
      if (view.state.doc.length !== patch.length ||
          view.state.doc.sliceString(from, from + next.length) !== next) {
        this.flush = undefined;
        this.finish();
        this.jump(line);
        return;
      }
      expected = view.state.doc;
      reference = undefined;
      value = next;
    };
    // Blur, undo and pane switches can precede the worker reply. Commit the
    // whole already-authorized field synchronously at these boundaries.
    this.pending = () => {
      if (!valid() || area.value === value || this.writing) return;
      const changes = [{from, to:from+value.length, insert:area.value}];
      if (reference) changes.push(reference);
      return changes;
    };
    this.flush = () => {
      ++generation;
      const changes = this.pending?.();
      if (!changes) return;
      const length = expected.length + area.value.length - value.length +
        (reference ? reference.insert.length - (reference.to-reference.from) : 0);
      apply(area.value, {changes, anchor:from+area.selectionEnd, length});
    };
    // Keep one request in flight. The textarea owns IME composition and
    // selection, so the next request only needs the latest complete value.
    let busy = false;
    const sync = async () => {
      busy = true;
      try {
        while (valid() && value !== area.value) {
          const id = generation, next = area.value;
          try {
            const patch = await compute<Patch>("edit", {from, length:expected.length, before:value,
              after:next, selection:area.selectionEnd, reference});
            if (generation === id) apply(next, patch);
          } catch (error) {
            if (generation !== id) continue;
            if (valid()) {
              this.flush?.();
              this.failure(error);
            }
            break;
          }
        }
      } finally { busy = false; }
    };
    area.oninput = () => {
      if (!valid() || this.writing) return;
      ++generation;
      fit();
      if (!busy) void sync();
    };
    box.addEventListener("focusout", e => {
      if (area === this.field && !box.contains(e.relatedTarget as Node | null)) this.finish();
    });
    box.addEventListener("keydown", e => {
      if (e.isComposing) return;
      if (e.metaKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        this.history(e.shiftKey ? "redo" : "undo");
      } else if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || (heading && e.target === area)))) {
        e.preventDefault();
        complete();
      }
    });
    area.onpointerdown = e => {
      if (performance.now() - started < 420 && Math.hypot(e.clientX-event.clientX,e.clientY-event.clientY) < 6) {
        e.preventDefault();
        this.finish();
        this.jump(line);
      }
    };
    const started = performance.now();
    area.focus({preventScroll:true});
    const offset = edit.offset ?? value.length;
    area.setSelectionRange(offset, offset);
    // Undo restores the selection at the start of a history event. Anchor
    // it to this block instead of the previous caret in the source pane.
    view.dispatch({selection: {anchor: from + offset}, annotations: isolateHistory.of("before")});
    this.focus(true);
  }

  private async image(img: HTMLImageElement) {
    const id = this.hover, doc = this.view.state.doc;
    const parts = await imageRange(this.view.state, img);
    if (!parts || !img.naturalWidth || id !== this.hover || doc !== this.view.state.doc ||
        !this.reader.contains(img) || !this.current()) return;
    this.bounds = this.reader.getBoundingClientRect();
    const rect = img.getBoundingClientRect();
    const scale = rect.width / img.offsetWidth;
    if (!scale) return;
    const handle = document.createElement("button");
    handle.className = "sp-preview-resize";
    handle.title = "拖动调整图片宽度，双击恢复原始尺寸";
    handle.setAttribute("aria-label","调整图片宽度");
    handle.style.left = px(rect.right - 14);
    handle.style.top = px(rect.bottom - 14);
    document.body.append(handle);
    this.resizing = handle;
    const commit = (width?: number) => {
      if (this.view.state.doc !== doc || this.view.state.readOnly) return;
      applyImageChange(this.view, parts, {width: width ?? null});
      this.clearHandle();
    };
    let start: number | undefined;
    const initial = img.style.width;
    const cancel = () => { start = undefined; img.style.width = initial; handle.textContent = ""; };
    this.resetImage = cancel;
    handle.onlostpointercapture = cancel;
    handle.ondblclick = () => commit();
    handle.onpointerdown = e => {
      if (e.button !== 0) return;
      e.preventDefault();
      start=e.clientX;
      handle.setPointerCapture(e.pointerId);
    };
    handle.onpointermove = e => {
      if (start === undefined) return;
      const w = Math.min(9999, Math.max(32, Math.round((rect.width + e.clientX-start)/scale)));
      img.style.width = px(w);
      handle.textContent = w + " px";
    };
    handle.onpointercancel = cancel;
    handle.onpointerup = e => {
      if (start === undefined) return;
      const changed = Math.abs(e.clientX - start) > 1;
      const width = parseFloat(img.style.width);
      cancel();
      if (changed && width) commit(width);
    };
    handle.onkeydown = e => {
      if (e.key === "Enter") commit();
      else if (e.key === "ArrowLeft" || e.key === "ArrowRight")
        commit(Math.min(9999,Math.max(32,img.offsetWidth + (e.key === "ArrowLeft" ? -10 : 10))));
      else return;
      e.preventDefault();
    };
  }
}
