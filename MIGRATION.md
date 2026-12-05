# Upgrade to Token Saver

## Installed copies

- **Obsidian.** Update the existing Community plugin. For a manual upgrade, replace `main.js`, `manifest.json`, and `styles.css` inside the existing `plugins/contextforge/` folder under the vault's configuration directory. Keep `data.json` there and reload Obsidian. The display name becomes Token Saver. The ID, command IDs, saved sidebar type, and home storage under `~/.contextforge/obsidian/` are compatible with previous releases.
- **CLI and engine.** Build the new source with `npm ci --ignore-scripts` and `npm run build`. Scripts can use either `token-saver` or `contextforge`. Existing cache and model paths, export receipts, and `@contextforge/engine` imports still work.
- **MCP.** Keep the existing server key, JSON/TOML configuration, tool permissions and server settings file. Both `packages/mcp/bin/token-saver-mcp.js` and `packages/mcp/bin/contextforge-mcp.js` launch the same server. If you move the checkout, update the absolute launcher path in each client. Pick `token-saver` as the client key for fresh setups. Renaming a configured client key can change the client's tool namespaces and require reauthorizing tools.
- **Markdown export.** New sidebar downloads use `token-saver-context.md`. Update any script that watches for the previous filename.

## Verify release downloads

Find official assets in [qlearzyy/ContextForge Releases](https://github.com/qlearzyy/ContextForge/releases). Use the SHA-256 manifest for the release you downloaded. Verify the matching build attestation with this command. Substitute the asset filename and exact release tag as needed.

```sh
gh attestation verify main.js --repo qlearzyy/ContextForge --signer-workflow qlearzyy/ContextForge/.github/workflows/release.yml --source-ref refs/tags/0.1.4
```

After an approved repository rename, verify newly signed releases using the repository name from their signing certificates. For pre-rename releases, download the attestation bundle through the current repository path and use the original `qlearzyy/ContextForge` signer and workflow with `--bundle`. Compare the verified certificate's `sourceRepositoryIdentifier` with the current repository's unchanged numeric ID. [GitHub's verification procedure for renamed repositories](https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/verify-attestations-offline#confirming-the-repository-in-an-offline-environment)

## Public repository rename

1. After approval, recheck `qlearzyy/token-saver` while signed in as the repository owner. Record the current repository ID, public tags and release IDs, asset names and SHA-256 digests, and download the attestation bundles and trusted roots for historical assets.
2. Rename the existing repository in GitHub Settings. Keep the existing tags and release assets and leave the old repository path reserved for GitHub redirects. Update local clone remotes with `git remote set-url origin https://github.com/qlearzyy/token-saver.git` where `origin` already points to the public repository. Update documentation, badges and integrations that use the old path. Audit any GitHub Pages links, action references and external integrations that depend on the exact slug. [GitHub repository rename behavior](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository)
3. Confirm the repository ID, all historical tag targets, releases, redirects, asset digests and attestations. Check both the old and new release URLs. Use the certificate's original signing path for historical verification.
4. Open the existing `contextforge` entry in the Obsidian Community dashboard and confirm the linked repository and update path. If the dashboard keeps the old URL or reports a broken link, ask directory admins to update the existing entry. Preserve the ID, listing history and installed update path. [Obsidian directory management](https://docs.obsidian.md/community-directory/manage-entry) · [Repository-link and ID guidance](https://docs.obsidian.md/community-directory/faq)
