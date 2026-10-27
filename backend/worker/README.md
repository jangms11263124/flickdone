# 형상 분석 Python Pull 워커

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

`--check-config`를 빼면 실제 Pull 루프를 시작한다. 배포에서는 서비스 관리자가 환경변수를 주입한 뒤 `backend/worker`에서 `python -m analysis_worker`를 실행한다. 설정 검사는 형식만 검사하며 서버 연결·권한을 보장하지 않는다. 기본값이나 시험용 측정 함수를 운영에 자동 적용하지 않는다.

| 설정                                                                                           | 의미                                                           |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `DATABASE_URL`                                                                                 | NestJS와 같은 환경의 PostgreSQL. 별도 AI DB를 만들지 않음      |
| `STORAGE_ENDPOINT`·`STORAGE_BUCKET`·`STORAGE_ACCESS_KEY`·`STORAGE_SECRET_KEY`·`STORAGE_REGION` | 기존 S3 호환 저장소 설정                                       |
| `PUBSUB_ENDPOINT`                                                                              | KakaoCloud Pub/Sub 기본 HTTPS 주소. `/v2` 경로는 코드에서 추가 |
| `PUBSUB_SUBSCRIPTION_ID`                                                                       | v2 구독 **ID**. 이름·토픽 ID와 구분                            |
| `PUBSUB_ACCESS_KEY`·`PUBSUB_SECRET_KEY`                                                        | 해당 환경 구독의 Pull·ACK 권한                                 |
| `WORKER_ANALYZER`                                                                              | 배포된 신뢰할 수 있는 Python 함수 `패키지.모듈:함수`           |
| `WORKER_ANALYZER_VERSION`                                                                      | 모듈 상수·요청 작업의 `analyzerVersion`과 일치하는 실행 버전   |

Pub/Sub·저장소는 HTTPS를 사용한다. HTTP는 로컬 시험용 loopback 주소에만 허용한다. 사설 네트워크의 접근 주소와 TLS 구성은 인프라 담당이 정한다. Python 측정 모듈은 같은 환경에 설치하거나 `PYTHONPATH`로 제공한다. 현재 104의 `basic-0.2.1`은 최종 분석기가 아니며, NestJS 요청 설정의 예시 버전 `0.1.0`과 함께 실제 배포 버전을 맞춰야 한다.

## 측정 함수 연결 지점

다음은 112에서 연결할 실행 인터페이스다. 제조성 기준이나 새 측정 알고리즘을 정의하지 않는다.

```python
ANALYZER_VERSION = "합의한 실행 버전"

def analyze(source_path, unit, settings, workdir):
    # source_path: 다운로드한 로컬 STL/OBJ Path
    # unit: 원본 입력 단위 MM/INCH. 결과 치수·출력용 파일은 mm
    # settings: durable outbox와 대조한 분석 설정
    # workdir: 이번 시도의 임시 디렉터리
    # return: 아래 형식의 dict
    ...
```

- 반환값은 API 12.1의 최종 측정 JSON에 `analyzerVersion`·`triangleCount`·`measurementStatus`를 포함한다. 함수와 요청 버전이 다르면 실행·저장을 중단한다.
- 출력용 파일·미리보기는 `workdir` 안에 생성하고 `outputPath`·`previewPath`로 경로를 반환한다. 측정 모듈은 Object Storage 키·DB 연결을 직접 만들지 않는다. 워커가 `analyses/{analysisKey}/{attemptId}/`에 업로드하고 저장 키를 결정한다.
- INCH 또는 수리 성공이면 mm 출력용 파일이 필수다. 원본이 10MiB를 초과하면 미리보기가 필수다. 생성 알고리즘·mm 정확도·미리보기 품질은 AI112에서 실제 파일로 검증한다.
- 읽을 수 없는 파일이 확실한 경우에만 `analysis_worker.models.ParseFailure`를 발생시킨다. 104의 `MeasurementError`를 전부 이 오류로 바꾸지 않는다. `FILE_READ_ERROR`·일시 장애·미지원 측정은 고객 파일 결함으로 확정하지 않는다. 일반 예외는 오류 원문 없이 일시 실행 실패로 처리한다.
- 기본 측정만 된 `BASIC_MEASURED`·`quoteReady=false`, 필수 값 null·누락, `FAILED`·`NOT_RUN` 피처는 성공 결과로 저장하지 않는다. 일시 실패로 재시도하고 총 3회 소진 시 `FAILED/WORKER_ERROR`가 된다. 완전한 결과 또는 명시적인 수리 실패 근거만 성공 저장한다(2026-10-27 BE 담당 결정).
- `NONE_DETECTED`는 검사 완료·지원 범위·0건 근거가 있어야 저장한다. 저장 자체가 DFM PASS를 뜻하지 않는다. 실제 승인 프로파일이 없으면 BE109는 계속 보류한다.
- `tests.fixtures`는 합성 입력용이다. 실제 STL/OBJ 분석이나 운영 분석기로 사용하지 않는다. 현재 104만으로 자동 견적이 가능하다고 보고하지 않는다.

## 실행·저장 보장

- Pub/Sub v2의 `data`는 Base64 JSON이다. DB 파일·작업·durable outbox와 내용을 대조하며 메시지의 파일 경로를 단독으로 신뢰하지 않는다. 잘못된 메시지는 ACK 후 내용 없이 코드만 기록한다.
- 원자 점유를 커밋한 뒤 ACK한다. 이미 완료·유효 점유 중·재시도 대기·기한 초과이면 측정하지 않고 ACK한다. 다른 분석기 버전이면 점유·ACK하지 않고 운영 설정을 맞춘다.
- 첫 실행 포함 총 3회. 일시 실패는 1분 뒤 재시도 가능 상태로 둔다. 실제 재발행·전체 90분/첫 대기 30분 감시는 BE155가 수행한다. 워커 하나만 실행해 전체 복구가 완성되는 구조가 아니다.
- 시도 15분·점유 3분·하트비트 1분. DB 실제 시각과 실행 중 단조 시계를 사용한다. 점유 상실·DB 연장 실패·시도 기한이면 자식 프로세스를 종료하고 결과를 쓰지 않는다.
- 측정은 별도 Python 프로세스에서 수행한다. DB·저장소·Pub/Sub·Qwen 비밀은 자식 환경변수에서 제외하고 표준 출력·오류 원문을 로그에 노출하지 않는다. CPU·메모리 제한과 손상 파일 격리는 배포 컨테이너/VM의 자원 제한도 함께 적용해야 한다.
- 원본은 DB의 불변 키에서 최대 100MiB로 읽고 실제 바이트 SHA-256을 계산한다. 분석 키는 `[sha256, unit, analyzerVersion, settingsHash]`의 compact JSON UTF-8 SHA-256이다. 같은 키의 성공 결과와 파생 객체가 유효하면 재사용한다.
- 필수 값이 빠진 과거 결과·동일 키의 비정상 행은 자동 덮어쓰기하지 않는다. 수정된 분석기는 버전/설정을 올려 재분석한다.
- 결과 INSERT·작업 종료·파일 상태 복구·`analysis_events` 알림은 짧은 트랜잭션으로 저장한다. 마지막 종료 UPDATE에서도 실제 기한을 재검사한다. 오류 시 전부 롤백하며 만료 실행이 최신 결과를 덮어쓰지 않는다.
- numeric에는 `Decimal(str(value))`를 전달해 Python float→DB numeric 변환의 자릿수 축소를 피한다. JSONB 방향 측정과 원본 오버행·bbox의 값을 임의 반올림하지 않는다.
- DB 실패·점유 상실 시 이미 업로드한 객체는 이번 시도 경로의 고아 객체다. 즉시 임의 삭제하지 않으며 기존 보관·고아 정리 정책과 연결해야 한다.
- `analysis_events`는 완료 신호다. 이 워커가 임베딩·SSE·견적 확정을 직접 호출하지 않는다. 최종 실패 후 실제 `IN_REVIEW` 저장은 기존 `finalize` 계약을 따른다.

## 검증

```powershell
backend/worker/.venv/Scripts/ruff.exe check backend/worker
backend/worker/.venv/Scripts/ruff.exe format --check backend/worker
node --env-file=.env -e "const {spawnSync}=require('node:child_process'); const r=spawnSync('.venv/Scripts/python.exe',['-m','unittest','discover','-s','tests','-t','.','-v'],{cwd:'backend/worker',env:process.env,stdio:'inherit'}); process.exit(r.status??1);"
```

DB 시험은 localhost만 허용하고 무작위 일회용 DB를 생성해 저장소의 실제 마이그레이션을 적용한 후 폐기한다. 기존 개발 DB의 업무 데이터는 바꾸지 않는다. 큐·저장소·측정은 대역이며 자식 프로세스·DB 트랜잭션·동시 점유·소수 정밀도·시간 경계는 실제 실행한다. 실제 클라우드 권한·GPU 모델·AI 측정 정확도·Linux 배포 검증과 구분한다.

외부 규격: [KakaoCloud Pub/Sub v2](https://docs.kakaocloud.com/en/service/analytics/pub-sub/api/pub-sub-api-v2), [psycopg 트랜잭션](https://www.psycopg.org/psycopg3/docs/basic/transactions.html).
