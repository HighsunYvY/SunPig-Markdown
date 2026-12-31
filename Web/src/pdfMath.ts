import { equationRows } from "./pageBreaks";
import { renderFormula } from "./render";
import { compute } from "./layoutBridge";

type WidthFit = {wrap:boolean; scale:number};
type Parts = {begin:string;body:string;end:string;tag:string;cuts:[number,number][];preferred:number[]};
type EquationPlan = {scale?:number;fallback?:number;limits:number[];parts?:Parts};

// Use the actual math font, including a custom body size.
function legible(el: HTMLElement, scale: number) {
  const font = parseFloat(getComputedStyle(el.querySelector(".katex") ?? el).fontSize);
  return Math.min(1, Math.max(scale, 8 * 96 / 72 / font));
}

// A fraction or matrix in a sentence can be wider than its containing
// block (especially in table cells). Only reduce indivisible KaTeX bases;
// ordinary inline equations retain their natural line breaks.
export async function fitInlineMath(root: Element) {
  const changes: {el: HTMLElement; width: number; needed:number}[] = [];
  for (const inline of root.querySelectorAll<HTMLElement>(".math-inline")) {
    const parent = inline.closest<HTMLElement>("p,li,td,th,figcaption,h1,h2,h3,h4,h5,h6");
    if (!parent) continue;
    const style = getComputedStyle(parent);
    const width = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2;
    const punctuation = inline.classList.contains("math-with-mark") ? parseFloat(style.fontSize) : 0;
    const bases = inline.querySelectorAll<HTMLElement>(".katex-html > .katex-base");
    bases.forEach((el, i) => {
      const room = width - (i === bases.length - 1 ? punctuation : 0);
      const needed = el.getBoundingClientRect().width;
      if (room > 0 && needed > room) changes.push({el,width:room,needed});
    });
  }
  if (!changes.length) return;
  const fits = await compute<WidthFit[]>("widths",changes.map(({width,needed})=>({width,needed})));
  changes.forEach(({el},i)=>{el.style.zoom=String(legible(el,fits[i].scale));});
}

// KaTeX marks legal breaks after binary and relational operators with separate
// bases. Keep fractions, radicals, matrices and their delimiters intact.
export async function fitMath(root: Element) {
  const displays = [...root.querySelectorAll<HTMLElement>(".math-block > .katex-display")];
  for (const el of displays) el.style.width = "max-content";
  const sizes = displays.map(el => {
    const parent = el.parentElement!;
    const style = getComputedStyle(parent);
    const width = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 1;
    const tag = el.querySelector<HTMLElement>(".katex-html > .katex-tag");
    const gutter = tag ? Math.ceil(tag.getBoundingClientRect().width) + 8 : 0;
    const needed = el.getBoundingClientRect().width;
    const bases = el.querySelectorAll(".katex-html > .katex-base");
    const items=Array.from(bases).filter(base=>base.parentElement===el.querySelector(".katex-html"));
    const widths=items.map(base=>base.getBoundingClientRect().width);
    const widest = widths.length>1 && !el.querySelector(".katex-newline") ? Math.max(...widths) : undefined;
    return {tag,gutter,width,needed,widest,items,widths};
  });
  if (!sizes.length) return;
  const fits = await compute<WidthFit[]>("widths",sizes.map(({width,needed,gutter,widest})=>({width,needed,gutter,widest})));
  displays.forEach((el,i)=>{
    el.style.removeProperty("width");
    const {tag,gutter,items,widths,width} = sizes[i], {wrap,scale} = fits[i];
    if (wrap) {
      el.classList.add("pdf-wrap-math");
      const ends=equationRows(widths,items.map(base=>!!base.querySelector(":scope > .mrel")),width-2*gutter-1);
      let start=0;
      for (const end of ends) {
        const row=document.createElement("span");
        row.className="pdf-equation-row";
        items[start].before(row);
        row.append(...items.slice(start,end));
        start=end;
      }
      // A KaTeX tag is absolutely positioned. Reserve its column even on
      // wrapped lines so operators can break without overlapping the tag.
      if (tag) {
        tag.parentElement!.style.paddingInline = gutter + "px";
        tag.style.top = "50%";
        tag.style.transform = "translateY(-50%)";
      }
    }
    if (scale > 0 && scale < 1) el.style.zoom = String(legible(el,scale));
  });
}

// Swift supplies the legal UTF-16 cut offsets. Probe KaTeX for the
// height of each candidate, keeping the tag only on the final fragment.
async function splitDerivation(block: Element, display: HTMLElement, room: number, parts:Parts) {
  const {begin, body, end, tag, cuts} = parts;
  // Apply the full equation's alignment tracks to each independently
  // rendered fragment. Nested matrices keep their own column widths.
  const columns = (el:Element) => el.querySelector(".katex-html .mtable")
    ?.querySelectorAll<HTMLElement>(":scope > [class^=col-align] > .vlist-t");
  const tracks = Array.from(columns(display) ?? [], col=>getComputedStyle(col).width);
  function align(el:Element) {
    const cols = columns(el);
    if (cols?.length === tracks.length) cols.forEach((col,i)=>{col.style.width = tracks[i];});
  }
  const prefix = block.cloneNode(false) as HTMLElement;
  prefix.removeAttribute("id");
  prefix.classList.add("pdf-continued");
  block.before(prefix);
  let replacement: Element | undefined;
  try {
    type Probe = {next?:number;best?:number;lower:number;upper:number};
    let previous:Probe|undefined, measured:number|undefined;
    const total = block.getBoundingClientRect().height;
    let bestHead:Element|undefined, probeHead:Element|undefined;
    do {
      const prior = previous?.next;
      previous = await compute<Probe>("probe",{count:cuts.length,room,previous,measured,total:previous ? undefined : total});
      if (prior !== undefined && previous.best === prior) bestHead = probeHead;
      const mid = previous.next;
      if (mid === undefined) break;
      prefix.innerHTML = renderFormula(begin + body.slice(0, cuts[mid][0]) + end, true);
      const head = prefix.firstElementChild;
      if (!head?.matches(".katex-display")) throw Error("公式续排失败。");
      align(head);
      await fitMath(prefix);
      probeHead = head;
      measured = prefix.getBoundingClientRect().height;
    } while (true);
    if (previous.best !== undefined && bestHead) {
      // Validate both renders before changing the original. Its external
      // number stays with the last fragment, the anchor with the first.
      let cut = previous.best;
      for (const i of parts.preferred) {
        // A soft displaybreak hint may move the cut back by one legal
        // row. Hard breaks were already applied by authorBreaks.
        if (i > previous.best || i < previous.best-1) continue;
        if (i === previous.best) break;
        prefix.innerHTML = renderFormula(begin + body.slice(0,cuts[i][0]) + end,true);
        const preferred = prefix.firstElementChild;
        if (!preferred?.matches(".katex-display")) continue;
        align(preferred);
        await fitMath(prefix);
        if (prefix.getBoundingClientRect().height <= room) { bestHead=preferred; cut=i; break; }
      }
      prefix.replaceChildren(bestHead);
      const tail = renderFormula(begin + body.slice(cuts[cut][1]) + end + tag, true);
      const rendered = document.createElement("template");
      rendered.innerHTML = tail;
      const content = rendered.content.firstElementChild;
      if (!content?.matches(".katex-display")) throw Error("公式续排失败。");
      replacement = content;
      display.replaceWith(content);
      align(content);
      await fitMath(block);
      if (block.id) {
        prefix.id = block.id;
        block.removeAttribute("id");
      }
      block.removeAttribute("data-chapter");
      return prefix;
    }
  } catch {
    // Keep the complete original when a row depends on the preceding one.
    replacement?.replaceWith(display);
  }
  prefix.remove();
}

function sourceOf(display:HTMLElement) {
  return (display.dataset.breakSource ?? display.querySelector("annotation")?.textContent ?? "").trim();
}

export async function authorBreaks(root:HTMLElement,height:number) {
  for (const el of root.querySelectorAll<HTMLElement>(":scope > .math-block")) {
    for (;;) {
      const display=el.querySelector<HTMLElement>(".katex-display[data-break-source]");
      if (!display) break;
      const source=sourceOf(display);
      if (!source.includes("\\displaybreak")) break;
      const {parts}=await compute<EquationPlan>("equation",
        {source,room:height,height,extra:0,size:0,zoom:1,explicitOnly:true});
      if (!parts || !await splitDerivation(el,display,Number.MAX_SAFE_INTEGER,parts)) break;
      el.dataset.chapter="true";
      el.dataset.authorBreak="true";
    }
  }
}

// Fit a near miss to the remaining space. Otherwise keep a single equation
// together and allow long derivations to continue at a real row boundary.
export async function fitEquation(block: Element, room: number, height: number) {
  const display = block.querySelector<HTMLElement>(".katex-display");
  if (!display) return;
  const size = display.getBoundingClientRect().height;
  if (size <= 0) return;
  const extra = block.getBoundingClientRect().height - size + 2;
  const zoom = parseFloat(display.style.zoom) || 1;
  const source = sourceOf(display);
  const plan = await compute<EquationPlan>("equation",{room,height,size,extra,zoom,source});
  if (plan.scale !== undefined) {
    display.style.zoom=String(legible(display,plan.scale));
    if (block.getBoundingClientRect().height <= room) return;
    display.style.zoom=String(zoom);
  }
  if (plan.parts) for (const limit of plan.limits) {
    const prefix=await splitDerivation(block,display,limit,plan.parts);
    if (prefix) return prefix;
  }
  if (plan.fallback !== undefined) {
    display.style.zoom=String(legible(display,plan.fallback));
    if (block.getBoundingClientRect().height > height)
      throw Error("第 "+block.getAttribute("data-line")+" 行公式超过一页。请在推导行之间设置分页点，或更换纸张。");
  }
}
