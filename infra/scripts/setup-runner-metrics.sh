#!/usr/bin/env bash
set -euo pipefail
[[ ${CI:-} == true && ${CI_COMMIT_BRANCH:-} == develop &&
   ${CI_COMMIT_REF_PROTECTED:-} == true && ${CI_RUNNER_ID:-} == 2197 &&
   ${CI_PIPELINE_SOURCE:-} != merge_request_event ]] || {
  echo 'RUNNER_METRICS_REQUIRES_PROTECTED_DEVELOP_ON_RUNNER_2197' >&2; exit 2;
}
[[ ${RUNNER_METRICS_WRITE_URL:-} =~ ^https://[A-Za-z0-9.-]+(:[0-9]{1,5})?/runner-metrics/api/v1/write$ ]] || {
  echo 'INVALID_RUNNER_METRICS_HTTPS_URL' >&2; exit 2;
}
[[ -f ${RUNNER_METRICS_PASSWORD:-} && -s $RUNNER_METRICS_PASSWORD ]] || {
  echo 'RUNNER_METRICS_PASSWORD_FILE_REQUIRED' >&2; exit 2;
}
docker info >/dev/null
docker compose version >/dev/null
root="$HOME/d110-runner-metrics"
for path in "$root" "$root/secrets" "$root/.env" "$root/secrets/metrics-password" \
            "$root/runner-metrics.compose.yml" "$root/runner-metrics.config"; do
  [[ ! -L $path ]] || { echo 'RUNNER_METRICS_SYMLINK_REJECTED' >&2; exit 2; }
done
umask 077
install -d -m 700 "$root" "$root/secrets"
install -m 600 "$RUNNER_METRICS_PASSWORD" "$root/secrets/metrics-password"
install -m 600 infra/logging/runner-metrics.compose.yml "$root/"
install -m 644 infra/logging/runner-metrics.config "$root/"
printf 'RUNNER_METRICS_WRITE_URL=%s\n' "$RUNNER_METRICS_WRITE_URL" > "$root/.env"
compose=(docker compose --project-directory "$root" -f "$root/runner-metrics.compose.yml")
"${compose[@]}" config --quiet
"${compose[@]}" run --rm --no-deps prepare
"${compose[@]}" run --rm --no-deps metrics validate /etc/alloy/runner.alloy
"${compose[@]}" up -d --no-deps --force-recreate metrics
echo 'RUNNER_METRICS_STARTED; confirm fresh Prometheus samples before enabling alerts'
