import { randomUUID } from "node:crypto";
import { lstat, open, mkdir, rename, rm } from "node:fs/promises";
import { dirname, parse, resolve, sep } from "node:path";

export async function inspectPath(path: string, directory = false) {
  const absolute = resolve(path);
  const root = parse(absolute).root;
  const parts = absolute.slice(root.length).split(sep).filter(Boolean);
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = resolve(current, part);
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (!info) return undefined;
    if (directory || index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) {
      throw new Error("A configuration or storage path is redirected or inaccessible. Use a regular local path.");
    }
    if (index === parts.length - 1) return info;
  }
}

export async function snapshot(path: string) {
  const expected = await inspectPath(path);
  if (!expected) return null;
  const file = await open(path, "r");
  try {
    const info = await file.stat();
    if (!info.isFile() || info.ino !== expected.ino || info.dev !== expected.dev || info.nlink !== 1) {
      throw new Error("The configuration file changed. Try again.");
    }
    if (info.size > 8 * 1024 * 1024) throw new Error("The configuration file is too large.");
    const bytes = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead >= bytes.length || bytesRead !== info.size) {
      throw new Error("The configuration is too large or changed while being read.");
    }
    return { bytes: bytes.subarray(0, bytesRead), mode: info.mode & 0o777 };
  } finally { await file.close(); }
}

export function sameSnapshot(a: Awaited<ReturnType<typeof snapshot>>, b: Awaited<ReturnType<typeof snapshot>>) {
  return a === null || b === null ? a === b : a.mode === b.mode && a.bytes.equals(b.bytes);
}

export async function privateDirectory(path: string) {
  await inspectPath(path, true);
  await mkdir(path, { recursive: true, mode: 0o700 });
  await inspectPath(path, true);
}

export async function replaceFile(path: string, bytes: Buffer, before: Awaited<ReturnType<typeof snapshot>>) {
  await privateDirectory(dirname(path));
  const staged = path + "." + randomUUID() + ".tmp";
  const handle = await open(staged, "wx", before?.mode ?? 0o600);
  try {
    try { await handle.writeFile(bytes); await handle.sync(); }
    finally { await handle.close(); }
    if (!sameSnapshot(before, await snapshot(path))) throw new Error("The configuration changed. Review it again.");
    await rename(staged, path);
  } finally { await rm(staged, { force: true }); }
}
