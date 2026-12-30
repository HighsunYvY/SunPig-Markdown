import { svg } from "./marks";

// Compose a standalone vector scene first. Keeping HTML out of the encoded
// image avoids foreignObject restrictions, active content and font fetches.
// Use computed colours and positions from the actual light/dark layout.
const attributes = ["fill","fill-opacity","stroke","stroke-width","stroke-linecap","stroke-linejoin",
  "stroke-dasharray","stroke-opacity","opacity","font-size","font-weight","font-family","text-anchor",
  "letter-spacing","font-variant-numeric","dominant-baseline"];
function styledSVG(source: SVGSVGElement) {
  const copy=source.cloneNode(true) as SVGSVGElement;
  const originals=[source,...source.querySelectorAll("*")];
  const copies=[copy,...copy.querySelectorAll("*")];
  for (let i=0;i<copies.length;i++) {
    const style=getComputedStyle(originals[i]);
    const dest=copies[i];
    dest.removeAttribute("style");
    for (const k of attributes) {
      const value=style.getPropertyValue(k);
      if (value && (!i || k==="opacity" || dest.localName==="text" || originals[i].hasAttribute(k) ||
          originals[i].hasAttribute("class") || originals[i].hasAttribute("style"))) dest.setAttribute(k,value);
    }
  }
  copy.querySelectorAll(".sp-inspection").forEach(g=>g.remove());
  return copy;
}

export async function picture(figure:HTMLElement) {
  const origin=figure.getBoundingClientRect(), padding=12;
  const width=Math.ceil(Math.max(figure.scrollWidth,origin.width))+padding*2;
  const height=Math.ceil(origin.height)+padding*2;
  if (!origin.width || !origin.height || !figure.querySelector("svg") || figure.querySelector(".sp-chart-error"))
    throw Error("请先显示完整图形。");
  const scale=Math.min(2,Math.sqrt(15_900_000/(width*height)),8000/width,8000/height);
  if (scale<1) throw Error("图形过大，请拆分子图。");
  const root=svg("svg",{width:Math.round(width*scale),height:Math.round(height*scale),viewBox:`0 0 ${width} ${height}`});
  // System colours are resolved before serialization, including in dark mode.
  const surface=document.createElement("span");
  surface.style.color="var(--surface)";
  figure.append(surface);
  const fill=getComputedStyle(surface).color;
  surface.remove();
  root.append(svg("rect",{width,height,fill}));
  const x=(r:DOMRect)=>r.left-origin.left+padding+figure.scrollLeft;
  const y=(r:DOMRect)=>r.top-origin.top+padding;
  for (const el of figure.querySelectorAll("svg")) {
    if (el.closest(".sp-chart-tip")) continue;
    const r=el.getBoundingClientRect(), copy=styledSVG(el);
    copy.setAttribute("x",String(x(r)));
    copy.setAttribute("y",String(y(r)));
    copy.setAttribute("width",String(r.width));
    copy.setAttribute("height",String(r.height));
    copy.setAttribute("overflow","visible");
    root.append(copy);
  }
  for (const sw of figure.querySelectorAll(".sp-key")) {
    if (sw.closest(".sp-chart-tip")) continue;
    const r=sw.getBoundingClientRect(),style=getComputedStyle(sw);
    root.append(sw.classList.contains("line") ?
      svg("line",{x1:x(r),x2:x(r)+r.width,y1:y(r)+1,y2:y(r)+1,stroke:style.color,
        "stroke-width":2,"stroke-dasharray":sw.classList.contains("dashed")?"6 4":sw.classList.contains("dotted")?"1 4":"none",opacity:style.opacity}) :
      svg("rect",{x:x(r),y:y(r),width:r.width,height:r.height,rx:r.width/4,fill:style.color,
        stroke:style.borderTopColor,"stroke-width":style.borderTopWidth}));
  }
  const walk=document.createTreeWalker(figure,NodeFilter.SHOW_TEXT);
  const range=new Range();
  while (walk.nextNode()) {
    const node=walk.currentNode as Text, parent=node.parentElement!;
    if (parent.closest("svg,.sp-chart-tip,button") || !node.data.trim()) continue;
    const style=getComputedStyle(parent);
    range.selectNodeContents(node);
    const paint=(s:string,r:DOMRect)=>{
      if (!r.width) return;
      const text=svg("text",{x:x(r),y:y(r)+r.height/2,"dominant-baseline":"central",fill:style.color,
        "font-family":style.fontFamily,"font-weight":style.fontWeight,"font-size":style.fontSize});
      text.textContent=s;
      root.append(text);
    };
    if (range.getClientRects().length===1) paint(node.data,range.getBoundingClientRect());
    else {
      for (let i=0;i<node.length;) {
        range.setStart(node,i);
        const c=String.fromCodePoint(node.data.codePointAt(i)!);
        i+=c.length;
        range.setEnd(node,i);
        paint(c,range.getBoundingClientRect());
      }
    }
  }
  const image=new Image();
  image.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(new XMLSerializer().serializeToString(root));
  await image.decode();
  const canvas=document.createElement("canvas");
  canvas.width=image.naturalWidth;
  canvas.height=image.naturalHeight;
  const ctx=canvas.getContext("2d");
  if (!ctx) throw Error("无法生成图形副本。");
  ctx.drawImage(image,0,0);
  return canvas.toDataURL("image/png").split(",")[1];
}
