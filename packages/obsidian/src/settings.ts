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
    mode: settings.mode && Object.hasOwn(modes, settings.mode) ? settings.mode : defaults.mode,
    context: settings.context && Object.hasOwn(presets, settings.context) ? settings.context : defaults.context,
    automatic: settings.automatic && Object.hasOwn(automaticModes, settings.automatic) ? settings.automatic : defaults.automatic,
    tokenBudget: parseBudget(settings.tokenBudget) ?? defaults.tokenBudget,
    mandatoryNotes: lines(settings.mandatoryNotes).filter(exactNote),
    projectRules: lines(settings.projectRules).filter(exactNote),
    excludeFiles: lines(settings.excludeFiles),
    excludeFolders: lines(settings.excludeFolders),
    sensitiveFiles: lines(settings.sensitiveFiles),
  };
}

export function exclusions(settings: Settings, configDir: string) {
  return {
    excludeFiles: [...new Set([...settings.excludeFiles, ...settings.sensitiveFiles])],
    excludeFolders: [...new Set([configDir, ".obsidian", ".git", ...settings.excludeFolders])],
  };
}
