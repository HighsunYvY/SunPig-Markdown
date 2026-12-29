// Single-weight toolbar symbols, on a common 24 point grid.
const panel = "M5.5 4h13a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3h-13a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3Z";
const sheet = "M7 2.75h6.75L19.5 8.5v10.25a2.5 2.5 0 0 1-2.5 2.5H7a2.5 2.5 0 0 1-2.5-2.5V5.25A2.5 2.5 0 0 1 7 2.75ZM13.5 3v4a1.75 1.75 0 0 0 1.75 1.75h4";
const strokes: Record<string, string> = {
  sidebar: panel + "M9 4v16",
  outline: "M3.5 5.5h.75M3.5 12h.75M3.5 18.5h.75M9 5.5h11.5M9 12h11.5M9 18.5h11.5",
  back: "M15 5.5 8.5 12l6.5 6.5",
  down: "M5 8.75 12 15.5l7-6.75",
  next: "M9 5.5 15.5 12 9 18.5",
  check: "M4 12l5.5 5.5L20 5",
  insert: "M4 12h16M12 4v16",
  live: "M3 21l1.2-4.8L16.6 3.8a2.55 2.55 0 0 1 3.6 3.6L7.8 19.8 3 21ZM14.5 6l3.5 3.5M13 20.5h8",
  source: "M7 6.5 2 12l5 5.5M17 6.5l5 5.5-5 5.5M14.25 4l-4.5 16",
  split: panel + "M12 4v16",
  workspace: panel + "M8.75 4v16M15.25 4v16",
  read: "M2.5 5q4.75-2.5 9.5.5 4.75-3 9.5-.5v14q-4.75-2.5-9.5.5-4.75-3-9.5-.5ZM12 5.5v14",
  paper: sheet + "M8.5 12.5h7M8.5 16.5h5",
  pdf: sheet + "M12 11v6m-3-3 3 3 3-3",
  theme: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 3v18",
  light: "M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0ZM12 1v3m0 16v3M1 12h3m16 0h3M4 4l2 2m12 12 2 2M4 20l2-2M18 6l2-2",
  dark: "M20.5 15a9 9 0 0 1-11-12 9.6 9.6 0 1 0 11 12Z",
  settings: "M3 5.5h9.75m4.5 0H21M3 12h3.75m4.5 0H21M3 18.5h9.75m4.5 0H21M17.25 5.5a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 1 1 4.5 0ZM11.25 12a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 1 1 4.5 0ZM17.25 18.5a2.25 2.25 0 1 1-4.5 0 2.25 2.25 0 1 1 4.5 0Z",
  export: "M4 11.5v6.75A2.75 2.75 0 0 0 6.75 21h10.5A2.75 2.75 0 0 0 20 18.25V11.5M12 14V3M7.25 7.75 12 3l4.75 4.75",
  folder: "M2 19V5q0-2 2-2h5l3 3h8q2 0 2 2v11q0 2-2 2H4q-2 0-2-2ZM2 10h20",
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
  maximize: "M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z",
  restore: "M8 4h10a2 2 0 0 1 2 2v10M6 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z",
  close: "M5.5 5.5l13 13M18.5 5.5l-13 13"
};

export function symbol(name: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  if (!strokes[name]) return svg;
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", strokes[name]);
  svg.append(path);
  if (name === "theme") {
    const fill = path.cloneNode() as SVGPathElement;
    fill.setAttribute("d", "M12 3a9 9 0 1 0 0 18Z");
    fill.setAttribute("stroke", "none");
    fill.setAttribute("fill-opacity", ".22");
    fill.setAttribute("fill", "currentColor");
    svg.append(fill);
  }
  return svg;
}
