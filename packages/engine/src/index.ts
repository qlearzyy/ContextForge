import { createHash } from "node:crypto";
import { realpath, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { readCache, writeCache } from "./cache.js";
import type { CacheEntry } from "./cache.js";
import { discoverMarkdown } from "./discovery.js";
import type { MarkdownExclusions } from "./discovery.js";
import { extractSectionSpans } from "./sections.js";
import type { SectionSpan } from "./sections.js";
import { decodeMarkdown, readVaultBytes, VaultPolicyError } from "./source.js";
import { chunkSections } from "./chunks.js";
import { embeddingExcluded, hasSensitivityMarker } from "./privacy.js";
import type { MarkdownSection } from "./types.js";

export { discoverMarkdown };
export type { MarkdownExclusions, MarkdownSection };
export type { Heading, NoteLink, SectionMetadata } from "./types.js";
export { readSourceNote } from "./source.js";
export { chunkSections } from "./chunks.js";
export { incrementalExport } from "./incremental.js";
export { contextModes } from "./reliability.js";
export type { ConflictWarning, ContextMode, SourcePriority } from "./reliability.js";
export type { DocumentMetadata, DocumentStatus } from "./types.js";
export { createRetrievalIndex } from "./retrieval.js";
export { bgeModelRevision, bgeQueryPrefix, createBgeEncoder, downloadBgeModel, hasVerifiedBgeModel } from "./bge.js";
export { buildSemanticIndex } from "./semantic.js";
export type { EmbeddingEncoder, EmbeddingOptions } from "./semantic.js";
export type {
  ExcludedSection, RankedSection, RetrievalOptions, RetrievalResult, SectionLocation, SemanticRanking,
} from "./retrieval.js";
export { countContextTokens, renderContext, renderSection } from "./context.js";
export { lexicalTerms } from "./bm25.js";

export interface IndexOptions extends MarkdownExclusions {
  cacheDirectory: string;
  maxChunkChars?: number;
  expectedSourceRoot?: string;
  signal?: AbortSignal;
}

export interface IndexedFile {
  sourcePath: string;
  hash: string;
  sections: MarkdownSection[];
}

export interface IndexResult {
  sourceRoot: string;
  files: IndexedFile[];
  stats: {
    parsed: number;
    reused: number;
    removed: number;
  };
}

function sectionsFromSpans(
  source: string,
  sourcePath: string,
  spans: readonly SectionSpan[],
): MarkdownSection[] {
  return spans.map(({ startOffset, endOffset, ...metadata }) => ({
    ...metadata,
    sourcePath,
    text: source.slice(startOffset, endOffset),
  }));
}

export function extractSections(source: string, sourcePath: string): MarkdownSection[] {
  return sectionsFromSpans(source, sourcePath, extractSectionSpans(source));
}

function coversSource(spans: readonly SectionSpan[], length: number): boolean {
  let endOffset = 0;
  let endLine = 0;
  for (const span of spans) {
    if (span.startOffset !== endOffset || span.startLine !== endLine + 1) return false;
    endOffset = span.endOffset;
    endLine = span.endLine;
  }
  return endOffset === length;
}

export async function indexMarkdown(directory: string, options: IndexOptions): Promise<IndexResult> {
  const cachePath = resolve(options.cacheDirectory, "contextforge-index.json");
  const sourceRoot = await realpath(directory);
  if (options.expectedSourceRoot !== undefined && sourceRoot !== options.expectedSourceRoot) throw new VaultPolicyError();
  const sourcePaths = await discoverMarkdown(sourceRoot, options, options.signal);
  const previous = await readCache(cachePath, sourceRoot);
  const entries: CacheEntry[] = [];
  const files: IndexedFile[] = [];
  const stats = { parsed: 0, reused: 0, removed: 0 };
  const vectorPath = resolve(options.cacheDirectory, "contextforge-embeddings.bin");
  const discovered = new Set(sourcePaths);
  let invalidateVectors = !previous || [...previous.keys()].some((path) => !discovered.has(path));

  try {
    for (const sourcePath of sourcePaths) {
      options.signal?.throwIfAborted();
      let bytes: Buffer;
      try {
        bytes = await readVaultBytes(sourceRoot, sourcePath, options);
      } catch (error) {
        if (!(error instanceof VaultPolicyError)) throw error;
        if (previous?.delete(sourcePath)) {
          stats.removed++;
          invalidateVectors = true;
        }
        continue;
      }
      const hash = createHash("sha256").update(bytes).digest("hex");
      const source = decodeMarkdown(bytes, sourcePath);

      let entry = previous?.get(sourcePath);
      const old = entry;
      previous?.delete(sourcePath);
      const reused = entry?.hash === hash && coversSource(entry.spans, source.length);
      if (!entry || !reused) entry = { sourcePath, hash, spans: extractSectionSpans(source) };
      if (hasSensitivityMarker(entry.spans)) {
        if (old) {
          stats.removed++;
          invalidateVectors = true;
        }
        continue;
      }
      if (reused) stats.reused++;
      else stats.parsed++;
      if (old && embeddingExcluded(entry.spans) && !embeddingExcluded(old.spans)) invalidateVectors = true;
      entries.push(entry);
      files.push({ sourcePath, hash, sections: chunkSections(sectionsFromSpans(source, sourcePath, entry.spans), options.maxChunkChars) });
    }
  } catch (error) {
    if (invalidateVectors) {
      await Promise.all([rm(cachePath, { force: true }), rm(vectorPath, { force: true })]);
    }
    throw error;
  }

  stats.removed += previous?.size ?? 0;
  options.signal?.throwIfAborted();
  if (invalidateVectors || stats.removed > 0) await rm(vectorPath, { force: true });
  if (!previous || stats.parsed > 0 || stats.removed > 0) {
    await writeCache(cachePath, sourceRoot, entries);
  }
  return { sourceRoot, files, stats };
}
