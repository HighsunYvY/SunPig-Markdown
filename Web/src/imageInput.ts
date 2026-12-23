import { isolateHistory } from "@codemirror/commands";
import { Annotation } from "@codemirror/state";
import { dropCursor, EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";

type ImageBridge = { postMessage(encoded: string): Promise<string> };
type Target = { from: number; to: number; follow: boolean };
const imageInserted = Annotation.define<boolean>();

function images(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files);
  // Some WebKit pasteboards expose the screenshot only as a file item.
  if (!files.length) {
    for (const item of data.items) {
      const file = item.kind === "file" && item.getAsFile();
      if (file) files.push(file);
    }
  }
  return files.filter(file => file.type.startsWith("image/") ||
    /\.(?:png|jpe?g|gif|webp|heic|avif|tiff?)$/i.test(file.name));
}

async function save(file: File): Promise<string> {
  if (file.size > 24 * 1024 * 1024) throw new Error("单张图片最多 24 MiB。");
  const bridge = (window as any).webkit?.messageHandlers?.imageBridge as ImageBridge | undefined;
  if (!bridge) throw new Error("图片保存服务不可用。");
  const encoded = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1]);
    reader.onerror = reader.onabort = () => reject(new Error("读取图片失败。"));
    reader.readAsDataURL(file);
  });
  const path = await bridge.postMessage(encoded);
  const alt = file.name.replace(/\.[^.]+$/, "").replace(/[\x00-\x1f\\[\]`*_|<>]/g, " ").trim();
  return "![" + (alt || "图片") + "](" + path + ")";
}

export function imageInput(failure: (reason: unknown) => void, busy: (active: boolean) => void) {
  const plugin = ViewPlugin.fromClass(class {
    pending = new Set<Target>();
    queue = Promise.resolve();
    jobs = 0;
    constructor(readonly view: EditorView) {
      // Include the margins and non-editable widgets outside CodeMirror's handlers.
      view.scrollDOM.addEventListener("dragover", this.dragover);
      view.scrollDOM.addEventListener("drop", this.drop);
    }

    update(update: ViewUpdate) {
      for (const target of this.pending) {
        if (update.selectionSet || update.docChanged) target.follow = false;
        if (!update.docChanged) continue;
        const {from, to} = target;
        if (from !== to && update.changes.touchesRange(from, to)) {
          // Never replace text edited while the image was being written.
          this.pending.delete(target);
          continue;
        }
        // Earlier queued images precede this one. Subsequent typing follows it.
        const side = update.transactions.some(tr => tr.annotation(imageInserted)) ? 1 : -1;
        target.from = update.changes.mapPos(from, side);
        target.to = update.changes.mapPos(to, side);
      }
    }

    destroy() {
      this.pending.clear();
      if (this.jobs) busy(false);
      this.jobs = 0;
      this.view.scrollDOM.removeEventListener("dragover", this.dragover);
      this.view.scrollDOM.removeEventListener("drop", this.drop);
    }

    dragover = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) {
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      }
    };

    drop = (event: DragEvent) => {
      if (event.defaultPrevented) return false;
      const files = images(event.dataTransfer);
      if (!files.length) return false;
      event.preventDefault();
      const pos = this.view.posAtCoords({x: event.clientX, y: event.clientY}, false);
      this.view.focus();
      this.insert(files, pos, pos, "input.drop");
      return true;
    };

    insert(files: File[], from: number, to: number, userEvent: string) {
      const view = this.view;
      if (view.state.readOnly || !view.state.facet(EditorView.editable)) return;
      const target = {from, to, follow: true};
      this.pending.add(target);
      if (++this.jobs === 1) busy(true);
      // Serialize clipboard reads to bound memory and preserve the order of drops.
      this.queue = this.queue.then(async () => {
        const links: string[] = [];
        const errors: string[] = [];
        for (const file of files) {
          if (!this.pending.has(target)) return;
          try { links.push(await save(file)); }
          catch (error) { errors.push(error instanceof Error ? error.message : String(error)); }
        }
        if (!this.pending.delete(target)) return;
        if (links.length) {
          const {from, to, follow} = target;
          const doc = view.state.doc;
          const ownLine = from === doc.lineAt(from).from && to === doc.lineAt(to).to;
          const insert = links.join(ownLine ? "\n\n" : " ") + (ownLine && to === doc.length ? "\n" : "");
          view.dispatch({
            changes: {from, to, insert},
            selection: follow ? {anchor: from + insert.length} : undefined,
            scrollIntoView: follow, userEvent, annotations: [isolateHistory.of("full"), imageInserted.of(true)]
          });
        }
        if (errors.length) failure([...new Set(errors)].join("\n"));
      }).catch(failure).finally(() => {
        if (this.jobs && --this.jobs === 0) busy(false);
      });
    }
  }, {
    eventHandlers: {
      paste(event, view) {
        const files = images(event.clipboardData);
        if (!files.length) return false;
        const {from, to} = view.state.selection.main;
        this.insert(files, from, to, "input.paste");
        return true;
      },
      drop(event) { return this.drop(event); }
    }
  });
  return [dropCursor(), plugin];
}
