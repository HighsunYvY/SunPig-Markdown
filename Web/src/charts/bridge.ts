import type { Sheet } from "./data";

// A WKWebView belongs to one editor session. Keep original bytes for that
// document only. A mode switch, an edit and an export all see the same bytes.
// Rotating the scope aborts outstanding reads and invalidates late imports.
export class ChartSources {
  private controller = new AbortController();
  private files = new Map<string, Promise<string>>();
  private sheets = new Map<string, Sheet>();
  get closed() { return this.controller.signal.aborted; }
  close() {
    this.controller.abort();
    this.files.clear();
    this.sheets.clear();
  }
  async read(source: string, path: string | undefined,
             load: (file: string, signal: AbortSignal) => Promise<string>,
             parse: (text: string) => Sheet): Promise<Sheet> {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    const file = source.split("/").filter(p => p !== ".").join("/").normalize("NFC");
    let request = this.files.get(file);
    // Hold failures too. A broken reference cannot silently become a different
    // result on the way to print. Refresh retries every source.
    if (!request) {
      request = load(file, signal);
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
    return sheet;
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
  if (!slots.length) return;
  const current = sources;
  const {mount} = await import("./index");
  if (!current.closed) await mount(slots, pdf, current, changed);
}

export function disposeCharts(root: HTMLElement) {
  for (const figure of root.querySelectorAll("figure.sp-chart")) figure.dispatchEvent(new Event("dispose"));
}

export function checkCharts(article: HTMLElement) {
  const error = article.querySelector(".sp-chart-error");
  if (error) {
    const line = error.closest<HTMLElement>("figure")?.dataset.line;
    throw Error(`第 ${line} 行的图表未能生成。${error.textContent}`);
  }
}
