import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const cli = fileURLToPath(new URL("../bin/contextforge.js", import.meta.url));

test("CLI sends exact incremental blocks, handles withdrawn sources, and supports full recovery", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "contextforge-incremental-cli-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, "notes");
  await mkdir(root);
  await writeFile(join(root, "safe.md"), "# Quorum guidance\n\nA majority is required. 🔐\n");
  await writeFile(join(root, "pending.md"), "# Quorum draft\n\nOperator-only content.\n");
  const receipt = join(temp, "receipt.json");

  const run = (...args) => {
    const processResult = spawnSync(process.execPath, [cli, "export", "quorum", "--vault", root,
      "--cache", join(temp, "cache"), ...args], { encoding: "utf8" });
    assert.equal(processResult.status, 0, processResult.stderr);
    return { text: processResult.stdout, report: JSON.parse(processResult.stderr) };
  };

  const full = run();
  assert.ok(full.text.includes("Operator-only content"));
  assert.equal(full.report.added.reduce((sum, block) => sum + block.utf8Bytes, 0) +
    2 * (full.report.added.length - 1), Buffer.byteLength(full.text));
  await writeFile(receipt, JSON.stringify(full.report));
  assert.equal(run("--since", receipt).text, "");

  await writeFile(join(root, "safe.md"), "# Quorum guidance\n\nAlways verify the current majority. 🔐\n");
  const delta = run("--since", receipt, "--exclude-file", "pending.md");
  assert.match(delta.text, /Always verify/);
  assert.doesNotMatch(JSON.stringify(delta), /pending\.md|Operator-only/);
  assert.equal(delta.report.removed.length, 2);
  assert.equal(delta.report.added.length, 1);
  assert.equal(run("--full", "--since", receipt, "--exclude-file", "pending.md").report.export.mode, "full");
  const missing = run("--since", join(temp, "missing.json"), "--exclude-file", "pending.md");
  assert.equal(missing.report.export.reset, true);
  assert.equal(missing.text, delta.text);
});
