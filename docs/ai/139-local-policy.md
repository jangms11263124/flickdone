# S15P31D110-139 개발 DB 초기 정책 등록

## 기준과 범위

- 입력: [`AI/ai_mvp/assets/pricing-policy.json`](../../AI/ai_mvp/assets/pricing-policy.json)
- 정책 버전: `2026.10-dummy-v1`, 적용 시작일: 2026-10-12
- SHA-256: `8c361194557b88a442aa05eb76db412fcdad7615c261091b4f049162eb6e6b32`
- 인계받은 `pricing_policy.json`과 바이트 단위로 같다. 교육용 단가이며 실제 판매 단가가 아니다.
- 근거: [ERD 8.2·8.3](../erd.md), [계산 공식 v1.0](../pricing-formula.md). 초기 정책은 이 파일로 시작하고 이후에는 백오피스로 수정한다.
- 이번 범위는 초기 정책 등록과 조회 검증이다. 실제 Qwen 해석 → 고객 확인·수정 → 저장·재조회 및 DFM·RAG를 포함한 통합 검증은 S15P31D110-116에서 수행한다.

## 실행

저장소 루트의 `.env`에 로컬 PostgreSQL 접속 정보와 백엔드 필수 설정이 있어야 한다. Node.js 24 및 설치된 pnpm 의존성을 사용한다. `--env-file`은 이미 설정된 셸 환경변수를 덮어쓰지 않으므로 다른 DB의 `DATABASE_URL`을 셸에 지정한 상태로 실행하지 않는다.

저장소 루트에서 실행한다.

```sh
docker compose --env-file .env -f infra/docker-compose.yml up -d --wait --wait-timeout 120
pnpm --filter backend db:migrate
pnpm --dir backend db:seed:local
pnpm --dir backend db:check:local-policy
```

`db:seed:local`과 `db:check:local-policy`는 백엔드 폴더를 기준으로 `../.env`를 명시적으로 읽는다. pnpm 대신 백엔드 폴더에서 직접 실행할 수도 있다.

```sh
node --env-file=../.env -r ts-node/register tools/local-policy.ts apply
node --env-file=../.env -r ts-node/register tools/local-policy.ts check
```

등록은 기존 `src/db/seed/import-policy.ts`를 호출한다. 정책 JSON이나 과거 평가 자료를 복사·수정하지 않는다.

## 도구 동작

- `apply`: localhost·루프백 PostgreSQL만 허용하며 production 환경은 거부한다. 정책 이력이 없는 초기 DB에서만 등록한다.
- 같은 버전의 ACTIVE 스냅샷만 이미 있는 경우 기존 등록기의 `skipped` 결과를 확인하고 검증을 다시 수행한다. 같은 버전의 정책 값이 달라졌거나 다른 정책 이력이 있으면 덮어쓰지 않는다.
- 정책 이력은 없는데 마스터·설정이 남아 있는 부분 초기화 상태도 중단한다. 백오피스 정책 수정과 동시에 실행하지 않는다.
- `check`: DB를 수정하지 않고 고정 초기 정책과 현재 DB를 비교한다. 백오피스에서 정상적으로 정책을 수정한 이후에는 초기 정책과 달라 실패할 수 있으며, 이때 시드를 재등록해 되돌리지 않는다.
- 스냅샷뿐 아니라 재질·후공정·장비 마스터의 값, 허용 조합, 6개 설정을 대조한다. 이 검증으로 AI 로더가 요구하는 활성 재질·기본 활성 장비·REVIEW 키워드/회차 설정의 존재와 값을 확인한다.
- 실제 NestJS 앱을 임시 루프백 포트에 띄워 `GET /api/v1/materials`, `GET /api/v1/finishes`의 200 응답과 공개 응답 스키마를 확인한 후 종료한다. 고객·견적을 만들거나 Qwen을 호출하지 않는다.
- 성공 시 정책 버전·파일 해시·등록/건너뜀·건수만 출력한다. 실패 시 접속 설정·기존 정책·스키마를 확인한다. 외부 오류 원문과 DB 내용은 비밀 유출을 피하려고 출력하지 않는다.

## 검증 결과 (2026-10-22)

루트 `.env`가 가리키는 로컬 개발 PostgreSQL에서 실행했다. 접속 URL·계정·비밀번호는 기록하지 않는다. 시작 전 정책 테이블 6개는 모두 0행이었다.

| 항목                           | 결과                                                  |
| ------------------------------ | ----------------------------------------------------- |
| 첫 등록                        | `inserted`                                            |
| 같은 버전 재실행               | `skipped`, 전체 테이블 해시 변화 없음                 |
| 재질 / 후공정 / 장비           | 7 / 5 / 1                                             |
| 재질-후공정 연결               | 22                                                    |
| 정책 설정                      | PRICING·RAG·DFM·REVIEW·CALENDAR·ORDER, 6개            |
| ACTIVE / 전체 정책 버전        | 1 / 1                                                 |
| 공개 조회 API                  | 두 경로 모두 200, 응답 스키마 통과                    |
| 타입 검사                      | 통과                                                  |
| 정책 변환·수정 단위 테스트     | 16/16 통과                                            |
| 정책 API·AI 어댑터 통합 테스트 | 21/21 통과, 일회용 DB와 모델 대역 사용                |
| 데이터 보존                    | 최초 등록 전후 정책 외 모든 public 테이블의 해시 동일 |
| 환경 설정                      | 루트 `.env` 해시 동일                                 |
| 실제 Qwen 호출                 | 0회                                                   |

추가 확인: production 환경과 원격 DB 주소에서 등록을 거부했고, 새 도구의 ESLint 검사도 통과했다.

재현 명령:

```sh
pnpm --dir backend typecheck
pnpm --dir backend test --runInBand --runTestsByPath src/db/seed/policy-file.spec.ts src/policy/policy-edit.spec.ts
cd backend
node --env-file=../.env node_modules/jest/bin/jest.js --config ./test/jest-e2e.json --runInBand --runTestsByPath test/policy.e2e-spec.ts test/ai-intake.e2e-spec.ts
```

DB 마스터와 설정의 대조는 개발 DB에서 수행했다. AI 해석 경로의 모델 대역 통합 테스트는 일회용 DB에서 수행했다. 개발 DB에 실제 Qwen을 연결한 해석 요청이나 고객 PATCH 저장까지 시험한 결과로 해석하지 않는다.

## Sonar 검토

프로젝트 `S15P31D110`의 서버 분석에는 현재 `main`만 있으며 139번 브랜치 분석은 없다. 현재 도구 파일을 별도로 단일 파일 분석해 복잡도·중첩 삼항식 지적을 수정했다. CommonJS 문맥의 `main().catch(...)`에 대한 top-level await 권장은 실행 형식 변경이 필요하므로 유지한다. 단일 파일 결과를 현재 MR 품질 게이트 통과로 간주하지 않는다.
