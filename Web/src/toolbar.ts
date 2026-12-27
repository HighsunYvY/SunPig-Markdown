export function floatingToolbar(className: string) {
  const bar = document.createElement("div");
  bar.className = className + " sp-glass";
  bar.setAttribute("role", "toolbar");
  bar.hidden = true;
  bar.onmousedown = event => event.preventDefault();
  return bar;
}

export function divider() {
  const separator = document.createElement("i");
  separator.className = "sp-divider";
  return separator;
}

export function toolButton(label: string, path?: string, size = 17, stroke = 1.6) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "sp-tool";
  button.title = label;
  button.setAttribute("aria-label", label);
  if (path) {
    button.innerHTML = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-linecap="round" ' +
      'stroke-linejoin="round" aria-hidden="true"><path/></svg>';
    const svg = button.querySelector("svg")!;
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("stroke-width", String(stroke));
    svg.querySelector("path")!.setAttribute("d", path);
  }
  return button;
}

export const copyIcons = {
  copy: "M9 7h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2ZM4 13a2 2 0 0 1-1-2V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 1",
  done: "M3 10l5 5L17 5",
  error: "M10 4v7m0 4v.2"
};

// WebKit may not expose navigator.clipboard on the local URL scheme. Supply
// text during this gesture only, leaving the selection and CodeMirror intact.
export async function copyText(text: string) {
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
