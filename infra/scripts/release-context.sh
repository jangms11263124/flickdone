#!/usr/bin/env bash
# Shared validation for release preparation and application deployment.
set -euo pipefail
umask 077
[[ $# -ge 3 && $# -le 4 && $1 =~ ^(dev|qa)\.compose\.env$ ]] || exit 2
[[ $2 =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ && $3 =~ ^[0-9]{1,18}$ ]] || exit 2
env_file=$1
image_tag=$2
pipeline_id=$3
approval_hash=${4:-}
[[ -z $approval_hash || $approval_hash =~ ^[0-9a-f]{64}$ ]] || exit 2
release_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
deploy_dir=$(cd -- "$release_dir/../../.." && pwd)
cd -- "$deploy_dir"
exec 9>.deploy.lock
flock -n 9 || { echo 'Another deployment is running.' >&2; exit 1; }
[[ -r $env_file && -w . ]] || exit 1
if [[ -f .deployed-pipeline ]]; then
  previous_pipeline=$(cat .deployed-pipeline)
  [[ $previous_pipeline =~ ^[0-9]{1,18}$ ]] || exit 1
  if (( 10#$pipeline_id < 10#$previous_pipeline )); then
    echo 'Refusing an older pipeline deployment.' >&2
    exit 1
  fi
fi
compose=(docker compose --project-name d110-web --env-file "$env_file"
  -f infra/compose.base.yml -f infra/compose.server.yml)
"${compose[@]}" config --quiet
for image in frontend backend backend-migration; do
  [[ $(cat "$release_dir/$image-image.txt") == "d110-$image:$image_tag" ]] || exit 1
  (cd -- "$release_dir" && sha256sum --check "$image-image.tar.gz.sha256")
done
config_files=(infra/compose.base.yml infra/compose.server.yml infra/nginx/default.conf infra/nginx/https.conf)
for file in "${config_files[@]}"; do
  [[ -f "$release_dir/config/$file" && -f "$file" ]] || {
    echo 'Release or current configuration is missing.' >&2; exit 1;
  }
done
(cd -- "$release_dir/config" && sha256sum --check ../config.sha256)
# Resolve env/certificate mounts at the existing server infra directory.
candidate_compose=(docker compose --project-name d110-web --project-directory "$deploy_dir/infra" --env-file "$deploy_dir/$env_file"
  -f "$release_dir/config/infra/compose.base.yml" -f "$release_dir/config/infra/compose.server.yml")
check_release_config() {
  "${candidate_compose[@]}" config --quiet
  "${candidate_compose[@]}" run --rm --no-deps -T --pull missing \
    -v "$release_dir/config/infra/nginx/default.conf:/etc/nginx/conf.d/default.conf:ro" \
    -v "$release_dir/config/infra/nginx/https.conf:/etc/nginx/conf.d/https.conf:ro" nginx nginx -t
}
migration_plan() {
  BACKEND_IMAGE="d110-backend-migration:$image_tag" "${candidate_compose[@]}" run --rm --no-deps -T backend \
    node tools/migration-plan.cjs > "$1.partial" 2> "$release_dir/migration-inspection.log"
  mv -- "$1.partial" "$1"
}
