// Layout is measured in the same WebKit document that the reader sees.
// Rectangles delimit rows of glyphs and elements which should stay together.
export function pages(article: HTMLElement) {
  const box = article.getBoundingClientRect();
  const width = box.width;
  const maxHeight = Math.floor(width * (297 - 36) / (210 - 36)) - 1;
  const blocked: [number, number][] = [];
  const keep = (r: DOMRect, extra = 0) => {
    const a = Math.max(0,Math.floor(r.top - box.top));
    const b = Math.ceil(r.bottom - box.top) + extra;
    if (b > a && b - a < maxHeight) blocked.push([a,b]);
  };
  const range = new Range();
  const walk = (element:Element) => {
    if (element.matches("pre,blockquote,table,tr,img,.math-block,.katex,li,figure,h1,h2,h3,h4,h5,h6")) {
      const r = element.getBoundingClientRect();
      const heading = /^H[1-6]$/.test(element.tagName);
      if (r.height < (heading ? maxHeight - 70 : maxHeight - 3)) {
        keep(r, heading ? 40 : 0);
        return;
      }
    }
    for (const child of element.childNodes) {
      if (child instanceof Element) walk(child);
      else if (child.nodeType === Node.TEXT_NODE && child.textContent?.trim()) {
        range.selectNodeContents(child);
        for (const rect of range.getClientRects()) keep(rect);
      }
    }
  };
  walk(article);
  blocked.sort((a,b)=>a[0]-b[0]);
  const spans:[number,number][]=[];
  for (const [a,b] of blocked) {
    const prev = spans.at(-1);
    if (prev && a < prev[1]) prev[1] = Math.max(b,prev[1]);
    else spans.push([a,b]);
  }
  const end = Math.max(1, Math.ceil(box.height));
  const cuts = [0];
  let index=0;
  for (let top=0; top<end;) {
    let bottom = Math.min(top+maxHeight,end);
    while(index<spans.length && spans[index][1] <= bottom) index++;
    const next = spans[index];
    if (bottom<end && next && next[0] < bottom && next[0] > top) bottom=next[0];
    cuts.push(bottom);
    top=bottom;
  }
  const links = Array.from(article.querySelectorAll<HTMLAnchorElement>("a[href]"))
    .filter(a=>/^https?:$/i.test(a.protocol))
    .flatMap(a=>Array.from(a.getClientRects(),r=>({
      href:a.href,x:r.left-box.left,y:r.top-box.top,width:r.width,height:r.height
    })));
  return {width,cuts,links};
}
