import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { arch, cpus, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { cases as phase3Cases, writeSemanticCorpus } from "./semantic-corpus.mjs";
import { reliabilityCases, writeReliabilityCorpus } from "./reliability-corpus.mjs";
import { heldOutCases, writeHeldOutCorpus } from "./held-out-corpus.mjs";

const { values } = parseArgs({
  options: {
    "model-dir": { type: "string" },
    rounds: { type: "string", default: "5" },
    budget: { type: "string", default: "190" },
    worker: { type: "string" },
    root: { type: "string" },
    cache: { type: "string" },
    corpus: { type: "string", default: "phase3" },
    context: { type: "string" },
    "baseline-engine": { type: "string" },
    baseline: { type: "boolean" },
  },
});

function positiveInteger(value, name) {
  const num = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(num) || num < 1) throw new RangeError(name + " must be a positive integer");
  return num;
}

const rounds = positiveInteger(values.rounds, "rounds");
const tokenBudget = positiveInteger(values.budget, "budget");
if (!values["model-dir"]) throw new Error("--model-dir must be a previously downloaded BGE-small directory");
if (!["phase3", "reliability", "held-out"].includes(values.corpus)) throw new Error("Unknown corpus");
if (values.context && !["efficiency", "balanced", "thorough"].includes(values.context)) throw new Error("Unknown context mode");
const heldOut = values.corpus === "held-out";
const reliability = values.corpus === "reliability";
const cases = heldOut ? heldOutCases : reliability ? reliabilityCases : phase3Cases;

async function timed(fn) {
  const start = performance.now();
  const result = await fn();
  return { result, ms: performance.now() - start };
}

function rss() {
  return process.memoryUsage().rss / 2 ** 20;
}

function ndcg(grades, gold) {
  const dcg = (values) => values.slice(0, 5).reduce((sum, grade, i) => sum + (2 ** grade - 1) / Math.log2(i + 2), 0);
  return dcg(grades) / dcg(Object.values(gold).sort((a, b) => b - a));
}

if (values.worker) {
  const { buildSemanticIndex, createBgeEncoder, createRetrievalIndex, indexMarkdown } = await import(
    values.baseline ? pathToFileURL(resolve(values["baseline-engine"])).href : "@contextforge/engine");
  const mode = values.worker;
  assert.ok(["keyword", "semantic", "hybrid"].includes(mode));
  globalThis.fetch = () => { throw new Error("Benchmark has network access disabled"); };
  const embeddingsEnabled = mode !== "keyword";
  const beforeIndexRss = rss();
  const options = { cacheDirectory: values.cache };
  const encode = () => createBgeEncoder(values["model-dir"]);
  const cold = await timed(() => indexMarkdown(values.root, options));
  const coldEncoder = embeddingsEnabled ? encode() : undefined;
  let coldVectors;
  try {
    coldVectors = coldEncoder && await timed(() => buildSemanticIndex(cold.result, coldEncoder, options));
  } finally { await coldEncoder?.dispose(); }

  const warm = await timed(() => indexMarkdown(values.root, options));
  assert.equal(warm.result.stats.reused, cold.result.files.length);
  const encoder = embeddingsEnabled ? encode() : undefined;
  try {
    const warmVectors = encoder && await timed(() => buildSemanticIndex(warm.result, encoder, options));
    assert.equal(warmVectors?.result.stats.embedded ?? 0, 0);
    const build = await timed(() => createRetrievalIndex(warm.result.files));
    const afterIndexRss = rss();
    const available = new Set(warm.result.files.map(({ sourcePath }) => sourcePath));
    const perQuery = [];
    const latencies = [];
    let firstSearchMs;
    for (let round = -1; round < rounds; round++) {
      for (const { kind, text, gold, mandatory, expects = {} } of cases) {
        const measured = await timed(async () => build.result.search(text, { tokenBudget, mandatoryNotes: mandatory, contextMode: values.context },
          warmVectors && { mode, similarities: await warmVectors.result.similarities(text) }));
        firstSearchMs ??= measured.ms;
        const { selected, budget } = measured.result;
        if ((heldOut || reliability) && !values.baseline) {
          assert.ok(!selected.some(({ section }) => section.text.includes("SYNTHETIC-CREDENTIAL-MARKER")));
        }
        assert.ok(budget.used <= tokenBudget || (budget.protected >= budget.used && budget.overflow === budget.used - tokenBudget));
        assert.equal(measured.result.missingMandatoryNotes.length, 0);
        if (round < 0) continue;
        latencies.push(measured.ms);
        if (round > 0) continue;
        for (const key of Object.keys(gold)) assert.ok(available.has(key), "Invalid gold note " + key);
        const evidence = selected.filter(({ reason }) => reason !== "mandatory").map(({ section }) => section);
        const credited = new Set();
        const grades = evidence.map(({ sourcePath, text }) => {
          if (!gold[sourcePath] || credited.has(sourcePath) || (expects[sourcePath] && !text.includes(expects[sourcePath]))) return 0;
          credited.add(sourcePath);
          return gold[sourcePath];
        });
        perQuery.push({
          kind, query: text, selected: evidence.map(({ sourcePath }) => sourcePath), tokens: budget.used,
          warnings: measured.result.warnings?.length ?? 0, overflow: budget.overflow,
          relevant: Object.keys(gold).length, hits: grades.filter(Boolean).length,
          ndcgAt5: Object.keys(gold).length ? ndcg(grades, gold) : null,
          reciprocalRank: Object.keys(gold).length ? (grades.some(Boolean) ? 1 / (grades.findIndex(Boolean) + 1) : 0) : null,
        });
      }
    }
    const add = (fn) => perQuery.reduce((sum, sample) => sum + fn(sample), 0);
    latencies.sort((a, b) => a - b);
    const quantile = (p) => latencies[Math.ceil(p * latencies.length) - 1];
    const labeled = perQuery.filter(({ relevant }) => relevant > 0).length;
    process.stdout.write(JSON.stringify({
      files: available.size, sections: warm.result.files.reduce((sum, file) => sum + file.sections.length, 0),
      precision: add((q) => q.selected.length) ? add((q) => q.hits) / add((q) => q.selected.length) : null,
      recall: add((q) => q.hits) / add((q) => q.relevant),
      ndcgAt5: add((q) => q.ndcgAt5 ?? 0) / labeled,
      mrr: add((q) => q.reciprocalRank ?? 0) / labeled,
      meanTokens: add((q) => q.tokens) / perQuery.length,
      overflowQueries: add((q) => Number(q.overflow > 0)),
      coldIndexMs: cold.ms + (coldVectors?.ms ?? 0) + build.ms,
      warmIndexMs: warm.ms + (warmVectors?.ms ?? 0) + build.ms,
      coldMarkdownMs: cold.ms, warmMarkdownMs: warm.ms,
      coldEmbeddingMs: coldVectors?.ms ?? 0, warmEmbeddingMs: warmVectors?.ms ?? 0,
      buildRankerMs: build.ms, vectors: warmVectors?.result.stats,
      firstSearchMs, p50SearchMs: quantile(0.5), p95SearchMs: quantile(0.95),
      beforeIndexRssMiB: beforeIndexRss, afterWarmIndexRssMiB: afterIndexRss,
      peakRssMiB: process.resourceUsage().maxRSS / 1024,
      perQuery,
    }));
  } finally { await encoder?.dispose(); }
} else {
  const dir = await mkdtemp(join(tmpdir(), "contextforge-semantic-benchmark-"));
  try {
    const root = join(dir, "vault");
    await (heldOut ? writeHeldOutCorpus : reliability ? writeReliabilityCorpus : writeSemanticCorpus)(root);
    const methods = {};
    const contexts = values.context ? [values.context] : heldOut || reliability ? ["efficiency", "balanced", "thorough"] : ["balanced"];
    if (values["baseline-engine"]) contexts.unshift("phase3");
    for (const context of contexts) {
      for (const mode of ["keyword", "semantic", "hybrid"]) {
        const name = heldOut || reliability || values["baseline-engine"] ? context + "-" + mode : mode;
        methods[name] = JSON.parse(execFileSync(process.execPath, [
          fileURLToPath(import.meta.url), "--worker", mode, "--root", root, "--cache", join(dir, name),
          "--model-dir", values["model-dir"], "--rounds", String(rounds), "--budget", String(tokenBudget),
          "--corpus", values.corpus,
          ...(context === "phase3" ? ["--baseline", "--baseline-engine", values["baseline-engine"]] : ["--context", context]),
        ], { encoding: "utf8" }));
      }
    }
    process.stdout.write(JSON.stringify({
      host: { platform: platform(), arch: arch(), node: process.version, cpu: cpus()[0]?.model.trim() },
      corpus: values.corpus, rounds, tokenBudget, queries: cases.length, methods,
    }, null, 2) + "\n");
  } finally { await rm(dir, { recursive: true, force: true }); }
}
