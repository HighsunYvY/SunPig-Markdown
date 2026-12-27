import type { offline } from "../files";
import { readDataURL } from "../attachments";
import { imageBase } from "./bridge";

async function dataURL(url: string, budget?: {remaining:number}) {
  const response = await fetch(url);
  if (!response.ok) throw Error("离线导出缺少本地资源，请检查图片或字体。");
  const blob = await response.blob();
  if (budget && (budget.remaining -= blob.size) < 0)
    throw Error("图片合计超过 128 MiB，建议改用文稿包。");
  return readDataURL(blob);
}

async function articleCSS(math: boolean) {
  const css: string[] = [];
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSFontFaceRule && math) {
        const src = rule.style.getPropertyValue("src");
        if (src.includes("data:font/woff2;base64,")) {
          css.push(rule.cssText);
          continue;
        }
        const file = /url\(["']?([^"')]+\.woff2)["']?\)/.exec(src)?.[1];
        if (!file) continue;
        const url = new URL(file, sheet.href || location.href);
        if (url.origin !== location.origin) continue;
        css.push(rule.cssText.replace(src, 'url("' + await dataURL(url.href) + '") format("woff2")'));
      } else if (rule instanceof CSSStyleRule &&
          (rule.selectorText === ":root" || /(?:\.prose|\.sp-|\.katex|\.shiki|\.math-)/.test(rule.selectorText)) &&
          !rule.selectorText.includes(".win-") && !rule.cssText.includes("url(")) {
        css.push(rule.cssText);
      }
    }
  }
  return css.join("\n") + "\n*{box-sizing:border-box}body{margin:0}#reader{display:block;height:auto}" +
    "#reader>.prose{width:min(790px,90%);margin:0 auto;padding:42px 0;font-family:var(--sans)}" +
    "@media print{#reader>.prose{width:auto;padding:0}figure,tr,img{break-inside:avoid}}";
}

export async function exportHTML(snapshot: Awaited<ReturnType<typeof offline>>) {
  if (snapshot.images.length > 1024) throw Error("插图超过 1024 张，请分篇导出。");
  const budget = {remaining:128 * 1024 * 1024};
  const html = document.implementation.createHTMLDocument(snapshot.title);
  html.documentElement.lang = "zh-CN";
  html.documentElement.dataset.mode = "read";
  html.head.insertAdjacentHTML("afterbegin", '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">');
  const policy = html.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'";
  const style = html.createElement("style");
  style.textContent = await articleCSS(snapshot.math);
  html.head.append(policy, style);
  const reader = html.createElement("main");
  reader.id = "reader";
  reader.innerHTML = snapshot.html;
  for (const image of reader.querySelectorAll("img")) {
    const id = /^sp-image-(\d+)$/.exec(image.getAttribute("src") || "");
    if (!id) continue;
    const path = snapshot.images[Number(id[1])];
    if (!path) throw Error("请检查文稿中的本地图片位置。");
    image.src = await dataURL(imageBase + encodeURIComponent(path), budget);
  }
  html.body.append(reader);
  return "<!doctype html>\n" + html.documentElement.outerHTML;
}
