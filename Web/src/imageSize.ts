import { trackEdit } from "./format";
import { compute } from "./layoutBridge";
import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { imageNodes } from "./attachments";
import { previewBlock } from "./render";

type Alignment = "left" | "center" | "right";
type ImageChange = {width: number | null} | {align: Alignment | null};

// Both panes edit only the label, leaving any URL, title or explicit key intact.
type Span = {from: number; to: number};
type ImageParts = {caption: Span; align: Span; width: Span; reference?: Span & {insert:string}};

export async function previewImages(state: EditorState, image: HTMLImageElement) {
  const {doc} = state;
  const block = image.closest<HTMLElement>("[data-line]");
  const line = Number(block?.dataset.line);
  if (!block || !Number.isSafeInteger(line) || line < 1 || line > doc.lines) return;
  const images = [...block.querySelectorAll("img")];
  const index = images.indexOf(image);
  if (index < 0) return;
  // Table rows have a source line but no independent inline token map.
  const last = block.matches("tr") ? line : (await previewBlock(doc.toString(), line, "inline"))?.last;
  if (!last || last < line || last > doc.lines) return;
  const tree = ensureSyntaxTree(state, doc.line(last).to);
  const nodes = tree && imageNodes(doc, tree, line, last, images.length);
  if (nodes) return {line, nodes, index};
}

export async function imageParts(doc: Text, image: SyntaxNode, visible?: string) {
  const close = image.getChildren("LinkMark")[1];
  if (!close) return;
  // For an explicit destination only its opening delimiter is needed.
  const tailEnd = image.to - close.to > 2 ? close.to + 1 : image.to;
  return compute<ImageParts | null>("imageMapping", {
    start:image.from, alt:doc.sliceString(image.from + 2, close.from),
    tail:doc.sliceString(close.to, tailEnd), visible
  });
}

export function updateImage(view: EditorView, from: number, source: string, change: ImageChange) {
  return trackEdit(view, changeImage(view,from,source,change));
}

async function changeImage(view: EditorView, from: number, source: string, change: ImageChange) {
  const {state} = view, to = from + source.length;
  if (state.readOnly || view.compositionStarted || to > state.doc.length || state.sliceDoc(from, to) !== source) return;
  // Resolve the current closing bracket so escaped brackets, titles and nested
  // formatting in the image description survive repeated toolbar edits.
  const mark = syntaxTree(state).resolveInner(from + 1);
  const image = mark.name === "Image" ? mark : mark.parent;
  if (image?.name !== "Image" || image.from !== from || image.to !== to) return;
  const parts = await imageParts(state.doc, image);
  if (parts && view.state.doc === state.doc && !view.state.readOnly && !view.compositionStarted)
    await applyImageChange(view, parts, change, from);
}

// Preview edits retain the source selection. Editor tools select the image.
export function applyImageChange(view: EditorView, parts: ImageParts,
                                 change: ImageChange, anchor?: number) {
  const resize = "width" in change;
  const range = resize ? parts.width : parts.align;
  if (resize && change.width!=null && !Number.isFinite(change.width)) return;
  const {doc}=view.state;
  const original=doc.sliceString(range.from,range.to);
  return trackEdit(view,compute<(Span & {insert:string})[]>("imageEdit",{
    ...change,range,reference:parts.reference,original
  }).then(changes=>{
    if (!changes.length || view.state.doc!==doc || view.state.readOnly || view.compositionStarted) return;
    view.dispatch({changes,selection:anchor==null?undefined:{anchor},
      userEvent:resize?"input.resizeImage":"input.alignImage",annotations:isolateHistory.of("full")});
  }));
}

export function addImageHandle(view: EditorView, widget: HTMLElement, source: string) {
  const image = widget.querySelector("img");
  if (!image) return;
  image.draggable = false;
  const frame = document.createElement("span");
  frame.className = "sp-image";
  const handle = document.createElement("button");
  handle.type = "button";
  handle.className = "sp-image-handle";
  handle.title = "拖动调整宽度，双击恢复原始大小";
  handle.setAttribute("aria-label", "调整图片宽度，方向键缩放，回车恢复原始大小");
  const label = document.createElement("span");
  label.className = "sp-image-width";
  image.replaceWith(frame);
  frame.append(image, label, handle);

  const original = image.getAttribute("width");
  let drag: {id: number; x: number; y: number; width: number; ratio: number; max: number} | undefined;

  const resetPreview = () => {
    drag = undefined;
    frame.classList.remove("resizing");
    if (original === null) image.removeAttribute("width");
    else image.setAttribute("width", original);
    view.requestMeasure();
  };

  function commit(width: number | null) {
    if (!widget.isConnected) return;
    const start = view.posAtDOM(widget);
    const refocus = document.activeElement === handle;
    updateImage(view, start, source, {width});
    if (refocus) {
      for (const button of view.contentDOM.querySelectorAll<HTMLButtonElement>(".sp-image-handle")) {
        if (view.posAtDOM(button) === start) {
          button.focus({preventScroll: true});
          break;
        }
      }
    }
  }

  handle.addEventListener("click", event => event.stopPropagation());
  handle.addEventListener("dblclick", event => {
    event.stopPropagation();
    commit(null);
  });
  handle.addEventListener("pointerdown", event => {
    if (event.button !== 0 || !event.isPrimary || !image.naturalWidth) return;
    event.preventDefault();
    handle.setPointerCapture(event.pointerId);
    const {width, height} = image.getBoundingClientRect();
    drag = {id: event.pointerId, x: event.clientX, y: event.clientY, width,
      ratio: height / width, max: view.contentDOM.clientWidth};
    label.textContent = Math.round(width) + " px";
    frame.classList.add("resizing");
  });
  handle.addEventListener("pointermove", event => {
    if (!drag || drag.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    // Project the pointer onto the image diagonal, even when the drag changes direction.
    const px = Math.round(drag.width + (dx + dy * drag.ratio) / (1 + drag.ratio ** 2));
    image.width = Math.min(drag.max, Math.max(32, px));
    label.textContent = image.width + " px";
    view.requestMeasure();
  });
  handle.addEventListener("pointercancel", resetPreview);
  handle.addEventListener("pointerup", event => {
    if (!drag || drag.id !== event.pointerId) return;
    const width = image.width;
    const changed = Math.abs(width - drag.width) >= 1;
    resetPreview();
    if (changed) commit(width);
  });
  handle.addEventListener("lostpointercapture", () => { if (drag) resetPreview(); });
  handle.addEventListener("keydown", event => {
    const delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
    if (!delta && event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    commit(delta ? Math.min(view.contentDOM.clientWidth,
      Math.max(32, image.width + delta * (event.shiftKey ? 1 : 10))) : null);
  });
}
