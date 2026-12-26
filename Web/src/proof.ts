import type { EditorView } from "@codemirror/view";
import type { PDFLayout } from "./layout";
import { renderPrint, type LayoutPlan } from "./print";
import { size, type Band } from "./pageBreaks";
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
    let lo = 0,
      hi = boxes.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (boxes[mid].bottom < band.top) lo = mid + 1;
      else hi = mid;
    }
    const start = Math.max(0, lo - 1);
    for (let i = start; i < boxes.length; i++) {
      section.append(boxes[i].row.cloneNode(true));
      if (boxes[i].top >= band.bottom) break;
    }
    clone.append(section);
    return { clone, offset: boxes[start].top - boxes[0].top };
  };
}

class Sheets {
  private strip = div("sp-proof-pages");
  private scale = 1;
  private stride = 1;
  private width: number;
  private height: number;
  private buffer = new Map<number, HTMLElement>();
  private boxes: Box[];
  private tables = new Map<HTMLElement, ReturnType<typeof tableWindow>>();
  private anchors: { line: number; top: number }[] = [];
  private visibleStart = -1;
  private visibleEnd = -1;
  private resize: ResizeObserver;
  constructor(
    private reader: HTMLElement,
    private article: HTMLElement,
    private layout: PDFLayout,
    private plan: LayoutPlan,
    private jump: (n: number) => void
  ) {
    const unit = plan.width / layout.widthMM;
    this.width = unit * layout.sheetWidth;
    this.height = unit * layout.sheetHeight;
    const origin = article.getBoundingClientRect();
    this.boxes = [...article.children]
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
    for (const { element } of this.boxes) {
      if (element instanceof HTMLTableElement) this.tables.set(element, tableWindow(element, origin.top));
    }
    this.strip.setAttribute("aria-label", "分页预览，双击回到原文");
    this.strip.dataset.mode = "pdf";
    this.strip.dataset.pdf = layout.style;
    reader.append(this.strip);
    this.strip.ondblclick = e => {
      const source = (e.target as Element)?.closest<HTMLElement>("[data-line]");
      if (source?.dataset.line) this.jump(Number(source.dataset.line));
    };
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
      reader.scrollTop = Math.max(index, 0) * this.stride;
    });
    this.fit();
    this.resize = new ResizeObserver(() => this.fit());
    this.resize.observe(reader);
    reader.addEventListener("scroll", this.scroll, { passive: true });
  }
  private fit() {
    const scale = Math.min(1.5, Math.max(0.1, (this.reader.clientWidth - 30) / this.width));
    if (this.scale === scale && this.stride > 1) return;
    const start = this.stride === 1 ? 0 : this.reader.scrollTop / this.stride;
    this.scale = scale;
    this.stride = Math.ceil(scale * this.height) + 16;
    this.strip.style.height = px(this.stride * this.plan.slices.length + 16);
    this.anchors = [];
    let at = 0;
    for (const [i, slice] of this.plan.slices.entries()) {
      const push = (line: number, offset: number) => {
        if (line && line > (this.anchors.at(-1)?.line ?? 0))
          this.anchors.push({ line, top: i * this.stride + offset });
      };
      if (!slice.generated) push(slice.line, 0);
      while (at < this.boxes.length && this.boxes[at].top < slice.bottom - 0.5) {
        const box = this.boxes[at++];
        if (box.element.matches(".sp-contents-entry,.sp-contents-title")) continue;
        push(Number(box.element.dataset.line), Math.max(0, box.top - slice.top) * scale);
      }
    }
    for (const page of this.buffer.values()) page.remove();
    this.buffer.clear();
    this.visibleStart = this.visibleEnd = -1;
    this.reader.scrollTop = start * this.stride;
    this.draw();
  }
  position(line: number) {
    return this.anchors.findLast(a => a.line <= line)?.top ?? 0;
  }
  line() {
    return this.anchors.findLast(a => a.top <= this.reader.scrollTop + 4)?.line ?? 1;
  }
  // WebKit coalesces scroll events itself. Do the constant-time range check
  // directly, even when an occluded window has suspended animation frames.
  private scroll = () => this.draw();
  private draw() {
    const y = this.reader.scrollTop;
    const start = Math.max(0, Math.floor(y / this.stride) - 1);
    const end = Math.min(this.plan.slices.length, Math.ceil((y + this.reader.clientHeight) / this.stride) + 1);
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
  private page(index: number) {
    const f = this.layout.format!;
    const unit = this.plan.width / this.layout.widthMM;
    const sheet = div("sp-sheet print-body");
    const slice = this.plan.slices[index];
    sheet.dataset.line = String(slice.line);
    sheet.setAttribute("aria-label", "第 " + (index + 1) + " 页");
    Object.assign(sheet.style, {
      top: px(index * this.stride + 16),
      width: px(this.width),
      height: px(this.height),
      left: px((this.reader.clientWidth - this.width * this.scale) / 2),
      transform: "scale(" + this.scale + ")",
    });
    const x = f.margins.left * unit,
      y = f.margins.top * unit;
    const clip = (band: Band, top: number) => {
      const viewport = div("sp-cut");
      Object.assign(viewport.style, {
        left: px(x),
        top: px(top),
        width: px(this.plan.width),
        height: px(size(band)),
      });
      const body = this.article.cloneNode(false) as HTMLElement;
      let lo = 0,
        hi = this.boxes.length;
      while (lo < hi) {
        const m = (lo + hi) >> 1;
        if (this.boxes[m].bottom <= band.top + 0.49) lo = m + 1;
        else hi = m;
      }
      for (let j = lo; j < this.boxes.length && this.boxes[j].top < band.bottom - 0.49; j++) {
        const b = this.boxes[j];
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
    if (slice.header) clip(slice.header, y);
    clip(slice, y + size(slice.header));
    const running = (
      value: string,
      mid: number,
      alignment: "left" | "center" | "right",
      width = this.plan.width
    ) => {
      if (!value) return;
      const text = div("sp-sheet-label");
      Object.assign(text.style, { left: px(x), top: px(mid), width: px(width), textAlign: alignment });
      text.textContent = value;
      sheet.append(text);
    };
    const number =
      f.pageNumber !== "hidden" &&
      !(f.hideFirst && index === 0) &&
      !(f.pageNumber === "automatic" && this.layout.style === "original" && this.plan.slices.length === 1);
    const centered =
      f.pageNumber === "center" || (f.pageNumber === "automatic" && this.layout.style === "academic");
    const foot = this.height - (f.margins.bottom * unit) / 2;
    running(this.layout.info?.header || "", y / 2, "left");
    running(
      this.layout.info?.footer || "",
      foot,
      "left",
      number ? (centered ? this.plan.width / 2 - 32 : this.plan.width - 74) : this.plan.width
    );
    if (number) running(String(index + 1), foot, centered ? "center" : "right");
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
  private stage?: HTMLElement;
  private sheets?: Sheets;
  private hints = div("sp-guide-layer");
  private badge = div("sp-proof-badge");
  private plan?: LayoutPlan;
  private sizing: ResizeObserver;
  private frame = 0;
  private marks = false;
  private facing = false;
  constructor(
    private view: EditorView,
    private reader: HTMLElement,
    private jump: (n: number) => void
  ) {
    this.hints.setAttribute("aria-hidden", "true");
    view.dom.append(this.hints, this.badge);
    this.sizing = new ResizeObserver(() => this.scroll());
    this.sizing.observe(view.scrollDOM);
    this.sizing.observe(view.contentDOM);
    view.scrollDOM.addEventListener("scroll", this.scroll, { passive: true });
  }
  line() {
    return this.sheets?.line() ?? 1;
  }
  move(line: number) {
    if (this.sheets) this.reader.scrollTop = this.sheets.position(line);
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
    if (!this.marks || !this.plan) return;
    const { doc } = this.view.state,
      pages = this.plan.slices;
    const first = this.view.lineBlockAtHeight(
      Math.max(0, this.view.scrollDOM.scrollTop - this.view.documentPadding.top)
    ).from;
    const at = doc.lineAt(first).number;
    let i = 0;
    while (i + 1 < pages.length && pages[i + 1].line <= at) i++;
    this.badge.textContent = i + 1 + " / " + pages.length + " 页";
    let last = -30;
    for (let n = i; n < pages.length; n++) {
      if (!n || pages[n].generated || pages[n].line > doc.lines) continue;
      const y =
        this.view.lineBlockAt(doc.line(pages[n].line).from).top +
        this.view.documentPadding.top -
        this.view.scrollDOM.scrollTop;
      if (y > this.view.scrollDOM.clientHeight) break;
      if (y < 4 || y - last < 20) continue;
      last = y;
      const tick = div("sp-page-tick");
      tick.style.top = px(y);
      tick.textContent = String(n + 1);
      this.hints.append(tick);
    }
  }
  invalidate() {
    this.serial++;
  }
  async update(layout: PDFLayout, marks: boolean, facing: boolean, line: number) {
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
    if (!this.plan) this.badge.textContent = "正在排版…";
    try {
      const plan = await renderPrint(paper, doc.toString(), layout, active);
      if (!plan || !active()) return;
      this.plan = plan;
      this.sheets?.dispose();
      this.stage?.remove();
      this.stage = undefined;
      this.sheets = undefined;
      this.badge.textContent = "";
      if (facing) {
        this.stage = stage;
        this.sheets = new Sheets(this.reader, paper, layout, plan, this.jump);
        this.move(line);
      }
      this.drawHints();
    } catch (error) {
      if (!active()) return;
      this.sheets?.dispose();
      this.stage?.remove();
      this.stage = undefined;
      this.sheets = undefined;
      this.plan = undefined;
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
    this.sheets?.dispose();
    this.stage?.remove();
  }
}
