# 173 자연어 3D GPU Pull 워커

GPU 서버는 NAT 뒤에 있으므로 새 HTTP 서버·FastAPI·개인 VPN·역방향 터널을 만들지 않는다. 워커가 NestJS 내부 API에 먼저 연결해 작업을 한 건씩 가져온다. 배포/실제 GPU 실행은 운영자가 수행한다. 이번 구현 검증은 로컬 대역만 사용한다.

```text
claim → (형태 편집 원본 GET) → run_job → 결과 PUT → complete
  별도 20초 heartbeat + 단계 시작 즉시 heartbeat       ↓
                              WAITING_CPU + outbox → 기존 CPU 워커
```

## 설정과 책임

- 워커 연결 설정은 루트 `.env.example`의 `NL3D_GPU_API_BASE_URL`, `NL3D_GPU_WORKER_TOKEN`, `NL3D_GPU_WORKER_ID`, `NL3D_GPU_WORK_DIR`, 선택 `NL3D_GPU_LOG_FILE`(수집용 로그 파일 절대 경로)를 사용한다. GPU 서버에만 주입한다. API 기본 경로는 `/api/v1`까지이며 끝 슬래시는 제거한다. HTTPS 인증서 검증을 유지하고 사설 CA는 `SSL_CERT_FILE`로만 제공한다.
- 기존 모델 경로·소스·BiRefNet Python·Blender 설정은 [GPU 모듈 README](../../AI/nl3d_gpu/README.md)의 `NL3D_GPU_*` 설정을 따른다. 워커는 클라우드 키·DB·Qwen 키를 사용하지 않는다.
- `CUDA_VISIBLE_DEVICES`가 없으면 시작하지 않는다. 이 SSAFY 공유 서버에서는 **GPU 1번만** 쓴다. 251·252번 세션과 자원을 공유하므로 시작 전 `nvidia-smi`에서 1번이 비었는지 확인하고 다른 세션과 협의한다.
- worker ID는 선택이며 비우면 호스트 이름·PID를 사용한다. 식별용일 뿐이며 인증을 대신하지 않는다.
- 워커는 입력 객체 키를 받지 않는다. NestJS가 작업별 서명 URL을 발급하고, 전송에는 서비스 토큰 없이 지정한 헤더만 보낸다.

## 서비스 토큰 발급·조회·폐기

운영자만 backend 폴더에서 실행한다. 실제 환경값·토큰·서명 URL을 문서·작업 로그·보고서에 붙이지 않는다. 아래 꺾쇠 표시는 운영자가 채울 자리이며 실행할 값이 아니다.

```bash
node --env-file=<승인된 환경파일> -r ts-node/register tools/service-token.ts issue --name <식별용이름> --scope GPU_WORKER --yes --confirm-database <대상DB이름>
node --env-file=<승인된 환경파일> -r ts-node/register tools/service-token.ts list
node --env-file=<승인된 환경파일> -r ts-node/register tools/service-token.ts revoke <발급ID> --yes --confirm-database <대상DB이름>
```

- 실제 발급 평문은 issue의 stdout에 한 번만 표시된다. DB에는 SHA-256만 저장한다. 분실 시 다시 조회할 수 없으므로 폐기·재발급한다. stdout을 공용 실행 로그로 수집하지 않는다.
- list는 이름·공개 ID·범위·폐기 여부만 보여 준다. revoke에는 평문 토큰이 아닌 공개 ID를 사용한다.
- 쓰기는 `--yes`와 DB 이름 일치 확인을 모두 요구한다. 비로컬/운영 DB는 모든 명령에서 `--allow-remote`를 추가해야 한다. 주소·비밀번호는 표시하지 않는다. 이는 운영자의 실수를 줄이는 장치이며 DB 권한을 대신하지 않는다.
- 이 구현에서는 실제 운영/개발 DB에 토큰을 발급하지 않았다. 도구 검증은 일회용 DB에서만 진행한다.

## 시작·종료와 Jupyter 화면의 수명

1. 서버에서 기존 `orinu_alchemy_c` 환경(Python 3.12.6)을 활성화하고 `AI/nl3d_gpu` 폴더로 이동한다.
2. 모델/워커 설정과 토큰을 환경에 주입한다. 토큰을 쉘 명령 이력에 직접 쓰지 않는다. 예를 들어 `read -rs NL3D_GPU_WORKER_TOKEN`으로 입력한 뒤 export한다.
3. `export CUDA_VISIBLE_DEVICES=1` 후 아래 설정 검사를 실행한다.

```bash
python -m nl3d_gpu.worker --check-config
```

이 명령은 형식/필수 키만 확인한다. 네트워크·모델 적재·경로 존재·실제 GPU 사용 가능 여부는 검사하지 않는다.

**tmux 권장:** 새 세션 안에서 `bash run_worker.sh`를 실행하고 세션을 detach한다. Jupyter 탭·터미널 화면을 닫아도 해당 tmux 세션/프로세스가 살아 있는 동안 계속 돈다. `tmux attach`로 돌아가 Ctrl+C를 보내면 새 claim을 중단하고 현재 작업을 마친다.

```bash
tmux new -s nl3d-worker
bash run_worker.sh
# tmux detach: Ctrl+B, D
```

**nohup 대안:** 환경을 주입한 동일 쉘에서 실행한다. stdout에는 워커의 구조화 줄과 라이브러리 출력이 함께 나온다. 수집용 로그는 아래 [작업 로그](#작업-로그)의 `NL3D_GPU_LOG_FILE`을 쓴다.

```bash
nohup bash run_worker.sh > worker.log 2>&1 &
worker_launcher_pid=$!
kill -TERM "$worker_launcher_pid"
```

- 첫 SIGINT/SIGTERM은 현재 작업을 마치고 종료한다. 두 번째는 즉시 종료 절차로 들어가고, 처리되지 않은 점유는 기존 감시기가 복구한다. Cutout은 종료 시 닫는다.
- 셸 스크립트는 신호를 Python 자식에 전달한다. CUDA 종료 코드 75만 3초 뒤 재시작하며 정상 0·설정 오류 2는 반복하지 않는다.
- Jupyter 서버/계정 자체가 종료되거나 GPU VM이 중지되면 tmux/nohup도 작업 실행을 보장하지 않는다. 워커 재시작 후 남은 작업은 NestJS DB·감시기가 판단한다. 기존 로컬 기록만 보고 완료 보고를 재생하지 않는다.
- 일회 시험은 `python -m nl3d_gpu.worker --once`다. 대기 작업이 없으면 바로 끝나고, 있으면 최대 한 건 처리한다. 실제 시작 시에는 기존 모델을 적재하므로 로딩 시간이 필요하다.

## 서버에서 확인할 순서

1. GPU 1번 여유·환경·`--check-config` 확인.
2. 대기열을 비운 상태에서 `--once`를 실행해 claim 204로 정상 종료하는지 확인. 이 단계도 모델 적재는 수행한다.
3. **C1:** GPU 서버에서 작업별 서명 URL PUT/GET이 되는지 운영자가 확인. 서명 URL·토큰은 로그나 보고서에 남기지 않는다. PUT의 Content-Type/Content-Length는 발급 조건과 정확히 맞아야 한다.
4. 작은 생성 1건과 형태 편집 1건을 확인. 형태 편집은 `source.unit`이 GpuJob에 전달되고 complete의 mmPerUnit이 원본 mm 크기를 보존하는지 확인한다.
5. WAITING_CPU 이후 기존 CPU 워커가 SUCCEEDED로 저장하는지와 결과 미리보기/등록(175)을 별도로 확인한다. 실제 카카오 전체 흐름은 176·179 검증이다.

## 장애와 기록

| 상황                                  | 동작                                                                                             |
| ------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 대기 작업 없음                        | 5초 뒤 claim                                                                                     |
| claim 네트워크/5xx/429                | 2·4·8초부터 최대 60초, 작은 흔들림. 성공 시 초기화                                               |
| claim 그 밖 4xx(배포 중 404 등)       | `CLAIM_REJECTED`(ERROR) 후 위와 같은 간격으로 다시 claim. 끄지 않고 `--once`만 2로 종료          |
| API 401·403                           | 설정 오류 2로 종료. 같은 토큰을 무한 재시도하지 않음                                             |
| 취소·404·ATTEMPT_STALE·자기 기한 만료 | 다음 단계/업로드/보고 전에 중단. complete·fail을 보내지 않음                                     |
| 서명 URL 403                          | transfer-urls를 다시 받아 전송                                                                   |
| complete 응답 유실                    | 같은 attempt로 재전송. 보고 직전 하트비트 갱신 후 주기 스레드를 정지해 멱등 보고를 방해하지 않음 |
| GPU_OUTPUT_MISSING                    | 한 번 다시 업로드 후 complete. 다시 누락이면 일시 실패                                           |
| transient fail 응답 유실 뒤 409       | 이미 점유가 풀린 정상 재전송 결과로 보고 버림                                                    |
| CUDA 문맥 오류                        | 안전한 실패를 보고하고 75 종료·모델/사이드카 재시작                                              |

- 자기 기한은 마지막으로 성공한 claim/heartbeat **요청 송신 시각(monotonic)+leaseSeconds**다. 응답 수신 시각이나 서버 벽시계를 기준으로 늦추지 않는다. 하트비트는 20초마다 별도 스레드, 단계 변경 시 즉시 전송한다. 실패 회복은 2·4·8초 간격과 한 회 최대 15초 예산을 사용한다.
- 작업 폴더는 작업/시도별로 분리한다. 성공 폴더는 제거하고 실패·중단 폴더는 최근 20개를 보관한다. 워커가 만든 표시가 없는 폴더는 지우지 않는다. 작업 루트의 `.worker.lock`을 운영체제 파일 잠금으로 독점하므로 같은 루트를 쓰는 워커가 동시에 작업할 수 없다. 다른 루트를 지정하더라도 GPU 1번을 사용하는 워커는 운영자가 하나만 실행한다.
- job.json에는 기하 처리 기록을 남기되 실패 문구는 코드별 고정 문구, traceback은 함수·행 번호로 축약한다. 접속 정보·서명 URL·토큰·예외 원문은 남기지 않는다.
- 읽을 수 있는 작업 ID/attempt가 있는 잘못된 claim은 비일시 GENERATION_FAILED로 보고한다. 식별자도 읽을 수 없으면 실행하지 않고 내용 없이 INVALID_CLAIM만 남기며 서버 감시기의 복구를 기다린다.

## 작업 로그

`worker_files.log_event`가 한 줄 JSON을 표준 출력에 찍는다. `NL3D_GPU_LOG_FILE`(절대 경로)을 주면 같은 줄을 그 파일에도 쓴다. 파일에는 이 구조화 줄만 들어가고, 10MB가 차면 `.1`~`.5`로 넘겨 최대 6개 파일을 둔다. 중앙 로그 수집기는 이 파일만 읽는다. 표준 출력(`worker.log`·tmux 화면)에는 torch·diffusers 경고와 진행 막대가 섞이므로 수집하지 않는다. 작업 폴더의 `cutout_*.log`(사이드카 예외 원문)와 `job.json`도 수집하지 않는다.

```text
{"say": "3D 만들기 시작 · 42.1초째", "time": "2026-11-20T14:03:21+0900", "level": "INFO", "jobId": "mjb_…", "attempt": "0a1b2c3d", "stage": "BUILDING_3D", "result": "RUNNING", "seconds": 42.1}
{"say": "말로 만들기 GPU 작업 실패 · 3D 만들기 단계 · GPU 메모리 부족 · 51.3초 · 시도가 남았으면 서버가 다시 맡김", "time": "…", "level": "ERROR", …, "result": "FAILED", "code": "OUT_OF_MEMORY", "transient": true}
```

| 키                     | 뜻                                                                                              |
| ---------------------- | ----------------------------------------------------------------------------------------------- |
| `say`                  | 맨 앞. 운영자가 읽는 한국어 설명(`log_korean.py` 고정 표). 표에 없는 `result`면 키가 없다       |
| `time`                 | 서버 시간대가 붙은 시각(`2026-11-12T14:03:21+0900`)                                             |
| `level`                | `INFO` · `WARN` · `ERROR`(`result`로 정한다)                                                    |
| `jobId` · `attempt`    | 검증한 작업 ID, 시도 ID 앞 8자. 작업과 무관한 줄은 빈 문자열                                    |
| `stage`                | 계약 단계 이름 또는 `null`                                                                      |
| `result`               | 아래 표의 사건 이름. 목록에 없으면 `UNKNOWN`                                                    |
| `seconds`              | 작업을 받은 뒤 **누적** 초                                                                      |
| `timing`               | 마지막 `SUCCEEDED` · `FAILED` · `RESTART` 줄에만, 끝난 모델 단계별 초                           |
| `code` · `transient`   | 실패 줄에만. `GENERATION_FAILED` · `SOURCE_UNREADABLE` · `OUT_OF_MEMORY` · `CUDA_ERROR` 중 하나 |
| `httpStatus` · `error` | 전송·보고 오류의 HTTP 상태 숫자와 예외 종류 이름. 응답 본문 코드·예외 문구는 넣지 않는다        |
| 그 밖                  | `kind`, `reason`(중단 이유), `retry`, `loadSeconds`, `exitCode`, 메시 경고 숫자                 |

| 수준  | `result`                                                                                                                                                                                  |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| INFO  | `WORKER_STARTED` · `CLAIMED` · `RUNNING`(단계 시작, 원본 내려받기·결과 올리기 포함) · `SUCCEEDED`(완료 보고까지 끝남) · `WORKER_STOPPED`                                                  |
| WARN  | `STOPPED`(취소·점유 상실) · `RESTART`(CUDA 오류, 75 종료) · `CLAIM_RETRY` · `REPORT_UNCERTAIN` · `RECORD_WRITE_FAILED` · `CLEANUP_FAILED` · `CUTOUT_CLOSE_FAILED` · `BAKE_REMESH_WARNING` |
| ERROR | `FAILED` · `INVALID_CLAIM` · `CLAIM_REJECTED` · `AUTH_REJECTED` · `WORKER_FAILED`(시작 또는 실행 중 예외)                                                                                 |

- 작업 한 건은 `CLAIMED → RUNNING(단계마다) → SUCCEEDED` 또는 `… → FAILED`로 끝난다. 실패 줄은 서버 보고 전에 남겨 보고가 실패해도 원래 코드가 남는다. 이때 보고 실패가 `FAILED`(`error: ApiError`) 한 줄로 더 남을 수 있다.
- 추가 키의 값은 숫자·참거짓과 `[A-Za-z0-9_.:-]` 64자 이하 글자만 남기고 나머지는 버린다. 프롬프트·서명 URL·토큰·주소·예외 문구는 넣지 않는다.
- `say`는 이렇게 걸러진 값과 고정 문구로만 만든다. 나머지 키는 그대로라 `result`·`stage`로 찾는 조회는 바뀌지 않는다. Grafana에서는 `| json | line_format "{{.say}}"`로 한국어만 볼 수 있다.
- `BAKE_REMESH_WARNING`은 굽기 함수에서 찍어 작업 ID가 비어 있다. 바로 앞의 `BAKING` 줄로 작업을 찾는다.
- `run_worker.sh`의 재시작 줄(`PROCESS_RESTARTING`)은 표준 출력에만 나온다. 파일에는 직전 프로세스의 `WORKER_STOPPED`(`exitCode: 75`)와 다음 `WORKER_STARTED`가 남는다.

## 로컬 시험의 범위

`AI/nl3d_gpu/tests/test_worker.py`는 표준 라이브러리 HTTP 서버와 기존 가짜 GPU 부품으로 전송·점유·복구를 시험한다. `backend/test/gpu-worker-pull.e2e-spec.ts`는 실제 Nest 앱·인증·일회용 DB·Python Pull 워커·실제 GLB/STL 및 기존 CPU 워커를 사용한다. 모델만 가짜이며 운영 코드에 가짜 모드 옵션은 없다.

로컬 S3 대역은 서명 자체를 검사하지 않는다. PUT의 형식·크기 헤더는 Python HTTP 시험에서 확인하고 기존 실제 로컬 S3 시험을 함께 실행한다. 실제 GPU 성능·공유 자원·모델 품질·클라우드 방화벽·서명 URL 연결 성공은 서버 운영자가 검증해야 한다.
