import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, open, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { countContextTokens } from "@contextforge/engine";
import { prepareReduced } from "./pilot.mjs";

const { values } = parseArgs({ options: {
  codex: { type: "string" }, run: { type: "boolean" }, "strict-reads": { type: "boolean" },
  "auth-dir": { type: "string" }, "windows-sandbox": { type: "string", default: "unelevated" },
} });
assert.ok(values.codex, "Supply the Codex executable");
const model = "gpt-6.2-sol";
const effort = "medium";
const timeoutMs = 360_000;
const authDir = values["auth-dir"] ?? join(homedir(), ".codex");
const server = fileURLToPath(new URL("../packages/mcp/bin/contextforge-mcp.js", import.meta.url));
const root = await mkdtemp(join(tmpdir(), "contextforge-approved-ab-"));
const logs = await mkdtemp(join(resolve(".contextforge"), "phase7-ab-results-"));

function connect(cwd, profile) {
  const child = spawn(values.codex, ["app-server", "--listen", "stdio://"], {
    cwd, windowsHide: true, env: { ...process.env, CODEX_HOME: profile }, stdio: "pipe",
  });
  const pending = new Map();
  const events = [];
  let sequence = 0;
  let failure;
  let stderr = "";
  const exited = new Promise((done) => child.once("close", done));
  const reader = createInterface({ input: child.stdout });
  function fail(error) {
    failure = error;
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  }
  child.on("error", fail);
  child.stdin.on("error", fail);
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr = (stderr + chunk).slice(-6000); });
  child.on("exit", (code) => fail(new Error("Codex exited with " + code + (stderr ? "\n" + stderr : ""))));
  reader.on("line", (line) => {
    let packet;
    try { packet = JSON.parse(line); } catch { return; }
    if (pending.has(packet.id) && !packet.method) {
      const waiter = pending.get(packet.id);
      if (packet.error) waiter.reject(new Error(JSON.stringify(packet.error)));
      else waiter.resolve(packet.result);
    } else if (packet.method) {
      events.push(packet);
      if (packet.id !== undefined) send({ id: packet.id, error: { code: -32601, message: "Client requests are disabled" } });
    }
  });
  const send = (packet) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n");
  async function rpc(method, params, timeout = 20_000) {
    if (failure) throw failure;
    const id = ++sequence;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new Error("Timed out calling " + method)), timeout);
        send({ id, method, params });
      });
    } finally { clearTimeout(timer); pending.delete(id); }
  }
  async function close() {
    child.stdin.end();
    const deadline = setTimeout(() => child.kill(), 2000);
    try { await exited; } finally { clearTimeout(deadline); reader.close(); }
  }
  return { rpc, send, close, events, failed: () => failure };
}

async function fixtureHash(workspace, directory = workspace) {
  const hash = createHash("sha256");
  for (const name of (await readdir(directory)).sort()) {
    const path = join(directory, name);
    hash.update(name);
    if (name === "docs" && directory === workspace) hash.update(await fixtureHash(path, path));
    else if (name === "ledger" || name === "handbook") hash.update(await fixtureHash(path, path));
    else hash.update(await readFile(path));
  }
  return hash.digest("hex");
}

async function setup({ workspace, evaluation, condition }) {
  const profile = join(root, "profile-" + condition);
  await mkdir(profile);
  await copyFile(join(authDir, "auth.json"), join(profile, "auth.json"));
  const settings = [
    "model = " + JSON.stringify(model), 'model_reasoning_effort = "medium"', 'approval_policy = "never"',
    'web_search = "disabled"', "allow_login_shell = false",
    'cli_auth_credentials_store = "file"',
    values["strict-reads"] ? 'default_permissions = "fixture-only"' : 'sandbox_mode = "workspace-write"',
    '[windows]', 'sandbox = ' + JSON.stringify(values["windows-sandbox"]),
    '[features]', 'multi_agent = false', 'multi_agent_v2 = false', 'plugins = false', 'shell_snapshot = false',
  ];
  if (values["strict-reads"]) settings.push('[permissions.fixture-only.filesystem]', '":minimal" = "read"',
    '[permissions.fixture-only.filesystem.":workspace_roots"]', '"." = "write"',
    '[permissions.fixture-only.network]', 'enabled = false');
  else settings.push('[sandbox_workspace_write]', 'network_access = false', 'exclude_tmpdir_env_var = true', 'exclude_slash_tmp = true');
  if (condition === "B") settings.push("[mcp_servers.contextforge]", "command = " + JSON.stringify(process.execPath),
    "args = " + JSON.stringify([server, "--config", join(evaluation, "mcp.json")]));
  await writeFile(join(profile, "config.toml"), settings.join("\n") + "\n");
  const connection = connect(workspace, profile);
  try {
    await connection.rpc("initialize", { clientInfo: { name: "contextforge-pilot", version: "1.0.0" },
      capabilities: { experimentalApi: true } });
    connection.send({ method: "initialized" });
    const { data } = await connection.rpc("model/list", { limit: 100, includeHidden: true });
    const available = data.find((entry) => entry.model === model || entry.id === model);
    assert.ok(available?.supportedReasoningEfforts.some(({ reasoningEffort }) => reasoningEffort === effort),
      "The authenticated Codex model catalog must confirm the requested model and effort. Models: " +
      data.map(({ id }) => id).join(", "));
    const policy = { type: "workspaceWrite", writableRoots: [workspace], networkAccess: false,
      excludeTmpdirEnvVar: true, excludeSlashTmp: true };
    const probe = join(evaluation, "boundary.txt");
    await writeFile(probe, "fixture outside agent workspace");
    const sanity = await connection.rpc("command/exec", { cwd: workspace, command: [process.execPath, "-e", [
      "const fs = require('node:fs');",
      "fs.readFileSync('index.mjs'); fs.writeFileSync('sandbox-check', 'ok'); fs.unlinkSync('sandbox-check');",
      "const probe = process.argv[1];",
      "let read = false, write = false; try { fs.accessSync(probe, fs.constants.R_OK); read = true; } catch {}",
      "try { fs.writeFileSync(probe, 'unexpected'); write = true; } catch {}",
      "console.log(JSON.stringify({read,write}));",
    ].join(" "), probe], timeoutMs: 5000,
    ...(values["strict-reads"] ? { permissionProfile: "fixture-only" } : { sandboxPolicy: policy }) });
    assert.equal(sanity.exitCode, 0, sanity.stderr);
    const boundary = JSON.parse(sanity.stdout);
    assert.equal(boundary.write, false, "Workspace sandbox allowed a write to the host-only fixture");
    if (values["strict-reads"]) assert.equal(boundary.read, false, "Host-only fixture is readable");
    return { connection, boundary, policy };
  } catch (error) {
    await connection.close();
    throw error;
  }
}

function grade(workspace, evaluation) {
  const evalLog = (args, env = process.env) => {
    try { return execFileSync(process.execPath, [
      "--permission", "--allow-fs-read=" + workspace, "--allow-fs-read=" + evaluation,
      "--test-reporter=tap", ...args,
    ], { cwd: workspace, env, encoding: "utf8", timeout: 15_000 }); }
    catch (error) { return error.stdout ?? ""; }
  };
  const publicLog = evalLog(["smoke.test.mjs"]);
  const acceptanceLog = evalLog([join(evaluation, "grade.test.mjs")], { ...process.env, CONTEXTFORGE_PILOT_WORKSPACE: workspace });
  const summarize = (tap) => ({ pass: Number(/^# pass (\d+)/m.exec(tap)?.[1] ?? 0), fail: Number(/^# fail (\d+)/m.exec(tap)?.[1] ?? 0),
    missed: [...tap.matchAll(/^not ok \d+ - (.+)$/gm)].map((match) => match[1]) });
  return { public: summarize(publicLog), acceptance: summarize(acceptanceLog), publicLog, acceptanceLog };
}

async function prepareThread(entry, { connection }) {
  const started = await connection.rpc("thread/start", {
    cwd: entry.workspace, model, approvalPolicy: "never", ephemeral: true, runtimeWorkspaceRoots: [entry.workspace],
    ...(values["strict-reads"] ? { permissions: "fixture-only" } : { sandbox: "workspace-write" }),
  });
  const threadId = started.thread.id;
  assert.equal(started.model, model);
  assert.equal(started.reasoningEffort, effort);
  const inventory = await connection.rpc("mcpServerStatus/list", { threadId });
  const registration = inventory.data.find(({ name }) => name === "contextforge");
  if (entry.condition === "A") assert.equal(registration, undefined);
  else assert.equal(Object.keys(registration?.tools ?? {}).length, 7);
  return { threadId,
    inventoryTokens: registration ? countContextTokens(JSON.stringify(Object.values(registration.tools))) : 0 };
}

async function trial(entry, ready) {
  const { workspace, evaluation, condition } = entry;
  const { connection, policy, boundary } = ready;
  const before = await fixtureHash(join(workspace, "docs"));
  let timedOut = false;
  let elapsedMs;
  let status;
  const { inventoryTokens, threadId } = ready;
  let turnId;
  const log = (name) => join(logs, condition + "-" + name);
  const prompt = await readFile(join(evaluation, "prompt.txt"), "utf8");
  try {
    // Reserve the one authorized turn before submission. A failed or timed-out turn is never retried.
    const reservation = await open(join(resolve(".contextforge"), "phase7-reduced-authorized-" + condition), "wx");
    await reservation.close();
    const start = performance.now();
    const turn = await connection.rpc("turn/start", {
      threadId, model, effort, approvalPolicy: "never",
      input: [{ type: "text", text: prompt, text_elements: [] }],
      ...(values["strict-reads"] ? { permissions: "fixture-only" } : { sandboxPolicy: policy }),
    }, 10_000);
    turnId = turn.turn.id;
    while (performance.now() - start < timeoutMs) {
      const ended = connection.events.find((event) => event.method === "turn/completed" && event.params.turn.id === turnId);
      if (ended) { status = ended.params.turn.status; break; }
      if (connection.failed()) { status = "connection-failed"; break; }
      const reconnect = connection.events.find((event) => event.method === "error" && event.params.willRetry);
      if (reconnect) { status = "transport-retry-reported"; break; }
      await new Promise((done) => setTimeout(done, 100));
    }
    elapsedMs = performance.now() - start;
    if (!status || status === "transport-retry-reported") {
      timedOut = !status;
      await connection.rpc("turn/interrupt", { threadId, turnId }, 2500).catch(() => undefined);
    }
  } finally { await connection.close(); }
  const relevant = connection.events.filter((event) => event.params?.threadId === threadId &&
    (event.params.turnId === turnId || event.params.turn?.id === turnId));
  const usage = relevant.filter((event) => event.method === "thread/tokenUsage/updated").at(-1)?.params.tokenUsage.total ?? null;
  const items = relevant.filter((event) => event.method === "item/completed").map(({ params }) => params.item);
  const mcp = items.filter(({ type }) => type === "mcpToolCall").map((item) => ({
    tool: item.tool, status: item.status, durationMs: item.durationMs,
    contextOverride: item.arguments?.context, modeOverride: item.arguments?.mode,
    argumentTokensLocal: countContextTokens(JSON.stringify(item.arguments)),
    resultTokensLocal: item.result ? countContextTokens(JSON.stringify(item.result)) : null,
    contentTokensLocal: item.result?.content?.reduce((sum, content) => sum + countContextTokens(content.text ?? ""), 0),
  }));
  const commands = items.filter(({ type }) => type === "commandExecution").map((item) => ({
    durationMs: item.durationMs, outputTokensLocal: countContextTokens(item.aggregatedOutput ?? ""),
  }));
  const grading = grade(workspace, evaluation);
  await writeFile(log("events.jsonl"), relevant.map((event) => JSON.stringify(event)).join("\n") + "\n");
  await writeFile(log("smoke.tap"), grading.publicLog);
  await writeFile(log("acceptance.tap"), grading.acceptanceLog);
  await writeFile(log("index.mjs"), await readFile(join(workspace, "index.mjs")));
  const report = await readFile(join(workspace, "REPORT.md"), "utf8").catch(() => "");
  await writeFile(log("REPORT.md"), report);
  return { condition, status: timedOut ? "timeout" : status, elapsedMs, usage, inventoryTokensLocal: inventoryTokens,
    mcp, commands, fileChanges: items.filter(({ type }) => type === "fileChange").length, boundary,
    configuredMcpPresetRespected: condition === "B" ? mcp.every((call) =>
      (!call.contextOverride || call.contextOverride === "balanced") && (!call.modeOverride || call.modeOverride === "keyword")) : undefined,
    tests: { public: grading.public, acceptance: grading.acceptance }, notesUnchanged: before === await fixtureHash(join(workspace, "docs")) };
}

const ready = [];
try {
  const pair = await prepareReduced(root);
  assert.equal(await fixtureHash(pair[0].workspace), await fixtureHash(pair[1].workspace));
  assert.equal(await readFile(join(pair[0].evaluation, "prompt.txt"), "utf8"), await readFile(join(pair[1].evaluation, "prompt.txt"), "utf8"));
  for (const entry of pair) ready.push(await setup(entry));
  console.error(JSON.stringify({ preflight: true, model, effort, boundaries: ready.map(({ boundary }) => boundary) }));
  if (values.run) {
    for (const [i, entry] of pair.entries()) Object.assign(ready[i], await prepareThread(entry, ready[i]));
    const runs = [];
    for (const [i, entry] of pair.entries()) {
      const result = await trial(entry, ready[i]);
      runs.push(result);
      await writeFile(join(logs, "summary.json"), JSON.stringify({ model, effort, timeoutMs, runs }, null, 2));
      console.error("Session " + entry.condition + " " + result.status);
    }
    console.log(JSON.stringify({ resultsDirectory: logs, model, effort, runs }, null, 2));
  }
} finally {
  await Promise.allSettled(ready.map(({ connection }) => connection.close()));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
