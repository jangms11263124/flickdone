# 440 밀폐 공동 단일 몸체의 부피·벽 두께 측정

작성: 2026-11-17 · Jira: S15P31D110-440 · 통합 분석기: 0.2.5

## 문제와 수정 결과

SHP-089~092는 바깥 표면과 안쪽 빈 공간의 표면이 떨어져 있는 **속이 빈 한 몸체**다.
기존 분석기는 표면 덩어리가 둘이라는 이유로 부피·벽 두께를 재지 않았다.
밀폐 공동은 검출됐지만, 워커는 필수 측정값 누락으로 저장을 거절했고 BE도 판정을 확정할 수 없었다.

이번 변경은 분석기에 안전한 한 몸체 확인 경로를 추가한다.
워커의 저장 조건과 BE 판정·가격 정책은 완화하지 않았다.
SHP-089~092 모두 `analyze_file → validate_measurements → evaluateMeshAnalysis`를 통과하며,
`complete=true`, `canCalculate=true`, `ENCLOSED_CAVITY=WARN`, 최종 `WARN`이다.
이는 실제 함수 연결 시험이며, 배포 서버의 업로드·큐·객체 저장소를 포함한 전체 서비스 시연은 아니다.

## 허용 조건과 계산 원리

`material_shells.verify_material_shells`는 다음 조건을 모두 확인한다.

1. 전체 선택 메시가 닫혀 있고, 정상적으로 연결된 면 구조와 일관된 면 방향을 가진다.
2. 기존 자기 교차 검사가 **교차 없음**을 확정했다. 미확인(null)이면 허용하지 않는다.
3. 기존 `cavity_shells.classify_shells`로 각 껍데기의 닫힘·방향·포함 관계를 검사한다.
   `cavity_containment.shell_inside`는 경계 상자 비교만으로 포함을 인정하지 않고,
   꼭짓점 표본의 winding 계산(표면이 점을 감싸는 정도)과 표면과의 거리를 확인한다.
   앞서 교차·접촉을 배제한 닫힌 껍데기에 이 판단을 적용한다.
4. 가장 바깥 껍데기는 하나이고, 나머지는 그 안의 1단계 빈 공간 경계여야 한다.
   바깥 표면의 부호 있는 부피는 양수, 안쪽 빈 공간 표면은 음수여야 한다.

재료 부피는 `바깥 부피 - 안쪽 빈 공간들의 부피`다.
각 껍데기를 원점 근처로 옮겨 계산한 부피를 `math.fsum`으로 합치고,
결과가 유한한 양수일 때만 `VERIFIED_SINGLE_MATERIAL_BODY`로 채택한다.
원본 좌표·삼각형·법선을 바꾸거나, 여러 껍데기를 한 껍데기라고 표시하지 않는다.

기본 기하 계산만 하는 `measurement._volume_candidate`는 종전처럼 여러 껍데기를 미확인으로 둔다.
교차·포함 검증이 끝난 `inspection` 단계에서만 검증된 재료 부피로 보완한다.
`originalMeasurements`의 미검증 기본 부피와 최종 선택 메시의 검증된 부피는 구분된다.

벽 두께는 기존 광선 계산을 그대로 사용한다. 검증된 속 빈 몸체에 대해서만 여러 껍데기 제한을 통과시킨다.
P01은 기존 면적 표본 분포의 하위 1%이고, 국소 벽은 기존 **마주 보는 면** 조건을 유지한다.
구의 삼각형 근사 때문에 이번 구형 표본은 설계 2mm보다 약 0.002mm 작게 측정된다.

## 범위 밖과 다른 측정 단계

- 서로 떨어진 부품 여러 개는 `MULTIPLE_MATERIAL_BODIES_UNSUPPORTED`로 검증되지 않는다.
  부피는 null, P01·국소 벽은 기존 `MULTIPLE_SHELLS_UNSUPPORTED` 미측정으로 남는다.
- 빈 공간 안에 별도 재료 섬이 있는 2단계 이상 구조도 이번 범위 밖이다.
- 잘못된 안쪽 법선, 열린 표면, 접촉·교차, 자기 교차 미확인, 포함 관계 불확실성은 허용하지 않는다.
- 핀 분리는 검증된 벽 광선 결과를 사용해 기존 순서대로 진행한다.
  핀이 없는 닫힌 상자 공동의 분리 상태가 `NOT_NEEDED`로 진행되는 것을 시험했다.
- 미세 피처는 기존 전체 최소값 계약을 유지한다. 일부 값이나 핀 없음만으로 `MEASURED`·`NONE_DETECTED`를 만들지 않는다.
  이번 공식 네 형상도 `minFeatureMm=null/NOT_RUN`을 보존하며 기존 BE 미세 피처 처리 규칙을 따른다.
- 밀폐 공동 검출 알고리즘과 `hasEnclosedCavity=true`는 변경하지 않았다.
  MM·INCH 입력 모두 mm로 정규화한 동일 선택 메시로 측정·워커 검증을 수행했다.

## 공식 100종 전후 대조

기준은 `origin/develop`의 `782133e3789c5f20148eeb781d87cbf57d6c4fdd`(통합 0.2.4)이고,
수정본은 이 커밋에서 분기한 440 브랜치의 미커밋 작업 트리(통합 0.2.5)다.
기업 더미 `orinu_ssafy_dummy_data_v1`의 실제 STL과 `shapes_metadata.csv`를 사용했다.
CSV는 비교 정답으로만 사용하며 측정 입력으로 값을 넣지 않았다.

| 형상    | CSV 부피 cm³ | 측정 부피 cm³ | P01 mm | 국소 벽 mm | 워커 | BE 밀폐 공동 / 최종 |
| ------- | -----------: | ------------: | -----: | ---------: | ---- | ------------------- |
| SHP-089 |        2.040 |      2.039713 |  1.998 |      1.998 | 통과 | WARN / WARN         |
| SHP-090 |        4.924 |      4.923732 |  1.998 |      1.998 | 통과 | WARN / WARN         |
| SHP-091 |        9.062 |      9.061674 |  1.998 |      1.998 | 통과 | WARN / WARN         |
| SHP-092 |       17.344 |     17.344000 |  2.000 |      2.000 | 통과 | WARN / WARN         |

네 형상의 부피가 모두 2.04cm³인 것은 아니다. 각 파일의 CSV 값과 비교했고,
반올림 오차 범위인 0.0005cm³ 미만으로 일치했다.

[100행 비교표](./samples/440-sealed-cavity/comparison-100.csv)에 나머지 **96개 전부 동일**함을 기록했다.
측정 수치·상태·근거·방향·워커 수용 결과와 핀 분리/미세 피처/공동/메시 오류 진단 결과를 비교했다.
BE 판정 결과도 분석 출처 메타데이터를 제외하고 96개가 완전히 같았다.
버전·내부 설정 해시·임시 출력 경로·실행 시간은 실행마다 달라지는 정보라 동일성 비교에서 제외했다.

이번 실행의 워커 수용은 96/100 → 100/100이다.
BE는 WARN 88개, FAIL 8개, 판정 미완료 4개다.
기존 SHP-097~100의 `ANALYSIS_FAILED`와 기존 PASS 기대 형상의 미세 피처 WARN 등은 그대로 남는다.
따라서 이 결과를 더미의 모든 기대 라벨 충족이나 서비스 전체 성공으로 해석하면 안 된다.
BE 시험 정책은 기존 담당자 점검과 같이 `samplePricingPolicy`에
`TOUGH_2000`·`DURABLE`의 벽 기준 0.8mm를 추가한 시험 정책이며 운영 정책을 변경하지 않았다.

실제 네 결과의 BE 입력은 [results.json](./samples/440-sealed-cavity/results.json)에 보관했다.
원본 STL과 과거 0.2.4 평가 파일은 수정하지 않았다.

## 재현과 검사

프로젝트 루트에서 AI와 워커 의존성을 설치한 Python을 사용한다.
`<더미 루트>`에는 `shapes/`와 `shapes_metadata.csv`가 있어야 한다.
`--repo-root`를 다른 리비전의 체크아웃으로 지정하면 같은 도구로 기준 결과도 만들 수 있다.
출력 경로는 새 파일이어야 한다.

```text
python AI/mesh_measurement/tools/evaluate_material_shells.py --dataset-root <더미 루트> --output tmp/candidate-100-new.jsonl
```

이번 실행의 원자료는 작업 트리 `tmp/baseline-100.jsonl`, `tmp/candidate-100.jsonl`이고,
100개 BE 입력은 `tmp/be-dataset.json`, BE 비교 결과는 `tmp/be-comparison.json`이다.
원자료에서 버전·진단 해시·출력 경로를 분리해 비교표를 만들었다.
BE 전체 비교 시험은 `AI440_DATASET`에 해당 JSON 경로를 넣으면 실행하며,
값이 없을 때는 공식 네 결과의 상시 회귀 시험만 실행한다.

```text
cd backend
# AI440_DATASET=<작업 트리>/tmp/be-dataset.json 을 프로세스 환경변수로 지정
node node_modules/jest/bin/jest.js --runInBand src/dfm
```

- AI unittest: 424/424 통과. 잘못된 법선·열림·접촉·교차·분리 몸체·내부 재료 섬·미확인 진단 반례 포함.
- 워커 unittest: 일회용 PostgreSQL 17 + pgvector에서 184/184 통과. 기존 DB·`.env` 변경 없음, 시험 컨테이너 삭제 완료.
- 관련 BE DFM Jest: 9개 스위트 408/408 통과. 이 실행은 100종 비교도 포함하며 skip 0건.
- 전체 AI Ruff, 변경 Python 포맷, BE 전체 TypeScript 검사, 변경 TS ESLint·Prettier 통과.
- Sonar MCP는 기존 stdio 설정으로 변경 전·후 실제 초기화를 요청했지만,
  서버 `/api/system/status`가 두 번 모두 HTTP 502를 반환해 실패했다.
  이번 작업 트리의 Sonar 이슈 분석·분석 커밋 확인·Quality Gate는 **미확인**이다.
  로그는 `tmp/sonar-before.stderr.log`, `tmp/sonar-after.stderr.log`에 보관했다.
  서버 복구 후 현재 변경 소스로 다시 분석해야 한다. 규칙·인증·서버 설정은 변경하지 않았다.

## 버전과 배포 주의

통합 버전은 `0.2.4 → 0.2.5`, 내부 검사기는 `inspection-0.4.2`, 벽 측정은 `wall-0.5.1`이다.
`integrated_analysis.ANALYZER_VERSION`, BE `analysis-request.ts`, `.env.example`, API 예시,
워커 README를 함께 맞췄다. 과거 0.2.4 평가 샘플은 재현 근거라 버전을 덮어쓰지 않았다.

**배포할 때 서버 `analysis.env`의 `WORKER_ANALYZER_VERSION=0.2.5`도 바꾸고,
BE 요청 버전과 실제 워커/분석기를 함께 전환해야 한다.**
환경 파일은 저장소에서 수정·커밋하지 않는다. 이 주의사항은 이후 MR 본문에도 반드시 옮긴다.
0.2.4 결과는 새 버전 결과로 재사용하지 않고 재분석한다.
배포는 수행하지 않았다. MR 준비 시 최신 `develop`의 `a0412f63`을 충돌 없이 반영했다.
이 추가분은 QA·주문서 관련 변경이며 AI 측정·워커 코드는 동일하다.
