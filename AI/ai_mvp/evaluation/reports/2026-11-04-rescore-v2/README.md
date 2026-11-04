# 2026-11-04 미공개 사례 v2 재채점

- 정답: [datasets-117-holdout-v2](../../datasets-117-holdout-v2/gold.jsonl). v1과 다른 곳은 HO-117-11의 `allowed_question_fields`(G1에 `material` 추가) 하나다. 이종원 검수(커밋 `d4e29d6`, `CHANGES_REQUESTED`) 반영
- 응답: 2026-11-03 실제 Qwen 결과 그대로([원본](../2026-11-03-be-final/holdout/)). **Qwen을 다시 부르지 않았다**
- 결과: v1 채점과 모든 사례 판정이 같다(PASS 14·검수 대기 3·FAIL 1, 핵심 필드 79/80). HO-117-11은 이번 응답에서 재질 질문이 감점되지 않았으므로 판정이 바뀌지 않는다. 바뀐 정답은 이후 실행에서 적절한 재질 변경 질문을 감점하지 않게 한다
- v1 정답·결과(`datasets-117-holdout`, `2026-11-03-be-final`)는 그대로 보관한다
