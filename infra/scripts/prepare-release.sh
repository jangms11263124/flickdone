#!/usr/bin/env bash
set -euo pipefail
source "$(dirname -- "${BASH_SOURCE[0]}")/release-context.sh" "$@"
docker load --input "$release_dir/backend-migration-image.tar.gz"
[[ ! -f "$release_dir/migration-plan.json" ]] || {
  echo 'An immutable migration plan already exists; use a new pipeline.' >&2
  exit 1
}
check_release_config
migration_plan "$release_dir/migration-plan.json"
echo 'Read-only migration inspection completed; application containers are unchanged.'
