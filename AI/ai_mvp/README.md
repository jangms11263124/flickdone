# 제작 요청 해석 시제품과 평가

고객 요청을 Qwen으로 JSON 구조화하고, 응답 검증·최대 한 번의 재시도·누락/모순 질문을 확인하는 평가용 TypeScript 패키지다. 프롬프트 가중치 학습이나 파인튜닝은 하지 않았다.

현재 런타임은 `assets/service-prompt-r5.md`를 사용한다. r3·r4와 인계 후보 프롬프트는 비교용이며 자동 선택하지 않는다. `assets/extraction-candidate-schema.json`을 읽은 뒤 런타임에서 수량 상한 10,000을 적용한다. 모델 전송 시 지원되지 않는 `uniqueItems`만 제거하고, 내부 검증에서는 중복 검사를 유지한다.

## 설치와 기본 검증

저장소 루트에서 실행한다. Node.js 24 이상과 저장소에 지정된 pnpm을 사용한다.

```powershell
pnpm install --frozen-lockfile
pnpm --filter ai-intake-mvp test
pnpm --filter ai-intake-mvp format:check
pnpm --filter ai-intake-mvp verify:archive
pnpm --filter ai-intake-mvp report:metrics
```

`test`는 빌드 후 회귀 테스트를 실행한다. 2026-10-22 기준 최근 검증 결과는 85/85 통과다. 모델 응답은 대역이며, HTTP 테스트는 임시 loopback 포트를 연다. 실제 Qwen 호출은 없다. AI의 TypeScript는 FE·BE의 현재 해석 버전과 같은 5.9.3을 사용한다.

전역 pnpm이 없으면 위 명령의 `pnpm`을 `corepack pnpm`으로 바꿔 실행한다. `test`·`evaluate`·`verify:archive`는 내부에서 pnpm을 다시 찾지 않고 `tsc -p tsconfig.json`을 직접 실행한다.

`verify:archive`는 개선 전 36건·최종 r5 36건과 r5 첫 응답 36건을 기존 채점 결과와 **사례별 전체 항목**으로 비교하고 데이터 4개 파일의 LF 정규화 SHA-256도 확인한다. 원본 바이트 해시는 출처 기록에 별도로 보존해 Git 줄바꿈 변환과 내용 변경을 구분한다. 추가로 보고서 집계 수치와 과거 실제 후속 답변 1건의 로그·최종 저장값·내보낸 파일 해시를 확인한다. 저장된 결과를 변경하거나 모델을 호출하지 않는다. Python 인계 채점기의 정규화·라인 매칭·질문 판정·분모 처리를 TypeScript로 옮겼다. 정답 검수 기록은 작성하지 않았다.

`report:metrics`는 채점 파일에서 질문 필요 사례·질문 검증·불필요한 재질문 항목·잘못된 READY·응답 시간을 재집계하고 [보관 집계](evaluation/reports/2026-10-20/metrics.json)와 비교한다. 불필요한 재질문은 서로 다른 문장 수가 아니라 `reask`의 대상·필드 항목 수로 센다.

## 로컬 시제품 화면

```powershell
pnpm --filter ai-intake-mvp build
pnpm --filter ai-intake-mvp start
```

기본 주소는 `http://127.0.0.1:4317`이다. 기본 설정에서는 Qwen 호출이 꺼져 있고 직접 입력·저장을 확인할 수 있다. 예제 파일 ID는 텍스트 해석용 참조이며, 실제 STL 업로드·형상 측정 결과가 아니다. 로컬 SQLite는 `data/`에 생성된다.

백엔드와 AI는 저장소 루트의 `.env` 하나를 함께 사용한다. 실제 해석을 사용하려면 루트에 `.env`가 없을 때만 [루트 예시 파일](../../.env.example)을 복사하고 Qwen 연결 설정을 입력한다. 아래 명령도 저장소 루트에서 실행한다.

```powershell
if (-not (Test-Path .env)) {
  Copy-Item .env.example .env
}
```

`start`와 `evaluate`는 패키지 폴더를 기준으로 `../../.env`, 즉 저장소 루트의 `.env`를 읽으며, 기존 환경변수가 우선한다. `AI/ai_mvp/.env`는 사용하지 않는다. `QWEN_BASE_URL`은 OpenAI 호환 API의 기준 경로, `QWEN_API_KEY`는 인증 키다. 실제 값은 팀에서 전달받아 루트 `.env`에만 설정한다. 현재 AI 코드는 `LLM_*`가 아닌 `QWEN_*`를 읽는다. `AI_MVP_ENABLE_MODEL=1`일 때만 실제 호출한다. 다른 폴더의 Python 클라이언트나 키 파일을 읽지 않는다.

## 실제 Qwen 평가

이 명령은 모델을 실제 호출한다. `.env`에서 연결 설정과 활성화를 마친 뒤 실행한다.

```powershell
pnpm --filter ai-intake-mvp evaluate
pnpm --filter ai-intake-mvp score
pnpm --filter ai-intake-mvp compare
```

`evaluate`는 입력·분류만 읽어 36개 사례를 생성한다. 정답·검수 기록은 모델 메시지에 포함하지 않는다. 스키마와 의미 검증에 실패하면 구체적인 오류로 한 번 재시도한다. 기본 상한은 80회이며 36건 전부 재시도하면 최대 72회다. `AI_MVP_CASE_IDS` 환경변수에 쉼표로 구분한 ID를 지정하면 일부만 실행할 수 있다. 비교 도구는 동일한 전체 사례가 아니면 비교를 거절한다.

실행 결과·시도별 응답·manifest·평가용 SQLite는 Git 제외 경로인 `evaluation/runs/`에 생성된다. `score`는 그 응답을 나중에 정답과 대조한다. `compare`는 보관된 최초 평가와 비교한다. 새 응답에는 고객 원문과 모델 원출력이 있으므로, 공유할 때 마스킹 여부를 확인한 필요한 결과만 보고서로 선별한다. 운영 로그의 개인정보 마스킹은 `src/store.ts`가 담당한다.

## 보관 결과와 범위

| 평가                   | 사례 PASS | 핵심 필드      |
| ---------------------- | --------- | -------------- |
| 개선 전 실제 호출      | 29/36     | 150/168, 89.3% |
| 최종 r5 첫 응답        | 35/36     | 160/168, 95.2% |
| 최종 r5 검증·재시도 후 | 36/36     | 168/168, 100%  |

보관 결과는 2026-10-20 원본 시제품에서 실행한 기록이다. 이번 저장소 이관에서는 Qwen을 다시 호출하지 않았고, 오프라인 재채점과 대역 기반 회귀 테스트로 확인했다. 과거 manifest 해시는 당시 소스를 가리키며, 경로·타입·도구를 정리한 현재 코드의 성능 평가를 뜻하지 않는다.

2026-10-20 보관 평가 당시 정답 독립 검수는 0건이었다. 이후의 팀원 검수는 [별도 검수 기록과 요약](evaluation/reviews/2026-10-22/README.md)에서 관리한다. 현재 새 검수 양식의 36건은 모두 검수 대기이며, 검수자·시각·승인 기록을 미리 작성하지 않았다. 새 holdout은 0건이다. 자료의 정확도는 모델 첫 응답과 검증 후 결과를 구분해서 인용한다. 운영 정책 대신 평가용 정책 스냅샷을 사용한다.

원본 `evaluation/datasets/reviews.csv`와 과거 평가 자료는 보존한다. 새 검수 CSV는 현재 채점기에 자동 반영되지 않으며, 이번 MR에서는 별도 검수 요약을 수동 갱신한다. 검수표의 필수 질문은 `gold.questions[].targets`, 추가 허용 질문은 `gold.allowed_question_fields`에서 구분해 확인한다.

핵심 필드 정확도의 분모 168에는 재질·수량·후공정·납기만 포함된다. 적층 높이와 파일 연결은 사례 PASS 판정에 별도로 반영한다. 최종 텍스트 해석의 사례별 시간은 중앙값 7.7초·p95 16.0초·최대 22.3초이며, 전체 업로드→견적 30초 목표 달성 여부는 통합 단계에서 측정해야 한다.

과거 실제 Qwen의 정상 후속 답변은 [별도 근거](evaluation/reports/2026-10-20/followup/evidence.json)로 보관했다. 회색 요청→수량 질문→5개 답변→회색·5개 저장의 1건이며 당시 호출은 2회다. 첫 요청 36건의 성적이나 시간 분포에 합산하지 않는다. 2회 미확정·충돌 선택지 해결·여러 대화의 안정성까지 검증한 결과는 아니다.

## 실제 백엔드 연결 전 확인

[팀 API 명세](../../docs/api.md)의 12.2에서 AI 모듈은 백엔드 내부 NestJS TypeScript 모듈로 제안돼 있다. 여기의 HTTP 서버·SQLite·고객 제안 적용 API를 그대로 운영 API로 복사하지 않는다.

- 시제품은 pending 제안을 SQLite에 저장하고 `apply-suggestion`으로 적용한다. 팀 명세는 `interpret`에서 제안만 반환하며 제안을 저장하지 않고, 고객이 선택한 값을 품목 `PATCH`로 저장한다.
- 재질별 허용 후공정·파일 ID/품목 매핑·키워드 처리·회차 계산을 백엔드와 맞춘다. 시제품의 최초 0회 + 후속 2회 규칙을 운영 규칙으로 확정한 것은 아니다.
- 시제품의 동시 4건 초과 즉시 거절은 운영 명세의 대기열과 다르다. 인증·소유 확인·실제 파일 업로드·PostgreSQL 로그·검토 큐 연결도 남아 있다.
- 검증기는 등록된 모순을 차단하지만 모든 의미 오류를 검출하지는 않는다. 고객 확인과 직접 수정 과정이 필요하다.

상세 자료는 [개선 보고서](evaluation/reports/2026-10-20/report.md), [시제품 계약](CONTRACT.md), [API 필드 대응표](../API_MAPPING.md), [팀원 리뷰 안내](../REVIEW_GUIDE.md)를 참고한다. 키워드·구조화 선택지·운영 변환 어댑터는 이 문서 보완으로 구현된 기능이 아니다.
