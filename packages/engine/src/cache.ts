import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { SectionSpan } from "./sections.js";
import { documentStatuses } from "./types.js";

const version = 3;

export interface CacheEntry {
  sourcePath: string;
  hash: string;
  spans: SectionSpan[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isInteger(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isSpan(value: unknown): value is SectionSpan {
  if (!isRecord(value) ||
    !isInteger(value.startOffset, 0) || !isInteger(value.endOffset, value.startOffset + 1) ||
    !isInteger(value.startLine, 1) || !isInteger(value.endLine, value.startLine) ||
    !Array.isArray(value.headingPath) || !Array.isArray(value.links) ||
    (value.tags !== undefined &&
      (!Array.isArray(value.tags) || !value.tags.every((tag) => typeof tag === "string")))) return false;

  const doc = value.document;
  if (doc !== undefined && (!isRecord(doc) ||
    (doc.status !== undefined && !documentStatuses.some((status) => status === doc.status)) ||
    (doc.sensitive !== undefined && doc.sensitive !== true) ||
    [doc.topic, doc.decision].some((part) => part !== undefined && typeof part !== "string") ||
    [doc.supersedes, doc.supersededBy].some((list) =>
      list !== undefined && (!Array.isArray(list) || !list.every((entry) => typeof entry === "string"))))) return false;

  const startLine = value.startLine;
  const endLine = value.endLine;
  return value.headingPath.every((heading: unknown) =>
    isRecord(heading) && isInteger(heading.depth, 1, 6) &&
    typeof heading.text === "string" && isInteger(heading.line, 1, startLine)
  ) && value.links.every((link: unknown) =>
    isRecord(link) && (link.syntax === "wiki" || link.syntax === "markdown" || link.syntax === "reference") &&
    typeof link.target === "string" && typeof link.raw === "string" &&
    typeof link.embed === "boolean" && (link.alias === undefined || typeof link.alias === "string") &&
    isInteger(link.line, startLine, endLine)
  );
}

function isEntry(value: unknown): value is CacheEntry {
  return isRecord(value) && typeof value.sourcePath === "string" &&
    typeof value.hash === "string" && /^[a-f0-9]{64}$/.test(value.hash) &&
    Array.isArray(value.spans) && value.spans.every(isSpan);
}

export async function readCache(
  path: string,
  sourceRoot: string,
): Promise<Map<string, CacheEntry> | undefined> {
  let snapshot: unknown;
  try {
    snapshot = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error instanceof SyntaxError || (isRecord(error) && error.code === "ENOENT")) return;
    throw error;
  }

  if (!isRecord(snapshot) || snapshot.version !== version || snapshot.sourceRoot !== sourceRoot ||
    !Array.isArray(snapshot.files)) return;

  const entries = new Map<string, CacheEntry>();
  for (const entry of snapshot.files) {
    if (!isEntry(entry) || entries.has(entry.sourcePath)) return;
    entries.set(entry.sourcePath, entry);
  }
  return entries;
}

export async function writeCache(
  path: string,
  sourceRoot: string,
  files: readonly CacheEntry[],
): Promise<void> {
  await writeAtomic(path, JSON.stringify({ version, sourceRoot, files }) + "\n");
}

export async function writeAtomic(path: string, data: string | Iterable<Uint8Array> | AsyncIterable<Uint8Array>): Promise<void> {
  const tempPath = path + "." + randomUUID() + ".tmp";
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(tempPath, data, {
      flag: "wx",
      mode: 0o600,
    });
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(tempPath, path);
        break;
      } catch (error) {
        // Windows can briefly lock the destination during another read or rename.
        const code = isRecord(error) ? error.code : undefined;
        if (process.platform !== "win32" || attempt === 5 ||
          (code !== "EPERM" && code !== "EACCES" && code !== "EBUSY")) throw error;
        await delay(10 * 2 ** attempt);
      }
    }
  } finally {
    await rm(tempPath, { force: true });
  }
}
