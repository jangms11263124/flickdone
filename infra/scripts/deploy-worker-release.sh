#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 2 && $1 =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ && $2 =~ ^[0-9]{1,18}$ ]] || exit 2
image_tag=$1
pipeline_id=$2
release_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
cd -- "$release_dir/../../.."
exec 9>.deploy.lock
flock -n 9 || exit 1
[[ -r analysis.env && -r nl3d.env ]] || { echo 'Worker environment files are missing.' >&2; exit 1; }
if [[ -f .deployed-pipeline ]]; then
  previous=$(cat .deployed-pipeline)
  [[ $previous =~ ^[0-9]{1,18}$ ]] || exit 1
  (( 10#$pipeline_id >= 10#$previous )) || exit 1
fi
[[ $(cat "$release_dir/cpu-worker-image.txt") == "d110-cpu-worker:$image_tag" ]] || exit 1
(cd -- "$release_dir" && sha256sum --check cpu-worker-image.tar.gz.sha256)
docker load --input "$release_dir/cpu-worker-image.tar.gz"
# Environment file paths stay at the worker deployment root, outside release archives.
compose=(docker compose --project-directory "$PWD" -f "$release_dir/compose.worker.yml")
export CPU_WORKER_IMAGE="d110-cpu-worker:$image_tag"
"${compose[@]}" config --quiet
for service in analysis-worker nl3d-worker; do
  "${compose[@]}" run --rm --no-deps -T "$service" python -m "${service/-/_}" --check-config
done
backup="$release_dir/worker.compose.env.before"
[[ ! -e $backup && ! -e "$release_dir/attempted" ]] || { echo 'Use a new pipeline for another attempt.' >&2; exit 1; }
touch "$release_dir/attempted"
if [[ -f worker.compose.env ]]; then install -m 600 worker.compose.env "$backup"; fi
restore_previous() {
  trap - ERR INT TERM HUP
  if [[ -f $backup ]]; then
    install -m 600 "$backup" worker.compose.env
    unset CPU_WORKER_IMAGE
    "${compose[@]}" --env-file worker.compose.env up -d --no-deps --pull never analysis-worker nl3d-worker ||
      echo 'Worker rollback failed; operator intervention required.' >&2
  else
    "${compose[@]}" stop analysis-worker nl3d-worker || true
    rm -f worker.compose.env
  fi
  exit 1
}
trap restore_previous ERR INT TERM HUP
printf 'CPU_WORKER_IMAGE=%s\n' "$CPU_WORKER_IMAGE" > worker.compose.env
"${compose[@]}" up -d --no-deps --pull never analysis-worker nl3d-worker
running=$("${compose[@]}" ps --status running --services)
for service in analysis-worker nl3d-worker; do
  grep -qx "$service" <<< "$running"
done
printf '%s\n' "$pipeline_id" > .deployed-pipeline
trap - ERR INT TERM HUP
echo 'Worker containers started; verify Pub/Sub processing separately.'
