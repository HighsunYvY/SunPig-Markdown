import type { Sheet } from "./data";

// A WKWebView belongs to one editor session. Keep original bytes for that
// document only. A mode switch, an edit and an export all see the same bytes.
// Rotating the scope aborts outstanding reads and invalidates late imports.
export class ChartSources {
  private controller = new AbortController();
  private files = new Map<string, Promise<string>>();
  private bytes = 0;
  private sheets = new Map<string, Promise<Sheet>>();
  get closed() { return this.controller.signal.aborted; }
  close() {
    this.controller.abort();
    this.files.clear();
    this.sheets.clear();
  }
  async read(source: string, path: string | undefined,
             load: (file: string, signal: AbortSignal) => Promise<string>,
             parse: (text: string) => Promise<Sheet>): Promise<Sheet> {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    const file = source.split("/").filter(p => p !== ".").join("/").normalize("NFC");
    let request = this.files.get(file);
    // Hold failures too. A broken reference cannot silently become a different
    // result on the way to print. Refresh retries every source.
    if (!request) {
      // Never evict raw data mid-document. A re-read could silently change
      // the results between two views of the same experiment.
      if (this.files.size>=128) throw Error("单篇文档引用的数据文件超过 128 份，请精简后重新载入。");
      request = load(file, signal).then(text => {
        const size = new TextEncoder().encode(text).byteLength;
        if (size + this.bytes > 64*1024*1024) throw Error("文档的图表数据合计超过 64 MiB，请选取需要的列或行。");
        this.bytes += size;
        return text;
      });
      this.files.set(file, request);
    }
    const text = await request;
    signal.throwIfAborted();
    const id = JSON.stringify([file, path]);
    let sheet = this.sheets.get(id);
    if (!sheet) sheet = parse(text);
    this.sheets.delete(id);
    this.sheets.set(id, sheet);
    // Only evict derived rows. Eviction never changes the input snapshot.
    if (this.sheets.size > 6) this.sheets.delete(this.sheets.keys().next().value!);
    const result = await sheet;
    signal.throwIfAborted();
    return result;
  }
}
let sources = new ChartSources();
export function resetCharts() {
  sources.close();
  sources = new ChartSources();
}
export function chartSources() { return sources; }

// Ordinary Markdown does not import the chart engine.
export async function showCharts(root: HTMLElement, pdf = false, changed?: () => void) {
  const slots = [...root.querySelectorAll<HTMLTemplateElement>("template.sp-chart-source")];
  if(root instanceof HTMLTemplateElement && root.matches(".sp-chart-source")) slots.unshift(root);
  if (!slots.length) return;
  const current = sources;
  const {mount} = await import("./index");
  if (!current.closed) await mount(slots, pdf, current, changed);
}

export function disposeCharts(root: HTMLElement) {
  if(root.matches("figure.sp-chart")) root.dispatchEvent(new Event("dispose"));
  for (const figure of root.querySelectorAll("figure.sp-chart")) figure.dispatchEvent(new Event("dispose"));
}

export function checkCharts(article: HTMLElement, usePlaceholders = false) {
  const pending = article.querySelector<HTMLElement>(".sp-chart-source");
  if(pending) throw Error("第 " + pending.dataset.line + " 行的图表还没有完成，请重试。");
  for (const error of article.querySelectorAll<HTMLElement>(".sp-chart-error")) {
    const line = error.closest<HTMLElement>("figure")?.dataset.line ?? "1";
    if (!usePlaceholders) throw Error(`第 ${line} 行的图表未能生成。${error.textContent}`);
    // Only reached after an explicit choice on this single PDF preview.
    // Avoid putting file names, parser errors or raw source in the output.
    error.textContent = `图表未生成 · 原文第 ${line} 行`;
    error.dataset.omitted = "true";
  }
}
