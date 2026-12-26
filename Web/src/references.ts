// Report labels are deliberately explicit. Do not put numbers on a normal
// illustration or change an existing figure/table number supplied by its author.
const heading = "h1,h2,h3,h4,h5,h6";
const cap = /^(图|表|figure|fig\.?|table)\s*(?:(\d+(?:[.-]\d+)*)\b|[:：]\s*)/i;
const label = /\s*\{#((?:fig|tbl):[\p{L}\p{N}_.-]{1,112})\}\s*$/u;

function removeText(el: Element, n: number, end = false) {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walk.nextNode()) nodes.push(walk.currentNode as Text);
  if (end) nodes.reverse();
  for (const t of nodes) {
    const size = Math.min(t.length, n);
    t.deleteData(end ? t.length - size : 0, size);
    n -= size;
    if (!n) break;
  }
}

// May run more than once on retained split-preview blocks. The original prefix
// is kept on the element so an insertion cannot turn an automatic number manual.
export function resolveLabels(article: HTMLElement) {
  const used: Record<string, Set<string>> = { fig: new Set(), tbl: new Set(), eq: new Set() };
  const next: Record<string, number> = { fig: 1, tbl: 1, eq: 1 };
  function allocate(kind: string) {
    while (used[kind].has(String(next[kind]))) next[kind]++;
    return String(next[kind]++);
  }
  const targets = new Map<string, string>();
  const ids = new Set<string>();
  const labels = article.querySelectorAll<HTMLElement>(
    "figcaption,.sp-table-caption,caption:not(:has(.sp-data-caption)),.sp-data-caption,.math-block," + heading
  );
  const pending: { el: HTMLElement; kind: string; manual: string; name: string }[] = [];
  for (const el of labels) {
    if (el.matches(heading)) {
      const number = el.querySelector(".pdf-section-number")?.textContent;
      targets.set(el.id, number ? "第 " + number + " 节" : el.textContent || el.id);
      continue;
    }
    if (el.matches(".math-block")) {
      const manual =
        el
          .querySelector(".pdf-equation-number:not(.sp-auto-label),.katex-tag")
          ?.textContent?.trim()
          .replace(/^\((.+)\)$/, "$1") ?? "";
      if (manual) used.eq.add(manual);
      if (el.id) pending.push({ el, kind: "eq", manual, name: "式" });
      continue;
    }
    const text = el.textContent ?? "";
    const match = cap.exec(el.dataset.prefix ?? text);
    if (!match) continue;
    const kind = /^(表|table)$/i.test(match[1]) ? "tbl" : "fig";
    const manual = match[2] ?? "";
    if (manual) used[kind].add(manual);
    if (!el.dataset.prefix) {
      const key = label.exec(text);
      if (key && key[1].startsWith(kind + ":")) {
        el.id = key[1];
        removeText(el, key[0].length, true);
      }
      el.dataset.prefix = match[0];
      if (!manual) removeText(el, match[0].length);
    }
    pending.push({ el, kind, manual, name: match[1] });
  }
  for (const { el, kind, manual, name } of pending) {
    const number = manual || allocate(kind);
    const tag = kind === "eq" ? "(" + number + ")" : name + " " + number;
    if (!manual) {
      let span = el.querySelector<HTMLElement>(":scope > .sp-auto-label");
      if (!span) {
        span = document.createElement("span");
        span.className = "sp-auto-label";
        if (kind === "eq") {
          span.classList.add("pdf-equation-number");
          el.append(span);
        } else el.prepend(span);
      }
      if (span.textContent !== tag) span.textContent = tag;
    }
    delete el.dataset.badLabel;
    if (el.id) {
      if (targets.has(el.id)) el.dataset.badLabel = "重复的引用标签 “" + el.id + "”";
      else targets.set(el.id, kind === "eq" ? "式 " + tag : tag);
    }
    const key = kind + ":" + number;
    if (ids.has(key)) el.dataset.badLabel = "重复编号 " + tag;
    ids.add(key);
  }
  for (const a of article.querySelectorAll<HTMLAnchorElement>("a[data-ref]")) {
    const id = a.getAttribute("href")!.slice(1);
    const text = targets.get(id);
    const display =
      text && a.dataset.ref?.startsWith("page:")
        ? article.closest("[data-mode=pdf]")
          ? "第 0 页"
          : "见" + text
        : text;
    a.textContent = display ?? "[@" + a.dataset.ref + "]";
    a.classList.toggle("sp-missing-ref", !text);
  }
}

export function prepareContents(article: HTMLElement, level: number) {
  if (!level) return;
  const titles = [...article.querySelectorAll<HTMLElement>(":scope > :is(h1,h2,h3,h4,h5,h6):not(.pdf-title)")];
  const entries = titles.filter(h => Number(h.tagName[1]) <= level);
  if (!entries.length) return;
  const title = document.createElement("div");
  title.className = "sp-contents-title";
  title.textContent = "目录";
  title.dataset.line = entries[0].dataset.line;
  const frag = document.createDocumentFragment();
  frag.append(title);
  for (const h of entries) {
    const p = document.createElement("a");
    p.className = "sp-contents-entry";
    p.setAttribute("href", "#" + h.id);
    p.dataset.line = h.dataset.line;
    p.style.paddingLeft = (Number(h.tagName[1]) - 1) * 1.1 + "em";
    const name = document.createElement("span");
    const clone = h.cloneNode(true) as HTMLElement;
    clone.querySelectorAll(".katex-mathml,.footnote-ref").forEach(node => node.remove());
    clone.querySelector(".pdf-section-number")?.after(" ");
    name.textContent = clone.textContent || "…";
    const page = document.createElement("span");
    page.className = "sp-target-page";
    p.append(name, page);
    frag.append(p);
  }
  const end = document.createElement("div");
  end.className = "pdf-break";
  end.hidden = true;
  frag.append(end);
  const first = article.querySelector(":scope > :not(.pdf-title,.pdf-subtitle,.pdf-byline,.sp-cover,.pdf-break)");
  if (first) first.before(frag);
}
