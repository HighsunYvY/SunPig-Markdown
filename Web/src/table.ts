import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree, syntaxTreeAvailable } from "@codemirror/language";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { blockInsertionPoint } from "./format";
import "./table.css";

type Alignment = "left" | "center" | "right";
type Table = { rows: string[][]; rules: string[] };
const markers = {left: ":---", center: ":---:", right: "---:"};

// Match markdown-it's escaped pipes, including those inside inline code.
// Keep inline Markdown intact instead of extracting text from rendered cells.
function cells(line: string): string[] {
  const parts = line.trim().split(/(?<!\\)\|/);
  if (parts[0] === "") parts.shift();
  if (parts.at(-1) === "") parts.pop();
  return parts.map(part => part.trim().replace(/\\\|/g, "|"));
}

function parseTable(source: string): Table | null {
  const lines = source.split("\n");
  // A paragraph following the last row can be part of the parser's Table
  // node. Leave ambiguous boundaries and escape sequences to source editing.
  if (lines.some(line => !/(?<!\\)\|/.test(line) || /\\\\\|/.test(line))) return null;
  const rows = lines.map(cells);
  const [rules] = rows.splice(1, 1);
  if (!rules?.length || rows[0].length !== rules.length || !rules.every(s => /^:?-+:?$/.test(s))) return null;
  // Each cell creates a native input. Bound the expanded grid before padding
  // short rows, and never drop additional source cells to fit the header.
  if (rows.length * rules.length > 4096 || rows.some(row => row.length > rules.length)) return null;
  for (const row of rows) while (row.length < rules.length) row.push("");
  return {rows, rules};
}

function markdown({rows, rules}: Table) {
  const line = (values: string[]) =>
    "| " + values.map(value => value.trim().replace(/\|/g, "\\|")).join(" | ") + " |";
  return [rows[0], rules, ...rows.slice(1)].map(line).join("\n");
}

function alignment(rule: string): Alignment {
  return !rule.endsWith(":") ? "left" : rule.startsWith(":") ? "center" : "right";
}

function tool(label: string, path: string, action: () => void) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "sp-tool";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = '<svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
  button.addEventListener("click", event => {
    event.stopPropagation();
    action();
  });
  return button;
}

function notice(view: EditorView, message: string) {
  view.dom.querySelector(".sp-table-notice")?.remove();
  const note = document.createElement("div");
  note.className = "sp-glass sp-table-notice";
  note.setAttribute("role", "status");
  note.textContent = message;
  view.dom.append(note);
  window.setTimeout(() => note.remove(), 3600);
}

function editTable(view: EditorView, from: number, to: number, caret = from) {
  const {doc} = view.state;
  const start = doc.lineAt(from), end = doc.lineAt(to);
  const data = start.from === from && end.to === to && to - from <= 65536 && end.number - start.number <= 250
    ? parseTable(doc.sliceString(from, to)) : null;
  if (!data) return notice(view, "这张表格过大或格式较复杂，请直接编辑源码。");
  const line = doc.lineAt(caret);
  const row = Math.max(0, line.number - start.number - 1);
  const prefix = doc.sliceString(line.from, caret).trimStart().replace(/^\|/, "");
  const col = Math.min(data.rules.length - 1, prefix.split(/(?<!\\)\|/).length - 1);
  openTable(view, data, from, to, row, col);
}

export function attachTableEditor(view: EditorView, widget: HTMLElement, source: string): void {
  if (!widget.querySelector(":scope > table")) return;
  const edit = tool("编辑表格", "M10 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h11a1 1 0 0 0 1-1v-6 M8 10l7.5-7.5a1.6 1.6 0 0 1 2.2 2.2L10.2 12.2 7 13Z", () => {
    if (!widget.isConnected) return;
    const from = view.posAtDOM(widget);
    if (view.state.sliceDoc(from, from + source.length) !== source) return;
    editTable(view, from, from + source.length);
  });
  edit.classList.add("sp-glass", "sp-table-edit");
  edit.addEventListener("mousedown", event => event.preventDefault());
  widget.classList.add("sp-table-block");
  widget.append(edit);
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
      return editTable(view, node.from, node.to, Math.min(head, node.to));
    }
  }
  if (from !== to) {
    for (let node: SyntaxNode | null = tree.resolve(to, -1); node; node = node.parent) {
      if (node.name === "Table") return notice(view, "请将选区限制在一张表格内。");
    }
  }
  const rows = Array.from({length: 3}, () => ["", "", ""]);
  const at = blockInsertionPoint(state, to);
  openTable(view, {rows, rules: ["---", "---", "---"]}, at, at);
}

function openTable(view: EditorView, data: Table, from: number, to: number, row = 0, col = 0) {
  if (view.state.readOnly || view.compositionStarted || document.querySelector("dialog:modal")) return;
  const doc = view.state.doc;
  const creating = from === to;
  const {rows, rules} = data;
  const original = markdown(data);
  let confirmation: HTMLDialogElement | undefined;
  const modal = document.createElement("dialog");
  modal.className = "sp-glass sp-table-panel";
  modal.setAttribute("aria-labelledby", "sp-table-title");
  modal.innerHTML = '<header><h2 id="sp-table-title"></h2><span aria-live="polite"></span>' +
    '<div class="sp-table-tools"><div>行</div><i class="sp-divider"></i><div>列</div>' +
    '<i class="sp-divider"></i><div></div></div></header>' +
    '<div class="sp-table-scroll"><table></table></div>' +
    '<footer><span>Tab 换格，回车换行，⌘↩ 完成</span><button class="sp-action">取消</button>' +
    '<button class="sp-action primary" title="⌘ ↩">完成</button></footer>';
  modal.querySelector("h2")!.textContent = creating ? "插入表格" : "编辑表格";
  const count = modal.querySelector("header span")!;
  const [rowTools, colTools, alignTools] = modal.querySelectorAll(".sp-table-tools > div");
  const grid = modal.querySelector("table")!;
  const [cancel, done] = modal.querySelectorAll("footer button");
  if (creating) done.textContent = "插入";
  const minus = "M4 10h12", plus = minus + " M10 4v12";
  const dropRow = tool("删除当前行", minus, () => {
    const remove = () => {
      rows.splice(row, 1);
      row = Math.min(row, rows.length - 1);
      draw();
    };
    if (rows[row].some(cell => cell.trim())) confirmRemoval("删除这行及其内容？", "删除行", remove);
    else remove();
  });
  rowTools.append(dropRow, tool("在下方插入行", plus, () => {
    rows.splice(++row, 0, rules.map(() => ""));
    draw();
  }));
  const dropCol = tool("删除当前列", minus, () => {
    const remove = () => {
      for (const cells of rows) cells.splice(col, 1);
      rules.splice(col, 1);
      col = Math.min(col, rules.length - 1);
      draw();
    };
    if (rows.some(cells => cells[col].trim())) confirmRemoval("删除这列及其内容？", "删除列", remove);
    else remove();
  });
  colTools.append(dropCol, tool("在右侧插入列", plus, () => {
    rules.splice(++col, 0, "---");
    for (const cells of rows) cells.splice(col, 0, "");
    draw();
  }));
  const alignments = (["left", "center", "right"] as const).map((align, i) => {
    const x = 3 + 3 * i;
    const button = tool(["左对齐", "居中对齐", "右对齐"][i],
      "M3 4h14 M" + x + " 8h8 M3 12h14 M" + x + " 16h8", () => {
        rules[col] = markers[align];
        for (const tr of grid.rows) tr.cells[col].style.textAlign = align;
        activate(row, col);
        current().focus();
      });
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
    dropCol.disabled = rules.length === 1;
    for (const {button, align} of alignments) {
      button.setAttribute("aria-pressed", String(align === alignment(rules[col])));
    }
  }
  function draw() {
    count.textContent = rows.length + " 行 × " + rules.length + " 列";
    grid.replaceChildren();
    const head = grid.createTHead();
    const body = grid.createTBody();
    rows.forEach((values, r) => {
      const tr = (r ? body : head).insertRow();
      values.forEach((value, c) => {
        const cell = document.createElement(r ? "td" : "th");
        cell.style.textAlign = alignment(rules[c]);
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

  function confirmRemoval(question: string, label: string, remove: () => void) {
    if (confirmation?.open) return;
    const prompt = document.createElement("dialog");
    confirmation = prompt;
    prompt.className = "sp-glass sp-table-confirm";
    prompt.setAttribute("aria-label", question);
    prompt.innerHTML = '<h2></h2><footer><button class="sp-action">继续编辑</button>' +
      '<button class="sp-action sp-table-remove"></button></footer>';
    prompt.querySelector("h2")!.textContent = question;
    const [keep, discard] = prompt.querySelectorAll("button");
    discard.textContent = label;
    keep.onclick = () => prompt.close();
    discard.onclick = () => { prompt.close(); remove(); };
    prompt.onclose = () => prompt.remove();
    document.body.append(prompt);
    prompt.showModal();
  }
  function close() {
    window.removeEventListener("dismissTable", dismiss);
    modal.close();
    modal.remove();
    view.focus();
    window.dispatchEvent(new CustomEvent("tableEditing", {detail: false}));
  }
  function dismiss() {
    if (confirmation?.open) return;
    if (markdown(data) === original) close();
    else confirmRemoval("放弃尚未保存的表格修改？", "放弃修改", close);
  }
  function commit() {
    const table = markdown(data);
    if (view.state.doc !== doc || view.state.readOnly) {
      // An asynchronous import may have moved the source while the panel was open.
      let copy = modal.querySelector("textarea");
      if (!copy) {
        copy = document.createElement("textarea");
        copy.readOnly = true;
        copy.setAttribute("aria-label", "表格 Markdown");
        modal.querySelector("footer")!.before(copy);
        modal.querySelector("footer span")!.textContent = "文档已变化，请复制表格后重新插入。";
      }
      copy.value = table;
      copy.focus();
      copy.select();
      return;
    }
    const unchanged = !creating && table === original;
    let insert = unchanged ? doc.sliceString(from, to) : table;
    let selection: {anchor: number} | undefined;
    if (creating) {
      // Separate the block from the surrounding paragraphs and leave the caret
      // on a writable line outside the widget. Preserve any selected text.
      const before = doc.sliceString(Math.max(0, from - 2), from);
      const after = doc.sliceString(to, Math.min(to + 2, doc.length));
      const prefix = !before || before === "\n" || before === "\n\n" ? "" : before.endsWith("\n") ? "\n" : "\n\n";
      const suffix = after.startsWith("\n\n") ? "" : !after || after.startsWith("\n") ? "\n" : "\n\n";
      insert = prefix + table + suffix;
      selection = {anchor: from + prefix.length + table.length + 1};
    } else if (view.state.selection.ranges.some(r => r.from <= to && r.to >= from)) {
      // The live editor reveals the source when the selection touches either
      // edge. Prefer an existing line, and never modify an unchanged document.
      if (!view.dom.classList.contains("sp-live")) {
        if (!unchanged) {
          // Source and split views keep the caret in the last edited cell.
          const lines = insert.split("\n"), index = row ? row + 1 : 0;
          const start = lines.slice(0, index).reduce((pos, line) => pos + line.length + 1, from);
          const columns = lines[index].split(/(?<!\\)\|/);
          selection = {anchor: start + columns.slice(0, col + 2).join("|").length - 1};
        }
      } else if (to < doc.length) selection = {anchor: from + insert.length + 1};
      else if (from > 0) selection = {anchor: from - 1};
      else if (!unchanged) {
        insert += "\n";
        selection = {anchor: insert.length};
      }
    }
    if (!unchanged) {
      view.dispatch({changes: {from, to, insert}, selection, scrollIntoView: creating,
        annotations: isolateHistory.of("full"), userEvent: "input.table"});
    } else if (selection) view.dispatch({selection});
    close();
  }
  done.addEventListener("click", commit);
  cancel.addEventListener("click", dismiss);
  modal.addEventListener("cancel", event => { event.preventDefault(); dismiss(); });
  modal.addEventListener("keydown", event => {
    if (event.isComposing || event.keyCode === 229 || event.key !== "Enter") return;
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      commit();
    } else if (event.target instanceof HTMLInputElement) {
      event.preventDefault();
      row = Math.max(0, row + (event.shiftKey ? -1 : 1));
      if (row === rows.length) {
        rows.push(rules.map(() => ""));
        draw();
      } else current().focus();
    }
  });
  draw();
  current().autofocus = true;
  document.body.append(modal);
  modal.showModal();
  window.addEventListener("dismissTable", dismiss);
  window.dispatchEvent(new CustomEvent("tableEditing", {detail: true}));
}
