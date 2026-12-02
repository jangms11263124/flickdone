# 113 DFM 설명 BE 연결 제안

상태: AI 쪽 구현(S15P31D110-113) 뒤의 연결 제안이며 합의 완료 기록이 아니다. 연결은 S15P31D110-201(BE)에서 한다. (2026-11-03 갱신)

## 1. 이미 구현한 AI 인터페이스

`DfmExplanationService.start(input)`은 `initial`과 `completion`을 반환한다. initial은 기존 기본 문구, completion은 검증된 AI 선택 설명 또는 기본 문구 fallback이다. 모두 판정·측정값·기준값·단위를 그대로 보존한다.

내부 입력은 다음과 같다.

```text
context: quoteRevisionId, quoteRevisionItemId, meshAnalysisId, materialCode, policyVersion
checks[]: ruleCode, verdict, measured(string|null), threshold(string|null), unit, defaultExplanation
```

현재 API 12.2의 `explainDfm({checks, materialCode})`는 변경하지 않았다. 해당 외부 shape를 유지하는 어댑터와 내부 job context의 공급 책임을 함께 정해야 한다. DB 숫자 원문이 있으면 문자열로 전달해 정밀도를 보존한다. policyVersion은 재사용되지 않는 해당 정책 스냅샷의 식별 버전이어야 한다.

## 2. 먼저 저장하고 비동기 실행

1. BE가 확정 DFM 결과와 기본 문구를 저장하고 견적을 먼저 완료한다.
2. 설명 생성은 별도 작업으로 등록한다. API 요청에서 completion을 기다리지 않는다.
3. 모델 비활성·입력 계약 오류·실행 실패는 설명 작업 상태로 남기고 이미 완료한 견적/기본 문구를 유지한다.
4. ALL PASS는 호출을 생략한다. WARN/FAIL만 Qwen 선택 대상으로 보낸다.

회신 요청: 작업 등록 위치·큐/스케줄러·중복 실행 방지·요청 기한·실패 기록 담당을 확인해 주세요. 새 AI 어댑터는 아직 NestJS 운영 모듈에 등록하지 않았습니다.

## 3. 이전 리비전·품목의 늦은 답변 방지

AI 결과의 requestId, snapshotHash, context, 규칙별 사실을 유지한다. BE는 현재 DB 상태를 읽어 `canApplyDfmExplanation(result, currentInput, currentRequestId)`로 비교할 수 있다. 이 함수는 인증과 DB 트랜잭션을 대신하지 않는다.

실제 저장에서는 현재 리비전·리비전 품목·분석·재질·정책·규칙 사실이 그대로이고, 해당 requestId가 최신 설명 작업일 때만 UPDATE해야 한다. 비교 뒤 저장 전에 값이 바뀌는 경합도 막아야 한다. 과거 입력을 현재 DB 값 대신 넘기면 안 된다.

회신 요청: requestId/스냅샷을 저장할 위치와 원자적 조건부 UPDATE 방식, 고객 수정 시 작업 무효화, 재실행 때 최신 세대를 고르는 방식을 정해 주세요. 지금은 DB 마이그레이션·트랜잭션을 구현하지 않았습니다.

## 4. 저장 필드와 원본 유지

현재 `dfm_results`의 explanation·explanationSource·explanationModel·explanationPromptVersion을 사용할 수 있습니다. 실패하면 기존 DEFAULT 문구와 메타데이터를 유지하고, AI 성공이어도 다른 규칙의 FAIL/WARN이나 고객 확인 상태를 바꾸지 않습니다.

콜러에는 요청 식별자·스냅샷과 구조화된 failureCode만 반환합니다. 토큰·서버 주소·실제 오류 원문은 기록하지 않습니다. 기존 AI 호출 기록 구조에 어떤 메타데이터를 남길지도 BE가 확인해 주세요.

## 5. 호출 예산과 실제 시험

잠정 기본 기한 5초, 상한 25초, 자동 재시도 없음입니다. 이 숫자는 실제 Qwen 검증을 완료한 성능 기준이 아닙니다.

**동시성**: `new QwenDfmExplanationProvider(config, queue)`로 주문 해석과 같은 `ModelQueue` 인스턴스를 넘기면 그 대기열에서 함께 기다리고, 대기 시간이 지나면 `MODEL_BUSY`로 기본 문구를 둡니다. 넘기지 않으면 인스턴스당 동시 2개입니다. 지금 해석 제공자는 대기열을 안에서 만들어 밖으로 꺼낼 수 없으므로, 연결할 때 공용 인스턴스를 하나 만들어 양쪽에 주입하는 방식을 제안합니다.

**호출 수**: `maxCalls`는 설명 제공자만 셉니다(실패 포함). 해석과 합친 총 호출 수·우선순위(해석 우선 등)는 연결할 때 정해 주세요.

수용 시험: 정상 설명·원본 사실 변경 응답·서버 실패·기한 초과·고객 수정/리비전 교체·동일 품목 재요청·다른 품목 결과·동시 결과 도착·실패 뒤 기본 문구 유지. 실제 Qwen 및 PostgreSQL 저장/조회·견적 API까지 확인한 후 Jira113 전체 완료를 검토합니다.

현재 AI 측 회귀·대역 시험은 완료됐고 실제 호출 설정은 꺼져 있습니다. [구현과 한계](113-dfm-explanation.md)를 함께 확인해 주세요.

## 6. BE 연결 결과 (S15P31D110-201)

2장·3장·5장의 회신 요청에 대한 답이다. 코드: `backend/src/quotes/dfm-explanation.runner.ts`

- **작업 등록 위치**: 리비전을 만드는 세 곳(견적 받기·옵션 변경·운영자 조정)이 트랜잭션 커밋 **뒤에** 품목별로 시작한다. 별도 큐·스케줄러 없이 같은 프로세스에서 기다리지 않고 돈다. 롤백·멱등 재전송이면 시작하지 않는다
- **켜고 끄기**: 전용 `DFM_EXPLAIN_ENABLE_MODEL`(기본 0). 0이면 제공자를 만들지 않고 기록도 남기지 않는다. 주소·키·모델은 `QWEN_*`, 누적 상한은 `AI_MVP_MAX_MODEL_CALLS`(설명 제공자 따로 셈, `unlimited`면 해제)
- **기한·동시성**: 서버마다 설명은 한 번에 1개씩 차례로 돈다(공용 `sharedModelQueue` 동시 4 중 최대 1자리 → 해석·전사·3D가 나머지를 씀). 기한은 자기 차례부터 15초(실제 4.1~4.5초 + 대기열 대기), 재시도 없음. 밀린 설명이 50개를 넘으면 새 품목은 부르지 않고 기본 문구로 둔다(서버 경고 로그)
- **늦은 답변·중복 방지**: requestId·스냅샷 컬럼과 마이그레이션은 만들지 않았다. `dfm_results`는 리비전 품목마다 새로 생기고 이 작업 말고는 바꾸지 않으므로, 리비전당 작업이 한 번뿐이고 고객 수정은 새 리비전(새 행)이 된다. 저장은 `canApplyDfmExplanation` 통과 뒤 `explanation_source = DEFAULT AND explanation = 보낸 기본 문구`인 행만 바꾸는 조건부 UPDATE다
- **실패 기록**: 모델에 보낸 품목마다 `ai_call_logs` 1행(`DFM_EXPLAIN`, attempt_no=1, 가린 입력·원출력, result에 requestId·snapshotHash·outcome·applied, 실패면 error = failureCode). 입력 계약 위반은 모델을 부르지 않고 서버 경고 로그만 남긴다
- **화면 반영**: 한 행이라도 AI 문구로 바꾸면 같은 트랜잭션에서 `QUOTE_UPDATED` 신호를 보낸다. 견적·리비전·검토 건 응답의 `dfm.checks[].explanationSource`(`DEFAULT`|`AI`)로 출처를 준다
- **재시작**: 종료 때 기다리지 않는다(컨테이너 10초 강제 종료). 진행 중·차례가 안 온 설명은 버리고 기본 문구로 남는다(복구 작업 없음)
