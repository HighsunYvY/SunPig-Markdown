import type { EditorView } from "@codemirror/view";
import type { PDFLayout } from "./layout";
import { renderPrint, type LayoutPlan } from "./print";
import { renderDocument } from "./render";
import { markupKeys, preceding } from "./preview";
import { compute } from "./layoutBridge";
import { headerHeight, size, type Band, type PageAnchor } from "./pageBreaks";
import "./proof.css";

type Box = { element: HTMLElement; top: number; left: number; bottom: number; width: number };
const px = (n: number) => n + "px";
const div = (name: string) => {
  const node = document.createElement("div");
  node.className = name;
  return node;
};

// A 200-page data table must not be cloned for every visible sheet. Keep
// its header and fixed column definitions, then copy only the intersecting
// rows plus one neighbor on each side to preserve collapsed border geometry.
function tableWindow(table: HTMLTableElement, origin: number) {
  if (table.tBodies.length !== 1 || table.tFoot || !table.tHead || getComputedStyle(table).tableLayout !== "fixed")
    return;
  const body = table.tBodies[0];
  const rows = Array.from(body.rows);
  if (rows.length < 64 || body.querySelector("[rowspan]")) return;
  const boxes = rows.map(row => {
    const box = row.getBoundingClientRect();
    return { row, top: box.top - origin, bottom: box.bottom - origin };
  });
  return (band: Band) => {
    const clone = table.cloneNode(false) as HTMLTableElement;
    for (const child of table.children) {
      if (child !== body) clone.append(child.cloneNode(true));
    }
    const section = body.cloneNode(false) as HTMLTableSectionElement;
    const start = Math.max(0, preceding(boxes, box => box.bottom < band.top));
    for (let i = start; i < boxes.length; i++) {
      section.append(boxes[i].row.cloneNode(true));
      if (boxes[i].top >= band.bottom) break;
    }
    clone.append(section);
    return { clone, offset: boxes[start].top - boxes[0].top };
  };
}

type ZoomFocus = { horizontal: number; page: number; gap: number; offset: number };
const sheetGap = 16;

function sheetBoxes(article: HTMLElement) {
  const origin = article.getBoundingClientRect();
  return [...article.children]
    .map(element => {
      const rect = element.getBoundingClientRect();
      return {
        element: element as HTMLElement,
        top: rect.top - origin.top,
        bottom: rect.bottom - origin.top,
        left: rect.left - origin.left,
        width: rect.width,
      };
    })
    .filter(b => b.bottom > b.top);
}

// Measurement and cloning must visit exactly the same intersecting blocks.
function* clippedBoxes(boxes: Box[], band: Band) {
  const start = preceding(boxes, box => box.bottom <= band.top + 0.49) + 1;
  for (let j = start; j < boxes.length && boxes[j].top < band.bottom - 0.49; j++) yield boxes[j];
}

export class Sheets {
  private strip = div("sp-proof-pages");
  private scale = 1;
  private offsets = [0];
  private pageTop(i:number) { return this.offsets[i] ?? 0; }
  private pageAt(y:number) {
    return Math.min(this.plan.slices.length-1, Math.max(0, preceding(this.offsets,v=>v<=y)));
  }
  private pageWidth(index:number) { return this.plan.slices[index].limit ? this.height : this.width; }
  private pageHeight(index:number) { return this.plan.slices[index].limit ? this.width : this.height; }
  private viewportWidth = 0;
  private stripWidth = 0;
  private pinch?: { id: number; focus: ZoomFocus };
  private clipped?: { requested: number; actual: number };
  private width: number;
  private height: number;
  private buffer: Map<number, HTMLElement>;
  private boxes: Box[];
  private tables = new Map<HTMLElement, ReturnType<typeof tableWindow>>();
  private visibleStart = -1;
  private visibleEnd = -1;
  private singleIndex?: number;
  private resize: ResizeObserver;
  constructor(
    private reader: HTMLElement,
    private article: HTMLElement,
    private layout: PDFLayout,
    private plan: LayoutPlan,
    private zoom: number,
    center = 0,
    boxes = sheetBoxes(article),
    reuse = new Map<number, HTMLElement>(),
    initialLine = 1
  ) {
    const unit = plan.width / layout.widthMM;
    this.width = unit * layout.sheetWidth;
    this.height = unit * layout.sheetHeight;
    this.boxes = boxes;
    this.buffer = reuse;
    for (const sheet of reuse.values()) this.strip.append(sheet);
    const origin = article.getBoundingClientRect();
    for (const { element } of this.boxes) {
      if (element instanceof HTMLTableElement) this.tables.set(element, tableWindow(element, origin.top));
    }
    this.strip.setAttribute("aria-label", "分页预览，单击编辑，双击回到原文");
    this.strip.dataset.mode = "pdf";
    this.strip.dataset.pdf = layout.style;
    reader.append(this.strip);
    this.strip.addEventListener("click", e => {
      const link = (e.target as Element).closest("a");
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      const href = link.getAttribute("href") ?? "";
      if (!href.startsWith("#")) return;
      let id: string;
      try {
        id = decodeURIComponent(href.slice(1));
      } catch {
        return;
      }
      const y = this.plan.targets.find(t => t.id === id)?.y;
      if (y === undefined) return;
      const index = this.plan.slices.findLastIndex(s => s.top <= Math.round(y));
      this.moveToPage(Math.max(index, 0));
    });
    this.fit({ horizontal: center, page: this.location(initialLine)?.page ?? 0, gap: 0, offset: 0 });
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(reader);
    reader.addEventListener("scroll", this.scroll, { passive: true });
  }
  // Fraction of the sheet width from its center, independent of paper size.
  horizontalFocus(x = this.viewportWidth / 2) {
    return (this.reader.scrollLeft + x - this.stripWidth / 2) / (this.width * this.scale);
  }
  // When all the pages fit into a narrow pane, WebKit clamps scrollTop to
  // zero. Retain the intended page until the user scrolls or zooms.
  private scrollTo(requested: number) {
    this.reader.scrollTop = Math.round(requested);
    const actual = this.reader.scrollTop;
    this.clipped = requested > actual + 1 ? { requested, actual } : undefined;
  }
  private readingTop() {
    const actual = this.reader.scrollTop;
    return this.clipped?.actual === actual ? this.clipped.requested : actual;
  }
  private focus(x: number, y: number, resize = false): ZoomFocus {
    const point = (resize ? this.readingTop() : this.reader.scrollTop) + y;
    const page = this.singleIndex === undefined ? this.pageAt(point) : this.singleIndex;
    const within = point - (this.singleIndex===undefined ? this.pageTop(page) : 0);
    return {
      horizontal: this.horizontalFocus(x), page,
      gap: Math.min(within, sheetGap), offset: Math.max(0, within - sheetGap) / this.scale
    };
  }
  setZoom(factor: number, x = this.reader.clientWidth / 2, y = this.reader.clientHeight / 2, id = 0) {
    // A whole pinch shares one paper coordinate, avoiding cumulative rounding
    // when WebKit quantizes the scroll offset after each gesture event.
    if (!id || this.pinch?.id !== id) this.pinch = { id, focus: this.focus(x, y) };
    this.zoom = factor;
    this.fit(this.pinch.focus, x, y);
  }
  private fit(focus = this.focus(this.viewportWidth / 2, 0, true), x = this.reader.clientWidth / 2, y = 0) {
    const width = this.reader.clientWidth;
    const gutters = Math.min(30, width * 0.2);
    const widest = this.plan.quality.widePages ? this.height : this.width;
    const scale = this.zoom * Math.min(1.5, Math.max(1, width - gutters) / widest);
    // A taller window can reveal more pages without changing their scale.
    if (this.scale === scale && this.viewportWidth === width) {
      if (this.clipped) this.scrollTo(this.clipped.requested);
      return this.draw();
    }

    // Keep the point under the gesture stationary. Only the paper scales,
    // so the gap above each sheet stays fixed. Resizing anchors the top edge.
    this.viewportWidth = width;
    this.stripWidth = Math.max(width, widest * scale + gutters);
    this.scale = scale;
    this.offsets=[0];
    this.plan.slices.forEach((_,i)=>this.offsets.push(this.pageTop(i)+Math.ceil(scale*this.pageHeight(i))+sheetGap));
    this.strip.style.width = px(this.stripWidth);
    this.arrange();
    this.reader.scrollLeft = Math.round(this.stripWidth / 2 + focus.horizontal * this.width * scale - x);
    this.scrollTo((this.singleIndex===undefined ? this.pageTop(focus.page) : 0) + focus.gap + focus.offset * scale - y);
    this.draw();
  }
  private arrange() {
    const i=this.singleIndex;
    this.strip.style.height=px((i===undefined ? this.offsets.at(-1)! : this.pageTop(i+1)-this.pageTop(i))+sheetGap);
    for (const [i, sheet] of this.buffer) this.place(sheet, i);
  }
  // Keep the full plan and page labels even when only one sheet is mounted.
  setSinglePage(active: boolean) {
    if (active === (this.singleIndex !== undefined)) return;
    const page = this.currentPage;
    this.singleIndex = active ? page : undefined;
    this.arrange();
    this.moveToPage(page);
  }
  private place(sheet: HTMLElement, index: number) {
    sheet.style.top = px((this.singleIndex === undefined ? this.pageTop(index) : 0) + sheetGap);
    sheet.style.left = px((this.stripWidth - this.pageWidth(index) * this.scale) / 2);
    sheet.style.transform = "scale(" + this.scale + ")";
  }
  private top(anchor: PageAnchor) {
    return this.pageTop(anchor.page) - this.pageTop(this.singleIndex ?? 0) + anchor.offset * this.scale;
  }
  get currentPage() {
    if (this.singleIndex !== undefined) return this.singleIndex;
    const top=this.readingTop();
    return this.pageAt(top+Math.min(this.pageHeight(this.pageAt(top))*this.scale,this.reader.clientHeight)/2);
  }
  moveToPage(index: number) {
    if (this.singleIndex !== undefined) { this.singleIndex = index; this.arrange(); }
    this.scrollTo(this.singleIndex === undefined ? this.pageTop(index) : 0);
    this.draw();
  }
  private location(line: number) {
    const {source, anchors} = this.plan;
    const i = preceding(source, index => anchors[index].line <= line);
    return i < 0 ? undefined : anchors[source[i]];
  }
  move(line: number) {
    const anchor = this.location(line);
    if (this.singleIndex !== undefined) { this.singleIndex = anchor?.page ?? 0; this.arrange(); }
    this.scrollTo(anchor ? this.top(anchor) : 0);
    // Mount the reading position even if WebKit defers the scroll event.
    this.draw();
    return anchor;
  }
  line() {
    // Keep the editor on the same source line while the paper fits on screen.
    const edge = this.readingTop() + Math.max(1, Math.min(4, 4 * this.scale));
    const i = preceding(this.plan.anchors, a => this.top(a) <= edge);
    return this.plan.anchors[i]?.line ?? 1;
  }
  // WebKit coalesces scroll events itself. Do the range check
  // directly, even when an occluded window has suspended animation frames.
  private scroll = () => {
    if (this.clipped?.actual !== this.reader.scrollTop) this.clipped = undefined;
    this.draw();
  };
  private draw() {
    const y = this.reader.scrollTop;
    const start = this.singleIndex ?? Math.max(0, this.pageAt(y) - 1);
    const end = this.singleIndex === undefined
      ? Math.min(this.plan.slices.length, this.pageAt(y + this.reader.clientHeight) + 2)
      : start + 1;
    if (start === this.visibleStart && end === this.visibleEnd) return;
    this.visibleStart = start;
    this.visibleEnd = end;
    for (const [i, sheet] of this.buffer)
      if (i < start || i >= end) {
        sheet.remove();
        this.buffer.delete(i);
      }
    for (let i = start; i < end; i++)
      if (!this.buffer.has(i)) {
        const sheet = this.page(i);
        this.buffer.set(i, sheet);
        this.strip.append(sheet);
      }
  }
  async reusable(article: HTMLElement, boxes: Box[], layout: PDFLayout, plan: LayoutPlan) {
    // Send handles to exact DOM strings. No HTML, image bytes or mutable
    // chart state needs to cross the native boundary to compare two sheets.
    const key = markupKeys();
    const snapshot = (paper: HTMLElement, items: Box[], style: PDFLayout, data: LayoutPlan) => ({
      style:key(JSON.stringify([style.style, style.format, style.info, style.sheetWidth, style.sheetHeight,
        style.widthMM, data.width, data.slices.length === 1, (paper.cloneNode(false) as HTMLElement).outerHTML])),
      sheets:[...this.buffer.keys()].flatMap(index => {
        const slice = data.slices[index];
        if (!slice || slice.notes?.length) return [];
        const bands = slice.header ? [slice.header, slice] : [slice];
        const boxes = bands.flatMap(band => Array.from(clippedBoxes(items, band), ({element, ...bounds}) => {
          const dynamic = element.matches("table,figure") || element.querySelector("img,svg,canvas,video,table");
          return {...bounds,id:dynamic ? undefined : key(element.outerHTML)};
        }));
        return [{...slice, index, boxes}];
      })
    });
    const indices = await compute<number[]>("sheets", {
      previous:snapshot(this.article, this.boxes, this.layout, this.plan), next:snapshot(article, boxes, layout, plan)
    });
    const reuse = new Map<number, HTMLElement>();
    for (const i of indices) {
      const sheet = this.buffer.get(i);
      if (sheet) reuse.set(i, sheet);
    }
    return reuse;
  }
  page(index: number) {
    const f = this.layout.format!;
    const unit = this.plan.width / this.layout.widthMM;
    const sheet = div("sp-sheet print-body");
    const slice = this.plan.slices[index];
    sheet.dataset.line = String(slice.line);
    sheet.setAttribute("aria-label", "第 " + (index + 1) + " 页");
    const bodyWidth=this.plan.width+this.pageWidth(index)-this.width;
    sheet.style.width = px(this.pageWidth(index));
    sheet.style.height = px(this.pageHeight(index));
    this.place(sheet, index);
    const x = f.margins.left * unit,
      y = f.margins.top * unit;
    const clip = (band: Band, top: number) => {
      const viewport = div("sp-cut");
      Object.assign(viewport.style, {
        left: px(x),
        top: px(top),
        width: px(bodyWidth),
        height: px(size(band)),
      });
      const body = this.article.cloneNode(false) as HTMLElement;
      for (const b of clippedBoxes(this.boxes, band)) {
        const portion = this.tables.get(b.element)?.(band);
        const clone = portion?.clone ?? (b.element.cloneNode(true) as HTMLElement);
        const zoom = parseFloat(clone.style.zoom) || 1;
        Object.assign(clone.style, {
          position: "absolute",
          margin: "0",
          top: px((b.top - band.top + (portion?.offset ?? 0)) / zoom),
          left: px(b.left / zoom),
          width: px(b.width / zoom),
        });
        clone.removeAttribute("id");
        clone.querySelectorAll("[id]:not(svg,svg *)").forEach(el => el.removeAttribute("id"));
        body.append(clone);
      }
      viewport.append(body);
      sheet.append(viewport);
    };
    const head = headerHeight(slice.header);
    if (slice.header) clip(slice.header, y + head - size(slice.header));
    clip(slice, y + head);
    if (slice.notes?.length) {
      let edge=this.pageHeight(index)-f.margins.bottom*unit-(slice.reserve??0);
      const line=div("sp-sheet-rule");
      Object.assign(line.style,{position:"absolute",left:px(x),top:px(edge+4),width:px(bodyWidth*.23),borderTop:".5pt solid #444"});
      for (const note of slice.notes) { clip(note,edge); edge+=size(note); }
      sheet.append(line);
    }
    if (slice.kind === "cover") return sheet;
    const running = (
      value: string,
      mid: number,
      alignment: "left" | "center" | "right",
      width = bodyWidth,
      folio = false
    ) => {
      if (!value) return;
      const text = div("sp-sheet-label");
      Object.assign(text.style, { left: px(x), top: px(mid), width: px(width), textAlign: alignment });
      if (folio && slice.kind) text.style.fontSize = "11pt";
      text.textContent = value;
      sheet.append(text);
    };
    if (slice.header?.continuation) running(slice.header.continuation,y+12,"center");
    if (slice.footer) {
      const bottom = y+head+size(slice);
      running("续下页",bottom+11,"right");
      const rule = div("sp-sheet-rule");
      Object.assign(rule.style,{position:"absolute",left:px(x),top:px(bottom),width:px(bodyWidth),height:"0.8pt",background:"black"});
      sheet.append(rule);
    }
    const number =
      f.pageNumber !== "hidden" &&
      !(f.hideFirst && index === 0) &&
      !(f.pageNumber === "automatic" && this.layout.style === "original" && this.plan.slices.length === 1);
    const centered =
      f.pageNumber === "center" || (f.pageNumber === "automatic" && this.layout.style === "academic");
    const margin = f.margins.bottom * unit;
    const pt = unit * 25.4 / 72;
    const foot = this.pageHeight(index) - (slice.kind ? Math.min(16 * unit, margin * 16 / 30, margin - 11 * pt) + 4 * pt : margin / 2);
    const header = this.layout.info?.header ?? "";
    const pageHeader = slice.kind ? header.trim() : header;
    if (!slice.kind) {
      running(pageHeader, y / 2, "left");
    } else if (pageHeader) {
      const rule = div("sp-sheet-rule");
      const ruleY = y - Math.min(8 * unit, Math.max(pt, y - 16 * pt));
      Object.assign(rule.style, {position:"absolute", left:px(x), top:px(ruleY), width:px(bodyWidth),
        borderTop:".5pt solid black"});
      sheet.append(rule);
      running(pageHeader, ruleY - 9 * pt, "center");
    }
    running(
      this.layout.info?.footer || "",
      foot,
      "left",
      number ? (centered ? bodyWidth / 2 - 32 : bodyWidth - 74) : bodyWidth
    );
    if (number) running(slice.label ?? String(index + 1), foot, centered ? "center" : "right", bodyWidth, true);
    return sheet;
  }
  dispose() {
    this.resize.disconnect();
    this.reader.removeEventListener("scroll", this.scroll);
    this.strip.remove();
    this.buffer.clear();
  }
}

export class Proof {
  private serial = 0;
  private zoom = 1;
  private stage?: HTMLElement;
  private sheets?: Sheets;
  private hints = div("sp-guide-layer");
  private badge = div("sp-proof-badge");
  private pageCount?: number;
  private transitions: PageAnchor[] = [];
  private sizing: ResizeObserver;
  private frame = 0;
  private marks = false;
  private facing = false;
  private rendered?: EditorView["state"]["doc"];
  get current() { return !!this.sheets && this.rendered === this.view.state.doc; }
  constructor(
    private view: EditorView,
    private reader: HTMLElement,
  ) {
    this.hints.setAttribute("aria-hidden", "true");
    view.dom.append(this.hints, this.badge);
    this.sizing = new ResizeObserver(this.scroll);
    this.sizing.observe(view.scrollDOM);
    this.sizing.observe(view.contentDOM);
    view.scrollDOM.addEventListener("scroll", this.scroll, { passive: true });
  }
  line() {
    return this.sheets?.line();
  }
  setZoom(factor: number, x?: number, y?: number, id?: number) {
    if (factor === this.zoom) return;
    this.zoom = factor;
    this.sheets?.setZoom(factor, x, y, id);
  }
  move(line: number) {
    this.sheets?.move(line);
  }
  private scroll = () => {
    if (!this.frame)
      this.frame = requestAnimationFrame(() => {
        this.frame = 0;
        this.drawHints();
      });
  };
  private drawHints() {
    this.hints.replaceChildren();
    if (!this.marks || this.pageCount === undefined) return;
    const { doc } = this.view.state;
    const first = this.view.lineBlockAtHeight(
      Math.max(0, this.view.scrollDOM.scrollTop - this.view.documentPadding.top)
    ).from;
    const at = doc.lineAt(first).number;
    const i = preceding(this.transitions, a => a.line <= at);
    this.badge.textContent = (this.transitions[i]?.page ?? 0) + 1 + " / " + this.pageCount + " 页";
    let last = -30;
    for (let n = Math.max(i, 0); n < this.transitions.length; n++) {
      const { line, page } = this.transitions[n];
      if (line > doc.lines) break;
      const y =
        this.view.lineBlockAt(doc.line(line).from).top +
        this.view.documentPadding.top -
        this.view.scrollDOM.scrollTop;
      if (y > this.view.scrollDOM.clientHeight) break;
      if (y < 4 || y - last < 20) continue;
      last = y;
      const tick = div("sp-page-tick");
      tick.style.top = px(y);
      tick.textContent = String(page + 1);
      this.hints.append(tick);
    }
  }
  invalidate() {
    this.serial++;
  }
  private clearSheets() {
    this.sheets?.dispose();
    this.stage?.remove();
    this.sheets = undefined;
    this.stage = undefined;
    this.rendered = undefined;
  }
  async update(layout: PDFLayout, marks: boolean, facing: boolean, visibleLine: () => number) {
    const id = ++this.serial,
      doc = this.view.state.doc;
    this.facing = facing;
    this.marks = marks;
    const active = () => this.serial === id && this.view.state.doc === doc;
    const stage = div("sp-proof-stage");
    stage.dataset.mode = "pdf";
    stage.dataset.pdf = layout.style;
    stage.inert = true;
    stage.setAttribute("aria-hidden", "true");
    const body = div("print-body");
    const paper = document.createElement("article");
    paper.className = "prose";
    body.append(paper);
    stage.append(body);
    document.body.append(stage);
    if (this.pageCount === undefined) this.badge.textContent = "正在排版…";
    try {
      const content = await renderDocument(doc.toString());
      const plan = await renderPrint(paper, content, layout, active);
      if (!plan || !active()) return;
      const boxes = facing ? sheetBoxes(paper) : [];
      const reuse = facing ? await this.sheets?.reusable(paper, boxes, layout, plan) : undefined;
      if (!active()) return;
      // The editor or the old sheets can scroll while charts are rendering.
      const line = facing ? visibleLine() : 1;
      const center = this.sheets?.horizontalFocus();
      this.pageCount = plan.slices.length;
      this.transitions = plan.transitions.map(index => plan.anchors[index]);
      this.clearSheets();
      this.badge.textContent = "";
      if (facing) {
        this.stage = stage;
        this.sheets = new Sheets(this.reader, paper, layout, plan, this.zoom, center, boxes, reuse, line);
        this.rendered = doc;
        this.move(line);
      }
      this.drawHints();
    } catch (error) {
      if (!active()) return;
      this.clearSheets();
      this.pageCount = undefined;
      this.transitions = [];
      this.hints.replaceChildren();
      this.badge.textContent =
        "分页暂不可用 · " +
        String(error)
          .replace(/^Error: /, "")
          .slice(0, 100);
    } finally {
      if (this.stage !== stage) stage.remove();
    }
  }
  mode(facing: boolean) {
    return facing === this.facing;
  }
  dispose() {
    this.serial++;
    cancelAnimationFrame(this.frame);
    this.sizing.disconnect();
    this.view.scrollDOM.removeEventListener("scroll", this.scroll);
    this.hints.remove();
    this.badge.remove();
    this.clearSheets();
  }
}
