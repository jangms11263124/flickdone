# AI 문서 목차

형상 측정·DFM·요청 해석·말로 만들기의 구현·검증 기록입니다. 파일 이름 앞 숫자가 Jira 이슈 번호(S15P31D110-NN)입니다. 같은 번호의 `.json`·`.csv`는 그 문서가 근거로 쓴 측정·평가 결과입니다.

코드 실행 방법은 [AI/README.md](../../AI/README.md)에 있습니다. 제목 뒤에 "지난 방식 →"이 붙은 문서는 그 뒤 방식이 바뀌었으니 화살표가 가리키는 문서를 함께 보세요.

## 계약·연동·운영 안내

- [AI 해석·형상 분석 입출력 계약 검토안](./98-contract-review.md)
- [112·218 BE 회신 반영 및 남은 연동 항목](./112-BE-agreement-20261102.md)
- [112: 실제 기하 분석기와 Python 워커 연결](./112-worker-integration.md)
- [113 DFM 설명 BE 연결 제안](./113-BE-explanation-contract.md)
- [170번 기하 검사 병렬 처리 적용 협의안](./170-BE-Infra-parallel-agreement.md)
- [213 자연어 3D 생성·편집 연동 계약 (v0.3.12 초안)](./213-nl3d-contract.md)
- [273: AI 통합 분석기 현행 운영 안내](./273-runtime-guide.md)
- [318 핀 분리 요약(pinSplit) — BE 미세 피처 판정 계약](./318-pinsplit-contract.md)

## 제작 요청 해석(LLM·VLM)

- [105 제작 요청 해석 NestJS 어댑터](./105-intake-adapter.md)
- [106 누락·충돌·키워드·회차 검토](./106-diagnostics.md)
- [S15P31D110-117 최종 고정 사례 평가 (주문 해석)](./117-final-intake-evaluation.md)
- [S15P31D110-119 사양서 VLM 파싱·근거 연결](./119-spec-doc-vlm.md) — 지난 방식 → 지금은 글자 PDF 규칙 판독(S15P31D110-410, !404)
- [177 자연어 3D 해석 — NestJS 직접 호출 (2026-11-04)](./177-nl3d-interpretation.md)
- [S15P31D110-242 Qwen 복구 후 실모델 확인·형식 호환 수정](./242-qwen-schema-compat.md)
- [S15P31D110-250 주문 해석 프롬프트 보완·재평가](./250-intake-prompt-fixes.md)
- [293: 운영 Qwen 누적 호출 제한 해제 설정](./293-qwen-call-limit-mode.md)
- [S15P31D110-399 재질 추천 요청 처리: 고정 재질 설명과 해석 프롬프트 r7](./399-material-question.md)

## 형상 측정·메시 검사

- [24번: trimesh·Open3D 기능과 DFM 적용 조사](./24-mesh-dfm-research.md)
- [104번 기본 기하 측정 구현·검증](./104-basic-measurement.md)
- [107번 메시 검사·수리·6방향 측정](./107-mesh-inspection.md)
- [107번 자기교차 검사 상한 검토](./107-self-intersection-cap.md)
- [170번 BE·인프라 회신 반영과 배포 조건 추가 시험](./170-be-followup-capacity.md)
- [170번 P2 재리뷰: 공유·비공유 정밀 판정의 공통 횟수 제한](./170-exact-budget-review.md)
- [170번 서버 사양 대조와 병렬 처리 검증](./170-infra-capacity.md)
- [170번 P2: 공유 꼭짓점·모서리 밖의 교차 검출](./170-shared-contact-review.md)
- [170번 공간 분할 자기교차 검사와 워커 검증](./170-spatial-intersections.md)
- [S15P31D110-422 메시 오류 항목별 개수 — 운영자 MESH_ERROR 세부](./422-mesh-error-counts.md)
- [436 형상 분석 1회 시도·불확실한 DFM은 운영자 확인 (2026-11-17)](./436-uncertain-dfm-single-attempt.md) — 운영자 확인 부분은 지난 방식 → [벽 두께 제외 관측 안내](./min-wall-excluded-notice.md)
- [복잡한 모델은 운영자 검토로 (측정 90초 · 분석 240초)](./complex-model-review.md)

## 벽 두께

- [108번 BE 회신 검증 결과와 계약 확정 전 확인 사항](./108-BE-local-wall-review.md)
- [108번 BE 10월 30일 회신 반영 및 큰 파일 처리 검증](./108-BE-reply-20261030.md)
- [108 국소 두께 — BE 2차 회신에 대한 AI 보완 답변](./108-BE-second-response-20261030.md)
- [108 대용량 국소 두께 검증 및 BE 회신 요약 — 2026-10-30](./108-large-wall-validation-20261030.md)
- [108번 국소 얇은 벽 검출 — AI 결과와 BE 연동 계약 제안](./108-local-wall-contract-proposal.md)
- [108번 합의 전 추가 검증: 마주 보는 면 기준과 복합 형상](./108-opposing-wall-research.md)
- [108번 잠정 국소 두께 구현 — BE 연동 합의 요청](./108-provisional-BE-agreement.md)
- [108 벽 두께 판정값 0.001mm 분해능 정리 (MR !97 P2 대응)](./108-report-resolution-20261030.md)
- [108번 벽 두께 측정·오차 검증](./108-wall-thickness.md)
- [S15P31D110-211 곡면 메시 국소 벽 두께 측정 실패 수정](./211-local-wall-grazing-rays.md)
- [S15P31D110-215 국소 벽 측정의 단일 측정점 실패 검사 정리](./215-local-wall-edge-refinement.md)
- [S15P31D110-261 국소 벽 두께 면 상한을 공통 업로드 상한으로 상향](./261-local-wall-face-cap.md)
- [S15P31D110-421 곡면 메시의 벽 두께 판정 불확실(MIN_WALL_UNCERTAIN) 조사](./421-local-wall-excluded-recheck.md) — 지난 방식 → [벽 두께 제외 관측 안내](./min-wall-excluded-notice.md)
- [휘어진 핀을 얇은 영역 중심선으로 가르기 (wall-0.5.3, 통합 0.2.7)](./bent-pin-centreline-split.md) — 최종 반영은 통합 0.2.8 → [국소 벽 해상도·수리 넓이 수정](./wall-resolution-repair-area-fix.md)
- [벽 두께 제외 관측: 운영자 검토 대신 고객 안내로](./min-wall-excluded-notice.md)
- [국소 벽 해상도 검사와 수리 넓이 기준 수정 (wall-0.5.4 · inspection-0.4.4, 통합 0.2.8)](./wall-resolution-repair-area-fix.md)

## 미세 피처·밀폐 공동

- [110 미세 피처 측정 — BE 협의 요청](./110-BE-feature-scope-proposal.md)
- [110 추가 검증: 복합 형상·곡면·기어와 워커 소비 경계](./110-additional-verification.md)
- [S15P31D110-110 미세 피처 측정: 첫 구현과 검증](./110-feature-measurement.md)
- [110 추가 구현: 사각 돌기·리브·몸체 연결과 제한된 부재 근거](./110-feature-profiles-v2.md)
- [110 MR !121 리뷰 반영 — 2026-11-02](./110-review-followup-20261102.md)
- [S15P31D110-111 밀폐 공동 검출·검증](./111-enclosed-cavity.md)
- [S15P31D110-214 밀폐 공동 검출 면 수 상한 해제](./214-cavity-face-limit.md)
- [216 공동 검사 기한과 성능 목표 분리](./216-cavity-size-deadline.md)
- [S15P31D110-240 미세 피처 측정 범위·면 상한·미측정 처리](./240-feature-limits.md)
- [S15P31D110-265 가는 핀을 벽 두께에서 분리해 판정](./265-pin-wall-split.md)
- [440 밀폐 공동 단일 몸체의 부피·벽 두께 측정](./440-sealed-cavity-measurement.md)
- [S15P31D110-441 미세 피처 전체 최솟값을 국소 벽 광선 두께로 측정](./441-global-min-feature.md)

## DFM 설명·RAG·통합 검증

- [S15P31D110-113 DFM 설명 생성·실패 복구](./113-dfm-explanation.md)
- [114 형상 특징 벡터·버전 (`shape-feature-v1`)](./114-shape-feature-embedding.md)
- [115 RAG 검색·보정 근거 연동 검증](./115-rag-verification.md)
- [S15P31D110-116 주문 해석·DFM·RAG 통합 검증](./116-integrated-verification.md)
- [S15P31D110-118 AI 평가·설계·시연 근거](./118-ai-evidence.md)
- [218 전체 검사 요청에 대한 현재 코드 검증](./218-combined-check-20261102.md)
- [218 최신 develop 통합 재검증 — 2026-11-03](./218-integrated-check-20261103.md)
- [218: 실제 로컬 저장소·워커·견적 연결 검증](./218-local-storage-check-20261103.md)
- [218 검사 시간 제한과 성능 목표 분리](./218-timeout-policy.md)

## 말로 만들기(자연어 3D)

- [172 자연어 3D GPU 단계: 실험 코드 모듈화](./172-nl3d-gpu-stage.md)
- [173 자연어 3D GPU Pull 워커](./173-nl3d-gpu-worker.md)
- [212 자연어 3D CPU 단계: 출력용 정리·정밀 편집·DFM 미리 판정](./212-nl3d-cpu-stage.md)
- [227 자연어 3D 요청 안전 검사 (2026-11-04)](./227-nl3d-safety.md)

## 개발 환경·정적 분석

- [S15P31D110-139 개발 DB 초기 정책 등록](./139-local-policy.md)
- [143: Sonar 검출 이슈 수정](./143-sonar-review.md)
- [144: 시제품 해석·HTTP 처리 Sonar 이슈 수정](./144-sonar-review.md)
- [145: 평가 채점·타입 문맥 Sonar 이슈 수정](./145-sonar-review.md)
- [147: 보안 핫스팟 정규식·실행 경로 보완](./147-security-hotspots.md)
- [150번: AI Sonar 잔여 경고와 중복 코드 정리](./150-sonar-cleanup.md)

## MR 기록

- [MR_105.md](./MR_105.md)
- [MR_106.md](./MR_106.md)

근거 자료(`.json`·`.csv` 등) 82개는 목록에서 뺐습니다.
