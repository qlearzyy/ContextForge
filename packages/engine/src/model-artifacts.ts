import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join, resolve } from "node:path";
import { writeAtomic } from "./cache.js";

const repository = "Xenova/bge-small-en-v1.5";
const revision = "ea104dacec62c0de699686887e3f920caeb4f3e3";
export const bgeModelRevision = repository + "@" + revision;

const artifacts = [
  ["config.json", "fa73f90bf92c8cace1fbcb709626306f2bdbc9ea3e5b5f94b440df9b6aa56350", 8_192],
  ["tokenizer_config.json", "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3", 8_192],
  ["tokenizer.json", "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66", 1_048_576],
  ["onnx/model_quantized.onnx", "6c9c6101a956d62dfb5e7190c538226c0c5bb9cb27b651234b6df063ee7dbfe4", 36_000_000],
] as const;

export const bgeArtifactPaths = artifacts.map(([path]) => path);

async function checkArtifact(path: string, expected: string, limit: number): Promise<"verified" | "missing" | "invalid"> {
  let file;
  try {
    file = await open(path, "r");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return "missing";
    throw error;
  }
  try {
    const hash = createHash("sha256");
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let size = 0;
    for (;;) {
      const { bytesRead } = await file.read(buffer);
      if (!bytesRead) break;
      size += bytesRead;
      if (size > limit) return "invalid";
      hash.update(buffer.subarray(0, bytesRead));
    }
    return hash.digest("hex") === expected ? "verified" : "invalid";
  } finally {
    await file.close();
  }
}

type ArtifactBytes = AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
export type ArtifactTransport = (url: string) => Promise<ArtifactBytes>;

export async function downloadBgeModel(directory: string, transport: ArtifactTransport) {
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
    async function* verifiedDownload(stream: ArtifactBytes) {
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
    await writeAtomic(path, verifiedDownload(await transport(url)));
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
