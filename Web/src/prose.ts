// Reading, split, static HTML, page hints and PDF all start from the same prose.
const figureLabel = /^(?:图|fig(?:ure)?\.?)\s*(?:\d+(?:[.-]\d+)*(?:[\s:：.、]|$)|[:：])/i;
const tableLabel = /^(?:表|table)\s*(?:\d+(?:[.-]\d+)*(?:[\s:：.、]|$)|[:：])/i;

function illustrate(paragraph: HTMLElement, images: HTMLImageElement[]) {
  const figure = document.createElement("figure");
  const after = paragraph.nextElementSibling;
  if (paragraph.dataset.line) figure.dataset.line = paragraph.dataset.line;
  paragraph.replaceWith(figure);
  const first = images[0];
  if (first.dataset.align) figure.dataset.align = first.dataset.align;
  if (images.length > 1) {
    const row = document.createElement("div");
    row.className = "sp-photos";
    for (const image of images) row.append(image.closest("a") ?? image);
    figure.append(row);
  } else figure.append(...paragraph.childNodes);
  const caption = document.createElement("figcaption");
  if (figureLabel.test(first.alt)) caption.textContent = first.alt;
  else if (
    after?.matches("p") &&
    !after.querySelector("img") &&
    figureLabel.test(after.textContent?.trim() ?? "")
  ) {
    if (after instanceof HTMLElement && after.dataset.line) caption.dataset.line = after.dataset.line;
    caption.append(...after.childNodes);
    after.remove();
  }
  if (caption.hasChildNodes()) figure.append(caption);
}

// Reserve enough width for short quantitative columns; descriptions take
// the remaining space. Use proportional widths so window resizes cost no JS.
export function prepareTable(table: HTMLTableElement) {
  if (table.querySelector(":scope > colgroup") || !table.rows.length) return;
  const count = table.rows[0].cells.length;
  if (count < 1 || count > 14 || table.querySelector("[colspan],[rowspan],img,.math-inline")) return;
  const units = (s: string) => Array.from(s).reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 1 : 0.58), 0);
  const widths = new Array<number>(count).fill(1);
  const numeric = new Array<boolean>(count).fill(true);
  for (const row of table.rows) {
    if (row.cells.length !== count) return;
    for (const cell of row.cells) {
      const v = cell.textContent?.trim() ?? "";
      widths[cell.cellIndex] = Math.max(widths[cell.cellIndex], units(v.slice(0, 100)));
      if (cell.tagName === "TD" && v && !/^(?:[\w.-]{0,5}\d|[−+<>≈~±]?\s*\d|—|N\/A)/i.test(v))
        numeric[cell.cellIndex] = false;
    }
  }
  if (count <= 6 && widths.reduce((a, b) => a + b, 0) <= 38) {
    table.classList.add("sp-compact-table");
    return;
  }
  if (table.classList.contains("sp-data-table")) return;
  const weights = widths.map((n, i) => Math.min(23, Math.max(3, n * (numeric[i] ? 1.05 : 0.9))) + 1.45);
  const total = weights.reduce((a, b) => a + b, 0);
  const cols = document.createElement("colgroup");
  for (const w of weights) {
    const col = document.createElement("col");
    col.style.width = ((100 * w) / total).toFixed(4) + "%";
    cols.append(col);
  }
  table.insertBefore(cols, table.tHead ?? table.firstChild);
}

export function prepareProse(article: ParentNode) {
  while (article.firstElementChild?.matches(".pdf-break")) article.firstElementChild.remove();
  while (article.lastElementChild?.matches(".pdf-break")) article.lastElementChild.remove();
  for (const p of article.querySelectorAll<HTMLElement>("p:has(img)")) {
    if (p.textContent?.trim() || p.querySelector(":scope > :not(img,a,br)")) continue;
    const images = [...p.querySelectorAll<HTMLImageElement>(":scope > img,:scope > a > img:only-child")];
    if (images.length) illustrate(p, images);
  }
  for (const table of article.querySelectorAll("table")) {
    prepareTable(table);
    const p = table.previousElementSibling;
    if (p?.matches("p") && tableLabel.test(p.textContent?.trim() ?? "")) p.classList.add("sp-table-caption");
  }
  for (const inline of article.querySelectorAll(".math-inline")) {
    const text = inline.nextSibling;
    if (text instanceof Text && /^[。，、；：？！）】》”’]/.test(text.data)) {
      inline.classList.add("math-with-mark");
      inline.append(text.data[0]);
      text.deleteData(0, 1);
    }
  }
  for (const heading of article.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    if (!/^(?:参考文献|参考资料|references|bibliography)$/i.test(heading.textContent?.trim() ?? "")) continue;
    for (
      let block = heading.nextElementSibling;
      block && !block.matches("h1,h2,h3,h4,h5,h6");
      block = block.nextElementSibling
    )
      if (block.matches("p,ol,ul")) block.classList.add("sp-bibliography");
  }
}
