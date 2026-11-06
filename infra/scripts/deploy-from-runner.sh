#!/usr/bin/env bash
set -euo pipefail

[[ $# -ge 1 && $# -le 4 && $1 =~ ^(dev|qa)$ ]] || exit 2
environment=$1
action=${2:-prepare}
release_pipeline=${3:-$CI_PIPELINE_ID}
approval_hash=${4:-}
[[ $action =~ ^(prepare|apply)$ && $release_pipeline =~ ^[0-9]{1,18}$ ]] || exit 2
[[ -z $approval_hash || $approval_hash =~ ^[0-9a-f]{64}$ ]] || exit 2
[[ ${CI_COMMIT_SHA:-} =~ ^[0-9a-f]{40}$ ]] || exit 2
[[ ${CI_PIPELINE_ID:-} =~ ^[0-9]+$ ]] || exit 2
[[ -n ${DEPLOY_HOST:-} && $DEPLOY_HOST =~ ^[a-zA-Z0-9.-]+$ ]] || exit 2
[[ -f ${DEPLOY_SSH_KEY:-} && -f ${SSH_KNOWN_HOSTS:-} ]] || exit 2
[[ ${CI_COMMIT_REF_PROTECTED:-} == true ]] || exit 2
if [[ $environment == qa ]]; then
  [[ ${CI_COMMIT_TAG:-} =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
  git fetch --depth=1 origin main
  [[ $(git rev-parse FETCH_HEAD) == "$CI_COMMIT_SHA" ]] || {
    echo 'Release tag must point to the current main commit.' >&2
    exit 1
  }
else
  [[ ${CI_COMMIT_BRANCH:-} == develop ]] || exit 2
fi
image_tag=${CI_COMMIT_TAG:-$CI_COMMIT_SHORT_SHA}
image_tag=${image_tag#v}
[[ $image_tag =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || exit 2
image_dir="$HOME/d110-images/$CI_COMMIT_SHA/$release_pipeline"
remote_dir="d110-deploy/releases/$CI_COMMIT_SHA/$release_pipeline"
chmod 600 "$DEPLOY_SSH_KEY"
ssh_options=(-F /dev/null -i "$DEPLOY_SSH_KEY" -o BatchMode=yes
  -o IdentitiesOnly=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$SSH_KNOWN_HOSTS")
if [[ $action == apply ]]; then
  ssh "${ssh_options[@]}" "deploy@$DEPLOY_HOST" \
    "bash '$remote_dir/deploy-release.sh' '$environment.compose.env' '$image_tag' '$release_pipeline' '$approval_hash'"
  marker="$HOME/d110-images/.deployed-$environment"
  printf '%s/%s\n' "$CI_COMMIT_SHA" "$release_pipeline" > "$marker.partial"
  mv -- "$marker.partial" "$marker"
  rm -f -- "$image_dir/.awaiting-rollout"
  exit 0
fi
files=()
for image in frontend backend backend-migration; do
  for extension in tar.gz tar.gz.sha256 txt; do
    file="$image_dir/$image-image.$extension"
    [[ -s $file ]] || { echo "Missing build output: $image-image.$extension" >&2; exit 1; }
    files+=("$file")
  done
done
install -d -m 750 "$image_dir/config/infra/nginx"
cp infra/compose.base.yml infra/compose.server.yml "$image_dir/config/infra/"
cp infra/nginx/default.conf "$image_dir/config/infra/nginx/"
sed "s/dev\.flickdone\.co\.kr/$environment.flickdone.co.kr/g" \
  infra/nginx/https.conf > "$image_dir/config/infra/nginx/https.conf"
(cd -- "$image_dir/config" && sha256sum infra/compose.base.yml infra/compose.server.yml \
  infra/nginx/default.conf infra/nginx/https.conf > ../config.sha256)
ssh "${ssh_options[@]}" "deploy@$DEPLOY_HOST" \
  "test -r d110-deploy/$environment.compose.env && { test ! -e '$remote_dir/migration-plan.json' || { echo 'An immutable migration plan already exists; use a new pipeline.' >&2; exit 1; }; mkdir -p '$remote_dir/config/infra/nginx'; }"
scp "${ssh_options[@]}" "${files[@]}" infra/scripts/deploy-release.sh \
  infra/scripts/release-context.sh infra/scripts/prepare-release.sh \
  "deploy@$DEPLOY_HOST:$remote_dir/"
scp "${ssh_options[@]}" "$image_dir/config.sha256" "deploy@$DEPLOY_HOST:$remote_dir/"
scp "${ssh_options[@]}" "$image_dir/config/infra/compose.base.yml" \
  "$image_dir/config/infra/compose.server.yml" "deploy@$DEPLOY_HOST:$remote_dir/config/infra/"
scp "${ssh_options[@]}" "$image_dir/config/infra/nginx/default.conf" \
  "$image_dir/config/infra/nginx/https.conf" "deploy@$DEPLOY_HOST:$remote_dir/config/infra/nginx/"
ssh "${ssh_options[@]}" "deploy@$DEPLOY_HOST" \
  "bash '$remote_dir/prepare-release.sh' '$environment.compose.env' '$image_tag' '$release_pipeline'"
scp "${ssh_options[@]}" "deploy@$DEPLOY_HOST:$remote_dir/migration-plan.json" deployment-plan.json
python3 infra/scripts/create-rollout.py "$environment" deployment-plan.json "$release_pipeline"
touch "$image_dir/.awaiting-rollout"
