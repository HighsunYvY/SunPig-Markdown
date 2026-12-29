import { frame, type Mode, type Theme } from "./bridge";
import { symbol } from "./symbols";

type Status = {
  name: string; dirty: boolean; auto: boolean; paper: boolean; mode: Mode; theme: Theme;
  sidebar: boolean; back: boolean; facing: boolean; style: string; hints: boolean; settings: boolean;
};
type Row = [id: string, label: string, icon?: string, shortcut?: string, checked?: boolean, tooltip?: string];
type Menu = (Row | null)[];
const modeTitles = {live:"即时渲染", source:"源码编辑", split:"双栏预览", read:"阅读", pdf:"PDF 预览"};
const charts = {line:"折线图",column:"柱状图",bar:"条形图",scatter:"散点图",pie:"饼图",donut:"环形图",
  table:"数据表",interval:"点区间图",area:"面积图",heatmap:"热力图",confusion:"混淆矩阵",histogram:"直方图",
  box:"箱线图",paired:"配对比较",timeline:"时间线"};
const chartRows = (prefix: string) => Object.entries(charts).map<Row>(([key, title]) => [prefix + key, title, "chart"]);

function items(s: Status): Record<string, Menu> {
  return {
    file: [
      ["new","新建文稿","insert","Ctrl+N"], ["newWindow","新建窗口","split","Ctrl+Shift+N"],
      ["open","打开文稿…","paper","Ctrl+O"], ["@recent","打开最近使用","paper"],
      ["folder","打开文件夹…","folder","Ctrl+Shift+O"], ["@drafts","恢复草稿","undo"], null,
      ["save","保存","save","Ctrl+S"], ["saveAs","另存为…","save","Ctrl+Shift+S"],
      ["auto","自动保存已命名文稿","", "", s.auto], null,
      ["@edit","编辑与格式","format"], ["@view","显示","sidebar"], ["@export","导出","export"], null,
      ["codex","Codex 集成…","source"], ["updates","检查更新…","refresh"],
      ["about","关于 SunPig Markdown","note"], ["close","关闭窗口","close","Ctrl+W"]
    ],
    edit: [
      ["undo","撤销","undo","Ctrl+Z"],["redo","重做","redo","Ctrl+Y"],null,
      ["cut","剪切","","Ctrl+X"],["copy","复制","","Ctrl+C"],["paste","粘贴","","Ctrl+V"],
      ["selectAll","全选","","Ctrl+A"],null,
      ["@format","格式","format"],["@insert","插入","insert"],null,
      ["find","查找…","search","Ctrl+F"],["replace","查找与替换…","search","Ctrl+H"],
      ["next","查找下一个","","Ctrl+G"],["previous","查找上一个","","Ctrl+Shift+G"]
    ],
    format: [
      ["bold","粗体","","Ctrl+B"],["italic","斜体","","Ctrl+I"],["strike","删除线"],["code","行内代码"],
      ["link","链接","link","Ctrl+K"],null,
      ["heading1","一级标题"],["heading2","二级标题"],["heading3","三级标题"],
      ["quote","引用"],["bullet","无序列表"],["number","有序列表"],["task","任务列表"],
      ["fold","折叠或展开当前标题"],["complete","显示补全"]
    ],
    view: [
      ["sidebar","导航侧栏","sidebar","Ctrl+Shift+L",s.sidebar],["outline","章节索引","outline","Ctrl+Shift+H"],
      ["stats","字数统计","","Ctrl+Shift+I"],["workspace","三栏工作区","workspace","Ctrl+6",s.sidebar && s.mode === "split"],
      ["preview","右侧预览","split","Ctrl+Alt+P",s.mode==="split"], null,
      ["paper","纸张宽度","paper","",s.paper],["hints","显示分页提示","page","",s.hints],
      ["@style","排版样式","format"],["@flow","预览方式","split"],["settings","排版与导出…","settings","Ctrl+,"],
      ["refresh","重新载入图表数据","refresh","F5"],null,
      ["grow","放大","plus","Ctrl++"],["shrink","缩小","minus","Ctrl+−"],["reset","恢复缩放","","Ctrl+0"],
      ["@theme","外观","theme"],["fullscreen","切换全屏","","F11"]
    ],
    mode: [
      ...Object.entries(modeTitles).map<Row>(([mode, label]) =>
        ["mode."+mode,label,mode,"",s.mode===mode && !(mode==="split" && s.sidebar)]),
      ["workspace","三栏工作区","workspace","",s.sidebar && s.mode === "split"]
    ],
    theme: [["system","跟随系统","theme","",s.theme==="system"],["light","浅色","light","",s.theme==="light"],
      ["dark","深色","dark","",s.theme==="dark"]],
    style: [["original","Original","paper","",s.style==="original"],["academic","Academic","read","",s.style==="academic"]],
    flow: [["continuous","连续","read","",!s.facing],["facing","分页","page","",s.facing]],
    insert: [
      ["table","表格…","table"],["@charts","图表","chart"],["images","图片…","photo"],["links","文件链接…","link"],
      ["footnote","脚注","note"],["fenced","围栏代码块","source"],["mermaid","Mermaid 图解","diagram"],null,
      ["formula","行内公式","formula"],["displayFormula","独立公式","math"],null,
      ["pageBreak","PDF 分页符","page"],["@placement","PDF 图片位置","photo"],
      ["layout.keep","所选内容尽量同页"],["layout.unkeep","解除同页限制"]
    ],
    placement: [["layout.figure.auto","自动"],["layout.figure.here","原位"],["layout.figure.top","页顶"],["layout.figure.bottom","页底"]],
    charts: [["@data","引用数据文件…","folder"],["chartFreeze","将所选图表的数据嵌入正文","chart"],null,...chartRows("chart.")],
    data: chartRows("data."),
    export: [["pdf","导出 PDF…","pdf","Ctrl+P"],["html","导出离线网页…","source"],
      ["project","导出文稿包…","folder"],null,["@style","排版样式","format"],["settings","排版与导出…","settings"]]
  };
}

type Actions = {
  run(id: string): void;
  drafts(): Promise<{id:string; name:string; modified?:number|null}[]>;
  recent(): Promise<{id:string; name:string; path:string}[]>;
  error(text: string): void;
};

export class Toolbar {
  private menu = document.createElement("div");
  private anchor?: HTMLButtonElement;
  private point?: {left:number; bottom:number; target:HTMLElement};
  private trail: {key: string; title: string}[] = [];
  private status!: Status;
  private buttons = new Map<string, HTMLButtonElement>();
  private title = document.createElement("span");
  private style = document.createElement("div");

  constructor(private actions: Actions) {
    const bar = document.getElementById("win-titlebar")!;
    const button = (id: string, title: string, icon = "") => {
      const el = document.createElement("button");
      el.type = "button";
      el.dataset.action = id;
      el.title = el.ariaLabel = title;
      if (icon) el.append(symbol(icon));
      if (id.startsWith("@")) {
        el.setAttribute("aria-haspopup", "menu");
        el.ariaExpanded = "false";
      }
      el.onmousedown = e => e.preventDefault();
      el.onclick = () => {
        const wasOpen = this.anchor === el;
        this.dismiss();
        if (wasOpen) return;
        if (id.startsWith("@")) {
          this.anchor = el;
          el.ariaExpanded = "true";
          this.show(id.slice(1), title);
        } else this.actions.run(id);
      };
      this.buttons.set(id, el);
      return el;
    };
    const group = (...nodes: HTMLElement[]) => {
      const node = document.createElement("div");
      node.className = "win-capsule"; node.append(...nodes);
      return node;
    };
    const name = button("@file","文稿菜单");
    name.className = "win-doc-name";
    name.append(this.title, symbol("down"));
    const drag = document.createElement("div");
    drag.className = "win-drag";
    bar.onmousedown = e => {
      if ((e.target as Element).closest("button")) return;
      if (e.button === 0) void (e.detail === 2 ? frame.toggleMaximize() : frame.startDragging());
    };
    const navigation = group(button("sidebar","导航侧栏","sidebar"),button("outline","章节索引","outline"),button("back","返回上一处","back"));
    this.style.className = "win-style";
    const segment = (id: string, label: string, title: string) => {
      const el = button(id, title);
      el.textContent = label;
      return el;
    };
    const styles = group(segment("original","Original","Original · 保留原文样式"),
      segment("academic","Academic","Academic · 学术排版和自动编号"));
    const flow = group(segment("continuous","连续","连续预览"),segment("facing","分页","分页预览"));
    for (const [el, title] of [[styles,"排版样式"],[flow,"预览方式"]] as const) {
      el.setAttribute("role","group");
      el.ariaLabel = title;
    }
    this.style.append(styles,group(button("@style","排版样式")),flow);
    const more = button("@export","更多导出选项","down");
    const tools = group(button("paper","切换纸张宽度","paper"),button("layout","三栏工作区","workspace"),
      button("@theme","外观","theme"),button("settings","排版与导出","settings"),
      button("pdf","导出 PDF… (Ctrl+P)","export"),more);
    const controls = document.createElement("div");
    controls.className = "win-controls";
    controls.append(button("minimize","最小化","minus"),button("maximize","最大化","maximize"),button("close","关闭","close"));
    const editing = group(button("@insert","插入","insert"),button("@mode","切换模式"));
    bar.append(name,drag,navigation,editing,this.style,tools,controls);
    this.menu.className = "win-menu";
    this.menu.hidden = true;
    this.menu.setAttribute("role", "menu");
    this.menu.onmousedown = e => e.preventDefault();
    document.body.append(this.menu);
    document.addEventListener("pointerdown", e => {
      if (!this.menu.contains(e.target as Node) && !this.anchor?.contains(e.target as Node)) this.dismiss();
    }, true);
    window.addEventListener("blur", () => this.dismiss());
    let resized = 0;
    const resize = () => {
      this.dismiss(); clearTimeout(resized);
      resized = window.setTimeout(async () => {
        const maximized = await frame.isMaximized();
        const control = this.buttons.get("maximize")!;
        control.title = control.ariaLabel = maximized ? "还原" : "最大化";
        control.replaceChildren(symbol(maximized ? "restore" : "maximize"));
      }, 80);
    };
    window.addEventListener("resize", resize);
    resize();
  }

  update(s: Status) {
    const get = (id: string) => this.buttons.get(id)!;
    const active = (id: string, on: boolean) => get(id).ariaPressed = String(on);
    const hide = (id: string, hidden: boolean) => get(id).hidden = hidden;
    const pdf = s.mode === "pdf", split = s.mode === "split";
    this.status = s;
    this.title.textContent = s.name;
    get("@file").title = s.name + (s.dirty ? " · 尚未保存" : "");
    get("@file").classList.toggle("is-dirty",s.dirty);
    active("sidebar",s.sidebar);
    hide("back", pdf);
    get("back").disabled = !s.back;
    hide("@insert",pdf || s.mode === "read");
    const mode = split && s.sidebar ? "workspace" : s.mode;
    const modeButton = get("@mode");
    modeButton.replaceChildren(symbol(mode),symbol("down"));
    modeButton.title = modeButton.ariaLabel = (mode === "workspace" ? "三栏工作区" : modeTitles[mode]) + " · 切换模式";
    this.style.hidden = !pdf && !split;
    const styleName = s.style === "original" ? "Original" : "Academic";
    const compactStyle = get("@style");
    if (compactStyle.textContent !== styleName) {
      compactStyle.replaceChildren(styleName,symbol("down"));
      compactStyle.ariaLabel = styleName + " · 切换排版样式";
    }
    active("original",s.style === "original");
    active("academic",s.style === "academic");
    active("continuous",!s.facing);
    active("facing",s.facing);
    hide("paper",pdf || split);
    get("paper").title = s.paper ? "切换至自适应宽度" : "切换至纸张宽度";
    const preview = split || s.sidebar;
    get("layout").replaceChildren(symbol(preview ? "split" : "workspace"));
    get("layout").title = get("layout").ariaLabel = preview ? (split ? "收起右侧预览" : "展开右侧预览") : "三栏工作区";
    active("settings",s.settings);
  }

  private dismiss() {
    if (this.menu.hidden) return;
    if (this.anchor) this.anchor.ariaExpanded = "false";
    const restoreFocus = this.menu.contains(document.activeElement);
    this.menu.hidden = true;
    if (restoreFocus) (this.point?.target ?? this.anchor)?.focus({preventScroll:true});
    this.anchor = undefined;
    this.point = undefined;
    this.trail = [];
  }

  context(event: MouseEvent, target: HTMLElement) {
    this.dismiss();
    this.point = {left: event.clientX, bottom: event.clientY, target};
    this.show("edit", "编辑与格式");
  }

  private previous() {
    this.trail.pop();
    const prior = this.trail.pop();
    if (prior) this.show(prior.key, prior.title);
    else this.dismiss();
  }

  private show(key: string, title: string) {
    const current = {key, title};
    this.trail.push(current);
    if (key === "recent") {
      this.display([["","正在读取最近文稿…"]]);
      void this.actions.recent().then(list => {
        if (this.trail.at(-1) !== current) return;
        if (!list.length) return this.display([["","没有最近打开的文稿"]]);
        const rows = list.map<Row>(item => {
          const duplicate = list.some(other => item.id !== other.id && item.name === other.name);
          const folder = item.path.split(/[\\/]/).at(-2);
          const label = duplicate && folder ? item.name + " — " + folder : item.name;
          return ["recent."+item.id,label,"paper","",undefined,item.path];
        });
        this.display([...rows,null,["clearRecent","清除菜单"]]);
      }).catch(e => {
        if (this.trail.at(-1) === current) this.display([["","无法读取最近文稿"]]);
        this.actions.error(String(e));
      });
      return;
    }
    if (key !== "drafts") return this.display(items(this.status)[key]);
    this.display([["","正在读取草稿…"]]);
    void this.actions.drafts().then(list => {
      if (this.trail.at(-1) !== current) return;
      const date = new Intl.DateTimeFormat("zh-CN", {dateStyle:"short", timeStyle:"short"});
      this.display(list.length ? list.map<Row>(d => [
        "draft."+d.id,d.name,"paper",d.modified ? date.format(d.modified) : ""
      ]) : [["","没有待恢复的草稿"]]);
    }).catch(e => {
      if (this.trail.at(-1) === current) this.display([["","无法读取草稿"]]);
      this.actions.error(String(e));
    });
  }

  private display(rows: Menu) {
    const page = this.trail.at(-1)!;
    const readOnly = this.status.mode === "pdf" || this.status.mode === "read";
    const hadFocus = this.menu.contains(document.activeElement);
    this.menu.replaceChildren();
    this.menu.ariaLabel = page.title;
    if (this.trail.length > 1) rows = [["@back",page.title,"back"],null,...rows];
    for (const row of rows) {
      if (!row) { this.menu.append(document.createElement("hr")); continue; }
      const [id,label,icon,key,checked,tooltip] = row;
      const submenu = id.startsWith("@") && id !== "@back";
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("role",checked === undefined ? "menuitem" : "menuitemcheckbox");
      if (submenu) button.setAttribute("aria-haspopup", "menu");
      if (checked !== undefined) button.ariaChecked = String(checked);
      button.disabled = !id ||
        (readOnly && ["undo","redo","cut","paste","@format","@insert"].includes(id)) ||
        (this.status.mode === "pdf" && id === "selectAll") ||
        (id === "paper" && (this.status.mode === "pdf" || this.status.mode === "split"));
      if (tooltip) button.title = tooltip;
      const text = document.createElement("span");
      text.textContent = label;
      button.append(symbol(icon || ""), text);
      if (key) {
        const hint = document.createElement("kbd");
        hint.textContent = key;
        button.append(hint);
      }
      if (checked || submenu) button.append(symbol(checked ? "check" : "next"));
      button.onclick = () => {
        if (id === "@back") this.previous();
        else if (submenu) this.show(id.slice(1),label);
        else { this.dismiss(); this.actions.run(id); }
      };
      this.menu.append(button);
    }
    this.menu.hidden = false;
    this.menu.scrollTop = 0;
    const rect = this.point ?? this.anchor!.getBoundingClientRect();
    this.menu.style.left = Math.max(8, Math.min(rect.left, innerWidth - this.menu.offsetWidth - 8)) + "px";
    this.menu.style.top = Math.max(8, Math.min(rect.bottom + 3, innerHeight - this.menu.offsetHeight - 8)) + "px";
    // Keep keyboard navigation inside the replacement menu, including when
    // a recent-files or drafts request finishes. Mouse use keeps editor focus.
    if (hadFocus) {
      const enabled = this.menu.querySelectorAll<HTMLButtonElement>("button:enabled");
      (this.trail.length > 1 ? enabled[1] ?? enabled[0] : enabled[0])?.focus();
    }
  }

  key(event: KeyboardEvent) {
    if (this.menu.hidden) return false;
    const rows = [...this.menu.querySelectorAll<HTMLButtonElement>("button:enabled")];
    const index = rows.indexOf(document.activeElement as HTMLButtonElement);
    switch (event.key) {
      case "Escape": this.dismiss(); break;
      case "ArrowLeft": this.previous(); break;
      case "ArrowDown": case "ArrowUp": case "Tab": {
        const reverse = event.key === "ArrowUp" || event.shiftKey;
        rows[index < 0 ? (reverse ? rows.length - 1 : 0) : (index + (reverse ? -1 : 1) + rows.length) % rows.length]?.focus();
        break;
      }
      case "ArrowRight":
        if (index < 0) rows[0]?.focus();
        else if (rows[index].getAttribute("aria-haspopup") === "menu") rows[index].click();
        break;
      case "Enter": case " ": (rows[index] || rows[0])?.click(); break;
      default: this.dismiss(); return false;
    }
    return true;
  }
}
