#!/usr/bin/env bash
# Replace Lateen's locked registry copy with the already-built checkout under test.
set -euo pipefail

mizzen="$(cd "$1" && pwd)"
installed="$2/node_modules/@velella/mizzen"
test -f "$mizzen/dist/index.js"
test -d "$installed"
rm -rf -- "$installed"
ln -s -- "$mizzen" "$installed"
