import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { bgeModelRevision, bgeQueryPrefix, hasVerifiedBgeModel } from "@contextforge/engine";
import type { EmbeddingEncoder } from "@contextforge/engine";
import { unpackWasm } from "./wasm-payload.js";

function parseModelJson(text: string): object {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("Invalid local tokenizer configuration.");
  }
  return value;
}

export function createWasmEncoder(directory: string): EmbeddingEncoder & { dispose(): Promise<void> } {
  const dimensions = 384;
  let loaded: ReturnType<typeof load> | undefined;
  async function load() {
    if (!await hasVerifiedBgeModel(directory)) throw new Error("Install the verified semantic model in ContextForge settings.");
    const [ort, { Tokenizer }, { default: compressed }] = await Promise.all([
      import("onnxruntime-web/wasm"), import("@huggingface/tokenizers"), import("contextforge:wasm"),
    ]);
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary ??= brotliDecompressSync(unpackWasm(compressed));

    const [vocabulary, config, weights] = await Promise.all([
      readFile(join(directory, "tokenizer.json"), "utf8"),
      readFile(join(directory, "tokenizer_config.json"), "utf8"),
      readFile(join(directory, "onnx/model_quantized.onnx")),
    ]);
    const tokenizer = new Tokenizer(parseModelJson(vocabulary), parseModelJson(config));
    const session = await ort.InferenceSession.create(new Uint8Array(weights), {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
    });
    return { ort, tokenizer, session };
  }

  return {
    id: bgeModelRevision + ":ort-web-wasm-1.31.1:q8:cls:l2:v1",
    dimensions,
    maxInputChars: 440,
    async embed(texts, kind) {
      if (!texts.length) return [];
      const { ort, tokenizer, session } = await (loaded ??= load());
      const rows: number[][] = texts.map((text) => tokenizer.encode((kind === "query" ? bgeQueryPrefix : "") + text, {
        add_special_tokens: true,
      }).ids);
      const width = Math.max(...rows.map((row) => row.length));
      if (width > 512) throw new Error("An embedding input exceeded the BGE tokenizer limit.");
      const ids = new BigInt64Array(rows.length * width);
      const mask = new BigInt64Array(ids.length);
      rows.forEach((row, i) => row.forEach((token, j) => {
        ids[i * width + j] = BigInt(token);
        mask[i * width + j] = 1n;
      }));
      const shape = [rows.length, width];
      const { last_hidden_state: hidden } = await session.run({
        input_ids: new ort.Tensor("int64", ids, shape),
        attention_mask: new ort.Tensor("int64", mask, shape),
        token_type_ids: new ort.Tensor("int64", new BigInt64Array(ids.length), shape),
      });
      const data = hidden?.data;
      if (!(data instanceof Float32Array) || data.length !== ids.length * dimensions) {
        throw new Error("The semantic model returned an unexpected result.");
      }
      return rows.map((_, i) => {
        const start = i * width * dimensions;
        const vector = data.slice(start, start + dimensions);
        const norm = Math.sqrt(vector.reduce((sum, component) => sum + component ** 2, 0));
        return vector.map((component) => component / norm);
      });
    },
    async dispose() {
      const session = await loaded?.catch(() => undefined);
      loaded = undefined;
      await session?.session.release();
    },
  };
}
