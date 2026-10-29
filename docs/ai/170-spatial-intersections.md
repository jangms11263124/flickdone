# 170번 공간 분할 자기교차 검사와 워커 검증

서버 초기 요청 사양과 순차/동시 두 작업의 처리 시간·메모리 비교는 [인프라 용량 검토](170-infra-capacity.md)를 참고한다. 운영 워커의 동시 처리 수나 배포 설정은 이번 시험에서 변경하지 않는다.

관련 Jira: S15P31D110-170. F2-01·F2-03, 107번 후속이며 108번 벽 두께는 범위 밖이다. 기본 기하 API `basic-0.2.1`은 유지하고, P2 공유 접촉과 공통 정밀 횟수 제한 보완 후 검사 분석기는 `inspection-0.4.1`이다. [현재 수정·검증](170-exact-budget-review.md)을 우선 참고한다. 아래 과거 시험의 버전·성적·해시는 당시 기록으로 보존한다.

## 변경된 처리

```text
기존 STL/OBJ 로더와 명시적 단위 → 원본 좌표의 메시 진단
  → 공유 꼭짓점·모서리 쌍: 분리 증명 또는 정밀 판정
  → 삼각형 범위의 AABB 계층 구성
  → 겹칠 수 없는 구역 쌍 제외
  → 작은 면 묶음에서 Open3D 0.19 교차 후보 검색
  → 양성 후보를 원래 float64 좌표의 정수 SAT로 재확인
  → 교차 발견 또는 음성 탐색 완료일 때만 true/false
  → 기존 수리·수리본 재검사·6방향 측정 경로
```

원본을 단순화·리메시하지 않는다. 면 ID는 원본으로 대응하며 발견한 면 쌍을 기록한다. 공유 꼭짓점 쌍은 Open3D에 맡기지 않고 별도로 검사한다. 공유한 점·모서리에서만 닿는 정상 연결은 허용하고, 그 밖으로 겹치면 교차다. 단위 변환과 수리는 기존 로더·수리 모듈에서만 수행한다.

기본 `self_intersection_backend=spatial`이다. 비교용 `native`는 종전 전체 순회 경로이며 여전히 최대 20,000면을 적용한다. `InspectionSettings`의 backend와 모든 자원 설정은 버전별 settingsHash에 포함된다. 같은 결과 키로 과거 분석을 덮어쓰지 않도록 112·BE의 요청·배포 버전도 새 버전과 함께 맞춰야 한다. 이번 작업에서 운영 설정을 변경하지 않았다.

## 자원 제한과 미완료

| 설정                            |        기본값 | 의미                                                   |
| ------------------------------- | ------------: | ------------------------------------------------------ |
| self_intersection_max_triangles |     2,097,150 | 기존 100MiB binary STL 입력 면 수와 같은 기본 보호값   |
| intersection_leaf_size          |            48 | 한 구역의 면 수. 두 구역 비교 시 작은 native 묶음 구성 |
| intersection_timeout_seconds    |           120 | 구역 구성·탐색·정밀 재확인에 적용하는 협력적 제한      |
| intersection_max_tree_nodes     |       262,143 | 저장할 구역 노드 수                                    |
| intersection_max_node_pairs     |     5,000,000 | 방문할 구역 쌍 수                                      |
| intersection_max_leaf_blocks    |       600,000 | native 검사 묶음 수                                    |
| intersection_max_exact_pairs    |       100,000 | 중복을 제외한 정밀 재확인 쌍 수                        |
| intersection_max_shared_pairs   |    40,000,000 | 공유 정점별 후보 쌍 합계. 모서리 공유 중복도 포함      |
| intersection_max_vertex_degree  |         2,048 | 한 정점에 모인 면 수. 후보 생성 메모리 보호값          |
| intersection_max_working_bytes  | 1,500,000,000 | 배열·노드의 보수적 예약 추정치 보호값                  |

이 값들은 제조 정책이나 승인된 서비스 SLA가 아닌 초기 구현 프로파일이다. 최대 leaf 크기도 128로 제한한다. 메모리 예약 추정치는 전체 프로세스 RSS 상한이 아니며 파싱·다른 진단·Python/native 할당을 모두 보장하지 않는다. Linux 컨테이너의 실제 메모리·스왑 제한과 워커의 외부 기한 감시가 필요하다. 120초는 전체 업로드→견적 목표를 대체하지 않는다.

제한 초과는 값 null·state NOT_RUN과 `INTERSECTION_TIME_LIMIT`, `INTERSECTION_TREE_LIMIT`, `INTERSECTION_NODE_PAIR_LIMIT`, `INTERSECTION_BLOCK_LIMIT`, `INTERSECTION_EXACT_PAIR_LIMIT`, `INTERSECTION_MEMORY_ESTIMATE_LIMIT` 등으로 남긴다. MemoryError·실행 오류도 false로 바꾸지 않는다. 원본이나 수리본이 미검사이면 기존과 같이 부피·방향 측정을 보류하고 `quoteReady=false`를 유지한다.

## 정확도 범위

정수 SAT는 읽어 들인 유한 좌표에 대한 교차·접촉을 판정하며, 허용오차를 확대해 통과시키지 않는다. 퇴화 삼각형은 이 정밀 함수에서 거부하고 기존 진단·수리 경로가 처리한다.

정밀 판정은 공유 쌍 중 분리를 증명하지 못한 쌍과 **Open3D 양성 후보**에 적용한다. 공유 쌍을 제외하지 않으므로 `sharedVertexPairsExcluded=false`다. 공유하지 않는 Open3D 음성 쌍의 모든 수치 경우를 정밀 재검사하는 인증기는 아니므로 `negativePredicateVerifiedExactly=false`는 유지한다. 퇴화 면은 별도 진단·수리 대상으로 기록하고 수리본을 재검사한다. 자기교차 없음은 공동 없음·정상 제조 형상·전체 DFM PASS를 뜻하지 않는다.

시험에는 공면 포함/분리/접촉, 비공면 교차, 매우 작은 평행 간격, 크기·위치·순서 변경, 알려진 native 오탐, 토러스, 분리/교차/포함 셸, 원본 보존, 자원 제한, 수리본 재검사를 포함한다. 제공 패키지의 합성 8개·실제 8개는 모두 측정 완료·참조 일치했다. 관측 오탐·미탐은 각각 0이지만, 이미 검토한 16개에 대한 결과이며 새 holdout이나 일반 제조 정확도 100%의 근거가 아니다.

## 실제 워커 경계

`tools/inspection_worker_probe.py`는 시험 전용이다. BE160의 실제 `run_analyzer` → `analysis_worker.child` → 실제 STL/OBJ 검사 경로를 실행한다. **운영 WORKER_ANALYZER로 설정하면 안 된다.** 검사 결과는 아직 두께·미세 피처·공동 등을 완성하지 않은 부분 결과이므로 워커 완결성 검사에서 거절돼야 한다.

실제 PostgreSQL 시험은 사례마다 UUID 이름의 새 DB를 만들고 `current_database()`가 그 이름과 같은지 확인한 뒤 사용했다. 기존 DB를 reset/TRUNCATE하지 않았다. 정상 메시 검사·자원 제한의 두 사례 모두 실제 자식 프로세스를 실행했고, 부분 결과는 성공 행으로 저장되지 않고 QUEUED/재시도로 남았다. 시험 DB만 폐기했다. 큐·저장소 전달은 대역이므로 실제 클라우드 권한·다운로드·Pub/Sub·전체 서비스 통합 시험으로 해석하지 않는다.

Linux 시험은 공식 Python 3.12와 고정 의존성을 설치한 로컬 Docker 컨테이너에서 수행한다. 저장소는 읽기 전용, 네트워크는 차단하고 비밀 환경변수를 전달하지 않는다. 2CPU·메모리 2GiB 제한에서 103개 시험이 통과했다. 대형 실제 STL의 전체 진단 시간·자기교차 시간·메모리/스왑 제한은 [검증 기록](170-spatial-validation.json)에 별도로 구분한다. 이는 팀 배포 이미지나 클라우드 VM 실측이 아니다.

**작은 시험 103개 통과를 100MiB 자원 적합성으로 확대하면 안 된다.** 실제 104,545,684바이트·2,090,912면 STL은 2GiB 메모리와 기본 스왑 여지에서 전체 진단을 완료했지만, 2GiB·스왑 금지 조건에서는 cgroup `oom_kill=1`과 WorkerError로 중단됐다. 이 결과를 성공 처리하지 않는다. 업로드 크기·삼각형 수 허용만으로 배포 가능 범위가 정해지지 않으며, 실제 워커 RAM·스왑·동시 실행 수를 먼저 합의해야 한다. 운영 VM 설정이나 메모리를 이번 작업에서 확대하지 않았다.

같은 파일은 3GiB·스왑 금지·2CPU 조건에서 전체 진단 약 86.5초, 자기교차 약 28.6초에 완료됐다. 관측된 cgroup 메모리 최고값은 3,137,810,432바이트(약 2.92GiB), swap peak 0, oom/oom_kill 0이다. 이 값은 컨테이너 전체와 파일 캐시 등을 포함하며 단순 검사 함수 RSS가 아니다. 한 파일·한 실행의 결과이고 3GiB가 모든 형상의 충분한 메모리라는 보장도 아니다. 전체 진단에는 파일 읽기·mm 정규화·토폴로지·6방향 측정이 포함되며, 미구현된 벽 두께·공동·전체 DFM·클라우드 업로드는 포함하지 않는다.

## 재현

저장소 루트 PowerShell:

```powershell
cd AI/mesh_measurement
.venv/Scripts/python.exe -m unittest discover -s tests -q
.venv/Scripts/ruff.exe check mesh_measurement tests tools
.venv/Scripts/ruff.exe format --check mesh_measurement tests tools
.venv/Scripts/python.exe -m mesh_measurement.inspect_cli C:/models/part.stl --unit MM
```

Linux 재현 이미지 소스는 `AI/mesh_measurement/tests/worker-linux.Dockerfile`이다. 비어 있는 빌드 컨텍스트로 이미지를 만들 수 있으며 실행 시 저장소를 `/workspace`에 읽기 전용으로 연결한다. DB·클라우드 비밀을 전달하지 않고 `--network=none`, `--cpus=2`, `--memory=3g --memory-swap=3g`처럼 시험 자원을 명시한다. 운영 배포 이미지로 사용하지 않는다.

실제 워커 경로의 파일별 자원 시험 도구는 `tools/benchmark_spatial_worker.py`다. 동일 환경에 Python 측정 의존성과 BE worker 경로가 필요하다. 컨테이너 내 예:

```bash
python tools/benchmark_spatial_worker.py --source /workspace/tmp/large.stl --unit MM --output /tmp/worker-benchmark.json
```

`completed`·`diagnosticsComplete`·`partialResultRejected`·cgroup OOM/스왑·기한을 함께 확인한다. JSON 생성 성공만으로 전체 DFM 성공이라 판단하지 않는다. 외부 컨테이너 자체가 종료되면 JSON이 없을 수 있으므로 실행자의 종료 코드·OOM 기록도 확인한다.

제공 패키지 비교는 저장소 루트에서 새 출력 경로로 실행한다. 정답은 평가기에서만 읽으며 런타임 검사 함수는 정답·파일 ID를 받지 않는다.

```powershell
$env:PYTHONPATH = (Resolve-Path AI/mesh_measurement).Path
AI/mesh_measurement/.venv/Scripts/python.exe AI/mesh_measurement/tools/evaluate_spatial.py --package C:/experiments/trimesh_open3d_experiments_20261027 --output tmp/new-spatial-evaluation.json
```

소스의 기원은 기업 담당자가 제공한 `trimesh_open3d_experiments_20261027.zip`의 `robust_geometry_validator.py`다. 원본 전체와 기존 성적은 수정하지 않았으며, 런타임에는 해당 ZIP이나 외부 실험 경로를 참조하지 않는다. 출처 해시·현재 소스 해시·검증 범위는 새 기록에 남긴다.

최초 구현 당시 Sonar MCP는 Docker 기동 전 엔진 연결 실패, 기동 후에는 서버 `/api/features/list` HTTP 502로 초기화 실패했다. 이후 아래 로컬 검토에서는 사용자 요청에 따라 MCP를 다시 호출하지 않았다. 현재 파일 분석·브랜치 Quality Gate는 미확인이다. Ruff·시험 통과를 Sonar 통과로 표현하지 않는다.

## 과거 Sonar 지적을 참고한 로컬 보완 — 2026-10-29

[143번](143-sonar-review.md)·[144번](144-sonar-review.md)·[145번](145-sonar-review.md)의 함수 복잡도·중첩 조건과 [147번](147-security-hotspots.md)의 정규식·실행 경로, [150번](150-sonar-cleanup.md)의 중복 정리 근거를 현재 Python 구현에 대조했다. 과거 지적 대부분은 TypeScript 규칙이므로 같은 규칙 번호가 현재 Python에서 검출됐다고 주장하지 않는다.

| 대상                        | 보완                                                            | 유지·확인한 것                                          |
| --------------------------- | --------------------------------------------------------------- | ------------------------------------------------------- |
| inspection_settings.py      | 공통 설정 검증과 자기교차 프로파일 검증 분리                    | 설정·오류 메시지·검증 순서·settingsHash                 |
| spatial_intersections.py    | 작은 native 검사, 양성 후보 재확인, 구역 방문 역할 분리         | LIFO 순서·발견 면 쌍·탐색/정밀 횟수·시간/자원 중단 의미 |
| exact_intersections.py      | 삼중 중첩 좌표 변환식을 삼각형별 변환 함수로 정리               | 좌표 순서·정수 SAT·접촉/퇴화 판정                       |
| evaluate_spatial.py         | 단일 사례·정답 대조·집계·파일 기록 분리                         | 미측정과 불일치 구분, 기존 결과 보존                    |
| benchmark_spatial_worker.py | 입력 해시와 부분 결과 거절 확인 분리                            | 실제 워커 실행·성공 저장 차단·외부 기한                 |
| 시험                        | 중첩 반복을 product와 공통 검증 함수로 정리, 평가 경계 6개 추가 | 기존 60개 좌표/순서 조합 유지                           |

평가 대상이 0건인 패키지는 명시적 ValueError로 거절하도록 보완했다. 이전의 0으로 나누기 예외 가능성을 명확한 입력 오류로 바꾸는 변경이며, 유효한 평가 사례나 런타임 기하 판정 기준은 변경하지 않는다. 추가 시험 6개는 미측정·비불리언 정답, 불완전한 평가율, 오탐/미탐 분리, 입력 해시 불일치 시 미실행·입력 보존, 빈 평가 자료 거부, 기존 결과 파일 보존을 확인한다.

런타임 입력 처리에 새 정규식·PATH 기반 Git 실행·명령 문자열 실행을 추가하지 않았다. 새 시험의 고정 오류 문구 확인에는 unittest의 assertRaisesRegex를 사용하며, 외부 입력을 처리하는 정규식과 구분한다. 기존 BE 자식 프로세스 경계는 유지한다. 이것은 서버의 보안 핫스팟 해소 판정이나 일반적인 보안 인증이 아니다.

| 수정 후 검증                   | 결과                                     |
| ------------------------------ | ---------------------------------------- |
| Windows / Linux 전체 시험      | 각각 109/109                             |
| 설정 유효/오류·해시 전후 비교  | 183/183 동일                             |
| 정밀 삼각형 판정 전후 비교     | 450/450 동일                             |
| 공간 탐색·자원 제한 전후 비교  | 330/330 동일, 시간값 제외                |
| 제공 합성·복잡 형상            | 16/16 참조 일치, 이전 비시간 결과도 동일 |
| 공식 더미 검사·수리            | 100/100, 이전 사례별 결과도 동일         |
| 실제 자식 + 일회용 PostgreSQL  | 2/2, 부분 결과 저장 0건·재시도 유지      |
| Ruff·포맷·compileall·pip check | 통과                                     |
| 대상 5파일의 Ruff C901 검사    | 경고 1건 → 0건                           |

C901은 기본 상한 10의 로컬 순환 복잡도 검사다. 이전 설정 함수의 점수 11이 지적됐으며 분리 후 경고가 해소됐다. Sonar의 Cognitive Complexity와 다른 도구·측정 방식이므로 Sonar 지적 1건을 서버에서 해소했다고 표현하지 않는다.

수정본으로 99.7MiB STL을 3GiB·스왑 금지·2CPU Linux 워커에서 다시 실행했다. 전체 약 80.6초·자기교차 약 27.6초, cgroup peak 3,140,497,408바이트, swap peak 0·OOM 0이었다. 단일 실행의 관찰값이며 이전 실행과의 시간 차이를 성능 개선 증거로 쓰지 않는다. 이전 2GiB 무스왑 OOM은 보존하며 이번에 해결했다고 주장하지 않는다.

[최신 로컬 검토 근거](170-local-review-validation.json)에 현재 소스 해시·차등 비교·새 시험 결과를 남긴다. [최초 구현 근거](170-spatial-validation.json)는 덮어쓰지 않는다. 유한한 입력 비교는 모든 입력의 동등성 증명이나 새 독립 제조 정확도 평가를 대신하지 않는다. 분석기 버전·설정 해시·자원 기준은 유지했고, 현재 서버 이슈·전체 Quality Gate·배포 클라우드는 계속 미확인이다. commit·push·MR은 별도 요청 전까지 진행하지 않는다.
