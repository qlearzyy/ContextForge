import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { bgeArtifactPaths } from "@contextforge/engine/model";

export const storageRoot = join(homedir(), ".contextforge", "obsidian");

export function modelDirectory(root: string) {
  return join(root, "models", "bge-small-en-v1.5");
}

export const cacheFiles = ["contextforge-index.json", "contextforge-embeddings.bin"] as const;

// Walk only fixed app paths. A missing component is safe to create, but
// redirected directories and non-regular or hard-linked files are refused.
export async function checkStorage(root: string, directory: string, files: readonly string[]) {
  const appParent = dirname(dirname(root));
  for (const file of files) {
    const target = join(directory, file);
    const fromRoot = relative(root, target);
    const parts = relative(appParent, target).split(sep);
    if (!fromRoot || isAbsolute(fromRoot) || fromRoot.split(sep)[0] === ".." ||
      parts[0] !== ".contextforge" || parts[1] !== "obsidian" ||
      parts.some((part) => !part || part === "..")) {
      throw new Error("Token Saver storage is outside the expected application directory.");
    }
    let path = appParent;
    for (const [index, part] of parts.entries()) {
      path = join(path, part);
      try {
        const info = await lstat(path);
        const permissible = index === parts.length - 1
          ? info.isFile() && info.nlink === 1
          : info.isDirectory();
        if (!permissible) throw new Error("Token Saver storage contains a redirected or invalid path.");
      } catch (error) {
        if (error instanceof Error && "code" in error && error.code === "ENOENT") break;
        throw error;
      }
    }
  }
}

export async function checkedModelDirectory(root: string) {
  const directory = modelDirectory(root);
  await checkStorage(root, directory, bgeArtifactPaths);
  return directory;
}
