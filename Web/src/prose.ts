import { compute, sampleText } from "./layoutBridge";

// A block can move when earlier paragraphs change. Its relative line
// positions still identify the same content for preview and layout caches.
export function relativeMarkup(markup: string, start: number) {
  return markup.replace(/ data-line="(\d+)"/g, (_, line) => ' data-line="' + (Number(line) - start) + '"');
}

// Images, charts and diagrams replace their original Markdown container.
export function copyBlockInfo(source: HTMLElement, target: HTMLElement) {
  for (const key of ["line", "placement", "keepGroup"]) {
    const value = source.dataset[key];
    if (value) target.dataset[key] = value;
  }
}

function illustrate(paragraph: HTMLElement, images: HTMLImageElement[], source:string) {
  const figure = document.createElement("figure");
  const after = paragraph.nextElementSibling;
  copyBlockInfo(paragraph, figure);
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
  if (source==="alt") caption.textContent = first.alt;
  else if (source === "after" && after) {
    if (after instanceof HTMLElement) {
      if (after.dataset.line) caption.dataset.line = after.dataset.line;
      if (after.dataset.keepGroup && !figure.dataset.keepGroup) figure.dataset.keepGroup = after.dataset.keepGroup;
    }
    caption.append(...after.childNodes);
    after.remove();
  }
  if (caption.hasChildNodes()) figure.append(caption);
}

function measure(table:HTMLTableElement) {
  const before = table.previousElementSibling;
  const title = before?.matches("p") ? before.textContent : undefined;
  const skip = table.querySelector(":scope > colgroup,[colspan],[rowspan],img,.math-inline");
  return {title,data:table.classList.contains("sp-data-table"),header:table.tHead?.rows.length ?? 0,
    rows:skip ? [] : Array.from(table.rows,r=>Array.from(r.cells,c=>c.textContent ?? ""))};
}

type TableFit = {compact:boolean;caption:boolean;widths?:number[]};
type Prose = {tables:TableFit[];captions:string[];bibliography:number[];marks:number[]};
function apply(table:HTMLTableElement, fit:TableFit) {
  if (fit.caption) table.previousElementSibling?.classList.add("sp-table-caption");
  if (fit.compact) table.classList.add("sp-compact-table");
  if (!fit.widths || table.querySelector(":scope > colgroup")) return;
  const cols = document.createElement("colgroup");
  for (const width of fit.widths) {
    const col = document.createElement("col");
    col.style.width = width.toFixed(4) + "%";
    cols.append(col);
  }
  table.insertBefore(cols, table.tHead ?? table.firstChild);
}

export async function prepareTable(table: HTMLTableElement) {
  const plan = await compute<Prose>("prose",{tables:[measure(table)],photos:[],titles:[],marks:[]});
  apply(table,plan.tables[0]);
}

export async function prepareProse(article:ParentNode) {
  while (article.firstElementChild?.matches(".pdf-break")) article.firstElementChild.remove();
  while (article.lastElementChild?.matches(".pdf-break")) article.lastElementChild.remove();
  const photos = [];
  for (const p of article.querySelectorAll<HTMLElement>("p:has(img)")) {
    if (p.textContent?.trim() || p.querySelector(":scope > :not(img,a,br)")) continue;
    const images = [...p.querySelectorAll<HTMLImageElement>(":scope > img,:scope > a > img:only-child")];
    const next = p.nextElementSibling;
    if (images.length) photos.push({p,images,alt:images[0].alt,
      after:next?.matches("p:not(:has(img))") ? next.textContent ?? "" : ""});
  }
  const tables = [...article.querySelectorAll("table")];
  const headings = [...article.querySelectorAll("h1,h2,h3,h4,h5,h6")];
  const inline = [...article.querySelectorAll(".math-inline")];
  if (!photos.length && !tables.length && !headings.length && !inline.length) return;
  const plan = await compute<Prose>("prose",{
    photos:photos.map(({alt,after})=>({alt,after})), tables:tables.map(measure),
    titles:headings.map(h=>h.textContent ?? ""),
    marks:inline.map(el=>el.nextSibling instanceof Text ? sampleText(el.nextSibling.data,1) : "")
  });
  photos.forEach(({p,images},i)=>illustrate(p,images,plan.captions[i]));
  tables.forEach((t,i)=>apply(t,plan.tables[i]));
  for (const i of plan.marks) {
    const text = inline[i].nextSibling;
    if (text instanceof Text) {
      inline[i].classList.add("math-with-mark");
      inline[i].append(text.data[0]);
      text.deleteData(0,1);
    }
  }
  for (const i of plan.bibliography) {
    const heading = headings[i];
    for (
      let block = heading.nextElementSibling;
      block && !block.matches("h1,h2,h3,h4,h5,h6");
      block = block.nextElementSibling
    )
      if (block.matches("p,ol,ul")) block.classList.add("sp-bibliography");
  }
}
