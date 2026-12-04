# ContextForge benchmarks

The Phase 7 work has two tracks. The offline checks exercise the retriever and export paths, while the coding-agent pilot measures total usage and task outcomes. Vault or tool payload token counts use the local `o200k_base` tokenizer. Model usage comes from the coding client or provider.

## Offline scale and reliability

Build the workspaces and run the local scale harness against a previously verified model. Omit the model argument for keyword only. The optional `--size` argument accepts one of the four fixture sizes. Run on an otherwise idle machine.

```sh
npm run build
node benchmarks/scale.mjs --model-dir .contextforge/model
node benchmarks/scale.mjs --size 10000 --max-sections 1000 --model-dir .contextforge/model
npm run benchmark:mcp -- --model-dir .contextforge/model
```

Each scale fixture has 100, 1,000, 5,000, or 10,000 notes. The same six hand-labeled notes and five queries appear at each size. Generated distractors are operational handbooks with overlapping vocabulary and unique source IDs. Cases cover linked evidence, a paraphrase, contradictory live and historical runbooks, evidence late in discovery order, and an unrelated query.

Each fixture gets a fresh keyword process and, when provisioned, a separate process with pinned CPU BGE-small, two threads, the engine's default vector caps and network fetch disabled. Semantic and hybrid use the same warm vector index in that process. The 500-token target and corpus are identical. Report first and repeat Markdown scans, ranker build, cold and cached embedding index time, process CPU time, peak RSS and staged process allocations. Query timing includes retrieval and selection on a built engine, excludes MCP transport, and uses 15 timed samples per variant after one warm-up pass. Precision and recall are micro-averaged over unique selected notes, so unrelated results lower precision and an entirely empty response has no precision value. The separate MCP harness includes real stdio framing, definitions, warm overhead, and the keyword no-context gate.

### Recorded offline results

Windows x64, Ryzen 7 8700F, Node.js 26.13.1. Each line gives cold/warm keyword Markdown scan, keyword/semantic/hybrid warm p95 query latency, cold/cached embedding index time, and peak RSS for the keyword process and the shared semantic/hybrid process.

- **100 notes** · 199/138 ms scan, 5.2/13.8/9.2 ms p95, 1,215/5 ms embeddings, 123/232 MiB peak RSS.
- **1,000 notes** · 1,507/1,299 ms scan, 44.7/48.5/52.2 ms p95, 7,291/23 ms embeddings, 169/277 MiB peak RSS.
- **5,000 notes** · 7,198/5,917 ms scan, 222.8/229.3/229.2 ms p95, 34,959/86 ms embeddings, 253/419 MiB peak RSS.
- **10,000 notes** · 12,775/11,160 ms scan, 428.4/239.1/465.3 ms p95, 36,284/86 ms embeddings, 340/451 MiB peak RSS.

Keyword recovered five of six gold notes at all sizes with 19% micro-precision. It missed the paraphrased retry guidance and returned zero notes for the unrelated query. Semantic recovered six at 100 and 1,000 notes and five at 5,000 and 10,000. The cap applies to sections, and the fixture has two extra preamble sections. The late exact-match note had no vector at either larger size and was the missing gold note. Semantic returned eight or nine unrelated notes. Hybrid recovered five gold notes at 100 and 1,000 and six at 5,000 and 10,000, and also returned eight or nine unrelated notes. Its default-cap precision ranged from 12% to 15%. The detected conflict emitted both cited sources in all default-cap runs.

At 10,000 notes the default embedding run used 105.5 process CPU seconds over the whole run, with 7.32 MiB of Float32 vectors and peak RSS of 451 MiB. The RSS was 185 MiB after Markdown and BM25, 352 MiB after building vectors, and 296 MiB after model disposal. The keyword process used 25.1 CPU seconds and peaked at 340 MiB. A separate 1,000-section-cap run used 44.0 CPU seconds and cut cold embedding indexing from 36.3 to 7.4 seconds. Both runs still peaked near 451 MiB. Peak combines heap, native buffers, and model allocations across stages, so a vector cap alone is a poor proxy for process memory. With the lower cap, hybrid recall fell from 6/6 to 4/6, missing the paraphrase and the late exact match. Keyword still ranked that exact match first. The hybrid result spent the budget on other fused candidates even when the exact match remained in the keyword index.

On the existing 19-note MCP fixture, 45 warm calls per mode measured 7.29 ms keyword and 14.04 ms hybrid p95. Keyword/hybrid averaged 247.5/307.3 local tokens for the JSON payload and 281.9/347.2 for the SDK result envelope. Packed evidence accounted for 206.7/261.3, leaving 40.8/46.0 local payload tokens of other metadata. The seven-tool inventory measured 975 tokens once. The unrelated query returned zero excerpts with the keyword gate and four with it bypassed. Hybrid returned two. The keyword gate abstained on zero of eight queries with gold evidence. Retrieval recovered 10/13 keyword and 11/13 hybrid gold passages. These are local payload measurements and corpus results.

Keep keyword as the default. Use explicit identifiers or cited-note access when a semantic result seems unrelated, and inspect section coverage before lowering the cap. A future retrieval change should be justified by independent queries, including strong keyword hits that may lose their place in hybrid. This phase leaves production retrieval intact.

The desktop export harness can verify actual system clipboard text against the downloaded Markdown. Use a temporary profile with Obsidian closed. The opt-in clipboard test accepts an empty or plain-text clipboard, restores its previous contents if they have not been replaced by another app, and does not include them in logs. Avoid clipboard activity while it runs.

```powershell
node packages/obsidian/test/desktop.mjs --exe "C:/Program Files/Obsidian/Obsidian.exe" --clipboard
```

## Coding-agent pilot

**Approval gate.** The preparation script makes no model calls. Allow at most six fresh sessions after explicit approval, one for each of two tasks in each of three conditions. Use one immutable model version or deployment revision across all sessions with medium reasoning effort. Cap each run at six minutes and record timeouts as outcomes. No automatic retries, continuation turns, agent delegation, or model changes.

- **A · Normal tools.** Give the agent the task and the project copy. It discovers notes through its usual local filesystem and search tools.
- **B · Full Markdown.** Add every fixture note and its path to the first prompt. Keep the same code, notes on disk, and normal tools available.
- **C · ContextForge MCP.** Give the agent the same task and project with the local ContextForge MCP server available. Ask it to use MCP first and keep ordinary filesystem tools available for recovery. Record filesystem fallback separately.

The pilot pairs a settlement replay bug with a retry-planner feature. Both require understanding an existing module and documenting a conflict. The feature also requires requirements from multiple sources. The orders are A/B/C for the bug and B/C/A for the feature. Six runs explore feasibility and instrumentation, with one result per task and condition.

```sh
node benchmarks/pilot.mjs --self-check
node benchmarks/pilot.mjs --prepare
```

Preparation writes six isolated workspaces and a separate `host-only` directory under the printed path. Its plan prints a hash of the shared starting state per task and a local estimate for each user prompt. Set `--model <immutable-model-version>` and `--effort medium` to record the approved configuration. Give the agent only its workspace, prompt and the scoped MCP server in C. Keep `host-only`, the adjudication data, and other workspaces outside the agent's readable filesystem. The MCP process needs its own read access to the pinned binary and config. Expose only its stdio interface to C. Use one client build, identical sandbox and test image, identical normal tools, no other plugins or project memory, and a clean client profile and cache per session. A shared provider prompt cache may persist across sessions. Record any reported cache hits and keep the frozen order.

For each trial, collect the native per-turn final usage event and preserve it with the version and outcome. Record input, cached input, output, reasoning, and total separately when observable. A cached-input figure is usually part of input, and reasoning may be part of output. Preserve the client schema and avoid double counting or summing repeated cumulative events. Use null for unavailable counters. Report cached and uncached input when both are available. Measure wall time from submission to final response or cancellation.

Capture context-bearing native tool output and MCP calls with durations, tool names, response payloads, and tool inventory. Count exact payload text and serialized response with the local tokenizer for diagnostic overhead. Treat only provider-reported counters as actual AI usage. Sample CPU time and RSS of the isolated process tree for each session with one consistent sampler and cadence. Separate the MCP worker from the local client totals where observable. Provider host CPU and RAM are outside this measurement.

Grade every final workspace once, including timed-out workspaces. Run the pre-existing public test with `node --test smoke.test.mjs`, then run the separately held `grade.test.mjs` with `CONTEXTFORGE_PILOT_WORKSPACE` pointing to the finished workspace. Log passed and failed named requirements and check whether any documentation fixtures changed. Grade the policy explanation and document conflict independently of which condition produced the answer.

For context quality, review disclosures into the model, including B's prompt and C's filesystem fallback. Use the same gold note list for all conditions. A note counts as retrieved when the trace shows text from the note. A filename mention or directory listing alone gives no credit. Use each distinct disclosed note once. Precision is gold notes disclosed divided by all notes disclosed, and recall is gold notes disclosed divided by all gold notes. Inspect the trace separately for disclosure of each actual requirement and conflict, since a partial excerpt can inherit note-level credit without carrying the key sentence. A missing or truncated trace yields unknown evidence counts.

Report the paired A-to-C and B-to-C differences in total observed tokens and checks passed per task, along with missed requirements and time. Retain all six outcomes. A criterion for advancing to a larger held-out trial is no new C requirement failure on a task completed by A, and lower C total token usage in at least one matched pair. This is a feasibility criterion. The pilot cannot establish non-inferiority or general savings. Use a separately approved, larger and more diverse trial to estimate those effects.

### Expected AI usage

Dry-run local counts are 99–108 tokens for A/C user prompts and 1,901–1,995 tokens for B user prompts. These exclude agent instructions, tool descriptors, turn history, reasoning, and tool results. The planning envelope is **144k–270k input plus 12k–30k output**, or **156k–300k total** for six sessions. It assumes roughly 24k–45k input and 2k–5k output per session, including reasoning where the client includes it in output. The envelope is an estimate, and the wall-time limit does not enforce a token ceiling. Report the exact approved immutable model version, authentication and usage constraints before running any session.

## Approved two-session pilot

The reduced trial used only the settlement replay bug. A used normal filesystem and search tools. B had ContextForge MCP available with keyword retrieval, a Balanced default, and a 600-token target. Each had a fresh ephemeral Codex thread, an identical prompt and starting files, and the same Windows MXC filesystem and network permissions. A sandbox probe confirmed neither thread could read or write a host-only test file. The authenticated Codex catalog confirmed `gpt-6.2-sol` with Medium reasoning, and both threads used that ID on Codex CLI 0.173.0-alpha.4.1. The catalog exposed the model ID without a dated snapshot. The client provides no enforceable cumulative token cap for an agent session. Both sessions completed under the six-minute deadline with zero session retries and no transport retry reported.

- **A · Normal tools** · 116,418 total tokens, 115,185 input, 102,528 cached input, 1,233 output, 92 reasoning output, and 38.94 seconds.
- **B · ContextForge MCP** · 142,708 total tokens, 140,865 input, 125,952 cached input, 1,843 output, 109 reasoning output, and 50.65 seconds.
- **Difference** · B used **26,290 more total tokens**. Savings calculated as `(A - B) / A` were **−22.58%**. B used 14,913 uncached input tokens compared with 12,657 for A. Counts are the final cumulative usage reported by Codex. Cached input is a subset of input, and reasoning output is a subset of output.
- **Correctness** · Both passed the public smoke test and all six acceptance checks, with zero missed requirements and no source-note edits. Both consulted the applicable contract, ordering rules and archived runbook, and cited them in their reports.
- **Tools** · A issued eight shell calls and one file-change action. B issued ten shell calls, one file-change action, and five MCP calls. The MCP calls were one search, one project-rules call and three full-note reads. Codex reported 497 ms in summed MCP call durations. The local tokenizer counted 47 argument tokens, 748 serialized MCP result tokens including 594 response text tokens, and 923 tokens for the seven definitions returned to the client inventory. These counts describe the recorded tool payloads and do not isolate their cost in the provider's cumulative usage.

The live B search explicitly selected Thorough even though the server's default was Balanced. Both presets returned the same four excerpts in an offline replay of that exact query with the original 600-token target against an identical corpus. Comparing with the original trace after removing opaque per-process block IDs also matched the bodies, line ranges and trust labels. The actual usage still comes from a session that overrode the requested preset. The preparation prompt now explicitly asks for Balanced and the harness reports per-call overrides. No replacement model session was run.

Both agents encountered shell or test-entry resolution friction inside Windows MXC and used follow-up commands. The recorded token and time totals include those calls. B chose to reread notes already surfaced by search. This one fixture was small enough for A to read the three relevant documents in one shell call. It supports measuring repeated evidence and workflow overhead in any later trial. It provides no general estimate of savings or coding performance.

The native usage events, tool trace, resulting code, reports and TAP logs are kept in the operator's private benchmark directory. Run `node benchmarks/pilot-codex.mjs --codex <absolute-codex-exe> --windows-sandbox mxc --strict-reads` for preflight only. The `--run` switch submits model turns and requires explicit approval for any new trial.

## Investigation of the two-session pilot

### Tool sequence and use of evidence

The counts of 8 and 15 exclude the one file-change action in each condition. All orders below follow completed events. Calls issued in parallel may complete in a different order than they were issued.

- **A · Shell before edit** · list workspace files, read the three ledger notes together, read the module and public test with a Git status check that failed because the fixture had no Git metadata.
- **A · After edit** · run Node tests, read back the report and code, try an inline scenario, run the public tests with symlink-preserving flags, and rerun the inline scenario with those flags. The first test launch and first inline launch hit Windows sandbox path errors. The last two checks passed.
- **B · MCP before edit** · search for settlement replay evidence, request authorized rules, then read the complete contract, ordering note and archived runbook through three calls to `get_note`. The rules call returned an empty list. The original search already included the full text of every note later requested. The archived runbook was split across two excerpts that reconstruct the same source when ordered by line.
- **B · Shell before edit** · list workspace files, run a separate failing Git status check, list the directory again, read the module and public test, then hash the three ledger files and public test.
- **B · After edit** · run Node tests, try an inline scenario, read back the report and repeat the hashes, then run the public and inline tests with symlink-preserving flags. As in A, the first test and inline launches hit path errors. The two check runs with flags passed.

B's extra shell work was a second listing and two integrity checks. A bundled Git status with its source read and B called it separately. A used one shell call to gather the ledger notes, while B gathered note bodies entirely through MCP and used the cited policy in its patch and report. B's filesystem listings and hashes did access note names or bytes, with no ledger body shown in shell output. The redundant body reads were through MCP. No call to `expand_context` was observed.

### Usage, context growth and preset

The final totals came from seven model usage updates in A and eight in B. Input in the first update was 14,766 and 14,808. Input in the last was 18,121 and 20,601. B's eighth update alone accounted for 20,601 of B's 25,680 additional cumulative input tokens. Across the first seven updates, B used 5,079 more input tokens. These are counts of the cumulative request stream, where earlier conversation can appear in more than one inference request. The traces establish the growth and additional update, but do not attribute particular provider tokens to each tool.

Of the 25,680 additional input tokens in B, 23,424 were cached input and 2,256 were uncached. Output increased by 610, of which 17 were reasoning tokens. On the observed B trace, the local tool inventory was 923 tokens. Arguments accounted for 47 and results for 748, including 594 response text tokens and 154 tokens of serialization difference. These local counts show that the extra 26,290 provider-reported tokens are much larger than the one-copy MCP payload. Cache hits remain part of the total token comparison.

The live search explicitly sent `context: "thorough"` and omitted `tokenBudget`. The full profile intentionally exposes preset overrides. Its planner treated the explicit preset as a request to use its preset budget subject to the vault maximum, so the effective target was **2,048**, rather than the configured **600** for a default search. The call returned **302 evidence tokens**. The trace shows the selected argument, outside the agent's private reasoning. An offline replay matching the live arguments and another using the configured Balanced default at 600 returned the same four excerpt bodies, citation ranges and trust labels. The override did not add evidence for this query.

### Changes and local verification

Added the opt-in task profile. It exposes three tools, includes authorized rules in the main search, advises reusing cited text, and keeps direct note access and explicit expansion available. Mode and preset come from the operator configuration in this profile. The default full profile and its options remain available. Production ranking, excerpt text and response schema stay the same. Reducing response framing or changing expansion heuristics would not address the observed repeated full-note requests, so neither was changed.

On the offline replay, the checkpoint's five-call workflow and the task profile's one-call workflow returned the same initial cited evidence. The SDK inventory went from **975 to 464 local tokens**. Serialized result envelopes across the scripted workflow went from **694 to 373 local tokens**, and argument payloads from **47 to 15**. The server instruction field was 35 tokens in both. Opaque IDs can slightly change token counts across runs. These are controlled local payload measurements. They do not predict the number of calls or total tokens an agent will use. On the held-out stdio corpus under the full profile, keyword and hybrid recovered **10/13 and 11/13** gold passages, matching the prior benchmark. All 46 regressions passed, including the new task-profile test.

```sh
node benchmarks/pilot-replay.mjs --trace <local-trace-directory>
node packages/mcp/bench/stdio.mjs --model-dir .contextforge/model
```

By default the replay uses the current full profile as the control. To reproduce the checkpoint comparison, build the local checkpoint `09a3878` separately and pass its built MCP launcher with `--baseline`. The ignored raw traces from the approved run are required. No replay invokes an AI agent.

### Next pilot estimate

If approved separately, use two fresh sessions on the same task and model settings, normal filesystem tools versus the task profile, with one turn and at most six minutes per session. Give both arms the same ordinary workspace and test guidance so sandbox path workarounds and checksums do not dominate: the fixture has no Git metadata, the harness checks note integrity, and the known working public-test command uses the two symlink-preserving flags and `--test-isolation=none`. Evidence retrieval remains the only condition-specific behavior. Record tool invocations, exact preset and budget, test results, and provider usage. Compare total and uncached input separately.

Budget about **180k–340k total AI tokens** for two sessions. This planning range uses six to eight model updates per arm at roughly 15k–21k input tokens per update with output included in the rounded range. The observed pair used **259,126** total tokens. The estimate has no enforceable cumulative token ceiling and the range does not imply savings from the new workflow.

### Coverage and receipt replay

The updated `pilot-replay.mjs` reruns the five original MCP calls against the local checkpoint and compares them with one task-profile search. It verifies the same four excerpts and citations, marks all three notes complete, and checks that a follow-up with the four retained IDs returns no repeated note text. Repeating the query without retained IDs recovers all excerpts. This replay never starts a coding agent.

- **Initial workflow.** The checkpoint advertised seven definitions at 975 local tokens, compared with three at 552 for the task profile. The original five-call sequence used 698 serialized response tokens, compared with 399 for a single task-profile search. Combined one-copy definitions, instructions, arguments and envelopes were 1,755 and 1,013 local tokens, about 42% less in the scripted task workflow.
- **Unchanged follow-up.** With all four IDs confirmed retained, the delta used 117 local response tokens. Full recovery used 398. Including arguments, the delta used 185 local tokens versus 427 for recovery, about 57% less. Opaque block and receipt IDs can slightly change token counts across runs.

Coverage and the optional delta parameters increase the first-call payload versus the earlier task profile. They give the caller a concrete reason to skip repeated full-note calls and a way to ask for just changes when it can confirm retained text. The full profile remains the compatibility default. The task profile is the recommended starting configuration for coding agents focused on project evidence, with the full profile available for index administration and broader tool control. This recommendation is based on the smaller local inventory and unchanged evidence in the replay. Agent behavior and end-to-end AI token savings remain unmeasured.

## Phase 7 closeout

Both paired experiments used GPT-6.2 Sol with Medium reasoning. A used normal filesystem tools and B used MCP. Numbers are Codex-reported session totals. Cached input is part of input, and reasoning is part of output. Changes are B relative to A.

- **Settlement pilot, full MCP profile.** Cumulative tokens rose from 116,418 to 142,708 (+22.58%). Cached input rose from 102,528 to 125,952 (+22.85%) and uncached input from 12,657 to 14,913 (+17.82%). Output rose from 1,233 to 1,843, with reasoning rising from 92 to 109. Time rose from 38.94 to 50.65 seconds (+30.07%). Both passed all seven checks. B requested Thorough and fetched three notes already delivered in full.
- **Driftwake benchmark, compact task profile.** With 47 project notes and 11 starting Luau files, cumulative tokens fell from 564,403 to 452,577 (−19.81%). Cached input fell from 520,576 to 409,856 (−21.27%) and uncached input from 35,928 to 35,804 (−0.35%). Output fell from 7,899 to 6,917, with reasoning falling from 1,469 to 1,301. Time fell from 201.84 to 166.69 seconds (−17.42%). Tool actions fell from 30 to 19 including four edits each. B retained 15 evidence blocks without retransmission and reread one complete note from disk.
- **Driftwake correctness.** Both arms compiled all 13 final files and passed their submitted and shared offline scheduler checks. Both missed occupancy rejection and an explicit defeat guard. Roblox Studio integration remains unverified.

Driftwake's cumulative reduction was driven mainly by fewer cached input tokens. It does not show comparable savings in uncached input or establish general coding accuracy or savings. Each task had one matched pair and the agent overrode a retrieval setting in both experiments. The raw traces, review, project and vault material remain outside version control.

### Evidence-budget override

Driftwake used BM25 Balanced throughout. The live task profile used `tokenBudget: 2400` and `maxTokenBudget: 4800`. The client requested 11,000 and got `budget_exceeded`, then requested 4,500 for search and expansion. The live search used 2,184 evidence tokens and expansion reported 4,497. An omitted limit on expansion inherits the previous plan's effective limit.

A local stdio replay against the frozen vault reproduced both decisions. With the 4,800 maximum, the explicit 4,500 search and default 2,400 search both returned 15 excerpts and 2,179 evidence tokens in that replay. Expansion at an effective 4,500 returned 31 excerpts and reported 4,490 evidence tokens. Setting both limits to 2,400 rejected explicit 4,500 search and expansion. Omitting the override returned the same initial 15 excerpts, then 15 expansion excerpts at 2,364 evidence tokens. Opaque IDs can slightly change token counts across runs.

Use the existing maximum as an optional ceiling when a benchmark needs a fixed target across calls. Keep the higher ceiling available when operators want exploratory expansion. The local replay shows that a lower ceiling can reduce evidence returned during expansion. It did not grade the effect on coding outcomes. The ceiling applies to optional evidence per selection. Required rules and conflict evidence can overflow, direct note reads retain their separate size limit, and repeated calls can exceed the ceiling in aggregate. Codex session usage remains separate.
