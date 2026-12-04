import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { arch, cpus, platform, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { countContextTokens, createRetrievalIndex, indexMarkdown, renderContext, renderSection } from "@contextforge/engine";
import { createSyntheticVault, sectionKey } from "./synthetic-vault.mjs";

const { values } = parseArgs({
  options: {
    projects: { type: "string", default: "12" },
    rounds: { type: "string", default: "3" },
    budget: { type: "string", default: "240" },
  },
});

function positiveInteger(value, name) {
  const num = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(num) || num < 1) throw new RangeError(name + " must be a positive integer");
  return num;
}

const projectCount = positiveInteger(values.projects, "projects");
const rounds = positiveInteger(values.rounds, "rounds");
const tokenBudget = positiveInteger(values.budget, "budget");
const temp = await mkdtemp(join(tmpdir(), "contextforge-benchmark-"));

function measure(fn) {
  const start = performance.now();
  const result = fn();
  return { result, ms: performance.now() - start };
}

async function measureAsync(fn) {
  const start = performance.now();
  const result = await fn();
  return { result, ms: performance.now() - start };
}

function simpleTerms(text) {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
}

function keywordBaseline(sections, query, mandatoryNotes) {
  const terms = [...simpleTerms(query)];
  const mandatory = new Set(mandatoryNotes);
  const selected = sections.filter(({ section }) => mandatory.has(section.sourcePath));
  const candidates = sections.filter(({ section }) => !mandatory.has(section.sourcePath))
    .map((entry) => ({ entry, hits: terms.filter((term) => entry.terms.has(term)).length }))
    .filter(({ hits }) => hits > 0)
    .sort((a, b) => b.hits - a.hits);
  const blocks = selected.map(({ block }) => block);
  let tokens = countContextTokens(blocks.join("\n\n"));
  if (tokens <= tokenBudget) {
    for (const { entry } of candidates) {
      const proposed = countContextTokens([...blocks, entry.block].join("\n\n"));
      if (proposed > tokenBudget) continue;
      blocks.push(entry.block);
      selected.push(entry);
      tokens = proposed;
    }
  }
  return { sections: selected.map(({ section }) => section), tokens };
}

function quality(result, expected) {
  const actual = new Set(result.sections.map(sectionKey));
  const hits = expected.filter((key) => actual.has(key)).length;
  return { hits, selected: actual.size, expected: expected.length, tokens: result.tokens };
}

function summarize(results, times, fullTokens) {
  const totals = results.reduce((sum, item) => ({
    hits: sum.hits + item.hits,
    selected: sum.selected + item.selected,
    expected: sum.expected + item.expected,
    tokens: sum.tokens + item.tokens,
  }), { hits: 0, selected: 0, expected: 0, tokens: 0 });
  const latency = [...times].sort((a, b) => a - b);
  const quantile = (p) => latency[Math.max(0, Math.ceil(p * latency.length) - 1)];
  return {
    precision: totals.selected ? totals.hits / totals.selected : null,
    recall: totals.expected ? totals.hits / totals.expected : null,
    relevantReturned: totals.hits,
    expected: totals.expected,
    returned: totals.selected,
    meanTokens: totals.tokens / results.length,
    tokenReduction: 1 - totals.tokens / (fullTokens * results.length),
    ...(latency.length ? { p50Ms: quantile(0.5), p95Ms: quantile(0.95) } : {}),
  };
}

function memoryMiB() {
  const { rss, heapUsed } = process.memoryUsage();
  return { rss: rss / 2 ** 20, heapUsed: heapUsed / 2 ** 20 };
}

try {
  const root = join(temp, "vault");
  const options = { cacheDirectory: join(temp, "cache") };
  const queries = await createSyntheticVault(root, projectCount);
  const startMemory = memoryMiB();
  const cold = await measureAsync(() => indexMarkdown(root, options));
  const warm = await measureAsync(() => indexMarkdown(root, options));
  assert.equal(warm.result.stats.reused, cold.result.files.length);
  const sections = warm.result.files.flatMap((note) => note.sections);
  const keys = new Set(sections.map(sectionKey));
  for (const query of queries) {
    for (const key of query.expected) assert.ok(keys.has(key), "Invalid gold section: " + key);
  }

  const build = measure(() => createRetrievalIndex(warm.result.files));
  const searchMemory = memoryMiB();
  const baselineSections = sections.map((section) => ({
    section, terms: simpleTerms(section.text), block: renderSection(section),
  }));
  const fullTokens = countContextTokens(renderContext(sections));
  const bm25Times = [];
  const keywordTimes = [];
  const perQuery = [];

  for (let round = -1; round < rounds; round++) {
    for (const { name, query, mandatoryNotes, expected } of queries) {
      const bm25 = measure(() => build.result.search(query, { tokenBudget, mandatoryNotes }));
      const keyword = measure(() => keywordBaseline(baselineSections, query, mandatoryNotes));
      assert.equal(bm25.result.budget.overflow, 0, "Gold benchmark budget must fit mandatory context");
      if (round < 0) continue;
      bm25Times.push(bm25.ms);
      keywordTimes.push(keyword.ms);
      if (round === 0) {
        perQuery.push({
          name, query,
          bm25: quality({
            sections: bm25.result.selected.map(({ section }) => section), tokens: bm25.result.budget.used,
          }, expected),
          keyword: quality(keyword.result, expected),
          fullVault: quality({ sections, tokens: fullTokens }, expected),
        });
      }
    }
  }

  const output = {
    host: { platform: platform(), arch: arch(), node: process.version, cpu: cpus()[0]?.model },
    corpus: { projects: projectCount, files: warm.result.files.length, sections: sections.length, queries: queries.length },
    tokenBudget, timedRounds: rounds, fullTokens,
    indexingMs: { cold: cold.ms, warm: warm.ms, buildSearch: build.ms },
    memoryMiB: { beforeIndex: startMemory, afterSearchBuild: searchMemory,
      afterBenchmark: memoryMiB(), peakRss: process.resourceUsage().maxRSS / 1024 },
    methods: {
      bm25: summarize(perQuery.map((sample) => sample.bm25), bm25Times, fullTokens),
      keyword: summarize(perQuery.map((sample) => sample.keyword), keywordTimes, fullTokens),
      fullVault: summarize(perQuery.map((sample) => sample.fullVault), [], fullTokens),
    },
    perQuery,
  };
  process.stdout.write(JSON.stringify(output, null, 2) + "\n");
} finally {
  await rm(temp, { recursive: true, force: true });
}
