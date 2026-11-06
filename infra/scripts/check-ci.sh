#!/usr/bin/env bash
set -euo pipefail
# Run only inside the disposable CI container, never install on a host.
[[ $PWD == /tmp/d110-ci-checks && -d /source/infra/scripts ]] || exit 2
npm install --global --ignore-scripts --no-audit --no-fund pnpm@11.15.1
for manifest in package.json backend/package.json frontend/package.json AI/ai_mvp/package.json \
  packages/log-redaction/package.json packages/ci-checks/package.json; do
  mkdir -p "$(dirname -- "$manifest")"
  cp "/source/$manifest" "$manifest"
done
cp /source/pnpm-lock.yaml /source/pnpm-workspace.yaml .
pnpm --filter @d110/ci-checks install --frozen-lockfile --ignore-scripts --store-dir /pnpm/store
export NODE_PATH="$PWD/packages/ci-checks/node_modules"
cd /source
exec node infra/scripts/test-ci.cjs
