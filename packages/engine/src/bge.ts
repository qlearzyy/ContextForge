import { resolve } from "node:path";
import { bgeModelRevision, downloadBgeModel as provision, hasVerifiedBgeModel } from "./model-artifacts.js";
import type { ArtifactTransport } from "./model-artifacts.js";
import type { EmbeddingEncoder } from "./semantic.js";

export { bgeModelRevision, hasVerifiedBgeModel };
export const bgeQueryPrefix = "Represent this sentence for searching relevant passages: ";

async function nodeTransport(url: string) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok || !response.body) throw new Error("Model download failed (" + response.status + ")");
  return response.body;
}

export function downloadBgeModel(directory: string, transport: ArtifactTransport = nodeTransport) {
  return provision(directory, transport);
}

export function createBgeEncoder(directory: string, threads = 2): EmbeddingEncoder & { dispose(): Promise<void> } {
  if (!Number.isSafeInteger(threads) || threads < 1 || threads > 16) {
    throw new RangeError("CPU threads must be between 1 and 16");
  }
  const modelDirectory = resolve(directory);
  const dimensions = 384;
  let session: ReturnType<typeof load> | undefined;

  async function load() {
    if (!await hasVerifiedBgeModel(modelDirectory)) {
      throw new Error("Missing or invalid local model files. Run contextforge model download.");
    }
    const { pipeline } = await import("@huggingface/transformers");
    return pipeline("feature-extraction", modelDirectory, {
      device: "cpu",
      dtype: "q8",
      session_options: { intraOpNumThreads: threads, interOpNumThreads: 1 },
      local_files_only: true,
    });
  }

  return {
    id: bgeModelRevision + ":transformers.js-4.3.2:q8:cls:l2:v1",
    dimensions,
    maxInputChars: 440,
    async embed(texts, kind) {
      if (texts.length === 0) return [];
      const extractor = await (session ??= load());
      const inputs = kind === "query"
        ? texts.map((text) => bgeQueryPrefix + text)
        : texts;
      if (inputs.some((input) => extractor.tokenizer.encode(input).length > 512)) {
        throw new Error("Embedding input exceeded the BGE tokenizer limit. Lower --embedding-input-chars to preserve all windows.");
      }
      const output = await extractor(inputs, { pooling: "cls", normalize: true });
      const data: unknown = output.data;
      if (!(data instanceof Float32Array) || data.length !== texts.length * dimensions) {
        throw new Error("Unexpected BGE embedding output");
      }
      return texts.map((_, i) => data.slice(i * dimensions, (i + 1) * dimensions));
    },
    async dispose() {
      if (session) {
        const current = session;
        session = undefined;
        const extractor = await current.catch(() => undefined);
        await extractor?.dispose();
      }
    },
  };
}
