# 105 제작 요청 해석 NestJS 어댑터

이 변경은 Jira S15P31D110-105의 텍스트 해석·고객 확인·저장 연결이다. API 12.2 전체 및 F1-03/F1-05의 최종 완료를 뜻하지 않는다.

## 처리 흐름

`POST /quotes/{quoteNo}/interpret` → 소유·작성 상태 확인 → 현재 옵션·활성 정책·이전 대화 조회 → 잠금 밖에서 Qwen 호출 → JSON Schema·참조·근거 검증 → 제안 반환 → 고객 확인 후 PATCH → 정책 재검증 → PostgreSQL 저장·GET 재조회.

- `intake-validation.ts`: 모델 출력의 파일 참조·근거·자기모순과 과거 값에 의한 고객 수정값 덮어쓰기를 검사한다.
- `intake-adapter.ts`: 필드·근거·미연결 후보를 변환한다. 잘못된 최종 옵션 조합은 제안에서 제외하고 직접 입력을 요구한다.
- `intake.service.ts`: 같은 해석 회차에서 최대 두 시도를 기록한다. 모델 호출·출력 검증이 두 번 실패하면 수동 입력으로 복구한다.
- `quote-intake.service.ts`: 소유·인증, 짧은 트랜잭션, 호출 예약, PATCH, PostgreSQL 조회 및 마스킹 로그를 연결한다.
- 제안을 품목 옵션으로 자동 저장하지 않는다. 고객이 대기 중 수정하면 오래된 제안을 비우고 `stale: true`로 반환한다.
- 고객이 선택하지 않은 파일에 임시 후보를 자동으로 붙이지 않는다.

## 106과의 경계

105는 안전한 기본 변환과 직접 입력 복구를 제공한다. 누락 질문, 충돌 대안, 정책 키워드 응답 및 미해결·반복 실패 회차의 검토 표시는 106에서 추가한다. 105만 배포해 전체 AI 접수 기능이 완료됐다고 표시하지 않는다.

회차의 운영 기준은 현재 API 5.2·ERD에 맞춰 최초 호출을 1회로 저장하고 정책 상한을 적용한다. 내부 재시도는 `attemptNo`이며 별도 회차가 아니다. 시제품의 최초 0회 + 후속 2회와의 차이는 98에서 팀 확인이 필요하다.

## 계약 검토가 필요한 항목

- 입력의 재질별 `allowedFinishCodes`, 출력의 `unboundCandidates`, `baseVersion`, `stale`.
- 106이 추가할 `conflicts[].choices`와 화면의 고객 PATCH 방식.
- 기존 비회원 세션 쿠키 `orinu_guest` 및 `X-Requested-With` 연결.
- 사양서는 아직 해석하지 않는다. `specUnreviewed: true`, 호출 로그의 `input_file_id = null`이며 검토 필요 표시를 남긴다.
- 실제 검토 큐 생성·견적 확정·업로드·프론트 화면은 담당 모듈과 연결해야 한다.

## 실행

루트 `.env.example`의 Qwen·DB·JWT 항목을 실제 루트 `.env`에 입력한다. 시크릿은 커밋하지 않는다.

```powershell
pnpm --dir backend typecheck
pnpm --dir backend test:ai
pnpm --dir backend test:ai-integration
pnpm --dir backend build
```

통합 시험은 로컬 PostgreSQL에 이름이 무작위인 일회용 DB를 만들고 마이그레이션 후 폐기한다. Qwen 공급자는 대체하므로 실제 모델 정확도 평가가 아니다. 테스트 정책과 프롬프트를 동봉해 AI 시제품 디렉터리에 의존하지 않는다.

기존 r5 36건의 성적은 시제품의 과거 결과다. 이 새 NestJS 경로의 성적으로 인용하지 않는다. 실제 모델 시험 결과는 별도 실행 기록으로 추가한다.

## 이번 분리의 검증 결과

- 최신 develop `0c7b0b5` 기준 분리 시 단위 시험 141/141, AI PostgreSQL 통합 시험 10/10 통과. 현재 옵션 회귀 사례 추가 후 단위 시험은 142건이다.
- 타입 검사·변경 코드 ESLint·Nest 빌드 통과.
- 최초 실제 Qwen 기본 요청 2/2 통과 (`105-live-baseline.json`). 고객 수정값 사례를 확장했을 때 2/3 통과한 결과도 보존했다 (`105-live-context-before.json`).
- 후공정을 현재값 그대로 유지할 때 새 인용문을 요구하던 검증과, 과거 대화보다 현재 저장 옵션을 우선하는 지침을 보완했다. r5 원본은 유지하고 `current-options-r1.md`를 별도로 덧붙인다.
- 최종 실제 Qwen 기본·고객 수정값 3/3 통과, 재시도 없이 총 3회 호출 (`105-live-results.json`). 개발 중 보완에 사용한 사례이므로 독립 정확도 평가가 아니다.
- 실제 호출 재현: backend 폴더에서 `node --env-file=../.env tools/intake-smoke.cjs --live`. 합성 요청 3건, 재시도 포함 최대 6회이며 명시적인 `--live` 없이는 호출하지 않는다.
- 검수·계약 합의·리뷰 승인은 대기 중이다.
