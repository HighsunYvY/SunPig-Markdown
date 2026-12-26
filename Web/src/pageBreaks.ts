// Geometry is in integer CSS pixels. A repeated table header consumes space
// on the receiving page only. The gaps between blocks disappear at a break.
export type Band = { top: number; bottom: number };
export type Piece = Band & {
  line: number;
  penalty: number; // cost of breaking *before* this piece
  header?: Band;
  force?: boolean;
};
export type Slice = Band & { line: number; header?: Band; generated?:boolean };

export const keep = 10_000;
export const size = (band?: Band) => band ? band.bottom - band.top : 0;

// Find the cheapest route through safe line/row boundaries. For each end
// point only look back one physical page, including on long documents.
// A finite keep cost lets an impossible heading chain still make progress.
// Only retain the last solve, never the source text or a web view. The
// recurrence depends on geometry, boundary penalties and header height. Line
// numbers can shift independently and are always read from the new pieces.
export type BreakCache = {
  last?: {height:number;pieces:Piece[];cost:Float64Array;parent:Int32Array};
  reused?:number;
};
function same(a:Piece,b:Piece,offset=0) {
  return a.top-b.top===offset && a.bottom-b.bottom===offset && a.force===b.force &&
    a.penalty===b.penalty && size(a.header)===size(b.header);
}
export function pageBreaks(pieces: Piece[], height: number, cache?:BreakCache): Slice[] {
  const n = pieces.length;
  if (!n) {
    if(cache) {cache.last=undefined;cache.reused=0;}
    return [{top: 0, bottom: 1, line: 1}];
  }
  const cost = new Float64Array(n + 1).fill(Infinity);
  const parent = new Int32Array(n + 1);
  cost[0] = 0;
  const old=cache?.last?.height===height ? cache.last : undefined;
  const previous=old?.pieces ?? [], m=previous.length;
  let prefix=0,suffix=n;
  if(old && m) {
    // The next piece decides whether this end is a forced end.
    while(prefix<Math.min(m,n) && same(pieces[prefix],previous[prefix]) &&
      (prefix+1===m || !!previous[prefix+1]?.force)===(prefix+1===n || !!pieces[prefix+1]?.force))prefix++;
    parent.set(old.parent.subarray(0,prefix+1));
    cost.set(old.cost.subarray(0,prefix+1));
    const offset=pieces[n-1].bottom-previous[m-1].bottom;
    while(suffix>prefix && suffix>n-m && same(pieces[suffix-1],previous[suffix-1+m-n],offset))suffix--;
  }
  let reused=prefix,stable=n+1,delta=NaN;
  for (let end = prefix+1; end <= n; end++) {
    const bottom = pieces[end - 1].bottom;
    const isLast = end === n || pieces[end].force;
    for (let start = end - 1; start >= 0; start--) {
      const first = pieces[start];
      const body = bottom - first.top;
      if (body > height) break;
      const used = body + size(first.header);
      if (used <= height) {
        // Do not spread content uniformly across the final pages. A short
        // tail costs a little, an unnecessary extra page costs much more.
        const slack = Math.max(0, (isLast ? 0.25 : 1) - used / height);
        // Fixed point makes equal-cost comparisons stable across a moved suffix.
        const score = cost[start] + Math.round(1e5*(1400 + 1100 * slack * slack +
          (first.force || !start ? 0 : first.penalty)));
        if (score < cost[end]) {
          cost[end] = score;
          parent[end] = start;
        }
      }
      if (first.force) break;
    }
    if(old && end>=suffix && end<n && end+m-n>0 && Number.isFinite(cost[end])) {
      const change=cost[end]-old.cost[end+m-n];
      if(change!==delta) {stable=end;delta=change;}
      // Every possible predecessor on the next page must be in the matching
      // window with the SAME cost offset. Only then is reuse exact by induction.
      if(pieces[end].force || (stable<end && pieces[end].bottom-pieces[stable-1].top>height)) {
        for(let j=end+1;j<=n;j++) {
          parent[j]=old.parent[j+m-n]+n-m;
          cost[j]=old.cost[j+m-n]+delta;
        }
        reused+=n-end;
        break;
      }
    }
  }
  if (!Number.isFinite(cost[n])) throw new Error("正文区域过小，请调整纸张、页边距或超高内容。");
  if(cache) {cache.last={height,pieces,cost,parent}; cache.reused=reused;}
  const pages: Slice[] = [];
  for (let end = n; end > 0; end = parent[end]) {
    const {top, line, header} = pieces[parent[end]];
    const page: Slice = {top, bottom: pieces[end - 1].bottom, line};
    if (header) page.header = header;
    pages.push(page);
  }
  return pages.reverse();
}
