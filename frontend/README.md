# frontend

고객 화면·운영자 백오피스. Next.js(App Router) + React 19 + TypeScript + Tailwind CSS v4

## 실행

    pnpm install                  # 저장소 루트에서 한 번
    pnpm --filter frontend dev
    pnpm --filter frontend lint
    pnpm --filter frontend build

## 폴더 구조

노션 팀 컨벤션 "폴더 구조 규칙 → FE"를 따른다. 소스는 모두 `src/` 아래에 두고 `@/`로 가져온다(예: `@/lib/...`).

    src/
    ├── app/             라우팅·페이지·레이아웃만
    │   ├── (auth)/        로그인·가입 01 (고객·운영자 공용)
    │   ├── (customer)/    고객 화면 02~08
    │   └── (backoffice)/  운영자 화면 09~13 (/ops, /admin)
    ├── assets/          폰트·아이콘 원본
    ├── components/      공통 컴포넌트 (layout/, ui/)
    ├── features/        기능별 api·components·hooks·stores·types
    ├── lib/             도메인과 무관한 유틸·라이브러리 설정
    ├── shared/          여러 기능이 함께 쓰는 constants·hooks·types
    └── styles/          전역 스타일·디자인 토큰·글꼴 설정

- `(auth)`, `(customer)`, `(backoffice)`는 주소에 나타나지 않는 라우트 그룹이다. 그룹마다 레이아웃(고객 헤더, 백오피스 사이드바 등)을 따로 둔다.
- 화면별 라우트·담당은 [docs/screens.md](../docs/screens.md).
- 아직 파일이 없는 폴더는 처음 쓰는 작업에서 만든다. 정적 파일은 `src/` 밖의 `public/`에 둔다.

## 디자인 시스템

디자인 시스템(design-system-samsung v1.2.1)의 토큰·글꼴을 Tailwind 테마와 shadcn/ui에 연결해 두었다. 선정 이유는 [docs/library-comparison.md](../docs/library-comparison.md).

- 토큰 원본은 `src/styles/tokens.json`, `tokens.css`는 생성본이라 직접 고치지 않는다. 값을 바꾸면 `pnpm --filter frontend tokens`로 다시 만든다(색 대비 검사 포함).
- `src/styles/globals.css`가 토큰을 Tailwind 이름에 잇는다. 색·크기를 숫자로 쓰지 말고 아래 클래스를 쓴다.
  - 색: shadcn 이름(`bg-background` `text-foreground` `bg-primary` `text-muted-foreground` `border-input` …)과 디자인 시스템 이름(`bg-canvas` `bg-stage` `text-success`/`bg-success-bg` `warning` `danger` `info` `lavender` …)
  - 모서리: `rounded-badge` `rounded-field` `rounded-card` `rounded-stage` `rounded-dialog` `rounded-board` `rounded-button`
  - 글자: `text-display` `text-page` `text-section` `text-title` `text-body` `text-label` `text-caption` `text-price`
  - 그 밖: `shadow-surface` `shadow-dialog` `max-w-content`. 간격은 Tailwind 기본(`p-4` = 16px)이 디자인 시스템 간격 단위와 같다
- 다크 모드는 `<html data-theme="dark">`로 켠다(`dark:` 접두사).
- 글꼴은 Pretendard 서브셋 3개(`src/assets/fonts/`)를 우리 서버에서 준다.
- 컴포넌트는 `pnpm --filter frontend exec shadcn add <이름>`으로 `src/components/ui/`에 받은 뒤, 디자인 시스템의 컴포넌트 계약(버튼은 알약형·48px 등)에 맞게 고쳐 쓴다.
