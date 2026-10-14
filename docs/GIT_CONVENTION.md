# Git 컨벤션

요구사항 정의서 v1.0 12장(개발 규칙)을 따른다. 기업 공식 컨벤션을 받으면 이 문서와 설정 파일을 갱신한다.
최종 수정: 2026-10-13

## 1. 브랜치

| 브랜치 | 역할 | 분기 원점 | 합치는 곳 |
| --- | --- | --- | --- |
| `main` | 배포된 버전. 릴리스마다 태그(`v0.1.0` …) | - | - |
| `develop` | 통합 브랜치, GitLab 기본 브랜치 | `main` | `main` (릴리스 MR, 팀장) |
| `feature/이슈번호-설명` | 모든 작업(기능·버그 수정·설정·문서) | `develop` | `develop` (MR) |

- release·hotfix 브랜치는 쓰지 않는다(2026-10-13 팀 결정). 릴리스는 `develop` → `main` MR 하나로 한다.
- 이름은 소문자 kebab-case. 예: `feature/12-stl-upload`, `feature/27-order-cancel-fix`
- `main`·`develop`에 직접 push 금지(보호 브랜치). 작업은 항상 최신 `develop`에서 분기한다.

## 2. 커밋 메시지 (Conventional Commits)

    type(scope): 설명

    본문(선택)

| 항목 | 규칙 |
| --- | --- |
| type | `feat` `fix` `docs` `style` `refactor` `perf` `test` `build` `ci` `chore` `revert` 중 하나, 소문자 |
| scope | 선택. `fe` `be` `ai` `infra` `docs` `ci` `deps` `release` 중 하나 |
| 설명 | 한글 권장. 마침표 없이. 제목 전체 72자 이내 |
| 본문 | 제목 아래 빈 줄 하나. 왜 바꿨는지. 줄당 100자 이내 |
| 이슈 키 | 선택. 설명 끝에 괄호 없이 `S15P31D110-12` |

예시

    feat(fe): STL 업로드 화면과 3D 미리보기 추가
    fix(be): 주문 취소 시 상태 전이 검증 누락 수정 S15P31D110-27
    chore: pnpm 워크스페이스 설정
    docs: Git 컨벤션 문서 추가

- 커밋할 때 husky + commitlint가 자동 검사한다. 형식이 틀리면 커밋이 거부된다.
- `git commit --no-verify`로 검사를 건너뛰지 않는다. AI 도구가 만든 커밋도 같다.
- 한 커밋에 하나의 논리적 변경만 담는다.

## 3. MR(Merge Request)

### 제목

    type(scope): 설명 (이슈키)

- 커밋 규칙과 같은 형식이며 이슈 키를 끝에 괄호로 붙인다. 이 제목이 머지 커밋 제목이 되어 Jira에 연결된다.
- 예: `feat(fe): STL 업로드 화면 추가 (S15P31D110-12)`, `chore(release): v0.1.0`
- GitLab이 브랜치명으로 자동 생성한 제목을 그대로 두지 않는다. `Draft:`는 리뷰 요청 전에 뗀다.

### 본문

`.gitlab/merge_request_templates/Default.md`가 자동으로 들어간다. 모든 항목을 채우고, 해당 없는 항목은 지우지 말고 "해당 없음"이라고 적는다. 마지막 `Closes 이슈키`는 Jira 이슈를 자동으로 Done으로 바꾼다.

### 라벨

- 영역 라벨(`FE` `BE` `AI` `Infra` `Docs`) 1개 이상. 두 영역을 건드리면 둘 다.
- 우선순위 라벨(`P0` `P1` `P2`)은 Jira 이슈의 값을 그대로. 설정·문서 MR은 생략 가능.
- 다른 MR이나 기업 답변을 기다리면 `blocked`를 붙이고 데일리 스크럼에서 말한다.

### 흐름

1. Jira 이슈를 In Progress로 바꾼다.
2. `git switch develop && git pull && git switch -c feature/12-stl-upload`
3. 커밋 규칙대로 커밋하고 `git push -u origin feature/12-stl-upload`
4. MR 생성(대상 `develop`). 제목·본문·라벨 작성, Reviewer 1명 이상 지정.
5. 리뷰어가 MR에 `승인` 댓글을 남긴 뒤에만 작성자가 Merge를 누른다. 모든 리뷰 스레드가 Resolve돼야 머지 버튼이 열린다.
6. Jira 이슈가 Done인지 확인한다.

### 머지 방식

- 머지 커밋(--no-ff). 스쿼시는 GitLab 설정에서 막혀 있다. 릴리스 MR(`develop` → `main`)도 같다.
- 머지 커밋 제목은 MR 제목으로 자동 설정된다.
- 이력을 MR 단위로 보려면: `git log --first-parent --oneline develop`
- 기능 하나를 되돌리려면 머지 커밋을 revert: `git revert -m 1 <머지 커밋>`

### 크기와 응답

- MR 하나에 이슈 하나. 300줄을 넘으면 나눌 수 있는지 먼저 생각한다.
- 리뷰 요청을 받으면 근무일 24시간 안에 응답한다.
- 리뷰 스레드는 리뷰어가 Resolve한다. 본인 MR은 본인이 승인하지 않는다.
- 공유 계약(enum·상태 전이·API)을 바꾸면 FE·BE 양쪽에서 한 명씩 리뷰한다.

## 4. 작업 관리

- 작업 관리의 기준은 Jira 하나다. 스프린트·우선순위·담당은 Jira에서만 본다.
- GitLab Work items는 코드 리뷰 중 발견한 버그·기술 부채처럼 코드에 바로 붙는 짧은 메모에만 쓴다.

## 5. 처음 clone한 뒤 할 일

    pnpm install          # 커밋 훅 설치 (pnpm 없으면 npm install -g pnpm)
    cp .env.example .env  # 값은 팀 채널에서 받아 채운다. .env는 커밋되지 않는다

- VS Code 설정(Ctrl+,)에서 `files.eol`을 `\n`(LF)으로 바꾼다.
- 확인: `git commit --allow-empty -m "테스트"`가 거부되면 정상.

## 6. 체크리스트

커밋 전
- [ ] type이 작업 내용과 맞는가
- [ ] 한 커밋에 하나의 변경인가
- [ ] `.env`·키·접속 정보가 포함되지 않았는가

MR 생성 시
- [ ] 대상이 `develop`인가
- [ ] 제목이 `type(scope): 설명 (이슈키)` 형식인가
- [ ] 템플릿 항목을 모두 채웠는가
- [ ] 영역 라벨과 Reviewer를 지정했는가