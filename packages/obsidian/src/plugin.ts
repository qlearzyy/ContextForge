import { join, resolve } from "node:path";
import { FileSystemAdapter, MarkdownView, Notice, Plugin } from "obsidian";
import type { TAbstractFile } from "obsidian";
import type { SectionLocation } from "@contextforge/engine";
import { WorkerClient } from "./worker-client.js";
import type { Command, CommandMap, WorkspaceStatus } from "./protocol.js";
import { defaults, loadSettings } from "./settings.js";
import type { Settings } from "./settings.js";
import { ContextForgeView, VIEW_TYPE } from "./view.js";
import { ContextForgeSettings } from "./settings-tab.js";

export default class ContextForgePlugin extends Plugin {
  settings: Settings = defaults;
  status: WorkspaceStatus | null = null;
  revision = 0;
  modelReady = false;
  private worker?: WorkerClient;
  private starting?: Promise<WorkerClient>;
  private timer?: number;
  private active = false;
  private saveQueue = Promise.resolve();
  private refreshing?: { generation: number; request: Promise<WorkspaceStatus> };

  async onload() {
    this.active = true;
    this.settings = loadSettings(await this.loadData());
    this.registerView(VIEW_TYPE, (leaf) => new ContextForgeView(leaf, this));
    this.addRibbonIcon("list-filter", "Open ContextForge", () => {
      void this.open().catch((error: unknown) => this.notice(error));
    });
    this.addCommand({ id: "open-sidebar", name: "Open sidebar", callback: () => { void this.open().catch((error: unknown) => this.notice(error)); } });
    this.addCommand({ id: "refresh-index", name: "Refresh index", callback: () => { void this.refresh().catch((error: unknown) => this.notice(error)); } });
    this.addSettingTab(new ContextForgeSettings(this.app, this));
    const changed = (file: TAbstractFile, oldPath?: string) => {
      const markdown = (path: string) => /\.(?:md|markdown)$/i.test(path);
      if (!markdown(file.path) && !(oldPath && markdown(oldPath)) && !("children" in file)) return;
      this.invalidate();
      if (this.settings.automatic === "on-change") this.scheduleRefresh();
    };
    this.registerEvent(this.app.vault.on("create", changed));
    this.registerEvent(this.app.vault.on("modify", changed));
    this.registerEvent(this.app.vault.on("delete", changed));
    this.registerEvent(this.app.vault.on("rename", changed));
    this.app.workspace.onLayoutReady(() => {
      if (this.active && this.settings.automatic !== "manual") this.scheduleRefresh();
    });
  }

  onunload() {
    this.active = false;
    this.revision++;
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.worker?.close();
  }

  async onExternalSettingsChange() {
    const next = loadSettings(await this.loadData());
    if (JSON.stringify(this.settings) === JSON.stringify(next)) return;
    const policyChanged = (["excludeFiles", "excludeFolders", "sensitiveFiles"] as const)
      .some((key) => JSON.stringify(this.settings[key]) !== JSON.stringify(next[key]));
    this.settings = next;
    this.invalidate();
    if (policyChanged || this.settings.automatic !== "manual") this.scheduleRefresh();
  }

  private async getClient() {
    if (!this.active) throw new Error("ContextForge is inactive.");
    if (!this.worker?.alive) {
      const adapter = this.app.vault.adapter;
      if (!(adapter instanceof FileSystemAdapter)) throw new Error("ContextForge needs a local desktop vault.");
      const root = adapter.getBasePath();
      const pluginDir = this.manifest.dir ?? join(this.app.vault.configDir, "plugins", this.manifest.id);
      this.starting ??= WorkerClient.start(resolve(root, pluginDir, "main.js"), root, this.app.vault.configDir)
        .then((worker) => {
          if (!this.active) {
            worker.close();
            throw new Error("ContextForge is inactive.");
          }
          return this.worker = worker;
        }).finally(() => { this.starting = undefined; });
      return this.starting;
    }
    return this.worker;
  }

  async run<K extends Command>(command: K, payload: CommandMap[K]["payload"]): Promise<CommandMap[K]["result"]> {
    const settings = this.settings;
    return (await this.getClient()).request(command, settings, payload);
  }

  async open() {
    const workspace = this.app.workspace;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE)[0];
    if (!leaf) {
      const right = workspace.getRightLeaf(false);
      if (!right) throw new Error("The right sidebar is unavailable.");
      await right.setViewState({ type: VIEW_TYPE, active: true });
      leaf = right;
    }
    await workspace.revealLeaf(leaf);
  }

  private views() {
    return this.app.workspace.getLeavesOfType(VIEW_TYPE).map((leaf) => leaf.view)
      .filter((view): view is ContextForgeView => view instanceof ContextForgeView);
  }

  async update<K extends keyof Settings>(key: K, value: Settings[K]) {
    const next = { ...this.settings, [key]: value };
    this.settings = next;
    this.invalidate();
    if (key === "automatic" && this.timer !== undefined) {
      window.clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (this.settings.automatic !== "manual" ||
      key === "excludeFiles" || key === "excludeFolders" || key === "sensitiveFiles") this.scheduleRefresh();
    this.saveQueue = this.saveQueue.catch(() => undefined).then(() => this.saveData(next));
    await this.saveQueue;
  }

  invalidate() {
    this.revision++;
    for (const view of this.views()) view.invalidate();
  }

  private scheduleRefresh() {
    if (this.timer !== undefined) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = undefined;
      if (this.active) void this.refresh().catch(() => undefined);
    }, 750);
  }

  async refresh() {
    const generation = this.revision;
    if (this.refreshing?.generation === generation) return this.refreshing.request;
    const request = this.run("refresh", undefined);
    this.refreshing = { generation, request };
    for (const view of this.views()) view.showIndex("Indexing…");
    try {
      const result = await request;
      if (this.active && generation === this.revision) {
        this.status = result;
        for (const view of this.views()) view.showIndex();
      }
      return result;
    } catch (error) {
      if (this.active && generation === this.revision) {
        for (const view of this.views()) view.showIndex(error instanceof Error ? error.message : "Index refresh failed.", true);
      }
      throw error;
    } finally {
      if (this.refreshing?.request === request) this.refreshing = undefined;
    }
  }

  async openCitation(source: SectionLocation) {
    const revision = this.revision;
    if (!await this.run("citation", source) || revision !== this.revision) {
      throw new Error("This source is unavailable or changed. Search again to review fresh citations.");
    }
    const file = this.app.vault.getFileByPath(source.sourcePath);
    if (!file) throw new Error("The source note has moved or was removed.");
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file, { active: true, eState: { line: Math.max(0, source.startLine - 1) } });
    if (leaf.view instanceof MarkdownView && leaf.view.getMode() === "source" && source.startLine > 0) {
      leaf.view.editor.setCursor({ line: source.startLine - 1, ch: Math.max(0, (source.startColumn ?? 1) - 1) });
    }
  }

  async clearCache(kind: "embeddings" | "all") {
    this.invalidate();
    this.status = await this.run("clearCache", kind);
    for (const view of this.views()) view.showIndex();
  }

  notice(error: unknown) {
    new Notice(error instanceof Error ? error.message : "ContextForge could not finish this action.");
  }
}
