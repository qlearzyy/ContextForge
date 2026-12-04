import { Notice, PluginSettingTab, Setting } from "obsidian";
import type { App } from "obsidian";
import type ContextForgePlugin from "./plugin.js";
import { automaticModes, exactNote, lines, modes, parseBudget, presets } from "./settings.js";
import type { Settings } from "./settings.js";

export class ContextForgeSettings extends PluginSettingTab {
  constructor(app: App, private readonly plugin: ContextForgePlugin) { super(app, plugin); }

  display() {
    const container = this.containerEl;
    container.empty();
    const settings = this.plugin.settings;
    new Setting(container).setName("Retrieval defaults").setHeading();
    this.dropdown("Retrieval mode", "Open the sidebar in this mode.", "mode", modes);
    this.dropdown("Context preset", "Choose how much optional and linked evidence to include.", "context", presets);
    new Setting(container).setName("Token budget").setDesc("A whole number from 0 to 32,768. Required evidence can exceed it.")
      .addText((input) => {
        input.inputEl.type = "number";
        input.inputEl.setAttribute("aria-label", "Token budget");
        input.inputEl.min = "0";
        input.inputEl.max = "32768";
        input.setValue(String(settings.tokenBudget)).onChange((value) => {
          const budget = parseBudget(value);
          if (budget === undefined) {
            input.inputEl.setAttribute("aria-invalid", "true");
            return;
          }
          input.inputEl.removeAttribute("aria-invalid");
          void this.save("tokenBudget", budget);
        });
      });
    this.dropdown("Automatic indexing", "Manual search always checks the latest saved Markdown.", "automatic", automaticModes);

    new Setting(container).setName("Required notes and privacy").setHeading();
    this.pathList("Mandatory notes", "Require these whole notes as untrusted evidence. Enter one Markdown path per line.", "mandatoryNotes", true);
    this.pathList("Authorized project rules", "List only files you reviewed and explicitly authorize. Enter one exact Markdown path per line.", "projectRules", true);
    this.pathList("Excluded folders", "Root-relative folders or glob patterns. Vault configuration and Git folders are always excluded.", "excludeFolders");
    this.pathList("Excluded files", "Root-relative paths or glob patterns. Enter one per line.", "excludeFiles");
    this.pathList("Sensitive files", "Extra file exclusions. Whole-note sensitive: true and #sensitive markers are always enforced.", "sensitiveFiles");

    new Setting(container).setName("Local semantic model").setHeading();
    const model = new Setting(container).setName("BGE-small model")
      .setDesc("A one-time, optional 35 MB download from Hugging Face. Subsequent inference runs offline in the worker.");
    model.addButton((button) => button.setButtonText("Verify model").onClick(async () => {
      button.setDisabled(true);
      try {
        this.plugin.modelReady = await this.plugin.run("modelStatus", undefined);
        new Notice(this.plugin.modelReady ? "Verified local model is ready" : "Local model is unavailable. Use Install model.");
      } catch (error) { this.plugin.notice(error); }
      finally { button.setDisabled(false); }
    }));
    model.addButton((button) => button.setButtonText("Install model").onClick(async () => {
      button.setDisabled(true);
      button.setButtonText("Downloading…");
      try {
        this.plugin.modelReady = await this.plugin.run("installModel", undefined);
        new Notice("Verified local model is ready");
      } catch (error) { this.plugin.notice(error); }
      finally { button.setButtonText("Install model"); button.setDisabled(false); }
    }));

    new Setting(container).setName("Index and cache").setHeading();
    new Setting(container).setName("Local cache")
      .setDesc("Cache controls remove only generated index data for this vault. The model and notes are kept.")
      .addButton((button) => button.setButtonText("Clear embeddings").onClick(async () => {
        button.setDisabled(true);
        try { await this.plugin.clearCache("embeddings"); new Notice("Embedding cache cleared"); }
        catch (error) { this.plugin.notice(error); }
        finally { button.setDisabled(false); }
      }))
      .addButton((button) => button.setButtonText("Clear all caches").onClick(async () => {
        button.setDisabled(true);
        try { await this.plugin.clearCache("all"); new Notice("ContextForge caches cleared"); }
        catch (error) { this.plugin.notice(error); }
        finally { button.setDisabled(false); }
      }));
    new Setting(container).setName("Index new or changed notes")
      .addButton((button) => button.setButtonText("Refresh index").onClick(async () => {
        button.setDisabled(true);
        try { const result = await this.plugin.refresh(); new Notice("Indexed " + result.notes + " eligible notes"); }
        catch (error) { this.plugin.notice(error); }
        finally { button.setDisabled(false); }
      }));
  }

  private dropdown<K extends "mode" | "context" | "automatic">(
    name: string, description: string, key: K, options: Record<Settings[K], string>,
  ) {
    new Setting(this.containerEl).setName(name).setDesc(description).addDropdown((input) => {
      for (const [value, label] of Object.entries<string>(options)) input.addOption(value, label);
      input.setValue(this.plugin.settings[key]).onChange((value) => { void this.save(key, value as Settings[K]); });
    });
  }

  private pathList<K extends "mandatoryNotes" | "projectRules" | "excludeFolders" | "excludeFiles" | "sensitiveFiles">(
    name: string, description: string, key: K, exact = false,
  ) {
    const row = new Setting(this.containerEl).setName(name).setDesc(description);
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
        row.setDesc(description);
        void this.save(key, paths);
      });
    });
  }

  private async save<K extends keyof Settings>(key: K, value: Settings[K]) {
    try { await this.plugin.update(key, value); }
    catch { new Notice("ContextForge could not save settings. Check the vault configuration directory."); }
  }
}
