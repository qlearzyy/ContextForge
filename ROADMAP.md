# Roadmap

## Phase 1 · Local indexing

Completed. Establish the TypeScript workspace and standalone engine. Discover Markdown, preserve exact text and provenance, and reuse extracted metadata when content hashes match.

## Phase 2 · Keyword retrieval and budgets

Completed. Add section-level BM25, linked-note expansion, token budgets, mandatory context, provenance, discovery statistics and full-note access. Expose indexing and retrieval through a standalone CLI. Measure indexing, search and retrieval quality with deterministic synthetic vaults.

## Phase 3 · Local semantic retrieval

Completed. Add opt-in CPU-only BGE-small semantic retrieval and reciprocal rank fusion. Keep BM25 as the default after comparing the three modes on a separate evaluation corpus. Continue evaluating abstention, vocabulary mismatch and conflicting sources on a larger corpus before changing the default.

## Phase 4 · Context reliability

Completed. Add exact long-section chunks, document lifecycle and conflict evidence, bounded adaptive expansion, protected project rules, privacy enforcement and incremental exports. Compare every context preset and ranker against Phase 3 on a held-out corpus.

## Phase 5 · MCP integration

Completed. Add a local stdio server with persistent in-memory rankers, seven context tools, vault allowlists, compact responses, and a cross-platform test workflow. Verify the protocol with the official SDK and an isolated Codex session.

## Phase 6 · Obsidian desktop

Implemented the native sidebar and vault settings on the existing engine, with background indexing, cited previews and exports, and optional offline CPU semantic retrieval. Verified in Obsidian Desktop on Windows. See the [verification and release gates](PROGRESS.md#phase-6--obsidian-desktop).

## Phase 7 · Benchmarking and reliability

Complete. The initial settlement pilot used more cumulative tokens with MCP. The Driftwake pair used fewer cumulative tokens with the task profile, with nearly flat uncached input and the same two missed requirements. [Phase 7 findings](benchmarks/README.md#phase-7-closeout)

## Phase 8 · Release checklist

- [ ] Run the release build and regression matrix on Windows, macOS, and Linux. Smoke-test Obsidian activation, clipboard, export, and offline model use in isolated vaults.
- [ ] Verify MCP setup and recovery with a fresh coding-agent profile. Document the task profile, evidence ceiling, overflow, and source access.
- [ ] Check the plugin ID, manifest compatibility, license notices, and the three release artifacts. Review the [Obsidian submission requirements](https://docs.obsidian.md/community-directory/submission-requirements-for-plugins).
- [ ] Review release notes for benchmark limitations and privacy disclosures, then obtain approval before tagging, publishing, submitting, or pushing.
