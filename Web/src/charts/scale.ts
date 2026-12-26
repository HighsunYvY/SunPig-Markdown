import type { Options } from "./data";
import { numeric } from "./formats";

export type Axis = { ticks: number[]; at: (value: number) => number };

// Nice ticks must never move a point or trim a user-specified domain.
export function axis(min: number, max: number, count: number, exact = false, log = false): Axis {
  if (log) {
    const a = Math.log10(min), b = Math.log10(max);
    if (!Number.isFinite(a + b)) throw Error("对数轴需要正数。");
    const lo = exact && a!==b ? a : Math.floor(a), hi = exact && a!==b ? b : Math.max(lo + 1, Math.ceil(b));
    if (!(hi > lo)) throw Error("对数坐标过于接近，请调整单位。");
    const step = Math.max(1, Math.round((hi - lo) / count));
    const ticks: number[] = [];
    for (let exponent = Math.floor(lo); exponent <= hi; exponent += step) {
      for (const factor of hi - lo <= 2 ? [1, 2, 5] : [1]) {
        const n = factor * 10 ** exponent;
        if (n > 0 && Number.isFinite(n) && Math.log10(n) >= lo && Math.log10(n) <= hi) ticks.push(n);
      }
    }
    return {at: n => (Math.log10(n) - lo) / (hi - lo), ticks: ticks.length < 2 ? [min, max] : ticks};
  }
  if (min === max) {
    const pad = Math.abs(min) * .1 || 1;
    min -= pad; max += pad;
  }
  const ideal = (max - min) / count, base = 10 ** Math.floor(Math.log10(ideal));
  const step = base * ([1, 2, 2.5, 5, 10].find(n => n * base >= ideal * .999999) ?? 10);
  if (!(step > 0) || !Number.isFinite(step) || Math.abs(max / step) > 1e15)
    throw Error("坐标范围超出数值精度，请换用合适的单位。");
  const lo = exact ? min : Math.min(min, Math.floor(min / step + 1e-9) * step);
  const hi = exact ? max : Math.max(max, Math.ceil(max / step - 1e-9) * step);
  if (!Number.isFinite(hi - lo) || hi <= lo) throw Error("无法确定坐标范围。");
  const first = Math.ceil(lo / step - 1e-9);
  const ticks: number[] = [];
  for (let i = 0; i <= count + 2; i++) {
    const n = (first + i) * step;
    if (n > hi + step * 1e-8) break;
    ticks.push(n);
  }
  return {ticks, at: n => (n - lo) / (hi - lo)};
}

const decimal = new Intl.NumberFormat("en-US", {maximumSignificantDigits: 16});
export function display(n: number, percent = false, digits?: number) {
  if (digits !== undefined) return numeric(n, percent, digits).replace(/^-/, "−");
  const v = n * (percent ? 100 : 1), abs = Math.abs(v);
  if (!Number.isFinite(v)) throw Error("数值超出显示范围。");
  const text = abs > 0 && (abs < .0001 || abs >= 1e7) ? Number(v.toPrecision(5)).toExponential()
    : decimal.format(Number(v.toPrecision(7)));
  return text.replace(/^-/, "−") + (percent ? "%" : "");
}

// Prefer compact labels, but do not merge distinct observations through
// automatic rounding. Only the author can request fixed decimal places.
export function formatter(o: Options, series: {values: (number | null | undefined)[]}[]) {
  const pp = o.format === "pp", percent = o.format === "percent" || pp;
  const format = (n: number) => display(n, percent, o.digits).replace(/%$/, pp ? " pp" : "%");
  if (o.digits !== undefined) return format;
  const seen = new Map<string, number>();
  for (const {values} of series) for (const v of values) {
    if (v == null) continue;
    const key = format(v);
    if (seen.has(key) && seen.get(key) !== v)
      return (n: number) => String(n * (percent ? 100 : 1)).replace(/^-/, "−") + (pp ? " pp" : percent ? "%" : "");
    seen.set(key, v);
    if (seen.size > 120) throw Error("数值标签过多，请关闭 values 或减少数据点。");
  }
  return format;
}

export function ticks(axis: Axis, percent = false, pp = false) {
  percent ||= pp;
  let labels = axis.ticks.map(n => display(n, percent));
  if (new Set(labels).size < labels.length) {
    for (let p = 8; p <= 16; p++) {
      labels = axis.ticks.map(n => String(Number((n * (percent ? 100 : 1)).toPrecision(p))) + (percent ? "%" : ""));
      if (new Set(labels).size === labels.length) break;
    }
  }
  if (new Set(labels).size < labels.length) throw Error("刻度过于接近，请调整单位。");
  return pp ? labels.map(text => text.replace(/%$/, " pp")) : labels;
}
