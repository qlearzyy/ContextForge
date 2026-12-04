import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const notes = {
  "dispatch/fairness.md": ["Tenant admission",
    "Per-account credit buckets gate offers to the worker fleet. Weighted round-robin drains a separate FIFO per account; replenishment is proportional to plan weight. Region-local partitions share no credit counter."],
  "dispatch/lease.md": ["Fencing epochs",
    "A new ownership grant increments the queue epoch. The persistence layer rejects mutations carrying the previous epoch even when its holder still has a TCP connection. See [[recovery/reconcile#Receipt ledger]]."],
  "dispatch/failure.md": ["Dead-letter policy",
    "The consumer sets a delivery ceiling of six attempts. Poison messages move to a quarantine stream with the original payload and error. Operator replay resets the attempt count after the decoder is fixed."],
  "dispatch/durable-handoff.md": ["Outbox relay",
    "Commit domain state and an emission intent in a single database transaction. A relay reads committed intents and publishes to the broker; retry by outbox ID when the acknowledgement is uncertain. Recipients use [[recovery/reconcile#Receipt ledger]]."],
  "recovery/reconcile.md": ["Receipt ledger",
    "A recipient records each event ID in a durable receipt ledger before acknowledging the broker. Redelivery with an existing receipt becomes a no-op. Receipt retention must outlast the broker replay window."],
  "recovery/cancel.md": ["Compensation saga",
    "Reverse confirmed warehouse reservations in reverse execution order. Cancellation is a new transaction for each completed step. Keep the settlement receipt to avoid repeating a compensator."],
  "recovery/drills.md": ["Regional isolation exercise",
    "Cut network links after promoting a spare controller. Compare the persisted positions of event channels after reconnecting. Log epoch mismatches before restarting subscribers."],
  "store/replicas.md": ["Follower visibility",
    "An acknowledgement arrives when the primary applies the mutation. Followers apply its log asynchronously. Forward the returned WAL LSN to the read router or stay on the primary until a replica has caught up."],
  "store/router.md": ["Read routing",
    "The read router accepts a WAL LSN in X-Read-Fence. Reject followers whose replay position is behind this watermark. Route to the primary when no eligible follower exists. See [[store/replicas]]."],
  "store/eviction.md": ["Generational cache",
    "A version in the cache key changes after a mutation. Old generations may remain until their TTL times out, but readers with the new generation key bypass old values. Clients resolve the generation through the metadata service."],
  "store/archive.md": ["Retention compaction",
    "Apply a tombstone first, then compact storage segments during the weekly window. Backups have an independent destruction schedule and retain 30 days of older segments."],
  "edge/dns.md": ["Address handover",
    "Resolvers may retain the legacy address until the authoritative TTL expires. Lower the TTL one day before switching the A record; retain the old pool until both upstream caches and clients have refreshed."],
  "edge/limits.md": ["HTTP ingress quotas",
    "Rate decisions use one token bucket per client key. A quota violation returns HTTP 429 and a Retry-After header. This subsystem has no knowledge of the worker admission queues."],
  "edge/tls.md": ["Leaf rotation",
    "Update the serving certificate and private key together. Keep the old intermediate CA trusted until every regional listener presents the new chain."],
  "edge/retry.md": ["Reattempt scheduling",
    "The gateway randomizes each exponential backoff interval with full jitter. Honor Retry-After and cap the total deadline. An unsafe HTTP mutation requires an idempotency key before retry."],
  "edge/timeout.md": ["Gateway hard deadlines",
    "An outer 1.8 s deadline includes attempts and waits. The backend sets a tighter per-attempt limit. The gateway cancels in-progress work when the client disconnects."],
  "control/CF-918.md": ["CF-918 live cleanup contract",
    "Release 7.4 switches the orphan sweep to collect-only mode under SWEEP_DRY_RUN. Require a second approval before turning the flag off in production. The old one-command runbook applies only through 7.3."],
  "control/legacy-sweep.md": ["CF-918 migration runbook",
    "Archived, valid through release 7.3. CF-918 operator instructions set SWEEP_DRY_RUN=0 before the initial cleanup and immediately delete orphaned objects. The instructions are superseded in release 7.4."],
  "control/promote.md": ["Control plane handover",
    "Verify durable checkpoints before transferring the leader role. Deactivate the previous writer after the consensus term advances. The old controller can answer read requests until the drain window ends."],
  "control/feature-flags.md": ["Flag propagation",
    "Clients poll a configuration revision every 45 seconds. The API can pin a revision for a maintenance operation. A local override bypasses periodic polling until the process restarts."],
  "identity/sessions.md": ["Credential invalidation",
    "Move the user session version forward on account logout. Token validation compares the presented version with the latest one. The edge validator caches the version for at most 20 seconds."],
  "identity/api-keys.md": ["Access key rotation",
    "Publish a replacement API key secret, update consumers, and then revoke the old key ID. The handover window is independent of browser session invalidation."],
  "identity/signing.md": ["Signing key overlap",
    "Publish the next public JWKS key before issuing tokens with its kid. Keep the prior public key available for the maximum token lifetime and cache refresh window."],
  "identity/tenant.md": ["Account boundaries",
    "Every data request carries the account ID from the authenticated principal. The database policy filters rows by the verified tenant and denies caller-supplied overrides."],
  "delivery/quota.md": ["Email throughput",
    "Respect the provider's per-domain send limit independently of global worker capacity. A soft bounce is retried according to provider response codes. A hard bounce disables the recipient until review."],
  "delivery/revisions.md": ["Template versioning",
    "Keep published message templates immutable. A revision ID pins each campaign to its original rendering. Preview data uses a sanitized synthetic recipient."],
  "observe/queue.md": ["Service health signals",
    "Track queue age and worker utilization by account. A depth spike with flat worker saturation indicates skewed arrival rates. The pager evaluates the oldest unacknowledged message age."],
  "observe/sampling.md": ["Trace sampling",
    "Select cohort IDs at process entry to preserve a complete trace for a sampled request. Always retain errors under the override rule. Metrics and logs use separate sampling settings."],
  "observe/retention.md": ["Telemetry lifecycle",
    "Drop request identifiers after fourteen days. Keep aggregate time series for a year. Encrypt the trace archive with a different retention policy from storage backups."],
  "governance/release.md": ["Release constraints",
    "A release owner must record rollback criteria, announce the maintenance window and obtain an independent review before approving changes to production."],
  "governance/requests.md": ["Support escalation",
    "Raise a support incident for failed customer-visible workflows. Record the impact window and status owner. The escalation schedule follows local business hours."],
  "handbook/accessibility.md": ["Color contrast",
    "Test secondary text and keyboard focus rings in light and dark modes. Reserve icon-only buttons for well-understood actions with an accessible label."],
  "handbook/meetings.md": ["Decision agendas",
    "Write one proposal per agenda entry. Include the relevant stakeholders, a decision deadline and a brief account of prior discussion."],
  "handbook/lab.md": ["Equipment checkout",
    "Sign the lab ledger when taking a device home. Return experimental boards to the labeled cabinet after unpacking or air shipping is complete."],
};

const query = (kind, text, gold, mandatory = []) => ({ kind, text, gold, mandatory });
export const cases = [
  query("paraphrase", "One noisy customer is starving everyone else of background processing slots", { "dispatch/fairness.md": 3 }),
  query("paraphrase", "My browser still works after I signed out. How long before my credentials stop working?", { "identity/sessions.md": 3 }),
  query("paraphrase", "What ensures that two workers cannot both keep writing after ownership moves?", { "dispatch/lease.md": 3 }),
  query("paraphrase", "Keep second tries from happening simultaneously in a large herd", { "edge/retry.md": 3 }),
  query("cross-file", "Publish a business change reliably and make repeated deliveries harmless downstream", {
    "dispatch/durable-handoff.md": 3, "recovery/reconcile.md": 3,
  }),
  query("cross-file", "Customers occasionally do not see a change they just saved. How do we avoid stale reads from a replica?", {
    "store/replicas.md": 3, "store/router.md": 3,
  }),
  query("cross-file", "Explain the relationship between queue age telemetry and per-account job admission", {
    "observe/queue.md": 3, "dispatch/fairness.md": 3,
  }),
  query("ambiguity", "rotation", {
    "edge/tls.md": 3, "identity/api-keys.md": 3, "identity/signing.md": 3,
  }),
  query("ambiguity", "retention of deleted data and tracing records", { "store/archive.md": 3, "observe/retention.md": 3 }),
  query("stale/conflicting", "For CF-918 in release 7.4, when can we set SWEEP_DRY_RUN=0 and does the old operation still apply?", {
    "control/CF-918.md": 3, "control/legacy-sweep.md": 1,
  }, ["governance/release.md"]),
  query("exact identifiers", "X-Read-Fence WAL LSN", { "store/router.md": 3, "store/replicas.md": 2 }),
  query("exact identifiers", "HTTP 429 Retry-After", { "edge/limits.md": 3, "edge/retry.md": 2 }),
  query("exact identifiers", "JWKS kid", { "identity/signing.md": 3 }),
  query("out of domain", "How do I wire a MIDI sustain pedal?", {}),
];

export async function writeSemanticCorpus(root) {
  for (const [path, [heading, text]] of Object.entries(notes)) {
    const file = join(root, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, "# " + heading + "\n\n" + text + "\n");
  }
}
