// Build once per redraw. Sorted series need no index allocation. A trajectory
// in source order keeps the original indices for tooltips and keyboard access.
export function nearest(xs: number[], ys: (i:number)=>number[], scatter:boolean) {
  const n = xs.length;
  const sorted = xs.every((p,i)=>!i || p>=xs[i-1]) ? undefined
    : xs.map((_,i)=>i).sort((i,j)=>xs[i]-xs[j]);
  const at = (i:number) => sorted ? sorted[i] : i;
  const lowerBound=(x:number)=>{
    let a = 0, b = n;
    while (a < b) {
      const k = (a+b) >> 1;
      if (xs[at(k)] < x) a=k+1;
      else b=k;
    }
    return a;
  };
  function locate(x:number,y:number) {
    const a=lowerBound(x);
    let left = a-1, right = a, best = Infinity, nearestY = Infinity, index = -1;
    while (left >= 0 || right < n) {
      const l = left >= 0 ? x-xs[at(left)] : Infinity;
      const r = right < n ? xs[at(right)]-x : Infinity;
      const i = at(l <= r ? left-- : right++);
      const dx = Math.min(l,r)**2;
      if (dx > best) break;
      let dy = Infinity;
      for (const p of ys(i)) dy = Math.min(dy,(p-y)**2);
      const d = scatter ? dx+dy : dx;
      if (d < best || d === best && dy < nearestY) {
        best=d; nearestY=dy; index=i;
      }
    }
    return index;
  }
  function nearby(index:number, distance:number) {
    const x=xs[index], values=ys(index), hits:number[]=[];
    if (!values.length) return hits;
    for (let k=lowerBound(x-distance);k<n;k++) {
      const j=at(k), dx=xs[j]-x;
      if (dx>distance) break;
      if (j!==index && ys(j).some(y=>values.some(v=>dx*dx+(y-v)**2<=distance**2))) hits.push(j);
      // The popover has room for two neighbours and a keyboard hint.
      if (hits.length===3) break;
    }
    return hits;
  }
  return Object.assign(locate,{nearby});
}
