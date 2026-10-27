# 107번 메시 검사·수리·6방향 측정

Jira: S15P31D110-107. 관련: F2-01·F2-03, 정의서 v1.1 6.3·B9/B10/B12. 분석기 `inspection-0.1.0`. 브랜치 `feature/107-mesh-diagnostics-repair`. 구현 기준 develop은 `9c5f302`(104번 병합)이다. 시작 시 원격 fetch가 DNS 오류·HTTP 500으로 실패했으나, MR 준비 시 fetch에 성공했고 origin/develop이 같은 커밋임을 확인했다.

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

`isWatertight`·`isManifold`·`hasSelfIntersection`은 항상 **원본 진단**이다. 수리본은 `selectedDiagnostics`, 실패 후보는 `repairAttempt.candidateDiagnostics`에 분리한다. 수리 실패면 원본을 미리보기 대상으로 유지하며 부피·오버행은 null, 방향은 빈 배열로 보류한다. 6방향 누락을 원본 값으로 대체하지 않는다. 중첩 셸은 자기교차로 단정하지 않지만 부피·공동의 의미는 아직 미검증이므로 부피를 보류한다.

## 오버행 정의와 잠정 기준

- 하향 면 경사가 출력 수직축에서 45도를 **초과**하면 센다. 법선 Z가 `-sin(45°)-1e-12`보다 작은지 비교한다. 1e-12는 각도 경계의 부동소수점 오차 완충이다.
- 회전 후 면 중심이 전체 최소 Z에서 **0.2mm 이하**이면 분자에서 제외한다. 분모는 **전체 표면적**이다. 단위 변환은 한 번이며 같은 물리 형상은 MM/INCH에서 동일하게 판정한다.
- 0.2mm는 정의서가 명시한 확정 상수가 아니다. “바닥면 제외”를 구체화한 잠정 설정이다. 공식 CSV를 대조해 이 방식이 100개 값과 반올림 범위 안에서 일치함을 확인했다. 초기의 “면 전체가 바닥 평면인지 검사하고 분모에서도 바닥면 제외” 방식은 25개에서 차이가 났다.
- 개발 데이터를 보고 선택한 기준으로 holdout 검증이 아니다. 작은 형상이나 바닥 근처 디테일의 실제 오버행도 제외될 수 있어 운영 전 팀·BE 확인이 필요하다. CSV 수치·ID는 평가기에만 쓰고 런타임은 형상으로 직접 계산한다.
- 6방향은 전체 회전 최적화가 아니다. 이 모듈은 최적 방향·가격·DFM PASS를 결정하지 않는다.

## 수리 보호 한도

원본 복사본에서만 수리한다. 근접 정점 병합·비매니폴드 모서리 삭제·일반 hole fan·자기교차 제거는 하지 않는다. 중첩 셸이 공동일 수 있어 각 셸을 일괄 외향으로 뒤집지 않는다. 법선 방향 수정은 단일 셸에 한정한다.

기본 보호 한도는 bounds 최대 변화 `0.000001mm`, 상대 면적 변화 `5%`, 유효한 원본 부피가 있을 때 상대 부피 변화 `5%`다. 열린·방향 불일치·교차·여러 셸의 원본 부피는 비교 기준으로 신뢰하지 않는다. 한도를 넘으면 진단이 정상이어도 `EXCESSIVE_REPAIR_CHANGE`로 수리본을 채택하지 않는다. 올바르게 고칠 수 있는 큰 구멍도 보류될 수 있다. 이 값은 제조 승인 기준이 아니며 팀 검토가 필요한 보수적 기본값이다.

`settingsHash`에는 분석기 버전·수리 여부·각도·바닥 높이·수리 한도·입력 한도·오버행 분모/방법·출력 형식이 포함된다. 별도 프로세스의 하드 시간·메모리 제한은 112번에서 필요하다. 100MiB 입력 허용을 동시 실행 성능 보장으로 해석하지 않는다.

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

Python API는 `mesh_measurement.inspection`의 `inspect_file`·`inspect_geometry`다. 메모리 API는 결과만 반환하므로 `outputRequired=true`이면 파일 생성이 완료됐다는 뜻이 아니다. 파일 API는 inch 또는 수리 성공일 때 `output_path`가 없으면 `OUTPUT_REQUIRED`다. 정상 mm 원본은 출력 파일이 필요 없다. `--no-repair`도 검사는 수행하고 문제가 남으면 FAILED다.

출력은 새 `.obj` 경로만 허용하며 원본·기존 파일 덮어쓰기를 거부한다. float64 좌표를 17자리 유효숫자로 저장해 mm 수치를 다시 읽을 수 있다. 출력은 선택 방향으로 회전하기 전의 mm 형상이다. 출력용 OBJ 채택·Object Storage 키 연결은 BE·112 확인 사항이며 단위는 결과의 `unit=MM`을 함께 전달한다.

CLI 종료 0은 결과 반환 성공이며 수리 성공·DFM 승인이 아니다. 입력·의존성·출력 오류는 종료 2와 JSON 코드다. `DIAGNOSTICS_UNAVAILABLE`, `OUTPUT_REQUIRED`, `OUTPUT_IS_SOURCE`, `OUTPUT_ALREADY_EXISTS`, `OUTPUT_FORMAT_REQUIRED_OBJ`, `OUTPUT_WRITE_ERROR` 및 104번 오류를 구분한다.

## 검증 재현과 한계

저장소 루트에서 공식 ZIP을 별도 준비하고 **새 출력 경로**로 실행한다.

```powershell
$env:PYTHONPATH = (Resolve-Path AI/mesh_measurement).Path
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/evaluate_inspection.py --archive "$env:USERPROFILE/Downloads/orinu_ssafy_dummy_data_v1.zip" --output tmp/107-new-inspection.json
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/evaluate_official.py --archive "$env:USERPROFILE/Downloads/orinu_ssafy_dummy_data_v1.zip" --output tmp/107-new-basic.json
```

ZIP·CSV 해시·STL 100개 대응을 고정한다. 원본 watertight·원본 보존·6방향 치수 순열·오버행 범위/CSV 반올림·실패 보류·출력 해시를 검사한다. 임시 출력 파일은 평가 후 정리한다. 잘못된 ZIP·중단은 INCOMPLETE·미실행 수를 남기고 전체 일치율을 null로 둔다. 수리 성공의 독립 정답이나 expected_dfm 전체 판정을 검증한 시험은 아니다.

최종 [검증 기록](107-validation.json)에 소스 해시를 남긴다. 104번 과거 결과는 덮어쓰지 않는다. Linux VM·전체 워커·DB·Qwen·제조 정확도·30초 SLA·holdout·Sonar 전체 브랜치 Quality Gate는 별도다.

## 리뷰·후속 연동

1. 바닥 중심 높이 0.2mm·전체 면적 분모를 팀 기준으로 채택할지 확인.
2. 수리 변화 보호 한도·출력용 OBJ 채택 확인.
3. 112 저장 시 원본 진단·수리본 수치·실패 시 부피/방향 보류를 보존. 98의 부분 성공·검토 전이 미합의 사항을 여기서 임의 확정하지 않을 것.

근거: [Open3D 검사 API](https://www.open3d.org/docs/release/python_api/open3d.geometry.TriangleMesh.html), [trimesh 수리 API](https://trimesh.org/trimesh.repair.html), [팀 API 12.1](../api.md), [ERD 3장](../erd.md), [24번 조사](24-mesh-dfm-research.md).
