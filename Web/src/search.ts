import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers, type Panel, type ViewUpdate } from "@codemirror/view";
import {
  closeSearchPanel, getSearchQuery, openSearchPanel, replaceAll, replaceNext,
  search, searchKeymap, SearchQuery, setSearchQuery
} from "@codemirror/search";
import "./search.css";

const panels = new WeakMap<EditorView, FindPanel>();

function field(label: string) {
  const input = document.createElement("input");
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  input.autocomplete = "off";
  input.setAttribute("autocorrect", "off");
  input.autocapitalize = "off";
  input.spellcheck = false;
  return input;
}

function button(label: string, symbol: string, run: () => void, style = "sp-tool") {
  const b = document.createElement("button");
  b.type = "button";
  b.className = style;
  b.title = label;
  b.setAttribute("aria-label", label);
  if (symbol.startsWith("M")) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 16 16");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", symbol);
    svg.append(path);
    b.append(svg);
  } else b.textContent = symbol;
  b.onmousedown = event => event.preventDefault();
  b.onclick = run;
  return b;
}

class FindPanel implements Panel {
  readonly top = true;
  readonly dom = document.createElement("div");
  readonly find = field("查找");
  private replacement = field("替换为");
  private row = document.createElement("div");
  private count = document.createElement("output");
  private expand = button("展开替换", "M6 3.5 10.5 8 6 12.5", () => this.open(this.row.hidden));
  private sensitive = button("区分大小写", "Aa", () => this.toggle(this.sensitive));
  private regex = button("正则表达式", ".*", () => this.toggle(this.regex));
  private prev = button("上一个 ⇧⌘G", "M3 10 8 5 13 10", () => this.move(-1));
  private next = button("下一个 ⌘G", "M3 6 8 11 13 6", () => this.move(1));
  private single = button("替换当前匹配项 ↩", "替换", () => this.replace(false), "sp-action");
  private all = button("替换全文中的所有匹配项 ⌘↩", "全部替换", () => this.replace(true), "sp-action primary");
  private matches: {from: number; to: number}[] = [];
  private index = 0;
  private selected = false;

  constructor(private view: EditorView) {
    panels.set(view, this);
    this.dom.className = "sp-search sp-glass";
    this.dom.setAttribute("role", "search");
    this.dom.setAttribute("aria-label", "在 Markdown 全文中查找和替换");
    this.find.setAttribute("main-field", "true");
    this.count.setAttribute("aria-live", "polite");
    this.row.className = "sp-search-replace";
    this.row.hidden = true;
    this.row.append(this.replacement, this.single, this.all);
    this.dom.append(this.expand, this.find, this.sensitive, this.regex, this.count, this.prev, this.next,
      button("关闭查找 Esc", "M4 4 12 12M12 4 4 12", () => closeSearchPanel(view)), this.row);
    this.dom.oninput = event => {
      if (!(event as InputEvent).isComposing) this.commit(event.target === this.find);
    };
    this.dom.addEventListener("compositionend", event => this.commit(event.target === this.find));
    this.dom.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (runScopeHandlers(view, event, "search-panel")) event.preventDefault();
      else if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
        event.preventDefault();
        if (event.target === this.find) this.move(event.shiftKey ? -1 : 1);
        else this.replace(event.metaKey);
      } else if (event.key === "Tab" && !this.row.hidden) {
        if (event.target === this.find && !event.shiftKey) this.replacement.focus();
        else if (event.target === this.replacement && event.shiftKey) this.find.focus();
        else return;
        event.preventDefault();
      }
    };
    this.refresh(getSearchQuery(view.state));
  }

  mount() { this.find.select(); }
  destroy() { panels.delete(this.view); }

  open(replace: boolean) {
    this.row.hidden = !replace;
    this.expand.setAttribute("aria-expanded", String(replace));
    this.expand.title = replace ? "收起替换" : "展开替换";
    this.expand.setAttribute("aria-label", this.expand.title);
    const input = replace && getSearchQuery(this.view.state).valid ? this.replacement : this.find;
    input.focus({preventScroll: true});
    input.select();
    this.view.requestMeasure();
  }

  private toggle(b: HTMLButtonElement) {
    b.setAttribute("aria-pressed", String(b.getAttribute("aria-pressed") !== "true"));
    this.commit(true);
  }

  private commit(reveal: boolean) {
    const regexp = this.regex.getAttribute("aria-pressed") === "true";
    const query = new SearchQuery({
      search: this.find.value, replace: this.replacement.value, regexp, literal: !regexp,
      caseSensitive: this.sensitive.getAttribute("aria-pressed") === "true"
    });
    if (query.eq(getSearchQuery(this.view.state))) return;
    this.view.dispatch({effects: setSearchQuery.of(query)});
    if (reveal) this.move(0);
  }

  update(update: ViewUpdate) {
    const query = getSearchQuery(update.state), old = getSearchQuery(update.startState);
    if (update.docChanged || query.search !== old.search || query.regexp !== old.regexp ||
        query.caseSensitive !== old.caseSensitive) this.refresh(query);
    else if (update.selectionSet) this.position();
    if (query.replace !== old.replace && this.replacement.value !== query.replace)
      this.replacement.value = query.replace;
  }

  private refresh(query: SearchQuery) {
    if (this.find.value !== query.search) this.find.value = query.search;
    if (this.replacement.value !== query.replace) this.replacement.value = query.replace;
    this.sensitive.setAttribute("aria-pressed", String(query.caseSensitive));
    this.regex.setAttribute("aria-pressed", String(query.regexp));
    this.find.setAttribute("aria-invalid", String(!!query.search && !query.valid));
    this.matches = [];
    if (query.valid) {
      const cursor = query.getCursor(this.view.state);
      for (let item = cursor.next(); !item.done; item = cursor.next()) {
        // Retain offsets only, never a regular expression's captured text.
        const {from, to} = item.value;
        this.matches.push({from, to});
      }
    }
    this.prev.disabled = this.next.disabled = !this.matches.length;
    this.all.disabled = !this.matches.length || this.view.state.readOnly;
    this.position();
  }

  private position() {
    const {from, to} = this.view.state.selection.main;
    const total = this.matches.length;
    let lo = 0, hi = total;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.matches[mid].from < from) lo = mid + 1;
      else hi = mid;
    }
    this.index = lo;
    this.selected = this.matches[lo]?.from === from && this.matches[lo].to === to;
    this.single.disabled = !this.selected || this.view.state.readOnly;
    this.count.textContent = !this.find.value ? "" : this.find.getAttribute("aria-invalid") === "true"
      ? "正则无效" : !total ? "无结果" : this.selected ? (lo + 1) + " / " + total : total + " 项";
  }

  move(direction: -1 | 0 | 1) {
    const total = this.matches.length;
    if (!total) return;
    const offset = direction > 0 && !this.selected ? 0 : direction;
    const {from, to} = this.matches[(this.index + offset + total) % total];
    const range = EditorSelection.range(from, to);
    this.view.dispatch({
      selection: range, effects: EditorView.scrollIntoView(range, {y: "center"}), userEvent: "select.search"
    });
  }

  private replace(all: boolean) {
    if (all && !this.all.disabled) replaceAll(this.view);
    else if (!all && !this.single.disabled) replaceNext(this.view);
  }
}

function present(view: EditorView, replace: boolean, direction: -1 | 0 | 1) {
  const previous = getSearchQuery(view.state);
  const sel = view.state.selection.main;
  // Find Again resumes the saved query, even if the selection has since changed.
  const prefill = direction ? !previous.search : !panels.has(view) || view.hasFocus;
  const selected = prefill && sel.to - sel.from <= 4096 ? view.state.sliceDoc(sel.from, sel.to) : "";
  if (!panels.has(view)) openSearchPanel(view);
  // Keep literal Markdown backslashes intact. Encode a multiline selection
  // as an escaped pattern so the single-line field can display every character.
  const multiline = selected.includes("\n");
  const query = selected ? new SearchQuery({
    search: multiline ? selected.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&").replace(/\n/g, "\\n") : selected,
    replace: previous.replace, caseSensitive: previous.caseSensitive, regexp: multiline, literal: !multiline
  }) : previous;
  if (!query.eq(getSearchQuery(view.state))) view.dispatch({effects: setSearchQuery.of(query)});
  const panel = panels.get(view)!;
  panel.open(replace);
  if (query.valid) panel.move(direction);
}

export function showSearch(view: EditorView, replace: boolean): void {
  present(view, replace, 0);
}

export function stepSearch(view: EditorView, backward: boolean): void {
  const panel = panels.get(view), direction = backward ? -1 : 1;
  if (!panel) present(view, false, direction);
  else if (getSearchQuery(view.state).valid) panel.move(direction);
  else panel.find.focus();
}

export const documentSearch: Extension = [
  search({
    top: true, literal: true, createPanel: view => new FindPanel(view),
    scrollToMatch: range => EditorView.scrollIntoView(range, {y: "center"})
  }),
  keymap.of([
    {key: "Mod-f", run: view => { showSearch(view, false); return true; }, scope: "editor search-panel"},
    {key: "Mod-Alt-f", run: view => { showSearch(view, true); return true; }, scope: "editor search-panel"},
    ...["F3", "Mod-g"].map(key => ({
      key, run: (view: EditorView) => { stepSearch(view, false); return true; },
      shift: (view: EditorView) => { stepSearch(view, true); return true; }, scope: "editor search-panel"
    })),
    ...searchKeymap
  ])
];
