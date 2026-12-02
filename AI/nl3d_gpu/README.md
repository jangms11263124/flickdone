# 172번: 자연어 3D GPU 단계

자연어 3D 생성·형태 편집의 GPU 부분을 실행하는 Python 모듈이다. SSAFY L40S GPU 서버에서 돈다. 주고받는 값은 [213 연동 계약](../../docs/ai/213-nl3d-contract.md) 6장을, 설계 근거·검증·남은 일은 [172번 안내](../../docs/ai/172-nl3d-gpu-stage.md)를 따른다.

```text
GENERATE    영어 문장 → FLUX.2-klein 그림 → BiRefNet_HR 배경 제거 → TRELLIS.2 3D → 텍스처 굽기 → baked.glb
SHAPE_EDIT  원본 STL·OBJ → +Y 위 GLB·Blender 그림 → FLUX 그림 편집 → 배경 제거 → Alchemy3D 편집 → 굽기 → baked.glb
```

`run_job` 모듈은 작업 폴더에 `concept.png`·`baked.glb`를 만들고 기록(dict)을 돌려준다. 일 가져오기(claim)·하트비트·파일 주고받기·완료 보고는 같은 패키지의 [GPU Pull 워커(173)](../../docs/ai/173-nl3d-gpu-worker.md)가 맡는다. 생성 결과를 출력할 수 있는지는 GPU 모듈이 판단하지 않는다. CPU 단계(`AI/nl3d_cpu`)가 출력용으로 정리하고 DFM을 판정한다.

| 파일 | 내용 |
| --- | --- |
| `nl3d_gpu/pipeline.py` | 작업 하나: 단계 순서(계약 단계 이름), 산출물, 실패 기록 |
| `nl3d_gpu/host.py` | 계획 C: FLUX는 GPU에 두고 TRELLIS.2·Alchemy3D는 번갈아 올림 |
| `nl3d_gpu/loaders.py` | 세 모델을 로컬 폴더에서 오프라인으로 불러옴(RMBG 대신 PrecutAlpha, DINOv3 층 위치 수정) |
| `nl3d_gpu/cutout.py`·`cutout_sidecar.py` | BiRefNet_HR를 다른 Python에서 한 번 띄워 두고 한 줄 JSON으로 요청 |
| `nl3d_gpu/source.py` | 형태 편집 원본 → GLB, `mmPerUnit` 계산. 못 읽으면 `SOURCE_UNREADABLE` |
| `nl3d_gpu/render.py`·`blender_render.py` | 형태 편집 원본을 FLUX가 볼 그림으로(Blender Cycles) |
| `nl3d_gpu/bake.py`·`glb_bake.py` | 텍스처 굽기(nvdiffrast 없이, 30만 면·2048·nearest). 2,000만 면이 넘는 메시는 재메시 격자를 낮추고, 재메시 뒤 캐시를 비운다 |
| `nl3d_gpu/failures.py` | 계약 실패 코드와 재시도·재시작 여부 |
| `nl3d_gpu/settings.py` | 26번 묶음 설정값, 서버 경로(`NL3D_GPU_*`), torch 전 환경 변수 |
| `models.json` | 모델·소스의 revision, 라이선스, 파일 크기·sha256 |

## 시험 (GPU 없이)

모델·사이드카·Blender·굽기를 가짜로 바꿔 단계 순서, 산출물, 모델 배치, 실패 분류를 본다. 교체·정리 실패 뒤의 상태, 원점에서 먼 원본의 GLB 정밀도, 명령줄의 기록·재시작(종료 코드 75)도 본다. 저장소 루트에서 PowerShell로 실행한다.

```powershell
cd AI/nl3d_gpu
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements-dev.txt
.venv/Scripts/python.exe -m unittest discover -s tests -v
.venv/Scripts/ruff.exe check .
.venv/Scripts/ruff.exe format --check .
```

## 서버 실행

서비스 작업을 가져올 때는 `python -m nl3d_gpu.worker` 또는 `bash run_worker.sh`를 사용한다. [173 실행 절차](../../docs/ai/173-nl3d-gpu-worker.md)의 토큰·설정·점검을 먼저 준비한다. 아래 `python -m nl3d_gpu --job ...`는 기존 작업 파일 일괄 실행이며 동작을 유지했다. Pull 워커의 로그 항목과 수집용 파일(`NL3D_GPU_LOG_FILE`)은 173 문서의 "작업 로그"를 따른다.

환경은 실험 묶음 19~26에서 만든 `orinu_alchemy_c`(Python 3.12.6, CUDA 12.4)다. 고정 버전은 `requirements-gpu.txt`, 모델은 `models.json`에 있다. 가중치·캐시·결과물은 Git에 넣지 않는다.

| 환경 변수 | 값 |
| --- | --- |
| `NL3D_GPU_FLUX_DIR` | FLUX.2-klein-4B 스냅숏(`model_index.json`이 있는 폴더) |
| `NL3D_GPU_TRELLIS_DIR` | TRELLIS.2-4B 파이프라인 폴더(로컬 DINOv3 포함) |
| `NL3D_GPU_TRELLIS_SOURCE` | TRELLIS.2 소스(`trellis2` 패키지) |
| `NL3D_GPU_ALCHEMY_DIR` | Alchemy3D 가중치(`pipeline.json`) |
| `NL3D_GPU_ALCHEMY_SOURCE` | Alchemy3D 소스(`alchemy3d` 패키지) |
| `NL3D_GPU_BIREFNET_DIR` | BiRefNet_HR 스냅숏 |
| `NL3D_GPU_CUTOUT_PYTHON` | BiRefNet용 Python(transformers 4.57, 다른 환경) |
| `NL3D_GPU_BLENDER` | Blender 4.3 실행 파일 |

```bash
export CUDA_VISIBLE_DEVICES=1
python -m nl3d_gpu --job g1.json --job e1.json --out out
```

- `CUDA_VISIBLE_DEVICES`로 쓸 GPU를 꼭 정한다(SSAFY 서버는 1번). 정하지 않으면 실행하지 않는다. 공유 서버라 다른 사람의 GPU를 건드리지 않기 위해서다. Jupyter에서는 첫 셀에서 `os.environ['CUDA_VISIBLE_DEVICES'] = '1'`을 먼저 실행한다.
- 작업 파일: `{"jobId": "g1", "kind": "GENERATE", "promptEn": "A cute baby dragon figurine sitting.", "seed": 42}`. 형태 편집은 `"sourcePath"`(mm STL·OBJ)와 필요하면 `"sourceUnit": "INCH"`를 더한다.
- 모델 셋과 사이드카를 한 번 불러오고(약 2.5분) 작업을 차례로 실행한다. 결과는 `out/<jobId>/`의 `concept.png`·`baked.glb`·`job.json`이다.
- CUDA 오류가 나면 종료 코드 75로 끝난다. 다시 실행하면 `job.json`이 있는 작업은 건너뛴다.
