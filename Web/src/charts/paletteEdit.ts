import { isMap, isScalar } from "yaml";
import { chartConfig } from "./data.ts";
import type { Palette } from "./palettes.ts";

const unsafe = () => Error("未能保留图表的原始配置，请在“编辑代码”中设置 palette。");

// Edit the top-level scalar only. A column, filter or literal block may
// itself contain the word "palette". Never serialize the rest of the map.
export async function withPalette(body: string, palette: Palette) {
  const {input, doc, spec} = await chartConfig(body);
  const {palette: previous, ...before} = spec;
  if (previous === palette) return body;
  let edited: string;
  if (!doc) {
    // A bare CSV, TSV, Markdown grid or JSON array needs a YAML container.
    // Explicit indentation also preserves leading spaces in the first cell.
    const keep = input.endsWith("\n") ? "+" : "-";
    edited = "palette: " + palette + "\ndata: |2" + keep + "\n  " + input.replaceAll("\n", "\n  ");
  } else {
    const root = doc.contents;
    if (!isMap(root) || !root.range) throw unsafe();
    const old = root.get("palette", true);
    if (old !== undefined) {
      if (!isScalar(old) || !old.range) throw unsafe();
      const [start,end] = old.range;
      const left = input.slice(0,start), right = input.slice(end);
      const quote = input[start] === "'" ? "'" : input[start] === '"' || root.flow ? '"' : "";
      edited = left + quote + palette + quote + right;
    } else if (root.flow) {
      const at = root.range[0] + 1;
      edited = input.slice(0,at) + '"palette":"' + palette + '", ' + input.slice(at);
    } else {
      const at = root.range[0], indent = at - input.lastIndexOf("\n",at-1) - 1;
      edited = input.slice(0,at) + "palette: " + palette + "\n" + " ".repeat(indent) + input.slice(at);
    }
  }
  // Compare as failsafe scalars so 01, 1.00, explicit nulls and omitted
  // metrics stay distinct. No files are fetched during a palette change.
  const {spec: {palette: current, ...after}} = await chartConfig(edited);
  if (current !== palette || JSON.stringify(before) !== JSON.stringify(after)) throw unsafe();
  return body.startsWith("\uFEFF") && !edited.startsWith("\uFEFF") ? "\uFEFF" + edited : edited;
}
