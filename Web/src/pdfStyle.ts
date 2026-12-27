import { compute, sampleText } from "./layoutBridge";
import type { PDFLayout } from "./layout";
import { pageBreak, prepareContents } from "./references";

// Only decorate the print column. Keep Markdown, reading mode and author tags intact.
const heading = "h1,h2,h3,h4,h5,h6";
function label(className: string, text: string) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

export async function headings(article:HTMLElement) {
  const items = Array.from(article.children,el=>describe(el as HTMLElement));
  const {title,subtitle,credit} = await compute<Publication>("original",items.map(i=>i.block));
  if (title === undefined) return;
  items[title].el.classList.add("pdf-title");
  if (subtitle !== undefined) items[subtitle].el.classList.add("pdf-subtitle");
  if (credit !== undefined) items[credit].el.classList.add("pdf-byline");
  return items[title].el;
}

type Publication = {
  title?:number; subtitle?:number; credit?:number; front:number[];
  documentTitle:string; documentAuthor:string; date:string; english:boolean; cover:boolean;
  leading?:number; headingScale?:number;
  marks:{index:number;abstract:boolean;english:boolean;name:string;remove:number}[];
  sections:{index:number;level:number;number?:string;contents:boolean;chapter:boolean}[];
  equations:(number|null)[];
};

function describe(el:HTMLElement) {
  const first=el.firstChild, section=el.matches(heading), p=el.matches("p");
  const inline = p && first instanceof HTMLElement && first.matches("strong,em") ? first : null;
  const plain=p && first instanceof Text ? sampleText(first.data,100) : undefined;
  const tail=inline?.nextSibling instanceof Text ? sampleText(inline.nextSibling.data,100) : undefined;
  const text = section || p ? el.textContent ?? "" : "";
  const emph = !!el.firstElementChild?.matches("em:only-child") && el.firstElementChild.textContent===text;
  return {el,first,inline,section,
    block:{tag:el.localName,text:section?text:sampleText(text,100),emph,marker:inline?.textContent,
      plain,tail,isBreak:el.matches(".pdf-break")}};
}

function abstractSheet(article:HTMLElement, items:ReturnType<typeof describe>[], plan:Publication) {
  let intro:HTMLElement|undefined;
  for (const {index,abstract,english,name,remove} of plan.marks) {
    const {el,first,inline,section}=items[index];
    let marker = el;
    if (!section) {
      const key = inline ?? label("pdf-front-label", name);
      if (!inline && first instanceof Text) {
        el.prepend(key);
      }
      if (key.nextSibling instanceof Text) key.nextSibling.deleteData(0,remove);
      if (abstract) {
        marker = key;
        marker.dataset.line = el.dataset.line;
        el.before(marker);
        marker.dataset.front = "abstract";
      } else key.classList.add("pdf-front-label");
    }
    if (abstract) intro ??= marker;
    marker.classList.add(abstract ? "pdf-abstract" : "pdf-keywords");
    if (english) marker.classList.add("pdf-english");
  }
  if (!intro) return;
  for (const i of plan.front) items[i].el.dataset.front="abstract";
  intro.id ||= uniqueID(article,"abstract");
  intro.dataset.frontTitle=intro.matches(".pdf-english")?"Abstract":"摘要";
  items[plan.front.at(-1)!].el.after(pageBreak());
  return intro;
}

function uniqueID(article: HTMLElement, name: string) {
  let id = "sp-" + name;
  while (article.querySelector("#" + id)) id += "-";
  return id;
}

export async function prepareAcademic(article: HTMLElement, layout: PDFLayout) {
  const f=layout.format, info=layout.info;
  const items=Array.from(article.children).filter((el):el is HTMLElement=>el instanceof HTMLElement).map(describe);
  const maths=[...article.querySelectorAll(".math-block")].filter(el=>el.querySelector(".katex-display"));
  const plan=await compute<Publication>("academic",{
    blocks:items.map(i=>i.block),sample:sampleText(article.textContent??"",500),
    title:info?.title??"",author:info?.author??"",date:info?.date??"",cover:!!f?.cover,
    depth:f?.contentsLevel??0,chapter:f?.chapterLevel??0,leading:f?.leading,points:f?.points,headingScale:f?.headingScale,
    manual:Array.from(article.querySelectorAll(".katex-tag"),el=>el.textContent?.trim()??""),
    numbered:maths.map(el=>!!el.querySelector(".katex-tag,.eqn-num"))
  });
  const {documentTitle,documentAuthor,english}=plan;
  if (plan.leading) article.style.lineHeight=plan.leading+"pt";
  if (plan.headingScale) article.style.setProperty("--head-factor",String(plan.headingScale));
  function decorate(index:number|undefined,name:string) {
    if (index===undefined) return;
    const el=items[index].el;
    el.classList.add(name);
    return el;
  }
  const title=decorate(plan.title,"pdf-title"), subtitle=decorate(plan.subtitle,"pdf-subtitle");
  const credit=decorate(plan.credit,"pdf-byline");
  const abstract=abstractSheet(article,items,plan);
  if (plan.cover) {
    const cover = document.createElement("section");
    cover.className = "sp-cover";
    cover.id = uniqueID(article, "cover");
    cover.dataset.front = "cover";
    cover.dataset.frontTitle = english ? "Cover" : "封面";
    cover.dataset.line = title?.dataset.line ?? "1";
    const header = info?.header?.trim();
    if (header) cover.append(label("sp-cover-kind", header));
    const names = document.createElement("div");
    names.className = "sp-cover-titles";
    if (!abstract && title && documentTitle === title.textContent?.trim()) {
      names.append(title);
      if (subtitle) names.append(subtitle);
      credit?.remove();
    } else {
      names.append(label("sp-cover-name", documentTitle));
      if (subtitle) names.append(label("pdf-subtitle", subtitle.textContent ?? ""));
    }
    cover.append(names);
    // Reuse a captioned illustration, without duplicating its ID, label or link.
    const image = article.querySelector<HTMLImageElement>(":scope > figure:has(figcaption) > img:only-of-type");
    if (image) {
      const art = new Image();
      art.className = "sp-cover-art";
      art.alt = "";
      art.src = image.src;
      cover.append(art);
    }
    const credits = document.createElement("div");
    if (documentAuthor) credits.append(label("sp-cover-credit", documentAuthor));
    const when = plan.date;
    if (when) credits.append(label("sp-cover-date", when));
    if (credits.childElementCount) cover.append(credits);
    article.prepend(cover, pageBreak());
  }
  const entries:HTMLElement[]=[];
  for (const section of plan.sections) {
    const el=items[section.index].el;
    el.dataset.academicLevel=String(section.level);
    if (section.chapter) el.dataset.chapter="true";
    if (section.number) el.prepend(label("pdf-section-number",section.number));
    if (section.contents) entries.push(el);
  }
  if (f?.contentsLevel) await prepareContents(article,f.contentsLevel,{abstract,id:uniqueID(article,"contents"),english,entries});
  // Pretty wrapping can spread a handful of Chinese characters across the
  // entire line following consecutive, indivisible inline expressions.
  for (const inline of article.querySelectorAll("p > .math-inline")) {
    let next = inline.nextSibling;
    if (next instanceof Text && !next.data.trim()) next = next.nextSibling;
    if (next instanceof Element && next.matches(".math-inline"))
      inline.parentElement!.classList.add("pdf-inline-series");
  }
  plan.equations.forEach((n,i)=>{
    if (n!=null) maths[i].append(label("pdf-equation-number","("+n+")"));
  });
  return {documentTitle,documentAuthor};
}
