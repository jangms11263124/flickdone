# frontend

고객 화면·운영자 백오피스. Next.js(App Router) + React 19 + TypeScript + Tailwind CSS v4

## 실행

    pnpm install                  # 저장소 루트에서 한 번
    pnpm --filter frontend dev    # http://localhost:3001 (백엔드가 3000을 씀)
    pnpm --filter frontend lint
    pnpm --filter frontend test   # vitest
    pnpm --filter frontend build

- 모델 제작 → 견적의 방향 전환은 개발 서버의 `/dev/model-orientation`에서 로그인 없이 확인한다. 같은 비대칭 의자의 GLB·STL을 실제 뷰어로 표시하며, ‘수정 전 오류 재현’과 ‘견적으로 전환 · 수정 적용’으로 비교한다. AI 생성·파일 등록 API·견적 계산을 검증하는 화면은 아니다. 샘플 재생성: 저장소 루트에서 `node frontend/scripts/generate-orientation-samples.mjs`. 운영 빌드에서는 페이지를 열 수 없다.
- `test`는 먼저 `next typegen`으로 Next 라우트 타입(`LayoutProps`·`PageProps`, `.next/types/`)을 만든다. 이 타입은 `next dev`·`build` 때 생겨서, `.next`가 없는 새 저장소에서는 vitest 타입 검사가 "Cannot find name 'LayoutProps'"로 실패하기 때문이다. `tsc`를 직접 돌릴 때도 먼저 `pnpm --filter frontend exec next typegen`을 실행한다.
- 브라우저는 `/api/v1`을 항상 같은 출처로 부른다(백엔드에 CORS가 없고 refresh 쿠키가 SameSite=Strict).
- **개발**: `next dev`가 `next.config.ts` rewrites로 백엔드(`API_ORIGIN`, 기본 `http://localhost:3000`)에 넘긴다.
- **운영**: 앞단(nginx)이 `/api/v1`을 백엔드로 바로 보내고 `X-Forwarded-For`를 붙인다(백엔드 `TRUST_PROXY_HOPS`를 그에 맞춤). 운영 빌드는 기본으로 Next가 넘기지 않는다. Next 프록시는 `X-Forwarded-For`를 붙이지 않아, 거치면 백엔드가 모든 사용자를 같은 IP로 보고 IP별 가입·로그인 제한이 서비스 전체에 걸린다.
- `API_ORIGIN`은 빌드할 때 읽힌다. 로컬에서 바꾸려면 `frontend/.env.local`에 적는다. 운영 빌드에 값을 주면 Next가 넘긴다(위 IP 문제 주의).
- **보안 헤더 CSP**: `src/proxy.ts`가 화면 요청마다 새 nonce로 붙인다(규칙은 `src/lib/csp.ts`). 스크립트는 우리 출처 · nonce · 카카오 우편번호 CDN만 실행된다. 새 외부 출처(스크립트 · iframe · 이미지 · 연결)를 쓰면 `csp.ts`에 더한다. 안 더하면 브라우저가 막고 콘솔에 CSP 위반이 뜬다. 인라인 `<script>`는 루트 레이아웃처럼 `x-nonce` 요청 헤더의 nonce를 붙여야 실행된다.
  - nonce는 요청마다 달라서 화면은 모두 요청 때 그린다. 루트 레이아웃이 요청 헤더를 읽고 `instant = false`를 둔다. 빌드 때 미리 만든 HTML의 인라인 스크립트에는 nonce가 없어 막히기 때문이다. `next build` 결과에 정적 화면(`○`)은 아이콘 파일뿐이고, 화면은 `ƒ`, 동적 경로 6개(`/orders/[orderNo]`, `/quotes/[quoteNo]`와 `/edit` · `/order`, `/backoffice/ops/orders/[orderNo]`, `/tactilemuseum/[number]`)는 `◐`로 나온다. `◐`도 루트 레이아웃이 요청을 기다려 미리 만든 HTML 없이 요청 때 그려지고 스크립트마다 nonce가 붙는다.
  - 저장소 서명 URL 출처(올리기 · 3D 뷰어 · 작품 사진 · 녹음 · 파일 받기)는 서버가 요청 때 `CSP_STORAGE_ORIGINS`(공백 · 쉼표로 여러 개)를 읽고, 비우면 운영 KakaoCloud Object Storage(`https://objectstorage.kr-central-2.kakaocloud.com`)다. 백엔드 `STORAGE_PUBLIC_ENDPOINT`(없으면 `STORAGE_ENDPOINT`)와 출처가 같아야 한다. 로컬 저장소 · 가짜 API를 쓰면 `frontend/.env.local`에 적는다.
  - 서버 `compose.server.yml`은 Compose 입력 파일(`dev.compose.env` 또는 QA용 파일)의 `CSP_STORAGE_ORIGINS`를 FE 컨테이너로 전달한다. 변경 후 이미지 재빌드 없이 FE 컨테이너를 재생성한다. [서버 설정 안내](../infra/WEB.md#csp-저장소-출처와-hsts)를 따른다. 로컬 `compose.local.yml`에는 이 값의 전달 설정이 없으므로 `frontend/.env.local` 안내는 로컬 Next 직접 실행 기준이다.
  - 개발 서버만 `'unsafe-eval'`을 더 연다(React가 서버 오류 위치를 보여 줄 때 쓴다).
- 입금 계좌(`NEXT_PUBLIC_DEPOSIT_BANK` · `NEXT_PUBLIC_DEPOSIT_ACCOUNT` · `NEXT_PUBLIC_DEPOSIT_HOLDER`)는 `features/orders/utils/deposit-account.ts`의 `depositAccount()` 하나로 읽는다. 화면 코드에 계좌를 적지 않는다. 빌드할 때 화면 코드에 박히므로 바꾸면 다시 빌드하고, 셋 중 하나라도 비면 시연용 계좌(5차 QA 더미 통장 `TEMPORARY_DEPOSIT_ACCOUNT`)를 쓴다. Docker 이미지 빌드는 이 값을 넘기는 빌드 인자가 아직 없어 시연용 계좌로 만들어진다([docs/screens.md](../docs/screens.md) 4장 '고객 결제 방법').

## 폴더 구조

노션 팀 컨벤션 "폴더 구조 규칙 → FE"를 따른다. 소스는 모두 `src/` 아래에 두고 `@/`로 가져온다(예: `@/lib/...`).

    src/
    ├── app/             라우팅·페이지·레이아웃만
    │   ├── (auth)/        고객 로그인·가입 01, 비밀번호 재설정, 초대 수락
    │   ├── (customer)/    고객 화면 02~08
    │   └── backoffice/    백오피스 (/backoffice/…)
    │       ├── (auth)/      관리자 로그인 · 비밀번호 재설정 (/backoffice/login, /backoffice/password-reset)
    │       └── (console)/   운영자 화면 09~13 (/backoffice/ops, /backoffice/admin)
    ├── assets/          폰트·아이콘 원본
    ├── components/      공통 컴포넌트 (layout/, ui/)
    ├── features/        기능별 api·components·hooks·stores·types
    ├── lib/             도메인과 무관한 유틸·라이브러리 설정
    ├── shared/          여러 기능이 함께 쓰는 constants·hooks·types
    └── styles/          전역 스타일·디자인 토큰·글꼴 설정

- `(auth)`, `(customer)`, `(console)`은 주소에 나타나지 않는 라우트 그룹이다. 그룹마다 레이아웃(고객 헤더, 백오피스 사이드바 등)을 따로 둔다.
- 백오피스는 고객 화면과 주소 · 로그인 창을 나눈다. 화면은 모두 `/backoffice` 아래에 있고 로그인은 `/backoffice/login`이다. 옮기기 전 주소(`/ops/…`, `/admin/…`)는 `next.config.ts`의 `redirects`가 새 주소로 넘긴다.
- 화면별 라우트·담당은 [docs/screens.md](../docs/screens.md).
- 아직 파일이 없는 폴더는 처음 쓰는 작업에서 만든다. 정적 파일은 `src/` 밖의 `public/`에 둔다.

## 디자인 시스템

- 공개 촉각 미술관(`/tactilemuseum`·`/tactilemuseum/[number]`)은 사용자 요청에 따라 `museum`(베이지)·`museum-contrast`(고대비) 전용 토큰을 사용한다. 헤더의 고대비 버튼으로 전환하고 3D 모델·눈금도 함께 바뀐다. 기존 `/exhibits`는 번호·음성 안내 화면 및 서비스 테마를 유지한다. 상세 및 검증 제한은 [미술관 구현 기록](../docs/fe/412-tactile-museum.md)을 따른다.

디자인 시스템(design-system-samsung v1.2.1)의 토큰·글꼴을 Tailwind 테마와 shadcn/ui에 연결해 두었다. 선정 이유는 [docs/library-comparison.md](../docs/library-comparison.md).

- 고객 화면을 만들거나 고치기 전에 [docs/ui-rules.md](../docs/ui-rules.md)(화면 규칙: 버튼 위계, 카드, 상태 표시, 휴대폰 배치, 문구)를 먼저 읽는다. 운영 화면은 그 문서 1장의 범위를 따른다.
- 토큰 원본은 `src/styles/tokens.json`, `tokens.css`는 생성본이라 직접 고치지 않는다. 값을 바꾸면 `pnpm --filter frontend tokens`로 다시 만든다(색 대비 검사 포함).
- `src/styles/globals.css`가 토큰을 Tailwind 이름에 잇는다. 색·크기를 숫자로 쓰지 말고 아래 클래스를 쓴다.
  - 색: shadcn 이름(`bg-background` `text-foreground` `bg-primary` `text-muted-foreground` `border-input` …)과 디자인 시스템 이름(`bg-canvas` `bg-stage` `text-success`/`bg-success-bg` `warning` `danger` `info` `lavender` …)
  - 소셜 로그인 버튼 색: `bg-google` `border-google-border` `text-google-text` `bg-kakao` `text-kakao-text`. 두 회사 가이드 색이라 그 버튼에만 쓴다
  - 모서리: `rounded-badge` `rounded-field` `rounded-card` `rounded-stage` `rounded-dialog` `rounded-board` `rounded-button`
  - 글자: `text-display` `text-page` `text-section` `text-title` `text-body` `text-label` `text-caption` `text-price`
  - 그 밖: `shadow-surface` `shadow-dialog` `max-w-content`. 간격은 Tailwind 기본(`p-4` = 16px)이 디자인 시스템 간격 단위와 같다
- **서비스 화면의 테마 선택은 환경 변수 없이 항상 제공한다.** 고객·인증 헤더에서 라이트·다크를 전환하고 운영 사이드바에서 시스템 설정도 선택한다. 최초 방문은 시스템 설정을 따르며 선택값은 브라우저에 저장한다. 랜딩은 다크 고정이다.
- 저장된 선택이 없는 방문은 시스템 설정을 따르고, 선택은 브라우저의 `flickdone.theme`에 저장한다. OS 변경과 탭 간 변경을 반영하며, 저장소 차단 시 현재 탭에서만 유지한다. 랜딩(`/`)은 항상 다크이며 사용자 선택은 변경하지 않는다. 인쇄는 라이트로 유지한다.
- `features/theme`이 첫 페인트 및 클라이언트 이동의 `data-theme`를 관리한다. 공통 색 클래스와 `dark:` 접두사는 이 속성을 따른다. 3D 뷰어 모델·격자 색도 `tokens.json`의 `viewer-*` 값을 따른다. 조명은 재질 표현을 유지하기 위해 테마 간 동일하다. 검수 항목은 [테마 QA](../docs/fe/365-service-theme-qa.md) 참고.
- 글꼴은 Pretendard 서브셋 3개와 JetBrains Mono 서브셋 2개(`src/assets/fonts/`)를 우리 서버에서 준다. 파일명·견적번호처럼 글자를 하나씩 읽어야 하는 값은 `font-mono`(JetBrains Mono, 한글은 Pretendard)를 쓴다. 금액·수량은 `font-mono` 대신 `tabular-nums`로 자릿수를 맞춘다.
- 컴포넌트는 `pnpm --filter frontend exec shadcn add <이름>`으로 `src/components/ui/`에 받은 뒤, 디자인 시스템의 컴포넌트 계약(버튼은 알약형·48px 등)에 맞게 고쳐 쓴다.
  - 받은 파일의 `import { cn } from 'cn'`은 `@/lib/utils`로 바꾼다(안 바꾸면 lint 오류). 이 `cn`은 디자인 토큰 이름을 알고 있어서 `text-label`(글자 크기)과 `text-foreground`(색)를 함께 남긴다. `globals.css`에 토큰 이름을 더하면 `src/lib/utils.ts`에도 더한다(`utils.test.ts`가 확인).

## 공통 컴포넌트

`src/components/ui/`. 화면에서 버튼·입력·배지를 직접 만들지 말고 이것을 쓴다.

    <form onSubmit={…}>
      <Field label="이메일" description="가입할 때 쓴 이메일" error={errors.email}>
        <Input name="email" type="email" autoComplete="email" />
      </Field>
      <Button type="submit" variant="primary" loading={pending} loadingText="로그인 중">
        로그인
      </Button>
    </form>

- **Button**: `variant`는 `primary`(한 행동 그룹에 하나만)·`secondary`(기본)·`quiet`·`danger`. `size="icon"`은 아이콘만 있는 44px 버튼이라 `aria-label`을 꼭 준다.
  - 폼을 실수로 제출하지 않도록 `type` 기본값이 `button`이다. 제출 버튼은 `type="submit"`.
  - 요청 중에는 `loading`(+ `loadingText`)을 준다. 누를 수 없게 되어 두 번 제출되지 않고, `aria-busy`와 처리 중 문구가 붙는다.
  - 링크를 버튼 모양으로: `<Link href="/quote/new" className={buttonVariants({ variant: 'primary' })}>`.
- **Field**: `label`·`description`·`error`를 주면 안의 입력(`Input`·`Textarea`·`Select`·`NativeSelect`)에 `id`·`aria-describedby`·`aria-invalid`가 자동으로 붙는다(`Select`는 열기 칸 `SelectTrigger`에). Field 하나에 입력 하나를 넣고, `id`가 필요하면 입력에 준다(없으면 자동).
  - 오류가 나도 사용자가 입력한 값은 지우지 않는다. `disabled`·`readOnly`는 입력에 그대로 준다.
  - 오류 문구는 입력에 연결돼 읽히고 바로 소리 내 알리지는 않는다(`role="alert"` 없음). 제출할 때 첫 오류 입력으로 포커스를 옮긴다.
  - 고객 화면의 선택 상자는 `Select`(`src/components/ui/select.tsx`)를 쓴다. 브라우저 기본 목록 대신 칸과 같은 너비의 카드 색 목록이 칸 바로 아래에 열린다. 휴대폰에서도 같은 목록이 열리고, 선택지가 10개 이하라 충분하다(`docs/screens.md` 5장 26번).
    - `<Select value onValueChange><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value>…</SelectItem></SelectContent></Select>`.
    - `SelectItem`의 `value`는 빈 문자열을 쓸 수 없다. '전체'처럼 조건 없음은 따로 정한 값으로 넣고, 주소 · 조회에서 조건 없음으로 바꾼다.
    - 고른 값은 `onValueChange`로 받는다. 폼에 남는 숨은 값은 늦게 바뀌니 `FormData`로 읽지 않는다.
    - 테스트(jsdom)에서는 `src/components/ui/test-select.ts`의 `fillSelectDom()`을 파일 맨 위에서 부르고 `chooseOption(열기 칸, '항목')`으로 고른다.
  - 운영 화면(09 · 10)은 아직 휴대폰 기본 선택 화면이 열리는 `NativeSelect`·`NativeSelectOption`을 쓴다. 운영 화면 디자인을 맞출 때 `Select`로 함께 바꾼다.
- **Badge**: `tone`은 `neutral`(기본)·`success`·`info`·`warning`·`danger`·`lavender`·`plain`·`muted`. 상태는 색만으로 구분하지 않고 항상 문구로 쓴다(예: `PASS · 제작 가능`).
  - `success`·`warning`·`danger`에는 아이콘이 기본으로 붙는다. `icon`으로 바꾸거나 `icon={null}`로 뺀다.
  - `lavender`는 `AI 제안` 배지에만 쓴다.
  - `plain`(진행 중)·`muted`(끝난 것)는 배경 없이 글자만 보인다(글자 크기는 다른 배지와 같다). 고객 화면 상태에 쓴다(`docs/screens.md` 5장 27번).
- **MiddleTruncate**: 폭이 정해진 칸의 파일명. 길면 끝 10글자(버전·확장자)를 남기고 가운데를 줄인다(`housing_cover_assemb…ly_v12.stl`). 끝을 자르면 `v12`·`v13`이 같아 보이기 때문. 글꼴은 감싸는 쪽에서 `font-mono`로 준다.
- **Menu**(`src/components/ui/menu.tsx`): 누르면 펼치는 행동 목록(02 모델 칩 '추가 ▾' → 파일 · 말로 만들기). `trigger`에 버튼 하나, `items`에 `{ id, label, onSelect, disabled? }`. 목록 모양은 `Select` 목록과 같고 화살표 · Enter · Esc로 쓴다(Radix).
- **TabList**(`src/components/ui/tabs.tsx`): 칸을 반씩 나눈 탭. 패널에는 `tabPanelProps(id, value, selected)`를 펼쳐 붙이면 탭과 이어지고 고르지 않은 패널은 숨는다. 화살표 · Home · End로 옮긴다.
- **AI 대화 부품**(`src/components/chat/`, 02 · 말로 만들기가 같이 쓴다):
  - `ChatComposer`: 대화 입력창(탭 아래 입력창, 말로 만들기 되물음 답 칸). 값은 부르는 쪽이 들고(`value` · `onValueChange`, 예시 칩이 채움), `onSend`는 앞뒤 공백을 뺀 글을 받는다. Enter · Ctrl+Enter · ⌘+Enter로 보내고 Shift+Enter · 한글 조합 중 Enter는 보내지 않으며, 터치 화면은 Enter가 줄바꿈이다(Ctrl · ⌘를 함께 누르면 보낸다). `keyHint`를 주면 아래에 "Enter 보내기 · Shift+Enter 줄바꿈"을 키보드 화면에만 보이고(터치 화면은 숨김, 입력 칸 설명으로 잇지 않음), `hint`는 늘 보이는 안내로 입력 칸 설명(`aria-describedby`)에 잇는다. `error`를 주면 칸 아래 빨간 글(`role="alert"`)로 바로 읽고 입력 칸 설명에 잇는다. 02 오른쪽 칸에서는 `AssistantPanel`이 받침(위 구분선 · `bg-secondary`) 위에 둔다(docs/ui-rules.md 2.9 · 2.16).
  - `ChatLog`: 대화 목록. 처음부터 있는 안내(인사 · 최근 견적)는 `intro`에, 새 메시지는 `children`에 넣는다(children만 `role="log"`로 읽힘). `scrollKey`가 바뀌면 맨 아래로 내린다.
  - `ChatBubble`(고객 글) · `ChatCard`(AI 카드, `tone="quiet"`는 배경 없음. 제목 앞 아이콘은 기본으로 없고 `icon`을 줄 때만 붙는다. AI 표시 반짝이는 탭에만 둔다, `docs/screens.md` 5장 19번) · `ChatNote`(카드 안 작은 안내, 앞에 ⓘ).
  - `ExampleChips`: 눌러서 입력창을 채우는 예시(보내지 않는다). 테두리 없이 옅은 바탕으로 가볍게 보인다. 글 그대로인 예시는 따옴표로 보이고, `{ label, text, note? }`를 주면 이름만 보이고 누르면 `text`를 채운다. `ChoiceChips`: 하나만 고르는 선택지(라디오). 이름 아래 작은 글은 `detail`(02 되물음은 재질 금액 · 받는 동안 '계산 중'). 고르는 칩 모양은 `choiceClassName`을 같이 쓴다.
  - 02 말로 만들기 대화는 `features/model-jobs/components/gen-chat.tsx`(`GenChat`), 모델 칸은 `gen-stage.tsx`(`GenStage`), 제작 조건 화면의 흐름 · 이 탭에 적어 두기는 `hooks/use-quote-gen.ts`다(`docs/screens.md` 5장 72 ~ 76번).
  - 02 제작 조건 화면의 대화 상태(보낼 글 대기 · 첫 화면 글 자동 해석 · AI가 채운 조건 저장)는 `features/quotes/hooks/use-conditions-chat.ts`, 화면은 `conditions-chat.tsx`다(`docs/screens.md` 5장 46번).
- **단위 칸**(`features/files/components/unit-field.tsx`): 올릴 파일의 mm · inch. 첫 화면과 제작 조건 화면이 같이 쓰고, 고른 값은 `useUploadUnit()` · `setUploadUnit()`(탭 안에서만 기억)으로 두 화면이 나눈다(`docs/screens.md` 5장 36번).
- **상태 배지**(`src/components/status/`): 견적·주문·결제·DFM 상태값은 문구를 직접 만들지 말고 아래 배지를 쓴다. 문구는 와이어프레임 v1.0이고, 톤은 화면마다 다르다(`docs/screens.md` 5장 27번).

  ```
  <QuoteStatusBadge status={quote.status} />                       // 견적 도착
  <OrderStatusBadge status={order.status} />                       // 제작 중
  <PaymentStatusBadge
    status={order.paymentStatus}
    orderStatus={order.status}                                     // 취소·반려 주문의 UNPAID → 결제 없음
    remakePending={order.remakeCharge.pending}                     // 상세에만 있음. true면 추가 결제 대기
  />
  <DfmBadge verdict={item.dfm.verdict} warnCount={warnCount} />    // 고객: 제작 가능 · 경고 3개 · 제작 어려움
  <DfmCheckBadge verdict={check.verdict} />                        // 규칙 하나: 통과 · 경고 · 제작 어려움
  <OrderStatusBadge status={order.status} audience="operator" />   // 운영자(09 · 10 등): PRINTING
  <OrderProgressStatus status={order.status} paymentStatus={order.paymentStatus} /> // 고객 목록(08): 주문 상태 + 결제 한 칸
  ```

  | 구분 | 상태값 → 고객 문구(고객 톤 / 운영자 톤)                                                                                                                                                                                                                                                   |
  | ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | 견적 | `DRAFT` 작성 중(plain / neutral) · `IN_REVIEW` 검토 중(plain / warning) · `QUOTED` 견적 도착(plain / info) · `ACCEPTED` 주문됨(muted / success) · `REJECTED` 반려(danger) · `EXPIRED` 만료(muted / neutral)                                                                               |
  | 주문 | `RECEIVED` 접수(plain / neutral) · `REVIEWING` 확인 중(plain / warning) · `QUEUED` 제작 대기(plain / neutral) · `PRINTING` 제작 중(plain / info) · `COMPLETED` 제작 완료(plain / success) · `SHIPPED` 출고(muted / success) · `CANCELLED` 취소(muted / neutral) · `REJECTED` 반려(danger) |
  | 결제 | `UNPAID` 결제 대기(warning) · `PAID` 결제 완료(muted / success) · `REFUND_REQUESTED` 환불 대기(plain / warning) · `REFUNDED` 환불 완료(muted / neutral). 주문이 `CANCELLED`·`REJECTED`인 `UNPAID`는 결제 없음(muted / neutral), `remakeCharge.pending`인 `PAID`는 추가 결제 대기(warning) |
  | DFM  | `PASS` 제작 가능(plain / success) · `WARN` 경고 n개(warning, 운영자 `WARN n`) · `FAIL` 제작 어려움(danger) · `null` 운영자 확인(plain / neutral)                                                                                                                                          |
  - 고객 화면(기본): 배경 없이 글자만. 진행 중 `plain`, 끝난 것 `muted`, 고객이 할 일 · 곧 끝남만 노랑 `warning`, 문제만 빨강 `danger`. 아이콘 없음.
  - 운영자 화면은 `audience="operator"`를 넘긴다. 견적·주문·결제·DFM 모두 상태 코드 그대로(`IN_REVIEW`, `PAID`, `WARN 3` 등) 보이고, 톤은 완료 `success` · 검토·대기 `warning`(시계 아이콘) · 반려·실패 `danger`, 나머지 `neutral`. DFM `null`만 `미판정` (`docs/screens.md` 5장 4번).
  - `warnCount`는 그 품목 `dfm.checks` 중 `verdict`가 `WARN`인 규칙 수다. `verdict`가 `null`이면 자동으로 판정하지 못해 운영자에게 넘어간 품목이다(와이어프레임 14 '가격을 못 낸 품목').
  - 목록(`GET /orders`)에는 `remakeCharge`가 없어 `remakePending`을 생략한다.
  - 고객 목록처럼 주문 상태와 결제를 한 칸에 보일 때는 `OrderProgressStatus`를 쓴다. 결제 전 진행 중 주문은 결제 대기(노랑), 취소 · 반려는 환불이 있으면 `반려 · 환불 대기`처럼 한 줄로 붙인다.
  - 배지 없이 문구만 필요하면(필터 선택지 등) `status-display.ts`의 `quoteStatusDisplay(status).label`처럼 쓴다.

- **금액·수량**: 금액은 `<Money amount={summary.totalWithVat} />`(`1,821,160원`), 수량은 `<Quantity value={10} />`(`10개`). 숫자 폭이 고정(`tabular-nums`)돼 표에서 자리가 맞는다. 문자열이 필요하면 `@/lib/format`의 `formatMoney`·`formatQuantity`를 쓰고, `₩`·`KRW`는 붙이지 않는다.
- **줄바꿈·Sentences**: 한국어는 낱말(띄어쓰기) 단위로만 줄을 바꾸도록 `globals.css`의 `body`에 두었으니 `break-keep`을 따로 붙이지 않는다. 두 문장 이상인 안내·오류는 `<Sentences text={message} />`로 문장마다 줄을 바꾼다(`docs/screens.md` 2장).
  - `<span className="min-w-0">` 하나로 감싸 그려서 아이콘 옆(flex) 칸에 그대로 넣어도 문장이 옆으로 늘어서지 않고, 긴 파일 이름도 칸 안에서 끊긴다.
  - 글 안의 줄바꿈도 살리고, 숫자 뒤 마침표(`2026. 11. 14.`)에서는 나누지 않는다.
- **Dialog**(`dialog.tsx`, Radix): 화면 위에 띄우는 확인·입력 창. `DialogHeader`(제목·설명·닫기 X) → `DialogBody`(본문) → `DialogFooter`(버튼) 순서로 쓴다.
  - 연 버튼은 `DialogTrigger`로, 닫기만 하는 버튼은 `DialogClose`로 감싼다. 요청이 끝난 뒤 닫아야 하면 `open`을 직접 다룬다(`DialogTrigger`는 그대로 둔다).
  - 확인용(취소·확인):

        const [open, setOpen] = useState(false);

        <Dialog open={open} onOpenChange={(next) => { if (!pending) setOpen(next); }}>
          <DialogTrigger asChild>
            <Button variant="danger">주문 취소</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>주문을 취소할까요?</DialogTitle>
              <DialogDescription>취소하면 되돌릴 수 없어요.</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <DialogClose asChild>
                <Button disabled={pending}>돌아가기</Button>
              </DialogClose>
              {/* 성공하면 setOpen(false), 실패하면 열어 둔 채 오류를 보여 준다 */}
              <Button variant="danger" loading={pending} loadingText="취소하는 중" onClick={cancelOrder}>
                주문 취소하기
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

  - 입력용(폼): 폼은 `DialogBody` 안에 두고, 하단 제출 버튼은 `form={formId}`로 그 폼에 잇는다(한 줄 입력란에서는 Enter로도 제출된다). `open`·`pending`은 확인용과 같다.

        const formId = useId();

        <Dialog open={open} onOpenChange={(next) => { if (!pending) setOpen(next); }}>
          <DialogTrigger asChild>
            <Button variant="danger">반려</Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>반려 사유를 적어주세요</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <form id={formId} onSubmit={submit}>
                <Field label="반려 사유" error={errors.reason}>
                  <Textarea name="reason" />
                </Field>
              </form>
            </DialogBody>
            <DialogFooter>
              <DialogClose asChild>
                <Button disabled={pending}>취소</Button>
              </DialogClose>
              <Button type="submit" form={formId} variant="danger" loading={pending} loadingText="반려하는 중">
                반려하기
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

  - 열면 첫 입력으로, 입력이 없으면 첫 버튼으로 포커스가 간다(닫기 X는 건너뛴다). 라디오 묶음은 선택된 항목으로 가고, 입력란의 값은 전체 선택된다. 그래서 확인용은 덜 위험한 버튼(돌아가기·취소)을 앞에 둔다.
    - 다른 곳으로 보내려면 `DialogContent`에 `onOpenAutoFocus={(e) => { e.preventDefault(); ref.current?.focus(); }}`. 안의 요소에 `autoFocus`는 쓰지 않는다(연 버튼을 기록하지 못해, `DialogTrigger` 없이 열면 닫을 때 포커스가 돌아오지 않는다).
  - Esc·닫기 X·바깥(어두운 부분)을 누르면 닫히고, 연 버튼으로 포커스가 돌아온다. 열려 있는 동안 뒤 화면은 스크롤·Tab·화면 읽기에서 빠진다.
  - 항상 모달로 띄운다. `modal={false}`·`forceMount`는 받지 않는다(Content가 Overlay 안에 있어 대화상자가 아예 안 뜨거나, 닫혀도 어두운 막이 남아 뒤 화면을 막는다).
  - 요청 중에는 `onOpenChange`에서 닫기를 막고(위 예시) 버튼에 `loading`을 준다. 실패하면 닫지 않고 오류를 보여 준다(입력값 유지).
  - 휴대폰에서는 좌우 16px 여백을 두고, 화면보다 길면 `DialogBody`만 스크롤된다. 05-2처럼 카드를 여러 열로 보여 줄 때는 `<DialogContent size="wide">`.
  - 하단에 금액 같은 요약을 함께 둘 때는 `DialogFooter` 첫 요소로 넣고 `mr-auto`를 줘 왼쪽에 둔다. 본문과 하단 사이 구분선은 `<DialogFooter divider>`(05-2처럼 본문 여백 안쪽에만 긋고 위아래를 16px씩 띄운다). `className="border-t"`로 직접 긋지 않는다.
- **Pagination**: 목록 아래 페이지 이동. `<Pagination page={page} size={data.size} total={data.total} hrefFor={(n) => …} />`처럼 그 페이지의 주소를 만들어 준다. 링크라서 페이지가 주소에 남아 뒤로 가기 · 새로고침해도 같은 페이지가 보이고, 한 페이지뿐이면 그리지 않는다.

## API 요청·로그인 상태

- 요청은 `@/lib/api`의 `apiRequest`로 한다. 성공이면 응답 본문 그대로, 실패면 `ApiError`(`status`·`code`·`message`·`details`)를 던진다(`docs/api.md` 0장·11장).

      const quote = await apiRequest<Quote>(`/quotes/${quoteNo}`);
      await apiRequest('/orders', { method: 'POST', body, idempotencyKey });
      if (isApiError(error, 'QUOTE_EXPIRED')) { … }

- 로그인 토큰은 자동으로 붙고, 만료되면 refresh를 한 번만 부른 뒤 다시 보낸다. 공개 API는 `auth: false`.
- 파일(견적서 · 주문서 PDF)은 `apiDownload(path)`로 받는다. 회원은 토큰을 헤더로 보내야 해서 링크(`<a href>`)로 바로 열지 않는다. `{ blob, fileName }`(이름은 `Content-Disposition`, 없으면 `null`)을 돌려주고 실패는 `apiRequest`와 같은 `ApiError`다. 저장은 `@/lib/save-file`의 `saveFile(blob, fileName)`(예: `features/quotes/hooks/use-quote-pdf.ts`).
- 로그인이 필요한 변경 신호(SSE)는 `openEventStream(path, { onOpen, onMessage, signal })`으로 연다. 브라우저 `EventSource`는 `Authorization` 헤더를 붙일 수 없어 fetch로 읽는다. 다시 연결 · 무신호 감시는 부르는 쪽이 정한다(예: `features/model-jobs/hooks/use-model-job.ts`).
- 로그인 상태는 `@/features/auth/hooks/use-session`의 `useSession()`(`status`: `loading`·`authenticated`·`guest`, `user.role`)으로 읽는다. 앱을 열 때 루트 레이아웃이 refresh 쿠키로 되살린다.
- 로그인이 필요한 화면은 `@/features/auth/components/require-auth`의 `<RequireAuth roles={['CUSTOMER']}>`처럼 감싼다. 비회원이면 `/login?next=<지금 주소>`로(백오피스 주소면 `/backoffice/login?next=<지금 주소>`로, `loginHref`), 역할이 맞지 않으면 그 역할의 기본 화면(`homePathFor`)으로 보낸다.
- 비밀번호 재설정도 로그인 창마다 자기 쪽 화면을 쓴다(`passwordResetPathFor`, `<PasswordReset audience>`). 메일 링크가 어느 쪽으로 갈지는 백엔드가 계정 역할로 정하고(`passwordResetLink`), 바꾼 뒤에는 그 화면의 로그인 창으로 보낸다.
- 로그인 창은 둘이다. 고객 로그인(`/login`)은 고객 계정만, 관리자 로그인(`/backoffice/login`)은 운영자 · 관리자 계정만 받는다(`<LoginForm audience>`). 다른 쪽 계정으로 로그인하면 세션을 시작하지 않고 서버 로그인도 끝낸 뒤(`startSession`의 `accepts`, `WrongLoginAudienceError`) 맞는 로그인 창 링크를 알린다. 로그인한 사람이 로그인 화면에 오면 `signedInPath`가 그 역할이 쓰는 쪽 주소로만 보낸다.
- 로그인 후 이동은 `safeNextPath()`로 우리 사이트(같은 출처) 경로만 허용한다. 문자열로 검사하지 말고 이 함수를 쓴다(탭·줄바꿈·`\` 우회).
- 로그아웃(`signOut`)은 서버가 refresh 쿠키를 지워야 끝난다. 실패하면 로그인 상태가 그대로이고 오류를 던지므로 화면에서 다시 시도를 안내한다. 성공하면 다른 탭도 함께 로그아웃된다.

## API 타입

- 요청·응답 타입은 백엔드 OpenAPI 명세(코드에서 자동 생성)에서 만든다. 손으로 옮겨 적지 않는다.
- `src/shared/types/api-schema.ts`는 생성 파일이라 직접 고치지 않는다. 백엔드 API(OpenAPI)를 바꾸는 MR은 BE MR이라도 그 MR 안에서 아래로 다시 만들어 커밋한다(MR 양식 체크리스트 "API 계약을 바꿨다면 FE · BE · OpenAPI를 같은 MR에서 맞췄다"). 머지된 뒤에 FE가 따로 만들지 않는다. 백엔드 서버·DB 없이 돌아가고, 생성·정리가 모두 성공했을 때만 파일을 바꾼다.

      pnpm --filter frontend api:types         # 다시 만든다
      pnpm --filter frontend api:types:check   # 커밋된 파일이 지금 명세와 같은지만 확인 (다르면 실패, 파일은 안 바꿈)

  `develop`을 병합한 뒤나 MR 올리기 전에 `api:types:check`로 확인한다. 실패하면 `api:types`로 다시 만들어 커밋한다.

- 같은 MR에서 할 일은 타입 파일을 다시 만드는 데까지다. 새 API·필드를 쓰는 화면 코드는 FE 담당이 자기 이슈에서 고친다. 다만 FE가 이미 쓰는 필드를 바꾸거나 지워 타입 오류가 나면 그 MR에서 맞춘다(확인: `pnpm --filter frontend exec next typegen`으로 라우트 타입을 만든 뒤 `pnpm --filter frontend exec tsc --noEmit`). 간단하면 직접 고치고, 아니면 MR 본문에서 FE 담당을 멘션해 같은 브랜치에서 함께 고친다.

- `@/shared/types/api`의 도우미로 꺼내 쓴다. 경로는 `/api/v1`을 뺀 명세 경로이고 경로 변수는 `{quoteNo}` 그대로.

      const me = await apiRequest<ApiResponse<'/me', 'get'>>('/me');
      const body: ApiRequestBody<'/orders', 'post'> = { … };

  쿼리 매개변수는 `ApiQuery<경로, 'get'>`. 명세에 쿼리가 아직 없으면 `never`라 백엔드에 명세 추가를 요청한다.
  메서드는 그 경로에 명세가 있는 것만 쓸 수 있다(`ApiMethodOf<경로>`, 없으면 컴파일 오류). 응답은 2xx를 모두 합친 타입이고, 204는 `void`, JSON 본문이 없는 성공 응답은 `UnsupportedResponse`로 표시된다.

- 도우미 타입의 테스트는 `src/shared/types/api.test-d.ts`다. 실행하지 않고 `pnpm --filter frontend test`가 TypeScript 타입 검사로 확인한다(vitest typecheck, `*.test-d.ts`). 다시 만든 명세가 FE가 기대하는 모양과 달라지면 여기서 실패하니, 백엔드 변경을 확인하고 테스트 기대값을 고친다.

- 백엔드를 띄우면 `/api/docs`에서 명세를 화면으로 볼 수 있다.

- SonarQube는 `api-schema.ts`를 중복 검사에서만 뺀다(루트 `sonar-project.properties`). 코드 이슈 검사는 그대로 받는다. 파일 경로를 바꾸면 그 설정도 같이 고친다.
