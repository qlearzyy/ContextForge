import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { join, resolve } from "node:path";
import { writeAtomic } from "./cache.js";
import type { EmbeddingEncoder } from "./semantic.js";

const repository = "Xenova/bge-small-en-v1.5";
const revision = "ea104dacec62c0de699686887e3f920caeb4f3e3";
export const bgeModelRevision = repository + "@" + revision;
export const bgeQueryPrefix = "Represent this sentence for searching relevant passages: ";
const artifacts = [
  ["config.json", "fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350", 8_192],
  ["tokenizer_config.json", "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3", 8_192],
  ["tokenizer.json", "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66", 1_048_576],
  ["onnx/model_quantized.onnx", "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4", 36_000_000],
] as const;

async function checkArtifact(path: string, expected: string, limit: number): Promise<"verified" | "missing" | "invalid"> {
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of createReadStream(path)) {
      size += chunk.length;
      if (size > limit) return "invalid";
      hash.update(chunk);
    }
    return hash.digest("hex") === expected ? "verified" : "invalid";
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "missing";
    throw error;
  }
}

export async function downloadBgeModel(directory: string) {
  const modelDirectory = resolve(directory);
  let downloaded = 0;
  for (const [file, expected, limit] of artifacts) {
    const path = join(modelDirectory, file);
    const status = await checkArtifact(path, expected, limit);
    if (status === "verified") continue;
    if (status === "invalid") {
      throw new Error("Existing file does not match the pinned model: " + path + ". Use a dedicated model directory.");
    }

    const url = "https://huggingface.co/" + repository + "/resolve/" + revision + "/" + file;
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    const body = response.body;
    if (!response.ok || !body) throw new Error("Model download failed for " + file + " (" + response.status + ")");
    async function* verifiedDownload(stream: NonNullable<typeof body>) {
      const hash = createHash("sha256");
      let size = 0;
      for await (const chunk of stream) {
        size += chunk.length;
        if (size > limit) throw new Error("Unexpected model file size for " + file);
        hash.update(chunk);
        yield chunk;
      }
      if (hash.digest("hex") !== expected) throw new Error("Model checksum mismatch for " + file);
    }
    await writeAtomic(path, verifiedDownload(body));
    downloaded++;
  }
  return { modelDirectory, repository, revision, downloaded, reused: artifacts.length - downloaded };
}

export async function hasVerifiedBgeModel(directory: string): Promise<boolean> {
  for (const [file, expected, limit] of artifacts) {
    if (await checkArtifact(join(directory, file), expected, limit) !== "verified") return false;
  }
  return true;
}

export function createBgeEncoder(directory: string, threads = 2): EmbeddingEncoder & { dispose(): Promise<void> } {
  if (!Number.isSafeInteger(threads) || threads < 1 || threads > 16) {
    throw new RangeError("CPU threads must be between 1 and 16");
  }
  const modelDirectory = resolve(directory);
  const dimensions = 384;
  let session: ReturnType<typeof load> | undefined;

  async function load() {
    for (const [file, expected, limit] of artifacts) {
      if (await checkArtifact(join(modelDirectory, file), expected, limit) !== "verified") {
        throw new Error("Missing or invalid local model file " + file + ". Run contextforge model download.");
      }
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
      const { data } = await extractor(inputs, { pooling: "cls", normalize: true });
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
