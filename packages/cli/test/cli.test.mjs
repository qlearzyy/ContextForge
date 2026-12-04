import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { countContextTokens } from "@contextforge/engine";

const cli = fileURLToPath(new URL("../bin/contextforge.js", import.meta.url));

test("CLI indexes, inspects, searches and exports a vault with exact source and reports", async (t) => {
  const base = await mkdtemp(join(tmpdir(), "contextforge-cli-"));
  t.after(() => rm(base, { recursive: true, force: true }));
  const vault = join(base, "Engineering Vault");
  const cache = join(base, "Local Cache");
  await mkdir(join(vault, "private"), { recursive: true });
  const guide = "\uFEFF# Queue recovery\r\nRun drain. [[link]] #release/queue\r\n";
  const mandatory = "# Read first\nKeep the original.\n## Constraints\nDo not edit notes.\n";
  await writeFile(join(vault, "recovery.md"), guide);
  await writeFile(join(vault, "private", "rules.md"), mandatory);
  await writeFile(join(vault, "policy.md"), mandatory);
  await writeFile(join(vault, "link.md"), "# Rollback\nUse the previous release.\n");

  function run(command, ...args) {
    const shared = command === "inspect" ? ["--exclude-folder", "private"] : ["--cache", cache, "--exclude-folder", "private"];
    const result = spawnSync(process.execPath, [cli, command, "--vault", vault, ...shared, ...args], { encoding: "utf8" });
    assert.ifError(result.error);
    return result;
  }

  const indexed = run("index");
  assert.equal(indexed.status, 0, indexed.stderr);
  assert.equal(JSON.parse(indexed.stdout).parsed, 3);
  const stats = run("stats");
  assert.equal(stats.status, 0, stats.stderr);
  assert.equal(JSON.parse(stats.stdout).reused, 3);

  const search = run("search", "queue recovery", "--limit", "1");
  assert.equal(search.status, 0, search.stderr);
  const ranked = JSON.parse(search.stdout);
  assert.equal(ranked.selected[0].section.text, guide);
  assert.deepEqual(ranked.selected[0].section.tags, ["release/queue"]);
  assert.equal(ranked.selected[0].explanation.exactTitle, "heading");
  assert.ok(ranked.excluded.some(({ reason }) => reason === "limit"));
  assert.equal(run("inspect", "private/rules.md").status, 1);
  assert.equal(run("inspect", "private/rules.md").stdout, "");
  assert.equal(run("inspect", "recovery.md").stdout, guide);

  const exported = run("export", "queue recovery", "--budget", "0",
    "--mandatory", "private/rules.md", "--mandatory", "missing.md", "--project-rule", "policy.md");
  assert.equal(exported.status, 2);
  const report = JSON.parse(exported.stderr);
  assert.deepEqual(report.missingMandatoryNotes, ["private/rules.md", "missing.md"]);
  assert.deepEqual(report.selected.map(({ sourcePath, startLine, endLine }) => [sourcePath, startLine, endLine]),
    [["policy.md", 1, 2], ["policy.md", 3, 4]]);
  assert.ok(report.selected.every(({ trust }) => trust === "authorized-project-rule"));
  assert.ok(exported.stdout.includes("## Constraints\nDo not edit notes.\n"));
  assert.equal(report.budget.used, countContextTokens(exported.stdout));
  assert.equal(report.budget.overflow, report.budget.used);
  assert.equal(run("export", "queue recovery", "--budget", "abc").status, 1);
  assert.equal(await readFile(join(vault, "recovery.md"), "utf8"), guide);
  assert.equal(await readFile(join(vault, "private/rules.md"), "utf8"), mandatory);
  const cacheText = await readFile(join(cache, "contextforge-index.json"), "utf8");
  assert.ok(!cacheText.includes("rules.md"));

  await writeFile(join(base, "outside.md"), "# Outside\n");
  await symlink(base, join(vault, "escape"), "junction");
  for (const target of ["../outside.md", "escape/outside.md", join(base, "outside.md")]) {
    const inspected = run("inspect", target);
    assert.equal(inspected.status, 1);
    assert.equal(inspected.stdout, "");
  }
});
