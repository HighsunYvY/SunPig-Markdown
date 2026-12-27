// Single-weight toolbar symbols, on a common 24 point grid.
const strokes: Record<string, string> = {
  sidebar: "M5 4H19Q22 4 22 7V17Q22 20 19 20H5Q2 20 2 17V7Q2 4 5 4ZM9 4V20M5 8H6M5 11H6",
  outline: "M3 5h.6M3 12h.6M3 19h.6M9 5h12M9 12h12M9 19h12",
  back: "M15.5 3.5 7 12l8.5 8.5",
  down: "M5 9l7 7 7-7",
  next: "M9 5l7 7-7 7",
  check: "M4 12l5.5 5.5L20 5",
  insert: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM8 12h8M12 8v8",
  live: "M3 21l1-5L17 3q2-2 4 0t0 4L8 20l-5 1ZM15 5l4 4M12 21h9",
  source: "M7 6l-6 6 6 6M17 6l6 6-6 6M14 4l-4 16",
  split: "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM12 4v16",
  workspace:"M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM8 4v16M16 4v16",
  read: "M2 5q5-3 10 0 5-3 10 0v15q-5-3-10 0-5-3-10 0ZM12 5v15",
  paper: "M5 22V2h9l6 6v14ZM14 2v6h6M9 13h7M9 17h7",
  pdf: "M5 22V2h9l6 6v14ZM14 2v6h6M8 18v-6h2q2 0 2 2t-2 2H8M15 12v6m0-6h2m-2 3h2",
  theme: "M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z",
  light: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2",
  dark: "M20.5 15a9 9 0 0 1-11-12 9.6 9.6 0 1 0 11 12Z",
  settings: "M2 5h11m5 0h4M2 12h4m5 0h11M2 19h11m5 0h4M18 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM11 12a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM18 19a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  export: "M8 8H5q-2 0-2 2v10q0 2 2 2h14q2 0 2-2V10q0-2-2-2h-3M12 15V1M7 6l5-5 5 5",
  folder: "M2 19V5q0-2 2-2h5l3 3h8q2 0 2 2v11q0 2-2 2H4q-2 0-2-2ZM2 10h20",
  collapse: "M5 5v14m13-13-6 6 6 6",
  doc: "M5 4a2 2 0 0 1 2-2h7l5 5v13a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2ZM13 2v6h6",
  refresh: "M21 4v6h-6m-12 10v-6h6m12-4a9 9 0 0 0-17-2m-1 6a9 9 0 0 0 17 2",
  filter: "M3 4h18l-7 9v7l-4-1v-6Z",
  bookmark: "M5 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-4-7 4Z",
  minus: "M5 12h14",
  plus: "M5 12h14M12 5v14",
  save: "M3 3h14l4 4v14H3ZM7 3v6h9V3M7 21v-7h10v7",
  table: "M2 4h20v16H2ZM2 10h20M2 15h20M9 10v10M15 10v10",
  chart: "M3 3v18h18M7 15l4-5 4 2 6-8",
  photo: "M4 4h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2V6q0-2 2-2ZM3 17l6-6 5 5 2-2 5 5M17 9a1.5 1.5 0 1 1-3 0 1.5 1.5 0 1 1 3 0Z",
  link: "M10 7l2-2a5 5 0 1 1 7 7l-2 2M14 17l-2 2a5 5 0 0 1-7-7l2-2M8 16l8-8",
  note: "M3 5h11M3 11h16M3 17h9M16 17h6m-3-3v6",
  formula: "M19 4c-5-3-7 0-8 5l-1 7q-1 7-6 4M6 10h11",
  math: "M19 7V3H5l8 9-8 9h14v-4",
  diagram: "M7 2h10v5H7ZM12 7v5M5 15v-3h14v3M1 15h8v6H1ZM15 15h8v6h-8Z",
  page: "M3 9V3h18v6M3 15v6h18v-6M2 12h3m3 0h3m3 0h3m3 0h2",
  format: "M3 8V4h18v4M12 4v16M7 20h10",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6",
  undo: "M8 4l-6 6 6 6M3 10h11q7 0 7 8",
  redo: "M16 4l6 6-6 6M21 10H10q-7 0-7 8",
  minimize: "M4 12h16",
  maximize: "M4 4h16v16H4Z",
  restore: "M7 6V3h14v14h-3M3 7h14v14H3Z",
  close: "M4 4l16 16M20 4 4 20"
};

export function symbol(name: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", strokes[name] || "");
  svg.append(path);
  if (name === "theme") {
    const fill = path.cloneNode() as SVGPathElement;
    fill.setAttribute("d", "M12 2a10 10 0 1 0 0 20Z");
    fill.setAttribute("fill", "currentColor");
    svg.append(fill);
  }
  return svg;
}
