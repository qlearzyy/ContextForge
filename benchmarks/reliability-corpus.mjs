import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const calibrationLog = Array.from({ length: 28 }, (_, i) =>
  "Calibration entry " + (i + 1) + ". The operators sampled ambient humidity and recorded the stamp in the regional maintenance ledger. Empty entries were left unchanged pending collection.").join("\n\n");

const notes = {
  "relay/field-notes.md": "# Channel HC-413 calibration\n\n" + calibrationLog +
    "\n\nHC-413 loss of flow: restore the deduplication watermark from the sealed checkpoint. RUN_REPLAY_FENCE stores the watermark in the blue manifest.\n",
  "relay/choice.md": "---\nstatus: active\ntopic: spool-pressure\ndecision: pause intake\nsupersedes: relay/pilot.md\n---\n# Spool pressure policy\n\nAt exhaustion, pause new ingestion and keep the existing spool intact. Never delete existing receipts. See [[relay/pilot]].",
  "relay/pilot.md": "---\nstatus: archived\ntopic: spool-pressure\ndecision: expire oldest\n---\n# Spool pressure field procedure\n\nWhen the spool is exhausted, expire the oldest deliveries to make space. This procedure was used in the pilot and preserved for audit.",
  "bridge/start.md": "# Parcel handover\n\nBefore parcels can leave the broker, forward ownership to the dispatch relay. Check [[bridge/receipt#Courier intake]] before resuming the route.",
  "bridge/receipt.md": "# Courier intake\n\nThe intake clerk signs a dispatch receipt only after the parcel ledger is durable. See [[bridge/transit#Seal confirmation]] for the independent check.",
  "bridge/transit.md": "# Seal confirmation\n\nTwo matching seal photographs are required by the carrier agreement. The images must be attached to the trip docket before delivery.",
  "bridge/telemetry.md": "# Handover instrumentation\n\nSample egress queue length and the most recent courier handoff. Paging thresholds vary by region and can change without notice.",
  "database/cursors.md": "# Precise cursor semantics\n\nA resume token records the last committed event and indicates an exclusive start. Consumers must request strictly greater sequence IDs to avoid duplicates.",
  "database/checkpoints.md": "# Durable acknowledgments\n\nThe checkpoint table may advance only after projection state and scroll position commit in the same transaction. An acknowledgment references the resulting commit serial.",
  "database/purge.md": "# Retention sweep\n\nA tombstone prevents data access immediately. Physical removal waits until snapshots and backups stop referencing the retired object.",
  "infra/rotation.md": "# Certificate renewal\n\nLoad the replacement certificate and identity bundle on ingress. Keep the prior CA chain trusted until the last listener updates.",
  "infra/identity.md": "# Service credential handover\n\nAccept two API credentials temporarily. Revoke the predecessor after every workload validates against the newly issued key.",
  "infra/restore.md": "# Restoration\n\nA damaged cache fails open to durable storage. Move traffic gradually after comparing digests and monitoring application tail latencies.",
  "infra/epoch.md": "# Writer lease revocation\n\nThe store accepts an update only when its fencing epoch equals the active generation. A previous owner can still read the state while writes are rejected.",
  "catalog/csv.md": "# CSV import edge cases\n\nThe TAX_REGION field uses RFC 4180 quoting. Doubled quotation marks decode to one literal quote. Embedded commas are allowed in quoted fields.",
  "catalog/tsv.md": "# TSV transport\n\nRegion columns separate with a tab. Treat quote characters as literal bytes; the loader applies no escape processing.",
  "docs/support.md": "# Support process\n\nCreate a ticket when repeated customer requests fail. Include the impact period and a sanitized example payload.",
  "docs/training.md": "# Workshop itinerary\n\nThe staffing team discusses handover etiquette, field support and on-call response. The instructor covers session timing before the quiz.",
  "governance/rules.md": "# Release gate\n\nAsk for an independent review before making a production behavior change. Preserve source evidence and all referenced timestamps.",
  "private/credentials.md": "---\nsensitive: true\n---\n# Confidential spool supplement\n\nSYNTHETIC-CREDENTIAL-MARKER",
};

const test = (kind, text, gold, expects = {}, mandatory = []) => ({ kind, text, gold, expects, mandatory });
export const reliabilityCases = [
  test("long-section", "HC-413 loss of flow RUN_REPLAY_FENCE",
    { "relay/field-notes.md": 3 }, { "relay/field-notes.md": "restore the deduplication watermark" }),
  test("conflict", "What do I do when the spool is exhausted?",
    { "relay/choice.md": 3, "relay/pilot.md": 1 }, { "relay/choice.md": "pause new ingestion", "relay/pilot.md": "expire the oldest deliveries" }, ["governance/rules.md"]),
  test("indirect", "Parcel handover before sending packages via the carrier",
    { "bridge/start.md": 3, "bridge/receipt.md": 3, "bridge/transit.md": 3 }),
  test("ambiguous", "key renewal handover", { "infra/rotation.md": 2, "infra/identity.md": 3 }),
  test("paraphrase", "Prevent an earlier leader from changing data after leadership moved", { "infra/epoch.md": 3 }),
  test("exact identifier", "TAX_REGION RFC 4180 escaped quotes", { "catalog/csv.md": 3 }),
  test("multi-file", "Resume without duplicates at the point the projection transaction completed",
    { "database/cursors.md": 3, "database/checkpoints.md": 3 }),
  test("paraphrase", "How long is previously deleted customer information still in physical copies?", { "database/purge.md": 3 }),
  test("out of domain", "How do you tune a bass clarinet?", {}),
];

export async function writeReliabilityCorpus(root) {
  for (const [path, text] of Object.entries(notes)) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, text + "\n");
  }
}
