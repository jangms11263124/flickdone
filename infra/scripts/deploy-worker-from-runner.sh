#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 2 && $1 =~ ^(dev|qa)$ && $2 =~ ^[0-9]{1,18}$ ]] || exit 2
environment=$1
release_pipeline=$2
[[ ${CI_COMMIT_REF_PROTECTED:-} == true && ${CI_COMMIT_SHA:-} =~ ^[0-9a-f]{40}$ ]] || exit 2
[[ ${DEPLOY_HOST:-} =~ ^[a-zA-Z0-9.-]+$ && ${WORKER_DEPLOY_HOST:-} =~ ^[a-zA-Z0-9.-]+$ ]] || exit 2
[[ ${WORKER_DEPLOY_USER:-} =~ ^[a-z_][a-z0-9_-]*$ ]] || exit 2
for file in "${DEPLOY_SSH_KEY:-}" "${WORKER_DEPLOY_SSH_KEY:-}" "${SSH_KNOWN_HOSTS:-}"; do
  [[ $file =~ ^/[a-zA-Z0-9_./-]+$ && -f $file ]] || exit 2
done
if [[ $environment == qa ]]; then
  [[ ${CI_COMMIT_TAG:-} =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
  git fetch --depth=1 origin main
  [[ $(git rev-parse FETCH_HEAD) == "$CI_COMMIT_SHA" ]] || exit 1
else
  [[ ${CI_COMMIT_BRANCH:-} == develop ]] || exit 2
fi
image_tag=${CI_COMMIT_TAG:-$CI_COMMIT_SHORT_SHA}
image_tag=${image_tag#v}
[[ $image_tag =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || exit 2
chmod 600 "$DEPLOY_SSH_KEY" "$WORKER_DEPLOY_SSH_KEY"
ssh_config=$(mktemp)
trap 'rm -f "$ssh_config"' EXIT
cat > "$ssh_config" <<EOF
Host jump
  HostName $DEPLOY_HOST
  User deploy
  IdentityFile $DEPLOY_SSH_KEY
Host worker
  HostName $WORKER_DEPLOY_HOST
  User $WORKER_DEPLOY_USER
  IdentityFile $WORKER_DEPLOY_SSH_KEY
  ProxyJump jump
Host *
  BatchMode yes
  IdentitiesOnly yes
  StrictHostKeyChecking yes
  UserKnownHostsFile $SSH_KNOWN_HOSTS
  ConnectTimeout 10
EOF
# The app job verified/applied the matching schema before this optional worker job.
ssh -F "$ssh_config" jump "test \"\$(cat d110-deploy/.deployed-pipeline)\" = '$release_pipeline'"
if [[ $environment == dev ]]; then
  ssh -F "$ssh_config" worker "python3 - worker '$image_tag' '$release_pipeline'" \
    < "$(dirname -- "${BASH_SOURCE[0]}")/cleanup-deploy-images.py"
fi
ssh -F "$ssh_config" worker "python3 - worker '$environment'" \
  < "$(dirname -- "${BASH_SOURCE[0]}")/check-deploy-target.py"
image_dir="$HOME/d110-images/$CI_COMMIT_SHA/$release_pipeline/worker"
python3 infra/scripts/maintain-runner-storage.py --require-free
mkdir -p "$image_dir"
# 끝난 뒤 정리(--reclaim)는 실패해도 배포 결과를 바꾸지 않는다. 흡수하지 않으면 docker buildx prune 실패가
# 성공한 워커 배포를 실패로, 실패한 배포를 다른 코드로 만든다 (after_script와 같은 원칙, MR !452 리뷰)
trap 'rm -f "$ssh_config"; python3 infra/scripts/maintain-runner-storage.py --reclaim || echo "Runner 정리 실패(배포 결과와 무관)" >&2' EXIT
docker build --progress=plain --build-arg PIP_CACHE_SCOPE=protected \
  -f backend/worker/Dockerfile -t "d110-cpu-worker:$image_tag" .
docker save "d110-cpu-worker:$image_tag" | gzip > "$image_dir/cpu-worker-image.tar.gz.partial"
mv "$image_dir/cpu-worker-image.tar.gz.partial" "$image_dir/cpu-worker-image.tar.gz"
gzip -t "$image_dir/cpu-worker-image.tar.gz"
(cd -- "$image_dir" && sha256sum cpu-worker-image.tar.gz > cpu-worker-image.tar.gz.sha256)
printf 'd110-cpu-worker:%s\n' "$image_tag" > "$image_dir/cpu-worker-image.txt"
docker image rm "d110-cpu-worker:$image_tag"
remote_dir="d110-worker-deploy/releases/$CI_COMMIT_SHA/$release_pipeline"
ssh -F "$ssh_config" worker "mkdir -p '$remote_dir'"
scp -F "$ssh_config" "$image_dir/cpu-worker-image.tar.gz" \
  "$image_dir/cpu-worker-image.tar.gz.sha256" "$image_dir/cpu-worker-image.txt" \
  infra/compose.worker.yml infra/scripts/deploy-worker-release.sh "worker:$remote_dir/"
ssh -F "$ssh_config" jump "test \"\$(cat d110-deploy/.deployed-pipeline)\" = '$release_pipeline'"
ssh -F "$ssh_config" worker "bash '$remote_dir/deploy-worker-release.sh' '$image_tag' '$release_pipeline'"
