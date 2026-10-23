# 145: 평가 채점·타입 문맥 Sonar 이슈 수정

2026-10-23. Jira: [S15P31D110-145](https://ssafy.atlassian.net/browse/S15P31D110-145).
기준: `origin/develop`의 `895a835`. 브랜치: `feature/145-ai-evaluation-sonar`.

## 결과와 작업 범위

동일한 **7개 검사 파일**의 Sonar MCP 단일 파일 분석은 **37건 → 3건**이다. 이 중 변경한 6개 파일은 35건 → 1건이며, 검사만 한 운영 서비스의 타입 단언 지적 2건은 유지했다. 남은 세 지적은 아래에 판단 근거를 기록한다. 서버 전체 이슈 해소 또는 Quality Gate 통과 결과가 아니다.

분석 입력의 UTF-8/LF 소스 해시와 규칙·줄 번호는 [분석 근거](145-sonar-analysis.json)에 있다. 정책·프롬프트·API 계약·운영 서비스 동작·DB 구조와 과거 평가 자료는 변경하지 않았다. 144번은 기준 develop에 이미 병합되어 있으며 이번 MR 차이에는 145번 변경만 포함한다.

## 수정

| 파일                                     | 전 → 후 | 변경 내용                                                                                                                                    |
| ---------------------------------------- | ------: | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI/ai_mvp/tools/rubric.ts`              |   9 → 0 | 초기·거절 응답, 품목 대응 채점, 누락 품목, 질문 대상, 필수 질문 상태·근거, 재질문, 최종 결과 판정을 분리. 중첩 삼항식을 명시적 조건으로 변경 |
| `AI/ai_mvp/tools/score.ts`               |   2 → 0 | 사례 채점기, 기본 성적, 완료·부분 실행 정보, 첫 응답 성적을 분리. 기존 필드·메시지·완료 판정 유지                                            |
| `AI/ai_mvp/tests/http.test.ts`           |   1 → 0 | 마지막 수락 응답을 버리지 않고 재조회 결과 전체와 비교                                                                                       |
| `AI/ai_mvp/tests/evaluation.test.ts`     |   0 → 0 | 복합 질문 상태 우선순위 회귀 시험 4개 추가                                                                                                   |
| `backend/test/ai-intake.e2e-spec.ts`     |  21 → 0 | 응답 타입 단언을 실제 응답 스키마 검사로 교체. 필수 fixture 값의 존재를 확인해 누락 시 명확히 실패                                           |
| `backend/tools/intake-direct-check.cjs`  |   2 → 1 | 자식 프로세스의 종료 상태 확인에 optional chaining 적용                                                                                      |
| `backend/src/ai/quote-intake.service.ts` |   2 → 2 | 타입 문맥 검증만 수행, 소스는 변경하지 않음                                                                                                  |

채점 버전 문자열은 변경하지 않았다. 이번 변경은 기준 코드와 같은 채점 결과를 내는 구조 개선이며, 평가 기준 자체를 변경하지 않는다. `INVALID → MISSED → PENDING → RULE_PASS/VERIFIED`의 복합 질문 우선순위를 유지했다. `RULE_PASS`를 사람 검수로 간주하지 않는다.

부분 실행은 실행된 사례의 관찰 정확도와 최종 전체 정확도를 구분하며 미완료 시 최종 정확도를 null로 유지한다. 중복 사례·계획 밖 응답·중복 첫 응답 거부, 첫 응답만 있고 최종 응답이 없는 수치도 보존했다.

## 검증

| 항목                                   | 결과                                              |
| -------------------------------------- | ------------------------------------------------- |
| AI 타입 검사 및 `--noUnusedParameters` | 통과                                              |
| BE 전체 프로젝트 타입 검사             | 통과                                              |
| AI 시제품·평가 시험                    | **91/91**                                         |
| 새 복합 질문 상태 회귀                 | 4/4, INVALID·MISSED·PENDING·RULE_PASS 우선순위    |
| BE AI 단위 시험                        | **27/27**                                         |
| 격리된 PostgreSQL AI 통합 시험         | **15/15**                                         |
| BE 변경 시험 파일 ESLint               | 통과                                              |
| AI 포맷 및 `git diff --check`          | 통과                                              |
| CommonJS 검증 도구 `node --check`      | 통과                                              |
| baseline/final-r5 보관 성적 재현       | 각 36건 사례별 성적 동일, 보관 후속 시나리오 동일 |
| 보고서 수치 대조                       | 일치                                              |
| 원본·수정 채점 함수 비교               | 2,592건 동일, 입력 불변                           |
| 원본·수정 실행 집계 비교               | 84건 동일                                         |

기준 함수 비교는 `895a835`의 원본을 별도로 불러와 수행한 보조 검증이다. baseline/final-r5, 과거·현재 rubric, 거절 응답·품목 제거·순서 변경·질문 대상과 문구 변형을 비교했다. 집계는 전체/선택 사례, 실행 수 0·1·12·36, 상태 미지정·실행 중·완료·실패·소스 변경, 첫 응답과 최종 응답 차이를 포함한다. 모든 입력에 대한 동등성 증명은 아니다.

실제 Qwen 신규 호출은 **0회**다. 통합 시험은 격리된 로컬 테스트 DB와 고정 모델 응답을 사용했다. 직접 Qwen을 호출하는 `intake-direct-check.cjs` 전체 시나리오는 재실행하지 않았고, 변경한 파일의 구문과 관련 AI 통합 경로를 검사했다. 과거 입력·정답·응답·해시·채점 파일은 수정하지 않았다.

### 재현 명령

`AI/ai_mvp`:

```sh
pnpm typecheck
pnpm exec tsc --noEmit -p tsconfig.json --noUnusedParameters
pnpm test
pnpm verify:archive
pnpm report:metrics
pnpm format:check
```

`backend`:

```sh
pnpm typecheck
pnpm exec eslint test/ai-intake.e2e-spec.ts
pnpm test:ai
pnpm test:ai-integration
node --check tools/intake-direct-check.cjs
```

## 남은 세 지적의 판단

1. `quote-intake.service.ts`의 `updated!` 두 곳: 실제 프로젝트 TypeScript 문맥에서 단언을 제거하는 메모리 소스 변형 검사를 수행했다. 각각 **TS2345**가 발생했다. `returning()` 결과의 첫 값이 undefined일 수 있어, 현재 단언을 불필요하다고 확정할 수 없다. 이번에는 운영 코드의 오류 처리·계약을 바꾸지 않고 소스를 유지했다. 서버에서 오탐·accepted로 처리하지 않았다.
2. `intake-direct-check.cjs`의 top-level await 권고 한 곳: 이 파일은 `require` 기반 CommonJS 실행 도구다. top-level await를 그대로 넣을 수 없으며 ESM 전환은 실행 방식과 모듈 로딩 변경을 수반한다. 이번에는 async IIFE의 catch/finally와 서버·테스트 DB 정리 순서를 유지했다. 규칙은 비활성화하지 않았다.

테스트에서 `fixtureValue(raw.items[0])`를 단순 인덱스 접근으로 바꾸면 **TS2322**가 발생하는 것도 메모리 소스 변형으로 확인했다. 따라서 non-null 단언을 무조건 삭제하는 대신 실제 존재 검사로 교체했다. 원본 파일·tsconfig는 이 검증을 위해 변경하지 않았다.

## 분석 한계와 작업 상태

기존 읽기 전용 Sonar MCP로 브랜치 메타데이터, `develop` 이슈 및 파일 분석을 호출했다. `develop` 조회는 빈 목록이지만 서버 브랜치 목록에 develop 분석이 확인되지 않는다. 이를 develop의 이슈 0건 또는 현재 MR 검사 결과로 간주하지 않았고 main 이슈 조회로 대체하지 않았다. 서버 분석 Git 커밋은 미확인이다.

전체 브랜치·MR 분석 실행 도구가 노출되지 않아 같은 MAIN scope의 전체 파일 소스로 비교했다. 단일 파일 도구는 deprecated 안내를 반환하며 교차 파일 타입 문맥을 대신하지 못한다. 필요한 타입 단언은 실제 프로젝트 컴파일러로 따로 검증했다. 서버 이슈 상태·Quality Gate·임계값·보안 검토 상태는 변경하지 않았다.

커밋·push·MR 상태는 GitLab 기록으로 확인한다. 리뷰 승인과 병합은 별도 절차로 진행한다.
