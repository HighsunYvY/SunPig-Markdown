import { minimumChartScale } from "./layout";
import { compute } from "./layoutBridge";
import { headerHeight, type Slice } from "./pageBreaks";

function kind(el:HTMLElement) {
  if (el.matches(".sp-chart")) return el.querySelector("[data-omitted]") ? undefined : "chart";
  if (el.matches(".sp-diagram-error")) return;
  if (el.matches(".sp-diagram")) return "diagram";
  if (el.matches("figure[data-placement=here]")) return "here";
  if (el.matches(".math-block")) return "math";
  if (el.matches("table") && el.closest(".sp-tight")) return "tight";
  return el.localName;
}

function whitespace(article:HTMLElement,slices:Slice[],height:number,origin:number) {
  const blocks = [];
  let manual=false;
  for (const el of article.children) {
    if (!(el instanceof HTMLElement)) continue;
    if (el.matches(".pdf-page-note")) continue;
    if (el.matches(".pdf-break")) { manual = true; continue; }
    const rect = el.getBoundingClientRect();
    const top = Math.round(rect.top - origin), bottom = Math.round(rect.bottom - origin);
    if (bottom <= top) continue;
    const reason = el.matches("figure:not([data-placement=here])") && el.querySelector("img[width]")
      ? "图片指定了宽度，可改为自动宽度或减小尺寸" : undefined;
    blocks.push({top,bottom,reason,kind:kind(el),line:Number(el.dataset.line)||0,group:el.dataset.keepGroup,
      heading:el.matches("h1,h2,h3,h4,h5,h6,.sp-table-caption"),paragraph:el.matches("p"),
      forced:manual||el.hasAttribute("data-chapter"),
      fixed:el.matches(".sp-cover,.sp-contents-title,.sp-contents-entry,[data-placement=top],[data-placement=bottom]")});
    manual=false;
  }
  return compute<{line:number;message:string}[]>("gaps",{height,blocks,
    slices:slices.map(s=>({top:s.top,bottom:s.bottom,line:s.line,header:headerHeight(s.header)+(s.footer??0),
      reserve:s.reserve??0,generated:!!s.generated || !!s.limit || !!s.kind && s.kind!=="body"}))});
}

// Inspect the decoded print DOM and the exact cuts sent to Quartz. External
// links never trigger a network request. Keep diagnostics short and actionable.
export async function pdfChecks(article: HTMLElement, slices: Slice[], height: number, pages: Map<string, string>) {
  const column = article.getBoundingClientRect(), boxes = [];
  const lineOf = (el:Element)=>Number((el.closest("[data-line]") ?? el.querySelector("[data-line]"))?.getAttribute("data-line")) || 1;
  const check =
    'img,.image-placeholder,a[href^="#"],.math-inline > code,.math-block > code,' +
    ".katex-html > .katex-base,.katex-tag,.katex-display,pre,table,.sp-chart,.sp-diagram,blockquote," +
    "[data-endnote],[data-bad-label],[data-duplicate-label],p,th,td,.sp-cover,.sp-contents-entry";
  for (const el of article.querySelectorAll<HTMLElement>(check)) {
    const errors = [el.dataset.badLabel,el.dataset.unsupported].filter(Boolean);
    if (el.hasAttribute("data-crowded")) errors.push(el.hasAttribute("data-wide") ?
      "横排后表格仍较密，建议分组展示数据列" : "表格较宽，建议启用自动横排或精简列名");
    if (el.hasAttribute("data-endnote")) errors.push("部分脚注因篇幅或内容结构保留在文末");
    if (el.matches(".image-placeholder")) errors.push("image");
    if (el.matches(".sp-chart") && el.querySelector("[data-omitted]")) errors.push("chart");
    if (el.matches(".sp-chart") && minimumChartScale(el)>1.005) errors.push("smallChart");
    if (el.matches(".sp-diagram-error")) errors.push("diagram");
    if (el.matches(".math-inline > code,.math-block > code")) errors.push("formula");
    const common = {line:lineOf(el),errors,duplicate:el.dataset.duplicateLabel};
    if (el instanceof HTMLAnchorElement) {
      if (el.dataset.localLink !== undefined) continue;
      let id = "";
      try { id = decodeURIComponent(el.hash.slice(1)); } catch { /* invalid fragment */ }
      boxes.push({...common,id,page:pages.get(id),missing:el.matches(".sp-missing-ref"),
        toc:el.matches(".sp-contents-entry") ? el.querySelector(".sp-target-page")?.textContent ?? "" : undefined,
        reference:el.dataset.ref?.startsWith("page:") ? el.textContent : undefined});
      continue;
    }
    const rect = el.getBoundingClientRect();
    const area=el.closest("[data-wide]")?.getBoundingClientRect() ?? column;
    boxes.push({...common,width:rect.width,height:rect.height,left:rect.left-area.left,right:rect.right-area.right+column.width,
      natural:el instanceof HTMLImageElement ? el.naturalWidth : undefined,
      requested:el instanceof HTMLImageElement && el.width ? Number(el.getAttribute("width")) : undefined,
      scale:el.matches(".katex-display") ? parseFloat(el.style.zoom) : undefined,
      overflow:el.matches("p,pre,th,td,.sp-chart,.sp-diagram,table") ? el.scrollWidth-el.clientWidth : undefined,
      graphic:el.matches(".sp-chart,.sp-cover,.sp-diagram:not(.sp-diagram-error)")});
  }
  for (const row of article.querySelectorAll<HTMLTableRowElement>("tr.pdf-tall-row")) {
    const b = row.getBoundingClientRect(), ink = [];
    const range = new Range(), walker = document.createTreeWalker(row,NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      if (!walker.currentNode.textContent?.trim()) continue;
      range.selectNodeContents(walker.currentNode);
      for (const r of range.getClientRects()) ink.push([r.top-column.top,r.bottom-column.top]);
    }
    boxes.push({line:lineOf(row),errors:[],row:ink,top:b.top-column.top,bottom:b.bottom-column.top});
  }
  for (const h of article.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,.sp-contents-title")) {
    const next = h.nextElementSibling;
    if (!next || next.matches(".pdf-break,[data-chapter]")) continue;
    boxes.push({line:lineOf(h),errors:[],heading:h.getBoundingClientRect().bottom-column.top,
      next:next.getBoundingClientRect().top-column.top});
  }
  const gaps = slices.length > 1 ? await whitespace(article,slices,height,column.top) : [];
  return compute<{line:number;message:string}[]>("review",{
    width:column.width,height,boxes,starts:slices.slice(1).map(s=>s.top),ends:slices.map(s=>s.bottom),gaps
  });
}

// Track the first source location of each distinct printable scalar. Never
// send the document back to Swift in full, or scan code while typing.
export function glyphSamples(article: HTMLElement) {
  const seen = new Set<string>();
  const samples: { line: number; text: string }[] = [];
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (!parent || parent.closest("style,script,title,.katex,code,pre,[hidden],.pdf-break")) continue;
    let text = "";
    for (const ch of node.data)
      if (!seen.has(ch) && !/\s/u.test(ch)) {
        seen.add(ch);
        text += ch;
        if (seen.size >= 32768) break;
      }
    if (text) samples.push({ line: Number(parent.closest<HTMLElement>("[data-line]")?.dataset.line || 1), text });
    if (seen.size >= 32768) break;
  }
  return samples;
}
