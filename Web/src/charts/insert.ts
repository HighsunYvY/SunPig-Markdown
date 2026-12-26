import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockInsertionPoint } from "../format";

// A blank insertion must work without any local files. Mark every example
// in the document itself so readers cannot mistake it for a measurement.
function starter(kind: string) {
  let spec = "";
  let data: string;
  switch (kind) {
    case "line": case "area":
      data="轮次,方案 A,方案 B\n1,12,16\n2,18,19\n3,17,23\n4,25,26\n5,24,31"; break;
    case "scatter":
      data="时长,得分\n1,12\n2,19\n3,14\n4,22\n6,26\n7,20\n8,32";break;
    case "heatmap": case "confusion":
      data="预测,实际,数量\nA,A,42\nB,A,4\nA,B,7\nB,B,47";break;
    case "histogram": data="左界,右界,频数\n0,10,3\n10,20,9\n20,30,14\n30,40,7\n40,50,2";break;
    case "box": data="组别,下须,Q1,中位数,Q3,上须\nA,8,12,17,21,29\nB,13,15,22,28,31";break;
    case "interval":
      spec="interval: { low: 最小, high: 最大, kind: range, label: 观测范围 }\n";
      data="组别,均值,最小,最大\nA,24,18,28\nB,32,30,35\nC,29,25,32";break;
    case "paired": data="样本,前,后\nA,20,23\nB,18,25\nC,26,24\nD,23,27";break;
    case "timeline": data="任务,开始,结束\n采集,0,3\n清洗,2,6\n分析,6,8\n验证,7,10";break;
    case "table":data="组别,样本量,均值\n对照,48,12.8\n实验,46,14.5";break;
    default: data="类别,数量\nA,42\nB,26\nC,21\nD,11";
  }
  return "title: 示例数据\n"+spec+"data: |\n  "+data.replaceAll("\n","\n  ");
}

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
  const body = data || starter(kind);
  const open = (from > doc.lineAt(from).from ? "\n" : "") + "```chart " + kind + "\n";
  const close = (body.endsWith("\n") ? "" : "\n") + "```";
  const atBreak = to < doc.length && to === doc.lineAt(to).to;
  const insert = open + body + close + (atBreak ? "" : "\n");
  const anchor = from + insert.length + Number(atBreak);
  view.dispatch({changes: {from, to, insert}, selection: {anchor},
    scrollIntoView: true, userEvent: "input.format", annotations: isolateHistory.of("full")});
  view.focus();
}
