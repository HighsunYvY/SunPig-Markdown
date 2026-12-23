import { isolateHistory } from "@codemirror/commands";
import type { EditorView } from "@codemirror/view";

// Keep the URL and optional Markdown title intact, e.g. ![截图|320](images/a.png).
export const widthSuffix = /\|([1-9]\d{0,3})$/;

export function addImageHandle(view: EditorView, widget: HTMLElement, source: string, altEnd: number) {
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

  const prefix = source.slice(0, altEnd);
  const suffix = widthSuffix.exec(prefix);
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
    if (view.state.sliceDoc(start, start + source.length) !== source) return;
    const insert = width === null ? "" : "|" + width;
    if ((suffix?.[0] ?? "") === insert) return;
    const refocus = document.activeElement === handle;
    view.dispatch({
      changes: {from: start + (suffix?.index ?? altEnd), to: start + altEnd, insert},
      userEvent: "input.resizeImage", annotations: isolateHistory.of("full")
    });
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
