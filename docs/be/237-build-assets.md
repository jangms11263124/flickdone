# 237: Nest 빌드 출력과 AI 에셋 경로 복원

## 원인과 수정

검증 기준은 develop `e775d22`다. `backend/tools/local-policy.ts`가 서버 빌드에 포함되면 TypeScript가 공통 소스 루트를 `backend/`로 추론한다. 실행 파일은 `dist/src/main.js`와 `dist/src/ai/intake-assets.js`에 생성되지만 Nest의 `sourceRoot: src` 기반 에셋 복사는 `dist/ai/assets/`를 사용한다. 이 차이로 `__dirname/assets/aliases.json`을 찾지 못한다. `start:prod`가 기대하는 `dist/main.js`도 없다.

`backend/tsconfig.build.json`에 `"include": ["src"]`를 넣어 서버 빌드에는 `src`만 들어가게 했다. 기본 타입 검사 설정·에셋 로딩 코드·Nest assets 설정·실행 스크립트·Dockerfile은 변경하지 않았다. 정책·AI 해석·DB 계약도 변경하지 않았다.

처음에는 `exclude`에 `tools`만 추가했다. 그러면 `backend/scripts/` 같은 다른 폴더에 `.ts`가 생길 때 같은 문제가 다시 난다(MR !154 리뷰 P4, 장민석). 임시로 `backend/scripts/probe.ts`를 만들어 비교했다.

| 설정                             | `dist/main.js` | `dist/src/main.js` | 에셋                         |
| -------------------------------- | -------------- | ------------------ | ---------------------------- |
| `exclude`에 `tools`              | 없음           | 생김(재발)         | 4개                          |
| `include: ["src"]`, 첫 빌드      | 생김           | 없음               | 4개                          |
| `include: ["src"]`, 두 번째 빌드 | 생김           | 없음               | 4개, tsbuildinfo는 `dist` 안 |

`"rootDir": "./src"`는 쓰지 않는다. tsbuildinfo가 `dist` 밖(`backend/`)에 생겨 `deleteOutDir`로 지워지지 않으므로, 두 번째 빌드부터 TypeScript가 바뀐 것이 없다고 보고 비운 `dist`를 다시 채우지 않는다(리뷰어 재현). `src` 안의 코드는 `src` 밖 파일을 가져오지 않으므로 `include`로 빠지는 서버 파일은 없다.

## 실제 검증 — 2026-11-03

아래 표는 처음 수정(`exclude`) 기준이다. `include`로 바꾼 뒤 다시 확인한 항목은 표 아래에 적었다.

| 항목                           | 결과                                                                |
| ------------------------------ | ------------------------------------------------------------------- |
| Nest CLI build                 | 통과, `dist/main.js` 생성                                           |
| AI 에셋 복사                   | `dist/ai/assets/aliases.json`과 프롬프트 2개 생성                   |
| 잘못된 중첩 출력               | `dist/src/main.js`·`dist/tools` 없음                                |
| 빌드된 모듈 로드               | `dist/ai/intake-assets.js`가 별도 복사 없이 에셋 로드               |
| 기본 tsconfig 타입 검사        | 통과, `tools/local-policy.ts`가 검사 파일 목록에 남음               |
| 운영 방식 시작                 | `node dist/main`, 실제 서버 시작·health HTTP 200/DB ok              |
| 개발 방식 시작                 | `nest start --watch`, 컴파일 오류 0·서버 시작·health HTTP 200/DB ok |
| 관련 단위 시험                 | intake·health 2개 suite, 23/23 통과                                 |
| 실제 Docker 런타임 이미지 빌드 | 기존 Dockerfile로 성공                                              |
| 이미지 내부 에셋 검사          | 기본 `node` 사용자로 에셋 로드, `dist/main.js` 존재·중첩 출력 없음  |
| Docker CMD                     | 기존 `node dist/main.js` 유지                                       |

`include: ["src"]`로 바꾼 뒤 다시 확인했다(Linux VM, 2026-11-03).

- Nest CLI build 두 번 연속: 두 번 모두 `dist/main.js` 생성, `dist/src/main.js`·`dist/tools`·`dist/scripts`·`*.spec.js` 없음, JS 157개, 에셋 3개(`aliases.json`·프롬프트 2개), tsbuildinfo는 `dist` 안
- 임시 `backend/scripts/probe.ts`가 있어도 출력 구조 같음(빌드에 안 들어감)
- 빌드된 `dist/ai/intake-assets.js` 에셋 로드
- 기본 tsconfig 타입 검사 통과, `tools/local-policy.ts`는 검사 목록에 남음
- `node dist/main` 운영 방식 시작(로컬 PostgreSQL 16, 시험용 임시 환경 값): health HTTP 200 / DB ok, ENOENT 없음
- Docker 이미지는 다시 빌드하지 않았다. Dockerfile은 `src`와 설정 파일만 복사하므로 `include` 변경과 같은 범위다

서버 시작 시험은 고유 이름의 임시 PostgreSQL 17에 실제 마이그레이션을 적용해 수행했다. 원래 개발 DB·`.env`는 변경하지 않았으며 시험 프로세스와 임시 DB는 종료·정리했다. 저장소는 미설정이고 Qwen·Pub/Sub·메일 호출은 실행하지 않았다. Docker 이미지는 실제로 빌드하고 내부 파일·모듈 로드를 확인했지만, 이미지의 전체 서버를 클라우드 서비스와 연결한 배포 시험은 아니다.

Docker는 원래 `backend/src`와 설정 파일을 복사하고 `tools`를 복사하지 않으므로 개발 PC와 증상이 다를 수 있었다. Docker 경로를 우회 수정할 필요 없이 로컬과 같은 출력 구조가 유지됨을 확인했다.

## 실행 확인

저장소 루트에서 기존 환경 설정을 유지한 채 실행한다.

```text
pnpm --filter backend build
pnpm --filter backend start:prod
# 개발 중에는 별도 터미널에서 둘을 동시에 실행하지 말고 다음 하나를 사용
pnpm --filter backend start:dev
```

정상 빌드의 `deleteOutDir`가 기존 출력을 정리하므로 옛 `dist/src`에 에셋을 계속 복사할 필요가 없다. 사용 중인 개발 서버는 종료한 뒤 다시 빌드한다. 두 빌드를 같은 `dist`에 동시에 실행하지 않는다.

Sonar MCP 초기화는 서버 `/api/features/list` HTTP 502로 실패했다. 로컬 타입 검사·서버 시작·Docker 검증 통과를 서버 Quality Gate 통과로 표시하지 않는다. 초기 재현과 현재 실행 로그는 Git 제외 경로에 보관한다.
