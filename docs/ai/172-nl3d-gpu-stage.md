# 172 자연어 3D GPU 단계: 실험 코드 모듈화

작성: AI(이종원) / 2026-11-03 / Jira S15P31D110-172 / 계약: [213 연동 계약](213-nl3d-contract.md) 4.2·6장 / 코드: [`AI/nl3d_gpu`](../../AI/nl3d_gpu/README.md)

## 이번 MR의 범위

| 포함 | 제외(후속) |
| --- | --- |
| 작업 하나를 실행하는 `run_job`: 생성(GENERATE)·형태 편집(SHAPE_EDIT)의 GPU 단계, 계약 단계 이름·실패 코드·산출물 이름 | NestJS Pull(`claim`·`transfer-urls`·`heartbeat`·`complete`·`fail`)과 워커 반복 실행 → 173 |
| 계획 C 모델 배치(`ModelHost`), BiRefNet 사이드카, 형태 편집 원본 변환·`mmPerUnit` | 출력용 정리·DFM 판정 → 212(`AI/nl3d_cpu`) |
| 노트북 없이 서버에서 실행하는 명령줄(`python -m nl3d_gpu`), GPU 없는 시험 24개 | 서버 설치 스크립트(환경은 실험 묶음 19~26에서 이미 만듦) |

바탕은 실험 묶음 26(GPU 워커 실행 코어)이다. L40S에서 2차·3차 실행 모두 6건씩, 12건 모두 성공한 코드다(작업당 GPU 44~97초). 노트북 셀과 서버 경로에 묶인 부분만 바꾸고 처리 내용은 그대로 옮겼다.

## 실험 코드에서 바꾼 것

| 실험 묶음 26 | 이 모듈 | 이유 |
| --- | --- | --- |
| 서버 경로를 `commercial_manifest.json`·`r22_setup`에서 계산 | `NL3D_GPU_*` 환경 변수(`GpuPaths`). 없으면 빠진 이름을 모두 알려 준다 | 서버마다 모델 위치가 다르다. 인프라 배포(11/11)에서 값만 넣는다 |
| `run.json`의 작업 목록, 셀에서 실행 | `GpuJob`(jobId·kind·promptEn·seed·sourcePath) 하나씩, `run_job`이 기록을 돌려줌 | 173 워커가 claim 응답으로 `GpuJob`을 만들어 부른다 |
| 형태 편집 원본은 23번에서 미리 만든 GLB, 배율은 23번 기록에서 읽음 | 고객 STL·OBJ(mm·inch)를 받아 그 자리에서 +Y 위 GLB와 `mmPerUnit`을 만든다 | 운영에서는 고객이 올린 파일이나 이전 결과 STL이 원본이다 |
| 모델 로더가 `ModelHost` 안에 고정 | 로더를 넘겨받는다(`server_loaders`) | 가짜 모델로 배치·교체를 시험한다 |
| 실패 코드 `GENERATION_FAILED`·`OUT_OF_MEMORY`·`CUDA_ERROR` | 계약의 4개 코드 + `transient`·`restartWorker` | `fail` API에 그대로 보낸다 |
| torch 전 환경 변수를 노트북 첫 셀에서 설정 | `RUNTIME_ENV`를 명령줄이 먼저 설정 | 어텐션·희소 합성곱 백엔드와 메모리 설정이 빠지면 결과·메모리가 달라진다 |
| Blender 경로 `BLENDER_PATH`를 노트북 환경에서 넣어 줌 | `load_alchemy`가 `NL3D_GPU_BLENDER`로 직접 설정 | Alchemy3D가 import될 때 이 값을 확인하고, 원본을 읽을 때 Blender를 실행한다. 서버 1차 확인에서 이 값이 없어 모델 로드 중 멈췄다 |
| `Image.open` 파일을 열어 둔 채 사용 | 읽고 바로 닫는다 | 작업 폴더를 지우거나 다시 쓸 때 걸리지 않게 |

굽기(`glb_bake.py`)와 Blender 렌더(`blender_render.py`)는 코드를 바꾸지 않고 서식만 맞췄다.

## 계약과의 대응

| 계약 | 이 모듈 |
| --- | --- |
| 4.2 단계 | GENERATE: `GENERATING_IMAGE` → `REMOVING_BACKGROUND` → `BUILDING_3D` → `BAKING`. SHAPE_EDIT: `RENDERING_SOURCE` → `EDITING_IMAGE` → `REMOVING_BACKGROUND` → `EDITING_3D` → `BAKING`. 단계가 시작될 때 `on_stage(이름)`을 부른다(173이 하트비트에 실어 보냄). `DOWNLOADING_SOURCE`·`UPLOADING_RESULT`는 워커 몫 |
| 6.1 산출물 | 작업 폴더의 `baked.glb`·`concept.png`(`OUTPUT_FILES`). 둘 중 하나라도 없거나 0바이트면 성공으로 보지 않는다 |
| 6.1 `complete` | `gpuOutput = { seed, files, mmPerUnit? }`. `mmPerUnit` = 원본 가장 긴 변(mm) ÷ 0.99999(형태 편집만) |
| 6.1 `fail` | 아래 표 |

| 실패 코드 | 언제 | `transient` | 워커 재시작 |
| --- | --- | --- | --- |
| `SOURCE_UNREADABLE` | 원본을 못 읽음, 면 없음, NaN 좌표, 크기 0 | false | 아니오 |
| `OUT_OF_MEMORY` | torch `OutOfMemoryError` | true | 아니오 |
| `CUDA_ERROR` | "CUDA error"가 담긴 오류, 배경 제거 사이드카 종료 | true | **예** (종료 코드 75) |
| `GENERATION_FAILED` | 그 밖의 모든 오류(전경 없음, 결과 파일 없음 등) | false | 아니오 |

- `CUDA_ERROR`는 PyTorch 밖(CuMesh)에서 나면 CUDA 컨텍스트가 망가져, 26번 1차에서 다음 작업이 0.17초 만에 같이 실패했다. 그래서 그 작업을 보고하고 프로세스를 새로 띄운다.
- `GENERATION_FAILED`를 `transient: false`로 둔 이유: 코드·입력 문제라면 같은 GPU 시간을 세 번 쓰게 된다. 고객은 `retryable: true`로 다시 접수할 수 있고, 새 접수는 seed가 바뀐다. 26번에서 seed에 따라 성공이 갈린 사례(ref06, 4개 중 1개)가 있어 리뷰에서 다시 정할 수 있다.

## 원본을 덮어쓰지 않는 규칙

- 형태 편집 원본은 읽기만 하고, 변환 결과는 작업 폴더의 `edit_source.glb`에 쓴다. 같은 경로를 주면 거절한다.
- 작업 폴더에는 `concept.png`(FLUX 그림), `reference.png`(배경 제거본), `edit_source.glb`·`source_view.png`(형태 편집 원본 변환·그림), `baked.glb`(결과)를 따로 둔다. 배경 제거도 원본과 같은 경로를 주면 거절한다.
- 특정 용 모델의 좌표·부품 번호 같은 사례별 값은 쓰지 않는다. 사례마다 다른 값은 문장·seed·원본 파일뿐이다.

## 재현 정보

- 모델: `AI/nl3d_gpu/models.json`. FLUX.2-klein-4B, BiRefNet_HR, TRELLIS.2-4B, Alchemy3D, DINOv3의 저장소·revision·표기 라이선스·파일 크기·sha256. BiRefNet은 사이드카가 시작할 때 이 값으로 파일을 확인한다.
- 소스: TRELLIS.2 `75fbf018…`(MIT), Alchemy3D `0d74142b…`. Alchemy3D **소스** 라이선스는 기록에서 확인하지 못해 `models.json`에 "확인 필요"로 적었다(가중치는 Apache-2.0 표기).
- DINOv3는 Meta 자체 약관(gated)이다. 상업 이용 조건은 아직 남은 확인 항목이다(실험 묶음 20).
- 쓰지 않는 것: nvdiffrast·nvdiffrec(비상업 라이선스), plyfile(GPL-3.0), 영상 출력.
- 환경: `requirements-gpu.txt`. 설정값: `GpuSettings`(26번과 같음).

## 검증

- GPU 없는 시험 24개(`unittest`)
  - 단계 순서와 산출물
  - 형태 편집 배율(mm·inch)과 축 변환
  - 원본 파일 불변
  - 모델 배치(FLUX 내림·복귀, TRELLIS.2·Alchemy3D 교체)
  - 실패 4종의 코드·`transient`·재시작
  - 결과 파일이 없을 때의 실패
  - 사이드카 통신(정상·오류·종료·시작 실패)과 BiRefNet 파일 확인
  - 환경 변수 누락 안내
- ruff check·format을 통과했다.
- 서버 1차 확인(27번): FLUX·TRELLIS.2는 불러왔고, Alchemy3D를 불러오다 `BLENDER_PATH`가 없어 멈췄다. 고친 뒤 같은 상황을 재현하는 시험(`test_loaders`)을 넣었다.
- **서버 실행 확인은 아직이다.** 같은 서버에서 26번 묶음의 생성 1건과 형태 편집 1건을 이 모듈로 다시 돌려 단계 시간과 결과를 비교한다.

## 남은 일

- 서버에서 `python -m nl3d_gpu`로 생성·형태 편집을 1건씩 돌린다(위 검증).
- 173: claim(`loaded`에 `ModelHost.loaded`) → transfer-urls로 원본 받기 → `run_job` → 결과 올리기 → complete·fail, 20초 하트비트 스레드에 `on_stage` 단계를 싣는다. GPU 워커 서비스 토큰 발급도 같이 정한다.
