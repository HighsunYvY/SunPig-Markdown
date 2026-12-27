import { compute } from "./layoutBridge";
import { formulaLimit as limit } from "./blockSource";
import { syntaxTree } from "@codemirror/language";
import { searchPanelOpen } from "@codemirror/search";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { showFormula } from "./blockEdit";
import "./formula.css";

type Formula = { from: number; to: number; display: boolean; missing?: string };

function excluded(state: EditorState, pos: number) {
  for (let node: SyntaxNode | null = syntaxTree(state).resolve(pos, 1); node; node = node.parent) {
    // An unfinished \( or \[ is an Escape until the closing delimiter is typed.
    if (node.name === "Escape" && node.from !== pos) return true;
    if (/^(InlineMath|DisplayMath|InlineCode|CodeBlock|FencedCode|URL|Image|HTMLBlock|HTMLTag)$/.test(node.name)) return true;
  }
  return false;
}

async function formulaAt(state: EditorState, live: boolean): Promise<Formula | null> {
  const {head} = state.selection.main;
  const tree = syntaxTree(state);
  for (let node: SyntaxNode | null = tree.resolve(head, 1); node; node = node.parent) {
    if (node.name === "InlineMath" || node.name === "DisplayMath") {
      if (live) return null;
      const display = node.name === "DisplayMath";
      if (!display && head === node.from) return null;
      const size = display || state.sliceDoc(node.from, node.from + 1) === "\\" ? 2 : 1;
      return {from: node.from + size, to: node.to - size, display};
    }
  }

  const {doc}=state;
  let base=Math.max(0,head-limit-2), to=Math.min(doc.length,head+limit+4);
  // Keep surrogate pairs intact at the edges of the native parser window.
  if (base && /[\uDC00-\uDFFF]/.test(doc.sliceString(base,base+1))) base--;
  if (to<doc.length && /[\uD800-\uDBFF]/.test(doc.sliceString(to-1,to))) to++;
  const source=doc.sliceString(base,to);
  if (!source.includes("$") && !source.includes("\\[") && !source.includes("\\(")) return null;
  const candidates=await compute<(Formula & {start:number})[]>("inspectMath",{source,base,head});
  return candidates.find(f=>!excluded(state,f.start))??null;
}

function preview(view: EditorView, panel: HTMLElement, formula: Formula) {
  const {from, to, display, missing} = formula;
  const {doc} = view.state;
  let issue = "", pos = from;
  panel.replaceChildren();
  if (to - from > limit) {
    issue = "公式过长，请拆分后预览。";
  } else {
    const text = doc.sliceString(from, to);
    const body = display ? text.replace(/\n[ \t]*$/, "") : text;
    if (body.trim()) {
      const result = showFormula(panel, body, display);
      issue = result.issue;
      pos = from + result.offset;
    } else if (!missing) {
      panel.textContent = "输入 LaTeX 公式";
    }
    if (!issue && missing) {
      issue = "缺少结束标记 " + missing;
      pos = to;
    }
  }
  if (!issue) return;
  const line = doc.lineAt(pos);
  const column = Array.from(doc.sliceString(line.from, pos)).length + 1;
  const error = document.createElement("div");
  error.className = "sp-formula-issue";
  const locate = document.createElement("button");
  locate.type = "button";
  locate.className = "sp-action";
  locate.textContent = "第 " + line.number + " 行，第 " + column + " 列";
  locate.title = "跳到错误位置";
  locate.onclick = () => {
    if (view.state.doc === doc) view.dispatch({selection: {anchor: pos}, scrollIntoView: true});
  };
  error.append(issue, locate);
  panel.append(error);
}

export const formulaPreview: Extension = ViewPlugin.fromClass(class {
  panel = document.createElement("div");
  current?: Formula;
  frame = 0;
  generation=0;

  constructor(readonly view: EditorView) {
    this.panel.className = "sp-glass sp-formula";
    this.panel.hidden = true;
    this.panel.setAttribute("role", "status");
    this.panel.setAttribute("aria-label", "公式预览");
    this.panel.onmousedown = event => event.preventDefault();
    view.dom.append(this.panel);
    this.schedule();
  }

  update(update: ViewUpdate) {
    if (update.docChanged) this.current = undefined;
    // The composition observers hide the preview and schedule one final pass.
    if (update.view.compositionStarted) return;
    if (update.docChanged || update.selectionSet || update.focusChanged || update.transactions.some(t => t.reconfigured) ||
        syntaxTree(update.state) !== syntaxTree(update.startState) ||
        searchPanelOpen(update.state) !== searchPanelOpen(update.startState)) this.schedule();
    else if (update.geometryChanged || update.viewportChanged) this.position();
  }

  schedule() {
    if (this.frame) return;
    const generation=++this.generation;
    this.frame = requestAnimationFrame(async () => {
      this.frame = 0;
      const {view} = this, {state} = view;
      const formula = view.hasFocus && !view.compositionStarted && !state.readOnly &&
        state.facet(EditorView.editable) && !searchPanelOpen(state) &&
        state.selection.ranges.length === 1 && state.selection.main.empty && await formulaAt(state, view.dom.classList.contains("sp-live"));
      if (generation!==this.generation || view.state.doc!==state.doc || !view.state.selection.eq(state.selection)) return;
      if (!formula) return this.hide();
      if (this.current?.from !== formula.from || this.current.to !== formula.to || this.current.missing!==formula.missing || this.current.display!==formula.display) {
        preview(view, this.panel, formula);
      }
      this.current = formula;
      this.position();
    });
  }

  position() {
    if (!this.current) return;
    this.view.requestMeasure({
      key: this,
      read(view) {
        const caret = view.coordsAtPos(view.state.selection.main.head);
        const box = view.dom.getBoundingClientRect();
        if (!caret || caret.bottom <= box.top || caret.top >= box.bottom) return null;
        const above = caret.top - box.top, below = box.bottom - caret.bottom;
        return below < 196 && above > below ? {bottom: box.height - above + 8} : {top: box.height - below + 8};
      },
      write: offset => {
        this.panel.hidden = !offset || !this.current;
        if (!offset) return;
        this.panel.style.top = offset.top == null ? "" : offset.top + "px";
        this.panel.style.bottom = offset.bottom == null ? "" : offset.bottom + "px";
      }
    });
  }

  hide() {
    this.generation++;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.current = undefined;
    this.panel.hidden = true;
    if (this.panel.firstChild) this.panel.replaceChildren();
  }

  destroy() { this.hide(); this.panel.remove(); }
}, {
  eventObservers: {
    compositionstart() { this.hide(); },
    compositionend() { this.schedule(); },
    scroll() { this.position(); }
  },
  eventHandlers: {
    keydown(event) {
      if (event.key !== "Escape" || this.panel.hidden || event.isComposing) return false;
      this.hide();
      return true;
    }
  }
});
