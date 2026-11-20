# 104번: STL·OBJ 기본 기하 측정

440에서 검증된 속 빈 단일 몸체의 부피·벽 측정을 추가했다. [허용 조건·100종 검증·배포 주의](../../docs/ai/440-sealed-cavity-measurement.md)를 따른다. 여러 부품이 떨어진 메시와 미확인 껍데기는 계속 미측정이다.

112번에서 실제 측정 모듈을 묶은 `integrated_analysis.analyze_file`과 워커 플러그인 `analysis_worker.mesh_analyzer:analyze`를 추가했다. 선택 원본/수리본을 공유하고 출력용 mm 파일과 표시용 미리보기를 분리한다. 261·265·440·441·442·휘어진 핀·복잡한 모델·국소 벽 해상도 후속을 포함한 현재 BE 요청·Python 통합 분석기·워커 설정 예시는 **`0.2.8`**다. 국소 벽·미세 피처는 공통 면 상한 2,097,150면을 사용하며, 내부 벽 버전은 `wall-0.5.4`이다. 설치·배포·기한은 [현행 운영 안내](../../docs/ai/273-runtime-guide.md), 과거 시험은 [112](../../docs/ai/112-worker-integration.md)·[116](../../docs/ai/116-integrated-verification.md)·[261](../../docs/ai/261-local-wall-face-cap.md)·[265](../../docs/ai/265-pin-wall-split.md)를 따른다. 로컬 PG·저장소 시험과 실제 클라우드 Pub/Sub·운영 배포 검증은 구분한다.

과거 108 기록: 사용자 승인에 따라 `wall-0.3.0`의 팀 잠정안(법선 내적 ≤ −0.5)을 AI 시제품에 반영했다. P01·원래 관측·인정/제외 관측을 보존하며, 제외 때문에 판정이 좋아지면 검토하는 BE 참조 계산을 추가했다. [당시 BE 연동 합의 요청](../../docs/ai/108-provisional-BE-agreement.md)과 [당시 검증](../../docs/ai/108-provisional-wall-validation.json)은 보존한다. 그때 미구현이던 BE·DB·112 연결은 후속 구현·시험과 구분해 읽는다.

108번 당시 BE 회신 검증은 [공식 100개 결과·반구 반례·2만 면 성능](../../docs/ai/108-BE-local-wall-review.md)을 참고한다. 현행은 measurementStatus v2와 BE 판정에 연결되며, 후속 국소 측정·핀 분리의 범위와 미완료 처리는 상단 현행 안내를 따른다.

Python 3.12의 독립 측정 모듈이다. 파일과 명시적 단위를 받아 기본 기하 수치를 계산한다. 제조 적합성·가격·최종 견적은 판단하지 않는다. [24번 조사](../../docs/ai/24-mesh-dfm-research.md)와 [API 12.1](../../docs/api.md)의 후속 워커 경계를 따른다. 현재 분석기 버전은 `basic-0.2.1`이다.

## 설치·테스트

저장소 루트에서 PowerShell로 실행한다. 다음 단위 테스트 절차는 PYTHONPATH 설정 없이 동작한다.

```powershell
cd AI/mesh_measurement
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements-dev.txt
.venv/Scripts/python.exe -m unittest discover -s tests -v
.venv/Scripts/ruff.exe check mesh_measurement tests tools
.venv/Scripts/ruff.exe format --check mesh_measurement tests tools
```

Linux에서는 `.venv/Scripts/python.exe` 대신 `.venv/bin/python`을 사용한다. Windows에서 검증했으며 Linux/VM 배포는 미검증이다. 기본 실행 의존성은 trimesh 5.2.0(MIT)·NumPy 2.3.4(BSD-3-Clause)이며 `requirements.txt`로 설치한다. 107번 검사·수리 의존성은 `requirements-inspection.txt`에 분리했고 개발 시험은 이를 포함한다. 개발 의존성에는 실제 워커 계약 시험이 가져오는 `backend/worker/requirements.txt`도 포함한다(httpx·psycopg·boto3). 기본 측정 런타임 의존성을 바꾼 것은 아니다. Ruff 0.14.2(MIT)는 개발 검사에만 사용한다. 새 pnpm 의존성은 없다.

107번의 메시 검사·수리·6방향 측정은 [별도 실행 안내](../../docs/ai/107-mesh-inspection.md)를 따른다. 104번 기본 API·CLI는 유지하며 기본 측정만 사용할 때 Open3D를 불러오지 않는다. 과거 104번 보고서는 당시 소스의 기록으로 보존하고, 공통 로더 분리 후 회귀 결과는 107번 검증 자료에 별도 기록한다.

170번의 현재 검사 버전은 `inspection-0.4.4`이다([해상도·수리 넓이 수정](../../docs/ai/wall-resolution-repair-area-fix.md): 수리 넓이 변화는 중복 면을 한 번만 센 넓이와 비교; 442: 이웃 면 색인·자기 교차 비교 묶음 상한 변경). 공간 분할 + Open3D 후보 정밀 재확인에 공유 꼭짓점·모서리 쌍의 별도 검사를 추가했다. 정상 접촉은 허용하고 공유 부분 밖의 겹침은 검출한다. [공유 쌍 검증](../../docs/ai/170-shared-contact-review.md)과 [두 단계 공통 정밀 횟수 제한 수정](../../docs/ai/170-exact-budget-review.md)을 참고한다. 기존 2만 면 제한의 `native`는 공유 쌍을 제외하는 과거 비교용 경로이며 이번 정확도 보완 대상이 아니다. 공간 분할 경로의 자원 제한·미검사 처리·현재 워커 시험 범위는 [170번 안내](../../docs/ai/170-spatial-intersections.md)를 따른다. 107번 보고서는 이전 `inspection-0.2.0`의 기록이다. 부분 검사 결과는 여전히 전체 워커 성공·자동 견적에 사용할 수 없다.

파일 하나 측정은 같은 폴더에서 실행한다.

```powershell
.venv/Scripts/python.exe -m mesh_measurement C:/models/part.stl --unit MM
.venv/Scripts/python.exe -m mesh_measurement C:/models/part.obj --unit INCH
```

Python 호출은 `from mesh_measurement import measure_file, MeasurementError` 후 `measure_file(path, "MM")`를 사용한다. 단위는 정확히 MM/INCH만 받으며 추측하지 않는다. inch는 좌표에 25.4를 한 번 곱한 뒤 계산하므로 면적·부피에도 제곱·세제곱 배율이 적용된다.

## 입력 범위와 정규화

- STL: binary와 텍스트 STL. 텍스트의 solid/endsolid 키워드를 바이트로 확인하고 이름 부분은 해석하지 않아 UTF-8·CP949 한글 이름을 허용한다. 측정 입력의 이름만 비우며, 좌표·법선·면 구조는 ASCII로 엄격히 검증한다. 파일 전체에 디코딩 오류 무시를 적용하지 않으며 원본·원본 SHA-256은 보존한다. binary 헤더가 solid로 시작해도 온전한 선언 면 데이터가 있으면 binary로 읽는다.
- Binary STL의 선언된 삼각형 데이터가 모두 있고 여분 바이트가 남으면 측정 입력에서만 제외하고 `normalization.stlTrailingBytes`에 개수를 기록한다. 잘린 선언 면 데이터는 거부한다. 원본 SHA-256과 파일 크기 한도는 여분 바이트를 포함한 전체 원본 기준이다.
- OBJ: UTF-8, 삼각형·평면 볼록 다각형, 양수/음수 정점 인덱스, 그룹·물체·법선·UV 기록을 지원한다. 음수 인덱스는 해당 면 선언 시점의 정점 수로 해석한다. MTL·texture·원격 자산은 읽지 않는다.
- 평면·엄격한 볼록·단순 다각형만 원래 winding을 유지해 부채꼴 삼각분할한다. 오목·비평면·자기교차·중복 꼭짓점·일직선 경계가 있으면 부분 결과 없이 파일 전체를 `OBJ_TRIANGULATION_REQUIRED`로 거부한다. 가중치 정점·곡선·점/선도 지원 범위 밖이다.
- 평면 판정은 첫 꼭짓점을 지나고 Newell 법선에 수직인 평면에서 각 꼭짓점까지의 최대 거리를 사용한다. MM/INCH를 반영한 절대 거리 **0.0001mm(0.1μm) 이하**를 허용한다. 수치 계산은 정규화 좌표에서 하되 허용 거리를 같은 단위로 환산하므로 면 크기에 비례해 한도를 늘리지 않는다. 이는 소수점 6자리 OBJ 저장의 반올림 차이를 받기 위한 입력 기준이며 제조 공차·DFM 합격 기준이 아니다. 꼭짓점을 평면에 투영하거나 원본 좌표를 수정하지 않는다.
- 투영한 경계의 회전 방향을 검사하고, 정규화된 방향 전환량 `1e-12` 이하의 퇴화 경계와 총 회전각이 2π에서 `1e-6`rad 이상 벗어난 자기교차 경계를 거부한다. 소수 6자리의 기울어진 사각형·UV 구(r=2/10, 사각형 448개)·원뿔대(다각형 66개)는 처리하고, 0.1mm 휜 면과 오목·자기교차는 거부하는 합성 시험을 포함한다.
- `normalization.objPolygonsTriangulated`는 분할한 원본 다각형 면 개수다. `triangleCount`는 분할 후 면 개수다. 사각형 6개인 상자는 각각 6과 12를 반환한다. 분할로 늘어난 삼각형 수도 자원 한도에 포함한다.
- 모든 Scene 인스턴스와 transform을 반영한다. 정확히 같은 좌표 정점만 합치며 근접점 병합·면 삭제·방향 수정·구멍 메우기는 하지 않는다. 원본 파일을 덮어쓰지 않는다.

거절된 OBJ의 고객 안내 예: **“STL로 내보내거나 OBJ 내보내기에서 삼각형으로 변환(Triangulate)을 켜고 다시 올려 주세요.”** 실제 FE 안내와 API 오류 연결은 112·BE 범위이며, 이 모듈의 코드로 HTTP·검토 상태를 임의 확정하지 않는다.

## 결과와 부피의 한계

10×20×30mm 상자의 주요 출력이다. 실제 결과에는 원본 SHA-256·정규화 내역·사용한 한도가 추가된다.

```json
{
  "schemaVersion": "basic-measurement-v1",
  "analyzerVersion": "basic-0.2.1",
  "status": "BASIC_MEASURED",
  "measuredTarget": "ORIGINAL",
  "bboxMm": { "x": 10, "y": 20, "z": 30 },
  "surfaceAreaMm2": 2200,
  "triangleCount": 12,
  "isWatertight": true,
  "isWindingConsistent": true,
  "volumeMm3": 6000,
  "volumeStatus": "BASIC_CHECKS_ONLY",
  "diagnostics": { "degenerateFaceCount": 0 },
  "quoteReady": false
}
```

| volumeStatus               | volumeMm3 | 뜻                                              |
| -------------------------- | --------- | ----------------------------------------------- |
| BASIC_CHECKS_ONLY          | 양수      | 닫힘·와인딩·단일 셸·양수 기본 검사만 통과       |
| OPEN_MESH                  | null      | 열린 모서리 존재                                |
| INCONSISTENT_WINDING       | null      | 면 방향 불일치                                  |
| MULTIPLE_SHELLS_UNVERIFIED | null      | 별도·안쪽·겹친 셸의 의미 미확인                 |
| NON_POSITIVE_VOLUME        | null      | 부피가 양수가 아님. abs로 수정하지 않음         |
| DEGENERATE_FACES           | null      | 일부 면 넓이가 0. 면을 삭제하거나 수리하지 않음 |

일부 넓이 0 면이 있으면 전체 원본 좌표의 bbox·전체 면적 합·면 개수를 남기고 `diagnostics.degenerateFaceCount`로 알리며 부피를 보류한다. 모든 면이 퇴화했다면 `DEGENERATE_FACE` 오류다. 이 수치들은 문제 형상의 기본 진단·미리보기용이며 유효한 입체의 제조 수치로 확정하지 않는다. 중복 면은 여전히 `DUPLICATE_FACE`로 거부한다.

**모든 결과는 quoteReady=false다.** isWatertight는 모서리당 두 면 연결에 대한 기본 검사이며 꼭짓점 매니폴드·자기교차·자동 수리·두께·돌출부·공동·오버행·DFM을 대신하지 않는다. 잠정 부피를 최종 견적에 바로 쓰지 않는다. 미구현 필드를 false/0/PASS로 만들지 않으며 새 measurement_status·부분 SUCCEEDED·DB 저장 계약도 추가하지 않는다.

## 한도와 오류 경계

파일 한도는 100MiB = **104,857,600바이트**로 명시했다. 이 파일 크기에 들어갈 수 있는 binary STL 기준 삼각형 2,097,150개, 중복 정점 합산 6,291,450개를 허용한다. 이전 50MiB·50만 삼각형·150만 정점 병목을 함께 제거했다. 면 개수와 정점은 Scene 인스턴스도 합산한다. mm 변환 후 절대 좌표 한도는 1,000,000mm다. Limits로 전달할 수 있다.

서비스 문서의 100MB를 이 모듈에서는 위 바이트 기준으로 명시하며, 112·BE 업로드 계층도 같은 바이트 기준을 사용하도록 맞춰야 한다. 한도 변경은 실제 VM 자원 검증과 함께 진행한다. 파서의 메모리 증폭·실행 시간은 이 숫자만으로 제한되지 않는다. 별도 프로세스의 하드 메모리/시간 제한·다운로드/점유·재시도·파일 디렉터리는 112에서 연결한다. 10MiB 이하의 업로드→견적 30초 목표를 이 모듈만으로 충족했다고 주장하지 않는다.

오류는 MeasurementError.code 또는 CLI JSON으로 반환한다. CLI 정상 측정은 종료 0, 모듈 오류는 2, 명령 인자 오류는 argparse의 2다. `INVALID`는 모듈 로컬 표현이며 파일·견적·작업 상태 전이를 의미하지 않는다.

주요 코드: INVALID_UNIT, UNSUPPORTED_FORMAT, FILE_READ_ERROR, EMPTY_FILE, EMPTY_MESH, PARSE_ERROR, NON_FINITE_GEOMETRY, DEGENERATE_FACE, DUPLICATE_FACE, FILE_LIMIT_EXCEEDED, MESH_LIMIT_EXCEEDED, COORDINATE_LIMIT_EXCEEDED, OBJ_TRIANGULATION_REQUIRED, UNSUPPORTED_OBJ_VERTEX, UNSUPPORTED_OBJ_RECORD, UNSUPPORTED_GEOMETRY.

**112·BE는 고객이 해결할 수 있는 FILE_LIMIT_EXCEEDED·OBJ_TRIANGULATION_REQUIRED 등을 PARSE_ERROR 하나로 합치지 않아야 한다.** 수리 가능한 메시 오류와 입력 거부·일시 오류 재시도·최종 검토의 대응은 담당 계약에 따라 연결한다. Python 측정 함수는 고객 옵션·DB·견적 상태를 수정하지 않는다.

## 공식 데이터 회귀 시험

공식 ZIP은 별도 준비한다. 저장소에는 원본 ZIP/STL/CSV를 중복 넣지 않고 [고정 manifest](tests/fixtures/official-dataset-v1.json)로 ZIP·CSV SHA-256과 100개 파일 대응을 검사한다. 데이터는 교육·내부 이용이며 외부 공유 시 `orinu Inc. dummy data` 출처를 표시한다.

저장소 루트 PowerShell:

```powershell
$env:PYTHONPATH = (Resolve-Path AI/mesh_measurement).Path
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/evaluate_official.py --archive "$env:USERPROFILE/Downloads/orinu_ssafy_dummy_data_v1.zip" --output tmp/104-official-new-run.json
```

출력은 새 파일만 허용한다. CSV 길이는 mm, 면적은 cm²→mm²에 100배, 부피는 cm³→mm³에 1000배 변환한다. CSV 정답은 평가기에만 전달하며 측정 함수는 파일·단위·한도만 받는다. 정답 ID별로 런타임 측정을 생략하지 않는다.

비교 기준 csv-rounding-capped-v1-provisional은 표시 자릿수의 반 단위를 사용하되 최대 차이는 치수 0.0051mm·면적 0.0501mm²·부피 0.5001mm³다. 팀 합의 전 시험 기준이며 제조 공차가 아니다. 예정·실행·통과·실패·미실행·완료 상태를 함께 기록하고, ZIP 오류·중단 등 불완전 실행에는 전체 일치율을 null로 둔다. NaN/Infinity도 실패로 남기며 JSON 비유한 숫자로 기록하지 않는다.

최종 [공식 100개 결과](../../docs/ai/104-official-measurements.json), [구현·검증 요약](../../docs/ai/104-basic-measurement.md), [Sonar 근거](../../docs/ai/104-sonar-analysis.json)를 참고한다. 중간 시험·분석 기록은 저장소 밖에 보관하고 이 MR에는 최종본만 둔다.

## 108번 벽 두께 선택형 진입점

MR !97 P1 보완 뒤 현재 AI 내부 분석기는 `wall-0.5.4`이다([해상도·수리 넓이 수정](../../docs/ai/wall-resolution-repair-area-fix.md): 국소 벽의 수치 해상도 검사도 인정 표본만; [휘어진 핀](../../docs/ai/bent-pin-centreline-split.md): 핀·벽 가르기를 얇은 영역 중심선으로 바꿔 휘어진 다리를 벽으로 유지하고 급하게 굽은 핀을 잡음; [442](../../docs/ai/436-uncertain-dfm-single-attempt.md): P01은 마주 보는 면 표본만, 국소 기본 기한 60초; [265](../../docs/ai/265-pin-wall-split.md): 옆으로도 가는 핀을 벽 두께 입력에서 빼고 미세 피처로 판정; [261](../../docs/ai/261-local-wall-face-cap.md): 국소 검사 기본 면 상한을 100만 면에서 공통 상한 2,097,150면으로 상향)(판정용 두께 값 0.001mm 분해능, [P2 대응](../../docs/ai/108-report-resolution-20261030.md); 곡면 메시의 스치는 광선 때문에 국소 측정 전체가 실패하던 문제 수정, [211](../../docs/ai/211-local-wall-grazing-rays.md); float32 좌표 정밀도 안의 모서리 충돌과 제외 대상의 풀리지 않은 충돌로 국소 측정 전체가 실패하던 문제 수정, [215](../../docs/ai/215-local-wall-edge-refinement.md)). P01을 보존하고 면당 7점의 국소 관측을 배치 계산한다. 기본 한도는 2,097,150면(261, 이전 100만 면)·협력적 60초(442, 이전 120초)·배치 2,048면이다. [10월 30일 BE 회신 반영](../../docs/ai/108-BE-reply-20261030.md)을 우선 확인한다. 218번에서 30초 성능 목표와 자원 보호 기한을 분리했다. 완료하면 즉시 반환하며 전역 두께 보증을 뜻하지 않는다. [현재 기한 정책과 검증 범위](../../docs/ai/218-timeout-policy.md)를 따른다.

107번 메시 검사 이후 면적 기반 표본의 안쪽 법선 거리를 측정하는 `mesh_measurement.wall_analysis`와 `mesh_measurement.wall_cli`를 추가했다. 기존 기본 측정·107 진입점은 그대로다. 실행·하위 1%의 뜻·표본/수치 한계·공식 설계 참고값 불일치·미지원·워커 미연동 범위는 [108번 설명](../../docs/ai/108-wall-thickness.md)을 따른다. 벽 두께가 계산돼도 전체 DFM·자동 견적 완료가 아니다.

## 111 밀폐 공동 검출

`python -m mesh_measurement.cavity_cli --file <경로> --unit MM`으로 닫힌 셸의 포함 관계·법선 방향을 검사해 밀폐 빈 공간을 구분한다. 단순 watertight/셸 개수로 판단하지 않으며 미완료는 `hasEnclosedCavity=null`로 남긴다. 현재 분석기는 `cavity-0.1.3`이며(별도 2만 면 상한 해제, [214](../../docs/ai/214-cavity-face-limit.md)) [구현·시험·후속 연결](../../docs/ai/111-enclosed-cavity.md)을 참고한다. 실제 레진 배출 성능이나 전체 견적 완료를 보장하는 결과는 아니다.

## 216 공동 검사 기한과 성능 목표 분리

현재 공동 분석기는 `cavity-0.1.3`이다. 파일 크기와 무관한 보호용 소프트 기한 300초를 잠정 기본값으로 사용한다. 10MiB 이하 30초는 성능 측정 목표이며 검사 중단 조건이 아니다. 전체 구현 후 실측해 조정한다. 전체 시도의 남은 시간·자식 강제 시간/메모리 제한·진단 공유는 112에서 연결한다. [정책·검증·남은 범위](../../docs/ai/216-cavity-size-deadline.md)를 참고한다. 과거 크기별 정책과 111·214 결과는 보존하며, 프로젝트 전체 시간 제한 정리는 Jira 218에서 진행한다.

## 110 미세 피처 관측 추가

`python -m mesh_measurement.feature_cli --file <경로> --unit MM`으로 원형 핀·볼록 다각형 단면의 사각 돌기·리브를 관측하고, 몸체 연결 근거를 확인할 수 있다. 현재 `feature-0.2.4`이며 모든 볼록 단면을 최소 평행 폭으로 관측한다. 0.2.3은 판정은 그대로 두고 처리 속도만 바꿨다(2만 면 약 19초 → 0.3초). 0.2.4는 미세 피처 전용 2만 면 상한을 없애고 공통 상한(100MiB 바이너리 STL, 2,097,150면)과 30초 보호 기한을 쓴다([240](../../docs/ai/240-feature-limits.md)). 외접 지름은 진단값이다. [MR !121 리뷰 반영](../../docs/ai/110-review-followup-20261102.md)을 먼저 확인한다. 최신 [추가 반례 검증·진단 미완료 수정](../../docs/ai/110-additional-verification.md), [110 v2 구현·시험](../../docs/ai/110-feature-profiles-v2.md)과 [BE 지원 범위 협의안](../../docs/ai/110-BE-feature-scope-proposal.md)을 참고한다.

`minimumAttachedFeatureMm`는 연결을 확인한 돌출부의 관측 최소값이다. 이 검출기 단독 결과는 전체 검사 완료가 아니므로 `minFeatureMm=null`·상태 `NOT_RUN/FAILED`·`quoteReady=false`를 유지한다. 통합 분석기 `0.2.6`은 이 관측과 국소 벽(모든 면 광선)·핀 폭 중 최솟값을 전체 최솟값 `MEASURED`로 낸다([441](../../docs/ai/441-global-min-feature.md)). 직육면체의 부재 프로파일도 미승인 검토 후보이며 자동 PASS로 사용하지 않는다. 108 구현이나 BE·DB·운영 워커 연결을 포함하지 않는다.

110의 Python 진입점은 `measured_target="REPAIRED"`를 명시해 112가 선택한 수리본도 받을 수 있다. 기본은 ORIGINAL이며 자동 수리·대체는 하지 않는다. `measurementStatus.minFeatureMm`만 통합 v2로 옮기고, BE 미측정 저장 예외를 먼저 배포해야 한다. 전체 최소 미확정·부재 미승인 제한은 유지한다. 미세 피처 전용 2만 면 상한은 240에서 공통 상한으로 바꿨다.
