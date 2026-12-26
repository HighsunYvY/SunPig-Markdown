import {
  EditorSelection, type ChangeSpec, type Extension, type EditorState, type SelectionRange
} from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { Tree, SyntaxNode } from "@lezer/common";
import { isolateHistory } from "@codemirror/commands";
import { searchPanelOpen } from "@codemirror/search";

const inline = new Map([
  ["bold", ["StrongEmphasis", "**"]], ["italic", ["Emphasis", "*"]],
  ["strike", ["Strikethrough", "~~"]], ["code", ["InlineCode", "`"]],
  ["link", ["Link", "["]]
]);

// Use the parser to distinguish *emphasis* from **strong** and nested spans.
function enclosing(state: EditorState, range: SelectionRange, name: string) {
  const tree = syntaxTree(state);
  for (let node = tree.resolveInner(range.from, 1); node.parent; node = node.parent) {
    if (node.name !== name || node.to < range.to) continue;
    const link = name === "Link" ? node.getChildren("LinkMark") : null;
    if (link && link.length < 4 && !node.getChild("LinkLabel")) continue;
    const start = node.firstChild, end = link ? link[1] : node.lastChild;
    if (!start || !end || start.to > end.from) continue;
    if (link) {
      const target = node.getChild("URL") ?? node.getChild("LinkLabel");
      const at = target?.from ?? link[2].to;
      return {from: node.from, to: node.to, left: start.to, right: end.from,
        target: EditorSelection.range(at, target?.to ?? at)};
    }
    if ((range.from >= start.to && range.to <= end.from) ||
        (range.from === node.from && range.to === node.to)) {
      return {from: node.from, to: node.to, left: start.to, right: end.from};
    }
  }
  return undefined;
}

function styleRange(state: EditorState, range: SelectionRange, [name, marker]: string[],
                    removePlaceholder = false) {
  const link = name === "Link";
  let open = marker, close = link ? "]()" : marker;
  let {from, to} = range;
  if (removePlaceholder && range.empty && from >= open.length && to + close.length <= state.doc.length &&
      state.sliceDoc(from - open.length, to + close.length) === open + close) {
    return {changes: {from: from - open.length, to: to + close.length},
      range: EditorSelection.cursor(from - open.length)};
  }
  const span = enclosing(state, range, name);
  if (span) {
    if (span.target) return {range: span.target};
    const {left, right} = span;
    if (!range.empty && (from > left || to < right)) {
      // Keep both unselected ends styled when removing the middle of a span.
      const before = state.sliceDoc(left, from), after = state.sliceDoc(to, right);
      const wrap = (s: string) => s.trim() ? s.replace(s.trim(), () => marker + s.trim() + marker) : s;
      const head = wrap(before), start = span.from + head.length;
      const insert = head + state.sliceDoc(from, to) + wrap(after);
      return {changes: {from: span.from, to: span.to, insert}, range: EditorSelection.range(start, start + to - from)};
    }
    const start = span.from + Math.max(0, from - left);
    const finish = span.from + Math.min(right, to) - left;
    return {
      changes: [{from: span.from, to: left}, {from: right, to: span.to}],
      range: EditorSelection.range(start, finish)
    };
  }
  let text = state.sliceDoc(from, to);
  if (text && !text.trim()) return {range};
  from += text.length - text.trimStart().length;
  to -= text.length - text.trimEnd().length;
  text = text.trim();
  if (name === "InlineCode" && text.includes("`")) {
    let longest = 0;
    for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
    const ticks = "`".repeat(longest + 1);
    const space = text.startsWith("`") || text.endsWith("`") ? " " : "";
    open = ticks + space;
    close = space + ticks;
  }
  const left = from + open.length;
  return {changes: {from, to, insert: open + text + close},
    range: link && text ? EditorSelection.cursor(left + text.length + 2)
      : EditorSelection.range(left, left + text.length)};
}

// A format command must never rewrite a block's delimiters. Inline styling is
// still useful inside a single table cell, but cannot straddle a column break.
const protectedBlock = /^(FencedCode|CodeBlock|Table|HorizontalRule|DisplayMath|LinkReference|HTMLBlock)$/;
// Live mode initially places the caret just after a hidden heading marker.
// Insert a new block after that heading instead of detaching its text.
export function blockInsertionPoint(state: EditorState, at: number) {
  const line = state.doc.lineAt(at);
  if (at === line.from) return at;
  for (let node: SyntaxNode | null = syntaxTree(state).resolve(at, -1); node; node = node.parent) {
    if (/^(ATX|Setext)Heading[1-6]$/.test(node.name) || protectedBlock.test(node.name))
      return state.doc.lineAt(node.to).to;
  }
  return at;
}

function context(tree: Tree, range: SelectionRange) {
  for (let node: SyntaxNode | null = tree.resolve(range.from, 1); node; node = node.parent) {
    if (node.to < range.to) continue;
    if (node.name === "TableCell") return "cell";
    if (protectedBlock.test(node.name) || node.name === "InlineMath" || node.name === "URL") return "protected";
  }
  return "text";
}

function protectedLines(state: EditorState, tree: Tree) {
  const skip = new Set<number>();
  for (const {from, to} of state.selection.ranges) {
    const first = state.doc.lineAt(from), last = state.doc.lineAt(to);
    tree.iterate({from: first.from, to: last.to, enter(node): false | void {
      if (!protectedBlock.test(node.name)) return;
      const start = Math.max(first.number, state.doc.lineAt(node.from).number);
      const end = Math.min(last.number, state.doc.lineAt(node.to).number);
      for (let i = start; i <= end; i++) skip.add(i);
      return false;
    }});
  }
  return skip;
}

// Apply inline styles per line so headings, list prefixes and blank paragraphs
// stay outside the delimiters. Keep a single selection for the next command.
function styleSelection(state: EditorState, range: SelectionRange, detail: string[], placeholder: boolean,
                        tree: Tree, skip: Set<number>) {
  const {from, to} = range, {doc} = state;
  const first = doc.lineAt(from).number, last = doc.lineAt(to).number;
  const kind = context(tree, range);
  if (kind === "protected" || (first === last && skip.has(first) && kind !== "cell")) return {range};
  if (first === last) return styleRange(state, range, detail, placeholder);
  if (detail[0] === "Link" || detail[0] === "InlineCode") return {range};
  const edits: ChangeSpec[] = [];
  for (let i = first; i <= last; i++) {
    if (skip.has(i)) continue;
    const line = doc.line(i);
    const prefix = line.text.match(/^\s*(?:(?:>\s*|#{1,6}\s+|(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?))*/)?.[0] ?? "";
    const start = Math.max(from, line.from + prefix.length);
    const end = Math.min(to, line.from + line.text.trimEnd().length);
    if (start >= end) continue;
    const edit = styleRange(state, EditorSelection.range(start, end), detail);
    if (edit.changes) edits.push(edit.changes);
  }
  const changes = state.changes(edits);
  return {changes, range: EditorSelection.range(changes.mapPos(from, -1), changes.mapPos(to, 1))};
}

const prefixes = new Map([
  ["heading1", "# "], ["heading2", "## "], ["heading3", "### "],
  ["quote", "> "], ["bullet", "- "], ["number", "1. "], ["task", "- [ ] "]
]);

function styleLines(state: EditorState, action: string, prefix: string, skip: Set<number>) {
  const {doc, selection} = state;
  const numbers = new Set<number>();
  for (const {from, to} of selection.ranges) {
    const end = doc.lineAt(Math.max(from, to - 1)).number;
    for (let i = doc.lineAt(from).number; i <= end; i++) if (!skip.has(i)) numbers.add(i);
  }
  const pattern = action === "quote" ? /^>\s?/ : action.startsWith("heading")
    ? /^#{1,6}(?:[ \t]+|$)/ : /^(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/;
  const lines = [...numbers].map(number => {
    const {from, text} = doc.line(number);
    const body = text.trimStart();
    const old = body.match(pattern)?.[0] ?? "";
    const task = /\[[ xX]\]/.test(old);
    const active = action === "task" ? task : action === "number" ? !task && /^\d/.test(old)
      : action === "bullet" ? !task && /^[-+*]/.test(old) : old.trim() === prefix.trim();
    return {at: from + text.length - body.length, old, active, empty: !body};
  }).filter(line => numbers.size === 1 || !line.empty);
  const clear = lines.every(line => line.active);
  const changes = state.changes(lines.map(({at, old, active}, i) => ({
    from: at, to: at + old.length, insert: clear ? "" : action === "number" ? (i + 1) + ". " : active ? old : prefix
  })));
  return {changes, selection: selection.map(changes, 1)};
}

// Insert before a whole top-level block. In a table cell, code fence or
// list this keeps both the selection and the original syntax intact.
function pageBreak(view: EditorView, tree: Tree) {
  const {doc, selection} = view.state;
  const line = doc.lineAt(selection.main.from);
  let at = line.from;
  const node = tree.resolve(at, 1);
  for (let block = node; block.parent; block = block.parent) at = doc.lineAt(block.from).from;
  const mark = "<!-- pagebreak -->";
  if (doc.lineAt(at).text.trim() === mark) return;
  const before = doc.sliceString(Math.max(0, at - 2), at);
  const insert = (at && before !== "\n\n" ? "\n" : "") + mark + "\n\n";
  const changes = view.state.changes({from: at, insert});
  view.dispatch({changes, selection: selection.map(changes, 1), annotations: isolateHistory.of("full"),
    scrollIntoView: true, userEvent: "input.format"});
  view.focus();
}

// Only remove an empty pair we just inserted, never two stars in existing text.
const placeholders = new WeakMap<EditorState["doc"], {action: string; pos: number}>();
export function formatText(view: EditorView, action: string) {
  const {state} = view, detail = inline.get(action), prefix = prefixes.get(action);
  if (view.compositionStarted || state.readOnly || (!detail && !prefix && action !== "pageBreak")) return false;
  const tree = ensureSyntaxTree(state, state.doc.lineAt(state.selection.ranges.at(-1)!.to).to, 80);
  if (!tree) return true;
  if (action === "pageBreak") {
    pageBreak(view, tree);
    return true;
  }
  const skip = protectedLines(state, tree);
  const last = placeholders.get(state.doc);
  const edit = detail ? state.changeByRange(range => styleSelection(state, range, detail,
    last?.action === action && last.pos === range.from, tree, skip))
    : styleLines(state, action, prefix!, skip);
  view.dispatch(edit, {annotations: isolateHistory.of("full"), scrollIntoView: true, userEvent: "input.format"});
  if (detail && state.selection.main.empty && state.doc.length < view.state.doc.length)
    placeholders.set(view.state.doc, {action, pos: view.state.selection.main.head});
  view.focus();
  return true;
}

const tools = [
  ["bold", "粗体 ⌘B", "M6 3H11a3.4 3.4 0 0 1 0 6.8H6m0 0h6a3.6 3.6 0 0 1 0 7.2H6V3"],
  ["italic", "斜体 ⌘I", "M9 3h7M4 17h7M12.5 3l-5 14"],
  ["strike", "删除线", "M15 6c0-4.5-10-4-10 0 0 2 2 3 5 4s5 1.7 5 4c0 4-10 4.5-10 0M2 10h16"],
  ["code", "行内代码", "M6 6l-4 4 4 4m8-8 4 4-4 4M12 3 8 17"],
  ["link", "链接 ⌘K", "M8 6l2-2a4.2 4.2 0 0 1 6 6l-2 2M6 8l-2 2a4.2 4.2 0 0 0 6 6l2-2M7.5 12.5l5-5"],
  ["quote", "引用", "M3 4v12M7 6h10M7 10h10M7 14h7"],
  ["bullet", "无序列表", "M3 5h.6M3 10h.6M3 15h.6M7 5h10M7 10h10M7 15h10"]
];

const toolbar = ViewPlugin.fromClass(class {
  bar = document.createElement("div");
  dismissed = false;
  constructor(readonly view: EditorView) {
    this.bar.className = "sp-format sp-glass";
    this.bar.setAttribute("role", "toolbar");
    this.bar.setAttribute("aria-label", "文本格式");
    this.bar.onmousedown = e => e.preventDefault();
    for (const [action, label, path] of tools) {
      if (action === "quote") {
        const divider = document.createElement("i");
        divider.className = "sp-divider";
        this.bar.append(divider);
      }
      const button = document.createElement("button");
      button.className = "sp-tool";
      button.dataset.action = action;
      button.title = label;
      button.setAttribute("aria-label", label);
      button.innerHTML = '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" ' +
        'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
      button.onclick = () => formatText(view, action);
      this.bar.append(button);
    }
    view.dom.append(this.bar);
    this.schedule();
  }
  update(update: ViewUpdate) {
    if (update.selectionSet || update.docChanged) this.dismissed = false;
    if (update.selectionSet || update.docChanged || update.focusChanged || update.geometryChanged ||
        searchPanelOpen(update.startState) !== searchPanelOpen(update.state)) this.schedule();
  }
  schedule() {
    const {view, bar} = this;
    const {state} = view, range = state.selection.main;
    if (this.dismissed || range.empty || !view.hasFocus || view.compositionStarted ||
        state.readOnly || searchPanelOpen(state)) {
      if (!bar.hidden) bar.hidden = true;
      return;
    }
    const kind = context(syntaxTree(state), range);
    if (kind === "protected") {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    bar.style.visibility = "hidden";
    const multiline = state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number;
    for (const b of bar.querySelectorAll("button")) {
      const detail = inline.get(b.dataset.action!);
      b.disabled = (kind === "cell" && !detail) || (multiline && (b.dataset.action === "link" || b.dataset.action === "code"));
      if (detail) b.setAttribute("aria-pressed", String(!!enclosing(state, range, detail[0])));
    }
    view.requestMeasure({
      key: this,
      read: () => {
        if (bar.hidden) return;
        const {from, to} = view.state.selection.main;
        const a = view.coordsAtPos(from, 1), b = view.coordsAtPos(to, -1);
        const bounds = view.scrollDOM.getBoundingClientRect();
        const visible = (p: typeof a) => p && p.bottom > bounds.top && p.top < bounds.bottom;
        const edge = visible(a) ? a : visible(b) ? b : null;
        if (!edge && (to < view.viewport.from || from > view.viewport.to)) return;
        const x = a && b && Math.abs(a.top - b.top) < 5 ? (a.left + b.right) / 2 : edge?.left ?? bounds.width / 2;
        const above = (a?.top ?? 0) - bar.offsetHeight - 7;
        const below = (b?.bottom ?? bounds.bottom) + 7;
        const top = visible(a) && above >= bounds.top + 4 ? above
          : visible(b) && below + bar.offsetHeight <= bounds.bottom - 5 ? below : bounds.top + 5;
        const left = Math.max(46, Math.min(x - bar.offsetWidth / 2, bounds.right - bar.offsetWidth - 6));
        return {left, top};
      },
      write: pos => {
        if (!pos || bar.hidden) return;
        Object.assign(bar.style, {left: pos.left + "px", top: pos.top + "px", visibility: "visible"});
      }
    });
  }
  destroy() { this.bar.remove(); }
}, {
  eventObservers: {
    scroll() { if (!this.bar.hidden) this.schedule(); },
    compositionstart() { this.bar.hidden = true; },
    compositionend() { this.schedule(); }
  },
  eventHandlers: {
    keydown(event) {
      if (event.key !== "Escape" || this.bar.hidden || this.bar.style.visibility === "hidden" || event.isComposing) return false;
      this.dismissed = this.bar.hidden = true;
      return true;
    }
  }
});

export const formatting: Extension = [toolbar, keymap.of([
  {key: "Mod-b", run: view => formatText(view, "bold")},
  {key: "Mod-i", run: view => formatText(view, "italic")},
  {key: "Mod-k", run: view => formatText(view, "link")}
])];
