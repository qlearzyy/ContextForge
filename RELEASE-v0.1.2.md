# ContextForge 0.1.2

This patch makes the Obsidian desktop bundle smaller while keeping its tokenizer and semantic runtime bundled. It also checks plugin storage for redirected paths before accessing generated indexes and optional model files. The plugin continues to work offline with previously verified model files.

The Obsidian desktop release uses the individual `main.js`, `manifest.json`, and `styles.css` files. For the standalone CLI and MCP server, use the source archive and follow the [README](README.md).

Downloadable files are built from the matching Git tag. Use `SHA256SUMS.txt` to check the downloads and GitHub artifact attestations to verify their provenance.
