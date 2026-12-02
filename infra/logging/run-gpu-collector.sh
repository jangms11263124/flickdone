#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
umask 077
export GPU_LOG_FILE="${GPU_LOG_FILE:-$HOME/WORKER/nl3d/logs/worker.jsonl}"
export LOKI_PASSWORD_FILE="$PWD/secrets/loki-password"
alloy_bin=${ALLOY_BIN:-alloy}
: "${LOKI_PUSH_URL:?Set the HTTPS GPU ingestion URL supplied by Infra}"
[[ $LOKI_PUSH_URL =~ ^https://[a-zA-Z0-9.-]+/gpu-logs/loki/api/v1/push$ ]] || {
  echo 'LOKI_PUSH_URL must be https://<host>/gpu-logs/loki/api/v1/push' >&2
  exit 2
}
[[ -r $GPU_LOG_FILE && -s $LOKI_PASSWORD_FILE ]] && command -v "$alloy_bin" >/dev/null || {
  echo 'GPU log, password file or Alloy binary unavailable' >&2; exit 2;
}
chmod 600 "$LOKI_PASSWORD_FILE"
mkdir -p data
chmod 700 data
exec 9>data/collector.lock
flock -n 9 || { echo 'GPU collector already running' >&2; exit 1; }
"$alloy_bin" validate gpu.alloy
exec "$alloy_bin" run --server.http.listen-addr=127.0.0.1:12347 \
  --storage.path="$PWD/data" gpu.alloy
