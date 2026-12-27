import { adjacentDollarOrDigit, blockParts, formulaLimit } from "./blockSource";
import { isolateHistory } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import katex from "katex";
import { equationLabel, languages, renderFormula } from "./render";
import { blockDialog } from "./blockDialog";

function describe(error: unknown) {
  if (!(error instanceof katex.ParseError)) return "请检查公式语法。";
  const message = error.rawMessage;
  const unknownCommand = /^Undefined control sequence: (.+)/.exec(message);
  if (unknownCommand) return "无法识别命令 " + unknownCommand[1].slice(0, 40);
  if (message.startsWith("Double superscript")) return "上标重复，请用花括号分组。";
  if (message.startsWith("Double subscript")) return "下标重复，请用花括号分组。";
  if (/^Expected group after '\^'/.test(message)) return "请在 ^ 后补全上标。";
  if (/^Expected group after '_'/.test(message)) return "请在 _ 后补全下标。";
  if (/^Expected group|^Unexpected end/.test(message)) return "请补全命令参数。";
  if (/^Extra }|^Expected 'EOF', got '}'/.test(message)) return "多出了一个右花括号 }。";
  const expected = /^Expected '([^']+)'/.exec(message)?.[1];
  if (expected && expected !== "EOF") return "此处需要 " + expected;
  if (message.startsWith("Too many expansions")) return "宏展开次数过多，请检查嵌套。";
  return "请检查此处的命令或括号。";
}

export function showFormula(panel: HTMLElement, text: string, display: boolean) {
  const body = display ? text.replace(equationLabel, "") : text;
  try {
    panel.innerHTML = renderFormula(body, display);
    return {issue: "", offset: 0};
  } catch (error) {
    const offset = error instanceof katex.ParseError && Number.isInteger(error.position)
      ? Math.min(body.length, error.position) : body.search(/\S/);
    return {issue: describe(error), offset: Math.max(0, offset)};
  }
}

export async function editBlock(view: EditorView, from: number, source: string, kind: string, prefix = "") {
  const {state} = view, {doc} = state, to = from + source.length;
  if (state.readOnly || !state.facet(EditorView.editable) || view.compositionStarted ||
      document.querySelector("dialog:modal") || doc.sliceString(from, to) !== source) return;
  const creating = !source;
  const {code,body:original} = await blockParts(source,kind,prefix);
  if (view.state.doc !== doc || view.state.readOnly || view.compositionStarted || document.querySelector("dialog:modal")) return;
  const display = kind === "DisplayMath";
  const label = code ? "代码块" : display ? "独立公式" : "行内公式";
  const {modal, header, footer, status, done, show, close} = blockDialog(view, "block", label, creating, unchanged);
  const input = document.createElement("textarea");
  input.autofocus = true;
  input.spellcheck = false;
  input.setAttribute("autocorrect", "off");
  input.setAttribute("autocapitalize", "off");
  footer.before(input);
  input.value = original;
  input.rows = code ? Math.min(16, Math.max(6, original.split("\n").length + 1)) : display ? 4 : 2;
  input.placeholder = code ? "输入代码" : "输入 LaTeX 公式";
  input.setAttribute("aria-label", code ? "代码" : "LaTeX 公式");
  let preview: HTMLDivElement | undefined, language: HTMLInputElement | undefined;
  if (code) {
    language = document.createElement("input");
    language.value = code.info;
    language.placeholder = "语言（可选）";
    language.setAttribute("aria-label", "代码语言");
    language.spellcheck = false;
    const list = document.createElement("datalist");
    list.id = "sp-languages";
    for (const item of [...languages, "mermaid"]) list.append(new Option(item, item));
    language.setAttribute("list", list.id);
    header.append(language, list);
  } else {
    preview = document.createElement("div");
    preview.className = "sp-block-preview";
    preview.setAttribute("aria-label", "公式预览");
    input.after(preview);
  }

  function validate() {
    const text = input.value;
    let issue = "";
    if (code?.backticks && language?.value.includes("\x60")) issue = "代码语言中不能包含反引号。";
    if (preview) {
      preview.replaceChildren();
      if (text.trim()) {
        if (text.length + (display ? 2 : 0) >= formulaLimit) issue = "公式过长，请拆分后预览。";
        else if (!display && text.includes("\n")) issue = "行内公式请写在同一行。";
        else if (display && /(^|\n)[ \t]*(\n|$)/.test(text)) issue = "请删除公式中的空行。";
        else issue = showFormula(preview, text, display).issue;
      }
    }
    status.textContent = issue || "⌘↩ " + done.textContent;
    status.classList.toggle("sp-formula-issue", !!issue);
    done.disabled = !!issue || !text.trim();
  }
  function unchanged() {
    return input.value === original && language?.value === code?.info;
  }
  async function commit() {
    validate();
    if (done.disabled) return;
    if (unchanged()) return close();
    if (view.state.doc !== doc || view.state.readOnly) {
      status.textContent = "文稿已更改，请复制内容后重新插入。";
      input.focus();
      input.select();
      return;
    }
    const body = input.value, lang = language?.value;
    const {insert} = await blockParts(source,kind,prefix,{body,language:lang,
      adjacent:adjacentDollarOrDigit(doc,from,to),midLine:from>doc.lineAt(from).from});
    if (insert === undefined || !modal.open || body !== input.value || lang !== language?.value) return;
    if (view.state.doc !== doc || view.state.readOnly || view.compositionStarted) {
      status.textContent = "文稿已更改，请复制内容后重新插入。";
      return;
    }
    view.dispatch({changes: {from, to, insert}, selection: {anchor: from + insert.length},
      scrollIntoView: true, userEvent: "input.block", annotations: isolateHistory.of("full")});
    close();
  }
  modal.addEventListener("input", validate);
  validate();
  show(commit);
}
