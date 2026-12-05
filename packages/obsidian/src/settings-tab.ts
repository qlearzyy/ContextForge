import { Notice, PluginSettingTab } from "obsidian";
import type { App, Setting, SettingDefinitionItem, SettingDefinitionRender } from "obsidian";
import type TokenSaverPlugin from "./plugin.js";
import { automaticModes, exactNote, isOption, lines, modes, parseBudget, presets } from "./settings.js";
import type { Settings } from "./settings.js";
import { McpConnections } from "./mcp-connections.js";

export class TokenSaverSettings extends PluginSettingTab {
  private readonly connections: McpConnections;
  constructor(app: App, private readonly plugin: TokenSaverPlugin) {
    super(app, plugin);
    this.connections = new McpConnections(plugin);
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    return [
      { type: "group", heading: "About Token Saver", items: [
        { name: "Official source and releases", render: (row) => {
          const description = createFragment();
          description.append("Created and maintained by qlearzyy. ");
          description.createEl("a", { text: "qlearzyy/ContextForge on GitHub", href: "https://github.com/qlearzyy/ContextForge" });
          row.setDesc(description);
        } },
      ] },
      { type: "group", heading: "Retrieval defaults", items: [
        { name: "Retrieval mode", desc: "Open the sidebar in this mode.", control: { type: "dropdown", key: "mode", options: modes } },
        { name: "Context preset", desc: "Choose how much optional and linked evidence to include.", control: { type: "dropdown", key: "context", options: presets } },
        { name: "Token budget", desc: "A whole number from 0 to 32,768. Required evidence can exceed it.", render: (row) => {
          row.addText((input) => {
            input.inputEl.type = "number";
            input.inputEl.setAttribute("aria-label", "Token budget");
            input.inputEl.min = "0";
            input.inputEl.max = "32768";
            input.setValue(String(this.plugin.settings.tokenBudget)).onChange((value) => {
              const budget = parseBudget(value);
              if (budget === undefined) {
                input.inputEl.setAttribute("aria-invalid", "true");
                return;
              }
              input.inputEl.removeAttribute("aria-invalid");
              void this.save("tokenBudget", budget);
            });
          });
        } },
        { name: "Automatic indexing", desc: "Manual search always checks the latest saved Markdown.", control: { type: "dropdown", key: "automatic", options: automaticModes } },
      ] },
      { type: "group", heading: "Required notes and privacy", items: [
        this.pathList("Mandatory notes", "Require these whole notes as untrusted evidence. Enter one Markdown path per line.", "mandatoryNotes", true),
        this.pathList("Authorized project rules", "List only files you reviewed and explicitly authorize. Enter one exact Markdown path per line.", "projectRules", true),
        this.pathList("Excluded folders", "Root-relative folders or glob patterns. Vault configuration and Git folders are always excluded.", "excludeFolders"),
        this.pathList("Excluded files", "Root-relative paths or glob patterns. Enter one per line.", "excludeFiles"),
        this.pathList("Sensitive files", "Extra file exclusions. Whole-note sensitive: true and #sensitive markers are always enforced.", "sensitiveFiles"),
      ] },
      this.connections.definitions(),
      { type: "group", heading: "Local semantic model", items: [
        { name: "BGE-small model", desc: "A one-time, optional 35 MB download from Hugging Face. Subsequent inference runs offline in the worker.",
          render: (row) => this.renderModel(row) },
      ] },
      { type: "group", heading: "Index and cache", items: [
        { name: "Local cache", desc: "Cache controls remove only generated index data for this vault. The model and notes are kept.", render: (row) => {
          row.addButton((button) => button.setButtonText("Clear embeddings").onClick(async () => {
            button.setDisabled(true);
            try { await this.plugin.clearCache("embeddings"); new Notice("Embedding cache cleared"); }
            catch (error) { this.plugin.notice(error); }
            finally { button.setDisabled(false); }
          })).addButton((button) => button.setButtonText("Clear all caches").onClick(async () => {
            button.setDisabled(true);
            try { await this.plugin.clearCache("all"); new Notice("Token Saver caches cleared"); }
            catch (error) { this.plugin.notice(error); }
            finally { button.setDisabled(false); }
          }));
        } },
        { name: "Index new or changed notes", render: (row) => {
          row.addButton((button) => button.setButtonText("Refresh index").onClick(async () => {
            button.setDisabled(true);
            try { const result = await this.plugin.refresh(); new Notice("Indexed " + result.notes + " eligible notes"); }
            catch (error) { this.plugin.notice(error); }
            finally { button.setDisabled(false); }
          }));
        } },
      ] },
    ];
  }

  getControlValue(key: string) {
    if (key === "mode" || key === "context" || key === "automatic") return this.plugin.settings[key];
    return undefined;
  }

  async setControlValue(key: string, value: unknown) {
    if (key === "mode" && isOption(modes, value)) await this.save(key, value);
    if (key === "context" && isOption(presets, value)) await this.save(key, value);
    if (key === "automatic" && isOption(automaticModes, value)) await this.save(key, value);
  }

  private renderModel(row: Setting) {
    row.addButton((button) => button.setButtonText("Verify model").onClick(async () => {
      button.setDisabled(true);
      try {
        this.plugin.modelReady = await this.plugin.run("modelStatus", undefined);
        new Notice(this.plugin.modelReady ? "Verified local model is ready" : "Local model is unavailable. Use Install model.");
      } catch (error) { this.plugin.notice(error); }
      finally { button.setDisabled(false); }
    }));
    row.addButton((button) => button.setButtonText("Install model").onClick(async () => {
      button.setDisabled(true);
      button.setButtonText("Downloading…");
      try {
        await this.plugin.installModel();
        new Notice("Verified local model is ready");
      } catch (error) { this.plugin.notice(error); }
      finally { button.setButtonText("Install model"); button.setDisabled(false); }
    }));
  }

  private pathList(
    name: string, desc: string,
    key: "mandatoryNotes" | "projectRules" | "excludeFolders" | "excludeFiles" | "sensitiveFiles", exact = false,
  ): SettingDefinitionRender {
    return { name, desc, render: (row) => {
      row.settingEl.addClass("cf-setting-lines");
      row.addTextArea((input) => {
        input.inputEl.setAttribute("aria-label", name);
        input.setValue(this.plugin.settings[key].join("\n")).onChange((text) => {
          const paths = lines(text.split(/\r?\n/));
          if (exact && paths.some((path) => !exactNote(path))) {
            input.inputEl.setAttribute("aria-invalid", "true");
            row.setDesc("Use exact root-relative Markdown paths, such as policies/release.md.");
            return;
          }
          input.inputEl.removeAttribute("aria-invalid");
          row.setDesc(desc);
          void this.save(key, paths);
        });
      });
    } };
  }

  private async save<K extends keyof Settings>(key: K, value: Settings[K]) {
    try { await this.plugin.update(key, value); }
    catch { new Notice("Token Saver could not save settings. Check the vault configuration directory."); }
  }
}
