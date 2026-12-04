import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import type { FileHandle } from "node:fs/promises";
import { writeAtomic } from "./cache.js";

export function embeddingHeader(sourceRoot: string, encoder: string, dimensions: number): Buffer {
  return createHash("sha256").update(JSON.stringify([1, sourceRoot, encoder, dimensions])).digest();
}

async function readFully(file: FileHandle, buffer: Buffer): Promise<void> {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
    if (bytesRead === 0) throw new Error("Embedding snapshot ended while it was being read");
    offset += bytesRead;
  }
}

export async function readEmbeddings(
  path: string, header: Buffer, dimensions: number, requested: ReadonlySet<string>,
): Promise<{ vectors: Map<string, Float32Array>; complete: boolean; stale: boolean }> {
  const vectors = new Map<string, Float32Array>();
  let file: FileHandle;
  try {
    file = await open(path, "r");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { vectors, complete: false, stale: false };
    }
    throw error;
  }

  try {
    const { size } = await file.stat();
    const record = Buffer.alloc(32 + dimensions * 4);
    if (size < header.length || (size - header.length) % record.length !== 0) {
      return { vectors, complete: false, stale: true };
    }
    const storedHeader = Buffer.alloc(header.length);
    await readFully(file, storedHeader);
    if (!storedHeader.equals(header)) return { vectors, complete: false, stale: true };

    const records = (size - header.length) / record.length;
    const recordsPerBatch = Math.max(1, Math.floor(65_536 / record.length));
    const buffer = Buffer.alloc(Math.min(records, recordsPerBatch) * record.length);
    let complete = records === requested.size;
    let stale = false;
    for (let start = 0; start < records; start += recordsPerBatch) {
      const batch = buffer.subarray(0, Math.min(records - start, recordsPerBatch) * record.length);
      await readFully(file, batch);
      for (let offset = 0; offset < batch.length; offset += record.length) {
        const key = batch.toString("hex", offset, offset + 32);
        if (!requested.has(key) || vectors.has(key)) {
          complete = false;
          stale = true;
          continue;
        }
        const vector = new Float32Array(dimensions);
        for (let i = 0; i < dimensions; i++) vector[i] = batch.readFloatLE(offset + 32 + i * 4);
        const norm = vector.reduce((sum, component) => sum + component ** 2, 0);
        if (!(Math.abs(norm - 1) < 0.001)) {
          complete = false;
          stale = true;
          continue;
        }
        vectors.set(key, vector);
      }
    }
    return { vectors, complete, stale };
  } finally {
    await file.close();
  }
}

export async function writeEmbeddings(
  path: string, header: Buffer, vectors: ReadonlyMap<string, Float32Array>, dimensions: number,
): Promise<void> {
  async function* records() {
    yield header;
    for (const [key, values] of vectors) {
      const record = Buffer.allocUnsafe(32 + dimensions * 4);
      record.write(key, 0, 32, "hex");
      for (let i = 0; i < dimensions; i++) record.writeFloatLE(values[i], 32 + i * 4);
      yield record;
    }
  }
  await writeAtomic(path, records());
}
