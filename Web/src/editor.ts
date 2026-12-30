import {
  Compartment, EditorSelection, EditorState, StateEffect, StateField,
  type Extension, type Range, type Text, type Transaction
} from "@codemirror/state";
import {
  BlockType, Decoration, EditorView, keymap, layer, RectangleMarker, ViewPlugin, WidgetType,
  type DecorationSet, type LayerMarker, type ViewUpdate
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { searchPanelOpen } from "@codemirror/search";
import { prepareTable } from "./prose";
import { blockText, formulaLimit, oversizedBlock } from "./blockSource";
import { pageDirective, scanMath } from "./render";
import { attachBlockTools, blockTools } from "./blockTools";
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { tags } from "@lezer/highlight";
import type { MarkdownConfig } from "@lezer/markdown";
import { addImageHandle } from "./imageSize";
import { folding } from "./writingTools";
import { disposeCharts, showCharts } from "./charts/bridge";

type Render = (fragment: string) => Promise<string>;
type Span = { from: number; to: number };
type Edit = Span & { insert: string };
type Layer = Span & { decorations: DecorationSet; objects: DecorationSet; focused: boolean; revision: number };

// Parse before Escape so \( ... \) remains one token. InlineCode and fenced
// code already consume their contents, including any literal dollar signs.
const math: MarkdownConfig = {
  defineNodes: ["InlineMath", "DisplayMath"],
  parseInline: [{
    name: "Math", before: "Escape",
    parse(cx, next, pos) {
      if (next !== 36 && next !== 92) return -1;
      const match=scanMath(cx.slice(pos,Math.min(cx.end,pos+formulaLimit+5)),cx.char(pos-1)===36);
      if (!match) return -1;
      return cx.addElement(cx.elt(match.display?"DisplayMath":"InlineMath",pos,pos+match.length));
    }
  }]
};

// Give a fragment just the definition that belongs to its reference image.
// Use the parsed tree so an example in a code fence cannot supply the URL.
const imageDefinitions = new WeakMap<ReturnType<typeof syntaxTree>, Map<string, string>>();
function imageDefinition(state: EditorState, label: string) {
  const tree = syntaxTree(state);
  const key = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase().toUpperCase();
  let definitions = imageDefinitions.get(tree);
  if (!definitions) {
    definitions = new Map();
    for (const ref of tree.topNode.getChildren("LinkReference")) {
      const link = ref.getChild("LinkLabel");
      if (!link) continue;
      const id = key(state.sliceDoc(link.from + 1, link.to - 1));
      if (!definitions.has(id)) definitions.set(id, state.sliceDoc(ref.from, ref.to));
    }
    imageDefinitions.set(tree, definitions);
  }
  return definitions.get(key(label));
}

class FragmentWidget extends WidgetType {
  constructor(readonly source: string, readonly kind: string, readonly block: boolean,
              readonly revision: number, readonly render: Render, readonly imageLine: boolean,
              readonly lines: number, readonly definition?: string, readonly prefix = "") { super(); }

  eq(other: FragmentWidget) {
    return other.source === this.source && other.block === this.block &&
      other.revision === this.revision && other.kind === this.kind && other.imageLine === this.imageLine &&
      other.definition === this.definition && other.prefix === this.prefix;
  }

  destroy(el: HTMLElement) {
    if (this.block || this.prefix) disposeCharts(el);
  }

  toDOM(view: EditorView) {
    const el: HTMLElement = document.createElement(this.block ? "div" : "span");
    el.className = this.block ? "sp-block prose" : "sp-inline-widget";
    if (this.imageLine) el.classList.add("sp-image-line");
    if (this.prefix) el.classList.add("sp-nested-block", "prose");
    if (this.kind !== "HorizontalRule") attachBlockTools(view, el, this.source, this.kind, this.prefix);
    const note = (message: string) => {
      el.classList.add("sp-object-note");
      el.textContent = message;
      return el;
    };
    // Keep huge listings out of the highlighter and widget DOM. The toolbar
    // still receives the entire original Markdown, including hidden lines.
    if (/^(Table|FencedCode|CodeBlock)$/.test(this.kind) && oversizedBlock(this.source.length, this.lines)) {
      return note(this.kind === "Table" ? `表格 · ${this.lines} 行，请在源码模式中编辑`
        : `代码块 · ${this.lines} 行，选择“编辑”查看完整内容`);
    }
    // The same sanitized renderer supplies both preview and editor fragments.
    const render=(text:string)=>this.render(this.definition ? text + "\n\n" + this.definition : text);
    const rendered=this.prefix ? blockText(this.source,this.prefix).then(render) : render(this.source);
    const paint = (html:string) => {
      const template = document.createElement("template");
      template.innerHTML = html;
      const first = template.content.firstElementChild;
      if (!this.block && first?.tagName === "P") el.append(...Array.from(first.childNodes));
      else el.append(template.content);
      if (this.kind === "Image") {
        if (!el.querySelector("img,.image-placeholder")) return note("图片不可用");
        addImageHandle(view, el, this.source);
      } else if (this.kind === "Table") {
        const table = el.querySelector("table");
        if (!table) return note("请检查表格格式");
        void prepareTable(table).then(()=>view.requestMeasure());
      } else if (this.kind.endsWith("Math") && !el.querySelector(".katex")) {
        return note("请检查公式");
      }
      for (const error of el.querySelectorAll(".math-inline > code")) error.textContent = "请检查公式";
      if (!el.hasChildNodes()) return note("内容暂时无法显示");
      if (el.querySelector("pre[data-unsupported]")) return note("请检查图表格式");
      if (el.querySelector(".sp-diagram-source")) {
        void import("./diagrams").then(m => m.showDiagrams(el)).then(() => {
          if (el.querySelector(".sp-diagram-error")) note("请检查图表格式");
          view.requestMeasure();
        }).catch(() => { note("图表加载失败"); view.requestMeasure(); });
      }
      if (el.querySelector(".sp-chart-source")) {
        void showCharts(el, false, () => {
          view.requestMeasure();
          if (el.isConnected && el.classList.contains("sp-active")) view.plugin(blockTools)?.schedule();
        }).catch(() => {
          note("图表加载失败");
          view.requestMeasure();
        });
      }
    };
    void rendered.then(html=>{
      if (el.isConnected) { paint(html); view.requestMeasure(); }
    }).catch(()=>{ if (el.isConnected) { note("内容暂时无法显示"); view.requestMeasure(); } });
    el.addEventListener("load", () => view.requestMeasure(), true);
    if (this.kind === "HorizontalRule") el.addEventListener("click", event => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      const anchor = view.posAtDOM(el);
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
      view.focus();
    });
    return el;
  }
}

const pageNotes = new Map([
  ["sunpig:keep", "尽量同页 · 开始"], ["sunpig:endkeep", "尽量同页 · 结束"],
  ["sunpig:figure here", "图片位置 · 原位"], ["sunpig:figure top", "图片位置 · 页顶"],
  ["sunpig:figure bottom", "图片位置 · 页底"], ["sunpig:figure auto", "图片位置 · 自动"]
]);

class PageNote extends WidgetType {
  constructor(readonly text: string) { super(); }
  eq(other: PageNote) { return this.text === other.text; }
  ignoreEvent() { return false; }
  toDOM() {
    const note = document.createElement("small");
    note.className = "sp-marker";
    note.textContent = "PDF · " + this.text;
    return note;
  }
}

class ListMarker extends WidgetType {
  constructor(readonly checked?: boolean) { super(); }
  eq(other: ListMarker) { return this.checked === other.checked; }
  toDOM(view: EditorView) {
    if (this.checked === undefined) {
      const dot = document.createElement("span");
      dot.className = "sp-list-marker";
      dot.textContent = "•";
      return dot;
    }
    const box = document.createElement("input");
    box.type = "checkbox";
    box.checked = this.checked;
    box.setAttribute("aria-label", "切换任务完成状态");
    box.addEventListener("change", () => {
      const from = view.posAtDOM(box);
      if (!/^\[[ xX]\]$/.test(view.state.sliceDoc(from, from + 3))) return;
      view.dispatch({ changes: { from: from + 1, to: from + 2, insert: box.checked ? "x" : " " },
        userEvent: "input.toggleTask" });
    });
    return box;
  }
}

const inlineStyles = new Map([
  ["StrongEmphasis", "sp-strong"], ["Emphasis", "sp-em"], ["Strikethrough", "sp-strike"],
  ["InlineCode", "sp-code"], ["Link", "sp-link"], ["Autolink", "sp-link"]
]);
const hide = Decoration.replace({});
const viewport = StateEffect.define<Span>();
const focus = StateEffect.define<boolean>();
const refresh = StateEffect.define<null>();
const composed = StateEffect.define<null>();

function decorate(state: EditorState, region: Span, focused: boolean, revision: number,
                  render: Render) {
  const {doc} = state;
  const ranges: Range<Decoration>[] = [];
  const objects: Range<Decoration>[] = [];
  const lineStyle = (at: number, cls: string) =>
    ranges.push(Decoration.line({class: cls}).range(at));
  const mark = (from: number, to: number, cls: string) => {
    if (to > from) ranges.push(Decoration.mark({class: cls}).range(from, to));
  };
  const editing = (from: number, to: number) =>
    focused && state.selection.ranges.some(r => from <= r.to && to >= r.from);
  const marker = (from: number, to: number, show: boolean) => {
    if (show) mark(from, to, "sp-marker");
    else if (to > from) ranges.push(hide.range(from, to));
  };
  const eachLine = (from: number, to: number, cls: string) => {
    const end = Math.min(to, region.to);
    for (let pos = Math.max(from, region.from); pos <= end;) {
      const line = doc.lineAt(pos);
      lineStyle(line.from, cls);
      pos = line.to + 1;
    }
  };
  for (let pos = region.from; pos <= region.to;) {
    const line = doc.lineAt(pos);
    // A final empty line is an insertion point, not a gap between paragraphs.
    if (!line.length && line.to < doc.length) lineStyle(line.from, "sp-blank");
    pos = line.to + 1;
  }

  syntaxTree(state).iterate({
    ...region,
    enter(ref): false | void {
      const {from, to, name} = ref;
      if (from === to) return false;
      if (name === "CommentBlock" && ref.node.parent?.name === "Document") {
        const control = pageDirective.exec(state.sliceDoc(from, to).trim())?.[1];
        if (control === "pagebreak") lineStyle(doc.lineAt(from).from, "sp-page-break");
        const note = control && pageNotes.get(control);
        if (note && !editing(from, to)) ranges.push(Decoration.replace({widget: new PageNote(note)}).range(from, to));
        return false;
      }
      const heading = /^(ATX|Setext)Heading([1-6])$/.exec(name);
      if (heading) {
        lineStyle(doc.lineAt(from).from, "sp-h" + heading[2]);
        for (const token of ref.node.getChildren("HeaderMark")) {
          if (heading[1] === "Setext") {
            marker(Math.max(from, doc.lineAt(token.from).from - 1), token.to, editing(from, to));
          } else {
            const gap = token.from === from && /[ \t]/.test(doc.sliceString(token.to, token.to + 1));
            marker(token.from, token.to + Number(gap), editing(token.from, token.to));
          }
        }
        return;
      }
      if (name === "QuoteMark") {
        lineStyle(doc.lineAt(from).from, "sp-quote");
        marker(from, to + Number(doc.sliceString(to, to + 1) === " "), editing(from, to));
        return;
      }
      if (name === "ListMark") {
        lineStyle(doc.lineAt(from).from, "sp-list");
        if (/^[-*+]$/.test(doc.sliceString(from, to)) && !editing(from, to)) {
          const task = ref.node.nextSibling?.name === "Task";
          if (task) marker(from, to + Number(doc.sliceString(to, to + 1) === " "), false);
          else ranges.push(Decoration.replace({widget: new ListMarker()}).range(from, to));
        } else mark(from, to, "sp-list-marker");
        return;
      }
      if (name === "TaskMarker" && !editing(from, to)) {
        const checked = doc.sliceString(from + 1, from + 2) !== " ";
        ranges.push(Decoration.replace({widget: new ListMarker(checked)}).range(from, to));
        return;
      }
      if (/^(FencedCode|CodeBlock|Table|HorizontalRule|DisplayMath|InlineMath|Image)$/.test(name)) {
        const start = doc.lineAt(from), end = doc.lineAt(to);
        const rule = name === "HorizontalRule";
        // Lezer starts indented listings after their leading whitespace.
        const left = /^(FencedCode|CodeBlock|Table)$/.test(name) && ref.node.parent?.name === "Document"
          ? start.from : from;
        const wholeLine = start.from === left && end.to === to;
        // Preserve the initial list bullet or quote outside the widget. Only
        // strip continuation prefixes we can put back exactly after editing.
        let prefix = "";
        if (left > start.from && end.to === to && /^(FencedCode|Table|DisplayMath)$/.test(name)) {
          const lead = doc.sliceString(start.from, left).replace(/(?:[-+*]|\d+[.)])(?=\s)/g, m => " ".repeat(m.length));
          if (/^[> \t]+$/.test(lead) && doc.sliceString(left, to).split("\n").every((s, i) => !i || s.startsWith(lead)))
            prefix = lead;
        }
        const inline = !!prefix || name === "InlineMath" || name === "Image" || (name === "DisplayMath" && !wholeLine);
        // Don't swallow the rest of a document while the opening fence or
        // image destination is still being typed.
        let definition: string | undefined;
        let ready = !rule || !editing(from, to);
        if (name === "FencedCode") ready = ref.node.getChildren("CodeMark").length === 2;
        if (name === "Image" && ref.node.getChildren("LinkMark").length !== 4) {
          const label = ref.node.getChild("LinkLabel");
          const id = label && label.to - label.from > 2 ? doc.sliceString(label.from + 1, label.to - 1)
            : doc.sliceString(from + 2, (label?.from ?? to) - 1);
          definition = imageDefinition(state, id);
          ready = !!definition || !!label;
        }
        if (ready && (wholeLine || inline)) {
          const block = !inline;
          const widget = new FragmentWidget(doc.sliceString(left, to), name, block, revision,
            render, name === "Image" && wholeLine, end.number - start.number + 1, definition, prefix);
          const range = Decoration.replace({block, widget}).range(left, to);
          ranges.push(range);
          if (!rule) objects.push(range);
        } else if (name === "FencedCode" || name === "CodeBlock" || name === "Table") {
          eachLine(from, to, "sp-fence");
        } else if (name === "HorizontalRule") {
          lineStyle(start.from, "sp-rule");
        }
        return false;
      }
      const cls = inlineStyles.get(name);
      if (!cls) return;
      const show = editing(from, to);
      const tokens = ref.node.getChildren(name === "InlineCode" ? "CodeMark" :
        name === "Strikethrough" ? "StrikethroughMark" :
        name === "Link" || name === "Autolink" ? "LinkMark" : "EmphasisMark");
      if (name === "Link" && tokens.length < 4 && !ref.node.getChild("LinkLabel")) return;
      if (tokens.length >= 2) {
        const [open, close] = tokens;
        marker(from, open.to, show);
        mark(open.to, close.from, cls);
        marker(close.from, to, show);
      }
    }
  });
  return {decorations: Decoration.set(ranges, true), objects: Decoration.set(objects, true)};
}

function buffered(doc: Text, from: number, to: number): Span {
  const first = Math.max(1, doc.lineAt(from).number - 32);
  const last = Math.min(doc.lines, doc.lineAt(to).number + 32);
  return {from: doc.line(first).from, to: doc.line(last).to};
}

// Atomic ranges cover native cursor motion, but commands, restoring a source
// selection, and a newly completed Markdown token can put a caret inside one.
function outsideObjects(selection: EditorSelection, objects: DecorationSet) {
  function edge(pos: number, end: boolean) {
    objects.between(pos, pos, (from, to) => {
      if (from < pos && pos < to) pos = end ? to : from;
    });
    return pos;
  }
  const ranges = selection.ranges.map(range => {
    const from = edge(range.from, range.empty), to = range.empty ? from : edge(range.to, true);
    if (from === range.from && to === range.to) return range;
    return range.anchor === range.from ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
  });
  if (ranges.some((range, i) => range !== selection.ranges[i])) {
    return EditorSelection.create(ranges, selection.mainIndex);
  }
}

// Keep ordinary typing and pastes at a block edge on their own line. A first
// Backspace/Delete selects the object, so a single keystroke cannot erase it.
function protectObjects(tr: Transaction, objects: DecorationSet) {
  const deleting = tr.isUserEvent("delete.backward") || tr.isUserEvent("delete.forward");
  if (!deleting && !tr.isUserEvent("input.type") && !tr.isUserEvent("input.paste") &&
      !tr.isUserEvent("input.drop") && !tr.isUserEvent("input.block")) return;
  const separators: {from: number; insert: string}[] = [];
  let select: EditorSelection | undefined;
  tr.changes.iterChanges((from, to, start, end, text) => {
    objects.between(from - 1, to + 1, (left, right, decoration) => {
      if (left < to && right > from) {
        if (from > left || to < right || (deleting && from === left && to === right &&
            tr.startState.selection.main.empty)) select = EditorSelection.single(left, right);
        return;
      }
      if (!decoration.spec.block) return;
      // A paragraph immediately after a table parses as another row.
      // Indented code likewise needs a blank line after a paragraph.
      const after = from >= right, kind = decoration.spec.widget.kind;
      const gap = after ? from - right : left - to;
      const needed = (after ? kind === "Table" : kind === "CodeBlock") ? 2 : 1;
      if (gap >= needed) return;
      const at = after ? start : end;
      const near = after ? tr.newDoc.sliceString(at, at + needed - gap)
        : tr.newDoc.sliceString(Math.max(0, at - needed + gap), at);
      const breaks = after ? /^\n*/.exec(near)![0] : /\n*$/.exec(near)![0];
      if (breaks.length === near.length) return;
      if (!text.length) select = EditorSelection.single(after ? right : left);
      else separators.push({from: at, insert: "\n".repeat(needed - gap - breaks.length)});
    });
  });
  if (select) return {selection: select, scrollIntoView: true};
  if (separators.length) return [tr, {changes: separators, sequential: true}];
}

// Height-changing replacements must be provided directly by an editor
// state field. A view plugin only reports when its buffered window runs out.
function liveLayer(render: Render) {
  let composing = false, pendingCommit = false;
  const layer = StateField.define<Layer>({
    create(state) {
      const span = buffered(state.doc, 0, state.doc.line(Math.min(state.doc.lines, 64)).to);
      return {...span, focused: false, revision: 0, ...decorate(state, span, false, 0, render)};
    },
    update(prev, tr) {
      let {focused, revision} = prev;
      let from = tr.changes.mapPos(prev.from, -1), to = tr.changes.mapPos(prev.to, 1);
      // WebKit can deliver the last edit after compositionend. Keep mapping
      // decorations until the next frame, including across back-to-back IMEs.
      if (composing || pendingCommit) {
        // Preserve asynchronous code highlighting and image refresh requests.
        if (tr.effects.some(e => e.is(refresh))) revision++;
        if (!tr.docChanged && revision === prev.revision) return prev;
        return {...prev, from, to, revision, decorations: prev.decorations.map(tr.changes),
          objects: prev.objects.map(tr.changes)};
      }
      // A paste into a blank document may have mapped the old viewport
      // across the entire file. Start near the caret until measured again.
      if (tr.docChanged && tr.newDoc.lineAt(to).number - tr.newDoc.lineAt(from).number > 512) {
        const head = tr.newSelection.main.head;
        ({from, to} = buffered(tr.newDoc, head, head));
      }
      for (const effect of tr.effects) {
        if (effect.is(viewport)) ({from, to} = effect.value);
        else if (effect.is(focus)) focused = effect.value;
        else if (effect.is(refresh)) revision++;
      }
      if (!tr.docChanged && !tr.selection && !tr.effects.some(e => e.is(composed)) &&
          from === prev.from && to === prev.to &&
          focused === prev.focused && revision === prev.revision &&
          syntaxTree(tr.state) === syntaxTree(tr.startState)) return prev;
      return {from, to, focused, revision, ...decorate(tr.state, {from, to}, focused, revision, render)};
    },
    provide: field => [
      EditorView.decorations.from(field, data => data.decorations),
      EditorView.atomicRanges.of(view => view.state.field(field).objects)
    ]
  });
  const watcher = ViewPlugin.fromClass(class {
    frame = 0;
    constructor(readonly view: EditorView) { this.schedule(); }
    update(update: ViewUpdate) {
      if (update.viewportChanged || update.docChanged || update.focusChanged) this.schedule();
    }
    finishComposition() {
      if (!composing) return;
      composing = false;
      pendingCommit = true;
      this.schedule();
    }
    schedule() {
      if (composing || this.frame) return;
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        const {view} = this;
        if (composing) return;
        const region = view.state.field(layer);
        const {from, to} = view.viewport;
        const effects: StateEffect<unknown>[] = [];
        if (pendingCommit || from < region.from || to > region.to) {
          effects.push(viewport.of(buffered(view.state.doc, from, to)));
        }
        if (pendingCommit) {
          pendingCommit = false;
          effects.push(composed.of(null));
        }
        if (view.hasFocus !== region.focused) effects.push(focus.of(view.hasFocus));
        if (effects.length) view.dispatch({effects});
      });
    }
    destroy() {
      cancelAnimationFrame(this.frame);
      composing = pendingCommit = false;
    }
  }, {
    eventObservers: {
      compositionstart() { composing = true; },
      compositionend() { this.finishComposition(); },
      blur() { this.finishComposition(); }
    }
  });
  const guard = EditorState.transactionFilter.of(tr => {
    const old = tr.startState.field(layer, false)?.objects;
    if (old?.size && tr.docChanged && (!composing || tr.isUserEvent("input.type.compose.start"))) {
      const protectedEdit = protectObjects(tr, old);
      if (protectedEdit) return protectedEdit;
    }
    // Find can select its first match in the same turn it requests source mode.
    if (composing || pendingCommit || (!old && !tr.reconfigured) || searchPanelOpen(tr.state)) return tr;
    const objects = tr.state.field(layer, false)?.objects;
    const selection = objects?.size && outsideObjects(tr.newSelection, objects);
    return selection ? [tr, {selection, sequential: true}] : tr;
  });
  // CodeMirror skips block widgets during vertical navigation. Let the arrow
  // keys stop on a rendered object once, after traversing any wrapped text.
  function stopAtBlock(view: EditorView, forward: boolean) {
    const {state} = view, {main} = state.selection;
    if (!main.empty || state.selection.ranges.length > 1 || view.compositionStarted) return false;
    const line = view.lineBlockAt(main.head);
    const edge = forward ? line.to + 1 : line.from - 1;
    let block = false;
    state.field(layer).objects.between(edge, edge, (_, __, value) => { block = value.spec.block; });
    if (!block) return false;
    const next = view.moveVertically(main, forward);
    if (forward ? next.head < edge : next.head > edge) return false;
    const cursor = EditorSelection.cursor(edge, forward ? 1 : -1, undefined, next.goalColumn);
    view.dispatch({selection: EditorSelection.create([cursor]), userEvent: "select", scrollIntoView: true});
    return true;
  }
  const arrows = keymap.of([
    {key: "ArrowDown", run: view => stopAtBlock(view, true)},
    {key: "ArrowUp", run: view => stopAtBlock(view, false)}
  ]);
  return {guard, extensions: [EditorView.editorAttributes.of({class: "sp-live"}), layer, watcher, arrows, blockTools]};
}

// Most text lines have enough leading to share with the caret. Only solid
// edges at the insertion column (a quote rule, a widget, etc.) block it.
function solidEdge(row: Element | null, x: number) {
  if (!row) return;
  let edge: Element | null = row;
  if (row.matches(".sp-block")) {
    edge = row.firstElementChild;
    if (edge?.matches(".math-block")) edge = edge.querySelector(".katex-html");
  } else if (!row.matches(".sp-quote, .sp-fence")) {
    edge = row.firstElementChild;
    // Hidden Markdown delimiters can put empty spans and buffers before
    // the first painted inline code span or image.
    while (edge?.matches('.cm-widgetBuffer, span[contenteditable="false"]:empty')) {
      edge = edge.nextElementSibling;
    }
    if (edge?.matches(".sp-inline-widget")) edge = edge.firstElementChild;
    else if (!edge?.matches(".sp-code")) return;
  }
  const box = edge?.getBoundingClientRect();
  if (box && box.width && box.height && box.left < x + 1 && box.right > x - 1) return box;
}

function fitBlank(view: EditorView, pos: number, top: number, height: number, scale: number) {
  const {node} = view.domAtPos(pos);
  const line = (node instanceof Element ? node : node.parentElement)?.closest(".sp-blank");
  if (!line) return {top, height};
  const x = line.getBoundingClientRect().left;
  const above = solidEdge(line.previousElementSibling, x);
  const below = solidEdge(line.nextElementSibling, x);
  if (!above && !below) return {top, height};

  // Convert viewport bounds to layer coordinates. Keep a pixel clear of
  // painted edges. Borrow unused leading on the opposite side before clipping.
  const origin = view.scrollDOM.getBoundingClientRect().top - view.scrollDOM.scrollTop * view.scaleY;
  const upper = above ? above.bottom - origin + 1 : pos === 0 ? top
    : Math.min(top, (view.coordsAtPos(pos - 1, -1)?.bottom ?? Infinity) - origin + 1);
  const lower = below ? below.top - origin - 1
    : Math.max(top + height, (view.coordsAtPos(pos + 1, 1)?.top ?? -Infinity) - origin - 1);
  const min = Math.ceil(upper * scale) / scale, max = Math.floor(lower * scale) / scale;
  height = Math.min(height, max - min);
  return {top: Math.max(min, Math.min(top, max - height)), height};
}

// Move the existing element without changing layout on each IME update.
class InsertionMarker implements LayerMarker {
  constructor(readonly left: number, readonly top: number, readonly height: number) {}
  eq(old: LayerMarker): boolean {
    return old instanceof InsertionMarker &&
      old.left === this.left && old.top === this.top && old.height === this.height;
  }
  draw() {
    const el = document.createElement("div");
    el.className = "sp-caret";
    this.update(el);
    return el;
  }
  update(el: HTMLElement, old?: LayerMarker) {
    if (!(old instanceof InsertionMarker) || old.height !== this.height) el.style.height = this.height + "px";
    el.style.transform = `translate(${this.left}px, ${this.top}px)`;
    return true;
  }
}

// WebKit's native caret can grow to the full line box on a soft wrap.
// Measure just the insertion point in CodeMirror's existing layout pass.
// Leave the editable DOM, native selection and IME marked text untouched.
const insertionCaret = layer({
  above: true,
  class: "sp-caret-layer",
  update(update, dom) {
    const moved = update.docChanged || update.selectionSet;
    if (moved && !update.view.compositionStarted) dom.classList.toggle("sp-restart");
    return moved || update.focusChanged || update.viewportChanged;
  },
  markers(view) {
    const {state, viewport} = view;
    const range = state.selection.main;
    if (!view.hasFocus || !range.empty || state.readOnly || !state.facet(EditorView.editable) ||
        range.head < viewport.from || range.head > viewport.to) return [];
    if (view.lineBlockAt(range.head).widget instanceof FragmentWidget) return [];
    const rect = RectangleMarker.forRange(view, "sp-caret", range)[0];
    if (!rect || rect.height <= 0) return [];

    const scale = view.dom.ownerDocument.defaultView?.devicePixelRatio || 1;
    const snap = (value: number) => Math.round(value * scale) / scale;
    let height = Math.round(rect.height);
    let top = snap(rect.top + (rect.height - height) / 2);
    if (!view.compositionStarted && range.head < state.doc.length &&
        state.doc.lineAt(range.head).length === 0) {
      ({top, height} = fitBlank(view, range.head, top, height, scale));
    }
    return height > 0 ? [new InsertionMarker(snap(rect.left) - 1, top, height)] : [];
  }
});

// Keep Markdown's emphasis, heading and link styles identical across appearances.
const source = [
  folding, EditorView.editorAttributes.of({class: "sp-source"}),
  syntaxHighlighting(HighlightStyle.define(defaultHighlightStyle.specs, {themeType: "light"})),
  syntaxHighlighting(HighlightStyle.define([
    ...defaultHighlightStyle.specs.filter(rule => !rule.color),
    {tag: [tags.meta, tags.comment], color: "#a1a9b4"},
    {tag: [tags.atom, tags.url, tags.contentSeparator, tags.labelName], color: "#79b8ff"},
    {tag: [tags.literal, tags.string], color: "#9ecbff"},
    {tag: [tags.escape, tags.invalid], color: "#fdaeb7"}
  ], {themeType: "dark"}))
];

export function createEditor(parent: HTMLElement, initial: string,
                             onChange: (changes: Edit[]) => void, renderBlock: Render,
                             tools: Extension) {
  const mode = new Compartment();
  const appearance = new Compartment();
  const live = liveLayer(renderBlock);
  let isLive = true, dark = false;
  function syncAppearance() {
    if (view.compositionStarted || view.state.facet(EditorView.darkTheme) === dark) return;
    view.dispatch({effects: appearance.reconfigure(EditorView.darkTheme.of(dark))});
  }
  function makeState(doc: string) {
    // Start inside the title, so the first keystroke edits its text rather
    // than breaking a hidden heading prefix at the start of the document.
    const anchor = isLive ? (/^#{1,6}[ \t]/.exec(doc)?.[0].length ?? 0) : 0;
    return EditorState.create({doc, selection: {anchor}, extensions: [
      markdown({base: markdownLanguage, extensions: math, completeHTMLTags: false}),
      history(), tools, insertionCaret, EditorView.lineWrapping, live.guard, mode.of(isLive ? live.extensions : source),
      EditorView.scrollMargins.of(() => ({bottom: 48})),
      appearance.of(EditorView.darkTheme.of(dark)),
      EditorView.domEventObservers({
        // A final CodeMirror update may still see compositionStarted. Use the
        // input events themselves so the caret resumes blinking after commit.
        compositionstart(_, editor) { editor.scrollDOM.classList.add("sp-composing"); },
        blur(_, editor) { editor.scrollDOM.classList.remove("sp-composing"); },
        compositionend(_, editor) {
          editor.scrollDOM.classList.remove("sp-composing");
          // Let WebKit finish the pending IME edit before replacing highlight spans.
          if (editor.state.facet(EditorView.darkTheme) !== dark) requestAnimationFrame(syncAppearance);
        }
      }),
      EditorView.contentAttributes.of({spellcheck: "false", "aria-label": "Markdown 编辑区"}),
      keymap.of([...historyKeymap, ...defaultKeymap, indentWithTab]),
      EditorView.updateListener.of(update => {
        if (!update.docChanged) return;
        // Old-document UTF-16 offsets, ascending; the native mirror applies
        // them in reverse order so adjacent edits don't shift one another.
        const edits: Edit[] = [];
        update.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
          edits.push({from, to, insert: inserted.toString()});
        });
        onChange(edits);
      })
    ]});
  }
  const view = new EditorView({state: makeState(initial), parent});
  function targetLine(line: number) {
    const {doc} = view.state;
    return doc.line(Math.max(1, Math.min(doc.lines, Math.trunc(line) || 1)));
  }
  // A live table is a single editor widget. Its rows carry fragment-local
  // source lines. Use the mounted row geometry for both scroll directions.
  function tableAt(from: number) {
    const {node, offset} = view.domAtPos(from);
    const widget = node.childNodes[offset];
    return widget instanceof HTMLElement && widget.matches(".sp-block") ?
      widget.querySelector<HTMLTableElement>(":scope > table") : null;
  }
  let rowFrame = 0;
  function alignRow(target: ReturnType<typeof targetLine>) {
    if (rowFrame) cancelAnimationFrame(rowFrame);
    if (!isLive || !target.text.includes("|")) return;
    const doc = view.state.doc;
    // CodeMirror applies scrollIntoView after its own measure callbacks.
    // Read the final widget position once that scroll has been applied.
    rowFrame = requestAnimationFrame(() => {
      rowFrame = 0;
      if (view.state.doc !== doc || !isLive) return;
      const block = view.lineBlockAt(target.from);
      if (block.type !== BlockType.WidgetRange) return;
      const line = target.number - doc.lineAt(block.from).number + 1;
      const row = tableAt(block.from)?.querySelector('tr[data-line="' + line + '"]');
      if (!row) return;
      const offset = row.getBoundingClientRect().top - view.scrollDOM.getBoundingClientRect().top -
        view.documentPadding.top;
      if (Math.abs(offset) >= 1) view.scrollDOM.scrollTop += offset;
    });
  }
  return {
    view,
    setDark(on: boolean) {
      dark = on;
      syncAppearance();
    },
    setLive(on: boolean, preserveScroll = true) {
      if (on === isLive) return;
      isLive = on;
      const change = mode.reconfigure(on ? live.extensions : source);
      view.dispatch({effects: preserveScroll ? [change, view.scrollSnapshot()] : change});
    },
    replace(text: string) {
      view.setState(makeState(text));
      view.scrollDOM.scrollTop = 0;
    },
    refresh() { if (isLive) view.dispatch({effects: refresh.of(null)}); },
    goToLine(line: number) {
      const target = targetLine(line);
      view.dispatch({effects: EditorView.scrollIntoView(target.from, {y: "start", yMargin: 0})});
      alignRow(target);
    },
    jumpToLine(line: number) {
      const target = targetLine(line);
      const prefix = /^ {0,3}#{1,6}(?:[ \t]+|$)/.exec(target.text);
      const anchor = target.from + (prefix?.[0].length ?? 0);
      view.dispatch({
        selection: {anchor},
        effects: EditorView.scrollIntoView(anchor, {y: "start", yMargin: 0})
      });
      view.focus();
      alignRow(target);
    },
    firstLine() {
      // Measuring a line can flush a pending scrollIntoView. Use the resulting
      // offset when a layout switch immediately follows an outline jump.
      const top = () => Math.max(0, view.scrollDOM.scrollTop - view.documentPadding.top);
      const y = top();
      let block = view.lineBlockAtHeight(y);
      const measured = top();
      if (measured !== y) block = view.lineBlockAtHeight(measured);
      const doc = view.state.doc;
      const line = doc.lineAt(block.from);
      if (block.type === BlockType.WidgetRange) {
        const table = tableAt(block.from);
        if (table) {
          const edge = view.scrollDOM.getBoundingClientRect().top + view.documentPadding.top + 1;
          for (const row of table.rows)
            if (row.dataset.line && row.getBoundingClientRect().bottom > edge)
              return line.number + Number(row.dataset.line) - 1;
        }
      }
      // CodeMirror can expose part of the blank separator above the caret
      // when typing or undoing at the top edge. Keep that heading in view.
      if (measured > 0 && line.number < doc.lines && !line.text.trim()) return line.number + 1;
      return line.number;
    }
  };
}
