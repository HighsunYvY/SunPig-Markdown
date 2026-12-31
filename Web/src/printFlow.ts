import { minimumChartScale, type PDFLayout } from "./layout";
import { headerHeight, size, type Slice } from "./pageBreaks";

export function paper(layout:PDFLayout, width:number) {
  const unit=width/layout.widthMM;
  const height=Math.floor(unit*layout.heightMM);
  const delta=(layout.sheetHeight-layout.sheetWidth)*unit;
  const wideHeight=Math.floor(unit*layout.heightMM-delta);
  const enabled=layout.format?.autoLandscape !== false && delta>1 && wideHeight>=unit*90;
  return {width,height,wideWidth:enabled ? Math.floor(width+delta) : width,wideHeight:enabled ? wideHeight : height};
}
type Paper = ReturnType<typeof paper>;
const chartPaper=new WeakMap<HTMLElement,Paper>();

export function setChartPaper(article:HTMLElement,layout:PDFLayout) {
  const page=paper(layout,article.getBoundingClientRect().width);
  chartPaper.set(article,page);
  article.dataset.graphHeight=String(page.height-4);
}

// A chart may reject a narrow plotting area before its SVG exists.
// Rebuild the axes and labels using the actual landscape width.
export async function drawChart(figure:HTMLElement,draw:(width:number)=>Promise<void>) {
  const page=figure.parentElement && chartPaper.get(figure.parentElement);
  const retry=page && page.wideWidth>page.width && !figure.matches("[data-keep-group],[data-placement]:not([data-placement=auto])");
  const width=figure.clientWidth;
  try {
    await draw(width);
  } catch (error) {
    if (!retry || !page) throw error;
    const original=figure.style.cssText;
    landscape(figure,page);
    try {
      await draw(figure.clientWidth);
      if (figure.offsetHeight>page.wideHeight-4) throw error;
    } catch {
      delete figure.dataset.wide;
      figure.style.cssText=original;
      throw error;
    }
  }
}

function landscape(el:HTMLElement, page:Paper) {
  el.dataset.wide=String(page.wideHeight);
  el.style.width=page.wideWidth+"px";
  el.style.maxWidth="none";
  el.style.marginInline="0";
}

// Carry a directly attached heading onto the wide sheet when it fits.
function includeHeading(first:HTMLElement, page:Paper, required:number) {
  const title=first.previousElementSibling;
  if (title instanceof HTMLElement && title.matches("h1,h2,h3,h4,h5,h6") &&
      !title.matches("[data-keep-group],[data-front],:has(.footnote-ref)") &&
      title.getBoundingClientRect().height+required+48<page.wideHeight) {
    landscape(title,page);
    first.dataset.wideFollow="";
  }
}

// Preserve numeric tokens, then share surplus width according to observed
// text lengths. A long prose cell can wrap without starving other columns.
function columns(table:HTMLTableElement, page:Paper, ctx:CanvasRenderingContext2D) {
  const count=table.rows[0]?.cells.length;
  if (!count || count>128 || table.querySelector("[colspan],[rowspan]")) return;
  const minimum=Array(count).fill(0) as number[], preferred=minimum.slice();
  const style=getComputedStyle(table.rows[0].cells[0]), em=parseFloat(style.fontSize);
  const pad=parseFloat(style.paddingLeft)+parseFloat(style.paddingRight)+3;
  ctx.font=style.fontWeight+" "+style.fontSize+" "+style.fontFamily;
  const rows=table.rows;
  const step=Math.max(1,Math.floor(rows.length/300));
  for (let i=0;i<rows.length;i+=step) {
    const cells=rows[i].cells;
    if (cells.length!==count) return;
    for (let j=0;j<count;j++) {
      const cell=cells[j], text=(cell.textContent??"").trim().slice(0,256);
      const numeric=/^[+\-−(]?[\d.,:%±/eE+\-−)]+$/.test(text);
      // An inline equation sets a lower bound, not the entire column's
      // preferred width. Prose on either side still needs wrapping space.
      let math=0;
      for (const formula of cell.querySelectorAll(".katex-html"))
        math=Math.max(math,formula.getBoundingClientRect().width);
      const natural=Math.max(math,ctx.measureText(text).width);
      const floor=numeric ? natural : Math.max(math,Math.min(natural,em*(i===0?4:3)));
      minimum[j]=Math.max(minimum[j],pad+Math.max(em,floor));
      preferred[j]=Math.max(preferred[j],pad+Math.min(natural,em*22));
    }
  }
  const total=minimum.reduce((a,b)=>a+b,0);
  const title=table.previousElementSibling;
  const wide=total>page.width && page.wideWidth>page.width && !table.hasAttribute("data-keep-group") &&
    !table.querySelector(".footnote-ref") && !title?.matches(".sp-table-caption:has(.footnote-ref),.sp-table-caption[data-keep-group]");
  if (total>(wide ? page.wideWidth : page.width)) table.dataset.crowded="true";
  if (wide) {
    landscape(table,page);
    let first:HTMLElement=table;
    if (title instanceof HTMLElement && title.matches(".sp-table-caption")) {
      landscape(title,page);
      first=title;
      table.dataset.wideFollow="";
    }
    includeHeading(first,page,(table.tHead?.offsetHeight??0)+(table.tBodies[0]?.rows[0]?.offsetHeight??0)+80);
  }
  if (table.querySelector("img") || table.classList.contains("sp-data-table") && !wide) return;
  const width=wide ? page.wideWidth : table.getBoundingClientRect().width;
  if (!(width>0)) return;
  const weights=preferred.map((v,j)=>Math.sqrt(Math.max(0,v-minimum[j]))+minimum[j]*0.03);
  const sum=weights.reduce((a,b)=>a+b,0);
  const group=document.createElement("colgroup");
  for (let j=0;j<count;j++) {
    const col=document.createElement("col");
    const w=minimum[j]+Math.max(0,width-total)*weights[j]/sum;
    col.style.width=(100*w/Math.max(total,width))+"%";
    group.append(col);
  }
  table.querySelector(":scope > colgroup")?.remove();
  table.insertBefore(group,table.tHead ?? table.firstChild);
  table.style.tableLayout="fixed";
}

export function prepareFlow(article:HTMLElement,page:Paper) {
  const ctx=document.createElement("canvas").getContext("2d");
  if (ctx) for (const table of article.querySelectorAll<HTMLTableElement>(":scope > table")) columns(table,page,ctx);
  if (page.wideWidth===page.width) return;
  for (const block of article.querySelectorAll<HTMLElement>(":scope > :is(figure,.math-block):not([data-keep-group],[data-placement=top],[data-placement=bottom],[data-placement=here])")) {
    if (block.dataset.wide) {
      includeHeading(block,page,block.offsetHeight);
      continue;
    }
    if (block.querySelector(".footnote-ref")) continue;
    const svg=block.querySelector<SVGSVGElement>("svg");
    const img=block.querySelector("img");
    const formula=block.querySelector<HTMLElement>(".katex-display");
    let needed=0;
    if (formula) {
      const bases=formula.querySelectorAll(".katex-html > .katex-base");
      for (const base of bases) needed=Math.max(needed,base.getBoundingClientRect().width);
      needed+=block.offsetWidth-block.clientWidth+2*parseFloat(getComputedStyle(block).paddingLeft);
    } else if (svg) {
      const w=svg.getBoundingClientRect().width;
      needed=Math.max(block.scrollWidth,minimumChartScale(svg)*w);
    } else if (img && !block.querySelector(".sp-photos") && (img.hasAttribute("width") || img.naturalWidth>3.2*img.naturalHeight)) {
      // Pixel density alone does not imply a wider physical size.
      needed=Number(img.getAttribute("width")) || img.naturalWidth/2;
    }
    if (needed<=page.width*1.035) continue;
    const original=block.style.cssText;
    landscape(block,page);
    if (block.getBoundingClientRect().height>page.wideHeight-3) {
      delete block.dataset.wide;
      block.style.cssText=original;
    } else includeHeading(block,page,block.offsetHeight);
  }
}

// Split the endnote list into measured, independent print bands. Retain
// unusually large or nested notes in the original list, with their numbers.
export function prepareNotes(article:HTMLElement,height:number) {
  const section=article.querySelector<HTMLElement>(":scope > .footnotes");
  const notes:{ref:Element;el:HTMLElement;height:number}[]=[];
  if (!section) return notes;
  const refs=new Map<string,Element>();
  for (const ref of article.querySelectorAll<HTMLAnchorElement>(".footnote-ref a")) {
    if (section.contains(ref)) continue;
    const id=ref.getAttribute("href")?.slice(1);
    if (id && !refs.has(id)) refs.set(id,ref);
  }
  const list=section.querySelector("ol");
  if (!list) return notes;
  const totals=new Map<Element,number>();
  for (const [i,item] of [...list.children].entries()) {
    if (!(item instanceof HTMLLIElement)) continue;
    item.value=i+1;
    const ref=refs.get(item.id);
    if (!ref || item.querySelector(".footnote-ref,table,figure,img") || ref.closest("[data-front],[data-wide]")) {
      section.dataset.endnote="true";
      continue;
    }
    let parent=ref;
    while (parent.parentElement && parent.parentElement!==article) parent=parent.parentElement;
    const el=document.createElement("section"), ol=document.createElement("ol");
    el.className="footnotes pdf-page-note";
    el.append(ol);
    const next=item.nextSibling;
    ol.append(item);
    article.append(el);
    const h=Math.ceil(el.getBoundingClientRect().height)+2;
    const sum=h+(totals.get(parent)??0);
    const atomicHeight=parent instanceof HTMLTableElement ?
      (parent.tHead?.offsetHeight??0)+(ref.closest("tr")?.offsetHeight??0)+48 :
      parent.matches("p,blockquote,ol,ul") ? 0 : parent.getBoundingClientRect().height;
    if (sum>height*0.35 || sum+atomicHeight>height) {
      section.dataset.endnote="true";
      list.insertBefore(item,next);
      el.remove();
      continue;
    }
    totals.set(parent,sum);
    el.style.height=h+"px";
    notes.push({ref,el,height:h});
  }
  if (!list.children.length) {
    if (section.previousElementSibling?.matches(".footnotes-sep")) section.previousElementSibling.remove();
    section.remove();
  }
  return notes;
}

export function measureNotes(notes:ReturnType<typeof prepareNotes>,origin:number) {
  return notes.map(({ref,height,el})=>{
    const rect=ref.getBoundingClientRect();
    const top=Math.round(el.getBoundingClientRect().top-origin);
    return {y:Math.round(rect.top+rect.height/2-origin),height,top,bottom:top+height};
  }).sort((a,b)=>a.y-b.y);
}

export function assignNotes(slices:Slice[], notes:ReturnType<typeof measureNotes>,height:number) {
  let i=0;
  for (const note of notes) {
    while (i+1<slices.length && note.y>=slices[i].bottom) i++;
    const s=slices[i];
    (s.notes??=[]).push({top:note.top,bottom:note.bottom});
  }
  const offsets=new Map<number,{page:number;offset:number}>();
  slices.forEach((s,page)=>{
    let offset=(s.limit??height)-(s.reserve??0);
    for (const band of s.notes??[]) {
      offsets.set(band.top,{page,offset});
      offset+=size(band);
    }
  });
  return offsets;
}

export function quality(slices:Slice[],height:number) {
  const pages=slices.filter(s=>!s.generated && (!s.kind || s.kind==="body"));
  const fill=pages.map(s=>Math.min(1,(size(s)+headerHeight(s.header)+(s.footer??0)+(s.reserve??0))/(s.limit??height)));
  const mean=fill.reduce((a,b)=>a+b,0)/Math.max(1,fill.length);
  return {bodyPages:pages.length,utilization:Math.round(mean*100),
    widePages:slices.filter(s=>s.limit).length,footnotes:slices.reduce((a,s)=>a+(s.notes?.length??0),0)};
}
