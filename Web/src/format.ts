import { compute } from "./layoutBridge";
import { divider, floatingToolbar, toolButton } from "./toolbar";
import {
  EditorSelection, type ChangeSpec, type Extension, type EditorState, type SelectionRange
} from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { Tree, SyntaxNode } from "@lezer/common";
import { isolateHistory } from "@codemirror/commands";
import { searchPanelOpen } from "@codemirror/search";
import { layoutBlocks } from "./render";

// Toolbar actions and CodeMirror key bindings can return before the native
// edit plan arrives. Track the entire edit through its final dispatch.
const pendingEdits = new WeakMap<EditorView, Set<Promise<unknown>>>();
export function trackEdit<T>(view: EditorView, edit: Promise<T>) {
  let pending = pendingEdits.get(view);
  if (!pending) pendingEdits.set(view, pending = new Set());
  pending.add(edit);
  return edit.finally(() => { pending.delete(edit); });
}
export async function waitForEdits(view: EditorView) {
  const pending = pendingEdits.get(view);
  while (pending?.size) await Promise.all(pending);
}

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
        target: [at,target?.to ?? at]};
    }
    if ((range.from >= start.to && range.to <= end.from) ||
        (range.from === node.from && range.to === node.to)) {
      return {from: node.from, to: node.to, left: start.to, right: end.from};
    }
  }
  return undefined;
}

type NativeEdit = {changes:ChangeSpec[];range?:[number,number]};
function describeRange(state:EditorState, range:SelectionRange, [name,marker]:string[], removePlaceholder=false) {
  const {from,to} = range;
  const span = enclosing(state,range,name);
  const close = name === "Link" ? "]()" : marker;
  return {from,to,span,text:state.sliceDoc(from,to),
    before:span && from>span.left ? state.sliceDoc(span.left,from) : undefined,
    after:span && to<span.right ? state.sliceDoc(to,span.right) : undefined,
    placeholder:removePlaceholder && range.empty && from>=marker.length && to+close.length<=state.doc.length
      ? state.sliceDoc(from-marker.length,to+close.length) : undefined};
}

// A format command must never rewrite a block's delimiters. Inline styling is
// still useful inside a single table cell, but cannot straddle a column break.
const protectedBlock = /^(FencedCode|CodeBlock|Table|HorizontalRule|DisplayMath|LinkReference|HTMLBlock|CommentBlock)$/;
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

async function styleSelections(state:EditorState, action:string, detail:string[], tree:Tree, skip:Set<number>) {
  const {doc,selection}=state, last=placeholders.get(doc);
  const multi:{from:number;to:number;lines:{from:number;text:string}[]}[]=[];
  const groups=selection.ranges.map(range=>{
    const {from,to}=range, kind=context(tree,range);
    const first=doc.lineAt(from).number, end=doc.lineAt(to).number;
    if (kind==="protected") return [];
    if (first===end) {
      if (skip.has(first) && kind!=="cell") return [];
      return [describeRange(state,range,detail,last?.action===action && last.pos===from)];
    }
    const lines=[];
    for (let i=first;i<=end;i++) if (!skip.has(i)) {
      const {from,text}=doc.line(i);
      lines.push({from,text});
    }
    multi.push({from,to,lines});
    return multi.length-1;
  });
  const targets=multi.length ? await compute<[number,number][][]>("styleTargets",{action,selections:multi}) : [];
  return groups.map(group=>typeof group==="number" ? targets[group].map(([a,b])=>
    describeRange(state,EditorSelection.range(a,b),detail)) : group);
}

const prefixes = new Set(["heading1","heading2","heading3","quote","bullet","number","task"]);

function selectedLines(state:EditorState,skip:Set<number>) {
  const {doc, selection} = state;
  const numbers = new Set<number>();
  for (const {from, to} of selection.ranges) {
    const end = doc.lineAt(Math.max(from, to - 1)).number;
    for (let i = doc.lineAt(from).number; i <= end; i++) if (!skip.has(i)) numbers.add(i);
  }
  return [...numbers].map(number=>{
    const {from,text} = doc.line(number);
    return {from,text};
  });
}

type Insertion = {changes:ChangeSpec[]; anchor?:number};
export async function writeSelection(view:EditorView, action:string, path?:string, at?:number) {
  const {state} = view, {doc,selection} = state;
  if (state.readOnly || !state.facet(EditorView.editable) || view.compositionStarted) return;
  const from = at ?? (path ? selection.main.to : selection.main.from), to = at ?? selection.main.to;
  let insertion = from;
  const blocks: {name:string; from:number; to:number; end:number; top:boolean; closed:boolean; complete:boolean}[] = [];
  if (action.startsWith("chart.")) {
    const through = doc.line(Math.min(doc.lines,doc.lineAt(to).number+1)).to;
    const tree = ensureSyntaxTree(state,through);
    if (!tree) throw Error("正在解析文档，请稍后再试。");
    tree.iterate({from,to,enter(n) {
      if (!/^(FencedCode|CodeBlock|DisplayMath|Table|HTMLBlock)$/.test(n.name)) return;
      if (from===to || n.to>from && n.from<to) blocks.push({
        name:n.name,from:n.from,to:n.to,end:doc.lineAt(n.to).to,top:n.node.parent?.name==="Document",
        closed:n.node.getChildren("CodeMark").length===2,complete:n.to!==tree.length || tree.length===doc.length
      });
      return false;
    }});
    insertion = blocks[0]?.end ?? from;
  }
  if (from===to && action!=="formula" && action!=="footnote" && action!=="pageBreak")
    insertion=blockInsertionPoint(state,insertion);
  const result=await compute<Insertion>("write",{action,source:doc.toString(),from,to,insertion,path,blocks});
  if (!result.changes.length || view.state.doc!==doc || !view.state.selection.eq(selection) ||
      view.state.readOnly || !view.state.facet(EditorView.editable) || view.compositionStarted ||
      ["read","pdf"].includes(document.documentElement.dataset.mode??"")) return;
  const changes=state.changes(result.changes);
  view.dispatch({changes,selection:result.anchor==null ? selection.map(changes,1) : {anchor:result.anchor},
    annotations:isolateHistory.of("full"),scrollIntoView:true,userEvent:"input.format"});
  view.focus();
}

// Resolve the top-level block before inserting a break inside a table, list or fence.
function pageBreak(view:EditorView,tree:Tree) {
  const {doc,selection}=view.state;
  let at=doc.lineAt(selection.main.from).from;
  for (let block=tree.resolve(at,1);block.parent;block=block.parent) at=doc.lineAt(block.from).from;
  void trackEdit(view,writeSelection(view,"pageBreak",undefined,at));
}

// Operate on full Markdown blocks, even for a partial selection. Control lines
// and their one spacer are a single undo step. Never rewrite image syntax.
export async function layoutCommand(view: EditorView, action: string) {
  const {state} = view, {doc, selection} = state;
  if (state.readOnly || view.compositionStarted) return;
  if (selection.ranges.length !== 1) return "请选中一段连续的内容。";
  const range = selection.main;
  const start = doc.lineAt(range.from).number, end = doc.lineAt(Math.max(range.from, range.to - 1)).number;
  const {blocks, groups} = await layoutBlocks(doc.toString());
  if (view.state.doc !== doc || !view.state.selection.eq(selection) || view.compositionStarted || view.state.readOnly) return;
  const edits = await compute<ChangeSpec[]>("layoutEdit",{source:doc.toString(),action,start,end,blocks,groups});
  if (view.state.doc !== doc || !view.state.selection.eq(selection) || view.compositionStarted || view.state.readOnly) return;
  if (!edits.length) return;
  const changes = state.changes(edits);
  const from = changes.mapPos(range.from, 1), to = range.empty ? from : changes.mapPos(range.to, -1);
  const [anchor, head] = range.anchor <= range.head ? [from, to] : [to, from];
  view.dispatch({changes, selection: {anchor, head}, annotations: isolateHistory.of("full"),
    scrollIntoView: true, userEvent: "input.format"});
  view.focus();
}

// Only remove an empty pair we just inserted, never two stars in existing text.
const placeholders = new WeakMap<EditorState["doc"], {action: string; pos: number}>();
export function formatText(view: EditorView, action: string) {
  const {state} = view, detail = inline.get(action), prefix = prefixes.has(action);
  if (view.compositionStarted || state.readOnly || (!detail && !prefix && action !== "pageBreak")) return false;
  const tree = ensureSyntaxTree(state, state.doc.lineAt(state.selection.ranges.at(-1)!.to).to, 80);
  if (!tree) return true;
  if (action === "pageBreak") {
    pageBreak(view, tree);
    return true;
  }
  const skip = protectedLines(state, tree);
  void trackEdit(view, applyStyle(view,state,action,detail,tree,skip));
  return true;
}

async function applyStyle(view:EditorView,state:EditorState,action:string,detail:string[]|undefined,tree:Tree,skip:Set<number>) {
  const groups = detail ? await styleSelections(state,action,detail,tree,skip) : [];
  const plans = await compute<NativeEdit[]>("textStyle",detail
    ? {action,selections:groups.flat()} : {action,lines:selectedLines(state,skip)});
  if (view.state.doc !== state.doc || !view.state.selection.eq(state.selection) || view.compositionStarted || view.state.readOnly) return;
  let index = 0, offset = 0;
  const changes = detail ? null : state.changes(plans[0].changes);
  const edit = changes ? {changes,selection:state.selection.map(changes,1)} : state.changeByRange(range=>{
    const count = groups[index++].length;
    if (!count) return {range};
    const edits = plans.slice(offset,offset+count);
    offset += count;
    const change = state.changes(edits.flatMap(e=>e.changes));
    const next = count === 1 && state.doc.lineAt(range.from).number===state.doc.lineAt(range.to).number
      ? edits[0].range : [change.mapPos(range.from,-1),change.mapPos(range.to,1)];
    return {changes:change,range:next ? EditorSelection.range(next[0],next[1]) : range};
  });
  view.dispatch(edit, {annotations: isolateHistory.of("full"), scrollIntoView: true, userEvent: "input.format"});
  if (detail && state.selection.main.empty && state.doc.length < view.state.doc.length)
    placeholders.set(view.state.doc, {action, pos: view.state.selection.main.head});
  view.focus();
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
  bar = floatingToolbar("sp-format");
  dismissed = false;
  constructor(readonly view: EditorView) {
    this.bar.setAttribute("aria-label", "文本格式");
    for (const [action, label, path] of tools) {
      if (action === "quote") this.bar.append(divider());
      const button = toolButton(label, path, 17, 1.7);
      button.dataset.action = action;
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
