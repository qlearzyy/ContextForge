import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { arch, cpus, platform, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildSemanticIndex, createBgeEncoder, createRetrievalIndex, indexMarkdown } from "@contextforge/engine";

const sizes = [100, 1000, 5000, 10000];
const budget = 500;
const noteOptions = {
  "00-project/lease.md": "# Shipment worker lease\n\nEach shipment dispatch owns a fenced lease. Compare the fencing epoch before writing. [[receipts]]\n",
  "00-project/receipts.md": "# Dispatch acknowledgement\n\nPersist the handoff receipt before acknowledging shipment dispatch. A replay returns the original receipt.\n",
  "00-project/retry.md": "# Retry policy\n\nA permanent reject goes to quarantine. Retry transient errors after backoff with jitter so clients do not synchronize.\n",
  "00-project/contract.md": "---\nstatus: active\nsupersedes: old-runbook.md\n---\n# FUL-608 restart\n\nSet FUL-608 handoff mode to drain before restart.\n",
  "00-project/old-runbook.md": "---\nstatus: archived\n---\n# FUL-608 restart\n\nSet FUL-608 handoff mode to flush before restart.\n",
  "zz-project/federation.md": "# Federation schema changes\n\nRelease a read-compatible consumer before the producer adds a federation event field.\n",
};
const queries = [
  { id: "linked", text: "shipment dispatch fenced lease and handoff receipt", gold: ["00-project/lease.md", "00-project/receipts.md"] },
  { id: "paraphrase", text: "Prevent the herd of callers from making the next attempt in lockstep", gold: ["00-project/retry.md"] },
  { id: "conflict", text: "FUL-608 restart flush", gold: ["00-project/contract.md", "00-project/old-runbook.md"] },
  { id: "late-file", text: "federation schema changes", gold: ["zz-project/federation.md"] },
  { id: "unrelated", text: "baroque harpsichord temperament", gold: [] },
];
const { values } = parseArgs({ options: {
  "model-dir": { type: "string" }, root: { type: "string" }, cache: { type: "string" }, worker: { type: "string" },
  size: { type: "string" }, "max-sections": { type: "string" },
} });
if (values.size && !sizes.includes(Number(values.size))) throw new Error("Use a supported fixture size");
const maxSections = Number(values["max-sections"] ?? 5000);
if (!Number.isInteger(maxSections) || maxSections < 0 || maxSections > 10000) throw new RangeError("Invalid section limit");

async function writeVault(root, size) {
  for (const [file, text] of Object.entries(noteOptions)) {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text);
  }
  const teams = ["checkout", "shipping", "inventory", "fulfilment", "finance", "catalog", "support", "platform"];
  const runbooks = ["alerts", "handoff", "deploy", "restoration", "inventory", "routing", "batch", "security"];
  for (let i = 0; i < size - Object.keys(noteOptions).length; i += 64) {
    await Promise.all(Array.from({ length: Math.min(64, size - Object.keys(noteOptions).length - i) }, async (_, j) => {
      const id = i + j;
      const team = teams[id % teams.length];
      const runbook = runbooks[Math.floor(id / teams.length) % runbooks.length];
      const folder = join(root, "ops", team);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, `${runbook}-${String(id).padStart(5, "0")}.md`),
        `# ${team} ${runbook} OPS-${id}\n\nFor the ${team} ${runbook} runbook, check regional dashboards and contact the on-call owner.\n` +
        `Record queue depth and last deployment. Hold changes during escalation. Ticket OPS-${id} tracks the checklist.\n`);
    }));
  }
}

async function timed(action) {
  const start = performance.now();
  const result = await action();
  return { ms: performance.now() - start, result };
}
const sampleMemory = () => Object.fromEntries(Object.entries(process.memoryUsage()).map(([key, bytes]) => [key, bytes / 2 ** 20]));

async function measure() {
  const mode = values.worker;
  assert.ok(["keyword", "semantic+hybrid"].includes(mode));
  globalThis.fetch = () => { throw new Error("Network disabled during scale measurement"); };
  const cpu = process.cpuUsage();
  const memory = { before: sampleMemory() };
  const options = { cacheDirectory: values.cache, maxSections };
  const cold = await timed(async () => (await indexMarkdown(values.root, options)).files.length);
  assert.equal(cold.result, Number(values.size));
  const warm = await timed(() => indexMarkdown(values.root, options));
  assert.equal(warm.result.stats.reused, cold.result);
  const ranker = await timed(() => createRetrievalIndex(warm.result.files));
  memory.afterMarkdownAndBM25 = sampleMemory();
  const encoder = mode === "semantic+hybrid" ? createBgeEncoder(values["model-dir"], 2) : undefined;
  let embedding, warmEmbedding;
  let lateFileVector;
  try {
    if (encoder) {
      embedding = await timed(async () => (await buildSemanticIndex(warm.result, encoder, options)).stats);
      memory.afterEmbedding = sampleMemory();
      warmEmbedding = await timed(() => buildSemanticIndex(warm.result, encoder, options));
      assert.equal(warmEmbedding.result.stats.embedded, 0);
    }
    const modes = encoder ? ["semantic", "hybrid"] : ["keyword"];
    const searches = {};
    for (const method of modes) {
      const latencies = [];
      const outcomes = [];
      for (let round = -1; round < 3; round++) {
        for (const item of queries) {
          const result = await timed(async () => {
            const similarities = await warmEmbedding?.result.similarities(item.text);
            if (round < 0 && item.id === "late-file" && similarities) {
              lateFileVector = [...similarities.keys()].some(({ sourcePath }) => sourcePath === item.gold[0]);
            }
            return ranker.result.search(item.text, { tokenBudget: budget }, similarities && { mode: method, similarities });
          });
          if (round < 0) continue;
          latencies.push(result.ms);
          if (round > 0) continue;
          const found = [...new Set(result.result.selected.map(({ section }) => section.sourcePath))];
          outcomes.push({ id: item.id, expected: item.gold.length, found,
            missing: item.gold.filter((path) => !found.includes(path)),
            hits: found.filter((path) => item.gold.includes(path)).length, warnings: result.result.warnings.length,
            tokens: result.result.budget.used });
        }
      }
      const sum = (get) => outcomes.reduce((total, result) => total + get(result), 0);
      const sorted = latencies.sort((a, b) => a - b);
      searches[method] = { samples: sorted.length,
        p50Ms: sorted[Math.ceil(sorted.length * 0.50) - 1], p95Ms: sorted[Math.ceil(sorted.length * 0.95) - 1],
        precision: sum((r) => r.found.length) ? sum((r) => r.hits) / sum((r) => r.found.length) : null,
        recall: sum((r) => r.hits) / sum((r) => r.expected), outcomes };
    }
    memory.afterSearch = sampleMemory();
    if (encoder) {
      await encoder.dispose();
      memory.afterModelDispose = sampleMemory();
    }
    const used = process.cpuUsage(cpu);
    return { markdownColdMs: cold.ms, markdownWarmMs: warm.ms, rankerMs: ranker.ms,
      embeddingColdMs: embedding?.ms, embeddingWarmMs: warmEmbedding?.ms, vectors: embedding?.result,
      lateFileVector,
      processCpuMs: (used.user + used.system) / 1000, peakRssMiB: process.resourceUsage().maxRSS / 1024, memory, searches };
  } finally { await encoder?.dispose(); }
}

if (values.worker) {
  console.log(JSON.stringify(await measure()));
} else {
  const temp = await mkdtemp(join(tmpdir(), "contextforge-scale-"));
  try {
    const runs = {};
    for (const size of values.size ? [Number(values.size)] : sizes) {
      const root = join(temp, String(size), "vault");
      await writeVault(root, size);
      runs[size] = {};
      for (const mode of values["model-dir"] ? ["keyword", "semantic+hybrid"] : ["keyword"]) {
        runs[size][mode] = JSON.parse(execFileSync(process.execPath, [
          fileURLToPath(import.meta.url), "--worker", mode, "--root", root, "--cache", join(temp, String(size), mode),
          "--size", String(size), "--max-sections", String(maxSections),
          ...(values["model-dir"] ? ["--model-dir", resolve(values["model-dir"])] : []),
        ], { encoding: "utf8", timeout: 240_000, windowsHide: true }));
      }
      console.error("Measured synthetic vault of " + size + " notes");
    }
    console.log(JSON.stringify({ host: { platform: platform(), arch: arch(), node: process.version, cpu: cpus()[0]?.model.trim() },
      budget, maxSections, runs }, null, 2));
  } finally { await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
}
