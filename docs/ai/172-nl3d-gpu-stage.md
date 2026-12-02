# 172 자연어 3D GPU 단계: 실험 코드 모듈화

작성: AI(이종원) / 2026-11-03 / Jira S15P31D110-172 / 계약: [213 연동 계약](213-nl3d-contract.md) 4.2·6장 / 코드: [`AI/nl3d_gpu`](../../AI/nl3d_gpu/README.md)

## 이번 MR의 범위

| 포함 | 제외(후속) |
| --- | --- |
| 작업 하나를 실행하는 `run_job`: 생성(GENERATE)·형태 편집(SHAPE_EDIT)의 GPU 단계, 계약 단계 이름·실패 코드·산출물 이름 | NestJS Pull(`claim`·`transfer-urls`·`heartbeat`·`complete`·`fail`)과 워커 반복 실행 → 173 |
| 계획 C 모델 배치(`ModelHost`), BiRefNet 사이드카, 형태 편집 원본 변환·`mmPerUnit` | 출력용 정리·DFM 판정 → 212(`AI/nl3d_cpu`) |
| 노트북 없이 서버에서 실행하는 명령줄(`python -m nl3d_gpu`), GPU 없는 시험 25개 | 서버 설치 스크립트(환경은 실험 묶음 19~26에서 이미 만듦) |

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
| 노트북 첫 셀에서 GPU 1번 지정 | `CUDA_VISIBLE_DEVICES`가 없으면 실행하지 않음(`chosen_gpus`) | 공유 서버에서 다른 사람이 쓰는 GPU를 건드리지 않게 한다. 사이드카·Blender도 같은 값을 물려받는다 |
| `Image.open` 파일을 열어 둔 채 사용 | 읽고 바로 닫는다 | 작업 폴더를 지우거나 다시 쓸 때 걸리지 않게 |

굽기(`glb_bake.py`)는 11/25 Sonar 정리(S107)에서 설정 인자를 `BakeOptions`로 묶었고 계산은 그대로다. Blender 렌더(`blender_render.py`)는 코드를 바꾸지 않고 서식만 맞췄다.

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
| `OUT_OF_MEMORY` | torch `OutOfMemoryError`(배경 제거 사이드카가 보낸 `code`도 그대로 유지) | true | 아니오 |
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

- GPU 없는 시험 25개(`unittest`)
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
- **서버 2차 확인(27번, 2026-11-03, L40S GPU 1, `python -m nl3d_gpu`, 코드 `3a3a2d0`):** 2건 모두 성공했다. 그 뒤에 넣은 GPU 지정 확인(`chosen_gpus`)은 모델을 불러오기 전에 값만 보는 검사라 서버에서 다시 돌리지 않았다. 26번 3차와 같은 문장·seed로 돌렸고, 결과를 CPU 단계(develop `c26a056`)로 판정까지 했다.

| 작업 | 단계 시간(이번 / 26번 3차, 초) | 모델 이동 | 합계 | CPU 단계 |
| --- | --- | --- | --- | --- |
| 생성: 아기 용 + 고리 | 그림 2.2 / 1.6 · 배경 제거 1.9 / 1.7 · 3D 25.7 / 25.5 · 굽기 26.5 / 27.5 | TRELLIS.2 올림 5.7 | 63.4 / 64.5 | PASS, 31.2 × 40.0 × 41.4mm, 최소 벽 0.869 |
| 형태 편집: 기사 STL + 왕관 | 원본 그림 2.8 / 1.7 · 그림 편집 2.6 / 2.6 · 배경 제거 0.7 / 0.7 · 3D 13.7 / 13.2 · 굽기 18.1 / 15.8 | FLUX 내림 9.1, Alchemy3D로 교체 15.5 | 64.2 / 47.2 | PASS, 29.3 × 36.5 × 60.1mm, 최소 벽 0.764(보강 1회) |

  - 생성의 `concept.png`가 26번 3차와 **바이트까지 같다**(sha256 일치). 같은 문장·seed·설정을 그대로 옮겼다는 뜻이다.
  - 형태 편집 합계가 17초 긴 것은 모델 이동 때문이다. 이번에는 생성 바로 뒤라 TRELLIS.2를 내리고 Alchemy3D를 올렸고, 26번 3차는 앞 작업도 형태 편집이라 교체가 없었다. 단계 시간은 비슷하다.
  - 고객 STL을 그대로 넘긴 형태 편집이 처음으로 끝까지 됐다. `mmPerUnit` = 60.0006(가장 긴 변 60mm ÷ 0.99999)이 CPU 단계로 넘어가 결과 높이가 60.1mm로 돌아왔다.
  - 최대 GPU 사용: 생성 굽기 36.0GiB, 형태 편집 그림 33.2GiB(FLUX + TRELLIS.2가 올라간 상태). 시작 때 모델 로드 145초(26번 145초).

## 리뷰 반영 (MR !151, 이상민)

| 지적 | 고친 것 | 시험 |
| --- | --- | --- |
| P2 원점에서 먼 원본이 GLB(float32)로 바뀌며 얇은 벽이 줄어듦(0.405 → 0.375mm) | 저장 전에 경계 상자 중심으로 옮기고, 저장한 GLB를 다시 읽어 위치 오차·꼭짓점 합쳐짐·면 퇴화를 확인한다. 어긋나면 `SOURCE_UNREADABLE`이다. `mmPerUnit`은 그대로이고, 옮긴 양(`originOffsetMm`)과 오차(`glbMaxErrorMm`)를 기록한다 | x=900m에 놓인 0.405mm 판, 중심 없이 쓴 GLB 거절 |
| P2 모델 교체 실패 뒤 `active`·`loaded`가 실제와 다름 | 교체하는 동안 `active`를 비우고, 성공한 뒤에만 정한다. 실패하면 반쯤 올라간 모델을 내린다. FLUX 이동도 같다 | 교체 OOM 뒤 다른 종류 작업 성공 |
| P2 CUDA 오류 뒤 정리·진단이 실패 기록과 재시작을 덮어씀 | CUDA 오류 뒤에는 CUDA 호출을 하지 않는다. 정리 실패는 `cleanupFailure`, 작업 뒤 GPU 조회 실패는 `gpuAfterFailure`로 따로 남긴다. 기록의 `restartWorker`로 종료 코드 75를 정한다 | 정리·조회에 예외를 주입한 시험(`test_main` 포함) |
| P3 사이드카 오류 종류가 사라짐 | 사이드카가 `code`(OUT_OF_MEMORY·CUDA_ERROR·GENERATION_FAILED)를 보낸다. 워커는 아는 코드만 `GpuFailure`로 되살리고, 모르는 코드는 예전처럼 일반 실패로 둔다 | 코드별 `transient`·재시작 |

GPU 없는 시험은 37개다. ruff 0.14.2 check·format을 통과했다. 서버 재확인은 아직 하지 않았다.

## 생성 작업도 FLUX를 RAM으로 내림 (41번, 2026-11-10)

- **문제:** 41번 GPU 시험(develop `e1f4260`, L40S GPU 1)에서 20건 중 8건이 GPU 메모리 부족으로 실패했다. 굽기 6건, 3D 세우기 2건이다.
  - 생성은 FLUX를 GPU에 둔 채 3D·굽기를 했다. 그래서 굽기 직전 PyTorch가 약 29GiB를 잡고 있었고, 여유는 13.2~13.9GiB였다.
  - 굽기 전 TRELLIS 메시가 약 1,300만 면을 넘으면 CuMesh 재메시가 메모리를 넘겼다. 실패 13.4M~24.8M면, 성공 4.7M~11.4M면.
  - CuMesh가 낸 실패는 `CUDA_ERROR`라 워커가 다시 시작하고(모델 적재 약 2.5분), NestJS가 새 seed로 다시 시도한다. Dev 시험 8건 중 2건도 굽기 무렵 `WAITING_GPU`로 되돌아갔다.
- **고친 것:** `GpuSettings.park_flux_for`에 `GENERATE`를 더했다. 형태 편집이 26번부터 쓰던 경로를 생성에도 쓴다.
  - 배경 제거 뒤 FLUX를 RAM으로 내리고, 다음 작업 시작 때 다시 올린다.
  - 이동 시간은 작업 기록의 `moves`(`flux -> cpu`, `flux -> gpu`)에 남는다. 27번 형태 편집에서 내림은 9.1초였다.
- **확인할 것(42번):** 41번 실패 작업 8건이 통과하는지, 작업당 늘어나는 시간, 굽기 중 최소 GPU 여유. GPU 없는 시험은 모델 배치만 확인했다.

## 남은 일

- 173: claim(`loaded`에 `ModelHost.loaded`) → transfer-urls로 원본 받기 → `run_job` → 결과 올리기 → complete·fail, 20초 하트비트 스레드에 `on_stage` 단계를 싣는다. GPU 워커 서비스 토큰 발급도 같이 정한다.
