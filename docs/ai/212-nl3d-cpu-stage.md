# 212 자연어 3D CPU 단계: 출력용 정리·정밀 편집·DFM 미리 판정

작성: AI(이종원) / 2026-10-31 / Jira S15P31D110-212 / 계약: [213 연동 계약](213-nl3d-contract.md) / 코드: [`AI/nl3d_cpu`](../../AI/nl3d_cpu/README.md)

## 이번 MR의 범위

| 포함 | 제외(후속) |
| --- | --- |
| 한 번 실행하는 CPU 단계 `run_stage`: 계획 재검증 → 출력용 정리 → 정밀 연산 → DFM 미리 판정 → 필요하면 한 번 더 수리 | Pub/Sub 소비·`model_jobs` 점유·재시도·Object Storage 업로드. `model_jobs` 테이블이 아직 없어 BE 확정 뒤 같은 이슈에서 연결한다 |
| 계약 7.1 결과 dict와 7.2 실패 코드 | FastAPI 해석 API(177), GPU 워커(178) |
| 명령줄 실행(`python -m nl3d_cpu`)과 시험 28개 | 미세 피처(110) 미리 판정 → 110 머지 뒤 반영(아래 "미세 피처 미리 판정") |

외부 실험 묶음 22~25(SSAFY L40S, 16개 사례)에서 고른 처리를 저장소 코드로 옮겼다. 실험용 코드를 그대로 복사하지 않고 계약 이름·실패 코드·서비스 측정 코드에 맞춰 정리했다.

## 처리 순서

```text
입력 읽기   GPU_BAKED: baked.glb(glTF +Y 위 → +Z 위)  /  UPLOAD: 고객 STL·OBJ(MM·INCH)
계획 검증   계약 5.4. 저장된 계획도 다시 검사한다 → 어기면 PLAN_INVALID
크기       GENERATE: maxDimensionMm  /  SHAPE_EDIT: 원본 배율(mmPerUnit)  /  UPLOAD: 단위
           + 앞쪽의 비율 유지 RESIZE를 미리 반영(두께를 최종 크기에서 맞추려고)
출력용 정리 keep: 이미 닫힌 업로드는 그대로
           voxel: 생성 결과·열린 메시 → 격자로 닫기 → 밀폐 공동 메우기 → 얇은 곳 보강
                  → marching cubes → 서비스처럼 광선으로 두께 측정 → 얇은 곳 2차 보강(최대 3회, 가장 좋은 결과)
정밀 연산   RESIZE·HOLE·KEYRING_LOOP(manifold3d). 연산 전후 float32 좌표 정리
결과 파일   result.stl(바이너리, mm) · preview.glb
DFM 판정   AI/mesh_measurement 검사·벽 두께·공동·미세 피처 + 가격 정책 dfm_rules
재수리      생성 결과를 편집했고 판정이 나쁘면 격자 정리를 한 번 더 하고 다시 판정
실패       FAIL 또는 메시 검사 미통과면 결과를 내지 않는다(NOT_REPAIRABLE). 재시도 가능(retryable)은 GPU 결과만:
           업로드는 seed가 없어 같은 파일·계획이면 결과가 같다
```

## 실험에서 정한 값과 이유

| 값 | 이유 |
| --- | --- |
| 격자: 가장 긴 변 384칸, 최소 0.08mm | 40~50mm 피규어에서 약 0.1~0.13mm. 25번 묶음 16건 모두 서비스 메시 검사를 수리 없이 통과 |
| 면 수 목표 30만(업로드 상한 2,097,150) | marching cubes 간격(step)으로 줄인다. 단순화는 서비스가 못 고치는 자기교차를 만들었다(24번) |
| 보강 목표 = 재질 최소 두께 + 0.1mm | 매끄럽게 다듬을 때 조금 깎여 0.6mm 바로 아래로 떨어지는 것을 막는다(25번: 0.7mm 목표) |
| 2차 보강 최대 3회, 가장 두꺼운 결과 선택 | 다시 표면을 만들면 다른 곳에 얇은 조각이 생길 수 있다(25번 s05: 3회 0.42 → 4회 0.07) |
| 부피 5% 미만 떨어진 조각 삭제 | 따로 출력되고, 서비스 벽 측정은 셸 하나만 잰다(MULTIPLE_SHELLS_UNSUPPORTED) |
| float32 정리(1µm 안 꼭짓점 병합, 퇴화 면 삭제) | 서비스 측정이 float32로 읽을 때 생기는 퇴화 면·`FLOAT32_GEOMETRY_COLLAPSE`를 막는다 |

## 이번에 실제 메시로 찾아 고친 것

로컬에서 실제 AI 편집 결과 메시(용·로봇·인형·라디오, 30만 면 안팎)와 합성 메시로 운영 설정 그대로 돌렸다.

1. **크기 보정 뒤 키링 고리 → 메시 검사 FAIL(로봇).** 크기를 미세 조정하면 꼭짓점이 float32로 표현되지 않는다. 그 상태로 manifold3d(float32 계산)에 넣으면 아주 가까운 꼭짓점이 겹쳐 퇴화·자기교차 면이 생겼다. → 정밀 연산 전후마다 float32 정리. 회귀 시험 `test_results_are_float32_exact`.
2. **곡면에 바닥이 평평한 구멍 → 국소 벽 측정 실패(용).** 구멍 테두리가 칼날처럼 얇아져 `RAY_ORIGINS_NOT_INSIDE`, 허용 오차를 키우면 `WALL_BELOW_NUMERIC_RESOLUTION`이 나왔다. 실제로 얇은 형상이라 허용 오차로는 해결되지 않는다. → 생성 결과는 편집 뒤 격자 정리를 한 번 더 한다. 고객 업로드는 원본을 다시 만들지 않고 "위치나 크기를 바꿔 달라"는 실패로 돌려준다.
3. **고리 + 구멍 → 자기교차(합성).** 고리를 붙이면 바운딩 박스 중심이 올라가 구멍 위치가 바뀌고, 그 위치에서 구멍이 얇은 지느러미와 거의 겹치는 면을 만들었다. float32 정리 여부와 무관했다. → 2번과 같은 재수리·실패 처리.

## MR !125 리뷰 반영 (2026-11-01)

| 등급 | 지적 | 반영 |
| --- | --- | --- |
| P2 | 국소 벽 측정이 끝나지 않으면 P01이 0.4mm 미만이어도 `UNMEASURED` → 전체 PASS | 서비스(`evaluate-dfm.ts` `minWallCheck`)처럼 P01로 확인된 FAIL은 FAIL로 남긴다 |
| P3 | 고객 업로드 실패도 `retryable: true` | GPU 결과만 `true`. 업로드는 seed가 없어 다시 해도 같다 |
| P3 | BUILD_VOLUME이 6방향 중 하나만 맞으면 PASS | 서비스(`build-orientation.ts`)처럼 원본 방향(x·y 바꿈 허용) PASS, 회전해야 맞으면 WARN, 아니면 FAIL. 생성 결과의 자동 축소도 원본 방향 기준으로 맞춘다. 고객 업로드는 격자 경로라도 줄이지 않는다(후속 리뷰: 180×150×30 열린 상자가 17% 줄던 문제). 어느 방향도 안 들어가는 업로드는 `OUT_OF_BUILD_VOLUME` |
| P4 | 길이 0인 축에서 `ZeroDivisionError`(워커가 일시 오류로 재시도) | 크기 0·비유한 입력은 `SOURCE_UNREADABLE`, 길이 0인 축의 `RESIZE`는 `OPERATION_FAILED`, 배율·크기도 유한한 값인지 확인 |
| P4 | 고리 구멍이 옆의 뿔·귀에 막혀도 성공 | 구멍 원기둥과 몸체의 겹친 부피가 구멍의 1%를 넘으면 막힌 것으로 본다. 먼저 같은 기준점에서 고리를 0.5mm씩 최대 1.5mm 올리고(띠 두께보다 적게 올려 몸체와 겹침 유지), 그래도 막히면 다음 기준점, 모두 막히면 `OPERATION_FAILED`. 올리지 않고 바로 다음 기준점으로 넘기면 용 사례에서 고리가 날개 끝으로 갔다(머리 위 5.4% 막힘 → 1mm 올리면 0.8%) |
| P4 | 문서와 실제가 다름(처리 순서, Sonar CI) | 아래 "계약과 다른 점" 표에 처리 순서를 넣고, Sonar는 분석하지 못한 사실만 적었다 |
| P5 | 측정하지 않는 MIN_FEATURE에 `autoFixed: true` | 항상 `false` |

## 미세 피처 미리 판정 (110 머지 뒤, 2026-11-02)

S15P31D110-110(미세 피처 측정 `feature-0.2.2`)이 develop에 머지되어 `dfm_preview.preview`가 `mesh_measurement.feature_analysis.inspect_feature_file`도 부른다. 판정은 NestJS(`min-feature-measurement.ts` `assessMinFeature` → `evaluate-dfm.ts` → `dfm-rules.ts` `checkMinFeature`)와 같게 `measurementStatus.minFeatureMm` 상태로 한다.

| 110 측정 결과 | 서비스 | 미리 판정 `MIN_FEATURE` |
| --- | --- | --- |
| `MEASURED`, `minFeatureMm` > 0 | `checkMinFeature`: 0.3mm 미만 WARN, 이상 PASS | 같음. `measured`에 값 |
| `MEASURED`인데 값이 없거나 0 이하 | `INVALID_MEASURED_VALUE`로 보류 | `UNMEASURED` |
| `NOT_RUN`·`FAILED`인데 값이 있음 | `STATE_VALUE_CONFLICT`로 보류 | `UNMEASURED` |
| `NOT_RUN`·`FAILED` | `MEASUREMENT_NOT_RUN`·`MEASUREMENT_FAILED`로 보류 | `UNMEASURED`, `note`에 상태와 `reasonCode` |
| `NONE_DETECTED`(부재 근거) | 승인 목록(`verifiedFeatureProfiles`)과 맞으면 PASS | `UNMEASURED`(`UNAPPROVED_ABSENCE_PROFILE`). 승인은 NestJS만 한다 |

- 현재 110은 전체 최소값을 확정하지 않아 `NOT_RUN`(관측 있음 `PARTIAL_FEATURE_SCOPE`, 관측 없음 `NO_SUPPORTED_FEATURE_OBSERVATION`, 2만 면 초과 `FEATURE_TRIANGLE_LIMIT_EXCEEDED`)이나 `FAILED`(`FEATURE_INVALID_MESH`)만 낸다. 그래서 지금은 결과가 항상 `UNMEASURED`이고, 110이 `MEASURED`를 내기 시작하면 코드 변경 없이 WARN/PASS가 나온다.
- 일부 관측 최소값(`minimumObservedFeatureMm`)으로는 판정하지 않는다. 0.25mm 핀이 관측돼도 서비스는 보류하므로 미리 판정이 WARN을 내면 둘이 어긋난다(회귀 시험 `test_a_thin_pin_seen_by_the_partial_measurement_is_not_warned`).
- CPU 단계는 미세 피처를 고치지 않으므로 `autoFixed`는 계속 `false`다. 결과의 `analyzers`에 `feature` 버전을 남긴다.
- 시험 3개 추가(모두 31개): MEASURED 경계(0.299 WARN, 0.3 PASS), 보류 5가지, 실제 측정으로 얇은 핀 보류.

**추가 시간**(로컬 Windows, Python 3.11, Open3D 0.19. 미세 피처 측정만 따로 잰 값과 그것을 포함한 미리 판정 1회)

| 메시 | 면 수 | 110 결과 | 미세 피처(초) | 미리 판정 1회(초) |
| --- | --- | --- | --- | --- |
| 로봇 | 137,700 | NOT_RUN `FEATURE_TRIANGLE_LIMIT_EXCEEDED` | 0.39 | 17.7 |
| 용 | 148,700 | 같음 | 0.39 | 18.0 |
| 합성 지느러미·살 | 117,176 | 같음 | 0.90 | 43.2 |
| 인형 | 287,252 | 같음 | 0.77 | 35.9 |
| 라디오 | 299,760 | 같음 | 0.84 | 59.9 |
| Thingi10K 511803 | 6,764 | NOT_RUN `PARTIAL_FEATURE_SCOPE` | 4.33 | 9.3 |
| Thingi10K 472147 | 15,444 | NOT_RUN `PARTIAL_FEATURE_SCOPE` | 4.46 | 7.1 |
| Thingi10K 91353·38111·237182 | 6,630~13,786 | FAILED `FEATURE_INVALID_MESH` | 0.06~0.11 | 0.3~0.8 |

- 생성 결과(보통 10만~30만 면)는 110의 면 수 상한(2만 면)에서 바로 끝나 읽기 시간만 더해진다(1초 미만, 미리 판정의 1~3%). 2만 면 이하의 정상 메시만 실제 관측을 해서 약 4.4초가 더해진다. 110 자체 제한은 30초다.
- 단계 한 번에 미리 판정을 최대 3회(결과, 재수리 뒤, 원본 비교) 하므로 늘어나는 시간도 최대 3배다.

## 검증

- 시험 28개(`unittest`): 계획 검증 5, 정밀 연산 7, 출력용 정리 6, DFM 판정 2, 단계 전체 8(재수리·업로드 편집 거절·길이 0 입력 포함). 작은 격자(64칸)로 빠르게 돈다. ruff check·format 통과.
- 실제 메시 확인 결과는 아래 표다. 측정 코드는 MR !122(국소 벽)·!123(공동 면 수 상한)을 합친 상태로 돌렸다. 두 MR 전의 develop 측정 코드에서는 곡면 메시의 국소 벽 측정과 2만 면 넘는 공동 검사가 끝나지 않아 MIN_WALL·ENCLOSED_CAVITY가 `UNMEASURED`로 나온다.

**생성 경로**(정규화한 메시를 baked.glb처럼 +Y 위 GLB로 저장 → `GENERATE` 40mm → 키링 고리 + 앞면 가운데 지름 3mm·깊이 2mm 구멍)

| 메시 | 결과 면 수 | 크기(mm, 고리 포함) | 메시 검사 | 최소 벽 | 공동 | 재수리 | 시간(초) | 최대 메모리 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 용 | 154,444 | 40.0 × 29.0 × 31.7 | PASS | PASS 0.689 | PASS | 함 | 103 | 3.3GB |
| 로봇 | 108,908 | 28.8 × 12.1 × 45.8 | PASS | PASS 0.684 | PASS | 함 | 69 | 1.4GB |
| 인형 | 253,296 | 29.0 × 10.5 × 44.9 | PASS | PASS 0.714 | PASS | 함 | 92 | 1.4GB |
| 라디오 | 283,888 | 22.8 × 15.4 × 43.9 | PASS | PASS 0.646 | PASS | 함 | 106 | 1.7GB |
| 합성 판+지느러미 | 271,864 | 39.8 × 40.0 × 20.7 | PASS | PASS 0.884 | PASS | 함 | 121 | 3.0GB |

- 5건 모두 DFM 전체 PASS다(미세 피처는 미측정). 곡면 구멍 때문에 모두 재수리를 거쳤다. 시간의 절반 이상이 DFM 판정(2회)이다.
- 최대 메모리는 같은 프로세스에서 순서대로 돌린 누적 최대값이다(Windows, Python 3.11). 운영 VM(Linux)에서 다시 잰다.

**고객 업로드 경로**(같은 메시를 STL 업로드로 보고 같은 고리 + 구멍)

| 메시 | 결과 | 이유 |
| --- | --- | --- |
| 용·인형 | `NOT_REPAIRABLE` | 원본은 국소 벽 측정이 되지만, 곡면 구멍 테두리가 칼날처럼 얇아져 측정이 끝나지 않는다 |
| 로봇 | `NOT_REPAIRABLE` | 구멍 때문에 0.4mm보다 얇은 벽이 생겼다(MIN_WALL FAIL) |
| 라디오 | `OPERATION_FAILED` | 앞면 가운데에서 구멍이 표면에 닿지 않는다 |
| 합성 | `NOT_REPAIRABLE` | 고리를 붙여 구멍 위치가 바뀌고, 그 위치에서 자기교차가 생긴다 |

- 고객 파일은 다시 만들지 않으므로 "위치나 크기를 바꿔 달라"는 실패로 돌려준다. 고리만 붙인 경우는 용·합성 메시 모두 메시 검사·국소 벽 측정을 통과했다.
- 시험 계획이 모든 메시에 앞면 가운데 구멍을 뚫는 거친 조건이라 실패가 많다. 실제 화면에서는 위치를 고를 수 있어야 한다(아래 남은 일).

- Sonar: 분석하지 못했다. 이 PC의 SonarQube CLI가 로그인되어 있지 않고, 이 저장소에는 MR용 Sonar CI가 없다(서버 분석은 머지 뒤 develop 정기 분석뿐).

## 계약(213)과 다른 점 — 리뷰에서 확정할 것

| 항목 | 이번 구현 | 이유 |
| --- | --- | --- |
| `dfmPreview.checks[].verdict`에 `UNMEASURED` 추가, 전체 판정 옆에 `unmeasured` 목록 | 측정하지 못한 규칙을 PASS로 추정하지 않는다. 전체 `verdict`는 측정한 규칙만으로 정한다 | 서비스도 미측정 규칙은 판정을 보류한다. 미세 피처(110)는 현재 전체 최소값을 확정하지 않아 항상 미측정이다 |
| `preview.glb`는 결과 형상의 회색 메시 | 텍스처는 GPU 단계의 `baked.glb`에 있다. 두께 보강·고리로 형상이 바뀌어 텍스처를 그대로 옮길 수 없다 | 화면은 "AI가 이해한 모습"은 `baked.glb`·`concept.png`, 출력물은 `preview.glb`로 보여 준다 |
| SHAPE_EDIT에 원본 배율 `mmPerUnit` 필요 | GPU 워커가 원본 크기를 정규화한 비율을 보고해야 한다(Alchemy3D: 원본 가장 긴 변 mm ÷ 정규화 길이) | 178에서 `complete` 보고 항목에 넣는다 |
| 자동 축소 | 생성 결과만 원본 방향에 맞춰 줄이고 `SCALED_TO_FIT` 경고를 붙인다. 고객 업로드는 치수를 바꾸지 않는다 | 고객 파일 치수를 줄이는 것은 서비스의 회전 출력 WARN보다 나쁘다 |
| 처리 순서(계약 5.2) | 2차 보강을 정밀 연산 **앞**(출력용 정리 안)에서 한다. 편집 뒤에는 생성 결과만 판정이 나쁠 때 격자 재수리를 하고, 고객 업로드는 보강하지 않는다 | 연산 뒤에 다시 격자로 만들면 구멍·고리의 정확한 치수(±0.1mm)가 흐려진다. 업로드는 고객 원본 형상을 바꾸지 않는다 |
| `maxDimensionMm` 기준 | 고리를 붙이기 전 본체의 가장 긴 변에 맞춘다. 고리를 붙이면 그만큼 커진다(로봇 40 → 45.8mm) | 결과 전체에 맞추면 고리 구멍과 벽까지 줄어든다(실측: 벽 0.68 → 0.60mm) |
| 편집 뒤 재수리 시 구멍·고리 치수 ±0.1mm 약속 | 재수리한 경우만 0.1mm 정도 달라질 수 있다는 `REMESHED` 경고를 붙인다 | 칼날 테두리를 없애려면 다시 만들 수밖에 없다 |
| 결과 dict 추가 필드 | `stageVersion`, `operations`(연산별 세부), `printable`(정리 보고서), `files[].path`(로컬 경로, 워커가 Object Storage 키로 바꿈) | 추적·디버깅용 |

## 남은 일

- **워커 연결(같은 이슈 후속 MR):** `model_jobs` 확정 후 BE160 방식(Pub/Sub Pull, DB 대조, 원자 점유, 하트비트, 1분 뒤 재시도, 총 3회)으로 `run_stage`를 감싼다. 측정은 별도 프로세스에서 돌려 시간·메모리를 강제로 제한한다.
- **분석 워커 VM 메모리(계약 C10):** 누적 최대 약 3.3GB를 관측했다(로컬 Windows, 위 표). 16GB VM에서 형상 분석과 동시에 돌릴 때의 상한을 인프라와 정한다.
- **측정 코드 의존:** MR !122·!123 머지 전에는 위 표의 MIN_WALL·ENCLOSED_CAVITY가 미측정으로 나온다. 머지 뒤 develop 기준으로 다시 확인한다.
- **고객 업로드의 구멍 위치:** 곡면 피규어에 바닥이 평평한 구멍은 대부분 거절된다. 화면에서 위치를 고르게 하거나, 고객 동의를 받아 업로드도 격자로 다시 만드는 선택지를 FE·기획과 정한다.
- **`WALL_BELOW_NUMERIC_RESOLUTION`:** 곡면 구멍 테두리에서 실제로 나왔다. !122 리뷰 P3 의견의 근거로 측정 담당에게 전달한다.
