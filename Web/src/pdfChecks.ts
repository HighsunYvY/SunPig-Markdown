import { size, type Slice } from "./pageBreaks";

// Inspect the decoded print DOM and the exact cuts sent to Quartz. External
// links never trigger a network request. Keep diagnostics short and actionable.
export function pdfChecks(article: HTMLElement, slices: Slice[], height: number, pages: Map<string, number>) {
  const issues: { line: number; message: string }[] = [];
  const seen = new Set<string>();
  const column = article.getBoundingClientRect();
  function report(el: Element, message: string) {
    const line = Number(
      el.closest("[data-line]")?.getAttribute("data-line") ??
        el.querySelector("[data-line]")?.getAttribute("data-line") ??
        1
    );
    const key = line + ":" + message;
    if (line > 0 && issues.length < 20 && !seen.has(key)) {
      seen.add(key);
      issues.push({ line, message });
    }
  }
  const check =
    'img,.image-placeholder,a[href^="#"],.math-inline > code,.math-block > code,' +
    ".katex-html > .katex-base,.katex-tag,.katex-display,pre,table,.sp-chart,.sp-diagram,blockquote," +
    "[data-bad-label],[data-duplicate-label],p,th,td,.sp-cover,.sp-contents-entry";
  for (const el of article.querySelectorAll<HTMLElement>(check)) {
    if (issues.length >= 20) break;
    if (el.dataset.badLabel) report(el, el.dataset.badLabel);
    if (el.dataset.unsupported) report(el, el.dataset.unsupported);
    if (el.dataset.duplicateLabel) report(el, "重复的章节标签 " + el.dataset.duplicateLabel);
    if (el.matches(".image-placeholder")) report(el, "图片以文字替代，请检查路径");
    if (el.matches(".sp-chart") && el.querySelector("[data-omitted]"))
      report(el, "图表未生成，此处仅保留占位提示");
    if (el.matches(".sp-diagram-error")) report(el, "图解将以源码显示，请检查 Mermaid 语法");
    if (el.matches(".math-inline > code,.math-block > code")) report(el, "公式将以源码显示");
    if (el instanceof HTMLAnchorElement) {
      if (el.dataset.localLink !== undefined) continue;
      let id = "";
      try {
        id = decodeURIComponent(el.hash.slice(1));
      } catch {
        /* invalid fragment */
      }
      const page = pages.get(id);
      if (!page || el.matches(".sp-missing-ref")) report(el, "找不到引用目标 " + id.slice(0, 40));
      else if (
        el.matches(".sp-contents-entry") &&
        el.querySelector(".sp-target-page")?.textContent !== String(page)
      )
        report(el, "目录页码和正文不一致");
      else if (el.dataset.ref?.startsWith("page:") && el.textContent !== "第 " + page + " 页")
        report(el, "页码引用与正文不一致");
      continue;
    }
    const rect = el.getBoundingClientRect();
    if (el instanceof HTMLImageElement) {
      if (!el.naturalWidth) report(el, "图片加载失败，请检查文件");
      else if (rect.width > 0 && (el.naturalWidth / rect.width) * 96 < 149.5) {
        const dpi = Math.round((el.naturalWidth / rect.width) * 96);
        report(
          el,
          "图片约 " +
            dpi +
            " dpi，建议宽度不超过 " +
            Math.max(1, Math.floor((el.naturalWidth * 25.4) / 150)) +
            " mm"
        );
      }
      if (el.width && Number(el.getAttribute("width")) > rect.width + 1)
        report(el, "指定图片宽度超出版面，已按可用空间缩小");
    }
    if (parseFloat(el.style.zoom) < 0.75 && el.matches(".katex-display")) report(el, "公式缩小较多，建议拆分");
    if (!rect.width || !rect.height) continue;
    const overflow = el.matches("p,pre,th,td,.sp-chart,.sp-diagram,table") && el.scrollWidth > el.clientWidth + 2;
    if (rect.left < column.left - 1 || rect.right > column.right + 1 || overflow)
      report(el, "内容超出 PDF 正文边界");
    if (el.matches(".sp-chart,.sp-cover,.sp-diagram:not(.sp-diagram-error)") && rect.height > height + 1)
      report(el, "图形或封面过高，请调整纸张或减少内容");
  }
  // Check only the page boundaries that actually cross a row. Long tables
  // normally cut between rows and therefore need no per-character traversal.
  const cuts = slices.slice(1).map(s => s.top + column.top);
  let n = 0;
  for (const row of article.querySelectorAll<HTMLTableRowElement>("tr.pdf-tall-row")) {
    const b = row.getBoundingClientRect();
    while (n < cuts.length && cuts[n] < b.top + 0.5) n++;
    for (let i = n; i < cuts.length && cuts[i] < b.bottom - 0.5; i++) {
      const range = new Range(),
        walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent?.trim()) continue;
        range.selectNodeContents(walker.currentNode);
        if ([...range.getClientRects()].some(r => r.top < cuts[i] - 0.6 && r.bottom > cuts[i] + 0.6)) {
          report(row, "此行过高，分页线可能穿过文字，请拆分单元格");
          break;
        }
      }
    }
  }
  for (const h of article.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6,.sp-contents-title")) {
    const next = h.nextElementSibling;
    if (!next || next.matches(".pdf-break,[data-chapter]")) continue;
    const end = h.getBoundingClientRect().bottom - column.top;
    const top = next.getBoundingClientRect().top - column.top;
    if (slices.some((s, i) => i < slices.length - 1 && Math.abs(s.bottom - end) < 1 && top >= s.bottom - 0.5))
      report(h, "页尾只有标题，建议与下一段一起分页");
  }
  if (slices.length > 1 && issues.length < 20) {
    const manual = new Set<number>();
    for (const node of article.querySelectorAll(".pdf-break + :not(.pdf-break),[data-chapter]"))
      manual.add(Math.round(node.getBoundingClientRect().top - column.top));
    for (let i = 0; i < slices.length - 1; i++) {
      const page = slices[i];
      if (size(page) + size(page.header) > 0.25 * height || manual.has(slices[i + 1].top)) continue;
      const first = article.querySelector('[data-line="' + page.line + '"]');
      if (first) report(first, "第 " + (i + 1) + " 页留白较多，请检查后续大块内容");
    }
  }
  return issues;
}

// Track the first source location of each distinct printable scalar. Never
// send the document back to Swift in full, or scan code while typing.
export function glyphSamples(article: HTMLElement) {
  const seen = new Set<string>();
  const samples: { line: number; text: string }[] = [];
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    if (!parent || parent.closest("style,script,title,.katex,code,pre,[hidden],.pdf-break")) continue;
    let text = "";
    for (const ch of node.data)
      if (!seen.has(ch) && !/\s/u.test(ch)) {
        seen.add(ch);
        text += ch;
        if (seen.size >= 32768) break;
      }
    if (text) samples.push({ line: Number(parent.closest<HTMLElement>("[data-line]")?.dataset.line || 1), text });
    if (seen.size >= 32768) break;
  }
  return samples;
}
