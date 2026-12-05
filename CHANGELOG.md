# Changelog

## 0.1.5

- Add a collapsible MCP Connections panel to the Token Saver sidebar with status, Connect, Test connection, Repair, and Disconnect for Codex, Claude Code, Claude Desktop, and Cursor.
- Improve desktop app detection and use Codex’s bundled registration command when accessible.
- Link to the matching companion source ZIP and present installation steps for the current platform. Keep the existing Settings controls and manual export.

## 0.1.4

- Add MCP Connections in Obsidian settings for Codex, Claude Code, Claude Desktop, and Cursor. Connect the open vault with a preview and approval, backed-up settings, and repair, disconnect, and connection testing.
- Add a separate companion installer. The client can start Token Saver while Obsidian is closed. Existing MCP configurations and both launcher names remain supported.
- Credit qlearzyy as the original creator and maintainer. Identify the official repository in the plugin and documentation, and retain MIT and contributor notices in the release packages.

## 0.1.3

- Rebrand the Obsidian display name, sidebar, documentation and new release archives as Token Saver. Existing installs retain their plugin ID, settings, indexes, models and saved sidebar state.
- Add `token-saver` and `token-saver-mcp` commands alongside the ContextForge commands. Existing MCP configs and tool names keep working.
- Require plugin cache and model paths to stay within the Obsidian storage directory before checking for redirected paths.

## 0.1.2

- Normalize build inputs and produce release assets and attestations from the exact version tag.
- Reduce the Obsidian bundle with lossless compression of its existing tokenizer vocabulary and WebAssembly runtime.
- Reject redirected plugin storage paths and use the sidebar's window for explicit clipboard writes.

## 0.1.1

- Make ContextForge settings searchable from Obsidian’s Settings using the declarative API.
- Use Obsidian’s network API for the optional pinned model download. Keep integrity checks, offline inference and standalone Node support.
- Bundle the desktop worker separately inside `main.js` and improve type checking and worker error handling.
- Add reproducible type checking and Obsidian ESLint checks to CI.

## 0.1.0

- Search Markdown locally and retrieve exact excerpts with source citations, conflict warnings and token budgets.
- Use BM25 keyword search immediately, or provision the optional offline CPU semantic model for semantic or hybrid search.
- Connect an AI coding agent over local MCP stdio. The compact task profile includes authorized rules, note coverage and explicit incremental recovery.
- Inspect and export context from the CLI or the optional Obsidian desktop plugin.
- Review the [benchmark results](benchmarks/README.md#phase-7-closeout) for observed usage and correctness limits.
