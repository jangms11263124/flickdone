# 웹 서비스 Compose

Nginx·FE·BE를 같은 Docker 네트워크에서 실행한다.
기존 `docker-compose.yml`의 로컬 DB·메일 서비스와 별도 구성이다.
현재 검증 범위는 로컬 HTTP 연결이며, 실제 서버 배포 완료를 의미하지 않는다.

```text
PC 127.0.0.1:8080 → Nginx:80
                    ├─ /api/ → backend:3000 → PostgreSQL
                    └─ 나머지 → frontend:3000
```

## 파일과 설정

- `compose.base.yml`: 공통 서비스·상태 검사·재시작 정책·Nginx 설정 연결
- `compose.local.yml`: 로컬 이미지 빌드·8080 포트·루트 .env·로컬 DB 네트워크
- `compose.server.yml`: 서버 이미지 이름·80 포트·BE 환경변수 파일 연결
- `nginx/default.conf`: 요청 분배, 원본 경로 유지, 프록시 헤더 설정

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
로컬은 PC loopback의 8080, 서버는 모든 IPv4 인터페이스의 80 포트로 연결한다.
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
두 Compose 파일과 `infra/nginx/default.conf`는 저장소의 상대 위치를 유지해 배치한다.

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
