import assert from "node:assert/strict";
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Worker } from "node:worker_threads";
import { countContextTokens } from "@contextforge/engine";

async function setup(t, copyModel = false) {
  const temp = await mkdtemp(join(tmpdir(), "contextforge-obs-worker-"));
  const home = join(temp, "home");
  const root = join(temp, "Vault");
  const pluginDir = join(root, "vault-config", "plugins", "contextforge");
  await mkdir(pluginDir, { recursive: true });
  await mkdir(home);
  await copyFile(new URL("../dist/worker.cjs", import.meta.url), join(pluginDir, "worker.cjs"));
  if (copyModel) {
    const dir = join(home, ".contextforge", "obsidian", "models", "bge-small-en-v1.5");
    await mkdir(join(dir, "onnx"), { recursive: true });
    for (const file of ["config.json", "tokenizer.json", "tokenizer_config.json", "onnx/model_quantized.onnx"]) {
      await copyFile(join(process.env.CONTEXTFORGE_TEST_MODEL_DIR, file), join(dir, file));
    }
  }
  const offline = "data:text/javascript," + encodeURIComponent("globalThis.fetch=()=>{throw Error('Network disabled for test')};");
  const worker = new Worker(join(pluginDir, "worker.cjs"), {
    workerData: { vaultRoot: root, configDir: "vault-config",
      storageRoot: join(home, ".contextforge", "obsidian") },
    execArgv: ["--import", offline],
  });
  const pending = new Map();
  let id = 0;
  let failure;
  worker.on("message", (reply) => {
    const { resolve, reject } = pending.get(reply.id);
    pending.delete(reply.id);
    if ("error" in reply) reject(new Error(reply.error));
    else resolve(reply.result);
  });
  worker.on("error", (error) => {
    failure = error;
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  });
  t.after(async () => {
    await worker.terminate();
    await rm(temp, { recursive: true, force: true });
  });
  function run(command, payload, settings = {}) {
    if (failure) return Promise.reject(failure);
    return new Promise((resolve, reject) => {
      pending.set(++id, { resolve, reject });
      worker.postMessage({ id, command, payload, settings });
    });
  }
  return { temp, root, home, run };
}

test("single-file worker shares Phase 4 provenance, policy, budget, token counting and cache behavior", async (t) => {
  const { root, temp, home, run } = await setup(t);
  await mkdir(join(root, "private"));
  await writeFile(join(root, "private", "ignored.md"), "# Hidden vault note\n\nEXCLUDED-CONTENT\n");
  await writeFile(join(root, "bad.md"), "---\nsensitive: true\n---\n# Sensitive note\n\nSENSITIVE-CONTENT\n");
  await writeFile(join(root, "vault-config", "secret.md"), "# Vault setting\n\nSETTINGS-CONTENT\n");
  await mkdir(join(root, ".obsidian"));
  await writeFile(join(root, ".obsidian", "old.md"), "# Old vault setting\n\nRETIRED-CONFIG-CONTENT\n");
  const current = "---\r\nstatus: active\r\ntopic: queue\r\ndecision: preserve\r\nsupersedes: archived.md\r\n---\r\n# Queue recovery\r\n\r\nKeep the original queue.\r\n";
  await writeFile(join(root, "current.md"), current);
  await writeFile(join(root, "archived.md"), "---\nstatus: archived\ntopic: queue\ndecision: drop\n---\n# Queue recovery\n\nRemove the original queue.\n");
  await writeFile(join(root, "rules.md"), "# Project rules\n\nKeep project evidence. [[private/ignored]] [[bad]]\n");
  await writeFile(join(temp, "outside.md"), "# OUTSIDE-CONTENT");
  await symlink(temp, join(root, "escape"), "junction");
  const settings = { excludeFolders: ["private"], projectRules: ["rules.md", "bad.md", "private/ignored.md"] };
  const index = await run("refresh", undefined, settings);
  assert.equal(index.notes, 3);

  const search = await run("search", { query: "queue recovery", mode: "keyword", preset: "balanced", budget: 0 }, settings);
  assert.equal(search.status.reused, 3);
  assert.equal(search.warnings[0].kind, "supersession");
  assert.equal(search.selected[0].trust, "authorized-project-rule");
  assert.equal(search.selected[0].section.sourcePath, "rules.md");
  assert.equal(search.missingRequired, 2);
  assert.ok(search.budget.overflow > 0);
  assert.equal(search.budget.used, countContextTokens(search.context));
  assert.ok(search.originalTokens > 0);
  assert.match(search.context, /Keep the original queue\.\r\n/);
  assert.doesNotMatch(JSON.stringify(search), /EXCLUDED-CONTENT|SENSITIVE-CONTENT|SETTINGS-CONTENT|RETIRED-CONFIG-CONTENT|OUTSIDE-CONTENT/);
  for (const path of ["bad.md", "private/ignored.md", "vault-config/secret.md", ".obsidian/old.md", "escape/outside.md", "../outside.md"]) {
    assert.equal(await run("citation", { sourcePath: path, startLine: 1, endLine: 1 }, settings), false);
  }
  assert.equal(await run("citation", { sourcePath: "current.md", startLine: 8, endLine: 8 }, settings), true);

  const mcp = JSON.parse(await run("mcpConfig", undefined, settings));
  assert.equal(mcp.toolProfile, "task");
  const [config] = mcp.vaults;
  assert.ok(config.excludeFolders.includes("vault-config"));
  assert.ok(config.excludeFolders.includes(".obsidian"));
  assert.equal(config.mode, "keyword");
  const manyExclusions = { excludeFiles: [...Array.from({ length: 256 }, (_, i) => "other-" + i + ".md"), "current.md"] };
  assert.equal(await run("citation", { sourcePath: "current.md", startLine: 8, endLine: 8 }, manyExclusions), false);
  await assert.rejects(run("mcpConfig", undefined, manyExclusions), /path-list limits/);
  await run("clearCache", "embeddings", settings);
  assert.equal(await run("clearCache", "all", settings), null);
  const [key] = await readdir(join(home, ".contextforge", "obsidian", "indexes"));
  assert.deepEqual(await readdir(join(home, ".contextforge", "obsidian", "indexes", key)), []);
  assert.equal((await run("refresh", undefined, settings)).parsed, 3);
  assert.equal(await readFile(join(root, "current.md"), "utf8"), current);
});

test("source edits and policy changes invalidate results; errors do not poison later worker calls", async (t) => {
  const { root, run } = await setup(t);
  await writeFile(join(root, "note.md"), "# Queue sync\n\nFIRST-VALUE\n");
  const plan = { query: "queue sync", mode: "keyword", preset: "balanced", budget: 250 };
  assert.match((await run("search", plan)).context, /FIRST-VALUE/);
  await writeFile(join(root, "note.md"), "# Queue sync\n\nSECOND-VALUE\n");
  const changed = await run("search", plan);
  assert.match(changed.context, /SECOND-VALUE/);
  assert.doesNotMatch(changed.context, /FIRST-VALUE/);
  assert.equal((await run("search", plan, { sensitiveFiles: ["note.md"] })).selected.length, 0);

  await writeFile(join(root, "broken.md"), Buffer.from([0xc3, 0x28]));
  await assert.rejects(run("refresh"), /UTF-8/);
  await rm(join(root, "broken.md"));
  assert.equal((await run("refresh")).notes, 1);
  assert.equal(await run("modelStatus"), false);
  await assert.rejects(run("search", { ...plan, mode: "hybrid" }), /Semantic search is unavailable/);
  assert.match((await run("search", plan)).context, /SECOND-VALUE/);
});

test("bundled WebAssembly model ranks an isolated vault offline and reuses the generated cache", {
  skip: !process.env.CONTEXTFORGE_TEST_MODEL_DIR && "Set CONTEXTFORGE_TEST_MODEL_DIR to the verified local model",
}, async (t) => {
  const { root, run } = await setup(t, true);
  await writeFile(join(root, "run.md"), "# Draining work items\n\nWait for in-flight work to finish before shutdown.\n");
  await writeFile(join(root, "calendar.md"), "# Garden schedule\n\nFlowers bloom in spring.\n");
  assert.equal(await run("modelStatus"), true);
  const plan = { query: "safely stop background jobs", mode: "semantic", preset: "balanced", budget: 200 };
  const first = await run("search", plan);
  const second = await run("search", plan);
  assert.equal(first.selected[0].section.sourcePath, "run.md");
  assert.ok(first.selected[0].explanation.semanticScore > 0);
  assert.deepEqual(second.selected, first.selected);
  assert.equal(second.status.reused, 2);
  assert.ok(second.status.cacheBytes > 0);
});

test("refuses redirected plugin caches and model directories", async (t) => {
  const { root, home, temp, run } = await setup(t);
  await writeFile(join(root, "safe.md"), "# Safe fixture\n");
  const target = join(temp, "unrelated");
  const storage = join(home, ".contextforge", "obsidian");
  await mkdir(storage, { recursive: true });
  await mkdir(target);
  const sentinel = join(target, "contextforge-index.json");
  await writeFile(sentinel, "leave this file alone");
  await symlink(target, join(storage, "indexes"), "junction");
  await symlink(target, join(storage, "models"), "junction");
  await assert.rejects(run("refresh"), /Index refresh failed/);
  await assert.rejects(run("clearCache", "all"), /Token Saver storage/);
  await assert.rejects(run("modelStatus"), /Token Saver storage/);
  await assert.rejects(run("mcpConfig"), /Token Saver storage/);
  assert.equal(await readFile(sentinel, "utf8"), "leave this file alone");
  assert.deepEqual(await readdir(target), ["contextforge-index.json"]);
});

test("compressed WASM payload round-trips complete and partial groups", async () => {
  const { packWasm, unpackWasm } = await import("../src/wasm-payload.ts");
  for (const length of [0, 1, 2, 3, 4, 1027, 1028]) {
    const bytes = Buffer.from(Array.from({ length }, (_, i) => ((i * 193) ^ (i >>> 8)) & 255));
    assert.deepEqual(unpackWasm(packWasm(bytes)), bytes);
  }
});
