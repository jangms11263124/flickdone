#!/usr/bin/env bash
set -euo pipefail
[[ $(id -u) != 0 ]] || { echo 'Run the integration test as a non-root Docker user' >&2; exit 2; }
docker_bin=$(command -v docker)
work=$(mktemp -d "${TMPDIR:-/tmp}/d110-runner-metrics-test.XXXXXX")
deploy="$work/d110-runner-metrics"
override="$work/test.compose.yml"
test_project="d110-runner-test-$$-$RANDOM"
cleanup() {
  "$docker_bin" compose --project-name "$test_project" --project-directory "$deploy" \
    -f "$deploy/runner-metrics.compose.yml" -f "$override" down --volumes --remove-orphans >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
mkdir -p "$work/bin" "$work/fixtures/proc" "$work/fixtures/sys" "$work/fixtures/root"
printf 'integration-only-password' > "$work/password"
cat > "$override" <<'YAML'
services:
  metrics:
    network_mode: none
    volumes: !override
      - ./runner-metrics.config:/etc/alloy/runner.alloy:ro
      - ./secrets/metrics-password:/run/secrets/metrics-password:ro
      - ../fixtures/proc:/host/proc:ro
      - ../fixtures/sys:/host/sys:ro
      - ../fixtures/root:/rootfs:ro
      - metrics-data:/var/lib/alloy/data
YAML
cat > "$work/bin/docker" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
if [[ $1 != compose ]]; then exec "$TEST_DOCKER" "$@"; fi
shift
if [[ ${1:-} == version ]]; then exec "$TEST_DOCKER" compose "$@"; fi
args=()
while (($#)); do
  case "$1" in
    config|run|up) args+=(-f "$TEST_OVERRIDE" "$@"); break ;;
    *) args+=("$1"); shift ;;
  esac
done
exec "$TEST_DOCKER" compose --project-name "$TEST_PROJECT" "${args[@]}"
SH
chmod 700 "$work/bin/docker"
PATH="$work/bin:$PATH" HOME="$work" CI=true CI_COMMIT_BRANCH=develop CI_COMMIT_REF_PROTECTED=true \
  CI_PIPELINE_SOURCE=push CI_RUNNER_ID=2197 TEST_DOCKER="$docker_bin" TEST_OVERRIDE="$override" \
  TEST_PROJECT="$test_project" RUNNER_METRICS_PASSWORD="$work/password" \
  RUNNER_METRICS_WRITE_URL=https://monitor.example.test/runner-metrics/api/v1/write \
  bash infra/scripts/setup-runner-metrics.sh
compose=("$docker_bin" compose --project-name "$test_project" --project-directory "$deploy"
         -f "$deploy/runner-metrics.compose.yml" -f "$override")
[[ $(stat -c '%a:%u:%g' "$deploy/secrets/metrics-password") == 600:473:473 ]]
"${compose[@]}" exec -T metrics test -r /run/secrets/metrics-password
[[ $("${compose[@]}" exec -T metrics id -u) == 473 ]]
[[ $("${compose[@]}" exec -T metrics hostname) == runner ]]
mkdir "$work/caddy"
cp infra/logging/Caddyfile "$work/caddy/Caddyfile"
hash=$("$docker_bin" run --rm --network none --entrypoint caddy caddy:2.11.9 \
  hash-password --plaintext integration-only-password)
printf 'basic_auth {\ncollector %s\n}\n' "$hash" > "$work/caddy/ingest-auth.caddy"
printf 'basic_auth {\nrunner-metrics %s\n}\n' "$hash" > "$work/caddy/runner-metrics-auth.caddy"
"$docker_bin" run --rm --network none --env LOGS_DOMAIN=logs.example.test \
  --mount "type=bind,source=$work/caddy/Caddyfile,target=/etc/caddy/Caddyfile,readonly" \
  --mount "type=bind,source=$work/caddy/ingest-auth.caddy,target=/etc/caddy/ingest-auth.caddy,readonly" \
  --mount "type=bind,source=$work/caddy/runner-metrics-auth.caddy,target=/etc/caddy/runner-metrics-auth.caddy,readonly" \
  --entrypoint caddy caddy:2.11.9 validate --config /etc/caddy/Caddyfile --adapter caddyfile
echo 'PASS: real non-root setup, prepare ownership, readable secret and running collector; no host reads or outbound network'
