// Reading, split view and both PDF layouts start from the same article.
// Only explicit figure/table labels are displayed as captions.
const figureLabel = /^(?:图|fig(?:ure)?\.?)\s*\d+(?:[.-]\d+)*(?:[\s:：.、]|$)/i;
const tableLabel = /^(?:表|table)\s*\d+(?:[.-]\d+)*(?:[\s:：.、]|$)/i;

function illustrate(paragraph: HTMLElement, image: HTMLImageElement) {
  const figure = document.createElement("figure");
  const after = paragraph.nextElementSibling;
  if (paragraph.dataset.line) figure.dataset.line = paragraph.dataset.line;
  paragraph.replaceWith(figure);
  figure.append(...paragraph.childNodes);
  const caption = document.createElement("figcaption");
  if (figureLabel.test(image.alt)) {
    caption.textContent = image.alt;
  } else if (after?.matches("p") && !after.querySelector("img") && figureLabel.test(after.textContent?.trim() ?? "")) {
    if (after instanceof HTMLElement && after.dataset.line) caption.dataset.line = after.dataset.line;
    caption.append(...after.childNodes);
    after.remove();
  }
  if (caption.hasChildNodes()) figure.append(caption);
}

// Intrinsic column sizing suits compact data. One very long cell can
// otherwise squeeze short IDs and values into single-character columns.
export function prepareTable(table: HTMLTableElement) {
  if (table.rows.length <= 24 && (table.rows[0]?.cells.length ?? 0) <= 6 &&
      !table.querySelector("img,.math-inline") &&
      [...table.rows].every(row => [...row.cells].every(cell => (cell.textContent?.length ?? 0) <= 24))) {
    table.classList.add("sp-compact-table");
  }
}

export function prepareProse(article: HTMLElement) {
  while (article.firstElementChild?.matches(".pdf-break")) article.firstElementChild.remove();
  while (article.lastElementChild?.matches(".pdf-break")) article.lastElementChild.remove();
  for (const img of article.querySelectorAll<HTMLImageElement>("p > img:only-child,p > a:only-child > img:only-child")) {
    const p = img.closest("p");
    if (p && !p.textContent?.trim()) illustrate(p, img);
  }
  for (const table of article.querySelectorAll("table")) {
    prepareTable(table);
    const p = table.previousElementSibling;
    if (p?.matches("p") && tableLabel.test(p.textContent?.trim() ?? "")) p.classList.add("sp-table-caption");
  }
  // WebKit can break before Chinese punctuation following a KaTeX inline box.
  for (const inline of article.querySelectorAll(".math-inline")) {
    const text = inline.nextSibling;
    if (text instanceof Text && /^[。，、；：？！）]/.test(text.data)) {
      inline.classList.add("math-with-mark");
      inline.append(text.data[0]);
      text.deleteData(0, 1);
    }
  }
}
