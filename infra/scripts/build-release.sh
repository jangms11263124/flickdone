#!/usr/bin/env bash
set -euo pipefail
umask 027

[[ $# -le 1 ]] || exit 2
release_pipeline=${1-${CI_PIPELINE_ID:-}}
[[ $release_pipeline =~ ^[0-9]{1,18}$ ]] || exit 2
[[ ${CI_COMMIT_REF_PROTECTED:-} == true ]] || exit 2
[[ ${CI_COMMIT_SHA:-} =~ ^[0-9a-f]{40}$ && ${CI_PIPELINE_ID:-} =~ ^[0-9]+$ ]] || exit 2
if [[ -n ${CI_COMMIT_TAG:-} ]]; then
  [[ $CI_COMMIT_TAG =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || exit 2
  git fetch --depth=1 origin main
  [[ $(git rev-parse FETCH_HEAD) == "$CI_COMMIT_SHA" ]] || exit 1
else
  [[ ${CI_COMMIT_BRANCH:-} == develop ]] || exit 2
fi
image_tag=${CI_COMMIT_TAG:-$CI_COMMIT_SHORT_SHA}
image_tag=${image_tag#v}
[[ $image_tag =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,127}$ ]] || exit 2
python3 infra/scripts/maintain-runner-storage.py --require-free
image_dir="$HOME/d110-images/$CI_COMMIT_SHA/$release_pipeline"
install -d -m 2750 "$image_dir"
for image in backend backend-migration frontend; do
  dockerfile=backend/Dockerfile
  target=()
  if [[ $image == frontend ]]; then dockerfile=frontend/Dockerfile; fi
  if [[ $image == backend-migration ]]; then target=(--target migration); fi
  docker build --progress=plain --build-arg PNPM_CACHE_SCOPE=protected \
    "${target[@]}" -f "$dockerfile" -t "d110-$image:$image_tag" .
  if [[ $image == backend-migration ]]; then
    docker run --rm --network none \
      --mount "type=bind,source=$PWD/backend/tools/migration-plan.test.cjs,target=/app/backend/tools/migration-plan.test.cjs,readonly" \
      --entrypoint node "d110-$image:$image_tag" --test tools/migration-plan.test.cjs
  fi
  docker save "d110-$image:$image_tag" | gzip > "$image_dir/$image-image.tar.gz.partial"
  mv -- "$image_dir/$image-image.tar.gz.partial" "$image_dir/$image-image.tar.gz"
  gzip -t "$image_dir/$image-image.tar.gz"
  (cd -- "$image_dir" && sha256sum "$image-image.tar.gz" > "$image-image.tar.gz.sha256")
  printf '%s\n' "d110-$image:$image_tag" > "$image_dir/$image-image.txt"
  docker image rm "d110-$image:$image_tag"
done
echo "Saved image files to $image_dir"
