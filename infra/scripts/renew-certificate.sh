#!/usr/bin/env bash
set -euo pipefail

# 서버에서: sudo bash infra/scripts/renew-certificate.sh <인증서 이름> <Compose 입력 파일>
if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <certificate-name> <compose-env-file>" >&2
  exit 2
fi

certificate_name=$1
compose_env_file=$2
deploy_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
cd -- "$deploy_dir"

if [[ ! -f "$compose_env_file" ]]; then
  echo "Compose input file is missing." >&2
  exit 1
fi

for directory in www conf work logs; do
  if [[ ! -d "infra/certbot/$directory" ]]; then
    echo "Certbot directory is missing: $directory" >&2
    exit 1
  fi
done

docker run --rm --pull never --name d110-certbot \
  -v "$deploy_dir/infra/certbot/www:/var/www/certbot" \
  -v "$deploy_dir/infra/certbot/conf:/etc/letsencrypt" \
  -v "$deploy_dir/infra/certbot/work:/var/lib/letsencrypt" \
  -v "$deploy_dir/infra/certbot/logs:/var/log/letsencrypt" \
  certbot/certbot:v5.8.0 renew \
  --cert-name "$certificate_name" --non-interactive --quiet

compose=(docker compose --env-file "$compose_env_file"
  -f infra/compose.base.yml -f infra/compose.server.yml)

"${compose[@]}" exec -T nginx nginx -t
"${compose[@]}" exec -T nginx nginx -s reload
