import { EditorView } from "@codemirror/view";
import { isolateHistory, selectAll } from "@codemirror/commands";
import { fileInsertion, type Attachment } from "../attachments";
import type { EditorAPI } from "../main";

export type { Mode } from "../main";
export type Theme = "system" | "light" | "dark";
type Native = {
  core: { invoke<T>(action: string, data?: Record<string, unknown>): Promise<T> };
  window: { getCurrentWindow(): {
    minimize(): Promise<void>;
    toggleMaximize(): Promise<void>;
    isMaximized(): Promise<boolean>;
    isFullscreen(): Promise<boolean>;
    setFullscreen(value: boolean): Promise<void>;
    startDragging(): Promise<void>;
    setTitle(title: string): Promise<void>;
    setTheme(theme: "dark" | "light" | null): Promise<void>;
    onCloseRequested(callback: (event: {preventDefault(): void}) => void): Promise<() => void>;
    destroy(): Promise<void>;
  }};
};

type Host = Window & { __TAURI__: Native; sunpig: EditorAPI };
const host = window as unknown as Host;
export const invoke = host.__TAURI__.core.invoke;
export const frame = host.__TAURI__.window.getCurrentWindow();
export const editor = () => host.sunpig;
export const imageBase = "http://sunpig-asset.localhost/local/";

// DocumentAssets expects the editor's scheme even when WebView2 has mapped
// the image to a loopback URL. Keep the path encoded for the core to decode
// exactly once. Markdown text, links and data URLs must stay untouched.
function coreImage(url: string) {
  return url.startsWith(imageBase) ? "sunpig-asset://local/" + url.slice(imageBase.length) : url;
}
function coreRequest(payload: string) {
  if (payload.startsWith("manifest:") && payload.includes(imageBase)) {
    const input = JSON.parse(payload.slice("manifest:".length));
    input.images = input.images.map(coreImage);
    return "manifest:" + JSON.stringify(input);
  }
  if (payload.startsWith("replacement:")) {
    const input = JSON.parse(payload.slice("replacement:".length));
    input.url = coreImage(input.url);
    return "replacement:" + JSON.stringify(input);
  }
  return payload;
}
export function view() {
  const node = document.querySelector<HTMLElement>("#editor .cm-content");
  const current = node && EditorView.findFromDOM(node);
  if (!current) throw Error("编辑器尚未就绪。");
  return current;
}

export async function clipboard(id: "copy" | "cut" | "paste" | "selectAll") {
  const cm = view();
  cm.focus();
  if (id === "selectAll") return selectAll(cm);
  if (id !== "paste") {
    // Let CodeMirror handle multiple cursors, line selection and undo.
    if (!document.execCommand(id)) throw Error(id === "cut" ? "请使用 Ctrl+X 剪切。" : "请使用 Ctrl+C 复制。");
    return;
  }
  const {doc, selection} = cm.state;
  const items = await navigator.clipboard.read().catch(() => {
    throw Error("无法读取剪贴板。请使用 Ctrl+V 粘贴。");
  });
  const data = new DataTransfer();
  for (const item of items) {
    if (item.types.includes("image/png"))
      data.items.add(new File([await item.getType("image/png")], "粘贴图片.png", {type: "image/png"}));
    else if (item.types.includes("text/plain"))
      data.setData("text/plain", await (await item.getType("text/plain")).text());
  }
  if (!cm.hasFocus || cm.state.doc !== doc || !cm.state.selection.eq(selection) || cm.compositionStarted)
    throw Error("插入位置已改变，请重新粘贴。");
  if (data.files.length) {
    cm.contentDOM.dispatchEvent(new ClipboardEvent("paste", {clipboardData:data, bubbles:true, cancelable:true}));
  } else {
    const text = data.getData("text/plain");
    if (text) cm.dispatch({...cm.state.replaceSelection(text), scrollIntoView:true, userEvent:"input.paste"});
  }
}
export async function insertImages(entries: Attachment[]) {
  const cm = view();
  const {doc, selection} = cm.state;
  // The picker returns raw relative paths. FileInsertion expects an encoded
  // image destination, just like the shared drag-and-paste importer.
  const images = entries.map(({name, path}) => ({
    name, path: path.split("/").map(part => encodeURIComponent(part).replaceAll("(", "%28").replaceAll(")", "%29")).join("/")
  }));
  const insert = await fileInsertion(doc, selection.main, images, "image");
  if (cm.state.doc !== doc || !cm.state.selection.eq(selection) || cm.state.readOnly || cm.compositionStarted)
    throw Error("插入位置已改变，请重新插入图片。");
  cm.dispatch({ ...cm.state.replaceSelection(insert), scrollIntoView: true, userEvent: "input.drop",
    annotations: isolateHistory.of("full") });
  cm.focus();
}
async function copyChart({kind, data}: {kind: string; data: string}) {
  if (kind === "tsv") await navigator.clipboard.writeText(data);
  else if (kind === "png") {
    const bytes = Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
    const png = new Blob([bytes], {type: "image/png"});
    await navigator.clipboard.write([new ClipboardItem({"image/png": png})]);
  } else return false;
  return true;
}

export function connect(receive: (kind: string, payload: unknown) => void,
                              open: (path: string) => Promise<unknown>) {
  const messageHandlers = {
    layoutBridge: {postMessage: (payload: string) => invoke<string>("solve_layout", {payload: coreRequest(payload)})},
    documentBridge: {postMessage: (event: {kind: string; payload: unknown}) => receive(event.kind, event.payload)},
    imageBridge: {postMessage: (encoded: string) => invoke<string>("import_image", {encoded})},
    chartBridge: {postMessage: copyChart},
    localFiles: {postMessage: (request: {action: string; path?: string; folder?: string}) => {
      if (request.action === "open" && request.path &&
          /\.(?:md|markdown|mdown)$/i.test(decodeURIComponent(request.path.split(/[?#]/)[0]))) {
        return open(request.path);
      }
      return invoke("local_files", request);
    }}
  };
  Object.defineProperty(window, "webkit", {value: {messageHandlers}});
  document.addEventListener("click", event => {
    const link = (event.target as Element).closest("a[href]:not([data-local-link],[download])");
    const href = link?.getAttribute("href");
    if (!href || href.startsWith("#")) return;
    event.preventDefault();
    if (/^(?:https?:|mailto:)/i.test(href)) {
      void invoke("external_link", {href}).catch(error => receive("failure", error));
    }
  }, true);
}
