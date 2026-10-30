# 108 벽 두께 판정값 0.001mm 분해능 정리 (MR !97 P2 대응)

작성: AI(이상민) / 2026-10-30 / 관련: S15P31D110-108 · MR !97 P2(이종원, 10/30 15:02) · wall-0.4.1

## 문제

0.4mm 판을 회전하면 측정값이 0.3999999999999989mm가 되어 WARN 대신 FAIL, 0.6mm 판은 PASS 대신 WARN이 되었다.
측정이 틀린 것이 아니라 부동소수점 오차가 0.1mm 단위 기준선을 넘나든 것이다.

재현(축 정렬·회전·회전+100mm 이동·binary STL 저장·inch 변환) 결과 오차는 약 1e-15mm(float64 변환)에서
약 4e-7mm(float32 STL 좌표)까지였고 방향은 일정하지 않았다.

## 정책

판정에 쓰는 두께 값을 **0.001mm(1µm) 단위로 반올림(0.0005는 올림)** 해서 내보낸다. 원래 값은 감사용으로 함께 남긴다.

| 값 | 판정용(반올림) | 원래 값 |
| --- | --- | --- |
| P01 | `wallThicknessP01Mm` | `wallThicknessMeasurement.unroundedValueMm` |
| 인정 국소 최솟값 | `localWallInspection.minimumObservedMm` → BE `wall_local_min_mm` | `unroundedMinimumObservedMm` |
| 필터 전 국소 최솟값 | `rawMinimumObservedMm` | `unroundedRawMinimumObservedMm` |
| 제외 관측 | `excludedObservation.minimumMm` | `excludedObservation.unroundedMinimumMm` |

- BE 계약(`wall_local_fields`)에는 반올림 값만 들어가고 `unrounded*`·`reportResolutionMm`는 들어가지 않는다. BE 판정 코드는 바꿀 필요가 없다.
- 양수가 0으로 반올림되면 0.001mm로 보고한다(어차피 FAIL).
- 분해능은 `WallSettings.report_resolution_mm = 0.001`로 고정하고 settingsHash에 포함한다. 분석기 버전 `wall-0.4.1`.

## 왜 0.001mm인가

1. **기존 설정과 같다.** 계산 오차 한계가 `max_numeric_error_mm = 0.001`을 넘는 파일은 이미 `NUMERIC_RANGE_UNSUPPORTED`로 측정하지 않는다.
2. **빌드 크기 안에서는 오차 한계가 반 단위(0.0005mm)보다 작다.** AI 오차 한계는 16·float32 eps·최대 변 길이다.
   최대 변 20mm → 0.00004mm, 100mm → 0.0002mm, 210mm(SLA 빌드 최대) → 0.0004mm. 더 큰 물체는 빌드 크기 초과로 이미 FAIL이다.
3. **제조 의미보다 충분히 세밀하다.** 층 두께 0.05~0.1mm, 기준값(0.3·0.4·0.6·0.8·1.0mm)은 모두 0.1mm 단위다.

임의 반올림이나 epsilon 가산이 아니다. 분해능보다 큰 미달은 그대로 남는다(0.398·0.399mm → FAIL 유지, 0.3994 → 0.399).
0.0001mm는 100~210mm 물체에서 오차 한계(0.0002~0.0004mm)보다 작아 같은 문제가 남고, 0.01mm는 실제 5µm 미달까지 흡수해 필요 이상으로 거칠다.

## 검증

- 새 회귀 시험 `tests/test_wall_report_resolution.py` 9개: 0.4·0.6mm 판의 축 정렬·회전·회전+이동·binary STL(float32)·회전+이동 STL·inch 6가지에서
  P01·국소값이 설계값과 같고 판정이 WARN·PASS, 0.398·0.399mm는 6가지 모두 FAIL. BE 계약에 감사용 필드가 섞이지 않음.
  반올림을 끈 코드에서는 이 시험이 실패함을 확인했다(역검증).
- 전체 회귀 220/220(Linux, Python 3.12), ruff check·format 통과.
- 공식 100개 재평가([CSV](108-report-resolution-official-20261030.csv)): 상태·사유·판정·검토 여부 9개 열 모두 기존 wall-0.4.0 결과와 같음.
  숫자 변화는 최대 0.000494mm(반올림 폭).

## 남은 것

- 110 미세 피처(0.3mm 기준)도 같은 규칙을 적용한다(110 브랜치에서 별도 반영).
- 분해능을 넘는 오차 사례가 나오면 BE와 기준 근처 검토 구간을 추가로 정한다(BE 1차 회신 "오차 자료가 생기면 그때 정한다"와 같은 방침).
- BE에는 "AI 두께 값은 0.001mm 분해능" 한 줄만 공유하면 된다. BE 코드 변경은 없다.
