import { renderFormula } from "./render";
import { compute } from "./layoutBridge";

type WidthFit = {wrap:boolean; scale:number};
type Parts = {begin:string;body:string;end:string;tag:string;cuts:[number,number][]};
type EquationPlan = {scale?:number;fallback?:number;limits:number[];parts?:Parts};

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
  changes.forEach(({el},i)=>{el.style.zoom=String(fits[i].scale);});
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
    const widest = bases.length>1 && !el.querySelector(".katex-newline") ?
      Math.max(...Array.from(bases,base=>base.getBoundingClientRect().width)) : undefined;
    return {tag,gutter,width,needed,widest};
  });
  if (!sizes.length) return;
  const fits = await compute<WidthFit[]>("widths",sizes.map(({tag,...size})=>size));
  displays.forEach((el,i)=>{
    el.style.removeProperty("width");
    const {tag,gutter} = sizes[i], {wrap,scale} = fits[i];
    if (wrap) {
      el.classList.add("pdf-wrap-math");
      // A KaTeX tag is absolutely positioned. Reserve its column even on
      // wrapped lines so operators can break without overlapping the tag.
      if (tag) {
        tag.parentElement!.style.paddingInline = gutter + "px";
        tag.style.top = "50%";
        tag.style.transform = "translateY(-50%)";
      }
    }
    if (scale > 0 && scale < 1) el.style.zoom = String(scale);
  });
}

// Swift supplies the legal UTF-16 cut offsets. Probe KaTeX for the
// height of each candidate, keeping the tag only on the final fragment.
async function splitDerivation(block: Element, display: HTMLElement, room: number, parts:Parts) {
  const {begin, body, end, tag, cuts} = parts;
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
      await fitMath(prefix);
      probeHead = head;
      measured = prefix.getBoundingClientRect().height;
    } while (true);
    if (previous.best !== undefined && bestHead) {
      // Validate both renders before changing the original. Its external
      // number stays with the last fragment, the anchor with the first.
      prefix.replaceChildren(bestHead);
      const tail = renderFormula(begin + body.slice(cuts[previous.best][1]) + end + tag, true);
      const rendered = document.createElement("template");
      rendered.innerHTML = tail;
      const content = rendered.content.firstElementChild;
      if (!content?.matches(".katex-display")) throw Error("公式续排失败。");
      replacement = content;
      display.replaceWith(content);
      await fitMath(block);
      if (block.id) {
        prefix.id = block.id;
        block.removeAttribute("id");
      }
      return prefix;
    }
  } catch {
    // Keep the complete original when a row depends on the preceding one.
    replacement?.replaceWith(display);
  }
  prefix.remove();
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
  const source = display.querySelector("annotation")?.textContent?.trim() ?? "";
  const plan = await compute<EquationPlan>("equation",{room,height,size,extra,zoom,source});
  if (plan.scale !== undefined) {
    display.style.zoom=String(plan.scale);
    if (block.getBoundingClientRect().height <= room) return;
    display.style.zoom=String(zoom);
  }
  if (plan.parts) for (const limit of plan.limits) {
    const prefix=await splitDerivation(block,display,limit,plan.parts);
    if (prefix) return prefix;
  }
  if (plan.fallback !== undefined) display.style.zoom=String(plan.fallback);
}
