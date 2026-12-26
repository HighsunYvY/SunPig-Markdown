import type { Plot } from "./model";

type Pair = [number,number];
const square:Pair[] = [[-1,-1],[1,-1],[1,1],[-1,1]];
const triangle:Pair[] = [[0,-1],[Math.sqrt(3)/2,.5],[-Math.sqrt(3)/2,.5]];
const plus:Pair[] = [[-.34,-1],[.34,-1],[.34,-.34],[1,-.34],[1,.34],[.34,.34],
  [.34,1],[-.34,1],[-.34,.34],[-1,.34],[-1,-.34],[-.34,-.34]];
function rotate(shape:Pair[], angle:number): Pair[] {
  const c=Math.cos(angle), s=Math.sin(angle);
  return shape.map(([x,y])=>[x*c-y*s,x*s+y*c]);
}

// All symbols have the area of a unit circle before scaling. A size column
// therefore encodes the same quantity even when the shape changes.
function equalArea(shape:Pair[]): Pair[] {
  if (!shape.length) return [];
  const twice=shape.reduce((sum,[x,y],i)=>{
    const [x2,y2]=shape[(i+1)%shape.length];
    return sum+x*y2-y*x2;
  },0);
  const f=Math.sqrt(2*Math.PI/Math.abs(twice));
  return shape.map(([x,y])=>[x*f,y*f]);
}
const symbols = [[], square, triangle, rotate(triangle,Math.PI), rotate(square,Math.PI/4),
  plus, rotate(plus,Math.PI/4), rotate(triangle,Math.PI/2), rotate(triangle,-Math.PI/2)].map(equalArea);

export function shape(index:number, x:number, y:number, r:number) {
  const px = (n:number)=>Math.round(n*100)/100;
  if (index===0) {
    const a=px(r), arc="a"+a+","+a+" 0 1,0 ";
    return "M"+px(x-r)+","+px(y)+arc+px(2*r)+",0"+arc+px(-2*r)+",0Z";
  }
  return "M"+symbols[index].map(([a,b])=>px(x+a*r)+","+px(y+b*r)).join("L")+"Z";
}

export function radius(value:number,max:number) {
  // A hollow symbol identifies a measured zero without filling any area.
  if (value===0) return 2.8;
  const r=8.5*Math.sqrt(value/max);
  if (r<.5) throw Error("size 数值跨度过大，较小的点无法辨识。请分组绘制或移除大小映射。");
  return r;
}

// Stable identity across facets even if the second group occurs in reverse
// order. Changing the paint order never changes the row or keyboard order.
export function alignScatter(models: Plot[]) {
  if (models.length<2) return;
  const id=(m:Plot,s:Plot["series"][number])=>
    JSON.stringify([s.group,s.group && m.options.y?.length===1 ? null : s.key]);
  const keys=new Set(models.flatMap(m=>m.series.map(s=>id(m,s))));
  if (keys.size<=symbols.length) {
    const order=[...keys];
    for (const m of models) {
      for (const s of m.series) s.color=order.indexOf(id(m,s));
      m.series.sort((a,b)=>a.color!-b.color!);
    }
  }
  const scales=new Map<string,NonNullable<Plot["sizes"]>[]>();
  for (const m of models) if (m.sizes) {
    const key=m.options.size!;
    if (!scales.has(key)) scales.set(key,[]);
    scales.get(key)!.push(m.sizes);
  }
  for (const group of scales.values()) {
    const min=group.map(g=>g.min).reduce((a,b)=>a.value<=b.value?a:b);
    const max=group.map(g=>g.max).reduce((a,b)=>a.value>=b.value?a:b);
    for (const g of group) { g.min=min; g.max=max; }
  }
}
