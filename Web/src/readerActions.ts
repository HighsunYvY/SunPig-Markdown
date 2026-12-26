import "./readerActions.css";

const targets = "pre,h1[id],h2[id],h3[id],h4[id],h5[id],h6[id]";
const icons = {
  copy: "M9 7h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM4 13a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 1",
  link: "M8 11a4 4 0 0 0 6 0l2-2a4 4 0 1 0-5-6L9 5m3 4a4 4 0 0 0-6 0l-2 2a4 4 0 1 0 5 6l2-2",
  done: "M3 10l5 5L17 5",
  error: "M10 4v7m0 4v.2"
};

function markdownLink(heading: HTMLElement) {
  // Use the actual slug, including the renderer's suffix for repeated titles.
  const copy = heading.cloneNode(true) as HTMLElement;
  for (const el of copy.querySelectorAll(".math-inline")) {
    el.replaceWith(el.querySelector("annotation")?.textContent ?? el.textContent ?? "");
  }
  for (const img of copy.querySelectorAll("img")) img.replaceWith(img.alt);
  const label = copy.textContent?.trim().replace(/\s+/g, " ") || heading.id;
  return "[" + label.replace(/[\\[\]*_\x60$~<>&]/g, "\\$&") + "](#" + heading.id + ")";
}

// WebKit may not expose navigator.clipboard on the local URL scheme. Supply
// text during this gesture only, leaving the selection and CodeMirror intact.
async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  }
  let written = false;
  function write(event: ClipboardEvent) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    written = true;
  }
  document.addEventListener("copy", write, true);
  try { return document.execCommand("copy") && written; }
  catch { return false; }
  finally { document.removeEventListener("copy", write, true); }
}

const installed = new WeakMap<HTMLElement, () => void>();

// One shared control outside the article. No per-block listeners, layout
// placeholders or extra text nodes in Markdown selections or PDF captures.
export function installReaderActions(article: HTMLElement) {
  const refresh = installed.get(article);
  if (refresh) return refresh();
  const reader = article.parentElement!;
  const button = document.createElement("button");
  button.type = "button";
  button.className = "sp-tool sp-reader-action";
  button.setAttribute("aria-description", "用上下方向键切换标题和代码块，按回车复制。");
  button.innerHTML = '<svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" ' +
    'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path/></svg>';
  const path = button.querySelector("path")!;
  const status = document.createElement("span");
  status.className = "sp-reader-status";
  status.setAttribute("role", "status");
  reader.prepend(button, status);

  let active: HTMLElement | null = null, timer = 0;
  function position() {
    if (!active) return;
    if (!article.contains(active)) return show(null);
    const box = active.getBoundingClientRect(), parent = reader.getBoundingClientRect();
    let x = box.right, y = Math.min(box.bottom - 24, Math.max(box.top, parent.top) + 8);
    if (active.tagName !== "PRE") {
      const range = new Range();
      range.selectNodeContents(active);
      const baseline = box.bottom - parseFloat(getComputedStyle(active).lineHeight) / 2;
      let edge = box.left;
      for (const rect of range.getClientRects()) {
        if (rect.top <= baseline && rect.bottom >= baseline) edge = Math.max(edge, rect.right);
      }
      x = edge + 3;
      y = baseline - 11;
    }
    button.style.left = Math.min(x - parent.left - reader.clientLeft, reader.clientWidth - 22) + "px";
    button.style.top = Math.round(y - parent.top + reader.scrollTop) + "px";
  }
  function show(el: HTMLElement | null) {
    clearTimeout(timer);
    active = el;
    button.classList.toggle("shown", !!el);
    status.textContent = "";
    if (!el) {
      button.style.left = button.style.top = "";
      button.setAttribute("aria-label", "复制代码或章节链接");
      return;
    }
    const code = el.tagName === "PRE";
    button.classList.toggle("code", code);
    button.title = code ? "复制代码" : "复制 Markdown 章节链接";
    button.setAttribute("aria-label", button.title);
    path.setAttribute("d", code ? icons.copy : icons.link);
    position();
  }
  reader.addEventListener("pointerover", event => {
    if (event.buttons || button.contains(event.target as Node) || button === document.activeElement) return;
    const target = (event.target as Element).closest<HTMLElement>(targets);
    if (target !== active) show(target);
  });
  reader.addEventListener("pointerleave", () => { if (button !== document.activeElement) show(null); });
  reader.addEventListener("scroll", () => { if (active?.tagName === "PRE") position(); }, {passive: true});
  new ResizeObserver(position).observe(article);
  button.addEventListener("mousedown", event => event.preventDefault());
  button.addEventListener("click", async () => {
    const target = active;
    if (!target || !article.contains(target)) return;
    const text = target.tagName === "PRE" ? target.textContent ?? "" : markdownLink(target);
    const ok = await copyText(text);
    if (target !== active) return;
    path.setAttribute("d", ok ? icons.done : icons.error);
    status.textContent = button.title = ok ? "已复制" : "复制失败";
    clearTimeout(timer);
    timer = window.setTimeout(() => show(active), 1400);
  });

  // Enumerate blocks only on keyboard navigation, never on scroll or hover.
  button.addEventListener("focus", () => {
    if (active) return;
    const blocks = article.querySelectorAll<HTMLElement>(targets);
    const top = reader.getBoundingClientRect().top;
    const target = Array.from(blocks).find(el => el.getBoundingClientRect().bottom > top) ?? blocks[0];
    if (target) show(target);
  });
  button.addEventListener("blur", () => show(null));
  button.addEventListener("keydown", event => {
    if (event.key === "Escape") return button.blur();
    if (!active || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const blocks = Array.from(article.querySelectorAll<HTMLElement>(targets));
    const next = blocks[blocks.indexOf(active) + (event.key === "ArrowUp" ? -1 : 1)];
    if (next) {
      show(next);
      button.scrollIntoView({block: "nearest", inline: "nearest"});
    }
  });

  const reset = () => {
    button.blur();
    show(null);
    button.hidden = !article.querySelector(targets);
  };
  installed.set(article, reset);
  reset();
}
