import { type Plot, rename } from "./model";
import { color, html, svg, swatch, type Locator } from "./marks";
import { display, formatter } from "./scale";
import { configFor, formatCell } from "./formats";

const tau = 2 * Math.PI;

export function parts(host: HTMLElement, canvas: SVGSVGElement, model: Plot, width: number): Locator {
  const {labels, series, options: o, max} = model;
  const key=series[0].key!;
  const config=configFor(o,key);
  const format = config.format === "number" && !config.unit && config.digits === undefined
    ? formatter(o,series) : undefined;
  const fractions = series[0].values.map(n => n! / max);
  const total = fractions.reduce((a, b) => a + b, 0);
  const seam = Math.min(1.6, ...fractions.filter(n => n > 0).map(n => n / total * 80));
  const size = Math.min(216, Math.floor(width * (width < 400 ? .72 : .4)));
  const center = size / 2, radius = center - 2, inner = o.type === "pie" ? 0 : radius * .63;
  const xy = (a: number, r: number) => [center + Math.sin(a) * r, center - Math.cos(a) * r];
  const legend = html("div", "sp-parts-legend");
  const stops: number[] = [];
  let angle = 0;
  canvas.setAttribute("viewBox", `0 0 ${size} ${size}`);
  host.style.width = size + "px";
  const group = html("div", "sp-parts" + (width < 400 ? " stacked" : ""));
  host.replaceWith(group);
  group.append(host, legend);
  fractions.forEach((n, i) => {
    const share = n / total, end = angle + share * tau, large = share > .5 ? 1 : 0;
    if (share === 1) {
      canvas.append(svg("circle", {cx: center, cy: center, r: (radius + inner) / 2,
        fill: "none", stroke: color(i), "stroke-width": radius - inner}));
    } else if (share) {
      const outer = `M${xy(angle, radius)} A${radius},${radius} 0 ${large} 1 ${xy(end, radius)}`;
      const inside = inner ? `L${xy(end, inner)} A${inner},${inner} 0 ${large} 0 ${xy(angle, inner)}`
        : `L${center},${center}`;
      canvas.append(svg("path", {d: outer + inside + "Z", fill: color(i),
        stroke: "var(--surface)", "stroke-width": seam, "stroke-linejoin": "round"}));
    }
    const row = html("div", "sp-part");
    row.append(swatch(i), html("span", "", rename(o, labels[i])));
    if (o.values !== false) {
      const precision = config.digits ?? (Number.isInteger(Number((share * 100).toPrecision(10))) ? 0 : 1);
      const unit = 10 ** -precision / 100;
      const text = format ? format(series[0].values[i]!)
        : config.format && config.format !== "percent" ?
          formatCell(o,key,series[0].raw[i],model.sheet,series[0].rows?.[i])
        : share > 0 && share < unit / 2 ? "<" + display(unit, true, precision)
        : share < 1 && share > 1 - unit / 2 ? ">" + display(1 - unit, true, precision)
        : display(share, true, precision);
      row.append(html("span", "sp-part-value", text));
    }
    legend.append(row);
    stops.push(end);
    angle = end;
  });
  return {
    pick(x, y) {
      const d = Math.hypot(x - center, y - center);
      if (d < inner || d > radius) return -1;
      const angle = (Math.atan2(x - center, center - y) + tau) % tau;
      return stops.findIndex(t => t > angle);
    },
    position: i => xy(((stops[i - 1] ?? 0) + stops[i]) / 2, (radius + inner) / 2) as [number, number]
  };
}
