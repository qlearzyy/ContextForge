# Progress

## Phase 1 · Local indexing

Implemented recursive discovery, configurable exclusions, heading-aware extraction, exact text preservation, and link metadata. The persistent SHA-256 index reuses extracted metadata, prunes stale entries and replaces snapshots atomically.

## Phase 2 · Keyword retrieval

Implemented weighted section BM25, exact-title matches, YAML and inline tags, one-hop linked-note expansion, duplicate and overlap detection, and token budgets with complete mandatory notes. Results include provenance, ranking explanations, excluded sections and overflow. The CLI can index, search, export, show statistics and inspect full notes. Both workspaces leave the source files untouched.

## Phase 2 verification

The full suite has 19 tests, including all 11 Phase 1 tests. It covers conflicting decisions, exact matches, tags, duplicates and overlaps, link expansion, token boundaries, mandatory overflow, source inspection and CLI output. Windows was exercised on Node.js 26.13.1 and 22.20.0. Linux and macOS remain unverified.

## Phase 2 benchmark results

Measured on Windows x64, Ryzen 7 8700F, Node.js 26.13.1, with a 240-token cap for both retrieval methods. Each corpus had one untimed warmup pass and five timed passes. Precision and recall are micro-averaged over labeled sections. Token counts are means over queries and include source headers. Full-vault context sends every section and has no retrieval latency.

### 12-project vault

76 files, 128 sections, and 37 queries.

- **BM25 and links** · 58.3% precision, 100% recall (84/84), 217.6 tokens per query, 96.9% fewer tokens than full-vault context. Search p50 1.06 ms, p95 1.26 ms.
- **Simple keyword baseline** · 50.0% precision, 85.7% recall (72/84), 216.6 tokens per query, 96.9% fewer tokens than full-vault context. Search p50 0.72 ms, p95 0.96 ms.
- **Full vault** · 1.8% precision, 100% recall, 7,089 tokens per query.
- **Indexing and memory** · 82.5 ms cold scan, 45.5 ms warm scan, 6.0 ms to build the search index. RSS was 48.1 MiB before indexing, 55.7 MiB after search index construction, and 120.5 MiB at peak during the complete benchmark.

### 3-project vault

22 files, 38 sections, and 10 queries.

- **BM25 and links** · 70.0% precision, 100% recall (21/21), 177.3 tokens per query, 90.9% fewer tokens than full-vault context. Search p50 0.39 ms, p95 0.48 ms.
- **Simple keyword baseline** · 54.5% precision, 85.7% recall (18/21), 184.2 tokens per query, 90.6% fewer tokens than full-vault context. Search p50 0.21 ms, p95 0.32 ms.
- **Full vault** · 5.5% precision, 100% recall, 1,959 tokens per query.
- **Indexing and memory** · 37.9 ms cold scan, 15.0 ms warm scan, 3.8 ms to build the search index. RSS was 47.7 MiB before indexing, 54.0 MiB after construction, and 108.2 MiB at peak during the complete benchmark.

The simple keyword baseline ranks sections by the number of distinct query terms found in the body, breaks ties in file order, and uses the same token counter and greedy budget. Timed searches exclude CLI startup, rescanning and index construction. Benchmark RSS includes both retrieval methods and the tokenizer. Ranking adjustments were evaluated on these fixtures. The results describe synthetic section retrieval, while coding accuracy and real-vault performance remain unmeasured.

## Phase 3 · Offline embeddings and hybrid retrieval

Added pinned quantized BGE-small-en-v1.5 through Transformers.js and ONNX Runtime CPU inference, with separate model provisioning, a persistent content-addressed vector cache, and semantic-only and RRF hybrid CLI modes. Keyword BM25 remains the default. The integration keeps source text read-only and applies the same context selector across all modes.

### Phase 3 verification

All 26 tests passed on Windows with Node.js 22.20.0 and 26.13.1 with the verified model available, including the 19 previous tests. The real-model test blocked network fetches, verified repeated provisioning reused all four artifacts, and checked that a globally excluded mandatory note never entered the vector cache. The keyword benchmark was also rerun. Linux and macOS remain unverified.

### Phase 3 benchmark results

The separate synthetic corpus has 34 one-section notes and 14 queries with 22 labeled passages. It covers paraphrases, ambiguous requests, interacting systems, outdated decisions, exact identifiers, and questions spanning files. All three modes used a 190-token cap, identical link expansion and selection rules, and one warmup pass followed by five timed passes. Each mode ran in its own process with network fetches blocked. Metrics are for Windows x64, Ryzen 7 8700F, Node.js 26.13.1, two inference threads and the same verified model on disk.

- **BM25-only** · 39.5% precision, 68.2% recall (15/22), nDCG@5 0.570, MRR 0.615, and 152.5 mean tokens. Cold/warm index 60.3/28.2 ms. First search 182.8 ms. Warm search p50 0.55 ms, p95 1.01 ms. Peak process RSS 111.3 MiB.
- **Semantic-only** · 41.5% precision, 77.3% recall (17/22), nDCG@5 0.683, MRR 0.731, and 165.9 mean tokens. Cold/warm index 850.5/40.7 ms. First search 461.5 ms. Warm search p50 5.77 ms, p95 7.98 ms. Peak process RSS 206.6 MiB.
- **Hybrid RRF** · 35.7% precision, 68.2% recall (15/22), nDCG@5 0.616, MRR 0.692, and 168.6 mean tokens. Cold/warm index 902.8/51.2 ms. First search 470.1 ms. Warm search p50 5.28 ms, p95 7.00 ms. Peak process RSS 206.5 MiB.

Both embedding modes reused all 34 vectors on warm scans. Cold indexing includes Markdown extraction, model load, and vector generation. Warm indexing includes Markdown cache reuse and reading vectors. Both index totals include building the in-memory ranker. First search includes tokenizer initialization and, where applicable, a fresh model session in the benchmark process. Search latencies exclude CLI startup. Precision and recall are micro-averaged over optional passages. nDCG@5 and MRR exclude the query with no relevant document. Token totals include mandatory notes, headers and separators.

Semantic-only found three of the four paraphrase targets, compared with one each for BM25 and hybrid. Equal-weight RRF favored passages with overlap in both rankings, which displaced some semantic-only matches under the budget. BM25 ranked the HTTP 429 quota note first for its exact query, while semantic-only put the retry note first. All three modes ranked the outdated CF-918 note ahead of the live contract and returned unrelated material for the out-of-domain query. Those errors motivate separate tests of abstention and source authority. The synthetic recall gain for semantic-only comes with higher latency, memory and token use. BM25 therefore stays the default while both embedding modes remain opt-in. The benchmark measures retrieval quality. Coding accuracy and real-vault performance are still unmeasured.

## Phase 4 · Context reliability

Added heading-aware retrieval chunks, complete embedding-window coverage, lifecycle metadata, conflict warnings, bounded adaptive expansion, source priorities, explicit project rule authorization and incremental exports. Global exclusions and whole-note sensitivity apply to retrieval, linking, required notes and direct inspection. The old mandatory and inspection exclusion bypass was removed. Keyword BM25 with balanced context remains the default.

### Phase 3 failure reproduced

The original CF-918 question again put the archived runbook first in all three Phase 3 rankers. The archived runbook repeats the exact flag setting from the query. Phase 3 had no lifecycle signal or paired-source requirement. Phase 4 recognizes the explicit archival wording and shared queried identifier, emits a mixed-lifecycle warning, and shows the live contract first with the archived runbook immediately after it in all three rankers. The original 190-token run used 186 tokens. Preserving both excerpts, the mandatory release note and the warning used 225 tokens and reported 35 tokens of overflow. Recall on the full Phase 3 corpus stayed unchanged for each ranker. Balanced keyword nDCG@5 moved from 0.570 to 0.593.

### Held-out benchmark

The final evaluation was run on a fresh fulfilment and refund corpus after the implementation was set. It has 19 synthetic notes, 9 queries and 13 labeled passages. A separate development reliability corpus was used to identify and test the query-anchor requirement for conflicts. All methods used the same 280-token target, model files, host and query set, over one warmup pass and five timed passes. The host was Windows x64, Ryzen 7 8700F, Node.js 26.13.1. Each variant ran in a separate process with network fetches blocked. Phase 3 ran from a saved pre-change engine build. The long-section case credits only the chunk that contains the required sentence. The benchmark excludes mandatory notes from precision and recall and counts their tokens in output.

Each row gives precision, recall, nDCG@5, mean exported tokens, warm p95 search, peak process RSS, and cold/warm index time.

- **Phase 3 BM25** · 23.8%, 76.9%, 0.587, 210.7 tokens, 0.72 ms, 101.5 MiB, 40.6/14.7 ms.
- **Phase 3 semantic** · 20.0%, 92.3%, 0.627, 274.8 tokens, 5.31 ms, 282.0 MiB, 1,049.4/24.2 ms.
- **Phase 3 hybrid** · 19.0%, 84.6%, 0.593, 275.4 tokens, 5.95 ms, 280.5 MiB, 1,034.0/26.0 ms.
- **Efficiency BM25** · 26.3%, 76.9%, 0.674, 231.2 tokens, 1.09 ms, 105.9 MiB, 75.2/38.9 ms.
- **Efficiency semantic** · 36.1%, 100%, 0.849, 260.9 tokens, 5.92 ms, 214.8 MiB, 851.6/44.2 ms.
- **Efficiency hybrid** · 27.5%, 84.6%, 0.709, 269.2 tokens, 5.99 ms, 209.4 MiB, 833.2/50.4 ms.
- **Balanced BM25** · 25.6%, 76.9%, 0.674, 237.3 tokens, 1.30 ms, 108.7 MiB, 63.5/33.8 ms.
- **Balanced semantic** · 35.1%, 100%, 0.849, 266.6 tokens, 6.27 ms, 217.4 MiB, 835.8/51.5 ms.
- **Balanced hybrid** · 27.5%, 84.6%, 0.709, 269.2 tokens, 5.84 ms, 219.8 MiB, 811.9/49.4 ms.
- **Thorough BM25** · 25.6%, 76.9%, 0.674, 237.3 tokens, 0.95 ms, 106.8 MiB, 56.8/27.2 ms.
- **Thorough semantic** · 35.1%, 100%, 0.849, 266.6 tokens, 6.11 ms, 220.9 MiB, 812.2/42.8 ms.
- **Thorough hybrid** · 27.5%, 84.6%, 0.709, 269.2 tokens, 7.11 ms, 223.3 MiB, 822.9/43.3 ms.

All Phase 4 variants recovered the late WH-709 evidence and warned about the conflicting label procedures. None selected the sensitive fixture. Balanced BM25 gained the long-section hit, lost a paraphrase hit, and still missed the third indirect dependency. Its recall stayed at 10 of 13 while exporting about 27 more tokens per query and using about 7 MiB more peak RAM. Semantic-only found all 13 passages, with a higher search cost. All rankers returned irrelevant passages for the out-of-domain query. The test corpus is too small to change the default or draw conclusions about coding accuracy. Conflict detection remains heuristic, and ordinary arguments or unresolved lifecycle relationships can be missed.

### Verification

All 33 tests passed on Windows with Node.js 26.13.1 and 22.20.0, including the previous 26 cases with updated expectations for the deliberate exclusion and embedding-window behavior changes. One Node 22 run overlapped a benchmark build and reported a failure. Four isolated reruns passed. Real CPU inference ran with network fetches blocked. The tests cover exact citations from long chunks, stale cache removal, direct and indirect links, source priority, spoofed authorization, traversal, junctions and hard links, and incremental export recovery. The Phase 2 keyword benchmark also completed. Linux and macOS remain unverified.

## Phase 5 · MCP integration

Added the official TypeScript MCP SDK and a local stdio server with seven tools. Each vault reuses its ranker and optional model session across requests. Keyword BM25 and balanced context remain the defaults. The process compares vault metadata before serving a request, verifies cited source hashes before returning content, and refreshes through the existing engine. The configured rules, conflicts and overflow remain intact.

### Compatibility and regression tests

The Codex CLI app-server build 0.171.0-alpha.13.2 discovered all seven tools and called `search_context` successfully against an isolated synthetic vault. The smoke used a temporary Codex config directory and an ephemeral app-server session. It made no model turn. Claude Code and Cursor setup examples follow their published stdio configuration. Their live clients were not exercised.

The original 33 Phase 4 cases and 9 MCP cases passed on Windows with Node.js 22.20.0 and 26.13.1. Tests include repeated and concurrent calls, cancellation, restarts, invalid inputs, stale edits with preserved mtime, root replacement, traversal, junctions, withheld rules, and newly sensitive content. The real CPU tests disable network fetches. The new CI workflow builds once per job and runs Windows, Linux and macOS matrices. The workflow has not run on GitHub Actions.

The intermittent Phase 4 failure did not reproduce in five trials that ran the Node 22 Phase 4 suite concurrently with an engine build. All build and test exits were successful. The earlier failure's cause remains unconfirmed. Verify against stable build artifacts before interpreting any recurrence.

### MCP benchmark

Measured over stdio on Windows x64, Ryzen 7 8700F, Node.js 26.13.1. The Phase 4 held-out vault has 19 notes and 9 queries. Both modes used a 280-token evidence target, one cold search and 45 timed warm calls. Each server used one index generation and one refresh.

- **Keyword** · 491 ms launch and handshake, 184 ms first search after handshake, and 5.55/6.89 ms warm p50/p95. Peak process RSS was 132.8 MiB. The mean response was 247.0 JSON payload tokens, including 206.4 evidence tokens and 40.6 additional response metadata tokens. The mean excerpt bodies used 94.1 tokens before framing. The SDK result envelope averaged 281.5 tokens.
- **Hybrid** · 491 ms launch and handshake, 922 ms first search including model load, and 10.39/11.61 ms warm p50/p95. Peak RSS was 279.0 MiB. The mean response was 306.8 JSON payload tokens, including 261.3 evidence tokens and 45.5 additional metadata tokens. The mean excerpt bodies used 133.1 tokens before framing. The SDK result envelope averaged 346.7 tokens.
- **Tool inventory** · 975 tokens for the serialized seven-tool definition array, measured once. Token measurements use the local o200k_base encoder. Client-side presentation or model encoding can differ.

At this budget, keyword recovered 10 of 13 labeled passages and hybrid recovered 11 of 13. The keyword no-evidence gate returned `no_relevant_context` for the one unrelated query and abstained on zero of eight queries with labeled evidence. Bypassing the gate left labeled hits unchanged. Hybrid still returned unrelated excerpts on the out-of-domain case. The results support keeping the conservative keyword gate. They leave broader abstention accuracy and coding outcomes unmeasured.

### Security and operational limits

All tools share the same configured root and exclusion policy. Direct note reads reject paths absent from the admitted snapshot, and current citations are checked again before transmission. The integration tests verified that excluded and sensitive bodies were withheld, including when requested as mandatory rules or reached via a link. Incremental receipts retain only queries and opaque per-process block IDs. Previously delivered context remains under the client's control. The server scans file metadata per request, so warm cost grows with vault size. Snapshot verification narrows filesystem races while still assuming the operator controls the roots, cache and config. Index, vault and schema errors return a bounded response, with diagnostics on stderr. Native inference has cooperative cancellation between batches.

## Phase 6 · Obsidian desktop

Added the native sidebar, theme-aware controls and persisted vault settings. Search, indexing, tokens, and optional BGE-small WebAssembly inference use the existing engine in a dedicated local worker. The sidebar shows exact excerpts and citations, reasons for selection, conflict and lifecycle warnings, and budget overflow. It also exposes guarded copy and Markdown export, index and cache controls, and a copyable settings file for the independent MCP service.

### Phase 6 verification

On Windows x64 with Node.js 26.13.1, all 42 existing regressions and 3 Obsidian worker tests passed with the verified model present. The worker tests block network access during inference and cover cache reuse and invalidation, scope and exclusions, required rules and conflict overflow, exact text, unsafe paths, and recovery from invalid UTF-8 or a missing model. The standalone semantic benchmark also completed with the verified model. Phase 6 leaves the existing ranking and selection rules intact.

The desktop smoke test used Obsidian 1.15.0, Electron 43.8.4 and an isolated 102-file synthetic vault. It verified installation, activation, narrow-sidebar layout, keyword, semantic and hybrid retrieval, opening a cited note, Markdown download, settings persistence across disable and re-enable, refresh after external edits, and automatic removal from the index after a note was marked sensitive in settings. The download omitted both excluded and sensitive source text. The smoke checks that the copy control is enabled after search. Clipboard contents are outside the automated assertions.

### Desktop measurements and release gates

On a Ryzen 7 8700F, one run with 100 admitted notes and a 600-token target exported 227 keyword tokens, 339 semantic tokens and 469 hybrid tokens from 3,359 eligible note-body tokens. These counts include export framing and describe the synthetic fixture.

Launch to vault layout took 1.30 s, followed by 1.12 s for first-time trust, activation, and sidebar opening. Keyword search took 412 ms cold and 84 ms warm. First semantic search built the vector index in 8.90 s including query and rendering. Warm hybrid search took 127 ms. The longest observed animation-frame gaps were 144 ms for cold keyword, 53 ms for warm keyword, 4 ms while building the semantic index, and 11 ms for warm hybrid. Renderer working-set samples were 200 MiB before search, 281 MiB after keyword search, and 503 MiB after semantic and hybrid search. Samples describe the entire Obsidian renderer, including the plugin worker, and are not peak or total application RAM.

Large vault latency remains unmeasured. Each search or export rereads eligible saved Markdown for freshness. Exact excerpts can include references already written in eligible sources. Earlier exports are under user control. The desktop test ran on Windows. macOS and Linux desktop checks and the Community Plugin review remain release gates. Before submission, prepare a public release with a tag matching the manifest, attach the three build artifacts, and verify ID availability and package and license notices against the directory checklist. [Obsidian release and submission steps](https://docs.obsidian.md/Plugins/Releasing/Submit%20your%20plugin)

## Phase 7 · Benchmarking and reliability

Prepared two coding tasks and six isolated A/B/C workspaces. The starter public tests pass. Both starters fail task acceptance and both reference implementations pass all 12 named checks. The six-session design remains unrun and needs separate approval. [Reproducible benchmark protocol](benchmarks/README.md)

The approved reduced pilot ran one settlement-replay task twice using Codex `gpt-6.2-sol` with Medium reasoning. Both isolated trials passed the public test and all six acceptance checks. Codex reported 116,418 total tokens for normal tools and 142,708 for MCP, an increase of 26,290 tokens or 22.58%. Session times were 38.94 and 50.65 seconds. The MCP server was configured for BM25 Balanced. The agent requested Thorough for its search. An offline replay produced the same four excerpts, exact text, citations and trust fields under Balanced and Thorough. The measured outcome describes the observed sessions. [Reduced pilot measurements and limitations](benchmarks/README.md#approved-two-session-pilot)

The local benchmark ran keyword, semantic and hybrid retrieval against synthetic vaults with 100, 1,000, 5,000 and 10,000 notes. At 10,000 notes, the default cap omitted 5,002 sections and semantic-only missed an exact-match note without a vector. Default hybrid recovered it. A 1,000-section cap reduced cold embedding indexing from 36.3 to 7.4 seconds, left peak RSS near 451 MiB, and reduced hybrid recall from six of six gold notes to four. Keyword missed a paraphrase and did not return excerpts for the unrelated query. Both embedding modes returned unrelated excerpts. The separate MCP benchmark measured the real stdio envelope and repeated the keyword abstention check on the Phase 4 fixture. These local runs establish retrieval and resource limits under the provided fixtures. [Scale and MCP measurements](benchmarks/README.md#recorded-offline-results)

On Windows, all 45 regressions passed on Node 26.13.1 with the verified model and no skips. All 45 also passed in three Node 22.20.0 runs with test concurrency set to eight. Three more Node 22 runs of the six Phase 4 reliability cases overlapped the engine compiler and passed. The earlier intermittent failure did not recur, and its cause remains unconfirmed. Keep the primary verification runs on stable build output.

The Windows Obsidian 1.15.0 smoke test matched the downloaded Markdown to the complete worker-rendered export, verified original CRLF in the excerpt, and found neither exclusion sentinel. The new native clipboard check stopped before writing because the existing clipboard held rich content. Rerun with an empty or plain-text clipboard to compare the actual copied text with the download. No existing project, vault or client configuration was changed.

### Pilot overhead investigation

The MCP search already delivered all three relevant notes. One empty rules request and three whole-note requests duplicated the work. The shell trace showed extra directory and integrity checks, while both sessions hit the same Windows test-launch friction. The live Thorough argument overrode both Balanced and the default token target. An exact-query replay at the live 2,048 target and configured Balanced at 600 matched the original evidence.

Preserved the pre-investigation implementation in local Git checkpoint `09a3878`. Added an optional three-tool MCP task profile that keeps configured retrieval settings and teaches a one-search workflow. In an offline scripted replay, inventory dropped from 975 to 464 local tokens and serialized results from 694 to 373, with the same cited excerpts. All 46 regression tests passed. No additional agent sessions ran. [Trace analysis, replay and next pilot budget](benchmarks/README.md#investigation-of-the-two-session-pilot)

The task profile now labels note coverage and supports opt-in incremental updates with explicit retained block IDs. It sends full evidence when retention is uncertain, verifies retained citations before reuse on expansion, and includes authorized rules in the first search. All 47 tests passed and the original pilot replay matched the same four excerpts. [Coverage and receipt replay](benchmarks/README.md#coverage-and-receipt-replay)

### Phase 7 closeout

The settlement pilot increased cumulative usage by 22.58% and uncached input by 17.82%. Driftwake with the compact task profile reduced cumulative usage by 19.81%, with a 0.35% drop in uncached input. Driftwake finished 35.15 seconds faster. Both Driftwake implementations passed the offline checks and missed occupancy rejection and an explicit defeat guard. Neither was verified in Roblox Studio. These are two different tasks with one matched pair each, a different MCP workflow in each, and a live retrieval override in each.

The local Driftwake replay confirmed that the 2,400 default could be raised because the configured maximum was 4,800. Equal defaults and maxima already provide an opt-in per-call ceiling for optional search evidence. No new configuration is needed. [Full results and budget replay](benchmarks/README.md#phase-7-closeout)

## Phase 8 · 0.1.0 release preparation

A detached checkout on Windows x64 passed a clean locked install, complete build and 47 regressions with verified model assets. The Windows Obsidian desktop smoke installed the built plugin in a temporary vault and checked keyword and semantic search, settings persistence, citation navigation and export parity. Native clipboard contents remain unverified. Codex discovered and called both MCP profiles from separate temporary profiles without a model turn. Claude Code registered and read the example in a synthetic project; its interactive trust prompt and a live Cursor connection were outside verification. Linux and macOS remain unverified. The hosted matrix is configured and awaits a public repository.

The security review checked read-only tool registration, canonical roots, link and traversal rejection, sensitivity before evidence delivery, cache replacement and restart behavior. New POSIX cache directories and files use restrictive modes, and Windows inherits the operator's directory access controls. Prior exports and filesystem races remain documented limitations. The npm audit reported zero known advisories. Lockfile license metadata and the bundled notices were reviewed. Platform-native libraries are installed from npm, while the plugin bundle carries its own license and bundled dependency notices.

The release review found an author email in the private Git history. Public release instructions use a fresh import of the reviewed source archive and preserve existing local checkpoints. The `contextforge` ID was absent from the Obsidian registry when checked. Community eligibility still requires review against the public repository and actual release attachments. [Release checklist](RELEASE-CHECKLIST.md)

## Obsidian Community review patch for 0.1.1

The 0.1.0 report listed 840 source findings. Of these, 205 were in the CLI, 377 in MCP, 252 in the Obsidian workspace and six in the engine. The five unsafe-value rules accounted for 827 findings. With the official `eslint-plugin-obsidianmd` 0.6.0 recommended preset applied to all packages, a clean 0.1.0 checkout after dependency installation produced 503 findings before compiling the engine. The built 0.1.0 workspace produced 29 findings. These local runs reproduce the type-resolution failure without assuming the hosted scanner runs the same version or installs the same dependency tree.

The published engine entry point previously required generated declarations for TypeScript consumers. The CLI, MCP and plugin TypeScript projects now fall back to engine source before a build. The plugin also uses bundler module resolution, matching how its bundle resolves the tokenizer package’s extensionless declaration imports. Genuine findings included untyped worker bootstrap calls, a broad JSON parse boundary, rejection with a non-Error value, an unnecessary cast and regex escape, and an imperative settings tab. The plugin now loads a typed bundled worker, uses declarative settings, and installs pinned model files through Obsidian’s `requestUrl`. The engine still applies checksums and atomic writes. No source rule was suppressed.

Review lint locally with `npm ci --ignore-scripts`, `npm run typecheck` and `npm run lint`. Scoped lint reports one warning and zero errors. The warning is for intentionally excluding the previous default `.obsidian` directory as well as `Vault.configDir`, so switching to a custom config directory cannot expose old settings. Applying the full Obsidian preset across all workspaces before a build leaves that warning plus two standalone findings. Node uses streaming `fetch` to provision the CLI model, and MCP redirects the Node global console to stderr to keep stdout reserved for JSON-RPC. The hosted scanner should be checked again after the patch becomes available.

A clean Windows install and build on Node 22.20.0 passed all 48 tests, including the 47 existing tests and a new test that rejects oversized or checksum-invalid downloads. The Windows Obsidian desktop smoke tests covered install, retrieval, exclusions, cache invalidation, settings persistence, unload and re-enable, exact clipboard and export parity, and a fresh model download with `requestUrl`. The plugin installer buffers each HTTP response in memory before validating it and writing it atomically. The standalone downloader remains streaming. Linux and macOS verification is pending the patch’s CI run.

## Obsidian release preparation for 0.1.2

The published 0.1.1 bundle was 7,827,956 bytes (SHA-256 `c5a358293c6b94470404345a227bb6af33cc0fb48e7dd872b575681ed92e8c65`). A clean LF checkout produced 7,821,545 bytes (SHA-256 `45b635823a7953a51f30f1ac231e76a02fe5d9b6dfaa85b20ece7e59f220304b`). All 6,411 extra bytes were carriage returns in the appended third-party license notices. The produced JavaScript and normalized notices matched. Obsidian's hosted rebuild bytes were unavailable for direct comparison.

Two independent locked installs on Windows with Node 22.20.0, using LF and deliberately converted CRLF source trees, produced an identical 4,878,729-byte `main.js` (SHA-256 `d8b9931273a6076d710f70d668e852ee13980895d31fe6c4c692821485fae7be`). The largest worker inputs were ONNX Runtime WASM at 2,987,856 bytes and tokenizer ranks at 1,024,762 bytes. The compression is lossless and uses the existing runtime and ordered ranks. Build compression is slower, and first semantic use decodes a text payload before decompression. The plugin keeps the runtime embedded so offline installation from the three Obsidian assets continues to work.

The scoped Obsidian lint run leaves one warning for the legacy default config exclusion. A repository-wide Obsidian scan can also flag the standalone downloader's streaming `fetch` and MCP's stderr routing through the Node global console. Those paths have a legitimate standalone purpose. The desktop plugin uses `requestUrl` for explicitly requested model downloads. The source archive remains the CLI and MCP distribution.

The Windows Node 22.20.0 suite passed all 50 tests, including the new redirected-storage and WASM payload cases. The first hosted matrix passed the six test jobs but stopped at the reproducibility gate. The Linux JavaScript body matched Windows and macOS byte-for-byte, but 33,710 bytes of dependency notices were missing because the bundler requested uppercase license filenames on a case-sensitive filesystem. The build now recognizes the actual license filenames case-insensitively and includes them in deterministic order.

Published 0.1.2 from public commit `de032ff03c30461cfb16949fabdb915848bfd84c`. Before publication, the first tagged build stopped because npm made the CLI and MCP launchers executable on Linux, which differed from the modes tracked in Git. Both launchers now have executable modes in Git. The release branch, main, and corrected tag passed all six cross-platform jobs and the byte-for-byte plugin comparison. [Branch CI](https://github.com/qlearzyy/ContextForge/actions/runs/47527162787) · [Main CI](https://github.com/qlearzyy/ContextForge/actions/runs/47527416435) · [Tag CI](https://github.com/qlearzyy/ContextForge/actions/runs/47527636447)

All seven public downloads matched the tagged workflow's artifacts and passed cryptographic attestation verification. Each attestation was available through the public API without authentication. The downloaded plugin passed the isolated Windows Obsidian smoke with a verified local model. The downloaded source built the same plugin bytes on Node 22.20.0 and passed the CLI and MCP smoke tests. The 0.1.0 and 0.1.1 release metadata, tags, and asset digests matched their preflight snapshots. Obsidian's hosted re-review is pending. [Release](https://github.com/qlearzyy/ContextForge/releases/tag/0.1.2) · [Tagged release workflow](https://github.com/qlearzyy/ContextForge/actions/runs/47527636434)

## 0.1.3 Token Saver rebrand

The public Community listing now reports that 0.1.2 reproduced byte for byte and verified release attestations. Token Saver updates that listing through the manifest display name and keeps the existing plugin ID, storage paths, cache formats, and MCP identity. The renamed launchers are available alongside the original commands. The plugin constrains model and index files to its own storage subtree while retaining redirect checks. See the [release checklist](RELEASE-CHECKLIST.md) for registry lookups and the public review findings, and the [migration guide](MIGRATION.md) for repository and attestation steps after approval.

All 50 tests passed on Windows with Node 22.20.0 and 26.13.1 and the verified local model. Isolated Obsidian desktop smokes passed in keyword-only and offline semantic/hybrid configurations, including the legacy command and saved settings, explicit clipboard writes, and Markdown export. A 0.1.2 CLI index, vector cache and export receipt were reused by 0.1.3. The same MCP configuration worked with both new and legacy launchers. Type checking passed, and scoped lint retained the warning for excluding the retired default configuration directory.

Two clean Windows builds produced identical plugin asset hashes. The three plugin files total 4,882,016 bytes. All three public releases and their 21 asset records matched the preflight snapshot, and all seven 0.1.2 attestations verified using the public bundles.

### Publication checkpoint · 5 December 2026

After approval, the reviewed branch, public `main`, and tag `0.1.3` reached `6fa30cc6ad33d4a94572be450d926d6664ae1026`. Its source tree matches private checkpoint `bd97c93`. The branch, main and tag matrices passed all six jobs and the cross-platform reproducibility check. The tag workflow packaged and attested seven files. On recovery, the owner API showed no 0.1.3 release or draft. Repository ID `1483965120` still belonged to `qlearzyy/ContextForge`. [Branch CI](https://github.com/qlearzyy/ContextForge/actions/runs/47547355447) · [Main CI](https://github.com/qlearzyy/ContextForge/actions/runs/47547625945) · [Tag CI](https://github.com/qlearzyy/ContextForge/actions/runs/47547890728) · [Release workflow](https://github.com/qlearzyy/ContextForge/actions/runs/47547890998)

Published **Token Saver 0.1.3** on 5 December 2026 at 19:01 CET (release ID `470544171`). All seven public downloads matched the tagged workflow, their checksums and the GitHub asset digests. The seven 0.1.3 attestations and seven archived 0.1.2 attestations verified against the original signer, exact source commits and repository ID `1483965120`. The three plugin files total 4,882,016 bytes. Releases 0.1.0–0.1.2 retained their tags, release metadata and 21 asset records. An isolated Windows Obsidian vault upgraded from downloaded 0.1.2 to 0.1.3 in the same `contextforge` directory and retained settings. [GitHub release](https://github.com/qlearzyy/ContextForge/releases/tag/0.1.3)

The public plugin ZIP matched the individual Obsidian files. The downloaded plugin passed the isolated Windows keyword, semantic and hybrid smoke with a pinned local model. The downloaded source ZIP rebuilt all three plugin files byte for byte with Node 22.20.0. The CLI search and MCP stdio smoke passed.

### Repository rename preflight

The authenticated owner lookup found `qlearzyy/token-saver` available and confirmed `qlearzyy/ContextForge` as repository `1483965120`. All four release pages worked. The audit found two active workflows and no GitHub Pages site, webhooks, deploy keys, Actions variables or secrets, or workflows referencing the old slug. A same-owner rename showed that GitHub redirects the old release page while the old raw manifest URL returns 404. The Obsidian registry still lists `contextforge` as ContextForge 0.1.2 and links to the old slug. Keep the current name until the directory confirms how the existing entry and update path will follow the rename. The dashboard requires owner sign-in to request a release refresh and see the review. [Obsidian listing](https://community.obsidian.md/plugins/contextforge) · [GitHub rename behavior](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository)

After the owner signed in, **Check for new releases** detected 0.1.3 and queued review for `6fa30cc` on the existing `contextforge` entry. The dashboard updated the display name to Token Saver and still showed 0.1.2 as current while the scan was pending. The linked repository remained `qlearzyy/ContextForge`. The dashboard provides an administrator support form under **Get help → Ownership, repository, or something else**.

## MCP Connections development

The local `codex/token-saver-mcp-connections` branch adds a guided Obsidian setup for Codex, Claude Code, Claude Desktop and Cursor. It previews and approves a per-vault registration, backs up existing settings, and provides connect, repair, disconnect and local handshake actions. The separate companion installer builds from the locked source. The plugin delegates configuration to the installed companion, and clients launch the standalone server with Obsidian closed. The existing manual configuration and legacy launchers remain supported. [Implementation notes](ARCHITECTURE.md#mcp-connections-from-obsidian)

On Windows, all 54 tests passed on Node 22.20.0 with the verified CPU model and optional native Codex and Claude Code CLI checks. Claude Desktop and Cursor were exercised with isolated settings files and real stdio sessions. The Obsidian desktop smoke checked cancel, approval, connect, handshake and disconnect against an isolated Cursor profile. The installed companion also completed keyword and semantic checks independently of Obsidian. The Node 22 and 26 Windows plugin builds had the same JavaScript digest and the three plugin assets total 4,891,395 bytes. Type checking and lint passed with the existing legacy configuration-directory warning. Native macOS and Linux verification remains pending. No personal client settings were changed.

## Token Saver 0.1.4 release

The approved 0.1.4 candidate is public commit `e42448db447f317e10c30b66709c7098f8127ab4`. It includes MCP Connections, credits qlearzyy, retains the original contributor notice and the MIT permission terms, and adds AUTHORS.md and LICENSE to the plugin ZIP. The official repository remains `qlearzyy/ContextForge` and the plugin ID remains `contextforge`. The GitHub CI run is the release gate. [CI run](https://github.com/qlearzyy/ContextForge/actions/runs/47556622565)

Published 0.1.4 on 5 December 2026 at 20:45 CET (release ID `470608567`). Main and tag CI passed the Windows, Linux and macOS matrix and the cross-platform reproducibility check. All seven public downloads matched the tagged workflow and verified against their SHA-256 digests and attestations. Both ZIPs and the compiled assets retained attribution and license notices. `main.js` is 4,888,606 bytes. The four previous releases, their tags, and all 28 prior asset records matched the preflight snapshot. [Release](https://github.com/qlearzyy/ContextForge/releases/tag/0.1.4) · [Tag CI](https://github.com/qlearzyy/ContextForge/actions/runs/47556910938) · [Release workflow](https://github.com/qlearzyy/ContextForge/actions/runs/47556910963)

## Sidebar MCP Connections

The Token Saver sidebar now opens a collapsed connection panel with client status and actions. It shares the settings controller, approval previews and existing registrations. The manual settings export remains available. The installation guide links directly to the matching source ZIP and shows the current platform’s installer. The updated companion detects installed Windows app packages, macOS app bundles and Linux desktop entries.

The isolated Windows Obsidian smoke passed the narrow-sidebar layout and cancel, connect, test, repair and disconnect flow. Both targeted client configuration tests passed. A read-only Windows probe detected the installed Codex and Claude Desktop packages with an empty PATH. Native macOS and Linux app detection remains unverified. These changes are local.
