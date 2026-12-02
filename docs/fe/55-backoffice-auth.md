# S15P31D110-55 백오피스 인증·접근 권한

검증일: 2026-11-03. 작업 범위는 이슈 55이며 견적 검토 목록(51), 운영자 주문 목록(53), 정책 편집 폼은 포함하지 않습니다.

## 연결 내용

- 루트의 기존 `SessionBootstrap`이 refresh 쿠키와 `GET /me`로 복원한 세션을 그대로 사용합니다. 백오피스에서 복원 요청을 추가하지 않습니다.
- `(backoffice)/layout.tsx`의 `RequireAuth`가 사이드바와 본문을 함께 보호합니다. 복원 중에는 노출하지 않고, 비회원은 검색 조건을 포함한 현재 주소를 `next`로 보존해 로그인으로 이동합니다. 고객은 `/quote/new`로 이동합니다.
- `/admin/users/layout.tsx`는 ADMIN만 허용합니다. 운영자는 직접 주소를 입력해도 `/ops/reviews`로 이동합니다.
- 공통 파일 변경은 백오피스 레이아웃과 `backoffice-nav.ts`의 역할별 메뉴 필터에 한정했습니다. 기존 세션 저장소·복원·RequireAuth·API 클라이언트와 목록 페이지는 수정하지 않았습니다.

## 역할 기준

정책 **조회**는 `docs/api.md` 9장 및 `backend/src/policy/policy.controller.ts`의 `RequireRoles('OPERATOR', 'ADMIN')`를 따릅니다. `docs/screens.md`의 정책 화면 ADMIN 표기는 편집 권한과 구분해서 적용했습니다.

| 기능                                                               | OPERATOR                   | ADMIN                       |
| ------------------------------------------------------------------ | -------------------------- | --------------------------- |
| `/ops/reviews`, `/ops/orders`, `/ops/dashboard`                    | 접근 허용                  | 접근 허용                   |
| `/admin/masters`, `/admin/pricing-policies`, `/admin/review-rules` | 조회 허용                  | 조회 허용                   |
| `/admin/users` 및 하위 경로                                        | 메뉴 숨김·직접 접근 차단   | 접근 허용                   |
| 정책 수정 API                                                      | 403, 기존 백엔드 권한 검사 | 허용, 기존 백엔드 권한 검사 |

정책 페이지는 현재 제목만 있는 골격입니다. 편집 UI는 후속 정책 화면 작업에서 ADMIN일 때만 표시해야 합니다. 이슈 55에서 정책 저장 기능이나 새 API는 추가하지 않았습니다.

## 401·403 처리

- 기존 `apiRequest`가 401에 대해 토큰을 갱신하고 한 번 재요청합니다. refresh도 401이면 기존 세션 만료 통지가 세션을 비우고 `RequireAuth`가 로그인으로 이동합니다.
- 갱신은 성공했는데 재요청이 401이면, 세션이 유지된 로그인 화면의 자동 복귀와 반복하지 않도록 백오피스 오류 화면에서 재시도를 제공합니다.
- 백오피스 `error.tsx`는 클라이언트 렌더로 전달된 `ApiError`의 403을 권한 안내와 역할별 첫 화면 링크로 표시합니다. 403만으로 로그아웃하거나 토큰 갱신·요청 재실행을 하지 않습니다.
- 후속 목록 화면에서 API 오류를 자체 상태로 처리한다면 401·403은 렌더 중 다시 던져 이 경계에 전달하거나 같은 인증·권한 분기를 적용해야 합니다. 이벤트 핸들러의 예외는 Next 오류 경계가 자동으로 잡지 않습니다.

## 검증 범위

샘플 백엔드 응답과 실제 공통 세션 저장소·RequireAuth·API 클라이언트를 조합한 테스트로 확인했습니다. 비회원·고객·운영자·관리자의 7개 경로, 복원 대기, 원래 주소 보존, 역할 변경 시 즉시 숨김, 401 갱신 실패 및 재요청 실패, 403 세션 유지, 일반 오류 재시도를 포함합니다.

실제 OPERATOR·ADMIN 계정과 실제 정책 수정 API 검증은 **미확인**입니다. 사용자 요청에 따라 샘플 응답 검증으로 진행했으며 Jira의 실제 계정 완료 조건을 충족한 것으로 처리하지 않았습니다. 정책 편집 UI의 ADMIN 제한도 해당 화면 구현 시 추가 검증이 필요합니다.

### 실행 결과

| 검증                           | 결과                                          |
| ------------------------------ | --------------------------------------------- |
| 관련 Vitest 7개 파일           | 91개 테스트 통과, 타입 오류 없음              |
| `pnpm --filter frontend lint`  | 통과                                          |
| `pnpm --filter frontend build` | 통과: 컴파일·TypeScript 검사·20개 페이지 생성 |

관련 테스트 명령은 다음과 같습니다.

```powershell
pnpm --filter frontend test -- 'src/app/(backoffice)/layout.test.tsx' 'src/app/(backoffice)/error.test.tsx' src/components/layout/backoffice-nav.test.ts src/components/layout/backoffice-sidebar.test.tsx src/features/auth/components/require-auth.test.tsx src/features/auth/stores/session-store.test.ts src/lib/api/client.test.ts
```

초기 build에서 새 레이아웃 테스트의 `params` 속성 누락을 발견해 테스트에 Next.js의 실제 레이아웃 계약을 반영했고, 최종 build에서 통과했습니다. 커밋·푸시·머지는 실행하지 않았습니다.
