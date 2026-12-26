// Only decorate a fresh PDF rendering. The Markdown and the reader's DOM keep
// their original headings, links, image sizes and formula tags.
function label(className: string, text: string) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

export function headings(article: HTMLElement, numberHeadings=true) {
  const title = article.querySelector(":scope > :not(.pdf-break)");
  if (!title?.matches("h1") || article.querySelectorAll(":scope > h1").length !== 1) return;
  title.classList.add("pdf-title");
  let next = title.nextElementSibling;
  if (next?.matches("p") && next.firstElementChild?.matches("em:only-child") &&
      next.firstElementChild.textContent === next.textContent) {
    next.classList.add("pdf-subtitle");
    next = next.nextElementSibling;
  }
  if (next?.matches("p") && (next.textContent?.length ?? 0) < 90 &&
      /^(?:作者[：:]|by\s)|[·•|]\s*\d{4}/i.test(next.textContent ?? "")) {
    next.classList.add("pdf-byline");
    next = next.nextElementSibling;
  }
  while(next?.matches("p")) {
    const key=next.firstElementChild?.textContent?.trim();
    if(!key || !/^(摘要|关键词|Abstract|Key\s*words?)[：:]?$/i.test(key)) break;
    const abstract=/^(摘要|Abstract)/i.test(key);
    next.classList.add(abstract?"pdf-abstract":"pdf-keywords");
    if (/^[a-z]/i.test(key)) next.classList.add("pdf-english");
    const text=next.firstElementChild?.nextSibling;
    if(text instanceof Text) text.data=text.data.trimStart();
    next=next.nextElementSibling;
  }
  if(!numberHeadings) return;
  const sections = [...article.querySelectorAll(":scope > :is(h2,h3,h4,h5,h6)")];
  // Keep author-supplied section numbering, including Chinese headings.
  if (sections.some(h => /^(?:\d+(?:[.．、\s]|$)|第.+?[节章篇]|[一二三四五六七八九十]+、)/.test(h.textContent ?? ""))) return;
  const numbers: number[] = [];
  for (const section of sections) {
    const level = Math.min(Number(section.tagName[1]) - 2, numbers.length);
    numbers[level] = (numbers[level] ?? 0) + 1;
    numbers.length = level + 1;
    section.prepend(label("pdf-section-number", numbers.join(".")));
  }
}

export function prepareAcademic(article: HTMLElement) {
  headings(article);
  const manual = new Set<number>();
  for (const tag of article.querySelectorAll(".katex-tag")) {
    const text = tag.textContent?.trim().match(/^\(?(\d+)\)?$/);
    if (text) manual.add(Number(text[1]));
  }
  let number = 0;
  for (const math of article.querySelectorAll(".math-block")) {
    if (!math.querySelector(".katex-display")) continue;
    if (!math.querySelector(".katex-tag,.eqn-num")) {
      do { number++; } while (manual.has(number));
      math.append(label("pdf-equation-number", "(" + number + ")"));
    }
  }
}
