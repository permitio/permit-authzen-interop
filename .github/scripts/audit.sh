#!/usr/bin/env bash
set -euo pipefail

# Keep the raw report for the weekly security notification. Never print registry responses.
report=${1:?Usage: audit.sh OUTPUT.json}
status=0
pnpm audit --json >"$report" || status=$?
node .github/scripts/pnpm-audit.ts "$report" "$status"
