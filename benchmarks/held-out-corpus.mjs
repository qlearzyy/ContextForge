import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const survey = Array.from({ length: 28 }, (_, i) =>
  "Survey row " + (i + 1) + ". Count active label printers and log their vendor inventory reference in the equipment register. If unused equipment is present, complete a warehouse return form.").join("\n\n");

const notes = {
  "fulfilment/recovery.md": "# WH-709 inventory incident\n\n" + survey +
    "\n\nWH-709 reconciliation: the reservation journal is restored with RESERVE_REPLAY_EPOCH. Pick the last signed stock ledger before accepting checkout reservations.\n",
  "fulfilment/retention.md": "---\nstatus: active\ntopic: undeliverable labels\ndecision: preserve the label record\nsupersedes: fulfilment/retired-runbook.md\n---\n# Undeliverable label handling\n\nKeep the original label record and mark the parcel for manual correction. This preserves the carrier charge dispute reference.",
  "fulfilment/retired-runbook.md": "---\nstatus: superseded\ntopic: undeliverable labels\ndecision: erase the label record\n---\n# Undeliverable label handling\n\nErase the label record before generating a replacement. The 2024 carrier pilot depended on the cleanup task.",
  "returns/gate.md": "# Refund release\n\nOperator approval starts the release workflow but the merchant API should still verify [[returns/ledger#Settlement post]] before it disburses funds.",
  "returns/ledger.md": "# Settlement post\n\nWrite the compensating entry to the accounting ledger once per order UUID. Verify [[returns/docket#Funds proof]] for the downstream requirement.",
  "returns/docket.md": "# Funds proof\n\nAttach the signed bank acknowledgment to the treasury docket. The backing entry must be traceable by the funds-transfer identifier.",
  "returns/report.md": "# Refund analysis\n\nCalculate refund delays by region and account. The monthly report groups restocking and shipping charges separately.",
  "receipts/issuer.md": "# Mutually exclusive writers\n\nIncrement a monotonic fencing generation after ownership transfer. Storage validates that generation at commit, so a previous process can observe state while it is denied mutation.",
  "receipts/merger.md": "# Deduplication keys\n\nUse the source event identifier as a unique database key. If the broker replays an event after restart the consumer returns the receipt from its original commit.",
  "receipts/reader.md": "# Offset handoff\n\nThe sequence ID represents the last acknowledged item. Begin streaming at the following ID after reconnecting.",
  "gateway/limits.md": "# Burst regulation\n\nAn account's temporary allowance is a leaky bucket with per-device throttling. Send HTTP 429 when too many attempts arrive in a narrow interval.",
  "gateway/tls.md": "# Trust bundle reload\n\nOn certificate renewal, deploy the new trust bundle alongside the retiring one. Remove the prior CA only when every client connection has rotated.",
  "gateway/client-key.md": "# Client key rotation\n\nConfigure consumers with the replacement token while the outgoing key is still accepted. Revoke the old key after fleet rollout.",
  "gateway/telemetry.md": "# Latency signals\n\nThe alert needs several consecutive saturated intervals. Ignore a single extreme request duration when the median stays stable.",
  "labels/barcode.md": "# Barcode fields\n\nTreat GTIN14 as fourteen decimal digits. Preserve each leading zero when a scanner reads the value. The final digit is the check digit.",
  "labels/shipping.md": "# Postal label printer\n\nCarrier payload language is ZPL. Send dimensions at the target DPI and print region calibration before enabling a new device.",
  "governance/guardrails.md": "# Release gate\n\nKeep both source records and request a review before changing a production control.",
  "ops/training.md": "# Workshop schedule\n\nIntroduce safety badges and seating plans. Group discussions take place after the morning exercise.",
  "private/till.md": "---\nsensitive: true\n---\n# Refund till override\n\nSYNTHETIC-CREDENTIAL-MARKER",
};

const test = (kind, text, gold, expects = {}, mandatory = []) => ({ kind, text, gold, expects, mandatory });
export const heldOutCases = [
  test("long-section", "WH-709 RESERVE_REPLAY_EPOCH reservation journal", { "fulfilment/recovery.md": 3 },
    { "fulfilment/recovery.md": "last signed stock ledger" }),
  test("conflict", "Undeliverable label handling: what should happen to the original record?",
    { "fulfilment/retention.md": 3, "fulfilment/retired-runbook.md": 1 },
    { "fulfilment/retention.md": "Keep the original label record", "fulfilment/retired-runbook.md": "Erase the label record" },
    ["governance/guardrails.md"]),
  test("indirect", "Refund release before money actually leaves the merchant",
    { "returns/gate.md": 3, "returns/ledger.md": 3, "returns/docket.md": 3 }),
  test("ambiguous", "When can I drop the previous credential after rotation?",
    { "gateway/client-key.md": 3, "gateway/tls.md": 2 }),
  test("paraphrase", "How is a deposed leader stopped from updating records?", { "receipts/issuer.md": 3 }),
  test("exact identifier", "GTIN14 leading zero scanners", { "labels/barcode.md": 3 }),
  test("multi-file", "Resume the event stream after reconnecting and avoid processing an event twice",
    { "receipts/reader.md": 3, "receipts/merger.md": 3 }),
  test("paraphrase", "Several visitors show up all at once and get rejected. What controls this?",
    { "gateway/limits.md": 3 }),
  test("out of domain", "How do you tune a bass clarinet?", {}),
];

export async function writeHeldOutCorpus(root) {
  for (const [path, text] of Object.entries(notes)) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text + "\n");
  }
}
