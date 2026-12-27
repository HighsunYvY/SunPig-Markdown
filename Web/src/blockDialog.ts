import type { EditorView } from "@codemirror/view";
import "./blockEdit.css";

export function confirmRemoval(question: string, label: string, remove: () => void) {
  const prompt = document.createElement("dialog");
  prompt.className = "sp-glass sp-editor-dialog sp-block-confirm";
  prompt.setAttribute("aria-label", question);
  prompt.innerHTML = '<h2></h2><footer><button class="sp-action">继续编辑</button>' +
    '<button class="sp-action sp-block-remove"></button></footer>';
  prompt.querySelector("h2")!.textContent = question;
  const [keep, discard] = prompt.querySelectorAll("button");
  discard.textContent = label;
  keep.onclick = () => prompt.close();
  discard.onclick = () => { prompt.close(); remove(); };
  prompt.onclose = () => prompt.remove();
  document.body.append(prompt);
  prompt.showModal();
}

// Changes live in the dialog until committed. Native save/close, Escape and
// Cancel all observe the same draft and confirmation state.
export function blockDialog(view: EditorView, type: "table" | "block", label: string, creating: boolean,
                            unchanged: () => boolean) {
  const modal = document.createElement("dialog");
  modal.className = "sp-glass sp-editor-dialog sp-" + type + "-panel";
  const id = "sp-" + type + "-title";
  modal.setAttribute("aria-labelledby", id);
  modal.innerHTML = '<header><h2></h2></header><footer><span role="status"></span>' +
    '<button class="sp-action">取消</button><button class="sp-action primary" title="⌘ ↩">完成</button></footer>';
  const header = modal.querySelector("header")!, footer = modal.querySelector("footer")!;
  const heading = header.querySelector("h2")!, status = footer.querySelector("span")!;
  const [cancel, done] = footer.querySelectorAll("button");
  heading.id = id;
  heading.textContent = (creating ? "插入" : "编辑") + label;
  if (creating) done.textContent = "插入";

  function close() {
    window.removeEventListener("dismissBlockEditor", dismiss);
    modal.close();
    modal.remove();
    view.focus();
    window.dispatchEvent(new CustomEvent("blockEditing", {detail: false}));
  }
  function dismiss() {
    if (document.querySelector(".sp-block-confirm[open]")) return;
    if (unchanged()) close();
    else confirmRemoval("放弃尚未保存的修改？", "放弃修改", close);
  }
  function show(commit: () => void, moveRow?: (backward: boolean) => void) {
    done.onclick = commit;
    cancel.onclick = dismiss;
    modal.addEventListener("cancel", event => { event.preventDefault(); dismiss(); });
    modal.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229 || event.key !== "Enter") return;
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        commit();
      } else if (moveRow && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        moveRow(event.shiftKey);
      }
    });
    document.body.append(modal);
    modal.showModal();
    window.addEventListener("dismissBlockEditor", dismiss);
    window.dispatchEvent(new CustomEvent("blockEditing", {detail: true}));
  }
  return {modal, header, footer, status, done, show, close};
}
