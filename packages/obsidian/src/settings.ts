import type { ContextMode } from "@contextforge/engine";

export type RetrievalMode = "keyword" | "semantic" | "hybrid";
export type AutoIndex = "manual" | "on-open" | "on-change";

export interface Settings {
  mode: RetrievalMode;
  context: ContextMode;
  tokenBudget: number;
  automatic: AutoIndex;
  mandatoryNotes: string[];
  projectRules: string[];
  excludeFiles: string[];
  excludeFolders: string[];
  sensitiveFiles: string[];
}

export const defaults: Settings = {
  mode: "keyword", context: "balanced", tokenBudget: 2048, automatic: "manual",
  mandatoryNotes: [], projectRules: [], excludeFiles: [], excludeFolders: [], sensitiveFiles: [],
};

export const modes = { keyword: "Keyword", semantic: "Semantic", hybrid: "Hybrid" } as const;
export const presets = { efficiency: "Efficiency", balanced: "Balanced", thorough: "Thorough" } as const;
export const automaticModes = { manual: "Manual", "on-open": "On opening the vault", "on-change": "After Markdown changes" } as const;

export function isOption<T extends object>(options: T, value: unknown): value is Extract<keyof T, string> {
  return typeof value === "string" && Object.hasOwn(options, value);
}

export function parseBudget(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(number) && number >= 0 && number <= 32768 ? number : undefined;
}

export function lines(values: unknown): string[] {
  return Array.isArray(values) ? [...new Set(values.filter((value): value is string => typeof value === "string")
    .map((value) => value.trim()).filter(Boolean))] : [];
}

export function exactNote(path: string): boolean {
  return /^[^/\\\0:*?"<>|]+(?:\/[^/\\\0:*?"<>|]+)*\.(?:md|markdown)$/i.test(path) &&
    path.split("/").every((part) => part !== "." && part !== ".." && !/[ .]$/.test(part));
}

export function loadSettings(data: unknown): Settings {
  const settings = typeof data === "object" && data !== null ? data as Partial<Settings> : {};
  return {
    mode: isOption(modes, settings.mode) ? settings.mode : defaults.mode,
    context: isOption(presets, settings.context) ? settings.context : defaults.context,
    automatic: isOption(automaticModes, settings.automatic) ? settings.automatic : defaults.automatic,
    tokenBudget: parseBudget(settings.tokenBudget) ?? defaults.tokenBudget,
    mandatoryNotes: lines(settings.mandatoryNotes).filter(exactNote),
    projectRules: lines(settings.projectRules).filter(exactNote),
    excludeFiles: lines(settings.excludeFiles),
    excludeFolders: lines(settings.excludeFolders),
    sensitiveFiles: lines(settings.sensitiveFiles),
  };
}

export function exclusions(settings: Settings, configDir: string) {
  // Keep old vault settings private when a vault switches to a custom configDir.
  const retiredDefaultConfig = ".obsidian";
  return {
    excludeFiles: [...new Set([...settings.excludeFiles, ...settings.sensitiveFiles])],
    excludeFolders: [...new Set([configDir, retiredDefaultConfig, ".git", ...settings.excludeFolders])],
  };
}
