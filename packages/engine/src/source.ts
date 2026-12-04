import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { isExcluded } from "./discovery.js";
import type { MarkdownExclusions } from "./discovery.js";
import { hasSensitivityMarker } from "./privacy.js";
import { extractSectionSpans } from "./sections.js";

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export class VaultPolicyError extends Error {
  constructor() { super("Source is unavailable under the vault policy"); }
}

export function decodeMarkdown(bytes: Uint8Array, sourcePath: string): string {
  try {
    return decoder.decode(bytes);
  } catch (cause) {
    throw new Error("Invalid UTF-8 in " + sourcePath, { cause });
  }
}

export async function readVaultBytes(root: string, sourcePath: string, exclusions: MarkdownExclusions): Promise<Buffer> {
  const segments = sourcePath.split("/");
  if (!/\.(?:md|markdown)$/i.test(sourcePath) || /^[a-z]:/i.test(sourcePath) ||
    /[\\\0]/.test(sourcePath) || (process.platform === "win32" && sourcePath.includes(":")) ||
    segments.some((segment) => !segment || segment === "." || segment === ".." ||
      (process.platform === "win32" && /[ .]$/.test(segment)))) {
    throw new Error("Expected a root-relative Markdown path: " + JSON.stringify(sourcePath));
  }

  if (isExcluded(sourcePath, exclusions)) throw new VaultPolicyError();
  let filename = root;
  for (const [i, segment] of segments.entries()) {
    filename = join(filename, segment);
    const info = await lstat(filename);
    if (!(i === segments.length - 1 ? info.isFile() : info.isDirectory())) {
      throw new VaultPolicyError();
    }
  }

  const resolved = await realpath(filename);
  const actualPath = relative(root, resolved).split(sep).join("/");
  const samePath = process.platform === "win32"
    ? actualPath.toLowerCase() === sourcePath.toLowerCase() : actualPath === sourcePath;
  if (!samePath || isExcluded(actualPath, exclusions)) throw new VaultPolicyError();
  const flags = constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const file = await open(filename, flags);
  try {
    const [opened, current] = await Promise.all([file.stat(), lstat(filename)]);
    if (!opened.isFile() || opened.nlink !== 1 || !current.isFile() ||
      opened.dev !== current.dev || opened.ino !== current.ino || await realpath(filename) !== resolved) {
      throw new VaultPolicyError();
    }
    return await file.readFile();
  } finally {
    await file.close();
  }
}

export async function readSourceNote(
  directory: string, sourcePath: string, exclusions: MarkdownExclusions = {}, expectedSourceRoot?: string,
): Promise<string> {
  const root = await realpath(directory);
  if (expectedSourceRoot !== undefined && root !== expectedSourceRoot) throw new VaultPolicyError();
  const source = decodeMarkdown(await readVaultBytes(root, sourcePath, exclusions), sourcePath);
  if (hasSensitivityMarker(extractSectionSpans(source))) throw new VaultPolicyError();
  return source;
}
