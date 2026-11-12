# 212번: 자연어 3D CPU 단계

자연어 3D 생성·편집 결과를 출력할 수 있는 STL로 만드는 Python 모듈이다. 카카오 3D 분석 워커 VM(GPU 없음)에서 돈다. 주고받는 값은 [213 연동 계약](../../docs/ai/213-nl3d-contract.md)을, 설계 근거·검증·남은 일은 [212번 안내](../../docs/ai/212-nl3d-cpu-stage.md)를 따른다.

```text
입력(GPU 굽기 GLB 또는 고객 STL·OBJ) + 확정 계획
  → 계획 재검증 → 출력용 정리(격자로 닫기·공동 메우기·얇은 곳 보강·2차 보강)
  → 정밀 연산(RESIZE·HOLE·KEYRING_HOLE·KEYRING_LOOP) → result.stl·preview.glb
  → 서비스 측정 코드(AI/mesh_measurement)로 DFM 미리 판정 → 결과 또는 실패
```

이 모듈은 DB·Object Storage·Pub/Sub에 연결하지 않는다. `run_stage`가 결과 dict(계약 7.1) 또는 실패(7.2)를 돌려주고, 저장·재시도는 [CPU 워커 연결 층](../../backend/worker/README.md#자연어-3d-cpu-워커-212-2차)이 맡는다(212 2차 구현).

| 파일 | 내용 |
| --- | --- |
| `nl3d_cpu/stage.py` | 한 번 실행: 입력 읽기 → 정리 → 연산 → 판정, 계약 실패 코드 |
| `nl3d_cpu/printable.py` | 출력용 정리와 벽 두께 2차 보강 |
| `nl3d_cpu/precise_ops.py` | 정밀 연산(manifold3d 불리언) |
| `nl3d_cpu/keyring_hole.py` | 키링 구멍 자리·종류 고르기(아이핀 막힌 구멍, 납작하면 3mm 관통) |
| `nl3d_cpu/plan.py` | 계획 검증(계약 5.4) |
| `nl3d_cpu/dfm_preview.py` | `mesh_measurement` 결과를 가격 정책 `dfm_rules` 기준으로 판정 |
| `nl3d_cpu/limits.py` | 빌드 볼륨 200×125×210mm, 업로드 상한 100MiB(2,097,150면) |

## 설치·테스트

저장소 루트에서 PowerShell로 실행한다. 테스트는 `AI/mesh_measurement`를 자동으로 경로에 넣는다.

```powershell
cd AI/nl3d_cpu
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements-dev.txt
.venv/Scripts/python.exe -m unittest discover -s tests -v
.venv/Scripts/ruff.exe check .
.venv/Scripts/ruff.exe format --check .
```

Python 3.11(Windows)에서 검증했다. 측정 모듈과 같이 Open3D 0.19.0을 쓰므로 Python 3.13은 쓸 수 없다. 새 의존성은 scikit-image 0.26.0(BSD-3-Clause)과 manifold3d 3.5.4(Apache-2.0)이다.

## 한 건 실행

```powershell
$env:PYTHONPATH = "..\mesh_measurement"
.venv/Scripts/python.exe -m nl3d_cpu --source baked.glb --kind GPU_BAKED --plan plan.json --max-dimension-mm 40 --out out
```

- `--kind GPU_BAKED`: GPU 워커의 `baked.glb`(glTF, +Y 위). 생성(`GENERATE`)은 `--max-dimension-mm`로 크기를 정한다. 형태 편집(`SHAPE_EDIT`)은 원본 배율 `--mm-per-unit`이 필요하다.
- `--kind UPLOAD`: 고객 STL·OBJ와 `--unit MM|INCH`. 정밀 편집만 받는다.
- `out/stage.json`에 결과 또는 실패를 쓰고, 결과면 종료 코드 0, 계약 실패면 2다.
