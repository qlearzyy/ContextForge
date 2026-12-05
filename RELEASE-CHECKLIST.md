# Release checklist for 0.1.3

## Local release

- Use the reviewed source snapshot and the Node version in `.node-version`. Run `npm ci --ignore-scripts`, `npm run typecheck`, `npm run lint`, `npm run build`, and `npm test` with the verified CPU model.
- Run the isolated Obsidian desktop smoke in keyword mode and with pinned model assets. Check both new launchers and the previous launcher paths.
- Confirm `manifest.json`, `versions.json`, and workspace package versions agree. Keep the Obsidian ID `contextforge` and check that the combined plugin assets fit within 5 MB.
- Package a clean tagged commit and verify the checksum manifest. Rebuild the source ZIP and compare the plugin asset hashes.

## Name and Obsidian review

- On 5 December 2026, the GitHub API returned 404 for `qlearzyy/token-saver`; similar names exist under other owners. The npm registry returned 404 for `token-saver` and each of `@token-saver/{cli,engine,mcp,obsidian}`. The workspaces remain private. Public 404 responses do not establish control of a private repository or npm scope. [GitHub repository lookup](https://api.github.com/repos/qlearzyy/token-saver) · [npm registry](https://registry.npmjs.org/token-saver)
- The public Obsidian mirror lists ContextForge under `contextforge` and has no exact Token Saver display-name match or `token-saver` ID. The Token Saver listing URL also returns a “Plugin not found” page. Obsidian updates a listing name from `manifest.json`; changing a published ID requires directory staff involvement, resets downloads and requires reinstalling. The existing listing is the update path for 0.1.3. [Registry mirror](https://github.com/obsidianmd/obsidian-releases/blob/master/community-plugins.json) · [Manifest reference](https://docs.obsidian.md/Reference/Manifest) · [Directory FAQ](https://docs.obsidian.md/community-directory/faq)
- The public 0.1.2 review reports a byte-for-byte build match and verified plugin asset attestations. Its four warnings cover Node filesystem access, Node `fetch`, MCP's process-global console and the legacy `.obsidian` exclusion. The plugin needs direct filesystem access for canonical containment, link and identity checks, and exact Markdown bytes. This patch restricts cache and model checks to the Obsidian storage subtree. The CLI needs a standalone streaming downloader and MCP routes diagnostics away from JSON-RPC stdout. The plugin uses `requestUrl` for explicitly requested model installation and excludes both `Vault.configDir` and the retired default directory. The scanner can still report all four findings. [Public Obsidian review](https://community.obsidian.md/plugins/contextforge)
- Other public review notes cover network calls, WASM references, unsupported extra release files, clipboard access, and unavailable scanner checks. ONNX WebAssembly is bundled and works offline. Optional release files carry checksums, attestations and the standalone distribution. The plugin writes clipboard text only in the two explicit copy actions. Malware and network scan availability are controlled by the directory. [Public Obsidian review](https://community.obsidian.md/plugins/contextforge)

## After explicit approval

1. Follow the [repository rename plan](MIGRATION.md#public-repository-rename) if the rename is approved. The public release history and private development history already exist. Apply only the reviewed patch to the existing public history.
2. Push the reviewed branch, run the compatibility workflow, and run **Review branch** in the existing Obsidian entry. Resolve any new actionable findings.
3. Tag the exact reviewed public commit as `0.1.3`. Confirm the Windows, Linux and macOS matrix and cross-platform asset hashes. Create a GitHub Release titled **Token Saver 0.1.3** using [the release notes](RELEASE-v0.1.3.md) and attach the seven assets produced and attested by the tag workflow. Keep `main.js`, `manifest.json`, and `styles.css` as individual assets.
4. Verify all published assets and attestations. Confirm the historical releases and update the existing Obsidian entry with **Check for new releases**, then inspect the scan and test the public upgrade in an isolated vault. [Obsidian directory management](https://docs.obsidian.md/community-directory/manage-entry)
