# S15P31D110-242 Qwen 복구 후 실모델 확인·형식 호환 수정

작성: AI(이상민) / 2026-11-03 / 관련: 정의서 F2-04 · S15P31D110-113(MR !152) · S15P31D110-201(BE 설명 연결)

## 결론

- Qwen 서버가 복구돼 113 DFM 설명을 실제 모델로 처음 확인했다. **7회 모두 400으로 거절**돼 기본 문구로 대체됐다. 원인은 응답 형식(JSON Schema)의 `uniqueItems` 하나였다.
- `uniqueItems`를 빼자 **7회 모두 실제 AI 설명으로 성공**했다(PASS 1건은 원래대로 모델 생략). 판정·수치·단위는 한 건도 바뀌지 않았다.
- 한 번에 4.1~4.5초 걸렸다. BE 기본 기한 5초에 가까워 201에서 기한을 정할 때 참고해야 한다(아래).

## 원인

```text
400 Grammar error: Unimplemented keys: ["uniqueItems"]
```

- Qwen 서버의 형식 강제 기능이 `uniqueItems`를 지원하지 않아 모델 호출 전에 요청 전체를 거절했다(실패 22~135ms).
- 같은 서버에서 `type`·`properties`·`required`·`additionalProperties`·`const`·`enum`·`anyOf`·`items`·`minItems`·`maxItems`, `strict: true`는 받아들였다(진단 3회, 모두 200).
- 주소·키·모델 이름·`null` 상수·프롬프트 길이는 원인이 아니었다.

## 수정

| 파일                                                   | 내용                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `backend/src/ai/dfm-explanation.validation.ts`         | 권고 코드 배열의 `uniqueItems` 제거                                                                     |
| `backend/src/ai/qwen-dfm-explanation.provider.spec.ts` | 보내는 형식에 위 10개 키 말고 다른 키가 있으면 실패하는 시험. `uniqueItems`를 되돌리면 실패하는 것 확인 |

같은 권고 코드를 두 번 고른 답은 지금처럼 서버 검증(`validateExplanationAnswer`)이 거절하고 기본 문구를 둔다(기존 시험 `duplicate-advice`). 안전성은 그대로다.

## 실제 확인 (2026-11-03, PC, [JSON](242-live-evaluation.json))

`AI_MVP_ENABLE_MODEL=1`, 프롬프트 `dfm-explanation-r1`, 실제 호출 7회.

| 사례           | 결과      |   시간 |
| -------------- | --------- | -----: |
| 벽 FAIL        | AI        | 4.31초 |
| 벽 WARN        | AI        | 4.50초 |
| 미세 피처 WARN | AI        | 4.31초 |
| 오버행 WARN    | AI        | 4.30초 |
| 밀폐 공동 WARN | AI        | 4.41초 |
| 메시 FAIL      | AI        | 4.23초 |
| 크기 WARN      | AI        | 4.12초 |
| 모두 PASS      | 모델 생략 |    0초 |

- 8/8 통과, 실패 0. 7건 모두 판정·측정값·기준값·단위 그대로(`factsUnchanged`)
- 고른 권고: 벽 WARN은 보강 + 재질 운영자 확인, 메시 FAIL·크기 WARN은 각 권고 + 운영자 확인. 모두 허용 목록 안이다
- 이전(수정 전) 같은 명령: 7회 모두 `MODEL_ERROR`, 기본 문구

## BE 201에 넘길 것

- **기한**: `DfmExplanationService` 기본 기한은 5초인데 실제 응답이 4.1~4.5초다. 주문 해석과 같은 대기열에서 기다리면 더 길어져 기본 문구로 떨어지기 쉽다. 견적은 먼저 끝나고 설명은 비동기라 10초 이상을 제안한다.
- 이번 확인은 한 번에 1건씩 차례로 불렀다. 동시 호출 시간은 재지 않았다.

## 남은 것

- 주문 해석 실모델 평가(117)
- BE 201 연결 뒤 견적 흐름 안에서 실제 설명 저장 확인
