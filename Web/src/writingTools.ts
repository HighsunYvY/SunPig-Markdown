import { autocompletion, startCompletion, type Completion, type CompletionContext } from "@codemirror/autocomplete";
import {
  foldService,
  foldGutter,
  foldKeymap,
  foldCode,
  unfoldCode,
  codeFolding,
  foldedRanges,
} from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { languages, layoutBlocks } from "./render";
import { blockInsertionPoint, writeSelection } from "./format";
import { editBlock } from "./blockEdit";

import { compute } from "./layoutBridge";
import { StateEffect } from "@codemirror/state";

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
  const match = await compute<{kind:string;count:number;folder?:string} | null>("completion",{before,explicit:context.explicit});
  if (context.aborted || !match) return null;
  const from = context.pos - match.count;
  const {kind}=match;
  let labels:string[]|undefined, headings:{id?:string;title:string}[]|undefined;
  if (kind==="code") labels=languages;
  else if (kind==="image") {
    try {
      const files=await local({action:"listImages",folder:match.folder});
      if (!Array.isArray(files)) return null;
      labels=files;
    } catch { return null; }
  } else {
    const plan = await layoutBlocks(context.state.doc.toString());
    headings = plan.headings.map(({id, title}) => ({id, title}));
  }
  if (context.aborted) return null;
  const options=await compute<Completion[]>("suggestions",{kind,labels,headings});
  return context.aborted ? null : {from,options};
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

const folds = new WeakMap<EditorState["doc"], Map<number, number>>();
const foldReady = StateEffect.define<null>();
export function installFolds(view:EditorView, headings:{line:number;end:number}[]) {
  if (folds.has(view.state.doc)) return;
  folds.set(view.state.doc, new Map(headings.map(h=>[h.line,h.end])));
  view.dispatch({effects:foldReady.of(null)});
}
export const folding = [
  foldService.of((state, from, to) => {
    const doc = state.doc, n = doc.lineAt(from).number, end = folds.get(doc)?.get(n);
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
  foldGutter({foldingChanged: update => update.transactions.some(t=>t.effects.some(e=>e.is(foldReady)))}),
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
  const {main}=view.state.selection;
  if (main.empty && view.dom.classList.contains("sp-live") && ["fenced","formula","displayFormula"].includes(name)) {
    const at=name==="formula"?main.from:blockInsertionPoint(view.state,main.from);
    return editBlock(view,at,"",name==="formula"?"InlineMath":name==="fenced"?"FencedCode":"DisplayMath");
  }
  return writeSelection(view,name);
}
