# 문서 목차

저장소 문서가 원본입니다. 노션의 ERD 설계서·API 명세서는 보기용 사본입니다.

## 설계·명세

| 문서                                             | 내용                                                                        |
| ------------------------------------------------ | --------------------------------------------------------------------------- |
| [api.md](./api.md)                               | API 명세: 엔드포인트·권한·요청·응답·에러·내부 계약                          |
| [openapi.json](./openapi.json)                   | 코드에서 뽑은 OpenAPI (`pnpm --filter backend openapi:export`)              |
| [erd.md](./erd.md)                               | DB 테이블 구조·관계·데이터 규칙                                             |
| [screens.md](./screens.md)                       | 화면 목록·라우트·담당·화면별 결정                                           |
| [ui-rules.md](./ui-rules.md)                     | 고객 화면 규칙(버튼·카드·상태·휴대폰·문구)                                  |
| [pricing-formula.md](./pricing-formula.md)       | 견적 계산 공식 · [pricing-fixtures.json](./pricing-fixtures.json) 검증 사례 |
| [quote-api-guide.md](./quote-api-guide.md)       | 견적 API 사용 안내                                                          |
| [order-api-guide.md](./order-api-guide.md)       | 주문 API 사용 안내                                                          |
| [library-comparison.md](./library-comparison.md) | 라이브러리 선정 비교와 결정                                                 |

## 규칙

- [GIT_CONVENTION.md](./GIT_CONVENTION.md) 브랜치·커밋·MR·리뷰
- [JIRA_CONVENTION.md](./JIRA_CONVENTION.md) 이슈·스프린트
- [RELEASE.md](./RELEASE.md) 버전·배포·hotfix

## 작업 기록

이슈별로 무엇을 만들고 어떻게 확인했는지 남긴 기록입니다. 파일 이름 앞 숫자가 Jira 이슈 번호(S15P31D110-NN)입니다.

| 폴더                   | 내용                                                                  |
| ---------------------- | --------------------------------------------------------------------- |
| [fe/](./fe/README.md)  | 프런트엔드 화면 구현·검증 기록 (백오피스·3D 뷰어·테마·촉각 미술관 등) |
| [ai/](./ai/)           | 형상 측정·DFM·요청 해석·말로 만들기 실험과 검증 자료                  |
| [be/](./be/)           | 백엔드 빌드 자료                                                      |
| [history/](./history/) | 모듈별 진행 기록과 결정 사항                                          |
