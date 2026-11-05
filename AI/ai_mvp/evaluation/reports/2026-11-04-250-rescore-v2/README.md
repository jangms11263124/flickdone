# 2026-11-04 250 개발 사례 v2 재채점

- 정답: [datasets-250-dev-v2](../../datasets-250-dev-v2/README.md). v1(`datasets`)과 다른 곳은 NEW-D-T11a 한 건이며 이종원 검수 동의(MR !183 댓글 2992803) 반영
- 응답: 2026-11-04 r6 최종 실제 Qwen 결과 그대로([원본](../2026-11-04-250-r6/dev/)). **Qwen을 다시 부르지 않았다**
- 결과: PASS 26 → **27**, 검수 대기 8 그대로, FAIL 2 → **1**, 핵심 필드 167/168 → **171/172**(정답 줄이 하나 늘어 채점 칸 4개 추가). NEW-D-T11a가 FAIL에서 PASS로 바뀌었다
- 남은 FAIL은 NEW-D-T06b다. 원본 응답의 판정은 유지하며, 이 답은 b932e08부터 서버 `DROPPED_REQUESTED_FINISH`로 재시도된다
- 미공개는 정답 변경이 없어 [r6 최종](../2026-11-04-250-r6/holdout/) 결과(13·5·0, 80/80) 그대로다
- 이 폴더에는 채점 결과(`scores.json`, `summary.json`)만 둔다. 응답·시도·실행 기록(manifest)은 원본 폴더에 있다. 다시 채점하려면 원본 `dev` 폴더를 복사한 뒤 `AI_MVP_DATASET_DIR=AI/ai_mvp/evaluation/datasets-250-dev-v2 node AI/ai_mvp/dist/tools/score.js <복사한 폴더>`
