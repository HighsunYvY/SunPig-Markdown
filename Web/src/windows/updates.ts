import { invoke } from "./bridge";
import type { Documents } from "./documents";
import logo from "../../../Windows/icons/icon.png?url";
import "./updates.css";

const currentCode = import.meta.env.SUNPIG_RELEASE_CODE;
const currentVersion = "当前版本 " + currentCode;
type Release = { version: string; code: string | null; revision: number; notes: string; size: number | null; date: string | null };
type Progress = { received: number; total: number | null };
const day = 24 * 60 * 60 * 1000;
const lastCheck = "win.lastUpdateCheck", skipped = "win.skippedVersion";
const automatic = () => localStorage.getItem("win.autoUpdate") !== "false";
const detail = (error: unknown) => error instanceof Error ? error.message : String(error);

function releaseName(release: Release) {
  if (!release.code || !/^\d{2}[A-Z][\dA-F]{3}$/.test(release.code)) return "新版本";
  return release.revision > 0 ? release.code + "-r" + release.revision : release.code;
}

function bytes(count: number) {
  if (count < 1024) return count + " B";
  return count < 1024 ** 2 ? (count / 1024).toFixed(1) + " KB" : (count / 1024 ** 2).toFixed(1) + " MB";
}

function button(label: string, action: () => void, primary = false) {
  const item = document.createElement("button");
  item.className = primary ? "sp-action primary" : "sp-action";
  item.textContent = label;
  item.onclick = action;
  return item;
}

export class Updates {
  private downloaded?: Release;
  private background?: Promise<void>;
  private checking?: Promise<Release | null>;
  private timer = 0;
  private notice?: HTMLElement;
  private dialog = document.createElement("dialog");
  private heading = document.createElement("h2");
  private body = document.createElement("p");
  private content = document.createElement("div");
  private actions = document.createElement("footer");

  constructor(private docs: Documents, private available: () => boolean, private message: (text: string) => void) {
    this.dialog.className = "win-confirm win-updates";
    this.heading.id = "win-update-title";
    this.dialog.setAttribute("aria-labelledby", this.heading.id);
    this.heading.ariaLive = "polite";
    this.dialog.append(this.heading, this.body, this.content, this.actions);
  }

  about() {
    if (!this.canOpen()) return;
    const dialog = document.createElement("dialog");
    dialog.className = "win-confirm win-about";
    dialog.ariaLabel = "关于 SunPig Markdown";
    const icon = document.createElement("img");
    icon.src = logo;
    icon.alt = "";
    const title = document.createElement("h2"), tag = document.createElement("p");
    title.textContent = "SunPig Markdown";
    tag.className = "win-release-code";
    tag.textContent = currentCode;
    const actions = document.createElement("footer");
    const close = () => dialog.close();
    const done = button("好", close, true);
    done.autofocus = true;
    const check = button("检查更新…", () => { close(); this.open(); });
    const remove = button("卸载…", () => {
      tag.className = "";
      dialog.ariaLabel = title.textContent = "卸载 SunPig Markdown？";
      tag.textContent = "将先保存当前文稿并退出，再打开卸载向导。卸载会保留文稿、草稿和个人设置。";
      const cancel = button("取消", close);
      const proceed = button("保存并继续", async () => {
        cancel.disabled = proceed.disabled = true;
        dialog.oncancel = event => event.preventDefault();
        try { await this.docs.saveBeforeExit(dialog, "start_uninstall"); }
        catch (error) {
          cancel.disabled = proceed.disabled = false;
          dialog.oncancel = null;
          tag.textContent = detail(error);
          cancel.focus();
        }
      }, true);
      actions.replaceChildren(cancel, proceed);
      cancel.focus();
    });
    remove.classList.add("destructive");
    actions.append(remove, check, done);
    dialog.onclose = () => dialog.remove();
    dialog.append(icon, title, tag, actions);
    document.body.append(dialog);
    dialog.showModal();
  }

  start() {
    window.addEventListener("winOptionsChanged", () => this.schedule());
    window.addEventListener("storage", event => {
      if (event.key === skipped && event.newValue === this.notice?.dataset.version) this.notice.remove();
    });
    this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    if (!automatic()) { this.notice?.remove(); return; }
    if (this.background || this.downloaded) return;
    const elapsed = Date.now() - Number(localStorage.getItem(lastCheck));
    const delay = elapsed >= 0 && elapsed < day ? day - elapsed : 0;
    this.timer = window.setTimeout(() => {
      this.background = this.automaticCheck().catch(() => {}).finally(() => {
        this.background = undefined;
        this.schedule();
      });
    }, Math.max(delay, 12000));
  }

  private async automaticCheck() {
    if (!navigator.locks) return this.checkDaily();
    await navigator.locks.request("sunpig-update", {ifAvailable:true}, async lock => {
      if (lock) await this.checkDaily();
    });
  }

  private async checkDaily() {
    // Check the shared timestamp again inside the lock. A second window may
    // have started at the same time, or woken from sleep with an overdue timer.
    const elapsed = Date.now() - Number(localStorage.getItem(lastCheck));
    if (!automatic() || (elapsed >= 0 && elapsed < day) || this.checking || this.dialog.open ||
        this.downloaded || this.docs.busy || !this.available()) return;
    localStorage.setItem(lastCheck, String(Date.now()));
    const release = await invoke<Release | null>("check_update", {automatic:true});
    if (!release || this.checking || this.dialog.open || !automatic() || localStorage.getItem(skipped) === release.version) return;
    this.notice?.remove();
    const notice = this.notice = document.createElement("aside");
    notice.className = "win-confirm win-update-notice";
    notice.dataset.version = release.version;
    notice.role = "status";
    notice.append("发现更新 · " + releaseName(release), button("查看更新", () => {
      if (this.canOpen()) { notice.remove(); this.offer(release); }
    }, true), button("稍后", () => notice.remove()));
    document.body.append(notice);
    window.setTimeout(() => {
      if (!notice.matches(":hover,:focus-within")) notice.remove();
    }, 24000);
  }

  private canOpen() {
    if (this.dialog.open) return false;
    if (!this.docs.busy && this.available()) return true;
    this.message("请先完成当前操作，再检查更新。");
    return false;
  }

  open() {
    if (!this.canOpen()) return;
    this.notice?.remove();
    if (this.downloaded) return this.confirm(this.downloaded);
    this.show("正在检查更新…", "正在获取最新版本信息。", this.closeButton("关闭"));
    if (this.checking) return;
    this.checking = this.manualCheck();
    void this.checking.then(release => {
      if (!this.dialog.open) return;
      if (release) this.offer(release);
      else this.show("已是最新版本", currentVersion, this.closeButton("好"));
    }).catch(error => {
      if (this.dialog.open) this.show("无法检查更新", detail(error), this.closeButton("关闭"),
        button("重试", () => { this.dialog.close(); this.open(); }, true));
    }).finally(() => { this.checking = undefined; });
  }

  private async manualCheck() {
    await this.background;
    const release = await invoke<Release | null>("check_update", {automatic:false});
    // A manual check during the startup delay also satisfies today's check.
    try { localStorage.setItem(lastCheck, String(Date.now())); }
    catch { /* The manual result is still usable. */ }
    return release;
  }

  private closeButton(label = "稍后") {
    const close = button(label, () => this.dialog.close());
    close.autofocus = true;
    return close;
  }

  private show(title: string, subtitle: string, ...actions: HTMLButtonElement[]) {
    this.heading.textContent = title;
    this.body.textContent = subtitle;
    this.content.replaceChildren();
    this.actions.replaceChildren(...actions);
    this.dialog.oncancel = null;
    if (!this.dialog.isConnected) document.body.append(this.dialog);
    if (!this.dialog.open) this.dialog.showModal();
    // Keep Enter from confirming a restart immediately after a download.
    (actions.find(action => action.autofocus) ?? actions[0] ?? this.dialog).focus();
  }

  private offer(release: Release) {
    const skip = button("跳过此版本", () => {
      try { localStorage.setItem(skipped, release.version); this.dialog.close(); }
      catch { this.body.textContent = "无法记录跳过的版本，请检查本机存储空间。"; }
    });
    const when = release.date ? new Date(release.date) : null;
    const date = when && Number.isFinite(when.getTime()) ? when.toLocaleDateString("zh-CN") : "";
    const meta = [currentVersion, date, release.size ? bytes(release.size) : ""].filter(Boolean).join(" · ");
    this.show("发现更新 · " + releaseName(release), meta, skip, this.closeButton(),
      button("下载更新", () => void this.download(release), true));
    const notes = document.createElement("section");
    notes.className = "win-update-notes";
    notes.tabIndex = 0;
    notes.ariaLabel = "更新说明";
    notes.textContent = release.notes.trim() || "此版本未提供更新说明。";
    this.content.append(notes);
  }

  private async download(release: Release) {
    let cancelled = false, finished = false, timer = 0;
    const cancel = button("取消下载", () => {
      if (cancelled) return;
      cancelled = cancel.disabled = true;
      this.heading.textContent = "正在取消下载…";
      void invoke("cancel_update").catch(error => {
        if (finished) return;
        cancelled = cancel.disabled = false;
        this.heading.textContent = "取消失败，下载仍在继续";
        this.body.textContent = detail(error);
      });
    });
    this.show("正在下载 " + releaseName(release), "正在连接下载服务器…", cancel);
    this.dialog.oncancel = event => { event.preventDefault(); cancel.click(); };
    const progress = document.createElement("progress");
    progress.ariaLabel = "下载进度";
    this.content.append(progress);
    const poll = async () => {
      try {
        const {received, total} = await invoke<Progress>("update_progress");
        if (finished || cancelled) return;
        const size = total || release.size;
        if (size) {
          progress.max = size;
          progress.value = received;
        }
        this.body.textContent = size && received >= size ? "下载完成，正在校验…"
          : bytes(received) + (size ? " / " + bytes(size) + " · " + Math.floor(received / size * 100) + "%" : "");
      } catch { /* The download command reports the final result. */ }
      finally { if (!finished) timer = window.setTimeout(poll, 300); }
    };
    timer = window.setTimeout(poll, 180);
    try {
      await invoke("download_update");
      if (cancelled) {
        await invoke("cancel_update");
        this.offer(release);
      } else {
        this.downloaded = release;
        this.confirm(release);
      }
    } catch (error) {
      if (cancelled) this.offer(release);
      else this.show("下载更新失败", detail(error), this.closeButton(),
        button("重新下载", () => void this.download(release), true));
    } finally {
      finished = true;
      clearTimeout(timer);
    }
  }

  private confirm(release: Release, error?: string) {
    const text = "将先保存当前文稿，再安装更新并重启。请先关闭其他 SunPig Markdown 窗口。";
    this.show(error ? "安装已暂停" : releaseName(release) + " 已就绪", error || text,
      this.closeButton(), button("保存并重启", () => {
        this.show("正在准备安装 " + releaseName(release), "正在保存文稿并准备重启，请稍候。");
        this.dialog.oncancel = event => event.preventDefault();
        void this.docs.saveBeforeExit(this.dialog, "install_update").catch(error => this.confirm(release, detail(error)));
      }, true));
  }
}
