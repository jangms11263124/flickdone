# 212 자연어 3D CPU 단계: 출력용 정리·정밀 편집·DFM 미리 판정

작성: AI(이종원) / 2026-10-31 / Jira S15P31D110-212 / 계약: [213 연동 계약](213-nl3d-contract.md) / 코드: [`AI/nl3d_cpu`](../../AI/nl3d_cpu/README.md)

## 이번 MR의 범위

| 포함 | 제외(후속) |
| --- | --- |
| 한 번 실행하는 CPU 단계 `run_stage`: 계획 재검증 → 출력용 정리 → 정밀 연산 → DFM 미리 판정 → 필요하면 한 번 더 수리 | Pub/Sub 소비·`model_jobs` 점유·재시도·Object Storage 업로드. `model_jobs` 테이블이 아직 없어 BE 확정 뒤 같은 이슈에서 연결한다 |
| 계약 7.1 결과 dict와 7.2 실패 코드 | FastAPI 해석 API(177), GPU 워커(178) |
| 명령줄 실행(`python -m nl3d_cpu`)과 시험 33개 | — |

외부 실험 묶음 22~25(SSAFY L40S, 16개 사례)에서 고른 처리를 저장소 코드로 옮겼다. 실험용 코드를 그대로 복사하지 않고 계약 이름·실패 코드·서비스 측정 코드에 맞춰 정리했다.

## 처리 순서

```text
입력 읽기   GPU_BAKED: baked.glb(glTF +Y 위 → +Z 위)  /  UPLOAD: 고객 STL·OBJ(MM·INCH)
계획 검증   계약 5.4. 저장된 계획도 다시 검사한다 → 어기면 PLAN_INVALID
크기       GENERATE: maxDimensionMm  /  SHAPE_EDIT: 원본 배율(mmPerUnit)  /  UPLOAD: 단위
           + 앞쪽의 비율 유지 RESIZE를 미리 반영(두께를 최종 크기에서 맞추려고)
출력용 정리 keep: 이미 닫힌 업로드는 그대로
           voxel: 생성 결과·열린 메시 → 격자로 닫기 → 밀폐 공동 메우기 → 얇은 곳 보강
                  → marching cubes → 서비스 국소 벽 검사와 같은 점·조건으로 두께 측정 → 얇은 곳 2차 보강(최대 3회, 가장 좋은 결과)
정밀 연산   RESIZE·HOLE·KEYRING_LOOP(manifold3d). 연산 전후 float32 좌표 정리
결과 파일   result.stl(바이너리, mm) · preview.glb
DFM 판정   AI/mesh_measurement 검사·벽 두께·공동·미세 피처 + 가격 정책 dfm_rules
재수리      생성 결과를 편집했고 판정이 나쁘면 격자 정리를 한 번 더 하고 다시 판정
           생성 결과의 벽이 여전히 WARN이면 같은 재수리를 하고, 벽이 두꺼워졌을 때만 그 결과를 쓴다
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

## 26번 GPU 연속 실행에서 찾아 고친 것 (2026-11-02)

L40S에서 생성·형태 편집 6건을 연달아 돌리고, 결과마다 이 단계를 Linux에서 실행했다. 6건 모두 성공했지만, 2건(로봇 + 고리, 용 날개)이 MIN_WALL **WARN**(0.590·0.596mm)이었다. 2차 보강이 끝난 결과였는데도 그랬다.

- **원인: 우리 측정과 서비스 측정이 달랐다.**
  - 2차 보강은 면마다 4점을 쟀고, 처음 부딪힌 면은 모두 벽으로 셌다.
  - 서비스 국소 벽 검사(`mesh_measurement` `local_wall`)는 면마다 7점(꼭짓점 바로 옆 3점 추가)을 재고, 마주 보는 벽(법선 내적 ≤ -0.5)만 인정한다.
  - 그래서 우리는 0.622·0.71mm로 재서 충분하다고 봤고, 서비스는 꼭짓점 근처에서 더 얇은 곳을 찾았다.
- **고침 1: 같은 방법으로 잰다.**
  - 탐침 위치(`LOCAL_PROBE_WEIGHTS`)와 마주 보는 벽 기준(`local_normal_dot_max`)을 `mesh_measurement`에서 그대로 가져온다. 측정 코드가 바뀌면 같이 따라간다.
  - P01은 서비스 표본 P01처럼 모든 탐침으로 계산한다. 최소값과 얇은 곳은 마주 보는 벽만으로 정한다.
  - 운영 격자(384칸)에서 합성 지느러미 2건을 비교했다.
    - 고치기 전에는 우리 값이 서비스보다 0.011~0.016mm 두꺼웠다.
    - 고친 뒤에는 0.705 = 0.705, 0.704 = 0.704로 같다. 걸린 시간은 비슷하다(2차 보강 13~16초).
- **고침 2: 마지막 판정이 벽 WARN이면 한 번 더 보강한다.**
  - 정리 뒤의 정확한 크기 맞춤(로봇 50.3 → 50mm)은 벽을 조금 줄이고, 고리는 새 벽을 만든다.
  - 그래서 생성 결과(GPU_BAKED)의 최종 판정이 벽만 WARN이면, 편집 뒤 재수리와 같은 격자 정리를 한 번 더 한다.
  - 재수리 결과가 망가지지 않고, 전체 판정이 나빠지지 않고, 벽이 두꺼워졌을 때만 쓴다. 아니면 처음 결과로 되돌린다(`printable.repair_pass.kept: false`).
  - 고객 업로드는 그대로 둔다.
- **왜 고쳐야 하나:** WARN은 주문을 막지 않는다. 하지만 고객이 확인해야 주문할 수 있고, 그 확인이 재제작 귀책 근거(`orders.acknowledgedWarnRules`)로 남는다. 우리가 "두껍게 만들었어요"라고 한 결과에 고객 책임 경고가 붙으면 안 된다.
- **판정이 실행마다 다른 이유:** 같은 파일이면 판정은 늘 같다. 서비스 측정은 표본 시드가 0으로 고정돼 있고, 이 단계에는 무작위 요소가 없다. 다만 GPU 결과가 같은 시드에서도 조금씩 달라(로봇 1차 198,482면, 2차 198,706면), 기준선 근처의 벽은 실행마다 PASS(0.687)와 WARN(0.59)을 오갔다. 고침 1·2로 그 여유를 확보한다.
- **버전:** 같은 입력과 계획이라도 결과 파일과 판정이 이전과 달라질 수 있어 `stageVersion`을 `nl3d-cpu-0.2.0`으로 올렸다. 벽 보강이 쓴 탐침·기준의 출처로 `printable.wall_probe_version`(`mesh_measurement` `WALL_VERSION`, 지금 `wall-0.4.2`)을 남긴다. 218에서 벽 모듈이 바뀌면 이 값으로 원인을 가른다.
- **서버 확인(26번 3차, `401b58b`):** 같은 6건을 이 코드로 처음부터 다시 돌렸다. 6건 모두 성공했고 DFM도 모두 PASS다.
  - 2차에서 WARN이던 두 건이 PASS가 됐다: 로봇 + 고리 0.590 → 0.702mm, 용 날개 0.596 → 0.743mm.
  - 우리 마지막 벽 보강의 최소 벽과 서비스 MIN_WALL의 차이는 0.000~0.004mm다. 2차에서는 0.032·0.114mm였다.
  - 로봇 + 고리는 4번째 보강까지 갔다(0.001 → 0.197 → 0.292 → 0.706mm). 예전 측정은 3번째(0.622mm)에서 얇은 곳이 없다고 보고 멈췄다.
  - 벽 WARN 재수리(고침 2)는 6건 모두 돌지 않았다. 보강만으로 기준을 넘었기 때문이다. 실제 메시에서 재수리를 쓰는 경우는 아직 보지 못했고, 합성 시험으로만 확인했다.
  - GPU 결과는 2차와 다른 메시다(같은 시드). 2차의 두 메시 자체를 다시 재는 셀(`wall_recheck`)도 묶음에 남겨 두었다.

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
| `NONE_DETECTED`, 부재 근거 미비(검사 미완료·범위 밖·관측 있음) | `ABSENCE_EVIDENCE_INCOMPLETE`로 보류 | `UNMEASURED`(`ABSENCE_EVIDENCE_INCOMPLETE`) |
| `NONE_DETECTED`, 부재 근거 갖춤 | 승인 목록(`verifiedFeatureProfiles`)과 맞으면 PASS | `UNMEASURED`(`UNAPPROVED_ABSENCE_PROFILE`). 승인은 NestJS만 한다 |

- 현재 110은 전체 최소값을 확정하지 않아 `NOT_RUN`(관측 있음 `PARTIAL_FEATURE_SCOPE`, 관측 없음 `NO_SUPPORTED_FEATURE_OBSERVATION`, 2만 면 초과 `FEATURE_TRIANGLE_LIMIT_EXCEEDED`)이나 `FAILED`(`FEATURE_INVALID_MESH`)만 낸다. 그래서 지금은 결과가 항상 `UNMEASURED`이고, 110이 `MEASURED`를 내기 시작하면 코드 변경 없이 WARN/PASS가 나온다.
- 일부 관측 최소값(`minimumObservedFeatureMm`)으로는 판정하지 않는다. 0.25mm 핀이 관측돼도 서비스는 보류하므로 미리 판정이 WARN을 내면 둘이 어긋난다(회귀 시험 `test_a_thin_pin_seen_by_the_partial_measurement_is_not_warned`).
- CPU 단계는 미세 피처를 고치지 않으므로 `autoFixed`는 계속 `false`다. 결과의 `analyzers`에 `feature` 버전을 남긴다.
- 시험 3개 추가(모두 33개, !135의 벽 측정 시험 포함): MEASURED 경계(0.299 WARN, 0.3 PASS), 보류 6가지, 실제 측정으로 얇은 핀 보류.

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

- 시험 33개(`unittest`): 계획 검증 5, 정밀 연산 7, 출력용 정리 7(서비스 벽 측정과 일치 포함), DFM 판정 5(미세 피처 3 포함), 단계 전체 9(재수리·벽 WARN 재수리·업로드 편집 거절·길이 0 입력 포함). 작은 격자(64칸)로 빠르게 돈다. ruff check·format 통과.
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
| 결과 dict 추가 필드 | `stageVersion`, `operations`(연산별 세부), `printable`(정리 보고서, 벽 보강에 쓴 측정 버전 `wall_probe_version` 포함), `files[].path`(로컬 경로, 워커가 Object Storage 키로 바꿈) | 추적·디버깅용 |

## 남은 일

- **워커 연결:** 2차에서 구현했다(아래). 실제 카카오 구독·분석 VM 배포·GPU 결과와의 전체 연결은 176·179 및 C7·C10에서 검증한다.
- **분석 워커 VM 메모리(계약 C10):** 누적 최대 약 3.3GB를 관측했다(로컬 Windows, 위 표). 16GB VM에서 형상 분석과 동시에 돌릴 때의 상한을 인프라와 정한다.
- **측정 코드 의존:** MR !122·!123 머지 전에는 위 표의 MIN_WALL·ENCLOSED_CAVITY가 미측정으로 나온다. 머지 뒤 develop 기준으로 다시 확인한다.
- **고객 업로드의 구멍 위치:** 곡면 피규어에 바닥이 평평한 구멍은 대부분 거절된다. 화면에서 위치를 고르게 하거나, 고객 동의를 받아 업로드도 격자로 다시 만드는 선택지를 FE·기획과 정한다.
- **`WALL_BELOW_NUMERIC_RESOLUTION`:** 곡면 구멍 테두리에서 실제로 나왔다. !122 리뷰 P3 의견의 근거로 측정 담당에게 전달한다.

## 워커 연결(2차, 2026-11-04)

구조와 실행법은 [워커 README](../../backend/worker/README.md#자연어-3d-cpu-워커-212-2차)를 따른다. 새 FastAPI·GPU API를 추가하지 않는다.

| 구성 | 구현 |
| --- | --- |
| Nest 발행기 | `ModelJobCpuPublisher`: 기존 outbox 발행 로직을 재사용하되 CPU 이벤트·토픽·model_jobs 상태를 별도로 선택. 1초/10건/발행 점유 30초, 실패 5·30·60초 |
| Python 연결 | `backend/worker/nl3d_worker`: DB 원자 점유 → 입력 선택 → 하위 프로세스 → S3 → 짧은 결과 트랜잭션 → ACK |
| 점유·하트비트 | 90초/별도 스레드 20초. `started_at` 최초 값 유지. 만료·취소·다른 attempt는 저장 금지 |
| 실행 제한 | 최대 600초와 작업 마감 중 이른 시각, 잠정 RSS 5GiB. 이전 관측 3.3~3.8GB에 여유. VM 하드 제한은 C10 후속 |
| 재시도 | 총 3회. 일시 오류는 작업 재대기+outbox 1분 뒤 발행을 하나의 SQL 문장으로 저장. 이전 메시지가 즉시 다시 점유하지 못하도록 DB의 재예약 표시 확인 |
| 완료 신호 | 상태 변경과 같은 트랜잭션의 `pg_notify('model_job_events', publicId)`. 기존 Nest LISTEN/SSE 사용(C3 해결) |
| 진행 단계 | 콜백이 없으므로 점유 시 `MAKING_PRINTABLE`, 업로드 전 `UPLOADING_RESULT`만 기록 |
| 정책 | DB 활성 스냅샷의 `settings.DFM`·기본 장비. 활성 정책이 없을 때만 문서화된 CPU 기본값. 미리 판정이며 최종 견적 DFM은 NestJS 권한 |
| 계약 실패 | `StageFailure`는 즉시 FAILED. PLAN_INVALID의 fields·OPERATION_FAILED의 operationIndex 보존. SHAPE_EDIT 배율 부재는 SOURCE_UNREADABLE·retryable=false |
| 산출물 | 시도별 STL/GLB 키·크기·SHA-256·MIME 저장. 로컬 path 제거. 고아 객체는 175 정리 정책 후속까지 보관 |

기하 알고리즘은 유지했다. 보관된 177 패치 중 CPU 계획 검증 부분만 복원해 비문자열 face·명시적 null 숫자·NaN/Infinity를 거절하고 FACES를 분리했다.

**검증 경계:** 로컬 일회용 PostgreSQL과 실제 Python 자식 프로세스·기하 함수·고객 API로 성공/실패를 확인한다. S3는 서명 검증 없는 로컬 시험 대역, Pub/Sub는 시험 대역이다. 실제 기업 Qwen·SSAFY GPU·카카오 Pub/Sub·운영 VM을 호출하지 않는다. 상세 명령·수치는 저장소 밖 `codex_기획/212_2차_결과보고.md`에 기록한다.
