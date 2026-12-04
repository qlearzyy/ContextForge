import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { countContextTokens } from "@contextforge/engine";
import { prepareReduced } from "./pilot.mjs";

const { values } = parseArgs({ options: {
  trace: { type: "string" },
  baseline: { type: "string", default: "packages/mcp/bin/contextforge-mcp.js" },
} });
assert.ok(values.trace, "Supply --trace <directory containing A-events.jsonl and B-events.jsonl>");
async function load(label) {
  const raw = await readFile(join(values.trace, label + "-events.jsonl"), "utf8");
  return raw.trim().split("\n").map((line) => JSON.parse(line));
}
const [a, b] = await Promise.all([load("A"), load("B")]);
const history = (events) => events.filter(({ method }) => method === "thread/tokenUsage/updated")
  .map(({ params }) => params.tokenUsage.last);
const trace = b.filter(({ method, params }) => method === "item/completed" && params.item.type === "mcpToolCall")
  .map(({ params }) => params.item);
assert.equal(trace[0].tool, "search_context");
const packet = (result) => JSON.parse(result.content[0].text);
const original = packet(trace[0].result);
const withoutIds = (obj) => obj.excerpts.map(({ id, ...entry }) => entry);
const noteReads = trace.filter(({ tool }) => tool === "get_note").map(({ result }) => packet(result));
assert.ok(noteReads.length > 0);
const redundant = noteReads.map(({ path, text }) => ({
  path, whole: original.excerpts.filter((entry) => entry.path === path)
    .sort((left, right) => left.lines[0] - right.lines[0]).map((entry) => entry.text).join("") === text,
}));
const root = await mkdtemp(join(tmpdir(), "contextforge-pilot-replay-"));
try {
  const [, { evaluation }] = await prepareReduced(root);
  const originalSettings = JSON.parse(await readFile(join(evaluation, "mcp.json"), "utf8"));
  for (const kind of ["full", "task"]) {
    const config = join(evaluation, kind + ".json");
    const settings = { ...originalSettings, cacheDirectory: join(evaluation, kind) };
    if (kind === "task") settings.toolProfile = kind;
    await writeFile(config, JSON.stringify(settings));
  }
  async function replay(kind) {
    const launcher = kind === "task" ? "packages/mcp/bin/contextforge-mcp.js" : values.baseline;
    const client = new Client({ name: "contextforge-pilot-replay", version: "1.0.0" });
    const transport = new StdioClientTransport({ command: process.execPath,
      args: [resolve(launcher), "--config", join(evaluation, kind + ".json")], stderr: "pipe" });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      const inventory = countContextTokens(JSON.stringify(tools));
      const instructions = countContextTokens(client.getInstructions() ?? "");
      const calls = kind === "task" ? [{ tool: "search_context", arguments: { query: trace[0].arguments.query } }] : trace;
      const results = [];
      let argumentTokens = 0;
      const start = performance.now();
      for (const item of calls) {
        argumentTokens += countContextTokens(JSON.stringify(item.arguments));
        const response = await client.callTool({ name: item.tool, arguments: item.arguments });
        assert.ok(!response.isError, response.content[0]?.text);
        results.push(response);
      }
      const elapsedMs = performance.now() - start;
      const search = packet(results[0]);
      assert.deepEqual(withoutIds(search), withoutIds(original));
      assert.deepEqual(search.warnings, original.warnings);
      let followUp;
      if (kind === "task") {
        assert.deepEqual(search.notes, Object.fromEntries(redundant.map(({ path }) => [path, "complete"])));
        const ids = search.excerpts.map(({ id }) => id);
        const argumentsForDelta = { query: trace[0].arguments.query, contextId: search.contextId, retained: ids };
        const delta = await client.callTool({ name: "search_context", arguments: argumentsForDelta });
        const deltaPacket = packet(delta);
        assert.deepEqual(deltaPacket.excerpts, []);
        assert.deepEqual(deltaPacket.order, ids);
        const argumentsForRecovery = { query: argumentsForDelta.query, contextId: deltaPacket.contextId };
        const recovered = await client.callTool({ name: "search_context", arguments: argumentsForRecovery });
        assert.deepEqual(withoutIds(packet(recovered)), withoutIds(original));
        followUp = { notes: search.notes,
          deltaArguments: countContextTokens(JSON.stringify(argumentsForDelta)),
          deltaResponse: countContextTokens(JSON.stringify(delta)),
          recoveryArguments: countContextTokens(JSON.stringify(argumentsForRecovery)),
          recoveryResponse: countContextTokens(JSON.stringify(recovered)) };
      }
      return { toolDefinitions: tools.length, inventory, instructions, calls: calls.length, argumentTokens,
        responseTokens: results.reduce((sum, item) => sum + countContextTokens(JSON.stringify(item)), 0),
        responseTextTokens: results.reduce((sum, item) => sum + countContextTokens(item.content[0].text), 0),
        evidenceTokens: search.budget.used, limit: search.budget.limit, elapsedMs, followUp };
    } finally { await client.close(); }
  }
  const full = await replay("full");
  const task = await replay("task");
  console.log(JSON.stringify({ completeRereads: redundant, liveBudget: original.budget.limit,
    history: { A: history(a), B: history(b) }, replay: { full, task } }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
