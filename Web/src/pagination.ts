import "./pdf.css";
import { pdfChecks,glyphSamples } from "./pdfChecks";
import { fitEquation, fitInlineMath, fitMath } from "./pdfMath";
import { keep, pageBreaks, size, type Band, type Piece, type Slice, type BreakCache } from "./pageBreaks";
import type { Heading } from "./render";
import type {PDFLayout} from "./layout";

// Measurements remain local to one WKWebView. Invalidate on any layout or
// typeface change. Only stable text and cell metrics can enter the cache.
const solver:BreakCache={};
type Ink=Band & {line:number};
const metrics = new Map<string,Ink[]>();
let memory=0, styleKey="";
export function clearLayout() {
  solver.last=undefined;metrics.clear();memory=0;styleKey="";
}
function key(block: Element, box:DOMRect, height:number) {
  if(box.height<66 || block.matches("figure,.math-block,.sp-contents-entry") ||
    block.querySelector("svg,img,.math-inline,.math-block,input,video"))return "";
  const line=lineOf(block);
  const markup=block.outerHTML;
  if(markup.length>512*1024)return "";
  return [box.width,box.height,height,
    markup.replace(/ data-line="(\d+)"/g,(_,n)=>' data-line="'+(Number(n)-line)+'"')].join(":");
}
function remember(id:string,bands:Ink[]) {
  if(!id || !bands.length || metrics.has(id))return;
  const units=id.length+bands.length*24;
  if(units>700_000)return;
  while(memory+units>2_500_000 || metrics.size>1024) {
    const oldest=metrics.keys().next().value!;
    memory-=oldest.length+metrics.get(oldest)!.length*24;metrics.delete(oldest);
  }
  metrics.set(id,bands);memory+=units;
}

const heading = "h1,h2,h3,h4,h5,h6";
const keepWithNext = heading + ",.sp-table-caption,.pdf-subtitle,.pdf-byline,hr,.sp-contents-title,dt";
const atomic = "img,figure,.math-inline,.math-block,tr,input,hr,.sp-cover,.sp-contents-entry," + keepWithNext;
const lineOf = (el: Element) => Number(el.getAttribute("data-line")) || 1;

// A line can contain many text runs (syntax highlighting, links, emphasis).
// Coalesce overlapping ink first. Place cuts in the middle of the leading,
// leaving backgrounds, quote rules and inline accents on the correct side.
function lines(block: Element, height: number) {
  const box=block.getBoundingClientRect(), id=key(block,box,height);
  const cached=id && metrics.get(id);
  if(cached)return cached.map(b=>({top:box.top+b.top,bottom:box.top+b.bottom,line:lineOf(block)+b.line}));
  const bands: Ink[] = [];
  const code = block.matches("pre");
  let codeLine = lineOf(block) + (block.hasAttribute("data-fence") ? 1 : 0);
  const range = new Range();
  function collect(line: number) {
    for (const rect of range.getClientRects()) {
      if (rect.width && rect.height) bands.push({top: rect.top, bottom: rect.bottom, line});
    }
  }
  function walk(node: Node, line: number) {
    if (node instanceof Text) {
      if (code) {
        // Shiki and unhighlighted code both keep source newlines in their
        // text nodes. Wrapped fragments must still return to the same line.
        const text = node.data;
        for (let from = 0; from < text.length;) {
          const end = text.indexOf("\n", from);
          range.setStart(node, from);
          range.setEnd(node, end < 0 ? text.length : end);
          if (!range.collapsed) collect(codeLine);
          if (end < 0) break;
          codeLine++;
          from = end + 1;
        }
      } else if (node.data.trim()) {
        range.selectNodeContents(node);
        collect(line);
      }
    } else if (node instanceof Element) {
      if (node.hasAttribute("data-line")) line = lineOf(node);
      if (code && node.classList.contains("line")) {
        // One inline span per Shiki line is enough, even if it wraps.
        for (const r of node.getClientRects()) {
          if (r.width && r.height) bands.push({top: r.top, bottom: r.bottom, line: codeLine});
        }
        return;
      }
      if (node.matches(atomic)) {
        const r = node.getBoundingClientRect();
        if (r.height <= height) {
          bands.push({top: r.top, bottom: r.bottom, line});
          return;
        }
      }
      if (!node.matches(".katex-mathml")) {
        for (const child of node.childNodes) walk(child, line);
      }
    }
  }
  walk(block, lineOf(block));
  bands.sort((a,b) => a.top - b.top);
  const rows: Ink[] = [];
  for (const band of bands) {
    const last = rows.at(-1);
    if (last && band.top < last.bottom) last.bottom = Math.max(last.bottom, band.bottom);
    else rows.push(band);
  }
  if(id)remember(id,rows.map(b=>({top:b.top-box.top,bottom:b.bottom-box.top,line:b.line-lineOf(block)})));
  return rows;
}

// Fit images including their captions. A near miss on an otherwise full
// page may be reduced by at most 15%. Never float later text past an image.
function imageFit(figure: Element, available: number, minScale: number) {
  const img = figure.querySelector("img");
  if (!img?.naturalWidth || figure.querySelector(".sp-photos") || (minScale && img.hasAttribute("width"))) return;
  const box = img.getBoundingClientRect();
  const room = Math.floor(available - (figure.getBoundingClientRect().height - box.height) - 2);
  if (room < 1 || room >= box.height || room < minScale * box.height) return;
  return () => {
    img.style.maxHeight = room + "px";
    img.style.width = Math.floor(box.width * room / box.height) + "px";
  };
}

function headingSpace(element: Element, height: number) {
  const {top} = element.getBoundingClientRect();
  let space = 0;
  for (let h = element.previousElementSibling; h?.matches(keepWithNext); h = h.previousElementSibling) {
    const gap = top - h.getBoundingClientRect().top;
    if (gap > height / 4) break;
    space = gap;
  }
  return Math.ceil(space);
}

function fitContent(article: HTMLElement, height: number) {
  fitInlineMath(article);
  fitMath(article);
  const changes: (() => void)[] = [];
  for (const figure of article.querySelectorAll("figure")) {
    if (figure.getBoundingClientRect().height < height * 0.74) continue;
    const change = imageFit(figure, height - headingSpace(figure, height), 0);
    if (change) changes.push(change);
  }
  // Vertically centered cells with unequal line counts can be offset by
  // half a line, leaving no common safe gap across an oversized row.
  for (const table of article.querySelectorAll("table")) {
    if (table.getBoundingClientRect().height < height) continue;
    const room = height - (table.tHead?.getBoundingClientRect().height ?? 0) - 2;
    for (const row of table.rows) {
      if (row.getBoundingClientRect().height > room) changes.push(() => row.classList.add("pdf-tall-row"));
    }
  }
  for (const change of changes) change();
  for (const block of article.querySelectorAll(".math-block")) {
    // Each successful split consumes at least two whole aligned rows.
    if (block.getBoundingClientRect().height < height * 0.74) continue;
    let room = height - headingSpace(block, height);
    while (block.getBoundingClientRect().height > room - 2) {
      if (!fitEquation(block, room, room)) break;
      room = height;
    }
  }
}

// Read all candidate positions in a single layout pass. Small paragraphs
// and headings travel intact. Tall rows can fall back to their text bands.
function measure(article: HTMLElement, height: number) {
  const origin = article.getBoundingClientRect().top;
  const pixel = (y: number) => Math.round(y - origin);
  const pieces: Piece[] = [];
  const adjustable = new Map<number, Element>();
  let forced = false, keepNext = false;

  function add(block: Element, bounds: Band, penalty: number, header?: Band) {
    const room = height - size(header);
    let line = lineOf(block);
    const tall = size(bounds) > room;
    const split = tall || (size(bounds) > 65 && !block.matches(atomic));
    const rows = split ? lines(block, room) : [];
    const code = block.matches("pre");
    const inside = (code ? 45 : 18) + (size(bounds) < height / 4 ? 75 : 0);
    let top = bounds.top;
    function segment(bottom: number) {
      // Pathological input can contain a page of blank lines or an indivisible
      // oversized box. Bound the fallback so even those pages make progress.
      while (top < bottom) {
        const end = Math.min(top + room, bottom);
        pieces.push({top, bottom: end, penalty, header, line});
        top = end;
        penalty = inside;
      }
    }
    for (let i = 1; i < rows.length; i++) {
      const gap = rows[i].top - rows[i-1].bottom;
      const at = pixel(rows[i-1].bottom + gap / 2);
      if (at <= top || at >= bounds.bottom) continue;
      segment(at);
      line = rows[i].line;
      const single = i === 1 || i === rows.length - 1;
      // A source boundary in a list or quote is cheaper than splitting
      // an individual item. Prefer blank lines in code, even after wrapping.
      const boundary = code ? gap > 17 : rows[i - 1].line !== line;
      const item=block.matches("ul,ol,blockquote");
      const exposed=item && !boundary &&
        (i===1 || i===rows.length-1 || rows[i-2]?.line!==line || rows[i+1]?.line!==line);
      penalty = (single && !(item && boundary)) || exposed ? keep : boundary ? 8 : inside;
    }
    segment(bounds.bottom);
  }

  function tableRows(table: HTMLTableElement, bounds: Band, penalty: number) {
    const head = table.tHead;
    const rows = [...table.tBodies].flatMap(body => [...body.rows]);
    if (!head || !rows.length) return add(table, bounds, penalty);
    const start=table.getBoundingClientRect(), htmlKey=key(table,start,height), id=htmlKey&&"table:"+htmlKey;
    let cells=id && metrics.get(id);
    if(!cells || cells.length!==rows.length) {
      cells=rows.map((row,i)=>{
        const rect=row.getBoundingClientRect();
        return {top:rect.top-start.top,bottom:rect.bottom-start.top,line:i};
      });
      remember(id,cells);
    }
    const header = {top: bounds.top, bottom: pixel(start.top+cells[0].top)};
    if (size(header) <= 0 || size(header) >= height / 2) return add(table, bounds, penalty);
    for (let i = 0; i < rows.length; i++) {
      const top = pixel(start.top+cells[i].top);
      const bottom = i + 1 === rows.length ? bounds.bottom : pixel(start.top+cells[i].bottom);
      const first = pieces.length;
      const isolated = i === 1 || i === rows.length - 1;
      add(rows[i], {top, bottom}, i ? (isolated ? 500 : 15) : penalty, header);
      if (!i && pieces[first]) {
        // The first body row already has its header in the source capture.
        pieces[first].top = header.top;
        pieces[first].header = undefined;
      }
    }
  }

  for (const block of article.children) {
    if (block.matches(".pdf-break")) { forced = true; continue; }
    const box = block.getBoundingClientRect();
    const bounds = {top: pixel(box.top), bottom: pixel(box.bottom)};
    if (size(bounds) <= 0) continue;
    const first = pieces.length;
    let penalty = keepNext ? keep : block.matches("hr") ? 180 : 0;
    // A brief introduction often explains the figure or equation just
    // below it. Prefer taking both to the next page over a detached example.
    const previous = block.previousElementSibling;
    if (!penalty && block.matches("figure,.math-block,pre,table,ul,ol") && previous?.matches("p") &&
        previous.getBoundingClientRect().height <= 75) penalty = 55;
    if (!penalty && previous?.matches(".math-block") && block.matches("p")) penalty = 30;
    if (block instanceof HTMLTableElement) tableRows(block, bounds, penalty);
    else add(block, bounds, penalty);
    if (pieces.length === first) continue;
    if (forced || block.hasAttribute("data-chapter")) pieces[first].force = true;
    else if (block.matches("figure,.math-block")) adjustable.set(bounds.top, block);
    keepNext = block.matches(keepWithNext);
    forced = false;
  }
  return {pieces, adjustable};
}

// One bounded refinement after the global pass. Re-measure only if a
// figure or display formula can use actual space left on a preceding page.
function refine(pages: Slice[], adjustable: Map<number, Element>, height: number) {
  const changes: (() => void)[] = [];
  for (let i = 1; i < pages.length; ++i) {
    const el = adjustable.get(pages[i].top);
    if (!el) continue;
    const last = pages[i-1];
    const room = height - size(last.header) - (pages[i].top - last.top);
    if (room < 24) continue;
    if (el.matches("figure")) {
      // If a short closing paragraph follows the figure, leave it space
      // too. Otherwise fitting the picture alone can create a one-line page.
      const suffix = el.nextElementSibling;
      const tail = suffix?.matches("p:last-child")
        ? suffix.getBoundingClientRect().bottom - el.getBoundingClientRect().bottom : 0;
      const change = (tail > 0 ? imageFit(el, room - tail, 0.85) : undefined) ?? imageFit(el, room, 0.85);
      if (change) changes.push(change);
    } else {
      const h = el.getBoundingClientRect().height;
      if (h > room && (h * 0.9 <= room || (h > height / 2 && room > height / 4))) {
        changes.push(() => { fitEquation(el, room, height); });
      }
    }
  }
  for (const change of changes) change();
  return changes.length > 0;
}

// Offer a reversible one-page saving only when consecutive body paragraphs
// provide enough space. Never change fonts, line heights, margins or breaks
// chosen by the author. At most one CSS pixel is borrowed from each gap.
function compactTail(article: HTMLElement, slices: Slice[], height: number, apply: boolean) {
  const last = slices.at(-1), previous = slices.at(-2);
  if (!previous || !last) return;
  const limit = previous.top + height - size(previous.header);
  const excess = last.bottom - limit;
  if (excess <= 0 || excess > 27) return;
  const origin = article.getBoundingClientRect().top;
  const tail = article.lastElementChild;
  const gaps: HTMLElement[] = [];
  const body = "p:not(.sp-table-caption)";
  for (let el = tail; el; el = el.previousElementSibling) {
    if (el.matches(".pdf-break")) return;
    if (Math.round(el.getBoundingClientRect().top - origin) < previous.top) break;
    if (el instanceof HTMLElement && el.matches(body) && el.nextElementSibling?.matches(body)) gaps.push(el);
  }
  if (gaps.length < excess || !tail) return;
  if (!apply) return "available";
  const delta = Math.ceil(excess / gaps.length * 64) / 64;
  for (const p of gaps) p.style.marginBottom = "calc(var(--gap) - " + delta + "px)";
  const end = Math.round(tail.getBoundingClientRect().bottom - origin);
  if (end <= limit) {
    previous.bottom = end;
    slices.pop();
    return "applied";
  }
  for (const p of gaps) p.style.removeProperty("margin-bottom");
}

export function pages(article: HTMLElement, layout: PDFLayout, headings: Heading[]) {
  const {width} = article.getBoundingClientRect();
  const height = Math.floor(width * layout.heightMM / layout.widthMM);
  if (!(height > 0)) throw new Error("无法测量 PDF 的正文宽度。");
  const key=JSON.stringify([width,height,layout.style,layout.format]);
  if(key!==styleKey){clearLayout();styleKey=key;}
  fitContent(article, height);
  const {pieces, adjustable} = measure(article, height);
  let slices = pageBreaks(pieces, height,solver);
  if (refine(slices, adjustable, height)) slices = pageBreaks(measure(article, height).pieces, height,solver);

  // Inline references start at one digit. Grow the reservation only when
  // this document actually spans more digits. Freezing the measured width
  // keeps page numbers stable even in custom faces with proportional digits.
  const pageRefs = [...article.querySelectorAll<HTMLElement>('a[data-ref^="page:"]:not(.sp-missing-ref)')];
  if (pageRefs.length) {
    let digits = 1;
    while (String(slices.length).length > digits) {
      digits = String(slices.length).length;
      for (const ref of pageRefs) ref.textContent = "第 " + "0".repeat(digits) + " 页";
      slices = pageBreaks(measure(article, height).pieces, height, solver);
    }
    const widths = pageRefs.map(ref => ref.getBoundingClientRect().width);
    pageRefs.forEach((ref, i) => { ref.style.width = widths[i] + "px"; });
  }

  const tail = layout.style === "original" ? compactTail(article, slices, height, layout.compact) : undefined;
  const box = article.getBoundingClientRect();
  const titles = new Map(headings.map(h => [h.line, h.title]));
  const sections = Array.from(article.querySelectorAll(heading), h => {
    const line = lineOf(h);
    const prefix = h.querySelector(".pdf-section-number")?.textContent;
    const title = (prefix ? prefix + " " : "") + (titles.get(line) || h.textContent || "…");
    return {id: h.id, line, level: Number(h.tagName[1]), title, y: h.getBoundingClientRect().top - box.top};
  });
  const generated=new Set([...article.querySelectorAll(".sp-contents-title,.sp-contents-entry")].map(el=>
    Math.round(el.getBoundingClientRect().top-box.top)));
  for(const s of slices) if(generated.has(s.top))s.generated=true;
  const targets = [...article.querySelectorAll<HTMLElement>("[id]:not(svg,svg *)")].map(el=>
    ({id:el.id,y:el.getBoundingClientRect().top-box.top}));
  const destinations=new Map<string,number>();
  for(const target of targets) {
    let i=0,hi=slices.length;
    while (i+1<hi) {
      const mid=(i+hi)>>1;
      if(slices[mid].top>Math.round(target.y))hi=mid;else i=mid;
    }
    if(!destinations.has(target.id))destinations.set(target.id,i+1);
  }
  // Both columns are reserved before measuring. A 1-to-2 digit transition
  // cannot change line wrapping and invalidate the chosen page numbers.
  for(const a of article.querySelectorAll<HTMLAnchorElement>('.sp-contents-entry,a[data-ref^="page:"]')) {
    const page=destinations.get(a.getAttribute("href")?.slice(1) ?? "");
    const span=a.querySelector(".sp-target-page");
    if(span)span.textContent=page ? String(page) : "—";
    else if(page)a.textContent="第 "+page+" 页";
  }
  const links = [...article.querySelectorAll<HTMLAnchorElement>("a[href]:not([data-local-link])")].flatMap(a => {
    let href = a.getAttribute("href") ?? "";
    if (href.startsWith("#")) {
      try { href = decodeURIComponent(href); } catch { return []; }
    } else if (/^https?:$/i.test(a.protocol)) href = a.href;
    else return [];
    return Array.from(a.getClientRects(), r => ({
      href, x: r.left - box.left, y: r.top - box.top, width: r.width, height: r.height
    }));
  });
  return {request: layout.request, width, slices, links, sections, targets,
    glyphs:document.documentElement.dataset.mode==="pdf" ? glyphSamples(article) : undefined, tail: tail ?? null, issues: pdfChecks(article,slices,height,destinations)};
}
