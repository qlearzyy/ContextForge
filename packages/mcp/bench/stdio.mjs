import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { arch, cpus, platform, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { countContextTokens } from "@contextforge/engine";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { heldOutCases, writeHeldOutCorpus } from "../../../benchmarks/held-out-corpus.mjs";

const { values } = parseArgs({ options: { "model-dir": { type: "string" }, rounds: { type: "string", default: "5" } } });
const rounds = Number(values.rounds);
if (!Number.isSafeInteger(rounds) || rounds < 1 || rounds > 100) throw new RangeError("Invalid rounds");
const server = fileURLToPath(new URL("../bin/contextforge-mcp.js", import.meta.url));
const temp = await mkdtemp(join(tmpdir(), "contextforge-mcp-bench-"));
const root = join(temp, "isolated vault");
const probe = "data:text/javascript," + encodeURIComponent([
  "import { writeSync } from 'node:fs';",
  "globalThis.fetch=()=>{throw Error('Network disabled for benchmark')};",
  "process.on('exit',()=>writeSync(2,'MCP_BENCH '+JSON.stringify({rss:process.memoryUsage().rss,peakRssKiB:process.resourceUsage().maxRSS})+'\\n'));",
].join("\n"));

function hasGold(entry, item) {
  return item.gold[entry.path] && (!item.expects[entry.path] || entry.text.includes(item.expects[entry.path]));
}

async function timed(fn) {
  const started = performance.now();
  const result = await fn();
  return { result, ms: performance.now() - started };
}

async function measure(mode) {
  const config = join(temp, mode + ".json");
  await writeFile(config, JSON.stringify({
    cacheDirectory: join(temp, mode), vaults: [{ id: "benchmark", path: root, mode, tokenBudget: 280,
      ...(mode !== "keyword" ? { embeddings: { modelDirectory: resolve(values["model-dir"]) } } : {}) }],
  }));
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["--import", probe, server, "--config", config], stderr: "pipe",
  });
  let diagnostics = "";
  transport.stderr.on("data", (chunk) => { diagnostics += chunk; });
  const client = new Client({ name: "contextforge-bench", version: "1.0.0" });
  const out = {};
  async function search(item, includeWeak = false) {
    const response = await client.callTool({ name: "search_context", arguments: { query: item.text, includeWeak } });
    assert.ok(!response.isError, response.content[0]?.text);
    const text = response.content[0].text;
    return { text, data: JSON.parse(text), wire: response };
  }
  try {
    out.handshakeMs = (await timed(() => client.connect(transport))).ms;
    const listed = await timed(() => client.listTools());
    out.listToolsMs = listed.ms;
    out.definitionTokens = countContextTokens(JSON.stringify(listed.result.tools));
    out.firstSearchMs = (await timed(() => search(heldOutCases[0]))).ms;
    const times = [];
    let payloadTokens = 0, evidenceTokens = 0, sourceTokens = 0, wireTokens = 0;
    for (let round = 0; round < rounds; round++) {
      for (const item of heldOutCases) {
        const { result: { text, data, wire }, ms } = await timed(() => search(item));
        times.push(ms);
        payloadTokens += countContextTokens(text);
        wireTokens += countContextTokens(JSON.stringify(wire));
        evidenceTokens += data.budget.used;
        sourceTokens += countContextTokens(data.excerpts.map((entry) => entry.text).join("\n\n"));
      }
    }
    const perQuery = [];
    let falseNegativeGate = 0;
    for (const item of heldOutCases) {
      const strict = (await search(item)).data;
      const relaxed = (await search(item, true)).data;
      const expected = Object.keys(item.gold).length;
      const hit = (response) => new Set(response.excerpts.filter((entry) => hasGold(entry, item)).map(({ path }) => path)).size;
      if (expected && strict.status === "no_relevant_context") falseNegativeGate++;
      perQuery.push({ kind: item.kind, status: strict.status, expected, hits: hit(strict), relaxedHits: hit(relaxed),
        returned: strict.excerpts.length, relaxedReturned: relaxed.excerpts.length });
    }
    times.sort((a, b) => a - b);
    const quantile = (p) => times[Math.ceil(p * times.length) - 1];
    const average = (tokens) => tokens / times.length;
    const result = await client.callTool({ name: "get_index_stats", arguments: {} });
    const stats = JSON.parse(result.content[0].text);
    assert.equal(stats.refreshes, 1);
    Object.assign(out, {
      samples: times.length, p50Ms: quantile(0.5), p95Ms: quantile(0.95),
      meanSourceTokens: average(sourceTokens), meanEvidenceTokens: average(evidenceTokens),
      meanPayloadTokens: average(payloadTokens),
      meanNonEvidenceTokens: average(payloadTokens - evidenceTokens), meanWireTokens: average(wireTokens),
      generation: stats.generation, refreshes: stats.refreshes, falseNegativeGate, perQuery,
    });
  } finally { await client.close(); }
  const measurement = diagnostics.match(/^MCP_BENCH (.*)$/m);
  assert.ok(measurement, "Server did not report process memory on clean exit");
  const memory = JSON.parse(measurement[1]);
  return { ...out, finalRssMiB: memory.rss / 2 ** 20, peakRssMiB: memory.peakRssKiB / 1024 };
}

try {
  await mkdir(root);
  await writeHeldOutCorpus(root);
  const methods = { keyword: await measure("keyword") };
  if (values["model-dir"]) methods.hybrid = await measure("hybrid");
  console.log(JSON.stringify({ host: { platform: platform(), arch: arch(), node: process.version, cpu: cpus()[0]?.model.trim() },
    notes: 19, queries: heldOutCases.length, tokenBudget: 280, methods }, null, 2));
} finally { await rm(temp, { recursive: true, force: true }); }
