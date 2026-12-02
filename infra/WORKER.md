# CPU 워커 배포

형상 분석 `analysis_worker`와 자연어 3D 후처리 `nl3d_worker`를 같은 Python 3.12 이미지의
별도 컨테이너로 실행한다. GPU 워커와 Qwen 해석 서버는 이 배포에 포함하지 않는다.

## 먼저 준비할 것

- 환경별 워커 배포 계정: Docker 실행 권한, 자기 홈의 `d110-worker-deploy` 읽기·쓰기 권한
- 같은 환경 웹 서버를 통한 SSH ProxyJump 허용과 워커 SSH 접근 허용
- GitLab Protected 변수: `DEV_WORKER_DEPLOY_HOST`, `DEV_WORKER_DEPLOY_USER`,
  `QA_WORKER_DEPLOY_HOST`, `QA_WORKER_DEPLOY_USER`
- Protected File 변수: `DEV_WORKER_DEPLOY_SSH_KEY`, `QA_WORKER_DEPLOY_SSH_KEY`
- 기존 `SSH_KNOWN_HOSTS`에 신뢰하는 경로로 확인한 두 워커 호스트 공개키 추가
- 각 워커 배포 계정 홈의 `d110-worker-deploy/analysis.env`, `nl3d.env` (권한 600)

웹 배포 키와 워커 배포 키는 구분한다. CI는 키를 출력하거나 서버 환경파일을 덮어쓰지 않는다.
환경파일과 연결 검증이 끝난 환경에서만 실제 작업 소비를 시작한다.

## 기업에 요청할 Pub/Sub 정보

Dev·QA 각각 아래 두 작업의 토픽과 Pull 구독을 분리한다. 총 토픽 4개·구독 4개이며,
현재 GPU 워커는 백엔드 HTTPS Pull 방식이므로 GPU용 토픽을 추가하지 않는다.

| 용도                 | 백엔드 발행 설정            | 워커 수신 설정                     |
| -------------------- | --------------------------- | ---------------------------------- |
| 형상 분석            | `PUBSUB_TOPIC_ID`           | `PUBSUB_SUBSCRIPTION_ID`           |
| 자연어 3D CPU 후처리 | `PUBSUB_MODEL_JOB_TOPIC_ID` | `PUBSUB_MODEL_JOB_SUBSCRIPTION_ID` |

공통으로 `PUBSUB_ENDPOINT`와 `PUBSUB_ACCESS_KEY`·`PUBSUB_SECRET_KEY`가 필요하다.
endpoint는 코드가 `/v2`를 붙이므로 경로 없는 기본 HTTPS 주소여야 한다.
토픽·구독은 표시 이름이 아닌 API에서 사용하는 ID를 요청한다.
백엔드에는 해당 환경의 두 토픽 Publish 권한, 각 워커에는 해당 구독 Pull·ACK 권한이 필요하다.
환경파일은 분리하므로 동일한 변수명에 역할별 다른 키를 넣을 수 있다.
현재 코드의 인증 방식과 호환되는지 기업에서 확인받고, 보관 기간·ACK 제한 시간·재전달 정책과
접근 허용 상태도 함께 받는다. 키는 보안 채널 또는 GitLab Protected 변수로 전달받는다.

## 환경파일

두 파일 공통: `DATABASE_URL`, `STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_BUCKET`,
`STORAGE_ACCESS_KEY`, `STORAGE_SECRET_KEY`, `PUBSUB_ENDPOINT`, `PUBSUB_ACCESS_KEY`, `PUBSUB_SECRET_KEY`.
스토리지에는 환경에 맞는 **워커용** 키와 일반 버킷명을 사용한다.

`analysis.env`에는 `PUBSUB_SUBSCRIPTION_ID`, `WORKER_ANALYZER`, `WORKER_ANALYZER_VERSION`을 넣는다.
분석 모듈은 `analysis_worker.mesh_analyzer:analyze`이며 버전은 배포할 커밋의 `.env.example` 및
백엔드 요청 버전과 맞춘다. 이 문서의 고정 버전 번호를 복사하지 않는다.

`nl3d.env`에는 별도 `PUBSUB_MODEL_JOB_SUBSCRIPTION_ID`를 넣는다.
선택 항목은 `NL3D_WORKER_ATTEMPT_SECONDS`(기본 600), `NL3D_WORKER_RSS_LIMIT_MIB`(기본·최대 7168)다.
서버 주소·비밀값이 들어간 실제 환경파일은 저장소에 넣지 않는다.

## 실행 순서

1. [웹 배포](WEB.md)의 DB 승인 및 앱 배포가 성공한 하위 파이프라인을 연다.
2. 같은 하위 파이프라인의 `deploy-cpu-workers`를 수동 실행한다.
3. 현재 웹 배포 번호가 일치하는지 확인한 후 CPU 이미지 한 개를 빌드·압축·전송한다.
   Dev는 워커 서버의 7GiB 사전 검사 전에 오래된 `d110-cpu-worker` 이미지 태그를 정리한다.
   배포 예정 태그와 `worker.compose.env`의 현재 이미지, 모든 컨테이너가 참조하는 이미지 ID를 보존한다.
   기존 배포 잠금과 과거 배포 번호 검사를 적용하며 정리 실패 시 빌드를 시작하지 않는다.
   모든 웹 배포마다 무거운 워커 이미지를 만들지는 않는다.
4. 서버에서 체크섬과 두 워커의 `--check-config`를 검증한 뒤 두 컨테이너를 갱신한다.
   설정 오류는 기존 워커 교체 전에 중단한다. 이미 시도한 릴리스는 새 파이프라인으로 다시 준비한다.
5. 컨테이너 실행 상태를 확인한다. 이것만으로 DB·Pub/Sub·Storage 연동 성공을 보장하지 않는다.
   각 작업을 실제 한 건씩 발행해 결과 저장·ACK·재전달 처리를 별도로 확인한다.

워커 배포 실패 시 이전 이미지 설정을 복원한다. 최초 배포 실패는 새 워커를 중단한다.
작업 중인 컨테이너의 종료를 기다릴 수 있어 배포가 느릴 수 있다. 형상 분석 16분, CPU 후처리
11분의 종료 유예를 두며 강제 종료·OOM 후 작업 복구는 기존 DB lease/재시도 로직을 따른다.

메모리 제한은 컨테이너 형상 분석 5GiB·후처리 8GiB다. 그 안에서 실제 계산을 하는 자식 프로세스 RSS
상한은 형상 분석 5GiB(단독 실행, 동시 실행 2건은 각 2GiB), 후처리 7GiB(부모 프로세스 몫 약 1GiB)다.
후처리는 큰 모양의 키링 구멍 찾기가 약 6GiB를 쓴 기록이 있다(`docs/ai/212-nl3d-cpu-stage.md`).
2026-11-20 워커 VM 1대 실측은 4 vCPU·메모리 15GiB(평소 사용 1GiB)·디스크 100GB다.
두 컨테이너 한도 합은 13GiB라, 두 작업이 동시에 최대치를 쓰면 OS·Docker·로그 수집기 몫이 2GiB 남짓이다.
호스트 메모리 부족이 나면 한도를 다시 낮춘다.
실제 복합 작업의 RSS·디스크 여유·실행 시간은 배포 서버에서 측정해야 한다. 무거운 의존성 때문에
Runner 빌드 디스크와 메모리도 확인한다.
외부 포트를 열지 않고 워커가 Pub/Sub·DB·Storage에 나가는 연결을 사용한다.

## 검증

```bash
docker build --progress=plain -f backend/worker/Dockerfile -t d110-cpu-worker:check .
python3 infra/scripts/test-deploy-worker.py
python3 infra/scripts/test-create-rollout.py
```

Dockerfile은 실제 분석 모듈과 Open3D 등의 import까지 확인한다. 배포 회귀 테스트는 Docker를
모의 처리하며 실제 클라우드 접속·작업 처리·메모리 교정 결과가 아니다.

2026-11-05 로컬 검증: 이미지 빌드·모듈 import 성공, 실행 사용자 `worker` 확인,
네트워크를 끈 컨테이너에서 두 진입점의 시험 설정 검사와 Compose 설정 검사를 통과했다.
Linux에서 워커 배포 모의 회귀 6건·하위 파이프라인 규칙 4건을 통과했고,
기본 CI와 생성된 하위 CI 모두 GitLab CI Lint에서 오류·경고가 없었다.
실제 SSH 워커 배포·Pub/Sub 작업 처리는 환경파일·키 등록 후 검증해야 한다.

## 임시 로컬 모드에서 Pub/Sub로 전환

1. GitLab의 `D110_PUBSUB_ACCESS_KEY_ID`와 `D110_PUBSUB_SECRET_ACCESS_KEY`를 각각
   서버의 `PUBSUB_ACCESS_KEY`, `PUBSUB_SECRET_KEY`에 대응시킨다. GitLab 변수 등록만으로
   서버 환경파일이 갱신되지는 않는다. 키 원문을 로그나 Git에 남기지 않는다.
2. 백엔드에는 두 토픽 ID, 워커에는 각 구독 ID를 설정한다. 이름 대신 API ID를 사용한다.
   워커의 `DATABASE_URL`은 컨테이너에서 접근 가능한 DB 사설 주소여야 한다.
   임시 로컬 모드의 `127.0.0.1` 터널 주소를 정식 Compose에 복사하지 않는다.
3. 먼저 별도 `.pending` 파일로 두 워커의 설정과 실제 연결을 검증한다.
   `--check-config` 통과만으로 실제 DB·Storage·Pub/Sub 연결을 보장하지 않는다.
4. 전환 시간을 정한 뒤 임시 `--mode local` 워커를 정상 종료한다. 기존 작업이 끝났는지
   확인하고, 검증한 파일을 `analysis.env`, `nl3d.env`에 권한 600으로 배치한다.
   정식 배포는 임시 로컬 모드 Compose 프로젝트를 자동으로 종료하지 않는다.
5. 백엔드에 발행 설정을 반영하고 같은 배포의 `deploy-cpu-workers`를 실행한다.
   형상 분석·CPU 후처리를 각각 한 건 완료한 뒤 임시 DB 터널을 정리한다.
   실패하면 새 소비자를 중지하고 기존 설정과 로컬 모드로 복구한다.

현재 구독 ACK 제한은 600초다. CPU 워커는 DB heartbeat마다 확인해 약 300초 간격으로
ACK 대기 시간을 연장하고, 재발급된 ACK ID로 최종 ACK한다. 통신 오류·HTTP 429·5xx는
다음 heartbeat에서 재시도하며 DB heartbeat를 유지한다. 수신 또는 마지막 갱신 요청 시작부터
540초가 지나도록 회복하지 못하거나 인증·응답 검증에 실패하면 작업을 중단한다.
갱신 재시도·실패·안전 기한 초과는 비밀값 없는 별도 로그 코드로 구분한다. 분석 워커는 DB 점유 직후
ACK하므로 측정 중 Pub/Sub 연장을 하지 않는다. 구독 제한을 변경하면 이 갱신 간격도 함께 검토한다.
