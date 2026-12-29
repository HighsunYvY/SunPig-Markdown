import { fonts as articleFonts, type PDFLayout } from "../layout";
import type { LayoutPlan } from "../print";
import { invoke } from "./bridge";
import { symbol } from "./symbols";
import { PrintPreview, type PreviewActions } from "./printPreview";
import { defaults, dimensions, decodePreset, folios, installedFonts, layoutFor, option, presets, setOption,
  settingsFor, storePresets, storeSettings, validFont, type Format, type Option, type Preset, type Style } from "./printSettings";
import "./report.css";

type Actions = PreviewActions & {
  changed: () => void;
  toolbar?: () => void;
  checkUpdates: () => void;
  about: () => void;
};

const styles = { original: "Original", academic: "Academic" };
function make<K extends keyof HTMLElementTagNameMap>(tag: K, name = "", text = "") {
  const el = document.createElement(tag);
  if (name) el.className = "win-" + name;
  el.textContent = text;
  return el;
}

function button(text: string, action: () => void, name = "") {
  const item = make("button", name, text);
  item.type = "button";
  item.onclick = action;
  return item;
}

function segments(name: string, label: string) {
  const control = make("div", name);
  control.role = "group";
  control.ariaLabel = label;
  control.onkeydown = event => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const options = [...control.querySelectorAll("button")];
    const at = options.indexOf(event.target as HTMLButtonElement);
    const delta = event.key === "ArrowLeft" ? -1 : 1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1
      : (at + delta + options.length) % options.length;
    options[next].focus();
    options[next].click();
  };
  return control;
}

function row(title: string, control: HTMLElement, name = "report-row") {
  const item = make("label", name, title);
  item.append(control);
  return item;
}

function group(title: string, ...rows: HTMLElement[]) {
  const section = make("section");
  if (title) section.append(make("h3", "", title));
  const fields = make("div", "report-group");
  fields.append(...rows);
  section.append(fields);
  return section;
}

function select<T extends string>(value: T, choices: Record<T, string>, apply: (next: T) => void) {
  const menu = make("select");
  for (const key of Object.keys(choices) as T[]) menu.add(new Option(choices[key], key));
  menu.value = value;
  menu.onchange = () => apply(menu.value as T);
  return menu;
}

function numberField(title: string, value: number, min: number, max: number, step: number, unit: string,
  apply: (next: number) => void) {
  const control = make("input");
  control.type = "number";
  control.min = String(min);
  control.max = String(max);
  control.step = String(step);
  control.value = String(+value.toFixed(2));
  control.onchange = () => {
    const n = Number.isFinite(control.valueAsNumber) ? control.valueAsNumber : value;
    value = Math.max(min, Math.min(max, +n.toFixed(2)));
    control.value = String(value);
    apply(value);
  };
  control.onkeydown = e => { if (e.key === "Enter") control.blur(); };
  const field = make("span", "report-measure");
  field.append(control, unit);
  return row(title, field);
}

function fontInput(title: string, current: string, names: string[], apply: (next: string) => void) {
  const input = make("input"), list = make("datalist");
  list.id = "win-font-" + title;
  input.setAttribute("list", list.id);
  input.placeholder = "跟随样式";
  input.value = current;
  input.maxLength = 120;
  void installedFonts().then(families => {
    if (!list.isConnected) return;
    for (const name of families.length ? families : names) list.append(new Option(name, name));
  });
  input.onchange = () => {
    const next = input.value.trim();
    if (validFont(next)) {
      current = next;
      apply(next);
    }
    input.value = current;
  };
  input.onkeydown = e => { if (e.key === "Enter") input.blur(); };
  const result = row(title, input);
  result.append(list);
  return result;
}

export class Report {
  private file: string | null = null;
  private settings = settingsFor(null);
  private panel = make("aside", "report");
  private size = make("span", "report-size");
  private content = make("div", "report-content");
  private stylePicker = select(this.style, styles, v => this.setStyle(v));
  private previewButton = button("预览 PDF", () => this.actions.preview());
  private tab = 0;
  private linked = false;
  private items = presets();
  private selected?: Preset;
  private draft = "";
  private serial = 0;
  private compact = false;
  private placeholders = false;
  private snapshot?: PDFLayout;
  private proof: PrintPreview;
  private delayed = 0;
  private get format() { return this.settings[this.style]; }
  get visible() { return !this.panel.hidden; }
  get style() { return this.settings.style; }
  get hints() { return this.settings.hints; }
  get facing() { return this.settings.facing; }

  constructor(private actions: Actions) {
    this.proof = new PrintPreview({
      ...actions,
      filename: () => this.file?.split(/[\\/]/).pop() || "未命名.md",
      requestExport: () => this.exportPDF(),
      compact: next => {
        this.compact = next;
        actions.changed();
      },
      placeholders: () => {
        this.placeholders = true;
        actions.changed();
      },
    });
    this.panel.hidden = true;
    this.panel.setAttribute("aria-label", "排版与导出");
    const header = make("header", "report-header");
    const close = button("", () => this.toggle(), "report-close");
    close.append(symbol("close"));
    close.setAttribute("aria-label", "关闭排版与导出");
    close.title = "关闭排版与导出 (Esc)";
    header.append(make("h2", "", "排版与导出"), close);
    const styleRow = make("div", "report-style");
    this.stylePicker.setAttribute("aria-label", "PDF 样式");
    this.size.title = "正文可用宽度与高度";
    styleRow.append(this.stylePicker, this.size);
    const tabs = segments("report-tabs", "排版设置");
    ["页面", "文字", "文档", "预设"].forEach((name, index) => {
      const item = button(name, () => {
        this.tab = index;
        this.content.scrollTop = 0;
        this.refresh();
      });
      tabs.append(item);
    });
    const footer = make("footer", "report-footer");
    const reset = button("还原此样式", () => {
      this.settings[this.style] = defaults(this.style);
      this.settings.zoom = 1;
      this.settings.sourceFont = "";
      this.selected = undefined;
      this.linked = false;
      this.update(true);
    });
    reset.title = "保留题名与作者，恢复纸张、字体及排版参数";
    footer.append(reset, this.previewButton, button("完成", () => this.toggle(), "report-primary"));
    this.panel.append(header, styleRow, tabs, this.content, footer);
    document.body.append(this.panel);
    window.addEventListener("winOptionsChanged", () => {
      for (const checkbox of this.content.querySelectorAll<HTMLInputElement>("input[data-option]")) {
        checkbox.checked = option(checkbox.dataset.option as Option);
      }
    });
  }

  draftSettings() { return structuredClone(this.settings); }
  openDocument(path: string | null, draftSettings?: unknown, workspaceFacing?: boolean) {
    clearTimeout(this.delayed);
    this.delayed = 0;
    this.file = path;
    this.settings = settingsFor(path, draftSettings);
    if (workspaceFacing !== undefined) this.settings.facing = workspaceFacing;
    this.compact = false;
    this.placeholders = false;
    this.selected = undefined;
    this.linked = false;
    this.draft = "";
    this.leave();
    this.refresh();
  }
  renameDocument(path: string) {
    this.file = path;
    this.save();
  }
  layout() {
    clearTimeout(this.delayed);
    this.delayed = 0;
    this.snapshot = layoutFor(this.settings, ++this.serial, this.compact);
    if (this.placeholders) this.snapshot.chartPlaceholders = true;
    this.compact = false;
    this.placeholders = false;
    return this.snapshot;
  }
  toggle() {
    this.panel.hidden = !this.panel.hidden;
    document.documentElement.classList.toggle("win-has-inspector", this.visible);
    if (this.visible) this.refresh();
    this.actions.toolbar?.();
  }
  setStyle(style: Style) {
    this.prefer(style);
    this.linked = false;
    this.selected = undefined;
    this.update(true);
  }
  private prefer(style: Style) {
    this.settings.style = style;
    try { localStorage.setItem("win.pdfStyle", style); }
    catch { this.actions.error("无法在本机保存新文稿的默认样式。"); }
  }
  setFacing(next: boolean) {
    this.settings.facing = next;
    this.update(true);
  }
  setHints(next: boolean) {
    this.settings.hints = next;
    this.update(true);
  }
  zoomBy(step: number) {
    if (this.previewButton.hidden) return this.proof.zoomBy(step);
    const percent = Math.round(this.settings.zoom * 100);
    this.settings.zoom = step ? Math.max(75, Math.min(180, percent + step * 5)) / 100 : 1;
    this.update(true);
  }
  begin(line?: number) {
    // An overlay would cover the sheet in a narrow window. Close it only
    // on entry, allowing settings to stay open during subsequent repagination.
    if (!this.previewButton.hidden && this.visible && matchMedia("(max-width:930px)").matches) this.toggle();
    this.previewButton.hidden = true;
    this.proof.begin();
    if (line) this.proof.go(line);
  }
  ready(payload: LayoutPlan) {
    if (payload.request === this.snapshot?.request) this.proof.ready(payload, this.snapshot);
  }
  failed(reason: string) { this.proof.failed(reason); }
  leave() {
    this.previewButton.hidden = false;
    this.proof.reset();
  }
  exportPDF() {
    const focused = document.activeElement;
    if (focused instanceof HTMLInputElement && this.panel.contains(focused)) focused.blur();
    if (this.delayed) this.actions.changed();
    this.proof.exportPDF();
  }
  go(line: number) { this.proof.go(line); }

  private save() {
    try { storeSettings(this.file, this.settings); }
    catch { this.actions.error("无法在本机保存此文档的排版设置。"); }
  }
  private update(rebuild = false, delay = 0) {
    this.save();
    this.showSize();
    if (rebuild) this.refresh();
    clearTimeout(this.delayed);
    if (delay) this.delayed = window.setTimeout(() => this.actions.changed(), delay);
    else this.actions.changed();
  }
  private showSize() {
    const { widthMM, heightMM } = dimensions(this.format);
    this.size.textContent = +widthMM.toFixed(2) + " × " + +heightMM.toFixed(2) + " mm";
  }
  private refresh() {
    if (!this.visible) return;
    this.stylePicker.value = this.style;
    this.showSize();
    this.panel.querySelectorAll<HTMLButtonElement>(".win-report-tabs button").forEach((item, index) => {
      item.ariaPressed = String(this.tab === index);
      item.tabIndex = this.tab === index ? 0 : -1;
    });
    const offset = this.content.scrollTop;
    this.content.replaceChildren();
    if (this.tab === 0) this.pageOptions();
    if (this.tab === 1) this.textOptions();
    if (this.tab === 2) this.metadata();
    if (this.tab === 3) this.presetOptions();
    this.content.scrollTop = offset;
  }

  private check(title: string, value: boolean, apply: (next: boolean) => void) {
    const control = make("input");
    control.type = "checkbox";
    control.checked = value;
    control.onchange = () => {
      apply(control.checked);
      this.update();
    };
    return row(title, control, "report-check");
  }
  private pageOptions() {
    const f = this.format;
    const orientation = segments("report-axis", "纸张方向");
    const direction = make("div", "report-row", "方向");
    direction.append(orientation);
    ["纵向", "横向"].forEach((name, index) => {
      const item = button(name, () => {
        f.landscape = !!index;
        [...orientation.querySelectorAll("button")].forEach((choice, i) => {
          choice.ariaPressed = String(i === index);
          choice.tabIndex = i === index ? 0 : -1;
        });
        this.update();
      });
      item.setAttribute("aria-pressed", String(f.landscape === !!index));
      item.tabIndex = f.landscape === !!index ? 0 : -1;
      orientation.append(item);
    });
    const grid = make("div", "report-margins");
    const labels = { top: "上", bottom: "下", left: "左", right: "右" };
    for (const k of Object.keys(labels) as (keyof Format["margins"])[]) {
      grid.append(numberField(labels[k], f.margins[k], 6, 60, 1, "", n => {
        if (this.linked) f.margins = { top: n, bottom: n, left: n, right: n };
        else f.margins[k] = n;
        this.update(this.linked);
      }));
    }
    const link = this.check("四边联动", this.linked, checked => this.linked = checked);
    const restore = button("恢复默认", () => {
      f.margins = defaults(f.style).margins;
      this.linked = false;
      this.update(true);
    }, "report-link");
    const actions = make("div", "report-row");
    actions.append(link, restore);
    const chapter = ["仅手动分页", "一级标题", "一、二级标题"];
    const contents = ["不生成", ...[1, 2, 3, 4].map(n => "显示至 " + n + " 级标题")];
    const level = (label: string, key: "chapterLevel" | "contentsLevel", levels: string[]) =>
      row(label, select(String(f[key]), Object.fromEntries(levels.entries()), next => {
        f[key] = Number(next);
        this.update();
      }));
    this.content.append(
      group("纸张",
        row("尺寸", select(f.paper, { A4: "A4", A3: "A3", Letter: "Letter" }, size => {
          f.paper = size;
          this.update();
        })), direction),
      group("页边距（毫米）", grid, actions),
      group("分页", level("另起一页", "chapterLevel", chapter),
        level("正文目录", "contentsLevel", contents),
        this.check("独立封面", f.cover, v => f.cover = v)),
      group("写作辅助",
        this.check("在纸张宽度下显示页界", this.hints, v => this.settings.hints = v),
        this.check("右栏显示分页预览", this.facing, v => this.settings.facing = v))
    );
  }

  private textOptions() {
    const f = this.format;
    const sample = make("div", "report-sample");
    sample.textContent = "观测记录，SunPig 3.14 ± 0.02。";
    const redraw = () => {
      sample.style.fontSize = f.points + "pt";
      sample.style.fontFamily = articleFonts(f, this.style === "academic");
    };
    redraw();
    const fonts = (label: string, key: "chinese" | "english", names: string[]) =>
      fontInput(label, f[key], names, next => {
        f[key] = next;
        redraw();
        this.update();
      });
    const pts = (label: string, key: "points" | "paragraphBefore" | "paragraphAfter", min = 0, max = 32) =>
      numberField(label, f[key], min, max, 0.5, "pt", next => {
        f[key] = next;
        redraw();
        this.update();
      });
    const lineHeights = [...new Set([1.3, 1.5, 1.6, 1.75, 2, f.leading])].sort((a, b) => a - b);
    const leading = { "0": "跟随样式", ...Object.fromEntries(lineHeights.filter(Boolean).map(v => [v, v + " 倍"])) };
    this.content.append(
      group("正文与预览", sample,
        fonts("中文", "chinese", ["Microsoft YaHei", "SimSun", "SimHei", "KaiTi", "FangSong", "DengXian", "Noto Serif CJK SC"]),
        fonts("英文与数字", "english", ["Segoe UI", "Arial", "Georgia", "Times New Roman", "Cambria", "Calibri", "Verdana"]),
        pts("正文字号", "points", 8, 18),
        numberField("标题比例", f.headingScale * 100, 80, 150, 5, "%", v => {
          f.headingScale = v / 100;
          this.update();
        })),
      group("段落", row("行距", select(String(f.leading), leading, next => {
        f.leading = Number(next);
        this.update();
      })), pts("段前", "paragraphBefore"), pts("段后", "paragraphAfter"),
        this.check("首行缩进两字符", f.indent, v => f.indent = v),
        this.check("两端对齐", f.justify, v => f.justify = v),
        this.check("紧凑表格", f.compactTable, v => f.compactTable = v)),
      group("仅影响屏幕",
        fontInput("源码字体", this.settings.sourceFont, ["Consolas", "Cascadia Code", "Courier New", "JetBrains Mono"], next => {
          this.settings.sourceFont = next;
          this.update();
        }),
        numberField("阅读与源码缩放", this.settings.zoom * 100, 75, 180, 5, "%", v => {
          this.settings.zoom = v / 100;
          this.update();
        }))
    );
  }

  private metadata() {
    const f = this.format, info = this.settings.info;
    const field = (label: string, key: keyof typeof info, maxLength = 120) => {
      const control = make("input");
      control.maxLength = maxLength;
      control.placeholder = key === "title" ? "默认取首个一级标题" : "选填";
      control.value = info[key];
      control.oninput = () => {
        info[key] = control.value;
        this.update(false, 250);
      };
      return row(label, control);
    };
    const preference = (title: string, key: Option) => {
      const control = make("input");
      control.type = "checkbox";
      control.dataset.option = key;
      control.checked = option(key);
      control.onchange = () => {
        try { setOption(key, control.checked); }
        catch {
          control.checked = !control.checked;
          this.actions.error("无法保存本机通用选项。");
        }
      };
      return row(title, control, "report-check");
    };
    this.content.append(
      group("文档信息", field("题名", "title", 240), field("作者", "author"), field("封面日期", "date", 48)),
      group("页眉与页脚", field("页眉", "header"), field("页脚", "footer"),
        row("页码", select(f.pageNumber, folios, v => {
          f.pageNumber = v;
          this.update();
        })),
        this.check("首页隐藏页码", f.hideFirst, v => f.hideFirst = v)),
      group("", this.check("压缩大图", f.compress, v => f.compress = v)),
      make("p", "report-caption", "开启后，PDF 预览和导出会将大幅位图缩至约 192 dpi，矢量图表保持原样。"),
      group("本机通用选项",
        preference("停笔后自动保存已命名文稿", "win.autosave"),
        preference("导出时记住上次使用的文件夹", "win.rememberExport"),
        preference("每天自动检查更新", "win.autoUpdate"),
        button("检查更新…", this.actions.checkUpdates, "report-link"),
        button("关于 SunPig Markdown", this.actions.about, "report-link"))
    );
  }

  private storeList() {
    try { storePresets(this.items); }
    catch { this.actions.error("无法在本机保存个人预设。"); }
    this.refresh();
  }
  private applyPreset(preset: Preset) {
    this.selected = preset;
    this.draft = preset.name;
    this.prefer(preset.format.style);
    this.settings[this.style] = structuredClone(preset.format);
    this.linked = false;
    this.update(true);
  }
  private insert(item: Preset) {
    let name = item.name;
    for (let n = 2; this.items.some(entry => entry.name === name); n++) name = item.name + " " + n;
    const preset = { name, format: structuredClone(item.format) };
    this.items.push(preset);
    this.applyPreset(preset);
    this.storeList();
  }
  private presetOptions() {
    const current = this.selected;
    const rows: HTMLElement[] = this.items.map(preset => {
      const item = button(preset.name, () => this.applyPreset(preset), "report-preset");
      item.setAttribute("aria-pressed", String(current === preset));
      item.append(make("span", "", styles[preset.format.style]));
      return item;
    });
    if (!rows.length) rows.push(make("p", "", "调整页面与文字后，可以将当前排版存为个人预设。"));
    const name = make("input");
    name.value = this.draft;
    name.maxLength = 48;
    name.placeholder = "预设名称";
    const add = button("新建", () => this.insert({ name: name.value.trim(), format: this.format }));
    const rename = button("重命名", () => {
      if (!current) return;
      const next = name.value.trim();
      if (this.items.some(p => p !== current && p.name === next)) return this.actions.error("已有同名预设，请换一个名称。");
      current.name = this.draft = next;
      this.storeList();
    });
    const activate = () => {
      this.draft = name.value;
      add.disabled = !name.value.trim();
      rename.disabled = !current || add.disabled;
    };
    name.oninput = activate;
    activate();
    const replace = button("更新", () => {
      if (!current) return;
      current.format = structuredClone(this.format);
      this.storeList();
    });
    const copy = button("复制", () => current && this.insert(current));
    const remove = button("删除…", () => {
      if (!current) return;
      const cancel = button("取消", () => this.refresh());
      const confirm = button("确认删除", () => {
        this.items = this.items.filter(item => item !== current);
        this.selected = undefined;
        this.draft = "";
        this.storeList();
      }, "report-delete");
      actions.replaceChildren("删除此个人预设？", cancel, confirm);
      cancel.focus();
    }, "report-delete");
    const actions = make("div", "report-actions");
    actions.append(add, replace, rename, copy, remove);
    const file = make("input");
    file.type = "file";
    file.accept = ".json,application/json";
    file.onchange = async () => {
      const chosen = file.files?.[0];
      if (!chosen) return;
      try {
        const item = chosen.size <= 32768 && decodePreset(JSON.parse(await chosen.text()));
        if (!item) throw new Error();
        this.insert(item);
      } catch { this.actions.error("无法读取预设，请检查文件版本、页面参数和字体名称。"); }
      file.value = "";
    };
    const save = button("导出 JSON…", async () => {
      if (!current) return;
      save.disabled = true;
      try {
        const json = JSON.stringify({ version: 1, ...current }, null, 2);
        await invoke<boolean>("save_preset", { name: current.name, json });
      } catch (error) { this.actions.error(String(error)); }
      finally { save.disabled = false; }
    });
    save.disabled = copy.disabled = remove.disabled = replace.disabled = !current;
    const exchange = make("div", "report-actions");
    exchange.append(button("导入 JSON…", () => file.click()), save);
    this.content.append(group("个人预设", ...rows),
      make("p", "report-caption", "预设只包含版面与字体，文稿信息和存储路径保留在本机。"),
      group("", row("名称", name), actions), exchange);
  }
}
