#!/usr/bin/env bash
set -euo pipefail

[[ $# == 1 && $1 =~ ^(dev|qa)$ ]] || exit 2
environment=$1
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
image_dir="$HOME/d110-images/$CI_COMMIT_SHA/$CI_PIPELINE_ID"
remote_dir="d110-deploy/releases/$CI_COMMIT_SHA/$CI_PIPELINE_ID"
chmod 600 "$DEPLOY_SSH_KEY"
ssh_options=(-F /dev/null -i "$DEPLOY_SSH_KEY" -o BatchMode=yes
  -o IdentitiesOnly=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$SSH_KNOWN_HOSTS")
files=()
for image in frontend backend backend-migration; do
  for extension in tar.gz tar.gz.sha256 txt; do
    file="$image_dir/$image-image.$extension"
    [[ -s $file ]] || { echo "Missing build output: $image-image.$extension" >&2; exit 1; }
    files+=("$file")
  done
done
ssh "${ssh_options[@]}" "deploy@$DEPLOY_HOST" \
  "test -r d110-deploy/$environment.compose.env && mkdir -p '$remote_dir'"
scp "${ssh_options[@]}" "${files[@]}" infra/scripts/deploy-release.sh \
  "deploy@$DEPLOY_HOST:$remote_dir/"
ssh "${ssh_options[@]}" "deploy@$DEPLOY_HOST" \
  "bash '$remote_dir/deploy-release.sh' '$environment.compose.env' '$image_tag' '$CI_PIPELINE_ID'"
