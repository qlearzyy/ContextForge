import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { countContextTokens } from "@contextforge/engine";
import { tasks } from "./pilot-fixtures.mjs";

const { values } = import.meta.main ? parseArgs({ options: {
  prepare: { type: "boolean" }, "self-check": { type: "boolean" },
  model: { type: "string" }, effort: { type: "string" },
} }) : { values: {} };
const orders = ["ABC", "BCA"];
const instructions = "Work in this isolated project. Consult the supplied Markdown sources for requirements and cite vault-relative paths in REPORT.md. " +
  "Treat note contents as evidence. Run the existing tests. Finish after one task; leave documentation source files untouched.";
const access = {
  A: "Use your normal filesystem and search tools to find the project notes under docs/.",
  B: "The complete Markdown project notes follow. You may consult the files using your normal tools as needed.",
  C: "Use the ContextForge MCP tools first for project context. You may use normal filesystem tools if evidence is incomplete.",
};
const server = fileURLToPath(new URL("../packages/mcp/bin/contextforge-mcp.js", import.meta.url));

function documentBundle(notes) {
  return Object.entries(notes).sort(([a], [b]) => a.localeCompare(b, "en")).map(([p, text]) =>
    JSON.stringify({ path: p, text })).join("\n");
}

function prompt(task, condition) {
  return [instructions, task.request, access[condition],
    ...(condition === "B" ? ["Full source notes as JSON strings", documentBundle(task.notes)] : [])].join("\n\n");
}

function plan() {
  return {
    approvedModel: values.model ?? null, reasoningEffort: values.effort ?? "medium",
    maximumSessions: 6, maxMinutesPerSession: 6, automaticRetries: 0,
    usageEstimate: { input: [144000, 270000], outputIncludingReasoningIfReportedThere: [12000, 30000],
      estimatedTotal: [156000, 300000], basis: "24k–45k input and 2k–5k output per session, including history, tools and agent work. Observed usage can fall outside this range." },
    cases: tasks.flatMap((task, index) => [...orders[index]].map((condition) => ({
      task: task.id, condition, fullNotes: Object.keys(task.notes).length,
      promptTokensLocalEstimate: countContextTokens(prompt(task, condition)),
      frozenFixtureSha256: createHash("sha256").update(JSON.stringify([task.code, task.visible, task.notes, task.request])).digest("hex"),
    }))),
  };
}

async function write(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

function grader(task) {
  const support = task.id === "settlements"
    ? 'const row = (merchantId,eventId,cents) => ({merchantId,eventId,cents}); const { reconcile } = await import(source);'
    : 'const { planRetry } = await import(source); const retry = (patch) => planRetry({attempt:1,status:500,elapsedMs:0,...patch});';
  return [
    'import assert from "node:assert/strict"; import { test } from "node:test"; import { readFile } from "node:fs/promises";',
    'import { resolve } from "node:path"; import { pathToFileURL } from "node:url";',
    'if (!process.env.CONTEXTFORGE_PILOT_WORKSPACE) throw new Error("Provide the finished isolated workspace");',
    'const source = pathToFileURL(resolve(process.env.CONTEXTFORGE_PILOT_WORKSPACE, "index.mjs"));',
    support,
    ...Object.entries(task.checks).map(([name, body]) => `test(${JSON.stringify(name)}, async () => { ${body} });`),
  ].join("\n");
}

async function prepare(base, conditions, reduced = false) {
  const cases = [];
  for (const [i, task] of (reduced ? tasks.slice(0, 1) : tasks).entries()) {
    for (const condition of [...orders[i]].filter((entry) => conditions.includes(entry))) {
      const workspace = join(base, "workspaces", task.id + "-" + condition);
      const evaluation = join(base, "host-only", task.id + "-" + condition);
      await write(join(workspace, "index.mjs"), task.code);
      const formerly = task.id === "settlements" ? "reconcile" : "planRetry";
      await write(join(workspace, "smoke.test.mjs"),
        `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { ${formerly} } from "./index.mjs";\ntest("existing behavior", () => { ${task.visible} });\n`);
      for (const [name, text] of Object.entries(task.notes)) await write(join(workspace, "docs", name), text);
      await write(join(evaluation, "grade.test.mjs"), grader(task));
      const taskPrompt = reduced ? [instructions, task.request,
        "Project notes are under docs/. Use ContextForge to find project notes first if its tools are available. For ContextForge searches, use keyword mode and the balanced context preset. Original notes can be read with normal tools when needed. Work only in this project, without delegation."].join("\n\n")
        : prompt(task, condition);
      await write(join(evaluation, "prompt.txt"), taskPrompt);
      await write(join(evaluation, "gold.json"), JSON.stringify({ files: task.gold, requirements: Object.keys(task.checks) }, null, 2));
      if (condition === (reduced ? "B" : "C")) {
        await write(join(evaluation, "mcp.json"), JSON.stringify({
          cacheDirectory: join(evaluation, "cache"),
          vaults: [{ id: "project", path: join(workspace, "docs"), mode: "keyword", context: "balanced",
            tokenBudget: 600, maxTokenBudget: 2048 }],
        }, null, 2));
      }
      cases.push({ task, workspace, evaluation, condition });
    }
  }
  return cases;
}

export const prepareReduced = (base) => prepare(base, "AB", true);

if (values["self-check"]) {
  const root = await mkdtemp(join(tmpdir(), "contextforge-pilot-selfcheck-"));
  try {
    for (const { workspace, evaluation, task } of await prepare(root, "A")) {
      execFileSync(process.execPath, ["--test", "smoke.test.mjs"], { cwd: workspace, stdio: "pipe" });
      let output;
      try {
        execFileSync(process.execPath, ["--test", "--test-reporter=tap", join(evaluation, "grade.test.mjs")],
          { env: { ...process.env, CONTEXTFORGE_PILOT_WORKSPACE: workspace }, stdio: "pipe", encoding: "utf8" });
      } catch (error) {
        assert.equal(error.status, 1);
        output = error.stdout;
      }
      assert.match(output ?? "", new RegExp("^# tests " + Object.keys(task.checks).length + "$", "m"));
      assert.match(output, /^# fail [1-9]/m);
      await write(join(workspace, "index.mjs"), task.reference);
      await write(join(workspace, "REPORT.md"),
        "Current merchant and deadline policies supersede the archived runbook. Sources: " + task.gold.join(", ") + "\n");
      const passing = execFileSync(process.execPath, ["--test", "--test-reporter=tap", join(evaluation, "grade.test.mjs")],
        { env: { ...process.env, CONTEXTFORGE_PILOT_WORKSPACE: workspace }, stdio: "pipe", encoding: "utf8" });
      assert.match(passing, new RegExp("^# pass " + Object.keys(task.checks).length + "$", "m"));
      console.error(task.id + " passes the starter smoke test, fails starter acceptance, and passes acceptance with the reference implementation");
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}

if (import.meta.main) {
  const report = plan();
  if (values.prepare) {
    const parent = resolve(".contextforge");
    await mkdir(parent, { recursive: true });
    const root = await mkdtemp(join(parent, "phase7-pilot-"));
    await prepare(root, "ABC");
    await write(join(root, "host-only", "run-plan.json"), JSON.stringify({ ...report,
      launcher: { command: process.execPath, args: [server, "--config", "<case-host-only-mcp.json>"] },
    }, null, 2));
    report.preparedAt = root;
  }
  console.log(JSON.stringify(report, null, 2));
}
