# FE Docker 이미지

Next.js 16.4.2의 standalone 출력으로 FE 서버를 실행한다.
BE·Nginx·DB·별도 AI 워커는 이 이미지에 포함하지 않는다.

## 빌드와 실행 단계

| 단계    | 하는 일                                                                 |
| ------- | ----------------------------------------------------------------------- |
| build   | Node.js 24와 pnpm 11.15.1을 준비하고, FE 의존성 설치 후 next build 실행 |
| runtime | 새 Node 이미지에 standalone과 static만 복사해 일반 사용자로 실행        |

`next.config.ts`의 `output: 'standalone'`은 필요한 서버 코드와 패키지를 모은다.
BE와 달리 별도 production-deps 설치 단계가 필요 없다.
현재 모노레포 빌드의 시작 파일은 `.next/standalone/frontend/server.js`다.
standalone 전체를 `/app`에 복사해 패키지 경로를 유지하고,
static은 `/app/frontend/.next/static`에 별도로 복사한다.
서버는 `/app/frontend`에서 `node server.js`로 실행한다.

현재 public 폴더는 없다. 폰트는 `src/assets/fonts`에 있으며 CSS에서 참조된다.
빌드 결과 `.next/static/media`에 폰트 3개가 생성된다.
나중에 public이나 다른 빌드 입력을 추가하면 Dockerfile과 허용 목록도 갱신한다.

`frontend/Dockerfile.dockerignore`는 이 Dockerfile 전용 빌드 입력 허용 목록이다.
루트 패키지 설정·FE package.json·src·Next/TypeScript 설정만 허용하고
PC node_modules·기존 .next·.env·키·인증서는 전달하지 않는다.
의존성 설정을 먼저 COPY하므로 소스만 변경하면 설치 캐시를 재사용할 수 있다.
빌드에서는 Husky 설정만 HUSKY=0으로 건너뛴다.

## 로컬 사용법

Windows PowerShell, 저장소 루트에서 실행한다. Docker Desktop의 Linux 엔진이 필요하다.

```powershell
docker build --progress=plain -f frontend/Dockerfile -t d110-frontend:learning-runtime .
docker run -d --name d110-fe-check -p 127.0.0.1:13001:3000 d110-frontend:learning-runtime
docker logs d110-fe-check
curl.exe -i http://127.0.0.1:13001/
curl.exe -i http://127.0.0.1:13001/login
docker stop --timeout 10 d110-fe-check
docker inspect --format '{{.State.ExitCode}}' d110-fe-check
docker rm d110-fe-check
```

기존 컨테이너 이름이나 PC 포트와 겹치면 다른 이름·포트를 사용한다.
위 정리 명령은 직접 만든 검사 컨테이너에만 적용한다.

`USER node`로 관리자 권한 없이 실행한다. 실행 코드·패키지·정적 파일은
`--chown=root:root`로 복사하고 일반 사용자의 쓰기 권한을 제거한다.
node 계정에는 `.next/cache`와 `.next/server/route-cache`만 쓰기를 허용한다.
설치된 Next.js 16.4.2의 이미지·fetch 캐시는 전자를, 범위가 지정된 서버 응답 캐시는
후자를 사용한다. Next.js 버전이나 캐시 구성이 바뀌면 실제 쓰기 경로를 다시 확인한다.
기본 환경변수는 NODE_ENV=production, PORT=3000, HOSTNAME=0.0.0.0이다.
HOSTNAME은 컨테이너 외부에서 전달된 요청도 받게 한다.
EXPOSE는 내부 포트 표시이며, 실제 PC 연결은 -p 옵션이 만든다.

이 FE 기본 실행에는 BE의 .env나 JWT_SECRET이 필요 없다.
현재 next.config.ts는 API_ORIGIN을 빌드할 때 읽고,
운영 빌드에서 지정하지 않으면 API 프록시 규칙을 만들지 않는다.
따라서 API 연동은 이후 Nginx가 /api/v1을 BE로 전달하도록 구성해야 한다.
이 이미지만 실행해 로그인 화면을 받는 것은 실제 로그인 성공을 의미하지 않는다.

## 오류 확인

- 빌드 실패: 실패한 RUN, 잠금 파일·pnpm 버전, Next.js와 TypeScript 로그를 확인한다.
- 시작 파일 누락: standalone 안의 frontend/server.js와 COPY 목적지를 확인한다.
- CSS·폰트 404: standalone과 별도로 복사한 .next/static의 위치를 확인한다.
- 외부 접속 실패: HOSTNAME, PORT, -p 매핑과 컨테이너 상태를 확인한다.
- 캐시 권한 오류: 오류 경로와 두 캐시 디렉터리의 node 소유권을 확인한다.
  해결을 위해 `/app` 전체를 node 소유로 바꾸지 않는다.
- API 404: 현재 standalone 기본 구성은 API를 프록시하지 않으므로 Nginx 구성을 확인한다.

현재 설치된 Next.js 16.4.2는 SIGTERM 처리 후 정리하고 process.exit(143)을 호출한다.
따라서 docker stop 이후 143은 이번 검증에서 확인한 의도된 신호 종료다.
BE와 달리 종료 코드를 무조건 0으로 기대하지 않는다.
설치된 next/dist/server/lib/start-server.js의 종료 처리 구현을 직접 확인했다.

## 2026-10-23 로컬 검증 기록

- 브랜치: feature/141-docker-images
- 기준 HEAD: 9df6cbb8508fb618612c548b70185e9ffdd1bda5, FE 변경은 미커밋 상태
- 검증 이미지: sha256:24789f7a60f84a34100032f7b58a0e537fc58e924b504d1d274ac4ee3ccd7bbb
- 현재 FE 입력으로 next build와 빌드 내 TypeScript 검사 성공
- runtime 빌드·일반 사용자 uid 1000·필수 파일·런타임 쓰기 권한 확인
- 최종 이미지에서 src·.env·pnpm 제외 확인
- PC에서 페이지 / HTTP 200, 컨테이너에서 /와 /login HTTP 200 확인
- CSS 1개와 WOFF2 폰트 3개의 HTTP 200·Content-Type 확인
- CSS가 폰트 3개를 참조하는 것도 확인
- docker stop 후 143 종료 확인, 검사 컨테이너 정리 완료
- 로컬 FE lint·tsc --noEmit 성공, 기존 테스트 8개 파일·87개 통과, 타입 테스트 오류 없음

현재 Dockerfile과 next.config.ts 내용의 SonarQube 간이 분석은 지적 0건이다.
프로젝트 키는 S15P31D110이다. 앞선 조회에서 서버 분석은 main만 있었고,
feature/141-docker-images의 Quality Gate 조회는 404였다.
main의 기존 분석 결과는 현재 FE 변경의 결과로 사용하지 않는다.
현재 변경의 새 서버 분석·Quality Gate 통과를 확인한 것은 아니다.

실제 브라우저 조작·로그인·BE API·Nginx·Dev/QA 서버는 이번 검증 범위 밖이다.
배포 전에는 docs/RELEASE.md와 이미지 버전 고정·업데이트 정책을 확인한다.

## 2026-10-27 복사 파일 권한 보완 검증

수정 이슈: [S15P31D110-162](https://ssafy.atlassian.net/browse/S15P31D110-162).
근거 보고서: [S15P31D110-157](https://ssafy.atlassian.net/browse/S15P31D110-157).
SonarQube main의 `docker:S6504` hotspot 2건을 대상으로 복사 파일의 소유권을 보완했다.
기존 Docker 이미지 작업(S15P31D110-141) 담당 범위인 FE Dockerfile만 수정했다.
다른 담당자의 메일·테스트 코드 hotspot은 변경하지 않았다.

- 브랜치: `feature/162-fe-docker-permissions` (검증 당시 `feature/157-fe-docker-permissions`에서 이름 변경)
- 기준 HEAD: `e4fb0d6`, Dockerfile·문서 수정은 미커밋 상태
- 새 빌드 이미지: `d110-frontend:sonar-157`
- 이미지 ID: `sha256:e13a68c598ffe618fd2c7f6c3754721b4764d39efbfc8b8f77de4c6585a23e78`
- Windows PowerShell·로컬 Docker Desktop에서 이미지 빌드와 빌드 내 TypeScript 검사 성공
- 실제 node 계정(uid 1000)에서 캐시 외 보호 대상 1,890개의 root 소유권·쓰기 불가 확인
- server.js의 쓰기 열기는 EACCES, 권한 변경은 EPERM으로 거부됨을 확인
- 이미지 안의 Next.js FileSystemCache로 FETCH·APP_ROUTE 캐시를 디스크에 저장하고 내용 재조회
- PC에서 `/login` HTTP 200, 컨테이너 안에서 `/` 307·`/login` 및 `/quote/new` 200 확인
- CSS 1개·참조 WOFF2 폰트 3개의 HTTP 200과 Content-Type 확인
- 서버 로그에 권한·캐시 오류 없음, stop 후 종료 코드 143 확인, 테스트 컨테이너 제거

캐시 경로는 설치된 `next/dist/server/lib/incremental-cache/file-system-cache.js`와
`next/dist/server/lib/route-cache-key.js`, `next/dist/server/image-optimizer.js`를 근거로 정했다.
캐시 검증은 실제 Next.js 캐시 처리기를 직접 호출한 결과이며,
업무 API·브라우저 조작·이미지 최적화 요청·전체 ISR 시나리오 또는 Dev/QA 서버 검증은 아니다.
기존 실행 중인 Compose 서비스는 교체하거나 재시작하지 않았다.

SonarQube 확인 범위:

- 프로젝트: `S15P31D110`, 서버에는 main 분석만 확인됨
- 대상 hotspot: `c335e132-0a52-4cca-8165-c0da20f1cbb2`, `ef5be39f-809c-481e-a5ff-c999d9f2ff0a`
- 서버 분석 시각: 2026-10-27 01:07:58 KST, 분석 커밋 리비전은 도구 응답에서 확인하지 못함
- 기존 main Quality Gate는 ERROR이며 커버리지·hotspot 검토율·새 지적 조건이 미통과
- 수정한 Dockerfile 전체를 MCP 파일 단위 분석한 결과 지적 0건
- 작업 브랜치의 새 서버 분석·Quality Gate 통과를 뜻하지 않으며 hotspot 검토 상태도 변경하지 않음

공식 근거: [Next.js standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output),
[Next.js self-hosting 캐시](https://nextjs.org/docs/app/guides/self-hosting),
[Docker COPY 소유권](https://docs.docker.com/reference/dockerfile/#copy---chown),
[Docker stop](https://docs.docker.com/reference/cli/docker/container/stop/).
