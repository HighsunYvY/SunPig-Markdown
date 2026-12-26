// Geometry is in integer CSS pixels. A repeated table header consumes space
// on the receiving page only. The gaps between blocks disappear at a break.
export type Band = { top: number; bottom: number };
export type Piece = Band & {
  line: number;
  penalty: number; // cost of breaking *before* this piece
  header?: Band;
  force?: boolean;
};
export type Slice = Band & { line: number; header?: Band };

export const keep = 10_000;
export const size = (band?: Band) => band ? band.bottom - band.top : 0;

// Find the cheapest route through safe line/row boundaries. For each end
// point only look back one physical page, including on long documents.
// A finite keep cost lets an impossible heading chain still make progress.
export function pageBreaks(pieces: Piece[], height: number): Slice[] {
  const n = pieces.length;
  if (!n) return [{top: 0, bottom: 1, line: 1}];
  const cost = new Float64Array(n + 1).fill(Infinity);
  const parent = new Int32Array(n + 1);
  cost[0] = 0;
  for (let end = 1; end <= n; end++) {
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
        const score = cost[start] + 1400 + 1100 * slack * slack +
          (first.force || !start ? 0 : first.penalty);
        if (score < cost[end]) {
          cost[end] = score;
          parent[end] = start;
        }
      }
      if (first.force) break;
    }
  }
  if (!Number.isFinite(cost[n])) throw new Error("文档中有无法容纳在 A4 上的内容。");
  const pages: Slice[] = [];
  for (let end = n; end > 0; end = parent[end]) {
    const {top, line, header} = pieces[parent[end]];
    const page: Slice = {top, bottom: pieces[end - 1].bottom, line};
    if (header) page.header = header;
    pages.push(page);
  }
  return pages.reverse();
}
