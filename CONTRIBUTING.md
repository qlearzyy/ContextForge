# Contributing

Use Node.js 22.20 or newer. From a clean checkout, run:

```sh
npm ci --ignore-scripts
npm run build
npm test
```

See [AGENTS.md](AGENTS.md) for workspace boundaries, regression tests and benchmark requirements. Use temporary synthetic vaults in tests and include a focused regression when fixing a reproducible bug. Keep credentials, private notes and session logs out of commits. Report security issues through the process in [SECURITY.md](SECURITY.md).

Optional CPU inference tests require verified local BGE-small files. Provision them deliberately with `node packages/cli/bin/contextforge.js model download --model-dir .contextforge/model`, then point `CONTEXTFORGE_TEST_MODEL_DIR` at that directory before running tests. Keyword retrieval requires no model.
