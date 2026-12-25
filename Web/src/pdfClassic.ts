// Only decorate a fresh PDF rendering. The Markdown and the reader's DOM keep
// their original headings, links, image sizes and formula tags.
function label(className: string, text: string) {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

function headings(article: HTMLElement) {
  const title = article.querySelector(":scope > h1:first-child");
  if (!title || article.querySelectorAll(":scope > h1").length !== 1) return;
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
  if (next?.matches("p") && /^摘要[：:]?$/.test(next.firstElementChild?.textContent?.trim() ?? "")) {
    next.classList.add("pdf-abstract");
    const text = next.firstElementChild?.nextSibling;
    if (text instanceof Text) text.data = text.data.trimStart();
    next = next.nextElementSibling;
  }
  if (next?.matches("p") && /^关键词[：:]?$/.test(next.firstElementChild?.textContent?.trim() ?? "")) {
    next.classList.add("pdf-keywords");
  }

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

const figureLabel = /^(?:图|fig(?:ure)?\.?)\s*\d+(?:[.-]\d+)*(?:[\s:：.、]|$)/i;
const tableLabel = /^(?:表|table)\s*\d+(?:[.-]\d+)*(?:[\s:：.、]|$)/i;

function illustrate(paragraph: HTMLElement, image: HTMLImageElement) {
  const figure = document.createElement("figure");
  const after = paragraph.nextElementSibling;
  paragraph.replaceWith(figure);
  figure.append(...paragraph.childNodes);
  // Ordinary alt text remains alt text. Only an explicit figure label is
  // printed. A separate caption can accompany an ordinary description.
  const caption = document.createElement("figcaption");
  if (figureLabel.test(image.alt)) {
    caption.textContent = image.alt;
  } else if (after?.matches("p") && !after.querySelector("img") && figureLabel.test(after.textContent?.trim() ?? "")) {
    caption.append(...after.childNodes);
    after.remove();
  }
  if (caption.hasChildNodes()) figure.append(caption);
}

export function preparePDF(article: HTMLElement) {
  headings(article);
  for (const p of article.querySelectorAll<HTMLElement>("p")) {
    const img = p.querySelector<HTMLImageElement>(":scope > img:only-child, :scope > a:only-child > img:only-child");
    if (img && !p.textContent?.trim()) illustrate(p, img);
    else if (p.nextElementSibling?.matches("table") && tableLabel.test(p.textContent?.trim() ?? "")) {
      p.classList.add("pdf-caption");
    }
  }
  // WebKit can break before Chinese punctuation following a KaTeX inline box.
  for (const inline of article.querySelectorAll(".math-inline")) {
    const text = inline.nextSibling;
    if (text instanceof Text && /^[。，、；：？！）]/.test(text.data)) {
      inline.classList.add("pdf-with-mark");
      inline.append(text.data[0]);
      text.deleteData(0, 1);
    }
  }
  let number = 0;
  for (const math of article.querySelectorAll(".math-block")) {
    if (!math.querySelector(".katex-display")) continue;
    if (!math.querySelector(".katex-tag,.eqn-num")) {
      math.append(label("pdf-equation-number", "(" + ++number + ")"));
    }
  }
}
