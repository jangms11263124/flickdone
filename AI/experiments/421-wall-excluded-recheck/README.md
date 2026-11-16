# 421 제외 관측 재확인 실험 보관

[조사 문서](../../../docs/ai/421-local-wall-excluded-recheck.md)의 결과표를 다시 실행하기 위한 **실험 코드**다. 안전 반례 때문에 운영에 채택하지 않은 방법을 보관하며, 서비스·워커는 이 폴더를 불러오지 않는다. 측정·DFM 판정·분석기 버전을 바꾸지 않는다.

## 보관한 것

| 파일                    | 내용                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------- |
| `recheck_safety.py`     | BACK·CONE·OR·AND 재확인과 합성 모양 63개 생성. 외부 입력 없이 합성 63개만 실행 가능 |
| `classify_excluded.py`  | 별도로 받은 STL의 이웃 면·반대쪽 거리·원뿔 관측을 살피는 원인 조사                  |
| `recorded-summary.json` | Claude의 2026-11-16 과거 166건 결과를 집계한 보존본. 새 실행 결과가 아님            |
| `verify_results.py`     | 지정한 묶음 전체의 사례 수·검토 수·반례 ID를 보존본과 비교                          |
| `requirements.txt`      | 기하·광선·합성 모양 결합 의존성 고정                                                |

고객 STL·고객 파일명·저장소 주소·접속 설정은 넣지 않았다. 원본 전체 JSON은 고객 파일명이 있어 넣지 않고, 수치 결과표와 합성 반례 ID만 보관했다. 실제 모델 3개는 고객 파일을 가진 담당자만 다시 실행할 수 있다. 새 결과는 저장소의 Git 제외 `tmp/`에 기록한다.

## 기준과 매개변수

- 코드 기준: develop `902b4c33b195c56b4e747510774eb3b26912f8dd`. 최초 실험 브랜치의 `2d120c54`와 이 기준의 `AI/mesh_measurement`에는 차이가 없다.
- 서비스 버전: 통합 `0.2.4`, 국소 벽 `wall-0.5.0`. 이 실험은 서비스의 수리·핀 분리·P01·반올림·전체 BE 판정을 실행하지 않고, `face_probes`로 만든 관측에 재확인 규칙을 비교한다.
- 면당 탐침 7개, 안쪽 시작 보정 `0.0001mm`, 마주 보는 면 법선 내적 `≤ -0.5`.
- 비교 정책은 스탠다드 그레이 예시인 FAIL `< 0.4mm`, WARN `< 0.6mm`로 고정한다. 다른 재질에도 같은 기준을 적용하라는 운영 정책이 아니다.
- CONE은 법선 반대쪽 40° 원뿔 안의 결정적 24방향, 방위각 간격 `2.399963`이다. 난수는 사용하지 않는다.
- `verdict(None)`을 PASS 순위로 놓는 것은 원 실험의 단순 비교 함수다. 미측정을 PASS로 저장하는 제품 규칙이 아니며 운영 판정으로 재사용하면 안 된다.
- 원 실험의 계산·합성 모양 함수는 유지하고, 가져올 때 자동 실행되지 않게 진입점을 분리했다. `--output`은 새 파일만 받으며 보존본 덮어쓰기는 거절한다.

### 합성 모양 63개

치수 단위는 모두 mm이며, 매개변수는 `synthetic()`과 모양 생성 함수에 그대로 있다.

| 종류                     | 개수 | 매개변수                                                           |
| ------------------------ | ---: | ------------------------------------------------------------------ |
| 판                       |    3 | 20×10, 두께 0.3·0.5·0.8                                            |
| 관                       |    2 | 안쪽 반지름 5, 두께 0.3·0.5, 높이 8, 단면 96분할                   |
| 칼날 블록                |    8 | 10mm 크기·길이, 각도 60·62·65·70·75·80·85·89°                      |
| 촘촘한 칼날 블록         |    4 | 각도 62·70·80·88°, 최대 모서리 길이 0.15                           |
| 블록 위 삼각 돌기        |   28 | 꼭짓점 30·45·60·65·70·80·90° × 밑변 0.3·0.5·0.8·2.0, 길이 10       |
| 촘촘한 삼각 돌기         |    9 | 꼭짓점 60·70·80° × 밑변 0.3·0.5·2.0, 최대 모서리 길이 0.15         |
| 기운 판·리브·촘촘한 리브 |    6 | 두께 0.3·0.5별 3개. 기운 판 10×6·45°, 리브 높이 3                  |
| 구·속 빈 구              |    3 | 구 반지름 10, 속 빈 구 바깥 반지름 6·두께 0.3·0.5, icosphere 5단계 |

돌기 밑판은 20×20×5이며 0.01 겹쳐 결합한다. 촘촘한 분할은 `max_iter=20`이다. 합성 `THIN`은 설계 두께/밑변이 0.6 미만인 반례용 라벨이고, `EDGE`는 칼날 형태의 비교군이다. 공식 CSV의 빈 치수는 실측 부재 증명이 아니다.

## 설치와 실행

저장소 루트에서 Python **3.12**로 실행한다. Open3D 0.19.0을 지원하는 환경이 필요하며 GPU·DB·Qwen은 쓰지 않는다.

```powershell
python -m venv tmp/421-venv
tmp/421-venv/Scripts/python.exe -m pip install -r AI/experiments/421-wall-excluded-recheck/requirements.txt
$env:PYTHONPATH = "$PWD/AI/mesh_measurement"
$env:OMP_NUM_THREADS = "2"
$env:OPENBLAS_NUM_THREADS = "2"
tmp/421-venv/Scripts/python.exe AI/experiments/421-wall-excluded-recheck/recheck_safety.py --output tmp/421-new/synthetic.json
tmp/421-venv/Scripts/python.exe AI/experiments/421-wall-excluded-recheck/verify_results.py tmp/421-new/synthetic.json --kind synthetic
```

Linux는 `Scripts/python.exe` 대신 `bin/python`을 사용하고 `PYTHONPATH`를 해당 셸 문법으로 지정한다. 매번 새 출력 경로를 쓴다.

공식 더미 ZIP을 별도로 풀면 **공식 100 + 합성 63**을 실행할 수 있다. 아래 첫 경로를 실제 CSV 경로로 바꾼다. `shapes_metadata.csv` 옆 `shapes/` 아래에 `file_name`에 적힌 파일이 있어야 한다.

```powershell
tmp/421-venv/Scripts/python.exe AI/experiments/421-wall-excluded-recheck/recheck_safety.py C:/path/to/dummy/shapes_metadata.csv --output tmp/421-new/official-synthetic.json
tmp/421-venv/Scripts/python.exe AI/experiments/421-wall-excluded-recheck/verify_results.py tmp/421-new/official-synthetic.json --kind official --kind synthetic
```

권한 있는 실제 STL은 CSV 뒤에 경로를 추가할 수 있다. 이 결과에는 입력 파일명이 남으므로 공유·커밋하지 않는다. 원인 조사만 하려면 `classify_excluded.py <로컬 STL 경로>`를 실행한다. 이 도구도 로컬 파일명·관측값을 표준 출력하므로 고객 자료처럼 관리한다.

## 확인 결과와 범위

2026-11-16 Windows Python 3.12.12에서 새 실행 **공식 100 + 합성 63 = 163건**, 약 34초. 두 묶음의 검토 수와 합성 반례 ID가 과거 보존본과 일치했다. OR·CONE의 얇은 돌기 누락 12건, BACK·AND의 누락 2건도 다시 확인했다. 이는 반례를 재현한 결과이며, 새 방법이 안전하다는 성공 판정이 아니다.

실제 STL 3개는 이번 새 실행에서 제외했다. 따라서 과거 결과표 전체 166건을 재현했다고 표시하지 않는다. 원 실험의 실제 모델 수치와 위반 건수는 [조사 문서](../../../docs/ai/421-local-wall-excluded-recheck.md)에 과거 근거로 남긴다.
