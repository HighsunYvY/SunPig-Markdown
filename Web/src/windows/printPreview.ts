import type { PDFLayout } from "../layout";
import type { LayoutPlan } from "../print";
import { Sheets } from "../proof";
import { preceding } from "../preview";
import { symbol } from "./symbols";
import { invoke } from "./bridge";
import { installedFonts, option } from "./printSettings";
import { requestedPages } from "./printRange";
import "./printPreview.css";

export type PreviewActions = {
  preview: () => void;
  exit: () => void;
  refreshCharts: () => void;
  resume: (line: number) => void;
  position?: (line: number) => void;
  edit: (line: number) => void;
  error: (message: string) => void;
};

type Actions = PreviewActions & {
  filename: () => string;
  requestExport: () => void;
  compact: (next: boolean) => void;
  placeholders: () => void;
};

function action(text: string, title: string, run: () => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.ariaLabel = b.title = title;
  b.onclick = run;
  return b;
}

function icon(name: string, title: string, run: () => void) {
  const b = action("", title, run);
  b.append(symbol(name));
  return b;
}

async function systemPrint(status: HTMLElement) {
  const listeners = new AbortController();
  try {
    await new Promise<void>(resolve => {
      // WebView2 can return before printing finishes. Keep the chosen pages
      // mounted and provide a way back if the print service never opens.
      window.addEventListener("afterprint", () => resolve(), { signal: listeners.signal });
      status.textContent = "正在等待系统打印。";
      const back = action("返回预览", "关闭导出窗口", () => resolve());
      status.append(back);
      back.focus();
      window.print();
    });
  } finally {
    listeners.abort();
  }
}

function pageOffset(plan: LayoutPlan, index: number, y: number) {
  const slice = plan.slices[index];
  const header = slice.header ? slice.header.bottom - slice.header.top : 0;
  return header + Math.max(0, y - slice.top);
}

// Both the virtual preview and the print job ask Sheets for individual pages.
// Use the full plan even when a continuation falls outside the exported range.
function printSheets(reader: HTMLElement, article: HTMLElement, layout: PDFLayout, plan: LayoutPlan, zoom: number) {
  class PrintSheets extends Sheets {
    override page(index: number) {
      const sheet = super.page(index);
      if (layout.style === "academic" && plan.slices[index + 1]?.header) {
        // Match the closing rule in App/Pages.swift. A repeated header has
        // its own clip, so only the final (body) clip receives the rule.
        const cut = sheet.querySelectorAll<HTMLElement>(":scope > .sp-cut").item(plan.slices[index].header ? 1 : 0);
        const table = cut?.querySelector<HTMLTableElement>(":scope > * > table:last-of-type");
        if (cut && table) {
          // Sheets stores the measured position in unzoomed CSS pixels.
          // Compact tables are centered and narrower than the text column.
          const zoom = parseFloat(table.style.zoom) || 1;
          cut.style.setProperty("--table-left", parseFloat(table.style.left) * zoom + "px");
          cut.style.setProperty("--table-width", parseFloat(table.style.width) * zoom + "px");
          cut.classList.add("win-table-continued");
        }
      }
      return sheet;
    }
  }
  return new PrintSheets(reader, article, layout, plan, zoom);
}

// Sheet clones deliberately lose their source IDs. Give each referenced
// heading, footnote or cross-reference one physical destination in the output.
function linkPages(output: HTMLElement, layout: PDFLayout, plan: LayoutPlan, chosen: Map<number, number>,
  pageOf: (y: number) => number) {
  const targets = new Map<string, number>(), ids = new Map<string, string>();
  for (const { id, y } of plan.targets) if (id && !targets.has(id)) targets.set(id, y);
  const margin = (layout.format?.margins.top ?? 0) * plan.width / layout.widthMM;
  for (const link of output.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
    let key = "";
    try { key = decodeURIComponent(link.hash.slice(1)); } catch { /* invalid fragment */ }
    const y = targets.get(key);
    const index = y === undefined ? -1 : pageOf(y);
    const page = chosen.get(index);
    if (!page || y === undefined) {
      link.removeAttribute("href");
      continue;
    }
    let id = ids.get(key);
    if (!id) {
      const marker = document.createElement("span");
      marker.id = id = "win-pdf-target-" + ids.size;
      marker.className = "win-print-target";
      marker.style.top = margin + pageOffset(plan, index, y) + "px";
      output.children[page - 1].append(marker);
      ids.set(key, id);
    }
    link.href = "#" + id;
  }
}

type Issue = LayoutPlan["issues"][number];

async function fontIssues(plan: LayoutPlan, layout: PDFLayout): Promise<Issue[]> {
  const { chinese = "", english = "" } = layout.format ?? {};
  const samples = plan.glyphs ?? [];
  try {
    return await invoke<Issue[]>("check_glyphs", { samples, chinese, english, academic: layout.style === "academic" });
  } catch {
    const available = new Set((await installedFonts()).map(name => name.toLowerCase()));
    if (!available.size) return [];
    return [...new Set([chinese, english])].flatMap(name => name && !available.has(name.toLowerCase())
      ? [{ line: 1, message: "未安装 " + name + "，将使用替代字体。" }] : []);
  }
}

export class PrintPreview {
  private workspace = document.getElementById("workspace")!;
  private frame = document.createElement("section");
  private reader = document.createElement("div");
  private bar = document.createElement("div");
  private navigation = document.createElement("div");
  private notice = document.createElement("div");
  private issues = document.createElement("div");
  private number = document.createElement("input");
  private count = document.createElement("span");
  private zoomLabel = document.createElement("span");
  private previous = icon("back", "上一页", () => this.turn(-1));
  private next = icon("next", "下一页", () => this.turn(1));
  private single = localStorage.getItem("win.singlePage") === "true";
  private display = action("单页", "单页查看", () => this.toggleDisplay());
  private compact = action("", "切换末两页的段落间距", () => this.actions.compact(this.plan?.tail === "available"));
  private warnings = action("", "查看排版检查结果", () => this.showIssues(this.issues.hidden));
  private exportButton = action("导出 PDF…", "导出 PDF 或打印", () => this.actions.requestExport());
  private sheets?: Sheets;
  private plan?: LayoutPlan;
  private layout?: PDFLayout;
  private dialog?: HTMLDialogElement;
  private zoom = 1;
  private fittingPage = false;
  private line?: number;
  private target?: { page: number; line: number; top: number };
  private lastPosition = 0;
  private queued = false;
  private measuring = false;
  private printing = false;

  constructor(private actions: Actions) {
    this.frame.className = "win-pdf";
    this.frame.hidden = true;
    this.frame.ariaLabel = "PDF 预览";
    this.reader.className = "win-pdf-viewport";
    this.reader.tabIndex = 0;
    this.reader.onscroll = () => {
      if (this.target?.top !== this.reader.scrollTop) this.target = undefined;
      this.updateBar();
    };
    this.reader.addEventListener("click", e => {
      // Internal links can move to another full sheet without a scroll event.
      if ((e.target as Element).closest('a[href^="#"]')) {
        this.target = undefined;
        requestAnimationFrame(() => this.updateBar());
      }
    }, true);
    this.reader.ondblclick = e => {
      const target = e.target as Element;
      if (target.closest("a")) return;
      const line = Number(target.closest<HTMLElement>("[data-line]")?.dataset.line);
      if (line > 0) this.actions.resume(line);
    };
    this.reader.addEventListener("wheel", event => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const box = this.reader.getBoundingClientRect();
      this.setZoom(this.zoom * Math.exp(-event.deltaY * 0.003), event.clientX - box.left, event.clientY - box.top);
    }, { passive: false });
    this.frame.onkeydown = e => {
      if (e.target === this.number || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key === "ArrowLeft" || e.key === "PageUp") this.turn(-1);
      else if (e.key === "ArrowRight" || e.key === "PageDown") this.turn(1);
      else if (e.key === "Home" || e.key === "End") this.turn(e.key === "Home" ? -Infinity : Infinity);
      else return;
      e.preventDefault();
    };
    this.notice.className = "win-pdf-notice";
    this.notice.role = "status";
    this.bar.className = "win-pdf-bar";
    this.bar.role = "group";
    this.bar.ariaLabel = "PDF 预览工具";
    this.number.type = "number";
    this.number.min = "1";
    this.number.ariaLabel = "跳转到第几页";
    this.number.onfocus = () => this.number.select();
    this.number.onkeydown = e => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.reader.focus({ preventScroll: true });
      }
    };
    this.number.onchange = () => {
      const value = this.number.valueAsNumber;
      if (Number.isInteger(value) && this.number.validity.valid) this.moveToPage(value - 1);
    };
    this.number.onblur = () => this.updateBar();
    this.issues.className = "win-pdf-issues";
    this.issues.id = "win-pdf-issues";
    this.issues.ariaLabel = "PDF 排版提示";
    this.issues.role = "region";
    this.warnings.setAttribute("aria-controls", this.issues.id);
    this.warnings.setAttribute("aria-expanded", "false");
    this.issues.hidden = true;
    document.addEventListener("pointerdown", e => {
      if (!this.issues.hidden && !this.issues.contains(e.target as Node) && !this.warnings.contains(e.target as Node))
        this.showIssues(false);
    });
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape" || this.frame.hidden) return;
      if (!this.issues.hidden) {
        e.preventDefault();
        this.showIssues(false);
        this.warnings.focus();
      } else if (e.target === this.number) {
        e.preventDefault();
        this.number.value = "";
        this.reader.focus({ preventScroll: true });
      }
    }, true);
    this.exportButton.className = "win-report-primary";
    this.navigation.className = "win-pdf-group";
    this.navigation.append(this.display, this.previous, this.number, this.count, this.next);
    const scale = document.createElement("div");
    scale.className = "win-pdf-group";
    scale.append(icon("minus", "缩小", () => this.zoomBy(-1)), this.zoomLabel,
      icon("plus", "放大", () => this.zoomBy(1)),
      action("适合宽度", "按可用宽度显示纸张", () => this.zoomBy(0)),
      icon("paper", "显示整页", () => this.fitPage()));
    this.bar.append(this.navigation, scale, this.compact, this.warnings,
      icon("live", "回到这一节的原文", () => this.actions.resume(this.currentLine)), this.exportButton);
    this.frame.append(this.reader, this.notice, this.bar, this.issues);
    document.body.append(this.frame);
    new ResizeObserver(() => this.position()).observe(this.workspace);
    new ResizeObserver(() => {
      this.issues.style.bottom = (this.bar.offsetHeight + 18) + "px";
    }).observe(this.bar);
    new ResizeObserver(() => {
      if (this.fittingPage) requestAnimationFrame(() => {
        if (this.fittingPage && this.sheets) this.fitPage();
      });
    }).observe(this.reader);
  }
  private position() {
    if (this.frame.hidden) return;
    this.frame.style.left = this.workspace.getBoundingClientRect().left + "px";
  }

  private toggleDisplay() {
    const target = this.target;
    const page = this.currentPage;
    this.single = !this.single;
    try { localStorage.setItem("win.singlePage", String(this.single)); }
    catch { this.actions.error("无法保存 PDF 显示偏好。"); }
    this.setDisplay();
    if (this.single) this.fitPage();
    else this.zoomBy(0);
    if (target) this.go(target.line);
    else this.moveToPage(page);
  }

  private setDisplay() {
    this.navigation.hidden = this.plan?.slices.length === 1;
    this.display.setAttribute("aria-pressed", String(this.single));
    this.display.title = this.single ? "切换到连续滚动" : "切换到单页查看";
    this.sheets?.setSinglePage(this.single);
  }

  private get currentPage() { return this.target?.page ?? this.sheets?.currentPage ?? 0; }
  private get currentLine() { return this.target?.line ?? this.sheets?.line() ?? 1; }
  private moveToPage(index: number) {
    this.target = undefined;
    this.sheets?.moveToPage(index);
    this.updateBar();
  }
  private turn(delta: number) {
    if (!this.sheets || !this.plan) return;
    this.moveToPage(Math.max(0, Math.min(this.currentPage + delta, this.plan.slices.length - 1)));
  }
  private setZoom(factor: number, x?: number, y?: number) {
    this.fittingPage = false;
    this.zoom = Math.max(0.25, Math.min(4, factor));
    this.sheets?.setZoom(this.zoom, x, y);
    this.updateBar();
  }
  zoomBy(step: number) {
    this.setZoom(step ? this.zoom + step * 0.1 : 1);
  }
  private fitPage() {
    const page = this.reader.querySelector(".sp-sheet")?.getBoundingClientRect();
    if (!page?.height || !this.sheets || this.reader.clientHeight <= 32) return;
    const index = this.currentPage;
    const target = this.target;
    this.setZoom(Math.min(1, this.zoom * (this.reader.clientHeight - 32) / page.height));
    this.fittingPage = true;
    if (target) this.go(target.line);
    else this.moveToPage(index);
  }
  private updateBar() {
    if (!this.sheets || !this.plan) return;
    const page = this.currentPage + 1;
    if (document.activeElement !== this.number) this.number.value = String(page);
    this.previous.disabled = page <= 1;
    this.next.disabled = page >= this.plan.slices.length;
    this.zoomLabel.textContent = Math.round(this.zoom * 100) + "%";
    const line = this.currentLine;
    if (this.lastPosition !== line) {
      this.lastPosition = line;
      this.actions.position?.(line);
    }
  }
  private clear() {
    this.dialog?.close();
    this.target = undefined;
    this.sheets?.dispose();
    this.sheets = this.layout = this.plan = undefined;
    this.bar.hidden = true;
    this.showIssues(false);
    this.issues.replaceChildren();
  }
  begin() {
    if (this.sheets) this.line ??= this.currentLine;
    this.clear();
    this.frame.hidden = false;
    this.workspace.classList.add("win-print-source");
    this.measuring = true;
    this.position();
    this.notice.hidden = false;
    this.notice.textContent = "正在分页…";
    this.notice.append(action("取消", "返回编辑器", this.actions.exit));
  }
  reset() {
    this.clear();
    this.queued = false;
    this.line = undefined;
    this.lastPosition = 0;
    this.measuring = false;
    this.zoom = 1;
    this.fittingPage = false;
    this.frame.hidden = true;
    this.workspace.classList.remove("win-print-source");
  }
  failed(reason = "") {
    this.queued = false;
    if (!this.frame.hidden && this.measuring) {
      this.measuring = false;
      this.notice.hidden = false;
      this.notice.textContent = "分页未完成，请检查文稿或调整排版。";
      const chart = this.workspace.querySelector("#reader .sp-chart-error:not([data-omitted])");
      const failedLine = /第\s*(\d+)\s*行的图表未能生成/.exec(reason);
      if (chart || failedLine) {
        const line = Number(failedLine?.[1] ?? chart?.closest<HTMLElement>("figure[data-line]")?.dataset.line) || 1;
        this.notice.textContent = "第 " + line + " 行的图表未生成。";
        this.notice.append(action("回到原文", "编辑出错的图表", () => this.actions.edit(line)),
          action("重新读取图表数据", "清除当前快照，读取最新数据并重新分页", this.actions.refreshCharts),
          action("本次用占位文字", "只在本次 PDF 中使用占位文字", this.actions.placeholders));
      }
      this.notice.append(action("重试", "重新分页", this.actions.preview),
        action("返回编辑器", "退出 PDF 预览", this.actions.exit));
    }
  }
  go(line: number) {
    if (this.sheets) {
      // An outline jump near a page break can leave the next page at the
      // viewport midpoint. Keep the selected heading until the reader scrolls.
      const anchor = this.sheets.move(line);
      this.target = anchor ? { line, page: anchor.page, top: this.reader.scrollTop } : undefined;
      this.updateBar();
    }
    else this.line = line;
  }
  private showIssues(show: boolean) {
    this.issues.hidden = !show;
    this.warnings.setAttribute("aria-expanded", String(show));
    if (show) this.issues.querySelector("button")?.focus();
  }
  private updateIssues(issues: Issue[]) {
    this.warnings.hidden = !issues.length;
    this.warnings.textContent = "检查 " + issues.length;
    this.warnings.ariaLabel = "查看 " + issues.length + " 项排版提示";
    const heading = document.createElement("strong");
    heading.textContent = "PDF 排版提示";
    this.issues.replaceChildren(heading);
    for (const issue of issues) {
      const line = document.createElement("span");
      line.textContent = "第 " + issue.line + " 行";
      const row = action("", line.textContent + "，" + issue.message, () => this.actions.resume(issue.line));
      row.append(line, issue.message);
      this.issues.append(row);
    }
  }
  ready(plan: LayoutPlan, layout: PDFLayout) {
    if (this.frame.hidden) return;
    this.clear();
    if (!plan.slices.length) return this.failed();
    this.measuring = false;
    this.notice.hidden = true;
    this.layout = layout;
    this.plan = plan;
    this.bar.hidden = false;
    this.count.textContent = "/ " + plan.slices.length;
    this.number.max = String(plan.slices.length);
    this.compact.hidden = !plan.tail;
    this.compact.textContent = plan.tail === "applied" ? "还原段距" : "少一页";
    this.updateIssues(plan.issues.slice(0, 20));
    void fontIssues(plan, layout).then(extra => {
      if (this.plan === plan && extra.length) this.updateIssues([...plan.issues, ...extra].slice(0, 20));
    });
    const article = this.workspace.querySelector<HTMLElement>("#reader > article")!;
    this.sheets = printSheets(this.reader, article, layout, plan, this.zoom);
    this.setDisplay();
    if (this.fittingPage || (this.single && !this.lastPosition)) this.fitPage();
    this.reader.firstElementChild?.setAttribute("aria-label", "分页预览，双击回到原文");
    if (this.line && this.line > 1) this.go(this.line);
    this.line = undefined;
    this.updateBar();
    if (document.activeElement === document.body) this.reader.focus({ preventScroll: true });
    if (this.queued) this.exportPDF();
  }

  exportPDF() {
    if (this.printing || this.dialog?.open) return;
    if (!this.sheets || !this.plan || !this.layout) {
      this.queued = true;
      if (!this.measuring) {
        this.actions.preview();
        if (!this.measuring) this.queued = false;
      }
      return;
    }
    this.queued = false;
    const total = this.plan.slices.length;
    const current = this.currentPage + 1;
    this.showIssues(false);
    const dialog = this.dialog = document.createElement("dialog");
    dialog.className = "win-print-dialog";
    dialog.ariaLabel = "导出 PDF";
    const title = document.createElement("h2");
    title.textContent = "导出 PDF";
    const help = document.createElement("p");
    help.textContent = (this.layout.style === "academic" ? "Academic" : "Original") + " · " +
      this.layout.sheetWidth + " × " + this.layout.sheetHeight + " mm · 共 " + total + " 页";
    const form = document.createElement("form");
    const label = document.createElement("label");
    label.textContent = "页码范围";
    const pages = document.createElement("input");
    pages.placeholder = "留空导出全部，或输入 1-3, 5";
    pages.maxLength = 1000;
    const summary = document.createElement("p");
    summary.ariaLive = "polite";
    summary.id = "win-print-range-summary";
    pages.setAttribute("aria-describedby", summary.id);
    const updateRange = () => {
      const count = requestedPages(pages.value, total).length;
      pages.setCustomValidity("");
      pages.setAttribute("aria-invalid", String(!count));
      summary.textContent = count ? "按预览中的实际页序导出 " + count + " 页。"
        : "请填写 1 到 " + total + " 之间的页码或范围。";
    };
    pages.oninput = updateRange;
    updateRange();
    const select = (value: string) => {
      pages.value = value;
      updateRange();
      pages.focus();
      pages.select();
    };
    const controls = document.createElement("div");
    controls.className = "win-print-pages";
    label.append(pages);
    controls.append(label, action("当前页", "仅导出第 " + current + " 页", () => select(String(current))),
      action("全部", "导出全部页面", () => select("")));
    const status = document.createElement("p");
    status.role = "status";
    status.hidden = true;
    const footer = document.createElement("footer");
    const save = document.createElement("button");
    save.className = "win-report-primary";
    save.textContent = "保存 PDF…";
    const system = document.createElement("button");
    system.textContent = "系统打印…";
    system.title = "按当前页码范围打开 Windows 打印窗口";
    footer.append(action("取消", "取消", () => dialog.close()), save, system);
    form.append(controls, summary, status, footer);
    dialog.oncancel = e => {
      if (!this.printing) return;
      e.preventDefault();
      status.querySelector<HTMLButtonElement>("button:not(:disabled)")?.click();
    };
    form.onsubmit = async e => {
      e.preventDefault();
      if (this.printing) return;
      const range = requestedPages(pages.value, total);
      if (!range.length) {
        pages.setCustomValidity("请输入 1 到 " + total + " 之间的页码或范围。");
        pages.reportValidity();
        return;
      }
      const native = e.submitter !== system;
      status.hidden = false;
      status.textContent = "正在准备 " + range.length + " 页…";
      controls.inert = footer.inert = true;
      summary.hidden = true;
      try {
        if (await this.print(range, native, status)) dialog.close();
        else status.hidden = true;
      } catch (error) {
        status.textContent = native ? String(error) : "无法打开打印窗口，请检查 Windows 打印服务。";
      } finally {
        controls.inert = footer.inert = false;
        summary.hidden = false;
        if (dialog.open) pages.focus();
      }
    };
    dialog.onclose = () => {
      if (this.dialog === dialog) this.dialog = undefined;
      dialog.remove();
    };
    dialog.append(title, help);
    const omitted = this.workspace.querySelectorAll("#reader .sp-chart-error[data-omitted]");
    if (omitted.length) {
      const warning = document.createElement("p");
      warning.className = "win-print-warning";
      warning.textContent = "预览中有 " + omitted.length + " 个图表未生成。导出对应页面时会保留占位提示。";
      dialog.append(warning);
    }
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
  }

  // The scrolling viewport only mounts visible sheets. Materialize the chosen
  // pages from the same measured boxes, without viewport offsets or scaling.
  private async print(indices: number[], native: boolean, status: HTMLElement) {
    const { sheets, layout, plan } = this;
    if (!sheets || !layout || !plan || this.printing) return;
    const paper = document.createElement("style");
    paper.textContent = "@page { margin: 0; size: " + layout.sheetWidth + "mm " + layout.sheetHeight + "mm; }";
    const output = document.createElement("div");
    output.className = "win-print-output sp-proof-pages";
    output.style.setProperty("--win-sheet-height", layout.sheetHeight + "mm");
    output.dataset.mode = "pdf";
    output.dataset.pdf = layout.style;
    output.ariaHidden = "true";
    this.printing = true;
    document.body.classList.add("win-exporting");
    let canceled = false, rendering = false;
    const progress = document.createElement("span");
    const stop = action("取消", "取消本次导出", () => {
      if (!rendering) { canceled = true; stop.disabled = true; return; }
      stop.disabled = true;
      void invoke<boolean>("cancel_pdf").then(accepted => {
        progress.textContent = accepted ? "已取消，正在清理临时文件…" : "正在写入文件…";
      }).catch(error => { progress.textContent = String(error); stop.disabled = false; });
    });
    progress.textContent = status.textContent;
    status.replaceChildren(progress, stop);
    stop.focus();
    try {
      const pageOf = (y: number) => Math.max(0, preceding(plan.slices, slice => slice.top <= Math.round(y)));
      const chosen = new Map(indices.map((index, rank) => [index, rank + 1]));
      for (const index of indices) {
        output.append(sheets.page(index));
        if (output.childElementCount % 16 === 0) {
          progress.textContent = "正在准备第 " + output.childElementCount + " 页，共 " + indices.length + " 页…";
          await new Promise(resolve => setTimeout(resolve, 0));
          if (canceled || this.sheets !== sheets) return false;
        }
      }
      linkPages(output, layout, plan, chosen, pageOf);
      document.head.append(paper);
      document.body.append(output);
      await Promise.all([...output.querySelectorAll("img")].map(img => {
        img.loading = "eager";
        return img.decode().catch(() => undefined);
      }));
      await document.fonts.ready;
      if (canceled || this.sheets !== sheets) return false;
      if (!native) {
        await systemPrint(status);
        return true;
      }
      progress.textContent = "正在导出 PDF…";
      rendering = true;
      // An omitted chapter still terminates the preceding chapter's ancestry.
      const ancestors: number[] = [];
      const bookmarks = plan.sections.flatMap(({ title, level, y }) => {
        while (ancestors.length && ancestors[ancestors.length - 1] >= level) ancestors.pop();
        const index = pageOf(y);
        const page = chosen.get(index);
        if (!page || !title.trim()) return [];
        ancestors.push(level);
        const top = (layout.format?.margins.top ?? 0) + pageOffset(plan, index, y) * layout.widthMM / plan.width;
        // PDF points are measured from the lower-left corner.
        const destination = Math.min(layout.sheetHeight * 72 / 25.4, (layout.sheetHeight - top) * 72 / 25.4 + 12);
        return [{ title, level: ancestors.length, page, destination }];
      });
      return await invoke<boolean>("export_pdf", {
        name: this.actions.filename(), widthMm: layout.sheetWidth, heightMm: layout.sheetHeight,
        pageCount: indices.length, remember: option("win.rememberExport"), bookmarks,
        pageLabels: indices.map(index => plan.slices[index].label ?? String(index + 1)),
        title: layout.info?.title.trim() || plan.documentTitle || plan.sections.find(s => s.level === 1)?.title || "",
        author: layout.info?.author.trim() || plan.documentAuthor || "",
      });
    } finally {
      output.remove();
      paper.remove();
      document.body.classList.remove("win-exporting");
      this.printing = false;
    }
  }
}
