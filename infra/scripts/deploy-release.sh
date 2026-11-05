#!/usr/bin/env bash
set -euo pipefail

[[ $# == 3 && $1 =~ ^(dev|qa)\.compose\.env$ ]] || exit 2
[[ $2 =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ && $3 =~ ^[0-9]+$ ]] || exit 2
env_file=$1
image_tag=$2
pipeline_id=$3
release_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
deploy_dir=$(cd -- "$release_dir/../../.." && pwd)
cd -- "$deploy_dir"
exec 9>.deploy.lock
flock -n 9 || { echo 'Another deployment is running.' >&2; exit 1; }
[[ -r $env_file && -w . ]] || exit 1
# shortcut: one Runner stores all build outputs; use shared storage before adding Runners.
if [[ -f .deployed-pipeline ]] && (( pipeline_id < $(cat .deployed-pipeline) )); then
  echo 'Refusing an older pipeline deployment.' >&2
  exit 1
fi
compose=(docker compose --env-file "$env_file"
  -f infra/compose.base.yml -f infra/compose.server.yml)
"${compose[@]}" config --quiet
for image in frontend backend backend-migration; do
  [[ $(cat "$release_dir/$image-image.txt") == "d110-$image:$image_tag" ]] || exit 1
  (cd -- "$release_dir" && sha256sum --check "$image-image.tar.gz.sha256")
done
for image in frontend backend backend-migration; do
  docker load --input "$release_dir/$image-image.tar.gz"
done
"${compose[@]}" exec -T nginx nginx -t
backup="$release_dir/compose.env.before"
[[ ! -e $backup ]] || { echo 'This release was already attempted; use a new pipeline.' >&2; exit 1; }
install -m 600 "$env_file" "$backup"
restore_previous() {
  trap - ERR INT TERM HUP
  echo 'Deployment failed; restoring previous application images.' >&2
  install -m 600 "$backup" "$env_file"
  if "${compose[@]}" up -d --no-deps --pull never --wait --wait-timeout 180 frontend backend; then
    "${compose[@]}" exec -T nginx nginx -t && "${compose[@]}" exec -T nginx nginx -s reload
  else
    echo 'Rollback failed; operator intervention is required.' >&2
  fi
  exit 1
}
trap restore_previous ERR INT TERM HUP
python3 - "$env_file" "$image_tag" <<'PY'
import os
import pathlib
import sys
import tempfile

target = pathlib.Path(sys.argv[1])
values = {'FRONTEND_IMAGE': f'd110-frontend:{sys.argv[2]}',
          'BACKEND_IMAGE': f'd110-backend:{sys.argv[2]}'}
lines = [line for line in target.read_text().splitlines()
         if line.split('=', 1)[0].strip() not in values]
lines.extend(f'{key}={value}' for key, value in values.items())
fd, name = tempfile.mkstemp(dir=target.parent)
try:
    with os.fdopen(fd, 'w') as output:
        output.write('\n'.join(lines) + '\n')
    os.replace(name, target)
finally:
    if os.path.exists(name):
        os.unlink(name)
PY
"${compose[@]}" config --quiet
"${compose[@]}" up -d --no-deps --pull never --wait --wait-timeout 180 frontend backend
"${compose[@]}" exec -T nginx nginx -t
"${compose[@]}" exec -T nginx nginx -s reload
printf '%s\n' "$pipeline_id" > .deployed-pipeline
trap - ERR INT TERM HUP
echo 'Application deployment completed; database migrations were not executed.'
