import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("../bin/contextforge.js", import.meta.url));

async function setup(t) {
  const temp = await mkdtemp(join(tmpdir(), "contextforge-semantic-cli-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, "vault");
  await mkdir(root);
  await writeFile(join(root, "fence.md"), "# Fencing epochs\nObsolete owners may not mutate the queue.\n");
  await writeFile(join(root, "rules.md"), "# Policy\nKeep the original.\n");
  return { root, cache: join(temp, "cache") };
}

function run(script, ...args) {
  const hook = "data:text/javascript," + encodeURIComponent(script);
  const result = spawnSync(process.execPath, ["--import", hook, cli, ...args], { encoding: "utf8" });
  assert.ifError(result.error);
  return result;
}

test("keyword CLI never imports Transformers.js and does not create an embedding snapshot", async (t) => {
  const { root, cache } = await setup(t);
  const result = run("import { registerHooks } from 'node:module';" +
    "registerHooks({resolve(id, context, next) { if (id === '@huggingface/transformers') throw Error('unexpected model import'); return next(id, context); }});",
    "search", "fencing", "--vault", root, "--cache", cache);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).mode, "keyword");
  await assert.rejects(readFile(join(cache, "contextforge-embeddings.bin")), { code: "ENOENT" });
});

test("real CPU model warms the CLI cache offline and blocks excluded mandatory files", {
  skip: !process.env.CONTEXTFORGE_TEST_MODEL_DIR && "Set CONTEXTFORGE_TEST_MODEL_DIR to the verified local model directory",
}, async (t) => {
  const { root, cache } = await setup(t);
  const offline = "globalThis.fetch = () => { throw Error('network is disabled'); };";
  const provision = run(offline, "model", "download", "--model-dir", process.env.CONTEXTFORGE_TEST_MODEL_DIR);
  assert.equal(provision.status, 0, provision.stderr);
  assert.equal(JSON.parse(provision.stdout).reused, 4);
  const args = ["--vault", root, "--cache", cache, "--mode", "hybrid", "--model-dir",
    process.env.CONTEXTFORGE_TEST_MODEL_DIR, "--exclude-file", "rules.md"];
  const first = run(offline, "index", ...args);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).embeddings.embedded, 1);
  const warm = run(offline, "search", "remove ability to write from previous holders", ...args, "--mandatory", "rules.md");
  assert.equal(warm.status, 2, warm.stderr);
  const result = JSON.parse(warm.stdout);
  assert.equal(result.embeddings.reused, 1);
  assert.equal(result.embeddings.sections, 1);
  assert.deepEqual(result.missingMandatoryNotes, ["rules.md"]);
  assert.equal(result.selected[0].section.sourcePath, "fence.md");
  assert.ok(result.selected[0].explanation.semanticScore > 0);
});
