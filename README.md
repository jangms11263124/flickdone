# AI 자동 견적·온디맨드 3D프린팅 주문 서비스

SSAFY 15기 자율 프로젝트(기업연계: 오리누 주식회사) · 구미 1반 D110

고객이 STL/OBJ 파일을 올리면 AI가 요구사항을 해석하고, 형상 분석과 제조 가능성(DFM) 검토를 거쳐 견적을 자동 산출하는 주문 웹 서비스입니다.

## 팀

| 이름   | 역할      |
| ------ | --------- |
| 장민석 | 팀장 · FE |
| 인치형 | FE        |
| 이종원 | BE        |
| 심재훈 | BE        |
| 이상민 | AI        |
| 김민준 | Infra     |

## 구조

- `frontend/` 고객 화면·운영자 백오피스 (Next.js)
- `backend/` REST API (NestJS + Drizzle + PostgreSQL)
- `infra/` Docker, CI, 배포 구성
- `docs/` 컨벤션, 설계 문서, 회의 기록

## 문서

- [로컬 개발 환경 실행](infra/README.md)
- [개발 DB 초기 정책 등록·검증](docs/ai/139-local-policy.md)
- 요구사항 정의서 v1.1 (2026-10-19 개정, 노션)
- `docs/GIT_CONVENTION.md` 브랜치·커밋·MR·리뷰·코드 스타일 규칙
- `docs/RELEASE.md` 버전·배포·hotfix 규칙
- `docs/JIRA_CONVENTION.md` Jira 이슈·스프린트 규칙
- `docs/screens.md` 화면 목록 · 라우트 · 담당, 와이어프레임 링크

## DB 설계·마이그레이션

- [DB 테이블 구조·관계·데이터 규칙](docs/erd.md)
- [백엔드 실행·DB 마이그레이션 적용](backend/README.md)
