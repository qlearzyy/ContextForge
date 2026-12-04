import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export function sectionKey(section) {
  return section.sourcePath + "::" + (section.headingPath.at(-1)?.text ?? "");
}

const policy = [
  "# Repository rules",
  "Request an approval before changing a deployment window. Retain the previous manifest for a rollback.",
  "",
  "## Verification",
  "Compare the event ledger against the deployment log. Attach the replay test results to the change request.",
  "",
].join("\n");

export async function createSyntheticVault(root, projectCount) {
  async function note(sourcePath, text) {
    const path = join(root, sourcePath);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text.trimStart() + "\n");
  }

  await note("governance/repository-rules.md", policy);
  const cases = [];
  for (let i = 1; i <= projectCount; i++) {
    const number = String(i).padStart(3, "0");
    const team = "bridge" + number;
    const project = "services/" + team;
    const ticket = "QP-" + number;
    const title = ticket + " Replay Ledger";
    const runbook = project + "/runbooks/" + title + ".md";
    const design = project + "/design/replay-invariants.md";
    const current = project + "/decisions/rollback-flag.md";
    const legacy = project + "/archive/legacy-release.md";
    const rollout = project + "/runbooks/staged-rollout.md";

    await note(runbook, [
      "# " + title,
      "For " + team + ", pause ingestion at the leased cursor before restarting the consumer. Reconcile only the failed partition; a successful offset commit is the boundary for replay.",
      "Confirm the [[../design/replay-invariants#Replay fence|fencing rules]] before releasing the lease.",
      "",
      "## Routine maintenance",
      "Inspect the cursor age and check disk occupancy on the witness node. Record the sampling window in the maintenance log.",
    ].join("\n"));
    await note(design, [
      "# Replay fence",
      "Each partition accepts a single epoch. The witness stores the highest observed epoch before acknowledging writes. Reject replays from a previous epoch even when the consumer has a valid lease.",
      "",
      "## Storage",
      "Keep a compact manifest per partition. The daily backup includes both the manifest and the cursor journal.",
    ].join("\n"));
    await note(current, [
      "# Rollback flag",
      "Current decision for " + team + ": leave the rollback flag off until the next health sample succeeds. This supersedes the older operational draft.",
      "Compare [the legacy decision](../archive/legacy-release.md#rollback-flag).",
    ].join("\n"));
    await note(legacy, [
      "# Rollback flag",
      "Historical draft for " + team + ": enable the rollback flag at the start of the window. This decision applied to the old single-node deploy and remains in the archive for incident review.",
    ].join("\n"));
    await note(rollout, [
      "# Safety gate",
      "A staged release for " + team + " advances only after fifteen minutes with no increase in retries across both cells. #cassettes/staged" + number,
      "",
      "## Handoff",
      "Notify the on-call reviewer after the sample window. Include the revision, schedule and observed error counts.",
    ].join("\n"));
    await note(project + "/changelog.md", [
      "# Weekly rotation",
      "The " + team + " calendar covers " + title + " and rollback flag exercises, smoke tests and desk coverage. The agenda has destinations for all operational groups but no procedures.",
      "",
      "## Infrastructure",
      "Rotate the build-worker image after the morning load test. Reserve a spare slot for image rollback and consolidate old metrics charts.",
    ].join("\n"));

    cases.push({
      name: team + " exact runbook with linked requirement",
      query: title,
      mandatoryNotes: ["governance/repository-rules.md"],
      expected: [runbook + "::" + title, design + "::Replay fence",
        "governance/repository-rules.md::Repository rules", "governance/repository-rules.md::Verification"],
    }, {
      name: team + " conflicting current and historical decisions",
      query: team + " rollback flag",
      mandatoryNotes: [],
      expected: [current + "::Rollback flag", legacy + "::Rollback flag"],
    }, {
      name: team + " tagged release gate",
      query: "cassettes/staged" + number,
      mandatoryNotes: [],
      expected: [rollout + "::Safety gate"],
    });
  }

  for (const [area, description] of [
    ["design", "The layout library uses a twelve-column grid and system typography."],
    ["people", "The on-call roster is audited after the quarterly team changes."],
    ["hardware", "Lab workstations use a fixed maintenance window and an inventory label."],
  ]) {
    await note("handbook/" + area + ".md", "# Handbook\n" + description + "\n\n## Ownership\nContact the corresponding working group.");
  }

  cases.push({ name: "unrelated query", query: "ceremonial kaleidoscope", mandatoryNotes: [], expected: [] });
  return cases;
}
