import { minimumChartScale } from "./layout";
import { compute } from "./layoutBridge";
import type { Band, Slice } from "./pageBreaks";
import { fitEquation } from "./pdfMath";

type Action = {kind:"before"|"after"|"scale"|"equation"|"space"; through?:number; gaps?:Adjustment[]; price:number; page:number; index:number; target:number; width:number; height:number};
type Adjustment = {index:number; amount:number};
type Solution = {
  slices: Slice[]; cost:number; moves:Action[]; trials:Action[][]; pinned?:Slice[];
  continuations:{index:number;end:number;room:number}[];
  gaps:Adjustment[]; stretch:Adjustment[]; bottom:Adjustment[]; tail?:"available"|"applied";
};
export type LayoutPass = Solution & {elements:Element[]; boxes:Map<Element,Band>};
type Undo = () => void;
type Solve = (placements?:boolean, pass?:number, seen?:Set<Element>) => Promise<LayoutPass>;

export const plain = "p:not(.sp-table-caption,.pdf-abstract,.pdf-keywords,.pdf-byline,.pdf-subtitle,.sp-bibliography,[data-chapter],[data-keep-group])";
export function movable(el: Element) {
  return el.matches(plain) && !el.querySelector("img,svg,.math-block,a[data-ref],a[href^='#'],.footnote-ref");
}

const plotSelector = ".sp-plot > svg, :scope > svg";
export function mediaBox(figure: Element, room = 0) {
  const img = figure.querySelector("img");
  const plot = figure.matches(".sp-chart,.sp-diagram") && figure.querySelector<SVGSVGElement>(plotSelector);
  if (!plot && (!img?.naturalWidth || figure.querySelector(".sp-photos"))) return;
  if (plot && (figure.querySelectorAll(".sp-plot > svg").length > 1 || figure.matches("[data-chart-part]"))) return;
  const {width,height} = (plot || img!).getBoundingClientRect();
  const minimumScale = plot ? minimumChartScale(plot) : 0;
  return {width,height,room,minimumScale,extra:figure.getBoundingClientRect().height-height,plot:!!plot,
    fixed:!plot && !!img?.hasAttribute("width"),zoom:parseFloat((figure as HTMLElement).style.zoom)||1};
}

function resize(figure:Element, a:Action):Undo {
  const plot = figure.matches(".sp-chart,.sp-diagram") && figure.querySelector<SVGSVGElement>(plotSelector);
  const media = plot || figure.querySelector("img")!;
  const old = media.style.cssText;
  media.style.width = a.width+"px";
  media.style.maxHeight = a.height+"px";
  if (plot) {
    plot.style.height = a.height+"px";
    plot.style.marginInline = "auto";
  }
  return () => {media.style.cssText = old;};
}

export async function fitMedia(items:{el:Element;room:number}[]) {
  if (!items.length) return;
  const measured = items.flatMap(({el,room}) => {
    const box = mediaBox(el,room);
    return box ? [{el,box}] : [];
  });
  if (!measured.length) return;
  const fits = await compute<(Action|null)[]>("media",measured.map(m=>m.box));
  fits.forEach((fit,i)=>{ if (fit) resize(measured[i].el,fit); });
}

async function apply(a:Action, elements:Element[], height:number):Promise<Undo> {
  const el = elements[a.index];
  if (a.kind==="scale") return resize(el,a);
  if (a.kind==="equation") {
    const trial = el.cloneNode(true) as Element;
    el.replaceWith(trial);
    try {
      const head = await fitEquation(trial,a.height,height);
      return () => {head?.remove(); trial.replaceWith(el);};
    } catch (error) {trial.replaceWith(el); throw error;}
  }
  if (a.kind==="space") return () => {};
  const queue = elements.slice(a.index,(a.through ?? a.index)+1);
  const parent = el.parentElement!, original = queue[queue.length-1].nextSibling;
  elements[a.target][a.kind](...queue);
  return () => {for (const item of queue) parent.insertBefore(item,original);};
}

export async function placeFigures(plan:LayoutPass,height:number) {
  for (const action of plan.moves) await apply(action,plan.elements,height);
}

type Trial = {pages:number;cost:number;prices:number[];edges:number[][]};
function winner(plan:LayoutPass,trials:Trial[]) {
  return compute<number>("winner",{cost:plan.cost,pages:plan.slices.length,trials});
}

// Apply the native proposals to the live rendering surface, remeasure and
// roll back each trial. The native engine ranks the actual reflow costs.
export async function improve(plan:LayoutPass,height:number,solve:Solve) {
  const seen = new Set<Element>();
  for (let pass=1; plan.trials.length; pass++) {
    const {elements,trials:choices} = plan;
    for (const t of choices.flat()) seen.add(elements[t.index]);
    const run = async (actions:Action[],undo?:Undo[]) => {
      for (const a of actions) {
        if (a.gaps) {
          const restore = adjustSpaces(elements,a.gaps);
          undo?.push(restore);
        }
        const restore = await apply(a,elements,height);
        undo?.push(restore);
      }
    };
    const trials:Trial[] = [];
    let first:LayoutPass|undefined;
    for (const [k,actions] of choices.entries()) {
      const undo:Undo[] = [];
      try {
        await run(actions,undo);
        const result = await solve(true,pass,seen);
        if (!k) first = result;
        const edges = actions.flatMap(t=>{
          const box = result.boxes.get(elements[t.through ?? t.index]), page = result.slices[t.page];
          return box && page ? [[box.bottom,page.bottom]] : [];
        });
        trials.push({cost:result.cost,pages:result.slices.length,prices:actions.map(a=>a.price),edges});
      } finally {
        for (const restore of undo.reverse()) restore();
      }
    }
    const best = await winner(plan,trials);
    if (best>=0) await run(choices[best]);
    // Equations create fresh DOM nodes. Other actions retain node identity.
    plan = best===0 && first && !choices[0].some(a=>a.kind==="equation") ? first : await solve(true,pass,seen);
  }
  return plan;
}

export async function fitDerivation(block:Element,room:number,height:number,heads:Element[] = []) {
  while (block.getBoundingClientRect().height > room-2) {
    const head = await fitEquation(block,room,height);
    if (!head) break;
    heads.push(head);
    room = height;
  }
}

// Preserve the measured plan until the complete reflow wins, including
// running heads, outer anchors and the number on the final fragment.
export async function refitDerivations(plan:LayoutPass, originals:Map<string,Element>, height:number, solve:Solve) {
  const restore:Undo[] = [];
  try {
    for (const {index,end,room} of plan.continuations) {
      const old = plan.elements.slice(index,end+1);
      const original = originals.get(old[0].getAttribute("data-line") ?? "");
      if (!original || old.at(-1)?.classList.contains("pdf-continued")) continue;
      const trial = original.cloneNode(true) as Element;
      old[0].before(trial);
      for (const part of old) part.remove();
      const created:Element[] = [];
      restore.push(()=>{
        for (const part of created) part.remove();
        trial.replaceWith(...old);
      });
      await fitDerivation(trial,room,height,created);
      if (!created.length) return plan;
    }
    if (!restore.length) return plan;
    const result = await solve(true,24);
    const trial = {pages:result.slices.length,cost:result.cost,prices:[],edges:[]};
    if (await winner(plan,[trial]) !== 0) return plan;
    restore.length = 0;
    return result;
  } finally {
    for (const undo of restore.reverse()) undo();
  }
}

function adjustSpaces(elements:Element[],changes:Adjustment[]):Undo {
  const pairs = changes.map(({index,amount})=>{
    const before=elements[index] as HTMLElement, after=elements[index+1] as HTMLElement;
    const bottom=before.style.marginBottom, top=after.style.marginTop;
    const b=parseFloat(getComputedStyle(before).marginBottom), t=parseFloat(getComputedStyle(after).marginTop);
    // Touch only the dominant margin when adding space. With collapsed
    // positive margins both edges must stay below the new limit on shrink.
    const limit=Math.max(0,Math.max(b,t)-amount);
    return {before,after,bottom,top,b:amount<0 && b>=t ? limit : Math.min(limit,b),
      t:amount<0 && t>b ? limit : Math.min(limit,t)};
  });
  for (const p of pairs) {
    p.before.dataset.tightened="";
    p.before.style.marginBottom=p.b+"px";
    p.after.style.marginTop=p.t+"px";
  }
  return () => {
    for (const p of pairs) {
      delete p.before.dataset.tightened;
      p.before.style.marginBottom=p.bottom;
      p.after.style.marginTop=p.top;
    }
  };
}

export async function tighten(plan:LayoutPass,solve:Solve,compact:boolean) {
  let tail = plan.tail;
  for (const stretch of [false,true]) {
    const changes=stretch ? plan.stretch : plan.gaps;
    if (!changes.length) continue;
    let restore:Undo|undefined=adjustSpaces(plan.elements,changes);
    try {
      const result = await solve(true,24);
      if (stretch && (result.slices.length!==plan.slices.length ||
        result.slices.some((s,i)=>s.line!==plan.slices[i].line))) continue;
      if (await winner(plan,[{pages:result.slices.length,cost:result.cost,prices:[],edges:[]}])===0) {
        if (tail && compact && result.slices.length<plan.slices.length) tail="applied";
        restore=undefined;
        plan=result;
      }
    } finally {
      restore?.();
    }
  }
  return {result:plan,tail};
}

export function alignBottom(plan:LayoutPass) {
  if (!plan.pinned) return;
  plan.slices = plan.pinned;
  for (const change of plan.bottom) {
    const figure = plan.elements[change.index] as HTMLElement;
    figure.style.paddingTop = change.amount / (parseFloat(figure.style.zoom)||1) + "px";
  }
}
