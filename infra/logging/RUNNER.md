# Runner 자원 수집

Runner가 빌드 중이 아닐 때도 CPU·메모리·디스크를 30초마다 기존 중앙 Prometheus로 전송한다.
로그·앱 컨테이너·Docker 캐시는 수집하거나 변경하지 않는다. 디스크 정리와 빌드 최소 7GiB 기준은 기존 스크립트가 담당한다.

## 적용 전에 확인할 권한

수집기는 UID 473로 실행하고 `/proc`, `/sys`, `/`를 읽기 전용으로 마운트한다.
privileged·host PID·host network·Docker 소켓·공개 포트는 사용하지 않지만,
해당 UID가 읽을 수 있는 호스트 파일에 접근하므로 호스트 읽기 권한을 승인받은 뒤 적용해야 한다.
별도 초기화 컨테이너만 root와 CHOWN 권한으로 WAL 볼륨·비밀번호 파일 소유권을 UID 473로 맞춘다.
초기화 컨테이너에는 호스트 루트·proc·sys 마운트와 네트워크가 없다.
수집기 설정은 파일 내용이나 환경변수를 메트릭으로 내보내지 않는다.
전송 비밀번호를 Runner에 추가 저장하는 것도 새 대상에 대한 승인이 필요하다.

Runner는 Shell executor이며 CI 작업도 Docker를 실행할 수 있으므로, 다른 CI 작업에서
수집기 안의 전송 비밀번호에 접근할 수 있다. 이 비밀번호는 Runner 전용 메트릭 전송 인증이며
Grafana 관리자·DB·Storage 인증 정보를 대신 저장하면 안 된다.
Dev·QA의 collector 비밀번호와 분리해 Runner 인증만 회수할 수 있다.
다만 전용 경로도 동일한 Prometheus 쓰기 API로 전달하므로 메트릭 라벨 위조 자체를 막지는 못한다.
MR 검증 Runner와 보호 배포 Runner 권한 분리는 S15P31D110-268에서 별도로 다룬다.

## GitLab 변수

| 변수 | 유형 | 보호·마스킹 | 값 |
| --- | --- | --- | --- |
| RUNNER_METRICS_WRITE_URL | Variable | Protected, Masked 해제 | 중앙 서버의 HTTPS `/runner-metrics/api/v1/write` 주소 |
| RUNNER_METRICS_PASSWORD | File | Protected·Masked | Runner 전용 `runner-metrics` 사용자 비밀번호 |

비밀번호를 채팅이나 MR에 넣지 않는다. 설치 작업은 파일 내용이나 Compose 전체 설정을 출력하지 않는다.
서버에는 `~/d110-runner-metrics/secrets/metrics-password`로 저장한다(디렉터리 700, 파일 600·UID 473 소유).
이 경로는 빌드 작업 디렉터리 밖에 있으므로 GitLab의 작업 종료 청소 뒤에도 유지된다.

## 설치·갱신

1. 중앙 서버에 `secrets/runner-metrics-auth.caddy`를 먼저 준비한다(권한 600).
   `runner-metrics <bcrypt 해시>` 한 줄만 넣는다. `basic_auth` 블록은 본문 Caddyfile에 유지한다.
   비밀번호는 터미널의 `caddy hash-password` 대화형 입력으로 해시를 만들며 명령 인자로 넣지 않는다.
   파일이 없으면 설정 적용이 실패하고, 비어 있으면 모든 Runner 쓰기 요청을 401로 거절한다.
   이전 블록 형식에서 바꿀 때는 계정 파일과 Caddyfile을 함께 수정한 뒤 검증·재로드한다.
   중앙 Compose·Caddy 설정을 검증·적용한 뒤 위 권한 승인과 GitLab 변수 등록을 마친다.
2. 변경 MR을 develop에 머지한다.
3. 보호된 develop 파이프라인에서 `runner-metrics-setup` 수동 작업을 실행한다.
4. 중앙 Prometheus에서 아래 질의를 확인한다. 설치 작업 성공만으로 전송 정상이라고 판단하지 않는다.

```promql
up{job="node",environment="monitoring",server="runner"}
time() - timestamp(node_memory_MemTotal_bytes{environment="monitoring",server="runner"})
node_filesystem_avail_bytes{environment="monitoring",server="runner",mountpoint="/"} / 1024^3
```

up=1이고 마지막 표본 나이가 약 60초 이내인지 확인한다. 실제 Runner의 `df` 결과와 디스크 수치도 대조한다.
기존 Runner 확인 작업은 수집기 설치 여부와 무관하게 계속 실행된다.
수집기는 최대 192MiB·CPU 0.15코어를 사용하며 WAL은 10분을 넘는 미전송 데이터를 버린다.
`hostname: runner`로 컨테이너 재생성 뒤에도 instance 라벨을 고정한다.
WAL 10분 설정은 디스크 크기의 하드 상한이 아니며 세그먼트·체크포인트 공간이 추가로 필요하다.

## MR 회귀 시험

`infra-check`는 수집기 Compose·설정만 바뀐 MR에서도 실행한다.
`test-runner-metrics-integration.sh`는 비루트 Docker 사용자로 실제 설치 스크립트를 실행한다.
시험 전용 프로젝트·비밀번호·볼륨을 쓰고 호스트 proc·sys·루트 대신 빈 fixture를 마운트한다.
Docker 호출은 Bash 함수로 주입하므로 임시 경로가 noexec여도 동작하며, 별도로 Compose 프로젝트 이름도 고정한다.
네트워크는 끄고 끝나면 시험 컨테이너·볼륨·파일만 삭제한다.
초기화 컨테이너는 실제 이미지의 제한된 root 권한을 유지하며 `/data`에서 볼륨 소유권을 맞춘다.

## 중지 및 제거

Runner에서 다음을 실행한다. SSH 접근이 없으면 기업 담당자에게 같은 명령으로 중지를 요청한다.

```bash
docker compose --project-directory "$HOME/d110-runner-metrics" \
  -f "$HOME/d110-runner-metrics/runner-metrics.compose.yml" stop metrics
```

완전히 철회할 때는 동일 Compose의 `down`으로 호스트 마운트를 제거한다.
비밀번호 파일은 승인된 절차로 삭제하고 더 이상 쓰지 않는 GitLab 변수도 삭제한다.
`down -v`는 WAL을 삭제하므로 의도한 경우에만 사용한다. 앱·빌드 이미지와 다른 볼륨은 삭제하지 않는다.

## 화면·알림 연결

실제 표본 도착을 확인한 뒤 `dashboards/runner-overview.json`과 `configure-alerts.py --apply`를 적용한다.
서비스 현황판 상단의 **Runner 현황** 링크에서 CPU·메모리·Swap·디스크·수집 상태를 별도로 확인한다.
7GiB 미만이 2분 지속되면 위험 경보가 발생하며 Mattermost의 기존 수신처를 사용한다.
7GiB 이상은 디스크 정상 범위로 표시한다. 12GiB는 Runner 캐시 정리 목표이며 다운로드 캐시를 우선 보존한다.
정리는 이미지 빌드 직전과 끝난 뒤(`--reclaim`)에 실행해, 빌드가 남긴 캐시로 빌드 사이 여유가 7GiB 아래에 머물지 않게 한다.
수집 실패·120초 이상 표본 지연·시계열 없음이 2분 지속돼도 알린다. 자동 정리·빌드 허용 기준은 바꾸지 않는다.
수집 전부터 알림을 활성화하면 시계열 없음 경보가 발생하므로 표본 도착을 먼저 확인한다.
