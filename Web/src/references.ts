import { compute } from "./layoutBridge";
// Report labels are deliberately explicit. Do not put numbers on a normal
// illustration or change an existing figure/table number supplied by its author.
const heading = "h1,h2,h3,h4,h5,h6";
function removeText(el: Element, n: number, end = false) {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walk.nextNode()) nodes.push(walk.currentNode as Text);
  if (end) nodes.reverse();
  for (const t of nodes) {
    const size = Math.min(t.length, n);
    t.deleteData(end ? t.length - size : 0, size);
    n -= size;
    if (!n) break;
  }
}

// May run more than once on retained split-preview blocks. The original prefix
// is kept on the element so an insertion cannot turn an automatic number manual.
export async function resolveLabels(article: HTMLElement) {
  const labels = [...article.querySelectorAll<HTMLElement>(
    "figcaption,.sp-table-caption,caption:not(:has(.sp-data-caption)),.sp-data-caption,.math-block," + heading
  )];
  const links = [...article.querySelectorAll<HTMLAnchorElement>("a[data-ref]")];
  if (!links.length && !labels.length) return;
  type Entry = {index:number;kind:string;manual:string;id:string;tag:string;prefix?:string;trim?:number;error?:string};
  const plan = await compute<{entries:Entry[];links:(string|null)[]}>("captionScan",{
    items:labels.map(el=>{
      const kind = el.matches(heading) ? "heading" : el.matches(".math-block") ? "eq" : "caption";
      const target = kind === "eq" ? el.querySelector(".pdf-equation-number:not(.sp-auto-label),.katex-tag") : el;
      return {kind,id:el.id,text:target?.textContent ?? "",prefix:el.dataset.prefix,
        number:el.querySelector(".pdf-section-number")?.textContent};
    }),
    links:links.map(a=>(a.dataset.ref?.startsWith("page:")?"page:":"")+(a.getAttribute("href")??"").slice(1)),
    pdf:!!article.closest("[data-mode=pdf]")
  });
  plan.entries.forEach(({index,kind,manual,tag,error,prefix,trim,id})=>{
    const el = labels[index];
    if (trim) { el.id = id; removeText(el,trim,true); }
    if (prefix) {
      el.dataset.prefix = prefix;
      if (!manual) removeText(el,prefix.length);
    }
    if (!manual) {
      let span = el.querySelector<HTMLElement>(":scope > .sp-auto-label");
      if (!span) {
        span = document.createElement("span");
        span.className = "sp-auto-label";
        if (kind === "eq") {
          span.classList.add("pdf-equation-number");
          el.append(span);
        } else el.prepend(span);
      }
      if (span.textContent !== tag) span.textContent = tag;
    }
    if (error) el.dataset.badLabel=error;
    else delete el.dataset.badLabel;
  });
  links.forEach((a,i)=>{
    a.textContent=plan.links[i]??"[@"+a.dataset.ref+"]";
    a.classList.toggle("sp-missing-ref",!plan.links[i]);
  });
}

export function pageBreak() {
  const end = document.createElement("div");
  end.className = "pdf-break";
  end.hidden = true;
  return end;
}

type AcademicContents = { abstract?: HTMLElement; id: string; english: boolean; entries:HTMLElement[] };

export async function prepareContents(article: HTMLElement, level: number, academic?: AcademicContents) {
  if (!level) return;
  const titles = [...article.querySelectorAll<HTMLElement>(
    ":scope > :is(h1,h2,h3,h4,h5,h6):not(.pdf-title,[data-front])"
  )];
  const candidates = academic ? [...academic.entries] : titles;
  if (!candidates.length) return;
  if (academic?.abstract) candidates.unshift(academic.abstract);
  const plan = await compute<{index:number;indent:number}[]>("contents",{
    level,academic:!!academic,levels:candidates.map(h=>Number(h.dataset.academicLevel ?? (academic ? 1 : h.tagName[1])))
  });
  const entries = plan.map(p=>candidates[p.index]);
  if (!entries.length) return;
  const title = document.createElement("div");
  title.className = "sp-contents-title";
  title.textContent = academic?.english ? "Contents" : "目录";
  title.dataset.line = entries[0].dataset.line;
  if (academic) {
    title.id = academic.id;
    if (academic.english) title.lang = "en";
    title.dataset.front = "contents";
    title.dataset.frontTitle = title.textContent;
  }
  const frag = document.createDocumentFragment();
  frag.append(title);
  for (const [i,h] of entries.entries()) {
    const p = document.createElement("a");
    p.className = "sp-contents-entry";
    p.setAttribute("href", "#" + h.id);
    p.dataset.line = h.dataset.line;
    p.style.paddingLeft = plan[i].indent + "em";
    const name = document.createElement("span");
    const clone = h.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".katex-mathml,.footnote-ref").forEach(node => node.remove());
    const prefix = clone.querySelector(".pdf-section-number");
    if (academic) {
      p.dataset.front = "contents";
      p.dataset.depth = h.dataset.academicLevel ?? "1";
      if (prefix) name.append(prefix);
      const dots = document.createElement("span");
      dots.className = "sp-leader";
      // A vector stroke survives Quartz capture at fractional row positions.
      dots.innerHTML = '<svg width="100%" height="3" aria-hidden="true">' +
        '<line x1="1" y1="1.5" x2="100%" y2="1.5" stroke="currentColor" ' +
        'stroke-linecap="round" stroke-dasharray="0.1 7.6"/></svg>';
      p.append(name, dots);
    } else p.append(name);
    name.append(h.dataset.frontTitle || clone.textContent || "…");
    const page = document.createElement("span");
    page.className = "sp-target-page";
    p.append(page);
    frag.append(p);
  }
  frag.append(pageBreak());
  const first = article.querySelector(academic
    ? ":scope > :not([data-front],.pdf-break)"
    : ":scope > :not(.pdf-title,.pdf-subtitle,.pdf-byline,.sp-cover,.pdf-break)");
  if (first) first.before(frag);
}
