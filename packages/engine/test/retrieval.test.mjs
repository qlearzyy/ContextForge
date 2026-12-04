import assert from "node:assert/strict";
import { test } from "node:test";
import { countContextTokens, createRetrievalIndex, extractSections, renderContext } from "@contextforge/engine";

function file(sourcePath, text) {
  return { sourcePath, hash: "", sections: extractSections(text, sourcePath) };
}

test("ranks exact names, weighs headings and tags, and keeps conflicting matches", () => {
  const index = createRetrievalIndex([
    file("BillingExport.md", "# Operations\nExport invoices using the task queue.\n"),
    file("archive/billing.md", "# Billing export\nUse a cron job. This is the archived plan.\n"),
    file("current/pipeline.md", "# Billing export\nUse a scheduled worker. This supersedes cron.\n"),
    file("traffic.md", "---\ntags: [container, 'route/egress']\n---\n# Gateway\nAllow outbound connections. #canary\n"),
    file("diary.md", "# Notebook\nThe billing export appears in this unrelated changelog.\n"),
  ]);

  const result = index.search("BillingExport", { maxSections: 3 });
  assert.deepEqual(new Set(result.selected.map(({ section }) => section.sourcePath)),
    new Set(["BillingExport.md", "archive/billing.md", "current/pipeline.md"]));
  assert.ok(result.selected.every(({ score, explanation }) =>
    score > 0 && explanation.exactTitle && explanation.matchedTerms.join(" ") === "billing export"));
  assert.ok(result.excluded.some(({ sourcePath, reason }) => sourcePath === "diary.md" && reason === "limit"));

  const canary = index.search("canary");
  assert.deepEqual(canary.selected[0].explanation.matchedFields, ["tags", "content"]);
  assert.deepEqual(canary.selected[0].section.tags, ["container", "route/egress", "canary"]);
  assert.equal(index.search("unicorns").selected.length, 0);
});

test("extracts inline and frontmatter tags without treating link fragments or code as tags", () => {
  const tick = String.fromCharCode(96);
  const source = [
    "---", "tags:", "  - release", "  - '#ops/SRE'", "alias: &foo [ignored]", "---",
    "# Runbook",
    "See [[Doc#details | #alias]] [read](./a.md#anchor). #alerts/outage",
    "Use " + tick + "#inline-code" + tick + " and \\#escaped.",
    "~~~sh", "#fenced", "~~~",
    "## Next",
    "#next-step",
  ].join("\n");
  const sections = extractSections(source, "runbook.md");
  assert.deepEqual(sections.map(({ tags }) => tags), [
    ["release", "ops/SRE"], ["release", "ops/SRE", "alerts/outage"], ["release", "ops/SRE", "next-step"],
  ]);
  assert.equal(sections.map(({ text }) => text).join(""), source);
  assert.deepEqual(extractSections("---\ntags: [broken\n---\n# Body", "broken.md")
    .map(({ tags }) => tags), [undefined, undefined]);
});

test("resolves one-hop relative, rooted and wiki links without following ambiguous or external destinations", () => {
  const index = createRetrievalIndex([
    file("runbooks/queue.md", "# Failover checklist\n[[common]] and [external](https://example.test/a.md) " +
      "[escape](../../escape.md) [[../design/storage#Disk Layout]] [[/refs/quorum]] [[/refs/hidden]]"),
    file("design/storage.md", "# Disk Layout\nRAID groups.\n\n# Backup\nCopy to tape."),
    file("refs/quorum.md", "# Consensus\nThree voters. [[secrets]]"),
    file("refs/hidden.md", "# Debug\nExtra link past the cap."),
    file("refs/secrets.md", "# Secret\nInternal material."),
    file("one/common.md", "# Same name\nDo not guess."),
    file("two/common.markdown", "# Same name\nDo not guess."),
    file("a.md", "# Remote lookalike\nUnused."),
    file("escape.md", "# Escape lookalike\nUnused."),
  ]);

  const result = index.search("failover checklist");
  assert.deepEqual(result.selected.map(({ section, reason }) => [section.sourcePath, section.startLine, reason]), [
    ["runbooks/queue.md", 1, "keyword"],
    ["design/storage.md", 1, "linked"],
    ["refs/quorum.md", 1, "linked"],
  ]);
  assert.deepEqual(result.selected[1].explanation.linkedFrom, { sourcePath: "runbooks/queue.md", startLine: 1, endLine: 2 });
  assert.equal(result.selected[1].explanation.keywordScore, 0);
  assert.ok(result.selected[1].explanation.linkBoost > 0);
  assert.equal(index.search("failover checklist", { includeLinked: false }).selected.length, 1);
});

test("suppresses duplicate text and overlapping ranges while keeping different notes with conflicting text", () => {
  const original = file("a.md", "# Quorum\nUse three voters.\n");
  const overlapping = {
    ...original.sections[0], startLine: 2, headingPath: [], text: "Quorum needs three voters.\n",
  };
  original.sections.push(overlapping);
  const index = createRetrievalIndex([
    original, file("copy.md", "# Quorum\r\nUse three voters.\r\n"), file("decision.md", "# Quorum\nUse five voters.\n"),
  ]);
  const result = index.search("quorum");
  assert.deepEqual(result.selected.map(({ section }) => section.sourcePath), ["a.md", "decision.md"]);
  const skipped = result.excluded;
  assert.ok(skipped.some(({ sourcePath, reason, relatedTo }) =>
    sourcePath === "copy.md" && reason === "duplicate" && relatedTo.sourcePath === "a.md"));
  assert.ok(skipped.some(({ sourcePath, startLine, reason }) =>
    sourcePath === "a.md" && startLine === 2 && reason === "overlap"));
  assert.equal(index.search("quorum", { deduplicate: false }).selected.length, 4);
});

test("includes complete mandatory notes despite overflow, duplicates, and section limits", () => {
  const text = "\uFEFF# Rules\r\nUse <|endoftext|> as a literal fixture.\r\n## More\r\n😀\r\n";
  const index = createRetrievalIndex([
    file("rules.md", text), file("copy.md", text), file("empty.md", ""),
    file("build.md", "# Build\nRun checks.\n"), file("off-topic.md", "# Weather\nCloudy."),
  ]);
  const result = index.search("Build", {
    tokenBudget: 1,
    maxSections: 0,
    mandatoryNotes: ["rules.md", "copy.md", "empty.md", "missing.md", "rules.md"],
  });
  assert.deepEqual(result.missingMandatoryNotes, ["missing.md"]);
  assert.deepEqual(result.selected.map(({ section, reason }) => [section.sourcePath, reason]), [
    ["rules.md", "mandatory"], ["rules.md", "mandatory"], ["copy.md", "mandatory"],
    ["copy.md", "mandatory"], ["empty.md", "mandatory"],
  ]);
  assert.equal(result.selected.slice(0, 2).map(({ section }) => section.text).join(""), text);
  assert.equal(result.budget.used, countContextTokens(result.context));
  assert.equal(result.budget.mandatory, result.budget.used);
  assert.equal(result.budget.overflow, result.budget.used - 1);
  assert.equal(result.excluded.find(({ sourcePath }) => sourcePath === "build.md").reason, "budget");
  assert.equal(result.excluded.find(({ sourcePath }) => sourcePath === "off-topic.md").reason, "no-match");
});

test("respects exact rendered token boundaries and can expand later", () => {
  const short = file("short.md", "# Queue\n😀 Queue.\r\n");
  const long = file("long.md", "# Queue\n" + "Long message. ".repeat(100));
  const index = createRetrievalIndex([long, short]);
  const budget = countContextTokens(renderContext(short.sections));
  const result = index.search("queue", { tokenBudget: budget });
  assert.equal(result.budget.used, budget);
  assert.deepEqual(result.selected.map(({ section }) => section.sourcePath), ["short.md"]);
  assert.equal(result.excluded[0].reason, "budget");
  assert.equal(index.search("queue", { tokenBudget: budget - 1 }).selected.length, 0);
  assert.equal(index.search("queue").selected.length, 2);
  assert.throws(() => index.search("queue", { tokenBudget: -1 }), /nonnegative/);
});

test("an exact filename prioritizes its best section and a linked requirement over routine material", () => {
  const source = file("CF-007 Replay Ledger.md", [
    "# CF-007 Replay Ledger",
    "Pause ingestion at the leased cursor before restarting the consumer. Reconcile only the failed partition.",
    "Confirm [[witness#Epoch]] before releasing the lease.",
    "",
    "## Routine maintenance",
    "Inspect the cursor age and check disk occupancy.",
  ].join("\n"));
  const witness = file("witness.md", "# Epoch\nReject writes from the previous epoch.");
  const index = createRetrievalIndex([source, witness]);
  const budget = countContextTokens(renderContext([source.sections[0], witness.sections[0]]));
  const result = index.search("CF-007 Replay Ledger", { tokenBudget: budget });
  assert.deepEqual(result.selected.map(({ section }) => section.text), [source.sections[0].text, witness.sections[0].text]);
  assert.equal(result.excluded.find(({ startLine }) => startLine === 5).reason, "budget");
});
