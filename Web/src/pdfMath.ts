import { renderFormula } from "./render";

// Prefer wrapping or a page break to shrinking a formula by more than 10%.
const minScale = 0.9;

// A fraction or matrix in a sentence can be wider than its containing
// block (especially in table cells). Only reduce indivisible KaTeX bases;
// ordinary inline equations retain their natural line breaks.
export function fitInlineMath(root: Element) {
  const changes: {el: HTMLElement; scale: number}[] = [];
  for (const inline of root.querySelectorAll<HTMLElement>(".math-inline")) {
    const parent = inline.closest<HTMLElement>("p,li,td,th,figcaption,h1,h2,h3,h4,h5,h6");
    if (!parent) continue;
    const style = getComputedStyle(parent);
    const width = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 2;
    const punctuation = inline.classList.contains("math-with-mark") ? parseFloat(style.fontSize) : 0;
    const bases = inline.querySelectorAll<HTMLElement>(".katex-html > .katex-base");
    bases.forEach((el, i) => {
      const room = width - (i === bases.length - 1 ? punctuation : 0);
      const needed = el.getBoundingClientRect().width;
      if (room > 0 && needed > room) changes.push({el, scale: room / needed});
    });
  }
  for (const {el, scale} of changes) el.style.zoom = String(scale);
}

// KaTeX marks legal breaks after binary and relational operators with separate
// bases. Keep fractions, radicals, matrices and their delimiters intact.
export function fitMath(root: Element) {
  const displays = [...root.querySelectorAll<HTMLElement>(".math-block > .katex-display")];
  for (const el of displays) el.style.width = "max-content";
  const sizes = displays.map(el => {
    const parent = el.parentElement!;
    const style = getComputedStyle(parent);
    const width = parent.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 1;
    const tag = el.querySelector(".katex-tag");
    const box = el.getBoundingClientRect();
    let needed = box.width + (tag ? 2 * (tag.getBoundingClientRect().width + 8) : 0);
    const bases = el.querySelectorAll(".katex-html > .katex-base");
    const wrap = width < minScale * needed && bases.length > 1 && !tag && !el.querySelector(".katex-newline");
    if (wrap) {
      needed = 0;
      for (const base of bases) needed = Math.max(needed, base.getBoundingClientRect().width);
    }
    return {wrap, scale: Math.min(1, width / needed)};
  });
  displays.forEach((el, i) => {
    el.style.removeProperty("width");
    if (sizes[i].wrap) el.classList.add("pdf-wrap-math");
    if (sizes[i].scale > 0 && sizes[i].scale < 1) el.style.zoom = String(sizes[i].scale);
  });
}

// Split only an outer aligned/gathered environment with independent rows.
// Render both fragments with KaTeX before committing, so braces or commands
// shared between rows can never turn a valid formula into a partial one.
function splitDerivation(block: Element, room: number) {
  const source = block.querySelector("annotation")?.textContent?.trim();
  const match = source?.match(/^\\begin\{(aligned|gathered)\}([\s\S]*)\\end\{\1\}$/);
  if (!match || /\\(?:begin|end|tag|def|newcommand|gdef)\b|\\\\\s*\[|%/.test(match[2])) return false;
  const rows = match[2].split("\\\\");
  if (rows.length < 4 || !rows.at(-1)?.trim()) return false;
  const fragment = (lines: string[]) => renderFormula(
    "\\begin{" + match[1] + "}" + lines.join("\\\\") + "\\end{" + match[1] + "}", true);
  const prefix = block.cloneNode(false) as HTMLElement;
  prefix.removeAttribute("id");
  prefix.classList.add("pdf-continued");
  block.before(prefix);
  try {
    let lo = 2, hi = rows.length - 2, count = 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      prefix.innerHTML = fragment(rows.slice(0, mid));
      if (prefix.getBoundingClientRect().height <= room - 2) {
        count = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (count) {
      prefix.innerHTML = fragment(rows.slice(0, count));
      const tail = fragment(rows.slice(count));
      if(block.id) {prefix.id=block.id;block.removeAttribute("id");}
      fitMath(prefix);
      block.querySelector(".katex-display")!.outerHTML = tail;
      fitMath(block);
      return true;
    }
  } catch {
    // Keep the complete original when a row depends on the preceding one.
  }
  prefix.remove();
  return false;
}

// Fit a near miss to the remaining space. Otherwise keep a single equation
// together and allow long derivations to continue at a real row boundary.
export function fitEquation(block: Element, room: number, height: number) {
  const display = block.querySelector<HTMLElement>(".katex-display");
  if (!display) return;
  const size = display.getBoundingClientRect().height;
  const extra = block.getBoundingClientRect().height - size + 2;
  const scale = (room - extra) / size;
  if (scale >= minScale) {
    display.style.zoom = String((parseFloat(display.style.zoom) || 1) * scale);
  } else if (room > 65 && splitDerivation(block, room)) {
    return block.previousElementSibling;
  }
  if (block.getBoundingClientRect().height > height - 2) {
    const full = height - extra;
    if (splitDerivation(block, height)) return block.previousElementSibling;
    display.style.zoom = String((parseFloat(display.style.zoom) || 1) * full / display.getBoundingClientRect().height);
  }
}
