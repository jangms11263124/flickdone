# S15P31D110-250 주문 해석 프롬프트 보완·재평가

작성: AI(이상민) / 2026-11-04 / 관련: 117(최종 평가, MR !168·!176) · 정의서 F1-03·F1-05

## 결론

- 117 검수에서 나온 다섯 가지를 프롬프트 `intake-r6-be-diag-ctx-r1`(r6)과 서버 검사 두 개로 고쳤다. 실제 Qwen으로 세 번 돌려 다섯 가지 모두 세 번 다 고쳐진 것을 확인했다.
- 최종(r6) 성적: 개발 PASS 26 · 검수 대기 8 · FAIL 2 / 핵심 값 167/168, 미공개 PASS 13 · 검수 대기 5 · FAIL 0 / 80/80. 117(r5)은 개발 29·4·3 / 166/168, 미공개(v2) 13·4·1 / 79/80.
- PASS가 줄어든 것은 질문 문장이 바뀌어 사람 확인 전에는 "검수 대기"로 잡히기 때문이다. 값이 틀린 사례는 개발 1건(NEW-D-T06b, 실행마다 흔들림)이며 리뷰 뒤 서버 검사로 막았다(아래). 개발 FAIL 2건 중 NEW-D-T11a는 정답 쪽 문제로 보여 수정을 제안했다.
- 검수: [250 검수표](../../AI/ai_mvp/evaluation/reviews/2026-11-04-250/README.md) 17건 모두 `REVIEWED`(이종원, AI 보조 검토 의견, MR !183 댓글 2992803). 검수 대기 13건(개발 8·미공개 5)의 질문 문장도 모두 동의를 받았다.
- NEW-D-T11a 정답 수정 동의에 따라 개발 v2 정답([datasets-250-dev-v2](../../AI/ai_mvp/evaluation/datasets-250-dev-v2/README.md))으로 같은 응답을 재채점했다(Qwen 재호출 없음): **개발 PASS 27 · 검수 대기 8 · FAIL 1 / 171/172**. 남은 FAIL은 NEW-D-T06b로, 서버 재시도로 막았다.

## 고친 것

| 117 지적                                    | 사례                                   | 고친 곳                                                  | 117(r5) → 250(r6)                                                                 |
| ------------------------------------------- | -------------------------------------- | -------------------------------------------------------- | --------------------------------------------------------------------------------- |
| 목록에 없는 성질 표현으로 재질 추측         | HO-117-06 "말랑한 재질로 3개요"        | 프롬프트 + 서버 `UNAPPROVED_MATERIAL_EXPRESSION`(재시도) | 연질로 정해 READY(FAIL) → 재질 미정 + 연질/내마모 확인 질문                       |
| 첨부에 없는 파일명 조건을 첨부 파일에 연결  | NEW-D-T11a "bracket_v3.stl로 회색 2개" | 프롬프트(기존 줄은 비우고 파일 없는 NEW 줄)              | 첨부 파일에 연결(FAIL) → 연결 안 함 + 업로드/첨부 파일 확인 질문 (정답 수정 제안) |
| "후공정 모두 생략" 표현                     | NEW-D-T07a                             | 프롬프트("추가 후공정 없이")                             | 문구 바뀜                                                                         |
| 이번/다음 주 요일 재확인, "빠르게"를 납기로 | NEW-D-T09a, NEW-D-T08b                 | 프롬프트(요일은 DATE, 빠르게는 UNSPECIFIED)              | 둘 다 FAIL → 통과/검수 대기                                                       |
| 고객이 이미 밝힌 계획 재질문                | HO-117-15 "파일은 내일 올릴게요"       | 프롬프트(다시 묻지 않고 다음 행동 안내)                  | "언제 올리나요?" → "파일을 올려 주시면 이어서 견적을 확인할게요."                 |

재평가 중 추가로 고친 것:

- 잘못된 수량(0·음수·소수) 안내가 "0 이상의 정수"로 나옴(HO-117-05, 1차) → "1개 이상의 정수"로 안내하되 0·음수·소수일 때만(2차에서 "두세 개"에도 퍼져 범위를 좁힘)
- 값도 문제도 없는 빈 NEW 줄(NEW-D-T07a, 2차) → 프롬프트 규칙 + 서버 `EMPTY_NEW_LINE`(재시도). 최종 실행에서 1차 시도의 빈 줄을 서버가 잡고 2차 답으로 통과했다

## 실행 기록

모두 `qwen3.8-27b`, 온도 0, `backend/tools/intake-evaluation.ts --live`(117과 같은 도구·채점기 `intake-semantic-v3-question-rules`). 미공개는 v2 정답.

| 실행           | 프롬프트                         | 개발 PASS·검수 대기·FAIL / 핵심 값 | 미공개             | 원본                                                   |
| -------------- | -------------------------------- | ---------------------------------- | ------------------ | ------------------------------------------------------ |
| 117            | r5                               | 29·4·3 / 166/168                   | 13·4·1 / 79/80     | `reports/2026-11-03-be-final`, `2026-11-04-rescore-v2` |
| 1차            | r6 초안(다섯 규칙)               | 28·7·1 / 168/168                   | 14·4·0 / 80/80     | `reports/2026-11-04-250-r6/drafts/r6-draft1`           |
| 2차            | + 수량 안내                      | 24·10·2 / 168/168                  | 14·4·0 / 80/80     | `drafts/r6-draft2`                                     |
| **최종**       | + 범위 좁힘·빈 줄 규칙·서버 검사 | **26·8·2 / 167/168**               | **13·5·0 / 80/80** | `reports/2026-11-04-250-r6/{dev,holdout}`              |
| 최종 v2 재채점 | 같은 응답, 개발 v2 정답          | **27·8·1 / 171/172**               | 변경 없음          | `reports/2026-11-04-250-rescore-v2`                    |

1·2차는 같은 버전 이름의 초안이다. 버전 이름은 병합 전이라 올리지 않았고, 최종 실행만 r6 결과로 쓴다.

**실행마다 흔들림**: 같은 프롬프트·온도 0에서도 1~2건씩 답이 달라졌다(2차 NEW-D-T07a 빈 줄, 최종 NEW-D-T06b 후공정 확인 처리). 프롬프트로 이것을 다 없앨 수는 없어서, 위험한 경우(추측한 재질, 빈 품목, 요청 후공정 유실)는 서버 검사로 막고 실패하면 재시도·수동 입력으로 간다. 거짓 READY는 세 번 모두 0건.

## 바꾼 코드

- `backend/src/ai/assets/service-prompt-r6.md`(새 파일, r5 + 규칙), `intake-assets.ts`(r6 사용), `intake.types.ts`(`PROMPT_VERSION`)
- `intake-validation.ts`: `UNAPPROVED_MATERIAL_EXPRESSION`, `EMPTY_NEW_LINE`, `DROPPED_REQUESTED_FINISH` 확장
- `intake.spec.ts`: 시험 4개. BE 단위 820 통과, `ai-intake` e2e 23 통과

### 리뷰 반영: 미지원 후공정 요청 코드 유실 (!183 P2)

최종 실행의 NEW-D-T06b("Durable로 3개, 표면 연마 추가")는 후공정을 `needs_confirmation`·코드 없음으로 냈다. 요청은 명확하므로 `SANDING`을 보존하고 `unsupported`로 남겨야 샌딩을 유지하는 재질 대안 선택지가 생긴다. 기존 `DROPPED_REQUESTED_FINISH`는 `specified`일 때만 검사해 이 답을 통과시켰다.

- 원문에 승인 후공정 별칭이 있는데 코드가 비었고, `specified`이거나 모순·모호 문제 없이 `needs_confirmation`이면 재시도한다. 모순(도색 + 후공정 없음, NEW-D-T07a)은 그대로 확인 필요다
- 기록된 실제 Qwen 답 288개(117·250 전부)에 적용하면 이 답 1건만 걸린다. 평가를 다시 돌리지는 않았다(이 답은 실제 서비스에서 재시도된다)
- 회귀 시험: 유실 답 거절, 보존 답 통과·재질 대안(`STD_GREY`, `CLEAR`) 선택지, 모순 답 통과

## 다시 돌리기

```bash
cd backend
AI_MVP_ENABLE_MODEL=1 node --env-file=../.env -r ts-node/register tools/intake-evaluation.ts --live --out ../AI/ai_mvp/evaluation/runs/<새 폴더>
AI_MVP_ENABLE_MODEL=1 node --env-file=../.env -r ts-node/register tools/intake-evaluation.ts --live --dataset ../AI/ai_mvp/evaluation/datasets-117-holdout-v2 --out ../AI/ai_mvp/evaluation/runs/<새 폴더>
node AI/ai_mvp/dist/tools/score.js <결과 폴더>
AI_MVP_DATASET_DIR=AI/ai_mvp/evaluation/datasets-117-holdout-v2 node AI/ai_mvp/dist/tools/score.js <결과 폴더>
```

## 남은 것

- 후속 답변(2회차) 흐름은 이 도구 범위 밖이다(117과 같음)
