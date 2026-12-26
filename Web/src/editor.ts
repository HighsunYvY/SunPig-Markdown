import {
  Compartment, EditorState, StateEffect, StateField,
  type Extension, type Range, type Text
} from "@codemirror/state";
import {
  Decoration, EditorView, keymap, layer, RectangleMarker, ViewPlugin, WidgetType,
  type DecorationSet, type LayerMarker, type ViewUpdate
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { prepareTable } from "./prose";
import { attachTableEditor } from "./table";
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { tags } from "@lezer/highlight";
import type { MarkdownConfig } from "@lezer/markdown";
import { addImageHandle } from "./imageSize";
import { folding } from "./writingTools";
import { disposeCharts, showCharts } from "./charts/bridge";

type Render = (fragment: string) => string;
type Span = { from: number; to: number };
export type Edit = Span & { insert: string };
type Layer = Span & { decorations: DecorationSet; focused: boolean; revision: number };

// Parse before Escape so \( ... \) remains one token. InlineCode and fenced
// code already consume their contents, including any literal dollar signs.
const math: MarkdownConfig = {
  defineNodes: ["InlineMath", "DisplayMath"],
  parseInline: [{
    name: "Math", before: "Escape",
    parse(cx, next, pos) {
      if (next !== 36 && next !== 92) return -1;
      const dollar = next === 36;
      const second = cx.char(pos + 1);
      if (!dollar && second !== 40 && second !== 91) return -1;
      const display = dollar ? second === 36 : second === 91;
      const start = pos + (dollar && !display ? 1 : 2);
      const end = dollar ? (display ? "$$" : "$") : (display ? "\\]" : "\\)");
      if (dollar && !display && (cx.char(pos - 1) === 36 || /\s/.test(cx.slice(start, start + 1)))) return -1;
      // Limit lookahead for a half-written formula in a very long paragraph.
      for (let p = start; p < Math.min(cx.end, start + 16384); p++) {
        const ch = cx.char(p);
        if (!display && ch === 10) break;
        if (ch === end.charCodeAt(0) && cx.slice(p, p + end.length) === end) {
          if (p === start) return -1;
          if (dollar && !display && (cx.char(p + 1) === 36 ||
            /\s/.test(cx.slice(p - 1, p)) || /\d/.test(cx.slice(p + 1, p + 2)))) return -1;
          return cx.addElement(cx.elt(display ? "DisplayMath" : "InlineMath", pos, p + end.length));
        }
        if (ch === 92) p++;
      }
      return -1;
    }
  }]
};

class FragmentWidget extends WidgetType {
  constructor(readonly source: string, readonly block: boolean,
              readonly revision: number, readonly render: Render, readonly altEnd?: number,
              readonly table = false) { super(); }

  eq(other: FragmentWidget) {
    return other.source === this.source && other.block === this.block &&
      other.revision === this.revision && other.altEnd === this.altEnd && other.table === this.table;
  }

  destroy(el: HTMLElement) {
    if (this.block) disposeCharts(el);
  }

  toDOM(view: EditorView) {
    const el: HTMLElement = document.createElement(this.block ? "div" : "span");
    el.className = this.block ? "sp-block prose" : "sp-inline-widget";
    // The same sanitized renderer supplies both preview and editor fragments.
    const template = document.createElement("template");
    template.innerHTML = this.render(this.source);
    const first = template.content.firstElementChild;
    if (!this.block && first?.tagName === "P") el.append(...Array.from(first.childNodes));
    else el.append(template.content);
    if (!el.hasChildNodes()) el.textContent = this.source;
    if (this.block && el.querySelector(".sp-diagram-source")) {
      void import("./diagrams").then(m => m.showDiagrams(el)).then(() => view.requestMeasure())
        .catch(() => { el.textContent = this.source; view.requestMeasure(); });
    }
    if (this.block && el.querySelector(".sp-chart-source")) {
      void showCharts(el, false, () => view.requestMeasure()).catch(() => {
        el.textContent = this.source;
        view.requestMeasure();
      });
    }
    if (this.table) {
      const table = el.querySelector("table");
      if (table) prepareTable(table);
      attachTableEditor(view, el, this.source);
    }
    if (this.altEnd !== undefined) addImageHandle(view, el, this.source, this.altEnd);
    el.addEventListener("load", () => view.requestMeasure(), true);
    el.addEventListener("click", event => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey) return;
      event.preventDefault();
      // Use the widget's current position, even after edits earlier in the file.
      const offset = this.altEnd !== undefined ? 2 : !this.block && this.source.startsWith("$") ? 1
        : !this.block && this.source.startsWith("\\(") ? 2 : 0;
      const anchor = view.posAtDOM(el) + offset;
      view.dispatch({ selection: { anchor }, scrollIntoView: true });
      view.focus();
    });
    return el;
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
                  render: Render): DecorationSet {
  const {doc} = state;
  const ranges: Range<Decoration>[] = [];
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
      if (name === "CommentBlock" && ref.node.parent?.name === "Document" &&
          state.sliceDoc(from, to).trim() === "<!-- pagebreak -->") {
        lineStyle(doc.lineAt(from).from, "sp-page-break");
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
        const wholeLine = start.from === from && end.to === to;
        const inline = (name === "InlineMath" || name === "Image") && start.number === end.number;
        // Keep text positions at both edges even when an image occupies a line.
        const block = wholeLine && !inline;
        // Retain native viewport layout for very large code listings and tables.
        // A caret directly beside inline math or an image is outside the widget.
        const close = name === "Image" && ref.node.getChild("URL")
          ? ref.node.getChildren("LinkMark")[1] : undefined;
        const active = close || name === "InlineMath" ? editing(from + 1, to - 1) : editing(from, to);
        if (!active && (block || inline) && to - from <= 65536 && end.number - start.number <= 250) {
          const widget = new FragmentWidget(doc.sliceString(from, to), block, revision, render,
            close ? close.from - from : undefined, name === "Table");
          ranges.push(Decoration.replace({block, widget}).range(from, to));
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
  return Decoration.set(ranges, true);
}

function buffered(doc: Text, from: number, to: number): Span {
  const first = Math.max(1, doc.lineAt(from).number - 32);
  const last = Math.min(doc.lines, doc.lineAt(to).number + 32);
  return {from: doc.line(first).from, to: doc.line(last).to};
}

// Height-changing replacements must be provided directly by an editor
// state field. A view plugin only reports when its buffered window runs out.
function liveLayer(render: Render) {
  let composing = false, pendingCommit = false;
  const layer = StateField.define<Layer>({
    create(state) {
      const span = buffered(state.doc, 0, state.doc.line(Math.min(state.doc.lines, 64)).to);
      return {...span, focused: false, revision: 0, decorations: decorate(state, span, false, 0, render)};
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
        return {...prev, from, to, revision, decorations: prev.decorations.map(tr.changes)};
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
      const decorations = decorate(tr.state, {from, to}, focused, revision, render);
      return {from, to, decorations, focused, revision};
    },
    provide: field => EditorView.decorations.from(field, data => data.decorations)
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
  return [EditorView.editorAttributes.of({class: "sp-live"}), layer, watcher];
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
      history(), tools, insertionCaret, EditorView.lineWrapping, mode.of(isLive ? live : source),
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
  return {
    view,
    setDark(on: boolean) {
      dark = on;
      syncAppearance();
    },
    setLive(on: boolean, preserveScroll = true) {
      if (on === isLive) return;
      isLive = on;
      const change = mode.reconfigure(on ? live : source);
      view.dispatch({effects: preserveScroll ? [change, view.scrollSnapshot()] : change});
    },
    replace(text: string) {
      view.setState(makeState(text));
      view.scrollDOM.scrollTop = 0;
    },
    refresh() { if (isLive) view.dispatch({effects: refresh.of(null)}); },
    goToLine(line: number) {
      const pos = targetLine(line).from;
      view.dispatch({effects: EditorView.scrollIntoView(pos, {y: "start", yMargin: 0})});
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
    },
    firstLine() {
      const y = Math.max(0, view.scrollDOM.scrollTop - view.documentPadding.top);
      return view.state.doc.lineAt(view.lineBlockAtHeight(y).from).number;
    }
  };
}
