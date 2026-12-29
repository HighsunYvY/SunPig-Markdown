import type { Heading, plainStats } from "../render";
import { preceding } from "../preview";
import { symbol } from "./symbols";
import "./panes.css";

type Entry = { path: string; name: string; directory: boolean };
type Counts = Awaited<ReturnType<typeof plainStats>>;
type Tab = "files" | "outline";
type Actions = {
  chooseFolder(): Promise<string | null>;
  listFolder(path: string): Promise<Entry[]>;
  openFile(path: string, separate: boolean): Promise<unknown>;
  jump(line: number): void;
  zoom(factor: number, point: number[]): void;
  changed(): void;
  error(message: string): void;
};

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = "") {
  const e = document.createElement(tag);
  e.className = className;
  if (text) e.textContent = text;
  return e;
}

function button(label: string, action: () => void, glyph?: string) {
  const b = element("button", "win-pane-btn");
  b.type = "button";
  b.onclick = action;
  if (glyph) {
    b.title = label;
    b.ariaLabel = label;
    b.append(symbol(glyph));
  } else b.textContent = label;
  return b;
}

function fitSidebar(container: HTMLElement) {
  const grip = element("div", "win-side-grip");
  const frame = container.parentElement!;
  const workspace = document.getElementById("workspace")!;
  grip.tabIndex = 0;
  grip.role = "separator";
  grip.ariaOrientation = "vertical";
  grip.ariaLabel = grip.title = "调整侧栏宽度，双击还原";
  const key = "workspace.sidebarWidth";
  const standard = 236;
  let preferred = Number(localStorage.getItem(key)) || standard;
  function size(width = preferred, save = false) {
    const inspector = parseFloat(getComputedStyle(workspace).marginRight);
    const max = Math.max(200, Math.floor(frame.clientWidth - inspector - 518));
    const actual = Math.round(Math.min(max, Math.max(200, width)));
    container.style.width = actual + 8 + "px";
    grip.ariaValueMin = "200";
    grip.ariaValueMax = String(max);
    grip.ariaValueNow = String(actual);
    if (save) localStorage.setItem(key, String(preferred = actual));
  }
  let offset = 0;
  grip.onpointerdown = e => {
    if (e.button || !e.isPrimary) return;
    offset = e.clientX - Number(grip.ariaValueNow);
    grip.setPointerCapture(e.pointerId);
  };
  grip.onpointermove = e => {
    if (grip.hasPointerCapture(e.pointerId)) size(e.clientX - offset);
  };
  grip.onlostpointercapture = () => size(Number(grip.ariaValueNow), true);
  grip.ondblclick = () => size(standard, true);
  grip.onkeydown = e => {
    if (!["ArrowLeft", "ArrowRight", "Enter"].includes(e.key)) return;
    e.preventDefault();
    size(e.key === "Enter" ? standard : Number(grip.ariaValueNow) + (e.key === "ArrowRight" ? 10 : -10), true);
  };
  container.append(grip);
  new ResizeObserver(() => size()).observe(frame);
  new MutationObserver(() => size()).observe(document.documentElement, { attributeFilter: ["class"] });
  size();
}

// Folder entries have project-relative paths. The document path is absolute.
const pathKey = (path: string) => path.replaceAll("/", "\\").replace(/\\$/, "").toLowerCase();
const leaf = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

class FileTree {
  readonly panel = element("section", "win-files");
  private tree = element("div", "win-file-list");
  private expanded = new Set<string>();
  private root = "";
  private file = "";
  private refresh = true;

  constructor(private actions: Actions, private choose: () => void) {
    this.panel.ariaLabel = "文件";
    this.panel.onkeydown = e => {
      if (!(e.target instanceof HTMLButtonElement) || !this.tree.contains(e.target)) return;
      const row = e.target;
      const rows = [...this.tree.querySelectorAll("button")].filter(b => !b.closest("[hidden]"));
      const i = rows.indexOf(row);
      let target: HTMLButtonElement | null | undefined;
      switch (e.key) {
        case "ArrowDown": target = rows[i + 1]; break;
        case "ArrowUp": target = rows[i - 1]; break;
        case "Home": target = rows[0]; break;
        case "End": target = rows.at(-1); break;
        case "ArrowRight":
          if (row.ariaExpanded === "false") row.click();
          else if (row.ariaExpanded === "true") target = row.nextElementSibling?.querySelector("button");
          break;
        case "ArrowLeft":
          if (row.ariaExpanded === "true") row.click();
          else if (row.parentElement !== this.tree) target = row.parentElement?.previousElementSibling as HTMLButtonElement;
          break;
        default: return;
      }
      e.preventDefault();
      target?.focus();
    };
  }

  setRoot(path: string) {
    if (pathKey(path) !== pathKey(this.root)) this.expanded.clear();
    this.root = path;
    this.refresh = true;
  }

  setPath(path: string | null) {
    this.file = path ?? "";
    this.tree.remove();
    this.refresh = true;
  }

  show() {
    if (!this.refresh) return;
    this.refresh = false;
    // list_project fixes the default project to this parent on its first read.
    // Keep it when opening descendants or creating another untitled document.
    if (!this.root && this.file) this.root = this.file.replace(/[^\\/]*$/, "");
    if (!this.root) {
      const empty = element("div", "win-files-empty");
      empty.append(symbol("folder"), button("打开文件夹…", this.choose));
      this.panel.replaceChildren(empty);
      return;
    }
    const head = element("div", "win-pane-row win-file-header");
    const change = button("打开其他文件夹", this.choose, "folder");
    change.title = this.root;
    change.ariaLabel = "打开其他文件夹，" + this.root;
    change.append(element("span", "", leaf(this.root)));
    head.append(change, button("刷新文件夹", () => { this.refresh = true; this.show(); }, "refresh"));
    // A fresh tree detaches any outstanding directory reads from the visible view.
    this.tree = element("div", "win-file-list");
    this.panel.replaceChildren(head, this.tree);
    void this.load("", this.tree);
  }

  private async load(path: string, list: HTMLElement) {
    const status = element("div", "win-pane-note", "正在读取…");
    list.append(status);
    let items: Entry[];
    try {
      items = await this.actions.listFolder(path);
    } catch {
      status.textContent = "无法读取文件夹";
      return;
    }
    if (!list.isConnected) return;
    if (!items.length) { status.textContent = "没有 Markdown 文稿"; return; }
    status.remove();
    const sort = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
    items.sort((a, b) => Number(b.directory) - Number(a.directory) || sort.compare(a.name, b.name));
    const file = pathKey(this.file), root = pathKey(this.root);
    for (const item of items) {
      const row = element("button", "win-pane-btn win-file-row");
      const key = root + "\\" + pathKey(item.path);
      row.type = "button";
      row.title = item.path;
      list.append(row);
      if (item.directory) {
        const children = element("div", "win-file-children");
        list.append(children);
        row.append(symbol("next"), symbol("folder"));
        const expand = (open: boolean) => {
          row.ariaExpanded = String(open);
          children.hidden = !open;
          if (open) {
            this.expanded.add(key);
            if (!children.childElementCount) void this.load(item.path, children);
          } else this.expanded.delete(key);
        };
        row.onclick = () => expand(children.hidden);
        expand(this.expanded.has(key) || file.startsWith(key + "\\"));
      } else {
        row.append(symbol("doc"));
        if (key === file) row.ariaCurrent = "page";
        else {
          row.title += "\nCtrl+单击在新窗口打开。当前文稿有未保存的修改时会自动另开窗口。";
          row.onclick = event => {
            if (event.detail > 1) return;
            void this.actions.openFile(item.path, event.ctrlKey).catch(e => this.actions.error(String(e)));
          };
        }
      }
      row.append(element("span", "", item.name));
    }
    list.querySelector<HTMLElement>(':scope > [aria-current="page"]')?.scrollIntoView({ block: "nearest" });
  }
}

type Section = Heading & { parent: string; bookmark: string; issue: string };
const scopes = ["全部标题", "主要章节", "书签", "检查"];
const pitch = 10;

// The ancestry and occurrence identify repeated titles even as line numbers shift.
function sections(entries: Heading[]): Section[] {
  const parents: Heading[] = [];
  const counts = new Map<string, number>();
  return entries.map(h => {
    while (parents.length && parents.at(-1)!.level >= h.level) parents.pop();
    const titles = parents.map(p => p.title);
    const key = JSON.stringify([...titles, h.title]);
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    const skipped = h.level > (parents.at(-1)?.level ?? 0) + 1;
    const issue = !h.title.trim() ? "标题为空" : skipped ? "跳至 " + h.level + " 级标题" : "";
    parents.push(h);
    return { ...h, parent: titles.join("  ›  "), bookmark: key + occurrence, issue };
  });
}

// Keep all higher ranks, then sample the next rank at regular intervals.
function railSections(all: Section[], capacity: number) {
  if (all.length <= capacity) return all;
  const selected = new Set<Section>();
  for (let level = 1; level <= 6 && selected.size < capacity; level++) {
    const tier = all.filter(h => h.level === level);
    const n = Math.min(tier.length, capacity - selected.size);
    for (let i = 0; i < n; i++) selected.add(tier[Math.floor(i * (tier.length - 1) / Math.max(1, n - 1))]);
  }
  return all.filter(h => selected.has(h));
}

class Chapters {
  readonly panel = element("section", "win-chapters");
  readonly rail = button("章节索引", () => this.open());
  readonly card = element("div", "win-pane-float win-chapter-card");
  readonly search = element("input");
  private filter = button("筛选标题", () => this.toggleFilter(), "filter");
  private choices = element("div", "win-pane-select");
  private list = element("div", "win-heading-list");
  private announcement = element("span", "win-pane-announcement");
  private entries: Section[] = [];
  private ticks: Section[] = [];
  private rows: Section[] = [];
  private saved = new Set<string>();
  private line = 1;
  private selected = -1;
  private scope = 0;
  private hover = -1;
  private activeTick = -1;
  private delay = 0;
  private capacity = 0;

  constructor(private open: () => void, private jump: (line: number) => void) {
    this.panel.ariaLabel = "章节索引";
    this.list.id = "win-heading-results";
    this.panel.hidden = this.rail.hidden = this.card.hidden = true;
    const row = element("div", "win-pane-row win-heading-search");
    const field = element("label");
    this.search.type = "search";
    this.search.ariaLabel = this.search.placeholder = "搜索标题";
    this.search.setAttribute("aria-controls", this.list.id);
    this.search.spellcheck = false;
    this.search.onfocus = () => this.announce();
    this.search.oninput = () => this.results();
    this.search.onkeydown = e => {
      if (e.isComposing) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        this.select(this.selected + (e.key === "ArrowDown" ? 1 : -1));
      } else if (e.key === "Enter" && this.rows[this.selected]) {
        e.preventDefault();
        this.jump(this.rows[this.selected].line);
      }
    };
    field.append(symbol("search"), this.search);
    row.append(field, this.filter);
    this.choices.role = "group";
    this.choices.ariaLabel = "筛选标题";
    this.choices.id = "win-heading-scopes";
    this.filter.setAttribute("aria-controls", this.choices.id);
    this.choices.onkeydown = e => {
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      const options = [...this.choices.querySelectorAll("button")];
      const delta = e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : 1;
      const current = options.indexOf(e.target as HTMLButtonElement);
      options[(current + delta + options.length) % options.length].focus();
    };
    scopes.forEach((name, i) => this.choices.append(button(name, () => {
      this.scope = i;
      this.toggleFilter(false);
      this.results();
      this.search.focus();
    })));
    this.panel.onpointerdown = e => {
      const target = e.target as Node;
      if (!this.filter.contains(target) && !this.choices.contains(target)) this.toggleFilter(false);
    };
    this.announcement.role = "status";
    this.panel.append(row, this.choices, this.list, this.announcement);
    this.rail.classList.add("win-wave");
    this.rail.tabIndex = 0;
    this.rail.onpointermove = e => this.preview(e);
    this.rail.onpointerenter = e => this.preview(e);
    this.rail.onclick = e => {
      if (!e.detail || !this.ticks.length) return this.open();
      this.jump(this.ticks[Math.round(this.location(e))].line);
    };
    this.rail.oncontextmenu = e => { e.preventDefault(); this.open(); };
    this.card.onpointerenter = () => clearTimeout(this.delay);
    this.rail.onpointerleave = this.card.onpointerleave = () => {
      this.delay = window.setTimeout(() => this.hideCard(), 110);
    };
    document.body.append(this.rail, this.card);
    window.addEventListener("resize", () => this.layoutRail());
  }

  reset() {
    this.saved.clear();
    this.rows = [];
    this.list.replaceChildren();
    this.card.replaceChildren();
    this.search.value = "";
    this.scope = 0;
    this.line = 1;
    this.index([]);
  }

  index(data: Heading[]) {
    this.entries = sections(data);
    this.layoutRail(true);
    this.results();
  }

  place(host: HTMLElement, visible: boolean, disabled: boolean) {
    const floating = host === document.body;
    const moved = this.panel.parentElement !== host;
    const appeared = visible && this.panel.hidden;
    if (moved) host.append(this.panel);
    this.panel.hidden = !visible;
    this.panel.inert = disabled;
    this.panel.classList.toggle("win-pane-float", floating);
    this.filter.hidden = floating;
    this.toggleFilter(false);
    this.rail.disabled = disabled;
    this.rail.hidden = disabled || !floating || !this.ticks.length;
    this.hideCard();
    if ((moved || appeared) && visible) this.results();
  }

  get floating() { return this.panel.parentElement === document.body && !this.panel.hidden; }

  toggleFilter(open = this.choices.hidden) {
    this.choices.hidden = !open && !this.floating;
    this.filter.ariaExpanded = String(open);
    if (open) (this.choices.children[this.scope] as HTMLButtonElement).focus();
  }

  closeFilter() {
    if (this.filter.ariaExpanded !== "true") return false;
    this.toggleFilter(false);
    this.filter.focus({ preventScroll: true });
    return true;
  }

  position(line: number) {
    this.line = line;
    if (this.hover < 0) this.highlight();
    if (!this.panel.hidden && !(this.search.matches(":focus") && this.search.value))
      this.select(preceding(this.rows, h => h.line <= line));
  }

  private bookmark(h: Section) {
    const b = button("", () => {
      if (this.saved.has(h.bookmark)) this.saved.delete(h.bookmark);
      else this.saved.add(h.bookmark);
      update();
      if (this.scope === 2 && !this.panel.hidden) {
        this.results();
        this.search.focus();
      }
    }, "bookmark");
    const update = () => {
      const saved = this.saved.has(h.bookmark);
      b.title = saved ? "移除书签" : "添加书签";
      b.ariaLabel = b.title + "，" + (h.title || "未命名标题");
      b.ariaPressed = String(saved);
    };
    b.classList.add("win-bookmark");
    update();
    return b;
  }

  private results() {
    if (this.panel.hidden) return;
    const query = this.search.value.trim().toLocaleLowerCase();
    Array.from(this.choices.children).forEach((b, i) => b.ariaPressed = String(this.scope === i));
    this.filter.ariaPressed = String(this.scope !== 0);
    this.filter.ariaLabel = this.filter.title = "筛选标题 · " + scopes[this.scope];
    this.rows = this.entries.filter(h => {
      if (this.scope === 1 && h.level > 2) return false;
      if (this.scope === 2 && !this.saved.has(h.bookmark)) return false;
      if (this.scope === 3 && !h.issue) return false;
      return !query || h.title.toLocaleLowerCase().includes(query);
    });
    const fragment = document.createDocumentFragment();
    if (!this.rows.length) {
      const empty = !this.entries.length ? "文档中还没有标题"
        : this.scope === 2 && !query ? "本次打开期间还没有添加书签"
        : this.scope === 3 && !query ? "标题层级连续，没有空标题" : "没有匹配的标题";
      fragment.append(element("div", "win-pane-note", empty));
    }
    for (const h of this.rows) {
      const row = element("div", "win-pane-row win-heading-row");
      const title = button("", () => this.jump(h.line));
      title.title = h.title;
      title.style.paddingLeft = 7 + (h.level - 1) * 11 + "px";
      if (h.level <= 2) title.style.fontWeight = "600";
      if (this.scope === 3) title.append(element("span", "win-issue", "第 " + h.line + " 行 · " + h.issue));
      title.append(element("span", "win-chapter-name", h.title || "未命名标题"));
      row.append(title, this.bookmark(h));
      fragment.append(row);
    }
    this.selected = -1;
    this.list.replaceChildren(fragment);
    this.select(query ? 0 : preceding(this.rows, h => h.line <= this.line));
  }

  private select(index: number) {
    if (!this.rows.length) return this.announce();
    index = Math.max(0, Math.min(index, this.rows.length - 1));
    if (this.selected === index) return;
    this.list.children[this.selected]?.removeAttribute("aria-current");
    const active = this.list.children[this.selected = index];
    active.ariaCurrent = "location";
    active.scrollIntoView({ block: "nearest" });
    this.announce();
  }

  private announce() {
    if (!this.search.matches(":focus")) return;
    this.announcement.textContent = this.rows.length
      ? (this.selected + 1) + " / " + this.rows.length + "，" + (this.rows[this.selected]?.title || "未命名标题")
      : this.list.textContent;
  }

  private layoutRail(force = false) {
    // PDF measurement can give #workspace the full height of the document.
    const top = document.getElementById("workspace")!.getBoundingClientRect().top;
    const capacity = Math.max(1, Math.floor((innerHeight - top - 50) / pitch));
    if (!force && this.capacity === capacity) return;
    this.capacity = capacity;
    this.hideCard();
    this.ticks = railSections(this.entries, capacity);
    this.rail.hidden = this.rail.disabled || this.panel.parentElement !== document.body || !this.ticks.length;
    this.rail.replaceChildren(...this.ticks.map(() => element("span")));
    this.activeTick = -1;
    this.highlight();
  }

  private highlight(at = -1) {
    const current = preceding(this.ticks, h => h.line <= this.line);
    const active = at < 0 ? Math.max(0, current) : Math.round(at);
    if (at < 0 && active === this.activeTick) return;
    this.activeTick = at < 0 ? active : -1;
    this.rail.ariaLabel = "章节索引，" + (this.ticks[active]?.title || "未命名标题");
    this.ticks.forEach((h, i) => {
      const mark = this.rail.children[i] as HTMLElement;
      const d = at < 0 ? Infinity : Math.abs(at - i);
      const length = Math.max(6, 14 - 3 * h.level, d < 2 ? 26 - 6 * d : 22 - 4 * d);
      mark.style.transform = "scaleX(" + length / 26 + ")";
      mark.classList.toggle("win-wave-current", i === active);
    });
  }

  private location(e: MouseEvent) {
    const point = (e.clientY - this.rail.getBoundingClientRect().top) / pitch - 0.5;
    return Math.max(0, Math.min(point, this.ticks.length - 1));
  }

  hideCard() {
    clearTimeout(this.delay);
    if (this.hover < 0) return;
    this.card.hidden = true;
    this.hover = -1;
    this.highlight();
  }

  private preview(e: PointerEvent) {
    if (this.floating || !this.ticks.length || e.pointerType === "touch") return;
    clearTimeout(this.delay);
    const at = this.location(e);
    this.highlight(at);
    const i = Math.round(at);
    if (this.hover === i) return;
    const h = this.ticks[this.hover = i];
    const row = element("div", "win-pane-row");
    const title = button("", () => this.jump(h.line));
    if (h.parent) title.append(element("span", "win-parent", h.parent));
    title.append(element("span", "win-chapter-name", h.title || "未命名标题"));
    row.append(title, button("全部标题", this.open, "outline"), this.bookmark(h));
    this.card.replaceChildren(row);
    if (h.excerpt) this.card.append(button(h.excerpt, () => this.jump(h.line)));
    const center = this.rail.getBoundingClientRect().top + (i + 0.5) * pitch;
    this.card.hidden = false;
    const top = document.getElementById("workspace")!.getBoundingClientRect().top + 8;
    const height = this.card.offsetHeight;
    this.card.style.top = Math.max(top, Math.min(innerHeight - height - 8, center - height / 2)) + "px";
  }
}

const zoomLevels = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4];
const count = (s: Counts) => (s.han + s.words).toLocaleString();

function values(s: Counts | null) {
  if (!s) return Array<string>(5).fill("—");
  const minutes = Math.ceil(s.han / 400 + s.words / 200);
  return [count(s), s.han.toLocaleString(), s.words.toLocaleString(), s.characters.toLocaleString(),
    minutes ? "约 " + minutes.toLocaleString() + " 分钟" : "—"];
}

export class Panes {
  private side = document.getElementById("win-sidebar")!;
  private body = element("div", "win-side-body");
  private files: FileTree;
  private chapters: Chapters;
  private fileTab = button("文件", () => this.sidebar(true, "files"));
  private outlineTab = button("大纲", () => this.sidebar(true, "outline"));
  private tab: Tab = "outline";
  private mode = "live";
  private sourceLine = 1;
  private editing = false;
  private foot = element("div", "win-status");
  private counter = button("", () => this.stats());
  private sheet = element("section", "win-pane-float win-stats");
  private total: Counts | null = null;
  private selection: Counts | null = null;
  private zoomControl = element("div", "win-zoom");
  private smaller = button("缩小右栏预览 (Ctrl+−)", () => this.zoomBy(-1), "minus");
  private reset = button("100%", () => this.zoomBy(0));
  private larger = button("放大右栏预览 (Ctrl++)", () => this.zoomBy(1), "plus");
  private factor = 1;

  constructor(private actions: Actions) {
    this.files = new FileTree(actions, () => this.openFolder());
    this.chapters = new Chapters(() => this.outline(), line => {
      this.chapters.search.blur();
      this.closePanels();
      this.actions.jump(line);
    });
    this.side.hidden = true;
    this.side.ariaLabel = "导航";
    const header = element("div", "win-pane-row win-side-header");
    const tabs = element("div", "win-pane-select");
    tabs.role = "group";
    tabs.ariaLabel = "导航内容";
    tabs.onkeydown = event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (!["ArrowLeft","ArrowRight","Home","End"].includes(event.key)) return;
      event.preventDefault();
      const files = event.key === "Home" || (event.key !== "End" && this.tab !== "files");
      const next = files ? this.fileTab : this.outlineTab;
      next.click();
      next.focus({preventScroll:true});
    };
    tabs.append(this.fileTab, this.outlineTab);
    header.append(tabs, button("收起侧栏 (Ctrl+Shift+L)", () => this.sidebar(false), "sidebar"));
    this.body.append(header, this.files.panel);
    this.side.append(this.body);
    fitSidebar(this.side);

    this.sheet.hidden = this.counter.hidden = true;
    this.sheet.ariaLabel = "字数统计";
    this.counter.title = "字数统计 (Ctrl+Shift+I)";
    this.counter.ariaExpanded = "false";
    this.reset.title = "恢复右栏预览缩放 (Ctrl+0)";
    this.zoomControl.append(this.smaller, this.reset, this.larger);
    this.foot.append(this.counter, this.zoomControl);
    // Native selection in the reading pane must survive opening the counter.
    this.foot.onmousedown = this.sheet.onmousedown = e => e.preventDefault();
    document.body.append(this.foot, this.sheet);
    this.layout();
    document.addEventListener("pointerdown", e => {
      const target = e.target as Node;
      if (!this.chapters.panel.contains(target) &&
          !(target instanceof Element && target.closest('#win-titlebar [data-action="outline"]'))) {
        this.chapters.closeFilter();
        if (this.chapters.floating) this.chapters.place(document.body, false, this.editing);
      }
      if (!this.counter.contains(target) && !this.sheet.contains(target)) this.hideStats();
    }, true);
    document.getElementById("reader")!.addEventListener("wheel", e => {
      if (this.mode !== "split" || this.editing || !e.ctrlKey || !e.deltaY) return;
      e.preventDefault();
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const delta = e.deltaY * (e.deltaMode ? 16 : 1);
      this.scale(this.factor * Math.exp(-0.002 * delta), [e.clientX - box.left, e.clientY - box.top]);
    }, { passive: false });
  }

  get visible() { return !this.side.hidden; }
  get zoom() { return this.factor; }

  receive(kind: string, payload: unknown) {
    switch (kind) {
      case "index": this.chapters.index(payload as Heading[]); break;
      case "position":
        if (this.mode !== "pdf") this.sourceLine = Number(payload);
        this.chapters.position(Number(payload));
        break;
      case "stats": this.total = payload as Counts; this.showCounts(); break;
      case "selectionStats": this.selection = payload as Counts | null; this.showCounts(); break;
      case "blockEditing":
        this.editing = !!payload;
        this.closePanels();
        this.layout();
        break;
    }
  }

  setDocument(path: string | null, projectRoot?: string) {
    this.closePanels();
    this.chapters.reset();
    this.sourceLine = 1;
    this.total = this.selection = null;
    this.counter.hidden = true;
    this.setPath(path);
    if (projectRoot) {
      this.files.setRoot(projectRoot);
      this.sidebar(true, "files");
    }
  }

  setPath(path: string | null) {
    this.files.setPath(path);
    if (this.visible && this.tab === "files") this.files.show();
  }

  setMode(mode: string) {
    if (this.mode === "pdf" && mode !== "pdf") this.chapters.position(this.sourceLine);
    this.mode = mode;
    this.closePanels();
    this.layout();
  }

  sidebar(open = !this.visible, tab = this.tab) {
    this.closePanels();
    this.side.hidden = !open;
    this.tab = tab;
    document.body.classList.toggle("sp-sidebar", open);
    this.layout();
    this.actions.changed();
  }

  async openFolder() {
    if (this.files.panel.inert) return;
    this.files.panel.inert = true;
    try {
      const root = await this.actions.chooseFolder();
      if (!root) return;
      this.files.setRoot(root);
      this.sidebar(true, "files");
    } catch (error) {
      this.actions.error(String(error));
    } finally {
      this.files.panel.inert = false;
    }
  }

  outline() {
    if (this.editing) return;
    if (this.chapters.floating) return this.closePanels();
    this.hideStats();
    if (this.visible) this.sidebar(true, "outline");
    else this.chapters.place(document.body, true, false);
    this.chapters.search.focus();
    this.chapters.search.select();
  }

  stats() {
    if (!this.total || this.foot.hidden) return;
    const open = this.sheet.hidden;
    this.closePanels();
    if (!open) return;
    this.sheet.hidden = false;
    this.counter.ariaExpanded = "true";
    this.showCounts();
  }

  dismiss() {
    if (this.chapters.closeFilter()) return true;
    const input = this.chapters.search;
    if (input.matches(":focus") && input.value) {
      input.value = "";
      input.dispatchEvent(new Event("input"));
      return true;
    }
    if (!this.sheet.hidden || this.chapters.floating || !this.chapters.card.hidden) {
      this.closePanels();
      return true;
    }
    if (!input.matches(":focus")) return false;
    input.blur();
    return true;
  }

  zoomBy(step: number) {
    const next = step === 0 ? 1 : step > 0
      ? zoomLevels.find(z => z > this.factor) : zoomLevels.findLast(z => z < this.factor);
    if (next) this.scale(next, []);
  }

  private layout() {
    this.outlineTab.ariaPressed = String(this.tab === "outline");
    this.fileTab.ariaPressed = String(this.tab === "files");
    this.outlineTab.tabIndex = this.tab === "outline" ? 0 : -1;
    this.fileTab.tabIndex = this.tab === "files" ? 0 : -1;
    this.files.panel.hidden = !this.visible || this.tab !== "files";
    if (!this.files.panel.hidden) this.files.show();
    this.chapters.place(this.visible ? this.body : document.body, this.visible && this.tab === "outline", this.editing);
    this.foot.hidden = this.editing || this.mode === "pdf";
    this.zoomControl.hidden = this.mode !== "split";
  }

  private hideStats() {
    if (this.sheet.hidden) return;
    this.sheet.hidden = true;
    this.counter.ariaExpanded = "false";
  }

  private closePanels() {
    this.hideStats();
    this.chapters.hideCard();
    this.chapters.closeFilter();
    if (this.chapters.floating) this.chapters.place(document.body, false, this.editing);
  }

  private scale(value: number, point: number[]) {
    if (this.mode !== "split" || this.editing) return;
    this.factor = Math.min(4, Math.max(0.5, value));
    this.smaller.disabled = this.factor === 0.5;
    this.larger.disabled = this.factor === 4;
    this.reset.textContent = Math.round(this.factor * 100) + "%";
    this.actions.zoom(this.factor, point);
  }

  private showCounts() {
    if (!this.total) return;
    this.counter.hidden = false;
    this.counter.textContent = (this.selection ? "选中 " : "") + count(this.selection ?? this.total) + " 字";
    if (this.sheet.hidden) return;
    const table = element("table");
    const head = table.createTHead().insertRow();
    for (const title of ["字数统计", "全文", "选区"]) head.append(element("th", "", title));
    const all = values(this.total), selection = values(this.selection);
    const body = table.createTBody();
    ["字数", "汉字", "单词和数字", "字符（不含空白）", "预计阅读时间"].forEach((label, i) => {
      const row = body.insertRow();
      row.append(element("th", "", label), element("td", "", all[i]), element("td", "", selection[i]));
    });
    this.sheet.replaceChildren(table, element("p", "",
      "每个汉字计一字，其他单词和数字按词计。阅读时间按每分钟 400 个汉字或 200 个单词估算。"));
  }
}
