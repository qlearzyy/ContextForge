import { Modal, Notice, Platform, Setting } from "obsidian";
import type { ButtonComponent, SettingDefinitionItem } from "obsidian";
import type TokenSaverPlugin from "./plugin.js";
import { clientLabels, companionRequest, installMessage } from "./mcp-bridge.js";
import type { ClientId, DetectedClient, Operation, Preview } from "./mcp-bridge.js";

const descriptions: Record<string, string> = {
  ready: "Detected. Ready to connect this vault.",
  connected: "Configured for this vault.",
  repair: "Settings or the registration changed. Repair to use the current vault settings.",
  missing: "Client not detected.",
  "needs-cli": "Desktop app detected. Its registration command is unavailable. Install the CLI, then refresh.",
  "needs-launch": "Open Claude Desktop once to set up its profile, then refresh.",
  external: "This registration is outside Token Saver’s control. Review it in the AI client.",
  blocked: "Client settings could not be read. Check for invalid JSON, redirected files, or an outdated client.",
};
const labels: Record<string, string> = {
  ready: "Ready", connected: "Connected", repair: "Needs repair", missing: "Not detected",
  "needs-cli": "CLI needed", "needs-launch": "Open app first", external: "Managed elsewhere", blocked: "Unavailable",
};
const installLinks: Record<ClientId, string> = {
  codex: "https://learn.chatgpt.com/docs/extend/mcp?surface=cli",
  "claude-code": "https://code.claude.com/docs/en/setup",
  "claude-desktop": "https://claude.com/download",
  cursor: "https://cursor.com/downloads",
};

class Approval extends Modal {
  constructor(plugin: TokenSaverPlugin, private readonly preview: Preview, private readonly answer: (approved: boolean) => void) {
    super(plugin.app);
  }

  onOpen() {
    const plan = this.preview;
    const label = plan.operation[0].toUpperCase() + plan.operation.slice(1);
    this.setTitle(label + " " + plan.name);
    const el = this.contentEl;
    el.createEl("p", { text: plan.changeClient
      ? label + " the " + plan.key + " entry " + plan.method + ". Other MCP servers will be preserved."
      : "This action only changes Token Saver’s vault settings." });
    const paths = el.createEl("dl");
    for (const [label, value] of [["Vault", plan.vault], ["Client configuration", plan.file], ["Token Saver configuration", plan.managed]]) {
      paths.createEl("dt", { text: label });
      paths.createEl("dd", { text: value });
    }
    if (plan.operation !== "disconnect") {
      el.createEl("p", { text: "The client can request eligible saved notes from this vault even when Obsidian is closed. The client may send retrieved context to its AI provider." });
      el.createEl("p", { text: "Retrieval mode: " + plan.mode + "." });
      if (plan.rules.length) el.createEl("pre", { text: "Authorized project rules\n" + plan.rules.join("\n") });
      if (plan.folders.length) el.createEl("pre", { text: "Excluded folders\n" + plan.folders.join("\n") });
      if (plan.files.length) el.createEl("pre", { text: "Excluded or sensitive files\n" + plan.files.join("\n") });
      const launch = el.createEl("details");
      launch.createEl("summary", { text: "Server launch details" });
      launch.createEl("pre", { text: [plan.entry.command, ...plan.entry.args].join("\n") });
    }
    if (plan.legacy) el.createEl("p", { text: "An older Token Saver registration is present and will be preserved." });
    el.createEl("p", { text: "Token Saver saves a local backup of existing settings before applying changes." });
    const actions = el.createDiv({ cls: "modal-button-container" });
    actions.createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
    actions.createEl("button", { text: "Approve and " + plan.operation, cls: "mod-cta" }).addEventListener("click", () => {
      this.answer(true);
      this.close();
    });
  }

  onClose() { this.answer(false); }
}

type Controls = Record<Operation | "test", ButtonComponent>;
type Panel = {
  rows: Map<ClientId, { row: Setting; controls: Controls; badge?: HTMLElement }>;
  status?: Setting;
};

export class McpConnections {
  private clients = new Map<ClientId, DetectedClient>();
  private readonly settings: Panel = { rows: new Map() };
  private readonly sidebars = new Set<Panel>();
  private busy = false;
  private message = "";

  constructor(private readonly plugin: TokenSaverPlugin) {}

  definitions(): SettingDefinitionItem {
    return { type: "group", heading: "MCP Connections", items: [
      { name: "Set up Token Saver", desc: "Connect this vault to a local AI client.", render: (row) => {
        this.toolbar(this.settings, row);
        if (!this.message) void this.run(() => this.refresh());
      } },
      ...Object.entries(clientLabels).map(([id, name]) => ({
        name, render: (row: Setting) => this.render(this.settings, row, id as ClientId),
      })),
    ] };
  }

  mountSidebar(details: HTMLDetailsElement) {
    const panel: Panel = { rows: new Map() };
    this.sidebars.add(panel);
    this.toolbar(panel, new Setting(details).setClass("cf-mcp-toolbar"));
    for (const [id, name] of Object.entries(clientLabels)) {
      this.render(panel, new Setting(details).setName(name).setClass("cf-mcp-client"), id as ClientId, true);
    }
    const toggle = () => { if (details.open) void this.run(() => this.refresh()); };
    details.addEventListener("toggle", toggle);
    return () => {
      details.removeEventListener("toggle", toggle);
      this.sidebars.delete(panel);
    };
  }

  private toolbar(panel: Panel, row: Setting) {
    panel.status = row;
    row.descEl.setAttribute("role", "status");
    row.addButton((button) => button.setButtonText("Refresh clients").onClick(() => this.run(() => this.refresh())));
    row.addButton((button) => button.setButtonText("Installation guide").onClick(() => this.guide()));
    this.paint();
  }

  private render(panel: Panel, row: Setting, id: ClientId, compact = false) {
    const badge = compact ? row.nameEl.createSpan({ cls: "cf-mcp-badge" }) : undefined;
    const controls = {} as Controls;
    const button = (key: keyof typeof controls, text: string, operation?: Operation) => row.addButton((component) => {
      controls[key] = component.setButtonText(text).onClick(() => this.run(async () => {
        if (operation) await this.change(id, operation);
        else {
          const result = await companionRequest(this.plugin, { action: "test", client: id });
          this.message = result.message ?? "Connection test passed.";
          new Notice(this.message);
        }
      }));
    });
    button("connect", "Connect", "connect");
    button("repair", "Repair", "repair");
    button("test", "Test connection");
    button("disconnect", "Disconnect", "disconnect");
    panel.rows.set(id, { row, controls, badge });
    this.paint();
  }

  private paint() {
    for (const panel of [this.settings, ...this.sidebars]) this.paintPanel(panel);
  }

  private paintPanel(panel: Panel) {
    panel.status?.setDesc(this.message || "Connect this vault to a local AI client.");
    for (const [id, { row, badge, controls }] of panel.rows) {
      const state = this.clients.get(id);
      const status = state?.status;
      const desc = (status ? descriptions[status] ?? "Refresh to check this connection." : "Refresh clients to check this connection.") +
        (state?.legacy ? " Existing legacy registration kept." : "");
      if (badge) {
        badge.setText(status ? labels[status] ?? "Unknown" : this.busy ? "Checking…" : "Unchecked");
        badge.dataset.status = status ?? "unchecked";
        badge.title = desc;
      }
      if (status === "missing" || status === "needs-cli") {
        const fragment = createFragment();
        if (!badge || status === "needs-cli") fragment.append(desc + " ");
        fragment.createEl("a", { text: "Installation help", href: installLinks[id] });
        row.setDesc(fragment);
      } else row.setDesc(!badge || state?.legacy || status === "blocked" || status === "external" || status === "needs-launch" ? desc : "");
      const available = { connect: status === "ready", repair: status === "repair", test: status === "connected",
        disconnect: status === "connected" || status === "repair" };
      for (const key of Object.keys(controls) as (keyof Controls)[]) {
        controls[key].setDisabled(this.busy || !available[key]);
        if (badge) controls[key].buttonEl.hidden = !available[key];
      }
    }
  }

  private async run(action: () => Promise<void>) {
    if (this.busy) return;
    this.busy = true;
    this.paint();
    try { await action(); }
    catch (error) {
      this.message = error instanceof Error ? error.message : "Token Saver could not finish this action.";
      new Notice(this.message);
    } finally { this.busy = false; this.paint(); }
  }

  private async refresh() {
    this.message = "Checking installed clients…";
    this.clients.clear();
    this.paint();
    const result = await companionRequest(this.plugin, { action: "status" });
    this.clients = new Map(result.clients?.map((client) => [client.id, client]));
    this.message = result.desktopDetection ? "" : "Update the companion for improved desktop app detection.";
  }

  private async change(client: ClientId, operation: Operation) {
    const args = { client, operation };
    const { preview } = await companionRequest(this.plugin, { action: "preview", ...args });
    if (!preview) throw new Error("The configuration preview is unavailable. Refresh clients and retry.");
    if (!await new Promise<boolean>((resolve) => new Approval(this.plugin, preview, resolve).open())) return;
    const result = await companionRequest(this.plugin, { action: "apply", ...args, approval: preview.approval });
    await this.refresh();
    this.message = (result.message ?? "Connection updated.") + (result.backup ? " Backup: " + result.backup : "");
    new Notice(result.message ?? "Connection updated.");
  }

  private guide() {
    const modal = new Modal(this.plugin.app);
    modal.setTitle("Install the Token Saver companion");
    const el = modal.contentEl;
    el.createEl("p", { text: installMessage });
    const steps = el.createEl("ol");
    const node = steps.createEl("li");
    node.createSpan({ text: "If needed, install " });
    node.createEl("a", { text: "Node.js 22.20 or newer with npm", href: "https://nodejs.org/en/download" });
    node.createSpan({ text: "." });
    const release = steps.createEl("li");
    const version = encodeURIComponent(this.plugin.manifest.version);
    release.createEl("a", { text: "Download the companion source ZIP", href:
      "https://github.com/qlearzyy/ContextForge/releases/download/" + version + "/token-saver-" + version + "-source.zip" });
    release.createSpan({ text: " and extract it." });
    const launch = steps.createEl("li");
    launch.createSpan({ text: Platform.isWin || Platform.isMacOS ? "In the extracted folder, open " : "In the extracted folder, run " });
    launch.createEl("code", { text: Platform.isWin ? "Install MCP Companion.cmd" :
      Platform.isMacOS ? "Install MCP Companion.command" : "node scripts/install-mcp-companion.mjs" });
    launch.createSpan({ text: "." });
    steps.createEl("li", { text: "Select Refresh clients after installation." });
    modal.open();
  }
}
