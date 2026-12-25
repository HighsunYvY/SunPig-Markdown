import { fitEquation, fitMath } from "./pdfMath";

// WKWebView captures the screen DOM. Page boundaries must be integer CSS pixels
// in that same document, not print-media break hints or estimated line counts.
const keepWithNext = "h1,h2,h3,h4,h5,h6,.pdf-caption";
const atomic = "img,figure,.math-block,.katex-html > .katex-base,tr,input,hr," + keepWithNext;
const minFigureScale = 0.85;
type Band = { top: number; bottom: number };

// A single text line may have many rectangles (Shiki tokens, links, emphasis).
// Only overlap within the line binds them, never an entire quote or list item.
function lines(block: Element, height: number): Band[] {
  const bands: Band[] = [];
  const range = new Range();
  function walk(node: Node) {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.textContent?.trim()) return;
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width && rect.height) bands.push(rect);
      }
    } else if (node instanceof Element) {
      if (node.matches(atomic)) {
        const r = node.getBoundingClientRect();
        if (r.height < height - 1) {
          bands.push(r);
          return;
        }
      }
      if (!node.matches(".katex-mathml")) node.childNodes.forEach(walk);
    }
  }
  walk(block);
  bands.sort((a, b) => a.top - b.top);
  const rows: Band[] = [];
  for (const {top, bottom} of bands) {
    const last = rows.at(-1);
    if (last && top < last.bottom) last.bottom = Math.max(last.bottom, bottom);
    else rows.push({top, bottom});
  }
  return rows;
}

// Restrict an oversized image even when the source has an explicit width.
// Include the caption, not just the bitmap, in the available height.
function fitFigure(figure: Element, available: number, minScale: number) {
  const img = figure.querySelector("img");
  if (!img) return false;
  const box = img.getBoundingClientRect();
  const room = available - (figure.getBoundingClientRect().height - box.height) - 1;
  if (room < 1 || !box.height || room < minScale * box.height) return false;
  img.style.maxHeight = room + "px";
  return true;
}

// Move ordinary paragraphs ahead of a deferred figure. Stop at the next
// heading, formula, table, list or image. The figure can only float one page.
function fillBeforeFigure(figure: Element, space: number, height: number) {
  const size = figure.getBoundingClientRect().height;
  const line = parseFloat(getComputedStyle(figure).lineHeight);
  let first: Element | null = null;
  while (space >= line) {
    const p = figure.nextElementSibling;
    if (!p?.matches("p:not(.pdf-caption)") || p.querySelector("img,.math-block")) break;
    const h = p.getBoundingClientRect().height;
    // Leave room for the last lines and the figure on the next page.
    if (h > space && (space < 2 * line || h - space + size + 3 * line > height)) break;
    first ??= p;
    figure.before(p);
    space -= h;
  }
  return first;
}

export function pages(article: HTMLElement) {
  const {width, top: origin} = article.getBoundingClientRect();
  // Match the 150 x 252 mm body in PagePlan.compose.
  const height = Math.floor(width * 252 / 150);
  if (height < 1) throw new Error("无法测量 PDF 的正文宽度。");
  fitMath(article);
  const cuts = [0];
  let start = origin;
  const limit = () => start + height;
  function cut(at: number) {
    const previous = cuts.at(-1)!;
    const pixel = Math.min(Math.floor(at - origin), previous + height);
    if (pixel <= previous) throw new Error("无法确定 PDF 的下一页位置。");
    cuts.push(pixel);
    start = origin + pixel;
  }

  // Keep a heading or caption with the opening lines it introduces. A long
  // sequence of headings must never pull content back across an earlier cut.
  function before(block: Element, end: number) {
    let top = block.getBoundingClientRect().top;
    let prev = block.previousElementSibling;
    while (prev?.matches(keepWithNext)) {
      const y = prev.getBoundingClientRect().top;
      if (y < start || end - y > height - 1) break;
      top = y;
      prev = prev.previousElementSibling;
    }
    return top;
  }

  function split(block: Element) {
    const rows = lines(block, height);
    const box = block.getBoundingClientRect();
    if (!rows.length) {
      if (box.height <= height - 1 && box.top >= start + 1) cut(before(block, box.bottom));
      while (box.bottom > limit()) cut(limit());
      return;
    }
    const first = rows[0], last = rows.at(-1)!;
    first.top = Math.min(first.top, box.top);
    last.bottom = Math.max(last.bottom, box.bottom);
    let from = 0;
    while (last.bottom > limit()) {
      let i = from;
      while (i < rows.length && rows[i].bottom <= limit()) ++i;
      // Prefer two lines on each side of a break, without grouping tall
      // blocks into an unsplittable span.
      if (i === rows.length - 1 && i >= from + 3 && last.bottom - rows[i - 1].top < height - 1) --i;
      if (i === 1 && from === 0 && first.top >= start + 1 && rows[1].bottom - first.top < height - 1) i = 0;
      const y = i === 0 ? before(block, rows[0].bottom) : rows[i].top;
      cut(y >= start + 1 ? y : limit());
      from = i;
    }
  }

  function splitTable(table: HTMLTableElement) {
    const head = table.tHead;
    const rows = [...table.tBodies].flatMap(body => [...body.rows]);
    if (!head?.rows.length || !rows.length) return split(table);
    const header = head.getBoundingClientRect().height;
    // An exceptionally tall cell must be broken on text lines instead.
    if (rows.some(row => row.getBoundingClientRect().height + header > height - 4)) return split(table);
    const opening = rows[Math.min(1, rows.length - 1)].getBoundingClientRect().bottom;
    const top = before(table, opening);
    if (opening > limit() && top >= start + 1 && opening - top < height - 2) cut(top);

    let first = 0;
    for (let i = 0; i < rows.length; i++) {
      const end = (i === rows.length - 1 ? table : rows[i]).getBoundingClientRect().bottom;
      if (end <= limit()) continue;
      if (i === 0) {
        const y = before(table, end);
        if (y >= start + 1) cut(y);
        continue;
      }
      // Avoid a continuation consisting of just one short data row.
      if (i === rows.length - 1 && i - first >= 3 &&
          end - rows[i - 1].getBoundingClientRect().top + header < height - 4) --i;
      first = i;
      const repeat = head.rows[0].cloneNode(true) as HTMLTableRowElement;
      repeat.classList.add("pdf-repeat");
      rows[i].before(repeat);
      // Round to the nearest pixel on the shared horizontal rule.
      cut(origin + Math.round(repeat.getBoundingClientRect().top - origin));
    }
  }

  let block = article.firstElementChild;
  while (block) {
    const box = block.getBoundingClientRect();
    if (box.bottom > limit()) {
      if (block.matches(".math-block")) {
        const prefix = fitEquation(block, limit() - box.top, height);
        if (prefix) {
          block = prefix;
          continue;
        }
      } else if (block.matches("figure")) {
        const headingHeight = box.top - before(block, box.top);
        const full = height - headingHeight - 2;
        if (box.height > full) fitFigure(block, full, 0);
        const remaining = limit() - box.top;
        if (block.getBoundingClientRect().bottom > limit() && !fitFigure(block, remaining, minFigureScale)) {
          const moved = fillBeforeFigure(block, remaining, height);
          if (moved) {
            block = moved;
            continue;
          }
        }
      }
      if (block.getBoundingClientRect().bottom > limit()) {
        if (block instanceof HTMLTableElement) splitTable(block);
        else split(block);
      }
    }
    block = block.nextElementSibling;
  }

  const box = article.getBoundingClientRect();
  if (box.bottom > start || cuts.length === 1) cut(Math.max(start + 1, origin + Math.ceil(box.height)));
  // Collect link rectangles only after figures and repeated headers have moved.
  const links = Array.from(article.querySelectorAll<HTMLAnchorElement>("a[href]"))
    .filter(a => /^https?:$/i.test(a.protocol))
    .flatMap(a => Array.from(a.getClientRects(), r => ({
      href: a.href, x: r.left - box.left, y: r.top - box.top, width: r.width, height: r.height
    })));
  return {width, cuts, links};
}
