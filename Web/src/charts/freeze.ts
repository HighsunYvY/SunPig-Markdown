import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { parseOptions, readSheet, type Options } from "./data";
import type { ChartSources } from "./bridge";
import { prepare, resolve, type Result } from "./source";

// Quote all textual cells (including decimal tokens and IDs). Only a missing
// JSON field is omitted. Null and the literal "N/A" remain distinct.
export function inlineSnapshot(spec: Options, result: Result) {
  const {source, path, type, data, ...rest} = spec;
  if (!source) throw Error("该图表已使用内嵌数据。");
  const {sheet, fields} = result;
  const indices = fields.map(k => sheet.keys.indexOf(k));
  const cells = sheet.rows.map(r => indices.map(i => r[i]));
  const sparse = cells.some(r => r.includes(undefined));
  if (sparse) {
    // Filtering sparse events can change the first-seen key order. Pin
    // inferred axes, series and column order before emitting object rows.
    if (type === "table") rest.columns ??= fields;
    else if (rest.panels) {
      rest.columns ??= result.o.columns;
      rest.panels = rest.panels.map((p,i) => ({
        ...p, x:result.panels[i].o.x, y:result.panels[i].o.y
      }));
    } else {
      rest.x ??= result.o.x;
      rest.y ??= result.o.y;
    }
    const absent = fields.find((_,i) => cells.every(row => row[i] === undefined));
    if (absent) throw Error(`筛选后的所有记录都缺少「${absent}」。请移除该列或保留数据引用。`);
  }
  const json = (x: unknown) => JSON.stringify(x).replace(/[\u0085\u2028\u2029]/g,
    c => "\\u" + c.charCodeAt(0).toString(16).padStart(4,"0"));
  const lines = Object.entries(rest).map(([k,v]) => k + ": " + json(v));
  lines.push("data:");
  if (!sparse) lines.push("  - " + json(fields));
  for (const row of cells) {
    const value = sparse ? Object.fromEntries(fields.map((k,i)=>[k,row[i]])) : row;
    lines.push("  - " + json(value));
  }
  const text = lines.join("\n");
  if (new TextEncoder().encode(text).length > 524288)
    throw Error("选定数据超过 512 KiB 内嵌上限。请筛选行列或继续保留本地文件引用。");
  // Re-read via the ordinary parser before committing the single undoable edit.
  const next = parseOptions(type,text);
  const check = prepare(next,readSheet(next));
  const columns = fields.map(k => check.sheet.keys.indexOf(k));
  if (columns.includes(-1) || cells.length !== check.sheet.rows.length ||
      cells.some((row,i) => row.some((v,j) => check.sheet.rows[i][columns[j]] !== v)))
    throw Error("快照回读结果存在差异，已保留原始引用。");
  return text;
}

export async function freeze(view: EditorView, scope: ChartSources) {
  const {state} = view;
  const {from,to} = state.selection.main;
  const tree = ensureSyntaxTree(state,state.doc.length,120);
  if (!tree) throw Error("正在解析文档，请稍后再试。");
  let block: SyntaxNode | null = tree.resolveInner(from,1);
  while (block && block.name !== "FencedCode") block = block.parent;
  if (!block) {
    block = tree.resolveInner(from,-1);
    while (block && block.name !== "FencedCode") block = block.parent;
  }
  if (!block || block.parent?.name !== "Document" || to > block.to || block.getChildren("CodeMark").length !== 2)
    throw Error("请将光标放在一个完整的图表代码块内。");
  const first = state.doc.lineAt(block.from), last = state.doc.lineAt(block.to);
  const match = /^( {0,3})(`{3,}|~{3,})\s*chart(?:\s+([a-z]+))?\s*$/.exec(first.text);
  if (!match) throw Error("请将光标放在使用 source 的图表内。");
  const spec = parseOptions(match[3] ?? "", state.sliceDoc(first.to+1,last.from));
  const result = await resolve(spec,scope);
  if (scope.closed || state.doc !== view.state.doc || view.state.readOnly ||
      state.selection.main.from !== view.state.selection.main.from ||
      document.documentElement.dataset.mode === "pdf" || document.documentElement.dataset.mode === "read")
    throw Error("文档或光标已变化，已保留原数据引用。");
  const text = inlineSnapshot(spec,result);
  const insert = match[1] + match[2] + "chart " + spec.type + "\n" + text;
  view.dispatch({changes:{from:first.from,to:last.from-1,insert},
    selection:{anchor:first.from + insert.length + 1}, annotations:isolateHistory.of("full"),
    userEvent:"input.format", scrollIntoView:true});
  view.focus();
}
