# 장애·복구 알림

기존 Grafana Alerting이 Prometheus를 1분마다 평가하고 Mattermost로 전송한다.
별도 Alertmanager나 서버 공개 포트를 추가하지 않는다. 로그가 없는 것만으로는 장애로 판단하지 않는다.

| 대상 | 조건 | 지속 시간 |
| --- | --- | --- |
| Dev·QA 공개 사이트 | HTTPS 점검 실패 또는 점검 시계열 없음 | 2분 |
| 웹·워커 자원 및 로그 수집기 | `up=0`, 마지막 표본이 120초 이상 오래됨, 또는 시계열 없음 | 2분 |
| 웹·워커 루트 디스크 위험 | 사용 가능한 공간 7GiB 미만 | 2분 |
| 웹·워커 메모리 | MemAvailable 기준 사용률 90% 초과 | 5분 |
| Runner 수집기 | 수집 실패·마지막 표본 120초 이상 지연·시계열 없음 | 2분 |
| Runner 루트 디스크 위험 | 여유 7GiB 미만 | 2분 |

규칙은 16개이며 자원 규칙은 서버별 알림 인스턴스를 만든다. `environment`, `server`로 구분한다.
Runner는 `environment=monitoring`, `server=runner`로 분리한다. 디스크는 배포 최소 여유인 7GiB 미만부터 위험 알림을 보낸다.
Runner 수집이 끊기면 수집 중단 경보 외에 디스크 위험도 데이터 없음으로 함께 울릴 수 있다. 이때 현재 수치는 `수집 없음`으로 표시한다.
조건 지속 시간 뒤 평가 간격(최대 약 1분)과 그룹 대기 30초가 더해진다.
같은 장애는 4시간마다 반복하고 같은 그룹의 변경·복구는 5분 간격으로 묶는다.
Prometheus 질의 오류·전체 데이터 없음은 정상으로 숨기지 않고 Alerting으로 취급한다.
No Data/Error는 Grafana 자체 상태 규칙으로 처리되므로 일반 조건의 지속 시간과 다를 수 있다.

## Mattermost 수신처 준비

1. Mattermost의 알림 전용 팀 채널에 Incoming Webhook을 만든다.
2. Grafana **Alerting → Contact points → Add contact point**에서 이름을
   `flickdone-mattermost`, 유형을 **Slack**, Webhook URL을 해당 주소로 설정한다.
3. **Disable resolved message**는 끈다. URL은 채팅·Git·셸 명령에 넣지 않는다.
4. 팀에 알린 뒤 Test를 눌러 도착을 확인한다. 이때 팀 채널에 실제 메시지가 전송된다.

Mattermost Incoming Webhook은 Slack 호환 형식을 지원한다.
[Mattermost 문서](https://docs.mattermost.com/integrations-guide/incoming-webhooks),
[Grafana Slack 수신처 문서](https://grafana.com/docs/grafana/latest/alerting/configure-notifications/manage-contact-points/integrations/configure-slack/)

## 적용

`configure-alerts.py`와 `mattermost.tmpl`을 모니터링 서버의 Compose 파일과 같은 디렉터리에 복사하고 서버에서 실행한다.
기본 실행은 비밀값 없는 규칙 JSON만 출력하며 서버를 변경하지 않는다.

```bash
python3 configure-alerts.py > /tmp/flickdone-alert-rules.json
sudo python3 configure-alerts.py --apply
```

`--apply`는 같은 디렉터리의 `secrets/grafana-admin-password`를 메모리에서만 읽어
로컬 `127.0.0.1:3000` API에 인증한다. 수신처가 없거나 복구 알림이 꺼져 있으면 변경 전에 중단한다.
전용 `flickdone-alerts/infrastructure` 그룹과 `flickdone.mattermost` 템플릿을 생성·교체한다.
기존 수신처의 Webhook 비밀값은 유지하고 제목·본문만 갱신하며 UI 편집 가능 상태를 유지한다.
전역 알림 정책·기존 대시보드는 변경하지 않는다.
같은 그룹에 소유권 라벨이 다르거나 예상하지 않은 UID가 있으면 중단한다.
기존 `fd-runner-disk-warning`은 같은 관리 그룹·소유권 라벨을 가진 경우에만 그룹 교체로 제거한다.
API로 관리하는 규칙은 스크립트를 수정·재실행하여 갱신한다.

## 메시지 형식

제목은 `🚨 [DEV] 메모리 사용량 높음`처럼 환경과 문제를 표시한다.
본문은 서버·현재 수치(메모리·디스크)·발생 조건·확인 방법·현황 및 상세 링크를 표시한다.
Runner 경보는 별도 Runner 현황판으로 연결하며 Dev·QA 환경 필터를 사용하지 않는다.
내부 라벨 목록과 `A=1, B=1`은 표시하지 않는다.
복구는 `✅ ... — 경보 해제`와 상태·서버·링크만 표시하며 이전 수치를 현재 수치처럼 보여주지 않는다.
`Updated`는 규칙 변경으로 인한 종료, `MissingSeries`는 시계열 소실로 인한 종료로 구분한다.
그 외 상태 사유가 있으면 복구 확인이 필요한 종료로 표시한다.
한글·이모지를 포함한 템플릿은 UTF-8 파일로 복사하고 JSON은 ASCII 이스케이프로 직렬화한다.

로컬 검증은 다음과 같이 실행한다. PromQL 시험은 합성 표본만 사용하며 외부 통신을 하지 않는다.

```bash
python3 infra/logging/test-alerts.py
python3 infra/logging/test-alerts.py --promql | docker run --rm -i --network none \
  --entrypoint /bin/promtool prom/prometheus:v3.16.0 test rules /dev/stdin
```

## 확인 및 대응

- Alert rules에서 16개 규칙의 평가가 Error 없이 정상인지 확인한다.
- 팀에 공지한 시간에 별도 시험 규칙을 만들고 `vector(1)` → `vector(0)`으로 바꾸어
  장애·복구 메시지를 확인한 뒤 시험 규칙을 삭제한다. 실제 서비스를 중단해서 시험하지 않는다.
- 점검 중 알림은 해당 환경·서버 라벨을 지정한 Silence로 일시 중지하고 만료 시간을 정한다.
- 디스크 알림은 `df -h`, `docker system df`부터 확인한다. 실행 이미지·볼륨을 일괄 삭제하지 않는다.
- 수집 중단은 Alloy 상태·전송 오류·외부 HTTPS를 확인한다. 사이트 정상과 수집 정상은 별개다.

중앙 AWS/Grafana/Prometheus 전체가 꺼지면 이 구성 자체가 알림을 보낼 수 없다.
외부 독립 점검은 후속 과제다.

## 배포·캐시 기준과 화면 표시

- Dev·QA 웹·워커와 Runner는 7GiB 미만이 2분 지속되면 디스크 위험 경보가 발생한다. 정확히 7GiB이면 경보 조건에 포함하지 않는다.
- Runner의 12GiB는 캐시 정리 목표다. 7GiB 이상에서는 pnpm·pip 다운로드 캐시를 우선 보존한다.
- Dev 배포는 서버의 과거 이미지 정리 후 7GiB 조건을 검사한다. `releases/` 압축파일은 별도로 용량을 확인한다.
- 서비스 현황판은 선택한 서버들의 최소 여유를 GiB로 표시한다. Runner 현황판도 7GiB 미만은 빨강, 이상은 초록으로 표시한다.
- 패널 색상은 현재 수치에 바로 반영되며 알림은 2분 지속 조건을 적용한다.
