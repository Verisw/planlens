#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

echo "==> Building server and UI (npm run build)..."
npm run build

echo "==> Type-checking UI (tsc -p tsconfig.ui.json --noEmit)..."
npx tsc -p tsconfig.ui.json --noEmit

echo "==> Checking build artifacts..."
test -f dist/cli.js || { echo "Missing dist/cli.js"; exit 1; }
test -f dist-ui/index.html || { echo "Missing dist-ui/index.html"; exit 1; }

echo "==> Running CLI --help check..."
node dist/cli.js --help > /dev/null

echo "==> Running test suite (npm test)..."
npm test

echo "SMOKE TEST PASSED"
