import { readdir } from "node:fs/promises";
import { join, posix, resolve } from "node:path";

export interface MarkdownExclusions {
  excludeFolders?: readonly string[];
  excludeFiles?: readonly string[];
}

export function matchesExclusion(path: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => path === pattern ||
    (process.platform === "win32" && path.toLowerCase() === pattern.toLowerCase()) ||
    posix.matchesGlob(path, pattern));
}

export function isExcluded(path: string, { excludeFiles = [], excludeFolders = [] }: MarkdownExclusions): boolean {
  if (matchesExclusion(path, excludeFiles)) return true;
  for (let folder = posix.dirname(path); folder !== "." && folder !== "/"; folder = posix.dirname(folder)) {
    if (matchesExclusion(folder, excludeFolders)) return true;
  }
  return false;
}

export async function discoverMarkdown(
  directory: string,
  { excludeFolders = [], excludeFiles = [] }: MarkdownExclusions = {},
  signal?: AbortSignal,
): Promise<string[]> {
  const root = resolve(directory);
  const folders = [""];
  const files: string[] = [];

  while (folders.length > 0) {
    signal?.throwIfAborted();
    const folder = folders.pop()!;
    const entries = await readdir(join(root, folder), { withFileTypes: true });

    for (const entry of entries) {
      const sourcePath = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory() && !matchesExclusion(sourcePath, excludeFolders)) {
        folders.push(sourcePath);
      } else if (entry.isFile() && /\.(?:md|markdown)$/i.test(entry.name) &&
        !matchesExclusion(sourcePath, excludeFiles)) {
        files.push(sourcePath);
      }
    }
  }

  return files.sort();
}
