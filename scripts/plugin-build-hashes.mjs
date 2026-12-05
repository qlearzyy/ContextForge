import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const dist = new URL("../packages/obsidian/dist/", import.meta.url);
const files = ["main.js", "manifest.json", "styles.css"];
const assets = await Promise.all(files.map((name) => readFile(new URL(name, dist))));
const totalBytes = assets.reduce((total, asset) => total + asset.length, 0);
assert.ok(totalBytes < 5_000_000, "Combined plugin assets must be below 5 MB.");
const sums = files.map((name, index) =>
  createHash("sha256").update(assets[index]).digest("hex") + "  " + name);
await writeFile(new URL("SHA256SUMS.txt", dist), sums.join("\n") + "\n");
