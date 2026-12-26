import type { ChangeDesc, Text, Transaction } from "@codemirror/state";
import { disposeCharts, showCharts } from "./charts/bridge";
import { prepareProse } from "./prose";
import { resolveLabels } from "./references";

type RecordBlock = { node: HTMLElement; start: number; signature: string };

// Always parse Markdown as one document (links, footnotes and nested lists
// have cross-block effects), but preserve the actual nodes, selections, chart
// controls and image decoders of unchanged blocks at their mapped positions.
export class ReaderPreview {
  private records: RecordBlock[] = [];
  private base?: Text;
  private mapping?: ChangeDesc;
  private revision = 0;
  reset() {
    this.base = undefined;
    this.records = [];
    this.mapping = undefined;
    ++this.revision;
  }
  track(transaction: Transaction) {
    if (this.base && transaction.docChanged)
      this.mapping = this.mapping?.composeDesc(transaction.changes) ?? transaction.changes.desc;
  }
  async apply(article: HTMLElement, doc: Text, html: string) {
    const rev = ++this.revision;
    const fresh = document.createElement("template");
    fresh.innerHTML = html;
    prepareProse(fresh.content);
    const pool = new Map<number, RecordBlock[]>();
    const previous = this.base;
    if (previous)
      for (const record of this.records) {
        const pos = previous.line(record.start).from;
        const line = doc.lineAt(this.mapping?.mapPos(pos, 1) ?? pos).number;
        const batch = pool.get(line) ?? [];
        batch.push(record);
        pool.set(line, batch);
      }
    const keep = new Set<HTMLElement>();
    const plan = [...fresh.content.children].map(value => {
      const node = value as HTMLElement;
      const start = Number(node.dataset.line ?? node.querySelector<HTMLElement>("[data-line]")?.dataset.line ?? 1);
      const signature = node.outerHTML.replace(
        / data-line="(\d+)"/g,
        (_s, n) => ' data-line="' + (Number(n) - start) + '"'
      );
      const old = pool.get(start)?.find(entry => entry.signature === signature && !keep.has(entry.node));
      if (old && old.node.parentElement === article) {
        keep.add(old.node);
        if (start !== old.start) {
          const shift = start - old.start;
          for (const el of [old.node, ...old.node.querySelectorAll<HTMLElement>("[data-line]")])
            if (el.dataset.line) el.dataset.line = String(Number(el.dataset.line) + shift);
        }
        return { node: old.node, signature, start };
      }
      return { node, signature, start };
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
    this.base = doc;
    this.mapping = undefined;
    if (article.querySelector(".sp-chart-source")) await showCharts(article);
    if (rev !== this.revision) return;
    if (article.querySelector(".sp-diagram-source")) await (await import("./diagrams")).showDiagrams(article);
    if (rev !== this.revision) return;
    resolveLabels(article);
    // Hydration replaces each top-level placeholder with a single wrapper.
    const children = Array.from(article.children);
    if (plan.length === children.length)
      this.records = plan.map((entry, i) => ({ ...entry, node: children[i] as HTMLElement }));
  }
}

export function splitDivider(container: HTMLElement, move: () => void) {
  const guide = document.createElement("div");
  guide.className = "sp-divider-handle";
  guide.tabIndex = 0;
  guide.setAttribute("role", "separator");
  guide.setAttribute("aria-orientation", "vertical");
  guide.setAttribute("aria-label", "调整编辑区宽度，双击还原");
  let ratio = 50;
  function set(value: number) {
    ratio = Math.min(75, Math.max(25, value));
    container.style.setProperty("--split", ratio + "%");
    guide.setAttribute("aria-valuenow", String(Math.round(ratio)));
    move();
  }
  guide.onpointerdown = e => {
    if (e.button === 0) guide.setPointerCapture(e.pointerId);
  };
  guide.onpointermove = e => {
    if (!guide.hasPointerCapture(e.pointerId)) return;
    const b = container.getBoundingClientRect();
    if (b.width) set((100 * (e.clientX - b.left)) / b.width);
  };
  guide.ondblclick = () => set(50);
  guide.onkeydown = e => {
    if (!["ArrowLeft", "ArrowRight", "Enter"].includes(e.key)) return;
    e.preventDefault();
    set(e.key === "Enter" ? 50 : ratio + (e.key === "ArrowLeft" ? -3 : 3));
  };
  container.append(guide);
}
