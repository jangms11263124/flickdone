#!/usr/bin/env bash
set -euo pipefail

[[ $# == 1 && $1 =~ ^(dev|qa)$ ]] || exit 2
environment=$1
[[ ${CI_COMMIT_REF_PROTECTED:-} == true ]] || exit 2
[[ ${DEPLOY_HOST:-} =~ ^[a-zA-Z0-9.-]+$ ]] || exit 2
[[ -f ${DEPLOY_SSH_KEY:-} && -f ${SSH_KNOWN_HOSTS:-} ]] || exit 2
chmod 600 "$DEPLOY_SSH_KEY"
ssh -F /dev/null -i "$DEPLOY_SSH_KEY" -o BatchMode=yes \
  -o IdentitiesOnly=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes \
  -o "UserKnownHostsFile=$SSH_KNOWN_HOSTS" "deploy@$DEPLOY_HOST" \
  "python3 - web '$environment'" < "$(dirname -- "${BASH_SOURCE[0]}")/check-deploy-target.py"
