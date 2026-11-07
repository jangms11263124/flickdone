#!/usr/bin/env bash
set -euo pipefail

source "$(dirname -- "${BASH_SOURCE[0]}")/release-context.sh" "$@"
for image in frontend backend backend-migration; do
  docker load --input "$release_dir/$image-image.tar.gz"
done
"${compose[@]}" exec -T nginx nginx -t
check_release_config
backup="$release_dir/compose.env.before"
[[ ! -e $backup && ! -e "$release_dir/config.before" ]] || { echo 'This release was already attempted; use a new pipeline.' >&2; exit 1; }
[[ -f "$release_dir/migration-plan.json" ]] || { echo 'Migration plan missing.' >&2; exit 1; }
migration_plan "$release_dir/current-plan.json"
pending_count=$(python3 - "$release_dir/migration-plan.json" "$release_dir/current-plan.json" "$approval_hash" <<'PY'
import json,sys
saved=json.load(open(sys.argv[1]))
current=json.load(open(sys.argv[2]))
if saved['approvalHash'] != current['approvalHash']:
    sys.exit('MIGRATION_PLAN_CHANGED: prepare a new deployment')
if current['pending'] and sys.argv[3] != saved['approvalHash']:
    sys.exit('MIGRATION_APPROVAL_REQUIRED')
print(len(current['pending']))
PY
)
if (( pending_count > 0 )); then
  if ! BACKEND_IMAGE="d110-backend-migration:$image_tag" "${candidate_compose[@]}" run --rm --no-deps -T backend \
    node tools/migration-plan.cjs --apply "$approval_hash" \
    > "$release_dir/migration-result.json" 2> "$release_dir/migration-apply.log"; then
    echo 'Migration failed; application containers were not changed. Inspect the private server log.' >&2
    exit 1
  fi
  migration_plan "$release_dir/completed-plan.json"
  python3 - "$release_dir/completed-plan.json" <<'PY'
import json,sys
if json.load(open(sys.argv[1]))['pending']:
    sys.exit('MIGRATION_NOT_COMPLETE')
PY
fi
install -m 600 "$env_file" "$backup"
mkdir -p "$release_dir/config.before/infra/nginx"
for file in "${config_files[@]}"; do
  install -m 600 "$file" "$release_dir/config.before/$file"
done
restore_previous() {
  trap - ERR INT TERM HUP
  echo 'Deployment failed; restoring previous application images.' >&2
  install -m 600 "$backup" "$env_file"
  for file in "${config_files[@]}"; do
    install -m 600 "$release_dir/config.before/$file" "$file"
  done
  if "${compose[@]}" up -d --no-deps --pull never --wait --wait-timeout 180 frontend backend &&
    "${compose[@]}" up -d --no-deps --pull never --force-recreate --wait --wait-timeout 30 nginx; then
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
for file in "${config_files[@]}"; do
  install -m 600 "$release_dir/config/$file" "$file"
done
"${compose[@]}" config --quiet
"${compose[@]}" up -d --no-deps --pull never --wait --wait-timeout 180 frontend backend
"${compose[@]}" up -d --no-deps --pull never --force-recreate --wait --wait-timeout 30 nginx
"${compose[@]}" exec -T nginx nginx -t
"${compose[@]}" exec -T nginx nginx -s reload
printf '%s\n' "$pipeline_id" > .deployed-pipeline
trap - ERR INT TERM HUP
echo 'Application deployment completed; required migrations were verified before app replacement.'
