import { autocompletion, startCompletion, type CompletionContext } from "@codemirror/autocomplete";
import {
  foldService,
  foldGutter,
  foldKeymap,
  foldCode,
  unfoldCode,
  codeFolding,
  foldedRanges,
} from "@codemirror/language";
import { isolateHistory } from "@codemirror/commands";
import type { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { extractHeadings, languages } from "./render";
import { blockInsertionPoint } from "./format";

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, "")
    .trim()
    .replace(/\s+/g, "-");
type Local = { postMessage(data: Record<string, unknown>): Promise<unknown> };
export function local(data: Record<string, unknown>) {
  const handler = (window as typeof window & { webkit?: { messageHandlers?: { localFiles?: Local } } }).webkit
    ?.messageHandlers?.localFiles;
  if (!handler) return Promise.reject(Error("本地文件服务不可用"));
  return handler.postMessage(data);
}

async function complete(context: CompletionContext) {
  const line = context.state.doc.lineAt(context.pos);
  const before = line.text.slice(0, context.pos - line.from);
  const code = /^\s*(?:\x60{3,}|~{3,})\s*([\w -]*)$/.exec(before);
  if (code)
    return {
      from: context.pos - code[1].length,
      options: [
        ...languages,
        "mermaid",
        "chart line",
        "chart column",
        "chart bar",
        "chart scatter",
        "chart table",
        "chart heatmap",
        "chart area",
        "chart interval",
        "chart pie",
        "chart donut",
        "chart box",
        "chart timeline",
        "chart confusion",
        "chart histogram",
        "chart paired",
      ].map(label => ({ label, type: "type" })),
    };
  const image = /!\[[^\]]*\]\(([^()\n]*)$/.exec(before);
  if (image) {
    const path = image[1];
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    if (!context.explicit && !path.endsWith("/") && path.length < 1) return null;
    try {
      const files = (await local({ action: "listImages", folder: decodeURIComponent(folder) })) as string[];
      if (context.aborted || !Array.isArray(files)) return null;
      return {
        from: context.pos - path.length + folder.length,
        options: files.map(label => ({
          label,
          type: label.endsWith("/") ? "namespace" : "text",
          apply: encodeURI(label)
            .replaceAll("#", "%23")
            .replaceAll("?", "%3F")
            .replaceAll("(", "%28")
            .replaceAll(")", "%29"),
        })),
      };
    } catch {
      return null;
    }
  }
  const match = /\]\(#([^)\s]*)$/.exec(before);
  if (!match && !context.explicit) return null;
  const text = context.state.doc.toString();
  const seen = new Set<string>();
  return {
    from: context.pos - (match?.[1]?.length ?? 0),
    options: extractHeadings(text).map(h => {
      const base = h.id ?? slug(h.title);
      let id = base,
        n = 1;
      while (seen.has(id)) id = base + "-" + n++;
      seen.add(id);
      return {
        label: id,
        detail: h.title,
        type: "reference",
        apply: match ? id : "[" + h.title.replace(/[\\[\]]/g, "\\$&") + "](#" + id + ")",
      };
    }),
  };
}

export const completions = autocompletion({
  override: [
    ctx => {
      if (
        ctx.view?.compositionStarted ||
        (!ctx.explicit && !ctx.matchBefore(/(?:\]\(#|!\[[^\]]*\]\(|\x60{3}|~{3})[^\n)]{0,90}$/))
      )
        return null;
      return complete(ctx);
    },
  ],
  activateOnTypingDelay: 220,
  maxRenderedOptions: 12,
});

// Fold metadata is computed only in source mode. The section map lives as
// long as the CodeMirror document. A keystroke never scans once per gutter.
const folds = new WeakMap<EditorState["doc"], Map<number, number>>();
export const folding = [
  foldService.of((state, from, to) => {
    const doc = state.doc;
    const line = doc.lineAt(from);
    if (
      !/^ {0,3}#{1,6}(?:\s|$)/.test(line.text) &&
      !(line.number < doc.lines && /^ {0,3}(?:=+|-+)\s*$/.test(doc.line(line.number + 1).text))
    )
      return null;
    let ends = folds.get(doc);
    if (!ends) {
      ends = new Map();
      const stack: { line: number; level: number }[] = [];
      for (const h of extractHeadings(doc.toString())) {
        while (stack.length && stack.at(-1)!.level >= h.level) ends.set(stack.pop()!.line, h.line - 1);
        stack.push(h);
      }
      for (const h of stack) ends.set(h.line, doc.lines);
      folds.set(doc, ends);
    }
    const n = doc.lineAt(from).number,
      end = ends.get(n);
    return end && end > n ? { from: to, to: doc.line(end).to } : null;
  }),
  codeFolding({
    preparePlaceholder(state, range) {
      return state.doc.lineAt(range.to).number - state.doc.lineAt(range.from).number;
    },
    placeholderDOM(_view, click, n) {
      const span = document.createElement("button");
      span.className = "cm-foldPlaceholder";
      span.type = "button";
      span.textContent = "… " + n + " 行";
      span.onclick = click;
      return span;
    },
  }),
  foldGutter(),
  keymap.of(foldKeymap),
];

export function writingCommand(view: EditorView, name: string) {
  if (view.compositionStarted || view.state.readOnly) return;
  if (name === "complete") {
    startCompletion(view);
    return;
  }
  if (name === "fold") {
    const l = view.state.doc.lineAt(view.state.selection.main.head);
    let folded = false;
    foldedRanges(view.state).between(l.from, l.to, () => {
      folded = true;
    });
    if (folded) unfoldCode(view);
    else foldCode(view);
    return;
  }
  const {
    doc,
    selection: { main },
  } = view.state;
  let { from, to } = main;
  let insert = "",
    cursor = 0;
  const selected = doc.sliceString(from, to);
  if (name === "footnote") {
    const ids = new Set([...doc.toString().matchAll(/\[\^(\d+)\]/g)].map(m => Number(m[1])));
    let id = 1;
    while (ids.has(id)) id++;
    const ref = "[^" + id + "]",
      note = "\n\n" + ref + ": ";
    // A selection becomes the note. Keep both changes in one undo group.
    const changes =
      from === doc.length
        ? [{ from, to, insert: ref + note + selected }]
        : [
            { from, to, insert: ref },
            { from: doc.length, insert: note + selected },
          ];
    view.dispatch({
      changes,
      selection: { anchor: doc.length + ref.length + note.length },
      annotations: isolateHistory.of("full"),
      scrollIntoView: true,
      userEvent: "input.format",
    });
    return;
  }
  if (name === "fenced" || name === "mermaid") {
    if (main.empty) from = to = blockInsertionPoint(view.state, from);
    let size = 3;
    for (const m of selected.matchAll(/^[ \t]*(\x60{3,})/gm)) size = Math.max(size, m[1].length + 1);
    const fence = "\x60".repeat(size);
    const prefix = from === doc.lineAt(from).from ? "" : "\n";
    const lang = name === "mermaid" ? "mermaid" : "";
    const body = selected || (lang ? "flowchart LR\n  A[输入] --> B[处理] --> C[结果]" : "");
    insert = prefix + fence + lang + "\n" + body + (body.endsWith("\n") ? "" : "\n") + fence + "\n";
    cursor = prefix.length + fence.length + (lang ? lang.length + 1 : 0);
  } else return;
  view.dispatch({
    changes: { from, to, insert },
    selection: { anchor: from + cursor },
    scrollIntoView: true,
    userEvent: "input.format",
    annotations: isolateHistory.of("full"),
  });
}
