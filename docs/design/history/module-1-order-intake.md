# 모듈 1. AI 주문 접수 — 결정 기록

> **이력 문서 (2026-10-19 `history/`로 이동)**: 본문은 당시 결정 과정이며 지금 설계와 반대인 곳이 많습니다. 구현 기준은 [ERD](../erd.md)·[API](../api.md)·[계산 공식](../pricing-formula.md)만 봅니다.

> 이 문서는 **결정 기록**입니다. 2026-10-15 팀 리뷰 반영 이후의 최신 설계는 [ERD](../erd.md)와 [API](../api.md) 문서를 기준으로 봅니다. 업무 규칙 결정(R1~R4)과 기업 승인 필요 항목은 [ERD 0장](../erd.md#0-결정-사항승인-필요-항목) 참고.

> **변경 (2026-10-19, 정의서 우선 재정렬)**: 회사가 팀 결정 32개에 피드백을 준 뒤, 회사 승인 없이 정의서와 다르게 했던 것을 정의서로 되돌렸습니다 — 견적서 1장 = 품목 여러 개(`quote_items`, 장바구니 = `DRAFT` 견적의 품목, `cart_items` 없음), 견적 상태는 8.1의 6개만, 제작 상태는 주문 단위(품목 상태·`productionAttemptNo` 없음), MES 계약은 9.4 그대로, 임베딩은 `print_history.embedding` 컬럼, 300만 원은 견적서 합계로 견적 단계 검토(R3 삭제). 아래 내용 중 이와 다른 부분은 이력일 뿐이며 최신 규칙은 [ERD 0장](../erd.md#0-결정-사항승인-필요-항목)을 봅니다.

- 최초 확정: 2026-10-13 / 장바구니 흐름 변경: 2026-10-14 (백엔드 내부 합의, 팀 리뷰 전)
- ⚠️ **팀 합의 필요**: 팀 결정표는 "장바구니 = 견적 1건, 품목 하나가 검토에 걸리면 전체 검토, 300만 원은 장바구니 합계 기준"이었음. 이 문서는 "견적서 1장 = 파일 1개, 장바구니 = 확정된 견적서 모음"으로 바꾼 안이며 팀에 변경을 제안해야 함
- 범위: F1-01 업로드, F1-02 미리보기, F1-03 글 요청 → 폼, F1-04 사양서 파싱(P1), F1-05 되물음, F1-06 장바구니

## 기본 흐름

```
① 3D 파일(STL/OBJ) 업로드              → 견적 작성 시작 (DRAFT)
② 사양서 입력 (글 또는 PDF·이미지)       → AI가 수량·재질·후공정·납기 추출
③ 빠진 항목이 있으면 되묻기 (최대 2회)
④ 옵션 확인·수정 (미리보기 가격)
⑤ [견적 받기]                          → 견적서 확정 (모듈 2)
⑥ 확정된 견적서를 [장바구니 담기]
⑦ ①~⑥ 반복 후 장바구니에서 [구매하기]   → 결제 → 주문 (모듈 3)
   (견적서 화면에서 [바로 구매]도 가능)
```

## 용어

| 용어 | 뜻 |
|---|---|
| 사양서 | 고객이 올리는 요구사항. 글 또는 PDF·이미지 |
| 견적서 | 우리가 계산해서 주는 문서. **견적서 1장 = 3D 파일 1개 + 옵션** |
| 장바구니 | 확정된 견적서를 모아 두는 곳. 사용자당 1개 |

## 결정 사항

1. 자연어로 3D 파일을 생성하는 기능은 범위 밖. "자연어"는 요청 내용을 읽는 것
2. 사양서는 글 입력(F1-03, P0)과 문서 첨부(F1-04, P1)를 모두 받음. 문서 파싱이 늦어져도 글 입력으로 시연 가능
3. 파일은 서명 URL로 브라우저가 MinIO에 직접 업로드 (upload-url → PUT → complete)
4. **견적서는 파일 1개 단위**. 여러 파일은 견적서를 여러 장 받아 장바구니에 모음
5. 첫 사양서와 되물음 답변은 `interpret` 하나로 처리. 호출마다 `round` +1
6. AI 해석 결과는 제안만 반환. 고객이 확인·수정한 옵션으로 견적을 받음
7. 2회 후에도 필수 필드(재질·수량)가 미확정이면 `quotes.needs_review = true` → 고객이 직접 채워 진행해도 견적 확정 시 검토 큐
8. **장바구니에는 확정된 견적서(`QUOTED`)만 담음**. 담긴 견적서는 바뀌지 않음. 옵션을 바꾸려면 새 견적을 받음
   - 장바구니는 모아 두는 곳일 뿐, 구매에 필수는 아님. 견적서 화면에서 바로 구매 가능 (2026-10-14)
9. 장바구니·구매는 로그인 필수. **비회원 견적(P1)도 이번 설계에 포함** (R4, 2026-10-15): 임시 세션 쿠키로 파일·견적 소유, 견적 받기까지 비회원 가능, 검토 요청·장바구니·구매 시 로그인 요구, 로그인하면 견적을 계정으로 옮김
10. 고객 자유 요청사항은 `quotes.customer_note`. 사양서와 함께 검토 키워드 검사 대상

## 테이블

| 테이블 | 핵심 컬럼 |
|---|---|
| `uploaded_files` | `public_id`, `owner_id`, `kind`(MODEL/SPEC_DOC), `format`, `size_bytes`, `unit`, `storage_key`, `sha256`, `status`(UPLOADING/UPLOADED/INVALID) |
| `quotes` | `quote_no`, `customer_id`, `status`, `file_id`, `request_text`, `spec_file_id`, `customer_note`, `requested_due_date`, `needs_review`, `current_revision_no`, `expires_at` |
| `ai_interpretations` | `quote_id`, `round`, `input_text`, `result`(jsonb), `schema_valid`, `model`, `prompt_version`, `latency_ms` |
| `cart_items` | `customer_id`, `quote_id`, `added_at`, `removed_at`, `purchased_at` |

- 견적의 옵션·가격·DFM은 모듈 2의 `quote_revisions`에 저장
- `cart_items`는 같은 견적을 중복으로 담을 수 없음 (담겨 있는 행 기준 unique)

## API

| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | `/files/upload-url` | 업로드용 서명 URL 발급 |
| POST | `/files/{fileId}/complete` | 업로드 완료 통보 → 형식·크기 검증, 형상 측정 시작 |
| GET | `/files/{fileId}` | 파일 상태 |
| GET | `/files/{fileId}/download-url` | 3D 미리보기용 서명 URL |
| POST | `/quotes` | 견적 작성 시작 `{ fileId, requestText?, specFileId? }` → `DRAFT` |
| GET | `/quotes` | 내 견적 목록 |
| GET | `/quotes/{quoteNo}` | 견적 상세 |
| PATCH | `/quotes/{quoteNo}` | `DRAFT`일 때 사양서·메모·희망 납기 수정 |
| POST | `/quotes/{quoteNo}/interpret` | 사양서·되물음 답변 AI 해석 (제안만 반환) |
| GET | `/cart` | 장바구니 (견적서 목록 + 합계 미리보기) |
| POST | `/cart/items` | `{ quoteNo }` 확정된 견적서 담기 |
| DELETE | `/cart/items/{quoteNo}` | 장바구니에서 빼기 (`removed_at` 기록) |

```json
POST /quotes/Q-261020-0007/interpret
{ "text": "회색으로 20개, 다음 주 금요일까지" }

{
  "round": 1,
  "fields": { "quantity": 20, "materialCode": "STD_GREY", "requestedDueDate": "2026-10-30" },
  "missing": [],
  "questions": ["표면 연마가 필요하신가요?"]
}
```
