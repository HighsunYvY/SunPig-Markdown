// Run once on the final, decoded PDF layout. Inspect only local evidence;
// an external link should never trigger a request during export.
export function pdfChecks(article: HTMLElement): {line: number; message: string}[] {
  const issues: {line: number; message: string}[] = [];
  const seen = new Set<string>();
  let headings: Set<string> | undefined;
  const column = article.getBoundingClientRect();
  function report(el: Element, message: string) {
    const line = Number(el.closest("[data-line]")?.getAttribute("data-line"));
    const key = line + message;
    if (line > 0 && !seen.has(key)) {
      seen.add(key);
      issues.push({line, message});
    }
  }

  // Check visible KaTeX bases, not the hidden MathML or the deliberately
  // oversized SVG paths inside radicals. Allow for pixel rounding at the edge.
  const candidates = article.querySelectorAll(
    'img,.image-placeholder,a[href^="#"],.math-inline > code,.math-block > code,' +
    '.katex-html > .katex-base,.katex-tag,.katex-display,pre,table'
  );
  for (const el of candidates) {
    if (issues.length === 20) break;
    if (el.classList.contains("image-placeholder")) {
      report(el, "图片以文字替代，请检查路径");
    } else if (el instanceof HTMLImageElement && el.complete && !el.naturalWidth) {
      report(el, "图片加载失败，请检查文件");
    } else if (el instanceof HTMLAnchorElement) {
      headings ??= new Set(Array.from(article.querySelectorAll(":is(h1,h2,h3,h4,h5,h6)[id]"), h => h.id));
      let id = "";
      try { id = decodeURIComponent(el.hash.slice(1)); } catch { /* malformed fragment */ }
      if (!headings.has(id)) report(el, "文内链接找不到对应标题");
    } else if (el.tagName === "CODE") {
      report(el, "公式将以源码显示");
    } else {
      if (el instanceof HTMLElement && parseFloat(el.style.zoom) < 0.75) {
        report(el, "公式缩小较多，建议拆分");
      }
      const rect = el.getBoundingClientRect();
      const right = el.tagName === "PRE" ? Math.max(rect.right, rect.left + el.scrollWidth) : rect.right;
      if (rect.width && rect.height && (rect.left < column.left - 1 || right > column.right + 1)) {
        report(el, "内容超出 PDF 正文边界");
      }
    }
  }
  return issues;
}
