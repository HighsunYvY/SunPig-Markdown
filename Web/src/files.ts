import type { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { renderDocument } from "./render";
import { local } from "./writingTools";
import { prepareProse } from "./prose";
import { showCharts, checkCharts, disposeCharts, chartSources } from "./charts/bridge";
import { resolveLabels } from "./references";
import { styleArticle, type PDFLayout } from "./layout";

function normal(path: string) {
  return path
    .split("/")
    .filter(p => p !== ".")
    .join("/")
    .normalize("NFC");
}
function decoded(href: string) {
  try {
    return normal(decodeURIComponent(href.split(/[?#]/, 1)[0]));
  } catch {
    return "";
  }
}
function imagePath(img: HTMLImageElement) {
  return img.src.startsWith("sunpig-asset://local/") ? decoded(img.src.slice("sunpig-asset://local/".length)) : "";
}

// Extract references only from rendered tokens. Examples in fenced code or
// inline code never authorize a file read, copy, or rewrite.
export async function manifest(source: string) {
  const dom = document.createElement("template");
  dom.innerHTML = await renderDocument(source);
  const images = new Set<string>(),
    charts = new Set<string>(),
    links = new Set<string>();
  const problems: string[] = [];
  for (const img of dom.content.querySelectorAll("img")) {
    const path = imagePath(img);
    if (path) images.add(path);
  }
  for (const item of dom.content.querySelectorAll(".image-placeholder"))
    problems.push((item.textContent || "图片") + " 路径无效或不支持");
  for (const a of dom.content.querySelectorAll<HTMLElement>("[data-local-link]")) {
    const path = decoded(a.dataset.localLink!);
    if (path) links.add(path);
  }
  const slots = dom.content.querySelectorAll<HTMLTemplateElement>("template.sp-chart-source");
  if (slots.length) {
    const { parseOptions } = await import("./charts/data");
    for (const slot of slots) {
      try {
        const o = parseOptions(slot.dataset.kind || "", slot.content.textContent || "");
        if (o.source) charts.add(normal(o.source));
      } catch {
        problems.push("图表配置有误，第 " + slot.dataset.line + " 行");
      }
    }
  }
  return { images: [...images], charts: [...charts], links: [...links], problems };
}

export function insertLinks(view: EditorView, links: { name: string; path: string }[], x?: number, y?: number) {
  if (view.compositionStarted || view.state.readOnly) throw Error("请结束组字后再插入附件。");
  const { doc, selection } = view.state;
  const pos = x != null && y != null ? view.posAtCoords({ x, y }, false) : selection.main.to;
  const body = links
    .map(({ name, path }) => {
      const label = name.replace(/[\u0000-\u001f]/g, " ").replace(/[\\[\]`*_<>]/g, "\\$&");
      const url = path
        .split("/")
        .map(p => encodeURIComponent(p).replaceAll("(", "%28").replaceAll(")", "%29"))
        .join("/");
      return "[" + label + "](" + url + ")";
    })
    .join("\n\n");
  const insert = (pos > doc.lineAt(pos).from ? "\n\n" : "") + body + (pos < doc.lineAt(pos).to ? "\n\n" : "\n");
  view.dispatch({
    changes: { from: pos, insert },
    selection: { anchor: pos + insert.length },
    scrollIntoView: true,
    annotations: isolateHistory.of("full"),
    userEvent: "input.drop",
  });
  view.focus();
}

// Restrict edits to this paragraph and this URL. Refuse ambiguous matches
// instead of guessing, especially when multiple images have the same label.
export async function replaceImage(view: EditorView, img: HTMLImageElement) {
  const path = imagePath(img);
  const line = Number(img.closest("[data-line]")?.getAttribute("data-line"));
  if (!path || !line) return false;
  const doc = view.state.doc;
  const from = doc.line(line).from;
  let last = line;
  while (last < doc.lines && doc.line(last + 1).text.trim() && last - line < 250) last++;
  const part = doc.sliceString(from, doc.line(last).to);
  const matches = [
    ...part.matchAll(/!\[(?:\\.|[^\]\n])*\]\(\s*(?:<([^>\n]+)>|((?:\\.|[^\s()\\]|\([^()\n]*\))+))/g),
  ].filter(m => decoded(m[1] || m[2]) === path);
  if (matches.length !== 1) throw Error("此图片使用了引用式或重复路径，请在源码中修改对应的路径。");
  const found = matches[0],
    original = found[1] || found[2];
  const start = from + found.index! + found[0].lastIndexOf(original);
  const newPath = (await local({ action: "locate" })) as string;
  if (!newPath) return false;
  if (doc !== view.state.doc || !img.isConnected) throw Error("文稿已更改，请重新选择图片位置。");
  view.dispatch({
    changes: { from: start, to: start + original.length, insert: newPath },
    annotations: isolateHistory.of("full"),
    userEvent: "input.format",
  });
  return true;
}

// Build a fresh, script-free snapshot. Reader controls, collapsed tables,
// hover tips, the current dark appearance and source paths cannot leak in.
export async function offline(source: string, layout: PDFLayout, active: () => boolean) {
  const scope = chartSources();
  const stage = document.createElement("div"),
    article = document.createElement("article");
  stage.dataset.staticExport = "true";
  stage.className = "sp-offline-stage";
  stage.inert = true;
  stage.setAttribute("aria-hidden", "true");
  article.className = "prose";
  stage.append(article);
  document.body.append(stage);
  try {
    article.innerHTML = await renderDocument(source);
    styleArticle(article, layout, false);
    prepareProse(article);
    if (article.querySelector(".sp-chart-source")) await showCharts(article);
    checkCharts(article);
    if (article.querySelector(".sp-diagram-source"))
      await (await import("./diagrams")).showDiagrams(article, true);
    if (!active() || scope.closed) throw Error("文稿或数据已更新，请重新导出。");
    resolveLabels(article);
    const images: string[] = [];
    for (const img of article.querySelectorAll("img")) {
      const path = imagePath(img);
      if (!path) continue;
      img.setAttribute("src", "sp-image-" + images.length);
      images.push(path);
    }
    if (article.querySelector(".image-placeholder")) throw Error("有图片路径不可用，请先检查文稿中的图片。");
    for (const link of article.querySelectorAll<HTMLElement>("[data-local-link]")) {
      const path = link.dataset.localLink!;
      if (/^(?!\/|\\|[a-z][a-z0-9+.-]*:)[^\u0000-\u001f]+$/i.test(path)) link.setAttribute("href", path);
      else link.removeAttribute("href");
      link.removeAttribute("data-local-link");
    }
    for (const el of article.querySelectorAll(
      "button,script,iframe,object,embed,template,[contenteditable],.sp-plot-tools,.sp-chart-tip,.pdf-break"
    ))
      el.remove();
    for (const el of article.querySelectorAll("[data-line],[data-ref],[tabindex],[data-prefix]"))
      for (const name of ["data-line", "data-ref", "tabindex", "data-prefix"]) el.removeAttribute(name);
    return {
      title: layout.info?.title || article.querySelector("h1")?.textContent || "SunPig Markdown",
      html: article.outerHTML,
      images,
      math: !!article.querySelector(".katex"),
    };
  } finally {
    disposeCharts(article);
    stage.remove();
  }
}
