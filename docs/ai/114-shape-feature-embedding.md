# 114 형상 특징 벡터·버전 (`shape-feature-v1`)

작성: AI(이상민) / 2026-10-30 / Jira S15P31D110-114 / 정의서 F2-05 6.2 / 선행 MR !111(187)

## 결론

신규 메시와 출력 이력은 같은 6개 특징값을 같은 함수 `shapeVector`(BE `backend/src/ai/shape-embedding.ts`)로 8차원 벡터로 만든다.
활성 버전은 코드 상수 `shape-feature-v1`이고 `createShapeEmbeddingProvider()`가 이 제공자를 돌려준다. 모델 호출이 없는 결정적 계산이다.

## 입력 — 6개 특징값 (mm 단위, MR !111과 같은 키)

| 키 | 이력(`print_history`) | 신규 메시(AI 분석기) |
| --- | --- | --- |
| `bboxXMm`·`bboxYMm`·`bboxZMm` | 형상표 `bbox_*_mm` | `bboxMm.x/y/z` (선택 메시, 원래 방향) |
| `volumeMm3` | `volume_cm3 × 1000` | `volumeMm3` |
| `surfaceAreaMm2` | `surface_area_cm2 × 100` | `surfaceAreaMm2` |
| `overhangRatio` | `overhang_ratio` | `overhangRatio` (원래 방향, 107 정의) |

분석기 쪽은 `AI/mesh_measurement/mesh_measurement/shape_features.py`가 만든다(112 워커 연결 때 `features`로 내보냄).
측정이 불완전하면(수리 실패·진단 미완료·부피 미검증·범위 밖) 일부 값이나 0을 채우지 않고 `None`을 돌려준다.

**공식 100개 일치**([근거](114-official-feature-parity.json)): 형상표 표시 정밀도(마지막 자리의 절반) 안에서 비교 가능한 96개 중 92개 일치, **값 불일치 0**.
여러 겹 껍데기인 밀폐 공동 4개(SHP-089~092)는 104가 부피를 `MULTIPLE_SHELLS_UNVERIFIED`로 비워 특징값이 없다 → 해당 견적은 같은 재질 이력이 있어도 보정 없이 계수 1.0(2026-11-19부터 검토 아님, 서버 경고 로그 `RAG_UNAVAILABLE`).
형상표에 값이 없는 깨진 메시 4개는 비교 불가(분석기는 수리 성공 시 값을 냄).

## 벡터 — 8차원 (순서 고정)

| # | 성분 | 이유 |
| --- | --- | --- |
| 0 | ln Z | 출력 방향 높이. 더미 README: 실측 시간이 Z·오버행·재질에 따라 늘어남 |
| 1·2 | ln max(X,Y), ln min(X,Y) | 바닥에서 돌린 같은 형상이 같은 벡터가 되도록 X·Y만 정렬(Z는 유지) |
| 3·4 | ln 부피, ln 표면적 | 크기는 배율로 비교하도록 로그 |
| 5 | 오버행 비율 | 보정계수와 상관이 가장 큼(시간 0.55, 재료 0.83) |
| 6 | bbox 채움 = 부피 ÷ (X·Y·Z) | 상관 시간 −0.26, 재료 −0.36 |
| 7 | 조밀도 = 36πV²/A³ (구 = 1) | 형상 복잡도 |

각 성분은 공식 형상표 96종(부피가 있는 형상)의 모집단 평균·표준편차로 표준화한다. 상수는 코드에 고정했고 바꾸면 버전을 올린다. 상수와 아래 leave-one-out 결과는 `AI/mesh_measurement/tools/shape_embedding_reference.py --dataset <더미 데이터 폴더> --check-ts backend/src/ai/shape-embedding.ts --loo-output <새 JSON>`으로 다시 만들고 현재 TS 상수와 일치하는지 확인한다(형상표 96종 기준이라 AI 측정값 92종으로 계산하면 근사값만 나온다).
BE 검색이 **코사인 유사도·유사도 가중 평균**이라 표준화가 필요하다. 로그만 쓰면 모든 값이 양수라 상위 5개 유사도가 거의 1.000으로 같아져 가중치가 의미를 잃는다.

## 근거 — 이력 400건 leave-one-out ([JSON](114-rag-leave-one-out.json))

BE와 같은 규칙(같은 재질 상위 5개, 불량·유사도 0 이하 제외, 유사도 가중 평균, 0.8~1.5 제한)으로 각 이력의 실측/예측 비율을 나머지 이력으로 맞혔다.

| 방식 | 시간 MAE | 재료 MAE | 상위 5 평균 유사도 |
| --- | ---: | ---: | ---: |
| 보정계수 1.0 | 0.0593 | 0.0614 | – |
| 같은 재질 평균 | 0.0482 | 0.0485 | – |
| **shape-feature-v1** (같은 형상 제외) | **0.0445** | **0.0386** | 0.848 |
| shape-feature-v1 (같은 형상 허용) | 0.0429 | 0.0363 | 0.888 |

비교한 다른 설계: 원값 6개(제외 시 0.0549/0.0570), 로그 6개(0.0453/0.0406, 유사도 1.000), 표준화 6개(0.0463/0.0397),
오버행·Z 2배 가중(0.0461/0.0387, 같은 데이터로 조정하면 과적합 위험이라 채택 안 함).
더미 데이터 기준이며 실제 운영 정확도가 아니다. 115에서 검색·보정 근거를 실제 BE 흐름으로 검증한다.

## 누락·NaN·버전 구분

- `shapeVector`는 `MISSING_FEATURE`·`NON_FINITE_FEATURE`·`OUT_OF_RANGE_FEATURE`와 키를 돌려준다(0으로 메우지 않음). 제공자는 사유·키를 경고 로그로 남기고(값은 남기지 않음) `null`을 돌려준다 → BE가 `EMBED_FAILED` 기록, 검색 시 계수 1.0 + 경고 로그 `RAG_UNAVAILABLE`(2026-11-19부터 검토 사유 아님).
- 버전이 다른 벡터는 BE가 저장·검색하지 않는다(`embedding_version` 필터, 백필로 교체).
- 6개 키 외의 값은 무시한다.

## 검증

- BE: `shape-embedding.spec` 9개(결정성·X/Y 교환 불변·Z 구분·유사도·배율·누락/NaN/범위·제공자·QuoteRagService 통과), 단위 전체 674/674, 타입·린트·포맷 통과.
- BE e2e(PostgreSQL 16 + pgvector): 출력 이력 21/21, review-adjust·analysis-events 통과. 실제 제공자 연결로 바뀐 스크립트 시험 2개 기대값을 갱신했다
  (가져오기 출력 문구, 백필이 실제 제공자로 이력을 채우고 0으로 끝남). quote-calculation의 주문·멱등성 18건은 PG17 전용 `transaction_timeout` 때문에 이 환경에서 실행 불가(변경과 무관, 팀 DB는 pg17).
- AI: `test_shape_features` 4개, 공식 100개 일치 평가, Python 전체 회귀·ruff.

## 운영 주의

- 연결 후에도 이력이 0건이면 보정계수 1.0(현행). 이력을 넣으면(`db:import-history`) 백필(`db:backfill-embeddings`)로 벡터를 채운다.
- 신규 메시 `features`는 112에서 분석기 출력에 `shape_features`를 붙여야 채워진다. 그 전에는 신규 메시 벡터가 없어 이력이 있는 재질도 보정 없이(계수 1.0) 나간다(2026-11-19 전에는 `RAG_UNAVAILABLE` 검토) → **QA·운영에서 이력 가져오기는 112 연결 뒤에 한다.**
- 오버행 정의(107 P3: 바닥 0.2mm 제외·전체 면적 분모)가 바뀌면 이력 재가져오기·상수 재계산·버전 갱신이 필요하다.
