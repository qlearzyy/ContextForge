#!/usr/bin/env bash
set -euo pipefail

version=${1:?Supply the release tag}
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ $(git rev-parse "refs/tags/$version^{commit}") == $(git rev-parse HEAD) ]]
git diff --exit-code HEAD --
node --input-type=module - "$version" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const root = readFileSync("manifest.json");
assert.equal(JSON.parse(root).version, process.argv[2]);
assert.equal(JSON.parse(readFileSync("package.json")).version, process.argv[2]);
assert.deepEqual(root, readFileSync("packages/obsidian/dist/manifest.json"));
NODE

export TZ=UTC LC_ALL=C
out=release-assets
mkdir "$out"
cp packages/obsidian/dist/{main.js,manifest.json,styles.css} "$out"
cp "RELEASE-v$version.md" "$out"
git archive --format=zip --prefix="contextforge-$version/" \
  --output="$out/contextforge-$version-source.zip" "refs/tags/$version^{commit}"
(
  cd "$out"
  epoch=$(git show -s --format=%ct HEAD)
  python - "$version" "$epoch" <<'PY'
from datetime import datetime, timezone
from pathlib import Path
from sys import argv
from zipfile import ZipFile, ZipInfo

timestamp = datetime.fromtimestamp(int(argv[2]), timezone.utc).timetuple()[:6]
with ZipFile(f"contextforge-{argv[1]}-obsidian.zip", "w") as archive:
    for name in ("main.js", "manifest.json", "styles.css"):
        entry = ZipInfo(name, timestamp)
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        archive.writestr(entry, Path(name).read_bytes())
PY
  sha256sum main.js manifest.json styles.css "RELEASE-v$version.md" \
    "contextforge-$version-source.zip" "contextforge-$version-obsidian.zip" > SHA256SUMS.txt
  sha256sum -c SHA256SUMS.txt
)
