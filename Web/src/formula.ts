import { isolateHistory } from "@codemirror/commands";
import { syntaxTree } from "@codemirror/language";
import { searchPanelOpen } from "@codemirror/search";
import type { EditorState, Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import katex from "katex";
import { renderFormula } from "./render";
import { blockInsertionPoint } from "./format";
import "./formula.css";

const limit = 16_384;
type Formula = { from: number; to: number; display: boolean; missing?: string };

export function insertFormula(view: EditorView, display: boolean): void {
  const {state} = view;
  if (state.readOnly || !state.facet(EditorView.editable) || view.compositionStarted) return;
  let {from, to} = state.selection.main;
  if (display && from === to) from = to = blockInsertionPoint(state, from);
  const body = state.sliceDoc(from, to);
  let open = "$", close = "$";
  if (display || body.includes("\n")) {
    open = (from > state.doc.lineAt(from).from ? "\n" : "") + "$$\n";
    close = "\n$$" + (to < state.doc.lineAt(to).to ? "\n" : "");
  } else if (/^\s|\s$/.test(body) || /[\d$]/.test(state.sliceDoc(to, to + 1)) ||
             (from > 0 && state.sliceDoc(from - 1, from) === "$")) {
    // Dollar-delimited math cannot be followed by a digit or contain edge spaces.
    open = "\\(";
    close = "\\)";
  }
  view.dispatch({
    changes: {from, to, insert: open + body + close},
    selection: {anchor: from + open.length + body.length},
    scrollIntoView: true, userEvent: "input.format", annotations: isolateHistory.of("full")
  });
  view.focus();
}

function excluded(state: EditorState, pos: number) {
  for (let node: SyntaxNode | null = syntaxTree(state).resolve(pos, 1); node; node = node.parent) {
    // An unfinished \( or \[ is an Escape until the closing delimiter is typed.
    if (node.name === "Escape" && node.from !== pos) return true;
    if (/^(InlineMath|DisplayMath|InlineCode|CodeBlock|FencedCode|URL|Image|HTMLBlock|HTMLTag)$/.test(node.name)) return true;
  }
  return false;
}

function formulaAt(state: EditorState): Formula | null {
  const {head} = state.selection.main;
  const tree = syntaxTree(state);
  for (let node: SyntaxNode | null = tree.resolve(head, 1); node; node = node.parent) {
    if (node.name === "InlineMath" || node.name === "DisplayMath") {
      const display = node.name === "DisplayMath";
      if (!display && head === node.from) return null;
      const size = display || state.sliceDoc(node.from, node.from + 1) === "\\" ? 2 : 1;
      return {from: node.from + size, to: node.to - size, display};
    }
  }

  // Incomplete delimiters and empty blocks don't have a math node yet.
  const {doc} = state;
  const line = doc.lineAt(head);
  const prefix = doc.sliceString(Math.max(line.from, head - limit - 2), head);
  const after = doc.sliceString(head, Math.min(head + 2, line.to));
  let index = Math.max(prefix.lastIndexOf("$"), prefix.lastIndexOf("\\["), prefix.lastIndexOf("\\("));
  if (index >= 0) {
    if (index > 0 && prefix.slice(index - 1, index + 1) === "$$") index--;
    const start = head - prefix.length + index;
    const open = prefix.slice(index, index + (prefix[index] === "$" && prefix[index + 1] !== "$" ? 1 : 2));
    const body = prefix.slice(index + open.length);
    const close = open === "\\(" ? "\\)" : open === "\\[" ? "\\]" : open;
    const display = open === "$$" || open === "\\[";
    const empty = !body && after.startsWith(close);
    // A price or a shell variable alone is not a reliable opening delimiter.
    const likely = open !== "$" || (/^[^\s]/.test(body) && /[\\^_{}=]/.test(body));
    if ((empty || (likely && head === line.to)) && !excluded(state, start)) {
      return {from: start + open.length, to: head, display, missing: empty ? undefined : close};
    }
  }
  // Blank lines can split a display formula into several Markdown paragraphs.
  if (line.number <= 1) return null;
  const before = doc.sliceString(Math.max(0, line.from - limit - 2), line.from);
  const at = Math.max(before.lastIndexOf("$$"), before.lastIndexOf("\\["));
  if (at < 0) return null;
  const start = line.from - before.length + at;
  const previous = doc.lineAt(start);
  const open = previous.text.trim();
  if ((open !== "$$" && open !== "\\[") || excluded(state, start)) return null;
  const close = open === "$$" ? "$$" : "\\]";
  const from = previous.to + 1;
  const end = /^[ \t]*(\$\$|\\\])[ \t]*$/m.exec(doc.sliceString(from, from + limit + 3));
  if (end && end[1] === close && from + end.index > head) {
    return {from, to: from + end.index - 1, display: true};
  }
  if (line.number !== previous.number + 1 || line.text.trim() === close) return null;
  return {from, to: line.to, display: true, missing: close};
}

function describe(error: unknown) {
  if (!(error instanceof katex.ParseError)) return "请检查公式语法。";
  const message = error.rawMessage;
  const unknownCommand = /^Undefined control sequence: (.+)/.exec(message);
  if (unknownCommand) return "无法识别命令 " + unknownCommand[1].slice(0, 40);
  if (message.startsWith("Double superscript")) return "上标重复，请用花括号分组。";
  if (message.startsWith("Double subscript")) return "下标重复，请用花括号分组。";
  if (/^Expected group after '\^'/.test(message)) return "请在 ^ 后补全上标。";
  if (/^Expected group after '_'/.test(message)) return "请在 _ 后补全下标。";
  if (/^Expected group|^Unexpected end/.test(message)) return "请补全命令参数。";
  if (/^Extra }|^Expected 'EOF', got '}'/.test(message)) return "多出了一个右花括号 }。";
  const expected = /^Expected '([^']+)'/.exec(message)?.[1];
  if (expected && expected !== "EOF") return "此处需要 " + expected;
  if (message.startsWith("Too many expansions")) return "宏展开次数过多，请检查嵌套。";
  return "请检查此处的命令或括号。";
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
      try {
        panel.innerHTML = renderFormula(body, display);
      } catch (error) {
        issue = describe(error);
        if (error instanceof katex.ParseError && Number.isInteger(error.position)) {
          pos = Math.max(from, Math.min(to, from + error.position));
        } else pos = from + body.search(/\S/);
      }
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
    if (update.docChanged || update.selectionSet || update.focusChanged ||
        syntaxTree(update.state) !== syntaxTree(update.startState) ||
        searchPanelOpen(update.state) !== searchPanelOpen(update.startState)) this.schedule();
    else if (update.geometryChanged || update.viewportChanged) this.position();
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const {view} = this, {state} = view;
      const formula = view.hasFocus && !view.compositionStarted && !state.readOnly &&
        state.facet(EditorView.editable) && !searchPanelOpen(state) &&
        state.selection.ranges.length === 1 && state.selection.main.empty && formulaAt(state);
      if (!formula) return this.hide();
      if (this.current?.from !== formula.from || this.current.to !== formula.to) {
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
