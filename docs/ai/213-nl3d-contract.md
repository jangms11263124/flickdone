# 213 자연어 3D 생성·편집 연동 계약 (v0.2 초안)

이 문서는 Jira S15P31D110-213의 산출물이다. 자연어 3D 생성·편집 기능에서 NestJS, AI 서버(FastAPI), GPU 워커가 주고받는 값과 책임을 정한다. 백엔드·프론트·인프라 담당이 검토한 뒤 v1로 확정한다.

- 구현 이슈: S15P31D110-212(FastAPI CPU 단계), S15P31D110-177(해석), S15P31D110-178(GPU 워커)
- 범위: 자연어로 새 모델 생성, 올린 STL·OBJ의 형태 편집, 정밀 편집(크기 맞추기·구멍 뚫기·키링 고리)
- 범위 밖: 색 바꾸기. 출력은 단색 레진이고 색은 재질 선택에서 정한다. 텍스처는 미리보기에만 쓴다.
- 기준 인프라: 카카오클라우드 개발·QA 환경 요구 사양 + SSAFY GPU 서버(L40S)

## 1. 실행 위치와 흐름

| 구성 | 위치 | 하는 일 | 바깥 연결 |
| --- | --- | --- | --- |
| NestJS(API) | 카카오 VPC 공개 서브넷 Web/API VM | 사용자 API, `model_jobs` 상태, 결과를 MODEL 파일로 등록, GPU 워커용 내부 API | 고객 HTTPS, GPU 워커 HTTPS |
| AI 서버(FastAPI) | 카카오 VPC 비공개 서브넷 3D 분석 워커 VM(4 vCPU·16GB, GPU 없음) | 해석(기업 Qwen), CPU 단계(출력용 정리·정밀 연산·2차 보강·DFM 미리 판정) | 기업 Qwen(NAT), Pub/Sub, Object Storage, PostgreSQL |
| GPU 워커(Python) | SSAFY GPU 서버 L40S(들어오는 연결 불가) | 생성(FLUX → BiRefNet → TRELLIS.2 → 굽기), 형태 편집(FLUX → BiRefNet → Alchemy3D → 굽기) | NestJS 공개 HTTPS로 작업 Pull, Object Storage 서명 URL. DB·기업 Qwen 연결 없음 |

```text
① 해석  고객 → NestJS ──HTTP(VPC 안)──▶ FastAPI POST /v1/interpretations ──NAT──▶ 기업 Qwen
② 작업  NestJS: 고객이 확정한 계획으로 model_jobs 생성
         ├ 생성형 단계 있음 → WAITING_GPU
         │    GPU 워커 ──HTTPS Pull──▶ NestJS /internal/gpu/jobs/claim
         │    → 서명 URL로 원본 받기 → 모델 실행·굽기 → 결과를 서명 URL로 올림 → complete
         └ 생성형 단계 끝 또는 정밀 편집만 → NestJS가 Pub/Sub "CPU 단계" 발행 → WAITING_CPU
              FastAPI Pull → 출력용 정리·정밀 연산·2차 보강·DFM 미리 판정
              → result.stl·preview.glb 업로드, model_jobs 결과 저장
③ 결과  고객이 "이걸로 견적 받기" → NestJS가 result.stl을 새 MODEL 파일(MM)로 등록 → 기존 분석·견적·주문
```

- 기업 Qwen에는 카카오 VPC(NAT)에서만 닿는다. 해석은 FastAPI에서 끝내고, GPU 워커는 확정된 영어 프롬프트만 받는다.
- 고객 화면은 지금처럼 NestJS에 2초 간격으로 상태를 묻는다.
- AI 서버와 GPU 워커는 회원·견적·파일 소유를 모른다. 소유 확인과 기록은 NestJS가 한다.
- FastAPI의 Pub/Sub 소비·점유·재시도는 형상 분석 워커(`backend/worker/analysis_worker`, BE160)의 방식을 재사용한다.
- FastAPI는 같은 VM의 형상 분석과 자원을 나눠 쓰므로 CPU 단계는 한 번에 1건만 처리한다.

## 2. 공통 규칙

| 항목 | 규칙 |
| --- | --- |
| 형식 | JSON, 필드는 camelCase, enum은 UPPER_SNAKE_CASE |
| FastAPI 인증 | `Authorization: Bearer <AI 서버 서비스 토큰>`. 없거나 틀리면 `401 UNAUTHORIZED` |
| 에러 | `{ "error": { "code": "...", "message": "...", "details": {} } }`. 내부 오류는 `500 INTERNAL_ERROR`로 내용을 숨긴다 |
| 단위 | 길이 mm, 부피 mm³, 시간 초, 일시 ISO 8601 UTC |
| 좌표 | 원본 파일 좌표를 그대로 쓴다. +Z가 위다. 면 이름은 바운딩 박스 기준(5.3) |
| 고객 문구 | `summaryKo`, `questionsKo`, `message`는 한국어다. 화면에 그대로 써도 된다 |

설정 키(값은 `.env`에만 둔다)

| 위치 | 키 |
| --- | --- |
| NestJS | `AI_SERVER_BASE_URL`, `AI_SERVER_TOKEN`, `GPU_WORKER_TOKEN` |
| AI 서버 | `AI_SERVER_TOKEN`, `QWEN_BASE_URL`, `QWEN_API_KEY`, `QWEN_MODEL` |
| GPU 워커 | `NEST_API_BASE_URL`, `GPU_WORKER_TOKEN` |

## 3. 해석 — `POST /v1/interpretations` (NestJS → FastAPI)

고객 문장을 계획으로 바꾼다. 저장하지 않고 상태도 없어 다시 보내도 된다.

요청

```json
{
  "text": "윗면 가운데에 지름 5mm 구멍 뚫어 줘",
  "source": { "format": "STL", "unit": "MM", "bboxMm": { "x": 40.0, "y": 20.0, "z": 30.0 } },
  "locale": "ko"
}
```

| 필드 | 필수 | 설명 |
| --- | --- | --- |
| `text` | O | 고객 문장, 1~500자 |
| `source` | 편집이면 O | `format`(`STL`·`OBJ`), `unit`(`MM`·`INCH`), `bboxMm`(기존 파일 분석 결과, mm). 생성이면 `null` |
| `locale` | | `ko`(기본)·`en` |

응답 `200`

```json
{
  "interpretationId": "int_3fQ9",
  "kind": "GENERATE",
  "summaryKo": "아기 용 피규어를 새로 만들고, 가장 긴 변을 40mm로 맞춘 뒤 위쪽에 키링 고리(구멍 4mm)를 답니다.",
  "plan": {
    "generative": { "mode": "GENERATE", "promptEn": "A cute baby dragon figurine sitting with folded wings.", "subject": "baby dragon figurine" },
    "operations": [
      { "op": "RESIZE", "axis": "LONGEST", "targetMm": 40.0, "keepProportions": true },
      { "op": "KEYRING_LOOP", "holeDiameterMm": 4.0, "bandThicknessMm": 2.0 }
    ]
  },
  "questionsKo": [],
  "warnings": [{ "code": "DIMENSIONS_APPROXIMATE", "message": "생성 모델의 세부 치수는 정확하지 않을 수 있어요. 전체 크기와 고리는 정확히 맞춥니다." }]
}
```

| `kind` | 뜻 | `plan` |
| --- | --- | --- |
| `GENERATE` | 새로 만든다(원본 없음) | `generative.mode = GENERATE`, 선택적 `operations` |
| `SHAPE_EDIT` | 원본 형태를 생성형으로 고친다("날개를 펴 줘") | `generative.mode = SHAPE_EDIT`, 선택적 `operations` |
| `PRECISE_EDIT` | 정해진 연산만 쓴다("높이 40mm", "지름 5mm 구멍") | `generative = null`, `operations` 1개 이상 |
| `NEEDS_CLARIFICATION` | 정보가 모자라다 | `plan = null`, `questionsKo`에 질문 1~3개 |
| `UNSUPPORTED` | 하지 않는 요청 | `plan = null`, `warnings[0].code`에 이유 |

| `UNSUPPORTED` 이유 코드 | 언제 | 안내 문구 예 |
| --- | --- | --- |
| `COLOR_IS_MATERIAL` | 색·무늬 변경 | "출력물 색은 재질 선택에서 정해요." |
| `ORDER_OPTION` | 수량·재질·후공정·납기 | "수량·재질은 제작 설정에서 고를 수 있어요." |
| `OUT_OF_SCOPE` | 3D 모델과 무관한 요청 | |

- `interpretationId`는 로그 추적용이다. 작업에 함께 저장하면 기록이 이어진다.
- NestJS는 20초를 기다린다. 넘으면 고객에게 다시 시도하라고 안내한다.
- 에러: `400 VALIDATION_FAILED`, `401 UNAUTHORIZED`, `503 AI_UNAVAILABLE`(기업 Qwen 실패·시간 초과, `Retry-After`)

### 3.1 고객이 고친 계획 검증 — `POST /v1/plans/validate` (제안)

고객이 화면에서 수치를 고치면 NestJS는 작업을 만들기 전에 이 API로 5.4 규칙을 확인한다. 규칙을 FastAPI 한 곳에만 두기 위한 제안이다(C9).

- 요청: `{ "plan": { ... }, "source": { ... } }` (3장과 같은 형식)
- 응답: `200 { "valid": true }` 또는 `400 VALIDATION_FAILED`, `details.fields[].path`는 `plan.operations.1.diameterMm` 형식
- CPU 단계도 같은 규칙으로 다시 검증하고, 어기면 `PLAN_INVALID`로 실패한다(7.2).

### 3.2 `GET /v1/health`

```json
{ "status": "OK", "qwen": "OK", "cpuStage": { "running": false } }
```

## 4. 작업 테이블 `model_jobs` (NestJS 소유)

필드 후보다. 이름과 저장 방식은 백엔드 담당이 정한다.

| 필드 | 내용 |
| --- | --- |
| `publicId` | `mjb_…`. 고객 API와 멱등성 키 |
| `ownerType`·`ownerId` | 기존 회원·비회원 소유 규칙 |
| `interpretationId` | 추적용 |
| `plan` | 고객이 확정한 계획(3장 형식, JSON) |
| `output` | `maxDimensionMm`(생성이면 필수, 5~200), `minWallMm`(기본 0.6, 재질을 골랐으면 그 재질의 `min_wall_mm`, 0.4~2.0) |
| `sourceFileId` | 편집이면 원본 MODEL 파일 |
| `status` | 아래 상태 표 |
| `stage` | 진행 단계(4.2) |
| `gpuAttempt`·`cpuAttempt` | 시도 ID, 점유 기한, 하트비트 |
| `gpuOutputKeys` | GPU 단계 결과 키: `raw.glb`, `baked.glb`(CPU 단계 입력), `concept.png` |
| `result` | 7.1 형식 |
| `failure` | 7.2 형식 |
| `resultFileId` | 고객이 확정한 뒤 등록한 MODEL 파일 |

### 4.1 상태

| `status` | 뜻 | 다음 |
| --- | --- | --- |
| `WAITING_GPU` | 생성형 단계 대기. 계획에 `generative`가 있으면 여기서 시작한다 | `GPU_RUNNING` |
| `GPU_RUNNING` | GPU 워커가 점유함 | `WAITING_CPU`, `FAILED` |
| `WAITING_CPU` | Pub/Sub 발행됨. 정밀 편집만이면 여기서 시작한다 | `CPU_RUNNING` |
| `CPU_RUNNING` | FastAPI가 점유함 | `SUCCEEDED`, `FAILED` |
| `SUCCEEDED`·`FAILED`·`CANCELED` | 끝 | |

- 고객 취소는 NestJS가 `CANCELED`로 바꾼다. GPU 워커는 하트비트 응답으로, FastAPI는 결과 저장 직전 상태 확인으로 취소를 알고 멈춘다.
- 생성·형태 편집 작업은 전체 10분을 넘으면 `TIMEOUT`으로 실패한다.

### 4.2 `stage` (화면 진행 문구용)

`DOWNLOADING_SOURCE` · `GENERATING_IMAGE` · `EDITING_IMAGE` · `REMOVING_BACKGROUND` · `BUILDING_3D` · `EDITING_3D` · `MAKING_PRINTABLE` · `APPLYING_OPERATIONS` · `CHECKING_DFM` · `UPLOADING_RESULT`

## 5. 정밀 연산

### 5.1 연산 목록

| `op` | 필드 | 동작 |
| --- | --- | --- |
| `RESIZE` | `axis`(`X`·`Y`·`Z`·`LONGEST`), `targetMm`, `keepProportions`(기본 `true`) | 지정한 축 길이를 `targetMm`로 맞춘다. `false`면 그 축만 바꾼다 |
| `HOLE` | `face`, `diameterMm`, `depthMm` 또는 `through: true`, `offsetMm: { u, v }`(기본 면 가운데) | 지정한 면에서 안쪽으로 원기둥을 빼낸다 |
| `KEYRING_LOOP` | `holeDiameterMm`(기본 4.0), `bandThicknessMm`(기본 2.0), `face`(기본 `TOP`) | 그 면 쪽 바깥 지점에 고리를 붙여 한 덩어리로 만든다 |

- 한 작업에 연산은 최대 5개이고 순서대로 적용한다. 수치는 연산 직전 형상 기준이다.
- `RESIZE`·`HOLE`·`KEYRING_LOOP`의 지정 수치는 ±0.1mm 안으로 맞춘다.
- 생성형 단계로 만든 형상의 세부 치수는 약속하지 않고 `DIMENSIONS_APPROXIMATE` 경고를 붙인다.

### 5.2 처리 순서

생성형 단계(GPU) → 출력용 정리 → 크기 맞춤(`output.maxDimensionMm` 또는 `RESIZE`) → 정밀 연산 → 2차 보강 → DFM 미리 판정

### 5.3 면 이름과 `offsetMm`

바운딩 박스 기준이다. `u`, `v`는 면 가운데에서 잰 mm 거리다.

| `face` | 면 | `u` | `v` |
| --- | --- | --- | --- |
| `TOP` | +Z | +X | +Y |
| `BOTTOM` | −Z | +X | −Y |
| `FRONT` | −Y | +X | +Z |
| `BACK` | +Y | −X | +Z |
| `RIGHT` | +X | +Y | +Z |
| `LEFT` | −X | −Y | +Z |

구멍 깊이는 그 면 방향에서 표면을 처음 만나는 점부터 잰다. 표면을 만나지 못하면 `OPERATION_FAILED`다.

### 5.4 검증 범위

| 항목 | 범위 |
| --- | --- |
| `targetMm` | 1~210, 결과가 빌드 볼륨(200×125×210, 회전 허용) 안 |
| `diameterMm` | 0.8~50, 그 면 크기보다 작음 |
| `depthMm` | 0.5 이상, 그 축 길이 이하 |
| `holeDiameterMm` | 2~10 |
| `bandThicknessMm` | 1.0~5.0 |
| `promptEn` | 영어 4~80단어 |

## 6. 두 워커의 경계

### 6.1 GPU 워커 (SSAFY L40S)

들어오는 연결이 안 되므로 NestJS 공개 주소의 내부 API를 워커 전용 토큰으로 부른다(인증 범위는 C8).

| 메서드·경로 | 하는 일 |
| --- | --- |
| `POST /internal/gpu/jobs/claim` | `WAITING_GPU` 작업 하나를 점유한다. 없으면 `204` |
| `POST /internal/gpu/jobs/{id}/transfer-urls` | 원본 GET, 결과 PUT 서명 URL을 받는다 |
| `POST /internal/gpu/jobs/{id}/heartbeat` | 점유 기한을 늘린다. 응답에 취소 여부를 싣는다 |
| `POST /internal/gpu/jobs/{id}/complete` | 결과 키를 보고한다. NestJS가 `WAITING_CPU`로 바꾸고 Pub/Sub를 발행한다 |
| `POST /internal/gpu/jobs/{id}/fail` | 실패를 보고한다(7.2 코드) |

- 받는 것: `attemptId`, `plan.generative`(영어 프롬프트, 모드), `seed`, 편집이면 원본 형식.
- 하는 일: 모델 실행 → 굽기 → `raw.glb`·`baked.glb`·`concept.png` 업로드 → `complete`.
- 출력용 정리와 판정은 하지 않는다.
- 모델 배치: FLUX는 GPU에 상주시키고 TRELLIS.2와 Alchemy3D는 작업 종류가 바뀔 때만 GPU와 RAM 사이에서 교체한다. 세 모델을 한꺼번에 올리면 L40S 메모리가 모자란다.
- 동시 처리는 1건이다. 점유가 끊기면 NestJS가 기한 후 다시 `WAITING_GPU`로 돌리고, 정한 횟수를 넘으면 `WORKER_LOST`로 실패시킨다.

### 6.2 FastAPI CPU 단계 (분석 워커 VM)

- 받는 방식: Pub/Sub 메시지 `{ "jobPublicId": "mjb_…", "attemptId": "…" }`. 내용은 DB의 `model_jobs`와 대조하고 메시지만 믿지 않는다(BE160과 같은 규칙).
- 입력: `baked.glb`(생성·형태 편집) 또는 원본 파일(정밀 편집만).
- 처리: 5.2 순서. DFM 미리 판정은 서비스 측정 코드(`AI/mesh_measurement`)와 `dfm_rules`를 쓴다.
- 결과: `result.stl`·`preview.glb`를 Object Storage에 올리고 `model_jobs.result`와 상태를 짧은 트랜잭션으로 저장한다. NestJS에 완료를 알리는 방식은 C3.
- 동시 처리 1건. 형상 분석과 같은 VM이라 CPU·메모리 제한을 함께 정한다.

## 7. 결과와 실패 형식

### 7.1 `result`

```json
{
  "files": [
    { "name": "result.stl", "role": "PRINT", "key": "model-jobs/mjb_7Hk2Qa/result.stl", "contentType": "model/stl", "sizeBytes": 8123456, "sha256": "…" },
    { "name": "preview.glb", "role": "PREVIEW", "key": "model-jobs/mjb_7Hk2Qa/preview.glb", "contentType": "model/gltf-binary", "sizeBytes": 11534336, "sha256": "…" },
    { "name": "concept.png", "role": "CONCEPT_IMAGE", "key": "model-jobs/mjb_7Hk2Qa/concept.png", "contentType": "image/png", "sizeBytes": 812345, "sha256": "…" }
  ],
  "mesh": { "bboxMm": { "x": 26.1, "y": 22.4, "z": 40.0 }, "volumeMm3": 9120.5, "triangleCount": 300000, "isWatertight": true, "components": 1 },
  "appliedPlan": { "generative": {}, "operations": [] },
  "dfmPreview": {
    "verdict": "WARN",
    "unmeasured": ["MIN_FEATURE"],
    "checks": [
      { "ruleCode": "BUILD_VOLUME", "verdict": "PASS", "autoFixed": false },
      { "ruleCode": "MESH_ERROR", "verdict": "PASS", "autoFixed": true },
      { "ruleCode": "MIN_WALL", "verdict": "PASS", "measured": 0.62, "threshold": 0.6, "autoFixed": true },
      { "ruleCode": "MIN_FEATURE", "verdict": "UNMEASURED", "threshold": 0.3, "autoFixed": false },
      { "ruleCode": "ENCLOSED_CAVITY", "verdict": "PASS", "autoFixed": true },
      { "ruleCode": "OVERHANG", "verdict": "WARN", "measured": 0.36, "threshold": 0.3, "autoFixed": false }
    ]
  },
  "warnings": [{ "code": "THICKENED", "message": "0.6mm보다 얇은 부분을 출력할 수 있게 두껍게 만들었어요." }],
  "timingSeconds": { "queue": 0.4, "generative": 48.8, "operations": 1.2, "printable": 6.3, "total": 58.1 }
}
```

- `result.stl`: 바이너리 STL, mm, 수밀. 출력·견적에는 이 파일만 쓴다. NestJS는 새 MODEL 파일(단위 `MM`)로 등록하고, 원본이 있으면 부모로 기록한다(덮어쓰지 않음).
- `result.stl`은 업로드 상한(100MiB = 2,097,150면)을 넘지 않는다. 보통 30만 면, 약 15MB다.
- `preview.glb`: 화면 미리보기용. 생성·형태 편집이면 텍스처가 있고 정밀 편집이면 회색이다. 텍스처 색은 출력물 색이 아니다.
- `concept.png`: 생성·형태 편집에서 만든 2D 그림. 정밀 편집에는 없다.
- `mesh`는 AI 서버 측정값이다. 견적은 등록 후 NestJS의 기존 분석 결과를 쓴다.
- `dfmPreview`는 서비스 DFM과 같은 규칙 코드·기준(`pricing_policy` `dfm_rules`)으로 미리 판정한 값이다.
  - `autoFixed: true`는 AI 서버가 고친 항목이다.
  - 최종 판정은 등록 후 NestJS DFM이 한다. 화면은 이 값으로 출력 가능 여부를 미리 보여 줄 수 있다.
  - `FAIL`인 결과는 만들지 않는다. 고칠 수 없으면 작업이 실패한다.
  - `UNMEASURED`는 측정이 끝나지 않은 규칙이다. `unmeasured`에 모으고 `note`에 이유를 적는다. 전체 `verdict`는 측정한 규칙만으로 정하며 미측정을 PASS로 추정하지 않는다.
  - `MIN_FEATURE`는 서비스와 같은 미세 피처 측정(110, `AI/mesh_measurement` `feature_analysis`)의 `measurementStatus.minFeatureMm`을 NestJS(`min-feature-measurement.ts`)처럼 읽는다. `MEASURED`일 때만 `min_feature_warn_mm`(0.3mm) 미만을 WARN으로 판정하고, `NOT_RUN`·`FAILED`·부재 후보(`NONE_DETECTED`, 승인은 NestJS)는 `UNMEASURED`다. 현재 110(`feature-0.2.2`)은 전체 최소값을 확정하지 않으므로 일부 관측에서 얇은 핀이 보여도 `UNMEASURED`다. CPU 단계는 미세 피처를 고치지 않아 `autoFixed`는 항상 `false`다.

| 경고 코드 | 뜻 |
| --- | --- |
| `REMESHED` | 다시 만들어 세부가 줄었을 수 있음 |
| `THICKENED` | 얇은 부분을 두껍게 함 |
| `SCALED_TO_FIT` | 장비 크기에 맞게 줄임 |
| `LOOSE_PARTS_REMOVED` | 떨어진 작은 조각을 지움 |
| `MULTIPLE_PARTS` | 떨어진 부분이 따로 출력됨 |
| `DIMENSIONS_APPROXIMATE` | 생성형 단계의 세부 치수는 정확하지 않음 |

### 7.2 `failure`

```json
{ "code": "NOT_REPAIRABLE", "message": "출력 가능한 형태로 고치지 못했어요. 문장을 바꿔 다시 시도해 주세요.", "retryable": true, "details": {} }
```

| `code` | 뜻 | `retryable` |
| --- | --- | --- |
| `SOURCE_UNREADABLE` | 원본을 읽지 못함(파싱 실패, 빈 메시) | false |
| `PLAN_INVALID` | 계획이 5.4 규칙을 어김. `details.fields` | false |
| `OPERATION_FAILED` | 정밀 연산 실패(예: 구멍이 물체를 벗어남). `details.operationIndex` | false |
| `NOT_REPAIRABLE` | 수밀로 만들지 못함, 또는 DFM FAIL 항목을 고치지 못함 | true |
| `OUT_OF_BUILD_VOLUME` | 결과가 빌드 볼륨을 넘음. `RESIZE`로 직접 키운 경우만이고, 생성형 결과는 자동으로 줄인다 | false |
| `OUTPUT_TOO_LARGE` | 결과 STL이 100MiB를 넘음 | false |
| `GENERATION_FAILED` | 생성 모델 오류 | true |
| `TIMEOUT` | 10분 초과 | true |
| `WORKER_LOST` | 워커가 끊겨 복구하지 못함 | true |

`retryable: true`이면 NestJS가 같은 계획으로 새 작업을 만들 수 있다. seed는 GPU 워커가 바꾼다.

## 8. NestJS 사용자 API 제안

이름과 권한은 백엔드 담당이 기존 규칙에 맞춰 정한다.

| 메서드·경로 | 하는 일 |
| --- | --- |
| `POST /api/v1/model-jobs/interpret` | 문장(+선택한 원본 `fileId`) → 해석 결과 전달 |
| `POST /api/v1/model-jobs` | 확인한 계획으로 작업 생성 |
| `GET /api/v1/model-jobs/{publicId}` | 상태·결과 조회 |
| `POST /api/v1/model-jobs/{publicId}/accept` | `result.stl`을 MODEL 파일로 등록하고 `fileId`를 돌려준다. 이후 `POST /quotes`에 쓴다 |
| `GET /api/v1/model-jobs/{publicId}/preview-url` | `preview.glb`·`concept.png` 서명 URL |

- 고객이 버린 결과까지 분석하지 않도록 등록은 `accept` 시점을 추천한다.
- 비회원 허용과 하루 횟수 제한(GPU 비용), 대기열 상한은 NestJS가 정한다.

## 9. 시간 기준

| 경로 | 목표 |
| --- | --- |
| 해석 | 5초 이내(기업 Qwen 1회) |
| 정밀 편집 | 10초 이내 |
| 생성·형태 편집 | 고정 목표 없음. 작업 제한 10분. 실측은 생성·굽기 1~1.5분 + 출력용 정리·보강·판정 약 1~1.5분 |

요구사항의 2분 목표는 일반 STL·OBJ 업로드(10MiB) 판정 기준이며 이 기능에는 해당하지 않는다.

## 10. 정하지 않은 것

| 번호 | 내용 | 정할 사람 |
| --- | --- | --- |
| C1 | SSAFY GPU 서버에서 NestJS 공개 HTTPS와 Object Storage 서명 URL에 접속되는지 | 인프라·AI |
| C3 | FastAPI → NestJS 완료 신호를 형상 분석과 같은 DB 이벤트 방식으로 할지 | 백엔드 |
| C4 | 결과 등록 시점(`accept` 또는 즉시), 비회원 허용, 횟수 제한 | 백엔드 |
| C5 | 생성 결과의 기본 `maxDimensionMm`(키링 40mm, 피규어 60mm 등)과 화면 입력 방식 | 프론트·기획 |
| C6 | 색 없는 STL·OBJ의 `SHAPE_EDIT` 지원 범위와 원본 크기 상한. 정해질 때까지 시험 기능으로 표시 | AI |
| C7 | NestJS → FastAPI VPC 안 HTTP를 허용하는 보안 그룹 규칙(Web/API VM → 분석 워커 VM, 포트 1개) | 인프라 |
| C8 | GPU 워커용 내부 API를 공개 주소에 둘 때의 인증(워커 전용 토큰, 허용 범위) | 백엔드 |
| C9 | 고객이 고친 계획의 검증 위치(3.1 FastAPI API 또는 NestJS 자체 검증) | 백엔드·AI |
| C10 | 분석 워커 VM(16GB)에서 형상 분석과 CPU 단계를 함께 돌릴 때의 메모리 상한 | 인프라·AI |
