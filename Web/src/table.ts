import { compute } from "./layoutBridge";
import { toolButton } from "./toolbar";
import { oversizedBlock } from "./blockSource";
import { blockDialog, confirmRemoval } from "./blockDialog";
import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockInsertionPoint, trackEdit } from "./format";
import "./table.css";

type Alignment = "left" | "center" | "right";
type Table = { rows: string[][]; rules: string[] };
type GridPlan = {data:Table;row:number;col:number;alignment:Alignment[];confirmation?:string};

function tool(label: string, path: string, action: () => void) {
  const button = toolButton(label, path);
  button.addEventListener("click", event => {
    event.stopPropagation();
    action();
  });
  return button;
}

export function notice(view: EditorView, message: string) {
  view.dom.querySelector(".sp-table-notice")?.remove();
  const note = document.createElement("div");
  note.className = "sp-glass sp-table-notice";
  note.setAttribute("role", "status");
  note.textContent = message;
  view.dom.append(note);
  window.setTimeout(() => note.remove(), 3600);
}

async function editTable(view: EditorView, from: number, to: number, caret: number, cell?: HTMLTableCellElement, prefix = "", mappedRow?: number) {
  const {doc} = view.state;
  const start = doc.lineAt(from), end = doc.lineAt(to);
  const line=doc.lineAt(caret);
  const plan = (prefix || start.from === from) && end.to === to && !oversizedBlock(to - from, end.number - start.number + 1)
    ? await compute<GridPlan|null>("grid",{action:"open",source:doc.sliceString(from,to),prefix,
      row:mappedRow??cell?.parentElement?.closest("tr")?.rowIndex,col:cell?.cellIndex,
      line:line.number-start.number,before:doc.sliceString(line.from,caret)}) : null;
  if (doc !== view.state.doc) return;
  if (!plan) return notice(view, "这张表格过大或格式较复杂，请直接编辑源码。");
  openTable(view,plan,from,to,prefix);
}

export function openTableEditor(view: EditorView, from: number, source: string, cell?: HTMLTableCellElement, prefix = "", mappedRow?: number): void {
  const to = from + source.length;
  if (to > view.state.doc.length || view.state.sliceDoc(from, to) !== source) return;
  editTable(view, from, to, from, cell, prefix, mappedRow);
}

export function insertTable(view: EditorView): void {
  const {state} = view, {from, to, head} = state.selection.main;
  // A table at the first line needs its delimiter line parsed as well.
  const through = state.doc.line(Math.min(state.doc.lines, state.doc.lineAt(to).number + 1)).to;
  const current = syntaxTree(state);
  const tree = current.length >= through && syntaxTreeAvailable(state, through)
    ? current : ensureSyntaxTree(state, through);
  if (!tree) return notice(view, "正在解析文档，请稍后再试。");
  // Include both endpoints, especially offset zero and the end of the last row.
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = tree.resolve(from, side); node; node = node.parent) {
      if (node.name !== "Table") continue;
      if (node.parent?.name !== "Document" || (node.to === tree.length && node.to < state.doc.length))
        return notice(view, "请直接编辑这张表格的源码。");
      if (to > node.to && (to !== node.to + 1 || state.sliceDoc(node.to, to) !== "\n"))
        return notice(view, "请将选区限制在一张表格内。");
      return void editTable(view, node.from, node.to, Math.min(head, node.to));
    }
  }
  if (from !== to) {
    for (let node: SyntaxNode | null = tree.resolve(to, -1); node; node = node.parent) {
      if (node.name === "Table") return notice(view, "请将选区限制在一张表格内。");
    }
  }
  const at = blockInsertionPoint(state, to);
  void trackEdit(view,compute<GridPlan>("grid",{action:"create"}).then(plan=>{
    if (view.state.doc===state.doc && view.state.selection.eq(state.selection)) openTable(view,plan,at,at);
  }));
}

function openTable(view: EditorView, initial:GridPlan, from: number, to: number, nesting = "") {
  if (view.state.readOnly || view.compositionStarted || document.querySelector("dialog:modal")) return;
  const doc = view.state.doc;
  const creating = from === to;
  let {data,row,col,alignment}=initial;
  const snapshot=()=>JSON.stringify([data.rows,data.rules]);
  const original=snapshot();
  const {modal, header, footer, status, show, close} =
    blockDialog(view, "table", "表格", creating, () => snapshot() === original);
  header.insertAdjacentHTML("beforeend", '<span aria-live="polite"></span>' +
    '<div class="sp-table-tools"><div>行</div><i class="sp-divider"></i><div>列</div>' +
    '<i class="sp-divider"></i><div></div></div>');
  footer.insertAdjacentHTML("beforebegin", '<div class="sp-table-scroll"><table></table></div>');
  status.textContent = "Tab 换格，回车换行，⌘↩ 完成";
  const count = header.querySelector("span")!;
  const [rowTools, colTools, alignTools] = header.querySelectorAll(".sp-table-tools > div");
  const grid = modal.querySelector("table")!;
  const minus = "M4 10h12", plus = minus + " M10 4v12";
  let actions=Promise.resolve();
  function change(action:string) {
    actions=actions.then(async()=>{
      if (!modal.open || document.querySelector(".sp-block-confirm[open]")) return;
      const before=snapshot(), r=row, c=col;
      const plan=await compute<GridPlan|null>("grid",{action,data,row,col});
      const currentCell=()=>modal.open && row===r && col===c && snapshot()===before;
      if (!plan || !currentCell()) return;
      const apply=()=>{
        if (!currentCell()) return;
        const same=action==="up" || action==="down" && plan.data.rows.length===data.rows.length;
        if (same) { activate(plan.row,plan.col); current().focus(); return; }
        ({data,row,col,alignment}=plan);
        draw();
      };
      const target=plan.confirmation;
      if (target) confirmRemoval("删除这"+target+"及其内容？","删除"+target,apply);
      else apply();
    }).catch(error=>{status.textContent=String(error);});
  }
  const dropRow=tool("删除当前行",minus,()=>change("dropRow"));
  rowTools.append(dropRow,tool("在下方插入行",plus,()=>change("addRow")));
  const dropCol=tool("删除当前列",minus,()=>change("dropColumn"));
  colTools.append(dropCol,tool("在右侧插入列",plus,()=>change("addColumn")));
  const alignments = (["left", "center", "right"] as const).map((align, i) => {
    const x = 3 + 3 * i;
    const button = tool(["左对齐", "居中对齐", "右对齐"][i],
      "M3 4h14 M" + x + " 8h8 M3 12h14 M" + x + " 16h8", () => change(align));
    alignTools.append(button);
    return {button, align};
  });

  function current() {
    return grid.rows[row].cells[col].querySelector("input")!;
  }
  function activate(r: number, c: number) {
    row = r;
    col = c;
    dropRow.disabled = row === 0;
    dropCol.disabled = data.rules.length === 1;
    for (const {button, align} of alignments) {
      button.setAttribute("aria-pressed", String(align === alignment[col]));
    }
  }
  function draw() {
    const {rows,rules}=data;
    count.textContent = rows.length + " 行 × " + rules.length + " 列";
    grid.replaceChildren();
    const head = grid.createTHead();
    const body = grid.createTBody();
    rows.forEach((values, r) => {
      const tr = (r ? body : head).insertRow();
      values.forEach((value, c) => {
        const cell = document.createElement(r ? "td" : "th");
        cell.style.textAlign = alignment[c];
        const input = document.createElement("input");
        input.value = value;
        input.autocomplete = "off";
        input.size = 1;
        input.spellcheck = false;
        if (!r) input.placeholder = "标题 " + (c + 1);
        input.setAttribute("aria-label", (r ? "第 " + (r + 1) + " 行" : "表头") + "第 " + (c + 1) + " 列");
        input.addEventListener("focus", () => activate(r, c));
        input.addEventListener("input", () => { values[c] = input.value; });
        cell.append(input);
        tr.append(cell);
      });
    });
    activate(row, col);
    if (modal.open) current().focus();
  }

  async function commit() {
    await actions;
    if (!modal.open || document.querySelector(".sp-block-confirm[open]")) return;
    const before=snapshot();
    if (!creating && before === original) return close();
    const {table,insert,anchor}=await compute<{table:string;insert:string;anchor:number}>("tableInsertion",{
      data,row,col,from,creating,nesting,live:view.dom.classList.contains("sp-live"),
      before:doc.sliceString(Math.max(0,from-2),from).replace(/[^\n]/g," "),
      after:doc.sliceString(to,Math.min(to+2,doc.length)).replace(/[^\n]/g," ")
    });
    if (!modal.open || before !== snapshot() || view.compositionStarted) return;
    if (view.state.doc !== doc || view.state.readOnly) {
      // An asynchronous import may have moved the source while the panel was open.
      let copy = modal.querySelector("textarea");
      if (!copy) {
        copy = document.createElement("textarea");
        copy.readOnly = true;
        copy.setAttribute("aria-label", "表格 Markdown");
        footer.before(copy);
        status.textContent = "文档已变化，请复制表格后重新插入。";
      }
      copy.value = table;
      copy.focus();
      copy.select();
      return;
    }
    const selection=creating || view.state.selection.ranges.some(r=>r.from<=to && r.to>=from) ? {anchor} : undefined;
    view.dispatch({changes: {from, to, insert}, selection, scrollIntoView: creating,
      annotations: isolateHistory.of("full"), userEvent: "input.table"});
    close();
  }
  draw();
  current().autofocus = true;
  show(()=>{void trackEdit(view,commit().catch(error=>{status.textContent=String(error);}));},
    backward=>change(backward?"up":"down"));
}
