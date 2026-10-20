# S15P31D110-15 팀원 리뷰 안내

이 문서는 리뷰 요청 항목이다. 팀원 검수·API 합의가 끝났다는 기록이 아니다. 티켓의 완료 조건은 **합의한 평가 사례의 결과·실패 유형·개선 내용 정리**다.

## 이번 변경에서 확인할 자료

- [결과 보고서](ai_mvp/evaluation/reports/2026-10-20/report.md): 첫 응답·재시도 후 성적, F1-05 지표, 시간, 남은 범위
- [입력](ai_mvp/evaluation/datasets/inputs.jsonl), [정답](ai_mvp/evaluation/datasets/gold.jsonl), [분류](ai_mvp/evaluation/datasets/meta.jsonl): 같은 `case_id`로 대조
- [실제 후속 답변 근거](ai_mvp/evaluation/reports/2026-10-20/followup/evidence.json): 과거 Qwen 2회 호출과 최종 회색·5개 저장값
- [API 대응표](API_MAPPING.md): 현재 대응·미구현·합의할 부분

HTTP 서버·SQLite·웹 화면은 기존 평가용 시제품을 재현하는 보조 코드다. 운영 NestJS API나 DB 계약으로 승인하는 범위가 아니다. API 키·실제 서버 주소·DB는 공유하지 않는다.

## 평가 사례 검수

다른 팀원과 36건의 원문·예상 결과를 확인하고, 특히 재질 추측 금지, 수량 모호성, 파일 대응, 상대 날짜, 미지원 조합, 필요한 질문과 불필요한 질문의 기준을 검수한다. 실제 검수자가 기록한다.

- 검수자, 검수 시각, 대상 `case_id`와 데이터 버전/해시
- 승인 또는 수정 의견, 판단 근거, 합의한 수정 결과
- 남은 이견과 해결한 MR 댓글 또는 회의 기록 링크

검수 전에는 `REVIEWED`나 합의 완료로 표시하지 않는다. [원본 reviews.csv](ai_mvp/evaluation/datasets/reviews.csv)는 당시 검수 0건의 보관 자료이고 `verify:archive`가 해시를 확인한다. 실제 새 검수 기록은 같은 헤더(`case_id,status,reviewer,reviewed_at,notes`)의 별도 버전 파일, 예를 들어 `evaluation/reviews/reviews.csv`로 남길 수 있다. 원본 파일·해시·과거 성적의 검수 0건을 소급해서 바꾸지 않는다. 새 기록을 평가에 반영할 때는 로더와 검수 집계도 함께 버전 갱신해야 하며, 파일을 추가하는 것만으로 현재 채점기에 자동 반영되지는 않는다.

## 합의할 기능 범위

| 항목 | 현재 상태 | 리뷰에서 정할 것 |
| --- | --- | --- |
| 36건의 정답과 질문 기준 | 독립 검수 미완료 | 승인·수정·재채점 여부 |
| 회차 | 최초 0회 + 후속 2회 시제품 규칙 | 최초 요청 포함 여부, 실패 회차·스키마 재시도의 구분 |
| 검토 키워드 | 정책 데이터만 있고 판정 미구현 | 이번 티켓 포함 여부, AI와 백엔드 역할, 구현할 후속 이슈 |
| 충돌 선택지 | 자유 질문만 있고 구조화 선택지 미구현 | 유효한 대안 형식, 고객 선택→PATCH 연결, 구현할 후속 이슈 |
| 팀 API 변환 | 대응표만 작성 | 입력/출력·품목 매핑·정책 공급 계약, 담당·후속 이슈 |
| 대화 평가 확대 | 실제 정상 후속 답변 1건 | 2회 미확정·충돌 해결·기존 옵션 보존의 실제 평가 계획 |

미구현 항목을 후속으로 분리하면 실제 Jira 이슈와 담당을 기록한다. 이 문서에는 생성하지 않은 이슈 번호나 승인 기록을 넣지 않았다. 별도 holdout 12~24건과 반복 평가, GMS 비교는 보강 계획이며 정의서에 그 수량·반복 횟수가 필수로 확정돼 있다는 뜻은 아니다.

## 실행 확인

저장소 루트에서 실행한다. 전역 pnpm이 없다면 `corepack pnpm`으로 호출한다.

```powershell
corepack pnpm --filter ai-intake-mvp test
corepack pnpm --filter ai-intake-mvp format:check
corepack pnpm --filter ai-intake-mvp verify:archive
corepack pnpm --filter ai-intake-mvp report:metrics
```

이 네 명령은 실제 Qwen을 호출하지 않는다. 테스트는 대역을 사용하고, 보관 결과와 후속 답변 로그는 오프라인으로 확인한다. 실제 Qwen 평가 명령은 `evaluate`이며 별도다.

MR 전에 작업 내용을 보존한 상태에서 최신 원격 기준과 브랜치 이력을 확인한다. 리뷰와 합의가 필요한 상태를 유지하고, 티켓과 F1-03/F1-05 전체 기능의 완료를 구분한다.
