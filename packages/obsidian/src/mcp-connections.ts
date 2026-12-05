import { Modal, Notice } from "obsidian";
import type { ButtonComponent, Setting, SettingDefinitionItem } from "obsidian";
import type TokenSaverPlugin from "./plugin.js";
import { clientLabels, companionRequest, installMessage } from "./mcp-bridge.js";
import type { ClientId, DetectedClient, Operation, Preview } from "./mcp-bridge.js";

const descriptions: Record<string, string> = {
  ready: "Detected. Ready to connect this vault.",
  connected: "Configured for this vault.",
  repair: "Settings or the registration changed. Repair to use the current vault settings.",
  missing: "Client or its command-line tool was not detected.",
  external: "This registration is outside Token Saver’s control. Review it in the AI client.",
  blocked: "Client settings could not be read. Check for invalid JSON, redirected files, or an outdated client.",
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

export class McpConnections {
  private clients = new Map<ClientId, DetectedClient>();
  private rows = new Map<ClientId, { row: Setting; connect: ButtonComponent; repair: ButtonComponent; test: ButtonComponent; disconnect: ButtonComponent }>();
  private status?: Setting;
  private requested = false;
  private busy = false;
  private message = "";

  constructor(private readonly plugin: TokenSaverPlugin) {}

  definitions(): SettingDefinitionItem {
    return { type: "group", heading: "MCP Connections", items: [
      { name: "Set up Token Saver", desc: "Connect this vault to a local AI client.", render: (row) => {
        this.status = row;
        row.addButton((button) => button.setButtonText("Refresh clients").onClick(() => this.run(() => this.refresh())));
        row.addButton((button) => button.setButtonText("Installation guide").onClick(() => this.guide()));
        this.paint();
        if (!this.requested) {
          this.requested = true;
          void this.run(() => this.refresh());
        }
      } },
      ...Object.entries(clientLabels).map(([id, name]) => ({
        name, render: (row: Setting) => this.render(row, id as ClientId),
      })),
    ] };
  }

  private render(row: Setting, id: ClientId) {
    const controls = {} as { connect: ButtonComponent; repair: ButtonComponent; test: ButtonComponent; disconnect: ButtonComponent };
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
    this.rows.set(id, { row, ...controls });
    this.paint();
  }

  private paint() {
    this.status?.setDesc(this.message || "Connect this vault to a local AI client.");
    for (const [id, buttons] of this.rows) {
      const state = this.clients.get(id);
      const status = state?.status;
      const desc = (status ? descriptions[status] : "Refresh clients to check this connection.") +
        (state?.legacy ? " Existing legacy registration kept." : "");
      if (status === "missing") {
        const fragment = createFragment();
        fragment.append(desc + " ");
        fragment.createEl("a", { text: "Installation help", href: installLinks[id] });
        buttons.row.setDesc(fragment);
      } else buttons.row.setDesc(desc);
      buttons.connect.setDisabled(this.busy || status !== "ready");
      buttons.repair.setDisabled(this.busy || status !== "repair");
      buttons.test.setDisabled(this.busy || status !== "connected");
      buttons.disconnect.setDisabled(this.busy || status !== "connected" && status !== "repair");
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
    this.message = "Choose a client to connect. Use Repair after changing this vault’s settings.";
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
    node.createEl("a", { text: "Install Node.js with npm", href: "https://nodejs.org/en/download" });
    const release = steps.createEl("li");
    release.createSpan({ text: "Download and extract the source ZIP for this plugin version from " });
    release.createEl("a", { text: "Token Saver releases", href: "https://github.com/qlearzyy/ContextForge/releases" });
    release.createSpan({ text: "." });
    steps.createEl("li", { text: "Open Install MCP Companion.cmd on Windows or Install MCP Companion.command on macOS. On Linux, run node scripts/install-mcp-companion.mjs from the extracted folder." });
    steps.createEl("li", { text: "Return here and select Refresh clients." });
    modal.open();
  }
}
