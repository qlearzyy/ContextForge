import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildSemanticIndex, createRetrievalIndex, downloadBgeModel, extractSections, indexMarkdown } from "@contextforge/engine";

function note(sourcePath, text) {
  return { sourcePath, hash: "", sections: extractSections(text, sourcePath) };
}

function snapshot(root, files) {
  return { sourceRoot: root, files, stats: { parsed: 0, reused: 0, removed: 0 } };
}

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), "contextforge-vectors-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  return { temp, cacheDirectory: join(temp, "cache") };
}

test("custom model transport uses pinned URLs and never persists rejected downloads", async (t) => {
  const { temp } = await fixture(t);
  const path = join(temp, "config.json");
  await assert.rejects(downloadBgeModel(temp, async (url) => {
    assert.equal(url, "https://huggingface.co/Xenova/bge-small-en-v1.5/resolve/ea104dacec62c0de699686887e3f920caeb4f3e3/config.json");
    return [Buffer.from("invalid model")];
  }), /checksum mismatch/);
  await assert.rejects(readFile(path), { code: "ENOENT" });
  await assert.rejects(downloadBgeModel(temp, async () => [Buffer.alloc(8193)]), /file size/);
  await assert.rejects(readFile(path), { code: "ENOENT" });
});

function stub(calls, id = "test-model-v1") {
  return {
    id,
    dimensions: 3,
    async embed(texts, kind) {
      calls.push({ texts, kind });
      return texts.map((text) => /bicycle|pedal/i.test(text)
        ? new Float32Array([1, 0, 0]) : new Float32Array([0, 1, 0]));
    },
  };
}

test("reuses vectors by embedding input while preserving fresh source locations and model identity", async (t) => {
  const { temp, cacheDirectory } = await fixture(t);
  const a = note("a.md", "# Cycling\nThe bicycle has eight gears.\n");
  const b = note("b.md", "# Design\nOther material.\n");
  const calls = [];
  const encoder = stub(calls);
  const options = { cacheDirectory, batchSize: 1 };

  const cold = await buildSemanticIndex(snapshot(temp, [a, b]), encoder, options);
  assert.equal(cold.stats.embedded, 2);
  assert.equal(calls.length, 2);
  calls.length = 0;

  const moved = { ...a, sourcePath: "moved.md", sections: a.sections.map((section) => ({
    ...section, sourcePath: "moved.md", startLine: 3, endLine: 4,
  })) };
  const changed = note("b.md", "# Design\nNew implementation.\n");
  const warm = await buildSemanticIndex(snapshot(temp, [moved, changed]), encoder, options);
  assert.equal(warm.stats.reused, 1);
  assert.equal(warm.stats.embedded, 1);
  assert.equal(calls.length, 1);
  assert.match(calls[0].texts[0], /New implementation/);
  const matches = await warm.similarities("pedal");
  assert.equal(matches.get(moved.sections[0]), 1);
  assert.equal(matches.get(changed.sections[0]), 0);
  assert.equal(calls.at(-1).kind, "query");

  const rebuilt = await buildSemanticIndex(snapshot(temp, [moved, changed]), stub([], "test-model-v2"), options);
  assert.equal(rebuilt.stats.embedded, 2);
  const otherRoot = await buildSemanticIndex(snapshot(temp + "-other", [moved, changed]), stub([], "test-model-v2"), options);
  assert.equal(otherRoot.stats.reused, 0);
});

test("global and embedding-only exclusions keep sensitive files out of inference and prune older vectors", async (t) => {
  const { temp, cacheDirectory } = await fixture(t);
  const root = join(temp, "vault");
  await mkdir(join(root, "secret", "nested"), { recursive: true });
  await writeFile(join(root, "secret", "nested", "payroll.md"), "# Payroll\nPrivate ledger.\n");
  await writeFile(join(root, "off.md"), "# Off\nAvoid this content.\n");
  await writeFile(join(root, "tagged.md"), "# Intro\nThis is confidential.\n## Policy\n#No-Embed/internal\n");
  await writeFile(join(root, "open.md"), "# Cycling\nUse the bicycle.\n");
  const options = { cacheDirectory, excludeFolders: ["secret"], excludeFiles: ["off.md"] };
  const calls = [];
  const encoder = stub(calls);

  const full = await indexMarkdown(root, { cacheDirectory, excludeFiles: ["off.md"] });
  await buildSemanticIndex(full, encoder, { cacheDirectory });
  assert.equal(calls.flatMap(({ texts }) => texts).some((text) => /confidential|Avoid this content/.test(text)), false);
  assert.equal(calls.flatMap(({ texts }) => texts).some((text) => /Private ledger/.test(text)), true);
  calls.length = 0;

  const partial = await indexMarkdown(root, { cacheDirectory });
  const pruned = await buildSemanticIndex(partial, encoder, options);
  assert.deepEqual(pruned.stats, { sections: 1, embedded: 0, reused: 1, excludedFiles: 3, skippedSections: 0,
    splitSections: 0, windows: 1, vectorBytes: 12 });
  assert.equal(calls.length, 0);
  assert.deepEqual([...await pruned.similarities("pedal")].map(([section]) => section.sourcePath), ["open.md"]);
  const cache = join(cacheDirectory, "contextforge-embeddings.bin");
  assert.equal((await readFile(cache)).length, 32 + 32 + 12);
});

test("caps sections and vector memory, reuses unchanged windows, and rebuilds malformed snapshots", async (t) => {
  const { temp, cacheDirectory } = await fixture(t);
  const options = { cacheDirectory, maxSections: 1, maxInputChars: 20 };
  const data = (tail) => snapshot(temp, [
    note("a.md", "# Cycling\nUse the bicycle. " + tail),
    note("b.md", "# Other\nAdditional note"),
  ]);
  const encoder = stub([]);
  const limited = await buildSemanticIndex(data("before"), encoder, options);
  assert.equal(limited.stats.skippedSections, 1);
  assert.equal(limited.stats.splitSections, 1);
  const updated = await buildSemanticIndex(data("after"), encoder, options);
  assert.ok(updated.stats.reused >= 1);
  assert.ok(updated.stats.embedded >= 1);
  await writeFile(join(cacheDirectory, "contextforge-embeddings.bin"), "truncated");
  assert.equal((await buildSemanticIndex(data("after"), encoder, options)).stats.embedded, updated.stats.windows);

  const skipped = await buildSemanticIndex(data("after"), encoder, { ...options, maxVectorMiB: 0 });
  assert.equal(skipped.stats.skippedSections, 2);
  assert.equal(skipped.stats.vectorBytes, 0);
  assert.equal((await skipped.similarities("pedal")).size, 0);
});

test("prunes newly ineligible vectors before a missing encoder can abort the refresh", async (t) => {
  const { temp, cacheDirectory } = await fixture(t);
  const secret = note("private.md", "# Secret\nLeave this out.");
  const open = note("public.md", "# Public\nBicycle.");
  const broad = snapshot(temp, [secret]);
  const encoder = stub([]);
  await buildSemanticIndex(broad, encoder, { cacheDirectory });
  await assert.rejects(buildSemanticIndex(snapshot(temp, [secret, open]), {
    ...encoder,
    async embed() { throw new Error("model unavailable"); },
  }, { cacheDirectory, excludeFiles: ["private.md"] }), /unavailable/);
  assert.equal((await readFile(join(cacheDirectory, "contextforge-embeddings.bin"))).length, 32);
});

test("ranks semantic evidence by cosine and fuses common results with reciprocal rank", () => {
  const other = note("a.md", "# Bicycle\nRide to the store.");
  const both = note("b.md", "# Transmission\nA bicycle changes gears.");
  const semanticOnly = note("c.md", "# Mechanics\nPress a pedal.");
  const mandatory = note("rules.md", "# Safety\nKeep this even if it exceeds the budget.");
  const ranker = createRetrievalIndex([other, both, semanticOnly, mandatory]);
  const similarities = new Map([[semanticOnly.sections[0], 0.96], [both.sections[0], 0.85]]);
  const dense = ranker.search("bicycle", { includeLinked: false }, { mode: "semantic", similarities });
  assert.deepEqual(dense.selected.map(({ section }) => section.sourcePath), ["c.md", "b.md"]);
  assert.equal(dense.selected[0].explanation.semanticScore, 0.96);
  const hybrid = ranker.search("bicycle", { includeLinked: false }, { mode: "hybrid", similarities });
  assert.equal(hybrid.selected[0].section.sourcePath, "b.md");
  assert.equal(hybrid.selected[0].reason, "hybrid");
  assert.equal(hybrid.selected[0].explanation.semanticRank, 2);
  assert.ok(hybrid.selected[0].explanation.keywordRank);
  assert.deepEqual(ranker.search("bicycle", {}, { mode: "hybrid", similarities: new Map() }), ranker.search("bicycle"));
  const mandatoryFirst = ranker.search("bicycle", { tokenBudget: 0, mandatoryNotes: ["rules.md"] }, { mode: "hybrid", similarities });
  assert.equal(mandatoryFirst.selected[0].section.text, mandatory.sections[0].text);
  assert.equal(mandatoryFirst.selected.length, 1);
  assert.ok(mandatoryFirst.budget.overflow > 0);
});
