# BE Docker 이미지

저장소 루트의 pnpm workspace와 잠금 파일로 NestJS API 이미지를 만든다.
FE, 별도 AI 워커, DB는 이 이미지에 포함하지 않는다.

## 단계별 역할

| 단계            | 준비하는 것                                              |
| --------------- | -------------------------------------------------------- |
| base            | Node.js 24, pnpm 11.15.1, 루트·BE 패키지 설정            |
| production-deps | 잠금 파일 기준 실행 의존성                               |
| build           | 개발 도구로 소스를 컴파일한 dist와 필수 자산             |
| runtime         | 새 Node 이미지에 dist·실행 의존성·BE package.json만 복사 |

pnpm의 상대 링크가 유지되도록 `/app/node_modules`와
`/app/backend/node_modules`를 같은 깊이로 복사한다.
현재 컨텍스트에는 src와 빌드 설정만 포함하므로 진입점은 `dist/main.js`다.
tools 등 컴파일 입력을 추가하면 출력 구조를 다시 확인한다.
Nest의 assets 설정으로 AI 프롬프트 2개와 aliases.json도 dist에 포함한다.

BE가 workspace 패키지 `@orinu/log-redaction`을 사용하므로 패키지 선언을 설치 전에,
실행 코드와 타입 파일을 컴파일 전에 복사한다.
최종 이미지에도 `/app/packages/log-redaction` 경로에 package.json·email-mask.js·email-mask.d.ts를
넣어 pnpm 링크가 가리키는 대상이 유지되게 한다. 공통 패키지의 개발 도구와 테스트는 복사하지 않는다.

production-deps의 `--ignore-scripts`는 실행 설치에서 개발용 Husky prepare를 실행하지 않게 한다.
현재 실행 패키지에 설치 스크립트가 필요한 네이티브 의존성은 없다.
해당 의존성을 추가하면 설치 정책을 재검토한다.
최종 서버는 일반 사용자 `node`로 `node dist/main.js`를 실행한다.

## 로컬 빌드·실행

Windows PowerShell, 저장소 루트에서 실행한다. Docker Desktop의 Linux 엔진이 필요하다.

```powershell
docker build --progress=plain -f backend/Dockerfile -t d110-backend:learning-runtime .
```

`backend/Dockerfile.dockerignore`는 이 Dockerfile 전용 입력 허용 목록이다.
PC node_modules·빌드 결과·.env·키·인증서를 복사하지 않는다.
의존성 설정을 소스보다 먼저 COPY하므로 소스만 변경하면 설치 캐시를 재사용할 수 있다.

실행 예시는 이 학습에서 준비한 `d110-learning-network`, `d110-learning-db`가 있을 때 사용한다.
루트 `.env`에는 로컬 테스트용 DATABASE_URL과 최소 32자의 JWT_SECRET이 필요하다.
실제 값은 Git·문서·로그에 넣지 않는다. 기존 .env를 덮어쓰지 않는다.
DATABASE_URL의 호스트는 같은 네트워크에 있는 DB 이름을 사용한다.
컨테이너의 localhost는 컨테이너 자신을 뜻한다.

```powershell
docker run -d --name d110-be-check --network d110-learning-network --env-file .env -e NODE_ENV=production -p 127.0.0.1:13000:3000 d110-backend:learning-runtime
docker logs d110-be-check
curl.exe -i http://127.0.0.1:13000/api/v1/health
docker stop --timeout 10 d110-be-check
docker inspect --format '{{.State.ExitCode}}' d110-be-check
docker rm d110-be-check
```

동일한 컨테이너 이름이나 호스트 포트가 사용 중이면 다른 이름·포트를 선택한다.
실행 중에는 health가 HTTP 200과 `{"status":"ok","checks":{"db":"ok"}}`를 반환하고,
정상 종료 후 ExitCode는 0이어야 한다. health는 DB 기본 연결만 검사한다.
위 명령은 이번에 만든 BE 검사 컨테이너만 삭제한다.

PORT의 기본값은 env.ts의 3000이다. `EXPOSE 3000`은 내부 포트를 표시할 뿐 공개하지 않는다.
`-p`가 PC의 13000번을 내부 3000번에 연결한다. PORT를 바꾸면 매핑도 맞춘다.
이미지의 NODE_ENV 기본값은 production이지만 --env-file 또는 -e로 덮어쓸 수 있다.
DB 주소·인증값은 실행 시 전달하며, 이미지 빌드에는 필요 없다.

학습 DB는 PostgreSQL 15 기본 이미지이며 pgvector와 업무 테이블은 준비하지 않았다.
학습 DB의 tmpfs 데이터는 DB 컨테이너를 멈추면 사라진다.
실제 서버에서는 이 임시 데이터 구성을 사용하지 않는다.

## 오류 확인

- 빌드 실패: 실패한 RUN과 pnpm 버전·잠금 파일부터 확인한다.
- 시작 직후 종료: docker logs의 환경변수 검사와 진입점·자산 경로를 확인한다.
- 패키지 누락: 두 node_modules의 상대 링크와 복사 위치를 확인한다.
- 접속 실패: 컨테이너 상태, PORT, 포트 매핑, 같은 네트워크인지 확인한다.
- health 503: BE 로그와 DB 주소·연결·인증을 확인한다.

## 2026-10-23 로컬 검증 기록

- 브랜치: feature/141-docker-images
- 기준 HEAD: 0a48904a5defac2b7bec0612d8da94861f6f3170, Docker 파일은 미커밋 상태
- 최종 이미지: sha256:42ad0a46022da32013a0d8af57de8b675dc512c571dc84b4ff3aad629bf18b09
- 현재 파일로 Docker build 성공(일치하는 입력의 레이어 캐시 사용), EXPOSE 3000/tcp 확인
- production 모드·uid 1000 실행, 실제 health HTTP 200·db ok, 종료 코드 0 확인
- 진입점과 필수 자산 3개, NestJS·pg 로딩 확인
- 최종 이미지에서 소스·.env·pnpm·TypeScript·Nest CLI 제외 확인
- backend typecheck·lint 성공, 기존 단위 테스트 15개 묶음·180개 통과
- 최종 확인용 BE 컨테이너는 삭제했으며, 이전 정지 BE와 학습 DB는 유지

SonarQube 프로젝트 S15P31D110을 확인했다. 현재 Dockerfile 내용의 간이 분석은 지적 0건이다.
서버에는 main 분석만 있으며, 분석 시각은 2026-10-23 01:07:57 KST, Quality Gate는 ERROR다.
이 기존 분석의 커밋 리비전은 이번 조회 결과에 제공되지 않았다.
현재 작업 브랜치 Quality Gate 조회는 404이며, 현재 미커밋 변경의 새 서버 분석은 수행하지 않았다.
기존 이슈 조회는 파일 필터와 다른 컴포넌트도 반환하여 Dockerfile 전용 이슈 목록으로 취급하지 않았다.
간이 분석 결과를 전체 분석이나 Quality Gate 통과로 해석하지 않는다.

업무 API·마이그레이션·pgvector·AI 워커·기업 DB·Dev/QA 서버는 이번 검증에 포함하지 않았다.
소스 커버리지와 중복률은 이번 Docker 변경의 검증 수치로 사용하지 않았다.
Compose healthcheck·재시작 정책·Nginx·FE·CI/CD는 이후 단계다.
Node 이미지 태그는 갱신될 수 있으므로 배포 단계에서 이미지 고정과 업데이트 정책을 검토한다.
실제 배포 전 docs/RELEASE.md를 확인한다. 커밋·push·MR·서버 변경은 수행하지 않았다.
