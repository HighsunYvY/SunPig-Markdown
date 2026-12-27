import { invoke } from "./bridge";
import { symbol } from "./symbols";
import "./integration.css";

const states = {
  missing: "未添加", installed: "已安装", update: "可更新", newer: "本机版本较新",
  modified: "文件有变化", unmanaged: "已有同名目录", unavailable: "路径被占用",
};
type Entry = {
  skill: "sunpig-markdown" | "sunpig-graphics";
  state: keyof typeof states;
  version: string | null;
  legacy: boolean;
};
type Status = {
  revision: string;
  version: string;
  entries: Entry[];
  offer: "install" | "update" | null;
};
const example = "请用 $sunpig-markdown 和 $sunpig-graphics 把已有实验结果整理成一份报告。保留原始数据，生成图表并核对数值与引用。";

function element<K extends keyof HTMLElementTagNameMap>(tag: K, text = "", style = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = style;
  return node;
}

function button(label: string, click: () => void, style = "sp-action") {
  const node = element("button", label, style);
  node.type = "button";
  node.onclick = click;
  return node;
}

function skillRow(item: Entry) {
  const writing = item.skill === "sunpig-markdown";
  const row = element("li");
  const detail = element("div");
  detail.append(element("strong", writing ? "文稿与排版" : "科学图表"), element("code", "$" + item.skill),
    element("p", writing ? "撰写报告，检查扩展语法和交叉引用。" : "整理实验数据，绘制图表并核对读数。"));
  const value = element("div", item.legacy ? "旧目录有同名项" : states[item.state], "skill-state");
  if (item.state === "installed" && !item.legacy) value.prepend(symbol("check"));
  if (item.version) value.append(element("p", item.version));
  row.append(symbol(writing ? "paper" : "chart"), detail, value);
  return row;
}

function warning(entries: Entry[]) {
  if (entries.some(item => item.legacy))
    return "%USERPROFILE%\\.codex\\skills 中已有同名项。请先核对旧目录，再重新检查。SunPig 会保留旧目录中的文件。";
  if (entries.some(item => ["modified", "unmanaged", "unavailable"].includes(item.state)))
    return "同名目录有本地改动或由其他方式管理。请先备份并移走冲突项，再重新检查。SunPig 会保留这些文件。";
  if (entries.some(item => item.state === "newer"))
    return "本机技能版本高于随附版本。请保留现有技能，或用较新的 SunPig 管理。";
  return "";
}

function offerLabel({ offer, entries, version }: Status) {
  if (offer === "install") return "安装两项技能";
  if (entries.some(item => item.state === "missing"))
    return entries.some(item => item.state === "update") ? "更新并补齐" : "补装缺少的技能";
  return "更新至 " + version;
}

function copyButton() {
  const copy = button("复制示例", async () => {
    try {
      await navigator.clipboard.writeText(example);
      copy.textContent = "已复制";
      window.setTimeout(() => { copy.textContent = "复制示例"; }, 2000);
    } catch {
      copy.replaceWith(element("span", example));
    }
  });
  copy.title = example;
  return copy;
}

export function showIntegration() {
  if (document.querySelector(".win-integration[open]")) return;
  const dialog = element("dialog", "", "win-confirm win-integration");
  dialog.setAttribute("aria-labelledby", "win-codex-title");
  const header = element("header");
  const title = element("h2", "在 Codex 中使用 SunPig");
  title.id = "win-codex-title";
  const version = element("span");
  const refresh = button("", () => perform(), "sp-tool");
  refresh.append(symbol("refresh"));
  refresh.title = "重新检查用户技能";
  refresh.setAttribute("aria-label", refresh.title);
  header.append(title, version, refresh);

  const content = element("div");
  const notice = element("div", "", "skill-notice");
  notice.setAttribute("role", "status");
  const footer = element("footer");
  const done = button("完成", () => dialog.close());
  dialog.append(header, content, notice, footer);
  let applying = false;
  let cancelRemoval: (() => void) | undefined;

  function render(status?: Status, error = "", confirm = false) {
    cancelRemoval = undefined;
    version.textContent = status ? "随附版本 " + status.version : "";
    refresh.disabled = confirm;
    content.replaceChildren();
    notice.replaceChildren();
    footer.replaceChildren(done);
    done.disabled = false;
    if (error) notice.append(element("div", error, "skill-warning"));
    if (!status) return;

    const { entries, offer } = status;
    const removable = entries.filter(item => item.version).map(item => item.skill);
    const list = element("ul");
    list.append(...entries.map(skillRow));
    content.append(element("div", "安装到当前账户后，Codex 可以在不同项目中按需使用这两项技能。"),
      list, element("p", "用户技能目录　%USERPROFILE%\\.agents\\skills"));
    if (confirm) {
      notice.replaceChildren(element("strong", "从当前账户移除技能？"),
        element("div", "只移除 SunPig 安装且未经改动的 " + removable.join("、") +
          "。保留你的文稿、数据、独立插件和其他技能。"));
      cancelRemoval = () => { render(status, error); done.focus(); };
      const cancel = button("取消", cancelRemoval);
      footer.replaceChildren(cancel, button("移除", () => perform(status, "remove"), "sp-action skill-delete"));
      cancel.focus();
      return;
    }

    const problem = warning(entries);
    if (!error && problem) notice.append(element("div", problem, "skill-warning"));
    else if (!error && !offer) {
      const row = element("div", "若技能尚未出现，请重启 Codex。", "skill-copy");
      row.append(copyButton());
      notice.append(row);
    } else if (!error) {
      notice.append("仅从应用离线安装。已使用 SunPig 独立插件时，无需重复安装。",
        element("p", "不使用 Codex 时，仍可完整使用编辑、绘图和导出功能。"));
    }
    if (removable.length) {
      footer.prepend(button(removable.length === 2 ? "移除两项技能…" : "移除一项技能…",
        () => render(status, error, true), "sp-action skill-delete"));
    }
    if (offer) footer.append(button(offerLabel(status), () => perform(status, offer), "sp-action primary"));
  }

  async function perform(status?: Status, action?: "install" | "update" | "remove") {
    cancelRemoval = undefined;
    applying = !!action;
    refresh.disabled = true;
    done.disabled = applying;
    footer.replaceChildren(done);
    notice.textContent = applying ? "正在应用更改…" : "正在检查用户技能…";
    try {
      const result = action && status
        ? await invoke<Status>("codex_apply", { revision: status.revision, action })
        : await invoke<Status>("codex_status");
      render(result);
    } catch (error) {
      const latest = action ? await invoke<Status>("codex_status").catch(() => undefined) : undefined;
      render(latest, String(error));
    } finally {
      applying = false;
      if (dialog.open) done.focus();
    }
  }

  dialog.oncancel = event => {
    if (applying || cancelRemoval) event.preventDefault();
    cancelRemoval?.();
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  void perform();
}
