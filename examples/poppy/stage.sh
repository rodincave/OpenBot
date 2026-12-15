#!/bin/sh
set -eu
cd "$(dirname "$0")"
bun run build >&2
stage=$(mktemp -d "${TMPDIR:-/tmp}/openbot-railway.XXXXXXXX")
dir="$stage/examples/poppy"
mkdir -p "$dir/dist" "$stage/examples/business-intelligence/eval"
cp Dockerfile "$stage"
cp ../business-intelligence/eval/mcp.ts "$stage/examples/business-intelligence/eval/"
cp package.json bun.lock web.mjs access.mjs browser.mjs server.mjs identity.mjs run.mjs lab.mjs stock.mjs "$dir/"
cp dist/index.html dist/client.css dist/client.js "$dir/dist/"
echo "$stage"
