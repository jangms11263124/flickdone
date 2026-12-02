# S15P31D110-85 검토 조건·DFM 기준값 저장 API 연결 검증

검증일: 2026-11-09. 이슈 85(`/admin/review-rules`, 화면 13, F4-06)의 코드는 84번(`docs/fe/84-review-rules-ui.md`)에서 `GET /admin/policy`·`PATCH /admin/settings/REVIEW`·`PATCH /admin/settings/DFM` 연결까지 함께 들어갔습니다(79번 저장 틀 재사용). 이 문서는 그 연결을 **실제 백엔드와 실제 로그인한 ADMIN·OPERATOR 계정으로 확인한 결과**입니다. 이 이슈에서 화면 코드는 바꾸지 않았습니다.

## 검증 환경

- 로컬 일회용 PostgreSQL(pgvector 컨테이너, 포트 5434)에 현재 `develop`의 마이그레이션을 적용하고, `pnpm --filter backend db:seed:local`과 같은 도구(`backend/tools/local-policy.ts`)로 기본 정책(`AI/ai_mvp/assets/pricing-policy.json`, 버전 `2026.10-dummy-v1`)을 등록했습니다.
- 백엔드는 `develop` 그대로 포트 3020, 프론트는 `API_ORIGIN`을 그쪽으로 한 개발 서버입니다.
- 계정은 실제 `POST /auth/signup`으로 만든 뒤 역할만 DB로 ADMIN·OPERATOR로 올렸습니다. 프론트는 헤드리스 Chrome으로 실제 로그인 화면부터 조작했습니다.
- **공유 개발·QA 서버가 아닙니다.** 검증이 끝난 뒤 DB 컨테이너와 서버는 모두 지웠습니다.
- 기본 정책의 `REVIEW` 값: 금액 기준 3,000,000원, 수량 기준 100개, 되물음 2회, 레진 탱크 5,000,000mm³(5L), 회신 목표 8영업시간, 치수 허용 0.1, 주의 키워드 12개, 금지 키워드 4개. `DFM`: 0.4 · 0.3 · 0.3.

## API 응답 (직접 호출)

| 확인 항목                                                                                     | 응답                                                                                  |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| ADMIN · OPERATOR 정책 조회                                                                    | 둘 다 `200`, `settings.REVIEW`·`settings.DFM` 포함, `version`이 다음 `baseVersion`    |
| OPERATOR가 `PATCH /admin/settings/REVIEW`                                                     | `403 FORBIDDEN`                                                                       |
| ADMIN이 REVIEW 저장(`resin_tank_mm3`·`ai_clarification_max_rounds`·키워드 변경, `changeNote`) | `200`, 새 정책 전체 반환. 바꾼 값이 응답과 이후 조회에 그대로 있음                    |
| 이미 쓴 `baseVersion`으로 다시 저장                                                           | `409 POLICY_VERSION_CONFLICT`                                                         |
| `ai_clarification_max_rounds` 11 · 0                                                          | `400 VALIDATION_FAILED`, `details.fields[0].path = value.ai_clarification_max_rounds` |
| `resin_tank_mm3` 0                                                                            | `400`, `value.resin_tank_mm3`                                                         |
| 키워드에 빈 글자                                                                              | `400`, `value.keywords.1` (순번 경로)                                                 |
| `dimension_tolerance` 1.5                                                                     | `400`, `value.dimension_tolerance`                                                    |
| ADMIN이 DFM 저장                                                                              | `200`, 새 버전                                                                        |
| DFM `overhang_warn_ratio` 2                                                                   | `400`, `value.overhang_warn_ratio`                                                    |

- 화면의 400 필드 연결(`mapSettingIssues`)이 가정한 경로 `value.<필드>`가 실제 응답과 같습니다. 키워드 배열 오류는 `value.keywords.<순번>`이라 키워드 대화상자에서는 목록 칸에, 검토 조건 대화상자에서는 안내 영역에 붙습니다.
- 서버의 오류 사유(`reason`)는 영어 검증 문구입니다(예: `Too big: expected number to be <=10`). 화면이 같은 범위를 먼저 검사해 이 문구는 화면 범위를 벗어난 값을 API로 직접 보낼 때만 나옵니다.

## 화면 (실제 로그인, 실제 백엔드)

| 구분     | 확인 항목                                                                                                                                                    | 결과 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---- |
| OPERATOR | 로그인, 실제 정책이 세 카드에 보임(탱크 L, 되물음, 키워드 칩 개수), 조회 전용 안내, 수정 버튼 없음                                                           | 통과 |
| ADMIN    | 로그인, 실제 정책이 세 카드에 보임, 대화상자 초기값이 실제 값(리터·퍼센트)                                                                                   | 통과 |
| ADMIN a  | 탱크 3.5L → `resin_tank_mm3` 3,500,000, 되물음 3, 변경 사유 저장. 고치지 않은 키워드·기준은 그대로, 새 정책 버전, 화면 알림과 값 갱신, DB `change_note` 기록 | 통과 |
| ADMIN b  | 주의 키워드 추가, 금지 키워드 삭제가 반영되고 탱크·되물음은 a의 값 그대로                                                                                    | 통과 |
| ADMIN c  | DFM 오버행 40% → 0.4, 벽 두께 0.45 저장, REVIEW는 그대로                                                                                                     | 통과 |
| ADMIN d  | 대화상자를 연 사이 다른 관리자가 먼저 저장 → 409 안내, `최신 정책 다시 불러오기`로 그 값이 보임, 거절된 저장은 버전을 만들지 않음                            | 통과 |
| ADMIN e  | 옛 스냅샷(되물음 0)을 DB로 만들어 두면 0회가 그대로 조회되고, 고치지 않아도 화면이 막은 뒤 1~10으로 고치면 저장됨                                            | 통과 |
| ADMIN f  | `ACTIVE` 정책은 항상 1개, 이전 버전은 `RETIRED`                                                                                                              | 통과 |

- 깨끗한 DB에서 한 번에 돌려 화면 27개 항목(OPERATOR 5, ADMIN 22), API 13건이 모두 통과했습니다.
- 저장 1번 = 정책 버전 1개를 DB 행 수로 확인했습니다. REVIEW 저장 두 번(검토 조건, 키워드)은 버전 두 개이고, DFM 저장은 따로 한 개입니다.
- 다른 관리자의 저장은 같은 서버에 API로 직접 보내 흉내 냈고, 옛 스냅샷은 `pricing_policies.snapshot`을 SQL로 고쳐 만들었습니다.

## 이슈 완료 조건 대응

- REVIEW·DFM 현재 설정 조회와 저장 API 연결: 완료. 실제 백엔드로 확인했습니다.
- `baseVersion`·변경 사유 및 서버 검증 오류·버전 충돌 처리: 완료. 실제 400 필드 경로와 409를 확인했습니다.
- 성공 후 정책 버전·설정값 갱신과 관리자 전용 수정 권한: 완료. OPERATOR는 수정 버튼이 없고 서버도 403으로 막습니다.
- `REVIEW.resin_tank_mm3`·`ai_clarification_max_rounds`의 조회·저장·새 버전 반영: 완료(위 ADMIN a, e와 API 항목).

## 알려진 한계 · 미확인

- **정책 변경이 실제 견적 판정에 반영되는지는 실행해 보지 않았습니다.** 백엔드 코드에서 이 값들을 읽는 곳만 확인했습니다: `pricing-engine.ts`(금액·수량·탱크 기준), `dfm/evaluate-dfm.ts`(벽 두께·미세 형상·오버행), `ai/quote-intake.service.ts`(되물음 횟수·치수 허용), `quotes/quote-persistence.ts`(회신 목표). 화면의 "이후 견적 판정에 바로 반영돼요" 안내는 이 코드 읽기에 근거한 것입니다.
- 공유 개발·QA 서버와 실제 운영 데이터의 정책에서의 동작은 확인하지 않았습니다.
- 실제 키워드 목록(기본 정책 12개·4개)이 서버에서 어떻게 판정에 쓰이는지, 같은 글자가 두 목록에 있을 때 서버가 어느 쪽을 따르는지는 이 화면 범위가 아닙니다(화면은 반대 목록 중복을 막습니다).
- 서버 400의 `reason`이 영어라서, 화면 범위를 벗어나는 값을 API로 보내면 영어 문구가 칸에 붙습니다. 화면 입력으로는 나오지 않습니다.

## 재현 방법

```powershell
# 일회용 DB(포트 5434) 준비 후, DATABASE_URL·JWT_SECRET·PORT=3020을 환경에 둔 상태에서
pnpm --filter backend db:migrate
node -r ts-node/register backend/tools/local-policy.ts apply   # backend 폴더에서, 기본 정책 등록
pnpm --filter backend start
$env:API_ORIGIN = 'http://localhost:3020'; pnpm --filter frontend dev
```

회원가입(`POST /auth/signup`, 약관 동의 필요)으로 계정을 만든 뒤 DB에서 `users.role`만 올립니다. 계정 정보와 접속 문자열은 저장소에 두지 않았습니다.
