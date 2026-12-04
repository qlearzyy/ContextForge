import { createHash } from "node:crypto";
import { countContextTokens } from "./context.js";
import type { RetrievalResult } from "./retrieval.js";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
interface ExportManifest { version: 1; scope: string; blocks: string[] }

function validManifest(value: unknown, scope: string): value is ExportManifest {
  if (typeof value !== "object" || value === null) return false;
  const { version, scope: origin, blocks } = value as Partial<ExportManifest>;
  return version === 1 && origin === scope && Array.isArray(blocks) && blocks.length <= 100_000 &&
    blocks.every((id) => typeof id === "string" && /^[a-f0-9]{64}$/.test(id));
}

export function incrementalExport(result: RetrievalResult, sourceRoot: string, previous?: unknown) {
  const scope = digest("contextforge-export-v1\0" + sourceRoot);
  const blocks = result.blocks.map(digest);
  const manifest: ExportManifest = { version: 1, scope, blocks };
  const additions = result.blocks.map((block, i) => ({ id: blocks[i], utf8Bytes: Buffer.byteLength(block) }));
  if (!validManifest(previous, scope)) {
    return { context: result.context, mode: "full" as const, reset: previous !== undefined,
      tokens: result.budget.used, manifest, added: additions, removed: [] as string[] };
  }
  const known = new Set(previous.blocks);
  const current = new Set(blocks);
  const context = result.blocks.filter((_block, i) => !known.has(blocks[i])).join("\n\n");
  return { context, mode: "incremental" as const, reset: false, tokens: countContextTokens(context),
    manifest, added: additions.filter(({ id }) => !known.has(id)),
    removed: [...new Set(previous.blocks.filter((id) => !current.has(id)))] };
}
