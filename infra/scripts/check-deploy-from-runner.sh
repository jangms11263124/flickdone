#!/usr/bin/env bash
set -euo pipefail

[[ $# == 1 && $1 =~ ^(dev|qa)$ ]] || exit 2
environment=$1
[[ ${CI_COMMIT_REF_PROTECTED:-} == true ]] || exit 2
[[ ${DEPLOY_HOST:-} =~ ^[a-zA-Z0-9.-]+$ ]] || exit 2
[[ -f ${DEPLOY_SSH_KEY:-} && -f ${SSH_KNOWN_HOSTS:-} ]] || exit 2
chmod 600 "$DEPLOY_SSH_KEY"
ssh_options=(-F /dev/null -i "$DEPLOY_SSH_KEY" -o BatchMode=yes
  -o IdentitiesOnly=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes
  -o "UserKnownHostsFile=$SSH_KNOWN_HOSTS")
if [[ $environment == dev ]]; then
  image_tag=${CI_COMMIT_SHORT_SHA:-}
  release_pipeline=${RELEASE_PIPELINE_ID:-${CI_PIPELINE_ID:-}}
  [[ $image_tag =~ ^[0-9a-f]{8,40}$ && $release_pipeline =~ ^[0-9]{1,18}$ ]] || exit 2
  ssh "${ssh_options[@]}" "deploy@$DEPLOY_HOST" \
    "python3 - web '$image_tag' '$release_pipeline'" \
    < "$(dirname -- "${BASH_SOURCE[0]}")/cleanup-deploy-images.py"
fi
ssh "${ssh_options[@]}" "deploy@$DEPLOY_HOST" \
  "python3 - web '$environment'" < "$(dirname -- "${BASH_SOURCE[0]}")/check-deploy-target.py"
