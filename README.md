# flickdone — AI 자동 견적·온디맨드 3D프린팅 주문 서비스

SSAFY 15기 자율 프로젝트(기업연계: 오리누 주식회사) · 구미 1반 D110 · 2026-10-06 ~ 2026-11-18

고객이 STL/OBJ 파일을 올리거나 말로 원하는 모양을 설명하면, AI가 제작 요청을 해석하고 형상 분석과 제조 가능성(DFM) 검토를 거쳐 견적을 자동으로 냅니다. 견적을 확인한 고객은 그대로 주문하고, 운영자는 백오피스에서 검토·제작·출고까지 처리합니다.

- 서비스 도메인: `flickdone.co.kr` (서비스 이름 flickdone, 회사 이름 오리누)
- 프로젝트는 2026-11-18 최종 발표로 끝났습니다. 마지막 개발 커밋은 2026-11-20입니다.

## 주요 기능

요구사항 정의서 v1.1의 P0·P1 기능 29개를 모두 구현했습니다.

| 모듈               | 기능                                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. AI 주문 접수    | STL·OBJ 업로드(단위 선택), 브라우저 3D 미리보기, 자연어 요청 → 제작 조건 자동 채움, 사양서 PDF·이미지 해석, 빠진 조건 되묻기, 여러 파일·여러 품목                                       |
| 2. AI 견적         | 메시 측정·검사, 단가 산출, DFM 규칙 판정(벽 두께·밀폐 공동·미세 피처), DFM 결과 AI 설명, 유사 이력 기반 보정(RAG), 옵션 바꾸면 바로 재계산, 견적서·PDF, 견적 유효기간, 운영자 검토 분기 |
| 3. 주문 관리       | 회원가입·로그인(비회원 견적 포함), 주문 확정·주문번호, 상태 추적, 고객 취소, 주문 이력·다시 견적, 견적서·주문서 PDF, 이메일 알림                                                        |
| 4. 운영자 백오피스 | 견적 검토 큐(승인·조정·반려), 재질·후공정·단가 정책 관리, 주문 상태 변경·재제작·결제 확인·환불, 역할별 권한, 현황판·추이 통계, 검토 조건·DFM 기준값 설정                                |

정의서 밖으로 더 만든 것(추가 구현)

- **말로 만들기**: 사진이나 자연어 설명으로 3D 모델을 만들고, 말로 고친 뒤 기존 견적 흐름으로 넘김(SSAFY GPU)
- **촉각 미술관**: 작품 번호로 찾는 음성 안내, 작품 사진·3D 모델 조회와 기본 조건 견적(`/tactilemuseum`, `/exhibits`)
- 랜딩 페이지, 서비스 화면 라이트·다크 테마, 회원 배송지 저장

하지 않은 것: 결제 샌드박스 연동, 슬라이서 CLI, 빌드플레이트 자동 배치, 운영자 자연어 통계 화면(API만 있음), 영문·PWA

## 구조

```
브라우저 ─ nginx ─┬─ frontend   Next.js 고객 화면 · 백오피스
                  └─ backend    NestJS REST API (/api/v1)
                        ├─ PostgreSQL 17 + pgvector (RAG 임베딩)
                        ├─ S3 호환 저장소 (원본·변환 모델 파일)
                        ├─ Pub/Sub → analysis-worker  형상 분석·DFM (Python, trimesh)
                        │          → nl3d-worker      말로 만들기 후처리 (Python, manifold3d)
                        ├─ GPU 워커 (HTTPS Pull)       이미지·자연어 3D 생성
                        └─ LLM (Qwen, OpenAI 호환)     요청 해석 · DFM 설명 · 사양서 해석
```

| 폴더        | 내용                                                                                |
| ----------- | ----------------------------------------------------------------------------------- |
| `frontend/` | 고객 화면·운영자 백오피스. Next.js 16(App Router)·React 19·Tailwind 4·three.js(r3f) |
| `backend/`  | REST API. NestJS 11·Drizzle ORM·PostgreSQL·zod                                      |
| `AI/`       | 형상 측정·DFM, 요청 해석 평가, 말로 만들기(CPU·GPU) 워커                            |
| `infra/`    | Docker Compose, nginx, GitLab CI, Dev·QA 배포, 로그·모니터링, DB 백업               |
| `packages/` | 공용 작은 패키지: CI 설정 검사(`ci-checks`), 로그 이메일 가림(`log-redaction`)      |
| `docs/`     | 설계·API·화면·컨벤션·작업 기록 ([문서 목차](docs/README.md))                        |

## 실행

- 로컬 전체 환경: [infra/README.md](infra/README.md) (Docker Compose로 DB·저장소·메일 캐처 실행)
- 백엔드 실행·DB 마이그레이션: [backend/README.md](backend/README.md)
- 프런트엔드 실행·테스트: [frontend/README.md](frontend/README.md)
- 워커 배포: [infra/WORKER.md](infra/WORKER.md) · 웹 배포: [infra/WEB.md](infra/WEB.md) · DB 백업: [infra/DB_BACKUP.md](infra/DB_BACKUP.md)

```
pnpm install                    # 저장소 루트에서 한 번
pnpm --filter backend start:dev # http://localhost:3000
pnpm --filter frontend dev      # http://localhost:3001
```

키·접속 정보는 커밋하지 않습니다. 필요한 키 이름은 `.env.example`에 있습니다.

## 문서

- [API 명세](docs/api.md) · [ERD·데이터 규칙](docs/erd.md) · [OpenAPI](docs/openapi.json)
- [화면 목록·라우트·담당](docs/screens.md) · [고객 화면 규칙](docs/ui-rules.md)
- [견적 계산 공식](docs/pricing-formula.md) · [견적 API 안내](docs/quote-api-guide.md) · [주문 API 안내](docs/order-api-guide.md)
- 컨벤션: [Git](docs/GIT_CONVENTION.md) · [Jira](docs/JIRA_CONVENTION.md) · [배포·버전](docs/RELEASE.md)
- 요구사항 정의서 v1.1, 기능 명세서, 와이어프레임, 진척도, 회의록은 팀 노션에 있습니다

## 결과 (2026-11-24 기준)

- 정의서 P0·P1 기능 29개 모두 완료 (기능 명세서 BE·FE·AI 작업 63개)
- Jira 작업 이슈 408건 완료 (버그 유형 43건, 11/24 정리 시점. 이후 마무리 이슈 448 진행)
- develop 커밋 1,819개, 머지 688건, 테스트 파일 약 450개
- QA 5차, 기업 멘토링 7회, 최종 발표 2026-11-18

## 팀

| 이름   | 역할      |
| ------ | --------- |
| 장민석 | 팀장 · FE |
| 인치형 | FE        |
| 이종원 | BE        |
| 심재훈 | BE        |
| 이상민 | AI        |
| 김민준 | Infra     |
