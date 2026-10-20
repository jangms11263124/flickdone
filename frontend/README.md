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
