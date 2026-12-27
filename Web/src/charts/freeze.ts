import { compute } from "../layoutBridge";
import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { parseOptions, readSheet, type Options } from "./data";
import type { ChartSources } from "./bridge";
import { prepare, resolve, type Result } from "./source";

function project({sheet}:Result,fields:string[]) {
  const columns=fields.map(k=>sheet.keys.indexOf(k));
  if (columns.includes(-1)) throw Error("快照回读结果存在差异，已保留原始引用。");
  const rows=sheet.rows.map(row=>columns.map(i=>row[i]));
  const absent=rows.map(row=>row.flatMap((v,i)=>v===undefined?[i]:[]));
  return {fields,rows,absent};
}

async function inlineSnapshot(spec:Options,result:Result,header:string) {
  const initial=project(result,result.fields);
  const panels=result.panels.map(({o})=>({x:o.x,y:o.y}));
  const text=await compute<string>("snapshot",{spec:JSON.stringify(spec),order:Object.keys(spec),
    data:initial,panels,columns:result.o.columns});
  // Reparse via the real YAML and chart bindings before Swift commits the edit.
  const next=await parseOptions(spec.type,text);
  const final=project(await prepare(next,await readSheet(next)),result.fields);
  return compute<string>("snapshotEdit",{initial,final,text,header,kind:spec.type});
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
  const kind=await compute<string>("chartHeader",first.text);
  const spec=await parseOptions(kind,state.sliceDoc(first.to+1,last.from));
  const result = await resolve(spec,scope);
  const insert=await inlineSnapshot(spec,result,first.text);
  if (scope.closed || state.doc !== view.state.doc || view.state.readOnly ||
      state.selection.main.from !== view.state.selection.main.from ||
      document.documentElement.dataset.mode === "pdf" || document.documentElement.dataset.mode === "read")
    throw Error("文档或光标已变化，已保留原数据引用。");
  view.dispatch({changes:{from:first.from,to:last.from-1,insert},
    selection:{anchor:first.from + insert.length + 1}, annotations:isolateHistory.of("full"),
    userEvent:"input.format", scrollIntoView:true});
  view.focus();
}
