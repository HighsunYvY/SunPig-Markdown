import type { Text } from "@codemirror/state";
import { readBase64, type Attachment } from "../attachments";
import { editor, frame, invoke, view } from "./bridge";
import { exportHTML } from "./offline";

type Doc = {text: string; name: string; path: string | null; projectRoot?: string; recovered: boolean; privateDraft: boolean; settings?: unknown; pendingImages?: boolean};
type Draft = {id: string; name: string; modified: number | null};
type Manifest = Awaited<ReturnType<typeof import("../files").manifest>>;
const rememberExport = () => localStorage.getItem("win.rememberExport") === "true";
type Events = {
  loaded(document: Doc, project?: boolean): void;
  renamed(path: string): void;
  title(): void;
  message(text: string): void;
  canSwitch(owner?: HTMLDialogElement): boolean;
  draftSettings(): unknown;
};

function confirmChange(title: string, detail: string, accept: string, discard = "",
                       {cancel = "取消", option}: {cancel?:string; option?:HTMLElement} = {}) {
  return new Promise<string>(resolve => {
    const box = document.createElement("dialog");
    box.className = "win-confirm";
    const heading = document.createElement("h2"), body = document.createElement("p");
    heading.id = "win-confirm-title";
    box.setAttribute("aria-labelledby", heading.id);
    heading.textContent = title;
    body.textContent = detail;
    const choices = document.createElement("footer");
    for (const [id, label] of [["discard", discard], ["cancel", cancel], ["accept", accept]]) {
      if (!label) continue;
      const button = document.createElement("button");
      button.className = "sp-action" + (id === "accept" ? " primary" : "");
      if (id === "discard") button.classList.add("destructive");
      button.textContent = label;
      button.autofocus = id === "accept";
      button.onclick = () => box.close(id);
      choices.append(button);
    }
    box.onclose = () => { box.remove(); resolve(box.returnValue || "cancel"); };
    box.append(heading, body);
    if (option) box.append(option);
    box.append(choices);
    document.body.append(box);
    box.showModal();
  });
}

async function chooseAssets(manifest: Manifest, pack: boolean, privateDraft: boolean) {
  const count = new Set(manifest.links.filter(path =>
    pack || !privateDraft || !path.startsWith("attachments/"))).size;
  if (!count && !manifest.charts.length) return false;
  const detail = [pack ? "文稿包会包含正文和本地图片。" : "另存到其他目录时会复制本地图片。",
    manifest.charts.length ? "图表引用的 " + new Set(manifest.charts).size +
      " 份数据会整份复制，分享前请检查图表中未显示的列。" : "",
    count ? "未复制的附件会保留原链接，在新目录中可能无法打开。" : ""].join("");
  const option = document.createElement("label");
  option.className = "win-copy-option";
  const include = document.createElement("input");
  include.type = "checkbox";
  option.append(include, "一并复制 " + count + " 个本地附件");
  const choice = await confirmChange(pack ? "导出文稿包" : "另存文稿和引用文件", detail,
    "选择保存位置…", "", {option: count ? option : undefined});
  return choice === "accept" ? include.checked : null;
}

export class Documents {
  name = "未命名.md";
  path: string | null = null;
  dirty = false;
  auto = localStorage.getItem("win.autosave") === "true";
  busy = false;
  private exiting = false;
  private autoPaused = false;
  // A recovered copy can still use the original document's resource folder.
  private privateDraft = true;
  private pendingImages = false;
  private saved: Text | null = null;
  private timer = 0;
  private revision = 0;
  private writes: Promise<void> = Promise.resolve();
  private workspace = document.getElementById("workspace")!;
  constructor(private events: Events) {}

  private title() {
    this.events.title();
    const label = (this.dirty ? "• " : "") + this.name + " — SunPig Markdown";
    document.title = label;
    void frame.setTitle(label).catch(e => this.events.message(String(e)));
  }

  private load(doc: Doc, project = false) {
    clearTimeout(this.timer);
    this.name = doc.name;
    this.path = doc.path;
    this.privateDraft = doc.privateDraft;
    this.dirty = doc.recovered;
    this.pendingImages = !!doc.pendingImages;
    this.autoPaused = false;
    this.revision++;
    this.events.loaded(doc, project);
    // A recovered copy has no saved baseline until the user chooses a file.
    this.saved = doc.recovered ? null : view().state.doc;
    this.title();
    if (this.dirty) this.schedule();
  }

  async start() {
    this.busy = true;
    const doc = await this.initialDocument();
    // A display error must never replace a recovered draft with an empty one.
    this.load(doc);
    this.unlock();
  }

  private async initialDocument(): Promise<Doc> {
    try {
      const startup = await invoke<Doc | null>("open_document", {source: "startup"});
      if (startup) return startup;
      for (const draft of await invoke<Draft[]>("list_drafts")) {
        const time = draft.modified == null ? "" : "草稿保存于 " + new Date(draft.modified).toLocaleString("zh-CN") + "。";
        const choice = await confirmChange("恢复「" + draft.name + "」？",
          time + "恢复会打开独立副本，原文件保留。稍后也可从文稿菜单恢复。",
          "恢复副本", "删除草稿…", {cancel: "稍后"});
        if (choice === "cancel") continue;
        if (choice === "accept") return await invoke<Doc>("recover_draft", {id: draft.id});
        const confirm = await confirmChange("删除「" + draft.name + "」的草稿？",
          time + "草稿及其中的临时图片和附件会一起删除，删除后无法恢复。",
          "保留", "删除草稿", {cancel: ""});
        if (confirm === "discard") await invoke("discard_draft", {id: draft.id});
      }
    } catch (error) {
      this.events.message(String(error));
    }
    return invoke<Doc>("new_document");
  }

  private atSavedText() {
    return this.saved !== null && this.saved.eq(view().state.doc);
  }

  private recordSave(snapshot: Text, result: Doc) {
    // An autosave can finish after another edit or an undo. Compare the
    // current editor with the snapshot that actually reached disk.
    this.saved = snapshot;
    this.privateDraft = result.privateDraft;
    this.pendingImages = !!result.pendingImages;
    this.dirty = !this.atSavedText();
    if (this.dirty) this.schedule();
    else clearTimeout(this.timer);
  }

  change() {
    const revision = ++this.revision;
    const dirty = !this.atSavedText();
    if (this.dirty !== dirty) { this.dirty = dirty; this.title(); }
    if (dirty) return this.schedule();
    clearTimeout(this.timer);
    this.writes = this.writes.then(async () => {
      if (!this.dirty && revision === this.revision) await invoke("clear_draft_record");
    }).catch(error => this.events.message(String(error)));
  }

  syncOptions() {
    const enabled = localStorage.getItem("win.autosave") === "true";
    if (this.auto === enabled) return;
    this.auto = enabled;
    this.autoPaused = false;
    if (this.dirty) this.schedule();
  }

  private schedule() {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (!this.dirty) return;
      if (this.busy || view().compositionStarted || !this.events.canSwitch()) return this.schedule();
      const revision = this.revision;
      const auto = this.auto && !!this.path && !this.autoPaused;
      this.writes = this.writes.then(async () => {
        if (this.busy || revision !== this.revision || !this.dirty) return;
        const snapshot = view().state.doc;
        const text = snapshot.toString();
        await invoke("write_draft", {text, settings: this.events.draftSettings()});
        if (auto && this.auto && !this.autoPaused && revision === this.revision && !this.busy && this.events.canSwitch()) {
          try {
            const manifest = this.pendingImages && text.includes("images/") ? await editor().files("manifest") : undefined;
            if (revision !== this.revision || this.busy) return;
            const saved = await invoke<Doc | null>("save_document", {text, saveAs: false, manifest});
            if (saved) { this.recordSave(snapshot, saved); this.title(); }
          } catch (error) {
            this.autoPaused = true;
            this.events.message("已保留草稿，自动保存暂停。请手动保存或另存为。" + String(error));
          }
        }
      }).catch(error => this.events.message(String(error)));
    }, 1100);
  }

  private unlock() {
    this.workspace.inert = this.busy = false;
    if (document.activeElement === document.body && !["read", "pdf"].includes(document.documentElement.dataset.mode!))
      view().focus();
  }

  // A switch, Save As or close owns the document until its native dialog
  // finishes. Wait for any in-flight autosave before changing the file root.
  async exclusive(work: () => Promise<unknown>) {
    if (this.busy) return;
    try { await this.withDocument(work); }
    catch (error) { this.events.message(String(error)); }
  }

  private async withDocument(work: () => Promise<unknown>, owner?: HTMLDialogElement) {
    const ready = () => !view().compositionStarted && this.events.canSwitch(owner);
    if (this.busy || !ready()) throw Error("请先完成当前输入或图片导入。");
    this.workspace.inert = this.busy = true;
    try {
      await editor().finishEditing();
      await this.writes;
      if (!ready()) throw Error("请先完成当前输入或图片导入。");
      await work();
    }
    finally { if (!this.exiting) this.unlock(); }
  }

  private async persist(saveAs: boolean) {
    const revision = this.revision;
    const snapshot = view().state.doc;
    const text = snapshot.toString();
    const copy = saveAs || !this.path;
    const manifest = copy || (this.pendingImages && text.includes("images/")) ? await editor().files("manifest") : undefined;
    if (revision !== this.revision) throw Error("文稿已更改，请重新保存。");
    const attachments = copy && manifest ? await chooseAssets(manifest, false, this.privateDraft) : undefined;
    if (attachments === null) return false;
    const result = await invoke<Doc | null>("save_document", {text, saveAs, manifest, attachments});
    if (!result?.path) return false;
    const renamed = this.path !== result.path;
    this.path = result.path;
    this.autoPaused = false;
    this.name = result.name;
    this.recordSave(snapshot, result);
    if (renamed) {
      this.events.renamed(result.path);
      editor().refreshResources();
    }
    this.title();
    if (this.dirty) {
      this.events.message("已保存之前的版本，最新修改仍在编辑器中。请再次保存。");
      return false;
    }
    return true;
  }

  save(as = false) { return this.exclusive(() => this.persist(as)); }

  saveBeforeExit(dialog: HTMLDialogElement, action: "install_update" | "start_uninstall") {
    return this.withDocument(async () => {
      if ((this.dirty || !this.atSavedText()) && !await this.persist(false))
        throw Error("文稿尚未保存，操作已暂停。");
      await this.writes;
      if (!dialog.open || this.dirty || !this.atSavedText() || !this.events.canSwitch(dialog))
        throw Error("文稿仍有变化，请完成编辑后重试。");
      await invoke(action, action === "install_update" ? {reopen: this.path} : {});
      // Native exit is asynchronous. Keep edits locked until the window closes.
      this.exiting = true;
    }, dialog);
  }

  private async mayLeave() {
    if (!this.dirty) return true;
    const choice = await confirmChange("保存对「" + this.name + "」的更改？",
      "如果放弃更改，未保存的内容和本篇草稿会一起删除。", "保存", "放弃更改");
    return choice === "discard" || (choice === "accept" && await this.persist(false));
  }

  open(source?: "project" | "link" | "new" | "draft" | "recent", path?: string, separate = false) {
    return this.exclusive(async () => {
      if (source === "project" && path && (separate || this.dirty)) {
        await invoke("open_project_window", {path});
        return;
      }
      if (!await this.mayLeave()) return;
      const doc = source === "new" ? await invoke<Doc>("new_document")
        : source === "draft" ? await invoke<Doc>("recover_draft", {id: path})
        : await invoke<Doc | null>("open_document", {source, path});
      if (doc) this.load(doc, source === "project");
    });
  }

  drafts() { return invoke<Draft[]>("list_drafts"); }
  recent() { return invoke<{id:string; name:string; path:string}[]>("list_recent"); }

  close() {
    return this.exclusive(async () => {
      if (!await this.mayLeave()) return;
      await invoke("discard_draft");
      await frame.destroy();
    });
  }

  html() {
    return this.exclusive(async () => {
      const html = await exportHTML(await editor().files("offline"));
      if (await invoke("export_html", {html, name: this.name, remember: rememberExport()}))
        this.events.message("已导出离线 HTML。");
    });
  }

  project() {
    return this.exclusive(async () => {
      const text = view().state.doc.toString();
      const manifest = await editor().files("manifest");
      const attachments = await chooseAssets(manifest, true, this.privateDraft);
      if (attachments === null) return;
      if (await invoke("export_project", {text, manifest, attachments, remember: rememberExport()}))
        this.events.message("已导出文稿包。");
    });
  }

  drop(files: File[], x: number, y: number) {
    return this.exclusive(async () => {
      if (files.length > 50 || files.some(file => file.size > 128 * 1024 * 1024))
        throw Error("每次最多插入 50 个附件，单个附件最多 128 MiB。");
      if (await confirmChange("插入 " + files.length + " 个文件链接？",
        "文件将复制到文稿的 attachments 文件夹，正文使用相对路径。", "复制并插入") !== "accept") return;
      const entries: Attachment[] = [];
      try {
        for (const file of files) {
          const encoded = await readBase64(file, "读取「" + file.name + "」失败。");
          entries.push(await invoke("import_attachment", {name: file.name, encoded}));
        }
      } finally {
        if (entries.length) await editor().addLinks(entries, x, y);
      }
    });
  }
}
