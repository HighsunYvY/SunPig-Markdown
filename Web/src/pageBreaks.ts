// Geometry is in integer CSS pixels. A repeated table header consumes space
// on the receiving page only. The gaps between blocks disappear at a break.
export type Band = { top: number; bottom: number; continuation?:string };
type FrontKind = "cover" | "abstract" | "contents";
export type Slice = Band & {
  limit?:number; reserve?:number; notes?:Band[];
  line: number; header?: Band; footer?: number; generated?: boolean;
  kind?: FrontKind | "body"; label?: string;
};

export type PageAnchor = { line: number; page: number; offset: number };
export const size = (band?: Band) => band ? band.bottom - band.top : 0;
export const headerHeight = (band?: Band) => size(band) + (band?.continuation ? 24 : 0);

// KaTeX exposes indivisible bases at legal operators. Minimize uneven
// line lengths, preferring relation signs over a break inside a sum.
export function equationRows(widths:number[],relations:boolean[],room:number) {
  const n=widths.length;
  if (!(room>0) || n<2 || n>600 || widths.some(w=>w>room)) return [];
  const cost=Array<number>(n+1).fill(Infinity), start=Array<number>(n+1).fill(0);
  cost[0]=0;
  for (let end=1;end<=n;end++) {
    let width=0;
    for (let i=end-1;i>=0;i--) {
      width+=widths[i];
      if (width>room) break;
      const score=cost[i]+1+Math.pow(1-width/room,2)+(i && !relations[i-1]?0.09:0);
      if (score<cost[end]) { cost[end]=score; start[end]=i; }
    }
  }
  const ends=[];
  for (let i=n;i>0;i=start[i]) ends.push(i);
  return ends.reverse();
}
