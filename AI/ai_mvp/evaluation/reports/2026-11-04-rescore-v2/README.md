# 2026-11-04 미공개 사례 v2 재채점

- 정답: [datasets-117-holdout-v2](../../datasets-117-holdout-v2/gold.jsonl). v1과 다른 곳은 두 사례다. 둘 다 이종원 검수(`CHANGES_REQUESTED`) 반영
  - HO-117-11: `allowed_question_fields`의 G1에 `material` 추가. 0.1mm 진행 외에 재질 변경을 묻는 질문도 허용(커밋 `d4e29d6`)
  - HO-117-15: 질문에 업로드 안내 표현(`must_mention_any`)을 요구. 고객이 이미 밝힌 업로드 시점을 다시 묻는 질문은 통과하지 않음(MR !176 댓글 2988803)
- 응답: 2026-11-03 실제 Qwen 결과 그대로([원본](../2026-11-03-be-final/holdout/)). **Qwen을 다시 부르지 않았다**
- 결과: PASS 14 → **13**, 검수 대기 3 → **4**, FAIL 1, 핵심 필드 79/80 그대로. HO-117-15가 PASS에서 검수 대기(`required_context_missing`)로 바뀌었다. HO-117-11은 판정 변화 없음
- v1 정답·결과(`datasets-117-holdout`, `2026-11-03-be-final`)는 그대로 보관한다
