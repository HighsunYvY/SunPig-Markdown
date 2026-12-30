import { ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { notice, openTableEditor } from "./table";
import { updateImage } from "./imageSize";
import { blockParts } from "./blockSource";
import { editBlock } from "./blockEdit";
import { copyIcons, copyText, divider, floatingToolbar, toolButton } from "./toolbar";

type Target = { el: HTMLElement; source: string; kind: string; prefix: string };
const objects = new WeakMap<HTMLElement, Target>();
const presetPixels = (column: number, percent: number) => Math.round(column * percent / 100);
const label = (kind: string) => kind === "Table" ? "表格" : kind === "Image" ? "图片" :
  kind.endsWith("Math") ? "公式" : "代码";
const paths = {
  edit: "M4 12 13 3q1-1 2 0l2 2q1 1 0 2l-9 9-5 1zM12 5l3 3",
  palette: "M10 2a8 8 0 1 0 0 16c1.4 0 2.1-1.3 1.4-2.5S11.1 13 13 13h1.5C19.8 13 19.4 2 10 2ZM6 10h.2M8 6.5h.2M12.1 6.5h.2M14.5 9.5h.2",
  below: "M3 4h14M3 8h9M3 14h6m5-3v6m-3-3h6",
  left: "M3 4h14M3 8h9M3 12h14M3 16h9",
  center: "M3 4h14M6 8h8M3 12h14M6 16h8",
  right: "M3 4h14M8 8h9M3 12h14M8 16h9",
  reset: "M5 5a7 7 0 1 1-1 9M4 2v5h5"
};

function position(view: EditorView, {el, source}: Target) {
  if (!view.contentDOM.contains(el)) return;
  const from = view.posAtDOM(el);
  if (view.state.sliceDoc(from, from + source.length) === source) return from;
}

function edit(view: EditorView, target: Target, cell?: HTMLTableCellElement) {
  const from = position(view, target);
  if (from === undefined) return;
  const {kind, source, prefix} = target;
  if (kind === "Table") openTableEditor(view, from, source, cell, prefix);
  else if (kind !== "Image") editBlock(view, from, source, kind, prefix);
  if (document.querySelector("dialog:modal")) view.plugin(blockTools)?.choose();
}

export function attachBlockTools(view: EditorView, el: HTMLElement, source: string, kind: string, prefix: string) {
  const target = {el, kind, source, prefix};
  objects.set(el, target);
  el.classList.add("sp-object");
  el.addEventListener("pointerenter", e => {
    if (!e.buttons) view.plugin(blockTools)?.hover(target);
  });
  el.addEventListener("pointerleave", () => view.plugin(blockTools)?.hover());
  el.addEventListener("click", e => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || (e.target as Element).closest("button,input,a")) return;
    const anchor = position(view, target);
    if (anchor === undefined) return;
    e.preventDefault();
    view.dispatch({selection: {anchor}});
    view.focus();
    view.plugin(blockTools)?.choose(target);
    if (e.detail === 2) edit(view, target, (e.target as Element).closest<HTMLTableCellElement>("td,th") ?? undefined);
  });
}

// One toolbar per editor, outside the editable DOM. Resolve positions on use
// since CodeMirror may reuse widgets after changes earlier in the document.
export const blockTools = ViewPlugin.fromClass(class {
  bar = floatingToolbar("sp-object-tools");
  current?: Target;
  chart?: HTMLElement;
  closePalette?: () => void;
  pointer?: Target;
  timer = 0;
  frame = 0;
  dismissed = true;
  constructor(readonly view: EditorView) {
    const {bar} = this;
    bar.onpointerenter = () => clearTimeout(this.timer);
    bar.onpointerleave = () => this.hover();
    bar.addEventListener("focusout", () => this.schedule());
    view.dom.append(bar);
  }

  hover(target?: Target) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.pointer = target;
      this.schedule();
    }, 160);
  }

  choose(target?: Target, dismissed = !target) {
    clearTimeout(this.timer);
    this.pointer = target;
    this.dismissed = dismissed;
    this.schedule();
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet) this.closePalette?.();
    if (update.focusChanged && this.bar.contains(document.activeElement)) return;
    if (update.selectionSet || update.docChanged || update.focusChanged) {
      this.choose(undefined, !update.view.hasFocus || update.view.compositionStarted);
    } else if (update.geometryChanged || update.viewportChanged) this.schedule();
  }

  selected() {
    const {view} = this;
    if (view.compositionStarted || view.state.readOnly || document.querySelector("dialog:modal")) return;
    if (this.closePalette && this.current?.el.isConnected) return this.current;
    const {main, ranges} = view.state.selection;
    if (ranges.length !== 1) return;
    if (main.empty && this.pointer?.el.isConnected) return this.pointer;
    if (this.dismissed || !view.hasFocus && !this.bar.contains(document.activeElement)) return;
    for (const el of view.contentDOM.querySelectorAll<HTMLElement>(".sp-object")) {
      const target = objects.get(el);
      if (!target) continue;
      const from = view.posAtDOM(el), to = from + target.source.length;
      if (main.empty ? main.head >= from && main.head <= to : main.from === from && main.to === to)
        return target;
    }
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      const target = this.selected();
      const {view, bar} = this;
      const chart = target?.kind === "FencedCode"
        ? target.el.querySelector<HTMLElement>("figure.sp-chart:has(.sp-plot svg)") ?? undefined : undefined;
      if (target !== this.current || chart !== this.chart) {
        this.closePalette?.();
        this.current?.el.classList.remove("sp-active");
        this.current = target;
        this.chart = chart;
        // Release handlers holding the previous widget and its Markdown.
        bar.replaceChildren();
        if (target) this.render(target);
      }
      if (!target) { bar.hidden = true; return; }
      const bounds = view.scrollDOM.getBoundingClientRect();
      const box = (target.el.querySelector(".sp-image") ?? target.el).getBoundingClientRect();
      bar.hidden = box.bottom <= bounds.top || box.top >= bounds.bottom || bounds.width < 48;
      if (bar.hidden) { this.closePalette?.(); return; }
      // Resizing the column changes the presets without replacing the widget.
      if (target.kind === "Image") {
        const column = view.contentDOM.clientWidth;
        const stored = Number(target.el.querySelector("img")?.getAttribute("width"));
        for (const button of bar.querySelectorAll<HTMLButtonElement>("[data-percent]")) {
          const pressed = String(stored === presetPixels(column, Number(button.dataset.percent)));
          if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
        }
      }
      bar.style.maxWidth = bounds.width - 16 + "px";
      bar.classList.toggle("compact", bounds.width < 340);
      const above = box.top - bar.offsetHeight - 7;
      const top = above >= bounds.top + 5 ? above :
        box.bottom + 7 + bar.offsetHeight < bounds.bottom ? box.bottom + 7 : bounds.top + 5;
      const left = Math.min(bounds.right - 8 - bar.offsetWidth,
        Math.max(bounds.left + 8, (box.left + box.right - bar.offsetWidth) / 2));
      bar.style.left = Math.round(left) + "px";
      bar.style.top = Math.round(top) + "px";
    });
  }

  render(target: Target) {
    const {view, bar} = this, {kind, el, source} = target;
    const name = label(kind);
    el.classList.add("sp-active");
    bar.scrollLeft = 0;
    bar.scrollTop = 0;
    bar.setAttribute("aria-label", name + "工具");
    const button = (name: string, action: (from: number) => void, path?: string, text?: string) => {
      const b = toolButton(name, path, 16);
      if (text) b.append(text);
      b.onclick = () => {
        const from = position(view, target);
        if (from === undefined || view.compositionStarted) return;
        view.focus();
        action(from);
      };
      bar.append(b);
      return b;
    };
    if (kind === "Image") {
      const image = el.querySelector("img");
      if (image && el.querySelector(".sp-image-handle")) {
        // Resolve the preset against the current column when clicked. The
        // stored Markdown width stays in pixels after the column is resized.
        for (const percent of [50, 75, 100]) {
          const b = button("调整为正文宽度的 " + percent + "%", from => {
            const width = presetPixels(view.contentDOM.clientWidth, percent);
            if (width) updateImage(view, from, source, {width});
          }, undefined, percent + "%");
          b.dataset.percent = String(percent);
        }
        button("恢复原始大小", from => updateImage(view, from, source, {width: null}), paths.reset);
        if (el.classList.contains("sp-image-line")) {
          bar.append(divider());
          const alignments = {left: "左对齐", center: "居中", right: "右对齐"};
          for (const align of ["left", "center", "right"] as const) {
            const selected = image.dataset.align === align;
            button(alignments[align], from => updateImage(view, from, source, {align: selected ? null : align}),
              paths[align]).setAttribute("aria-pressed", String((image.dataset.align ?? "center") === align));
          }
        }
      }
    } else {
      const title = "编辑" + name;
      button(title, () => edit(view, target), paths.edit, title);
      const figure = this.chart;
      if (figure) {
        bar.setAttribute("aria-label","图表工具");
        const trigger = toolButton("图表配色",paths.palette,16);
        trigger.append("配色");
        trigger.setAttribute("aria-haspopup","menu");
        trigger.setAttribute("aria-expanded","false");
        trigger.onkeydown = event => {
          if (event.key === "ArrowDown") { event.preventDefault(); trigger.click(); }
        };
        trigger.onclick = async () => {
          if (this.closePalette) { this.closePalette(); view.focus(); return; }
          const from = position(view,target);
          if (from === undefined || view.compositionStarted || view.state.readOnly) return;
          const done = () => { this.closePalette = undefined; this.schedule(); };
          this.closePalette = done;
          try {
            const {openPalette} = await import("./charts/paletteMenu");
            if (this.closePalette !== done) return;
            if (!trigger.isConnected || position(view,target) !== from) { done(); return; }
            this.closePalette = openPalette(view,trigger,figure,from,source,target.prefix,done);
          } catch {
            done();
            notice(view,"配色菜单加载失败，请重试。");
          }
        };
        bar.append(trigger);
      }
    }
    const markup = kind === "Table" || kind === "Image";
    const copy = button("复制" + name + (markup ? " Markdown" : kind.endsWith("Math") ? " LaTeX" : ""),
      async () => {
        const ok = await copyText((await blockParts(source, kind, target.prefix)).body);
        const icon = copy.querySelector("path")!;
        icon.setAttribute("d", ok ? copyIcons.done : copyIcons.error);
        setTimeout(() => icon.setAttribute("d", copyIcons.copy), 1300);
      }, copyIcons.copy);
    if (el.classList.contains("sp-block") || el.classList.contains("sp-image-line")) {
      button("在下方插入段落", from => {
        const end = from + source.length;
        // Separate the new paragraph from both the object and any following
        // paragraph. In particular a table absorbs non-empty adjacent lines.
        const gap = /^\n*/.exec(view.state.sliceDoc(end, end + 4))![0].length;
        const needed = end + gap === view.state.doc.length ? 2 : 4;
        const insert = "\n".repeat(Math.max(0, needed - gap));
        view.dispatch({changes: {from: end, insert}, selection: {anchor: end + 2},
          userEvent: "input.insertParagraph", annotations: isolateHistory.of("full"), scrollIntoView: true});
      }, paths.below);
    }
  }

  destroy() {
    this.closePalette?.();
    cancelAnimationFrame(this.frame);
    clearTimeout(this.timer);
    this.current?.el.classList.remove("sp-active");
    this.bar.remove();
  }
}, {
  eventObservers: {
    scroll() { if (this.current) this.schedule(); },
    compositionstart() { this.choose(); }
  },
  eventHandlers: {
    keydown(event) {
      if (event.isComposing || this.bar.hidden || !this.current) return false;
      if (event.key === "Escape") { this.choose(); return true; }
      if (event.key === "F2" && this.current.kind !== "Image") {
        edit(this.view, this.current);
        return true;
      }
      return false;
    }
  }
});
