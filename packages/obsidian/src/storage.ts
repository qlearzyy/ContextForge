import { homedir } from "node:os";
import { join } from "node:path";

export const storageRoot = join(homedir(), ".contextforge", "obsidian");

export function modelDirectory(root: string) {
  return join(root, "models", "bge-small-en-v1.5");
}
