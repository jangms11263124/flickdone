# 318 핀 분리 요약(pinSplit) — BE 미세 피처 판정 계약

작성: AI(이상민) / 2026-11-10 / 관련: QA S-04, [265 핀·벽 분리](265-pin-wall-split.md), [240 미세 피처 한계](240-feature-limits.md), BE 243

## 1. 왜 계약으로 고정하나

미세 피처 검사는 곧은 볼록 기둥만 알아봐서 결과가 늘 `NOT_RUN`이다. BE는 이를 측정값 없는 WARN으로 판정하고(243) 주문 때 고객 동의를 받는다. 그래서 상자·매끈한 모델에도, 가는 핀 모델에도 같은 경고가 붙는다(QA S-04).

265 이후 가는 핀은 벽 두께(MIN_WALL)에서 빠지고, 그 결과는 통합 분석 결과의 `analysisDiagnostics.pinSplit`에만 남는다. 워커가 이 값을 저장하지 않아 BE는 핀이 있는 모델과 상자를 구분하지 못한다.

BE 담당과 정한 방향(판정 세부는 BE 이슈에서 확정): 워커가 `pinSplit`의 `state`·`p01State`·`minimumPinWidthMm`를 저장하고, BE는 **값이 아니라 상태로** MIN_FEATURE 동의 대상을 정한다. 이 문서는 AI가 내보내는 값의 뜻과 한계를 고정한다. 판정 구현은 BE·FE 이슈에서 한다.

## 2. 필드 (`analysisDiagnostics.pinSplit`, 분석기 `0.2.4`)

| 필드                | 형식             | 뜻                                                                          |
| ------------------- | ---------------- | --------------------------------------------------------------------------- |
| `state`             | 문자열 또는 null | 국소 벽 단계의 핀 분리 결과(3절)                                            |
| `reasonCode`        | 문자열 또는 null | `state = ABANDONED`일 때만 이유(3절). 그 밖에는 null                        |
| `pinFaceCount`      | 0 이상 정수      | 국소 단계에서 핀으로 뺀 면 수. `APPLIED`가 아니면 0                         |
| `minimumPinWidthMm` | 양수 또는 null   | 국소 단계에서 잰 가장 가는 핀 굵기(mm). `APPLIED`가 아니면 null. 한계는 5절 |
| `p01State`          | 문자열           | P01(표본 1% 값) 단계의 핀 분리 결과(4절)                                    |
| `p01Reason`         | 문자열 또는 null | `p01State = ABANDONED`일 때만 이유. 그 밖에는 null (2026-11-19 추가)        |

키 여섯 개는 항상 있다. 이 필드나 상태 이름을 바꾸려면 BE 판정을 먼저 바꾸고 분석기 버전을 올린다(`tests/test_pinsplit_contract.py`가 막는다). `p01Reason`은 기존 필드를 바꾸지 않고 더한 것이라 버전을 올리지 않았다. 워커는 `reasonCode`·`p01Reason`을 `mesh_analyses.pin_split`에 함께 저장하고, BE는 `PIN_TIME_LIMIT`·`PIN_CANDIDATE_LIMIT`이면 판정은 두고 운영자 검토(`COMPLEX_MODEL`)를 더한다. 사유가 없는 옛 요약은 지금처럼 본다 ([복잡한 모델 검토](./complex-model-review.md)).

## 3. `state` (국소 벽 단계)

| 값           | 뜻                                                           | 벽 두께 값                         |
| ------------ | ------------------------------------------------------------ | ---------------------------------- |
| `NOT_NEEDED` | 0.6mm(`pin_candidate_max_mm`)보다 얇은 곳이 없음             | 그대로                             |
| `NO_PIN`     | 얇은 곳은 있지만 모두 벽(판·리브)                            | 그대로 → MIN_WALL이 판정           |
| `ABANDONED`  | 분리를 포기하고 예전 방식으로 둠                             | 그대로 → 핀도 MIN_WALL이 판정      |
| `APPLIED`    | 가는 핀을 찾아 벽 두께에서 뺌                                | **핀을 뺀 값** → 핀은 MIN_WALL 밖  |
| `null`       | 국소 벽 단계가 분리까지 가지 못함(NOT_RUN·FAILED·면 상한·끔) | 국소 벽 미측정(BE가 미완료로 판정) |

`NOT_NEEDED`·`NO_PIN`은 "모든 면의 탐침(면당 7점)에서 0.6mm 미만 핀을 보지 못했다"는 뜻이다. **미세 피처가 없다는 증명이 아니며**, 미세 피처 부재 승인(DFM-09, `NONE_DETECTED`)과 다르다. 탐침 사이에 숨은 아주 작은 돌출부는 보지 못할 수 있다.

`ABANDONED`의 `reasonCode`: `PIN_TIME_LIMIT`(국소 기한), `PIN_CANDIDATE_LIMIT`(후보 100만 개 초과), `PIN_WITNESS_MISMATCH`(다시 잰 값 불일치), `NO_WALL_LEFT`(부품 전체가 핀).

### `ABANDONED`이면 핀 값이 벽 값에 남는다

- 국소 단계의 최솟값·근거·제외 관측은 **분리 전에 모든 탐침(핀 포함)으로** 계산된다. 분리는 성공(`APPLIED`)했을 때만 이 값을 바꾸고, 네 가지 포기 경로는 바꾸기 전에 끝난다(`local_wall.py` `_split_pins`).
- 국소 단계가 `APPLIED`가 아니면 P01 단계에 분류기가 넘어가지 않아 `p01State = NOT_APPLIED`, P01도 분리 전 값이다.
- 보고 해상도 반올림(`wall_resolution.py`)은 분리와 상관없이 같은 값에 같은 규칙으로 적용된다.
- 그래서 `ABANDONED`일 때 BE가 받는 `wallThicknessP01Mm`·`wallLocalMinMm`·`measurementStatus.wallLocalMinMm`(근거·제외 관측 포함)는 **핀 분리를 끈 결과(0.2.3 방식)와 같다.** 0.3mm 미만 핀은 국소 최솟값이나 제외 관측에 남아 MIN_WALL FAIL(0.4 미만) 또는 검토로 간다. 0.2.3에서 SHP-081~084가 MIN_WALL FAIL이었던 것과 같은 경로다.
- 이 경로에서 핀을 놓치는 경우가 있다면 그것은 분리를 끈 0.2.3 벽 측정에도 똑같이 있는 한계이고, 포기로 새로 생기지 않는다.
- `ABANDONED`는 국소 벽이 `PROBED`일 때만 나온다. 분리는 인정 탐침이 있어 `PROBED`가 된 뒤에만 돌고, `NOT_RUN`·`FAILED`·면 상한·분리 끔이면 `pinSplit` 기록 자체가 없어 `state = null`이다.

## 4. `p01State` (P01 단계)

| 값            | 뜻                                                        |
| ------------- | --------------------------------------------------------- |
| `NOT_APPLIED` | 분리하지 않음(국소 단계가 `APPLIED`가 아니거나 P01 없음)  |
| `NOT_NEEDED`  | P01 표본 중 핀 위 표본이 없음                             |
| `ABANDONED`   | 분리를 포기하고 P01을 그대로 둠(기한 또는 `NO_WALL_LEFT`) |
| `APPLIED`     | 핀 위 표본을 빼고 P01을 다시 계산함                       |

## 5. 실제로 나오는 조합과 한계

- P01 단계의 분류기는 국소 단계가 `APPLIED`일 때만 넘어간다(`local_wall.py` `pin_out["splitter"]`). 그래서 `state`가 `APPLIED`가 아니면 `p01State`는 늘 `NOT_APPLIED`, `pinFaceCount`는 0, `minimumPinWidthMm`는 null이다.
- `state = APPLIED`이면 `p01State`는 `NOT_APPLIED`·`NOT_NEEDED`·`ABANDONED`·`APPLIED` 중 하나다.
- **`minimumPinWidthMm`는 실제 가장 가는 곳보다 클 수 있다.**
  - P01 단계가 국소 단계에서 보지 못한 면을 핀으로 더 빼도 이 값은 다시 계산하지 않는다.
  - 코드상 `APPLIED`인데 null일 수 있다(핀 면 위에 굵기를 잰 탐침이 없을 때).
  - 굵기는 단면의 면 사이 폭이다. 다각형 핀은 외접 지름보다 작게 나온다(예: SHP-081 정답 표기 0.15 → 0.145).
- 그래서 BE는 이 값으로 "괜찮다"를 판단하지 않는다. 0.3mm 미만일 때 "약 N mm 이하"로만 보이고, 없거나 0.3mm 이상이면 숫자를 보이지 않는다.

## 6. 제안한 BE 판정 (BE 이슈에서 확정)

| `state` · `p01State`                                          | MIN_FEATURE 처리                          |
| ------------------------------------------------------------- | ----------------------------------------- |
| 둘 다 `NOT_NEEDED`·`NO_PIN`·`ABANDONED`·`NOT_APPLIED` 중 하나 | 뺀 핀 없음: 안내 문구, 고객 동의 제외     |
| 하나라도 `APPLIED`, 굵기 < 정책 기준(현재 0.3mm)              | WARN + 동의, "약 N mm 이하"               |
| 하나라도 `APPLIED`, 굵기 null 또는 ≥ 기준                     | WARN + 동의, 숫자 없이 "가는 핀이 있어요" |
| 키 없음·null·처음 보는 값·저장 전 예전 분석                   | 지금처럼 WARN + 동의                      |

- `ABANDONED`를 "뺀 핀 없음"에 넣는 이유: 포기하면 벽 두께 값을 바꾸지 않아 핀도 MIN_WALL(0.4mm 미만 FAIL → 검토)이 판정한다.
- 기준값은 하드코딩하지 않고 정책의 미세 피처 기준(DFM 전역 `min_feature_warn_mm`, 현재 0.3mm)을 쓴다.
- "약 N mm 이하"의 N은 **올림**으로 표시한다. 기록값이 실제보다 클 수 있으므로 내림하면 '이하'가 거짓이 된다(예: 0.145 → "약 0.15mm 이하", 0.1로 내리지 않는다).
- 참고 구현: `AI/mesh_measurement/tools/pinsplit_cases.py`의 `be_feature_class`(시험·샘플용 사본). 운영 판정은 BE 코드가 기준이다.

## 7. 공식 100개 결과 (2026-11-10, 분석기 0.2.4 실제 통합 분석)

`docs/ai/samples/318-pinsplit/official-100.json` (`python tools/pinsplit_cases.py <shapes> <shapes_metadata.csv> <out>`, 100개 14.3초)

| BE 처리                 | 개수 | 파일                                                                                                                                                   |
| ----------------------- | ---: | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 안내 문구, 동의 제외    |   92 | `NOT_NEEDED` 83개, `NO_PIN` 9개(얇은 벽 SHP-073~080 + 구 SHP-023, 구는 접선 방향 관측이 얇게 잡힌 것). 얇은 벽은 MIN_WALL이 그대로 FAIL(0.3)·WARN(0.5) |
| WARN + 동의 (0.3 미만)  |    4 | SHP-081~084 미세 핀(정답 WARN). 기록 굵기 0.145·0.193·0.241·0.270                                                                                      |
| WARN + 동의 (상태 없음) |    4 | SHP-089~092 밀폐 공간: 여러 껍질이라 국소 벽 `NOT_RUN`(`MULTIPLE_SHELLS_UNSUPPORTED`) → `state = null`                                                 |

미세 피처 정답(WARN)이 있는 파일은 SHP-081~084뿐이고, 새 기준에서도 이 4개만 핀 경고가 남는다. 밀폐 공간 4개는 공동 WARN·벽 미완료 검토가 따로 있어 결과가 나빠지지 않는다.

## 8. 시험

`AI/mesh_measurement/tests/test_pinsplit_contract.py`

- 실제 통합 분석으로 도달 가능한 상태마다 키·값·조합과 BE 처리를 확인: 상자(`NOT_NEEDED`), 0.25mm 판(`NO_PIN`), 판 위 0.2mm 핀(`APPLIED`·`APPLIED`), 핀만 있는 부품(`ABANDONED`·`NO_WALL_LEFT`), 밀폐 공간(`null`).
- 기록 굵기가 0.2mm 핀에서 0.15~0.3 사이.
- 참고 규칙이 목록 밖(키 없음·null·처음 보는 값)을 WARN + 동의로 두고, `APPLIED`의 굵기 null·0.3·0.35를 숫자 없는 경고로 두는지.
- 공식 100개 샘플이 계약을 지키고 처리 개수가 92·4·4인지.
- `ABANDONED` 사유별 1개씩(기한·후보 상한·근거 불일치·`NO_WALL_LEFT`): 실제 통합 분석에서 BE가 읽는 벽 값 전체(P01·국소 최솟값·근거·제외 관측, 반올림 뒤)가 분리를 끈 결과와 같고, 국소 벽이 `PROBED`, `p01State = NOT_APPLIED`, 0.2mm 핀이 국소 최솟값(0.3 미만)에 남는지 확인.
- 국소 벽 `NOT_RUN`(밀폐 공간)·분리 끔이면 `state = null`이고 BE 참고 규칙이 WARN + 동의로 두는지 확인.
- P01 단계 `ABANDONED`·`NOT_NEEDED`는 [265 시험](265-pin-wall-split.md)(`tests/test_wall_pins.py`)이 확인한다.

## 9. 바꾸지 않은 것과 남은 일

- AI 분석 코드·분석기 버전(`0.2.4`)·결과 형식·설정 해시는 바꾸지 않았다. 추가한 것은 문서·샘플·시험·샘플 생성 도구뿐이다.
- **예전 분석 결과는 그대로 재사용된다.** 워커는 `analysis_key`(파일 해시·단위·분석기 버전·설정 해시)가 같으면 저장된 행을 다시 쓴다(`backend/worker/analysis_worker/repository.py` `reusable`). 버전이 0.2.4 그대로면 같은 파일을 다시 올려도 `pinSplit`이 없는 예전 행을 써서 계속 WARN + 동의다. BE 배포 때 둘 중 하나가 필요하다(BE 이슈에서 결정).
  - `pinSplit`을 저장하지 않은 행은 재사용하지 않게 한다(분석기 버전 그대로, 해당 파일만 새로 분석). `state = null`도 정상 값이므로 "저장 안 함"과 구분되는 표시(예: 요약 전체를 담는 칸이 NULL)로 판단한다.
  - 분석기 버전을 올려 새 키로 분석한다(AI·BE 요청 상수·워커 `WORKER_ANALYZER_VERSION` 동시 반영, 결과 형식 같음). 버전이 바뀌면 예전 결과 전체가 다시 분석 대상이 된다.
- 둘 중 하나가 반영되기 전에는 "새로 분석한 파일부터 적용"이다.
- 마감 후: P01 단계에서 뺀 핀까지 굵기 최솟값에 반영(결과 값이 바뀌므로 분석기 버전 올림·재분석).
