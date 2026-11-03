# 107번 메시 검사·수리·6방향 측정

Jira: S15P31D110-107. 관련: F2-01·F2-03, 정의서 v1.1 6.3·B9/B10/B12. 분석기 `inspection-0.2.0`. 브랜치 `feature/107-mesh-diagnostics-repair`. 구현 기준 develop은 `9c5f302`(104번 병합)이다.

## 구현 범위

| 항목        | 구현                                                                                  |
| ----------- | ------------------------------------------------------------------------------------- |
| 입력        | 104번 guarded loader 재사용. STL·OBJ·MM/INCH·외부 자산 차단·파일/면/정점 한도 유지    |
| 원본 진단   | Open3D 모서리/꼭짓점 매니폴드·삼각형 자기교차, watertight·와인딩·퇴화/중복 면·여러 셸 |
| 제한 수리   | 복사본의 넓이 0/중복 면 제거, 단일 셸 방향 수정, 삼각형/사각형 경계 구멍 메우기       |
| 수리 재검사 | 문제 잔존·bounds/면적/가능할 때 부피 변화가 한도를 넘으면 FAILED                      |
| 방향        | ORIGINAL, ROT_X_180, ROT_X_90, ROT_X_270, ROT_Y_90, ROT_Y_270                         |
| 치수        | API 12.1대로 원본 bbox 값의 순서만 치환. 삼각함수 회전 재측정·반올림 없음             |
| 오버행      | 실제 방향의 법선·면적·바닥 높이로 계산. 원본과 ORIGINAL 후보 값 일치                  |
| 출력        | inch 또는 수리 성공이면 새 mm OBJ를 만들고 파일명·단위·SHA-256 연결                   |

Python은 DB·API 상태·정책·가격·Pub/Sub를 변경하지 않는다. `MESH_ANALYZED`는 모듈 로컬 상태다. 이 반환값 전체를 작업 `SUCCEEDED`로 저장하는 코드는 없다. 모든 결과는 `quoteReady=false`이며 벽 두께·피처·공동·DFM·워커는 미검사 항목으로 남는다.

`isWatertight`·`isManifold`·`hasSelfIntersection`은 항상 **원본 진단**이다. `hasSelfIntersection=null`은 미검사이며 false와 다르다. 수리본은 `selectedDiagnostics`, 실패 후보는 `repairAttempt.candidateDiagnostics`에 분리한다. 수리 실패면 원본을 미리보기 대상으로 유지하며 부피·오버행은 null, 방향은 빈 배열로 보류한다. 6방향 누락을 원본 값으로 대체하지 않는다. 중첩 셸은 자기교차로 단정하지 않지만 부피·공동의 의미는 아직 미검증이므로 부피를 보류한다.

## 자기교차 검사 상한과 미완료 반환

Open3D 0.19의 자기교차 검사는 [공식 구현](https://github.com/isl-org/Open3D/blob/v0.19.0/cpp/open3d/geometry/TriangleMesh.cpp)의 전체 삼각형 쌍 반복을 사용한다. 입력 허용 한도까지 무조건 실행하지 않고 원본·수리본 각각 **20,000개 이하일 때만** 검사한다. 이 상한은 성능 보호를 위한 현재 제안값이며 제조 판정 기준이 아니다.

- 상한 초과: `hasSelfIntersection=null`, `selfIntersectionCheck.state=NOT_RUN`, `reasonCode=TRIANGLE_LIMIT_EXCEEDED`, 실제 면 수·상한을 반환한다. 이 메타데이터는 `originalDiagnostics` 또는 `candidateDiagnostics` 안에 있다.
- 원본 미검사: 수리를 시도하지 않는다. 수리 후 면 수가 상한을 넘으면 후보를 채택하지 않는다. `incompleteMeasurements`로 두 경로를 구분한다.
- 미완료: 로컬 `status=MESH_INCOMPLETE`, `diagnosticsComplete=false`, `repairStatus=null`, 부피·오버행 null, 방향 빈 배열이다. `originalMeasurements`는 원본 미리보기 기록이므로 견적 계산에 사용하면 안 된다. 평가기도 미완료를 전체 일치로 세지 않는다.
- 완전 검사와 수리 실패는 구분한다. 실제 검사 완료 후 고칠 수 없는 문제는 기존 `repairStatus=FAILED`다. 미검사를 NOT_NEEDED·SUCCEEDED 또는 교차 없음으로 바꾸지 않는다.
- 이 변경은 빠른 전체 자기교차 알고리즘 구현이 아니다. 큰 파일은 부분 결과만 제공한다. 로딩·다른 진단의 시간/메모리 비용은 남으며 워커의 강제 시간·메모리 제한은 112에서 필요하다.

**연동 전 합의 필요:** 로컬 응답은 `schemaVersion=mesh-inspection-v2`다. 현재 BE DFM 스키마의 `hasSelfIntersection`은 null을 허용하지만 `repairStatus`와 DB 열은 필수 enum이다. 이 로컬 null을 그대로 DB에 넣거나 임의의 기존 상태로 변환하면 안 된다. 미완료 작업의 저장·재시도·검토 전이와 방향 빈 배열의 저장 표현(현재 BE는 6개 또는 null)을 112·BE에서 정한 뒤 어댑터를 구현해야 한다. 로컬 검사 메타데이터를 `minFeatureMm` 전용 measurementStatus v1에 추가하지 않는다. DB·API 계약은 이번 변경에서 수정하지 않았다.

## 오버행 정의와 잠정 기준

- 하향 면 경사가 출력 수직축에서 45도를 **초과**하면 센다. 법선 Z가 `-sin(45°)-1e-12`보다 작은지 비교한다. 1e-12는 각도 경계의 부동소수점 오차 완충이다.
- 회전 후 면 중심이 전체 최소 Z에서 **0.2mm 이하**이면 분자에서 제외한다. 분모는 **전체 표면적**이다. 단위 변환은 한 번이며 같은 물리 형상은 MM/INCH에서 동일하게 판정한다.
- 0.2mm는 정의서가 명시한 확정 상수가 아니다. “바닥면 제외”를 구체화한 잠정 설정이다. 공식 CSV를 대조해 이 방식이 100개 값과 반올림 범위 안에서 일치함을 확인했다. 초기의 “면 전체가 바닥 평면인지 검사하고 분모에서도 바닥면 제외” 방식은 25개에서 차이가 났다.
- 개발 데이터를 보고 선택한 기준으로 holdout 검증이 아니다. 작은 형상이나 바닥 근처 디테일의 실제 오버행도 제외될 수 있어 운영 전 팀·BE 확인이 필요하다. CSV 수치·ID는 평가기에만 쓰고 런타임은 형상으로 직접 계산한다.
- 6방향은 전체 회전 최적화가 아니다. 이 모듈은 최적 방향·가격·DFM PASS를 결정하지 않는다.

## 수리 보호 한도

원본 복사본에서만 수리한다. 근접 정점 병합·비매니폴드 모서리 삭제·일반 hole fan·자기교차 제거는 하지 않는다. 중첩 셸이 공동일 수 있어 각 셸을 일괄 외향으로 뒤집지 않는다. 법선 방향 수정은 단일 셸에 한정한다.

기본 보호 한도는 bounds 최대 변화 `0.000001mm`, 상대 면적 변화 `5%`, 유효한 원본 부피가 있을 때 상대 부피 변화 `5%`다. 열린·방향 불일치·교차·여러 셸의 원본 부피는 비교 기준으로 신뢰하지 않는다. 한도를 넘으면 진단이 정상이어도 `EXCESSIVE_REPAIR_CHANGE`로 수리본을 채택하지 않는다. 올바르게 고칠 수 있는 큰 구멍도 보류될 수 있다. 이 값은 제조 승인 기준이 아니며 팀 검토가 필요한 보수적 기본값이다.

`settingsHash`에는 자기교차 검사 상한·분석기 버전·수리 여부·각도·바닥 높이·수리 한도·입력 한도·오버행 분모/방법·출력 형식이 포함된다. 별도 프로세스의 하드 시간·메모리 제한은 112번에서 필요하다. 100MiB 입력 허용을 동시 실행 성능 보장으로 해석하지 않는다.

## 설치·실행

저장소 루트 PowerShell:

```powershell
cd AI/mesh_measurement
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements-dev.txt
.venv/Scripts/python.exe -m unittest discover -s tests -v
.venv/Scripts/ruff.exe check mesh_measurement tests tools
.venv/Scripts/ruff.exe format --check mesh_measurement tests tools
.venv/Scripts/python.exe -m mesh_measurement.inspect_cli C:/models/part.stl --unit MM --output C:/models/part-output-mm.obj
.venv/Scripts/python.exe -m mesh_measurement.inspect_cli C:/models/part.obj --unit INCH --output C:/models/part-output-mm.obj
```

Python API는 `mesh_measurement.inspection`의 `inspect_file`·`inspect_geometry`다. 메모리 API는 결과만 반환하므로 `outputRequired=true`이면 파일 생성이 완료됐다는 뜻이 아니다. 파일 API는 inch 또는 수리 성공일 때 `output_path`가 없으면 `OUTPUT_REQUIRED`다. 정상 mm 원본은 출력 파일이 필요 없다. `--no-repair`도 상한 안에서 검사는 수행하고 확인된 문제가 남으면 FAILED다. 상한 초과 미검사는 별도의 미완료 반환을 유지한다.

출력 경로가 주어지면 형상 로딩 전에 확장자·원본 경로·기존 파일·부모 폴더를 검사한다. INCH의 출력 경로 누락도 로딩 전에 거부한다. 수리 필요 여부는 검사 후에만 알 수 있으므로 MM의 수리 출력 누락은 검사 후에 거부한다.

출력은 새 `.obj` 또는 `.stl`(binary STL) 경로만 허용하며 원본·기존 파일 덮어쓰기를 거부한다. 같은 폴더의 임시 파일에 기록·flush·fsync한 뒤 완성본을 게시한다. Windows는 기존 목적지를 거부하는 rename, POSIX는 덮어쓰지 않는 hard link를 사용한다. 실패 시 소유한 임시 파일을 정리하고, 다른 작성자가 먼저 만든 파일은 보존한다. Windows에서 장애 주입·재시도를 시험했으며 POSIX 파일시스템의 hard link 지원과 실제 Linux 검증은 별도다. OBJ는 float64 좌표를 17자리 유효숫자로 저장해 mm 수치를 다시 읽을 수 있다. STL은 binary STL 업로드와 같은 float32로 저장하며 크기가 면 수로 정해진다(112 통합 분석기의 출력 형식). 출력은 선택 방향으로 회전하기 전의 mm 형상이다. 출력용 OBJ 채택·Object Storage 키 연결은 BE·112 확인 사항이며 단위는 결과의 `unit=MM`을 함께 전달한다.

CLI 종료 0은 결과 반환 성공이며 수리 성공·DFM 승인이 아니다. 입력·의존성·출력 오류는 종료 2와 JSON 코드다. `REPAIR_DEPENDENCY_UNAVAILABLE`(수리 의존성 import 실패), `REPAIR_EXECUTION_FAILED`(NetworkX·SciPy·OS 실행 오류), `SELF_INTERSECTION_CHECK_FAILED`, `OUTPUT_CLEANUP_ERROR`, `DIAGNOSTICS_UNAVAILABLE`, `OUTPUT_REQUIRED`, `OUTPUT_IS_SOURCE`, `OUTPUT_ALREADY_EXISTS`, `OUTPUT_FORMAT_UNSUPPORTED`, `OUTPUT_WRITE_ERROR` 및 104번 오류를 구분한다.

## 검증 재현과 한계

저장소 루트에서 공식 ZIP을 별도 준비하고 **새 출력 경로**로 실행한다.

```powershell
$env:PYTHONPATH = (Resolve-Path AI/mesh_measurement).Path
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/evaluate_inspection.py --archive "$env:USERPROFILE/Downloads/orinu_ssafy_dummy_data_v1.zip" --output tmp/107-new-inspection.json
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/evaluate_official.py --archive "$env:USERPROFILE/Downloads/orinu_ssafy_dummy_data_v1.zip" --output tmp/107-new-basic.json
```

ZIP·CSV 해시·STL 100개 대응을 고정한다. 원본 watertight·원본 보존·6방향 치수 순열·오버행 범위/CSV 반올림·실패 보류·출력 해시를 검사한다. 임시 출력 파일은 평가 후 정리한다. 잘못된 ZIP·중단은 INCOMPLETE·미실행 수를 남기고 전체 일치율을 null로 둔다. 수리 성공의 독립 정답이나 expected_dfm 전체 판정을 검증한 시험은 아니다.

최초 [검증 기록](107-validation.json)은 보존하고 리뷰 수정 후 [검증 기록](107-review-validation.json)에 새 소스 해시·시험·크기별 측정 결과를 남긴다. 최초 기록의 `workingTreeCommitted=false`는 실행 당시 미커밋이었다는 뜻이다. 최초 기록의 21개 분석 소스 해시는 이후 커밋 `1ad392a`와 대조해 일치했으며, 이는 커밋 후 재실행을 뜻하지 않는다. 104번 과거 결과는 덮어쓰지 않는다. Linux VM·전체 워커·DB·Qwen·제조 정확도·30초 SLA·holdout·Sonar 전체 브랜치 Quality Gate는 별도다.

## 리뷰·후속 연동

1. [결정 이력의 미확정 제안](../history/decisions.md)에 바닥 중심 높이 0.2mm·전체 면적 분모·수리 한도·자기교차 상한/미완료 반환을 기록했다. 2026-10-27 사용자 확인 결과 팀 합의는 아직 없다. 승인된 DFM 결정으로 취급하지 않는다.
2. 수리 변화 보호 한도·출력용 OBJ 채택 확인.
3. 112 저장 시 원본 진단·수리본 수치·실패 시 부피/방향 보류를 보존. 98의 부분 성공·검토 전이 미합의 사항을 여기서 임의 확정하지 않을 것.

근거: [Open3D 검사 API](https://www.open3d.org/docs/release/python_api/open3d.geometry.TriangleMesh.html), [trimesh 수리 API](https://trimesh.org/trimesh.repair.html), [팀 API 12.1](../api.md), [ERD 3장](../erd.md), [24번 조사](24-mesh-dfm-research.md).

## 리뷰 후 회귀 검증

미검사 결과의 계산 보류·수리 후 상한 초과·평가기의 미완료 거부, 경로 사전 검사, 중간 쓰기/flush·게시 실패와 재시도, 경쟁 파일 보존, 수리 의존성 예외의 CLI JSON을 시험한다. 공식 100개는 동일 개발 데이터에서 수치·원본 보존·출력 일관성을 확인하는 회귀 시험이며 독립적인 제조 정확도 점수가 아니다.

실제 파일 크기별 측정은 다음처럼 실행한다. 각 사례는 별도 프로세스에서 최대 60초로 제한하며, 시간 초과/실행 실패는 결과에 오류로 남긴다. 이 시험의 제한 시간은 운영 워커에 구현된 제한을 뜻하지 않는다.

```powershell
$env:PYTHONPATH = (Resolve-Path AI/mesh_measurement).Path
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/benchmark_inspection.py --output tmp/107-new-benchmark.json
```

측정 시간은 파일 로딩·단위 정규화·상한 적용 진단·측정을 포함한다. 파일 생성·업로드·큐·DB·견적은 제외한다. 10MiB 이하 30초 목표의 전체 충족이나 최대 입력 한도의 처리 보장은 이 시험으로 확정할 수 없다.

Windows에서 수정 후 실행한 합성 구형 STL 결과는 다음과 같다. 서로 다른 크기를 검증한 것이며 제조 형상 전체의 성능 분포를 대표하지 않는다.

| 삼각형 수 | 파일 크기(bytes) | 분석 시간 | 자기교차 검사    |
| --------- | ---------------- | --------- | ---------------- |
| 5,120     | 256,084          | 1.44초    | 완료             |
| 81,920    | 4,096,084        | 2.85초    | 상한 초과·미검사 |
| 327,680   | 16,384,084       | 7.94초    | 상한 초과·미검사 |
| 1,310,720 | 65,536,084       | 29.74초   | 상한 초과·미검사 |

미검사 3건은 빠르게 전체 검사를 통과한 사례가 아니다. 부피·오버행·방향 계산을 보류한 부분 결과다. 단위 시험 89개, 공식 100개 검사 일관성 및 기본 측정 회귀 각 100개를 통과했다. 현재 24개 Python 파일의 Sonar MCP 단일 파일 분석은 지적 0건이며 서버의 107번 브랜치 Quality Gate는 404로 미확인이다.

## 검사 상한 확대에 대한 추가 검토 (2026-10-27)

[상한 검토 자료](107-self-intersection-cap.md)와 [별도 측정 기록](107-cap-evaluation.json)에 상한 확대 실험을 추가했다. 제품 기본값은 20,000면으로 유지하며 합의 완료로 표시하지 않는다. 기존 검증 기록은 덮어쓰지 않는다.

- 20,000면은 binary STL의 온전한 삼각형 데이터 기준 약 1MB에 해당하므로 자동 견적 가능 범위를 제한한다. ASCII STL·OBJ에 같은 바이트 환산을 적용하지 않으며 실제 고객 파일의 미완료 비율은 아직 측정하지 않았다.
- 실험에서만 상한을 100,000면으로 높였다. 합성 UV 구형 STL 39,200면은 정상 분석 25.61초, 면 방향 수리·재검사·출력까지 50.88초였다. 더 큰 수리 사례 2건은 각 자식 프로세스 60초 제한 안에 완료하지 못했다.
- 성공 사례의 시간은 파일 로딩·정규화·진단·방향 측정과 필요 시 수리/출력을 포함한다. 시간 초과의 60초에는 프로세스 시작과 시험 파일 생성도 포함하므로 분석만 60초 걸렸다고 단정하지 않는다. 로컬 1회씩의 측정이며 실행 서버·부하별 성능 보장이 아니다.
- API의 10MiB(10,485,760바이트) 이하 업로드 완료→견적 미리보기 30초는 정상 목표이며 30초 초과 즉시 실패시키는 규칙이 아니다. 지연 안내 60초·시도당 15분·전체 90분은 별개다. 실험용 60초 제한을 운영 워커 제한으로 해석하지 않는다.
- DFM-P08 합의 시 상한값과 근거, 상한 초과 파일의 자동 견적 불가 영향, 실제 실행 서버의 정상/수리 경로 재측정 조건, 공간 분할(BVH·격자) 방식의 후속 검토를 함께 정한다. 상한 초과를 정상 판정으로 바꾸거나 시간을 맞추기 위해 검사를 통과시킨 것으로 처리하지 않는다.
