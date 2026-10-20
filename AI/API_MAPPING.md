# AI 시제품과 팀 API 12.2 필드 대응표

대조 기준은 [팀 API 명세 12.2](../docs/api.md#122-ai-모듈)의 `AiService.parseOrderRequest()` 제안과 [시제품 타입](ai_mvp/src/contracts.ts), [모델 입력 구성](ai_mvp/src/model.ts)이다. 아래는 연결 설계이며 실행 가능한 변환 어댑터를 구현했다는 뜻이 아니다. 팀 명세 자체도 AI 담당과 합의가 필요한 상태다.

## 입력

| 팀 API 입력 | 현재 시제품의 대응 | 연결 시 해야 할 일 |
| --- | --- | --- |
| `text` | `ModelContext.text` → `customer_message` | 원문 보존·로그 마스킹 기준 유지 |
| `today` | `draft.referenceDateTime`, `date_rules`, KST | 백엔드가 준 기준일로 통일. 서버 현재 시각으로 임의 교체하지 않음 |
| `items[].itemNo` | `draft.items[].itemNo`, 모델의 `ITEM-{itemNo}` | 입력에 존재하는 번호만 반환. LLM의 `NEW-*`를 운영 번호로 쓰지 않음 |
| `items[].fileName` | `draft.files[].fileName`, 품목의 `fileId` | 백엔드가 신뢰할 수 있는 품목↔파일 연결을 공급. 같은 이름의 파일을 이름만으로 연결하지 않음 |
| `items[].bboxMm` | 없음 | 미구현. 메시 실측값을 문서에서 추출한 치수와 구분해 전달 |
| `items[].current` | `draft.items` → `current_items` | 확정된 현재 옵션 보존, 고객이 요청한 필드만 변경 제안 |
| `history` | `draft.questions`, `draft.messages`의 최근 8개 | 질문·답변을 회차별로 변환. 대화 제한과 현재 옵션 우선순위 합의 |
| `materials` | 평가용 `policy.materials` | 운영 마스터를 주입. `sec_per_layer` 키를 지원 레이어 두께 목록으로 변환 |
| `finishes` | 평가용 `policy.finishes`와 재질의 `finishes_allowed` | 운영 목록과 재질별 허용 관계를 모두 전달. 현재 팀 입력에는 허용 관계가 없어 추가 공급 방식 합의 필요 |
| `keywords.caution`, `keywords.prohibited` | 정책 파일에는 목록이 있지만 모델 입력·판정에는 반영되지 않음 | 미구현. 목록을 주입하고 원문·답변·현재 사양서에 대한 검사 및 허용 목록 검증 추가 |
| `specFileUrl` | 로컬 파일 업로드 → `readSpec()` → `specPages` | 내부 파일 접근 방식으로 교체. PDF·이미지와 서명 URL을 외부 비교/백업 API에 전달하지 않음 |

## 출력

원본 모델 JSON, 시제품 서비스 응답, 최종 팀 API 응답을 구분한다. 내부 모델 JSON을 전부 팀 응답 모양으로 바꿔야 하는 것은 아니지만 아래 정보가 모두 생성·검증돼야 연결할 수 있다.

| 팀 API 출력 | 현재 결과의 대응 | 변환 규칙·남은 부분 |
| --- | --- | --- |
| `items[].itemNo` | `itemSuggestions[].itemNo`, 원본 `line_ref` | 기존 품목 번호만 허용. 새 품목 제안은 F1-06의 생성·고객 확인 흐름을 별도 합의 |
| `items[].fields.materialCode` | 원본 `material` → 제안 `fields.materialCode` | 허용된 재질만 제안. 미확정 `null`을 코드 문자열로 만들지 않음 |
| `items[].fields.quantity` | 원본 `quantity` → 제안 `fields.quantity` | 1~10,000 정수 검증. 100개 이상 검토 여부는 정책 판정과 구분 |
| `items[].fields.finishCodes` | 원본 `finishes` → 제안 `fields.finishCodes` | 생략 = 변경 제안 없음, `[]` = 명시적 후공정 없음. 미지원·충돌 요청을 정상 옵션으로 적용하지 않음 |
| `items[].fields.layerHeightMm` | 원본 `layer_height_mm` → 제안 `fields.layerHeightMm` | 지원 레이어만 제안. 고객 요청값과 시제품 적용 기본값 0.1을 구분 |
| `items[].fields.dimensionsMm` | `specPages[].dimensionsMm` | 제안 필드로 연결되지 않음. 문서 주장값으로 전달하며 `bboxMm`를 덮어쓰지 않음. 치수 비교·단위 확인은 후속 구현 |
| `items[].evidence` | `itemSuggestions[].evidence[]` | 배열을 필드별 객체로 변환하고 필드명도 변환. 문서는 페이지·원문, 텍스트는 원문 인용. 근거 존재가 모든 의미 오류 검출을 보장하지 않음 |
| `common.requestedDueDate` | `commonSuggestion.requestedDueDate` | 확정된 공통 날짜만 반환. 미언급·유연 납기·미확정의 의미와 고객의 명시적 날짜 해제 방법은 합의 필요 |
| `common.evidence` | 현재 공통 납기 근거 객체 없음 | 원본 `raw_fields.due`와 문서 페이지 등에서 근거를 연결하는 후속 구현 필요 |
| `missing` | 원본 `issues`의 누락과 서비스의 필수 질문 | 직접 대응 배열 없음. **현재 옵션과 유효한 제안을 합쳐도 비어 있는 재질·수량**을 산출. 기존 값이 있어도 새 요청의 충돌은 별도로 남김 |
| `conflicts[].message` | `issues`, `questions`의 메시지 | 누락·모호·미지원·충돌의 구분과 필드명 매핑 필요 |
| `conflicts[].options` | 없음 | 미구현. 자유 질문 문장을 쪼개 선택지로 간주하지 않음. 고객이 선택할 수 있는 유효한 대안을 구조화하고 정책으로 검증해야 함 |
| `questions` | `clarification_questions[].question` / `questions[].message` | 문자열 배열로 변환하되 품목·필드 연결은 내부에서 보존 |
| `flaggedKeywords` | 없음 | 미구현. 입력의 정책 목록에 있는 키워드만 반환. 누락·모델 실패에도 백엔드 정책 검사가 동작하도록 역할 합의 |
| `rawOutput` | `ModelResult.rawOutput`, 시도별 로그 | 현재 `Interpretation`에는 없음. 최종 출력과 재시도별 로그를 구분해 전달하고 입력·원출력 모두 마스킹한 뒤 저장 |

내부 필드명은 `material → materialCode`, `finishes → finishCodes`, `layer_height_mm → layerHeightMm`, `due → requestedDueDate`로 대응한다. 일반 문장형 질문만으로 버튼 선택지가 구현됐다고 간주하지 않는다.

## 처리 흐름과 소유 범위

| 항목 | 시제품 | 팀 서비스에서의 연결 기준 |
| --- | --- | --- |
| 제안 반환·저장 | SQLite에 pending 저장, `apply-suggestion`으로 적용 | `interpret`는 제안만 반환하고 저장하지 않음. 고객의 품목 `PATCH`로 옵션 저장 |
| 되물음 회차 | 최초 0회 + 후속 답변 최대 2회 | 명세의 2회 기준과 실패 회차 포함 방식을 합의. 스키마 재시도는 고객 답변 회차와 별도 |
| 미확정·실패 | `reviewReasons`, `MANUAL_INPUT_REQUIRED` | 백엔드가 회차·`needs_review`·검토 사유를 관리. AI가 견적 상태를 직접 변경하지 않음 |
| 검토 키워드 | 미구현 | AI 출력 보완과 백엔드의 원문·답변·현재 사양서 검사 연결 필요 |
| 동시 호출 | 4건 초과 즉시 거절 | 명세의 4~8건 제한·초과 대기 방식으로 변경 |
| 사용자 수정 보호 | 초안 버전 검사 | 고객 수정 뒤 제안이 덮어쓰지 않도록 화면 보호·고객 PATCH·소유 재확인과 연결 |

이번 MR에서는 이 대응표와 평가 근거를 제공한다. 운영 어댑터·키워드·구조화 선택지·누락 배열·문서 치수 연결이 모두 완료된 상태로 표시하지 않는다. 항목별 이번 티켓 포함 여부와 후속 이슈는 [리뷰 안내](REVIEW_GUIDE.md)에서 합의한다.
