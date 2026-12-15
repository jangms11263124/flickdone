<div align="center">

<img src="docs/images/readme/banner.png" alt="flickdone — 3D 파일을 올리거나 말로 설명하면 제작 가능 여부 검사부터 견적까지 바로 내는 3D프린팅 주문 서비스" width="100%" />

<br />
<br />

![Next.js](https://img.shields.io/badge/Next.js-16-000000?style=flat-square&logo=nextdotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black)
![NestJS](https://img.shields.io/badge/NestJS-11-E0234E?style=flat-square&logo=nestjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Python](https://img.shields.io/badge/Python-3.12-3776AB?style=flat-square&logo=python&logoColor=white)
![PyTorch](https://img.shields.io/badge/PyTorch-2.6-EE4C2C?style=flat-square&logo=pytorch&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?style=flat-square&logo=docker&logoColor=white)
![GitLab CI](https://img.shields.io/badge/GitLab-CI%2FCD-FC6D26?style=flat-square&logo=gitlab&logoColor=white)

</div>

<br />

|       📅 개발 기간       |            🖥️ 플랫폼             |           👥 팀            | 🌐 서비스 도메인  |
| :----------------------: | :------------------------------: | :------------------------: | :---------------: |
| 2026.10.06 – 11.18 (6주) | 웹 · 고객 화면 + 운영자 백오피스 | 6명 (FE · BE · AI · Infra) | `flickdone.co.kr` |

<table>
<tr>
<td align="center" width="20%"><h3>29</h3>정의서 P0·P1 기능</td>
<td align="center" width="20%"><h3>6</h3>DFM 검사 항목</td>
<td align="center" width="20%"><h3>414 / 418</h3>Jira 이슈 완료</td>
<td align="center" width="20%"><h3>1,939</h3>develop 커밋</td>
<td align="center" width="20%"><h3>533</h3>테스트 파일</td>
</tr>
</table>

<sub>2026-12-02 기준 · 남은 Jira 4건은 매일 자동으로 만들어지는 정적 분석 이슈 · QA 5차 · 기업 멘토링 7회 · 최종 발표 2026-11-18</sub>

**담당 파트 상세 (장민석 · 팀장 · Frontend)**: [포트폴리오 문서](PORTFOLIO_README.md)

> 🔒 기업연계 프로젝트로, 일부 코드가 실제 서비스에 활용될 예정이라 **전체 코드와 상세 문서는 비공개**로 관리합니다. 이 저장소에는 프로젝트 소개와 시연 자료만 공개합니다.

<div align="center">

<img src="docs/demo/nl3d.gif" alt="말로 만들기 시연: '고양이 머리가 위에 달린 자동차'라고 입력하면 3D 모델을 만들고 출력할 수 있는 모양인지 확인한 결과를 보여 준다" width="90%" />

<sub>🗣️ 말로 만들기 — 만들고 싶은 모양을 글로 쓰면 3D 모델을 만들고, 출력할 수 있는 모양인지 바로 확인합니다</sub>

</div>

## 📖 목차

[💡 소개](#-소개) · [🔄 서비스 흐름](#-서비스-흐름) · [📸 화면](#-화면) · [✨ 주요 기능](#-주요-기능) · [🧠 핵심 기술](#-핵심-기술) · [🧱 아키텍처](#-시스템-아키텍처) · [🧰 기술 스택](#-기술-스택) · [📁 산출물](#-산출물) · [👥 팀](#-팀)

## 💡 소개

3D프린팅을 맡기려면 보통 파일을 보내고 담당자가 형상을 확인해 견적을 줄 때까지 기다려야 합니다. 3D프린팅을 잘 모르는 고객은 재질이나 제작 조건을 정하기도 어렵습니다. **flickdone은 이 과정을 자동으로 처리합니다.**

<table>
<tr>
<td width="33%" valign="top">
<h4>📤 파일을 올리면 바로 견적</h4>
형상을 측정하고 제작 가능성(DFM)을 검사한 뒤, 정해 둔 단가 공식으로 견적을 냅니다
</td>
<td width="33%" valign="top">
<h4>💬 3D 파일이 없어도 주문</h4>
사진이나 말로 원하는 모양을 설명하면 3D 모델을 만들고, 같은 흐름으로 견적을 받습니다
</td>
<td width="33%" valign="top">
<h4>🧑‍🔧 예외만 사람이 검토</h4>
자동으로 판단하기 어려운 건만 운영자에게 보내고, 주문부터 출고까지 백오피스에서 처리합니다
</td>
</tr>
</table>

> 대상 공정은 **SLA 레진 3D프린팅**입니다. 장비 크기·재질·단가는 모두 백오피스에서 바꿀 수 있는 설정값이고, 사내 실거래 데이터 대신 더미·공개 데이터로 만들었습니다.

## 🔄 서비스 흐름

<img src="docs/images/readme/flow.png" alt="서비스 흐름: 1 모델 준비(파일 올리기 또는 말로 설명 → 형상 분석·DFM 검사), 2 제작 조건(재질·후공정·수량 → 금액 재계산), 3 견적(견적서 확인, 예외 건만 운영자 검토), 4 주문(주문 확정 → 입금 확인), 5 제작·배송(진행 확인 → 출력·완료·출고)" width="100%" />

## 📸 화면

<table>
<tr>
<td colspan="2" align="center"><img src="docs/screens/landing.png" alt="랜딩 페이지: '상상에서 실물까지' 문구와 레진 3D 프린터 이미지, 견적 시작하기 버튼" width="100%" /><br /><b>랜딩 페이지</b></td>
</tr>
<tr>
<td width="50%" align="center"><img src="docs/screens/01-upload.png" alt="모델 준비 화면: 왼쪽은 파일을 끌어다 놓는 미리보기, 오른쪽은 말로 만들기 AI 대화" width="100%" /><br /><b>모델 준비</b> · 파일 올리기 또는 말로 만들기</td>
<td width="50%" align="center"><img src="docs/screens/preview-3d.png" alt="3D 미리보기: 톱니바퀴 모델과 크기·부피·표면적" width="100%" /><br /><b>3D 미리보기</b> · 크기·부피·표면적 측정</td>
</tr>
<tr>
<td width="50%" align="center"><img src="docs/screens/nl3d-result.png" alt="말로 만들기 결과: 고양이 얼굴 자동차 모델과 출력 가능 여부 검사 결과" width="100%" /><br /><b>말로 만들기 결과</b> · 출력할 수 있게 고친 내용 안내</td>
<td width="50%" align="center"><img src="docs/screens/conditions-price.png" alt="말로 만든 모델로 재질·옵션·수령일을 고르고 예상 금액을 확인하는 화면(라이트 테마)" width="100%" /><br /><b>제작 조건</b> · 말로 만든 모델 그대로 견적</td>
</tr>
<tr>
<td width="50%" align="center"><img src="docs/screens/02-conditions.png" alt="제작 조건 화면: 재질·고정밀 출력·수량·후처리를 고르면 예상 금액이 바로 바뀜(다크 테마)" width="100%" /><br /><b>제작 조건</b> · 옵션을 바꾸면 금액 바로 재계산</td>
<td width="50%" align="center"><img src="docs/screens/03-order.png" alt="주문 완료 화면: 주문번호, 입금 안내, 진행 상황, 주문 금액" width="100%" /><br /><b>주문 완료</b> · 진행 상황과 주문서 PDF</td>
</tr>
</table>

<sub>화면의 금액·계좌·주문 정보는 모두 더미 데이터입니다.</sub>

## ✨ 주요 기능

요구사항 정의서 v1.1의 P0·P1 기능 **29개**를 만들었고, 그중 3개는 마지막 QA에서 범위를 줄였습니다(아래 접힌 목록).

<table>
<tr>
<td width="50%" valign="top">
<h4>📥 AI 주문 접수</h4>
<ul>
<li>STL·OBJ 업로드(단위 선택), 여러 파일·여러 품목</li>
<li>브라우저 3D 미리보기</li>
<li>사양서 PDF 글 판독(이미지는 첨부만)</li>
</ul>
</td>
<td width="50%" valign="top">
<h4>🧮 AI 견적</h4>
<ul>
<li>메시 측정·검사, DFM 규칙 판정 6가지</li>
<li>DFM 결과 설명, 유사 이력 기반 보정(RAG)</li>
<li>옵션 바꾸면 바로 재계산, 견적서 PDF·유효기간</li>
<li>예외 건은 운영자 검토로 분기</li>
</ul>
</td>
</tr>
<tr>
<td width="50%" valign="top">
<h4>📦 주문 관리</h4>
<ul>
<li>회원가입·로그인(비회원 견적 포함)</li>
<li>주문 확정·주문번호, 상태 추적, 고객 취소</li>
<li>주문 이력·다시 견적, 주문서 PDF, 이메일 알림</li>
</ul>
</td>
<td width="50%" valign="top">
<h4>🛠️ 운영자 백오피스</h4>
<ul>
<li>견적 검토 큐(승인·조정·반려)</li>
<li>재질·후공정·단가 정책, 검토 조건·DFM 기준값 설정</li>
<li>주문 상태 변경·재제작·입금 확인·환불, 역할별 권한</li>
<li>현황판·추이 통계, 마스터 모드(DFM 검증 켜기·끄기)</li>
</ul>
</td>
</tr>
</table>

**➕ 정의서 밖으로 더 만든 것**

<table>
<tr>
<td width="33%" valign="top">
<h4>🗣️ 말로 만들기</h4>
사진이나 말로 3D 모델을 만들고, 말로 고친 뒤 기존 견적 흐름으로 넘깁니다(SSAFY GPU)
</td>
<td width="33%" valign="top">
<h4>🖐️ 촉각 미술품 · 미술관</h4>
명화를 손으로 만지는 촉각 모델로 만들고, 시각장애 관람객이 원화·촉각 3D 모델·음성 안내로 감상(QR 안내 카드, 기부하기)
<br /><br />
<img src="docs/images/readme/tactile-starry-night.png" alt="고흐 '별이 빛나는 밤'을 하늘·마을·사이프러스마다 다른 질감으로 만든 촉각 3D 모델" width="100%" />
</td>
<td width="33%" valign="top">
<h4>🎨 그 밖에</h4>
3D 랜딩 페이지, 서비스 화면 라이트·다크 테마, 회원 배송지 저장
</td>
</tr>
</table>

<details>
<summary><b>범위를 줄인 것 · 하지 않은 것</b></summary>

<br />

범위를 줄인 것

- **자연어 요청으로 제작 조건 채우기(F1-03)·빠진 조건 되묻기(F1-05)**: 해석 API와 AI 모듈까지 만들었지만, 2차 QA(2026-11-14)에서 제작 조건 화면의 AI 대화를 빼서 고객 화면에서는 부르지 않습니다
- **사양서 해석(F1-04)**: VLM 해석 대신 글자 층이 있는 PDF만 읽어 규칙으로 해석합니다. PNG·JPG·스캔 PDF는 첨부만 됩니다
- **DFM 결과 AI 설명(F2-04)**: 모델 호출은 설정으로 켰을 때만 하고, 기본값에서는 정해 둔 설명 문구를 씁니다

하지 않은 것: 결제 샌드박스 연동, 슬라이서 CLI, 빌드플레이트 자동 배치, 운영자 자연어 통계 화면(API만 있음), 영문·PWA

</details>

## 🧠 핵심 기술

### 1️⃣ 제안은 언어 모델, 결정은 규칙

<img src="docs/images/readme/principle.png" alt="제안(언어 모델) → 결정(규칙·계산식) → 확인(고객)" width="100%" />

같은 프롬프트, temperature 0에서도 실행마다 1~2건씩 답이 달라지는 것을 시험에서 확인했습니다. 그래서 매번 같아야 하는 판정과 가격은 모델에 맡기지 않고, 모델은 해석과 설명만 합니다.

### 2️⃣ 제작 가능성(DFM) 검사

<img src="docs/images/readme/dfm.png" alt="DFM 검사 6가지: 출력 크기, 메시 오류, 벽 두께, 미세 피처, 오버행, 밀폐 공동" width="100%" />

- **핀과 벽을 나눠 판정**: 두께가 같아도 '가는 핀'과 '얇은 벽'은 기준이 다릅니다. 옆으로 8방향을 한 번 더 재서 둘을 나눕니다 — 정답을 먼저 정한 형상 **57개 중 56개** 구분
- **측정과 판정 분리**: 측정은 Python 워커(trimesh·Open3D), 판정은 서버 규칙. 미세 피처를 재지 못하면 통과로 채우지 않고 경고로 남깁니다

### 3️⃣ 유사 이력으로 견적 보정 (RAG)

형상을 8차원 벡터로 바꿔 pgvector로 비슷한 출력 이력을 찾고, 출력 시간과 재료량 추정을 보정합니다.

| 더미 이력 400건 · 같은 형상을 빼고 맞힌 시험 | 출력 시간 오차 | 재료량 오차 |
| :------------------------------------------: | :------------: | :---------: |
|           보정하지 않았을 때 대비            |   **−24.5%**   | **−37.2%**  |

### 4️⃣ 말로 만들기

<img src="docs/images/readme/nl3d.png" alt="말로 만들기 4단계: 해석(Qwen) → 생성(SSAFY GPU) → 다듬기(nl3d-worker) → 견적, 안전 장치 3가지" width="100%" />

## 🧱 시스템 아키텍처

<img src="docs/images/readme/architecture.png" alt="시스템 아키텍처: 브라우저 → nginx → frontend(Next.js)·backend(NestJS). backend는 PostgreSQL+pgvector, Object Storage, Pub/Sub(analysis-worker, nl3d-worker), GPU worker, Qwen LLM과 연결" width="100%" />

<details>
<summary><b>서비스별 역할 표</b></summary>

<br />

| 서비스          | 하는 일                                                          | 기술                                  |
| --------------- | ---------------------------------------------------------------- | ------------------------------------- |
| frontend        | 고객 화면, 운영자 백오피스, 촉각 미술관                          | Next.js, React, three.js              |
| backend         | REST API, DFM 판정, 견적 계산, PDF·메일, 작업 발행               | NestJS, Drizzle ORM                   |
| PostgreSQL      | 주문·견적 데이터, RAG용 형상 벡터                                | PostgreSQL 17, pgvector               |
| analysis-worker | 메시 검사, 기하 측정, 벽 두께·미세 피처·밀폐 공동 측정           | Python, trimesh, Open3D               |
| nl3d-worker     | 만든 모델을 출력용으로 정리, 크기·구멍 맞춤                      | Python, manifold3d                    |
| GPU worker      | 그림 생성 → 배경 제거 → 3D 모델 생성                             | SSAFY GPU, PyTorch, TRELLIS.2         |
| Qwen LLM        | 요청 해석, 키워드 문맥 판정, DFM 설명(설정 시), 말로 만들기 해석 | 오리누 GPU 서버                       |
| 저장소·큐       | 모델 파일 보관, 분석·생성 작업 전달                              | KakaoCloud Object Storage·Pub/Sub     |
| 모니터링        | 로그·지표 수집, 현황판, 장애 알림                                | Grafana, Loki, Prometheus, Mattermost |

</details>

## 🧰 기술 스택

| 분야         | 기술                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Frontend** | ![Next.js](https://img.shields.io/badge/Next.js_16-000000?style=flat-square&logo=nextdotjs&logoColor=white) ![React](https://img.shields.io/badge/React_19-61DAFB?style=flat-square&logo=react&logoColor=black) ![TypeScript](https://img.shields.io/badge/TypeScript_5-3178C6?style=flat-square&logo=typescript&logoColor=white) ![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS_4-06B6D4?style=flat-square&logo=tailwindcss&logoColor=white) ![shadcn/ui](https://img.shields.io/badge/shadcn%2Fui-000000?style=flat-square&logo=shadcnui&logoColor=white) ![three.js](https://img.shields.io/badge/three.js-000000?style=flat-square&logo=threedotjs&logoColor=white) ![React Three Fiber](https://img.shields.io/badge/React_Three_Fiber_9-222222?style=flat-square) ![Zustand](https://img.shields.io/badge/Zustand_5-443E38?style=flat-square) ![Vitest](https://img.shields.io/badge/Vitest_4-6E9F18?style=flat-square&logo=vitest&logoColor=white) |
| **Backend**  | ![Node.js](https://img.shields.io/badge/Node.js_24-5FA04E?style=flat-square&logo=nodedotjs&logoColor=white) ![NestJS](https://img.shields.io/badge/NestJS_11-E0234E?style=flat-square&logo=nestjs&logoColor=white) ![Drizzle](https://img.shields.io/badge/Drizzle_ORM-C5F74F?style=flat-square&logo=drizzle&logoColor=black) ![PostgreSQL](https://img.shields.io/badge/PostgreSQL_17-4169E1?style=flat-square&logo=postgresql&logoColor=white) ![pgvector](https://img.shields.io/badge/pgvector-336791?style=flat-square) ![Zod](https://img.shields.io/badge/Zod_4-3E67B1?style=flat-square&logo=zod&logoColor=white) ![Swagger](https://img.shields.io/badge/Swagger-85EA2D?style=flat-square&logo=swagger&logoColor=black) ![Jest](https://img.shields.io/badge/Jest_30-C21325?style=flat-square&logo=jest&logoColor=white)                                                                                                                                    |
| **AI**       | ![Python](https://img.shields.io/badge/Python_3.12-3776AB?style=flat-square&logo=python&logoColor=white) ![trimesh](https://img.shields.io/badge/trimesh_5.2-4B5563?style=flat-square) ![NumPy](https://img.shields.io/badge/NumPy_2.3-013243?style=flat-square&logo=numpy&logoColor=white) ![Open3D](https://img.shields.io/badge/Open3D_0.19-4B5563?style=flat-square) ![manifold3d](https://img.shields.io/badge/manifold3d-4B5563?style=flat-square) ![PyTorch](https://img.shields.io/badge/PyTorch_2.6-EE4C2C?style=flat-square&logo=pytorch&logoColor=white) ![FLUX.2](https://img.shields.io/badge/FLUX.2-6541A0?style=flat-square) ![TRELLIS.2](https://img.shields.io/badge/TRELLIS.2-6541A0?style=flat-square) ![Qwen](https://img.shields.io/badge/Qwen-6541A0?style=flat-square)                                                                                                                                                                        |
| **Infra**    | ![Docker](https://img.shields.io/badge/Docker_Compose-2496ED?style=flat-square&logo=docker&logoColor=white) ![nginx](https://img.shields.io/badge/nginx-009639?style=flat-square&logo=nginx&logoColor=white) ![GitLab CI](https://img.shields.io/badge/GitLab_CI%2FCD-FC6D26?style=flat-square&logo=gitlab&logoColor=white) ![KakaoCloud](https://img.shields.io/badge/KakaoCloud-FFCD00?style=flat-square&logoColor=black) ![Grafana](https://img.shields.io/badge/Grafana-F46800?style=flat-square&logo=grafana&logoColor=white) ![Loki](https://img.shields.io/badge/Loki-F46800?style=flat-square) ![Prometheus](https://img.shields.io/badge/Prometheus-E6522C?style=flat-square&logo=prometheus&logoColor=white)                                                                                                                                                                                                                                               |
| **협업**     | ![GitLab](https://img.shields.io/badge/GitLab-FC6D26?style=flat-square&logo=gitlab&logoColor=white) ![Jira](https://img.shields.io/badge/Jira-0052CC?style=flat-square&logo=jira&logoColor=white) ![Notion](https://img.shields.io/badge/Notion-000000?style=flat-square&logo=notion&logoColor=white) ![Figma](https://img.shields.io/badge/Figma-F24E1E?style=flat-square&logo=figma&logoColor=white) ![Mattermost](https://img.shields.io/badge/Mattermost-0058CC?style=flat-square&logo=mattermost&logoColor=white) ![SonarQube](https://img.shields.io/badge/SonarQube-4E9BCD?style=flat-square&logo=sonarqubeserver&logoColor=white)                                                                                                                                                                                                                                                                                                                            |

## 📁 산출물

프로젝트 중 만든 산출물입니다. 코드와 함께 비공개로 관리합니다.

| 산출물          | 내용                                                         |
| --------------- | ------------------------------------------------------------ |
| 📘 API 명세     | API 문서, OpenAPI 명세, Swagger UI                           |
| 🗂️ ERD          | 테이블 구조·관계·데이터 규칙                                 |
| 🖼️ 화면 목록    | 라우트·담당 목록, 고객 화면 규칙                             |
| 🧾 견적 공식    | 견적 계산 공식, 견적·주문 API 안내                           |
| 🔬 AI 검증 기록 | 형상 측정·DFM·요청 해석·말로 만들기·RAG 실험 기록            |
| 📐 컨벤션       | Git · Jira · 배포·버전 규칙                                  |
| 📝 기획 자료    | 요구사항 정의서 v1.1, 기능 명세서, 와이어프레임, 진척도, 회의록 |

**🚀 CI/CD**

| 언제                | 하는 일                                                     |
| ------------------- | ----------------------------------------------------------- |
| MR                  | 설정 검사, BE·FE·마이그레이션·CPU 워커 이미지 빌드 확인     |
| develop (수동 실행) | Runner에서 이미지 빌드 → 서버로 옮겨 Dev 배포 → 롤아웃 확인 |
| `v*.*.*` 태그       | 같은 방식으로 QA 배포 → 롤아웃 확인                         |

DB 변경은 승인한 뒤에만 적용하고, 장애·자원 알림은 Grafana에서 Mattermost로 보냅니다.

## 👥 팀

|    이름    |   역할    | 주요 기여                                                                                                                                                                                                                                                                                                                 |
| :--------: | :-------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **장민석** | 팀장 · FE | • 프런트엔드 구조·디자인 토큰(shadcn/ui·Pretendard)<br>• API 요청 모듈·로그인 세션, OpenAPI 기반 API 타입 생성<br>• 고객 견적 흐름 화면(파일 올리기·제작 조건·견적서·주문 확정)<br>• 말로 만들기 화면, 로그인·가입·내 정보·주문 이력 화면<br>• Git·Jira 컨벤션, 화면 규칙 문서, 접근성                                    |
| **인치형** |    FE     | • 백오피스 레이아웃·역할별 메뉴, 견적 검토 큐 화면<br>• 운영자 주문 목록·상세와 상태 변경(입금 확인·출력·출고·환불·재제작)<br>• 재질·후공정·단가 정책·DFM 기준값 관리 화면, 현황판·매출 추이<br>• STL·OBJ 3D 뷰어, 고객 주문 상세·상태 타임라인<br>• 3D 랜딩 페이지, 테마 전환, 촉각 미술관 화면                          |
| **이종원** |  BE · AI  | • 말로 만들기(자연어 3D): 요청 해석·안전 검사·형태 편집, 작업 API<br>• 말로 만들기 GPU·CPU 워커 파이프라인(생성 → 출력용 정리·DFM 판정)<br>• 촉각 미술품 3D 모델 제작, 작품 모델 미리보기·분석 연결<br>• 주문 생성·검토·입금 확인·환불 등 주문 상태 API<br>• DFM 판정과 묶은 자동 견적 계산·확정 API, 형상 분석 워커 골격 |
| **심재훈** |    BE     | • 백엔드 골격, ERD 기반 DB 스키마·마이그레이션, API·ERD 문서<br>• 회원가입·로그인·토큰 갱신, 역할별 접근 제어<br>• 견적 금액 계산 엔진, 견적 검토 큐·옵션 변경·다시 견적 API<br>• 파일 저장소 연결·업로드·분석 요청 발행·실시간 알림<br>• 견적서·주문서 PDF, 이메일 알림, 통계 API, 촉각 미술관 작품 API                  |
| **이상민** |    AI     | • 메시 검사·수리와 기본 기하 측정<br>• DFM 형상 분석기(벽 두께·국소 벽·밀폐 공동·미세 피처·핀 분리)<br>• 제작 요청 해석과 평가 데이터셋·프롬프트 재평가<br>• 사양서 VLM 전사, DFM 결과 AI 설명<br>• 형상 특징 벡터(RAG), 마스터 모드 DFM 검증 스위치                                                                      |
| **김민준** |   Infra   | • FE·BE Docker 이미지, nginx·Compose 구성, Dev HTTPS<br>• GitLab CI/CD(MR 빌드 검증, 태그 기반 버전, 환경별 배포)<br>• DB 마이그레이션 승인 배포, CPU 워커 배포, DB 백업·복구<br>• 중앙 로그·Grafana 현황판·서버 모니터링·Mattermost 장애 알림<br>• 백오피스 주소 분리, 고객·관리자 로그인 동시 유지, 배송지 저장         |
