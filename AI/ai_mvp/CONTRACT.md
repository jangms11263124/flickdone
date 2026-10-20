# AI 주문 접수 연결 계약 0.1.0

> 이 문서는 기존 로컬 시제품의 계약이다. [팀 API 명세](../../docs/api.md) 5.2·12.2와 다른 pending 저장·apply-suggestion·회차 계산을 포함한다. 운영 연결 시에는 팀 명세를 기준으로 합의하며, 이 계약을 그대로 확정 API로 사용하지 않는다. 현재 차이는 [실행 안내](README.md)에 정리했다.

입력·출력 필드별 대응과 `flaggedKeywords`·구조화 선택지 등 미구현 부분은 [API 대응표](../API_MAPPING.md)를 따른다.

요구사항 v1.1과 팀 API 2.4·5.2에 맞춘 **실행 가능한 검토안**이다. 팀 API의 확정 버전으로 간주하지 않는다. AI 프롬프트 후보 v1.1.0·요구사항 v1.1·이 서비스 계약의 버전은 각각 구분한다.

## 입력 문맥

서버가 `quoteNo`, `draftVersion`, 기준 시각·KST, 정책 버전, 연결 파일·단위, 현재 품목과 질문·대화를 관리한다. 모델에는 입력·마스터만 보내고 평가 정답을 보내지 않는다. 파일 ID와 품목 번호는 서버가 발급한다.

모델의 `ITEM-1` 등은 서버의 기존 itemNo를 가리키고 `NEW-1`은 새로운 옵션 줄의 제안이다. 모델이 운영 itemNo를 새로 발급하지 않는다. 같은 fileId의 복수 품목을 허용한다. 품목을 삭제해도 다음 번호는 재사용하지 않는다.

## 제안 응답

```json
{
  "interpretationId": "서버 발급 ID",
  "baseDraftVersion": 1,
  "contractVersion": "ai-intake-service-0.1.0",
  "itemSuggestions": [
    {
      "itemNo": 1,
      "fileId": "fil_sample_002",
      "lineRef": "ITEM-1",
      "fields": { "materialCode": "STD_GREY", "quantity": 3, "finishCodes": ["SANDING"] },
      "evidence": [ { "itemNo": 1, "field": "quantity", "source": "TEXT", "quote": "3개" } ]
    }
  ],
  "commonSuggestion": {},
  "questions": [],
  "issues": [],
  "manualInputRequired": false,
  "specReviewed": true,
  "model": "qwen3.8-27b",
  "promptVersion": "intake-service-v1.1-20261020-r5"
}
```

- `fields`의 생략은 변경 제안 없음이다. 고객이 입력한 값은 유지한다.
- 재질·수량 미확정은 저장 옵션에서 null이다. 수량은 1~10,000 정수, 100 이상은 검토 사유다.
- 후공정은 고객이 선택한 옵션만 저장한다. 필수 BASIC·SUPPORT_REMOVAL의 가격 적용은 견적 엔진이 담당한다.
- 정밀도 기본값은 서버의 0.1mm다. 0.05mm는 재질이 지원해야 한다. 미지원 요청을 정상값으로 몰래 치환하지 않는다.
- 납기는 견적 공통이다. 라인별 날짜가 다르면 선택 질문을 반환한다. 과거·유효하지 않은 날짜는 확정하지 않는다.
- 근거에는 텍스트 인용, 문서이면 사양서 ID와 페이지를 포함한다. 문서 치수는 문서의 주장으로 보존하며 실제 메시 측정값을 덮어쓰지 않는다.

## 저장·횟수·동시 수정

모델 호출은 DB 잠금 밖에서 한다. 응답 저장 전에 초안 버전을 다시 확인한다. 그 사이 고객 수정이 있으면 409로 버리고 기존 옵션을 유지한다. 한 견적의 동시 AI 해석은 거부한다.

최초 추출은 되물음 0회다. 미해결 질문이 있는 상태에서 고객이 추가 답변하면 1회씩, 최대 2회다. 모델의 스키마 재시도 1회와 별개다. 두 차례 뒤 미해결이면 `AI_UNRESOLVED`, 두 실패 회차면 `AI_REPEATED_FAILURE`를 기록한다. 이 사유는 검토 분기 입력이며, 이 모듈이 견적을 직접 IN_REVIEW로 바꾸지는 않는다.

## 로컬 HTTP 예제

| 요청 | 본문·역할 |
| --- | --- |
| `GET /api/v1/meta` | 예제 연결 파일·마스터·모델 활성 여부 |
| `POST /api/v1/quotes` | `{items:[{fileId}]}`. 로컬 예제 파일 레지스트리 사용 |
| `GET /api/v1/quotes/{quoteNo}` | 현재 초안·옵션·질문·제안 |
| `POST .../interpret` | `{baseDraftVersion,text,answerQuestionIds?}` |
| `POST .../apply-suggestion` | `{baseDraftVersion,interpretationId}`. 로컬 고객 확인용 어댑터 경로 |
| `PATCH .../items/{itemNo}` | `{baseDraftVersion,options:{quantity?,materialCode?,finishCodes?,layerHeightMm?}}` |
| `POST .../items` | `{baseDraftVersion,fileId}`. 같은 파일의 다른 옵션 줄 추가 |
| `DELETE .../items/{itemNo}` | `{baseDraftVersion}`. 번호 재사용 금지 |
| `PATCH /api/v1/quotes/{quoteNo}` | `{baseDraftVersion,requestedDueDate}`. 날짜 null은 고객의 명시적 해제 |
| `POST .../spec` | `{baseDraftVersion,fileName,dataBase64}`. 로컬 사양서 업로드/전사 예제 |

정식 서비스에서는 파일 업로드·서명 URL·로그인·소유 확인·OpenAPI와 통합한다. `apply-suggestion`·`spec` 경로와 SQLite의 draft snapshot은 팀 운영 명세에 자동 추가된 항목이 아니다.
