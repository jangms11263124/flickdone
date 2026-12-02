# 중앙 로그 수집

AWS에 Grafana·Loki·Caddy를 두고 Dev 웹/워커의 Alloy가 HTTPS로 전송한다.
이 문서는 로그 구성을 설명하며 Prometheus·QA 자원 수집 확장은 METRICS.md를 따른다. 기업의 외부 로그 저장 승인을 받은 범위에서만 사용한다.

```text
Dev Docker stdout/stderr → Alloy 필터·마스킹 → HTTPS 443 + Basic 인증
                                              ↓
AWS Caddy → Loki ← Grafana 로그인 후 조회
```

## 서버 준비

- Docker와 Compose v2가 필요하다. 설정은 `docker compose -f compose.yml config --quiet`로 검사한다.
- `compose.yml`, `loki.yml`, `datasource.yml`, `Caddyfile`을 전용 배포 폴더에 복사한다.
- `.env.example`의 서버 항목만 서버 `.env`에 입력한다. 실제 주소·비밀번호·인증서는 Git에 넣지 않는다.
- `secrets/`는 권한 700으로 만든다. `grafana-admin-password`에는 무작위 관리자 비밀번호를 넣는다.
  이 파일은 컨테이너의 Grafana 계정이 읽을 수 있어야 한다. 현재 구성은 비공개 디렉터리 안의 읽기 전용 파일을 마운트한다.
- `secrets/loki-password`에는 별도의 무작위 로그 전송 비밀번호를 권한 600으로 저장한다.
- `secrets/ingest-auth.caddy`에는 해당 비밀번호의 bcrypt 해시를 사용한다. 평문 비밀번호를 넣지 않는다.
- 게이트웨이 적용 전 `secrets/runner-metrics-auth.caddy`도 준비한다. `runner-metrics <bcrypt 해시>` 한 줄만 넣고 권한 600을 적용한다. 인증 블록은 Caddyfile에 유지하므로 계정 파일이 비어 있어도 인증을 우회할 수 없다. 기존 collector 인증과 공유하지 않으며 절차는 [RUNNER.md](RUNNER.md)를 따른다.
- `secrets/gpu-logs-auth.caddy`도 준비한다. GPU 수집기를 사용하면 `ssafy-gpu <bcrypt 해시>` 한 줄을 넣고 권한 600을 적용한다. 사용 전에는 빈 파일로 두면 GPU 전송이 차단된다. 설치 절차는 [GPU.md](GPU.md)를 따른다.

```caddyfile
basic_auth {
    collector <BCRYPT_HASH>
}
```

해시는 공식 `caddy hash-password`의 대화형 입력으로 만들 수 있다. 비밀번호를 CLI 인수·로그에 넣지 않는다.
이 인증은 POST `/loki/api/v1/push`만 허용한다. Grafana 관리자 계정과 비밀번호를 공유하지 않는다.

```bash
sudo docker compose -f compose.yml run --rm --no-deps loki \
  -config.file=/etc/loki/config.yml -verify-config=true
sudo docker compose -f compose.yml run --rm --no-deps gateway \
  caddy validate --config /etc/caddy/Caddyfile
sudo docker compose -f compose.yml up -d loki grafana
curl --fail http://127.0.0.1:3100/ready
curl --fail http://127.0.0.1:3000/api/health
```

Grafana 3000·Loki 3100은 루프백에만 바인딩한다. 검증 후 `.env`의 `INGRESS_BIND_IP=0.0.0.0`으로
바꾸고 gateway를 시작한다. AWS 보안그룹·호스트 방화벽에서 443 수신이 가능해야 한다.
Docker 공개 포트는 UFW만으로 차단된다고 가정하지 않는다. 접근 제한은 AWS 보안그룹에서도 관리한다.

Caddy가 443의 TLS-ALPN 인증으로 인증서를 발급·갱신한다. DNS가 이 서버를 가리켜야 하며 인증서 저장
볼륨을 보존한다. 80은 이 구성에서 공개하지 않으므로 HTTP 리다이렉트 대신 HTTPS 주소로 직접 접속한다.

## 각 Dev 서버의 수집기

`alloy.compose.yml`, `alloy.config`를 각 서버의 별도 배포 폴더에 복사한다.
`.env`에는 `LOKI_PUSH_URL`(HTTPS push 주소), `LOG_ENVIRONMENT=dev`, `LOG_SERVER`(논리 서버명)를 넣는다.
`secrets/loki-password`는 해당 수집기의 전송 비밀번호다. 현재 이미지의 root 프로세스가
capability 없이 읽도록 파일 소유자를 root로 하고 권한 600으로 보관한다.
수집기의 데이터 볼륨은 이미지가 GID 473·권한 770으로 생성하므로 보조 그룹 473을 추가한다.

```bash
sudo chown root:root secrets/loki-password
sudo chmod 600 secrets/loki-password
sudo docker compose -f alloy.compose.yml config --quiet
sudo docker compose -f alloy.compose.yml run --rm --no-deps alloy \
  validate /etc/alloy/config.alloy
sudo docker compose -f alloy.compose.yml up -d
sudo docker compose -f alloy.compose.yml logs --tail 100 alloy
```

수집 대상은 Compose 프로젝트 `d110-web`, `d110-dev-local-workers`, `d110-cpu-workers` 중
`backend`, `frontend`, `analysis-worker`, `nl3d-worker` 서비스뿐이다.
Nginx 접근 로그·DB·환경파일·다른 프로젝트·수집기 자체 로그는 대상에서 제외한다.
Docker API로 읽은 로그이므로 `stage.docker`로 다시 JSON 해제하지 않는다.

**Docker 소켓 접근은 높은 권한이다.** `:ro` 마운트가 Docker API를 읽기 전용으로 제한하지는 않는다.
수집기는 공식 고정 버전으로 사용하고 외부 포트를 공개하지 않는다. 권한 분리가 필요하면 별도 Docker API
프록시를 도입해 필요한 읽기 엔드포인트만 허용한다. positions 볼륨은 재시작 시 삭제하지 않는다.

## 조회·인증 검사

Grafana 로그인 후 Explore에서 Loki를 선택한다. 데이터 소스는 자동 등록된다.

```logql
{environment="dev", server="dev-web", service="backend"}
{environment="dev", server="dev-worker", service="nl3d-worker"}
{environment="dev"} |= "ERROR"
```

- 인증 없는 push는 401이어야 한다.
- 외부 `/loki/api/v1/query`는 404여야 한다. Grafana는 내부 Loki로 조회한다.
- TLS 인증서 검증을 끄는 옵션으로 연결 문제를 우회하지 않는다.
- Grafana의 계정 수·초기 비밀번호는 설치 시에만 초기화된다. 이후 비밀번호는 Grafana에서 변경한다.

## 보관·용량·한계

- 로그 WAL은 현재 고정 버전에서 실험 기능이므로 사용하지 않는다. 전송 중인 메모리 버퍼는
  수집기 강제 종료·장애 때 일부 유실될 수 있다. positions 볼륨은 재시작 시 보존한다.

- Loki는 단일 인스턴스·로컬 영속 볼륨이다. 고가용성·백업·호스트 장애 복구를 보장하지 않는다.
- Compactor retention을 켜고 7일(168h)로 설정한다. 만료 즉시 삭제되는 것은 아니며 압축·삭제 지연이 있다.
- Loki 수신 속도를 1MiB/s, burst를 2MiB로 제한한다. 이는 디스크 사용량의 하드 상한이 아니다.
- Docker 자체 로그, 캐시·이미지도 디스크를 사용한다. 보관 기간 설정만으로 디스크 고갈이
  방지된다고 주장하지 않는다. 볼륨 사용량과 여유 공간을 운영 중 확인하고 발생량에 맞춰 기간을 줄인다.
- 컨테이너 자체 로그는 파일당 10MB·3개로 회전한다. 서비스 메모리 한도는 Loki 2GiB·Grafana 1GiB·
  게이트웨이 256MiB·수집기당 256MiB로 시작하며 실제 부하에서 교정해야 한다.
- URL·Bearer·Basic·일반적인 eyJ 헤더 JWT·대표 자격증명 필드·DB URL·서비스 토큰·이메일을 전송 전에 마스킹한다. 인코딩된 긴 단독 줄도
  제외한다. 정규식만으로 모든 개인정보를 식별할 수는 없다. 원본 앱의 로그 마스킹을 유지하고 새 필드가
  추가되면 수집 범위와 필터를 재검토한다. 마스킹으로 필요한 진단 문맥이 줄어들 수 있다.
- HTTPS 전송·저장 복제 때문에 기존 로그 외에 네트워크·디스크 비용이 추가된다.

## 검증

`test-redaction.py`는 실제 고정 버전 Alloy 컨테이너에서 가짜 로그만 읽는다. 네트워크를 끄고 토큰·
비밀번호·이메일·서명 URL이 제거되는지, `JOB_COMPLETED`가 남는지 확인한다. 실제 비밀값을 넣지 않는다.

```bash
sudo python3 test-redaction.py
```

2026-11-10 확인: Loki·Caddy·Alloy 설정 검증, Grafana/Loki 내부 HTTP 준비 상태, 외부 HTTPS 인증서,
인증 없는 push 401·외부 Loki query 404, 실제 Alloy 마스킹 시험 통과.
Dev 웹·워커에서 AWS HTTPS에 연결돼 인증 없는 push 401을 확인했다.
Dev 웹·워커 Alloy를 기동했고, 기존 백엔드·CPU 워커 stdout에 기록한 무해한 확인 문구가
각 서버·서비스 라벨로 Loki에 도착했다. frontend·analysis-worker 라벨도 조회됐다.
초기 볼륨·비밀번호 파일 권한과 실험 WAL 설정 오류를 수정했다. 구동 전 검사는 이 권한 문제를
검출하지 못했으므로 기동 후 재시작 횟수·전송 메트릭·확인 문구까지 함께 확인한다.

## 중지·되돌리기

각 앱 서버에서 `sudo docker compose -f alloy.compose.yml stop`으로 수집기만 멈춘다.
기존 BE·FE·워커는 변경하지 않는다. AWS에서는 `sudo docker compose -f compose.yml stop`을 사용한다.
`down -v`는 로그·계정·인증서를 삭제하므로 일반 중지에 사용하지 않는다.

참고: [Loki 보관 정책](https://grafana.com/docs/loki/latest/operations/storage/retention/),
[Alloy Docker 수집](https://grafana.com/docs/alloy/latest/reference/components/loki/loki.source.docker/),
[Caddy Basic 인증](https://caddyserver.com/docs/caddyfile/directives/basic_auth).

## 서비스 로그 대시보드

Grafana의 Dashboards → Flickdone → **Flickdone 서비스 로그**에서 조회한다.
환경(DEV·QA), 서버, 서비스, 로그 수준, 검색어 필터가 두 패널에 함께 적용된다.
시간은 한국 시간·최근 30분, 자동 새로고침은 30초, 로그는 최대 500줄이다.
QA 수집기를 연결하기 전에는 QA에서 데이터가 없는 것이 정상이다.
로그 수준은 현재 텍스트에서 단어를 찾는 필터이며 정확한 장애·작업 건수를 의미하지 않는다.
‘전체’는 글자 없이 줄 시작에만 일치하는 `^`를 사용한다. `.*`는 로그 전체가 검색어처럼 강조되어 읽기 어려우므로 사용하지 않는다. 기존 탭에 `var-level=.*`가 남으면 ‘전체’를 다시 선택한다.
상세 로그는 `syntaxHighlighting=false`로 표시한다. 로그 수준·검색어 필터는 유지하며, 쿼리에서 일치한 글자와 구문 색상 강조는 끈다. 패널 안의 별도 검색 기능으로 직접 선택한 검색어는 강조될 수 있다.

원본은 [Sadlil의 Logs / App 13639](https://grafana.com/grafana/dashboards/13639-logs-app/),
리비전 2다. 로그량·상세 로그의 두 패널 구조를 유지하고 구형 graph 패널을 timeseries로,
job 선택을 environment·server·service 선택으로 변경했다. 혼합 형식 로그를 손상시키지 않도록
일괄 logfmt 파싱은 제거했다. 검색어는 doublequote 포맷으로 따옴표를 처리하고 변수는 URL에 유지한다.

`dashboards.yml`과 `dashboards/`도 서버 배포 폴더에 복사한다.
Grafana 서비스만 재생성하면 파일 기반으로 별도 UID의 대시보드가 등록된다.
기존 Grafana 데이터 볼륨과 사용자 대시보드는 보존한다. 수정은 JSON 파일을 기준으로 하며,
UI에서 실험할 때는 복사본으로 저장한다. 템플릿 업데이트를 자동으로 가져오지 않는다.

2026-11-10 검증: Grafana API에서 provisioned 대시보드·패널 2개·변수 5개 등록을 확인했다.
Grafana 데이터 소스 프록시를 통한 Dev 로그 조회와 Dev·QA 분리, 오류 필터, 따옴표·역슬래시
검색 쿼리를 검증했다. QA는 데이터 없음이며, 브라우저 화면의 실제 선택 동작은 별도 확인한다.

서비스 목록 변수는 구형 label_values 문자열 대신 Loki의 구조화된 LabelValues 쿼리
(type=1, label, stream)로 저장한다. 서버 목록은 환경을, 서비스 목록은 환경·서버를 조건으로
조회한다. 서비스 Regex는 구분자 /를 포함하고 실제 네 서비스만 허용한다.
2026-11-10 필터 보완 후 네 서비스의 개별 조회가 해당 서비스 라벨만 반환함을 확인했다.
설정 변경 전 탭에서는 새로고침하고 기존 URL의 서비스 선택값도 확인한다.

Basic 인증 헤더와 JSON authorization의 값 전체를 일반 자격증명 필드 처리 전에 제거한다.
문장 속의 일반적인 eyJ 헤더 JWT도 마스킹하며 두 Basic 형태와 JWT를 합성 회귀 시험에 포함한다.
이 패턴이 모든 토큰 형식이나 인코딩·분할된 비밀값을 검출하지는 않는다.

## 자원 메트릭 대시보드

CPU·메모리·디스크·컨테이너·HTTPS와 수집기 상태는 [METRICS.md](METRICS.md)를 따른다.
이 구성은 Prometheus를 추가하며 호스트 수집 권한은 별도 승인 후 적용한다. 기존 로그 수집은 유지한다.

문자열의 :json 포맷은 따옴표를 추가하지 않으므로 LogQL 문자열에는 :doublequote를 사용한다.
수준 필터는 역슬래시 없는 경계 표현을 사용한다. 검색어에 실제 역슬래시를 찾을 때는 두 번 입력한다.
검증 시 수동 JSON 직렬화 대신 실제 Grafana 문자열 포맷 동작을 재현해야 한다.

Runner 자원 수집의 권한·변수·수동 설치·중지 절차는 [RUNNER.md](RUNNER.md)를 따른다.

## 장애·복구 알림

사이트 장애·수집 중단·디스크 및 메모리 부족의 Mattermost 알림은 [ALERTS.md](ALERTS.md)를 따른다.
