import { compute } from "../layoutBridge";
import { colorScope } from "./palettes";
import { column, number, type Cell, type Options, type Sheet } from "./data";
import { color, html, inspection, label, measureText, wrapLabels, svg, type Locator } from "./marks";
import { rename } from "./model";
import { configFor, formatCell, isMeasure } from "./formats";
import { axis, formatter, ticks, type Axis } from "./scale";
import "./extensions.css";

// Keep the original row attached to each mark. Sorting bins or rearranging
// matrix cells must also rearrange the data used by keyboard inspection.
type Row = { id: string; lane?: string; raw: Cell[]; index: number };
type Chart = {
  o: Options; sheet: Sheet; rows: Row[]; x: string; y: string[]; cols: number[];
  width: number; pdf: boolean; measure: (text: string) => number;
  host: HTMLElement; head: HTMLElement; canvas: SVGSVGElement;
};

function required(v: Cell, i: number, field: string) {
  if (!v?.trim()) throw Error(`第 ${i + 1} 行的「${field}」为空。`);
  return v;
}

function reading(c: Chart, row: Row, j: number) {
  const value = row.raw[c.cols[j]];
  if (value == null || value === "N/A") return null;
  return number(value, `第 ${row.index + 1} 行「${c.y[j]}」`,c.sheet);
}

function numeric(c: Chart, row: Row, j: number) {
  const value = reading(c, row, j);
  if (value == null) throw Error(`第 ${row.index + 1} 行「${c.y[j]}」需要有效数值。`);
  return value;
}

function categories(c: Chart, ids: string[]) {
  const names = ids.map(id => rename(c.o, id));
  if (names.some(s => s.length > 256)) throw Error("分类名过长，请用 names 缩短显示名称。");
  if (new Set(names).size !== names.length) throw Error("分类名称重复，请检查数据与 names。");
  return names;
}

function side(c: Chart, lines: string[], x: number, y: number) {
  lines.forEach((s, j) => c.canvas.append(label(x, y + 4 + 15 * (j - (lines.length - 1) / 2), s, "end", "sp-category")));
}

async function fit(c:Chart,required:number) {
  const result=await compute<{width:number;minimum?:number}>("frame",{width:c.width,pdf:c.pdf,required});
  if (result.minimum) c.host.style.minWidth=result.minimum+"px";
  c.width=result.width;
}

function frame(c: Chart, height: number) {
  if (height > (c.pdf ? Math.max(300, Number(c.host.closest<HTMLElement>("article")?.dataset.graphHeight) || 2200) * 1.4 : 2200)) throw Error("图表过高，请用 where 减少行数或缩短标签。");
  c.canvas.setAttribute("viewBox", `0 0 ${c.width} ${height}`);
}

type Stats = {low:number;high:number;order:number[];edges?:number[];xs?:string[];ys?:string[]};
function statistics(c:Chart,rows:(number|null)[][],x?:string[],y?:string[]) {
  return compute<Stats>("statistics",{kind:c.o.type,rows,range:c.o.range,log:c.o.scale==="log",x,y});
}

function format(c: Chart, values: number[]) {
  return formatter(c.o, [{values}]);
}

function pointText(c: Chart, row: Row, j: number, value: number, fmt: (n: number) => string) {
  const key = c.y[j], config = configFor(c.o, key);
  if (config.format === "fraction" || config.digits != null || config.unit)
    return formatCell(c.o, key, row.raw[c.cols[j]], row.raw).replace(/^-/, "−");
  return fmt(value);
}

function scaleLabels(c: Chart, scale: Axis) {
  return ticks(scale, c.o.format === "percent", c.o.format === "pp");
}

function outline(x: number, y: number, width: number, height: number) {
  return svg("rect", {x, y, width, height, rx: 2, fill: "none", stroke: "var(--ink)", "stroke-width": 1.4});
}

async function matrix(c: Chart): Promise<Locator> {
  const {o, rows, canvas, measure} = c;
  const raw=rows.map(row=>({row,key:required(row.raw[c.cols[0]],row.index,c.y[0]),v:reading(c,row,1)}));
  const plan=await statistics(c,raw.map(r=>[r.v]),raw.map(r=>r.row.id),raw.map(r=>r.key));
  const xs=plan.xs!,ys=plan.ys!,nx=xs.length,ny=ys.length;
  const xNames=categories(c,xs), yNames=categories(c,ys);
  const cells=plan.order.map(i=>raw[i]);
  const slot=({key,row}:typeof cells[number])=>ys.indexOf(key)*nx+xs.indexOf(row.id);
  const used=new Map(cells.map((cell,i)=>[slot(cell),i]));
  c.rows=cells.map(cell=>cell.row);
  const values=cells.flatMap(({v})=>v==null?[]:[v]);
  const {low:lo,high:hi}=plan;
  // Opposite signs at the same magnitude have equal intensity. Keep the
  // scale linear even when the author supplies asymmetric color limits.
  const diverging = lo < 0 && hi > 0;
  function shade(n: number) {
    const level = diverging ? Math.abs(n) / Math.max(-lo, hi) : hi <= 0 ? (hi - n) / (hi - lo) : (n - lo) / (hi - lo);
    const negative = n < 0 || hi <= 0;
    const ink = color(negative ? 1 : 0);
    // Use one neutral zero on both sides of a signed scale. A missing
    // observation still leaves the surface completely blank.
    const fill = diverging && level < 1
      ? `color-mix(in srgb, ${ink} ${100*level}%, var(--heat-zero))` : ink;
    return {negative, fill, level, alpha:diverging ? 1 : .09 + .91*level};
  }
  const scale = html("div", "sp-legend"), key = html("span", "sp-heat-key");
  const legend = await formatter({...o, digits: undefined}, [{values: [lo, hi]}]);
  const metric = rename(o, c.y[1]), unit = configFor(o, c.y[1]).unit;
  const name = unit && unit !== "%" && unit !== "pp" && !metric.includes(unit) ? metric + " (" + unit + ")" : metric;
  scale.append(html("span", "sp-axis-name", name), key);
  // Keep both limits and the ramp together when the label wraps. A vector
  // key survives the same copy/export path as the plot.
  const ramp = svg("svg", {class: "sp-heat-scale", viewBox: "0 0 99 9", preserveAspectRatio: "none", "aria-hidden": "true"});
  for (let i = 0; i <= 32; i++) {
    const v = lo + (hi - lo) * (i / 32);
    const {fill, alpha} = shade(v);
    ramp.append(svg("rect", {x: i * 3, y: 0, width: 3, height: 9, fill, "fill-opacity": alpha}));
  }
  key.append(html("span", "", legend(lo)), ramp, html("span", "", legend(hi)));
  c.head.append(scale);
  const show = o.values ?? nx * ny <= 120;
  const fmt = show ? await format(c, values) : undefined;
  const texts = cells.map(({row, v}) => v != null ? fmt && pointText(c, row, 1, v, fmt)
    : row.raw[c.cols[1]] === "N/A" ? "N/A" : undefined);
  const yWidth = Math.min(144, Math.max(...yNames.map(measure)));
  const yLines = await wrapLabels(yNames,yWidth,measure);
  const minCell = Math.max(22, ...texts.map(s => s ? measure(s) + 10 : 0),
    ...xNames.map(s => Math.min(nx > 12 ? 26 : 52, measure(s) + 7)));
  const margin = yWidth + 12;
  await fit(c, margin + nx * minCell + 2);
  const w = Math.min((c.width - margin - 2) / nx, Math.max(180, minCell));
  const h = Math.max(Math.min(72, w * .66, 710 / ny), 24, ...yLines.map(a => a.length * 15 + 6));
  const left = margin + (c.width - margin - nx * w) / 2;
  const xLines = await wrapLabels(xNames,w-7,measure);
  const top = 10 + 15 * Math.max(...xLines.map(a => a.length));
  frame(c, top + h * ny + 2);
  xLines.forEach((a, j) => a.forEach((s, i) =>
    canvas.append(label(left + w * (j + .5), top - 10 - (a.length - i - 1) * 15, s))));
  yLines.forEach((a, i) => side(c, a, left - 10, top + h * (i + .5)));
  const position = (i: number): [number, number] => {
    const k = slot(cells[i]);
    return [left + w * (k % nx + .5), top + h * (Math.floor(k / nx) + .5)];
  };
  cells.forEach(({v}, i) => {
    const [x, y] = position(i);
    const {negative, fill, alpha, level} = shade(v ?? lo);
    if (v != null) canvas.append(svg("rect", {x: x - w / 2 + 1, y: y - h / 2 + 1, width: w - 2,
      height: h - 2, rx: 2, fill, "fill-opacity": alpha}));
    if (!texts[i]) return;
    const text = label(x, y + 4, texts[i], "middle", v == null ? "" : "sp-heat-value");
    if (v != null) {
      if (!negative && level >= .89) text.classList.add("deep");
      if (!negative && level >= .68) text.classList.add("navy");
      if (negative && level >= .59) text.classList.add("bright");
      text.style.setProperty("--cell-ink", alpha === 1 ? fill : `color-mix(in srgb, ${fill} ${alpha*100}%, var(--surface))`);
    }
    canvas.append(text);
  });
  return {
    pick(x, y) {
      const i = Math.floor((y - top) / h), j = Math.floor((x - left) / w);
      return i < 0 || i >= ny || j < 0 || j >= nx ? -1 : used.get(i * nx + j) ?? -1;
    },
    position,
    highlight(i) { const [x, y] = position(i); return outline(x - w / 2, y - h / 2, w, h); }
  };
}

// Shared axes. Boundary positions use the numerical scale, never equal-width
// category slots. Filtering affects tick labels only, not the observations.
async function vertical(c: Chart, {low:lo,high:hi}:Stats) {
  const scale = await axis(lo, hi, 5, !!c.o.range, c.o.scale === "log");
  const labels = await scaleLabels(c, scale);
  const left = Math.max(...labels.map(c.measure)) + 12;
  const draw = (right: number) => {
    const top = c.o.values ? 24 : 11, bottom = top + Math.min(254, Math.max(152, c.width * .36));
    const y = (n: number) => bottom - (bottom - top) * scale.at(n);
    let last = Infinity;
    scale.ticks.forEach((n, i) => {
      const p = y(n);
      if (last - p < 15) return;
      c.canvas.append(svg("line", {x1: left, x2: right, y1: p, y2: p, class: n === 0 ? "sp-zero" : "sp-grid"}),
        label(left - 10, p + 4, labels[i], "end"));
      last = p;
    });
    return {top, bottom, y};
  };
  return {left, draw};
}

type Tick = {n: number; text: string};
function along(c: Chart, items: Tick[], pos: (n: number) => number, bottom: number, top?: number) {
  const last = items.at(-1)!;
  const limit = pos(last.n) - c.measure(last.text) / 2 - 10;
  let next = -Infinity;
  items.forEach(({n, text}, i) => {
    const x = pos(n), half = c.measure(text) / 2;
    if (i && i + 1 !== items.length && (x - half < next || x + half > limit)) return;
    if (x - half < next) throw Error("刻度过密，请缩短数字或调整单位。");
    if (top != null) c.canvas.append(svg("line", {x1: x, x2: x, y1: top, y2: bottom, class: n === 0 ? "sp-zero" : "sp-grid"}));
    c.canvas.append(label(x, bottom + 20, text));
    next = x + half + 10;
  });
}

async function histogram(c: Chart): Promise<Locator> {
  const raw=c.rows.map(row=>({row,a:number(row.id,"第 "+(row.index+1)+" 行「"+c.x+"」",c.sheet),b:numeric(c,row,0),v:numeric(c,row,1)}));
  const plan=await statistics(c,raw.map(b=>[b.a,b.b,b.v]));
  const bins=plan.order.map(i=>raw[i]);
  c.rows = bins.map(b => b.row);
  const heights = bins.map(b => b.v);
  const fmt = c.o.values && await format(c, heights);
  const texts = bins.map(b => fmt && pointText(c, b.row, 1, b.v, fmt));
  const lo = bins[0].a, hi = bins.at(-1)!.b, scale = await axis(lo, hi, 6, true);
  const edges=plan.edges!;
  const xs = edges.length <= 12 ? edges : [lo, ...scale.ticks.filter(t => t > lo && t < hi), hi];
  const xt = await ticks({...scale, ticks: xs});
  const verticalScale = await vertical(c,plan);
  const left = Math.max(verticalScale.left, c.measure(xt[0]) / 2 + 1);
  const rightPad = c.measure(xt.at(-1)!) / 2 + 1;
  const minimum = Math.max(...bins.map(({a, b}, i) =>
    (texts[i] ? c.measure(texts[i]) + 6 : .85) / (scale.at(b) - scale.at(a))));
  await fit(c, left + rightPad + Math.max(minimum, 140, left + rightPad + 12));
  const right = c.width - rightPad, {top, bottom, y} = verticalScale.draw(right);
  const x = (n: number) => left + (right - left) * scale.at(n);
  frame(c, bottom + 28);
  along(c, xs.map((n, i) => ({n, text: xt[i]})), x, bottom);
  const zero = y(0);
  bins.forEach(({a, b, v}, i) => {
    const x1 = x(a), x2 = x(b), end = y(v);
    if (v > 0) c.canvas.append(svg("rect", {x: x1, y: end, width: x2 - x1, height: zero - end, fill: color(0)}));
    if (i && bins[i - 1].b === a && Math.min(x2 - x1, x1 - x(bins[i - 1].a)) >= 3)
      c.canvas.append(svg("line", {x1, x2: x1, y1: Math.max(y(bins[i - 1].v), end), y2: zero,
        stroke: "var(--surface)", "stroke-width": .9}));
    const text = texts[i];
    if (text) {
      const mid = (x1 + x2) / 2, w = c.measure(text);
      c.canvas.append(svg("rect", {x: mid - w / 2, y: end - 18, width: w, height: 14, fill: "var(--surface)"}),
        label(mid, end - 7, text, "middle", "sp-value"));
    }
  });
  return {
    pick(p, q) {
      if (q < top || q > bottom || p < left || p > right) return -1;
      return bins.findIndex(({a, b}, i) => p >= x(a) && (p < x(b) || i === bins.length - 1 && p === right));
    },
    position(i) { const b = bins[i]; return [(x(b.a) + x(b.b)) / 2, y(b.v)]; },
    highlight(i) {
      const {a, b, v} = bins[i];
      return outline(x(a), y(v), x(b) - x(a), Math.max(1, zero - y(v)));
    }
  };
}

async function box(c: Chart): Promise<Locator> {
  const {canvas, rows, measure} = c;
  const names = categories(c, rows.map(r => r.id));
  const boxes=rows.map(row=>c.y.map((_,j)=>numeric(c,row,j)));
  const all=boxes.flat(), scale=await vertical(c,await statistics(c,boxes));
  const fmt = c.o.values && await format(c, all);
  const texts = fmt && boxes.map((a, i) => a.map((v, j) => pointText(c, rows[i], j, v, fmt)));
  const space = texts ? Math.max(...texts.flat().map(measure)) + 15 : 0;
  const minBand = Math.max(20 + space, ...names.map(s => Math.min(56, measure(s) + 4)));
  await fit(c, scale.left + rows.length * minBand + 3);
  const {left} = scale, right = c.width - 3, {y, top, bottom} = scale.draw(right);
  const band = (right - left) / boxes.length;
  const groups = await wrapLabels(names,band-4,measure);
  frame(c, bottom + 13 + Math.max(...groups.map(g => g.length)) * 15);
  const x = (i: number) => left + band * (i + .5) - space / 2;
  const half = Math.min(27, (band - space) * .29);
  boxes.forEach((stats, i) => {
    const mid = x(i), [lower, q1, median, q3, upper] = stats.map(y);
    const cap = half * .56;
    canvas.append(svg("path", {d: `M${mid - cap} ${upper}h${2 * cap} M${mid} ${upper}V${q3} ` +
      `M${mid} ${q1}V${lower} M${mid - cap} ${lower}h${2 * cap}`, stroke: color(0), "stroke-width": 1.4}),
      svg("rect", {x: mid - half, width: 2 * half, y: q3, height: q1 - q3,
        fill: color(0), "fill-opacity": .14, stroke: color(0), "stroke-width": 1.4}),
      svg("line", {x1: mid - half, x2: mid + half, y1: median, y2: median, stroke: "var(--ink)", "stroke-width": 2}));
    groups[i].forEach((s, j) => canvas.append(label(mid + space / 2, bottom + 20 + j * 15, s)));
    if (!texts) return;
    // Leave the five statistics in place. Offset only their labels, using
    // fine leaders for tightly clustered quartiles and one label per tie.
    const points = stats.map((v, j) => ({v, j, py: y(v)})).reverse()
      .filter(({v, j}) => j === 4 || stats[j + 1] !== v || texts[i][j + 1] !== texts[i][j]);
    let prev = top - 15;
    points.forEach(({j, py}, k) => {
      const ly = Math.min(bottom - (points.length - k - 1) * 15, Math.max(prev + 15, py));
      prev = ly;
      const tx = mid + half + 11, text = texts[i][j];
      if (Math.abs(py - ly) > 1) canvas.append(svg("line", {x1: mid + (j === 0 || j === 4 ? cap : half) + 1,
        x2: tx - 2, y1: py, y2: ly, stroke: "var(--marker)", "stroke-width": .8}));
      canvas.append(svg("rect", {x: tx - 1, y: ly - 8, width: measure(text), height: 15, fill: "var(--surface)"}),
        label(tx, ly + 4, text, "start", "sp-value"));
    });
  });
  return {
    pick: (p, q) => p < left || p >= right || q < top || q > bottom ? -1 : Math.floor((p - left) / band),
    position: i => [x(i), y(boxes[i][2])],
    highlight: i => outline(left + i * band + 1, top - 3, band - 2, bottom - top + 6)
  };
}

// Horizontal intervals have one named row per observation. Separate lanes
// keep concurrent events readable without changing their time coordinates.
async function rowLayout(c: Chart, names: string[], lanes: string[] = []) {
  const width = Math.min(Math.max(78, Math.min(158, c.width * .33)), Math.max(...names.map(c.measure)));
  const laneNames = categories(c, lanes), laneWidth = Math.min(150, Math.max(0, ...laneNames.map(c.measure)));
  const left = Math.max(width, laneWidth && laneWidth + 17) + 12;
  const captions: {i: number; y: number; lines: string[]}[] = [];
  const [wrapped,heads]=await Promise.all([wrapLabels(names,width,c.measure),wrapLabels(laneNames,laneWidth,c.measure)]);
  const labels = c.rows.map((row,i)=>{
    const n = row.lane && row.lane !== c.rows[i-1]?.lane ? lanes.indexOf(row.lane) : -1;
    return {n,caption:n<0 ? [] : heads[n],lines:wrapped[i]};
  });
  type Position = {start:number;end:number;y:number;caption?:number};
  const positions = await compute<Position[]>("chartRows",{pdf:c.pdf,values:c.o.type==="timeline" && !!c.o.values,
    lanes:lanes.length,rows:labels.map(item=>[item.caption.length,item.lines.length])});
  const rows = positions.map((p,i)=>{
    if (p.caption !== undefined) captions.push({i:labels[i].n,y:p.caption,lines:labels[i].caption});
    return {...p,lines:labels[i].lines};
  });
  const bottom = rows.at(-1)?.end ?? 3;
  const draw = () => {
    frame(c, bottom + 29);
    captions.forEach(({i, y, lines}) => {
      c.canvas.append(svg("rect", {x: 0, y: y - 4, width: 9, height: 9, rx: 2, fill: color(i)}));
      lines.forEach((s, j) => c.canvas.append(label(15, y + 4 + 15 * (j - (lines.length - 1) / 2), s, "start", "sp-value")));
    });
    rows.forEach(({lines, y}) => side(c, lines, left - 12, y));
  };
  const pick = (x: number, y: number) => x < 0 || x > c.width ? -1 : rows.findIndex(r => y >= r.start && y < r.end);
  const highlight = (i: number) => outline(left - 4, rows[i].start + 1, c.width - left + 3, rows[i].end - rows[i].start - 2);
  return {left, rows, bottom, draw, pick, highlight};
}

async function paired(c: Chart): Promise<Locator> {
  const {rows, canvas, o, measure} = c;
  const names = categories(c, rows.map(r => r.id));
  const pairs = rows.map(r => c.y.map((_, j) => reading(c, r, j)));
  const values = pairs.flat().filter(v => v != null);
  const {low:lo,high:hi}=await statistics(c,pairs);
  const layout = await rowLayout(c, names);
  const plain = await axis(lo, hi, 5, !!o.range, o.scale === "log");
  const labels = await scaleLabels(c, plain), keys = html("div", "sp-legend");
  categories(c, c.y).forEach((s, j) => {
    const item = html("span", "sp-legend-item");
    const mark = svg("svg", {class: "sp-pair-key", viewBox: "0 0 12 12", "aria-hidden": "true"});
    mark.append(svg("circle", {cx: 6, cy: 6, r: j ? 3.8 : 4, fill: j ? color(0) : "var(--surface)",
      stroke: j ? "none" : color(1), "stroke-width": 1.8}));
    item.append(mark, html("span", "", s));
    keys.append(item);
  });
  c.head.append(keys);
  const fmt = o.values && await format(c, values);
  const texts = fmt && pairs.map((a, i) => a.map((v, j) => v == null ? "" : pointText(c, rows[i], j, v, fmt)));
  const pad = Math.max(8, Math.max(...labels.map(measure)) / 2 + 2, texts ? Math.max(...texts.flat().map(measure)) + 10 : 0);
  const left = layout.left + pad;
  await fit(c, left + pad + Math.max(145, pad * 2 + 14));
  const right = c.width - pad;
  const x = (v: number) => left + plain.at(v) * (right - left);
  layout.draw();
  along(c, plain.ticks.map((n, i) => ({n, text: labels[i]})), x, layout.bottom, 3);
  const centers: number[] = [];
  pairs.forEach(([a, b], i) => {
    const {y} = layout.rows[i], p = a == null ? null : x(a), q = b == null ? null : x(b);
    centers.push(q ?? p ?? (left + right) / 2);
    if (p != null && q != null) canvas.append(svg("line", {x1: p, x2: q, y1: y, y2: y,
      stroke: "var(--marker)", "stroke-width": 1.7}));
    if (p != null) canvas.append(svg("circle", {cx: p, cy: y, r: q != null && Math.abs(q - p) < 10 ? 5.8 : 4,
      stroke: color(1), fill: "var(--surface)", "stroke-width": 1.8}));
    if (q != null) canvas.append(svg("circle", {cx: q, cy: y, r: 3.8, fill: color(0)}));
    if (p == null && q == null && c.cols.some(j => rows[i].raw[j] === "N/A"))
      canvas.append(label((left + right) / 2, y + 4, "N/A"));
    if (!texts) return;
    [p, q].forEach((point, j) => {
      if (point == null || j === 1 && p === q && texts[i][0] === texts[i][1]) return;
      const before = (p ?? 0) <= (q ?? 0) ? j === 0 : j === 1;
      const tx = point + (before ? -9 : 9), text = texts[i][j], w = measure(text);
      canvas.append(svg("rect", {x: tx - (before ? w : 1), y: y - 8, width: w + 1, height: 15, fill: "var(--surface)"}),
        label(tx, y + 4, text, before ? "end" : "start", "sp-value"));
    });
  });
  return {pick: layout.pick, highlight: layout.highlight, position: i => [centers[i], layout.rows[i].y]};
}

async function timeline(c: Chart): Promise<Locator> {
  const {o, canvas, measure} = c;
  type Plan={lanes:string[];spans:{index:number;lane:number;a:number;b:number}[];ticks?:Tick[];caption?:string};
  const input=c.rows;
  const result=await compute<Plan>("timeline",{
    records:input.map(r=>({a:r.raw[c.cols[0]],b:r.raw[c.cols[1]],lane:r.lane})),
    formatted:!!(o.range || o.format || o.digits != null || o.unit || c.y.some(k=>o.formats && Object.hasOwn(o.formats,k)))
  });
  const {lanes,spans}=result, dated=!!result.ticks;
  colorScope(c.host.parentElement!,lanes.length);
  c.rows=spans.map(s=>input[s.index]);
  const {low:lo,high:hi}=await statistics(c,spans.map(s=>[s.a,s.b]));
  const names = c.rows.map(r => rename(o, r.id));
  categories(c, [...new Set(c.rows.map(r => r.id))]);
  const layout = await rowLayout(c, names, lanes);
  let items: Tick[], at: (n: number) => number, formatTime: (n: number) => string;
  if (dated) {
    items=result.ticks!;
    const labels=new Map(items.map(t=>[t.n,t.text]));
    formatTime=n=>labels.get(n)!;
    c.head.append(html("span", "sp-axis-name",result.caption!));
    at = n => lo === hi ? .5 : (n - lo) / (hi - lo);
  } else {
    const scale = await axis(lo, hi, 6, !!o.range);
    const labels = await scaleLabels(c, scale);
    items = scale.ticks.map((n, i) => ({n, text: labels[i]}));
    at = scale.at;
    formatTime = await format(c, spans.flatMap(s => [s.a, s.b]));
  }
  const texts = o.values && spans.map(({a, b},i) => {
    const row=c.rows[i];
    const start = dated ? formatTime(a) : pointText(c, row, 0, a, formatTime);
    const end = dated ? formatTime(b) : pointText(c, row, 1, b, formatTime);
    return a === b && start === end ? start : start + " – " + end;
  });
  const pad = Math.max(8, Math.max(...items.map(t => measure(t.text))) / 2 + 1);
  const left = layout.left + pad;
  await fit(c, left + pad + Math.max(136, 2 * pad + 12, texts ? Math.max(...texts.map(measure)) : 0));
  const right = c.width - pad, x = (v: number) => left + (right - left) * at(v);
  layout.draw();
  along(c, items, x, layout.bottom, 3);
  spans.forEach(({a, b, lane}, i) => {
    const center = layout.rows[i].y, cy = center - (texts ? 7 : 0);
    const x1 = x(a), x2 = x(b), h = texts ? 10 : 14;
    if (a === b) canvas.append(svg("circle", {class:"sp-time-mark", cx: x1, cy, r: 4.5, fill: color(lane)}));
    else {
      if (x2 - x1 < .5) throw Error("时间跨度相差过大，短事件无法辨识，请分段绘制。");
      canvas.append(svg("rect", {class:"sp-time-mark", x: x1, y: cy - h / 2, width: x2 - x1, height: h, rx: Math.min(3, (x2 - x1) / 3), fill: color(lane)}));
    }
    if (!texts) return;
    const w = measure(texts[i]);
    const tx = Math.max(left + w / 2, Math.min(right - w / 2, (x1 + x2) / 2));
    canvas.append(svg("rect", {x: tx - w / 2, y: center, width: w, height: 15, fill: "var(--surface)"}),
      label(tx, center + 12, texts[i], "middle", "sp-value"));
  });
  return {pick: layout.pick, highlight: layout.highlight,
    position: i => [(x(spans[i].a) + x(spans[i].b)) / 2, layout.rows[i].y]};
}

function inspect(c: Chart, locator: Locator) {
  const {o, sheet} = c;
  const rows = c.rows.map(r => r.raw);
  const fields = o.series ? [o.series, ...c.y] : c.y;
  const series = fields.map((key, j) => {
    const col = column(sheet.keys, key), raw = rows.map(row => row[col]);
    return {key: isMeasure(o, key) ? key : undefined, color: o.type === "paired" ? 1 - j : 0,
      name: rename(o, key), rows, raw};
  });
  // The first field identifies the observation (for example a subject ID).
  // Its name may differ from the horizontal axis, which can be a time scale.
  inspection(c.host, c.canvas, {options: {...o, xLabel: undefined}, xName: rename(o, c.x),
    labels: c.rows.map(r => r.id), series, sheet}, locator);
}

export async function extension(figure: HTMLElement, options: Options, sheet: Sheet, width: number, pdf: boolean): Promise<void> {
  const {keys} = sheet;
  const x = options.x ?? keys[0], y = options.y!;
  const o = {...options, x, y}, kind = o.type;
  const heat = kind === "heatmap" || kind === "confusion";
  const bins = kind === "histogram", time = kind === "timeline";
  const chart = heat ? matrix : bins ? histogram : kind === "box" ? box : kind === "paired" ? paired : time ? timeline : null;
  if (!chart) throw Error("请检查图表类型。");
  const ix = column(keys, x), cols = y.map(key => column(keys, key)), group = o.series ? column(keys, o.series) : -1;
  const rows = sheet.rows.map((raw, index) => ({raw, index, id: required(raw[ix], index, x),
    lane: o.series ? required(raw[group], index, o.series) : undefined}));
  for (const k of o.details ?? []) column(keys, k);
  const metrics = heat || bins ? [y[1]] : y;
  const configs = metrics.map(key => configFor(o, key));
  o.format = configs[0].format;
  const unit = o.unit ?? configs.find(k=>k.unit)?.unit;
  const host = html("div", "sp-plot " + (kind === "paired" ? "sp-paired" : "sp-observations"));
  const canvas = svg("svg", {role: "img", "aria-label": o.title ?? [x, ...y].map(k => rename(o, k)).join("、")});
  const head = html("div", "sp-chart-head");
  const horizontal = time || kind === "paired";
  const yLabel = o.yLabel ?? (heat ? rename(o, y[0]) : !horizontal ? unit : undefined);
  const xLabel = o.xLabel ?? (heat ? rename(o, x) : horizontal ? unit : undefined);
  if (yLabel) head.append(html("span", "sp-axis-name", yLabel));
  host.append(canvas);
  figure.replaceChildren(host);
  const c: Chart = {o, sheet, rows, x, y, cols, width, pdf, host, head, canvas, measure: measureText(figure)};
  const locator = await chart(c);
  if (head.childElementCount) figure.prepend(head);
  if (xLabel) figure.append(html("div", "sp-x-name", xLabel));
  if (!pdf) inspect(c, locator);
}
