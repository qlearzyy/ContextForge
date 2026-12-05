import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { z } from "zod";
import { contextModes } from "@contextforge/engine";

export const retrievalMode = z.enum(["keyword", "semantic", "hybrid"]);
export const contextPreset = z.enum(["efficiency", "balanced", "thorough"]);
export const vaultId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/);
const pathText = z.string().min(1).max(4096);
const paths = z.array(pathText).max(256);
const count = (min: number, max: number) => z.number().int().min(min).max(max);

export const configSchema = z.strictObject({
  cacheDirectory: pathText.optional(),
  responseFormat: z.enum(["json-text", "structured"]).default("json-text"),
  toolProfile: z.enum(["full", "task"]).default("full"),
  obsidianPolicy: z.strictObject({
    configDir: pathText.refine((value) => value.split("/").every((part) =>
      part !== "." && part !== ".." && /^[^\\/:*?"<>|\x00-\x1f]+$/.test(part))),
    digest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  }).optional(),
  vaults: z.array(z.strictObject({
    id: vaultId,
    path: pathText,
    mode: retrievalMode.default("keyword"),
    context: contextPreset.default("balanced"),
    tokenBudget: count(0, 32768).optional(),
    maxTokenBudget: count(0, 32768).default(8192),
    maxNoteBytes: count(1024, 2_000_000).default(256_000),
    excludeFiles: paths.default([]),
    excludeFolders: paths.default([]),
    mandatoryNotes: paths.default([]),
    projectRules: paths.default([]),
    sourcePriorities: z.array(z.strictObject({ pattern: pathText, weight: z.number().min(-3).max(3) })).max(64).default([]),
    embeddings: z.strictObject({
      modelDirectory: pathText,
      threads: count(1, 16).optional(),
      maxSections: count(0, 100000).optional(),
      maxVectorMiB: count(0, 1024).optional(),
      maxInputChars: count(16, 8192).optional(),
      batchSize: count(1, 64).optional(),
      excludeFiles: paths.optional(),
      excludeFolders: paths.optional(),
    }).optional(),
  })).min(1).max(16),
});

type Settings = z.infer<typeof configSchema>;
type ResolvedVault = Omit<Settings["vaults"][number], "tokenBudget"> & {
  sourceRoot: string;
  rootIdentity: string;
  cacheDirectory: string;
  tokenBudget: number;
};

export class ServiceError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

export function identity(stats: { dev: bigint; ino: bigint }): string {
  return stats.dev + ":" + stats.ino;
}

function contains(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === "" || (!isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep));
}

export async function readConfig(filename: string, contents?: Buffer) {
  const location = resolve(filename);
  const base = dirname(location);
  const parsed = configSchema.safeParse(JSON.parse(contents?.toString("utf8") ?? await readFile(location, "utf8")));
  if (!parsed.success) {
    throw new ServiceError("invalid_config", "Invalid settings at " + parsed.error.issues[0]?.path.join("."));
  }
  const config = parsed.data;
  const cacheBase = config.cacheDirectory ? resolve(base, config.cacheDirectory) : join(homedir(), ".contextforge", "mcp");
  const vaults: ResolvedVault[] = [];
  for (const vault of config.vaults) {
    const sourceRoot = await realpath(resolve(base, vault.path));
    const rootStats = await stat(sourceRoot, { bigint: true });
    if (!rootStats.isDirectory()) throw new ServiceError("invalid_config", "A vault path must be a directory");
    if (vaults.some((other) => other.id === vault.id || contains(other.sourceRoot, sourceRoot) || contains(sourceRoot, other.sourceRoot))) {
      throw new ServiceError("invalid_config", "Vault IDs must be unique and roots must not overlap");
    }
    const tokenBudget = vault.tokenBudget ?? Math.min(vault.maxTokenBudget, contextModes[vault.context].budget);
    if (tokenBudget > vault.maxTokenBudget || (vault.mode !== "keyword" && !vault.embeddings)) {
      throw new ServiceError("invalid_config", "Check the configured token budget and model directory");
    }
    const cacheDirectory = join(cacheBase, createHash("sha256").update(sourceRoot).digest("hex"));
    const embeddings = vault.embeddings && { ...vault.embeddings, modelDirectory: resolve(base, vault.embeddings.modelDirectory) };
    vaults.push({ ...vault, sourceRoot, rootIdentity: identity(rootStats), tokenBudget, cacheDirectory, embeddings });
  }
  if (config.obsidianPolicy && vaults.length !== 1) {
    throw new ServiceError("invalid_config", "An Obsidian-managed connection requires a single vault.");
  }
  return { vaults, responseFormat: config.responseFormat, toolProfile: config.toolProfile, obsidianPolicy: config.obsidianPolicy };
}

export type Configuration = Awaited<ReturnType<typeof readConfig>>;
export type VaultConfig = Configuration["vaults"][number];
export type RetrievalMode = z.infer<typeof retrievalMode>;
