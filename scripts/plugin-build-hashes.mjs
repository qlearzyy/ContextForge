import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const dist = new URL("../packages/obsidian/dist/", import.meta.url);
const files = ["main.js", "manifest.json", "styles.css"];
const sums = await Promise.all(files.map(async (name) => {
  const bytes = await readFile(new URL(name, dist));
  if (name === "main.js") assert.ok(bytes.length < 5_000_000, "Plugin bundle must be below 5 MB.");
  return createHash("sha256").update(bytes).digest("hex") + "  " + name;
}));
await writeFile(new URL("SHA256SUMS.txt", dist), sums.join("\n") + "\n");
