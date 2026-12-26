import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockInsertionPoint } from "../format";

export function insertChart(view: EditorView, kind: string, path?: string): string | undefined {
  const {state} = view, {doc} = state;
  if (state.readOnly || !/^(line|column|bar|scatter|pie|donut|table|interval|area|heatmap|confusion|histogram|box|paired|timeline)$/.test(kind)) return;
  let {from, to} = state.selection.main;
  if (path) from = to; // File insertion must never overwrite selected prose.
  const through = doc.line(Math.min(doc.lines, doc.lineAt(to).number + 1)).to;
  const tree = ensureSyntaxTree(state, through);
  if (!tree) return "正在解析文档，请稍后再试。";
  const blocks: SyntaxNode[] = [];
  tree.iterate({from, to, enter(node) {
    if (!/^(FencedCode|CodeBlock|DisplayMath|Table|HTMLBlock)$/.test(node.name)) return;
    if (from === to || node.to > from && node.from < to) blocks.push(node.node);
    return false;
  }});
  const block = blocks[0];
  if (block) {
    if (blocks.length > 1 || block.parent?.name !== "Document" || from < block.from ||
        to > block.to && (to !== block.to + 1 || state.sliceDoc(block.to, to) !== "\n") ||
        block.to === tree.length && tree.length < doc.length)
      return "请将光标或选区放在同一张表格或数据代码块内。";
    if (block.name === "FencedCode") {
      const first = doc.lineAt(block.from);
      const match = /^ {0,3}(`{3,}|~{3,})\s*(chart\s+\w+|csv|tsv|json)\s*$/.exec(first.text);
      if (block.getChildren("CodeMark").length !== 2) return "请先闭合这段代码的围栏。";
      // Change only the language of a complete data block. Nesting two
      // identical fences would accidentally consume following paragraphs.
      if (!path && match) {
        const start = first.from + first.text.indexOf(match[2]);
        const insert = "chart " + kind;
        view.dispatch({changes: {from: start, to: start + match[2].length, insert},
          selection: {anchor: Math.min(doc.length, block.to + 1) + insert.length - match[2].length},
          scrollIntoView: true, annotations: isolateHistory.of("full"), userEvent: "input.format"});
        return;
      }
    }
    if (block.name === "Table" && !path) {
      const text = state.sliceDoc(block.from, block.to);
      if (!text.split("\n").every(row => row.includes("|"))) return "请先用空行隔开表格和正文。";
      from = block.from;
      to = block.to;
    } else if (from !== to) return "请选择独立的数据行、CSV、TSV 或 JSON 代码块。";
    else from = to = doc.lineAt(block.to).to;
  }
  if (from === to) from = to = blockInsertionPoint(state, from);
  const data = path ? "source: " + JSON.stringify(path) : state.sliceDoc(from, to);
  if (/^ {0,3}`{3,}/m.test(data)) return "请勿跨越代码围栏选择数据。";
  const body = data || "source: data.csv";
  const open = (from > doc.lineAt(from).from ? "\n" : "") + "```chart " + kind + "\n";
  const close = (body.endsWith("\n") ? "" : "\n") + "```";
  const atBreak = to < doc.length && to === doc.lineAt(to).to;
  const insert = open + body + close + (atBreak ? "" : "\n");
  const anchor = data ? from + insert.length + Number(atBreak) : from + open.length;
  view.dispatch({changes: {from, to, insert}, selection: {anchor, head: data ? anchor : anchor + body.length},
    scrollIntoView: true, userEvent: "input.format", annotations: isolateHistory.of("full")});
  view.focus();
}
