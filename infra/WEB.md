# 웹 서비스 Compose

Nginx·FE·BE를 같은 Docker 네트워크에서 실행한다.
기존 `docker-compose.yml`의 로컬 DB·메일 서비스와 별도 구성이다.
로컬 HTTP 구성과 Dev 서버 HTTPS 운영 방법을 다룬다.
검증 시점과 근거는 문서 하단에 구분해 기록한다.

```text
PC 127.0.0.1:8080 → Nginx:80
                    ├─ /api/ → backend:3000 → PostgreSQL
                    └─ 나머지 → frontend:3000
```

## 파일과 설정

### CSP 저장소 출처와 HSTS

FE CSP는 요청마다 nonce를 발급한다. QA·버전 태그 배포 전 해당 BE의
`STORAGE_PUBLIC_ENDPOINT`(없으면 `STORAGE_ENDPOINT`)에서 출처(`https://호스트:포트`)를 확인한다.
기본 허용 출처는 `https://objectstorage.kr-central-2.kakaocloud.com`이다.
다르면 Compose가 읽는 `dev.compose.env` 또는 QA용 입력 파일에
`CSP_STORAGE_ORIGINS=https://storage.example.com`을 설정한다.
여러 출처는 공백 또는 쉼표로 구분하고 버킷 경로·서명 쿼리·접근 키는 넣지 않는다.
이 값은 기본 목록을 대체하므로 필요한 출처를 모두 적는다.
`backend.env`만 수정하면 FE에 전달되지 않는다. 비워 두면 기본 출처를 사용한다.

FE 이미지를 다시 빌드할 필요는 없지만, 환경변수 변경 뒤 FE 컨테이너를 재생성해야 한다.
정식 배포 스크립트는 Compose 입력 파일에서 이미지 값만 교체하므로 이 설정을 보존한다.

HTTPS server에는 `Strict-Transport-Security: max-age=31536000`을 추가한다.
`includeSubDomains`·`preload`는 적용하지 않는다. HTTP 리다이렉트와 ACME 경로는 유지한다.
반영 전 `nginx -t`, 반영 후 HTML·API·오류 응답의 HSTS와 HTML의 CSP를 확인한다.
향후 location에 별도 `add_header`를 추가하면 상위 HSTS 상속 여부도 확인한다.
HSTS는 브라우저에 최대 1년 남으므로 코드 revert만으로 즉시 해제되지 않는다.

nonce 도입 후 부하는 같은 요청량의 FE CPU·메모리와 페이지 응답 시간을 비교한다.
Nginx 전체 응답 시간이나 blackbox 사이트 점검 시간은 FE 렌더 시간과 동일하지 않다.
트래픽·비교 시점이 없으면 로컬 렌더 시간이나 순간 CPU만으로 성능 영향을 결론 내리지 않는다.

### Compose 구성 파일

- `compose.base.yml`: 공통 서비스·상태 검사·재시작 정책·Nginx 설정 연결
- `compose.local.yml`: 로컬 이미지 빌드·8080 포트·루트 .env·로컬 DB 네트워크
- `compose.server.yml`: 서버 이미지 이름·80/443 포트·인증서·BE 환경변수 파일 연결
- `nginx/default.conf`: 요청 분배, 원본 경로 유지, 프록시 헤더 설정
- `nginx/https.conf`: Dev 도메인의 HTTPS 처리와 HTTP 리다이렉트
- `scripts/renew-certificate.sh`: 인증서 갱신 확인 후 Nginx 설정 검사·reload

항상 base를 첫 번째 `-f`로 지정하고 local 또는 server 중 하나만 합친다.
base는 단독 실행용이 아니다. 상대 경로는 첫 Compose 파일이 있는 infra/ 기준이다.
프로젝트 이름은 기존과 같은 `d110-web`이며 로컬 DB·메일용 `docker-compose.yml`은 별도다.

로컬 실행에는 기존 PostgreSQL 컨테이너와 `d110-web-local` 네트워크가 필요하다.
DB도 이 네트워크에 연결돼 있어야 하며, 루트 `.env`의 DATABASE_URL 호스트는
그 네트워크에서 조회 가능한 DB 이름이어야 한다. 컨테이너의 localhost는 자기 자신이다.
`.env`에는 DATABASE_URL과 JWT_SECRET 등 현재 BE가 요구하는 설정을 준비한다.
기존 파일을 덮어쓰지 않고, 비밀값을 Git이나 로그에 남기지 않는다.
FE에는 BE의 비밀값을 전달하지 않는다.

Nginx 설정은 실행 호스트의 파일을 읽기 전용으로 연결한다.
서버에서 실행할 때도 같은 상대 위치에 설정 파일이 있어야 한다.
로컬은 PC loopback의 8080, 서버는 모든 IPv4 인터페이스의 80·443 포트로 연결한다.
외부 접근 허용 여부에는 서버·클라우드의 네트워크 보안 설정도 적용된다.
FE·BE 포트는 두 구성 모두 호스트에 공개하지 않는다.
TRUST_PROXY_HOPS=1은 Nginx 한 개가 앞에 있는 현재 구조를 기준으로 한다.
로드밸런서 등 프록시가 추가되면 주소 전달·신뢰 설정을 다시 검토한다.

## 로컬 실행과 확인

아래 명령은 모두 Windows PowerShell, 저장소 루트에서 실행한다.

```powershell
docker compose -f infra/compose.base.yml -f infra/compose.local.yml config --quiet
docker compose -f infra/compose.base.yml -f infra/compose.local.yml build
docker compose -f infra/compose.base.yml -f infra/compose.local.yml pull nginx
docker compose -f infra/compose.base.yml -f infra/compose.local.yml up -d --no-build --pull never --wait --wait-timeout 60
docker compose -f infra/compose.base.yml -f infra/compose.local.yml ps
curl.exe -L -i http://127.0.0.1:8080/
curl.exe -i http://127.0.0.1:8080/api/v1/health
```

FE·BE가 healthy이고 화면이 최종 HTTP 200을 반환해야 한다.
BE health는 HTTP 200과 db ok를 기대한다. 현재 DB 검사 범위는 SELECT 1이다.
문제 발생 시 먼저 상태와 해당 서비스의 로그를 확인한다.

```powershell
docker compose -f infra/compose.base.yml -f infra/compose.local.yml logs --tail 50 backend
docker compose -f infra/compose.base.yml -f infra/compose.local.yml logs --tail 50 frontend
docker compose -f infra/compose.base.yml -f infra/compose.local.yml logs --tail 50 nginx
```

로그에는 요청 정보가 포함될 수 있으므로 공유 전에 비밀값 포함 여부를 확인한다.
전체 `config` 출력은 환경변수 값을 포함할 수 있어 문법 검사에는 --quiet를 사용한다.

## 서버 입력 파일과 실행 방법

Registry를 사용할 수 없어 첫 서버 검증은 이미지 파일 전달 방식을 사용한다.
로컬에서 이미지를 빌드하고 `docker save`한 파일을 서버에 전송한 뒤 `docker load`한다.
서버용 Compose에는 build가 없으며, FE·BE뿐 아니라 base에서 지정한 Nginx 이미지도
실행 전에 준비해야 한다. Dev에서 검증한 같은 이미지 파일을 QA에도 사용한다.

설정 파일은 두 역할로 구분한다. 실제 값은 커밋하거나 출력하지 않는다.

| 파일              | 역할                                                    |
| ----------------- | ------------------------------------------------------- |
| Compose 입력 파일 | 사용할 FE·BE 이미지 이름과 BE 설정 파일 위치를 지정     |
| BE 환경변수 파일  | DATABASE_URL·JWT_SECRET 등 BE 실행에 필요한 설정을 전달 |

Compose 입력 키는 루트 `.env.example`에 설명돼 있다.

- `FRONTEND_IMAGE`, `BACKEND_IMAGE`: load한 이미지와 일치하는 이름·버전 태그
- `BACKEND_ENV_FILE`: BE 환경변수 파일의 서버 내 절대 경로

`--env-file`은 Compose의 `${...}`에 값을 제공하며 앱에 자동 전달되지 않는다.
BE 서비스의 `env_file`이 별도로 BE 환경변수 파일을 읽어 컨테이너에 값을 전달한다.
Dev·QA별 입력 파일과 BE 환경변수 파일을 따로 준비하고, 비밀 파일은 접근 권한을 제한한다.
BE는 기업 DB를 사용하므로 서버에 로컬 DB 컨테이너나 `d110-web-local` 네트워크를 만들지 않는다.

아래는 파일·이미지·DB 준비가 끝난 뒤 사용할 명령이다. 이번 문서 정리에서 실행한 명령은 아니다.
Ubuntu Bash, Dev 웹 서버의 배포 폴더에서 실행하며 `/path/to/...`는 실제 파일 경로로 바꾼다.
두 Compose 파일과 `infra/nginx/`의 설정 파일은 저장소의 상대 위치를 유지해 배치한다.
현재 server 구성은 HTTPS용이므로 아래 실행 전에 인증서와 Certbot 디렉터리도 준비해야 한다.
인증서가 없는 최초 발급 단계에 현재 server 구성을 그대로 실행하면 Nginx가 시작하지 못한다.

```bash
sudo docker load --input /path/to/web-images.tar
sudo docker compose --env-file /path/to/dev.compose.env -f infra/compose.base.yml -f infra/compose.server.yml config --quiet
sudo docker compose --env-file /path/to/dev.compose.env -f infra/compose.base.yml -f infra/compose.server.yml up -d --no-build --pull never --wait --wait-timeout 60
sudo docker compose --env-file /path/to/dev.compose.env -f infra/compose.base.yml -f infra/compose.server.yml ps
curl -I --max-time 10 http://127.0.0.1/
curl --max-time 10 http://127.0.0.1/api/v1/health
```

`--no-build --pull never`는 서버 재빌드와 Registry 다운로드를 막는다.
이미지가 누락되면 실행이 실패하므로 load한 이미지 이름·태그와 Nginx 이미지 준비 여부부터 확인한다.
QA는 QA용 입력 파일을 사용한다. local과 server를 동시에 합치지 않는다.
시작 또는 healthcheck 실패 시 같은 Compose 옵션 뒤에 `logs --tail 50 backend` 등을 붙여 확인한다.
health의 DB ok는 SELECT 1 결과이며 마이그레이션·업무 API 성공을 보장하지 않는다.

## 상태 검사와 재시작

FE는 내부 /, BE는 내부 /api/v1/health를 Node.js fetch로 검사한다.
요청 제한은 4초, 검사 제한은 5초이며, 기본 30초 간격으로 실행한다.
초기 20초 동안 실패를 유예하고 연속 3회 실패하면 unhealthy로 표시한다.
성공하면 초기 유예 중에도 healthy가 될 수 있다.
Nginx는 두 서비스의 service_healthy 조건이 충족된 뒤 시작한다.
이 조건은 시작 시점의 대기이며 이후 장애를 지속 제어하지 않는다.

세 서비스의 restart: unless-stopped는 프로세스 종료에 대한 재시작 정책이다.
사람이 직접 stop한 상태는 유지하며, unhealthy만으로 재시작하지 않는다.
Docker 엔진 재시작 시에도 depends_on의 준비 순서가 다시 보장되는 것은 아니다.

## 설정 적용과 종료

Nginx 설정을 수정했다면 실행 중인 컨테이너에서 검사 후 다시 읽는다.
FE·BE 컨테이너가 교체되어 IP가 바뀐 경우에도 현재 정적 proxy_pass 주소를
다시 조회하도록 Nginx를 reload하거나 재시작해야 한다.

```powershell
docker compose -f infra/compose.base.yml -f infra/compose.local.yml exec -T nginx nginx -t
docker compose -f infra/compose.base.yml -f infra/compose.local.yml exec -T nginx nginx -s reload
```

검사가 성공했을 때만 reload한다. 아래 명령은 각각 필요할 때 선택해서 사용한다.

| 명령  | 결과                                                |
| ----- | --------------------------------------------------- |
| stop  | 컨테이너 정지, 파일·로그·컨테이너 유지              |
| start | 정지한 기존 컨테이너 실행, 새 설정 적용·재빌드 없음 |
| up -d | 정의에 맞게 생성·실행, 필요한 컨테이너 교체         |
| down  | 이 Compose 프로젝트의 컨테이너 제거                 |

```powershell
docker compose -f infra/compose.base.yml -f infra/compose.local.yml stop
docker compose -f infra/compose.base.yml -f infra/compose.local.yml down
```

외부 네트워크와 별도로 실행한 DB는 이 down 명령이 제거하지 않는다.
학습 과정에서 만든 기존 임시 DB는 tmpfs를 사용하므로 DB 자체를 정지하면 데이터가 사라진다.
기존 DB 데이터·볼륨을 삭제하거나 down -v를 실행하지 않는다.

## 2026-10-26 검증과 남은 범위

- 현재 소스로 FE·BE 이미지 빌드 성공, 공식 Nginx 이미지 다운로드 후 로컬 통합 실행
- Nginx 문법 검사 성공, 화면 리다이렉트 후 HTTP 200·로그인 화면·CSS 응답 확인
- Nginx 경유 BE health HTTP 200·DB ok 확인
- FE·BE healthy 전환과 그 이후 Nginx 시작 순서 확인
- 세 컨테이너의 실제 restart 정책이 unless-stopped임을 확인
- 강제 장애·자동 복구 시험, 실제 로그인·업무 API·pgvector는 검증하지 않음
- SonarQube MCP가 현재 연결되지 않아 이번 Compose·Nginx 설정의 서버 분석은 확인하지 못함

Dev·QA 실제 네트워크·기업 DB 연결·도메인·HTTPS 종료 위치는 별도 확인이 필요하다.
서버 배포에서는 로컬 전용 파일과 :local 이미지를 그대로 사용하지 않는다.
정식 배포 규칙은 docs/RELEASE.md를 따른다. 해당 문서의 Registry 사용 규칙과 달리
현재 수동 서버 검증에서는 이미지 파일 전달을 선택했으며, 정식 배포 전 전달 방식의 팀 합의가 필요하다.
CI/CD·DB 생성·마이그레이션·실제 서버 실행은 이번 Compose 분리 범위에 포함하지 않는다.

## 공통·로컬·서버 분리 검증

로컬 PC에서 가짜 이미지 이름과 임시 빈 BE 환경변수 파일을 사용해 확인했다.

- base + server 조합의 문법, 이미지 입력, 서버 80 포트와 BE env_file 연결 확인
- 공통 healthcheck·재시작·Nginx 시작 대기·설정 읽기 전용 연결 유지 확인
- 서버 조합에 로컬 빌드·로컬 DB 외부 네트워크·FE/BE 호스트 포트가 없음을 확인
- 세 필수 Compose 입력이 각각 누락되면 설정 검사에서 오류 발생 확인
- base + local 문법 검사 통과

실제 이미지 다운로드·컨테이너 실행·기업 DB 접속은 수행하지 않았다.
임시 검증 파일·환경변수는 정리했으며 기존 컨테이너는 재시작하지 않았다.

## 2026-10-29 Dev 수동 배포 확인

아래 서버 결과는 사용자가 MobaXterm·로컬 PowerShell·브라우저에서 실행하고
대화로 전달한 결과다. AI가 서버에 직접 접속해 검증한 결과와 구분한다.

- Registry 대신 이미지 tar 파일을 업로드하고 체크섬 OK 확인 후 docker load 수행
- FE·BE 이미지: 각각 `d110-frontend:dev-a42d75d33aae`, `d110-backend:dev-a42d75d33aae`
- Nginx 이미지: `nginx:1.30.6-alpine`
- 마이그레이션 이미지: `d110-backend-migration:dev-6cacd1d88147`
- Dev PostgreSQL 15.19에서 vector 0.8.4·pgcrypto 1.3 활성화 확인
- 기존 public 테이블 7개가 pg_partman·plprofiler·postgis 소속임을 확인하고 유지
- 마이그레이션 성공 후 public 테이블 41개(기존 7 + 앱 34), 적용 이력 11개 확인
- 서버 BE 환경변수 파일의 DATABASE_URL·JWT_SECRET 준비 및 파일 권한 600 확인(값 미기록)
- 서버 Compose 설정 검사 통과, `up --no-build --pull never --wait` 종료 코드 0
- FE·BE healthy, Nginx 실행 및 호스트 80 포트 연결 확인
- 서버 내부와 외부 PC에서 Nginx 경유 `/login`·`/api/v1/health` HTTP 200, DB ok 확인
- 브라우저에서 로그인 화면·스타일 표시 확인

이 단계의 확인 범위는 Dev의 기본 HTTP 배포와 DB 기본 연결이다. 이후 HTTPS 확인 결과는 아래에 기록한다.
실제 로그인·인증 유지, 정책 초기 데이터·업로드·견적·워커 연동·QA 앱 배포·CI/CD는 검증하지 않았다.
이미지는 위 태그의 소스 기준이며 현재 최신 develop 전체의 배포 완료를 뜻하지 않는다.

## Dev HTTPS 운영과 인증서 갱신

Nginx·FE·BE는 컨테이너로 운영한다. Certbot은 Let's Encrypt 인증서를 발급·갱신하는 도구이며,
필요할 때만 별도 컨테이너로 실행한다. 서버에 Nginx나 Certbot을 직접 설치한 구성이 아니다.

```text
브라우저 → Dev 도메인:80 → HTTPS:443으로 308 리다이렉트
브라우저 → Dev 도메인:443 → Nginx → frontend:3000 / backend:3000
Let's Encrypt → HTTP:80의 /.well-known/acme-challenge/ → 인증용 파일 확인
서버 cron → 갱신 스크립트 → Certbot renew → nginx -t → nginx reload
```

`https.conf`는 현재 Dev 도메인 전용이다. QA에 적용하려면 도메인·인증서 경로와
환경별 입력 파일을 준비해야 하며, 현재 파일을 그대로 사용하지 않는다.
HTTP 리다이렉트는 Dev 도메인에 적용한다. IP·다른 Host의 HTTP 요청은 `default.conf`에서 처리할 수 있다.
인증용 경로는 HTTP에서도 파일을 제공하도록 리다이렉트 대상에서 제외한다.

### 서버 파일과 컨테이너 연결

배포 폴더에서 다음 상대 위치를 유지한다. 인증서와 개인키의 내용은 출력하거나 커밋하지 않는다.
`infra/certbot/`은 `.gitignore`로 제외한다.

| 서버 경로            | 컨테이너 경로와 용도                                        |
| -------------------- | ----------------------------------------------------------- |
| `infra/certbot/www`  | Nginx·Certbot의 `/var/www/certbot`, 도메인 소유 확인용 파일 |
| `infra/certbot/conf` | Nginx·Certbot의 `/etc/letsencrypt`, 인증서·개인키·갱신 설정 |
| `infra/certbot/work` | Certbot의 `/var/lib/letsencrypt`, 작업 파일                 |
| `infra/certbot/logs` | Certbot의 `/var/log/letsencrypt`, 상세 로그                 |

파일은 서버 디스크에 남으므로 Certbot 컨테이너가 종료돼도 유지된다.
Certbot에는 쓰기 권한으로, Nginx에는 인증서와 인증용 파일을 읽기 전용(`ro`)으로 연결한다.
인증서는 `conf/live/`에서 `conf/archive/`로 연결되는 심볼릭 링크를 사용하므로
개별 인증서 파일 대신 `conf` 디렉터리 전체를 연결한다.
갱신된 파일을 실행 중인 Nginx가 사용하려면 reload로 다시 읽어야 한다.

### 수동 실행과 예약

아래 명령은 Dev 웹 서버의 Ubuntu Bash에서 사용한다. 배포 폴더는 `~/d110-deploy` 기준이다.
스크립트·Compose 입력 파일·네 개의 Certbot 디렉터리가 있어야 하며,
Nginx 컨테이너가 실행 중이고 `certbot/certbot:v5.8.0` 이미지가 서버에 준비돼 있어야 한다.
스크립트의 `--pull never`는 누락된 이미지를 자동 다운로드하지 않는다.

```bash
cd ~/d110-deploy
sudo bash infra/scripts/renew-certificate.sh dev.flickdone.co.kr dev.compose.env
echo "실행 종료 코드: $?"
```

Certbot이 저장된 발급 설정을 사용해 갱신 필요 여부를 판단한다.
갱신 시기가 아니어도 정상 종료할 수 있으며, 현재 스크립트는 이 경우에도 Nginx를 검사하고 reload한다.
`set -euo pipefail`로 명령 실패 시 종료하므로 Certbot 실패 뒤에는 설정 검사를,
설정 검사 실패 뒤에는 reload를 실행하지 않는다. `--quiet` 때문에 정상일 때 Certbot 출력이 없을 수 있다.

예약은 서버의 root crontab(`sudo crontab -e`)에 등록한다. 기존 항목을 유지하고 다음 한 줄을 추가한다.
이 예약은 저장소 파일 업로드만으로 설치되지 않으며, 각 서버에서 별도로 등록해야 한다.

```cron
17 3,15 * * * /usr/bin/bash /home/ubuntu/d110-deploy/infra/scripts/renew-certificate.sh dev.flickdone.co.kr dev.compose.env >> /var/log/d110-certbot-renew.log 2>&1
```

서버 시간 기준 매일 03:17·15:17에 실행한다. 서버 시간대는 `timedatectl`로 확인한다.
정상 출력과 오류를 같은 로그에 누적한다. 예약 등록 확인과 실제 예약 실행 성공은 별개의 확인이다.

```bash
sudo crontab -l | grep -F 'renew-certificate.sh'
sudo systemctl is-active cron
sudo tail -n 50 /var/log/d110-certbot-renew.log
```

### 실패할 때 확인할 순서

아래 명령도 Dev 서버의 배포 폴더에서 실행한다. 로그는 비밀값 포함 여부를 확인한 뒤 공유한다.

1. 예약 실행 로그와 Certbot 상세 로그에서 첫 오류를 확인한다.
   예약 전에는 실행 로그 파일이 아직 없을 수 있다.

   ```bash
   sudo tail -n 50 /var/log/d110-certbot-renew.log
   sudo tail -n 50 infra/certbot/logs/letsencrypt.log
   ```

2. Certbot 오류라면 이미지 준비 여부, 인증용 파일 경로, DNS와 외부 HTTP 80 접근을 확인한다.
   `d110-certbot` 이름 충돌이면 실행 중인 수동 발급·갱신 작업이 있는지 확인하고 임의로 제거하지 않는다.

3. Nginx 오류라면 인증서 경로·마운트와 설정 문법을 확인한다.

   ```bash
   sudo docker compose --env-file dev.compose.env -f infra/compose.base.yml -f infra/compose.server.yml ps
   sudo docker compose --env-file dev.compose.env -f infra/compose.base.yml -f infra/compose.server.yml exec -T nginx nginx -t
   sudo docker compose --env-file dev.compose.env -f infra/compose.base.yml -f infra/compose.server.yml logs --tail 50 nginx
   ```

4. 원인을 고친 뒤 수동 스크립트를 다시 실행하고 종료 코드 0을 확인한다.
   reload 명령의 성공 외에 외부 HTTPS 응답과 제공되는 인증서도 확인한다.

   ```bash
   curl -I --max-time 10 https://dev.flickdone.co.kr/login
   curl --max-time 10 https://dev.flickdone.co.kr/api/v1/health
   openssl s_client -connect dev.flickdone.co.kr:443 -servername dev.flickdone.co.kr </dev/null 2>/dev/null | openssl x509 -noout -dates
   ```

로그는 자동 누적되므로 크기를 점검하고, 별도의 로그 순환 정책은 후속 운영 작업으로 준비한다.

### HTTPS 검증 기록

서버 결과는 사용자가 직접 실행하고 대화로 전달한 내용이며, AI의 직접 서버 검증이 아니다.

- Dev 도메인으로 Let's Encrypt 인증서 발급 성공
- 외부 HTTPS `/login`·`/api/v1/health` 응답과 브라우저 인증서 경고 없음 확인
- HTTP 요청에 308 응답 및 경로·쿼리를 유지한 HTTPS Location 확인
- Certbot `renew --dry-run` 모의 갱신 성공
- 갱신 스크립트 수동 실행 성공 및 root crontab 예약 항목 표시 확인
- 예약 시간이 지난 뒤 자동 실행 성공 여부와 실제 만료 임박 인증서 갱신은 아직 미확인

로컬에서는 Bash 문법 검사와 대체 Docker 명령을 이용한 실행 흐름 검사를 수행했다.
갱신 실패 시 후속 단계 중단, Nginx 설정 검사 실패 시 reload 중단을 확인했으며,
이 검사는 실제 인증서 발급·갱신 시험과 구분한다. 현재 SonarQube MCP 도구가 없어 새 분석은 수행하지 않았다.

## QA 수동 배포와 HTTPS 확인

아래는 사용자가 QA 서버와 외부 PC에서 실행하고 대화로 전달한 결과다.
AI가 QA 서버에 직접 접속한 결과 또는 현재 최신 소스의 새 이미지 검증과 구분한다.

- 배포 전 실행 중인 컨테이너와 배포 폴더가 없음을 확인
- Dev에서 사용한 FE·BE 및 마이그레이션 이미지 파일을 재사용하는 절차로 진행
- QA DB `flickdone` 연결, pgcrypto 1.3·vector 0.8.4 확인
- 기존 테이블은 모두 확장 기능 소속이며 마이그레이션 이력이 없음을 조회로 확인
- 마이그레이션 실행 로그의 성공 메시지와 종료 코드 0 확인
- 후속 조회에서 public 테이블 41개·마이그레이션 이력 11개 확인 완료를 전달받음
- QA 전용 `backend.env`와 `qa.compose.env`를 준비하고 임시 HTTP 구성으로 실행
- 외부 도메인 인증용 파일 응답과 HTTP 앱 응답 확인 완료를 전달받음
- QA 인증서 발급 절차 후 HTTPS 전환, HTTP 308·HTTPS 로그인 200·health DB ok 확인 완료를 전달받음
- 갱신 모의 시험·스크립트 수동 실행·root crontab 등록·cron 서비스 확인 완료를 전달받음

QA 배포 폴더도 `~/d110-deploy`이며 Compose 입력 파일은 `qa.compose.env`를 사용한다.
서버의 `infra/nginx/https.conf`는 Dev 설정을 업로드한 뒤 도메인과 인증서 경로를
`qa.flickdone.co.kr`로 치환했다. 저장소의 같은 파일은 여전히 Dev 전용이다.
QA 서버 파일을 저장소 버전으로 덮어쓸 때에는 QA 도메인 치환을 다시 적용해야 한다.
환경별 설정 선택 자동화는 후속 작업이다.

QA root crontab 항목은 다음과 같다. Dev와 마찬가지로 예약 시간은 서버 시간 기준이다.

```cron
17 3,15 * * * /usr/bin/bash /home/ubuntu/d110-deploy/infra/scripts/renew-certificate.sh qa.flickdone.co.kr qa.compose.env >> /var/log/d110-certbot-renew.log 2>&1
```

HTTPS 전환 후 임시 `infra/compose.bootstrap.yml`은 더 이상 실행에 사용하지 않는다.
QA 서버의 배포 폴더에서 이번 작업으로 만든 임시 파일만 다음과 같이 정리한다.
이 정리는 안내한 절차이며, 실제 삭제 완료는 별도 확인이 필요하다.

```bash
cd ~/d110-deploy
rm -f -- infra/compose.bootstrap.yml infra/certbot/www/.well-known/acme-challenge/d110-check.txt
```

이후 QA 운영 명령은 `compose.base.yml`과 `compose.server.yml` 조합을 사용한다.
오류 확인 절차는 위 Dev 절차에서 입력 파일과 도메인을 QA 값으로 바꿔 사용한다.

남은 검증은 Dev·QA 예약 시간 이후의 실제 자동 실행 로그, 실제 인증서 갱신,
로그인·업무 흐름·워커 연동이다. CI/CD는 아직 구성하지 않았다.

이 기록을 커밋하기 전 `origin/develop` 반영으로 `0011_outbox_pending_index.sql`이 추가됐다.
Dev·QA의 적용 이력 11개는 기존 마이그레이션 이미지 기준이며, 새 마이그레이션까지 적용한 상태가 아니다.
최신 소스 배포 시 새 이미지와 추가 마이그레이션 적용을 별도로 검증해야 한다.

## 2026-10-30 CI 빌드·보관과 수동 배포

### Runner 디스크 관리 — 2026-11-06 보완

MR 이미지는 `mr-<커밋 SHA 축약>-<작업 ID>`로 태그를 구분한다. FE·BE·마이그레이션·CPU 워커
빌드 작업 종료 후 `after_script`에서 자기 작업의 태그만 제거한다. 강제 삭제는 하지 않으며
배포 이미지는 이 단계에서 삭제하지 않는다. 태그를 지운 뒤 `--reclaim`으로 보관 파일·BuildKit 캐시를
빌드 직전과 같은 정책으로 정리해, 빌드가 남긴 캐시가 다음 빌드까지 Runner 여유 공간을 줄이지 않게 한다.
작업이 강제 종료되거나 Runner가 중단되면 after_script가 실행되지 않을 수 있어 별도 사용량 확인도 필요하다.

`runner-check`는 `maintain-runner-storage.py --prune-archives`로 최근 파이프라인 3개를 보관하고 여유 공간을 출력한다.
7GiB 미만이어도 이미지 빌드가 없는 파이프라인을 실패시키지 않는다.
실제 MR 이미지 빌드와 웹·워커 배포 빌드는 직전에 `--require-free`, 끝난 뒤 `--reclaim`으로 실행해 다음 정책을 적용한다.
`--reclaim`은 `--require-free`와 같이 정리하지만 7GiB 미만이어도 작업을 실패시키지 않는다(다음 빌드 직전에 다시 검사한다).

- Runner의 배포 압축파일은 Dev·QA를 합쳐 파이프라인 ID가 큰 순서로 최근 3개만 보관한다.
  한 파이프라인의 FE·BE·마이그레이션·워커 파일은 한 보관 단위다. 7일 유예 없이 초과분을 정리한다.
- 현재 배포 마커·버전 태그·`.awaiting-rollout`도 보관 개수를 늘리지 않는다. 3개 밖의 Runner 압축파일은 삭제되며,
  다시 필요하면 빌드해야 한다. 배포 서버의 릴리스·실행 이미지·DB는 이 정리의 대상에 포함되지 않는다.
- 정리는 `$HOME/d110-images/<40자리 SHA>/<파이프라인 ID>` 아래로 한정하고 심볼릭 링크·알 수 없는
  메타데이터가 있으면 삭제하지 않고 그대로 둔다. 해당 경로는 정상 배포 보관 개수에서 제외한다.
- CI 사전 검사와 빌드 직전·직후에 정리한다. 웹은 빌드부터 서버 전송·준비까지 끝난 뒤 작업의 `after_script`에서 정리한다.
  워커는 전송·적용이 끝난 뒤 EXIT 처리에서 정리한다. 작업 실패 때도 정리하며 강제 종료로 생략되면 다음 CI에서 정리한다.
  이전 파이프라인을 재빌드하는 동안에는 현재 작업이 만든 압축파일을 준비 단계까지 사용하고, 작업 종료 후 다시 3개로 맞춘다.
- Runner의 `.deployed-dev`·`.deployed-qa`는 추가로 기록하지 않는다. 배포 서버의 `.deployed-pipeline`은 중복 적용 검사와 워커 버전 확인에 사용한다.
- FE·BE·마이그레이션·CPU 워커 배포 빌드는 압축 파일 생성과 `gzip -t` 무결성 검사, 체크섬·이미지 메타데이터 저장이
  모두 성공하면 해당 작업이 만든 Runner 이미지 태그를 즉시 `docker image rm`으로 제거한다.
  커밋·버전 태그 모두 같은 정책이며, 최신 이미지 3개를 따로 남기지 않는다. 보관·롤백 기준은 압축 파일이다.
  마이그레이션 이미지의 자체 검사는 압축 전에 완료하며 이후 전송·서버 load·배포는 압축 파일을 사용한다.
  저장·검증에 실패한 이미지와 과거 잔여 이미지는 자동 일괄 삭제하지 않는다. 실패 원인 확인 후 별도 정리한다.
  강제 삭제는 하지 않으며 다른 작업의 태그·컨테이너·볼륨과 서버 이미지는 건드리지 않는다.
- 여유 공간이 12GiB 미만이면 `docker buildx prune --all --force --filter 'type!=exec.cachemount' --max-used-space 3GB --min-free-space 12884901888`로
  일반 빌드 캐시부터 정리한다. pnpm의 `/pnpm/store`와 pip의 `/root/.cache/pip` 다운로드 캐시는
  `exec.cachemount`이므로 이 단계에서 보존한다. Dockerfile은 이미 캐시 마운트를 사용하며 MR·배포의 캐시 ID를 구분한다.
  `3GB`는 정리 목표이며 보존 필터가 적용된 다운로드 캐시까지 3GB 이하로 제한한다는 뜻은 아니다.
- 일반 캐시 정리 후에도 여유가 7GiB 미만이면 필터 없이 미사용 캐시 전체를 정리한다.
  이때만 pnpm·pip 캐시도 삭제 대상에 포함된다. 최종 여유가 7GiB 이상이면 빌드를 진행하며,
  7GiB 미만이면 중단한다. 7GiB 이상~12GiB 미만에서는 목표 미달 안내를 출력하고 다운로드 캐시를 보존한다.
  전체 정리나 BuildKit 자체 GC로 캐시가 사라진 뒤의 첫 빌드는 다운로드·컴파일이 다시 필요할 수 있다.
  필터 동작은 [Docker buildx prune 문서](https://docs.docker.com/reference/cli/docker/buildx/prune/#filter)에 따른다.
- `--require-free`로 정리 후에도 7GiB 미만이면 현재 여유 공간과 원인을 출력하고 해당 빌드를 중단한다.
- 최소 기준은 운영자의 명시적 요청으로 기존 8GiB에서 7GiB로 낮췄다. 7GiB는 측정으로 산출한 필요 공간이 아니라
  빌드를 시도할 운영상 하한이다. 실제 7GiB에서 빌드 성공·최대 디스크 사용량은 검증하지 않았으며,
  회귀 검사는 7GiB 이상 허용·미만 차단이라는 분기만 확인한다. 실제 Runner 검증은 캐시 정리 후
  14,771MiB에서 시작한 프론트 빌드 성공이므로 7GiB의 충분성을 입증하지 않는다. 정리 목표 12GiB는 유지한다.
- 실행 컨테이너·Docker 볼륨·Dev/QA 서버 데이터는 이 정책으로 삭제하지 않는다.

2026-11-06 실제 Runner 진단에서 29GB 디스크 사용률 95%, 여유 1.5GB였고 inode 사용률은 24%였다.
완료된 MR의 이전 이미지 26개만 일회성 정리해 여유 5.8GB·사용률 80%를 확인했다.
현재 배포본·열린 MR·최근 완료 MR과 배포 파일 3개는 보존했고 캐시 전체 삭제는 하지 않았다.
실패한 프론트 작업 853026의 재시도 853721은 성공했다. 일회성 삭제 CI는 실행 후 제거했다.

검증: `node infra/scripts/test-ci.cjs`, Linux에서
`python3 infra/scripts/test-maintain-runner-storage.py`. 캐시 정리 테스트는 Docker를 모의 처리한다.
자동 정책은 해당 변경의 MR 머지 후 적용되며, 일회성 복구와 구분한다.

당분간 CI는 이미지 빌드·파일 보관까지만 담당한다. 배포는 사용자가 기존에 허용된
PC의 SSH 경로로 수행한다. 임시 Runner에서 Dev 웹 서버의 SSH 포트 연결이 실패했으며,
보안그룹이 원인일 가능성은 있지만 원인으로 확정하지는 않았다.
서버 접속 키는 아래 Protected File 변수로 전달하며 DB 비밀값은 서버 환경파일에 유지한다.

### CI 결과물 준비

MR 생성·추가 커밋 시 `rules:changes`가 대상 브랜치와 비교해 필요한 이미지 빌드를 자동 실행한다.
같은 pipeline 안에서는 `runner-check` → BE → FE → 마이그레이션 순서이며,
변경이 없는 작업은 생략하고 앞 작업이 실패하면 뒤 단계는 실행하지 않는다.
MR 빌드는 이미지 생성까지만 검증하며 압축·보관·배포를 하지 않는다. 실패를 허용하지 않는다.
문서만 변경해 이미지 빌드가 없더라도 `runner-check`는 실행하므로 빈 파이프라인이 되지 않는다.
기능 브랜치의 일반 push 파이프라인은 만들지 않아 MR 파이프라인과 중복하지 않는다.
각 빌드는 저장소 소스로 이미지를 만들며 GitLab artifact 업로드·다운로드를 사용하지 않는다.
마이그레이션 작업도 이미지를 만드는 작업이며 실제 DB에는 접속하지 않는다.

| 변경 내용                                             | 실행할 이미지 빌드 |
| ----------------------------------------------------- | ------------------ |
| FE 소스·패키지·빌드 설정·Dockerfile                   | FE                 |
| BE 소스·패키지·빌드 설정·Dockerfile, 공통 로그 패키지 | BE·마이그레이션    |
| Drizzle SQL·저널·설정                                 | 마이그레이션       |
| 루트 패키지·잠금 파일·workspace·CI 설정               | 세 이미지 모두     |
| 위 입력과 무관한 문서                                 | 이미지 빌드 없음   |

마이그레이션 이미지는 BE의 build 단계를 상속하므로 BE 빌드 입력 변경도 영향을 준다.
보호된 `develop` 머지 시에는 기본 검사만 한다. `dev-deploy` 버튼을 누르면
`build-release.sh`가 세 이미지를 빌드·압축·보관하고 전송·배포로 이어진다.
보호된 버전 태그는 QA 배포 작업 안에서 세 이미지를 빌드·보관한다.
`main`의 일반 파이프라인은 기본 검사만 하며 버전 태그를 만들기 전에는 배포하지 않는다.
MR 검증은 기본적으로 소스 브랜치 코드 기준이며 머지 결과 검증과 다르다.

### MR 머지 차단 설정 (프로젝트 관리자)

Settings → Merge requests → Merge checks에서 아래와 같이 설정하고 저장한다.

- `Pipelines must succeed`: 활성화
- `Skipped pipelines are considered successful`: 비활성화

이 설정은 YAML만으로 적용되지 않는다. 기존 리뷰 승인 절차는 유지한다.
CI 설정을 먼저 기본 브랜치에 반영한 뒤 옵션을 활성화해 기존 MR이 파이프라인 없이 막히지 않게 한다.
MR의 최신 커밋에서 빌드를 실패시키면 머지 차단, 수정 커밋의 파이프라인이 성공하면
파이프라인 조건이 해제되는지 확인한다. 리뷰 승인은 별도로 필요하다.

로컬 검증은 의존성 설치 후 `node infra/scripts/test-ci.cjs`로 실행한다.
실제 GitLab 규칙 평가나 머지 차단 설정을 대신하지 않으며 Docker와 디렉터리 생성 명령은
모의 처리한다. MR 빌드 성공·실패, 배포 압축·체크섬과 저장 실패 시 중단을 검사한다.

| 작업                      | 이미지                          | 보관 파일                                                                                                |
| ------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `frontend-build`          | `d110-frontend:<태그>`          | `frontend-image.tar.gz`, `frontend-image.tar.gz.sha256`, `frontend-image.txt`                            |
| `backend-build`           | `d110-backend:<태그>`           | `backend-image.tar.gz`, `backend-image.tar.gz.sha256`, `backend-image.txt`                               |
| `backend-migration-build` | `d110-backend-migration:<태그>` | `backend-migration-image.tar.gz`, `backend-migration-image.tar.gz.sha256`, `backend-migration-image.txt` |

태그 pipeline은 Git 태그의 앞 `v`를 제거한 버전, 브랜치 pipeline은 커밋 ID 앞 8자리를 쓴다.
위 이름의 작업은 MR 빌드 검증용이며 보관 파일은 `build-release.sh`가 배포 시 생성한다.
각 txt 파일에는 `docker load` 후 사용할 실제 이미지 이름과 태그를 기록한다.
MR 검증에는 보관 파일이 생기지 않는다. `develop` 배포는 같은 커밋의 세 이미지를 사용한다.
Dev 수동 배포 전 대상 커밋·테스트 내용·사용 시간을 팀에 공지하고, 테스트 중 추가 배포는 담당자와 합의한다. 운영 규칙과 공지 예시는 [RELEASE.md](../docs/RELEASE.md)의 Dev 수동 배포 절을 따른다.
정식 릴리스 태그 pipeline은 세 이미지를 모두 만든다.

결과물은 Runner 작업 계정의 `$HOME/d110-images/<전체 커밋 SHA>/<pipeline ID>/`에 저장한다.
커밋과 pipeline별로 폴더를 나누어 다른 실행의 파일이 섞이는 것을 방지한다.
CI 로그의 `Saved image files to ...`에서 정확한 폴더를 확인하고,
해당 폴더를 읽을 권한이 있는 SSH 계정이 있다면 SFTP로 PC에 내려받는다.
Runner SSH 권한이 없다면 담당자에게 파일 전달을 요청하거나 후속 배포 작업에서 전송해야 한다.
GitLab에는 대용량 파일을 업로드하지 않는다.

#### 이미지 빌드 전 배포 서버 검사

Dev 웹 배포는 `cleanup-deploy-images.py`를 서버에 표준입력으로 전달해 7GiB 검사 전에
오래된 D110 이미지 태그를 정리한다. 프론트·백엔드는 같은 웹 서버에서 정리한다.
대상은 `d110-frontend`, `d110-backend`, `d110-backend-migration`의 과거 버전이다.
배포 예정 태그와 현재 Compose가 지정한 이미지, 현재 백엔드와 같은 태그의 마이그레이션 이미지를 보존한다.
모든 실행·중지 컨테이너가 참조하는 이미지 ID와 그 별칭도 보존한다. 배포 완료 후 일반적으로 새 버전과 직전 버전이 남는다.
Nginx·Certbot·로그 수집기 같은 공용 이미지와 Docker 볼륨은 정리 대상에 넣지 않는다.

정리는 기존 `.deploy.lock`을 잡고 수행하며, `.deployed-pipeline`보다 오래된 요청은 삭제 전에 거부한다.
컨테이너·이미지 조회나 삭제가 실패하면 준비 작업이 실패하고 이미지 빌드를 시작하지 않는다.
성공 로그는 `IMAGE_RETENTION_OK`, 실패 로그는 `IMAGE_RETENTION_FAILED`로 확인한다.
서버의 `releases/` 압축파일은 이미지 태그와 별도 보관물이므로 용량을 함께 확인한다.

Dev 하위 파이프라인의 `prepare-deployment`와 QA의 `qa-deploy`는
`check-deploy-from-runner.sh`로 대상 웹 서버를 먼저 검사한다.
SSH 서버 호스트키를 검증한 뒤 실제 `deploy` 계정으로 `check-deploy-target.py`를 실행한다.
웹 Compose 사전 검사는 현재 배포본 기준이다. 새 릴리스의 Compose 변경은 기존대로 이미지 전송 후, 앱 교체 전에 검사한다.
환경파일 내용과 Docker·Compose의 상세 오류는 로그에 출력하지 않는다. 권한 변경·파일 생성·컨테이너 교체·DB 작업도 하지 않는다.

- 배포 폴더·releases·infra·Nginx 설정 폴더의 읽기·쓰기·진입 권한
- Compose 환경파일과 교체 대상 설정 파일의 읽기·쓰기 권한, 백엔드 환경파일의 읽기 권한
- Docker 엔진·Compose 사용 가능 여부와 웹 Compose 설정 유효성
- 배포 폴더 및 Docker 저장소 파일시스템의 최소 7GiB 여유

CPU 워커도 이미지 빌드 전에 같은 검사를 전용 서버에서 실행한다. 워커 환경파일 2개를 확인하고,
이전 배포가 있으면 그 배포의 Compose 설정을 검사한다. 첫 배포는 기존 Compose 설정 검사를 생략한다.
새 워커 이미지의 `--check-config`와 새 Compose 설정 검사는 기존대로 이미지 전송 후, 워커 교체 전에 수행한다.
7GiB는 명백한 공간 부족을 차단하는 초기 하한이며, 새 이미지 크기·다른 작업의 공간 사용까지 보장하지 않는다.
검사 이후에도 권한·디스크 상태는 변할 수 있어 기존 배포 시점 검사와 잠금은 유지한다.

실패 시 `PREFLIGHT_FAILED`와 다음 원인을 확인한다. 실패하면 뒤의 이미지 빌드를 시작하지 않는다.

| 오류 | 조치 |
| --- | --- |
| `BACKEND_ENV_UNREADABLE` | 서버 담당자가 백엔드 환경파일의 소유권·deploy 읽기 ACL 확인 |
| `DEPLOY_DIRECTORY_ACCESS_DENIED` | 표시된 상대 경로의 deploy 쓰기·진입 권한 확인 |
| `COMPOSE_ENV_ACCESS_DENIED`·`DEPLOY_CONFIG_ACCESS_DENIED` | 배포 시 갱신할 파일의 읽기·쓰기 권한 확인 |
| `WORKER_ENV_UNREADABLE` | 워커 환경파일 준비 및 배포 계정 읽기 권한 확인 |
| `DOCKER_UNAVAILABLE`·`COMPOSE_UNAVAILABLE` | Docker 서비스·계정 실행 권한·Compose 설치 확인 |
| `DISK_FREE_BELOW_7_GIB` | 서버의 보관 파일·미사용 이미지 정책 점검 또는 용량 증설 |
| `COMPOSE_CONFIG_INVALID` | 비밀값을 노출하지 않는 서버 터미널에서 Compose 설정 확인 |

`backend.env`에 `chmod 600`을 적용하면 deploy ACL 항목이 남아도 ACL 마스크가 읽기를 막을 수 있다.
비밀값 변경 후에는 실제 배포 계정의 읽기 가능 여부를 다시 확인한다. 권한 복구는 해당 서버·계정·파일에 승인된 범위에서 수행한다.

#### Runner 보관 폴더 준비

`runner-check`가 작업 계정의 홈 아래에 보관 폴더를 직접 만든다.
관리자의 디렉터리 생성이나 Runner 서비스 재시작은 필요하지 않다.

```bash
mkdir -p -m 750 "$HOME/d110-images"
test -w "$HOME/d110-images"
```

작업 계정이 폴더를 소유하며, 파일은 `640`으로 저장한다.
다른 SSH 계정의 읽기 권한은 자동으로 부여하지 않는다.
홈 폴더에 쓰기 권한이 없거나 디스크가 가득 차면 작업은 실패한다.

이 폴더는 CI checkout 밖에 있어 checkout 정리와 별개로 유지되며 자동 만료되지 않는다.
용량을 주기적으로 확인하고 배포·롤백에 필요한 버전을 남긴 뒤 불필요한 결과물만 수동 정리한다.
작업 재시도는 같은 pipeline 폴더의 해당 이미지 파일을 덮어쓰므로, 성공 완료를 확인한 뒤 다운로드한다.
현재는 태그 `d110`이 한 Runner를 가리킨다는 전제다.
Runner를 옮기면 필요한 파일도 이전해야 하며, 여러 Runner를 쓸 때는 Registry나 공용 저장소로 전환한다.

### CI 배포 (Dev 수동 시작·QA 버전 태그)

- 보호 브랜치 `develop` 파이프라인은 기본 검사만 하며 Dev를 변경하지 않는다.
  테스트할 커밋의 파이프라인에서 `dev-deploy`의 실행 버튼을 누르면 세 이미지의
  빌드·압축·보관·전송·교체·헬스체크·실패 시 복구를 순서대로 실행한다.
  테스트 중에는 추가 배포 버튼을 누르지 않고 팀에 현재 테스트 커밋을 공유한다.
  시작 버튼은 선택 사항이므로 실행하지 않아도 검사 파이프라인은 성공할 수 있다.
  버튼은 요청 접수만 하고, `dev-rollout`이 필수 하위 파이프라인의 결과를 전달한다.
  실행 후 사전 검사·빌드·준비·DB 마이그레이션·앱 배포 실패는 상위 파이프라인도 실패시킨다.
- 보호된 `vMAJOR.MINOR.PATCH` 태그는 현재 `main` 커밋과 일치할 때만 QA에 배포한다.
- 기능 브랜치는 MR에서 변경된 이미지만 빌드 검증한다. Dev·QA 배포 키는 Protected로 유지한다.
- Runner 태그 `d110`은 한 Runner를 가리켜야 한다. 결과물은 그 Runner 홈에 보관한다.
- pnpm 다운로드는 BuildKit cache mount에 보관하며 MR(`mr`)과 배포(`protected`)의 캐시를
  분리한다. 일반 로컬 빌드는 `local` 캐시를 쓴다. 캐시를 처음 채우는 빌드는 느릴 수 있고
  Runner 교체·캐시 정리 후에는 다시 다운로드한다. Next.js 빌드 캐시는 이번 변경에 포함하지 않는다.
- 압축은 `docker save | gzip`으로 스트리밍해 중간의 큰 `.tar` 파일 생성을 생략한다.
  저장 실패 시 체크섬·메타데이터 생성과 배포를 진행하지 않는다.
- GitLab의 `resource_group`과 서버의 `flock`으로 같은 환경의 배포가 겹치지 않게 한다.
- 새 이미지는 체크섬 검사 후 로드한다. FE·BE를 교체하고 최대 180초 헬스체크 후 Nginx를 reload한다.
- 실패하면 Compose 입력 파일의 이전 이미지 값을 복원하고 FE·BE를 다시 실행한다.
  복구도 실패하면 작업을 실패 상태로 남기므로 운영자 확인이 필요하다. 무중단 배포는 아니다.
- 이미 배포된 파이프라인보다 오래된 번호는 거부한다. 과거 버전으로 되돌리는 수동 롤백은 별도 절차다.
- 앱 교체 전에 마이그레이션 이미지로 DB 적용 이력을 읽기 전용 조회한다. 미적용 SQL이 있으면
  아래 승인 절차로 진행한다. 애플리케이션 롤백은 DB를 복구하지 않는다.

서버에는 `deploy` 계정이 접근 가능한 `~/d110-deploy`와 환경별 `dev.compose.env` 또는
`qa.compose.env`, 그 파일이 가리키는 백엔드 환경파일이 필요하다. 기존 서버별 Compose·Nginx 설정과
인증서는 사용하며 CI가 덮어쓰지 않는다. 인프라 설정 변경은 별도로 검토·반영해야 한다.
기존 배포 폴더로 연결하는 경우 상위 폴더 통과 권한, Compose 입력 파일 읽기·교체 권한,
백엔드 환경파일 읽기 권한, releases 폴더 쓰기 권한을 관리자가 준비해야 한다.
인증서 갱신 경로는 유지해야 하며, 이 권한 준비 없이 자동 배포를 활성화하지 않는다.

GitLab 변수 `DEV_DEPLOY_HOST`, `QA_DEPLOY_HOST`는 일반 변수로, `DEV_DEPLOY_SSH_KEY`,
`QA_DEPLOY_SSH_KEY`, `SSH_KNOWN_HOSTS`는 File 타입으로 등록한다. 모두 Protected로 설정하고
호스트 키는 신뢰하는 접속에서 검증한다. 비밀값은 저장소에 넣지 않는다.

검증: Linux에서 `python3 infra/scripts/test-deploy-release.py`를 실행한다.
Docker는 모의 처리하며 성공·헬스체크 실패 복구·체크섬 오류·과거 배포 차단을 확인한다.

### 수동 배포 순서

자동 배포에서는 다음 승인 절차를 사용한다. 아래 수동 명령 절차는 비상 수동 배포용이다.

1. Dev는 `dev-deploy`를 수동 실행하면 `dev-rollout`이 여는 하위 파이프라인의
   `prepare-deployment`에서 준비한다. QA는 보호된 버전 태그의 `qa-deploy`에서 준비한다.
   준비 작업은 이미지 빌드·전송과 읽기 전용 DB 조회만 수행한다.
2. 준비 작업의 작은 artifact인 `migration-review.md`에서 미적용 SQL을 검토한다.
   이미지 압축 파일이나 서버 환경파일은 GitLab artifact에 올리지 않는다.
3. Dev는 하위 파이프라인의 `rollout`, QA는 `qa-rollout`에서 생성된 하위 파이프라인을 연다.
   미적용 SQL이 없으면 `deploy-app`이 자동 진행하고, 있으면
   `approve-migrations-and-deploy`가 수동 승인 대기한다. SQL·백업 필요성·구버전 앱 호환성을
   확인한 운영자가 해당 버튼을 실행한다. 별도 인원의 승인을 강제하는 GitLab 결재 기능은 아니다.
4. 승인 당시의 SQL 해시·DB 적용 이력이 현재와 같을 때만 마이그레이션을 적용한다.
   이력 불일치·동시 실행·적용 실패는 앱 교체 전에 중단한다. 마이그레이션 쿼리 제한은 5분이다.
   다른 도구로 수동 마이그레이션을 동시에 실행하지 않는다.
5. DB 적용 후 FE·BE를 갱신한다. 앱 실패 시 이전 이미지로 복구하지만 DB 변경은 유지된다.

Dev의 서비스 DB 백업과 별도 DB 복원 검증은 [DB_BACKUP.md](DB_BACKUP.md)를 따른다.
백업 파일 생성과 실제 복원 성공은 구분하며, 이 도구는 정기 백업·오프사이트 보관을 자동 구성하지 않는다.
   삭제·이름 변경 등은 구버전 앱도 동작하도록 나누어 배포해야 한다.

승인 대기 중 다른 배포가 DB를 바꾸면 새 계획으로 다시 준비해야 한다. 이미 시도한 릴리스 폴더를
재사용하지 말고 새 파이프라인을 실행한다. Dev는 `dev-rollout`에서 상위 파이프라인 ID를
`RELEASE_PIPELINE_ID`로 전달한다. 빌드 보관·준비·앱·워커 적용 모두 이 ID를 사용한다.
하위 파이프라인 생성 시각과 무관하게 기존 상위 ID 순서 검사를 유지하므로,
새 커밋을 배포한 뒤 오래된 파이프라인의 버튼을 눌러도 과거 배포는 거부된다.

CPU 워커 2종은 앱 배포 성공 후 같은 하위 파이프라인의 별도 수동 작업에서 배포한다.
준비할 환경파일·SSH 변수·Pub/Sub 정보는 [WORKER.md](WORKER.md)를 따른다.

#### 배포 상태 해석 (S15P31D110-270)

| 상황 | 상위 파이프라인 기대 상태 | 환경 배포 기록 |
| --- | --- | --- |
| Dev 버튼 미실행, 검사 성공 | 성공 (`dev-rollout`은 건너뜀) | 새 배포 없음 |
| Dev 시작 후 사전 검사·필수 빌드·준비 실패 | 실패 | 새 서비스 배포 성공 기록 없음 |
| 준비 완료, DB 승인 대기 | 대기/진행 중, 성공 아님 | 새 서비스 배포 성공 기록 없음 |
| 승인한 DB 마이그레이션 또는 앱 적용 실패 | 실패 | 앱 적용 작업이 시작됐다면 실패 기록 |
| 앱 적용·헬스체크 성공, CPU 워커 미실행 | 성공 | 웹 환경 `dev` 또는 `qa` 성공 |
| 앱 성공 후 선택 CPU 워커 실패 | 경고를 동반한 성공 | 웹 성공 유지, `dev/cpu-workers` 또는 `qa/cpu-workers` 실패 |

`dev-deploy`의 초록색은 요청 접수 성공이다. 실제 완료는 `dev-rollout`과 최종 앱 작업으로 확인한다.
준비 작업은 `environment.action: prepare`라 서비스 배포 기록을 만들지 않는다.
앱과 CPU 워커의 환경 이름도 분리해 워커 결과가 웹 배포 기록을 덮어쓰지 않게 한다.
CPU 워커는 선택 작업이므로 실패해도 웹 배포 전체를 실패시키지 않으며, 해당 작업 로그에서 따로 대응한다.

Dev는 선택 수동 요청 → 필수 bridge → 준비 하위 파이프라인 → 앱 하위 파이프라인의 구조다.
수동 요청을 실행하지 않으면 `needs`로 연결된 bridge도 건너뛴다.
요청을 실행하면 두 bridge의 `strategy: mirror`가 필수 실패와 DB 승인 대기를 상위로 전달한다.
bridge에는 `resource_group`을 걸지 않는다. 하위 작업이 같은 잠금을 얻어야 하므로 교착될 수 있다.
기존 서버 잠금·마이그레이션 해시 검사·실패 시 복구는 그대로 적용한다.

필요 버전은 `strategy: mirror`가 도입된 GitLab 18.2 이상이며, 작업 시 서버는 18.11.5였다.
근거: [수동 작업과 needs](https://about.gitlab.com/blog/dag-manual-fix/),
[trigger:strategy](https://docs.gitlab.com/ci/yaml/#triggerstrategy).
Dev는 하위 파이프라인 두 단계 한도를 사용하므로 앱 하위에서 다시 자식 파이프라인을 추가하면 안 된다.

검증은 `test-ci.cjs`의 선택 버튼·필수 mirror 연결 검사와 준비 명령 실패 모의 실행,
`test-create-rollout.py`의 승인/환경 분리·생성된 작업의 상태 정책 모의 검사를 사용한다.
모의 상태 계산은 GitLab 스케줄러 실행 증거가 아니다.
CI Lint도 문법·설정 검증이며 실제 배포 검증을 대신하지 않는다.
반영 후 별도 검증 환경에서 미실행 후 뒤늦은 버튼 실행, 필수 단계 실패, DB 승인 대기,
선택 워커 미실행/실패를 실제 CI로 확인해야 한다. 수동 요청 자체의 Runner 장애는 허용 실패로 남으므로
요청 성공 후 `dev-rollout`이 시작됐는지도 확인한다.

2026-11-16 로컬 검증: `test-ci.cjs`의 설정 검사·Dev/QA 준비 8개 모의 실행과
`test-create-rollout.py` 5개 테스트, DB 연결을 모의 처리한 `migration-plan.test.cjs` 10개 테스트를 통과했다.
GitLab 18.11.5 CI Lint에서 루트 설정
(develop 생성 dry-run 포함), Dev 준비 설정, Dev/QA의 승인 유무별 생성 설정 4개가 오류·경고 없이 유효했다.
실제 CI 실행·서비스 배포·DB 변경은 하지 않았다. 기존 사전 검사 13개 중 2개는 Windows의
WSL Bash 부재·경로 구분자 차이로 실패했으며, Docker 엔진 부재로 Linux 전체 회귀 검증은 남아 있다.

검증: `node --test backend/tools/migration-plan.test.cjs`와 Linux의
`python3 infra/scripts/test-create-rollout.py`, `python3 infra/scripts/test-deploy-release.py`.
실제 DB 마이그레이션·GitLab 하위 파이프라인 실행 결과와 모의 검증을 구분한다.

2026-11-05 승인 흐름 검증: 마이그레이션 계획·잠금 단위 테스트 10건과 Linux 배포 모의 회귀
9건을 통과했다. 승인 누락·계획 변경·마이그레이션 실패 시 앱 교체 중단과 앱 실패 시 이전 이미지
복구를 검사했다. 실제 서버 DB 변경과 GitLab 승인 버튼 실행 검증은 아직 수행하지 않았다.

1. Dev부터 진행한다. Runner에서 PC로 내려받은 이미지·체크섬·이미지 이름 txt를 기존 PC의
   SSH 접속 경로로 서버의 태그별 폴더에 전송한다. 개발 배포는 변경된 이미지당 3개 파일만,
   전체 릴리스는 같은 pipeline의 세 이미지에 해당하는 9개 파일을 받는다. QA는 Dev 검증 후 같은 파일을 사용한다.
2. 전송한 폴더에서 받은 파일의 체크섬을 검사한다. 하나라도 실패하면 이미지 등록·배포를 멈춘다.
   아래는 세 이미지 모두 받은 경우이며 일부만 받았다면 해당 파일의 검사만 실행한다.

   ```bash
   sha256sum -c frontend-image.tar.gz.sha256 &&
   sha256sum -c backend-image.tar.gz.sha256 &&
   sha256sum -c backend-migration-image.tar.gz.sha256
   ```

3. 검사 성공 후 `docker load`로 각 이미지를 등록한다. 이미지 등록만으로 실행 중인 앱이나
   DB가 바뀌지는 않는다. 사용 중인 FE·BE 태그와 입력 파일은 복구를 위해 보존한다.
4. 앱 교체 전에 기존 DB 적용 이력과 미적용 SQL을 검토한다. 현재 기록상 서버에는
   `0000`~`0010`의 11개만 적용했다. `0011`은 인덱스 추가이고 `0012`는
   `users.company_name` 컬럼 삭제이므로, 데이터 보존·백업과 구버전 앱 호환성을 확인한 뒤
   DB 변경을 별도로 진행한다. 새 이미지를 받았다는 이유만으로 마이그레이션을 자동 실행하지 않는다.
5. DB와 실행 설정이 새 앱에 맞게 준비됐으면 txt에 기록된 이름·태그를 확인해
   Compose 입력 파일에서 교체할 서비스의 이미지 태그만 바꾸고
   `compose.base.yml` + `compose.server.yml`로 갱신한다. BE 환경 파일·인증서는 유지한다.
   QA의 `https.conf`는 QA 도메인을 유지하고 Dev용 저장소 파일로 덮어쓰지 않는다.
6. 앱 교체 후 Nginx 설정 검사와 reload, FE·BE 상태, 외부 HTTPS·health를 확인한다.
   실제 로그인·업무 흐름은 별도 검증한다. 앱 이미지 되돌리기만으로 DB 삭제 컬럼이 복구되는 것은 아니다.

이 순서는 수동 배포 준비 절차이며 이번 CI 작업에서 서버 갱신·DB 변경을 수행하지 않았다.
저장소의 Registry 기반 정식 릴리스 규칙과 현재 파일 전달 방식을 일치시키는 팀 합의는 후속 과제다.

### 2026-10-30 검증 기록

- 사용자가 pipeline `8972d9c`의 FE·BE 빌드와 두 artifact의 파일 목록·업로드 성공을 확인했다.
- 사용자가 마이그레이션 이미지 파일 생성 후 GitLab 업로드 HTTP 413 실패를 전달했다. 파일 크기는 259,964,941 bytes였다.
- 이에 세 이미지 모두 Runner 폴더 보관 방식으로 변경했다. 실제 Runner의 권한 설정과 새 CI 실행은 별도 확인해야 한다.
- 로컬 YAML 파싱·변경 경로 19건 검사와 가짜 이미지 6건의 압축·메타데이터·체크섬, pipeline별 분리, 저장 전 실패 중단 검사를 통과했다. Docker·파일 복사는 모의 실행했으며 Linux 소유권·그룹 권한 검증은 포함하지 않는다.
- 새 보관 방식의 다운로드 후 체크섬 검사·서버 load·앱 교체·DB 적용은 아직 수행하지 않았다.
- 당시 CI의 앱 lint·단위 테스트와 자동 배포는 구성하지 않았다.

### 2026-11-05 CI/CD 검증 상태

- 사용자가 기업 Runner의 세 이미지 빌드·보관 성공을 전달했다.
- MR 변경 경로 선택과 모의 빌드 6건을 로컬에서 검증했다. 빌드 실패는 실패로 종료되고,
  MR 빌드 성공 후에는 이미지 압축·보관을 실행하지 않는 것을 확인했다.
- Dev 서버 임시 디렉터리에서 Docker를 모의 처리한 배포 회귀 테스트 5건을 통과했다.
  실제 컨테이너 교체·DB 변경·롤백을 실행한 결과는 아니다.
- Dev 수동 시작·QA 태그 배포 코드는 준비했으며 실제 GitLab 배포 파이프라인은 미검증이다.
- 기존 Dev 배포 폴더의 `deploy` 계정 접근은 최초 자동 승인 검토에서 거부됐으나,
  사용자가 구체적으로 승인한 후 ACL 도구 설치와 필요한 권한 부여를 완료했다.
  기존 소유자와 인증서 갱신 경로를 유지하며 `deploy` 홈의 배포 링크로 접근한다.
  변경 전 ACL은 서버에 비공개 백업했다. 백엔드 환경파일은 deploy가 읽을 수 있고
  무관한 nobody 계정은 읽을 수 없음을 확인했다. 환경파일 내용은 출력하지 않았다.
- deploy 계정으로 Compose 설정 검사·서비스 조회를 통과했다. FE·BE는 healthy이며
  Nginx는 실행 중이다. 이번 권한 준비에서 컨테이너를 교체하거나 DB를 변경하지 않았다.
- Dev의 실제 CI 배포 경로에서 필수 명령, Compose 설정과 Nginx 설정 검사를 통과했다.
- 사용자가 제공한 QA 호스트 공개키로 SSH 접속을 검증했다. 기존 QA Compose 입력 파일,
  백엔드 환경파일과 서버 설정 파일이 있으며 FE·BE는 healthy, Nginx는 실행 중이다.
  최초 점검에서는 QA deploy 계정이 Compose 입력 파일과 백엔드 환경파일을 읽을 수 없었다.
- QA에도 사용자의 구체적 승인 후 ACL 도구와 배포 링크를 준비했다. 변경 전 ACL은 서버에
  비공개 백업하고 기존 설정·인증서 갱신 경로를 유지했다. deploy 계정으로 실제 배포 경로의
  Compose·Nginx 설정 검사와 필수 명령 확인을 통과했고 무관한 nobody 계정의 환경파일 읽기는
  차단됨을 확인했다. QA 컨테이너 교체·DB 변경은 수행하지 않았다.
- MR !210을 생성했고 GitLab의 `Pipelines must succeed` 활성화와 skipped pipeline 성공 처리
  해제를 API로 적용·재조회했다. MR 빌드 실행 중 `ci_still_running`으로 머지가 차단됨을 확인했다.
- 경량화 변경은 GitLab CI Lint에서 오류·경고 없이 유효함을 확인했다. develop의 불필요한
  빌드·압축을 없애고 배포 버튼 안으로 옮겼으며 pnpm 다운로드 캐시를 추가했다.
  첫 캐시 생성 빌드에서 BE·FE 성공을 확인했다(각 약 128초·146초). 이는 캐시를 처음 채운 결과이며
  재사용 시 속도 개선 수치가 아니다. 캐시 재사용에 따른 시간 단축은 후속 파이프라인에서 측정한다.
- 사용자 요청에 따라 Runner의 완료된 이전 CI 커밋만 대상으로 일회성 정리를 실행했다.
  커밋 기반 이미지 태그 6개와 보관 파일 9개(461,850,816바이트)를 삭제했다.
  컨테이너 참조 이미지·버전 태그·BuildKit 캐시는 보존했으며 강제 삭제나 전체 prune은 하지 않았다.
  정리 후 재조회에서 이전 대상 파일·이미지 0개와 새 빌드 이미지 3개 보존을 확인했다.
  정리용 수동 CI 작업은 실행 후 설정에서 제거했다. Dev·QA 서버의 이미지·DB는 변경하지 않았다.
- SonarQube 도구가 연결되지 않아 새 분석과 현재 커밋의 Quality Gate는 확인하지 못했다.

## MR 워커 빌드 디스크 사용량 (S15P31D110-269)

형상 분석 워커의 MR 검증은 `--output=type=cacheonly`로 수행한다. 의존성 설치·모듈 import·이미지 단계 빌드는
유지하면서 Docker 이미지 저장소에 결과를 다시 풀어 저장하는 단계를 생략한다. 실제 워커 배포 이미지는 기존 방식으로 생성한다.

빌드 전 정리 후에도 7GiB 이상 비어 있지 않으면 빌드를 시작하지 않는다. 이 기준은 빌드 성공 보장이 아닌
최소 사전 조건이며, 더 큰 의존성이나 동시 빌드에는 Runner 디스크 확장이 필요할 수 있다.
실행 중인 컨테이너·볼륨·배포 이미지에 대한 일괄 삭제는 수행하지 않는다.

디스크 고갈로 Runner가 새 작업을 받지 못하면 CI 자체 복구가 불가능하다. Runner 호스트에서 공간 확보 후
Runner 서비스 상태를 확인해야 한다. 기존 실패 작업 Retry는 이전 YAML을 사용하므로 수정 반영 후 새 파이프라인으로 검증한다.
## Compose·Nginx 설정 릴리스 (S15P31D110-267)

웹 배포는 이미지뿐 아니라 다음 네 파일과 `config.sha256`을 릴리스 디렉터리에 전달한다.

- `infra/compose.base.yml`
- `infra/compose.server.yml`
- `infra/nginx/default.conf`
- `infra/nginx/https.conf`

HTTPS 설정은 저장소의 Dev 도메인을 배포 환경의 도메인으로 변환한다. QA에서는 server_name·리다이렉트·인증서 경로가 QA를 가리킨다.
`.env`·`backend.env`·인증서·ACME 파일은 패키지에 포함하거나 교체하지 않는다. 프로젝트 이름은 기존 `d110-web`을 유지한다.
Compose의 상대 경로는 기존 서버 `infra/`를 기준으로 해석하고, 준비 단계에서 후보 Nginx 설정만 일회성 컨테이너에 읽기 전용으로 연결해 검사한다.
Nginx 이미지가 서버에 없으면 이 검사 전에 공개 이미지 다운로드가 발생할 수 있다. 검사 컨테이너는 서비스 포트를 공개하지 않는다.

적용 직전에도 체크섬·Compose·Nginx 검사를 다시 수행한다. 검사에 실패하면 DB 변경과 서비스 교체를 시작하지 않는다.
마이그레이션 계획·실행에는 동일한 후보 Compose를 사용한다. 승인 후 적용하는 SQL의 복원은 아래 앱·설정 복원 범위에 포함되지 않는다.

앱 교체 전에는 기존 Compose 환경파일과 네 설정 파일을 비공개로 백업한다. 적용 실패 시 이전 이미지 설정과 네 파일을 복원한다.
Nginx는 포트·마운트 변경도 반영하도록 재생성하며, 복구 시에도 이전 구성으로 재생성한다. 짧은 접속 중단이 생길 수 있으며 무중단 배포는 아니다.
기존 서버 배포 디렉터리·환경파일·인증서가 준비된 서버를 대상으로 하며 최초 서버 설치를 대체하지 않는다.

검증은 `python3 infra/scripts/test-deploy-release.py`와 `python3 infra/scripts/test-release-config.py`로 실행한다.
파일 손상·설정 오류·앱/Nginx 기동 실패·Dev/QA 설정 패키징을 확인한다. 실제 DB 변경과 서비스 교체 검증은 별도다.
이 검사를 MR에서 자동 실행하려면 S15P31D110-266의 `infra-check`를 먼저 반영한다.

## 배포 자동 검증 (S15P31D110-266)

`infra-check`는 CI 설정·배포 스크립트·Compose를 바꾼 MR과 보호 브랜치/태그에서 실행한다.
`infra/scripts`의 Bash 파일 구문과 `infra/scripts/test-*.py` 회귀 검사를 확인하며, 실패하면 후속 빌드·배포를 중단한다.
검사는 임시 파일과 모의 Docker·SSH를 사용하며 실제 서비스 DB나 클라우드 비밀값을 사용하지 않는다.

```bash
for script in infra/scripts/*.sh; do bash -n "$script" || exit; done
for test in infra/scripts/test-*.py; do python3 "$test" || exit; done
```

마이그레이션 MR 빌드와 실제 릴리스 빌드는 생성한 migration 이미지에 테스트 파일만 읽기 전용으로 연결해
`node --test tools/migration-plan.test.cjs`를 실행한다. 네트워크는 차단하고, 검사가 실패하면 해당 이미지의
릴리스 보관·전송을 중단한다. 테스트 코드를 최종 이미지에 추가하거나 Runner 호스트에 Node 패키지를 설치하지 않는다.

CI 작업 조건·모의 빌드·실패 전파를 확인하는 `test-ci.cjs`도 `infra-check`에서 자동 실행한다(S15P31D110-275).
Node 컨테이너가 잠금 파일 기준으로 `@d110/ci-checks`의 YAML·glob 도구만 설치하고, 소스는 읽기 전용으로 연결한다.
앱 전체 의존성 설치나 Docker 이미지 빌드는 하지 않는다. 다운로드 캐시는 `d110-ci-checks-pnpm` 볼륨에 보관하며 Runner 호스트에는 Node 패키지를 설치하지 않는다.
일회성 컨테이너가 실패하면 `infra-check`도 실패한다. MR 이미지 빌드 중단 스위치와 관계없이 이 검사는 실행된다.
기존 개발 의존성 설치 후 아래 명령으로 로컬 검사를 재현한다. FE·BE 검사 연결(#272)과는 별도 범위다.

```bash
node infra/scripts/test-ci.cjs
node --test backend/tools/migration-plan.test.cjs
```

FE·BE 전체 lint·단위 테스트의 CI 연결은 S15P31D110-272에서 진행한다.
실제 DB 마이그레이션·서비스 배포·워커 작업 처리는 위 회귀 검사의 검증 범위가 아니다.

## Runner 장애 중 MR 빌드 임시 중단

GitLab 프로젝트 Settings → CI/CD → Variables에 `MR_IMAGE_BUILDS_ENABLED=false`를 설정하면 FE·BE·마이그레이션·CPU 워커의 MR Docker 빌드가 생성되지 않는다.
이 값은 공개 제어값이며 Type은 Variable, 환경 범위는 `*`, Protected·Masked는 해제해 MR 파이프라인에서도 사용한다. 비밀값은 넣지 않는다.
YAML 기본값은 `true`로 유지한다. 배포 작업과 Runner 확인은 유지하며, 복구 후 프로젝트 변수만 삭제하면 이 규칙을 포함한 모든 브랜치의 새 파이프라인에서 변경 경로별 빌드가 다시 실행된다.
이미 생성된 파이프라인은 자동 변경되지 않는다. 중단 조건 자체가 없는 예전 브랜치는 먼저 수정된 develop을 반영해야 한다.
머지의 파이프라인 성공 필수 조건은 이 코드 변경으로 해제되지 않는다. 빌드 중단 기간에는 자동 빌드 검증 보장이 없다.
