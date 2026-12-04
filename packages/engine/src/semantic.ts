import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { isExcluded } from "./discovery.js";
import type { MarkdownExclusions } from "./discovery.js";
import { embeddingHeader, readEmbeddings, writeEmbeddings } from "./embedding-cache.js";
import type { IndexResult } from "./index.js";
import type { MarkdownSection } from "./types.js";
import { embeddingExcluded } from "./privacy.js";
import { splitOffsets } from "./chunks.js";

export interface EmbeddingEncoder {
  id: string;
  dimensions: number;
  maxInputChars?: number;
  embed(texts: string[], kind: "document" | "query"): Promise<Float32Array[]>;
}

export interface EmbeddingOptions extends MarkdownExclusions {
  cacheDirectory: string;
  maxSections?: number;
  maxVectorMiB?: number;
  maxInputChars?: number;
  batchSize?: number;
  signal?: AbortSignal;
}

function checkLimit(value: number, min: number, max: number, name: string) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RangeError(name + " must be an integer between " + min + " and " + max);
  }
}

function encodeInputs(section: MarkdownSection, limit: number): string[] {
  const title = section.headingPath.map(({ text }) => text).join(" > ");
  const metadata = [title, section.tags?.join(" ")].filter(Boolean).join("\n");
  const body = section.text;
  const complete = metadata ? metadata + "\n" + body : body;
  if (complete.length <= limit) return [complete];
  const prefix = metadata ? metadata.slice(0, Math.floor(limit / 4)) + "\n" : "";
  return splitOffsets(body, limit - prefix.length)
    .map(([start, end]) => prefix + body.slice(start, end)).filter((input) => input.trim());
}

function checkedVector(vector: Float32Array | undefined, dimensions: number): Float32Array {
  const norm = vector?.reduce((sum, component) => sum + component ** 2, 0);
  if (!vector || vector.length !== dimensions || norm === undefined || !(Math.abs(norm - 1) < 0.001)) {
    throw new Error("Embedding encoder must return finite unit vectors of its declared dimension");
  }
  return vector;
}

export async function buildSemanticIndex(
  snapshot: IndexResult,
  encoder: EmbeddingEncoder,
  {
    cacheDirectory, excludeFiles = [], excludeFolders = [], maxSections = 5000,
    maxVectorMiB = 32, maxInputChars = 2000, batchSize = 8, signal,
  }: EmbeddingOptions,
) {
  const { dimensions } = encoder;
  checkLimit(dimensions, 1, 8192, "Embedding dimensions");
  checkLimit(maxSections, 0, Number.MAX_SAFE_INTEGER, "Embedding section limit");
  checkLimit(maxVectorMiB, 0, 1024, "Vector memory MiB");
  checkLimit(maxInputChars, 16, 8192, "Embedding input characters");
  checkLimit(batchSize, 1, 64, "Embedding batch size");

  const path = resolve(cacheDirectory, "contextforge-embeddings.bin");
  const header = embeddingHeader(snapshot.sourceRoot, encoder.id + ":windowed-v1", dimensions);
  const inputLimit = Math.min(maxInputChars, encoder.maxInputChars ?? maxInputChars);
  checkLimit(inputLimit, 16, 8192, "Encoder input characters");
  const maximumVectors = Math.floor(maxVectorMiB * 2 ** 20 / (dimensions * 4));
  const stats = { sections: 0, embedded: 0, reused: 0, excludedFiles: 0, skippedSections: 0,
    splitSections: 0, windows: 0, vectorBytes: 0 };
  const keys = new Map<MarkdownSection, string[]>();
  const payloads = new Map<string, string>();

  for (const file of snapshot.files) {
    signal?.throwIfAborted();
    if (isExcluded(file.sourcePath, { excludeFiles, excludeFolders }) || embeddingExcluded(file.sections)) {
      stats.excludedFiles++;
      continue;
    }
    for (const section of file.sections) {
      if (!section.text.trim()) continue;
      if (keys.size >= maxSections || maximumVectors === 0) {
        stats.skippedSections++;
        continue;
      }
      const windows = encodeInputs(section, inputLimit).map((input) =>
        [createHash("sha256").update(input).digest("hex"), input] as const);
      const newKeys = new Set(windows.map(([key]) => key).filter((key) => !payloads.has(key)));
      if (payloads.size + newKeys.size > maximumVectors) {
        stats.skippedSections++;
        continue;
      }
      if (windows.length > 1) stats.splitSections++;
      stats.windows += windows.length;
      keys.set(section, windows.map(([key]) => key));
      for (const [key, input] of windows) payloads.set(key, input);
    }
  }

  const { vectors, complete, stale } = await readEmbeddings(path, header, dimensions, new Set(payloads.keys()));
  stats.sections = keys.size;
  stats.reused = vectors.size;
  // Drop disallowed or obsolete keys before starting inference, even if the model fails to load.
  if (stale) await writeEmbeddings(path, header, vectors, dimensions);

  const inputs = new Map<string, string>();
  for (const [key, input] of payloads) {
    if (vectors.has(key)) continue;
    inputs.set(key, input);
    if (inputs.size === batchSize) await flush();
  }
  if (inputs.size > 0) await flush();
  payloads.clear();

  async function flush() {
    signal?.throwIfAborted();
    const results = await encoder.embed([...inputs.values()], "document");
    signal?.throwIfAborted();
    if (results.length !== inputs.size) throw new Error("Embedding encoder returned an incomplete batch");
    let i = 0;
    for (const key of inputs.keys()) vectors.set(key, checkedVector(results[i++], dimensions));
    stats.embedded += inputs.size;
    inputs.clear();
  }

  signal?.throwIfAborted();
  if (stats.embedded > 0 || (!complete && !stale)) await writeEmbeddings(path, header, vectors, dimensions);
  stats.vectorBytes = vectors.size * dimensions * 4;

  return {
    stats,
    async similarities(query: string, querySignal?: AbortSignal): Promise<ReadonlyMap<MarkdownSection, number>> {
      querySignal?.throwIfAborted();
      const scores = new Map<MarkdownSection, number>();
      if (keys.size === 0 || !query.trim()) return scores;
      const [encoded] = await encoder.embed([query.slice(0, inputLimit)], "query");
      querySignal?.throwIfAborted();
      const needle = checkedVector(encoded, dimensions);
      for (const [section, windows] of keys) {
        let best = -1;
        for (const key of windows) {
          const vector = vectors.get(key)!;
          let dot = 0;
          for (let i = 0; i < dimensions; i++) dot += needle[i] * vector[i];
          best = Math.max(best, dot);
        }
        scores.set(section, Math.min(1, best));
      }
      return scores;
    },
  };
}
