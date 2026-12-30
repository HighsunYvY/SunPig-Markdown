import { checkCharts, disposeCharts, showCharts } from "./charts/bridge";
import { styleArticle, type PDFLayout } from "./layout";
import { pages } from "./pagination";
import { paper, prepareFlow, setChartPaper } from "./printFlow";
import { headings, prepareAcademic } from "./pdfStyle";
import { prepareProse } from "./prose";
import { pageBreak, prepareContents, resolveLabels } from "./references";
import type { renderDocument } from "./render";

async function originalFront(article: HTMLElement, layout: PDFLayout) {
  const f = layout.format;
  if (!f?.cover && !f?.contentsLevel) return;
  const title = await headings(article);
  if (f.cover) {
    const name = layout.info?.title.trim() || title?.textContent || article.querySelector("h1,h2")?.textContent;
    if (!name) throw Error("请在排版设置里填写封面题名，或在正文添加一个标题。");
    const cover = document.createElement("section");
    cover.className = "sp-cover";
    cover.dataset.line = title?.dataset.line ?? "1";
    const same = title && name === title.textContent;
    const display = same ? title : document.createElement("div");
    display.classList.add("sp-cover-name");
    if (!same) display.textContent = name;
    cover.append(display);
    if (same)
      for (const el of article.querySelectorAll(":scope > :is(.pdf-subtitle,.pdf-byline)")) cover.append(el);
    const author = layout.info?.author;
    for (const [key, value] of [
      ["credit", author],
      ["date", layout.info?.date],
    ] as const) {
      if (!value?.trim() || (key === "credit" && cover.querySelector(".pdf-byline")?.textContent?.includes(value)))
        continue;
      const line = document.createElement("div");
      line.className = "sp-cover-" + key;
      line.textContent = value;
      cover.append(line);
    }
    article.prepend(cover, pageBreak());
  }
  if (f.contentsLevel) await prepareContents(article, f.contentsLevel);
}

async function frontMatter(article: HTMLElement, layout: PDFLayout) {
  const f = layout.format;
  if (layout.style === "academic") return prepareAcademic(article,layout);
  await originalFront(article,layout);
  if (f?.chapterLevel)
    for (const h of article.querySelectorAll<HTMLElement>(":scope > :is(h1,h2):not(.pdf-title,[data-front])")) {
      if (Number(h.tagName[1]) <= f.chapterLevel) h.dataset.chapter = "true";
    }
}

async function prepareMedia(article: HTMLElement, layout: PDFLayout) {
  const list = Array.from(article.querySelectorAll("img"));
  await Promise.all(list.map(img => img.decode().catch(() => null)));
  prepareFlow(article,paper(layout,article.getBoundingClientRect().width));
  const ppi=layout.format?.compress ? layout.format.imagePPI ?? 192 : 0;
  if (!ppi) return;
  // Restrict downsampling to bitmap assets with substantial headroom. Lock
  // the displayed width first, so resolution alone never moves a page break.
  const sizes = list.map(img => img.getBoundingClientRect().width);
  for (let i = 0; i < list.length; i++) {
    const img = list[i],
      w = sizes[i],
      target = ppi === 300 && /\.png$/i.test(img.src) ? 450 : ppi,
      needed = Math.min(16384, Math.ceil(w * target / 96));
    if (
      !img.isConnected ||
      !img.src.startsWith("sunpig-asset://local/") ||
      w < 1 ||
      img.naturalWidth < Math.max(1100, needed * 1.3)
    )
      continue;
    const small = new Image();
    small.src = img.src + "?printWidth=" + needed;
    await small.decode().catch(() => null);
    if (!small.naturalWidth || small.naturalWidth === img.naturalWidth) continue;
    img.style.width = w + "px";
    img.src = small.src;
    await img.decode().catch(() => null);
  }
}

// The on-demand proof and the final PDF share the same renderer, measured
// font faces, data snapshot, sizing, line breaks, checks and page numbers.
export async function renderPrint(
  article: HTMLElement,
  {html, headings}: Awaited<ReturnType<typeof renderDocument>>,
  layout: PDFLayout,
  active: () => boolean
) {
  if (!active()) return;
  disposeCharts(article);
  styleArticle(article, layout, true);
  article.dataset.design = layout.style;
  setChartPaper(article,layout);
  article.innerHTML = html;
  await prepareProse(article);
  if (!active()) return;
  if (article.querySelector(".sp-chart-source")) await showCharts(article, true);
  if (!active()) return;
  checkCharts(article, layout.chartPlaceholders);
  if (article.querySelector(".sp-diagram-source")) await (await import("./diagrams")).showDiagrams(article, true);
  if (!active()) return;
  const metadata = await frontMatter(article, layout);
  if (!active()) return;
  await resolveLabels(article);
  if (!active()) return;
  void article.offsetHeight;
  await document.fonts.ready;
  if (!active()) return;
  await prepareMedia(article,layout);
  if (!active()) return;
  void article.offsetHeight;
  await document.fonts.ready;
  if (!active()) return;
  try {
    const plan = await pages(article, layout, headings, active);
    if (active()) return { ...plan, ...metadata };
  } catch (error) {
    // WebKit can reject a superseded native request before a new render starts.
    if (active()) throw error;
  }
}
export type LayoutPlan = Awaited<ReturnType<typeof pages>> & Partial<Awaited<ReturnType<typeof prepareAcademic>>>;

// Quartz clips the drawing, but PDF text extractors may still see WebKit's
// neighboring paragraph when a fractional edge rounds into the capture.
// Index those neighbors once. Hiding their text does not move any boxes.
export function captureGuard(article: HTMLElement, plan: LayoutPlan) {
  const starts = new Map<number, HTMLElement[]>();
  const ends = new Map<number, HTMLElement[]>();
  const origin = article.getBoundingClientRect().top;
  const blocks = article.querySelectorAll<HTMLElement>(
    ":scope > *, li, blockquote > p, tr, dd, .footnote-item > p"
  );
  function add(edges: Map<number, HTMLElement[]>, edge: number, element: HTMLElement) {
    const list = edges.get(edge);
    if (list) list.push(element);
    else edges.set(edge, [element]);
  }
  for (const el of blocks) {
    const rect = el.getBoundingClientRect();
    if (rect.height < 4) continue;
    add(starts, Math.round(rect.top - origin), el);
    add(ends, Math.round(rect.bottom - origin), el);
  }
  let hidden: HTMLElement[] = [];
  return (request: number, top: number, bottom: number) => {
    if (request !== plan.request) return false;
    for (const el of hidden) el.classList.remove("sp-outside-capture");
    hidden = [];
    for (let delta = -1; delta <= 1; delta++) {
      hidden.push(...(starts.get(bottom + delta) ?? []), ...(ends.get(top + delta) ?? []));
    }
    for (const el of hidden) el.classList.add("sp-outside-capture");
    return true;
  };
}
