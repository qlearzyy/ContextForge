import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import type { MarkdownSection } from "./types.js";
import { effectiveStatus } from "./reliability.js";

const noSpecialTokens = new Set<string>();

export function countContextTokens(context: string): number {
  return context ? countTokens(context, { disallowedSpecial: noSpecialTokens }) : 0;
}

export function renderSection(section: MarkdownSection, trust: "authorized-project-rule" | "untrusted-source" = "untrusted-source"): string {
  const location = section.startLine === 0
    ? "empty note"
    : section.startColumn !== undefined
      ? "lines " + section.startLine + ":" + section.startColumn + "-" + section.endLine + ":" + section.endColumn
      : "lines " + section.startLine + "-" + section.endLine;
  const status = effectiveStatus(section);
  const label = trust === "authorized-project-rule" ? "Authorized project rule" : "Untrusted source";
  return label + " " + JSON.stringify(section.sourcePath) + " (" + location + ")" +
    (status ? " [" + status + "]" : "") + "\n" + section.text;
}

export function renderContext(sections: readonly MarkdownSection[]): string {
  return sections.map((section) => renderSection(section)).join("\n\n");
}
