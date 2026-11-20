# 형상 분석 Python Pull 워커

AI112의 실제 플러그인은 `analysis_worker.mesh_analyzer:analyze`다. 전용 의존성은 `requirements-mesh.txt`로 설치한다. 261·265·440·441·442·휘어진 핀 중심선·복잡한 모델·국소 벽 해상도 후속을 포함한 현재 BE 요청·Python 통합 분석기·`.env.example`의 외부 버전은 **`0.2.8`**다. 실제 배포 환경도 같은 버전으로 함께 전환해야 한다. [현행 운영 안내](../../docs/ai/273-runtime-guide.md)에 버전·면 상한·기한·배포 확인을, [112 통합 안내](../../docs/ai/112-worker-integration.md)에 선택 메시·출력/미리보기 분리·남은 기한·RSS 감시·과거 PostgreSQL 시험을 정리했다. 아래 기본 인터페이스 설명과 대역 시험은 실제 운영 전체 검증과 구분한다.

S15P31D110-160. Python 3.12 실행 기반이며 기존 [API 12.1](../../docs/api.md#121-형상-분석--nestjs--pubsub--python-워커)·[ERD 3장](../../docs/erd.md#3-파일분석)을 따른다. NestJS가 DFM·가격을 판정하고 이 워커는 측정 함수를 실행해 공통 PostgreSQL에 결과를 저장한다. 새 DB·HTTP API·마이그레이션은 없다.

## 담당과 연결

| 구성                     | 담당 범위                                                |
| ------------------------ | -------------------------------------------------------- |
| BE160 이종원             | Python Pull·작업 점유·프로세스 실행·저장·재시도          |
| BE155                    | NestJS outbox 발행기·재발행 감시기·완료 후처리·화면 알림 |
| AI112 및 107·108·110·111 | 실제 측정 함수·정확도 검증·mm 출력 파일·미리보기 생성    |
| 인프라                   | 워커 배포·Pub/Sub 구독·DB·저장소 접근 권한               |

`NestJS → Pub/Sub → Python 워커 → Object Storage/공통 PostgreSQL → NestJS DFM·견적`이다. 워커에 공개 HTTP 포트가 필요하지 않다. 기업 GPU의 Qwen은 기존 NestJS HTTP 모델 호출 경로를 사용한다. SSAFY 공용 GPU의 모델 API 연결은 주소·인증·네트워크를 확인할 후속 작업이며 이 워커가 GPU 모델을 호출하지 않는다.

## 설치와 실행

저장소 루트에서 Python 가상환경을 만든다. Linux에서는 `Scripts/python.exe` 대신 `bin/python`을 사용한다.

```powershell
python -m venv backend/worker/.venv
backend/worker/.venv/Scripts/python.exe -m pip install -r backend/worker/requirements-dev.txt
```

루트 `.env.example`의 기존 `DATABASE_URL`·`STORAGE_*`와 신규 `PUBSUB_*`·`WORKER_*` 값을 실제 환경에 설정한다. 실제 키·주소를 Git에 넣지 않는다. CLI는 `.env`를 자동 검색하지 않는다. 현재 루트 환경 파일을 명시적으로 전달하는 로컬 실행은 다음과 같다.

```powershell
node --env-file=.env -e "const {spawnSync}=require('node:child_process'); const r=spawnSync('.venv/Scripts/python.exe',['-m','analysis_worker','--check-config'],{cwd:'backend/worker',env:process.env,stdio:'inherit'}); process.exit(r.status??1);"
```

`--check-config`를 빼면 실제 Pull 루프를 시작한다. 배포에서는 서비스 관리자가 환경변수를 주입한 뒤 `backend/worker`에서 `python -m analysis_worker --workers 2`를 실행한다. 인수를 생략하면 한 작업씩 처리한다. 설정 검사는 형식만 검사하며 서버 연결·권한을 보장하지 않는다. 기본값이나 시험용 측정 함수를 운영에 자동 적용하지 않는다.

### 형상 분석 병렬 처리 (4차 QA 16)

- 같은 컨테이너의 두 수신 루프가 각각 별도 Pub/Sub·저장소 클라이언트를 사용한다. DB 점유와 heartbeat·늦은 결과 차단은 기존 경로를 따른다.
- 10MiB 이하 파일의 첫 시도는 최대 두 개를 분석하며 자식 프로세스 RSS를 각각 2GiB로 제한한다. 큰 파일과 모든 재시도는 다른 분석이 끝난 뒤 단독 5GiB 한도로 실행한다. 재시도 전체를 단독으로 처리해 메모리 부족 이력이 다른 오류로 덮여도 2GiB로 돌아가지 않게 한다.
- 실행 자리를 확보한 뒤 DB를 점유하고 15분의 시도 예산을 시작한다. 자리 대기 중에는 Pub/Sub ACK 기한만 연장하며 시도 횟수를 소비하지 않는다. 단독 대기 작업을 우선하고, 전체 작업 마감·최대 시도 수(`max_attempts`)·1분 재시도 대기는 기존 정책을 따른다. BE는 새 분석 작업을 1번만 시도하게 만든다(아래 재시도 정책).
- `JOB_MEMORY_FALLBACK`은 2GiB 메모리 부족으로 현재 시도를 종료하고 다음 DB 시도를 단독 실행한다는 뜻이다. 다음 시도는 전체 작업 마감 내에서 새 시도 예산을 받는다. 컨테이너 전체 한도는 5GiB로 유지한다.
- RSS 감시 종료와 함께 cgroup v2 `memory.events`의 `oom_kill` 증가가 확인된 SIGKILL도 메모리 부족으로 처리한다. OOM 근거가 없는 SIGKILL은 일반 프로세스 실패다. 부모 워커 자체가 종료되면 기존 lease 만료 복구를 따른다.
- Grafana 서비스 로그의 ‘형상 분석 진행 상황’ 패널은 작업·단계·재사용·실패를 한글로 표시한다. 원본 이벤트와 필드는 상세 로그와 파싱 필드에서 조회할 수 있다.

| 설정                                                                                           | 의미                                                           |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `DATABASE_URL`                                                                                 | NestJS와 같은 환경의 PostgreSQL. 별도 AI DB를 만들지 않음      |
| `STORAGE_ENDPOINT`·`STORAGE_BUCKET`·`STORAGE_ACCESS_KEY`·`STORAGE_SECRET_KEY`·`STORAGE_REGION` | 기존 S3 호환 저장소 설정                                       |
| `PUBSUB_ENDPOINT`                                                                              | KakaoCloud Pub/Sub 기본 HTTPS 주소. `/v2` 경로는 코드에서 추가 |
| `PUBSUB_SUBSCRIPTION_ID`                                                                       | v2 구독 **ID**. 이름·토픽 ID와 구분                            |
| `PUBSUB_ACCESS_KEY`·`PUBSUB_SECRET_KEY`                                                        | 해당 환경 구독의 Pull·ACK 권한                                 |
| `WORKER_ANALYZER`                                                                              | 배포된 신뢰할 수 있는 Python 함수 `패키지.모듈:함수`           |
| `WORKER_ANALYZER_VERSION`                                                                      | 모듈 상수·요청 작업의 `analyzerVersion`과 일치하는 실행 버전   |

Pub/Sub·저장소는 HTTPS를 사용한다. HTTP는 로컬 시험용 loopback 주소에만 허용한다. 사설 네트워크의 접근 주소와 TLS 구성은 인프라 담당이 정한다. Python 측정 모듈은 같은 환경에 설치하거나 `PYTHONPATH`로 제공한다. 104의 `basic-0.2.1`은 기본 측정 전용이다. 실제 통합 플러그인은 BE 요청·모듈·워커 환경의 `0.2.8`을 함께 사용한다. 옛 버전 작업을 새 버전인 것처럼 DB에서 바꾸지 않으며, 기존 버전 처리 또는 BE의 정식 재분석 경로로 정리한다.

## 인프라 없이 로컬 실행 (163)

```text
FE 업로드 → NestJS가 analysis_jobs·outbox_events 생성
  → Python이 DB에서 대기 작업 조회 → 기존 점유·측정·저장 로직 실행
  → NestJS의 기존 분석 조회·estimate API → FE
```

운영 기본값은 Pub/Sub다. `--mode local`을 명시했을 때만 로컬 작업을 조회한다.

- `NODE_ENV`는 `development` 또는 미설정, DB는 명시적인 localhost·127.0.0.1·::1 서버여야 한다. 원격 DB·운영/시험 환경·libpq 원격 주소 우회 설정은 거절한다. Docker DB는 PC에 공개된 로컬 포트로 접속한다.
- `PUBSUB_*`는 없어도 된다. `DATABASE_URL`, 기존 `STORAGE_*`, `WORKER_ANALYZER`, `WORKER_ANALYZER_VERSION`은 필요하다. 접근 가능한 S3 호환 저장소를 별도로 준비한다. 이 모드가 MinIO나 파일 업로드 서버를 자동 생성하지 않는다.
- 측정 모듈과 의존성을 같은 가상환경에 설치하거나 `PYTHONPATH`로 제공한다. NestJS `analysis-request.ts`의 요청 버전, 모듈의 `ANALYZER_VERSION`, 워커 설정이 일치해야 한다.

가상환경 설치와 환경 설정을 마친 뒤 저장소 루트에서 실행한다.

```powershell
# 설정 형식 검사. 실제 연결이나 분석기 완성을 보장하지 않는다.
node --env-file=.env -e "const {spawnSync}=require('node:child_process'); const r=spawnSync('.venv/Scripts/python.exe',['-m','analysis_worker','--mode','local','--check-config'],{cwd:'backend/worker',env:process.env,stdio:'inherit'}); process.exit(r.status??1);"

# 1초 간격 조회. 종료는 Ctrl+C.
node --env-file=.env -e "const {spawnSync}=require('node:child_process'); const r=spawnSync('.venv/Scripts/python.exe',['-m','analysis_worker','--mode','local'],{cwd:'backend/worker',env:process.env,stdio:'inherit'}); process.exit(r.status??1);"
```

`--once`를 추가하면 조회 1회 후 종료한다. 작업 없음·미실행은 성공 분석을 의미하지 않는다. `JOB_COMPLETED`(`outcome=SUCCEEDED`·`REUSED`), 재시도 대기의 `JOB_RETRY`, 시도 소진 후 `JOB_FAILED`로 결과를 구분한다(아래 [작업 흐름 로그](#작업-흐름-로그-두-워커-공통)). `--mode`를 빼면 Pub/Sub 설정을 요구하며 로컬로 자동 전환하지 않는다.

- outbox 원본 payload를 읽되 발행 상태·발행 횟수·`published_at`은 변경하지 않는다. 같은 작업이 나중에 Pub/Sub로 와도 기존 원자 점유가 중복을 차단한다.
- 작업 1개씩 조회한다. 잘못된 요청이 뒤의 정상 작업을 막지 않도록 조회 위치를 순환한다. 작업 점유·실행·결과 저장은 BE160 로직을 재사용한다.
- 로컬에 BE155가 없으므로 같은 분석기 버전의 초기 대기 30분·전체 90분·점유 만료 후 시도 소진만 최종 실패로 처리한다. 유효 점유 실행은 덮어쓰지 않는다. 운영 발행기·감시기·SSE·임베딩 후처리를 대체하지 않는다.
- 재시도 대기는 1분이고 시도 수는 작업의 `max_attempts`를 따른다(새 작업은 1). 완료 알림도 기존 트랜잭션에서 발행한다. 후처리가 없는 시연은 기존 분석 조회 API를 3초 간격으로 조회한다.
- FE는 `GET /api/v1/files/{fileId}/analysis`로 완료 확인 → 재질·옵션과 함께 `POST /api/v1/quotes/{quoteNo}/estimate`로 DFM·가격 미리보기 → 고객 확정 시 `finalize`를 사용한다. 공개 API·FE 생성 타입은 변경하지 않았다.

### 현재 Trimesh 모듈과 최종 분석기의 차이

`AI/mesh_measurement`에는 이미 `measure_file(path, unit)`이 있다. 치수·면적·잠정 부피·닫힘·면 방향을 측정하며 `quoteReady: false`다. 워커의 4개 인자 인터페이스와 다르고 두께·돌출부·공동 등이 없으므로 최종 분석기로 바로 사용하지 않는다.

AI107의 메시 진단·수리·방향별 측정도 AI112 최종 어댑터의 구성 요소다. AI112에서 실제 측정·파생 파일을 결합한 뒤 아래 인터페이스로 연결한다. 기본 분석기의 이름만 바꾸거나 미구현 수치를 0/false로 채우지 않는다. 저장소 밖 Form 4 실험·참조 정책도 운영 측정기로 자동 복사하지 않는다.

## 측정 함수 연결 지점

다음은 112에서 연결할 실행 인터페이스다. 제조성 기준이나 새 측정 알고리즘을 정의하지 않는다.

```python
ANALYZER_VERSION = "합의한 실행 버전"

def analyze(source_path, unit, settings, workdir, *, remaining_seconds):
    # source_path: 다운로드한 로컬 STL/OBJ Path
    # unit: 원본 입력 단위 MM/INCH. 결과 치수·출력용 파일은 mm
    # settings: durable outbox와 대조한 분석 설정
    # workdir: 이번 시도의 임시 디렉터리
    # remaining_seconds: 이 함수가 쓸 수 있는 초. 단계별 기한은 이 안에서 나눈다
    # return: 아래 형식의 dict
    ...
```

- `remaining_seconds` = 측정 마감 시각(시도 기한 − 업로드·저장 여유 60초)까지 남은 초. 워커가 마감 시각(`time.monotonic()` 기준, 같은 머신의 프로세스가 공유)을 넘기고, 자식이 측정 함수를 부르기 직전에 잰다 → 파이썬 시작·모듈 불러오기 시간이 빠진다. 이 인자(또는 `**kwargs`)를 선언한 함수에만 넘긴다. 112 통합 분석기는 반드시 선언한다. 선언하지 않은 4개 인자 함수(검사 도구·104)는 지금처럼 불리고, 시간이 다 되면 강제 종료될 뿐이다
- 선택 인자 `progress`(이름으로 선언한 함수에만, `**kwargs`로는 넘기지 않음): `progress({"stage": …, "state": …, "reason": …, "seconds": …})`로 단계 진행을 알리면 워커가 `ANALYZER_STAGE` 줄로 남긴다. 실패하면 마지막으로 시작한 단계와 예외의 상수 `code`·종류·위치가 `JOB_RETRY`·`JOB_FAILED`에 붙는다(아래 [작업 흐름 로그](#작업-흐름-로그-두-워커-공통), S15P31D110-436)
- 남은 측정 시간이 60초보다 적으면 측정을 시작하지 않고(워커가 자식을 띄우기 전에 한 번, 자식이 측정 함수를 부르기 직전에 다시 확인) 일시 오류 `ANALYSIS_TIME_EXHAUSTED`로 재시도한다. 짧은 예산으로 잰 미측정 결과가 성공으로 저장돼 같은 분석 키로 계속 재사용되는 것을 막는다
- 형상 분석 한 번은 240초(`ANALYZER_HARD_SECONDS`)까지만 돈다. 분석기 기한 = min(시도 기한 − 업로드 여유 60초, 시작 + 240초)이고, 기한 + 30초가 지나도 자식이 안 끝나면 죽인다. 분석기 안에서 시간 상한이 있는 측정 단계(자기 교차 · 국소 벽 · 미세 피처 · 내부 빈 공간)는 합쳐 90초 안에서만 돈다. 240초를 다 받은 분석이 메시 검사 상한 · 분석 기한 초과 · 강제 종료로 끝나면 `MODEL_TOO_COMPLEX`를 저장하고, BE는 실패 대신 운영자 검토(`COMPLEX_MODEL`)로 보낸다 ([복잡한 모델 검토](../../docs/ai/complex-model-review.md))
- 소프트 기한을 넘긴 단계는 `FAILED`로 내고 사유를 `*_TIMEOUT`처럼 구분한다. 형식이 맞는 미측정은 재시도 없이 저장·재사용되므로(결정 DFM-08) 단계 기한을 너무 짧게 잡지 않는다. 시도 기한 강제 종료는 그대로다

- 반환값은 API 12.1의 최종 측정 JSON에 `analyzerVersion`·`triangleCount`·`measurementStatus`를 포함한다. 함수와 요청 버전이 다르면 실행·저장을 중단한다.
- 출력용 파일·미리보기는 `workdir` 안에 생성하고 `outputPath`·`previewPath`로 경로를 반환한다. 측정 모듈은 Object Storage 키·DB 연결을 직접 만들지 않는다. 워커가 `analyses/{analysisKey}/{attemptId}/`에 업로드하고 저장 키를 결정한다.
- INCH 또는 수리 성공이면 mm 출력용 파일이 필수다. 원본이 10MiB를 초과하면 미리보기가 필수다. 생성 알고리즘·mm 정확도·미리보기 품질은 AI112에서 실제 파일로 검증한다.
- 큰 모델에서 P01·국소 벽의 공통 정밀도 한도를 넘으면, v2 국소 벽 상태가 `FAILED`·`NUMERIC_RANGE_UNSUPPORTED`인 결과는 P01 null을 보존해 저장·재사용한다. 기본 수치는 표시하고 DFM은 벽 두께 미측정으로 운영 검토한다. 사유 없는 P01 누락과 다른 필수 측정 누락은 기존 검증을 따른다 (4차 QA 6).
- 읽을 수 없는 파일이 확실한 경우에만 `analysis_worker.models.ParseFailure`를 발생시킨다. 104의 `MeasurementError`를 전부 이 오류로 바꾸지 않는다. `FILE_READ_ERROR`·일시 장애·미지원 측정은 고객 파일 결함으로 확정하지 않는다. 일반 예외는 오류 원문 없이 일시 실행 실패로 처리한다.
- 기본 측정만 된 `BASIC_MEASURED`·`quoteReady=false`, 필수 값 null·누락은 성공 결과로 저장하지 않는다. 시도가 남아 있지 않으면 바로 `FAILED/WORKER_ERROR`가 된다(새 작업은 1번만 시도). 완전한 결과 또는 명시적인 수리 실패 근거만 성공 저장한다(2026-10-27 BE 담당 결정).
- 예외: 미세 피처 `minFeatureMm`과 v2 국소 벽 두께 `wallLocalMinMm`의 형식이 맞는 `NOT_RUN`·`FAILED`는 재시도해도 같은 결과라 재시도 없이 성공 저장한다. 판정은 BE가 미완료·검토로 보낸다. 형식 오류(`INVALID_MEASUREMENT_STATUS`)는 재시도한다 (결정 DFM-08).
- 핀 분리 요약 `analysisDiagnostics.pinSplit`의 `state`·`p01State`·`minimumPinWidthMm`만 `mesh_analyses.pin_split`에 저장한다. 진단값이라 모양이 다르면 실패시키지 않고 null로 둔다. 재사용할 행의 `pin_split`이 null이면 분석을 한 번 더 돌려, 벽·미세 피처 값이 저장 값과 같을 때만 그 칸을 채운다(실패·불일치면 null 그대로 재사용) (결정 DFM-11, API 12.1).
- 메시 오류 개수 `analysisDiagnostics.meshErrors`(docs/ai/422)는 개수 네 개와 `selfIntersection`, `FOUND`일 때 교차 면 한 쌍·위치만 `mesh_analyses.mesh_errors`에 저장한다. 모양이 다르면 실패시키지 않고 null로 둔다. 재사용할 행의 `pin_split`이나 `mesh_errors`가 null이면 분석을 한 번 더 돌려 빈 칸만 채운다. `mesh_errors`는 판정에 쓰지 않아 같은 분석기 결과면 채우고, `pin_split`은 위 조건 그대로다 (S15P31D110-435).
- `NONE_DETECTED`는 검사 완료·지원 범위·0건 근거가 있어야 저장한다. 저장 자체가 DFM PASS를 뜻하지 않는다. 실제 승인 프로파일이 없으면 BE109는 계속 보류한다.
- `tests.fixtures`는 합성 입력용이다. 실제 STL/OBJ 분석이나 운영 분석기로 사용하지 않는다. 현재 104만으로 자동 견적이 가능하다고 보고하지 않는다.

## 실행·저장 보장

- Pub/Sub v2의 `data`는 Base64 JSON이다. DB 파일·작업·durable outbox와 내용을 대조하며 메시지의 파일 경로를 단독으로 신뢰하지 않는다. 잘못된 메시지는 ACK 후 내용 없이 코드만 기록한다.
- 원자 점유를 커밋한 뒤 ACK한다. 이미 완료·유효 점유 중·재시도 대기·기한 초과이면 측정하지 않고 ACK한다. 다른 분석기 버전이면 점유·ACK하지 않고 운영 설정을 맞춘다.
- **재시도 정책 (2026-11-17)**: BE는 새 분석 작업을 `max_attempts = 1`로 만든다. 진단 미완료·필수 측정 누락·단독 실행 메모리 초과처럼 같은 파일이면 매번 같은 실패라 재시도는 기다리는 시간만 늘렸다. 실패하면 바로 `FAILED/WORKER_ERROR`이고, 점유가 끊긴 시도(워커 중단·시도 15분 초과)도 감시기가 다시 보내지 않고 끝낸다. 예외: 동시 실행(2GiB 상한, 10MiB 이하 첫 시도)에서 메모리를 넘으면 워커가 `max_attempts`를 이번 시도 + 1로 늘려 단독(5GiB)으로 한 번 더 돌린다. 시도가 남은 작업의 일시 실패는 1분 뒤 재시도 가능 상태로 둔다. 실제 재발행·전체 90분/첫 대기 30분 감시는 BE155가 수행한다. 워커 하나만 실행해 전체 복구가 완성되는 구조가 아니다.
- 시도 15분·점유 3분·하트비트 1분. DB 실제 시각과 실행 중 단조 시계를 사용한다. 점유 상실·DB 연장 실패·시도 기한이면 자식 프로세스를 종료하고 결과를 쓰지 않는다.
- 측정은 별도 Python 프로세스에서 수행한다. DB·저장소·Pub/Sub·Qwen 비밀은 자식 환경변수에서 제외하고 표준 출력·오류 원문을 로그에 노출하지 않는다. CPU·메모리 제한과 손상 파일 격리는 배포 컨테이너/VM의 자원 제한도 함께 적용해야 한다.
- 원본은 DB의 불변 키에서 최대 100MiB로 읽고 실제 바이트 SHA-256을 계산한다. 분석 키는 `[sha256, unit, analyzerVersion, settingsHash]`의 compact JSON UTF-8 SHA-256이다. 같은 키의 성공 결과와 파생 객체가 유효하면 재사용한다.
- 필수 값이 빠진 과거 결과·동일 키의 비정상 행은 자동 덮어쓰기하지 않는다. 수정된 분석기는 버전/설정을 올려 재분석한다.
- 결과 INSERT·작업 종료·파일 상태 복구·`analysis_events` 알림은 짧은 트랜잭션으로 저장한다. 마지막 종료 UPDATE에서도 실제 기한을 재검사한다. 오류 시 전부 롤백하며 만료 실행이 최신 결과를 덮어쓰지 않는다.
- numeric에는 `Decimal(str(value))`를 전달해 Python float→DB numeric 변환의 자릿수 축소를 피한다. JSONB 방향 측정과 원본 오버행·bbox의 값을 임의 반올림하지 않는다.
- DB 실패·점유 상실 시 이미 업로드한 객체는 이번 시도 경로의 고아 객체다. 즉시 임의 삭제하지 않으며 기존 보관·고아 정리 정책과 연결해야 한다.
- `analysis_events`는 완료 신호다. 이 워커가 임베딩·SSE·견적 확정을 직접 호출하지 않는다. 최종 실패 후 실제 `IN_REVIEW` 저장은 기존 `finalize` 계약을 따른다.

## 검증

212 2차 이후 전체 Python 시험에는 `AI/nl3d_cpu/requirements-dev.txt`도 설치하고, 아래 CPU 워커 절처럼 `AI/nl3d_cpu`·`AI/mesh_measurement`를 `PYTHONPATH`에 넣는다. 형상 분석만의 가벼운 설치 환경과 구분한다.

```powershell
backend/worker/.venv/Scripts/ruff.exe check backend/worker
backend/worker/.venv/Scripts/ruff.exe format --check backend/worker
node --env-file=.env -e "const {spawnSync}=require('node:child_process'); const r=spawnSync('.venv/Scripts/python.exe',['-m','unittest','discover','-s','tests','-t','.','-v'],{cwd:'backend/worker',env:process.env,stdio:'inherit'}); process.exit(r.status??1);"
```

DB 시험은 localhost만 허용하고 무작위 일회용 DB를 생성해 저장소의 실제 마이그레이션을 적용한 후 폐기한다. 기존 개발 DB의 업무 데이터는 바꾸지 않는다. 큐·저장소·측정은 대역이며 자식 프로세스·DB 트랜잭션·동시 점유·소수 정밀도·시간 경계는 실제 실행한다. 실제 클라우드 권한·GPU 모델·AI 측정 정확도·Linux 배포 검증과 구분한다.

Python 저장 → 실제 NestJS 분석 조회·DFM 견적의 통합 시험은 `backend/test/local-analysis-worker.e2e-spec.ts`다. 실행 파일의 절대 경로를 `WORKER_TEST_PYTHON`에 지정했을 때만 실행한다. 측정·저장소는 합성 대역이며 실제 기하 정확도 시험이 아니다.

```powershell
$env:WORKER_TEST_PYTHON = (Resolve-Path backend/worker/.venv/Scripts/python.exe).Path
node --env-file=.env backend/node_modules/jest/bin/jest.js --config backend/test/jest-e2e.json --runInBand --runTestsByPath backend/test/local-analysis-worker.e2e-spec.ts
```

외부 규격: [KakaoCloud Pub/Sub v2](https://docs.kakaocloud.com/en/service/analytics/pub-sub/api/pub-sub-api-v2), [psycopg 트랜잭션](https://www.psycopg.org/psycopg3/docs/basic/transactions.html).

## 자연어 3D CPU 워커 (212 2차)

`analysis_worker`는 업로드 메시 측정, `nl3d_worker`는 확정 계획의 출력용 정리·정밀 편집을 맡는다. 별도 프로세스로 실행하고 **서로 다른 토픽·구독**을 쓴다. CPU 워커는 Qwen이나 GPU를 호출하지 않는다.

```text
WAITING_CPU + MODEL_JOB_CPU_REQUESTED outbox
  → Nest ModelJobCpuPublisher → CPU 전용 토픽 → nl3d_worker Pull
  → DB 원자 점유(CPU_RUNNING) → 원본 다운로드 → run_stage 자식 프로세스
  → result.stl·preview.glb 업로드 → DB 확정 + model_job_events → ACK
```

### 설치·실행

Python 3.11 또는 3.12를 사용한다. 저장소 루트에서 실행할 준비를 한다. 실제 접속 정보는 배포 환경에서 주입하며 `.env`를 자동 탐색하거나 로그로 출력하지 않는다.

```powershell
python -m venv backend/worker/.venv
backend/worker/.venv/Scripts/python.exe -m pip install -r backend/worker/requirements.txt -r AI/nl3d_cpu/requirements.txt
$env:PYTHONPATH = (Resolve-Path AI/nl3d_cpu).Path + [IO.Path]::PathSeparator + (Resolve-Path AI/mesh_measurement).Path
cd backend/worker
.venv/Scripts/python.exe -m nl3d_worker --check-config
.venv/Scripts/python.exe -m nl3d_worker
```

Linux에서는 venv의 `bin/python`과 `PYTHONPATH` 구분자 `:`를 쓴다. `backend/worker`를 작업 디렉터리로 하고 Python 경로에 `AI/nl3d_cpu`, `AI/mesh_measurement`의 **절대 경로**를 넣는다. 자식 프로세스에도 해당 경로를 전달한다. 운영 이미지·서비스 등록은 인프라 담당과 별도로 진행한다.

| 설정                                                        | 역할                                                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `DATABASE_URL`, `STORAGE_*`                                 | 기존 DB·S3 연결. DB는 model_jobs·원본 파일·활성 정책 조회와 작업/outbox 갱신 권한 필요 |
| `PUBSUB_MODEL_JOB_TOPIC_ID`                                 | Nest CPU 발행 토픽. 없으면 CPU 발행기만 꺼짐                                           |
| `PUBSUB_MODEL_JOB_SUBSCRIPTION_ID`                          | Python CPU Pull/ACK 구독. 기존 `PUBSUB_SUBSCRIPTION_ID`와 같은 값 거절                 |
| `PUBSUB_ENDPOINT`, `PUBSUB_ACCESS_KEY`, `PUBSUB_SECRET_KEY` | 공통 인증 키 이름. API에는 CPU 토픽 발행, 워커에는 CPU 구독 Pull/ACK 권한만 부여       |
| `NL3D_WORKER_ATTEMPT_SECONDS`                               | 기본 600초, 설정 범위 120~600. 작업 마감까지 남은 시간과 이른 쪽                       |
| `NL3D_WORKER_RSS_LIMIT_MIB`                                 | 기본 7168MiB, 설정 범위 256~7168. 자식 RSS 감시용 잠정값                               |

`WORKER_ANALYZER`·`WORKER_ANALYZER_VERSION`은 기존 형상 분석 워커용이다. CPU 워커는 고정 어댑터 `nl3d_worker.child:analyze`와 `nl3d_cpu.STAGE_VERSION`을 쓰므로 이 두 값을 요구하지 않는다.

### 로컬 모드와 시험

```powershell
.venv/Scripts/python.exe -m nl3d_worker --mode local --check-config
.venv/Scripts/python.exe -m nl3d_worker --mode local --once
.venv/Scripts/python.exe -m nl3d_worker --mode local
```

- DB 호스트는 localhost·루프백만, `NODE_ENV`는 미설정·빈 문자열·`development`만 허용한다. libpq의 우회 주소·서비스 설정으로 원격에 붙는 경우도 막는다.
- `--once`는 한 건을 확인하고 종료, 평상시에는 1초마다 조회한다. Pub/Sub가 없어도 되지만 실제 저장소 설정은 필요하다. `--check-config`는 DB·저장소·큐에 접속하지 않는다.
- 발행 상태(`status`, `published_at`, `publish_attempts`)는 로컬 모드에서 바꾸지 않는다. 일시 실패의 재시도 예약 시각·오류 코드는 기록해 중복 신호가 1분 대기를 우회하지 못하게 한다.
- `test/model-job-cpu-worker.e2e-spec.ts`는 서명 검증 없는 루프백 S3 시험 대역(`test/support/fake-worker-s3.ts`)을 사용한다. **실제 STL 업로드 API·형상 분석·기하 편집·CPU CLI·DB·고객 조회는 실제 실행**한다. 실제 카카오 S3 인증·Pub/Sub Pull의 연결 성공을 뜻하지 않는다.
- 테스트는 `WORKER_TEST_PYTHON`을 지정한 경우에만 실행한다. `backend/`에서 환경을 주입한 Node로 Jest e2e를 실행한다. Python 시험에는 위 Python 경로에 `backend/worker`도 추가한다.

### 저장·장애 보장

- 점유 90초·별도 하트비트 20초·첫 실행 포함 최대 3회. 처리 중 전체 마감·시도 상한·점유권을 함께 확인한다. `started_at`은 최초 값 유지.
- 원본 키·단위·크기는 DB에서 읽는다. GPU 굽기 키는 현재 작업/해당 GPU 시도의 `baked.glb`인지 확인한다. 형태 편집 배율이 없으면 `SOURCE_UNREADABLE`·재시도 불가로 종료한다.
- `MAKING_PRINTABLE`은 점유 시, `UPLOADING_RESULT`는 CPU 처리 후에 기록하고 각각 알린다. 단계 콜백이 없어 중간 단계를 추측하지 않는다.
- 성공·계약 실패·일시 실패 재예약 모두 DB 확정 후 ACK. DB 저장 결과를 확인할 수 없으면 ACK하지 않는다. 취소·늦은 저장은 현재 시도/기한 조건으로 막는다.
- 시간·RSS·저장소 등 일시 오류는 같은 SQL 문장에서 `WAITING_CPU`와 outbox 1분 뒤 `PENDING`을 기록한다. 3회 소진은 `WORKER_LOST`. 계약 실패는 자동 재시도하지 않는다(`retryable`은 고객의 새 작업 재시도 가능 여부).
- 산출물은 시도별 키에 업로드하고 로컬 경로를 제거한다. 취소·DB 실패 뒤 남은 객체는 즉시 삭제하지 않는다. 175번의 시도별 객체 정리 정책에 넘기며, 공유 키를 지우지 않는다.
- 활성 가격 정책의 `snapshot.settings.DFM`와 기본 장비 크기를 사용한다. 활성 정책이 **없는 개발 DB만** DfmRules 기본값(0.4mm·0.3mm·0.3·200×125×210mm)을 쓴다. 존재하는 정책이 손상되면 임의 기본값으로 성공시키지 않는다.
- 자식에는 DB·S3·Pub/Sub·Qwen 비밀을 주지 않는다. Windows venv 실행기 아래 생기는 실제 Python PID를 직접 실행하도록 CPU 경로만 선택 옵션을 사용한다. RSS 감시·강제 종료가 실행기만 감시하는 일을 막는다.
- 7GiB RSS는 잠정값이다(2026-11-20 5GiB에서 올림. 기존 관측 3.3~3.8GB, 150mm 키링 구멍 찾기 약 6GiB). 후처리 컨테이너 한도는 8GiB, 형상 분석 컨테이너는 5GiB다(`infra/compose.worker.yml`). 16GB VM에서 두 워커를 같이 돌릴 때 동시 실행·임시 디스크·CPU 스레드는 C10으로 확정해야 한다. 각 워커 동시 처리 1건이라도 두 워커 합계는 2건이다.

### CPU 작업의 Pub/Sub ACK 갱신

CPU 워커는 DB 결과를 확정한 뒤 ACK하므로, 처리 중 구독의 대기 시간이 끝나지 않도록
DB heartbeat(20초)에서 확인하고 약 300초마다 ACK 제한을 연장한다. 현재 구독 제한은 600초다.
KakaoCloud 실제 v2 응답 기준으로 `modifyAckDeadline`에 `ackAction: "extend"`를 보내고,
`success[].ackId`·`reissuedAckId`를 검증해 새 ID로 다음 갱신 및 최종 ACK를 보낸다.
갱신과 최종 ACK는 같은 잠금으로 직렬화한다. 통신 오류·HTTP 429·5xx는 다음 heartbeat에서 재시도한다. 수신 또는 마지막 갱신 요청 시작부터
540초가 지나도록 회복하지 못하면 lease 상실로 처리한다. 인증 거부·잘못된 응답은 즉시 중단하며,
DB에서 점유 상실을 확인하지 못한 작업을 임의로 ACK하지 않는다.

형상 분석은 기존처럼 DB 점유 직후 ACK한다. 측정 중에는 DB lease로 복구하므로
Pub/Sub 갱신 대상이 아니다. 로컬 모드의 메시지 갱신은 아무 동작도 하지 않는다.

## 작업 흐름 로그 (두 워커 공통)

`analysis_worker`·`nl3d_worker`는 작업마다 받음·단계·완료·재시도·실패를 한 줄씩 남긴다. 형식은
`<레벨> <이벤트> key=value ...`이고 로거 이름은 `worker.job`(`analysis_worker/joblog.py`)이다. Docker 출력이
Alloy를 거쳐 Loki로 가며(`infra/logging/README.md`), 시각은 Loki가 붙인다.

```text
INFO JOB_RECEIVED worker=nl3d job=mjb_AbC123
INFO JOB_CLAIMED worker=nl3d job=mjb_AbC123 attempt=2 limit_s=600.00
INFO STAGE_STARTED worker=nl3d job=mjb_AbC123 attempt=2 stage=cpu_stage source_kind=GPU_BAKED
INFO STAGE_FINISHED worker=nl3d job=mjb_AbC123 attempt=2 stage=cpu_stage seconds=41.27
INFO JOB_COMPLETED worker=nl3d job=mjb_AbC123 attempt=2 seconds=58.90 dfm=WARN warnings=1
```

| 이벤트                | 레벨    | 뜻                                                                    | 주요 값                                                                                |
| --------------------- | ------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `WORKER_STARTED`      | INFO    | 워커 시작                                                             | `mode`, `analyzer` 또는 `stage_version`, `concurrency`, 제한값                         |
| `WORKER_STOPPED`      | INFO    | 워커 종료                                                             | `exit_code`                                                                            |
| `JOB_MESSAGE_INVALID` | WARNING | 형식이 틀린 메시지를 ACK하고 버림                                     | (내용 없음)                                                                            |
| `JOB_RECEIVED`        | INFO    | 메시지 수신                                                           | `job`                                                                                  |
| `JOB_SKIPPED`         | INFO    | 점유하지 않음: 이미 끝남·다른 워커가 처리 중·재시도 대기·기한 초과    | `reason=NOT_CLAIMABLE`                                                                 |
| `JOB_CLAIMED`         | INFO    | 점유 성공                                                             | `attempt`, 분석: `format`·`size_bytes`, nl3d: `limit_s`                                |
| `STAGE_STARTED`       | INFO    | 단계 시작                                                             | `stage`                                                                                |
| `STAGE_FINISHED`      | INFO    | 단계 끝                                                               | `stage`, `seconds`                                                                     |
| `STAGE_FAILED`        | WARNING | 단계 중 예외. 다음 줄의 `JOB_RETRY`·`JOB_FAILED`·`JOB_FENCED`가 결과  | `stage`, `seconds`                                                                     |
| `JOB_COMPLETED`       | INFO    | 결과 저장 완료                                                        | `seconds`, 분석: `outcome`(SUCCEEDED·REUSED)·`target`·`repair`, nl3d: `dfm`·`warnings` |
| `JOB_RETRY`           | WARNING | 일시 실패, 다시 대기(분석 1분 뒤, nl3d outbox 1분 뒤)                 | `code`, `seconds`, `error`, `cause`, `at`                                              |
| `JOB_FAILED`          | ERROR   | 최종 실패(계약 실패·파싱 실패·3회 소진)                               | `code`, `seconds` (일시 실패의 소진이면 `error`·`cause`·`at`)                          |
| `JOB_FENCED`          | WARNING | 점유를 잃어 결과를 쓰지 않음(취소·만료·다른 시도)                     | `reason`(LEASE_LOST·NOT_OWNER), `seconds`                                              |
| `JOB_ABORTED`         | ERROR   | ACK 전에 중단. 메시지가 다시 배달된다(DB 장애, 분석기 버전 불일치 등) | `code`, `error`, `cause`, `at`                                                         |
| `LEASE_RENEW_FAILED`  | WARNING | 하트비트·ACK 연장 실패로 계산을 멈춤                                  | `code`, `error`, `cause`, `at`                                                         |
| `WORKER_CYCLE_FAILED` | ERROR   | 수신 루프 오류. 5초 뒤 다시 시도                                      | `code`, `error`, `cause`, `at`                                                         |

- 단계 `stage`: 분석은 `download`·`analyze`·`upload`(새 분석) 또는 `download`·`reuse`(같은 키의 결과 재사용)이다.
  nl3d는 `prepare`(DB 원본·정책 확인)·`download`·`cpu_stage`(자식 프로세스의 출력용 정리·편집·DFM)·`upload`이다.
- `job`은 분석 작업 ID(UUID) 또는 nl3d 공개 ID(`mjb_`)이다. `attempt`는 첫 실행을 포함한 회차(최대 3)이다.
- `code`는 DB에 저장한 내부 오류 코드이다. `error`·`cause`는 예외 종류 이름이고, `at`은 워커 코드 안의 마지막 위치(`nl3d_worker.service:138`)이다.
  **예외 원문과 스택은 남기지 않는다.** 연결 오류 원문에는 저장소·Pub/Sub 주소나 DB 호스트가 섞인다.
- 남기지 않는 것: 주소·서명 URL·저장소 키·DB 주소·인증값·고객 글·계획·파일 원래 이름·이메일·고객 ID, 자식 프로세스 출력.
  값은 영문·숫자·`_.:-`만 남기고 64자로 자른다. 잘못 넣어도 주소·문장이 그대로 나가지 않게 하는 보호 장치이다.
- 빈 수신(Pub/Sub 20초 대기, 로컬 1초 조회)은 남기지 않는다.
- 기존 줄(`PUBSUB_ACK_RENEW_*`, `PIN_SPLIT_FILL_*`, `INVALID_LOCAL_ANALYSIS_REQUEST`)은 그대로 둔다. 작업 ID가 없으니 같은 시각의 `JOB_*` 줄과 함께 본다.
- 한 서비스에 컨테이너가 여럿이면 줄만으로는 어느 컨테이너인지 구분하지 않는다. 지금 compose는 서비스당 1개이다.

### 형상 분석 워커: 한국어 설명·분석기 단계·실패 원인 (S15P31D110-436)

형상 분석 워커 줄은 레벨 뒤에 사람이 읽는 한국어 설명을 대괄호로 붙인다. 뒤의 `이벤트 key=value`는 위 형식
그대로라 이벤트 이름으로 찾는 조회·대시보드·경보는 바뀌지 않는다. 설명은 출력할 때 붙이므로
(`joblog.JobLineFormatter`) 로그 메시지 자체와 시험은 예전과 같다. 말로 만들기 CPU 워커는 아래 별도 절을 본다.

```text
INFO [형상 분석 시작 · 1/1회차 · 파일 52.3MB] JOB_CLAIMED worker=analysis job=… attempt=1 max_attempts=1 format=STL size_bytes=…
INFO [메시 검사·수리 통과 · 수리함 · 삼각형 1,040,000개 · 41.0초] ANALYZER_STAGE worker=analysis job=… attempt=1 stage=inspection state=PASSED reason=SUCCEEDED seconds=41.00 triangles=1040000
INFO [내부 빈 공간 미측정 · 시간 안에 끝나지 않아 건너뜀 · 300.0초] ANALYZER_STAGE … stage=cavity state=NOT_RUN reason=CAVITY_TIMEOUT seconds=300.00
ERROR [형상 분석 최종 실패 · 파일 불러오기 단계 · 좌표에 숫자가 아닌 값이 있음 · 위치 mesh_measurement.measurement:65 · 1/1회차 · 더 시도하지 않음] JOB_FAILED … code=ANALYZER_EXECUTION_FAILED max_attempts=1 seconds=0.88 … step=load reason=NON_FINITE_GEOMETRY exception=MeasurementError where=mesh_measurement.measurement:65
WARNING [형상 분석 실패 · 형상 분석 단계 · 메모리 상한을 넘어 분석을 멈춤 · 약 1~2분 뒤 다시 시도(2/2회차) · 다음 시도는 단독 실행] JOB_RETRY … code=ANALYZER_MEMORY_LIMIT max_attempts=2 …
INFO [단독 실행 차례 기다리는 중 · 다른 분석이 끝나야 시작] SLOT_WAITING worker=analysis job=… exclusive=true active=1
INFO [형상 분석 재시도 중 · 2/2회차 · 파일 8.3MB] JOB_CLAIMED … attempt=2 max_attempts=2 …
```

- `ANALYZER_STAGE`(INFO): 분석기(`mesh_measurement.integrated_analysis`) 안 단계의 시작과 끝을 실시간으로 남긴다.
  단계는 `load`(파일 불러오기)·`inspection`(메시 검사·수리)·`p01`(벽 두께)·`localWall`(국소 벽 두께)·`pinSplit`(핀 구분)·
  `feature`(미세 형상)·`cavity`(내부 빈 공간)·`artifacts`(결과 파일 만들기) 순이다. `state`는 `STARTED`, 통과
  (`PASSED`·`MEASURED`·`PROBED`·`OBSERVED`·`APPLIED`·`NOT_NEEDED`·`NOT_APPLIED`·`NO_PIN`), 미측정(`NOT_RUN`·`ABANDONED`),
  측정 못함(`FAILED`)이다. 미측정·측정 못함이어도 분석은 이어지고 결과는 지금처럼 저장된다(결정 DFM-08). 사유는 `reason`이다.
  - 통로: 자식이 작업 폴더의 `progress.jsonl`에 한 줄씩 덧붙이고 부모가 0.2초마다 읽는다. 측정 함수가 `progress`
    인자를 이름으로 선언할 때만 넘긴다. 결과·설정·분석기 버전에 들어가지 않아 분석 키·재사용은 그대로다.
  - 자식이 쓴 값은 이름 모양(`[A-Za-z][A-Za-z0-9_]{0,31}`)과 숫자만 받고, 한 번에 200줄까지만 쓴다.
- `SLOT_WAITING`(INFO): `--workers 2`에서 차례를 기다리기 시작할 때 한 번 남긴다. `exclusive=true`면 단독 실행
  (10MiB 초과·재시도) 차례이고, 다른 분석이 끝날 때까지 기다린다(4차 QA 16).
- `JOB_CLAIMED`·`JOB_RETRY`·`JOB_FAILED`에 `max_attempts`가 붙는다(`attempt=1 max_attempts=1` → 1/1회차). 동시 실행 메모리 초과로 한 번 더 돌 때는 `JOB_RETRY`의 `max_attempts`가 늘어난 값이다.
- `JOB_RETRY`·`JOB_FAILED`의 분석기 실패 원인: `step`(멈춘 분석기 단계), `reason`(분석기 상수 코드, 예:
  `OUTPUT_PRECISION_LOSS`), `exception`(예외 종류), `where`(분석기 코드 위치), `library`(그 뒤 오류가 난 외부
  라이브러리 이름). **로그에만 남기고 DB `last_error`에는 지금처럼 워커 코드(`ANALYZER_EXECUTION_FAILED` 등)만 저장한다.**
  메모리 상한·점유 끊김(`JOB_FENCED`)에도 `step`이 붙는다.
- 한국어 문장은 `analysis_worker/korean.py`의 고정 표로만 만든다. 표에 없는 코드는 `사유 코드 XXX`처럼 영문 코드 그대로
  붙이고, 고객 글·주소·예외 원문은 들어가지 않는다. `=`·`"`를 쓰지 않아 logfmt 해석이 깨지지 않는다.

### 말로 만들기 CPU 워커: 한국어 설명

`worker=nl3d` 줄도 같은 방식으로 앞에 한국어 설명이 붙는다(`nl3d_worker/korean.py`, `joblog.add_describer`로 등록).
뒤의 `이벤트 key=value`와 필드는 바뀌지 않는다.

```text
INFO [말로 만들기 후처리 요청 받음] JOB_RECEIVED worker=nl3d job=mjb_…
INFO [말로 만들기 후처리 시작 · 1회차 · 남은 시간 600초] JOB_CLAIMED worker=nl3d job=mjb_… attempt=1 limit_s=600.00
INFO [출력용 모델 정리 시작 · GPU에서 만든 모델] STAGE_STARTED … stage=cpu_stage source_kind=GPU_BAKED
INFO [말로 만들기 후처리 완료 · 18.4초 · 출력 검사 통과] JOB_COMPLETED … seconds=18.40 dfm=PASS warnings=0
WARNING [말로 만들기 후처리 실패 · 시도 시간 상한을 넘음 · 601.2초 · 다시 시도(2회차)] JOB_RETRY … code=CPU_ATTEMPT_TIMEOUT …
ERROR [말로 만들기 후처리 최종 실패 · 출력 가능한 모델로 정리하지 못함 · 1회차 · 9.8초 · 더 시도하지 않음] JOB_FAILED … code=NOT_REPAIRABLE …
```

- 단계: `prepare`(작업 준비)·`download`(원본 받기)·`cpu_stage`(출력용 모델 정리)·`upload`(결과 올리기).
- `LEASE_RENEW_FAILED`·`PUBSUB_ACK_RENEW_*`·설정 확인 줄은 작업 줄이 아니어서 그대로(영문)다.

Grafana Explore(Loki)에서 찾는 예시:

```logql
{environment="dev", service="nl3d-worker"} |= "JOB_FAILED"
{environment="dev", service=~"analysis-worker|nl3d-worker"} |~ "JOB_(RETRY|FAILED|ABORTED)|WORKER_CYCLE_FAILED"
{environment="dev", service="nl3d-worker"} |= "job=mjb_AbC123"
{environment="dev", service="nl3d-worker"} |= "STAGE_FINISHED" | logfmt | stage="cpu_stage" and seconds > 120
{environment="dev", service="analysis-worker"} |= "job=01a1e7b7-cd86-70b8-9d24-181d912327f9"
{environment="dev", service="analysis-worker"} |= "JOB_RETRY" | logfmt | reason != ""
sum by (service) (count_over_time({environment="dev", service=~"analysis-worker|nl3d-worker"} |= "JOB_FAILED" [1h]))
```
