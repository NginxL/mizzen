#!/usr/bin/env bash
# Use the platform's npm launcher (npm.cmd on Windows) through Git Bash.
set -euo pipefail

node "$(dirname "$0")/install-packed.ts" "$@"
cd "$1"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
