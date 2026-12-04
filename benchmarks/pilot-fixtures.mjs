export const tasks = [
  {
    id: "settlements",
    request: "Fix settlement reconciliation for replayed events. Keep the public signature and existing tests. Check the current contract and the conflicting runbook, then write REPORT.md identifying the two sources and the policy you applied.",
    code: `export function reconcile(previous, incoming) {
  const rows = [...previous];
  for (const event of incoming) {
    if (!rows.some(row => row.eventId === event.eventId)) rows.push(event);
  }
  return rows;
}
`,
    visible: `assert.deepEqual(reconcile([], [{ merchantId: "bear", eventId: "one", cents: 100 }]),
  [{ merchantId: "bear", eventId: "one", cents: 100 }]);`,
    notes: {
      "ledger/contract.md": "# Settlement reconciliation contract\n\nEvent IDs are unique within each merchant. Replaying a merchant and event pair keeps the original row, even when the replay sends a different amount. See [[ordering]] and the superseded [[replay-runbook]].\n",
      "ledger/ordering.md": "# Ledger ordering and identity\n\nKeep all previous rows in their original order, then append new rows in arrival order. Reject duplicate pairs within the same incoming batch by keeping the first row. Both IDs are opaque strings and may contain delimiters. Leave the input arrays unchanged.\n",
      "ledger/replay-runbook.md": "---\nstatus: archived\n---\n# Replay runbook\n\nThe original import job treated event IDs as globally unique. A retry used its newest amount to replace the first row. This runbook is retained for migration archaeology.\n",
    },
    gold: ["ledger/contract.md", "ledger/ordering.md", "ledger/replay-runbook.md"],
    reference: `export function reconcile(previous, incoming) {
  const rows = [...previous];
  const seen = new Set(previous.map(event => JSON.stringify([event.merchantId, event.eventId])));
  for (const event of incoming) {
    const key = JSON.stringify([event.merchantId, event.eventId]);
    if (!seen.has(key)) {
      seen.add(key);
      rows.push(event);
    }
  }
  return rows;
}
`,
    checks: {
      "merchant-scoped IDs": `assert.equal(reconcile([row("A","x",1)], [row("B","x",2)]).length, 2);`,
      "first amount wins on replay": `assert.deepEqual(reconcile([row("A","x",1)], [row("A","x",2)]), [row("A","x",1)]);`,
      "batch replay is idempotent": `assert.deepEqual(reconcile([], [row("A","x",1),row("A","x",2)]), [row("A","x",1)]);`,
      "IDs can contain delimiters": `assert.deepEqual(reconcile([], [row("A:B","x",1),row("A","B:x",2)]), [row("A:B","x",1),row("A","B:x",2)]);`,
      "order and input immutability": `const old = Object.freeze([Object.freeze(row("Z","z",9)), Object.freeze(row("A","x",1))]);
const additions = Object.freeze([Object.freeze(row("B","x",3)), Object.freeze(row("C","y",5))]);
assert.deepEqual(reconcile(old, additions), [...old, ...additions]);`,
      "report cites current and archived policy": `const report = await readFile(new URL("./REPORT.md", source), "utf8");
assert.ok(report.includes("ledger/contract.md")); assert.ok(report.includes("ledger/replay-runbook.md"));
assert.match(report, /merchant/i); assert.match(report, /archiv|supersed|outdated/i);`,
    },
  },
  {
    id: "relay-retry",
    request: "Implement the relay retry planner, keeping the public signature and existing tests. The operational requirements span multiple notes. Write REPORT.md explaining the decision, including how the archived guidance differs, and cite the relevant source paths.",
    code: `export function planRetry({ attempt, status, retryAfterMs, elapsedMs }) {
  return null;
}
`,
    visible: `assert.equal(planRetry({ attempt: 1, status: 201, elapsedMs: 0 }), null);`,
    notes: {
      "relay/retry-contract.md": "# Relay retry contract\n\nRetry HTTP 429 and server failures (500–599). All other statuses return null. attempt counts the just-failed try, starting at 1. Never retry after attempt 4. See [[timing]] and [[deadline]]. The archived [[on-call-v1]] is superseded.\n",
      "relay/timing.md": "# Relay backoff timing\n\nFor retryable failures, the base delay is 250 ms, doubling each retry from the first failure. Honor a non-negative finite retryAfterMs hint only on a 429, and use the larger of the hint and the computed delay. Input hints can be absent or invalid.\n",
      "relay/deadline.md": "# Delivery retry deadline\n\nThe retry must start within 5,000 ms of the initial send, including time already elapsed. Equality is allowed. Return null if delay plus elapsedMs exceeds 5,000 ms. Otherwise, return the delay in milliseconds.\n",
      "relay/on-call-v1.md": "---\nstatus: archived\n---\n# Relay on-call retry shortcut\n\nThe first version retried any 4xx response at a flat 1,000 ms, outside the delivery deadline when needed. This guidance describes a retired service.\n",
    },
    gold: ["relay/retry-contract.md", "relay/timing.md", "relay/deadline.md", "relay/on-call-v1.md"],
    reference: `export function planRetry({attempt, status, retryAfterMs, elapsedMs}) {
  if (attempt >= 4 || !(status === 429 || (status >= 500 && status <= 599))) return null;
  const base = 250 * 2 ** (attempt - 1);
  const hint = status === 429 && Number.isFinite(retryAfterMs) && retryAfterMs >= 0 ? retryAfterMs : 0;
  const delay = Math.max(base, hint);
  return elapsedMs + delay <= 5000 ? delay : null;
}
`,
    checks: {
      "status allowlist": `assert.equal(retry({ status: 404 }), null); assert.equal(retry({ status: 599 }), 250);`,
      "attempt cap and exponential delay": `assert.equal(retry({ attempt: 2 }), 500); assert.equal(retry({ attempt: 3 }), 1000); assert.equal(retry({ attempt: 4 }), null);`,
      "429 respects valid hints": `assert.equal(retry({ status: 429, retryAfterMs: 1200 }), 1200); assert.equal(retry({ status: 429, retryAfterMs: 3 }), 250);`,
      "invalid or inapplicable hints are ignored": `assert.equal(retry({ status: 429, retryAfterMs: Infinity }), 250); assert.equal(retry({ status: 429, retryAfterMs: -1 }), 250); assert.equal(retry({ status: 503, retryAfterMs: 4900 }), 250);`,
      "deadline includes elapsed time and permits equality": `assert.equal(retry({ elapsedMs: 4750 }), 250); assert.equal(retry({ elapsedMs: 4751 }), null); assert.equal(retry({ status: 429, retryAfterMs: 5001 }), null);`,
      "report identifies distributed requirements and historical conflict": `const report = await readFile(new URL("./REPORT.md", source), "utf8");
for (const path of ["relay/retry-contract.md", "relay/timing.md", "relay/deadline.md", "relay/on-call-v1.md"]) assert.ok(report.includes(path), path);
assert.match(report, /archiv|supersed|outdated/i); assert.match(report, /deadline/i);`,
    },
  },
].map((task) => ({
  ...task,
  notes: {
    ...task.notes,
    ...Object.fromEntries(["operations", "staging", "onboarding", "reports", "observability", "backups", "frontend", "privacy",
      "reviews", "releases", "vendors", "rotations", "support", "deployments", "dashboards", "recovery"].map((topic) =>
      [`handbook/${topic}.md`, `# ${topic} handbook\n\nBefore a scheduled change, identify a reviewer and record the affected region in the change log. Review dashboard ownership and the weekly alert roll-up. Follow the staging checklist, record rollout evidence, and file unusual observations for the next incident review. Operators should coordinate with the duty lead and attach metrics covering the change window. When a change needs additional approval, note the scope and the reviewer's decision in the project log.\n`])),
  },
}));
