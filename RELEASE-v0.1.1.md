# ContextForge 0.1.1

This patch addresses Obsidian Community Plugin review findings. ContextForge’s settings now appear in Obsidian’s Settings search. The optional model installer uses Obsidian’s network API and verifies the same pinned files as the standalone CLI. Indexing and inference run locally.

On Obsidian Desktop 1.15.0 or newer, place the three individual assets, `main.js`, `manifest.json`, and `styles.css`, in your vault’s plugin directory for `contextforge`. Existing settings and caches continue to work. Follow the [README](README.md) for installation and standalone CLI or MCP setup.
