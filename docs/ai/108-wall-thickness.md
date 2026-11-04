# 108번 벽 두께 측정·오차 검증

> 현재 AI 로컬 버전은 `wall-0.4.2` / `mesh-wall-inspection-v2`다([211 스치는 광선 수정](211-local-wall-grazing-rays.md)). 판정용 두께 값은 0.001mm 분해능으로 보고한다([P2 대응](108-report-resolution-20261030.md)). −0.5·면당 7점을 유지하고 배치 계산·BVH 재사용, 잠정 기본 100만 면·30초를 적용했다. [10월 30일 BE 회신 반영](108-BE-reply-20261030.md)과 [대용량 검증 요약](108-large-wall-validation-20261030.md)을 우선 참고한다. 아래 0.1/0.2/0.3·이전 성적은 당시 기록이다. 운영 상한·통합 버전·BE/112 연결·MR P1 해결은 아직 미완료다.

## BE 회신 후 추가 검증 안내 — 2026-10-29

이전 국소 19개 합성 시험·공식 P01 기록은 당시 근거로 보존한다. [추가 공식 100개 결과와 계약 검토](108-BE-local-wall-review.md)에서 PASS 반구의 신규 FAIL과 세분화 의존성을 확인했다. P01 유지·v2 별도 저장 방향에는 동의했지만, 현재 PROBED 전체를 곧바로 FAIL/WARN 근거로 인정하는 범위는 재협의 중이다. BE·운영 워커·DB·공유 명세는 변경하지 않았으며 MR !97 P1도 미해결이다.

최신 AI 보완은 문서 마지막의 **MR !97 P1 — AI 구현 범위** 절과 [국소 관측·검증 근거](108-local-wall-validation.json)다. [이전 재개 근거](108-wall-current-validation.json)와 아래 최초·이전 재개 결과는 당시 기록으로 보존한다.

Jira: S15P31D110-108. 관련: F2-03. 최초 구현 기준 develop: `e11ac75f2967a0a88de674e81cbe68b4bb98eadf`(107번 병합). 재개 시 `a42d75d33aaec0267890dc01c3e6ab59e465a2f7`까지 fast-forward로 반영했다. 분석기 `wall-0.1.0`, 로컬 응답 `mesh-wall-inspection-v1`. **제조 정확도 승인·전체 DFM 완료·실제 워커 연결 완료를 뜻하지 않는다.**

## 무엇을 구현했나

STL·OBJ를 명시적 MM/INCH 단위로 읽고, 107번의 원본 진단·제한 수리·선택한 측정 대상을 재사용한 뒤 벽 두께를 측정한다. 104·107의 기존 진입점과 코드는 변경하지 않고 별도 선택형 진입점을 추가했다. 설치 의존성도 추가하지 않았다.

```text
안전한 파일 읽기·mm 정규화
  → 107 원본 진단·필요 시 수리·수리본 재검사
  → 닫힌 단일 셸·일관된 방향·교차 없음 확인
  → 전체 표면적에 비례한 4,096개 표본
  → 표면 안쪽 법선 방향의 첫 교차 면 검색
  → 원본 float64 좌표로 교차 거리 재계산
  → 표본 거리 분포의 하위 1%를 wallThicknessP01Mm으로 반환
```

Python은 재질별 PASS/WARN/FAIL이나 가격을 결정하지 않는다. 그 판정은 NestJS의 기존 DFM 함수가 담당한다. 이번 결과도 항상 `quoteReady=false`이며 미세 피처·공동·DFM·워커는 미완료로 남긴다.

## 요구사항과 선택 근거

- 정의서 v1.1 6.3은 전역 0.4mm 미만 FAIL·재질별 기준 미만 WARN과 검출 방법의 팀 선정·근거 문서화를 요구한다. 정책 기준을 Python에 운영 로직으로 복사하지 않는다.
- 팀 API 12.1은 `wallThicknessP01Mm`을 두께 분포의 하위 1%로 정의하며 실제 최솟값과 구분한다. 이번 구현은 **면적에 비례한 표본의 안쪽 법선 방향 거리 분포**를 사용한다. 표본 수·방향 정의·수치 조건은 팀의 최종 채택이 필요한 구현 프로파일이다.
- [trimesh 5.2 thickness](https://trimesh.org/trimesh.proximity.html)는 ray와 max_sphere 방법을 제공한다. 현재 가상환경의 두 호출은 선택 의존성 누락으로 실행되지 않았다. 이는 라이브러리 자체의 부적합이나 성능 열세를 입증한 비교가 아니다.
- [Open3D 0.19 RaycastingScene](https://www.open3d.org/docs/0.19.0/python_api/open3d.t.geometry.RaycastingScene.html)은 첫 교차·면 ID와 occupancy 질의를 제공한다. 기존 107번에 설치된 버전을 재사용해 광선 기반 후보 검색을 구현했다. 두께를 자동으로 완성해 주는 API가 아니라, 검색 결과에 자체 측정 정의와 검증을 적용한 것이다.
- 이 광선 검색은 **107번 자기교차 검사 알고리즘을 교체하지 않는다.** 기존 20,000면 상한과 미검사 보류를 유지한다. 상한·오버행·수리 보호 기준의 미확정 상태도 바꾸지 않는다.

## 표본과 하위 1%의 뜻

1. 각 삼각형 면적의 누적합을 만든다.
2. 전체 면적을 같은 크기의 4,096개 구간으로 나누고 각 구간 중심이 속한 삼각형을 고른다. 작은 삼각형마다 동일한 수의 표본을 주지 않는다.
3. 고정 seed의 barycentric 난수로 그 삼각형 안의 위치를 고른다. 같은 입력·설정·환경에서 재현 가능한 표본을 사용한다.
4. 모든 표본이 유효해야 결과를 만든다. 실패 표본만 버리고 남은 두께로 분위수를 계산하지 않는다.
5. NumPy `quantile(q=0.01, method='linear')`를 계산한다.

예를 들어 200개 표본 중 하나가 0.1mm이고 나머지 199개가 1mm이면 표본 최솟값은 0.1mm지만 하위 1% 값은 1mm다. `sampleMinMm`도 실제 모델 전체의 최솟값은 아니다.

이를 실제 연결된 합성 형상으로도 확인했다. 두꺼운 부분이 1mm이고 일부 구간만 0.3mm인 계단형 판에서, 얇은 구간이 넓으면 P01도 0.3mm다. 얇은 구간의 폭이 0.01mm로 작아지면 표본 최솟값은 0.3mm지만 P01은 1mm가 된다. seed 3개에서 각각 확인했다. 따라서 P01에 기존 BE 기준을 적용한 시험 통과를 전역 최저 두께 안전성 검증으로 해석하면 안 된다. 전역 0.4mm 기준과 P01 계약 사이의 안전성 해석은 팀 합의가 필요하다.

매우 작은 면적의 얇은 부분을 놓칠 수 있고, 표본 수·seed·삼각분할에 따라 곡면이나 복잡한 형상의 값이 변할 수 있다. 고정 seed는 정확도 보장이 아니다. 복잡한 굴곡에서 법선 방향의 거리는 최대 내접구 기반 두께와 다를 수 있다. 경계값 주변이나 지원 범위 밖 형상에 대한 제조 승인을 이 방법만으로 확정하지 않는다.

## 수치 오차와 경계값 보호

Open3D 광선 입력은 Float32다. 큰 절대 좌표가 작은 두께를 잃지 않도록 모델을 중심 이동·크기 정규화한 좌표로 검색한다. 입력 원본을 변경하거나 제조 치수를 보정하는 것은 아니다.

- 광선 원점은 표면 안쪽으로 작은 수치 간격만 이동한다. occupancy로 실제 내부에 있는지 확인한다.
- 교차 면 ID를 찾은 뒤 **원본 float64 삼각형·표본·방향**으로 거리를 다시 계산한다. 0.4mm 등 정책값에 맞춰 반올림·올림하지 않는다.
- 삼각형 경계 가까이에서 Float32가 이웃 면을 선택하면 그 면의 꼭짓점 인접 면을 원본 좌표로 다시 검사한다. barycentric 허용 범위를 느슨하게 바꿔 통과시키지 않는다.
- 검색 거리와 재계산 거리의 차이, 교차 방향, 면 내부 포함, 유효 거리, Float32에서 면이 붕괴하는지 등을 확인한다.
- `numericResolutionEstimateMm=16 × float32 epsilon × 최대 bbox 길이`는 **수치 해상도 추정·실행 보호값**이다. 총 측정 오차 상한이나 통계적 신뢰구간으로 증명한 값이 아니며 표본·방법 오차를 포함하지 않는다. 기본 허용 추정값 0.001mm도 제조 허용 오차가 아닌 잠정 구현값이다.
- 값이 임계값에 가깝다고 임의 보정하지 않는다. 실제 제조 운영에서 경계 근접 측정의 보류·재측정 기준은 검증 오차와 정책을 소비하는 112·BE와 합의해야 한다. 이번에는 전체 자동 견적을 허용하지 않는다.

## 지원·보류 범위와 결과

현재는 107 진단이 완료된 닫힌 단일 셸, 일관된 면 방향, 검사로 확인된 자기교차 없음이 필요하다. 수리 성공 시 선택된 수리본을 측정하고 원본 진단은 별도 보존한다.

| 결과                | 반환                                                                                    |
| ------------------- | --------------------------------------------------------------------------------------- |
| 측정 완료           | `status=MESH_WALL_MEASURED`, `wallMeasurementComplete=true`, 양수 `wallThicknessP01Mm`  |
| 미검사·미지원       | `status=MESH_WALL_INCOMPLETE`, 값 null, `wallThicknessMeasurement.state=NOT_RUN`과 사유 |
| 광선·수치 검증 실패 | `status=MESH_WALL_INCOMPLETE`, 값 null, `state=FAILED`와 오류 코드                      |
| 모든 결과           | `quoteReady=false`; `inspectionStatus`에 기존 메시 검사 상태 보존                       |

대표 보류/실패: `DIAGNOSTICS_INCOMPLETE`, `REPAIR_FAILED`, `MULTIPLE_SHELLS_UNSUPPORTED`, `NUMERIC_RANGE_UNSUPPORTED`, `RAY_ORIGINS_NOT_INSIDE`, `INCOMPLETE_RAY_COVERAGE`, `RAY_REFINEMENT_MISMATCH`, `WALL_BELOW_NUMERIC_RESOLUTION`, `WALL_RAYCAST_FAILED`. 측정 실패를 숫자 0이나 PASS로 바꾸지 않는다. 공개 오류에는 라이브러리 예외 원문을 그대로 넣지 않는다.

`wallThicknessMeasurement`는 방법·설정·표본 수·분위수·표본 최솟값·수치 해상도 추정 등을 담는 **로컬 결과 필드**다. 현재 BE의 `measurementStatus` JSON v1은 minFeatureMm 전용이므로 이 객체를 그 JSON에 임의 추가하지 않는다. 실제 워커용 변환·필수값·파생 파일·최종 저장은 112에서 연결한다. BE160 골격에 이 모듈이 자동 연결됐다는 뜻이 아니다.

## 실행

Python 3.12와 기존 `requirements-dev.txt` 환경을 사용한다. 저장소 루트 PowerShell:

```powershell
cd AI/mesh_measurement
.venv/Scripts/python.exe -m mesh_measurement.wall_cli C:/models/part.stl --unit MM
.venv/Scripts/python.exe -m mesh_measurement.wall_cli C:/models/part.obj --unit INCH --output C:/models/part-mm.obj
.venv/Scripts/python.exe -m unittest discover -s tests -q
.venv/Scripts/ruff.exe check mesh_measurement tests tools
```

Python API는 `mesh_measurement.wall_analysis.inspect_wall_geometry`·`inspect_wall_file`이다. 기존 `inspect_geometry`·`inspect_file`의 반환을 조용히 변경하지 않았다. 메모리 API는 파생 파일을 만들지 않는다. 파일 API는 INCH·수리 성공 시 새 mm OBJ 경로가 필요하며 기존 107번의 경로 사전 검사·실패 정리·덮어쓰기 방지를 유지한다.

CLI 종료 0은 결과 반환 성공이며 모든 측정 성공이나 DFM PASS가 아니다. 결과의 wall 상태를 확인해야 한다. 입력·출력 오류는 JSON과 종료 2다. 광선 미완료는 null·상태·사유가 있는 정상적인 결과 패킷으로 반환한다.

## 검증 결과를 읽는 방법

[최초 108 검증 기록](108-wall-validation.json)은 최초 실행 결과를 보존하고, [재개 후 검증 기록](108-wall-resume-validation.json)에 현재 결과와 코드 해시를 별도로 남긴다. 기존 104·107의 과거 보고서는 덮어쓰지 않는다.

- 전체 Python 시험 109개: 기존 89개와 신규 20개. 알려진 평판·다각형 튜브·곡면 측면의 얇은 원판·연결된 계단형 판, mm/inch·회전·큰 위치 이동, 표본 면적 비례·재현성, 수리본·입력 보존, 미완료·실패·CLI·평가기 중단 처리를 확인한다.
- 합성 45건: 0.4/0.6/0.8/1.0mm 각각 직전·일치·직후를 seed 3개로 측정한 36건, 표본 수 변경 3건, 연결된 계단형 판 6건이다. 임시 계산 오차 기준 1e-9mm를 확인한다. 단순 합성 형상의 수치 시험이며 일반 제조 허용 오차가 아니다.
- 실제 NestJS `checkMinWall`에 합성 측정값을 전달한 135건을 대조한다. HTTP·DB·워커·전체 DFM의 통합 시험으로 보고하지 않는다.
- 공식 STL 100개 중 96개 측정·4개 여러 셸 보류. 설계 두께 참고값이 있는 53개 중 37개는 임시 절대 오차 기준 0.001mm 안에서 일치하고, 12개는 명목 치수와 차이가 남으며 4개는 미지원으로 비교 불가다. 나머지 47개의 수치 정확도가 검증됐다는 뜻은 아니다.
- 차이가 남는 12개는 cap/knob·tube의 다각형 곡면이다. 예를 들어 64각형 동심 단면의 평행 면 간 두께는 반지름 차이의 `cos(π/64)`배다. 알려진 합성 튜브에서 이 값과 일치하고, 명목 1mm와는 약 0.001205mm 차이가 남음을 별도 시험했다. 공식 파일의 명목 설계값이 메시 P01 정답과 같다고 단정하거나 허용 오차를 늘려 통과시키지 않는다.
- 위 공식 12개에는 광선 측정과 별개로 실제 메시의 반대 방향 평행 측면 사이 거리를 구하는 조건부 평가 도구를 추가했다. 12개 모두 0.00001mm 비교 기준 안에서 일치했고 최대 차이는 약 0.000000793mm였다. 이 도구는 축 방향이 정해진 튜브·캡의 일정한 측면 간격을 확인하는 보조 시험이다. 일반 형상의 P01 정답이나 독립적인 제조 정답이 아니며, 원래 설계 참고값 비교 37개 일치·12개 차이·4개 미지원은 그대로 보존한다.
- 공식 `design_min_wall_mm`은 설계 참고값이며 독립된 표면 P01 정답이 아니다. 비교 불일치 16건(12개 차이+4개 미측정)을 그대로 기록하고 평가기는 종료 1로 알린다. 이를 제조 정확도 69.8%나 전체 DFM 성공률로 부르지 않는다.
- 공식 ZIP과 메타데이터 해시를 고정한다. CSV·파일명·형상 ID·재질·DFM 라벨은 런타임 두께 측정에 쓰지 않는다. 별도 holdout과 제조 검증은 없다.

재현은 새 결과 경로로 실행한다.

```powershell
$env:PYTHONPATH = (Resolve-Path AI/mesh_measurement).Path
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/evaluate_wall.py --archive "$env:USERPROFILE/Downloads/orinu_ssafy_dummy_data_v1.zip" --output tmp/108-new-wall-report.json
```

아카이브 오류·중단은 예정/실행/미실행·INCOMPLETE를 기록하며 전체 참고값 일치율을 null로 남긴다. 지원하지 않는 여러 셸을 부재 확인이나 무한 두께로 바꾸지 않는다.

## 남은 합의·연동·분석 제한

1. 면적 기반 표본·안쪽 법선 거리·표본 수·실패 조건·수치 보호 설정의 팀 채택과 실제 제조 형상 검증.
2. 경계 근접 수치의 보류·재측정 기준, 곡면의 명목 설계 두께와 메시 측정값의 해석 확인.
3. 110 미세 피처·111 공동과 조합한 112 워커 어댑터, 출력·미리보기·공통 DB·실제 클라우드 시험. 이 결과를 완전한 워커 결과로 위장하지 않는다.
4. Sonar MCP는 최초 구현 당시와 이번 재개 시 각각 초기 연결·한 번의 재시도에서 서버 `/api/features/list`의 HTTP 502로 초기화 실패했다. 재개 시 준비한 Python 36개 파일 분석도 실행되지 않았다. **108 변경 파일 분석·서버 전체 Quality Gate는 미확인**이다. 기존 107의 지적 0건을 새 코드 분석으로 인용하지 않는다. 로컬 Ruff·시험·compileall·의존성 검증 결과와 구분한다.

## 2026-10-29 재개: 최신 develop·Linux·실제 BE 자식 경계

108 브랜치를 `7ddebf55ce9b14d40640608109e50f3e5f363730`까지 fast-forward로 갱신했다. 병합된 107 로컬 브랜치를 삭제하고, 보관한 108 stash의 파일 17개가 복원 시점에 원본 stash와 바이트 단위로 일치함을 확인했다. stash 자체도 보존했다. 170 커밋 `232107a`는 별도 브랜치에 있으며 이번 108에 합치지 않았다. 따라서 현재 브랜치의 진단은 107 기본 20,000면 보호 한도를 유지한다. 170 병합 후에는 공간 분할 진단과 조합한 시험을 다시 해야 한다.

복원한 `wall_rays.py`는 scene 구성·occupancy·cast에 `nthreads=1`을 명시한다. 이 복원본의 SHA-256은 과거 10월 27일 보고서와 다르므로 과거 보고서를 현재 소스의 검증 결과로 재사용하지 않는다. 이번 재개에서는 두께 계산 알고리즘·수치 기준·정책을 추가 변경하지 않고 현재 소스로 평가를 다시 실행했다.

`tools/wall_worker_probe.py`와 `tests/test_wall_worker.py`를 추가했다. 프로브는 BE160의 실제 `run_analyzer → analysis_worker.child → inspect_wall_file` 경로로 실행하는 **시험 전용** 코드다. 운영 WORKER_ANALYZER에 설정하지 않는다. 네트워크·DB·큐·최종 어댑터는 연결하지 않았다.

| 새 실제 자식 시험          | 확인한 내용                                            |
| -------------------------- | ------------------------------------------------------ |
| MM 정상 파일               | 0.5mm 측정값과 입력 해시가 자식 경계를 지나 유지됨     |
| 같은 물리 치수의 INCH 파일 | 결과 0.5mm, 실제 mm OBJ 생성·해시 일치, 입력 원본 보존 |
| 진단 면 수 상한 초과       | 두께 null·NOT_RUN·DIAGNOSTICS_INCOMPLETE 유지          |
| 수치 해상도 범위 초과      | 두께 null·FAILED·NUMERIC_RANGE_UNSUPPORTED 유지        |

네 경우 모두 quoteReady=false이고, 실제 BE 완전 결과 검증에서 INCOMPLETE_MEASUREMENTS로 거절됨을 확인했다. 부분 측정이 실제 자식 경계를 통과하는 것과 완전한 작업 SUCCEEDED 저장은 구분한다. 자식에는 시험용 외부 기한 60초를 적용했으며, 운영 기한을 변경하거나 제조 처리시간 목표를 정한 것은 아니다.

| 이번 검증                       | 결과                                                              |
| ------------------------------- | ----------------------------------------------------------------- |
| Windows 전체 시험               | 113/113                                                           |
| Linux 전체 시험                 | 113/113, CPU 2개·RAM 3GiB·스왑 금지·네트워크 차단                 |
| 합성 45건                       | 45/45, 이전 사례별 결과와 동일                                    |
| 공식 100개                      | 실행 100·측정 96·여러 셸 보류 4, 이전 사례별 결과와 동일          |
| 설계 참고값 53개                | 일치 37·명목 치수 차이 12·여러 셸 비교 불가 4, 불일치와 보류 유지 |
| 기존 BE MIN_WALL 함수 직접 대조 | 135/135, HTTP·DB·전체 DFM 시험과 구분                             |
| Ruff·포맷·compileall·pip check  | 통과                                                              |

Linux 시험 이미지는 이전 시험에서 만든 `orinu-spatial-worker-check:170`을 재사용했다. 이름과 달리 실행 소스는 읽기 전용으로 마운트한 현재 108 브랜치이며, 170 코드를 병합한 것으로 보지 않는다. Docker Desktop Linux 시험이고 카카오클라우드 실제 배포 검증은 아니다. 작은 시험 파일의 3GiB 통과를 대용량 벽 두께의 메모리 보장으로 확대하지 않는다.

[10월 29일 재개 근거](108-wall-current-validation.json)에 현재 소스 해시·복원 확인·사례 대조·시험 로그 해시를 별도로 남긴다. 최초·10월 27일 재개 기록은 보존한다. 사용자 요청에 따라 Sonar MCP에 다시 연결하지 않았으며 현재 분석·Quality Gate는 미확인이다. 112 최종 연결·클라우드 시험·표본 정의 및 전역 0.4mm와 P01 해석의 팀 합의는 여전히 남아 있다. 이번 재개에서는 commit·push·MR을 진행하지 않았다.

## MR !97 P1 — AI 구현 범위

사용자가 범위를 **AI 구현·계약 제안까지만**으로 지정했다. BE·워커·DB·API/ERD 계약은 변경하지 않는다. 따라서 기존 MIN_WALL이 P01만 소비하는 문제의 운영 해결·P1 Resolve는 아직 아니다.

분석기를 wall-0.2.0으로 올렸다. 기존 P01은 그대로 두고 선택된 정규화/수리 메시의 각 삼각형마다 7개 내부 지점을 배치해 별도 법선 교차 거리를 관측한다. 모든 지점이 유효할 때만 minimumObservedMm와 면/시작점/방향/도착점을 기록한다. sourceFaceId는 원본 업로드 ID가 아니라 선택된 메시 기준이며 faceIdSpace와 measuredTarget으로 명시한다. 작은 면이 면적 가중치 때문에 지점 배정에서 빠지는 문제를 줄인다.

새 localWallInspection은 관측 완료 PROBED와 NOT_RUN/FAILED를 구분한다. 각 면의 유한 지점 검사는 연속된 표면 전체의 검사가 아니므로 globalCoverageVerified=false, wallSafetyComplete=false, quoteReady=false를 유지하고 unchecked/incompleteMeasurements에도 globalWallCoverage를 남긴다. 모든 형상의 전역 최소 두께나 제조상 벽 두께를 증명하지 않는다. 법선 거리 정의의 곡면·모서리 한계와 거짓 경고 가능성도 BE/기업 검토가 필요하다.

기본 추가 검사 보호값은 20,000면과 협력적 30초다. 한도·수치 검증·광선 검사 실패 시 값과 근거를 null로 유지한다. 실패 지점만 제거해 완료시키거나 barycentric 허용 범위를 느슨하게 바꾸지 않는다. 30초는 서비스 목표나 전체 프로세스의 강제 시간 제한이 아니다. 현재 진단은 여전히 107 경로이며 170은 별도다.

| 신규 검증                              | 결과                                                                    |
| -------------------------------------- | ----------------------------------------------------------------------- |
| 기존 표본이 얇은 면을 선택한 0.01mm 폭 | 표본 최소 0.3mm·P01 1mm·추가 관측 0.3mm                                 |
| 기존 표본이 놓친 0.001/0.0001mm 폭     | 표본 최소 1mm·P01 1mm·추가 관측 0.3mm, seed 0/17                        |
| 합성 국소 관측 19건                    | Windows·Linux 각각 19/19 시험 기준 일치                                 |
| 전체 회귀 시험                         | Windows·Linux 각각 129/129                                              |
| 기존 합성 P01·공식 P01 결과            | 합성 45건·공식 100개 사례별 기존 결과 유지                              |
| 공식 자료의 추가 검사                  | PROBED 93·FAILED 3·NOT_RUN 4, 전역 검사 확인 0                          |
| 추가 실제 자식 시험                    | 기존 표본이 놓친 0.001mm 폭의 0.3mm 관측·근거 전달, 부분 결과 거절 유지 |

추가 검사 실패 3개는 RAY_REFINEMENT_OUTSIDE_TRIANGLE이고 미지원 4개는 MULTIPLE_SHELLS_UNSUPPORTED다. PROBED 93개도 제조 정확도 93%가 아니며, 공식 설계 참고값을 새 국소 최소의 독립 정답으로 사용하지 않는다. P01은 계속 96개 측정·4개 보류이고, 설계 참고값의 일치 37·차이 12·미지원 4도 유지한다.

재현은 `tools/evaluate_local_wall.py --output <새 경로>`로 실행하며 임시 합성 비교 허용 차이는 1e-8mm다. 이 값은 제조 공차·승인된 측정 오차가 아니다. 기존 평가기는 새 결과에 localWallInspection을 추가하지만 과거 입력·성적·해시는 덮어쓰지 않는다. 상세 필드와 BE의 향후 FAIL·보류 소비 요청은 [계약 제안](108-local-wall-contract-proposal.md)에 정리했다. 제조 검증·holdout·BE 통합·Sonar 서버 판정은 미완료다.
