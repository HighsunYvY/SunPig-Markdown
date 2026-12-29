import { compute } from "./layoutBridge";
import { fileInsertion, imageDestinations, type Attachment } from "./attachments";
import { previewImages } from "./imageSize";
import { EditorView } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { renderDocument } from "./render";
import { local } from "./writingTools";
import { prepareProse } from "./prose";
import { showCharts, checkCharts, disposeCharts, chartSources } from "./charts/bridge";
import { resolveLabels } from "./references";
import { styleArticle, type PDFLayout } from "./layout";

type Assets = {images:string[];charts:string[];links:string[];problems:string[];slots:(number|null)[];destinations:(string|null)[]};
function assets(root:ParentNode,offline:boolean,charts:string[]=[],problems:string[]=[]) {
  const images = [...root.querySelectorAll("img")], links = [...root.querySelectorAll<HTMLElement>("[data-local-link]")];
  for (const item of root.querySelectorAll(".image-placeholder"))
    problems.push((item.textContent || "图片") + " 路径无效或不支持");
  return compute<Assets>("manifest",{offline,charts,problems,
    images:images.map(i=>i.src),links:links.map(a=>a.dataset.localLink)});
}

// Extract references only from rendered tokens. Examples in fenced code or
// inline code never authorize a file read, copy, or rewrite.
export async function manifest(source: string) {
  const dom = document.createElement("template");
  dom.innerHTML = (await renderDocument(source)).html;
  const charts:string[] = [], problems:string[] = [];
  const slots = dom.content.querySelectorAll<HTMLTemplateElement>("template.sp-chart-source");
  if (slots.length) {
    const { parseOptions } = await import("./charts/data");
    for (const slot of slots) {
      try {
        const o = await parseOptions(slot.dataset.kind || "", slot.content.textContent || "");
        if (o.source) charts.push(o.source);
      } catch {
        problems.push("图表配置有误，第 " + slot.dataset.line + " 行");
      }
    }
  }
  return assets(dom.content,false,charts,problems);
}

export async function insertLinks(view: EditorView, links: Attachment[], x?: number, y?: number) {
  if (view.compositionStarted || view.state.readOnly) throw Error("请结束组字后再插入附件。");
  const { doc, selection } = view.state;
  const pos = x != null && y != null ? view.posAtCoords({ x, y }, false) : selection.main.to;
  const insert = await fileInsertion(doc, {from: pos, to: pos}, links, "link");
  if (!insert || view.state.doc!==doc || !view.state.selection.eq(selection) || view.state.readOnly ||
      view.compositionStarted || !view.state.facet(EditorView.editable)) return;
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
  const doc = view.state.doc;
  const source = await previewImages(view.state, img);
  if (doc !== view.state.doc || !img.isConnected || view.state.readOnly) return false;
  if (!source) throw Error("无法定位这张图片，请在源码中修改路径。");
  const target = await compute<{start:number;length:number}|null>("replacement", {
    url: img.src, index: source.index, destinations: imageDestinations(doc, source.nodes)
  });
  if (!target || doc !== view.state.doc || !img.isConnected || view.state.readOnly) return false;
  const newPath = (await local({ action: "locate" })) as string;
  if (!newPath) return false;
  if (doc !== view.state.doc || !img.isConnected || view.state.readOnly) throw Error("文稿已更改，请重新选择图片位置。");
  view.dispatch({
    changes: { from: target.start, to: target.start + target.length, insert: newPath },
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
    article.innerHTML = (await renderDocument(source)).html;
    styleArticle(article, layout, false);
    await prepareProse(article);
    if (article.querySelector(".sp-chart-source")) await showCharts(article);
    checkCharts(article);
    if (article.querySelector(".sp-diagram-source"))
      await (await import("./diagrams")).showDiagrams(article, true);
    if (!active() || scope.closed) throw Error("文稿或数据已更新，请重新导出。");
    await resolveLabels(article);
    const {images,slots,destinations} = await assets(article,true);
    if (!active() || scope.closed) throw Error("文稿或数据已更新，请重新导出。");
    article.querySelectorAll("img").forEach((img,i)=>{
      if (slots[i] != null) img.setAttribute("src","sp-image-"+slots[i]);
    });
    article.querySelectorAll<HTMLElement>("[data-local-link]").forEach((link,i)=>{
      const path = destinations[i];
      if (path) link.setAttribute("href",path);
      else link.removeAttribute("href");
      link.removeAttribute("data-local-link");
    });
    for (const el of article.querySelectorAll(
      "button,script,iframe,object,embed,template,[contenteditable],.sp-plot-tools,.sp-chart-tip,.pdf-break"
    ))
      el.remove();
    const internal = ["data-line", "data-ref", "tabindex", "data-prefix", "data-placement", "data-keep-group"];
    for (const el of article.querySelectorAll(internal.map(name => "[" + name + "]").join(",")))
      for (const name of internal) el.removeAttribute(name);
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
