// The optional classic bundle stays out of the editor's startup imports.
// The URL points to a packaged, pinned resource. No network or arbitrary HTML.
import bundle from "@mermaid-js/tiny/dist/mermaid.tiny.js?url";
import { copyBlockInfo } from "./prose";

type Mermaid = {
  initialize(options: Record<string, unknown>): void;
  render(id: string, text: string, container: HTMLElement): Promise<{ svg: string }>;
};
let engine: Promise<Mermaid> | undefined;
let serial = 0;
function load(): Promise<Mermaid> {
  return (engine ??= new Promise<Mermaid>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = bundle;
    script.onload = () => {
      const api = (globalThis as typeof globalThis & { mermaid?: Mermaid }).mermaid;
      if (api) resolve(api);
      else reject(Error("Mermaid 未初始化"));
    };
    script.onerror = () => {
      engine = undefined;
      reject(Error("无法载入本地图形模块"));
    };
    document.head.append(script);
  }));
}

let queue: Promise<void> = Promise.resolve();

// Mermaid maintains global configuration and IDs while rendering. Serialize
// just this optional path; abandon detached slots before doing layout work.
export async function showDiagrams(root: HTMLElement, print = false) {
  const slots = root.querySelectorAll<HTMLTemplateElement>("template.sp-diagram-source");
  if (!slots.length) return;
  for (const slot of slots) {
    queue = queue.then(async () => {
      if (!slot.isConnected) return;
      const source = slot.content.textContent || "";
      const figure = document.createElement("figure");
      figure.className = "sp-diagram";
      copyBlockInfo(slot, figure);
      const scratch = document.createElement("div");
      scratch.className = "sp-diagram-stage";
      try {
        const start = source.replace(/^\s*%%(?!\{).*$/gm, "").trim();
        if (!/^(graph|flowchart|sequenceDiagram|classDiagram(?:-v2)?)\b/.test(start))
          throw Error("支持 flowchart、sequenceDiagram 和 classDiagram。");
        if (source.length > 16000 || source.split("\n").length > 350) throw Error("请把过长的图拆成几个小图。");
        if (
          /%%\s*\{|(?:^|[;\n])\s*(?:click|href|link|links|classDef|style|linkStyle)\s|@import|url\s*\(|<\s*\/?[a-z]/i.test(
            source.replace(/<br\s*\/?>/gi, "")
          )
        )
          throw Error("请移除外部链接、自定义样式、HTML 或初始化指令。");
        const api = await load();
        if (!slot.isConnected) return;
        const dark = !print && matchMedia("(prefers-color-scheme: dark)").matches;
        api.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          htmlLabels: false,
          maxEdges: 400,
          maxTextSize: 16000,
          suppressErrorRendering: true,
          theme: dark ? "dark" : "neutral",
          fontFamily: "Helvetica Neue, PingFang SC, sans-serif",
          flowchart: { htmlLabels: false, useMaxWidth: false },
          sequence: { useMaxWidth: false },
          class: { useMaxWidth: false },
        });
        document.body.append(scratch);
        const { svg } = await api.render("spdiagram" + ++serial, source, scratch);
        if (!slot.isConnected) return;
        const fragment = document.createElement("template");
        fragment.innerHTML = svg;
        const diagram = fragment.content.querySelector("svg");
        if (
          !diagram ||
          diagram.querySelector("script,foreignObject,image,a,use,animate,set,iframe") ||
          [...diagram.querySelectorAll("*"), diagram].some(el =>
            el.getAttributeNames().some(n => /^on|href/i.test(n))
          )
        )
          throw Error("此图包含不支持的外部或交互内容。");
        const size = diagram.viewBox.baseVal;
        if (size.width > 0 && size.height > 0) {
          diagram.style.width = size.width + "px";
          diagram.style.height = "auto";
          diagram.style.maxWidth = "100%";
          diagram.style.maxHeight = print ? "calc(var(--paper-height) - 18px)" : "";
        }
        diagram.setAttribute("role", "img");
        diagram.setAttribute("aria-label", start.split("\n")[0]);
        figure.append(diagram);
      } catch (e) {
        const note = document.createElement("figcaption");
        note.textContent =
          "Mermaid 图示未生成。" + (e instanceof Error ? e.message.slice(0, 145) : "请检查语法。");
        const code = document.createElement("pre");
        code.textContent = source;
        figure.classList.add("sp-diagram-error");
        figure.append(note, code);
      } finally {
        scratch.remove();
      }
      if (slot.isConnected) slot.replaceWith(figure);
    });
  }
  return queue;
}
