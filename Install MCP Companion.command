#!/bin/sh
PATH="$PATH:/opt/homebrew/bin:/usr/local/bin"
export PATH
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Install Node.js 22.20 or newer with npm from https://nodejs.org/ and then reopen this installer.'
  exit 1
fi
exec node "$(dirname "$0")/scripts/install-mcp-companion.mjs"
