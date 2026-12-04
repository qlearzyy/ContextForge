# Release checklist for 0.1.0

## Local release

- Use the reviewed source snapshot to build on Node.js 22.20 or newer. Run `npm ci --ignore-scripts`, `npm run build` and `npm test` with verified model assets for optional inference tests.
- Confirm `manifest.json`, `versions.json` and the workspace package versions agree. Inspect the source archive and plugin assets, then verify the SHA-256 manifest.
- Confirm the tested operating systems in the release notes. The workflow describes a Windows, Linux and macOS matrix. Record its first hosted results separately from local checks.

## After explicit approval

1. Choose a public GitHub repository owned by the submitting maintainer. Import the reviewed source archive as a **new history** with a public-safe author identity. Keep the existing private Git history local. Enable GitHub private vulnerability reporting.
2. Push that reviewed source to the default branch. Run the compatibility workflow and review failures or platform limitations before release.
3. Create a GitHub Release from the exact reviewed source commit. Set the tag to **`0.1.0`** to match `manifest.json`. Use [RELEASE-v0.1.0.md](RELEASE-v0.1.0.md) as the description. Attach `main.js`, `manifest.json`, and `styles.css` individually, plus the optional ZIPs and checksum manifest.
4. Verify the direct downloads in a fresh vault. Recheck that `contextforge` is available. Link the GitHub account to the maintainer's Obsidian account, then submit the repository through the Community directory and address review feedback.

The npm workspaces are private. The CLI and MCP distribution use the source archive and lockfile. [Obsidian release instructions](https://docs.obsidian.md/Plugins/Releasing/Submit%20your%20plugin)
