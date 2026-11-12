# 서버·서비스 자원 모니터링

중앙 Prometheus에 Alloy remote_write로 메트릭을 전송하고 Grafana에서 조회한다.
기존 로그 수집기는 유지하며, 자원 수집기는 별도 metrics 서비스다.
Prometheus v3.16.0·Blackbox Exporter v0.29.1·Alloy v1.21.3을 고정한다.

## 중앙 서버

compose.yml, prometheus.yml, blackbox.yml, datasource.yml, Caddyfile과 대시보드를 복사한다.
sites.example.yml을 참고해 서버에만 sites.yml을 만든다. 실제 URL은 커밋하지 않는다.
Prometheus·Blackbox·Loki API는 내부에서 사용하며 Prometheus의 호스트 포트는 loopback이다.
외부에는 인증된 POST /metrics/api/v1/write만 추가한다. 쿼리·관리 API를 공개하지 않는다.
공개 게이트웨이는 `/metrics`와 `/metrics/*`의 일반 조회를 모두 차단한다.
별도 Grafana 도메인을 쓰는 경우에도 동일하게 차단하고, Docker 내부 `/metrics` 수집만 허용한다.
로그 전송용 collector 인증을 동일한 중앙 서버의 메트릭 전송에도 사용한다.

```bash
sudo docker compose -f compose.yml run --rm --no-deps --entrypoint promtool prometheus check config /etc/prometheus/prometheus.yml
sudo docker compose -f compose.yml run --rm --no-deps gateway caddy validate --config /etc/caddy/Caddyfile
sudo docker compose -f compose.yml up -d prometheus blackbox grafana gateway
```

보관 기간 7일·TSDB 크기 기준 5GB를 함께 적용한다. 5GB는 전체 디스크의 하드 상한이 아니다.
WAL·인덱스·블록 압축 중 일시 공간을 추가로 사용한다. Prometheus 메모리 제한은 1GiB다.
30초 수집으로 시작하고 컨테이너·수집기 부하와 디스크를 확인한다.

## 서버별 수집

아래 변경은 기존 로그 권한보다 넓다. 적용 전 호스트 관리자 권한 사용 승인이 필요하다.
metrics 컨테이너는 privileged와 host PID를 사용하며 호스트 /proc·/sys·루트 파일시스템·
Docker 저장소를 읽는다. 호스트 파일을 읽을 수 있으므로 사실상 관리자 권한이다.
환경변수를 메트릭에 싣지 않고 Docker 라벨은 Compose 프로젝트·서비스만 허용한다.
공유 namespace는 기존 Alloy의 네트워크이며 host 네트워크를 사용하지 않는다.
관리 포트 12346은 그 네트워크의 loopback에서만 수신하며 외부 포트는 열지 않는다.

alloy.metrics.compose.yml과 alloy.metrics.config를 기존 수집기 폴더에 복사한다.
.env에 METRICS_WRITE_URL을 설정한다. 전송 비밀번호는 기존 root 소유·600 파일을 사용한다.
새 서버로 비밀번호를 복사할 때는 대상을 확인하고 명시적 승인을 받는다.
현재 구성은 Docker overlayfs와 /run/containerd/containerd.sock을
전제로 한다. 다른 서버에서는 경로·Docker 버전·메트릭 호환성을 먼저 확인한다.
containerd namespace는 기본값을 유지한다. moby를 지정하면 containerd handler가 먼저 매칭돼
Docker Compose 라벨이 사라질 수 있으며 실제 Docker 29 환경에서 이 현상을 확인했다.

```bash
sudo docker compose -f alloy.compose.yml -f alloy.metrics.compose.yml config --quiet
sudo docker compose -f alloy.compose.yml -f alloy.metrics.compose.yml up -d metrics
```

초기 메모리 제한은 수집기 512MiB다. cAdvisor의 초기 스캔 비용과 실제 CPU·메모리 부하를 확인한다.
중지할 때는 위 Compose 파일로 stop metrics만 실행한다. 기존 로그 수집기는 멈추지 않는다.
권한 회수는 metrics 컨테이너를 제거하는 방식으로 진행하되 기존 positions/WAL 볼륨은 보존한다.

## 화면과 지표 의미

현황판 상단의 발생 중·대기 요약과 경보 목록은 **선택한 환경 전체**의 현재 Grafana 알림이다.
요약은 경보 인스턴스 수가 아닌 규칙 수이며, 목록에서 서버 라벨·발생 시각·상세 링크를 확인한다.
서버·서비스 필터와 과거 조회 시간은 이 알림 목록에 적용하지 않는다.
중앙 평가 오류·데이터 없음과 최근 평가 카드는 Dev·QA **공통**이며 Prometheus 조회 종료 시점 기준이다.
오류 카드는 현재 Error/NoData 인스턴스 또는 최근 5분 평가 실패를 표시한다.
최근 평가 카드는 Grafana 스크레이프 성공·표본 90초 이내·최근 3분 평가 실행을 함께 확인한다.
수집 데이터가 없으면 0이나 정상으로 채우지 않는다. 최초 연결 뒤 최소 두 번의 스크레이프가 필요하다.
경보 0건·평가 실행만으로 서비스 전체 정상이나 알림 전송 성공을 보장하지 않는다.
Grafana 자체의 `/metrics`는 Docker 내부 `grafana:3000`에서 추가 수집하며 공개 포트나 인증정보를 추가하지 않는다.

```bash
python3 infra/logging/test-alert-overview.py
node infra/logging/test-gateway-routes.cjs
python3 infra/logging/test-alert-overview.py --promql | docker run --rm -i --network none \
  --entrypoint /bin/promtool prom/prometheus:v3.16.0 test rules /dev/stdin
```

Dashboards → Flickdone → Flickdone 서버·서비스 현황에서 환경·서버·서비스를 선택한다.
서버 패널은 서버 전체, 컨테이너 패널은 선택한 서비스 기준이다. 사이트 상태는 AWS에서 검사한다.
상단에는 사이트 응답과 선택 서버 중 최대 CPU·메모리·디스크 사용률을 표시한다. 그 아래는 컨테이너 관측·수집기 응답 카드와 서버 자원, 서비스별 컨테이너, 변경·이상 징후, 수집·인증서 순으로 묶는다.
시계열 범례는 마지막 관측값과 최댓값을 함께 표시한다. 상단 요약은 현재 시점 값이며, 데이터가 없으면 정상으로 바꾸지 않는다. 중앙 Loki는 환경 선택과 무관한 공통 상태다.
- 서버 메모리: MemAvailable 기준이며 파일 캐시 전체를 사용량으로 계산하지 않는다.
- 컨테이너 메모리: working set이며 RSS와 다르다. 메모리 제한이 없는 컨테이너는 별도 해석한다.
- 컨테이너 CPU: 코어 단위, 1은 CPU 코어 한 개 사용이다.
- 최근 관측: 앱 readiness가 아니다. 90초 관측 여부이며 데이터 없음을 0이나 정상으로 바꾸지 않는다.
- 시작 시각 변경: 배포도 포함하므로 Docker 재시작 횟수와 같지 않다.
- OOM: 지원되는 경우에만 표시하며 미수집은 데이터 없음으로 남긴다.
- 중앙 Loki 패널은 Dev·QA 공통이다. scrape up은 준비 상태나 전체 서비스 정상 여부를 보장하지 않는다.
- HTTPS 검사는 공개 사이트의 2xx·TLS 결과다. 로그인·견적 등 전체 사용자 흐름을 검증하지 않는다.

## 검증 상태

2026-11-10 중앙 구성 promtool·Caddy·Alloy 설정 검사와 19개 PromQL 문법 검증 통과.
Dev·QA 사이트 probe_success=1, 중앙 Loki scrape up=1 확인.
관리자 권한과 QA 비밀번호 복사 승인을 받은 뒤 네 서버에 적용했다.
네 서버 node scrape=1, 웹 약 8GB·워커 약 16GB의 실제 MemTotal과 디스크 여유를 확인했다.
Dev 네 서비스·QA 웹 두 서비스의 컨테이너 지표를 확인했다. QA 워커는 앱 워커가 없어
컨테이너 데이터 없음이 정상이다. Dev 분석·CPU 제한은 5GiB·6GiB이고 웹 서비스는 제한 없음이다.
CPU rate는 최소 두 번 수집 후 확인한다.
수집기·사이트 장애 시계열을 0으로 덮지 않는다. 경고 색상·알림은 실제 데이터 검증 후 조정한다.


기존 서비스의 설정 파일 내용만 바꾸고 compose up을 실행해도 프로세스가 다시 읽지 않을 수 있다.
Caddy는 `docker compose exec gateway caddy reload --config /etc/caddy/Caddyfile`로 명시적으로
리로드한다. Grafana는 관리자 API의 provisioning/datasources/reload와 dashboards/reload를
사용하거나 Grafana만 재시작한다. 자격증명을 명령 인자·로그에 출력하지 않는다.

최종 검증은 Grafana Prometheus 프록시에서 Dev·QA 19개 패널을 모두 조회하는 방식으로 진행했다.
환경 라벨이 섞이지 않는지 확인했고, 외부 비인증 write=401·외부 query=404도 검증했다.
QA의 제한 대비 메모리 패널은 제한이 없기 때문에 빈 결과이며 제한 카드에서 이를 구분한다.
초기 수집기 2개 실측은 약 55MiB·CPU 약 0.5~1%였으나 부하·컨테이너 수에 따라 달라진다.
임계 색상 70%·85%는 초기 시각화 기준일 뿐 알림이나 용량 산정 기준으로 확정하지 않았다.
자동 알림과 사용자 작업 대기열·처리 시간은 이 구성에 포함하지 않는다.

metrics는 로그 Alloy 네트워크를 공유한다. Compose 의존성 restart=true를 두어 Alloy 재생성 시
함께 갱신되도록 한다. 전체 구성을 다루는 명령에는 두 Compose 파일을 모두 사용한다.
단일 파일로 로그 Alloy만 재생성했다면 두 파일로 metrics도 강제 재생성해 새 namespace에 연결한다.
