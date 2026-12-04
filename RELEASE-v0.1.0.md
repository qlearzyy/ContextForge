# ContextForge 0.1.0

ContextForge is a local-first context retrieval and optimization engine for AI coding agents. Search Markdown projects, review exact source excerpts and citations, and pass focused project evidence to your agent.

## Highlights

- Offline BM25 search, token budgets, conflict warnings and explicit project rules.
- Local MCP stdio server with a compact task profile for Codex, Claude Code and Cursor.
- Standalone CLI and an optional Obsidian desktop sidebar.
- Optional CPU semantic and hybrid retrieval after one verified model download.

## Install

For the CLI or MCP server, extract the source archive, install the locked dependencies with `npm ci --ignore-scripts`, and run `npm run build` on Node.js 22.20 or newer. Start with the task profile and a vault you intend to share with your coding agent.

For Obsidian Desktop 1.15.0 or newer, place the attached `main.js`, `manifest.json`, and `styles.css` in the vault's `.obsidian/plugins/contextforge/` directory and enable ContextForge in Community plugins. See the [README](README.md) for complete instructions.

## What the benchmarks found

The settlement pilot used 22.58% more cumulative model tokens with MCP. The Driftwake run used 19.81% fewer cumulative tokens and finished 17.42% faster, while uncached input fell 0.35%. Both Driftwake implementations missed the same two requirements. These single pairs do not establish general token savings or improved coding accuracy. See the [benchmark closeout](benchmarks/README.md#phase-7-closeout).

MIT licensed. The plugin downloads no model until requested. Markdown and caches stay local to ContextForge, while the connected agent may forward retrieved context to its model provider.
