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

`USER node`로 관리자 권한 없이 실행하며, COPY의 `--chown=node:node`로
Next.js의 런타임 파일·캐시 쓰기 권한을 확보한다.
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
- 캐시 권한 오류: node 계정과 복사 파일 소유권을 확인한다.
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

공식 근거: [Next.js standalone](https://nextjs.org/docs/app/api-reference/config/next-config-js/output),
[Docker stop](https://docs.docker.com/reference/cli/docker/container/stop/).
