# 104번: STL·OBJ 기본 기하 측정

Python 3.12에서 실행하는 독립 측정 모듈이다. Python은 메시 수치를 계산하고, 제조 정책·가격·최종 견적 판단은 NestJS에서 처리한다. [API 12.1](../../docs/api.md)의 전체 워커 결과를 완성한 모듈은 아니다.

24번 조사([MR !66](https://lab.ssafy.com/s15-final/S15P31D110/-/merge_requests/66))가 병합된 develop을 기준으로 한다. 공식 ZIP의 원본 확인·단위·반올림 한계를 반영했다. 기본 라이브러리는 trimesh 5.2.0 + NumPy 2.3.4로 고정했다. Open3D는 설치하지 않았다.

## 설치·테스트

저장소 루트에서 Windows PowerShell:

```powershell
cd AI/mesh_measurement
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements-dev.txt
.venv/Scripts/python.exe -m unittest discover -s tests -v
.venv/Scripts/ruff.exe check mesh_measurement tests tools
.venv/Scripts/ruff.exe format --check mesh_measurement tests tools
```

Linux에서는 `.venv/Scripts/python.exe` 대신 `.venv/bin/python`, Ruff는 `.venv/bin/ruff`를 사용한다. 실행 코드는 루트 pnpm 의존성과 분리했다. `.venv`는 Git 제외 대상이다. 운영 시에는 `requirements.txt`만 설치한다. 개발 의존성 Ruff 0.14.2는 린트·포맷 검사에만 사용한다.

파일 하나 측정:

```powershell
.venv/Scripts/python.exe -m mesh_measurement C:/models/part.stl --unit MM
.venv/Scripts/python.exe -m mesh_measurement C:/models/part.obj --unit INCH
```

실제 로컬 파일 경로를 사용한다. HTTP URL·버킷 키를 직접 받지 않는다. 인증된 불변 객체를 로컬 작업 디렉터리에 내려받는 책임은 112번 워커에 있다. CLI는 JSON을 출력하고 정상 측정은 종료 코드 0, 잘못된 파일은 2, 잘못된 명령 인자는 argparse의 오류로 종료한다.

Python 호출:

```python
from mesh_measurement import MeasurementError, measure_file

try:
    result = measure_file("part.stl", "MM")
except MeasurementError as error:
    print(error.code)
```

## 처리 순서와 반환값

`로컬 파일 → 형식/크기/구문 검사 → 외부 자산 없이 파싱 → scene 인스턴스 변환 → mm 변환 → 정확히 같은 정점만 합침 → 측정·기본 진단 → JSON`

- STL: binary/ASCII. binary 헤더가 `solid`로 시작해도 길이·삼각형 수를 먼저 확인한다. 잘린 파일·잘못된 ASCII 구조를 거부한다.
- OBJ: UTF-8 삼각형 면, 양수·음수 정점 인덱스, 그룹/물체·법선·UV 기록을 받는다. 외부 MTL/texture는 읽지 않고 렌더링하지 않는다.
- **OBJ의 사각형·다각형은 현재 지원하지 않는다.** `OBJ_TRIANGULATION_REQUIRED`를 반환한다. 단순 fan 분할은 오목하거나 평면이 아닌 면의 넓이·부피를 바꿀 수 있어 업로드 전 명시적인 삼각형 변환이 필요하다. 가중치 정점·곡선·점/선도 지원 범위 밖이다.
- 동일 geometry의 여러 scene 인스턴스와 transform을 적용한다. 하나의 입력을 여러 고객 품목으로 나누지는 않는다.
- 원본 좌표를 변경하거나 파일을 덮어쓰지 않는다. 정확히 같은 좌표 정점만 연결하며, 근접 정점 합치기·면 삭제·방향 수정·구멍 메우기는 하지 않는다. 삼각형 수는 원본 입력을 삼각형으로 읽은 면 수다.
- 요청 단위는 정확히 `MM`/`INCH`만 받는다. inch 입력은 좌표에 25.4를 한 번 곱한 후 계산한다. 좌표에서 단위를 추측하지 않는다.

10×20×30mm 상자의 주요 반환값:

```json
{
  "schemaVersion": "basic-measurement-v1",
  "analyzerVersion": "basic-0.1.0",
  "status": "BASIC_MEASURED",
  "inputUnit": "MM",
  "measuredTarget": "ORIGINAL",
  "bboxMm": { "x": 10, "y": 20, "z": 30 },
  "surfaceAreaMm2": 2200,
  "triangleCount": 12,
  "isWatertight": true,
  "isWindingConsistent": true,
  "volumeMm3": 6000,
  "volumeStatus": "BASIC_CHECKS_ONLY",
  "quoteReady": false,
  "unchecked": ["vertexManifold", "selfIntersection", "repair", "dfm"]
}
```

실제 반환에는 원본 SHA-256, 정점 정규화 내역, 자원 한도가 추가된다. 좌표축 기준 bbox이며 최소 회전 박스가 아니다. `isWatertight`는 **모든 모서리가 두 면에 속하는지**를 나타내고, 최종 출력 가능성·꼭짓점 매니폴드·자기교차 검사를 대신하지 않는다. [trimesh 정의](https://trimesh.org/trimesh.base.html)

**`volumeMm3`가 있더라도 아직 견적에 바로 넣지 않는다.** `BASIC_CHECKS_ONLY`는 닫힘·와인딩·단일 셸·양수 부피만 통과한 잠정 측정값이다. 107번의 추가 메시 검사와 109번 정책 판정 전까지 `quoteReady=false`다. `isManifold`, `hasSelfIntersection`, `repairStatus`, 두께·오버행·피처·공동은 거짓 기본값으로 채우지 않고 생략한다. 112번에서 이 부분 결과를 전체 DB 스키마에 그대로 저장하면 안 된다.

| volumeStatus               | volumeMm3 | 뜻                                                |
| -------------------------- | --------- | ------------------------------------------------- |
| BASIC_CHECKS_ONLY          | 양수      | 기본 검사만 통과, 자기교차 등 미검증              |
| OPEN_MESH                  | null      | 열린 모서리가 있음                                |
| INCONSISTENT_WINDING       | null      | 면 방향이 서로 일치하지 않음                      |
| MULTIPLE_SHELLS_UNVERIFIED | null      | 별도/안쪽/겹친 셸의 의미를 아직 판정하지 않음     |
| NON_POSITIVE_VOLUME        | null      | 음수·0 또는 유효하지 않은 부피, abs로 고치지 않음 |

오류는 `MeasurementError.code` 또는 CLI의 `{"status":"INVALID","error":{"code":"…"}}`로 구분한다. 파일 파싱 실패와 계산 가능한 열린 메시를 같은 상태로 취급하지 않는다.

주요 오류: `INVALID_UNIT`, `UNSUPPORTED_FORMAT`, `FILE_READ_ERROR`, `EMPTY_FILE`, `EMPTY_MESH`, `PARSE_ERROR`, `NON_FINITE_GEOMETRY`, `DEGENERATE_FACE`, `DUPLICATE_FACE`, `FILE_LIMIT_EXCEEDED`, `MESH_LIMIT_EXCEEDED`, `COORDINATE_LIMIT_EXCEEDED`, `OBJ_TRIANGULATION_REQUIRED`, `UNSUPPORTED_OBJ_VERTEX`, `UNSUPPORTED_OBJ_RECORD`, `UNSUPPORTED_GEOMETRY`.

## 자원·실행 경계

임시 구현 한도는 파일 50MiB, 삼각형 50만, 정점 150만, mm 변환 후 절대 좌표 100만mm다. 제조 가능 치수나 팀의 최종 업로드 정책이 아니다. `Limits`로 변경할 수 있으며 결과에 사용한 값을 기록한다. scene 인스턴스도 합산한다.

이 한도가 프로세스 메모리·실행 시간을 강제로 제한하지는 않는다. 파서의 메모리 증폭과 악의적인 입력을 격리할 프로세스 시간/메모리 제한, 작업 디렉터리·심볼릭 링크 정책, 재시도·점유·SHA 재사용 키는 112번에서 구현해야 한다. 외부에 이 CLI를 HTTP로 노출하지 않는다. `measure_geometry`는 검증된 메모리 내 Trimesh/Scene용 진입점이다.

## 검증 결과와 재현

- 자동 테스트 36개(측정 24개와 공식 데이터 평가기 회귀 12개): 알려진 상자 정답, STL binary/ASCII·OBJ, mm/inch 변환, 구/원통 삼각형 근사, 열린 면·뒤집힌 방향, 중복/퇴화 면, 비유한 수, 파일 한도, scene 인스턴스·변환, OBJ 음수 인덱스·외부 참조 차단, CLI 오류.
- OBJ에서 정점·면 선언이 번갈아 나올 때 라이브러리가 음수 인덱스를 최종 정점 수 기준으로 해석하는 반례를 재현했다. 각 면의 선언 시점에서 양수 인덱스로 변환하고 UV/법선 참조를 기하 계산에서 제외해, 서로 다른 면이 중복 면으로 오인되는 문제를 막았다.
- 상자 기대값은 소수점 7자리 수준, inch 길이는 9자리로 대조한다. 구/원통은 분석 공식과 비교해 상대 오차 1% 미만을 검사한다. 곡면의 삼각형 근사 오차이며 실제 제조 공차가 아니다.
- 2026-10-25 당시 제공 STL 39개: 39개 모두 파싱·기본 측정. [개별 결과](../../docs/ai/104-sample-measurements.json)에 입력 해시·수치·소스 해시·실행 수를 기록했다. 정답 metadata가 없어 정확도 점수·DFM PASS는 산출하지 않았다.
- Sonar 검토의 실제 범위와 제한은 [104번 검증 기록](../../docs/ai/104-basic-measurement.md)에 기록한다.

제공 자료를 다시 측정하려면 이 폴더에서:

```powershell
$env:PYTHONPATH='.'
.venv/Scripts/python.exe tools/measure_samples.py --shapes C:/data/shapes --output ../../tmp/104-samples-new.json
```

원래 보관 보고서를 덮어쓰지 않고 새 결과로 저장한다. 보고서는 예정·실행·파싱 성공·입력 오류·미실행·중단 여부를 구분한다. 실행 시간은 이 PC의 참고값이며 성능 보장이나 라이브러리 간 비교가 아니다.

이번 작업은 DB·Pub/Sub·NestJS·Qwen을 수정하거나 호출하지 않는다. 수리·6방향·오버행은 107, 두께 108, 정책 DFM 109, 피처 110, 공동 111, 워커 연동 112의 범위다.

## 공식 100개 데이터 회귀 시험 (2026-10-26)

공식 `orinu_ssafy_dummy_data_v1.zip`을 별도로 준비한다. ZIP·STL·CSV 원본은 저장소에 중복 추가하지 않는다. [고정 입력 manifest](tests/fixtures/official-dataset-v1.json)의 ZIP·CSV SHA-256과 100개 파일 대응을 먼저 확인한다. 원본 사용 조건은 교육·내부 이용이며 외부 공유 시 `orinu Inc. dummy data` 출처를 표시한다.

저장소 루트 PowerShell에서 실행한다. 출력 경로는 아직 없는 새 파일이어야 하며 과거 보고서를 덮어쓰지 않는다.

```powershell
$env:PYTHONPATH = (Resolve-Path AI/mesh_measurement).Path
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/evaluate_official.py --archive "$env:USERPROFILE/Downloads/orinu_ssafy_dummy_data_v1.zip" --output tmp/104-official-new-run.json
```

- CSV 길이는 mm, 부피는 cm³→mm³에 1000배, 면적은 cm²→mm²에 100배 변환한다. 백엔드의 이미 변환된 JSON을 다시 변환하지 않는다.
- 비교 기준 `csv-rounding-capped-v1-provisional`: CSV 표시 마지막 자릿수의 반 단위를 사용하되 반올림 단계는 치수 0.01mm·면적 0.001cm²·부피 0.001cm³를 상한으로 둔다. 단위 변환 후 수치 여유 0.0001을 더한다. 최대 절대 차이는 각각 0.0051mm·0.0501mm²·0.5001mm³다. 표시가 `1.0`이라고 해서 부피 수십 mm³ 차이를 허용하지 않는다. 이 기준은 시험용 제안이며 팀 합의·제조 공차가 아니다.
- 100개 모두 치수·면적·삼각형 수·모서리 닫힘·예상 부피 상태·`quoteReady=false`를 확인했다. 수치 부피 92개와 부피 보류 8개를 구분한다. 공동 SHP-089~092는 `MULTIPLE_SHELLS_UNVERIFIED`, 열린 SHP-097~100은 `OPEN_MESH` 및 `volumeMm3=null`을 요구한다. 다른 형상의 부피가 갑자기 null이 되어도 통과하지 않는다.
- **예정 100·실행 100·통과 100·실패 0·미실행 0**. [이번 전체 결과](../../docs/ai/104-official-measurements.json)에 기준값·허용 차이·실측값·파일/소스 해시를 보관했다. 통과는 위 기본 측정 회귀 조건의 일치이며 제조 정확도 100%나 DFM PASS 100건을 의미하지 않는다.
- ZIP 불일치·CSV 불일치·중간 중단은 완료로 표시하지 않고 전체 일치율을 null로 둔다. 파싱 오류도 실패 사례로 남긴다. 결과에는 실행 수·실패·미실행·완료 상태를 함께 기록한다.
- 공식 ZIP에는 OBJ가 없으므로 기존 합성 OBJ·inch·열린/손상 파일·Scene 시험을 유지한다. CSV 설계 두께/피처·기대 DFM과 측정 P01/실제 정책 판정은 이 시험에 포함하지 않는다.

측정 39개 보관 결과와 과거 Sonar 기록은 보존했다. 이번 추가 구현은 평가기·시험·문서이며 DB·정책·프롬프트·Qwen·다른 이슈의 구현을 변경하지 않는다.

## DFM 협의 후 재검토

- 104번 출력은 기본 측정 모듈의 결과다. CLI의 `INVALID`·`MeasurementError`는 모듈 로컬 표현이며 HTTP 422·파일 INVALID·작업 FAILED·검토 전이를 자동 확정하지 않는다. 입력 오류와 연산 실패의 경계, 수리 가능한 메시 오류의 경로는 107·112·BE 담당과 합의한다.
- 돌출부 부재 상태·`measurement_status` 열·부분 `analysis_jobs.SUCCEEDED`는 협의안이다. 104번에서 새 필드나 DB 저장·상태 전이를 구현하지 않는다. `minFeatureMm`·두께·공동·오버행을 0·false·PASS로 채우지 않는다.
- 공식 CSV의 빈칸·기대 DFM 정답은 런타임 측정 함수의 입력이 아니다. CSV는 별도 회귀 평가기에서만 비교 기준으로 사용한다. 측정 함수에는 파일·단위·자원 한도만 전달한다.
- ZIP을 읽을 수 없으면 `ARCHIVE_READ_ERROR`와 예정/실행/미실행 건수를 기록한다. 비유한 비교값은 실패로 남기되 보고서에 NaN 숫자를 쓰지 않는다. 기존 결과 파일 덮어쓰기와 원본 STL 변경을 막는 회귀 시험을 추가했다.
- 최신 36개 시험·100개 기본 회귀 결과: [재검토 기록](../../docs/ai/test-runs/104-20261026-review-readiness/measurements.json). 처음의 39개·100개 보고서는 각 당시 소스의 결과로 보존했다. 현재 소스와의 대응은 최신 기록을 사용한다.
