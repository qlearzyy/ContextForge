import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const dir = await mkdtemp(join(tmpdir(), "contextforge-codex-smoke-"));
const home = join(dir, "codex-home");
const root = join(dir, "isolated vault");
const cfg = join(dir, "mcp-fixture.json");
const server = fileURLToPath(new URL("../bin/contextforge-mcp.js", import.meta.url));
const codex = process.argv[2] ?? "codex";
const taskProfile = process.argv.includes("--task");
let child;
let exited;
let stderr = "";
try {
  await mkdir(home);
  await mkdir(root);
  await writeFile(join(root, "workflow.md"), "# Isolated workflow\n\nThe verification marker is CFVENTURE-209.\n");
  await writeFile(cfg, JSON.stringify({ toolProfile: taskProfile ? "task" : "full",
    cacheDirectory: "./cache", vaults: [{ id: "fixture", path: root }] }));
  const overrides = [
    "mcp_servers.contextforge.command=" + JSON.stringify(process.execPath),
    "mcp_servers.contextforge.args=" + JSON.stringify([server, "--config", cfg]),
  ];
  child = spawn(codex, [...overrides.flatMap((pair) => ["-c", pair]), "app-server", "--listen", "stdio://"], {
    cwd: root, windowsHide: true, env: { ...process.env, CODEX_HOME: home },
  });
  const inflight = new Map();
  let nextId = 0;
  let failure;
  function failed(error) {
    failure = error;
    for (const waiter of inflight.values()) waiter.reject(error);
    inflight.clear();
  }
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  child.on("error", failed);
  exited = new Promise((resolve) => child.once("close", resolve));
  child.once("close", (code) => failed(new Error("Codex exited with " + code)));
  const lines = createInterface({ input: child.stdout });
  lines.on("line", (line) => {
    const packet = JSON.parse(line);
    if (!inflight.has(packet.id)) return;
    const waiter = inflight.get(packet.id);
    inflight.delete(packet.id);
    if (packet.error) waiter.reject(new Error(JSON.stringify(packet.error)));
    else waiter.resolve(packet.result);
  });
  const send = (packet) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...packet }) + "\n");
  async function invoke(method, params) {
    if (failure) throw failure;
    const id = ++nextId;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        inflight.set(id, { resolve, reject });
        timer = setTimeout(() => reject(new Error("Timed out calling " + method)), 30_000);
        send({ method, id, params });
      });
    } finally { clearTimeout(timer); inflight.delete(id); }
  }
  await invoke("initialize", { clientInfo: { name: "contextforge-smoke", version: "1.0.0" }, capabilities: { experimentalApi: true } });
  send({ method: "initialized" });
  const started = await invoke("thread/start", { cwd: root, ephemeral: true });
  const threadId = started.thread.id;
  const inventory = await invoke("mcpServerStatus/list", { threadId, serverName: "contextforge" });
  const registration = inventory.data.find(({ name }) => name === "contextforge");
  assert.ok(registration);
  assert.equal(Object.keys(registration.tools).length, taskProfile ? 3 : 7);
  const result = await invoke("mcpServer/tool/call", {
    threadId, server: "contextforge", tool: "search_context", arguments: { query: "CFVENTURE-209" },
  });
  const payload = JSON.parse(result.content[0].text);
  assert.equal(payload.status, "ok");
  assert.equal(payload.excerpts[0].path, "workflow.md");
  assert.match(payload.excerpts[0].text, /CFVENTURE-209/);
  if (taskProfile) assert.equal(payload.notes["workflow.md"], "complete");
  console.log("Codex discovered the expected tools and returned the isolated excerpt.");
} catch (error) {
  if (stderr) process.stderr.write(stderr);
  throw error;
} finally {
  if (child) {
    child.stdin.end();
    if (exited) {
      let timer;
      await Promise.race([exited, new Promise((resolve) => { timer = setTimeout(() => { child.kill(); resolve(); }, 5000); })]);
      clearTimeout(timer);
    }
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
