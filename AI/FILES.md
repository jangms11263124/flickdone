# 자료 목록과 이관 변경

작업 브랜치: `feature/15-ai-intake-prompt-eval`. 원래의 저장소 밖 AI 폴더는 보존했다. 인계 ZIP 전체를 복사하지 않고 이번 프롬프트 개선·평가에 필요한 소스를 골랐다.

| 위치 (`AI/ai_mvp` 기준) | 넣은 자료와 역할 |
| --- | --- |
| `assets/service-prompt-r5.md` | 실제 최종 평가 프롬프트 |
| `assets/service-prompt-r3.md`, `service-prompt-r4.md`, `candidate-prompt.md` | 중간 개선과 인계 후보 비교 |
| `assets/extraction-candidate-schema.json` | JSON Schema 원본, 수량 상한은 런타임에서 보정 |
| `assets/aliases.json`, `pricing-policy.json`, `source-manifest.json` | 별칭·평가용 정책·자료 출처 |
| `src/model.ts`, `assets.ts`, `contracts.ts`, `policy-types.ts` | 환경변수 기반 호출, 프롬프트/스키마 읽기, 데이터 타입 |
| `src/validation.ts`, `service.ts` | JSON·의미 검증, 재시도, 질문·제안 처리 |
| `src/store.ts`, `http.ts`, `server.ts` | 기존 결과 재현용 SQLite·로컬 HTTP 시제품 |
| `src/spec-files.ts` | 기존 시제품의 사양서 처리 보조 코드. PDF는 별도 Poppler 설치가 필요 |
| `web/` | 기존 시제품 화면 3개 파일 |
| `tests/` | 기존 28개 테스트와 이관 검증 4개 테스트, 공통 대역 |
| `tools/evaluate.ts` | 정답을 모델에 전달하지 않는 실제 호출 평가 |
| `tools/dataset.ts`, `eval-types.ts` | 저장소 안의 데이터 읽기와 평가 타입 |
| `tools/normalize.ts`, `rubric.ts`, `score.ts` | 기존 Python 채점 규칙의 TypeScript 이식 |
| `tools/compare.ts`, `verify-archive.ts` | 개선 비교·기존 성적 동일성 확인 |
| `tools/report-metrics.ts` | F1-05 지표·응답 시간의 보관 자료 재집계·검증 |
| `evaluation/datasets/` | 입력·정답·사례 메타·검수 기록 4개 원본 파일, 36건 |
| `evaluation/reports/2026-10-20/baseline/` | 개선 전 응답·사례별 채점·요약·당시 manifest |
| `evaluation/reports/2026-10-20/final-r5/` | 최종 응답·재시도 기록·첫 응답 성적·최종 성적·비교·당시 manifest |
| `evaluation/reports/2026-10-20/followup/` | 과거 실제 후속 답변 1건의 시나리오·요약·두 호출 로그·코드 발췌·출처 해시. SQLite 원본은 제외 |
| `evaluation/reports/2026-10-20/metrics.json` | 질문 필요 23건, 불필요한 재질문 항목, 잘못된 READY, 시간의 파생 집계 |
| `evaluation/reports/2026-10-20/report.md` | 문제별 개선 내용·수치·해석 한계 |
| `evaluation/provenance.json` | 데이터 4개와 인계 기준 코드 3개의 원본 해시, 데이터의 LF 정규화 해시 |
| `README.md`, `CONTRACT.md`, `package.json`, `tsconfig.json` | 실행 안내·시제품 계약·의존성·빌드 설정 |
| `.gitignore` | 생성물/시크릿 제외 규칙. 환경변수 예시는 저장소 루트 `.env.example`로 통합 |

이관하면서 외부 인계 폴더 경로·키 파일 자동 읽기를 제거했고, 평가/채점을 저장소 안에서 재현하도록 변경했다. 명시적 `any`를 타입으로 교체하고 저장소 루트 Prettier 설정을 적용했다. 프롬프트·정답 데이터는 변경하지 않았다.

AI 폴더 밖 변경은 `pnpm-workspace.yaml`의 AI 패키지 등록, `pnpm-lock.yaml`의 AI 의존성 추가, `docs/library-comparison.md`의 선정 근거다. 기존 FE·BE 의존성 기록은 보존했다.

API 키·실제 서버 주소·인계 ZIP/PDF·가상환경·의존성 폴더·빌드 결과·실행 DB는 공유 자료에 포함하지 않았다. 설치한 의존성과 테스트 생성물은 Git 제외 규칙으로 관리한다.

## MR 리뷰 전 보완

- 패키지의 `test`·`evaluate`·`verify:archive`는 내부에서 pnpm을 다시 찾지 않고 `tsc`를 직접 실행한다. `report:metrics`도 같은 방식이다.
- 보고서에 F1-05 별도 지표·시간·핵심 필드 분모 범위를 추가했다. 새 집계와 후속 답변 근거를 오프라인 검증한다.
- [API 대응표](API_MAPPING.md)는 현재 매핑과 미구현을, [리뷰 안내](REVIEW_GUIDE.md)는 팀원이 확인하고 합의해야 할 범위를 적었다.
- 원본 프롬프트·스키마·평가 정답·기존 성적·검수 0건 기록은 보존했다. Git 줄바꿈 변환에 대응해 원본 바이트 해시와 별도로 LF 정규화 해시를 검증한다. 키워드·구조화 선택지의 기능 구현이나 사람의 검수 완료로 표시하지 않았다.
