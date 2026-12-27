// Geometry is in integer CSS pixels. A repeated table header consumes space
// on the receiving page only. The gaps between blocks disappear at a break.
export type Band = { top: number; bottom: number };
type FrontKind = "cover" | "abstract" | "contents";
export type Slice = Band & {
  line: number; header?: Band; generated?: boolean;
  kind?: FrontKind | "body"; label?: string;
};

export type PageAnchor = { line: number; page: number; offset: number };
export const size = (band?: Band) => band ? band.bottom - band.top : 0;
