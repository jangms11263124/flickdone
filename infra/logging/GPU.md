# GPU 워커 로그 수집

Linux x86_64의 워커 실행 계정으로 Alloy v1.21.3을 실행한다.
수집 파일은 `worker.jsonl`이며 JSON 로그에 원래 시간이 유지된다. Loki에는 수집 시각으로 저장한다.
파일 교체는 원본 파일 경로의 rename/create 방식을 따라간다. `.1`~`.5`는 별도 수집하지 않는다.
수집기가 꺼진 동안 회전·삭제된 파일은 누락될 수 있다. `data/`에 읽기 위치를 보존한다.

## 설치

Alloy가 이미 설치돼 있으면 아래 다운로드 단계는 건너뛰고 기존 실행 파일의 절대 경로를 `ALLOY_BIN`에 지정한다.

전달받은 `gpu.alloy`, `run-gpu-collector.sh`를 `~/d110-gpu-collector`에 둔다.
인프라 담당자가 별도로 전달한 비밀번호 파일은 `secrets/loki-password`에 저장한다.
디렉터리는 700, 비밀번호 파일은 600으로 설정한다.

```bash
mkdir -p ~/d110-gpu-collector/secrets
chmod 700 ~/d110-gpu-collector ~/d110-gpu-collector/secrets
cd ~/d110-gpu-collector
curl -fLO https://github.com/grafana/alloy/releases/download/v1.21.3/alloy-linux-amd64.zip
curl -fLO https://github.com/grafana/alloy/releases/download/v1.21.3/SHA256SUMS
grep ' alloy-linux-amd64.zip$' SHA256SUMS > alloy.sha256
test -s alloy.sha256 && sha256sum -c alloy.sha256
unzip alloy-linux-amd64.zip
chmod 700 alloy-linux-amd64
chmod 600 secrets/loki-password
tmux new -s gpu-logs
```

tmux 안에서 전달받은 HTTPS 전송 주소를 설정하고 실행한다.

```bash
export LOKI_PUSH_URL='https://<전달받은 호스트>/gpu-logs/loki/api/v1/push'
export ALLOY_BIN="$HOME/d110-gpu-collector/alloy-linux-amd64"
bash run-gpu-collector.sh
```

`Ctrl+B`, `D`로 분리하고 `tmux attach -t gpu-logs`로 다시 확인한다.
중지는 tmux 안에서 `Ctrl+C`를 누른다. GPU 워커와 수집기는 각자의 세션을 사용한다.
계정 세션이 종료되거나 서버가 재시작된 뒤에는 수집기를 다시 실행한다.

## 수신 확인

GPU 담당자가 확인용 로그를 남긴 뒤 Grafana에서 조회한다.

```logql
{environment="dev",server="ssafy-gpu",service="nl3d-gpu-worker"} |= "COLLECTOR_TEST"
```

이 설정의 라벨은 Dev 전용이다. 연결 백엔드가 바뀌면 수집기를 중지하고 환경 라벨도 맞춘다.
작업 ID는 JSON 본문에서 조회한다. 전송 비밀번호는 공개 MR·채팅에 붙여 넣지 않는다.
중앙 게이트웨이에서는 GPU 계정에 POST `/gpu-logs/loki/api/v1/push`만 허용하고,
인증 후 `/loki/api/v1/push`로 전달한다. 전용 인증 블록은 계정 파일 내용과 무관하게 유지한다.

## 중앙 수신 설정

중앙 서버의 `secrets/gpu-logs-auth.caddy`에 `ssafy-gpu <bcrypt 해시>` 한 줄을 저장하고 권한을 600으로 설정한다.
비밀번호는 수집기에 별도로 전달한다. 계정 파일을 비워도 인증 요구는 유지된다.
`compose.yml`의 gateway가 이 파일을 읽으며, Caddyfile의 GPU 전용 경로에서 인증 후 Loki로 전달한다.
기존 중앙 서버에도 파일을 먼저 준비한 다음 gateway를 재생성한다.
`LOGS_DOMAIN`과 선택 항목 `GRAFANA_DOMAIN` 양쪽에서 같은 수신 경로를 제공한다.

기본 로그 파일은 `$HOME/WORKER/nl3d/logs/worker.jsonl`이다. 다른 위치는 `GPU_LOG_FILE`로 지정한다.
서비스 로그 대시보드의 오류 검색은 본문 텍스트도 검색한다. WARN 로그의 `CUDA_ERROR`도 검색 결과에 포함될 수 있다.
