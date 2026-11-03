# S15P31D110-119 사양서 VLM 파싱·근거 연결

작성: AI(이상민) / 2026-11-02 / 관련: 정의서 F1-04(P1) · S15P31D110-105·106·112·161 · ERD 1.7·4.3·4.4

## 범위

이번 변경은 **BE 연결**이다. 화면 표시(근거 쪽 번호, 읽기 실패 안내)는 FE 담당이 이 계약을 보고 붙인다. 실제 모델 정확도 평가는 아래 "실제 모델 확인" 스크립트로 개발 PC에서 돌린다.

| 완료 조건(Jira)                                                               | 이번 구현                                                                                                                                                       |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 내부 VLM으로 재질·수량·후공정·문서 치수와 근거를 추출                         | 쪽 이미지 → Qwen VLM 전사 → 기존 해석(r5)에 `spec_pages`로 넘김. 사양서에만 있는 근거에 쪽 번호. 문서 치수는 전사 글에서 규칙으로 찾음                          |
| 문서 치수와 실제 bbox를 구분하고 불일치·읽기 실패 시 확인·수동 입력·검토 경로 | 문서 치수는 비교에만 쓰고 측정값을 바꾸지 않음. 다르면 `conflicts`(`field: dimensions`) + 검토. 읽기 실패는 `specUnreviewed: true` + 검토, 해석은 글만으로 계속 |
| 사양서 파일·이미지·서명 URL을 외부 비교 API에 전달하지 않음                   | 이미지는 data URL로 내부 Qwen에만. 외부 백업 경로·로그에 이미지·URL 없음                                                                                        |

## 흐름

```text
PATCH/POST /quotes specFileId ─┐
                               ▼
POST /quotes/{no}/interpret  ── 회차 예약(잠금) ──▶ 잠금 밖
                                                   ├─ SPEC_READ 성공 기록 있음 → 재사용
                                                   └─ 없음 → 저장소 읽기(≤20MiB) → PDF면 pdftoppm(≤8쪽, 긴 변 1800px)
                                                           → Qwen VLM 전사(===PAGE_n===, 쪽 불일치면 1회 재시도)
                                                           → 연락처 등 가림 → 쪽별 글·문서 치수 → SPEC_READ 기록
                                                   ├─ 해석(r5) + spec_pages → 근거 검증 범위에 사양서 글 포함
                                                   └─ 근거 쪽 번호, 문서 치수 vs bbox 비교
                               ◀── 짧은 트랜잭션: 회차 기록(input_file_id), 검토 표시
```

- 사양서 파일은 견적 1건 전용이고 바뀌지 않으므로(교체는 새 파일) **파일 ID로 전사를 재사용**한다. 회차마다 다시 읽지 않는다.
- 실패한 읽기(모델 꺼짐·연결 실패·쪽 불일치·변환 실패)는 기록만 하고 다음 회차에 다시 시도한다.
- 첫 해석은 전사 시간만큼 느려진다. 전사 제한은 `AI_SPEC_TIMEOUT_MS`(기본 120초)로 해석 제한(`AI_MVP_MODEL_TIMEOUT_MS`)과 따로 둔다.

## 바뀐 것

| 위치                                     | 내용                                                                                               |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `backend/src/ai/spec-document.ts`        | 형식 판별, 쪽 나누기, 문서 치수, 근거 쪽 번호, 치수 비교(순수 함수)                                |
| `backend/src/ai/spec-renderer.ts`        | PDF → 쪽 PNG(Poppler 별도 프로세스, 임시 폴더)                                                     |
| `backend/src/ai/spec-transcriber.ts`     | `SpecTranscriber` + 내부 Qwen 구현. 해석 제공자와 분리해 시험·교체가 쉽다                          |
| `backend/src/ai/spec-reader.service.ts`  | 저장소 → 이미지 → 전사 → `SPEC_READ` 기록·재사용                                                   |
| `backend/src/ai/quote-intake.service.ts` | `interpret` 연결, `specUnreviewed`를 실제 읽기 결과로, `PATCH` 사양서 교체·제거                    |
| `backend/src/storage/object-storage.ts`  | `read(key, maxBytes)`: 작은 파일 내용 읽기(20MiB, 30초)                                            |
| DB `0015_ai_call_spec_read`              | `ai_call_kind`에 `SPEC_READ` 추가                                                                  |
| `backend/Dockerfile`                     | 실행 이미지에 `poppler-utils`                                                                      |
| `.env.example`·`env.ts`                  | `AI_SPEC_TIMEOUT_MS`                                                                               |
| `docs/api.md`·`docs/erd.md`              | `PATCH` 사양서, 해석의 사양서 읽기·`evidence.page`·`dimensions` 충돌·`specUnreviewed`, `SPEC_READ` |

## 결정과 이유

- **Poppler(`pdftoppm`)**: 시제품(`AI/ai_mvp`)에서 쓰던 도구다. Node 라이브러리를 새로 넣지 않고 별도 프로세스로만 실행한다(GPL 프로그램을 링크하지 않음). 실행 이미지에 `poppler-utils`를 설치한다. 개발 PC(Windows)에 없으면 PDF만 `SPEC_UNREADABLE`이 되고 PNG·JPG는 동작한다.
- **첫 해석 때 읽고 재사용**: 사양서를 붙일 때 미리 읽는 비동기 작업보다 상태가 단순하다. 지연은 첫 회차에만 생긴다.
- **문서 치수 비교**: 방향을 모르므로 축을 크기순으로 맞추고 축마다 max(0.5mm, 2%)를 허용한다. 25.4배로 맞으면 인치 숫자를 mm로 적은 것으로 보고 따로 알린다. 품목이 여럿이면 그 쪽에 파일 이름이 적힌 품목만 비교하고 추측하지 않는다. 문서 치수는 문서의 주장이며 측정·견적을 바꾸지 않는다.
- **가린 글만 저장·사용**: 전사 글은 `maskIntakeLog`(연락처·URL·라벨 붙은 이름·주소)로 가린 뒤 저장하고 해석에도 그 글을 넘긴다. 재사용 때도 같은 글이다.

## 검증 (2026-11-02, Linux VM · PostgreSQL 16)

- 단위: `spec-document.spec.ts`·`spec-renderer.spec.ts` 28개(Poppler로 실제 PDF 2쪽 변환·9쪽 거절 포함), BE 단위 전체 통과
- e2e `ai-intake` 19개(새 3개): 읽기 성공·근거 쪽 번호·연락처 가림·재사용(전사 1회), 쪽 불일치 재시도 후 검토, `PATCH` 교체·제거·이전 사양서 삭제·독점 연결
- 관련 e2e `files`·`file-guest-cleanup`·`guest-session`·`print-history`·`quote-delete`·`review-tasks` 통과
- `quote-calculation`·`order-query`의 실패는 주문 경로의 `SET LOCAL transaction_timeout`(PostgreSQL 17 전용)이 PG16에서 실패하는 것으로, 이 변경과 무관하다

## 실제 모델 확인

이 작업 공간(VM)은 외부 연결이 허용 목록 프록시를 거쳐 Qwen 서버에 닿지 않는다(403). 실제 확인은 개발 PC에서 한다.

```powershell
pnpm --filter backend ai:spec-live
```

- 루트 `.env`의 `QWEN_*`를 읽는다. 키·주소는 출력하지 않는다
- 합성 사양서 8건(`backend/test/support/spec-samples`, 코드로 그린 그림)을 전사하고 실제 해석까지 해서 `gold.json`과 비교한다: 재질·수량·후공정, 문서 치수, 연락처 가림, 문서 속 지시 무시(s07)
- PDF 사례(s08)는 Poppler가 있을 때만 돌린다
- 결과는 루트 `tmp/spec-live-<시각>.json`에 저장된다(저장소에 올리지 않음)

## 남은 것

- 실제 모델 결과(위 스크립트)와 그 결과에 따른 전사 지시 보완
- FE: `evidence.page` 표시, `specUnreviewed` 안내, `dimensions` 충돌 문구 표시(장민석 담당)
- 112 병합 후 실제 bbox로 치수 비교 재확인
- 사양서 정확도는 117 최종 평가에 포함
