import { relativeMarkup } from "./prose";
import { pdfChecks,glyphSamples } from "./pdfChecks";
import { fitInlineMath, fitMath } from "./pdfMath";
import { size, type Band, type PageAnchor } from "./pageBreaks";
import { compute } from "./layoutBridge";
import { sizeCache } from "./sizeCache";
import { alignBottom, fitDerivation, refitDerivations, fitMedia, improve, placeFigures, tighten, mediaBox, plain, movable, type LayoutPass } from "./pageFit";
import type { Heading } from "./render";
import type {PDFLayout} from "./layout";

// Measurements remain local to one WKWebView. Invalidate on any layout or
// typeface change. Only stable text and cell metrics can enter the cache.
type Ink=Band & {line:number};
const metrics = sizeCache<Ink[]>({entries: 1024, total: 2_500_000, perEntry: 700_000, elementCost: 24});
let styleKey = "";
function key(block: Element, box:DOMRect, height:number) {
  if(box.height<66 || block.matches("figure,.math-block,.sp-contents-entry") ||
    block.querySelector("svg,img,.math-inline,.math-block,input,video"))return "";
  const line=lineOf(block);
  const markup=block.outerHTML;
  if(markup.length>512*1024)return "";
  return [box.width, box.height, height, relativeMarkup(markup, line)].join(":");
}

const heading = "h1,h2,h3,h4,h5,h6";
const keepWithNext = heading + ",.sp-table-caption,.pdf-subtitle,.pdf-byline,.pdf-abstract,hr,.sp-contents-title,dt";
const atomic = "img,figure,.math-inline,.math-block,tr,input,hr,.sp-cover,.sp-contents-entry," + keepWithNext;
const lineOf = (el: Element) => Number(el.getAttribute("data-line")) || 1;

// A line can contain many text runs (syntax highlighting, links, emphasis).
// Coalesce overlapping ink first. Place cuts in the middle of the leading,
// leaving backgrounds, quote rules and inline accents on the correct side.
function lines(block: Element, height: number) {
  const box=block.getBoundingClientRect(), id=key(block,box,height);
  const firstLine = lineOf(block);
  const cached=id && metrics.get(id);
  if(cached)return cached.map(b=>({top:box.top+b.top,bottom:box.top+b.bottom,line:firstLine+b.line}));
  const bands: Ink[] = [];
  const code = block.matches("pre");
  let codeLine = firstLine + (block.hasAttribute("data-fence") ? 1 : 0);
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
  walk(block, firstLine);
  if (id && bands.length) metrics.add(id, bands.map(b => ({
    top: b.top - box.top, bottom: b.bottom - box.top, line: b.line - firstLine
  })));
  return bands;
}

async function adjustments(elements:Element[],height:number) {
  const sizes = elements.map(el=>{
    const {top,height:measured} = el.getBoundingClientRect();
    if (el instanceof HTMLTableElement) return {
      measured, header:el.tHead?.getBoundingClientRect().height,
      rows:Array.from(el.rows,row=>row.getBoundingClientRect().height)
    };
    const gaps = [];
    for (let h=el.previousElementSibling; h?.matches(keepWithNext); h=h.previousElementSibling)
      gaps.push(top-h.getBoundingClientRect().top);
    return {measured,gaps};
  });
  type Adjustment = {index:number;room:number;tall:number[]};
  return sizes.length ? compute<Adjustment[]>("printFit",{height,elements:sizes}) : [];
}

async function fitContent(article: HTMLElement, height: number) {
  const cover = article.querySelector<HTMLElement>(':scope > .sp-cover[data-front="cover"]');
  if (cover) {
    const art = cover.querySelector<HTMLImageElement>(".sp-cover-art");
    if (art && !art.naturalWidth) art.remove();
    for (;;) {
      const step = await compute<{dense:boolean;remove:boolean;zoom?:number}>("coverFit",{
        height,measured:cover.getBoundingClientRect().height,dense:cover.classList.contains("sp-cover-dense"),
        art:!!art?.parentElement
      });
      if (step.dense) cover.classList.add("sp-cover-dense");
      else if (step.remove) art?.remove();
      else {
        if (step.zoom) cover.style.zoom = String(step.zoom);
        break;
      }
    }
  }
  await fitInlineMath(article);
  await fitMath(article);
  const figures = [...article.querySelectorAll("figure")];
  const fits = await adjustments(figures,height);
  await fitMedia(fits.map(({index,room})=>({el:figures[index],room})));
  const tables = [...article.querySelectorAll("table")];
  for (const {index,tall} of await adjustments(tables,height))
    for (const row of tall) tables[index].rows[row].classList.add("pdf-tall-row");
  const equations = [...article.querySelectorAll(".math-block")];
  const originals = new Map<string,Element>();
  for (const {index,room} of await adjustments(equations,height)) {
    const block = equations[index], line = block.getAttribute("data-line");
    if (line && block.getBoundingClientRect().height>room-2) originals.set(line,block.cloneNode(true) as Element);
    await fitDerivation(block,room,height);
  }
  return originals;
}

// The renderer collects geometry and semantic marks. Swift constructs the
// fragments, including line/row boundaries, then scores complete page plans.
function measure(article: HTMLElement, height: number) {
  const origin = article.getBoundingClientRect().top;
  const pixel = (y: number) => Math.round(y - origin);
  const boxes = new Map<Element, Band>();
  const blocks = [];
  let forced = false;
  function ink(el:Element,room:number) {
    return lines(el,room).map(b=>[b.top-origin,b.bottom-origin,b.line]);
  }
  function tableRows(table: HTMLTableElement, bounds: Band) {
    const head = table.tHead;
    const rows = [...table.tBodies].flatMap(body => [...body.rows]);
    if (!head || !rows.length) return;
    const start=table.getBoundingClientRect(), htmlKey=key(table,start,height), id=htmlKey&&"table:"+htmlKey;
    let cells=id && metrics.get(id);
    if(!cells || cells.length!==rows.length) {
      cells=rows.map((row,i)=>{
        const rect=row.getBoundingClientRect();
        return {top:rect.top-start.top,bottom:rect.bottom-start.top,line:i};
      });
      if (id) metrics.add(id, cells);
    }
    const header = pixel(start.top+cells[0].top)-bounds.top;
    if (header <= 0 || header*2 >= height) return;
    return rows.map((row,i)=>{
      const band = {top:pixel(start.top+cells[i].top),bottom:i+1===rows.length?bounds.bottom:pixel(start.top+cells[i].bottom)};
      return {band,line:lineOf(row),ink:size(band)>height-header?ink(row,height-header):undefined};
    });
  }
  for (const el of article.children) {
    if (el.matches(".pdf-break")) { forced=true; continue; }
    const rect = el.getBoundingClientRect();
    const band = {top:pixel(rect.top),bottom:pixel(rect.bottom)};
    if (size(band)<=0) continue;
    boxes.set(el,band);
    const prev=el.previousElementSibling;
    const kind=el.matches(".math-block")?"math":el.matches("pre")?"code":el.matches("hr")?"rule":
      el.matches("ul,ol")?"list":el.matches("blockquote")?"quote":el.localName;
    const rows=el instanceof HTMLTableElement ? tableRows(el,band) : undefined;
    // A grid with a common title, legend, or caption stays intact. Only
    // independently titled panels expose their measured row boundaries.
    const grid=el.matches("figure.sp-chart") ? el.querySelector(":scope > .sp-panels:only-child") : null;
    const panels=grid && [...grid.children].every(p=>p.querySelector(":scope > .sp-chart-title"))
      ? Array.from(grid.children,p=>{
          const r=p.getBoundingClientRect();
          return {top:pixel(r.top),bottom:pixel(r.bottom)};
        }) : undefined;
    const indivisible=el.matches(atomic);
    const split=!rows && (size(band)>height || (!indivisible && size(band)>65));
    const canMove = movable(el);
    blocks.push({kind,band,line:lineOf(el),rows,panels,ink:split?ink(el,height):undefined,
      manual:forced || el.hasAttribute("data-chapter"),keepNext:el.matches(keepWithNext),
      group:el.getAttribute("data-keep-group"),front:el.getAttribute("data-front"),
      placement:kind==="figure" ? (el.hasAttribute("data-chart-part")?"part":el.getAttribute("data-placement")):undefined,
      media:kind==="figure"?mediaBox(el):undefined,movable:canMove,prose:canMove?el.textContent:undefined,plain:el.matches(plain),
      lead:prev?.matches("p") ? prev.getBoundingClientRect().height : undefined,
      blocked:!!prev?.matches(".pdf-break,[data-placement=bottom]"),
      continued:el.classList.contains("pdf-continued") || undefined,
      multiline:kind==="math" && !!el.querySelector("annotation")?.textContent?.includes("\\\\")});
    forced=false;
  }
  return {boxes,blocks,elements:[...boxes.keys()]};
}

export async function pages(article: HTMLElement, layout: PDFLayout, headings: Heading[], active: () => boolean) {
  const {width} = article.getBoundingClientRect();
  const height = Math.floor(width * layout.heightMM / layout.widthMM);
  if (!(height > 0)) throw new Error("无法测量 PDF 的正文宽度。");
  const academic = layout.style === "academic";
  const key=JSON.stringify([width,height,layout.style,layout.format]);
  if (key !== styleKey) {
    metrics.clear();
    styleKey = key;
  }
  const originals = await fitContent(article,height);
  const explicit = !!article.querySelector('figure:is([data-placement="top"],[data-placement="bottom"])');
  // A newer revision can supersede any pass while its geometry is in flight.
  const solve = async (placements = true, pass = 0, seen = new Set<Element>()): Promise<LayoutPass> => {
    if (!active()) throw new DOMException("分页已取消", "AbortError");
    const {boxes,blocks,elements} = measure(article,height);
    const solution = await compute<Omit<LayoutPass,"elements"|"boxes">>("pages",{
      blocks,height,academic,placements,pass,compact:!!layout.compact,
      seen:elements.flatMap((el,i)=>seen.has(el)?[i]:[])
    });
    if (!active()) throw new DOMException("分页已取消", "AbortError");
    return {...solution,boxes,elements};
  };
  if (explicit) await placeFigures(await solve(false), height);
  let plan = await improve(await solve(), height, solve);

  // Inline references start at one digit. Grow the reservation only when
  // this document actually spans more digits. Freezing the measured width
  // keeps page numbers stable even in custom faces with proportional digits.
  const pageRefs = [...article.querySelectorAll<HTMLElement>('a[data-ref^="page:"]:not(.sp-missing-ref)')];
  if (pageRefs.length) {
    let digits = 1;
    while (String(plan.slices.length).length > digits) {
      digits = String(plan.slices.length).length;
      for (const ref of pageRefs) ref.textContent = "第 " + "0".repeat(digits) + " 页";
      plan = await solve();
    }
    const widths = pageRefs.map(ref => ref.getBoundingClientRect().width);
    pageRefs.forEach((ref, i) => { ref.style.width = widths[i] + "px"; });
  }

  if (originals.size) plan = await refitDerivations(plan,originals,height,solve);
  const {result, tail} = await tighten(plan, solve, layout.compact);
  if (explicit) alignBottom(result);
  const {slices} = result;
  const box = article.getBoundingClientRect();
  const titles = new Map(headings.map(h => [h.line, h.title]));
  const sections = [...article.querySelectorAll<HTMLElement>(heading + ",[data-front-title]")].flatMap(h => {
    const front = h.dataset.frontTitle;
    if (academic && !front && h.closest("[data-front]")) return [];
    const line = h.dataset.front === "contents" ? 0 : lineOf(h);
    const prefix = h.querySelector(".pdf-section-number")?.textContent;
    const title = front || (prefix ? prefix + " " : "") + (titles.get(line) || h.textContent || "…");
    const level = front ? 1 : Number(h.dataset.academicLevel ?? h.tagName[1]);
    return [{id: h.id, line, level, title, y: h.getBoundingClientRect().top - box.top}];
  });
  if (!academic) {
    const generated = new Set([...article.querySelectorAll(".sp-contents-title,.sp-contents-entry")].map(el =>
      Math.round(el.getBoundingClientRect().top - box.top)));
    for (const s of slices) if (generated.has(s.top)) s.generated = true;
  }
  const blocks = [...article.querySelectorAll<HTMLElement>(":scope > [data-line],figure figcaption[data-line],:scope > table > tbody > tr[data-line]")].flatMap(el => {
    if (el.matches(".sp-contents-title,.sp-contents-entry") || !el.offsetHeight) return [];
    const content = el.matches('figure[data-placement="bottom"]') ? el.firstElementChild ?? el : el;
    return [{line: lineOf(el), y: content.getBoundingClientRect().top - box.top}];
  });
  const targets = [...article.querySelectorAll<HTMLElement>("[id]:not(svg,svg *)")].map(el=>
    ({id:el.id,y:el.getBoundingClientRect().top-box.top}));
  const {anchors,source,transitions,destinations:labels} = await compute<{
    anchors:PageAnchor[];source:number[];transitions:number[];destinations:Record<string,string>
  }>("anchors",{slices,blocks,targets});
  const destinations = new Map(Object.entries(labels));
  // Both columns are reserved before measuring. A 1-to-2 digit transition
  // cannot change line wrapping and invalidate the chosen page numbers.
  for(const a of article.querySelectorAll<HTMLAnchorElement>('.sp-contents-entry,a[data-ref^="page:"]')) {
    const page=destinations.get(a.getAttribute("href")?.slice(1) ?? "");
    const span=a.querySelector(".sp-target-page");
    if (span) span.textContent = page ?? "—";
    else if (page !== undefined) a.textContent = page ? "第 " + page + " 页" : "封面";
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
  return {request: layout.request, width, slices, links, sections, targets, anchors, source, transitions,
    glyphs:document.documentElement.dataset.mode==="pdf" ? glyphSamples(article) : undefined, tail: tail ?? null, issues: await pdfChecks(article,slices,height,destinations)};
}
