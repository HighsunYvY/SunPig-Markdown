import type { ChangeDesc, Text, Transaction } from "@codemirror/state";
import { disposeCharts, showCharts } from "./charts/bridge";
import { prepareAcademic } from "./pdfStyle";
import type { PDFLayout } from "./layout";
import { prepareProse } from "./prose";
import { compute } from "./layoutBridge";
import { resolveLabels } from "./references";

type Snapshot = { position: number; line: number; markup: string; anchors: number[] };
type RecordBlock = { node: HTMLElement; snapshot: Snapshot };
type Match = {index:number; shift:number} | null;

// Handles are local to a single comparison. The native solver can compare
// exact strings without receiving full HTML, embedded pictures or chart data.
export function markupKeys() {
  const keys = new Map<string, number>();
  return (value: string) => {
    if (!keys.has(value)) keys.set(value, keys.size);
    return keys.get(value)!;
  };
}

// Both continuous and paged previews keep sorted positions. Return the last
// matching index, or -1 when the target precedes the first item.
export function preceding<T>(items: readonly T[], before: (item: T) => boolean) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (before(items[mid])) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

// Always parse Markdown as one document (links, footnotes and nested lists
// have cross-block effects), but preserve the actual nodes, selections, chart
// controls and image decoders of unchanged blocks at their mapped positions.
export class ReaderPreview {
  private records: RecordBlock[] = [];
  private mapping?: ChangeDesc;
  private revision = 0;
  private academic = false;
  reset() {
    this.records = [];
    this.mapping = undefined;
    ++this.revision;
  }
  track(transaction: Transaction) {
    if (!transaction.docChanged) return;
    ++this.revision;
    if (this.records.length)
      this.mapping = this.mapping?.composeDesc(transaction.changes) ?? transaction.changes.desc;
  }
  async apply(article: HTMLElement, doc: Text, html: string, academic?: PDFLayout) {
    const rev = ++this.revision;
    const fresh = document.createElement("article");
    fresh.innerHTML = html;
    await prepareProse(fresh);
    if (rev !== this.revision) return;
    // Running matter belongs on sheets. Keep the title, abstract and
    // numbering in continuous view without copying them into the source.
    if (academic?.format) await prepareAcademic(fresh, {
      ...academic, format: { ...academic.format, cover: false, contentsLevel: 0 }
    });
    if (rev !== this.revision) return;
    const previous = this.academic === !!academic ? this.records : [];
    const changes: number[][] = [];
    this.mapping?.iterChangedRanges((from, to, _, end) => changes.push([from, to, end]));
    const plan = Array.from(fresh.children, child => {
      const node = child as HTMLElement;
      const line = Number(node.dataset.line ?? node.querySelector<HTMLElement>("[data-line]")?.dataset.line ?? 1);
      const position = line > 0 && line <= doc.lines ? doc.line(line).from : -1;
      const anchors: number[] = [];
      const markup = node.outerHTML.replace(/ data-line="(\d+)"/g, (_, value) => {
        anchors.push(Number(value));
        return ' data-line=""';
      });
      return {node, snapshot:{line, position, markup, anchors}};
    });
    const key = markupKeys();
    const describe = ({snapshot:{line, position, markup, anchors}}: RecordBlock) => ({
      line, position, id:key(markup), anchors
    });
    const matches = previous.length ? await compute<Match[]>("reconcile", {
      previous:previous.map(describe), next:plan.map(describe), changes
    }) : [];
    if (rev !== this.revision) return;
    const keep = new Set<HTMLElement>();
    matches.forEach((match, i) => {
      if (!match) return;
      const {node} = previous[match.index];
      if (node.parentElement !== article) return;
      plan[i].node = node;
      keep.add(node);
      if (match.shift)
        for (const el of [node, ...node.querySelectorAll<HTMLElement>("[data-line]")])
          if (el.dataset.line) el.dataset.line = String(Number(el.dataset.line) + match.shift);
    });
    for (const el of [...article.childNodes]) {
      if (el instanceof HTMLElement && keep.has(el)) continue;
      if (el instanceof HTMLElement) disposeCharts(el);
      el.remove();
    }
    let ref = article.firstElementChild;
    for (const { node } of plan) {
      if (node !== ref) article.insertBefore(node, ref);
      else ref = ref.nextElementSibling;
    }
    this.records = [];
    this.academic = !!academic;
    this.mapping = undefined;
    if (article.querySelector(".sp-chart-source")) await showCharts(article);
    if (rev !== this.revision) return;
    if (article.querySelector(".sp-diagram-source")) await (await import("./diagrams")).showDiagrams(article);
    if (rev !== this.revision) return;
    await resolveLabels(article);
    if (rev !== this.revision) return;
    // Hydration replaces each top-level placeholder with a single wrapper.
    const children = Array.from(article.children);
    if (plan.length === children.length)
      this.records = plan.map((entry, i) => ({ ...entry, node: children[i] as HTMLElement }));
  }
}

export function splitDivider(container: HTMLElement, move: (fraction: number) => void) {
  const guide = document.createElement("div");
  guide.className = "sp-divider-handle";
  guide.tabIndex = 0;
  guide.setAttribute("role", "separator");
  guide.setAttribute("aria-orientation", "vertical");
  guide.setAttribute("aria-label", "调整编辑区与右栏预览宽度，双击还原");
  guide.title = "拖动调整栏宽，双击均分";
  let preferred = 50, ratio = 50;
  function set(value?: number) {
    // Leave a small strip to grab the divider again, even in a narrow window.
    const minimum = Math.min(50, 100 * 64 / Math.max(1, container.clientWidth));
    ratio = Math.min(100 - minimum, Math.max(minimum, value ?? preferred));
    if (value !== undefined) preferred = ratio;
    container.style.setProperty("--split", ratio + "%");
    guide.setAttribute("aria-valuemin", String(Math.round(minimum)));
    guide.setAttribute("aria-valuemax", String(Math.round(100 - minimum)));
    guide.setAttribute("aria-valuenow", String(Math.round(ratio)));
    move(ratio / 100);
  }
  let grabOffset = 0;
  guide.onpointerdown = e => {
    if (e.button !== 0 || !e.isPrimary) return;
    // WebKit can extend the editor selection as the column reflows under a drag.
    e.preventDefault();
    const rect = guide.getBoundingClientRect();
    grabOffset = e.clientX - (rect.left + rect.width / 2);
    guide.setPointerCapture(e.pointerId);
  };
  guide.onpointermove = e => {
    if (!guide.hasPointerCapture(e.pointerId)) return;
    const b = container.getBoundingClientRect();
    if (b.width) set((100 * (e.clientX - grabOffset - b.left)) / b.width);
  };
  guide.ondblclick = () => set(50);
  guide.onkeydown = e => {
    if (!["ArrowLeft", "ArrowRight", "Enter"].includes(e.key)) return;
    e.preventDefault();
    set(e.key === "Enter" ? 50 : ratio + (e.key === "ArrowLeft" ? -3 : 3));
  };
  container.append(guide);
  let resizeFrame=0;
  new ResizeObserver(() => {
    if (resizeFrame || document.documentElement.dataset.mode!=="split") return;
    resizeFrame=requestAnimationFrame(()=>{
      resizeFrame=0;
      if (document.documentElement.dataset.mode==="split") set();
    });
  }).observe(container);
}
