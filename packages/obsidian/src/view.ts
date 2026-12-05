import { ItemView, Notice } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import type { SectionLocation } from "@contextforge/engine";
import type TokenSaverPlugin from "./plugin.js";
import type { Plan, SearchResult } from "./protocol.js";
import { modes, parseBudget, presets } from "./settings.js";

export const VIEW_TYPE = "contextforge-context";

const conflicts: Record<SearchResult["warnings"][number]["kind"], string> = {
  supersession: "A note declares that it supersedes another",
  "different-decisions": "Different decisions on the same topic",
  "different-values": "Incompatible configuration values",
  "opposed-directives": "Opposing instructions",
  "mixed-lifecycle": "Current and older guidance share an identifier",
};
const signals: Record<string, string> = {
  "weak-literal-coverage": "Weak keyword overlap",
  "competing-sources": "Several sources ranked closely",
  "no-ranking-evidence": "No ranking evidence",
};
const format = new Intl.NumberFormat();

function citation({ sourcePath, startLine, endLine, startColumn, endColumn }: SectionLocation) {
  const start = startColumn === undefined ? String(startLine) : startLine + ":" + startColumn;
  const end = endColumn === undefined ? String(endLine) : endLine + ":" + endColumn;
  return sourcePath + (startLine ? " · " + (start === end ? "line " + start : "lines " + start + "–" + end) : "");
}

export class TokenSaverView extends ItemView {
  private queryEl!: HTMLTextAreaElement;
  private budgetEl!: HTMLInputElement;
  private modeEl!: HTMLSelectElement;
  private presetEl!: HTMLSelectElement;
  private indexEl!: HTMLElement;
  private messageEl!: HTMLElement;
  private resultsEl!: HTMLElement;
  private buttons: HTMLButtonElement[] = [];
  private exports: HTMLButtonElement[] = [];
  private displayed?: Plan;
  private busy = false;
  private openView = false;
  private formRevision = 0;
  private unmountConnections?: () => void;
  private readonly downloads = new Set<string>();

  constructor(leaf: WorkspaceLeaf, private readonly plugin: TokenSaverPlugin) { super(leaf); }
  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "Token Saver"; }
  getIcon() { return "list-filter"; }

  protected async onOpen() {
    this.openView = true;
    const root = this.contentEl;
    root.empty();
    root.addClass("cf-panel");
    const header = root.createDiv({ cls: "cf-header" });
    header.createEl("h2", { text: "Token Saver" });
    const refresh = header.createEl("button", { text: "Refresh index", attr: { type: "button" } });
    this.indexEl = root.createEl("p", { cls: "cf-status", attr: { role: "status" } });

    const form = root.createEl("form", { cls: "cf-form" });
    const queryRow = form.createEl("label", { cls: "cf-control" });
    queryRow.createSpan({ text: "Task or query" });
    this.queryEl = queryRow.createEl("textarea", { attr: {
      rows: "3", placeholder: "Find the release rules for queue recovery", maxlength: "2048",
    } });
    const grid = form.createDiv({ cls: "cf-controls" });
    this.modeEl = this.select(grid, "Retrieval mode", modes, this.plugin.settings.mode);
    this.presetEl = this.select(grid, "Context preset", presets, this.plugin.settings.context);
    const budget = grid.createEl("label", { cls: "cf-control" });
    budget.createSpan({ text: "Token budget" });
    this.budgetEl = budget.createEl("input", { attr: {
      type: "number", min: "0", max: "32768", step: "1", value: String(this.plugin.settings.tokenBudget),
    } });
    const action = grid.createDiv({ cls: "cf-search-action" });
    const search = action.createEl("button", { text: "Search", cls: "mod-cta", attr: { type: "submit" } });
    const exportRow = root.createDiv({ cls: "cf-actions" });
    const copy = exportRow.createEl("button", { text: "Copy context", attr: { type: "button" } });
    const download = exportRow.createEl("button", { text: "Export Markdown", attr: { type: "button" } });
    this.exports = [copy, download];
    this.buttons = [refresh, search];

    this.messageEl = root.createEl("p", { cls: "cf-message", attr: { role: "status", "aria-atomic": "true" } });
    this.renderMcp(root);
    this.resultsEl = root.createDiv({ cls: "cf-results" });
    this.registerDomEvent(form, "submit", (event) => {
      event.preventDefault();
      void this.withAction(async () => this.retrieve(this.plan(), undefined));
    });
    this.registerDomEvent(this.queryEl, "keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        form.requestSubmit();
      }
    });
    for (const [element, name] of [[this.queryEl, "input"], [this.budgetEl, "input"],
      [this.presetEl, "change"], [this.modeEl, "change"]] as const) {
      this.registerDomEvent(element, name, () => {
        this.formRevision++;
        if (this.displayed) this.clearResults("Search again to apply the updated controls.");
      });
    }
    this.registerDomEvent(refresh, "click", () => { void this.withAction(async () => { await this.plugin.refresh(); }); });
    this.registerDomEvent(copy, "click", () => { void this.export(false); });
    this.registerDomEvent(download, "click", () => { void this.export(true); });
    this.updateButtons();
    this.showIndex();
  }

  protected async onClose() {
    this.openView = false;
    this.unmountConnections?.();
    this.unmountConnections = undefined;
    this.displayed = undefined;
    for (const url of this.downloads) URL.revokeObjectURL(url);
    this.downloads.clear();
    this.contentEl.empty();
  }

  private select<T extends string>(parent: HTMLElement, label: string, values: Readonly<Record<T, string>>, value: T) {
    const row = parent.createEl("label", { cls: "cf-control" });
    row.createSpan({ text: label });
    const control = row.createEl("select", { cls: "dropdown" });
    for (const [key, text] of Object.entries<string>(values)) control.createEl("option", { value: key, text });
    control.value = value;
    return control;
  }

  showIndex(message?: string, error = false) {
    if (!this.openView) return;
    const stats = this.plugin.status;
    this.indexEl.setText(message ?? (stats
      ? format.format(stats.notes) + " notes · " + format.format(stats.chunks) + " excerpts · " + format.format(Math.round(stats.cacheBytes / 1024)) + " KiB cache"
      : "Index ready to build"));
    this.indexEl.toggleClass("cf-error", error);
  }

  invalidate() {
    if (!this.openView) return;
    this.showIndex("Index needs refresh");
    if (this.displayed) this.clearResults("Vault or settings changed. Search again to review fresh context.");
  }

  private clearResults(message: string) {
    this.displayed = undefined;
    this.resultsEl.empty();
    this.updateButtons();
    this.setMessage(message);
  }

  private setMessage(message: string, error = false) {
    if (!this.openView) return;
    this.messageEl.setText(message);
    this.messageEl.toggleClass("cf-error", error);
  }

  private updateButtons() {
    for (const button of this.buttons) button.disabled = this.busy;
    for (const button of this.exports) button.disabled = this.busy || !this.displayed;
    if (this.openView) this.contentEl.setAttribute("aria-busy", String(this.busy));
  }

  private plan(): Plan {
    const query = this.queryEl.value.trim();
    const budget = parseBudget(this.budgetEl.value);
    if (!query) throw new Error("Enter a task or search query.");
    if (budget === undefined) throw new Error("Use a whole token budget from 0 to 32,768.");
    return { query, budget, preset: this.presetEl.value as Plan["preset"], mode: this.modeEl.value as Plan["mode"] };
  }

  private async withAction(action: () => Promise<void>) {
    if (this.busy || !this.openView) return;
    this.busy = true;
    this.setMessage("");
    this.updateButtons();
    try { await action(); }
    catch (error) {
      const message = error instanceof Error ? error.message : "Token Saver could not finish this action.";
      this.setMessage(message, true);
    } finally { this.busy = false; this.updateButtons(); }
  }

  private async retrieve(plan: Plan, exporting: "copy" | "save" | undefined) {
    const start = this.plugin.revision;
    const formStart = this.formRevision;
    this.clearResults(exporting ? "Checking context before export…" : "Searching local notes…");
    const result = await this.plugin.run("search", plan);
    if (!this.openView) return;
    if (start !== this.plugin.revision || formStart !== this.formRevision) {
      this.setMessage("The vault or query changed during this action. Search again.");
      return;
    }
    this.plugin.status = result.status;
    this.showIndex();
    this.renderResults(result);
    this.displayed = result.context ? plan : undefined;
    this.setMessage(result.selected.length ? "Context is up to date" : "No context matched. Try a more specific query.");
    if (exporting === "copy" && result.context) {
      await this.writeClipboard(result.context);
      new Notice("Context copied");
    } else if (exporting === "save" && result.context) {
      this.saveFile(result.context);
    }
  }

  private async export(download: boolean) {
    const plan = this.displayed;
    if (plan) await this.withAction(() => this.retrieve(plan, download ? "save" : "copy"));
  }

  private async writeClipboard(text: string) {
    const clipboard = this.contentEl.ownerDocument.defaultView?.navigator.clipboard;
    if (!clipboard) throw new Error("The clipboard is unavailable in this window.");
    await clipboard.writeText(text);
  }

  private saveFile(context: string) {
    const url = URL.createObjectURL(new Blob([context], { type: "text/markdown;charset=utf-8" }));
    this.downloads.add(url);
    const anchor = this.contentEl.createEl("a", { href: url, attr: { download: "token-saver-context.md" } });
    anchor.click();
    anchor.remove();
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
      this.downloads.delete(url);
    }, 1000);
  }

  private source(parent: HTMLElement, source: SectionLocation) {
    const button = parent.createEl("button", { cls: "cf-citation", text: citation(source), attr: { type: "button", title: citation(source) } });
    button.addEventListener("click", () => {
      void this.plugin.openCitation(source).catch((error: unknown) => this.plugin.notice(error));
    });
  }

  private renderResults(result: SearchResult) {
    const root = this.resultsEl;
    root.empty();
    const metrics = root.createEl("dl", { cls: "cf-metrics", attr: { "aria-label": "Context token comparison" } });
    const original = result.originalTokens;
    const difference = original > 0 ? Math.round((1 - result.budget.used / original) * 100) : undefined;
    for (const [label, value] of [
      ["Original vault", format.format(original)],
      ["Optimized context", format.format(result.budget.used)],
      ["Estimated reduction", difference === undefined ? "—" : difference < 0 ? Math.abs(difference) + "% larger" : difference + "%"],
    ]) {
      const stat = metrics.createDiv();
      stat.createEl("dt", { text: label });
      stat.createEl("dd", { text: value });
    }
    metrics.setAttribute("title", "Original counts all eligible note bodies. Optimized includes citations and warnings.");
    if (result.budget.overflow) root.createEl("p", { cls: "cf-warning", text:
      format.format(result.budget.overflow) + " tokens over budget. Required notes and protected conflict evidence were kept." });
    if (result.missingRequired) root.createEl("p", { cls: "cf-warning", text:
      result.missingRequired + " required note(s) are missing or unavailable under the vault policy." });
    if (result.warnings.length || result.warningLimitReached) {
      const region = root.createDiv({ cls: "cf-warning" });
      region.createEl("h3", { text: "Conflicting sources" });
      for (const warning of result.warnings) {
        region.createEl("p", { text: conflicts[warning.kind] + (warning.included ? "." : ". Review the citations for details.") });
        for (const source of warning.sources) this.source(region, source);
      }
      if (result.warningLimitReached) region.createEl("p", { text: "Additional potential conflicts reached the reporting limit." });
    }
    const outdated = result.selected.filter(({ status }) => status && status !== "active");
    if (outdated.length) {
      const status = root.createDiv({ cls: "cf-warning" });
      status.createEl("h3", { text: "Older guidance included" });
      status.createEl("p", { text: "Check deprecated, archived, or superseded notes before using their instructions." });
    }
    const distinct = new Set(result.selected.map(({ section }) => section.sourcePath)).size;
    root.createEl("h3", { text: format.format(result.selected.length) + " excerpts from " + format.format(distinct) + " notes" });
    const annotations = [...result.signals.map((signal) => signals[signal]).filter(Boolean)];
    if (result.omitted) annotations.push(format.format(result.omitted) + " omitted");
    if (annotations.length) root.createEl("p", { cls: "cf-meta", text: annotations.join(" · ") });

    for (const entry of result.selected) {
      const excerpt = root.createEl("article", { cls: "cf-excerpt" });
      this.source(excerpt, entry.section);
      const heading = entry.section.headingPath.map(({ text }) => text).join(" › ");
      if (heading) excerpt.createEl("p", { cls: "cf-heading", text: heading });
      const type = entry.trust === "authorized-project-rule" ? "Authorized project rule" : "Untrusted source";
      const metadata = [type, entry.status].filter(Boolean).join(" · ");
      excerpt.createEl("p", { cls: "cf-meta", text: metadata });
      const details = excerpt.createEl("details");
      details.createEl("summary", { text: "Excerpt and relevance" });
      details.createEl("pre", { text: entry.section.text, cls: "cf-text" });
      const why = details.createEl("ul", { cls: "cf-why" });
      why.createEl("li", { text: "Selection · " + entry.reason });
      if (entry.explanation.matchedTerms.length) {
        why.createEl("li", { text: "Matched " + entry.explanation.matchedTerms.join(", ") + " in " + entry.explanation.matchedFields.join(", ") });
      }
      if (entry.explanation.exactTitle) why.createEl("li", { text: "Exact " + entry.explanation.exactTitle + " match" });
      if (entry.explanation.semanticRank) why.createEl("li", { text: "Semantic rank " + entry.explanation.semanticRank });
      if (entry.explanation.linkedFrom) {
        const linked = why.createEl("li", { text: "Linked from" });
        this.source(linked, entry.explanation.linkedFrom);
      }
    }
  }

  private renderMcp(root: HTMLElement) {
    const section = root.createEl("details", { cls: "cf-mcp" });
    section.createEl("summary", { text: "MCP Connections" });
    this.unmountConnections = this.plugin.connections.mountSidebar(section);
    const details = section.createEl("details", { cls: "cf-mcp-manual" });
    details.createEl("summary", { text: "Manual setup" });
    details.createEl("p", { text: "Copy the settings for this vault into a Token Saver MCP JSON file. Save it somewhere you control." });
    const copy = details.createEl("button", { text: "Copy vault MCP settings", attr: { type: "button" } });
    details.createEl("p", { text: "In Codex, Claude Code, or Cursor add a local stdio server with this launch command and your file paths." });
    details.createEl("pre", { cls: "cf-text", text: "node <checkout>/packages/mcp/bin/token-saver-mcp.js --config <vault-settings.json>" });
    this.registerDomEvent(copy, "click", () => {
      void this.withAction(async () => {
        const revision = this.plugin.revision;
        const result = await this.plugin.run("mcpConfig", undefined);
        if (!this.openView) return;
        if (revision !== this.plugin.revision) {
          throw new Error("Vault settings changed. Copy the updated MCP settings again.");
        }
        await this.writeClipboard(result);
        new Notice("Vault MCP settings copied");
      });
    });
  }
}
