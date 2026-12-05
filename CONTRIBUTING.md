# Contributing

Use Node.js 22.20 or newer. From a clean checkout, run:

```sh
npm ci --ignore-scripts
npm run typecheck
npm run lint
npm run build
npm test
```

Type checking and linting work before a build. The Obsidian preset applies to the plugin and its manifest. Standalone packages use TypeScript-aware rules. Lint reports one expected warning for excluding an inactive default Obsidian settings folder alongside the actual vault configuration directory.

Use the exact Node version in `.node-version` for release builds. Run `npm ci --ignore-scripts`, `npm run build`, and `node scripts/plugin-build-hashes.mjs`. Compare the three hashes in `packages/obsidian/dist/SHA256SUMS.txt` between clean builds. `bundle-report.json` in the same folder lists the contributions to the renderer and embedded worker separately. The renderer’s worker entry includes the bytes listed under the worker inputs.

An approved version tag matching the manifests triggers the release workflow. The workflow builds from that tag, generates checksums and GitHub artifact attestations, and uploads an Actions artifact. After reviewing CI and provenance, attach the files from the Actions artifact to a GitHub Release with the same tag. The workflow does not publish the GitHub Release. Keep the two ZIPs and the three individual Obsidian assets. The source ZIP is the supported CLI and MCP distribution.

See [AGENTS.md](AGENTS.md) for workspace boundaries, regression tests and benchmark requirements. Use temporary synthetic vaults in tests and include a focused regression when fixing a reproducible bug. Keep credentials, private notes and session logs out of commits. Report security issues through the process in [SECURITY.md](SECURITY.md).

Optional CPU inference tests require verified local BGE-small files. Provision them deliberately with `node packages/cli/bin/contextforge.js model download --model-dir .contextforge/model`, then point `CONTEXTFORGE_TEST_MODEL_DIR` at that directory before running tests. Keyword retrieval requires no model.
